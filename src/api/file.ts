import { ID } from './id';

export type FileDTO = {
  id: ID;
  /** Identifier for a file that persists after renaming/moving (retrieved from fs.Stats.ino) */
  ino: string;
  locationId: ID;
  /** Path relative to Location */
  relativePath: string;
  absolutePath: string;
  tags: ID[];
  /** When the file was imported into Allusion */
  dateAdded: Date;
  /** When the file was last modified on disk */
  dateModified: Date;
  /**
   * When the file was last indexed in Allusion: concerning the metadata and thumbnail.
   * If the system's modified date of the file exceeds this date, those properties shoudld be re-initialized
   **/
  dateLastIndexed: Date;

  /** Duplicate data; also exists as part of the absolutePath. Used for DB queries */
  name: string;
  /** in lowercase, without the dot */
  extension: IMG_EXTENSIONS_TYPE;
  /** Size in bytes */
  size: number;
  width: number;
  height: number;
  /** Date when this file was created (from the OS, not related to Allusion) */
  dateCreated: Date;
};

export const RAW_EXTENSIONS = [
  'cr2',
  'cr3',
  'arw',
  'nef',
  'nrw',
  'raf',
  'dng',
  'orf',
  'rw2',
  'pef',
  'srw',
] as const;
export type RAW_EXTENSIONS_TYPE = (typeof RAW_EXTENSIONS)[number];

const RAW_EXTENSION_SET: ReadonlySet<string> = new Set(RAW_EXTENSIONS);

export function isRawExtension(ext: string): boolean {
  return RAW_EXTENSION_SET.has(ext.toLowerCase().replace(/^\./, ''));
}

export const IMG_EXTENSIONS = [
  'gif',
  'png',
  'apng',
  'jpg',
  'jpeg',
  'jfif',
  'webp',
  'tif',
  'tiff',
  'bmp',
  'ico',
  'svg',
  'psd',
  'kra',

  // 'xcf', // Gimp
  'exr', // OpenEXR
  ...RAW_EXTENSIONS,
  // 'avif',
  // 'heic', // not supported by Sharp out of the box https://github.com/lovell/sharp/issues/2871
  // TODO: 'blend', etc.?
] as const;
export type IMG_EXTENSIONS_TYPE = (typeof IMG_EXTENSIONS)[number];
