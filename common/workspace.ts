/**
 * Workspaces: endless surfaces on which images and texts are arranged by hand. This is the maths of them:
 * the camera that looks at the surface, where new images go, which objects are in view, the order from
 * back to front (the layers), and the grid behind it all. Positions and sizes are in "world" units: one
 * unit is one pixel at 100%.
 */

import { borderInsets, Crop, cropFromRow, innerImageRect, refitCrop, subjectFromRow } from './crop';
export { borderInsets, innerImageRect };
import { FileNaming, fileNamingFromRow } from './file-naming';
import { VideoProject, videoFromRow } from './video';

export interface Point {
  x: number;
  y: number;
}

export interface Size {
  width: number;
  height: number;
}

export interface Rect extends Point, Size {}

/** Where the camera looks: the world point at the top left of the view, and how much it is enlarged */
export interface Camera extends Point {
  zoom: number;
}

/**
 * Something on a workspace: an image, a text, or a background. A higher `z` is in front of (a layer above)
 * a lower one; backgrounds are drawn under everything else, whatever their layer.
 */
export type WorkspaceItem = WorkspaceImageItem | WorkspaceTextItem | WorkspaceBackgroundItem;

interface WorkspaceObject extends Rect {
  id: string;
  z: number;
  /** The group of layers it is in (`LayerGroup`), if any */
  groupId?: string;
  /** Hidden layers stay in the Layers panel but are not drawn on the canvas, pictures, or video */
  isHidden?: boolean;
}

/**
 * Layers put together under a name. Locked, they are one: selected, moved and sized together. Unlocked,
 * each can be changed on its own, and they stay together in the layers panel. Which objects are in it is
 * kept on the objects (`groupId`), so that undo takes it back with them.
 */
export interface LayerGroup {
  id: string;
  name: string;
  isLocked: boolean;
}

/** How a border around an image is sized: one width on all sides, or top/bottom and sides separately */
export type ImageBorderMode = 'equal' | 'split';

/** A frame around a photo on a workspace, in world units */
export interface ImageBorder {
  mode: ImageBorderMode;
  /** Top and bottom border width (and all four sides when `mode === 'equal'`) */
  topBottom: number;
  /** Left and right border width when `mode === 'split'` */
  sides: number;
  /** Any CSS colour, also a colour of the theme; empty is `PAPER_COLOR` */
  color: string;
}

/**
 * An image of the library. A photo's id is the id of its file; a copy of it (`common/wall.ts` or
 * duplicated on a workspace) has an id of its own, so one file can be on a workspace more than once
 */
export interface WorkspaceImageItem extends WorkspaceObject {
  kind: 'image';
  fileId: string;
  /** Width for height of the photo itself: its frame can be cut to another shape (a crop) */
  imageAspect: number;
  /** The part of the photo it shows, chosen by hand (`common/crop.ts`); without one, the middle */
  crop?: Crop;
  /** Where the subject of the photo is, as fractions of the whole photo: what shots frame on (`Director`) */
  subject?: Point;
  /** A border around the photo, inside `width` and `height` */
  border?: ImageBorder;
}

/** A text, such as the name of what a batch of images came from. Its size follows from its letters */
export interface WorkspaceTextItem extends WorkspaceObject {
  kind: 'text';
  text: string;
  /** Any CSS colour, also a colour of the theme such as `var(--accent-color)`; empty is the usual */
  color: string;
  fontSize: number;
  /** A font of its own (else the app's), a weight of its own, and whether it has a soft shadow */
  fontFamily?: string;
  fontWeight?: number;
  shadow?: boolean;
}

/** A sheet under images: of a colour and the shape of a paper format, such as A4 */
export interface WorkspaceBackgroundItem extends WorkspaceObject {
  kind: 'background';
  /** Any CSS colour, also a colour of the theme */
  color: string;
  /** The name of one of the `PAPER_FORMATS` */
  format: string;
}

/** An image to be put on a workspace, with the shape it is shown in */
export interface WorkspaceImage extends Size {
  fileId: string;
}

/** How a workspace is stored: one row of the `Atlas_Workspaces` database */
export interface WorkspaceRow {
  id: string;
  name: string;
  /** Its place among the workspaces */
  index: number;
  items: WorkspaceItem[];
  camera: Camera;
  isLocked: boolean;
  /** The groups of layers, those with layers in them */
  layerGroups: LayerGroup[];
  /** Its video, once one was started (`common/video.ts`) */
  video?: VideoProject;
  /** How the pictures and videos saved from it are named. Without one, the name of the user's choice */
  fileNaming?: FileNaming;
  /** The folder its pictures and videos are saved to, if one was chosen; else they ask for one when saved */
  saveFolder?: string;
}

// The camera

/**
 * Out to 20,000 pixels being one pixel, in to 32 times: endless, in practice. Photos nested in photos (a
 * zoom chain) span millions of units, and "Show everything" has to reach all of it
 */
export const MIN_ZOOM = 1 / 20000;
export const MAX_ZOOM = 32;

/** How far from the origin of the page the camera may be, in screen pixels, before it is moved along */
const MAX_ORIGIN_PIXELS = 500_000;

/**
 * Where the page has its zero on the workspace: near the camera. The browser places things with single
 * precision: millions of units from zero and zoomed in, that is tens of millions of pixels, where it is
 * several pixels off and leaves things out. Kept until the camera is far from it again, as moving it lays
 * out the page
 */
export function originFor(origin: Point, camera: Camera): Point {
  const away = Math.max(Math.abs(camera.x - origin.x), Math.abs(camera.y - origin.y)) * camera.zoom;
  return away <= MAX_ORIGIN_PIXELS ? origin : { x: Math.round(camera.x), y: Math.round(camera.y) };
}

export const START_CAMERA: Camera = { x: 0, y: 0, zoom: 1 };

/**
 * Whether the camera is still where a new workspace starts: it was never looked at, and opens with
 * everything in view. By value, as it is read back from the database after a restart
 */
export const isStartCamera = (camera: Camera): boolean =>
  camera.x === START_CAMERA.x && camera.y === START_CAMERA.y && camera.zoom === START_CAMERA.zoom;

/** How much one pixel of wheel turns the zoom: a notch of a mouse wheel (100) is about a fifth */
const ZOOM_PER_WHEEL_PIXEL = 0.002;

export function clampZoom(zoom: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
}

export function toScreen(camera: Camera, point: Point): Point {
  return { x: (point.x - camera.x) * camera.zoom, y: (point.y - camera.y) * camera.zoom };
}

export function toWorld(camera: Camera, point: Point): Point {
  return { x: point.x / camera.zoom + camera.x, y: point.y / camera.zoom + camera.y };
}

/** The camera moved along with a drag of the surface over this many screen pixels */
export function panBy(camera: Camera, dx: number, dy: number): Camera {
  return { x: camera.x - dx / camera.zoom, y: camera.y - dy / camera.zoom, zoom: camera.zoom };
}

/** Zooms by `factor`, keeping the world point under `screenPoint` (the pointer) where it is */
export function zoomAt(camera: Camera, screenPoint: Point, factor: number): Camera {
  const zoom = clampZoom(camera.zoom * factor);
  const anchor = toWorld(camera, screenPoint);
  return { x: anchor.x - screenPoint.x / zoom, y: anchor.y - screenPoint.y / zoom, zoom };
}

/**
 * The zoom factor for a turn of the wheel or a pinch of a touchpad (which Chromium reports as Ctrl + wheel).
 * Exponential, so that zooming in and out by the same amount ends where it began, and small touchpad
 * amounts zoom smoothly instead of in steps.
 */
export function wheelZoomFactor(deltaY: number): number {
  return Math.exp(-deltaY * ZOOM_PER_WHEEL_PIXEL);
}

/** The part of the world that is in view */
export function visibleRect(camera: Camera, view: Size): Rect {
  return {
    x: camera.x,
    y: camera.y,
    width: view.width / camera.zoom,
    height: view.height / camera.zoom,
  };
}

export function boundsOf(rects: readonly Rect[]): Rect | undefined {
  if (rects.length === 0) {
    return undefined;
  }
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const rect of rects) {
    left = Math.min(left, rect.x);
    top = Math.min(top, rect.y);
    right = Math.max(right, rect.x + rect.width);
    bottom = Math.max(bottom, rect.y + rect.height);
  }
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/**
 * The camera that shows all of `bounds` in the middle of the view. Not enlarged beyond `maxZoom`: 100%
 * for everything on a workspace, more for one image that is looked at closely.
 */
export function fitCamera(bounds: Rect, view: Size, padding = 48, maxZoom = 1): Camera {
  const zoom = clampZoom(
    Math.min(
      maxZoom,
      (view.width - 2 * padding) / Math.max(1, bounds.width),
      (view.height - 2 * padding) / Math.max(1, bounds.height),
    ),
  );
  return {
    x: bounds.x + bounds.width / 2 - view.width / zoom / 2,
    y: bounds.y + bounds.height / 2 - view.height / zoom / 2,
    zoom,
  };
}

/**
 * A camera `progress` (0 to 1) of the way from one to another. The middle of the view travels in a straight
 * line, and the zoom changes at an even pace to the eye (by its logarithm), as in a map.
 */
export function cameraBetween(from: Camera, to: Camera, progress: number, view: Size): Camera {
  const zoom = Math.exp(Math.log(from.zoom) + (Math.log(to.zoom) - Math.log(from.zoom)) * progress);
  const middleOf = (camera: Camera) => ({
    x: camera.x + view.width / camera.zoom / 2,
    y: camera.y + view.height / camera.zoom / 2,
  });
  const a = middleOf(from);
  const b = middleOf(to);
  const middle = { x: a.x + (b.x - a.x) * progress, y: a.y + (b.y - a.y) * progress };
  return { x: middle.x - view.width / zoom / 2, y: middle.y - view.height / zoom / 2, zoom };
}

// Placing images

/** The height of the rows a new batch of images is laid out in, like a gallery at its default size */
export const GROUP_ROW_HEIGHT = 240;
/** The space between images laid out together, as in the Library */
export const LAYOUT_GAP = 8;
/** The size of the letters of a new text */
export const LABEL_FONT_SIZE = 28;
/** The size of the letters of the name of a batch, written large above it */
export const GROUP_NAME_FONT_SIZE = 64;
/** Room above a batch for its name */
export const GROUP_LABEL_SPACE = Math.ceil(GROUP_NAME_FONT_SIZE * 1.25) + 16;
/** Between one batch and the next */
export const GROUP_SPACING = 160;

/** Where the next batch goes: to the right of everything that is there, at the top of it */
export function nextGroupOrigin(items: readonly Rect[]): Point {
  const bounds = boundsOf(items);
  return bounds === undefined
    ? { x: 0, y: 0 }
    : { x: bounds.x + bounds.width + GROUP_SPACING, y: bounds.y };
}

/**
 * How a batch is laid out when it has no layout of its own: justified rows in a block about as wide as a
 * monitor is for its height
 */
export function defaultLayout(shapes: readonly Size[]): WorkspaceLayout {
  const area = shapes.reduce(
    (sum, shape) =>
      sum + (GROUP_ROW_HEIGHT * aspectOf(shape) + LAYOUT_GAP) * (GROUP_ROW_HEIGHT + LAYOUT_GAP),
    0,
  );
  // Not Math.max(...list): that throws beyond some 100,000 values
  const widest = shapes.reduce(
    (max, shape) => Math.max(max, GROUP_ROW_HEIGHT * aspectOf(shape)),
    0,
  );
  return {
    kind: 'rows',
    width: Math.max(Math.sqrt((area * 16) / 9), widest),
    rowHeight: GROUP_ROW_HEIGHT,
  };
}

/**
 * Lays out a batch of images from `origin` down (below room for its name), in the order given.
 * `z` counts up from `firstZ`.
 */
export function placeGroup(
  images: readonly WorkspaceImage[],
  origin: Point,
  firstZ: number,
  layout: WorkspaceLayout = defaultLayout(images),
): WorkspaceImageItem[] {
  const rects = layOut(images, { x: origin.x, y: origin.y + GROUP_LABEL_SPACE }, layout);
  return images.map((image, i) => ({
    kind: 'image',
    id: image.fileId,
    fileId: image.fileId,
    imageAspect: aspectOf(image),
    ...rects[i],
    z: firstZ + i,
  }));
}

/**
 * A batch of images added in front of everything, with a text above them: the name of where they came
 * from, an object of its own that can be moved, changed or taken off. Its top left is at `origin` (where
 * it was dropped), or else next to what is there.
 */
export function addGroup(
  items: readonly WorkspaceItem[],
  label: string,
  images: readonly WorkspaceImage[],
  textId: string,
  measure: MeasureText,
  layout?: WorkspaceLayout,
  origin: Point = nextGroupOrigin(items),
): WorkspaceItem[] {
  const placed = placeGroup(images, origin, frontZ(items), layout);
  const z = frontZ([...items, ...placed]);
  const name = createText(textId, label, origin, z, measure, GROUP_NAME_FONT_SIZE);
  return [...items, ...placed, name];
}

// Layouts: the same as the views of the Library

/** The shapes images in a grid can be cut to: square, or 4 wide for 5 high (a portrait print) */
export type CropShape = '1:1' | '4:5';

export const CROP_ASPECTS: Record<CropShape, number> = { '1:1': 1, '4:5': 4 / 5 };

export type WorkspaceLayout = (
  | /** Rows of the same height that fill `width`, like the horizontal masonry view */
  { kind: 'rows'; width: number; rowHeight: number }
  /** Columns of the same width, each image going in the shortest, like the vertical masonry view */
  | { kind: 'columns'; columns: number; columnWidth: number }
  /**
   * Cells `cell` wide, like the grid view: each image cut to the shape of its cell (`crop`, as the grid
   * shows square thumbnails), or whole in the middle of a square cell
   */
  | { kind: 'grid'; columns: number; cell: number; crop?: CropShape }
) & {
  /** The space between images; the Library's when not given */
  gap?: number;
};

export type LayoutKind = WorkspaceLayout['kind'];

/** Width for height; a shape that is not known is taken to be square */
function aspectOf({ width, height }: Size): number {
  return width > 0 && height > 0 ? width / height : 1;
}

/** Where shapes go in a layout, in the order given, from `origin` */
export function layOut(shapes: readonly Size[], origin: Point, layout: WorkspaceLayout): Rect[] {
  const rects: Rect[] = [];
  const gap = layout.gap ?? LAYOUT_GAP;
  if (layout.kind === 'rows') {
    // As the gallery does it (wasm/masonry/src/layout.rs), in whole pixels: images are added to a row at
    // the height of the row until, with the space after each, it is wider than the width; then the row
    // is scaled to the width, the space after the last included. A last row that is not full stays as it is
    let top = 0;
    let row: Rect[] = [];
    let rowWidth = 0;
    for (const shape of shapes) {
      const width = Math.floor(layout.rowHeight * aspectOf(shape));
      const rect = { x: rowWidth, y: top, width, height: layout.rowHeight };
      rects.push(rect);
      row.push(rect);
      rowWidth += width + gap;
      if (rowWidth > layout.width) {
        const factor = layout.width / rowWidth;
        for (const r of row) {
          r.x = Math.floor(r.x * factor);
          r.width = Math.floor(r.width * factor);
          r.height = Math.floor(r.height * factor);
        }
        top += row[0].height + gap;
        row = [];
        rowWidth = 0;
      }
    }
    rects.forEach((rect) => {
      rect.x += origin.x;
      rect.y += origin.y;
    });
  } else if (layout.kind === 'columns') {
    const heights = new Array<number>(Math.max(1, layout.columns)).fill(0);
    for (const shape of shapes) {
      const column = heights.indexOf(Math.min(...heights));
      const height = Math.floor(layout.columnWidth / aspectOf(shape));
      rects.push({
        x: origin.x + column * (layout.columnWidth + gap),
        y: origin.y + heights[column],
        width: layout.columnWidth,
        height,
      });
      heights[column] += height + gap;
    }
  } else {
    const columns = Math.max(1, layout.columns);
    const { cell, crop } = layout;
    // A cut image fills a cell of its cut's shape; a whole one sits in the middle of a square cell
    const cellHeight = crop !== undefined ? cell / CROP_ASPECTS[crop] : cell;
    shapes.forEach((shape, i) => {
      const aspect = crop !== undefined ? CROP_ASPECTS[crop] : aspectOf(shape);
      // As wide as the cell, or as high: whichever it reaches first
      const isWide = aspect >= cell / cellHeight;
      const width = isWide ? cell : cellHeight * aspect;
      const height = isWide ? cell / aspect : cellHeight;
      rects.push({
        x: origin.x + (i % columns) * (cell + gap) + (cell - width) / 2,
        y: origin.y + Math.floor(i / columns) * (cellHeight + gap) + (cellHeight - height) / 2,
        width,
        height,
      });
    });
  }
  return rects;
}

/**
 * The order in which someone would read them: row by row from the top, each row from left to right.
 * Things whose middles are less than half the height of the first of a row apart are in that row.
 */
export function readingOrder<T extends Rect>(rects: readonly T[]): T[] {
  const byTop = [...rects].sort((a, b) => a.y + a.height / 2 - (b.y + b.height / 2));
  const order: T[] = [];
  let row: T[] = [];
  for (const rect of byTop) {
    const first = row[0];
    if (
      first !== undefined &&
      rect.y + rect.height / 2 - (first.y + first.height / 2) > first.height / 2
    ) {
      order.push(...row.sort((a, b) => a.x - b.x));
      row = [];
    }
    row.push(rect);
  }
  order.push(...row.sort((a, b) => a.x - b.x));
  return order;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

/** A number of rows or columns that makes about as wide a block as a monitor is for its height */
export function suggestedCount(kind: LayoutKind, count: number): number {
  const columns = Math.max(1, Math.round(Math.sqrt((count * 16) / 9)));
  return kind === 'rows' ? Math.max(1, Math.ceil(count / columns)) : Math.min(count, columns);
}

/** How a selection is laid out anew: besides the layout and the number of rows or columns */
export interface ArrangeOptions {
  /** The space between them, in units */
  gap: number;
  /** For a grid: the shape images are cut to; whole when not given */
  crop?: CropShape;
  /** For rows and columns: spaced out so that every row (column) reaches both edges (`spreadToEdges`) */
  fill?: boolean;
  /**
   * No row or column of a single image: the count is changed as little as needed (`evenGridColumns`,
   * and for rows and columns the count nearest the one asked for that leaves none alone)
   */
  even?: boolean;
  /** The ids in the order they are laid out in, instead of their reading order: for a shuffle */
  order?: readonly string[];
  /** Laid out under everything else, from its left edge, instead of where they are: apart from the rest */
  below?: boolean;
}

/**
 * How many columns a grid of `count` images gets, near `wanted`, so that its last row is not a lone
 * image: `wanted` itself when its last row is at least half full (the grid keeps the shape asked for),
 * else one that divides them, or else one whose last row is at least half full; the nearest such
 */
export function evenGridColumns(count: number, wanted: number): number {
  if (count < 2) {
    return 1;
  }
  const near = (c: number) => Math.abs(c - wanted);
  // From 2 on: a grid of one column is nothing but rows of one image
  const candidates = Array.from({ length: count - 1 }, (_, i) => i + 2).sort(
    (a, b) => near(a) - near(b),
  );
  const lastRow = (c: number) => count % c || c;
  const isHalfFull = (c: number) => lastRow(c) * 2 >= c && lastRow(c) > 1;
  return (
    candidates.find((c) => near(c) === 0 && isHalfFull(c)) ??
    candidates.find((c) => near(c) <= 3 && count % c === 0) ??
    candidates.find(isHalfFull) ??
    candidates.find((c) => count % c === 0) ??
    // All in one row: never reached, as `count` itself divides `count`
    count
  );
}

/** Whether a row (or column) of a layout has a single image in it, among more than one */
export function hasLoneImage(rects: readonly Rect[], kind: 'rows' | 'columns'): boolean {
  return (
    rects.length > 1 &&
    [...rowsAndColumnsOf(rects, kind).values()].some((line) => line.length === 1)
  );
}

/** The rows (or columns) of a layout: its rects grouped by where they are across */
export function rowsAndColumnsOf<T extends Rect>(
  rects: readonly T[],
  kind: 'rows' | 'columns',
): Map<number, T[]> {
  const across = kind === 'rows' ? 'y' : 'x';
  const lines = new Map<number, T[]>();
  for (const rect of rects) {
    const line = lines.get(rect[across]);
    if (line !== undefined) {
      line.push(rect);
    } else {
      lines.set(rect[across], [rect]);
    }
  }
  return lines;
}

/** The shape something is laid out in: an image whole, in the shape of its photo, unless it is cut */
function layoutShape(item: WorkspaceItem): Size {
  if (item.kind !== 'image') {
    return item;
  }
  if (item.border === undefined) {
    return { width: item.imageAspect, height: 1 };
  }
  const inner = innerImageRect(item);
  const { sides } = borderInsets(item);
  return { width: inner.height * item.imageAspect + 2 * sides, height: item.height };
}

/**
 * Some of the objects laid out anew, in reading order (or in `options.order`), where the first of them
 * was: in `count` rows, or in `count` columns or a grid of `count` columns. They keep about the size they
 * had (the middle one of their sizes) and end up in front of everything else. Backgrounds stay where they
 * are. With `options.even`, no row or column is left with a single image; with `options.below`, they
 * are laid out under the rest instead.
 */
export function arrangeItems(
  items: readonly WorkspaceItem[],
  ids: ReadonlySet<string>,
  kind: LayoutKind,
  count: number,
  options: ArrangeOptions = { gap: LAYOUT_GAP },
): WorkspaceItem[] {
  const inReadingOrder = readingOrder(
    items.filter((item) => ids.has(item.id) && item.kind !== 'background'),
  );
  const { order, gap, below } = options;
  const rest = below
    ? boundsOf(items.filter((item) => !ids.has(item.id) && item.kind !== 'background'))
    : undefined;
  const bounds =
    rest !== undefined
      ? { ...rest, y: rest.y + rest.height + gap, height: 0 }
      : boundsOf(inReadingOrder);
  if (bounds === undefined || inReadingOrder.length === 0) {
    return [...items];
  }
  const place = new Map(order?.map((id, i) => [id, i]));
  const chosen =
    order !== undefined
      ? [...inReadingOrder].sort((a, b) => (place.get(a.id) ?? 0) - (place.get(b.id) ?? 0))
      : inReadingOrder;
  const shapes = chosen.map(layoutShape);
  const rowHeight = median(chosen.map((item) => item.height));
  const widths = shapes.map((shape) => rowHeight * aspectOf(shape));
  const total = widths.reduce((sum, width) => sum + width + gap, 0);
  const widest = widths.reduce((max, width) => Math.max(max, width), 0);
  const columnWidth = median(chosen.map((item) => item.width));
  // A cut cell is taller than it is wide: its height counts as the width it goes with, or every
  // arrangement of what is already in such cells (a shuffle) would make them larger
  const cellAspect = kind === 'grid' && options.crop !== undefined ? CROP_ASPECTS[options.crop] : 1;
  const cell = median(chosen.map((item) => Math.max(item.width, item.height * cellAspect)));
  const layoutOf = (n: number): WorkspaceLayout =>
    kind === 'rows'
      ? {
          kind,
          gap,
          rowHeight,
          width: Math.max(total / n - gap, widest),
        }
      : kind === 'columns'
      ? { kind, gap, columns: n, columnWidth }
      : { kind, gap, columns: n, cell, crop: options.crop };
  const wanted = Math.max(1, Math.round(count));
  let rects = layOut(shapes, bounds, layoutOf(wanted));
  if (options.even && kind === 'grid') {
    rects = layOut(shapes, bounds, layoutOf(evenGridColumns(chosen.length, wanted)));
  } else if (options.even && kind !== 'grid' && hasLoneImage(rects, kind)) {
    // The count nearest the one asked for that leaves no image alone, if there is one: tried outwards
    // from it, one by one
    for (let step = 1; step < Math.max(wanted, chosen.length); step++) {
      const candidate = [wanted - step, wanted + step]
        .filter((n) => n >= 1 && n <= chosen.length)
        .map((n) => layOut(shapes, bounds, layoutOf(n)))
        .find((rectsOf) => !hasLoneImage(rectsOf, kind));
      if (candidate !== undefined) {
        rects = candidate;
        break;
      }
    }
  }
  // `layOut` for rows scales full rows down (`factor = width / rowWidth < 1`), so repeated row
  // arrangements (e.g. clicking Shuffle) would otherwise shrink the selection every time. Scale the
  // laid-out rects directly so the median row height matches `rowHeight` without shifting row breaks
  // (which preserves `options.even`) or ratcheting sizes upward via unscaled gaps.
  if (kind === 'rows' && rowHeight > 0) {
    const actualHeight = median(rects.map((r) => r.height));
    if (actualHeight > 0 && Math.abs(actualHeight - rowHeight) >= 0.5) {
      const scale = rowHeight / actualHeight;
      const rows = [...rowsAndColumnsOf(rects, 'rows').entries()]
        .sort(([ya], [yb]) => ya - yb)
        .map(([, row]) => row);
      let top = bounds.y;
      for (const row of rows) {
        const scaledHeight = Math.max(1, Math.round(row[0].height * scale));
        for (const r of row) {
          r.x = bounds.x + Math.floor((r.x - bounds.x) * scale);
          r.y = top;
          r.width = Math.max(1, Math.floor(r.width * scale));
          r.height = scaledHeight;
        }
        top += scaledHeight + gap;
      }
    }
  }
  if (options.fill && kind !== 'grid') {
    spreadToEdges(rects, kind);
  }
  let z = frontZ(items);
  const placed = new Map(
    chosen.map((item, i) => {
      const rect = rects[i];
      // A text gets letters of the size that fits; an image its new frame, cut or whole, and a crop
      // chosen by hand keeps its middle in the new shape
      const sized = resizeItem(item, rect.width);
      const placed = { ...sized, x: rect.x, y: rect.y, height: rect.height, z: z++ };
      const inner = placed.kind === 'image' ? innerImageRect(placed) : undefined;
      return [
        item.id,
        placed.kind === 'image'
          ? {
              ...placed,
              crop: refitCrop(
                placed.crop,
                placed.imageAspect,
                inner !== undefined ? inner.width / inner.height : rect.width / rect.height,
              ),
            }
          : placed,
      ];
    }),
  );
  return items.map((item) => placed.get(item.id) ?? item);
}

/**
 * Rows (or columns) of a layout spaced out, their sizes kept, so that each reaches from the first edge
 * of the block to the last, as the longest one does: images then lie on every border of the block. A row
 * of one image stays where it is. Changes the rects given.
 */
function spreadToEdges(rects: Rect[], kind: 'rows' | 'columns'): void {
  const [along, size] = kind === 'rows' ? (['x', 'width'] as const) : (['y', 'height'] as const);
  const start = rects.reduce((min, rect) => Math.min(min, rect[along]), Infinity);
  const end = rects.reduce((max, rect) => Math.max(max, rect[along] + rect[size]), -Infinity);
  for (const line of rowsAndColumnsOf(rects, kind).values()) {
    if (line.length < 2) {
      continue;
    }
    line.sort((a, b) => a[along] - b[along]);
    const free = end - start - line.reduce((sum, rect) => sum + rect[size], 0);
    const space = free / (line.length - 1);
    let position = start;
    for (const rect of line) {
      rect[along] = Math.round(position);
      position += rect[size] + space;
    }
    // Exactly on the far edge, whatever the rounding
    const last = line[line.length - 1];
    last[along] = end - last[size];
  }
}

/**
 * Two objects trade places: each goes to the middle of where the other was, as large as fits there in
 * its own shape (two cells of a grid simply trade). Both end up in front.
 */
export function swapItems(items: readonly WorkspaceItem[], a: string, b: string): WorkspaceItem[] {
  const first = items.find((item) => item.id === a);
  const second = items.find((item) => item.id === b);
  if (first === undefined || second === undefined || first === second) {
    return [...items];
  }
  const into = (item: WorkspaceItem, frame: Rect, z: number): WorkspaceItem => {
    const aspect = item.width / item.height;
    const width = Math.min(frame.width, frame.height * aspect);
    const sized = resizeItem(item, width);
    return {
      ...sized,
      x: frame.x + (frame.width - sized.width) / 2,
      y: frame.y + (frame.height - sized.height) / 2,
      z,
    };
  };
  const z = frontZ(items);
  const swapped = new Map([
    [first.id, into(first, second, z)],
    [second.id, into(second, first, z + 1)],
  ]);
  return items.map((item) => swapped.get(item.id) ?? item);
}

// Backgrounds

/** The shapes a background can have, as width for height; the first is the one a new one gets */
export const PAPER_FORMATS: readonly { name: string; aspect: number }[] = [
  { name: 'A4 portrait', aspect: 210 / 297 },
  { name: 'A4 landscape', aspect: 297 / 210 },
  { name: 'Letter portrait', aspect: 8.5 / 11 },
  { name: 'Letter landscape', aspect: 11 / 8.5 },
  { name: 'Square', aspect: 1 },
  { name: '4:5 portrait', aspect: 4 / 5 },
  { name: '3:2 landscape', aspect: 3 / 2 },
  { name: '2:3 portrait', aspect: 2 / 3 },
  { name: '16:9 landscape', aspect: 16 / 9 },
];

/** The colour of a new background: paper */
export const PAPER_COLOR = '#ffffff';

function aspectOfFormat(format: string): number {
  return (PAPER_FORMATS.find((f) => f.name === format) ?? PAPER_FORMATS[0]).aspect;
}

/** A sheet of paper with its middle at `center`, `height` high, at layer `z` */
export function createBackground(
  id: string,
  center: Point,
  height: number,
  z: number,
): WorkspaceBackgroundItem {
  const format = PAPER_FORMATS[0];
  const width = height * format.aspect;
  return {
    kind: 'background',
    id,
    color: PAPER_COLOR,
    format: format.name,
    x: center.x - width / 2,
    y: center.y - height / 2,
    width,
    height,
    z,
  };
}

/** A background of another colour or format; another format keeps its width and its top left */
export function changeBackground(
  item: WorkspaceBackgroundItem,
  changes: Partial<Pick<WorkspaceBackgroundItem, 'color' | 'format'>>,
): WorkspaceBackgroundItem {
  const changed = { ...item, ...changes };
  return { ...changed, height: changed.width / aspectOfFormat(changed.format) };
}

/**
 * What a sheet dragged over images can line up with as a whole: all the images it lies under, at least
 * two of them, as one block. The middle of an even grid is in a gap, which no single image lines up with.
 */
export function groupUnder(sheet: Rect, others: readonly WorkspaceItem[]): Rect | undefined {
  // Images only: the name of a batch above a grid would move its middle off the grid's
  const under = others.filter((other) => other.kind === 'image' && overlaps(sheet, other));
  return under.length >= 2 ? boundsOf(under) : undefined;
}

/** Letters on a light sheet, and on a dark one */
export const DARK_INK = '#1c1c1c';
export const LIGHT_INK = '#f4f4f4';

/**
 * The colour a text is drawn in: its own, or, without one, dark on a light sheet and light on a dark one,
 * so a text on white paper is readable and prints dark. Elsewhere undefined: the theme's text colour.
 * `resolve` turns a colour of the theme (`var(--…)`) into one that is known; one that stays unknown
 * leaves it to the theme too, which reads well on the theme's own colours.
 */
export function textInk(
  text: WorkspaceTextItem,
  items: readonly WorkspaceItem[],
  resolve: (color: string) => string = (color) => color,
): string | undefined {
  if (text.color !== '') {
    return text.color;
  }
  const middle = { x: text.x + text.width / 2, y: text.y + text.height / 2 };
  let sheet: WorkspaceBackgroundItem | undefined;
  for (const item of items) {
    if (item.kind === 'background' && (sheet === undefined || item.z > sheet.z)) {
      const isUnder =
        middle.x >= item.x &&
        middle.y >= item.y &&
        middle.x <= item.x + item.width &&
        middle.y <= item.y + item.height;
      sheet = isUnder ? item : sheet;
    }
  }
  const lightness = sheet === undefined ? undefined : lightnessOf(resolve(sheet.color));
  return lightness === undefined ? undefined : lightness > 0.55 ? DARK_INK : LIGHT_INK;
}

/** How light a colour written as #rgb, #rrggbb or rgb(…) looks, 0 to 1; undefined for anything else */
function lightnessOf(color: string): number | undefined {
  const value = color.trim();
  let channels: number[] | undefined;
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value)?.[1];
  if (hex !== undefined) {
    const full = hex.length === 3 ? [...hex].map((c) => c + c).join('') : hex;
    channels = [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16));
  } else {
    const rgb = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/i.exec(value);
    channels = rgb === null ? undefined : rgb.slice(1, 4).map(Number);
  }
  if (channels === undefined) {
    return undefined;
  }
  // The weights of how bright each looks to the eye (Rec. 709)
  const [r, g, b] = channels.map((c) => c / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Whether `inner` lies wholly within `outer` */
export function contains(outer: Rect, inner: Rect): boolean {
  return (
    inner.x >= outer.x &&
    inner.y >= outer.y &&
    inner.x + inner.width <= outer.x + outer.width &&
    inner.y + inner.height <= outer.y + outer.height
  );
}

// Snapping

/**
 * A line along which what is dragged lines up with something else, for as long as both reach (`line`); or
 * one of the gaps that are now of the same size (`gap`), across which it is drawn
 */
export interface SnapGuide {
  kind: 'line' | 'gap';
  /** For a line: vertical (x) or horizontal (y). For a gap: the gap is along x (side by side) or y */
  axis: 'x' | 'y';
  /** A line: the x of a vertical one, the y of a horizontal one. A gap: where across it is drawn */
  at: number;
  from: number;
  to: number;
}

/**
 * Moving `moving` by `dx, dy`, snapped so that one of its edges or its middle lines up with an edge or
 * the middle of one of the `others`, when it comes within `threshold` of it; each direction on its own.
 * Returns the move and the lines along which things line up.
 */
export function snapMove(
  moving: Rect,
  others: readonly Rect[],
  dx: number,
  dy: number,
  threshold: number,
  /** Groups to line up with as a whole, such as a grid of images a sheet is laid under */
  groups: readonly Rect[] = [],
): { dx: number; dy: number; guides: SnapGuide[] } {
  const targets = [...others, ...groups];
  const lines = (start: number, size: number) => [start, start + size / 2, start + size];
  const startOf = (rect: Rect, axis: 'x' | 'y') => (axis === 'x' ? rect.x : rect.y);
  const sizeOf = (rect: Rect, axis: 'x' | 'y') => (axis === 'x' ? rect.width : rect.height);

  /** The nearest move along one direction that lines an edge or middle up, or evens out a gap */
  const snapAxis = (axis: 'x' | 'y', offset: number) => {
    const start = startOf(moving, axis) + offset;
    const size = sizeOf(moving, axis);
    let best: number | undefined;
    const consider = (distance: number) => {
      if (
        Math.abs(distance) <= threshold &&
        (best === undefined || Math.abs(distance) < Math.abs(best))
      ) {
        best = distance;
      }
    };
    const lineUp = (with_: readonly Rect[]) => {
      for (const other of with_) {
        for (const target of lines(startOf(other, axis), sizeOf(other, axis))) {
          for (const line of lines(start, size)) {
            consider(target - line);
          }
        }
      }
    };
    // A group goes first: the middle of an even grid lies in a gap, with the edges of images a few
    // units to either side of it, which would otherwise win
    lineUp(groups);
    if (best === undefined) {
      lineUp(others);
      for (const position of evenPositions(axis, moving, offset, others)) {
        consider(position - start);
      }
    }
    return offset + (best ?? 0);
  };
  const snappedX = snapAxis('x', dx);
  const snappedY = snapAxis('y', dy);
  const moved = { ...moving, x: moving.x + snappedX, y: moving.y + snappedY };
  const epsilon = threshold / 100;
  const guides = sharedLines(moved, targets, epsilon);
  for (const axis of ['x', 'y'] as const) {
    guides.push(...evenGaps(axis, moved, others, epsilon));
  }
  return { dx: snappedX, dy: snappedY, guides };
}

/**
 * The lines `rect` now shares with others (an edge or the middle, within `epsilon`), each reaching from
 * one end of them to the other
 */
function sharedLines(rect: Rect, others: readonly Rect[], epsilon: number): SnapGuide[] {
  const guides: SnapGuide[] = [];
  for (const axis of ['x', 'y'] as const) {
    for (const at of linesOf(rect, axis)) {
      const sharing = others.filter((other) =>
        linesOf(other, axis).some((line) => Math.abs(line - at) <= epsilon),
      );
      if (sharing.length > 0) {
        const across = axis === 'x' ? 'y' : 'x';
        let from = Infinity;
        let to = -Infinity;
        for (const r of [rect, ...sharing]) {
          from = Math.min(from, across === 'x' ? r.x : r.y);
          to = Math.max(to, across === 'x' ? r.x + r.width : r.y + r.height);
        }
        guides.push({ kind: 'line', axis, at, from, to });
      }
    }
  }
  return guides;
}

/** The start, middle and end of a rectangle along one direction */
function linesOf(rect: Rect, axis: 'x' | 'y'): [number, number, number] {
  const start = axis === 'x' ? rect.x : rect.y;
  const size = axis === 'x' ? rect.width : rect.height;
  return [start, start + size / 2, start + size];
}

/**
 * Sizing `item` by its lower right corner to `width` (its shape stays), snapped so that its right or
 * lower edge lines up with an edge or the middle of one of the `others`, or it becomes as wide or as high
 * as one of them, when that is within `threshold`. Returns the width and the lines things now share.
 */
export function snapSize(
  item: Rect,
  others: readonly Rect[],
  width: number,
  threshold: number,
): { width: number; guides: SnapGuide[] } {
  const aspect = item.width / item.height;
  const height = width / aspect;
  let best: { width: number; distance: number } | undefined;
  const consider = (candidate: number, distance: number) => {
    if (
      candidate > 0 &&
      Math.abs(distance) <= threshold &&
      (best === undefined || Math.abs(distance) < best.distance)
    ) {
      best = { width: candidate, distance: Math.abs(distance) };
    }
  };
  for (const other of others) {
    for (const line of linesOf(other, 'x')) {
      consider(line - item.x, line - (item.x + width));
    }
    for (const line of linesOf(other, 'y')) {
      consider((line - item.y) * aspect, line - (item.y + height));
    }
    consider(other.width, other.width - width);
    consider(other.height * aspect, other.height - height);
  }
  const snapped = best?.width ?? width;
  const sized = { ...item, width: snapped, height: snapped / aspect };
  return { width: snapped, guides: sharedLines(sized, others, threshold / 100) };
}

/**
 * The others that are side by side with `rect` along `axis` (they overlap it the other way), in order
 * along `axis`, and the gaps between them
 */
function neighbours(axis: 'x' | 'y', rect: Rect, others: readonly Rect[]) {
  const across = axis === 'x' ? 'y' : 'x';
  const start = (r: Rect) => (axis === 'x' ? r.x : r.y);
  const end = (r: Rect) => (axis === 'x' ? r.x + r.width : r.y + r.height);
  const crossStart = (r: Rect) => (across === 'x' ? r.x : r.y);
  const crossEnd = (r: Rect) => (across === 'x' ? r.x + r.width : r.y + r.height);
  // Beside it, not under or over it: a sheet over images has no gaps to them to even out
  const inLine = others
    .filter((o) => crossStart(o) < crossEnd(rect) && crossStart(rect) < crossEnd(o))
    .filter((o) => !overlaps(o, rect))
    .sort((a, b) => start(a) - start(b));
  const gaps: number[] = [];
  for (let i = 1; i < inLine.length; i++) {
    const gap = start(inLine[i]) - end(inLine[i - 1]);
    if (gap > 0) {
      gaps.push(gap);
    }
  }
  return { inLine, gaps, start, end, crossStart, crossEnd };
}

/**
 * Where `moving` (moved by `offset` along `axis`) would start for its gap to a neighbour to equal a gap
 * that is already there between two others in the same line, or to sit in the middle between two
 */
function evenPositions(
  axis: 'x' | 'y',
  moving: Rect,
  offset: number,
  others: readonly Rect[],
): number[] {
  const rect =
    axis === 'x' ? { ...moving, x: moving.x + offset } : { ...moving, y: moving.y + offset };
  const { inLine, gaps, start, end } = neighbours(axis, rect, others);
  const size = axis === 'x' ? moving.width : moving.height;
  const positions: number[] = [];
  for (const other of inLine) {
    for (const gap of gaps) {
      positions.push(end(other) + gap, start(other) - gap - size);
    }
  }
  for (let i = 1; i < inLine.length; i++) {
    const room = start(inLine[i]) - end(inLine[i - 1]);
    if (room > size) {
      positions.push(end(inLine[i - 1]) + (room - size) / 2);
    }
  }
  return positions;
}

/** The gaps next to `moved` that are as large as another gap in its line, to be shown as equal */
function evenGaps(
  axis: 'x' | 'y',
  moved: Rect,
  others: readonly Rect[],
  epsilon: number,
): SnapGuide[] {
  const { inLine, start, end, crossStart, crossEnd } = neighbours(axis, moved, others);
  const all = [...inLine, moved].sort((a, b) => start(a) - start(b));
  const gapBetween = (a: Rect, b: Rect) => start(b) - end(a);
  const guideFor = (a: Rect, b: Rect): SnapGuide => ({
    kind: 'gap',
    axis,
    // Across the middle of where the two overlap
    at: (Math.max(crossStart(a), crossStart(b)) + Math.min(crossEnd(a), crossEnd(b))) / 2,
    from: end(a),
    to: start(b),
  });
  const pairs: [Rect, Rect][] = [];
  for (let i = 1; i < all.length; i++) {
    if (gapBetween(all[i - 1], all[i]) > 0) {
      pairs.push([all[i - 1], all[i]]);
    }
  }
  const ownPairs = pairs.filter(([a, b]) => a === moved || b === moved);
  const guides: SnapGuide[] = [];
  for (const own of ownPairs) {
    const size = gapBetween(own[0], own[1]);
    const same = pairs.filter(
      (pair) => pair !== own && Math.abs(gapBetween(pair[0], pair[1]) - size) <= epsilon,
    );
    if (same.length > 0) {
      guides.push(guideFor(own[0], own[1]), ...same.map(([a, b]) => guideFor(a, b)));
    }
  }
  // The same gap may be found from both sides of what is moved
  return guides.filter(
    (guide, i) =>
      guides.findIndex((g) => g.from === guide.from && g.to === guide.to && g.at === guide.at) ===
      i,
  );
}

// Texts

/** How wide a line of text is, in units, with letters of a size: measured where it is drawn */
export type MeasureText = (
  line: string,
  fontSize: number,
  fontFamily?: string,
  fontWeight?: number,
) => number;

/** The height of a line of text, as a part of the size of its letters */
export const TEXT_LINE_HEIGHT = 1.25;
/** The smallest letters a text can be given, in units */
export const MIN_FONT_SIZE = 4;

/** The size a text takes up with letters of this size */
export function textSize(
  text: string,
  fontSize: number,
  measure: MeasureText,
  fontFamily?: string,
  fontWeight?: number,
): Size {
  const lines = text.split('\n');
  return {
    width: Math.max(
      fontSize / 2,
      ...lines.map((line) => measure(line, fontSize, fontFamily, fontWeight)),
    ),
    height: lines.length * fontSize * TEXT_LINE_HEIGHT,
  };
}

export function createText(
  id: string,
  text: string,
  at: Point,
  z: number,
  measure: MeasureText,
  fontSize = LABEL_FONT_SIZE,
): WorkspaceTextItem {
  return {
    kind: 'text',
    id,
    text,
    color: '',
    fontSize,
    z,
    ...at,
    ...textSize(text, fontSize, measure),
  };
}

/** The font of a text, when it has one of its own */
export type TextLetters = Pick<WorkspaceTextItem, 'fontFamily' | 'fontWeight' | 'shadow'>;

/** A text with other words, letters or colour; its size follows */
export function changeText(
  item: WorkspaceTextItem,
  changes: Partial<Pick<WorkspaceTextItem, 'text' | 'color' | 'fontSize'>> & TextLetters,
  measure: MeasureText,
): WorkspaceTextItem {
  const fontSize = Math.max(MIN_FONT_SIZE, changes.fontSize ?? item.fontSize);
  const changed = { ...item, ...changes, fontSize };
  return {
    ...changed,
    ...textSize(changed.text, fontSize, measure, changed.fontFamily, changed.fontWeight),
  };
}

// Back to front: the layers

/** The `z` that puts something in front of everything else */
export function frontZ(items: readonly WorkspaceItem[]): number {
  let max = -1;
  for (const item of items) {
    max = Math.max(max, item.z);
  }
  return max + 1;
}

/**
 * Objects copied from this or another workspace, put with their middle at `at`, as they lay to each other:
 * in front of everything, sheets under everything. An image is on a workspace once, so the ones already
 * there are left out, and when that is all of them nothing is pasted; texts and sheets get new ids
 * (`newId`). Returns everything, and what was pasted.
 */
export function pasteItems(
  items: readonly WorkspaceItem[],
  copied: readonly WorkspaceItem[],
  at: Point,
  newId: () => string,
): { items: WorkspaceItem[]; pasted: WorkspaceItem[] } {
  const present = new Set<string>();
  for (const item of items) {
    if (item.kind === 'image') {
      present.add(item.fileId);
    }
  }
  const kept = copied
    .filter((item) => item.kind !== 'image' || !present.has(item.fileId))
    .sort((a, b) => a.z - b.z);
  // Images of which none are new: their name and sheet alone would be no copy of them
  const hadImages = copied.some((item) => item.kind === 'image');
  if (hadImages && !kept.some((item) => item.kind === 'image')) {
    return { items: [...items], pasted: [] };
  }
  const bounds = boundsOf(kept);
  if (bounds === undefined) {
    return { items: [...items], pasted: [] };
  }
  const dx = at.x - (bounds.x + bounds.width / 2);
  const dy = at.y - (bounds.y + bounds.height / 2);
  let front = frontZ(items);
  // Sheets under the lowest there is, in the order they had
  let lowest = 0;
  for (const item of items) {
    lowest = Math.min(lowest, item.z);
  }
  let back = lowest - kept.filter((item) => item.kind === 'background').length;
  const pasted = kept.map((item) => ({
    ...item,
    id: item.kind === 'image' ? item.id : newId(),
    groupId: undefined,
    x: item.x + dx,
    y: item.y + dy,
    z: item.kind === 'background' ? back++ : front++,
  }));
  return { items: [...items, ...pasted], pasted };
}

/**
 * Duplicates the objects `ids` on the workspace, offset by `offset`, in their relative order:
 * backgrounds under everything else, everything else in front. Every copy gets a new id (`newId`),
 * including images (whose `fileId` stays so they share the same photo). Returns everything, and the
 * duplicates.
 */
export function duplicateItems(
  items: readonly WorkspaceItem[],
  ids: ReadonlySet<string>,
  newId: () => string,
  offset: Point = { x: 24, y: 24 },
): { items: WorkspaceItem[]; duplicated: WorkspaceItem[] } {
  const chosen = items.filter((item) => ids.has(item.id)).sort((a, b) => a.z - b.z);
  if (chosen.length === 0) {
    return { items: [...items], duplicated: [] };
  }
  let front = frontZ(items);
  let lowest = 0;
  for (const item of items) {
    lowest = Math.min(lowest, item.z);
  }
  let back = lowest - chosen.filter((item) => item.kind === 'background').length;
  const duplicated = chosen.map((item) => ({
    ...item,
    id: newId(),
    groupId: undefined,
    x: item.x + offset.x,
    y: item.y + offset.y,
    z: item.kind === 'background' ? back++ : front++,
  }));
  return { items: [...items, ...duplicated], duplicated };
}

/**
 * Gives `item` a border (or updates/removes it), keeping the inner photo at its exact size and place
 * on the workspace while growing or shrinking the outer frame around it.
 */
export function withImageBorder(
  item: WorkspaceImageItem,
  border: ImageBorder | undefined,
): WorkspaceImageItem {
  const inner = innerImageRect(item);
  const topBottom =
    border !== undefined && Number.isFinite(border.topBottom) ? Math.max(0, border.topBottom) : 0;
  const sides =
    border === undefined
      ? 0
      : border.mode === 'equal'
      ? topBottom
      : Number.isFinite(border.sides)
      ? Math.max(0, border.sides)
      : 0;
  const nextBorder: ImageBorder | undefined =
    border !== undefined && (topBottom > 0 || sides > 0)
      ? {
          mode: border.mode,
          topBottom,
          sides,
          color: border.color.trim() || PAPER_COLOR,
        }
      : undefined;
  return {
    ...item,
    x: inner.x - sides,
    y: inner.y - topBottom,
    width: inner.width + 2 * sides,
    height: inner.height + 2 * topBottom,
    border: nextBorder,
  };
}

/**
 * Something brought in front of all the rest. Returns the same list when it is already in front of
 * everything it overlaps, so that a click on what is on top changes (and stores) nothing.
 */
export function bringToFront(
  items: readonly WorkspaceItem[],
  id: string,
): readonly WorkspaceItem[] {
  const item = items.find((i) => i.id === id);
  // A background stays under what lies on it
  if (item === undefined || item.kind === 'background') {
    return items;
  }
  const isCovered = items.some(
    (other) => other !== item && other.z > item.z && overlaps(item, other),
  );
  if (!isCovered) {
    return items;
  }
  const z = frontZ(items);
  return items.map((i) => (i === item ? { ...i, z } : i));
}

/**
 * Objects moved by `dx, dy`, keeping their stacking order (the Layers panel is the source of truth for z).
 */
export function moveItems(
  items: readonly WorkspaceItem[],
  ids: ReadonlySet<string>,
  dx: number,
  dy: number,
): WorkspaceItem[] {
  return items.map((item) =>
    ids.has(item.id)
      ? {
          ...item,
          x: item.x + dx,
          y: item.y + dy,
        }
      : item,
  );
}

/** The layers from the top down, as the layers panel lists them */
export function layersFromTop(items: readonly WorkspaceItem[]): WorkspaceItem[] {
  return [...items].sort((a, b) => b.z - a.z);
}

/**
 * The objects `ids` put at `toIndex` of the layers from the top down (counted without them), in their own
 * order. Every layer gets its `z` anew, from 0 at the bottom.
 */
export function moveLayers(
  items: readonly WorkspaceItem[],
  ids: ReadonlySet<string>,
  toIndex: number,
): WorkspaceItem[] {
  const topDown = layersFromTop(items);
  const moved = topDown.filter((item) => ids.has(item.id));
  const others = topDown.filter((item) => !ids.has(item.id));
  const at = Math.max(0, Math.min(others.length, toIndex));
  const order = [...others.slice(0, at), ...moved, ...others.slice(at)];
  const zOf = new Map(order.map((item, i) => [item.id, order.length - 1 - i]));
  return items.map((item) => {
    const z = zOf.get(item.id)!;
    return item.z === z ? item : { ...item, z };
  });
}

export function overlaps(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

/**
 * Whether something on a workspace is drawn on the canvas, which is under all elements of the page: it has to
 * be (too large for an element), better is, can be, or never is (a text, a picture with transparency)
 */
export type CanvasUse = 'always' | 'preferred' | 'possible' | 'never';

/**
 * What is drawn on the canvas, of things from back to front, so that each is still over what it was over: what
 * is behind something on the canvas and touches it is there too. If that would take something that never is
 * (a text under a photo under the photo), what prefers the canvas is an element after all
 */
export function drawnOnCanvas(
  backToFront: readonly { id: string; rect: Rect; use: CanvasUse }[],
): Set<string> {
  const onCanvas: (typeof backToFront)[number][] = [];
  const held = new Set<string>();
  if (backToFront.some(({ use }) => use === 'preferred')) {
    const fixed: (typeof backToFront)[number][] = [];
    for (const item of backToFront) {
      if (item.use === 'never' || fixed.some((behind) => overlaps(behind.rect, item.rect))) {
        fixed.push(item);
        held.add(item.id);
      }
    }
  }
  for (let i = backToFront.length - 1; i >= 0; i--) {
    const item = backToFront[i];
    if (
      item.use === 'always' ||
      (item.use === 'preferred' && !held.has(item.id)) ||
      (item.use !== 'never' && onCanvas.some((front) => overlaps(front.rect, item.rect)))
    ) {
      onCanvas.push(item);
    }
  }
  return new Set(onCanvas.map(({ id }) => id));
}

/** The first of each file, in order: a photo once, however many copies of it there are on a workspace */
export function originalsOf<T extends { fileId: string }>(items: readonly T[]): T[] {
  const seen = new Set<string>();
  const originals: T[] = [];
  for (const item of items) {
    if (!seen.has(item.fileId)) {
      seen.add(item.fileId);
      originals.push(item);
    }
  }
  return originals;
}

/** The smallest an image can be made, in world units */
export const MIN_ITEM_WIDTH = 16;

/** At another width, in the same shape; the letters of a text and the border of an image grow or shrink along */
export function resizeItem<T extends WorkspaceItem>(item: T, width: number): T {
  const newWidth = Math.max(MIN_ITEM_WIDTH, width);
  const scale = newWidth / item.width;
  if (item.kind === 'text') {
    return {
      ...item,
      width: newWidth,
      height: item.height * scale,
      fontSize: item.fontSize * scale,
    };
  }
  if (item.kind === 'image' && item.border !== undefined) {
    return {
      ...item,
      width: newWidth,
      height: item.height * scale,
      border: {
        ...item.border,
        topBottom: item.border.topBottom * scale,
        sides: item.border.sides * scale,
      },
    };
  }
  return { ...item, width: newWidth, height: item.height * scale };
}

/**
 * The objects of `ids` made larger or smaller together by `factor` around `origin`: they move away from it
 * or towards it, and each keeps its shape (a text's letters grow along), so the group looks the same,
 * only larger or smaller. None becomes smaller than `MIN_ITEM_WIDTH`: the factor stops there.
 */
export function scaleItems(
  items: readonly WorkspaceItem[],
  ids: ReadonlySet<string>,
  factor: number,
  origin: Point,
): WorkspaceItem[] {
  let narrowest = Infinity;
  for (const item of items) {
    if (ids.has(item.id)) {
      narrowest = Math.min(narrowest, item.width);
    }
  }
  if (narrowest === Infinity) {
    return [...items];
  }
  // Never grown by this limit: something that is narrower already only does not shrink further
  const scale = Math.max(factor, Math.min(1, MIN_ITEM_WIDTH / narrowest));
  // In front of the rest, as when they are moved or arranged, in the order they had; sheets stay under
  let z = frontZ(items);
  const scaled = items
    .filter((item) => ids.has(item.id))
    .sort((a, b) => a.z - b.z)
    .map((item) => ({
      ...resizeItem(item, item.width * scale),
      x: origin.x + (item.x - origin.x) * scale,
      y: origin.y + (item.y - origin.y) * scale,
      z: item.kind === 'background' ? item.z : z++,
    }));
  const byId = new Map(scaled.map((item) => [item.id, item]));
  return items.map((item) => byId.get(item.id) ?? item);
}

// What is in view

/**
 * Finds the objects in a part of the world without looking at all of them: every object is listed in the
 * square cells of the world that it touches.
 */
/**
 * Objects covering more grid cells than this are kept in a small side list instead of hashed into
 * every cell: prevents a huge nested/backdrop photo from allocating millions of map entries.
 */
const MAX_INDEX_CELLS = 64;

export class SpatialIndex {
  private readonly cells = new Map<string, Set<string>>();
  private readonly rects = new Map<string, Rect>();
  private readonly large = new Set<string>();

  constructor(private readonly cellSize = 1024) {}

  get size(): number {
    return this.rects.size;
  }

  set(id: string, rect: Rect): void {
    this.delete(id);
    this.rects.set(id, rect);
    if (this.cellCount(rect) > MAX_INDEX_CELLS) {
      this.large.add(id);
      return;
    }
    this.forEachCell(rect, (key) => {
      let cell = this.cells.get(key);
      if (cell === undefined) {
        cell = new Set();
        this.cells.set(key, cell);
      }
      cell.add(id);
    });
  }

  delete(id: string): void {
    const rect = this.rects.get(id);
    if (rect === undefined) {
      return;
    }
    this.rects.delete(id);
    if (this.large.delete(id)) {
      return;
    }
    this.forEachCell(rect, (key) => {
      const cell = this.cells.get(key);
      cell?.delete(id);
      if (cell?.size === 0) {
        this.cells.delete(key);
      }
    });
  }

  /** The ids of the objects that overlap `area` */
  query(area: Rect): Set<string> {
    const found = new Set<string>();
    const add = (id: string) => {
      const rect = this.rects.get(id);
      if (rect !== undefined && overlaps(rect, area)) {
        found.add(id);
      }
    };
    // Zoomed far out, the area covers more cells than there are objects: then they are simply all checked
    if (this.cellCount(area) > this.rects.size) {
      this.rects.forEach((_, id) => add(id));
    } else {
      this.forEachCell(area, (key) => this.cells.get(key)?.forEach(add));
      this.large.forEach(add);
    }
    return found;
  }

  private cellCount(rect: Rect): number {
    const columns =
      Math.floor((rect.x + rect.width) / this.cellSize) - Math.floor(rect.x / this.cellSize);
    const rows =
      Math.floor((rect.y + rect.height) / this.cellSize) - Math.floor(rect.y / this.cellSize);
    return (columns + 1) * (rows + 1);
  }

  private forEachCell(rect: Rect, visit: (key: string) => void): void {
    const left = Math.floor(rect.x / this.cellSize);
    const top = Math.floor(rect.y / this.cellSize);
    const right = Math.floor((rect.x + rect.width) / this.cellSize);
    const bottom = Math.floor((rect.y + rect.height) / this.cellSize);
    for (let column = left; column <= right; column++) {
      for (let row = top; row <= bottom; row++) {
        visit(`${column},${row}`);
      }
    }
  }
}

// The grid

/** How the endless grid under a workspace is drawn: lines, or dots where lines would cross */
export type WorkspaceGridStyle = 'lines' | 'dots';

/** Each level of the grid is this many times finer than the one above it */
const GRID_STEP = 4;
/** Lines closer together than this on the screen are not drawn: they would be a grey wash */
const MIN_GRID_SPACING = 12;
/** Dots further apart: a field of dots as close as lines can be looks like a texture, not a grid */
export const MIN_DOT_SPACING = 20;

/**
 * The two levels of the grid at a zoom: fine lines, which fade in as they spread apart, and the stronger
 * lines every `GRID_STEP` fine ones. Spacing is in world units; on the screen the fine lines are between
 * `minSpacing` and `GRID_STEP` times that apart, at every zoom.
 */
export function gridLevels(
  zoom: number,
  minSpacing = MIN_GRID_SPACING,
): { fine: number; fineOpacity: number; major: number } {
  const level = Math.ceil(Math.log(minSpacing / zoom) / Math.log(GRID_STEP) - 1e-9);
  const fine = Math.pow(GRID_STEP, level);
  const fineOpacity = Math.log((fine * zoom) / minSpacing) / Math.log(GRID_STEP);
  return { fine, fineOpacity: Math.min(1, Math.max(0, fineOpacity)), major: fine * GRID_STEP };
}

// Storage

/** The room above a batch for its name in the version that stored names apart from the images */
const EARLIER_LABEL_SPACE = 40;

/**
 * A workspace as read back from the database. Anything that is not as expected is left out or set to its
 * default, so that one damaged row can not keep the others from opening. Workspaces stored before texts
 * were objects have images without a kind, and the names of their batches apart: those become texts.
 */
export function workspaceFromRow(row: unknown, measure: MeasureText): WorkspaceRow | undefined {
  if (typeof row !== 'object' || row === null) {
    return undefined;
  }
  const { id, name, index, items, camera, isLocked, layerGroups, video, fileNaming, saveFolder } =
    row as Partial<WorkspaceRow>;
  const { groups } = row as { groups?: unknown };
  if (typeof id !== 'string') {
    return undefined;
  }
  const isNumber = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
  const validItems: WorkspaceItem[] = [];
  for (const stored of Array.isArray(items) ? items : []) {
    // As it may have been stored, by this version or an earlier one
    const item = (stored ?? {}) as unknown as Record<string, unknown>;
    const { x, y, z, width, height, kind, fileId, text, color, fontSize, imageAspect, format } =
      item;
    if (
      !isNumber(x) ||
      !isNumber(y) ||
      !isNumber(z) ||
      !isNumber(width) ||
      !isNumber(height) ||
      width <= 0 ||
      height <= 0
    ) {
      continue;
    }
    if (kind === 'text' && typeof item.id === 'string' && typeof text === 'string') {
      const { fontFamily, fontWeight, shadow } = item as Partial<WorkspaceTextItem>;
      validItems.push({
        kind: 'text',
        id: item.id,
        text,
        color: typeof color === 'string' ? color : '',
        fontSize: isNumber(fontSize) ? fontSize : LABEL_FONT_SIZE,
        ...(typeof fontFamily === 'string' && fontFamily.length > 0 ? { fontFamily } : undefined),
        ...(isNumber(fontWeight) && fontWeight >= 100 && fontWeight <= 900
          ? { fontWeight }
          : undefined),
        ...(typeof shadow === 'boolean' ? { shadow } : undefined),
        x,
        y,
        z,
        width,
        height,
      });
    } else if (kind === 'background' && typeof item.id === 'string') {
      validItems.push({
        kind: 'background',
        id: item.id,
        color: typeof color === 'string' ? color : PAPER_COLOR,
        format: typeof format === 'string' ? format : PAPER_FORMATS[0].name,
        x,
        y,
        z,
        width,
        height,
      });
    } else if (kind !== 'text' && kind !== 'background' && typeof fileId === 'string') {
      // A photo's id is its file's; a copy of it (`wallItems`) has an id of its own. Read once per id
      const id = typeof item.id === 'string' ? item.id : fileId;
      if (validItems.some((other) => other.id === id)) {
        continue;
      }
      // Stored before images remembered the shape of their photo: the shape of their frame
      const aspect = isNumber(imageAspect) && imageAspect > 0 ? imageAspect : width / height;
      const border = borderFromRow(item.border);
      validItems.push({
        kind: 'image',
        id,
        fileId,
        imageAspect: aspect,
        crop: cropFromRow(item.crop),
        subject: subjectFromRow(item.subject),
        ...(border !== undefined ? { border } : {}),
        x,
        y,
        z,
        width,
        height,
      });
    }
  }
  // Groups and visibility of layers: those that are whole, and that still have layers in them
  const storedGroupOf = new Map<string, unknown>();
  const storedHiddenOf = new Set<string>();
  for (const stored of Array.isArray(items) ? items : []) {
    const {
      id: itemId,
      fileId,
      groupId,
      isHidden,
    } = (stored ?? {}) as unknown as Record<string, unknown>;
    const key = typeof itemId === 'string' ? itemId : fileId;
    if (typeof key === 'string') {
      storedGroupOf.set(key, groupId);
      if (isHidden === true) {
        storedHiddenOf.add(key);
      }
    }
  }
  const validGroups = (Array.isArray(layerGroups) ? layerGroups : []).filter(
    (group): group is LayerGroup => typeof group.id === 'string' && typeof group.name === 'string',
  );
  const groupIds = new Set(validGroups.map((group) => group.id));
  validItems.forEach((item, i) => {
    const groupId = storedGroupOf.get(item.id);
    const hasGroup = typeof groupId === 'string' && groupIds.has(groupId);
    const isHidden = storedHiddenOf.has(item.id);
    if (hasGroup || isHidden) {
      validItems[i] = {
        ...item,
        ...(hasGroup ? { groupId } : undefined),
        ...(isHidden ? { isHidden: true } : undefined),
      };
    }
  });
  const usedGroups = new Set(validItems.map((item) => item.groupId));
  let z = frontZ(validItems);
  for (const group of (Array.isArray(groups) ? groups : []) as Partial<
    Point & { label: string }
  >[]) {
    if (typeof group.label === 'string' && isNumber(group.x) && isNumber(group.y)) {
      // Its foot where the images begin, as it was drawn
      const at = {
        x: group.x,
        y: group.y + EARLIER_LABEL_SPACE - LABEL_FONT_SIZE * TEXT_LINE_HEIGHT - LAYOUT_GAP,
      };
      validItems.push(createText(`${id}-label-${z}`, group.label, at, z++, measure));
    }
  }
  const validCamera =
    camera !== undefined && isNumber(camera.x) && isNumber(camera.y) && isNumber(camera.zoom)
      ? { x: camera.x, y: camera.y, zoom: clampZoom(camera.zoom) }
      : START_CAMERA;
  return {
    id,
    name: typeof name === 'string' && name.trim().length > 0 ? name : 'Workspace',
    index: isNumber(index) ? index : 0,
    items: validItems,
    camera: validCamera,
    isLocked: isLocked === true,
    layerGroups: validGroups
      .filter((group) => usedGroups.has(group.id))
      .map(({ id: groupId, name: groupName, isLocked: isGroupLocked }) => ({
        id: groupId,
        name: groupName,
        isLocked: isGroupLocked === true,
      })),
    video: videoFromRow(video),
    fileNaming: fileNamingFromRow(fileNaming),
    saveFolder: typeof saveFolder === 'string' && saveFolder !== '' ? saveFolder : undefined,
  };
}

/** A border read back from storage, or undefined when it is not one */
export function borderFromRow(value: unknown): ImageBorder | undefined {
  if (typeof value !== 'object' || value === null) {
    return undefined;
  }
  const { mode, topBottom, sides, color } = value as Partial<ImageBorder>;
  if (mode !== 'equal' && mode !== 'split') {
    return undefined;
  }
  const isNonNeg = (n: unknown): n is number =>
    typeof n === 'number' && Number.isFinite(n) && n >= 0;
  if (!isNonNeg(topBottom)) {
    return undefined;
  }
  const validSides = mode === 'equal' ? topBottom : isNonNeg(sides) ? sides : undefined;
  if (validSides === undefined || (topBottom === 0 && validSides === 0)) {
    return undefined;
  }
  return {
    mode,
    topBottom,
    sides: validSides,
    color: typeof color === 'string' && color.trim() !== '' ? color : PAPER_COLOR,
  };
}

// Groups of layers

/**
 * What is selected when these are: with all the layers of the locked groups they are in, which are
 * selected as one
 */
export function withGroupMates(
  ids: Iterable<string>,
  items: readonly WorkspaceItem[],
  groups: readonly LayerGroup[],
): Set<string> {
  const chosen = new Set(ids);
  const locked = new Set(groups.filter((group) => group.isLocked).map((group) => group.id));
  const lockedGroupsChosen = new Set<string>();
  for (const item of items) {
    if (item.groupId !== undefined && locked.has(item.groupId) && chosen.has(item.id)) {
      lockedGroupsChosen.add(item.groupId);
    }
  }
  if (lockedGroupsChosen.size > 0) {
    for (const item of items) {
      if (item.groupId !== undefined && lockedGroupsChosen.has(item.groupId)) {
        chosen.add(item.id);
      }
    }
  }
  return chosen;
}

/** A row of the layers panel: a group with its layers, or a layer (in a group or not) */
export type LayerRow =
  | { kind: 'group'; group: LayerGroup; members: WorkspaceItem[] }
  | { kind: 'layer'; item: WorkspaceItem; group: LayerGroup | undefined };

/**
 * The rows of the layers panel, from the top layer down: a group comes where its top layer is, its layers
 * under it when it is `expanded` (all of them, wherever they lie between other layers)
 */
/**
 * Where among the layers (from the top down, counted without those moved) a drop between the rows of the
 * layers panel puts what is moved: right under the row it lands below, as that row stands on the
 * workspace. Under an opened group's row is above its first layer; under a closed group, below its last.
 */
export function layerIndexOfDrop(
  rows: readonly LayerRow[],
  at: number,
  moved: ReadonlySet<string>,
  expanded: ReadonlySet<string>,
  layers: readonly WorkspaceItem[],
): number {
  const indexOf = new Map(
    layers.filter((layer) => !moved.has(layer.id)).map((layer, i) => [layer.id, i]),
  );
  for (let r = Math.min(at, rows.length) - 1; r >= 0; r--) {
    const row = rows[r];
    if (row.kind === 'layer') {
      const index = indexOf.get(row.item.id);
      if (index !== undefined) {
        return index + 1;
      }
      continue;
    }
    const kept = row.members.flatMap((member) => indexOf.get(member.id) ?? []);
    if (kept.length > 0) {
      return expanded.has(row.group.id) ? Math.min(...kept) : Math.max(...kept) + 1;
    }
  }
  return 0;
}

export function layerRows(
  layers: readonly WorkspaceItem[],
  groups: readonly LayerGroup[],
  expanded: ReadonlySet<string>,
): LayerRow[] {
  const groupById = new Map(groups.map((group) => [group.id, group]));
  const membersOf = new Map<string, WorkspaceItem[]>();
  for (const layer of layers) {
    if (layer.groupId !== undefined && groupById.has(layer.groupId)) {
      const members = membersOf.get(layer.groupId) ?? [];
      members.push(layer);
      membersOf.set(layer.groupId, members);
    }
  }
  const rows: LayerRow[] = [];
  const done = new Set<string>();
  for (const layer of layers) {
    const group = layer.groupId !== undefined ? groupById.get(layer.groupId) : undefined;
    if (group === undefined) {
      rows.push({ kind: 'layer', item: layer, group: undefined });
    } else if (!done.has(group.id)) {
      done.add(group.id);
      const members = membersOf.get(group.id)!;
      rows.push({ kind: 'group', group, members });
      if (expanded.has(group.id)) {
        members.forEach((member) => rows.push({ kind: 'layer', item: member, group }));
      }
    }
  }
  return rows;
}
