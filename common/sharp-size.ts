import { RAW_EXTENSIONS } from '../src/api/file';
import { thumbnailMaxSize } from './config';

/** The formats the browser can load directly in an <img> from a file:// URL */
export const BROWSER_DECODABLE = new Set(['jpg', 'jpeg', 'jfif', 'png', 'webp', 'avif', 'bmp']);

/** The formats SharpImages / screensaverImage.worker can decode at high resolution */
export const SHARP_DECODABLE = new Set([...BROWSER_DECODABLE, ...RAW_EXTENSIONS]);

/** Formats without transparency: nothing shows through them, and they are handed back as JPEG, the fastest */
export const OPAQUE_FORMATS = new Set(['jpg', 'jpeg', 'jfif', 'bmp', ...RAW_EXTENSIONS]);

/** How many pixels across the thumbnail of an image has: a small image is its own thumbnail */
export function thumbnailWidthOf(image: { width: number; height: number }): number {
  const longest = Math.max(image.width, image.height);
  return longest > 0 ? Math.round(image.width * Math.min(1, thumbnailMaxSize / longest)) : 0;
}

export interface SharpSize {
  /** In device pixels */
  width: number;
  height: number;
}

/**
 * The next size up from `size` in steps of half a doubling from the thumbnail, at most the image itself.
 * Where the size changes all the time (the zoom of a workspace), the few steps are drawn once and used
 * again, instead of another size at every stop
 */
export function steppedSharpSize(
  image: { width: number; height: number },
  size: SharpSize,
): SharpSize {
  const thumbnail = thumbnailWidthOf(image);
  const steps = Math.max(1, Math.ceil(Math.log2(size.width / thumbnail) * 2 - 1e-6));
  const width = Math.min(image.width, Math.round(thumbnail * Math.pow(2, steps / 2)));
  return { width, height: Math.max(1, Math.round((width * image.height) / image.width)) };
}

/**
 * The size, in device pixels, an image has to be drawn at for a cell of the gallery, or undefined when
 * its thumbnail has enough pixels for it (or when the image itself has no more to give).
 * @param fit Whether the image fills the cell and is cut off (cover), or is shown whole in it (contain)
 * @param fill How much of the cell the image may take up, for the collage that leaves room around it
 */
export function getSharpSize(
  image: { width: number; height: number; extension: string },
  cellWidth: number,
  cellHeight: number,
  fit: 'cover' | 'contain',
  devicePixelRatio: number,
  fill = 1,
): SharpSize | undefined {
  if (!SHARP_DECODABLE.has(image.extension) || !(image.width > 0) || !(image.height > 0)) {
    return undefined;
  }
  const horizontal = (cellWidth * fill) / image.width;
  const vertical = (cellHeight * fill) / image.height;
  // Screen pixels per pixel of the image. Never more than the image has
  const needed = Math.min(
    1,
    (fit === 'cover' ? Math.max(horizontal, vertical) : Math.min(horizontal, vertical)) *
      devicePixelRatio,
  );
  // A small image is its own thumbnail
  const thumbnail = Math.min(1, thumbnailMaxSize / Math.max(image.width, image.height));
  if (needed <= thumbnail * 1.04) {
    return undefined;
  }
  return {
    width: Math.max(1, Math.round(image.width * needed)),
    height: Math.max(1, Math.round(image.height * needed)),
  };
}
