import fs from 'fs';
import { action, computed, makeObservable, observable, runInAction, when } from 'mobx';

import {
  buildLineageGraph,
  DIGITAL,
  FILM,
  LineageFileRef,
  LineageFolderNode,
  LineageGraph,
  LineageMatch,
  lineageNodeAt,
  Medium,
  newMedium,
  OriginChoice,
  parseXmpLineage,
  toggleOrigin,
  XmpLineageMeta,
} from 'common/lineage';
import { encodeFilePath } from 'common/fs';
import { LineageCacheRow, LineageDatabase } from '../../backend/lineage-db';
import { AppToaster } from '../components/Toaster';
import { ClientLocation } from '../entities/Location';
import { ClientStringSearchCriteria } from '../entities/SearchCriteria';
import RootStore from './RootStore';

export type LocationLineageRole = 'origin' | 'gallery' | 'off';

const ROLES_STORAGE_KEY = 'atlas-lineage-roles-v1';
const MEDIUMS_STORAGE_KEY = 'atlas-lineage-mediums-v1';
const SHOWN_STORAGE_KEY = 'atlas-lineage-shown-v2';
const XMP_HEADER_BYTES = 128 * 1024;
const SCAN_CONCURRENCY = 16;

const EMPTY_GRAPH: LineageGraph = {
  sources: [],
  galleries: [],
  edges: [],
  byGalleryFileId: new Map(),
  bySourceFileId: new Map(),
};

/** What was remembered under `key`, or nothing when it is missing, malformed or storage is blocked */
function recall(key: string): unknown {
  try {
    const raw = localStorage.getItem(key);
    return raw === null ? undefined : JSON.parse(raw);
  } catch {
    return undefined;
  }
}

function remember(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage full or blocked: it is chosen again next time
  }
}

/** Reads ONLY the first 128 KB of a file in strictly read-only mode to extract XMP lineage headers */
async function readXmpHeader(filePath: string): Promise<XmpLineageMeta> {
  let handle: fs.promises.FileHandle | undefined;
  try {
    handle = await fs.promises.open(filePath, 'r');
    const buffer = Buffer.alloc(XMP_HEADER_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, XMP_HEADER_BYTES, 0);
    if (bytesRead <= 0) {
      return {};
    }
    return parseXmpLineage(buffer.subarray(0, bytesRead).toString('latin1'));
  } catch {
    return {};
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

class LineageStore {
  private readonly rootStore: RootStore;
  private readonly db: LineageDatabase;
  private scanToken = 0;

  /** Map of Atlas Location ID -> 'origin' (film rolls / digital RAW shoots) | 'gallery' | 'off' */
  readonly roles = observable.map<string, LocationLineageRole>();
  /** The medium chosen for each Source that is an origin; unchosen, its folder names decide */
  readonly mediums = observable.map<string, Medium>();
  /** The mediums the user named, besides film and digital */
  @observable.ref ownMediums: readonly Medium[] = [];
  /** Which origin Sources the graph shows, with the galleries they lead to */
  @observable.ref shownOrigins: OriginChoice = 'all';

  @observable.ref graph: LineageGraph = EMPTY_GRAPH;
  @observable isScanning = false;
  @observable scanProgress: { done: number; total: number } | undefined = undefined;
  @observable hasScanned = false;
  @observable lastError: string | undefined = undefined;

  constructor(db: LineageDatabase, rootStore: RootStore) {
    this.db = db;
    this.rootStore = rootStore;
    makeObservable(this);
    this.loadRemembered();
  }

  private loadRemembered(): void {
    const roles = recall(ROLES_STORAGE_KEY);
    if (typeof roles === 'object' && roles !== null) {
      for (const [id, role] of Object.entries(roles)) {
        if (role === 'origin' || role === 'gallery' || role === 'off') {
          this.roles.set(id, role);
        }
      }
    }
    const mediums = recall(MEDIUMS_STORAGE_KEY) as
      | { chosen?: Record<string, unknown>; own?: unknown[] }
      | undefined;
    for (const [id, medium] of Object.entries(mediums?.chosen ?? {})) {
      if (typeof medium === 'string') {
        this.mediums.set(id, medium);
      }
    }
    this.ownMediums = (mediums?.own ?? []).filter((m): m is string => typeof m === 'string');
    const shown = recall(SHOWN_STORAGE_KEY);
    if (Array.isArray(shown)) {
      this.shownOrigins = new Set(shown.filter((id): id is string => typeof id === 'string'));
    }
  }

  private persistRoles(): void {
    remember(ROLES_STORAGE_KEY, Object.fromEntries(this.roles));
  }

  private persistMediums(): void {
    remember(MEDIUMS_STORAGE_KEY, {
      chosen: Object.fromEntries(this.mediums),
      own: this.ownMediums,
    });
  }

  /** Film, digital, then the ones the user named */
  @computed get mediumChoices(): readonly Medium[] {
    return [FILM, DIGITAL, ...this.ownMediums];
  }

  /** What an origin folder was made on: its Source's chosen medium, or what its folder names suggest */
  mediumOf(node: LineageFolderNode): Medium {
    return this.mediums.get(node.locationId) ?? node.kind ?? DIGITAL;
  }

  /** A Source's medium, or none to let its folder names decide again */
  @action.bound setMedium(locationId: string, medium: Medium | undefined): void {
    if (medium === undefined) {
      this.mediums.delete(locationId);
    } else {
      this.mediums.set(locationId, medium);
    }
    this.persistMediums();
  }

  /** A medium of the user's own, besides film and digital; nothing happens for an empty or a taken name */
  @action.bound addMedium(name: string): void {
    const medium = newMedium(name, this.ownMediums);
    if (medium !== undefined) {
      this.ownMediums = [...this.ownMediums, medium];
      this.persistMediums();
    }
  }

  /** A Source with unedited files, made on film, digital or a medium of the user's own */
  @action.bound addOrigin(locationId: string, medium: Medium): void {
    this.setMedium(locationId, medium);
    this.setLocationRole(locationId, 'origin');
  }

  @action.bound showOrigins(choice: OriginChoice): void {
    this.shownOrigins = choice;
    remember(SHOWN_STORAGE_KEY, choice === 'all' ? 'all' : [...choice]);
  }

  /** One origin Source shown or hidden; the others stay as they are */
  @action.bound toggleShownOrigin(locationId: string): void {
    this.showOrigins(toggleOrigin(this.shownOrigins, locationId, this.originLocationIds));
  }

  /** Auto-assigns sensible default roles to any Atlas Location that hasn't been configured yet */
  @action ensureDefaultRoles(): void {
    let changed = false;
    for (const loc of this.rootStore.locationStore.locationList) {
      if (this.roles.has(loc.id)) {
        continue;
      }
      const label = `${loc.name} ${loc.path}`.toLowerCase();
      if (/\b(film|scans?|rolls?|shoots?|raw)\b/.test(label)) {
        this.roles.set(loc.id, 'origin');
      } else if (/galler/.test(label)) {
        this.roles.set(loc.id, 'gallery');
      } else {
        this.roles.set(loc.id, 'off');
      }
      changed = true;
    }
    if (changed) {
      this.persistRoles();
    }
  }

  @action.bound setLocationRole(locationId: string, role: LocationLineageRole): void {
    this.roles.set(locationId, role);
    this.persistRoles();
    void this.scan();
  }

  roleOf(locationId: string): LocationLineageRole {
    return this.roles.get(locationId) ?? 'off';
  }

  /** The Sources with unedited files: scans, a folder per roll, or shoots */
  @computed get originLocations(): ClientLocation[] {
    return this.rootStore.locationStore.locationList.filter(
      (loc) => this.roleOf(loc.id) === 'origin',
    );
  }

  /** The Sources edits are exported into */
  @computed get galleryLocations(): ClientLocation[] {
    return this.rootStore.locationStore.locationList.filter(
      (loc) => this.roleOf(loc.id) === 'gallery',
    );
  }

  @computed get originLocationIds(): string[] {
    return this.originLocations.map((loc) => loc.id);
  }

  @computed get galleryLocationIds(): string[] {
    return this.galleryLocations.map((loc) => loc.id);
  }

  /** Instant lookup for Inspector: if `fileId` is a gallery export, returns its matched source roll */
  sourceMatchFor(fileId: string): LineageMatch | undefined {
    return this.graph.byGalleryFileId.get(fileId);
  }

  /** Instant lookup for Inspector: if `fileId` is an origin scan/RAW, returns all galleries it was exported to */
  galleryMatchesFor(fileId: string): readonly LineageMatch[] {
    return this.graph.bySourceFileId.get(fileId) ?? [];
  }

  getSourceFolder(folderId: string): LineageFolderNode | undefined {
    return this.graph.sources.find((s) => s.id === folderId);
  }

  getGalleryFolder(folderId: string): LineageFolderNode | undefined {
    return this.graph.galleries.find((g) => g.id === folderId);
  }

  /** Scans configured Origin & Gallery Locations (using IndexedDB XMP cache) and rebuilds the graph */
  @action.bound async scan(force = false): Promise<void> {
    this.ensureDefaultRoles();
    const token = ++this.scanToken;
    const { locationStore } = this.rootStore;
    const originIds = this.originLocationIds;
    const galleryIds = this.galleryLocationIds;

    if (originIds.length === 0 || galleryIds.length === 0) {
      runInAction(() => {
        this.graph = EMPTY_GRAPH;
        this.isScanning = false;
        this.scanProgress = undefined;
        this.hasScanned = true;
        this.lastError = undefined;
      });
      return;
    }

    runInAction(() => {
      this.isScanning = true;
      this.scanProgress = { done: 0, total: 0 };
      this.lastError = undefined;
    });

    try {
      const locationMeta = new Map<string, { name: string; path: string }>();
      for (const loc of locationStore.locationList) {
        locationMeta.set(loc.id, { name: loc.name, path: loc.path });
      }

      const [originLists, galleryLists] = await Promise.all([
        Promise.all(originIds.map((id) => locationStore.findLocationFiles(id))),
        Promise.all(galleryIds.map((id) => locationStore.findLocationFiles(id))),
      ]);
      if (token !== this.scanToken) {
        return;
      }

      const toRef = (f: {
        id: string;
        locationId: string;
        name: string;
        relativePath: string;
        absolutePath: string;
        extension: string;
        dateCreated: Date;
      }): LineageFileRef => ({
        id: f.id,
        locationId: f.locationId,
        name: f.name,
        relativePath: f.relativePath,
        absolutePath: f.absolutePath,
        extension: f.extension,
        dateCreated: f.dateCreated instanceof Date ? f.dateCreated.getTime() : undefined,
      });

      const rawOrigins = originLists.flat();
      const rawGalleries = galleryLists.flat();
      const originRefs = rawOrigins.map(toRef);
      const galleryRefs = rawGalleries.map(toRef);

      // Load cached XMP headers for gallery exports
      const cachedRows = force ? [] : await this.db.fetchByIds(rawGalleries.map((f) => f.id));
      if (token !== this.scanToken) {
        return;
      }

      const xmpMap = new Map<string, XmpLineageMeta>();
      const toRead: typeof rawGalleries = [];
      for (let i = 0; i < rawGalleries.length; i++) {
        const f = rawGalleries[i];
        const cached = cachedRows[i];
        const mtime = f.dateModified instanceof Date ? f.dateModified.getTime() : 0;
        if (cached !== undefined && cached.mtime === mtime && cached.size === f.size) {
          xmpMap.set(f.id, cached.meta);
        } else {
          toRead.push(f);
        }
      }

      runInAction(() => {
        this.scanProgress = { done: 0, total: toRead.length };
      });

      const newCacheRows: LineageCacheRow[] = [];
      for (let i = 0; i < toRead.length; i += SCAN_CONCURRENCY) {
        if (token !== this.scanToken) {
          return;
        }
        const batch = toRead.slice(i, i + SCAN_CONCURRENCY);
        const metas = await Promise.all(batch.map((f) => readXmpHeader(f.absolutePath)));
        for (let j = 0; j < batch.length; j++) {
          const f = batch[j];
          const meta = metas[j];
          xmpMap.set(f.id, meta);
          newCacheRows.push({
            fileId: f.id,
            mtime: f.dateModified instanceof Date ? f.dateModified.getTime() : 0,
            size: f.size,
            meta,
          });
        }
        runInAction(() => {
          this.scanProgress = {
            done: Math.min(toRead.length, i + batch.length),
            total: toRead.length,
          };
        });
      }

      if (newCacheRows.length > 0) {
        await this.db.saveMany(newCacheRows);
      }
      if (token !== this.scanToken) {
        return;
      }

      const nextGraph = buildLineageGraph(originRefs, galleryRefs, xmpMap, locationMeta);
      runInAction(() => {
        this.graph = nextGraph;
        this.isScanning = false;
        this.scanProgress = undefined;
        this.hasScanned = true;
      });
    } catch (e) {
      if (token !== this.scanToken) {
        return;
      }
      runInAction(() => {
        this.isScanning = false;
        this.scanProgress = undefined;
        this.lastError = e instanceof Error ? e.message : String(e);
      });
    }
  }

  /** Navigates Atlas's main Library straight to a film roll, digital shoot, or gallery folder */
  /**
   * Lineage opened on a folder of the Sources panel: an origin Source shows only its own rolls; a roll or a
   * gallery, or a folder inside one, is inspected alone with what it is linked to
   */
  @action.bound async inspectFolder(path: string): Promise<void> {
    const { uiStore, locationStore } = this.rootStore;
    uiStore.openLineage();
    const origin = this.originLocations.find((location) => location.path === path);
    if (origin !== undefined) {
      this.showOrigins(new Set([origin.id]));
      return;
    }
    await when(() => this.hasScanned && !this.isScanning);
    const node = lineageNodeAt(this.graph, path);
    if (node !== undefined) {
      uiStore.openLineage({ ...node, inspect: true });
    } else {
      const isGallery = this.galleryLocations.some((location) => location.path === path);
      const isSource = locationStore.locationList.some((location) => location.path === path);
      AppToaster.show(
        {
          message: isGallery
            ? 'All galleries are shown: pick a gallery folder to inspect it alone'
            : isSource
            ? 'This Source is not an origin or a gallery: choose what it is under the wrench in Lineage'
            : 'No photo in this folder is traced yet',
          timeout: 6000,
        },
        'lineage-inspect',
      );
    }
  }

  /**
   * Where the drawer shows an export from: its thumbnail, made first when it is missing, never the
   * full-size file (decoding those froze switching between folders). Undefined when it cannot be shown.
   */
  async frameSrc(fileId: string): Promise<string | undefined> {
    const { workspaceStore, imageLoader } = this.rootStore;
    const source = (await workspaceStore.fetchImageSources([fileId])).get(fileId);
    if (source === undefined) {
      return undefined;
    }
    try {
      const target = { ...source.file, thumbnailPath: source.path, setThumbnailPath: () => {} };
      await imageLoader.ensureThumbnail(target, true);
      return source.src;
    } catch {
      return undefined;
    }
  }

  /** A frame shown large: the file itself when the browser can show it, else its thumbnail */
  async previewSrc(fileId: string): Promise<string | undefined> {
    const { workspaceStore, imageLoader } = this.rootStore;
    const source = (await workspaceStore.fetchImageSources([fileId])).get(fileId);
    if (source === undefined) {
      return undefined;
    }
    return imageLoader.isShownDirectly(source.file.extension)
      ? encodeFilePath(source.file.absolutePath)
      : this.frameSrc(fileId);
  }

  /** A folder shown in the library, and opened and selected in the Sources panel */
  @action.bound openFolderInLibrary(
    folder: Pick<LineageFolderNode, 'locationId' | 'folderPath'>,
    highlightFileId?: string,
  ): void {
    const { uiStore, fileStore } = this.rootStore;
    uiStore.closeLineage();
    uiStore.openLibrary();
    uiStore.replaceSearchCriterias([
      new ClientStringSearchCriteria('absolutePath', folder.folderPath, 'startsWith'),
    ]);
    uiStore.revealInSources(folder.locationId, folder.folderPath);
    if (highlightFileId !== undefined) {
      setTimeout(() => {
        const idx = fileStore.getIndex(highlightFileId);
        if (idx !== undefined) {
          const file = fileStore.fileList[idx];
          if (file !== undefined) {
            uiStore.selectFile(file, true);
          }
        }
      }, 250);
    }
  }
}

export default LineageStore;
