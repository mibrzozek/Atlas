import Dexie from 'dexie';

import { XmpLineageMeta } from 'common/lineage';

/**
 * Cached XMP lineage headers extracted read-only from gallery exports (and optionally origins),
 * stored in a dedicated IndexedDB database so the main `Allusion` library DB schema stays untouched.
 */
export const LINEAGE_DB_NAME = 'Atlas_Lineage';

export interface LineageCacheRow {
  fileId: string;
  /** File modification timestamp (ms) + byte size so edits invalidate the cached entry automatically */
  mtime: number;
  size: number;
  meta: XmpLineageMeta;
}

export class LineageDatabase {
  private readonly db: Dexie;

  constructor(name = LINEAGE_DB_NAME) {
    this.db = new Dexie(name);
    this.db.version(1).stores({ headers: 'fileId' });
  }

  private get headers(): Dexie.Table<LineageCacheRow, string> {
    return this.db.table('headers');
  }

  async fetchByIds(fileIds: string[]): Promise<(LineageCacheRow | undefined)[]> {
    return this.headers.bulkGet(fileIds);
  }

  async saveMany(rows: LineageCacheRow[]): Promise<void> {
    if (rows.length > 0) {
      await this.headers.bulkPut(rows);
    }
  }

  async pruneExcept(validFileIds: ReadonlySet<string>): Promise<void> {
    const existingKeys = await this.headers.toCollection().primaryKeys();
    const staleKeys = existingKeys.filter((id) => !validFileIds.has(id));
    if (staleKeys.length > 0) {
      await this.headers.bulkDelete(staleKeys);
    }
  }

  async clear(): Promise<void> {
    await this.headers.clear();
  }
}
