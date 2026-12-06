import fs from 'fs';
import { action, computed, makeObservable, observable, runInAction } from 'mobx';

import {
  buildLineageGraph,
  LineageFileRef,
  LineageFolderNode,
  LineageGraph,
  LineageMatch,
  parseXmpLineage,
  XmpLineageMeta,
} from 'common/lineage';
import { LineageCacheRow, LineageDatabase } from '../../backend/lineage-db';
import { ClientStringSearchCriteria } from '../entities/SearchCriteria';
import RootStore from './RootStore';

export type LocationLineageRole = 'origin' | 'gallery' | 'off';

const ROLES_STORAGE_KEY = 'atlas-lineage-roles-v1';
const XMP_HEADER_BYTES = 128 * 1024;
const SCAN_CONCURRENCY = 16;

const EMPTY_GRAPH: LineageGraph = {
  sources: [],
  galleries: [],
  edges: [],
  byGalleryFileId: new Map(),
  bySourceFileId: new Map(),
};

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

  @observable.ref graph: LineageGraph = EMPTY_GRAPH;
  @observable isScanning = false;
  @observable scanProgress: { done: number; total: number } | undefined = undefined;
  @observable hasScanned = false;
  @observable lastError: string | undefined = undefined;

  constructor(db: LineageDatabase, rootStore: RootStore) {
    this.db = db;
    this.rootStore = rootStore;
    makeObservable(this);
    this.loadSavedRoles();
  }

  private loadSavedRoles(): void {
    try {
      const raw = localStorage.getItem(ROLES_STORAGE_KEY);
      if (raw !== null) {
        const parsed = JSON.parse(raw) as Record<string, LocationLineageRole>;
        for (const [id, role] of Object.entries(parsed)) {
          if (role === 'origin' || role === 'gallery' || role === 'off') {
            this.roles.set(id, role);
          }
        }
      }
    } catch {
      // Ignore malformed localStorage
    }
  }

  private persistRoles(): void {
    try {
      const obj: Record<string, LocationLineageRole> = {};
      this.roles.forEach((role, id) => {
        obj[id] = role;
      });
      localStorage.setItem(ROLES_STORAGE_KEY, JSON.stringify(obj));
    } catch {
      // Ignore storage quota errors
    }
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

  @computed get originLocationIds(): string[] {
    return this.rootStore.locationStore.locationList
      .filter((loc) => this.roleOf(loc.id) === 'origin')
      .map((loc) => loc.id);
  }

  @computed get galleryLocationIds(): string[] {
    return this.rootStore.locationStore.locationList
      .filter((loc) => this.roleOf(loc.id) === 'gallery')
      .map((loc) => loc.id);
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
  @action.bound openFolderInLibrary(folderPath: string, highlightFileId?: string): void {
    const { uiStore, fileStore } = this.rootStore;
    uiStore.closeLineage();
    uiStore.openLibrary();
    uiStore.replaceSearchCriterias([
      new ClientStringSearchCriteria('absolutePath', folderPath, 'startsWith'),
    ]);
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
