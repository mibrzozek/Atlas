import fse from 'fs-extra';

import { thumbnailMaxSize } from 'common/config';
import { SHARP_DECODABLE } from 'common/sharp-size';
import { sharpImages } from '../../image/SharpImages';
import type { WorkspaceImageSource } from '../../stores/WorkspaceStore';

/**
 * Decoded pictures of the images in and around the view, for drawing them on the canvas: their thumbnails
 * (previews), a large one of the few that are about as large as the view, and the whole of the one looked at
 * closely. An element that comes into the page has to decode its picture first, and one that leaves lets go
 * of it: zooming through photos nested in photos, everything was loaded again at every stop. These stay
 * while one zooms in and out, and are under the elements meanwhile.
 *
 * The least recently wanted go first. Only ever as many are wanted as are kept, or they would push each
 * other out and be loaded again in every frame.
 */

/** About 1 MB each */
const MAX_PREVIEWS = 96;
/** Some 8 MB each: more than fit in a view at the sizes they are for */
const MAX_MEDIUM = 24;
/** The longest side of a medium one, in device pixels */
export const MEDIUM_SIDE = 1800;
/** Some 45 MB each: in a chain of nested photos one fills the view, and the next is near */
const MAX_LARGE = 4;
/** The longest side of a large one, in device pixels. Only drawn larger than that, the photo has more to show */
export const LARGE_SIDE = 4096;
/** One at all its size (some 100 MB), of what is looked at closely */
const MAX_FULL = 1;
const MAX_LOADING = 8;
/** One that could not be read (its thumbnail was not made yet) is tried again after this long, in ms */
const RETRY_DELAY = 5000;

type Sources = ReadonlyMap<string, WorkspaceImageSource>;

/** The files whose pictures are wanted at each size, the front-most first */
export interface WantedPictures {
  previews: ReadonlySet<string>;
  medium: ReadonlySet<string>;
  large: ReadonlySet<string>;
  full: ReadonlySet<string>;
}

export class ViewPictures {
  private sources: Sources = new Map();
  /** Least recently wanted first */
  private readonly previews = new Map<string, ImageBitmap>();
  private readonly medium = new Map<string, ImageBitmap>();
  private readonly large = new Map<string, ImageBitmap>();
  private readonly full = new Map<string, ImageBitmap>();
  private readonly loading = new Set<string>();
  private readonly failedAt = new Map<string, number>();
  private isDisposed = false;

  constructor(private readonly onLoad: () => void) {}

  setSources(sources: Sources): void {
    this.sources = sources;
  }

  /** The sharpest there is now */
  get(fileId: string): ImageBitmap | undefined {
    return (
      this.full.get(fileId) ??
      this.large.get(fileId) ??
      this.medium.get(fileId) ??
      this.previews.get(fileId)
    );
  }

  /** What is in view now: kept, and loaded when it is not there */
  want({ previews, medium, large, full }: WantedPictures): void {
    this.keep('preview', this.previews, previews, MAX_PREVIEWS, this.loadPreview);
    this.keep('medium', this.medium, medium, MAX_MEDIUM, (s) => this.loadSized(s, MEDIUM_SIDE));
    this.keep('large', this.large, large, MAX_LARGE, (s) =>
      this.loadSized(s, LARGE_SIDE, MEDIUM_SIDE),
    );
    this.keep('full', this.full, full, MAX_FULL, (s) => this.loadSized(s, Infinity, LARGE_SIDE));
  }

  dispose(): void {
    this.isDisposed = true;
    for (const pictures of [this.previews, this.medium, this.large, this.full]) {
      pictures.forEach((picture) => picture.close());
      pictures.clear();
    }
  }

  private keep(
    kind: 'preview' | 'medium' | 'large' | 'full',
    pictures: Map<string, ImageBitmap>,
    wanted: ReadonlySet<string>,
    max: number,
    load: (source: WorkspaceImageSource) => Promise<ImageBitmap> | undefined,
  ) {
    for (const id of [...wanted].slice(0, max)) {
      const picture = pictures.get(id);
      if (picture !== undefined) {
        // Most recently wanted goes to the end
        pictures.delete(id);
        pictures.set(id, picture);
        continue;
      }
      const key = `${kind}:${id}`;
      const source = this.sources.get(id);
      const failedAt = this.failedAt.get(key) ?? -Infinity;
      if (
        source === undefined ||
        this.loading.has(key) ||
        this.loading.size >= MAX_LOADING ||
        performance.now() - failedAt < RETRY_DELAY
      ) {
        continue;
      }
      const loaded = load(source);
      if (loaded === undefined) {
        continue;
      }
      this.loading.add(key);
      loaded
        .then((made) => {
          if (this.isDisposed) {
            made.close();
            return;
          }
          pictures.set(id, made);
          for (const [oldId, old] of pictures) {
            if (pictures.size <= max) {
              break;
            }
            old.close();
            pictures.delete(oldId);
          }
        })
        .catch(() => this.failedAt.set(key, performance.now()))
        .finally(() => {
          this.loading.delete(key);
          if (!this.isDisposed) {
            this.onLoad();
          }
        });
    }
  }

  private loadPreview = async (source: WorkspaceImageSource): Promise<ImageBitmap> =>
    createImageBitmap(new Blob([await fse.readFile(source.path)]));

  /** At most `side` large. Undefined when the photo has no more to show than the size `below` it */
  private loadSized(
    { file }: WorkspaceImageSource,
    side: number,
    below = thumbnailMaxSize,
  ): Promise<ImageBitmap> | undefined {
    const longest = Math.max(file.width, file.height);
    if (!SHARP_DECODABLE.has(file.extension) || longest <= below) {
      return undefined;
    }
    const scale = Math.min(1, side / longest);
    return sharpImages.drawBitmap(file, {
      width: Math.round(file.width * scale),
      height: Math.round(file.height * scale),
    });
  }
}
