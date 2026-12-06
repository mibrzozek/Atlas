/**
 * Pure film-roll & digital-shoot to gallery lineage matching and bipartite graph layout.
 * Zero DOM/Electron/filesystem dependencies — 100% deterministic and unit-testable.
 *
 * Matching priority (strictly read-only):
 *  1. XMP document lineage (`xmpMM:OriginalDocumentID` / `stRef:documentID`)
 *  2. Lightroom `crs:RawFileName` (exact filename or stem; disambiguated by capture date when needed)
 *  3. Exported filename stem fallback (only when unique across origins)
 */

import { isRawExtension } from '../src/api/file';

export type OriginKind = 'film' | 'digital';

export interface XmpLineageMeta {
  rawFileName?: string;
  originalDocumentID?: string;
  derivedDocumentID?: string;
  preservedFileName?: string;
  dateTimeOriginal?: string;
}

export interface LineageFileRef {
  id: string;
  locationId: string;
  name: string;
  /** Path relative to the file's Atlas Location root (forward or back slashes) */
  relativePath: string;
  absolutePath: string;
  extension: string;
  /** Capture/creation timestamp in ms (for disambiguating reused digital filenames like IMG_0001) */
  dateCreated?: number;
}

export interface LineageMatch {
  sourceFile: LineageFileRef;
  galleryFile: LineageFileRef;
  sourceFolderId: string;
  galleryFolderId: string;
  matchedBy: 'documentId' | 'rawFileName' | 'stem';
}

export interface LineageFolderNode {
  /** Stable key: `${locationId}::${folderName}` */
  id: string;
  name: string;
  locationId: string;
  /** Full OS path of this folder (used by Open in Library / Explorer) */
  folderPath: string;
  /** Only set on origin folders */
  kind?: OriginKind;
  totalFiles: number;
  linkedFiles: number;
  /** Representative file id for thumbnail preview */
  coverFileId?: string;
}

export interface LineageEdge {
  id: string;
  sourceFolderId: string;
  galleryFolderId: string;
  count: number;
  matches: LineageMatch[];
}

export interface LineageGraph {
  sources: LineageFolderNode[];
  galleries: LineageFolderNode[];
  edges: LineageEdge[];
  byGalleryFileId: ReadonlyMap<string, LineageMatch>;
  bySourceFileId: ReadonlyMap<string, LineageMatch[]>;
}

/** Decodes basic XML character entities found in XMP attribute and element values */
function decodeXmlEntities(text: string): string {
  return text
    .replace(/&apos;/g, '\u0027')
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

/** Extracts Lightroom/Adobe XMP lineage fields from the raw latin1 header chunk of an image */
export function parseXmpLineage(rawChunk: string): XmpLineageMeta {
  const start = rawChunk.indexOf('<x:xmpmeta');
  if (start === -1) {
    return {};
  }
  const end = rawChunk.indexOf('</x:xmpmeta>', start);
  const xmp = end !== -1 ? rawChunk.slice(start, end + 12) : rawChunk.slice(start);

  const pick = (...res: RegExp[]): string | undefined => {
    for (const re of res) {
      const m = re.exec(xmp);
      const val = m?.[1]?.trim();
      if (val !== undefined && val.length > 0) {
        return decodeXmlEntities(val);
      }
    }
    return undefined;
  };

  const rawFileName = pick(
    /crs:RawFileName="([^"]+)"/,
    /<crs:RawFileName>([^<]+)<\/crs:RawFileName>/,
  );
  const originalDocumentID = pick(
    /xmpMM:OriginalDocumentID="([^"]+)"/,
    /<xmpMM:OriginalDocumentID>([^<]+)<\/xmpMM:OriginalDocumentID>/,
  );
  const derivedDocumentID = pick(
    /stRef:originalDocumentID="([^"]+)"/,
    /<stRef:originalDocumentID>([^<]+)<\/stRef:originalDocumentID>/,
    /stRef:documentID="([^"]+)"/,
    /<stRef:documentID>([^<]+)<\/stRef:documentID>/,
  );
  const preservedFileName = pick(
    /xmpMM:PreservedFileName="([^"]+)"/,
    /<xmpMM:PreservedFileName>([^<]+)<\/xmpMM:PreservedFileName>/,
  );
  const dateTimeOriginal = pick(
    /exif:DateTimeOriginal="([^"]+)"/,
    /<exif:DateTimeOriginal>([^<]+)<\/exif:DateTimeOriginal>/,
    /xmp:CreateDate="([^"]+)"/,
    /<xmp:CreateDate>([^<]+)<\/xmp:CreateDate>/,
  );

  return {
    ...(rawFileName !== undefined ? { rawFileName } : undefined),
    ...(originalDocumentID !== undefined ? { originalDocumentID } : undefined),
    ...(derivedDocumentID !== undefined ? { derivedDocumentID } : undefined),
    ...(preservedFileName !== undefined ? { preservedFileName } : undefined),
    ...(dateTimeOriginal !== undefined ? { dateTimeOriginal } : undefined),
  };
}

/** First-level folder name directly beneath a Location root (e.g. `R189` or `135 TURKEY WHALE`) */
export function topFolderOf(relativePath: string, fallbackName: string): string {
  const normalized = relativePath.replace(/\\/g, '/').replace(/^\/+/, '');
  const slash = normalized.indexOf('/');
  return slash > 0 ? normalized.slice(0, slash) : fallbackName;
}

/** Joins a location root and top folder name while preserving the root's path separator */
function joinFolderPath(root: string, folderName: string, isRootItself: boolean): string {
  if (isRootItself) {
    return root;
  }
  const sep = root.includes('\\') ? '\\' : '/';
  const cleanRoot = root.replace(/[\\/]+$/, '');
  return `${cleanRoot}${sep}${folderName}`;
}

/**
 * What an origin was made on: film, digital, or a medium of the user's own ("Instant", "Phone"). Named so
 * because a tag is already something else in Atlas. Unchosen, it is what its folder names suggest
 */
export type Medium = string;

export const FILM: Medium = 'film';
export const DIGITAL: Medium = 'digital';

/** A medium as it is shown */
export function mediumName(medium: Medium): string {
  return medium === FILM ? 'Film' : medium === DIGITAL ? 'Digital' : medium;
}

/** A new medium's name, or nothing when it is empty or one already there (in any case) */
export function newMedium(name: string, mediums: readonly Medium[]): Medium | undefined {
  const trimmed = name.trim();
  const taken = [FILM, DIGITAL, ...mediums].map((m) => mediumName(m).toLowerCase());
  return trimmed === '' || taken.includes(trimmed.toLowerCase()) ? undefined : trimmed;
}

/** The origins on show: every one (also those found later), or the ones chosen */
export type OriginChoice = 'all' | ReadonlySet<string>;

export const isOriginShown = (choice: OriginChoice, id: string): boolean =>
  choice === 'all' || choice.has(id);

/** The choice with one origin turned on or off; with every one on it is `all` again */
export function toggleOrigin(
  choice: OriginChoice,
  id: string,
  allIds: readonly string[],
): OriginChoice {
  const shown = new Set(choice === 'all' ? allIds : choice);
  if (shown.has(id)) {
    shown.delete(id);
  } else {
    shown.add(id);
  }
  return allIds.every((each) => shown.has(each)) ? 'all' : shown;
}

/** Infers whether an origin folder is a film scan roll or a digital RAW shoot */
/** A roll or a gallery folder of the graph, by what it is and its id */
export type LineageNodeRef = { type: 'source' | 'gallery'; id: string };

const comparablePath = (path: string) => path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();

/**
 * The roll or gallery folder a folder of the Sources panel is, or lies inside (the deepest one, should a
 * Source with files of its own be a folder of the graph as well); nothing for a folder Lineage does not read
 */
export function lineageNodeAt(
  graph: Pick<LineageGraph, 'sources' | 'galleries'>,
  path: string,
): LineageNodeRef | undefined {
  const asked = comparablePath(path);
  const candidates = [
    ...graph.sources.map((node) => ({ type: 'source' as const, node })),
    ...graph.galleries.map((node) => ({ type: 'gallery' as const, node })),
  ].filter(({ node }) => {
    const folder = comparablePath(node.folderPath);
    return asked === folder || asked.startsWith(`${folder}/`);
  });
  if (candidates.length === 0) {
    return undefined;
  }
  const [deepest] = candidates.sort((a, b) => b.node.folderPath.length - a.node.folderPath.length);
  return { type: deepest.type, id: deepest.node.id };
}

export function inferOriginKind(
  locationName: string,
  folderName: string,
  extensions: ReadonlySet<string>,
): OriginKind {
  if (/^R\d{2,4}\b/i.test(folderName)) {
    return 'film';
  }
  const combined = `${locationName} ${folderName}`.toLowerCase();
  if (/\b(film|roll|scans?|analog|35mm|120mm)\b/.test(combined)) {
    return 'film';
  }
  for (const ext of extensions) {
    if (isRawExtension(ext)) {
      return 'digital';
    }
  }
  if (/\b(shoots?|digital|raw|client)\b/.test(combined)) {
    return 'digital';
  }
  if (extensions.has('tif') || extensions.has('tiff')) {
    return 'film';
  }
  return 'digital';
}

/** Extracts the lowercase filename stem without extension */
export function fileStem(name: string): string {
  const base = name.replace(/^.*[\\/]/, '');
  const dot = base.lastIndexOf('.');
  return (dot > 0 ? base.slice(0, dot) : base).toLowerCase();
}

/** Natural descending comparator so `R189` sorts above `R188` and `136` above `135` */
function compareNaturalDesc(a: string, b: string): number {
  return b.localeCompare(a, undefined, { numeric: true, sensitivity: 'base' });
}

/** Parses ISO-8601 or colon-formatted EXIF timestamps (`YYYY:MM:DD HH:MM:SS`) into epoch ms */
function parseExifDate(raw: string): number {
  const normalized = raw
    .trim()
    .replace(/^(\d{4}):(\d{2}):(\d{2})(?:[ T](\d{2}:\d{2}:\d{2}))?/, (_, y, m, d, t) =>
      t !== undefined ? `${y}-${m}-${d}T${t}` : `${y}-${m}-${d}`,
    );
  return Date.parse(normalized);
}

/** Picks the best candidate when multiple origin files share a generic digital filename (e.g. IMG_0001) */
function disambiguateByDate(
  candidates: readonly { file: LineageFileRef; folderId: string }[],
  galleryFile: LineageFileRef,
  meta?: XmpLineageMeta,
): { file: LineageFileRef; folderId: string } | undefined {
  if (candidates.length === 0) {
    return undefined;
  }
  if (candidates.length === 1) {
    return candidates[0];
  }
  const parsedXmpTime =
    meta?.dateTimeOriginal !== undefined ? parseExifDate(meta.dateTimeOriginal) : NaN;
  const targetTime = Number.isFinite(parsedXmpTime) ? parsedXmpTime : galleryFile.dateCreated;
  if (targetTime === undefined || !Number.isFinite(targetTime)) {
    return undefined;
  }
  let best = candidates[0];
  let bestDiff = Infinity;
  let secondBestDiff = Infinity;
  for (const cand of candidates) {
    const t = cand.file.dateCreated;
    if (t === undefined) {
      continue;
    }
    const diff = Math.abs(t - targetTime);
    if (diff < bestDiff) {
      secondBestDiff = bestDiff;
      bestDiff = diff;
      best = cand;
    } else if (diff < secondBestDiff) {
      secondBestDiff = diff;
    }
  }
  // Accept if within 48 hours and clearly closer than any runner-up
  const MAX_DIFF_MS = 48 * 3600 * 1000;
  return bestDiff <= MAX_DIFF_MS && bestDiff < secondBestDiff ? best : undefined;
}

/**
 * Builds the complete bipartite Origin (Film Rolls & Digital Shoots) → Gallery Lineage Graph.
 */
export function buildLineageGraph(
  originFiles: readonly LineageFileRef[],
  galleryFiles: readonly LineageFileRef[],
  xmpByFileId: ReadonlyMap<string, XmpLineageMeta>,
  locationMeta: ReadonlyMap<string, { name: string; path: string }>,
): LineageGraph {
  type Entry = { file: LineageFileRef; folderId: string };
  const byDocId = new Map<string, Entry>();
  const byExactName = new Map<string, Entry[]>();
  const byStem = new Map<string, Entry[]>();

  const sourceBuckets = new Map<
    string,
    {
      name: string;
      locationId: string;
      folderPath: string;
      extensions: Set<string>;
      files: LineageFileRef[];
    }
  >();

  const pushMap = (map: Map<string, Entry[]>, key: string, entry: Entry) => {
    const list = map.get(key);
    if (list !== undefined) {
      list.push(entry);
    } else {
      map.set(key, [entry]);
    }
  };

  for (const file of originFiles) {
    const loc = locationMeta.get(file.locationId) ?? { name: 'Source', path: '' };
    const normalizedRel = file.relativePath.replace(/\\/g, '/').replace(/^\/+/, '');
    const hasSubfolder = normalizedRel.includes('/');
    const folderName = topFolderOf(file.relativePath, loc.name);
    const folderId = `${file.locationId}::${folderName}`;

    let bucket = sourceBuckets.get(folderId);
    if (bucket === undefined) {
      bucket = {
        name: folderName,
        locationId: file.locationId,
        folderPath: joinFolderPath(loc.path, folderName, !hasSubfolder),
        extensions: new Set<string>(),
        files: [],
      };
      sourceBuckets.set(folderId, bucket);
    }
    bucket.files.push(file);
    bucket.extensions.add(file.extension.toLowerCase());

    const entry: Entry = { file, folderId };
    pushMap(byExactName, file.name.toLowerCase(), entry);
    pushMap(byStem, fileStem(file.name), entry);

    const originMeta = xmpByFileId.get(file.id);
    if (originMeta?.originalDocumentID !== undefined) {
      byDocId.set(originMeta.originalDocumentID.toLowerCase(), entry);
    }
  }

  const galleryBuckets = new Map<
    string,
    {
      name: string;
      locationId: string;
      folderPath: string;
      files: LineageFileRef[];
    }
  >();

  const byGalleryFileId = new Map<string, LineageMatch>();
  const bySourceFileId = new Map<string, LineageMatch[]>();
  const edgeMap = new Map<string, LineageEdge>();
  const linkedSourceFilesByFolder = new Map<string, Set<string>>();
  const linkedGalleryFilesByFolder = new Map<string, Set<string>>();

  for (const gFile of galleryFiles) {
    const loc = locationMeta.get(gFile.locationId) ?? { name: 'Gallery', path: '' };
    const normalizedRel = gFile.relativePath.replace(/\\/g, '/').replace(/^\/+/, '');
    const hasSubfolder = normalizedRel.includes('/');
    const folderName = topFolderOf(gFile.relativePath, loc.name);
    const gFolderId = `${gFile.locationId}::${folderName}`;

    let gBucket = galleryBuckets.get(gFolderId);
    if (gBucket === undefined) {
      gBucket = {
        name: folderName,
        locationId: gFile.locationId,
        folderPath: joinFolderPath(loc.path, folderName, !hasSubfolder),
        files: [],
      };
      galleryBuckets.set(gFolderId, gBucket);
    }
    gBucket.files.push(gFile);

    const meta = xmpByFileId.get(gFile.id);
    let hit: Entry | undefined;
    let matchedBy: LineageMatch['matchedBy'] | undefined;

    // Tier 1: XMP Document ID
    if (meta !== undefined) {
      const docKey = (meta.derivedDocumentID ?? meta.originalDocumentID)?.toLowerCase();
      if (docKey !== undefined && byDocId.has(docKey)) {
        hit = byDocId.get(docKey);
        matchedBy = 'documentId';
      }
    }

    // Tier 2: Lightroom crs:RawFileName or xmpMM:PreservedFileName
    if (hit === undefined && meta !== undefined) {
      const rawName = meta.rawFileName ?? meta.preservedFileName;
      if (rawName !== undefined) {
        const exactList = byExactName.get(rawName.toLowerCase());
        const exactHit =
          exactList !== undefined ? disambiguateByDate(exactList, gFile, meta) : undefined;
        if (exactHit !== undefined) {
          hit = exactHit;
          matchedBy = 'rawFileName';
        } else {
          const stemList = byStem.get(fileStem(rawName));
          const stemHit =
            stemList !== undefined ? disambiguateByDate(stemList, gFile, meta) : undefined;
          if (stemHit !== undefined) {
            hit = stemHit;
            matchedBy = 'rawFileName';
          }
        }
      }
    }

    // Tier 3: Exported filename stem fallback (only when unambiguous)
    if (hit === undefined) {
      const stemList = byStem.get(fileStem(gFile.name));
      if (stemList !== undefined) {
        const stemHit =
          stemList.length === 1 ? stemList[0] : disambiguateByDate(stemList, gFile, meta);
        if (stemHit !== undefined) {
          hit = stemHit;
          matchedBy = 'stem';
        }
      }
    }

    if (hit !== undefined && matchedBy !== undefined && hit.file.id !== gFile.id) {
      const match: LineageMatch = {
        sourceFile: hit.file,
        galleryFile: gFile,
        sourceFolderId: hit.folderId,
        galleryFolderId: gFolderId,
        matchedBy,
      };
      byGalleryFileId.set(gFile.id, match);
      const srcMatches = bySourceFileId.get(hit.file.id);
      if (srcMatches !== undefined) {
        srcMatches.push(match);
      } else {
        bySourceFileId.set(hit.file.id, [match]);
      }

      const edgeId = `${hit.folderId}=>${gFolderId}`;
      let edge = edgeMap.get(edgeId);
      if (edge === undefined) {
        edge = {
          id: edgeId,
          sourceFolderId: hit.folderId,
          galleryFolderId: gFolderId,
          count: 0,
          matches: [],
        };
        edgeMap.set(edgeId, edge);
      }
      edge.count++;
      edge.matches.push(match);

      let sSet = linkedSourceFilesByFolder.get(hit.folderId);
      if (sSet === undefined) {
        sSet = new Set();
        linkedSourceFilesByFolder.set(hit.folderId, sSet);
      }
      sSet.add(hit.file.id);

      let gSet = linkedGalleryFilesByFolder.get(gFolderId);
      if (gSet === undefined) {
        gSet = new Set();
        linkedGalleryFilesByFolder.set(gFolderId, gSet);
      }
      gSet.add(gFile.id);
    }
  }

  // Sort sources naturally descending (newest rolls like R189 at top)
  const sources: LineageFolderNode[] = [...sourceBuckets.entries()]
    .map(([id, b]) => {
      const locName = locationMeta.get(b.locationId)?.name ?? '';
      return {
        id,
        name: b.name,
        locationId: b.locationId,
        folderPath: b.folderPath,
        kind: inferOriginKind(locName, b.name, b.extensions),
        totalFiles: b.files.length,
        linkedFiles: linkedSourceFilesByFolder.get(id)?.size ?? 0,
        coverFileId: b.files[0]?.id,
      };
    })
    .sort((a, b) => compareNaturalDesc(a.name, b.name));

  const sourceOrder = new Map(sources.map((s, idx) => [s.id, idx]));
  const edges = [...edgeMap.values()];

  // Barycenter ordering for galleries to minimize Bezier ribbon crossings
  const galleryAccum = new Map<string, { weightedSum: number; totalWeight: number }>();
  for (const edge of edges) {
    const idx = sourceOrder.get(edge.sourceFolderId);
    if (idx !== undefined) {
      const acc = galleryAccum.get(edge.galleryFolderId);
      if (acc !== undefined) {
        acc.weightedSum += idx * edge.count;
        acc.totalWeight += edge.count;
      } else {
        galleryAccum.set(edge.galleryFolderId, {
          weightedSum: idx * edge.count,
          totalWeight: edge.count,
        });
      }
    }
  }
  const galleryBarycenter = new Map<string, number>();
  for (const [gId, acc] of galleryAccum) {
    if (acc.totalWeight > 0) {
      galleryBarycenter.set(gId, acc.weightedSum / acc.totalWeight);
    }
  }

  const galleries: LineageFolderNode[] = [...galleryBuckets.entries()]
    .map(([id, b]) => ({
      id,
      name: b.name,
      locationId: b.locationId,
      folderPath: b.folderPath,
      totalFiles: b.files.length,
      linkedFiles: linkedGalleryFilesByFolder.get(id)?.size ?? 0,
      coverFileId: b.files[0]?.id,
    }))
    .sort((a, b) => {
      const ba = galleryBarycenter.get(a.id);
      const bb = galleryBarycenter.get(b.id);
      if (ba !== undefined && bb !== undefined && Math.abs(ba - bb) > 1e-4) {
        return ba - bb;
      }
      return compareNaturalDesc(a.name, b.name);
    });

  return {
    sources,
    galleries,
    edges,
    byGalleryFileId,
    bySourceFileId,
  };
}
