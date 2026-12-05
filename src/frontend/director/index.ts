/**
 * The Director, in the page: development only (`src/renderer.tsx` installs it behind
 * `process.env.NODE_ENV === 'development'`; the production build leaves it out). The main process
 * (`src/director/main.ts`) hands it any plain name: the commands below are the only ones there are
 * (adding one needs a reload of the window, the `reload` command), each done with the stores and
 * entities, as the buttons do. Nothing here reads or writes a folder: a song's or a sound effect's place in
 * `audio/` and the `demo/` folder come from the main process, and the photos are only read.
 */
import { ipcRenderer } from 'electron';
import { runInAction } from 'mobx';

import { EditStyle } from 'common/auto-edit';
import { subjectOnFrame } from 'common/crop';
import {
  arrivalTimeOf,
  BACKDROP_KINDS,
  BACKDROP_PALETTES,
  BackdropKind,
  CameraStop,
  DEFAULT_ARRIVAL_TIME,
  EASINGS,
  FRAME_RATES,
  frameAround,
  InRow,
  isBackdropKind,
  isBackdropPalette,
  MAX_SOUND_VOLUME,
  predictedLayerForShot,
  SOUND_VOLUME,
  soundsByTime,
  startsOf,
  stateAt,
  VIDEO_FORMATS,
  VideoBackdrop,
  videoBeats,
  videoLength,
  VideoProject,
  VideoSize,
  videoSwells,
} from 'common/video';
import { bridgeEndFrame, planZoomChain, ZoomChainNode } from 'common/zoom-chain';
import { generateId } from '../../api/id';
import { photoPath } from 'common/photo-path';
import { crestOf, isMotionKind, Motion } from 'common/video-motion';
import {
  boundsOf,
  frontZ,
  LayerGroup,
  LayoutKind,
  moveLayers,
  originalsOf,
  Point,
  Rect,
  rowsAndColumnsOf,
  Size,
  suggestedCount,
  TEXT_LINE_HEIGHT,
  WorkspaceImageItem,
  WorkspaceItem,
} from 'common/workspace';
import {
  ANSWER_CHANNEL,
  CALL_CHANNEL,
  DIRECTOR_HOLD,
  DirectorAnswer,
  READY_CHANNEL,
} from '../../director/channels';
import { TEXT_FONT_FAMILY, TEXT_FONT_WEIGHT } from '../containers/Workspace/measureText';
import { WorkspacePainter } from '../containers/Workspace/paintWorkspace';
import {
  decodeAt,
  drawFrame,
  drawingOrder,
  VideoImages,
} from '../containers/Workspace/workspaceVideo';
import { ClientWorkspace } from '../entities/Workspace';
import RootStore from '../stores/RootStore';
import { batchOfCollection, batchOfTag } from '../stores/WorkspaceStore';
import {
  cutMoments,
  isBridgeShot,
  isFraming,
  isMiddleIn,
  isPointIn,
  isTextCutOff,
  MotionChanges,
  motionChanges,
  motionSpanInfo,
  numbered,
  numberOf,
  parseBatchSteps,
  photoIds,
  photoNumbers,
  pixelDiff,
  Places,
  requireObject,
  resolveBlock,
  resolveShotLock,
  seamPairs,
  ShotChanges,
  shotFrame,
  shotSettings,
  timelineWarnings,
  validateTag,
} from './edits';
import { soundPicture } from './soundPicture';

/** How long to wait for a workspace to be on screen and its images ready, in ms */
const READY_TIMEOUT = 2 * 60_000;
/** The size of a moment in `picture`, in pixels: small, it is only to look at */
const PICTURE_WIDTH = 180;
/** The most moments in one `picture`: four rows of eight */
const MAX_PICTURE_TIMES = 32;
/** The default width of a moment of `cuts` or a photo of `contact`, in pixels */
const SHEET_WIDTH = 360;
/** The most photos on one `contact` sheet: four rows of eight, as `picture` */
const MAX_CONTACT_PHOTOS = 32;
/** The widest spacing `arrange` takes, in pixels of the workspace */
const MAX_GAP = 400;
/** The width of `photos`, the numbered picture of everything, in pixels */
const PHOTOS_WIDTH = 960;
/** Lanes as the edits name them */
const LANES = { shot: 'camera', layout: 'layout', motion: 'motion' } as const;

/** A width of a picture in pixels, 120 to 1080, or the default */
const widthOf = (width: number | undefined, fallback: number) =>
  width === undefined ? fallback : numberOf(width, 'width', 120, 1080);
/** A frame of the video `width` pixels wide, as tall as the video */
const cellOf = (video: VideoProject, width: number): Size => ({
  width,
  height: Math.round((width * video.height) / video.width),
});
/** A label on a sheet: white on a dark tag, its top left corner at (left, top); the caller sets the font */
function tag(context: CanvasRenderingContext2D, text: string, left: number, top: number): void {
  const width = context.measureText(text).width + 10;
  context.fillStyle = 'rgba(0, 0, 0, 0.75)';
  context.fillRect(left, top, width, 24);
  context.fillStyle = '#ffffff';
  context.textAlign = 'left';
  context.textBaseline = 'top';
  context.fillText(text, left + 5, top + 4);
}

/** Validates a procedural backdrop argument (`'aurora' | { kind, palette?, intensity?, speed?, grain? } | null`) */
function parseBackdrop(raw: unknown): VideoBackdrop | null {
  if (raw === null) {
    return null;
  }
  if (typeof raw === 'string') {
    if (!isBackdropKind(raw)) {
      throw new Error(`backdrop kind is ${BACKDROP_KINDS.join(', ')}`);
    }
    return { kind: raw };
  }
  if (typeof raw !== 'object') {
    throw new Error(`backdrop is ${BACKDROP_KINDS.join(', ')}, an object, or null`);
  }
  const obj = raw as Record<string, unknown>;
  if (!isBackdropKind(obj.kind)) {
    throw new Error(`backdrop.kind is ${BACKDROP_KINDS.join(', ')}`);
  }
  if (obj.palette !== undefined && !isBackdropPalette(obj.palette)) {
    throw new Error(`backdrop.palette is ${BACKDROP_PALETTES.join(', ')}`);
  }
  const baseColor =
    typeof obj.baseColor === 'string' && /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(obj.baseColor)
      ? obj.baseColor
      : undefined;
  const colors = Array.isArray(obj.colors)
    ? obj.colors
        .filter(
          (c): c is string => typeof c === 'string' && /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(c),
        )
        .slice(0, 6)
    : undefined;
  return {
    kind: obj.kind,
    ...(obj.palette !== undefined ? { palette: obj.palette } : undefined),
    ...(baseColor !== undefined ? { baseColor } : undefined),
    ...(colors !== undefined && colors.length >= 2 ? { colors } : undefined),
    ...(obj.intensity !== undefined
      ? { intensity: numberOf(obj.intensity, 'backdrop.intensity', 0, 2) }
      : undefined),
    ...(obj.speed !== undefined
      ? { speed: numberOf(obj.speed, 'backdrop.speed', 0.1, 4) }
      : undefined),
    ...(obj.blur !== undefined ? { blur: numberOf(obj.blur, 'backdrop.blur', 0, 2) } : undefined),
    ...(obj.count !== undefined
      ? { count: Math.round(numberOf(obj.count, 'backdrop.count', 2, 12)) }
      : undefined),
    ...(obj.scale !== undefined
      ? { scale: numberOf(obj.scale, 'backdrop.scale', 0.3, 2.5) }
      : undefined),
    ...(obj.spread !== undefined
      ? { spread: numberOf(obj.spread, 'backdrop.spread', 0, 2) }
      : undefined),
    ...(obj.angle !== undefined
      ? { angle: Math.round(numberOf(obj.angle, 'backdrop.angle', -180, 180)) }
      : undefined),
    ...(obj.grain !== undefined
      ? { grain: numberOf(obj.grain, 'backdrop.grain', 0, 1) }
      : undefined),
    ...(obj.seed !== undefined
      ? { seed: Math.round(numberOf(obj.seed, 'backdrop.seed', 0, 999)) }
      : undefined),
  };
}

export function installDirector(rootStore: RootStore): void {
  const { uiStore, tagStore, collectionStore, workspaceStore, locationStore } = rootStore;

  const workspaceOf = (id: unknown): ClientWorkspace => {
    const workspace = workspaceStore.workspaceList.find((w) => w.id === id);
    if (workspace === undefined) {
      throw new Error('No workspace ' + String(id));
    }
    return workspace;
  };
  const imagesOf = (workspace: ClientWorkspace) =>
    workspace.items.slice().filter((item): item is WorkspaceImageItem => item.kind === 'image');
  /** The workspace on screen (saving and pictures need it) and all its images ready */
  const ready = async (workspace: ClientWorkspace) => {
    if (uiStore.activeWorkspace !== workspace) {
      uiStore.openWorkspace(workspace);
    }
    const until = Date.now() + READY_TIMEOUT;
    for (;;) {
      const images = workspaceStore.imagesOf(workspace);
      const isReady =
        workspaceStore.surface !== undefined &&
        images !== undefined &&
        workspace.fileIds.every((id) => images.sources.has(id));
      if (isReady) {
        return { images: images!, surface: workspaceStore.surface! };
      }
      if (Date.now() > until) {
        throw new Error('Its images did not get ready');
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  };
  const videoOf = (workspace: ClientWorkspace): VideoProject => {
    if (workspace.video === undefined) {
      throw new Error('Start its video first');
    }
    return workspace.video;
  };
  /** Where its photos and texts are at a moment of its video */
  const placesAt = (workspace: ClientWorkspace, time: number): Places => {
    const items = workspace.items.slice();
    const { objects } = stateAt(videoOf(workspace), items, time);
    const subjects = new Map<string, Point>();
    for (const item of items) {
      const object = objects.get(item.id);
      if (item.kind === 'image' && item.subject !== undefined && object?.crop !== undefined) {
        const subject = subjectOnFrame(item.subject, object, object.crop);
        if (subject !== undefined) {
          subjects.set(item.id, subject);
        }
      }
    }
    return {
      photos: items.filter((item) => item.kind === 'image').map((item) => item.id),
      texts: items.filter((item) => item.kind === 'text').map((item) => item.id),
      at: new Map(
        [...objects].map(([id, o]) => [id, { x: o.x, y: o.y, width: o.width, height: o.height }]),
      ),
      subjects,
    };
  };
  /** The middle of a shot, in seconds of the video: what it shows is looked for then */
  const middleOfShot = (video: VideoProject, n: number) =>
    startsOf(video.camera)[n] + video.camera[n].length / 2;
  /** The number a sound effect has in `timeline`: by when it starts */
  const numberOfSound = (video: VideoProject, id: string) =>
    soundsByTime(video).findIndex((sound) => sound.id === id) + 1;
  /** A shot changed (`ShotChanges`): validate everything before mutating */
  const changeShot = (workspace: ClientWorkspace, id: string, changes: ShotChanges) => {
    const settings = shotSettings(changes);
    const nextLength =
      changes.length !== undefined ? numberOf(changes.length, 'length', 0.1, 3600) : undefined;
    // Pre-validate `lock` shape/bounds so invalid lock never leaves half-applied mutations
    if (changes.lock !== undefined && changes.lock !== true && changes.lock !== false) {
      if (typeof changes.lock !== 'number') {
        throw new Error('lock is true, false, or a photo number');
      }
      if (!Number.isInteger(changes.lock)) {
        throw new Error('lock photo must be a whole number');
      }
      numbered(imagesOf(workspace), changes.lock, 'photo');
    }
    if (nextLength !== undefined) {
      workspace.setBlockLength('camera', id, nextLength);
    }
    workspace.changeCameraStop(id, settings);
    if (isFraming(changes)) {
      const video = videoOf(workspace);
      const n = video.camera.findIndex((stop) => stop.id === id);
      const frame = shotFrame(
        video.camera[n].frame,
        video.width / video.height,
        changes,
        placesAt(workspace, middleOfShot(video, n)),
      );
      workspace.changeCameraStop(id, { frame });
    }
    if (changes.lock !== undefined) {
      const video = videoOf(workspace);
      const n = video.camera.findIndex((stop) => stop.id === id);
      const stop = video.camera[n];
      const places = placesAt(workspace, middleOfShot(video, n));
      const predicted = predictedLayerForShot(stop.frame, workspace.items.slice());
      const resolved = resolveShotLock(changes.lock, changes.photo, places, predicted?.id);
      if (resolved.hasChange) {
        workspace.changeCameraStop(id, { lockToLayer: resolved.lockToLayer });
      }
    }
  };
  /**
   * Moments of a video drawn side by side as a JPEG (as data), then `over` drawn on it. The surface is
   * looked up only after the images are decoded: it can change while they are
   */
  const paintFrames = async (
    workspace: ClientWorkspace,
    video: VideoProject,
    cell: Size,
    times: readonly number[],
    over?: (context: CanvasRenderingContext2D) => void,
  ) => {
    const { images } = await ready(workspace);
    const items = drawingOrder(workspace.items.slice());
    const decoded = await VideoImages.prepare(video, items, images.sources, cell.width, false);
    try {
      const { surface } = await ready(workspace);
      const sheet = document.createElement('canvas');
      sheet.width = cell.width * Math.min(8, times.length);
      sheet.height = cell.height * Math.ceil(times.length / 8);
      const frame = document.createElement('canvas');
      frame.width = cell.width;
      frame.height = cell.height;
      const paint = new WorkspacePainter(frame.getContext('2d')!, surface.viewport);
      const context = sheet.getContext('2d')!;
      times.forEach((time, i) => {
        drawFrame(paint, cell, video, items, decoded, Number(time));
        context.drawImage(frame, (i % 8) * cell.width, Math.floor(i / 8) * cell.height);
      });
      over?.(context);
      return sheet.toDataURL('image/jpeg', 0.8);
    } finally {
      decoded.close();
    }
  };
  const tenths = (n: number) => Math.round(n * 10) / 10;

  const commands: Record<string, (...args: any[]) => unknown> = {
    tags: () =>
      runInAction(() =>
        tagStore.tagList.slice().map((tag) => ({ name: tag.name, photos: tag.fileCount })),
      ),

    collections: () =>
      runInAction(() =>
        collectionStore.collectionList.slice().map((c) => ({
          name: c.name,
          tags: c.tags.map((tag) => tag.name),
        })),
      ),

    workspaces: () =>
      workspaceStore.workspaceList.slice().map((w) => ({
        id: w.id,
        name: w.name,
        photos: w.fileIds.length,
        hasVideo: w.video !== undefined,
      })),

    /** A copy of a workspace right after it, opened, as Duplicate in its menu does: to work on apart */
    duplicate: async (id: string) => {
      const copy = await workspaceStore.duplicate(workspaceOf(id));
      return { id: copy.id, name: copy.name, photos: copy.fileIds.length };
    },

    /**
     * A new workspace of the photos of a tag or a collection, by name, opened; with `sample`, that many
     * of them picked at random (`seed`: the same ones again)
     */
    create: async (
      name: string,
      from: { tag?: string; collection?: string; sample?: number; seed?: number },
    ) => {
      const batch = runInAction(() => {
        if (from.tag !== undefined) {
          const tag = tagStore.findByName(from.tag);
          return tag !== undefined ? batchOfTag(tag) : undefined;
        }
        const collection = collectionStore.collectionList.find((c) => c.name === from.collection);
        return collection !== undefined ? batchOfCollection(collection) : undefined;
      });
      if (batch === undefined) {
        throw new Error('No such tag or collection');
      }
      const sample =
        from.sample !== undefined
          ? { count: Math.max(1, Number(from.sample)), seed: Number(from.seed ?? Date.now()) }
          : undefined;
      const workspace = await workspaceStore.createOf(batch, String(name), sample);
      return { id: workspace.id, name: workspace.name, photos: workspace.fileIds.length };
    },

    /**
     * Its photos in columns, rows or a grid, never a row or column of a single photo; or only some of
     * them (`photos`, by number), and those `below` the rest if asked
     */
    arrange: (
      id: string,
      style: LayoutKind,
      count?: number,
      gap = 18,
      only: { photos?: number[]; below?: boolean } = {},
    ) => {
      const workspace = workspaceOf(id);
      if (!['columns', 'rows', 'grid'].includes(style)) {
        throw new Error('The style is columns, rows or grid');
      }
      const all = imagesOf(workspace).map((item) => item.id);
      const ids =
        only.photos !== undefined
          ? photoIds({ photos: all, texts: [], at: new Map() }, only.photos)
          : all;
      if (ids.length < 2) {
        throw new Error('Arranging takes two photos or more');
      }
      const lines = Math.min(
        ids.length,
        Math.max(1, Number(count ?? suggestedCount(style, ids.length))),
      );
      workspace.selectMany(ids, false);
      workspace.arrangeSelection(style, lines, {
        gap: Math.min(MAX_GAP, Math.max(0, Number(gap))),
        fill: style !== 'grid',
        even: true,
        crop: style === 'grid' ? '1:1' : undefined,
        below: only.below === true,
        // Photos named one by one are laid out in the order named: a sequence, not reading order
        order: only.photos !== undefined ? ids : undefined,
      });
      workspace.clearSelection();
      const arranged = imagesOf(workspace).filter((item) => ids.includes(item.id));
      return [...rowsAndColumnsOf(arranged, style === 'columns' ? 'columns' : 'rows')]
        .sort(([a], [b]) => a - b)
        .map(([, line]) => line.length);
    },

    /**
     * Places named photos at exact positions and sizes, stacked in the order given (first on top):
     * for nested/embedded compositions. Height follows the photo's natural aspect when omitted.
     */
    place: (
      id: string,
      placements: Array<{ photo: number; x: number; y: number; width: number; height?: number }>,
    ) => {
      const workspace = workspaceOf(id);
      if (workspace.isLocked) {
        throw new Error('The workspace is locked');
      }
      if (!Array.isArray(placements) || placements.length === 0) {
        throw new Error('Give a list of { photo, x, y, width, height? }');
      }
      const images = imagesOf(workspace);
      if (images.length === 0) {
        throw new Error('It has no photos');
      }
      const poses: Record<string, Rect> = {};
      const topDown: string[] = [];
      for (const p of placements) {
        if (!p || typeof p !== 'object') {
          throw new Error('Each placement must be { photo, x, y, width, height? }');
        }
        const photo = numberOf(p.photo, 'photo', 1, images.length);
        if (!Number.isInteger(photo)) {
          throw new Error('photo must be a whole number');
        }
        const item = images[photo - 1];
        if (poses[item.id] !== undefined) {
          throw new Error(`Photo ${photo} is listed more than once`);
        }
        const width = numberOf(p.width, 'width', 1, 1e7);
        const height =
          p.height !== undefined ? numberOf(p.height, 'height', 1, 1e7) : width / item.imageAspect;
        poses[item.id] = {
          x: numberOf(p.x, 'x', -1e7, 1e7),
          y: numberOf(p.y, 'y', -1e7, 1e7),
          width,
          height,
        };
        topDown.push(item.id);
      }
      workspace.arrange(poses, topDown);
      return topDown.length;
    },

    /**
     * Groups named photos into a labelled layer group (locked by default so clicking any member
     * preserves internal layering). Photos are specified by 1-based number.
     */
    group: (id: string, name: string, photos: number[], options: { lock?: boolean } = {}) => {
      const workspace = workspaceOf(id);
      if (workspace.isLocked) {
        throw new Error('The workspace is locked');
      }
      const trimmed = String(name ?? '').trim();
      if (trimmed.length === 0) {
        throw new Error('Give a group name');
      }
      const images = imagesOf(workspace);
      if (images.length === 0) {
        throw new Error('It has no photos');
      }
      if (!Array.isArray(photos) || photos.length < 2) {
        throw new Error('Grouping takes two photos or more');
      }
      const ids: string[] = [];
      const seen = new Set<string>();
      for (const raw of photos) {
        const photo = numberOf(raw, 'photo', 1, images.length);
        if (!Number.isInteger(photo)) {
          throw new Error('photo must be a whole number');
        }
        const item = images[photo - 1];
        if (!seen.has(item.id)) {
          seen.add(item.id);
          ids.push(item.id);
        }
      }
      if (ids.length < 2) {
        throw new Error('Grouping takes two distinct photos or more');
      }
      workspace.selectMany(ids, false);
      const created = workspace.groupSelection(trimmed);
      workspace.clearSelection();
      if (created === undefined) {
        throw new Error('Could not create group');
      }
      if (options.lock === false) {
        workspace.toggleGroupLock(created.id);
      }
      return { name: created.name, count: ids.length, isLocked: options.lock !== false };
    },

    /**
     * Duplicates named photos on the workspace (bypassing locked-group selection expansion, leaving
     * copies ungrouped) and returns their new 1-based photo numbers in the exact order requested.
     */
    copy: (id: string, photos: number[]) => {
      const workspace = workspaceOf(id);
      if (workspace.isLocked) {
        throw new Error('The workspace is locked');
      }
      const images = imagesOf(workspace);
      if (images.length === 0) {
        throw new Error('It has no photos');
      }
      if (!Array.isArray(photos) || photos.length === 0) {
        throw new Error('Give a list of photo numbers to copy');
      }
      const requested: WorkspaceImageItem[] = [];
      const uniqueIds = new Set<string>();
      for (const raw of photos) {
        const photo = numberOf(raw, 'photo', 1, images.length);
        if (!Number.isInteger(photo)) {
          throw new Error('photo must be a whole number');
        }
        const item = images[photo - 1];
        if (uniqueIds.has(item.id)) {
          throw new Error(`Photo ${photo} is listed more than once`);
        }
        uniqueIds.add(item.id);
        requested.push(item);
      }
      const beforeIds = new Set(images.map((item) => item.id));
      workspace.duplicateItems(uniqueIds, { x: 0, y: 0 });
      workspace.clearSelection();
      const afterImages = imagesOf(workspace);
      const created = afterImages
        .map((item, idx) => ({ item, n: idx + 1 }))
        .filter(({ item }) => !beforeIds.has(item.id));
      // duplicateItems appends copies in ascending z-order of the chosen originals: map 1-to-1 back to caller order
      const byZ = [...requested].sort((a, b) => a.z - b.z);
      const idToCopyNum = new Map<string, number>();
      byZ.forEach((src, idx) => {
        idToCopyNum.set(src.id, created[idx].n);
      });
      return requested.map((src) => idToCopyNum.get(src.id)!);
    },

    /**
     * Metadata for photo layers on the workspace (basename only, never a disk path): number,
     * stable fileId, filename, dateCreated, aspect, bounds, group name, and whether it is a copy.
     * Optional filter: `{ month?, orientation?: 'landscape' | 'portrait' | 'square', group?, originalsOnly? }`.
     */
    photosInfo: async (
      id: string,
      filter?: {
        month?: number | string;
        orientation?: 'landscape' | 'portrait' | 'square';
        group?: string;
        originalsOnly?: boolean;
      },
    ) => {
      if (filter !== undefined) {
        requireObject(filter, 'filter');
        if (
          filter.orientation !== undefined &&
          filter.orientation !== 'landscape' &&
          filter.orientation !== 'portrait' &&
          filter.orientation !== 'square'
        ) {
          throw new Error('orientation must be "landscape", "portrait", or "square"');
        }
      }
      const workspace = workspaceOf(id);
      const images = imagesOf(workspace);
      const prepared = workspaceStore.imagesOf(workspace)?.sources;
      const missingIds = images
        .map((item) => item.fileId)
        .filter((fileId) => prepared?.get(fileId) === undefined);
      const fetched =
        missingIds.length > 0
          ? await workspaceStore.fetchImageSources([...new Set(missingIds)])
          : undefined;
      const groupNames = new Map(workspace.groupsInUse.map((g) => [g.id, g.name]));
      const seenFiles = new Set<string>();
      const rows = images.map((item, i) => {
        const isCopy = seenFiles.has(item.fileId);
        seenFiles.add(item.fileId);
        const source = prepared?.get(item.fileId) ?? fetched?.get(item.fileId);
        const created =
          source?.file.dateCreated instanceof Date ? source.file.dateCreated : undefined;
        return {
          publicRow: {
            n: i + 1,
            fileId: item.fileId,
            name: source?.name,
            dateCreated: created?.toISOString(),
            aspect: Math.round(item.imageAspect * 1000) / 1000,
            width: Math.round(item.width * 10) / 10,
            height: Math.round(item.height * 10) / 10,
            x: Math.round(item.x * 10) / 10,
            y: Math.round(item.y * 10) / 10,
            group: item.groupId !== undefined ? groupNames.get(item.groupId) : undefined,
            isCopy,
          },
          month: created !== undefined ? created.getMonth() + 1 : undefined,
          ym:
            created !== undefined
              ? `${created.getFullYear()}-${String(created.getMonth() + 1).padStart(2, '0')}`
              : undefined,
        };
      });
      return rows
        .filter(({ publicRow: row, month, ym }) => {
          if (filter?.originalsOnly === true && row.isCopy) {
            return false;
          }
          if (filter?.group !== undefined && row.group !== filter.group) {
            return false;
          }
          if (filter?.orientation !== undefined) {
            if (filter.orientation === 'landscape' && row.aspect <= 1.05) {
              return false;
            }
            if (filter.orientation === 'portrait' && row.aspect >= 0.95) {
              return false;
            }
            if (filter.orientation === 'square' && (row.aspect < 0.95 || row.aspect > 1.05)) {
              return false;
            }
          }
          if (filter?.month !== undefined) {
            if (typeof filter.month === 'number') {
              if (month !== filter.month) {
                return false;
              }
            } else {
              const mStr = String(filter.month).trim();
              if (/^\d{1,2}$/.test(mStr)) {
                if (month !== Number(mStr)) {
                  return false;
                }
              } else if (ym !== mStr) {
                return false;
              }
            }
          }
          return true;
        })
        .map(({ publicRow }) => publicRow);
    },

    /** Removes named photo layers from the workspace (never touches files on disk) */
    deleteItems: (id: string, photos: number[]) => {
      const workspace = workspaceOf(id);
      if (workspace.isLocked) {
        throw new Error('The workspace is locked');
      }
      const images = imagesOf(workspace);
      if (images.length === 0) {
        throw new Error('It has no photos');
      }
      if (!Array.isArray(photos) || photos.length === 0) {
        throw new Error('Give a list of photo numbers to delete');
      }
      const ids = new Set<string>();
      for (const raw of photos) {
        const photo = numberOf(raw, 'photo', 1, images.length);
        if (!Number.isInteger(photo)) {
          throw new Error('photo must be a whole number');
        }
        ids.add(images[photo - 1].id);
      }
      workspace.removeItems(ids);
      return { removed: ids.size };
    },

    /** Ungroups a named layer group on the workspace without deleting its layers */
    ungroup: (id: string, name: string) => {
      const workspace = workspaceOf(id);
      if (workspace.isLocked) {
        throw new Error('The workspace is locked');
      }
      const trimmed = String(name ?? '').trim();
      const group = workspace.groupsInUse.find((g) => g.name === trimmed);
      if (group === undefined) {
        throw new Error(`No such group: ${trimmed}`);
      }
      workspace.ungroup(group.id);
      return { ungrouped: group.name };
    },

    /** Deletes a workspace (never touches photo files on disk) */
    deleteWorkspace: async (id: string) => {
      const workspace = workspaceOf(id);
      const { name } = workspace;
      uiStore.closeWorkspaceTab(workspace);
      await workspaceStore.remove(workspace);
      return { deleted: name };
    },

    /**
     * Its photos along a path to pan over (`photoPath`), right of everything else and out of its way, as
     * high as they are now, each leg over the ones after it: one change to undo. Where the camera starts, and each leg with the frame at
     * its end and the photos to hide before it begins, by number
     */
    path: (id: string, seed: number, gap = 18, how: { turns?: 'random' | 'loop' } = {}) => {
      const workspace = workspaceOf(id);
      const video = videoOf(workspace);
      const items = workspace.items.slice();
      const images = imagesOf(workspace);
      const heights = images.map((item) => item.height).sort((a, b) => a - b);
      const rowHeight = heights[Math.floor(heights.length / 2)];
      const everything = boundsOf(items);
      const rest = boundsOf(items.filter((item) => item.kind !== 'image'));
      if (everything === undefined || images.length < 2 || workspace.isLocked) {
        throw new Error('A path takes two photos or more, on a workspace that is not locked');
      }
      const path = photoPath(
        images.map((item) => ({ id: item.id, aspect: item.width / item.height })),
        {
          origin: { x: everything.x + everything.width + rowHeight * 2, y: everything.y },
          rowHeight,
          aspect: video.width / video.height,
          gap: Math.min(MAX_GAP, Math.max(0, Number(gap))),
          seed: Number(seed),
          avoid: rest !== undefined ? [rest] : [],
          turns: how.turns === 'loop' ? 'loop' : 'random',
        },
      );
      // Each leg over the ones after it: a photo laid where another was before stays under it until the
      // one before is hidden
      workspace.arrange(
        Object.fromEntries(path.places),
        path.legs.flatMap((leg) => leg.photos),
      );
      const photoNumber = (photo: string) => images.findIndex((item) => item.id === photo) + 1;
      const rounded = (rect: Rect) =>
        [rect.x, rect.y, rect.width, rect.height].map((n) => Math.round(n * 10) / 10);
      return {
        start: rounded(path.start),
        legs: path.legs.map((leg) => ({
          direction: leg.direction,
          photos: leg.photos.map(photoNumber),
          hides: leg.hides.map(photoNumber),
          frame: rounded(leg.frame),
        })),
      };
    },

    /**
     * The photos extended into a wall: copies of them in `columns` columns to each side of the block, and
     * `above` and `below` it, in pixels of the workspace; never next to a copy of their own photo. Added after
     * the photos, so their numbers come next and the others stay as they are. One change to undo. Its counts
     * and the bounds of the workspace then
     */
    extend: (
      id: string,
      options: { columns?: number; above?: number; below?: number; seed?: number } = {},
    ) => {
      const workspace = workspaceOf(id);
      if (workspace.isLocked) {
        throw new Error('It is locked');
      }
      const copies = workspace.extend({
        columns: numberOf(options.columns ?? 6, 'columns', 1, 40),
        above: numberOf(options.above ?? 4000, 'above', 0, 100000),
        below: numberOf(options.below ?? 4000, 'below', 0, 100000),
        seed: Number(options.seed ?? 1),
      });
      if (copies === 0) {
        throw new Error('No copy fits beside the photos');
      }
      const bounds = boundsOf(workspace.items.slice())!;
      return {
        copies,
        files: workspace.fileIds.length,
        bounds: [bounds.x, bounds.y, bounds.width, bounds.height].map(Math.round),
      };
    },

    /** The same arrangement, its photos in another order */
    shuffle: (id: string, seed: number) => {
      const workspace = workspaceOf(id);
      workspace.selectMany(
        imagesOf(workspace).map((item) => item.id),
        false,
      );
      const isShuffled = workspace.shuffleSelection(Number(seed));
      workspace.clearSelection();
      if (!isShuffled) {
        throw new Error('Arrange it first (or it is locked)');
      }
      return 'shuffled';
    },

    /** A title over the photos, a line under it, and a sheet behind everything (`addTitle`) */
    title: (
      id: string,
      text: string,
      line = '',
      colors: { title?: string; sheet?: string } = {},
    ) => {
      if (!workspaceOf(id).addTitle(String(text), String(line), colors)) {
        throw new Error('No photos to put a title over (or it is locked)');
      }
      return 'titled';
    },

    /** The video, started if it has none, in a format (9:16, 4:5, 1:1, 16:9), framing everything */
    video: (id: string, format = '9:16') => {
      const workspace = workspaceOf(id);
      if (workspace.video === undefined) {
        workspace.startVideo(
          boundsOf(workspace.items.slice()) ?? { x: 0, y: 0, width: 1080, height: 1920 },
        );
      }
      const size = VIDEO_FORMATS.find((f) => f.name.includes(`(${format})`));
      if (size === undefined) {
        throw new Error('The format is 9:16, 4:5, 1:1 or 16:9');
      }
      workspace.setVideoSize(size);
      workspace.fitVideoFrame();
      return { width: size.width, height: size.height };
    },

    /** The workspace as it is arranged now, as the next layout of its video */
    layout: (id: string) => {
      const workspace = workspaceOf(id);
      if (workspace.video === undefined) {
        throw new Error('Start its video first');
      }
      workspace.clearBlockSelection();
      workspace.addLayout();
      workspace.clearBlockSelection();
      return workspace.video.layouts.length;
    },

    music: async (id: string, file: string) => {
      const music = await workspaceStore.addMusic(workspaceOf(id), file);
      workspaceOf(id).clearBlockSelection();
      return { song: music.name, bpm: Math.round(music.bpm) };
    },

    /**
     * A sound effect (a name `effects` lists) starting at `at` seconds of the video, at `volume` (0 to 1.5):
     * one change to undo. Its number, as `timeline` gives it
     */
    sound: async (id: string, file: string, at: number, changes: { volume?: number } = {}) => {
      const workspace = workspaceOf(id);
      videoOf(workspace);
      const sound = await workspaceStore.addSound(
        workspace,
        file,
        numberOf(at, 'at', 0, 3600),
        numberOf(changes.volume ?? SOUND_VOLUME, 'volume', 0, MAX_SOUND_VOLUME),
      );
      return numberOfSound(videoOf(workspace), sound.id);
    },

    /** Where the video ends, in seconds; nothing: at the end of its camera again */
    end: (id: string, seconds?: number) => {
      const workspace = workspaceOf(id);
      if (workspace.video === undefined) {
        throw new Error('Start its video first');
      }
      workspace.setVideoEnd(
        seconds === undefined ? undefined : numberOf(seconds, 'The end', 1, 3600),
      );
      return videoLength(workspace.video);
    },

    /** A wave through its photos on every swell of its song (`wavesToTheMusic`); how many */
    waves: (id: string, strength = 1) => {
      const workspace = workspaceOf(id);
      if (workspace.video?.music?.swells === undefined) {
        throw new Error('Give it a song first (songs added before waves existed: add it again)');
      }
      return workspace.wavesToTheMusic(Math.min(3, Math.max(0, Number(strength))));
    },

    edit: (id: string, style: EditStyle, seed: number) => {
      const workspace = workspaceOf(id);
      if (!['cuts', 'flow', 'mixed'].includes(style)) {
        throw new Error('The style is cuts, flow or mixed');
      }
      workspace.cutToTheBeat(style, Number(seed));
      return commands.state(id);
    },

    /** Saved into `folder` (given by the main process: demo/), as a new file; where it went + fps */
    save: async (id: string, size: VideoSize, folder: string) => {
      const workspace = workspaceOf(id);
      await ready(workspace);
      const fps = workspace.video?.fps ?? 30;
      const result = await workspaceStore.saveVideo(workspace, {
        name: workspace.name,
        folder,
        size,
      });
      if ('saved' in result) {
        return { path: result.saved, fps };
      }
      throw new Error('error' in result ? result.error : 'It was stopped');
    },

    /** Fast range-limited preview MP4 (`from`..`to` seconds) into `folder` (demo/) for checking transitions in motion */
    clip: async (id: string, from: number, to: number, size: VideoSize, folder: string) => {
      const workspace = workspaceOf(id);
      const video = videoOf(workspace);
      const maxLen = videoLength(video);
      const startSec = numberOf(from, 'from', 0, Math.max(0, maxLen - 0.1));
      const endSec = numberOf(to, 'to', startSec + 0.1, Math.max(startSec + 0.1, maxLen + 0.1));
      await ready(workspace);
      const tagLabel = `${Math.round(startSec * 10) / 10}s-${Math.round(endSec * 10) / 10}s`;
      const result = await workspaceStore.saveVideo(workspace, {
        name: `${workspace.name} clip ${tagLabel}`,
        folder,
        size,
        range: { from: startSec, to: endSec },
      });
      if ('saved' in result) {
        return result.saved;
      }
      throw new Error('error' in result ? result.error : 'It was stopped');
    },

    /** Detected BPM, beat/bar timestamps, and swells of the workspace's song in video time */
    beats: (id: string) => {
      const workspace = workspaceOf(id);
      const video = videoOf(workspace);
      const { music } = video;
      if (music === undefined) {
        throw new Error('Give it a song first');
      }
      const round2 = (n: number) => Math.round(n * 100) / 100;
      const len = videoLength(video);
      const allBeats = videoBeats(video)
        .filter((t) => t >= 0 && t <= Math.max(len, music.duration))
        .map(round2);
      const bars = allBeats.filter((_, idx) => idx % 4 === 0);
      const swells = videoSwells(video)
        .filter((t) => t >= 0 && t <= Math.max(len, music.duration))
        .map(round2);
      const beatLength = music.bpm > 0 ? round2(60 / music.bpm) : undefined;
      const barLength = music.bpm > 0 ? round2(240 / music.bpm) : undefined;
      return {
        song: music.name,
        bpm: Math.round(music.bpm),
        beatLength,
        barLength,
        start: round2(music.start),
        trim: round2(music.trim),
        duration: round2(music.duration),
        videoLength: round2(len),
        beats: allBeats,
        bars,
        swells,
      };
    },

    /** Curated list of display/editorial/sans/serif/mono fonts installed and renderable on this machine */
    fonts: () => {
      const candidates = [
        'Bahnschrift',
        'Segoe UI',
        'Segoe UI Variable',
        'Franklin Gothic Medium',
        'Impact',
        'Century Gothic',
        'Trebuchet MS',
        'Georgia',
        'Garamond',
        'Palatino Linotype',
        'Bodoni MT',
        'Baskerville Old Face',
        'Rockwell',
        'Gill Sans MT',
        'Candara',
        'Corbel',
        'Calibri',
        'Consolas',
        'Courier New',
        'Arial Black',
        'Helvetica Neue',
        'Avenir Next',
        'Futura',
        'Inter',
        'Montserrat',
        'Bebas Neue',
        'Playfair Display',
        'Oswald',
        'Space Grotesk',
        'DM Sans',
      ];
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d')!;
      const probe = 'mmmmmmmmmmlli1234567890W';
      const baseWidths = ['monospace', 'sans-serif', 'serif'].map((base) => {
        ctx.font = `700 48px ${base}`;
        return ctx.measureText(probe).width;
      });
      const available = candidates.filter((family) => {
        return ['monospace', 'sans-serif', 'serif'].some((base, idx) => {
          ctx.font = `700 48px "${family}", ${base}`;
          return Math.abs(ctx.measureText(probe).width - baseWidths[idx]) > 0.5;
        });
      });
      return {
        defaultFont: TEXT_FONT_FAMILY,
        defaultWeight: TEXT_FONT_WEIGHT,
        available,
      };
    },

    /** Moments of its video side by side, small (`width`: 120 to 1080): a JPEG as data, to look at */
    picture: async (id: string, times: number[], options: { width?: number } = {}) => {
      const workspace = workspaceOf(id);
      const { video } = workspace;
      if (video === undefined || !Array.isArray(times) || times.length === 0) {
        throw new Error('It needs a video and the times to show');
      }
      if (times.length > MAX_PICTURE_TIMES) {
        throw new Error(`At most ${MAX_PICTURE_TIMES} times: four rows of eight`);
      }
      return paintFrames(
        workspace,
        video,
        cellOf(video, widthOf(options.width, PICTURE_WIDTH)),
        times.map((time) => numberOf(time, 'A time', 0, 3600)),
      );
    },

    /**
     * The cuts of its video side by side, as a JPEG (as data): the first frame, then for each cut the last
     * moment of the shot before and the arrival of the next, each labelled `n|n+1` with its time, then the
     * last frame. 32 moments at most: `from` (a shot number) starts a page
     */
    cuts: async (id: string, options: { width?: number; from?: number } = {}) => {
      const workspace = workspaceOf(id);
      const video = videoOf(workspace);
      if (video.camera.length === 0) {
        throw new Error('It has no shots');
      }
      const from = numberOf(options.from ?? 1, 'from', 1, video.camera.length);
      const cell = cellOf(video, widthOf(options.width, SHEET_WIDTH));
      const moments = cutMoments(video.camera, video.fps, videoLength(video), from);
      return paintFrames(
        workspace,
        video,
        cell,
        moments.map((moment) => moment.time),
        (context) => {
          context.font = 'bold 16px sans-serif';
          moments.forEach((moment, i) =>
            tag(
              context,
              `${moment.label}  ${moment.time.toFixed(2)} s`,
              (i % 8) * cell.width + 6,
              Math.floor(i / 8) * cell.height + 6,
            ),
          );
        },
      );
    },

    /**
     * Each photo alone and whole, fitted into a square cell (letterboxed on black), numbered as `timeline`
     * numbers them: to judge focus, subject and light before choosing shots. As a JPEG (as data); 32 to a
     * sheet, `from` a photo number starts a page. With `grid: true`, draws a 0.1-step coordinate grid over
     * each photo so `[fx, fy]` portal/subject points can be read in one look.
     */
    contact: async (
      id: string,
      options: {
        width?: number;
        from?: number;
        grid?: boolean;
        photos?: number[];
        month?: number | string;
        orientation?: 'landscape' | 'portrait' | 'square';
        group?: string;
      } = {},
    ) => {
      requireObject(options, 'options');
      const workspace = workspaceOf(id);
      const photos = imagesOf(workspace);
      if (photos.length === 0) {
        throw new Error('It has no photos');
      }
      const cell = widthOf(options.width, SHEET_WIDTH);
      const showGrid = options.grid === true;
      // Each file once, under the number its first item has: the copies of a wall are left out
      const numbers = new Map(photos.map((item, i): [string, number] => [item.id, i + 1]));
      let page: Array<{ item: WorkspaceImageItem; n: number }>;
      if (Array.isArray(options.photos) && options.photos.length > 0) {
        const picked = [...new Set(options.photos.map((n) => numbered(photos, n, 'photo')))];
        page = picked
          .slice(0, MAX_CONTACT_PHOTOS)
          .map((item) => ({ item, n: numbers.get(item.id)! }));
      } else if (
        options.month !== undefined ||
        options.orientation !== undefined ||
        options.group !== undefined
      ) {
        const matched = (await commands.photosInfo(id, {
          month: options.month,
          orientation: options.orientation,
          group: options.group,
          originalsOnly: true,
        })) as Array<{ n: number }>;
        const first = numberOf(options.from ?? 1, 'from', 1, photos.length);
        page = matched
          .filter((row) => row.n >= first)
          .slice(0, MAX_CONTACT_PHOTOS)
          .map((row) => ({ item: photos[row.n - 1], n: row.n }));
      } else {
        const first = numberOf(options.from ?? 1, 'from', 1, photos.length);
        page = originalsOf(photos)
          .map((item) => ({ item, n: numbers.get(item.id)! }))
          .filter(({ n }) => n >= first)
          .slice(0, MAX_CONTACT_PHOTOS);
      }
      if (page.length === 0) {
        throw new Error('No photo from that number on');
      }
      const { images } = await ready(workspace);
      const sheet = document.createElement('canvas');
      sheet.width = cell * Math.min(8, page.length);
      sheet.height = cell * Math.ceil(page.length / 8);
      const context = sheet.getContext('2d')!;
      for (const [i, { item, n }] of page.entries()) {
        const x = (i % 8) * cell;
        const y = Math.floor(i / 8) * cell;
        context.fillStyle = '#000000';
        context.fillRect(x, y, cell, cell);
        const source = images.sources.get(item.fileId);
        if (source !== undefined) {
          try {
            const bitmap = await decodeAt(source, cell, true);
            try {
              const scale = Math.min(cell / bitmap.width, cell / bitmap.height);
              const width = bitmap.width * scale;
              const height = bitmap.height * scale;
              const imgX = x + (cell - width) / 2;
              const imgY = y + (cell - height) / 2;
              context.drawImage(bitmap, imgX, imgY, width, height);
              if (showGrid) {
                context.save();
                context.lineWidth = 1;
                for (let step = 1; step < 10; step++) {
                  const frac = step / 10;
                  const major = step % 2 === 0;
                  context.strokeStyle = major
                    ? 'rgba(255, 255, 255, 0.35)'
                    : 'rgba(255, 255, 255, 0.14)';
                  const gx = imgX + frac * width;
                  const gy = imgY + frac * height;
                  context.beginPath();
                  context.moveTo(gx, imgY);
                  context.lineTo(gx, imgY + height);
                  context.moveTo(imgX, gy);
                  context.lineTo(imgX + width, gy);
                  context.stroke();
                  if (major) {
                    context.font = '10px sans-serif';
                    context.fillStyle = 'rgba(0, 0, 0, 0.65)';
                    context.fillRect(gx - 9, imgY + height - 12, 18, 12);
                    context.fillRect(imgX + 1, gy - 6, 18, 12);
                    context.fillStyle = '#ffffff';
                    context.textAlign = 'center';
                    context.textBaseline = 'bottom';
                    context.fillText(`.${step}`, gx, imgY + height);
                    context.textAlign = 'left';
                    context.textBaseline = 'middle';
                    context.fillText(`.${step}`, imgX + 3, gy);
                  }
                }
                context.restore();
              }
            } finally {
              bitmap.close();
            }
          } catch (e) {
            console.error(
              'Could not decode a photo for the contact sheet',
              source.file.absolutePath,
              e,
            );
          }
        }
        context.font = 'bold 18px sans-serif';
        tag(context, String(n), x + 6, y + 6);
      }
      return sheet.toDataURL('image/jpeg', 0.8);
    },

    /**
     * Measures pixel continuity across every `cut` boundary (and `end|start` when `loop: true`),
     * returning RMSE and max channel delta per seam plus an optional side-by-side comparison sheet.
     */
    verifySeams: async (
      id: string,
      options: { loop?: boolean; width?: number; sheet?: boolean } = {},
    ) => {
      const workspace = workspaceOf(id);
      const video = videoOf(workspace);
      if (video.camera.length === 0) {
        throw new Error('It has no shots');
      }
      const pairs = seamPairs(video.camera, videoLength(video), options.loop === true);
      if (pairs.length === 0) {
        return { seams: [], allSeamless: true };
      }
      const cell = cellOf(video, widthOf(options.width, 240));
      const { images } = await ready(workspace);
      const items = drawingOrder(workspace.items.slice());
      const decoded = await VideoImages.prepare(video, items, images.sources, cell.width, false);
      try {
        const { surface } = await ready(workspace);
        const canvasA = document.createElement('canvas');
        canvasA.width = cell.width;
        canvasA.height = cell.height;
        const ctxA = canvasA.getContext('2d', { willReadFrequently: true })!;
        const paintA = new WorkspacePainter(ctxA, surface.viewport);

        const canvasB = document.createElement('canvas');
        canvasB.width = cell.width;
        canvasB.height = cell.height;
        const ctxB = canvasB.getContext('2d', { willReadFrequently: true })!;
        const paintB = new WorkspacePainter(ctxB, surface.viewport);

        const wantSheet = options.sheet === true;
        const cols = Math.min(4, pairs.length);
        const rows = Math.ceil(pairs.length / 4);
        const sheetCanvas = wantSheet ? document.createElement('canvas') : undefined;
        let sheetCtx: CanvasRenderingContext2D | undefined;
        if (sheetCanvas !== undefined) {
          sheetCanvas.width = cell.width * 2 * cols;
          sheetCanvas.height = cell.height * rows;
          sheetCtx = sheetCanvas.getContext('2d')!;
        }

        const seams = pairs.map((pair, idx) => {
          drawFrame(paintA, cell, video, items, decoded, pair.before);
          drawFrame(paintB, cell, video, items, decoded, pair.after);
          const diff = pixelDiff(
            ctxA.getImageData(0, 0, cell.width, cell.height).data,
            ctxB.getImageData(0, 0, cell.width, cell.height).data,
          );
          if (sheetCtx !== undefined) {
            const sx = (idx % 4) * cell.width * 2;
            const sy = Math.floor(idx / 4) * cell.height;
            sheetCtx.drawImage(canvasA, sx, sy);
            sheetCtx.drawImage(canvasB, sx + cell.width, sy);
            sheetCtx.font = 'bold 14px sans-serif';
            tag(sheetCtx, `${pair.label}  rmse=${diff.rmse}`, sx + 6, sy + 6);
          }
          return {
            seam: pair.label,
            at: Math.round(pair.after * 100) / 100,
            ...diff,
          };
        });
        return {
          seams,
          allSeamless: seams.every((s) => s.seamless),
          ...(sheetCanvas !== undefined ? { sheet: sheetCanvas.toDataURL('image/jpeg', 0.8) } : {}),
        };
      } finally {
        decoded.close();
      }
    },

    /**
     * Everything at a moment of the video (the start: 0), each photo with its number on it and the shot of
     * that moment outlined: a JPEG as data, to choose photos by number
     */
    photos: async (id: string, time = 0) => {
      const workspace = workspaceOf(id);
      const video = videoOf(workspace);
      const moment = numberOf(time, 'The time', 0, 3600);
      const places = placesAt(workspace, moment);
      const { frame: shot } = stateAt(video, workspace.items.slice(), moment);
      const area = boundsOf([...places.at.values(), shot]);
      if (area === undefined) {
        throw new Error('Nothing in the video at that moment');
      }
      const frame = frameAround(area, area.width / area.height, 0.02);
      const cell = {
        width: PHOTOS_WIDTH,
        height: Math.round((PHOTOS_WIDTH * frame.height) / frame.width),
      };
      const scale = cell.width / frame.width;
      const onSheet = (rect: Rect) => ({
        x: (rect.x - frame.x) * scale,
        y: (rect.y - frame.y) * scale,
        width: rect.width * scale,
        height: rect.height * scale,
      });
      // The whole of it, without the camera, and every photo seen (none still to come in)
      const overview: VideoProject = { ...video, camera: [], motions: [], frame };
      return paintFrames(workspace, overview, cell, [moment], (context) => {
        context.lineWidth = 3;
        context.strokeStyle = '#ffd400';
        const s = onSheet(shot);
        context.strokeRect(s.x, s.y, s.width, s.height);
        context.font = 'bold 18px sans-serif';
        places.photos.forEach((photo, i) => {
          const place = places.at.get(photo);
          if (place !== undefined) {
            const p = onSheet(place);
            const subject = places.subjects?.get(photo);
            if (subject !== undefined) {
              context.beginPath();
              context.arc(
                (subject.x - frame.x) * scale,
                (subject.y - frame.y) * scale,
                12,
                0,
                2 * Math.PI,
              );
              context.strokeStyle = '#00e5ff';
              context.stroke();
            }
            const label = String(i + 1);
            const width = context.measureText(label).width + 10;
            tag(context, label, p.x + p.width / 2 - width / 2, p.y + p.height / 2 - 12);
          }
        });
      });
    },

    /**
     * Every shot, layout and motion of its video, numbered, with what they do: what the edits change.
     * Optional filter: `{ summary?: boolean, kind?: string, at?: number, tag?: string }`.
     */
    timeline: (
      id: string,
      options: { summary?: boolean; kind?: string; at?: number; tag?: string } = {},
    ) => {
      requireObject(options, 'options');
      const workspace = workspaceOf(id);
      const video = videoOf(workspace);
      const summary = options.summary === true;
      const allPlaces = placesAt(workspace, 0);
      const shotStarts = startsOf(video.camera);
      const layoutStarts = startsOf(video.layouts);
      const images = imagesOf(workspace);
      // A copy has the shape of its photo: each file's first item stands for it
      const photosOf = new Set(originalsOf(images));
      const shaped = (isWide: boolean) =>
        images.flatMap((item, i) =>
          photosOf.has(item) && item.imageAspect > 1 === isWide ? [i + 1] : [],
        );
      const beat =
        video.music !== undefined && video.music.bpm > 0 ? 60 / video.music.bpm : undefined;
      const found = video.camera.map((stop, i) => {
        const places = placesAt(workspace, middleOfShot(video, i));
        const arrived = placesAt(workspace, shotStarts[i] + arrivalTimeOf(stop));
        const shown = places.photos.filter((photo) => {
          const place = places.at.get(photo);
          return place !== undefined && isMiddleIn(place, stop.frame);
        });
        const textsOf = (p: Places) => p.texts.flatMap((text) => p.at.get(text) ?? []);
        const subjectOfShown = shown.length === 1 ? places.subjects?.get(shown[0]) : undefined;
        return {
          row: {
            n: i + 1,
            at: tenths(shotStarts[i]),
            length: tenths(stop.length),
            arrival: stop.arrival,
            arrivalTime: tenths(stop.arrivalTime),
            stay: stop.stay,
            easing: stop.easing,
            ...(stop.lockToLayer !== undefined
              ? { lockedTo: allPlaces.photos.indexOf(stop.lockToLayer) + 1 || undefined }
              : {}),
            ...(stop.tag !== undefined ? { tag: stop.tag } : {}),
            ...(summary ? { showsCount: shown.length } : { shows: photoNumbers(places, shown) }),
            frame: [stop.frame.x, stop.frame.y, stop.frame.width, stop.frame.height].map(
              Math.round,
            ),
          },
          facts: {
            n: i + 1,
            length: stop.length,
            shows: shown.map((photo) => places.photos.indexOf(photo) + 1),
            showsText: textsOf(places).some((text) => isMiddleIn(text, stop.frame)),
            textsCutOff: [...textsOf(places), ...textsOf(arrived)].some((text) =>
              isTextCutOff(text, stop.frame),
            ),
            subjectOutside: subjectOfShown !== undefined && !isPointIn(subjectOfShown, stop.frame),
            isBridge: isBridgeShot(stop),
          },
        };
      });
      const filterAt = options.at !== undefined ? numberOf(options.at, 'at', 0, 3600) : undefined;
      const shotRows = found
        .map((shot) => shot.row)
        .filter((row) => (options.tag !== undefined ? row.tag === options.tag : true));
      const motionRows = video.motions
        .map((motion, i) => ({
          n: i + 1,
          kind: motion.kind,
          ...(motion.tag !== undefined ? { tag: motion.tag } : {}),
          at: tenths(motion.start),
          length: tenths(motion.length),
          ...(motion.hold !== undefined && motion.hold > 0 ? { hold: tenths(motion.hold) } : {}),
          strength: tenths(motion.strength),
          speed: tenths(motion.speed),
          stagger: Math.round(motion.stagger * 100) / 100,
          ...(summary
            ? { photoCount: motion.targets.length }
            : { photos: photoNumbers(allPlaces, motion.targets) }),
        }))
        .filter((row) => {
          if (options.kind !== undefined && row.kind !== options.kind) {
            return false;
          }
          if (options.tag !== undefined && row.tag !== options.tag) {
            return false;
          }
          if (filterAt !== undefined && Math.abs(row.at - filterAt) > 0.15) {
            return false;
          }
          return true;
        });
      return {
        length: tenths(videoLength(video)),
        isEndSet: video.end !== undefined,
        fps: video.fps,
        background: video.background,
        photos: allPlaces.photos.length,
        /** The photos by their shape: wider than high, or not */
        ...(summary ? {} : { wide: shaped(true), tall: shaped(false) }),
        shots: shotRows,
        warnings: timelineWarnings(
          found.map((shot) => shot.facts),
          beat,
        ),
        layouts: video.layouts.map((layout, i) => ({
          n: i + 1,
          at: tenths(layoutStarts[i]),
          length: tenths(layout.length),
          transition: tenths(layout.transition),
          easing: layout.easing,
        })),
        motions: motionRows,
        music:
          video.music === undefined
            ? undefined
            : {
                song: video.music.name,
                start: tenths(video.music.start),
                trim: tenths(video.music.trim),
                volume: tenths(video.music.volume),
                bpm: Math.round(video.music.bpm),
              },
        sounds: soundsByTime(video).map((sound, i) => ({
          n: i + 1,
          name: sound.name,
          at: tenths(sound.at),
          length: tenths(sound.duration),
          volume: Math.round(sound.volume * 100) / 100,
        })),
      };
    },

    /**
     * The subject of a photo, as fractions of the whole photo (x from the left, y from the top; 0 to 1): what a
     * shot of it frames on. Without x and y, it is taken away. One change to undo
     */
    subject: (id: string, photo: number, x?: number, y?: number) => {
      const workspace = workspaceOf(id);
      if (workspace.isLocked) {
        throw new Error('It is locked');
      }
      const item = numbered(imagesOf(workspace), photo, 'photo');
      const subject =
        x === undefined && y === undefined
          ? undefined
          : { x: numberOf(x, 'x', 0, 1), y: numberOf(y, 'y', 0, 1) };
      workspace.setSubject(item.id, subject);
      return subject ?? 'removed';
    },

    /** A shot changed (`ShotChanges` in `edits.ts`), by number or `tag`: one change to undo */
    setShot: (id: string, ref: number | string, changes: ShotChanges) => {
      requireObject(changes, 'changes');
      const workspace = workspaceOf(id);
      const stop = resolveBlock(videoOf(workspace).camera, ref, 'shot');
      workspace.rememberVideo();
      changeShot(workspace, stop.id, changes);
      return 'changed';
    },

    /** A new shot after shot `after` (0: the first), of `changes`; the end of the video stays put */
    addShot: (id: string, after: number, changes: ShotChanges = {}) => {
      requireObject(changes, 'changes');
      const workspace = workspaceOf(id);
      const video = videoOf(workspace);
      const at = numberOf(after, 'after', 0, video.camera.length);
      shotSettings(changes);
      workspace.clearBlockSelection();
      workspace.addCameraStop(undefined, at > 0 ? video.camera[at - 1].id : undefined);
      const added = workspace.selectedBlock!.id;
      workspace.clearBlockSelection();
      if (at === 0) {
        workspace.moveBlock('camera', added, 0, true);
      }
      // Adding a stop puts the end on the end of the camera again: the end set by hand stays
      workspace.setVideoEnd(video.end);
      changeShot(workspace, added, changes);
      return { shot: at + 1, shots: videoOf(workspace).camera.length };
    },

    /** A new motion of photos (numbers, or "all") from `start`; then `changes`. Warns if stagger overflows `length` */
    addMotion: (
      id: string,
      kind: string,
      photos: number[] | 'all',
      start: number,
      changes: MotionChanges = {},
    ) => {
      requireObject(changes, 'changes');
      const workspace = workspaceOf(id);
      videoOf(workspace);
      const places = placesAt(workspace, 0);
      const checked = motionChanges({ ...changes, kind, photos, start }, places);
      if (
        checked.kind === undefined ||
        checked.targets === undefined ||
        checked.start === undefined
      ) {
        throw new Error('addMotion <id> <kind> <photos> <start> [changes]');
      }
      workspace.addMotion(checked.kind, checked.targets, checked.start);
      const added = workspace.selectedBlock!.id;
      workspace.clearBlockSelection();
      workspace.changeMotion(added, checked);
      const finalMotion = videoOf(workspace).motions.find((m) => m.id === added)!;
      const span = motionSpanInfo(
        finalMotion.targets.length,
        finalMotion.length,
        finalMotion.stagger,
      );
      return {
        motion: videoOf(workspace).motions.length,
        ...(finalMotion.tag !== undefined ? { tag: finalMotion.tag } : {}),
        ...span,
      };
    },

    /** A motion changed (`MotionChanges` in `edits.ts`), by number or `tag`: one change to undo */
    setMotion: (id: string, ref: number | string, changes: MotionChanges) => {
      requireObject(changes, 'changes');
      const workspace = workspaceOf(id);
      const motion = resolveBlock(videoOf(workspace).motions, ref, 'motion');
      const checked = motionChanges(changes, placesAt(workspace, 0));
      workspace.rememberVideo();
      workspace.changeMotion(motion.id, checked);
      const updated = videoOf(workspace).motions.find((m) => m.id === motion.id)!;
      const span = motionSpanInfo(updated.targets.length, updated.length, updated.stagger);
      return span.warning !== undefined ? { changed: true, ...span } : 'changed';
    },

    /** A layout's length, how long its photos take to glide there, and how: one change to undo */
    setLayout: (
      id: string,
      n: number,
      changes: { length?: number; transition?: number; easing?: string },
    ) => {
      requireObject(changes, 'changes');
      const workspace = workspaceOf(id);
      const layout = numbered(videoOf(workspace).layouts, n, 'layout');
      const { length, transition, easing } = changes;
      if (easing !== undefined && !EASINGS.some((e) => e.easing === easing)) {
        throw new Error(`easing is ${EASINGS.map((e) => e.easing).join(', ')}`);
      }
      workspace.rememberVideo();
      if (length !== undefined) {
        workspace.setBlockLength('layout', layout.id, numberOf(length, 'length', 0.1, 3600));
      }
      workspace.changeLayout(layout.id, {
        ...(transition !== undefined
          ? { transition: numberOf(transition, 'transition', 0, 60) }
          : {}),
        ...(easing !== undefined ? { easing: easing as (typeof EASINGS)[number]['easing'] } : {}),
      });
      return 'changed';
    },

    /**
     * Shots, layouts, motions or sound effects removed: by their numbers, by `tag`, or (motions) every one of a kind,
     * such as "pulse". One change to undo
     */
    remove: (id: string, lane: keyof typeof LANES | 'sound', ...which: (number | string)[]) => {
      const workspace = workspaceOf(id);
      const video = videoOf(workspace);
      if (lane === 'sound') {
        const sounds = soundsByTime(video);
        const ids = [...new Set(which.map((w) => numbered(sounds, w, 'sound').id))];
        if (ids.length === 0) {
          throw new Error('Nothing to remove');
        }
        ids.forEach((soundId, i) => workspace.removeSound(soundId, i > 0));
        return { removed: ids.length };
      }
      if (!Object.prototype.hasOwnProperty.call(LANES, lane)) {
        throw new Error('Remove a shot, layout, motion or sound');
      }
      const blocks: readonly { id: string; kind?: string; tag?: string }[] =
        lane === 'shot' ? video.camera : lane === 'layout' ? video.layouts : video.motions;
      const ids = new Set(
        which.flatMap((w) => {
          if (typeof w === 'string' && !/^\d+$/.test(w)) {
            if (lane === 'motion' && isMotionKind(w)) {
              return video.motions.filter((m) => m.kind === w).map((m) => m.id);
            }
            if (lane === 'shot' || lane === 'motion') {
              const byTag = blocks.filter((b) => b.tag === w).map((b) => b.id);
              if (byTag.length === 0) {
                throw new Error(`No ${lane} with tag "${w}"`);
              }
              return byTag;
            }
          }
          return [numbered(blocks, w, lane).id];
        }),
      );
      if (ids.size === 0) {
        throw new Error('Nothing to remove');
      }
      workspace.clearBlockSelection();
      [...ids].forEach((block, i) => workspace.removeBlock(LANES[lane], block, i > 0));
      return { removed: ids.size };
    },

    /** A shot or a layout put at another place in its row: `n` becomes `to` */
    move: (id: string, lane: 'shot' | 'layout', n: number, to: number) => {
      const workspace = workspaceOf(id);
      const video = videoOf(workspace);
      if (lane !== 'shot' && lane !== 'layout') {
        throw new Error('Move a shot or a layout');
      }
      const blocks: readonly InRow[] = lane === 'shot' ? video.camera : video.layouts;
      const block = numbered(blocks, n, lane);
      workspace.moveBlock(LANES[lane], block.id, numberOf(to, 'to', 1, blocks.length) - 1);
      return 'moved';
    },

    undo: (id: string) => {
      workspaceOf(id).undo();
      return 'undone';
    },

    redo: (id: string) => {
      workspaceOf(id).redo();
      return 'redone';
    },

    /**
     * A sound effect's start (`at`, seconds of the video) and volume (0 to 1.5), by its number as `timeline`
     * gives it: one change to undo. Its number after the change (they are in time order)
     */
    setSound: (id: string, n: number, changes: { at?: number; volume?: number } = {}) => {
      requireObject(changes, 'changes');
      const workspace = workspaceOf(id);
      const video = videoOf(workspace);
      const sound = numbered(soundsByTime(video), n, 'sound');
      const { at, volume } = changes;
      const checked = {
        ...(at !== undefined ? { at: numberOf(at, 'at', 0, 3600) } : {}),
        ...(volume !== undefined
          ? { volume: numberOf(volume, 'volume', 0, MAX_SOUND_VOLUME) }
          : {}),
      };
      workspace.rememberVideo();
      workspace.changeSound(sound.id, checked);
      return numberOfSound(videoOf(workspace), sound.id);
    },

    /** Where its song begins in the video, how much of the song's start is skipped, how loud it is */
    setMusic: (id: string, changes: { start?: number; trim?: number; volume?: number }) => {
      requireObject(changes, 'changes');
      const workspace = workspaceOf(id);
      const { music } = videoOf(workspace);
      if (music === undefined) {
        throw new Error('Give it a song first');
      }
      const { start, trim, volume } = changes;
      workspace.rememberVideo();
      workspace.changeMusic({
        ...(start !== undefined ? { start: numberOf(start, 'start', 0, 3600) } : {}),
        ...(trim !== undefined ? { trim: numberOf(trim, 'trim', 0, music.duration) } : {}),
        ...(volume !== undefined ? { volume: numberOf(volume, 'volume', 0, 1) } : {}),
      });
      const changed = videoOf(workspace).music!;
      return { start: changed.start, trim: changed.trim, volume: changed.volume };
    },

    /** Its frame rate (30, 60), colour behind everything (CSS colour), and optional procedural backdrop */
    setVideo: (
      id: string,
      changes: {
        fps?: number;
        background?: string;
        backdrop?: VideoBackdrop | BackdropKind | null;
      },
    ) => {
      requireObject(changes, 'changes');
      const workspace = workspaceOf(id);
      videoOf(workspace);
      const { fps, background, backdrop } = changes;
      const rate = FRAME_RATES.find((r) => r === Number(fps));
      if (fps !== undefined && rate === undefined) {
        throw new Error(`fps is ${FRAME_RATES.join(' or ')}`);
      }
      if (background !== undefined && !CSS.supports('color', String(background))) {
        throw new Error('background is a CSS colour');
      }
      const parsedBackdrop = backdrop !== undefined ? parseBackdrop(backdrop) : undefined;
      workspace.rememberVideo();
      workspace.setVideoOptions({
        ...(rate !== undefined ? { fps: rate } : {}),
        ...(background !== undefined ? { background: String(background) } : {}),
        ...(parsedBackdrop !== undefined
          ? { backdrop: parsedBackdrop === null ? undefined : parsedBackdrop }
          : {}),
      });
      return 'changed';
    },

    /** Its song, its beats and swells, and its motions in time, as a PNG as data: to look at the timing */
    soundPicture: (id: string, from?: number, to?: number) => {
      const { video } = workspaceOf(id);
      if (video === undefined) {
        throw new Error('Start its video first');
      }
      return soundPicture(
        video,
        from !== undefined ? Number(from) : 0,
        to !== undefined ? Number(to) : undefined,
      );
    },

    state: (id: string) => {
      const workspace = workspaceOf(id);
      const { video } = workspace;
      const kinds = new Map<string, number>();
      video?.motions.forEach((m) => kinds.set(m.kind, (kinds.get(m.kind) ?? 0) + 1));
      return {
        id: workspace.id,
        name: workspace.name,
        photos: workspace.fileIds.length,
        texts: workspace.items.slice().filter((item) => item.kind === 'text').length,
        isLocked: workspace.isLocked,
        video:
          video === undefined
            ? undefined
            : {
                size: `${video.width} × ${video.height}`,
                fps: video.fps,
                length: tenths(videoLength(video)),
                isEndSet: video.end !== undefined,
                frame: [video.frame.x, video.frame.y, video.frame.width, video.frame.height].map(
                  Math.round,
                ),
                layouts: video.layouts.length,
                shots: video.camera.length,
                motions: Object.fromEntries(kinds),
                waveCrests: video.motions
                  .filter((m) => m.kind === 'wave')
                  .map((m) => tenths(crestOf(m))),
                song: video.music?.name,
                bpm: video.music !== undefined ? Math.round(video.music.bpm) : undefined,
                swells: videoSwells(video)
                  .filter((s) => s <= videoLength(video))
                  .map(tenths),
              },
      };
    },

    /**
     * Declaratively builds an entire continuous, zero-pause nested zoom-out reel from a cast list:
     * computes exact cluster splits, creates bridge/loop duplicates safely, places and lock-groups
     * each `Zoom Cluster`, groups unused photos, and writes the constant-velocity camera timeline.
     */
    zoomChain: (
      id: string,
      spec: {
        nodes: Array<{
          photo: number;
          sub?: [number, number];
          portal?: [number, number];
          ratio?: number;
        }>;
        loop?: boolean;
        wideFit?: 'full' | 'fill';
        room?: number;
        zoom?: number;
        speed?: number;
        maxClusterSide?: number;
        clampPortals?: boolean;
        lockShots?: boolean;
        groupUnused?: boolean;
      },
    ) => {
      const workspace = workspaceOf(id);
      if (workspace.isLocked) {
        throw new Error('The workspace is locked');
      }
      const video = videoOf(workspace);
      if (
        !spec ||
        typeof spec !== 'object' ||
        !Array.isArray(spec.nodes) ||
        spec.nodes.length < 2
      ) {
        throw new Error('zoomChain requires { nodes: [{ photo, sub?, portal?, ratio? }, ...] }');
      }
      const images = imagesOf(workspace);
      const seenPhotos = new Set<number>();
      const chainNodes: ZoomChainNode[] = spec.nodes.map((n, i) => {
        const photo = numberOf(n.photo, `nodes[${i}].photo`, 1, images.length);
        if (!Number.isInteger(photo)) {
          throw new Error(`nodes[${i}].photo must be a whole number`);
        }
        if (seenPhotos.has(photo)) {
          throw new Error(`Photo ${photo} appears more than once in nodes`);
        }
        seenPhotos.add(photo);
        const item = images[photo - 1];
        return {
          id: item.id,
          aspect: item.imageAspect,
          sub: n.sub,
          portal: n.portal,
          ratio: n.ratio,
        };
      });

      // Offset Cluster 0 away from existing non-participating items (unused photos & title text)
      const sourceIds = new Set(chainNodes.map((n) => n.id));
      const restBounds = boundsOf(
        workspace.items.slice().filter((item) => !sourceIds.has(item.id)),
      );
      const origin =
        restBounds !== undefined
          ? {
              x: Math.round(restBounds.x + restBounds.width + 5000),
              y: Math.round(restBounds.y),
            }
          : { x: 0, y: 0 };

      const plan = planZoomChain(chainNodes, {
        videoAspect: video.width / video.height,
        loop: spec.loop,
        wideFit: spec.wideFit,
        room: spec.room,
        zoom: spec.zoom,
        speed: spec.speed,
        maxClusterSide: spec.maxClusterSide,
        origin,
        clampPortals: spec.clampPortals,
      });

      // Build the entire updated items list, layerGroups, and camera in memory for ONE atomic undo step
      const originalById = new Map(images.map((item) => [item.id, item]));
      const oldGroups = new Set<string>();
      for (const item of images) {
        if (sourceIds.has(item.id) && item.groupId !== undefined) {
          oldGroups.add(item.groupId);
        }
      }
      let nextItems: WorkspaceItem[] = workspace.items
        .slice()
        .map((item) =>
          item.groupId !== undefined && oldGroups.has(item.groupId)
            ? { ...item, groupId: undefined }
            : item,
        );
      let nextZ = frontZ(nextItems);

      let copiesCreated = 0;
      const newGroups: LayerGroup[] = [];
      const clusterItemIds: string[][] = [];
      const usedItemIds = new Set<string>();
      const layerUpdates = new Map<
        string,
        { rect: Rect; subject: Point; groupId: string | undefined }
      >();
      const topDownIds: string[] = [];

      for (const cluster of plan.clusters) {
        const group: LayerGroup | undefined =
          cluster.layers.length >= 2
            ? { id: generateId(), name: `Zoom Cluster ${cluster.index + 1}`, isLocked: true }
            : undefined;
        if (group !== undefined) {
          newGroups.push(group);
        }
        const ids: string[] = [];
        for (const layer of cluster.layers) {
          let itemId = layer.sourceId;
          if (layer.isCopy) {
            const src = originalById.get(layer.sourceId)!;
            const copyItem: WorkspaceImageItem = {
              ...src,
              id: generateId(),
              groupId: group?.id,
              crop: undefined,
              border: undefined,
              x: layer.rect.x,
              y: layer.rect.y,
              width: layer.rect.width,
              height: layer.rect.height,
              subject: layer.subject,
              z: nextZ++,
            };
            nextItems.push(copyItem);
            itemId = copyItem.id;
            copiesCreated++;
          } else {
            layerUpdates.set(itemId, {
              rect: layer.rect,
              subject: layer.subject,
              groupId: group?.id,
            });
          }
          ids.push(itemId);
          usedItemIds.add(itemId);
          topDownIds.push(itemId);
        }
        clusterItemIds.push(ids);
      }

      nextItems = nextItems.map((item) => {
        const upd = layerUpdates.get(item.id);
        if (upd === undefined || item.kind !== 'image') {
          return item;
        }
        return {
          ...item,
          crop: undefined,
          border: undefined,
          x: upd.rect.x,
          y: upd.rect.y,
          width: upd.rect.width,
          height: upd.rect.height,
          subject: upd.subject,
          groupId: upd.groupId,
        };
      });

      // Stack cluster layers top-down (first layer of each cluster on top of its parent)
      nextItems = [...topDownIds]
        .reverse()
        .reduce((stack, itemId) => moveLayers(stack, new Set([itemId]), 0), nextItems);

      if (spec.groupUnused !== false) {
        const unusedIds = new Set(
          nextItems
            .filter(
              (item): item is WorkspaceImageItem =>
                item.kind === 'image' && !usedItemIds.has(item.id) && item.groupId === undefined,
            )
            .map((item) => item.id),
        );
        if (unusedIds.size >= 2) {
          const unusedGroup: LayerGroup = {
            id: generateId(),
            name: `Unused — ${workspace.name}`,
            isLocked: true,
          };
          newGroups.push(unusedGroup);
          nextItems = nextItems.map((item) =>
            unusedIds.has(item.id) ? { ...item, groupId: unusedGroup.id } : item,
          );
        }
      }

      // Compute exact CameraStop[] against the new items and commit in ONE atomic undoable action
      const aspect = video.width / video.height;
      const nextImages = nextItems.filter(
        (item): item is WorkspaceImageItem => item.kind === 'image',
      );
      const nextSubjects = new Map<string, Point>();
      for (const item of nextImages) {
        if (item.subject !== undefined) {
          nextSubjects.set(item.id, {
            x: item.x + item.subject.x * item.width,
            y: item.y + item.subject.y * item.height,
          });
        }
      }
      const nextPlaces: Places = {
        photos: nextImages.map((item) => item.id),
        texts: nextItems.filter((item) => item.kind === 'text').map((item) => item.id),
        at: new Map(
          nextItems.map((item) => [
            item.id,
            { x: item.x, y: item.y, width: item.width, height: item.height },
          ]),
        ),
        subjects: nextSubjects,
      };
      const idToNum = new Map(nextPlaces.photos.map((pid, idx) => [pid, idx + 1]));
      const lockShots = spec.lockShots !== false;
      const camera: CameraStop[] = plan.shots.map((s) => {
        const itemId = clusterItemIds[s.clusterIndex][s.layerIndex];
        const photoNum = idToNum.get(itemId)!;
        let frame: Rect;
        if (s.framing.mode === 'room') {
          frame = shotFrame(
            video.frame,
            aspect,
            { photo: photoNum, room: s.framing.room },
            nextPlaces,
          );
        } else if (s.framing.mode === 'bridge-end') {
          const baseZoomFrame = shotFrame(
            video.frame,
            aspect,
            { photo: photoNum, zoom: s.framing.zoom },
            nextPlaces,
          );
          frame = bridgeEndFrame(baseZoomFrame);
        } else {
          frame = shotFrame(
            video.frame,
            aspect,
            { photo: photoNum, zoom: s.framing.zoom },
            nextPlaces,
          );
        }
        return {
          id: generateId(),
          frame,
          length: s.length,
          arrival: s.arrival,
          arrivalTime: DEFAULT_ARRIVAL_TIME,
          stay: s.stay,
          easing: s.easing,
          ...(lockShots ? { lockToLayer: itemId } : {}),
        };
      });
      workspace.applySceneAndCamera(nextItems, newGroups, camera);

      return {
        clusters: plan.clusters.map((c) => ({
          name: `Zoom Cluster ${c.index + 1}`,
          layers: c.layers.length,
          maxWidth: c.maxWidth,
          maxHeight: c.maxHeight,
        })),
        shots: camera.length,
        length: plan.totalLength,
        speed: plan.speed,
        copiesCreated,
        warnings: plan.warnings,
      };
    },

    /**
     * Indexes `generated/` if needed and adds a generated visual asset (path validated in main.ts)
     * to the workspace. Returns its photo number in the workspace.
     */
    addAsset: async (id: string, filePath: string, generatedDir: string) => {
      const workspace = workspaceOf(id);
      if (workspace.isLocked) {
        throw new Error('The workspace is locked');
      }
      const norm = (p: string) => p.replace(/\\/g, '/').toLowerCase();
      let loc = locationStore.locationList.find((l) => norm(l.path) === norm(generatedDir));
      if (loc === undefined) {
        loc = await locationStore.create(generatedDir);
        await locationStore.initLocation(loc);
      }
      let files = await locationStore.findLocationFiles(loc.id);
      let file = files.find((f) => norm(f.absolutePath) === norm(filePath));
      if (file === undefined) {
        await locationStore.watchLocations();
        files = await locationStore.findLocationFiles(loc.id);
        file = files.find((f) => norm(f.absolutePath) === norm(filePath));
      }
      if (file === undefined) {
        const baseName = filePath.split(/[\\/]/).pop() ?? 'asset';
        throw new Error(`Generated asset could not be indexed: ${baseName}`);
      }
      if (!workspace.fileIds.includes(file.id)) {
        workspace.addGroup(
          'Generated',
          [{ fileId: file.id, width: file.width, height: file.height }],
          uiStore.galleryLayout,
        );
        workspaceStore.prepareImages(workspace);
      }
      const images = imagesOf(workspace);
      const photo = images.findIndex((item) => item.fileId === file!.id) + 1;
      return { photo, name: file.name, width: file.width, height: file.height };
    },

    /**
     * Builds a Spotify Wrapped 2026–style square grid where a glowing magnification spotlight sweeps
     * across dim tiles, balloons one hero tile (or a sequence of `heroes`) while parting its
     * neighbors, fades the rest away, and zooms smoothly into each hero (zooming back out to the
     * grid between heroes). Supports procedural animated `backdrop` (`aurora`, `topo`, `mesh`) and
     * staggered hero captions (`rank`, `title`, `subtitle`). Commits in one atomic undoable change.
     */
    spotlightGrid: (
      id: string,
      spec: {
        photos: number[] | 'all';
        hero?: number;
        heroes?: Array<
          number | { photo: number; rank?: string; title?: string; subtitle?: string }
        >;
        columns?: number;
        tileSize?: number;
        gap?: number;
        sweepTime?: number;
        zoomTime?: number;
        zoomOutTime?: number;
        holdTime?: number;
        heroRoom?: number;
        strength?: number;
        background?: number;
        backdrop?: VideoBackdrop | BackdropKind | null;
        append?: boolean;
        /** Optional simultaneous grid entrance fade-in (`true` or `{ length?, speed? }`, stagger 0) */
        entrance?: boolean | { length?: number; speed?: number };
        /** Optional typography override for hero captions */
        font?: string;
        weight?: number;
        shadow?: boolean;
      },
    ) => {
      requireObject(spec, 'spec');
      const workspace = workspaceOf(id);
      if (workspace.isLocked) {
        throw new Error('The workspace is locked');
      }
      const video = videoOf(workspace);
      const images = imagesOf(workspace);
      if (images.length < 2) {
        throw new Error('spotlightGrid needs at least 2 photos');
      }
      type HeroEntry = { photo: number; rank?: string; title?: string; subtitle?: string };
      const rawHeroEntries: HeroEntry[] =
        Array.isArray(spec.heroes) && spec.heroes.length > 0
          ? spec.heroes.map((entry) =>
              typeof entry === 'number'
                ? { photo: entry }
                : {
                    photo: entry.photo,
                    rank: typeof entry.rank === 'string' ? entry.rank : undefined,
                    title: typeof entry.title === 'string' ? entry.title : undefined,
                    subtitle: typeof entry.subtitle === 'string' ? entry.subtitle : undefined,
                  },
            )
          : spec.hero !== undefined
          ? [{ photo: spec.hero }]
          : [];
      if (rawHeroEntries.length === 0) {
        throw new Error('spotlightGrid requires hero (number) or heroes (non-empty array)');
      }

      const allPhotoIds = images.map((item) => item.id);
      const selectedIds = photoIds({ photos: allPhotoIds, texts: [], at: new Map() }, spec.photos);
      const heroEntries: Array<HeroEntry & { id: string }> = [];
      const seenHeroIds = new Set<string>();
      for (const entry of rawHeroEntries) {
        const hid = numbered(allPhotoIds, entry.photo, 'photo');
        if (!seenHeroIds.has(hid)) {
          seenHeroIds.add(hid);
          heroEntries.push({ ...entry, id: hid });
        }
      }
      const heroIds = heroEntries.map((e) => e.id);
      const bgId =
        spec.background !== undefined ? numbered(allPhotoIds, spec.background, 'photo') : undefined;
      for (const hid of heroIds) {
        if (hid === bgId) {
          throw new Error('A hero photo cannot also be the background');
        }
        if (!selectedIds.includes(hid)) {
          selectedIds.push(hid);
        }
      }
      const gridIds = selectedIds.filter((pid) => pid !== bgId);
      if (gridIds.length < 2) {
        throw new Error('spotlightGrid needs at least 2 grid photos');
      }

      const parsedBackdrop: VideoBackdrop | null | undefined =
        spec.backdrop !== undefined
          ? parseBackdrop(spec.backdrop)
          : bgId === undefined && video.backdrop === undefined
          ? { kind: 'aurora', palette: 'wrapped' }
          : undefined;

      const columns = Math.round(numberOf(spec.columns ?? 5, 'columns', 2, 12));
      const tileSize = numberOf(spec.tileSize ?? 220, 'tileSize', 40, 2000);
      const gap = numberOf(spec.gap ?? Math.round(tileSize * 0.42), 'gap', 0, 1000);
      const sweepTime = numberOf(spec.sweepTime ?? 2.0, 'sweepTime', 0.4, 20);
      const zoomTime = numberOf(spec.zoomTime ?? 1.0, 'zoomTime', 0.2, 10);
      const zoomOutTime = numberOf(spec.zoomOutTime ?? 0.85, 'zoomOutTime', 0.2, 10);
      const holdTime = numberOf(spec.holdTime ?? 1.6, 'holdTime', 0, 30);
      const heroRoom = numberOf(spec.heroRoom ?? 0.14, 'heroRoom', 0, 1);
      const strength = numberOf(spec.strength ?? 1, 'strength', 0, 2);

      // Place Hero 1 in the exact center cell and space subsequent heroes across interior cells
      // so every hero is surrounded by neighbors and no two heroes collide while swelling
      const heroSet = new Set(heroIds);
      const nonHeroIds = gridIds.filter((pid) => !heroSet.has(pid));
      const totalCount = gridIds.length;
      const rows = Math.ceil(totalCount / columns);
      const allSlots = Array.from({ length: totalCount }, (_, idx) => idx);
      const interiorSlots = allSlots.filter((idx) => {
        const col = idx % columns;
        const row = Math.floor(idx / columns);
        return col > 0 && col < columns - 1 && row > 0 && row < rows - 1;
      });
      const chosenSlots: number[] = [];
      const chosenSet = new Set<number>();
      const slotPos = (idx: number) => ({ row: Math.floor(idx / columns), col: idx % columns });
      const centerSlot = Math.min(
        totalCount - 1,
        Math.floor(rows / 2) * columns + Math.floor(columns / 2),
      );
      chosenSlots.push(centerSlot);
      chosenSet.add(centerSlot);

      for (let i = 1; i < heroIds.length; i++) {
        const interiorUnused = interiorSlots.filter((s) => !chosenSet.has(s));
        const pool =
          interiorUnused.length > 0 ? interiorUnused : allSlots.filter((s) => !chosenSet.has(s));
        const prev = slotPos(chosenSlots[i - 1]);
        let best = pool[0];
        let bestScore = -Infinity;
        for (const candidate of pool) {
          const pos = slotPos(candidate);
          let minDist = Infinity;
          for (const taken of chosenSlots) {
            const tp = slotPos(taken);
            const d = Math.hypot(pos.row - tp.row, pos.col - tp.col);
            if (d < minDist) {
              minDist = d;
            }
          }
          const prevDist = Math.hypot(pos.row - prev.row, pos.col - prev.col);
          const score = minDist * 10 + prevDist;
          if (score > bestScore) {
            bestScore = score;
            best = candidate;
          }
        }
        chosenSlots.push(best);
        chosenSet.add(best);
      }

      const orderedIds = new Array<string>(totalCount);
      heroIds.forEach((hid, i) => {
        orderedIds[chosenSlots[i]] = hid;
      });
      let nonHeroCursor = 0;
      for (let idx = 0; idx < totalCount; idx++) {
        if (orderedIds[idx] === undefined) {
          orderedIds[idx] = nonHeroIds[nonHeroCursor++];
        }
      }

      // Offset clear of any non-participating items on the workspace
      const participating = new Set([...orderedIds, ...(bgId !== undefined ? [bgId] : [])]);
      const restBounds = boundsOf(
        workspace.items.slice().filter((item) => !participating.has(item.id)),
      );
      const originX =
        restBounds !== undefined ? Math.round(restBounds.x + restBounds.width + 4000) : 0;
      const originY = restBounds !== undefined ? Math.round(restBounds.y) : 0;

      const pitch = tileSize + gap;
      const gridW = columns * tileSize + (columns - 1) * gap;
      const gridH = rows * tileSize + (rows - 1) * gap;

      const tileRects = new Map<string, Rect>();
      orderedIds.forEach((pid, idx) => {
        const col = idx % columns;
        const row = Math.floor(idx / columns);
        tileRects.set(pid, {
          x: originX + col * pitch,
          y: originY + row * pitch,
          width: tileSize,
          height: tileSize,
        });
      });

      const aspect = video.width / video.height;
      // Overview shot frames the full grid cleanly (fitting 9:16 with a small outer margin)
      const gridRect: Rect = { x: originX, y: originY, width: gridW, height: gridH };
      const gridFrame = frameAround(gridRect, aspect, 0.04);

      // Update items in memory: 1:1 square crop on grid tiles, heroes on top, optional background under all
      const group: LayerGroup = { id: generateId(), name: 'Spotlight Grid', isLocked: true };
      const oldGroups = new Set<string>();
      for (const item of workspace.items.slice()) {
        if (participating.has(item.id) && item.groupId !== undefined) {
          oldGroups.add(item.groupId);
        }
      }

      let nextItems: WorkspaceItem[] = workspace.items.slice().map((item) => {
        const base =
          item.groupId !== undefined && oldGroups.has(item.groupId)
            ? { ...item, groupId: undefined }
            : item;
        if (base.kind !== 'image') {
          return base;
        }
        const rect = tileRects.get(base.id);
        if (rect !== undefined) {
          return {
            ...base,
            ...rect,
            crop: undefined,
            border: undefined,
            groupId: group.id,
          };
        }
        if (base.id === bgId) {
          const pad = Math.max(gridFrame.width, gridFrame.height) * 0.08;
          const coverW = gridFrame.width + pad * 2;
          const coverH = gridFrame.height + pad * 2;
          const scale = Math.max(coverW / base.imageAspect, coverH);
          const w = scale * base.imageAspect;
          const h = scale;
          return {
            ...base,
            x: gridFrame.x + gridFrame.width / 2 - w / 2,
            y: gridFrame.y + gridFrame.height / 2 - h / 2,
            width: w,
            height: h,
            crop: undefined,
            border: undefined,
            groupId: group.id,
          };
        }
        return base;
      });

      // Compute each hero's full uncropped rect centered on its square tile so camera framing and
      // captions align perfectly once the hero unfurls to its natural aspect ratio
      const aspectById = new Map(images.map((item) => [item.id, item.imageAspect]));
      const fullRectOf = (pid: string): Rect => {
        const rect = tileRects.get(pid)!;
        const imgAspect = aspectById.get(pid) ?? 1;
        const fullW = imgAspect >= 1 ? rect.height * imgAspect : rect.width;
        const fullH = imgAspect >= 1 ? rect.height : rect.width / Math.max(0.1, imgAspect);
        return {
          x: rect.x + (rect.width - fullW) / 2,
          y: rect.y + (rect.height - fullH) / 2,
          width: fullW,
          height: fullH,
        };
      };

      // Build optional staggered captions beneath each hero's full uncropped frame
      const captionItems: WorkspaceItem[] = [];
      const captionIdsByHero = new Map<string, string[]>();
      let nextZ = frontZ(nextItems);
      for (const entry of heroEntries) {
        const fullRect = fullRectOf(entry.id);
        const refSize = Math.max(fullRect.width, tileSize);
        const lines: Array<{ text: string; size: number; color: string; gapAfter: number }> = [];
        if (entry.rank) {
          lines.push({
            text: entry.rank,
            size: Math.max(12, Math.round(refSize * 0.052)),
            color: '#ff8a98',
            gapAfter: refSize * 0.024,
          });
        }
        if (entry.title) {
          lines.push({
            text: entry.title,
            size: Math.max(16, Math.round(refSize * 0.088)),
            color: '#ffa3ae',
            gapAfter: refSize * 0.028,
          });
        }
        if (entry.subtitle) {
          lines.push({
            text: entry.subtitle,
            size: Math.max(11, Math.round(refSize * 0.044)),
            color: '#e5d4d8',
            gapAfter: 0,
          });
        }
        if (lines.length === 0) {
          continue;
        }
        const heroCenterX = fullRect.x + fullRect.width / 2;
        let yCursor = fullRect.y + fullRect.height + refSize * 0.075;
        const ids: string[] = [];
        const captionFont =
          typeof spec.font === 'string' && spec.font.trim().length > 0
            ? spec.font.trim()
            : undefined;
        const captionWeight =
          spec.weight !== undefined
            ? Math.round(numberOf(spec.weight, 'weight', 100, 900))
            : undefined;
        const captionShadow = typeof spec.shadow === 'boolean' ? spec.shadow : undefined;
        for (const line of lines) {
          const textWidth = Math.max(
            20,
            workspaceStore.measureText(line.text, line.size, captionFont, captionWeight),
          );
          const textHeight = Math.ceil(line.size * 1.25);
          const textId = generateId();
          captionItems.push({
            id: textId,
            kind: 'text',
            text: line.text,
            color: line.color,
            fontSize: line.size,
            ...(captionFont !== undefined ? { fontFamily: captionFont } : undefined),
            ...(captionWeight !== undefined ? { fontWeight: captionWeight } : undefined),
            ...(captionShadow !== undefined ? { shadow: captionShadow } : undefined),
            x: heroCenterX - textWidth / 2,
            y: yCursor,
            width: textWidth,
            height: textHeight,
            z: ++nextZ,
            groupId: group.id,
          });
          ids.push(textId);
          yCursor += textHeight + line.gapAfter;
        }
        captionIdsByHero.set(entry.id, ids);
      }
      if (captionItems.length > 0) {
        nextItems = [...nextItems, ...captionItems];
      }

      // Stack: captions on top, then all heroes, then other grid tiles, then optional static background
      const topDown = [
        ...captionItems.map((c) => c.id),
        ...heroIds,
        ...nonHeroIds,
        ...(bgId !== undefined ? [bgId] : []),
      ];
      nextItems = [...topDown]
        .reverse()
        .reduce((stack, itemId) => moveLayers(stack, new Set([itemId]), 0), nextItems);

      const append = spec.append === true;
      const baseCamera = append ? video.camera : [];
      const baseMotions = append ? video.motions : [];
      const baseStart = append ? baseCamera.reduce((sum, stop) => sum + stop.length, 0) : 0;

      const round2 = (n: number) => Math.round(n * 100) / 100;
      const newShots: CameraStop[] = [];
      const newMotions: Motion[] = [];
      let cursor = baseStart;

      // Optional simultaneous entrance fade-in on all grid tiles (stagger: 0 so Hero 1 is never hidden)
      if (spec.entrance === true || (typeof spec.entrance === 'object' && spec.entrance !== null)) {
        const entObj = typeof spec.entrance === 'object' ? spec.entrance : {};
        newMotions.push({
          id: generateId(),
          kind: 'fade-in',
          tag: 'spotlight-entrance',
          targets: orderedIds,
          start: round2(baseStart),
          length: numberOf(entObj.length ?? 0.35, 'entrance.length', 0.1, 10),
          strength: 1,
          speed: numberOf(entObj.speed ?? 2.0, 'entrance.speed', 0.1, 5),
          stagger: 0,
        });
      }

      heroIds.forEach((hid, i) => {
        const isFirst = i === 0;
        const heroFrame = frameAround(fullRectOf(hid), aspect, heroRoom);
        const leadIn = isFirst ? 0 : zoomOutTime;
        const gridShotLen = round2(leadIn + sweepTime);
        const heroShotLen = round2(zoomTime + holdTime);

        newShots.push({
          id: generateId(),
          frame: gridFrame,
          length: gridShotLen,
          arrival: isFirst ? 'cut' : 'glide',
          arrivalTime: isFirst ? DEFAULT_ARRIVAL_TIME : zoomOutTime,
          stay: 'still',
          easing: 'smooth',
        });
        newShots.push({
          id: generateId(),
          frame: heroFrame,
          length: heroShotLen,
          arrival: 'glide',
          arrivalTime: zoomTime,
          stay: 'still',
          easing: 'smooth',
          lockToLayer: hid,
        });

        const spotlightLen = round2(leadIn + sweepTime + zoomTime);
        const exactHold =
          holdTime > 0 ? Math.max(0, round2(gridShotLen + heroShotLen - spotlightLen)) : 0;
        newMotions.push({
          id: generateId(),
          kind: 'spotlight',
          targets: orderedIds,
          focus: hid,
          ...(isFirst ? undefined : { from: heroIds[i - 1] }),
          ...(exactHold > 0 ? { hold: exactHold } : undefined),
          start: round2(cursor),
          length: spotlightLen,
          strength,
          speed: 1,
          stagger: 0,
        });

        if (holdTime > 0) {
          const captionIds = captionIdsByHero.get(hid);
          if (captionIds !== undefined && captionIds.length > 0) {
            const capStart = round2(cursor + spotlightLen - 0.12);
            const capLen = Math.max(0.4, round2(holdTime + 0.12));
            newMotions.push(
              {
                id: generateId(),
                kind: 'fade-in',
                targets: captionIds,
                start: capStart,
                length: capLen,
                strength: 1,
                speed: 1.6,
                stagger: 0.14,
              },
              {
                id: generateId(),
                kind: 'fade-out',
                targets: captionIds,
                start: capStart,
                length: capLen,
                strength: 1,
                speed: 2.2,
                stagger: 0,
              },
            );
          }
        }

        cursor = round2(cursor + gridShotLen + heroShotLen);
      });

      const totalLen = round2(cursor - baseStart);
      workspace.applySceneAndCamera(
        nextItems,
        [group],
        [...baseCamera, ...newShots],
        [...baseMotions, ...newMotions],
        parsedBackdrop,
      );

      return {
        tiles: orderedIds.length,
        columns,
        rows,
        heroes: heroEntries.map((e) => e.photo),
        captions: captionItems.length,
        backdrop: parsedBackdrop ?? null,
        shots: newShots.length,
        start: round2(baseStart),
        length: totalLen,
      };
    },

    /**
     * Adds a centered kinetic typography card (Spotify Wrapped–style title / stat / outro card)
     * in an empty region of the workspace so it floats cleanly over the procedural backdrop, with
     * staggered entrance/exit motions and a matching camera stop. Commits in one atomic undo step.
     */
    addCard: (
      id: string,
      spec: {
        lines: Array<{
          text: string;
          size?: number;
          color?: string;
          font?: string;
          weight?: number;
          shadow?: boolean;
        }>;
        length: number;
        arrival?: 'cut' | 'glide' | 'whip';
        arrivalTime?: number;
        stay?: 'still' | 'push-in' | 'pull-out' | 'drift';
        easing?: 'smooth' | 'gentle' | 'snappy' | 'linear';
        enter?: 'pop-in' | 'fade-in' | 'slide-in' | 'drop-in';
        stagger?: number;
        frameWidth?: number;
        append?: boolean;
        /** Optional typography override for all lines (per-line overrides take precedence) */
        font?: string;
        weight?: number;
        shadow?: boolean;
        /** Optional semantic tag applied to this card's shot and motions */
        tag?: string;
      },
    ) => {
      requireObject(spec, 'spec');
      const workspace = workspaceOf(id);
      if (workspace.isLocked) {
        throw new Error('The workspace is locked');
      }
      const video = videoOf(workspace);
      if (!Array.isArray(spec.lines) || spec.lines.length === 0) {
        throw new Error('addCard requires { lines: [{ text, size?, color? }], length }');
      }
      const length = numberOf(spec.length, 'length', 0.2, 60);
      const arrival = spec.arrival ?? 'cut';
      const arrivalTime = numberOf(spec.arrivalTime ?? 0.5, 'arrivalTime', 0.1, 10);
      const stay = spec.stay ?? 'push-in';
      const easing = spec.easing ?? 'smooth';
      const enter = spec.enter ?? 'fade-in';
      const stagger = numberOf(spec.stagger ?? 0.16, 'stagger', 0, 2);
      const aspect = video.width / video.height;
      const frameW = numberOf(spec.frameWidth ?? 1080, 'frameWidth', 300, 4000);
      const frameH = Math.round(frameW / aspect);
      const cardTag = spec.tag !== undefined ? validateTag(spec.tag, 'shot') : undefined;
      const defaultFont =
        typeof spec.font === 'string' && spec.font.trim().length > 0 ? spec.font.trim() : undefined;
      const defaultWeight =
        spec.weight !== undefined
          ? Math.round(numberOf(spec.weight, 'weight', 100, 900))
          : undefined;
      const defaultShadow = typeof spec.shadow === 'boolean' ? spec.shadow : undefined;

      const allBounds = boundsOf(workspace.items.slice());
      const frameX = allBounds !== undefined ? Math.round(allBounds.x + allBounds.width + 5000) : 0;
      const frameY = allBounds !== undefined ? Math.round(allBounds.y) : 0;
      const frame: Rect = { x: frameX, y: frameY, width: frameW, height: frameH };

      const measured = spec.lines.map((line, idx) => {
        const fontSize = Math.round(numberOf(line.size ?? (idx === 0 ? 78 : 40), 'size', 12, 300));
        const text = String(line.text);
        const fontFamily =
          typeof line.font === 'string' && line.font.trim().length > 0
            ? line.font.trim()
            : defaultFont;
        const fontWeight =
          line.weight !== undefined
            ? Math.round(numberOf(line.weight, 'line.weight', 100, 900))
            : defaultWeight;
        const shadow = typeof line.shadow === 'boolean' ? line.shadow : defaultShadow;
        const width = Math.max(
          20,
          workspaceStore.measureText(text, fontSize, fontFamily, fontWeight),
        );
        const height = Math.ceil(fontSize * TEXT_LINE_HEIGHT);
        const color =
          typeof line.color === 'string' && line.color.length > 0 ? line.color : '#f5e8ec';
        return { text, fontSize, fontFamily, fontWeight, shadow, width, height, color };
      });
      const lineGap = Math.round(frameW * 0.028);
      const totalH =
        measured.reduce((sum, l) => sum + l.height, 0) + lineGap * Math.max(0, measured.length - 1);
      const centerX = frameX + frameW / 2;
      let yCursor = frameY + (frameH - totalH) / 2;

      const group: LayerGroup = { id: generateId(), name: cardTag ?? 'Title Card', isLocked: true };
      let nextZ = frontZ(workspace.items.slice());
      const newTextItems: WorkspaceItem[] = measured.map((l) => {
        const item: WorkspaceItem = {
          id: generateId(),
          kind: 'text',
          text: l.text,
          color: l.color,
          fontSize: l.fontSize,
          ...(l.fontFamily !== undefined ? { fontFamily: l.fontFamily } : undefined),
          ...(l.fontWeight !== undefined ? { fontWeight: l.fontWeight } : undefined),
          ...(l.shadow !== undefined ? { shadow: l.shadow } : undefined),
          x: centerX - l.width / 2,
          y: yCursor,
          width: l.width,
          height: l.height,
          z: ++nextZ,
          groupId: group.id,
        };
        yCursor += l.height + lineGap;
        return item;
      });

      const append = spec.append !== false;
      const baseCamera = append ? video.camera : [];
      const baseMotions = append ? video.motions : [];
      const start = append
        ? Math.round(baseCamera.reduce((s, c) => s + c.length, 0) * 100) / 100
        : 0;
      const ids = newTextItems.map((t) => t.id);

      const stop: CameraStop = {
        id: generateId(),
        frame,
        length,
        arrival,
        arrivalTime,
        stay,
        easing,
        ...(cardTag !== undefined ? { tag: cardTag } : undefined),
      };
      const cardMotions: Motion[] = [
        {
          id: generateId(),
          kind: enter,
          targets: ids,
          start,
          length,
          strength: 1,
          speed: 1.5,
          stagger,
          ...(cardTag !== undefined ? { tag: `${cardTag}-in` } : undefined),
        },
        {
          id: generateId(),
          kind: 'fade-out',
          targets: ids,
          start,
          length,
          strength: 1,
          speed: 2.2,
          stagger: 0,
          ...(cardTag !== undefined ? { tag: `${cardTag}-out` } : undefined),
        },
      ];

      workspace.applySceneAndCamera(
        [...workspace.items.slice(), ...newTextItems],
        [group],
        [...baseCamera, stop],
        [...baseMotions, ...cardMotions],
      );

      return {
        shot: baseCamera.length + 1,
        ...(cardTag !== undefined ? { tag: cardTag } : {}),
        start,
        length,
        lines: ids.length,
      };
    },

    /**
     * Runs a list of renderer commands sequentially in one IPC round-trip.
     * Rejects main-process-mediated commands (`save`, `clip`, `music`, `sound`, `addAsset`, `batch`)
     * so directory confinement in `src/director/main.ts` can never be bypassed.
     * Pre-validates all command names and snapshots touched workspaces before running, rolling back
     * atomically (items, layerGroups, and full video state) if any step fails.
     */
    batch: async (rawSteps: unknown) => {
      const MAIN_MEDIATED = new Set(['save', 'clip', 'music', 'sound', 'addAsset', 'batch']);
      const steps = parseBatchSteps(rawSteps);
      for (let i = 0; i < steps.length; i++) {
        const { method } = steps[i];
        if (MAIN_MEDIATED.has(method)) {
          throw new Error(
            `Step ${i + 1} (${method}): "${method}" must be called directly (not inside batch)`,
          );
        }
        if (!Object.prototype.hasOwnProperty.call(commands, method)) {
          throw new Error(`Step ${i + 1} (${method}): No such command: ${method}`);
        }
      }
      const snapshots = new Map<
        ClientWorkspace,
        {
          items: WorkspaceItem[];
          layerGroups: LayerGroup[];
          video: VideoProject | undefined;
        }
      >();
      const snapshotWorkspace = (maybeId: unknown) => {
        if (typeof maybeId !== 'string') {
          return;
        }
        const ws = workspaceStore.workspaceList.find((w) => w.id === maybeId);
        if (ws !== undefined && !snapshots.has(ws)) {
          snapshots.set(ws, {
            items: ws.items.slice(),
            layerGroups: ws.layerGroups.slice(),
            video:
              ws.video !== undefined
                ? {
                    ...ws.video,
                    camera: ws.video.camera.slice(),
                    layouts: ws.video.layouts.slice(),
                    motions: ws.video.motions.slice(),
                    sounds: ws.video.sounds?.slice(),
                  }
                : undefined,
          });
        }
      };
      const results: unknown[] = [];
      for (let i = 0; i < steps.length; i++) {
        const { method, args } = steps[i];
        snapshotWorkspace(args[0]);
        try {
          results.push(await commands[method](...args));
        } catch (e) {
          for (const [ws, snap] of snapshots) {
            ws.restoreBatchSnapshot(snap);
          }
          const msg = e instanceof Error ? e.message : String(e);
          throw new Error(`Step ${i + 1} (${method}) failed (rolled back): ${msg}`);
        }
      }
      return results;
    },

    /** Whether the Director is there: what a reload waits for */
    ready: () => true,
  };

  ipcRenderer.on(CALL_CHANNEL, async (_, { id, method, args }) => {
    uiStore.holdScreensaver(DIRECTOR_HOLD);
    let answer: DirectorAnswer;
    try {
      // Its own commands only: never what every object has (`constructor`, `toString`...)
      if (!Object.prototype.hasOwnProperty.call(commands, method)) {
        throw new Error(`No such command: ${method}`);
      }
      answer = { ok: true, result: await commands[method](...args) };
    } catch (e) {
      answer = { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
    ipcRenderer.send(ANSWER_CHANNEL, { id, answer });
  });
  ipcRenderer.send(READY_CHANNEL);
}
