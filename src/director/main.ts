/**
 * The Director, main process: development only (`src/main.ts` starts it behind
 * `process.env.NODE_ENV === 'development'` and `!app.isPackaged`; the production build leaves this file
 * out, and `scripts/check-production-bundle.js` fails if it is in it). See CLAUDE.md and
 * docs/director-plan.md.
 *
 * A local server (this computer only, a random port and token, both written to `.director/` in the
 * repository) that takes a command's name and JSON arguments and hands them to the page, which does only
 * the commands on its list, with the stores. It runs no other code. The only files it touches are the names in
 * `audio/` (a song is a plain name, matched against what is really there), the sound effects in
 * `audio/sfx/` (the same), and new files in `demo/`; no answer carries a path.
 */
import { execFile } from 'child_process';
import crypto from 'crypto';
import { app, BrowserWindow, ipcMain } from 'electron';
import fse from 'fs-extra';
import http from 'http';
import { AddressInfo } from 'net';
import path from 'path';

import { MUSIC_EXTENSIONS } from '../../common/video';
import {
  ANSWER_CHANNEL,
  CALL_CHANNEL,
  DIRECTOR_HOLD,
  DirectorAnswer,
  READY_CHANNEL,
} from './channels';

/**
 * What a command's name looks like. Which commands there are is the page's list
 * (`src/frontend/director`), which refuses any other name: a command added there needs a reload of the
 * window, not a restart of Atlas
 */
const COMMAND_NAME = /^[a-z][A-Za-z]{0,31}$/;
/** The most a command's body may be (enough for large `batch` / `zoomChain` payloads) */
const MAX_BODY = 512 * 1024;
/** How long the page has for a command (saving a video takes the longest) */
const PAGE_TIMEOUT = 30 * 60_000;
/**
 * How long a command waits for the page to be ready (starting, or reloaded: the library loaded and the
 * Director installed) before it is answered that it was not
 */
const READY_TIMEOUT = 3 * 60_000;

export function startDirector(windowOf: () => BrowserWindow | null): void {
  // The repository: the build is in build/ inside it
  const repo = path.resolve(__dirname, '..');
  if (!fse.existsSync(path.join(repo, 'package.json'))) {
    return;
  }
  const folder = path.join(repo, '.director');
  const audio = path.join(repo, 'audio');
  const sfx = path.join(audio, 'sfx');
  const generated = path.join(repo, 'generated');
  const demo = path.join(repo, 'demo');
  const desktop = app.getPath('desktop');
  // The hidden copy (scripts/dev/hidden.js) has a profile of its own: its connection is another file
  const kind = app.getPath('userData').includes('.dev-hidden-profile') ? 'hidden' : 'user';
  const connectionFile = path.join(folder, `${kind}.json`);
  const token = crypto.randomBytes(32).toString('hex');

  let nextId = 0;
  const pending = new Map<number, (answer: DirectorAnswer) => void>();
  ipcMain.on(ANSWER_CHANNEL, (_, { id, answer }: { id: number; answer: DirectorAnswer }) => {
    pending.get(id)?.(answer);
    pending.delete(id);
  });
  /** Commands sent to a page that went away (reloaded, crashed) are never answered: answered here */
  const failPending = (error: string) => {
    for (const [id, answer] of pending) {
      answer({ ok: false, error });
      pending.delete(id);
    }
  };

  // Whether the page can take commands: from its READY until it goes away. Atlas starting (a large
  // library takes a while) or reloading is not ready, and a command then waits for it, never in vain
  let isReady = false;
  let whenReady: Array<() => void> = [];
  ipcMain.on(READY_CHANNEL, () => {
    isReady = true;
    whenReady.forEach((wake) => wake());
    whenReady = [];
  });
  const watched = new WeakSet<BrowserWindow>();
  const watch = (window: BrowserWindow) => {
    if (watched.has(window)) {
      return;
    }
    watched.add(window);
    const gone = (why: string) => {
      isReady = false;
      failPending(why);
    };
    window.webContents.on('did-start-navigation', (_, _url, isInPlace, isMainFrame) => {
      if (isMainFrame && !isInPlace) {
        gone('The window was reloaded');
      }
    });
    window.webContents.on('render-process-gone', () => gone('The window crashed'));
  };
  const ready = (window: BrowserWindow): Promise<boolean> =>
    isReady
      ? Promise.resolve(true)
      : new Promise((resolve) => {
          const timer = setTimeout(() => resolve(false), READY_TIMEOUT);
          whenReady.push(() => {
            clearTimeout(timer);
            resolve(!window.isDestroyed());
          });
        });

  const inPage = async (method: string, args: unknown[]): Promise<DirectorAnswer> => {
    const window = windowOf();
    if (window === null || window.isDestroyed()) {
      return { ok: false, error: 'Atlas has no window open' };
    }
    watch(window);
    if (!(await ready(window))) {
      return { ok: false, error: `Atlas was not ready within ${READY_TIMEOUT / 1000} s` };
    }
    return new Promise((resolve) => {
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        resolve({
          ok: false,
          error: `${method} took longer than ${PAGE_TIMEOUT / 60_000} minutes`,
        });
      }, PAGE_TIMEOUT);
      pending.set(id, (answer) => {
        clearTimeout(timer);
        resolve(answer);
      });
      window.webContents.send(CALL_CHANNEL, { id, method, args });
    });
  };

  // While commands come: the window is not throttled (it may be covered, or the screen asleep)
  let release: ReturnType<typeof setTimeout> | undefined;
  const hold = () => {
    const window = windowOf();
    if (window === null || window.isDestroyed()) {
      return;
    }
    window.webContents.setBackgroundThrottling(false);
    clearTimeout(release);
    release = setTimeout(() => {
      if (!window.isDestroyed()) {
        window.webContents.setBackgroundThrottling(true);
      }
    }, DIRECTOR_HOLD);
  };

  /** The audio files among `entries`: with a music extension, never a folder, a link or anything else */
  const audioNames = (entries: { name: string; isFile(): boolean }[]): string[] =>
    entries
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name)
      .filter((name) => MUSIC_EXTENSIONS.includes(path.extname(name).slice(1).toLowerCase()));

  /** The songs in audio/ */
  const songs = async (): Promise<string[]> =>
    audioNames(await fse.readdir(audio, { withFileTypes: true }).catch(() => []));

  /** The sound effects in audio/sfx/: its audio files one folder down, as `category/file.mp3` */
  const effects = async (): Promise<string[]> => {
    const categories = await fse.readdir(sfx, { withFileTypes: true }).catch(() => []);
    const names = await Promise.all(
      categories
        .filter((category) => category.isDirectory())
        .map(async (category) => {
          const files = await fse
            .readdir(path.join(sfx, category.name), { withFileTypes: true })
            .catch(() => []);
          return audioNames(files).map((file) => `${category.name}/${file}`);
        }),
    );
    return names.flat().sort();
  };

  /** The generated visual assets in generated/: image files one folder down, as `project/file.jpg` */
  const IMAGE_ASSET_EXTENSIONS = ['jpg', 'jpeg', 'png', 'webp'];
  const generatedAssets = async (): Promise<string[]> => {
    const projects = await fse.readdir(generated, { withFileTypes: true }).catch(() => []);
    const names = await Promise.all(
      projects
        .filter((project) => project.isDirectory())
        .map(async (project) => {
          const files = await fse
            .readdir(path.join(generated, project.name), { withFileTypes: true })
            .catch(() => []);
          return files
            .filter(
              (entry) =>
                entry.isFile() &&
                IMAGE_ASSET_EXTENSIONS.includes(path.extname(entry.name).slice(1).toLowerCase()),
            )
            .map((entry) => `${project.name}/${entry.name}`);
        }),
    );
    return names.flat().sort();
  };

  /**
   * Normalizes a WebCodecs-muxed MP4 in-place via FFmpeg (H.264 High 4.1, yuv420p, BT.709, 1s GOP,
   * AAC 192k 48kHz, +faststart) so mobile players (Android Pixel, Google Drive, Instagram Reels)
   * decode frame 0 immediately with no level/SAR/VUI mismatch. Degrades cleanly if ffmpeg is absent.
   */
  const normalizeMp4 = (filePath: string, fps = 30): Promise<boolean> =>
    new Promise((resolve) => {
      const bin = process.env.FFMPEG_PATH || 'ffmpeg';
      const gop = String(fps === 60 ? 60 : 30);
      const tmpPath = `${filePath}.norm.mp4`;
      execFile(
        bin,
        [
          '-y',
          '-nostats',
          '-loglevel',
          'error',
          '-i',
          filePath,
          '-c:v',
          'libx264',
          '-profile:v',
          'high',
          '-level',
          '4.1',
          '-pix_fmt',
          'yuv420p',
          '-crf',
          '18',
          '-g',
          gop,
          '-keyint_min',
          gop,
          '-sc_threshold',
          '0',
          '-color_primaries',
          'bt709',
          '-color_trc',
          'bt709',
          '-colorspace',
          'bt709',
          '-c:a',
          'aac',
          '-b:a',
          '192k',
          '-ar',
          '48000',
          '-movflags',
          '+faststart',
          tmpPath,
        ],
        { timeout: 10 * 60_000, maxBuffer: 10 * 1024 * 1024, windowsHide: true },
        async (err) => {
          if (err) {
            if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
              console.warn('Director normalizeMp4 failed:', err.message);
            }
            await fse.remove(tmpPath).catch(() => undefined);
            resolve(false);
            return;
          }
          try {
            await fse.move(tmpPath, filePath, { overwrite: true });
            resolve(true);
          } catch (moveErr) {
            console.warn('Director normalizeMp4 move failed:', moveErr);
            await fse.remove(tmpPath).catch(() => undefined);
            resolve(false);
          }
        },
      );
    });

  const run = async (method: string, args: unknown[]): Promise<DirectorAnswer> => {
    if (method === 'whoAmI') {
      return { ok: true, result: { kind } };
    }
    if (method === 'windows') {
      // Every window and whether anyone can see it: for "Atlas runs but nothing opens"
      return {
        ok: true,
        result: BrowserWindow.getAllWindows().map((window) => ({
          title: window.getTitle(),
          page: window.webContents.getURL().split('/').pop(),
          isMain: window === windowOf(),
          isVisible: window.isVisible(),
          isMinimized: window.isMinimized(),
          isOffscreen: window.webContents.isOffscreen(),
          bounds: window.getBounds(),
        })),
      };
    }
    if (method === 'songs') {
      return { ok: true, result: await songs() };
    }
    if (method === 'effects') {
      return { ok: true, result: await effects() };
    }
    if (method === 'generated') {
      return { ok: true, result: await generatedAssets() };
    }
    if (!COMMAND_NAME.test(method)) {
      return { ok: false, error: `No such command: ${method}` };
    }
    hold();
    if (method === 'reload') {
      return reload();
    }
    if (method === 'restart') {
      return restart();
    }
    if (method === 'music') {
      // A name exactly as it is in audio/, made into its place there only here
      const [workspace, name] = args;
      if (typeof name !== 'string' || !(await songs()).includes(name)) {
        return { ok: false, error: 'Not a song in audio/: ' + String(name) };
      }
      return inPage('music', [workspace, path.join(audio, name)]);
    }
    if (method === 'sound') {
      // A name exactly as `effects` lists it: a path, or one leaving audio/sfx/, is not in the list
      const [workspace, name, ...rest] = args;
      if (typeof name !== 'string' || !(await effects()).includes(name)) {
        return { ok: false, error: 'Not a sound effect in audio/sfx/: ' + String(name) };
      }
      return inPage('sound', [workspace, path.join(sfx, name), ...rest]);
    }
    if (method === 'addAsset') {
      // A name exactly as `generated` lists it: never leaves generated/
      const [workspace, name] = args;
      if (typeof name !== 'string' || !(await generatedAssets()).includes(name)) {
        return { ok: false, error: 'Not a generated asset in generated/: ' + String(name) };
      }
      return inPage('addAsset', [workspace, path.join(generated, name), generated]);
    }
    if (method === 'save') {
      const [workspace, size, rawOpts] = args;
      if (size !== 'phone' && size !== 'phone-full' && size !== 'full') {
        return { ok: false, error: 'The size is phone, phone-full or full' };
      }
      const opts =
        rawOpts !== undefined && typeof rawOpts === 'object' && rawOpts !== null
          ? (rawOpts as { normalize?: boolean })
          : {};
      const wantNormalize = opts.normalize ?? size === 'phone-full';
      const targetDir = size === 'phone-full' ? desktop : demo;
      await fse.mkdir(targetDir).catch(() => undefined);
      const answer = await inPage('save', [workspace, size, targetDir]);
      if (!answer.ok) {
        return answer;
      }
      const savedObj =
        typeof answer.result === 'object' && answer.result !== null
          ? (answer.result as { path?: unknown; fps?: unknown })
          : undefined;
      const savedPath =
        typeof answer.result === 'string'
          ? answer.result
          : typeof savedObj?.path === 'string'
          ? savedObj.path
          : undefined;
      if (savedPath === undefined) {
        return answer;
      }
      const savedFps = typeof savedObj?.fps === 'number' ? savedObj.fps : 30;
      const normalized = wantNormalize ? await normalizeMp4(savedPath, savedFps) : false;
      const label =
        size === 'phone-full' ? `Desktop/${path.basename(savedPath)}` : path.basename(savedPath);
      // Never leak the full OS path; include normalization status when requested
      return wantNormalize
        ? { ok: true, result: { file: label, normalized } }
        : { ok: true, result: label };
    }
    if (method === 'clip') {
      const [workspace, from, to, size = 'phone'] = args;
      if (size !== 'phone' && size !== 'phone-full' && size !== 'full') {
        return { ok: false, error: 'The size is phone, phone-full or full' };
      }
      await fse.mkdir(demo).catch(() => undefined);
      const answer = await inPage('clip', [workspace, from, to, size, demo]);
      return answer.ok && typeof answer.result === 'string'
        ? { ok: true, result: path.basename(answer.result) }
        : answer;
    }
    return inPage(method, args);
  };

  /**
   * The window loaded again (as Ctrl+R does: a change to the page is then in it), answered once its
   * Director answers again; commands still waiting are told it reloaded
   */
  const reload = async (): Promise<DirectorAnswer> => {
    const window = windowOf();
    if (window === null || window.isDestroyed()) {
      return { ok: false, error: 'Atlas has no window open' };
    }
    watch(window);
    const started = Date.now();
    isReady = false;
    failPending('The window was reloaded');
    window.webContents.reloadIgnoringCache();
    const answer = await inPage('ready', []);
    return answer.ok
      ? { ok: true, result: `ready after ${((Date.now() - started) / 1000).toFixed(1)} s` }
      : answer;
  };

  /**
   * Atlas closed and started again by itself (a change to the main process is then in it): answered at
   * once, before it goes. Started by Atlas, the new one belongs to nothing that runs a command, so it
   * lives on whatever happens to that command. `atlas.js restart` waits for it to be ready
   */
  const restart = (): DirectorAnswer => {
    setTimeout(() => {
      app.relaunch();
      app.quit();
    }, 300);
    return { ok: true, result: 'restarting' };
  };

  /** An error never says where anything is: a file that could not be read names its path */
  const withoutPaths = (error: string) =>
    error.replace(/(file:\/\/\/?|[A-Za-z]:[\\/]|\\\\)[^'"\n]*/g, '(a path)');

  const server = http.createServer((request, response) => {
    const reply = (status: number, answer: DirectorAnswer) => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify(answer.ok ? answer : { ...answer, error: withoutPaths(answer.error) }),
      );
    };
    const { port } = server.address() as AddressInfo;
    // Compared as digests: equal lengths whatever was sent, and in constant time
    const digest = (text: string) => crypto.createHash('sha256').update(text).digest();
    const isToken = crypto.timingSafeEqual(
      digest(String(request.headers['x-atlas-token'] ?? '')),
      digest(token),
    );
    // Only this computer by the address it was given (no other name: no DNS rebinding), with the token
    if (
      request.method !== 'POST' ||
      request.url !== '/call' ||
      request.headers.host !== `127.0.0.1:${port}` ||
      !isToken
    ) {
      reply(403, { ok: false, error: 'Refused' });
      return;
    }
    let body = '';
    request.setEncoding('utf8');
    request.on('data', (chunk: string) => {
      body += chunk;
      if (body.length > MAX_BODY) {
        request.destroy();
      }
    });
    request.on('end', async () => {
      try {
        const { method, args } = JSON.parse(body);
        if (typeof method !== 'string' || !Array.isArray(args)) {
          reply(400, { ok: false, error: 'A call is { method, args: [...] }' });
          return;
        }
        reply(200, await run(method, args));
      } catch (e) {
        reply(400, { ok: false, error: e instanceof Error ? e.message : String(e) });
      }
    });
  });
  server.listen(0, '127.0.0.1', () => {
    const { port } = server.address() as AddressInfo;
    fse.mkdirSync(folder, { recursive: true });
    fse.writeJsonSync(connectionFile, { port, token, kind });
  });
  app.on('quit', () => {
    server.close();
    fse.removeSync(connectionFile);
  });
}
