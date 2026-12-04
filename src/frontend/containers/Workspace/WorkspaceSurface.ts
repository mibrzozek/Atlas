import { reaction } from 'mobx';

import {
  boundsOf,
  Camera,
  cameraBetween,
  CanvasUse,
  contains,
  drawnOnCanvas,
  fitCamera,
  gridLevels,
  groupUnder,
  LABEL_FONT_SIZE,
  MAX_ZOOM,
  MIN_DOT_SPACING,
  originFor,
  panBy,
  PAPER_COLOR,
  PAPER_FORMATS,
  Point,
  Rect,
  resizeItem,
  Size,
  snapMove,
  snapSize,
  SnapGuide,
  SpatialIndex,
  toScreen,
  WorkspaceGridStyle,
  toWorld,
  visibleRect,
  wheelZoomFactor,
  WorkspaceImageItem,
  WorkspaceItem,
  zoomAt,
} from 'common/workspace';
import {
  borderInsets,
  CropHandle,
  cropOf,
  dragCropHandle,
  MIN_CROP_PIXELS,
  movePhoto,
  zoomPhoto,
} from 'common/crop';
import { thumbnailMaxSize } from 'common/config';
import { OPAQUE_FORMATS } from 'common/sharp-size';
import { shotBefore } from 'common/video';
import { ClientWorkspace } from '../../entities/Workspace';
import type { WorkspaceImageSource } from '../../stores/WorkspaceStore';
import { MAX_TILES, TileImages } from './TileImages';
import { LARGE_SIDE, MEDIUM_SIDE, ViewPictures } from './ViewPictures';

/**
 * The surface of a workspace on screen: the camera, the pointer, and everything that has to keep up with
 * them in every frame. Nothing here goes through React or MobX while something moves:
 *
 * - the images sit in one "world" element, moved and scaled by a single CSS transform;
 * - the grid, and images that are too small on screen to be worth an element, are drawn on one canvas
 *   behind it, in the same frame;
 * - what is selected is outlined on a canvas over everything, in pixels of the screen;
 * - images that are dragged or sized are moved in the page directly, and stored once when let go;
 * - React is only told (`onVisibleChange`) when the set of images that need an element changes.
 */

/**
 * Images smaller than this on screen are drawn on the canvas, from a tiny version of them: zoomed out,
 * an element for each of thousands of images would make every frame slow
 */
const MIN_ELEMENT_PIXELS = 48;
/**
 * With no more than this many things on the workspace there is time for more in every frame: small images
 * get an element too (the canvas is under the elements, so a small photo in a large one was not seen until
 * it had one), and the pictures of all photos in view are drawn on the canvas as well, under their
 * elements, where they are seen until the element has its own. Photos larger than their thumbnail are drawn
 * on the canvas alone, from the pictures kept for that (`ViewPictures`): an element would decode its own
 * again every time it came into the page, up to the whole file
 */
const FEW_ITEMS = 300;
const MIN_ELEMENT_PIXELS_OF_FEW = 6;
/** A larger picture is loaded when an image is this part of the size it is for: in time for it */
const PICTURE_AHEAD = 0.6;
/** How long the camera has to rest before the whole of a large photo is loaded, in ms */
const FULL_PICTURE_REST = 700;
/**
 * Images larger than this on screen are also drawn clipped on the canvas instead of as a DOM element:
 * a 50,000,000px scaled DOM layer inside a nested workspace causes Chromium GPU OOM crashes on rapid zoom-out
 */
const MAX_ELEMENT_PIXELS = 8192;
/** Smaller than this, an image is a plain dot: not worth loading even a tiny version */
const MIN_TILE_IMAGE_PIXELS = 4;
/**
 * The longest side of the overview: everything on the workspace drawn once into one picture, for when it
 * is far away. Then a frame draws that one picture instead of every image on its own (some 64 MB)
 */
const OVERVIEW_SIZE = 4096;
/** Only build/blit the 64 MB overview canvas when there are enough tiny tiles to justify it */
const MIN_OVERVIEW_TILES = 200;
/**
 * The ring around what is selected, in screen pixels, and the smallest thing that gets one: of several, only
 * what is large enough to be told apart, or far out their rings are one blue patch
 */
const RING_PIXELS = 2;
const MIN_RING_PIXELS = 4;
const MIN_RING_PIXELS_OF_SEVERAL = 32;
const GROUP_DASH = [6, 4];
/** Smaller than this, the handle for sizing would cover what is selected */
const MIN_SIZABLE_PIXELS = 24;
/** From this zoom on, the shadows of the images would be magnified into wide, slow smears: left out */
const MAX_SHADOW_ZOOM = 2;
/** Selected layers smaller than this on screen get a crisp screen-space beacon so they stay easy to spot */
const TINY_SELECTION_PIXELS = 32;
/** Padding from the viewport edge for an off-screen selection beacon, in screen pixels */
const BEACON_EDGE_MARGIN = 24;
/** How long the images have to rest before the overview is drawn anew, in ms */
const OVERVIEW_REST = 250;
/** How far around the view images are already put in the page, in screen pixels */
const VIEW_MARGIN = 400;
/** After this long without a change, the camera has stopped */
const SETTLE_DELAY = 150;
/** One "line" of a wheel that scrolls by lines, in pixels */
const WHEEL_LINE = 40;
/** How far the wheel moves the workspace while slow scrolling is on: a tenth of the usual */
const SLOW_WHEEL_SPEED = 0.1;
/**
 * A wheel that turns this many pixels at once (or in lines) is a mouse wheel with notches, which glide; a
 * touchpad sends smaller steps. How fast a glide eases out, in ms: most of a notch is there in about 0.2 s
 */
const NOTCH_DELTA = 50;
const WHEEL_GLIDE_TIME = 70;
/** One frame at 60 per second, in ms */
const FRAME_TIME = 1000 / 60;
/** A press that moves less than this is a click, not a drag */
const CLICK_DISTANCE = 4;
/** The middle button (the wheel) among the `buttons` of a mouse event */
const MIDDLE_BUTTON = 4;
/** How near, in screen pixels, an edge or middle of what is dragged comes before it snaps to another */
const SNAP_PIXELS = 7;
/**
 * Held this close to an edge of the view while drawing a box or dragging, the view scrolls that way by
 * itself, faster the closer (and beyond the edge), up to the most pixels a frame
 */
const EDGE_PIXELS = 48;
const EDGE_SPEED = 24;
/** How much a pixel of wheel with Alt sizes what is selected, and when the wheel has stopped, in ms */
const WHEEL_SCALE_RATE = 0.0012;
const WHEEL_SCALE_REST = 400;
/** Room around a photo being cropped, in pixels on the screen, for its handles */
const CROP_PADDING = 48;
/** A band at the foot of the view kept free for the tools of cropping, and how far they are from the frame */
const CROP_TOOLS_ROOM = 72;
const CROP_TOOLS_GAP = 12;
/** Room around a shot of the video the camera glides to, on the screen, its label above it included */
const SHOT_PADDING = 56;
/** The smallest a shot can be sized to, on the screen */
const MIN_SHOT_PIXELS = 24;
/** What the frame of a video without camera stops goes by among the shots (`VideoShots`) */
export const VIDEO_FRAME_ID = 'video';
/** How long the camera takes to glide to an image or to everything */
const GLIDE_DURATION = 320;

export interface VisibleItems {
  /** The images that are in or near the view and large enough to be shown as an image */
  ids: ReadonlySet<string>;
}

/** What the surface draws in, from the bottom up */
export interface SurfaceLayers {
  /** The grid, under everything */
  grid: HTMLCanvasElement;
  /** The backgrounds, over the grid and under the tiles, moved along with the world */
  backgrounds: HTMLElement;
  /** Images too small on screen for an element of their own, over the backgrounds */
  tiles: HTMLCanvasElement;
  /** Everything but the backgrounds, over the tiles */
  world: HTMLElement;
  /** An image being cropped, over everything else (which is blurred under it), moved along with the world */
  crop: HTMLElement;
  /**
   * The shots of the video's camera stops (`VideoShots`), in pixels of the screen: the surface places each
   * over its frame on the workspace in every frame (`placeShots`), so their lines stay as thin as they are
   */
  shots: HTMLElement;
  /**
   * Around what is selected, over everything, in pixels of the screen (`drawSelection`): an outline in the
   * page would be scaled by the camera, and as it is never thinner than a pixel, 15 pixels wide at 1500%
   */
  selection: HTMLCanvasElement;
  /** The handle at the corner of what is selected, for sizing it */
  handle: HTMLElement;
  /** The tools of cropping, in pixels of the screen, placed under the frame (`placeCropTools`) */
  cropTools: HTMLElement;
  /** Screen-space indicator for tiny or off-screen selected layers (`placeSelectionBeacon`) */
  selectionBeacon: HTMLElement;
}

interface SurfaceEvents {
  onVisibleChange: (visible: VisibleItems) => void;
  /** The camera came to rest */
  onSettle: (camera: Camera) => void;
  /** A text was double clicked: its words are to be changed */
  onEditText: (id: string) => void;
  /** Ctrl and the wheel pressed: slow scrolling on or off */
  onToggleSlowScroll: () => void;
}

type Gesture =
  | { kind: 'pan' }
  | {
      kind: 'move';
      ids: ReadonlySet<string>;
      pressed: string;
      /** Around what is dragged, where it was, and what is near to line it up with */
      bounds: Rect;
      others: WorkspaceItem[];
      /**
       * Their elements, found once: not searched for with every move of the pointer. Undefined when they
       * are to be found again, because the elements in the page changed during the drag
       */
      elements: HTMLElement[] | undefined;
      /** Whether it is a background alone: it lines up with the images it is under as a whole too */
      isSheet: boolean;
      /** How far it is moved, snapped, in world units */
      offset: Point;
    }
  /** Its width as sized so far, snapped */
  | { kind: 'resize'; item: WorkspaceItem; width: number }
  /**
   * The shot being edited moved, or sized by its corner (its shape stays): from where it was when pressed,
   * lined up with what is near and with the other shots
   */
  | { kind: 'shot-move' | 'shot-size'; id: string; frame: Rect; others: Rect[] }
  /** While cropping: an edge or corner of the frame dragged, from where the frame was when pressed */
  | { kind: 'crop-frame'; handle: CropHandle; frame: Rect }
  /** While cropping: the photo moved under the frame, from where it was when pressed */
  | { kind: 'crop-photo'; photo: Rect }
  /**
   * What is selected, sized together by the handle of its frame: from how things were when it was pressed
   * (`from`), around the top left of the frame (`bounds`), lined up with what is near (`others`)
   */
  | { kind: 'scale'; from: WorkspaceItem[]; bounds: Rect; others: WorkspaceItem[] }
  /**
   * What was selected before, which stays selected when adding (Shift or Ctrl); and the background the
   * box was started on, which a click (no box) selects
   */
  | { kind: 'select'; before: ReadonlySet<string>; background?: string; isAdditive: boolean };

interface Press {
  pointerId: number;
  gesture: Gesture;
  /** Where it was pressed, in the window, and on the workspace: what the box or the drag is held by */
  start: Point;
  startInWorld: Point;
  /** Where the pointer is now, in the window, whether Alt is held (no snapping), and Shift (a crop keeps its shape) */
  last: Point;
  isAltDown: boolean;
  isShiftDown: boolean;
  hasMoved: boolean;
}

export class WorkspaceSurface {
  private camera: Camera;
  private view: Size = { width: 1, height: 1 };
  private readonly index = new SpatialIndex();
  private items = new Map<string, WorkspaceItem>();
  /** The same, from back to front */
  private itemsBackToFront: WorkspaceItem[] = [];
  /** Undefined when the grid is hidden */
  private grid: WorkspaceGridStyle | undefined = 'lines';
  private colors = { line: '#888', tile: '#555', accent: '#08f', ground: '#222' };
  /** Where the page has its zero on the workspace (`originFor`) */
  private origin: Point = { x: 0, y: 0 };
  private readonly pictures = new ViewPictures(() => this.requestFrame());
  private sources: ReadonlyMap<string, WorkspaceImageSource> = new Map();
  /** Whether the canvas of the selection has anything on it */
  private hasRings = false;
  private readonly themeStyle: CSSStyleDeclaration;

  private frame: number | undefined;
  private settleTimer: number | undefined;
  private glide: number | undefined;
  private isMoving = false;
  /** Whether the camera has rested for a while (`FULL_PICTURE_REST`) */
  private isAtRest = false;
  private restTimer: number | undefined;
  private visible: ReadonlySet<string> = new Set();
  /** What was in or near the view in the last frame: what can be snapped to */
  private nearby: ReadonlySet<string> = new Set();
  private press: Press | undefined;
  /** Images being dragged, and how far, in world units: the canvas draws their tiles there too */
  private dragged: { ids: ReadonlySet<string>; dx: number; dy: number } | undefined;
  private isSpaceDown = false;
  /** How far the wheel pans and zooms: less than 1 while slow scrolling is on */
  private wheelSpeed = 1;
  /** What the notches of the wheel still have to move the camera (`glideWheel`) */
  private wheelGlide:
    | {
        x: number;
        y: number;
        zoom: number;
        at: Point;
        frame: number | undefined;
        /** When the last frame of it was drawn */
        time: number | undefined;
      }
    | undefined;
  private readonly marquee: HTMLDivElement;
  /** The lines along which what is dragged lines up with something else, over everything */
  private readonly guideLayer: HTMLDivElement;
  private overview: { canvas: HTMLCanvasElement; bounds: Rect; scale: number } | undefined;
  private isOverviewStale = true;
  /** When the images last changed: the overview is drawn anew once they rest */
  private changedAt = 0;
  private overviewTimer: number | undefined;
  /** The frame of scrolling by itself while the pointer is held at an edge of the view */
  private edgeScroll: number | undefined;
  /** A sizing of what is selected with Alt + wheel, while the wheel keeps turning */
  private wheelScale:
    | {
        from: WorkspaceItem[];
        middle: Point;
        factor: number;
        selection: ReadonlySet<string>;
        timer: number;
      }
    | undefined;
  /** Whether the change being made is the wheel's own sizing, not one that ends its session */
  private isScalingByWheel = false;

  private readonly resizeObserver: ResizeObserver;
  private readonly stopFollowingCrop: () => void;
  private readonly stopFollowingVideo: () => void;
  private readonly stopFollowingSelection: () => void;
  private lastBeaconKey = '';
  private isVideoMode = false;
  /** How much of the foot of the view the video panel lies over: what is shown is fitted above it */
  private videoInset = 0;
  /** Where the shot being moved or sized is, until it is let go and stored */
  private shotDraft: { id: string; frame: Rect } | undefined;

  constructor(
    /** The surface on screen, which also carries the colours of the theme */
    readonly viewport: HTMLElement,
    private readonly layers: SurfaceLayers,
    private readonly workspace: ClientWorkspace,
    /** The tiny versions of its images, which belong to the workspace (see WorkspaceImages) */
    private readonly tileImages: TileImages,
    private readonly events: SurfaceEvents,
  ) {
    this.camera = workspace.camera;
    // A crop that changes (its frame sized, its tools drawn) is drawn again, its tools placed under it
    this.stopFollowingCrop = reaction(
      () => workspace.cropping,
      () => this.requestFrame(),
    );
    // A block of the video selected: the camera glides to what it is about (a shot, what a motion moves)
    this.stopFollowingVideo = reaction(
      () => workspace.selectedBlock,
      () => this.isVideoMode && this.lookAtSelectedBlock(),
    );
    // Another selection, or locked (nothing can be sized then): its rings, handle and beacon drawn anew
    this.stopFollowingSelection = reaction(
      () => `${workspace.isLocked} ${[...workspace.selection].join(',')}`,
      () => this.requestFrame(),
    );
    tileImages.onLoad = (id) => {
      this.drawIntoOverview(id);
      this.requestFrame();
    };
    tileImages.onColors = () => {
      this.isOverviewStale = true;
      this.requestFrame();
    };
    this.marquee = document.createElement('div');
    this.marquee.className = 'workspace-marquee';
    viewport.appendChild(this.marquee);
    this.guideLayer = document.createElement('div');
    this.guideLayer.className = 'workspace-guides';
    viewport.appendChild(this.guideLayer);
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(viewport);
    viewport.addEventListener('wheel', this.handleWheel, { passive: false });
    viewport.addEventListener('pointerdown', this.handlePointerDown);
    viewport.addEventListener('pointermove', this.handlePointerMove);
    viewport.addEventListener('pointerup', this.handlePointerUp);
    viewport.addEventListener('pointercancel', this.handlePointerUp);
    viewport.addEventListener('dblclick', this.handleDoubleClick);
    viewport.addEventListener('keydown', this.handleKey);
    viewport.addEventListener('keyup', this.handleKey);
    viewport.addEventListener('blur', this.handleBlur);
    this.themeStyle = getComputedStyle(this.viewport);
    this.readColors();
    // The page may still have the one of the workspace shown before
    this.placeOrigin(this.origin);
    this.resize();
    // It may open zoomed in on a photo
    this.startResting();
  }

  dispose(): void {
    this.resizeObserver.disconnect();
    this.stopFollowingCrop();
    this.stopFollowingVideo();
    this.stopFollowingSelection();
    // A crop is not stored: left for another tab, it would come back with its image hidden and out of view
    this.workspace.cancelCrop();
    this.viewport.removeEventListener('wheel', this.handleWheel);
    this.viewport.removeEventListener('pointerdown', this.handlePointerDown);
    this.viewport.removeEventListener('pointermove', this.handlePointerMove);
    this.viewport.removeEventListener('pointerup', this.handlePointerUp);
    this.viewport.removeEventListener('pointercancel', this.handlePointerUp);
    this.viewport.removeEventListener('dblclick', this.handleDoubleClick);
    this.viewport.removeEventListener('keydown', this.handleKey);
    this.viewport.removeEventListener('keyup', this.handleKey);
    this.viewport.removeEventListener('blur', this.handleBlur);
    this.marquee.remove();
    this.guideLayer.remove();
    if (this.frame !== undefined) {
      cancelAnimationFrame(this.frame);
    }
    this.stopGlide();
    this.stopWheelGlide();
    this.stopEdgeScroll();
    window.clearTimeout(this.wheelScale?.timer);
    window.clearTimeout(this.settleTimer);
    window.clearTimeout(this.restTimer);
    window.clearTimeout(this.overviewTimer);
    // Let go of the overview picture (up to 64 MB) at once
    if (this.overview !== undefined) {
      this.overview.canvas.width = 0;
    }
    this.pictures.dispose();
    this.tileImages.onLoad = undefined;
    this.tileImages.onColors = undefined;
    this.tileImages.forgetUrgent();
    // What was seen last is where the workspace opens next time
    this.events.onSettle(this.camera);
  }

  /** The images that are on the workspace, whenever they change */
  setItems(items: readonly WorkspaceItem[]): void {
    if (!this.isScalingByWheel) {
      // Changed some other way (Arrange, paste, undo): a sizing by the wheel starts again from that
      this.wheelScale = undefined;
    }
    const next = new Map(items.map((item) => [item.id, item]));
    for (const id of this.items.keys()) {
      if (!next.has(id)) {
        this.index.delete(id);
      }
    }
    for (const [id, item] of next) {
      if (this.items.get(id) !== item) {
        this.index.set(id, item);
      }
    }
    this.items = next;
    this.viewport.dataset.few = String(this.hasFewItems);
    this.itemsBackToFront = [...items].sort((a, b) => a.z - b.z);
    this.isOverviewStale = true;
    this.changedAt = performance.now();
    this.requestFrame();
  }

  /** Where the images are read from, whenever that is known of more of them */
  setSources(sources: ReadonlyMap<string, WorkspaceImageSource>): void {
    this.sources = sources;
    this.pictures.setSources(sources);
    this.requestFrame();
  }

  private get hasFewItems(): boolean {
    return this.items.size <= FEW_ITEMS;
  }

  /** The layers that are moved and scaled by the camera, as one */
  private get worlds(): HTMLElement[] {
    return [this.layers.backgrounds, this.layers.world, this.layers.crop];
  }

  /** While on, the wheel pans and zooms a small part as far: for placing things finely */
  setSlowScroll(isSlow: boolean): void {
    this.wheelSpeed = isSlow ? SLOW_WHEEL_SPEED : 1;
  }

  setGrid(grid: WorkspaceGridStyle | undefined): void {
    this.grid = grid;
    this.requestFrame();
  }

  fitEverything = (): void => {
    const bounds = boundsOf([...this.items.values()]);
    if (bounds !== undefined) {
      this.glideTo(fitCamera(bounds, this.view));
    }
  };

  /**
   * How much of the foot of the view the panel of video mode covers (it lies over the workspace, which
   * keeps its size): what the camera glides to is fitted above it
   */
  setVideoInset(pixels: number): void {
    this.videoInset = pixels;
  }

  /** Video mode on or off: on, the shots of the camera are drawn, and the block selected is shown */
  setVideoMode(isOn: boolean): void {
    if (isOn && !this.isVideoMode) {
      this.lookAtSelectedBlock();
    }
    this.isVideoMode = isOn;
    this.requestFrame();
  }

  /**
   * The camera glides to what the block selected is about: a camera stop's shot as it begins, the objects
   * a motion moves; above the panel, with room around for the shot's label
   */
  private lookAtSelectedBlock() {
    const { video, selectedBlock } = this.workspace;
    if (video === undefined || selectedBlock === undefined) {
      return;
    }
    let area: Rect | undefined;
    if (selectedBlock.lane === 'camera') {
      area = video.camera.find((stop) => stop.id === selectedBlock.id)?.frame;
    } else if (selectedBlock.lane === 'motion') {
      const motion = video.motions.find((m) => m.id === selectedBlock.id);
      const moved = (motion?.targets ?? [])
        .map((id) => this.items.get(id))
        .filter((item): item is WorkspaceItem => item !== undefined);
      area = boundsOf(moved);
    }
    if (area !== undefined) {
      const above = {
        width: this.view.width,
        height: Math.max(1, this.view.height - this.videoInset),
      };
      this.glideTo(fitCamera(area, above, SHOT_PADDING, MAX_ZOOM));
    }
  }

  /** Where a shot is on the workspace: as it is being moved, or as the video has it */
  private shotFrame(id: string | undefined): Rect | undefined {
    const { video } = this.workspace;
    const draft = this.shotDraft;
    if (draft !== undefined && draft.id === id) {
      return draft.frame;
    }
    return id === VIDEO_FRAME_ID ? video?.frame : video?.camera.find((s) => s.id === id)?.frame;
  }

  /**
   * Every shot over its frame on the workspace, in pixels of the screen: in every frame, and whenever they
   * are drawn anew (`VideoShots` asks). The selected one is cut out of the veil around it and out of the
   * other shots, so that it shows its part of the workspace as it is, with no other line in it
   */
  placeShots = (): void => {
    const { selectedBlock } = this.workspace;
    const selectedFrame =
      selectedBlock?.lane === 'camera' ? this.shotFrame(selectedBlock.id) : undefined;
    const selected = selectedFrame !== undefined ? this.onScreen(selectedFrame) : undefined;
    for (const element of Array.from(this.layers.shots.children) as HTMLElement[]) {
      if (element.classList.contains('workspace-shot-veil')) {
        element.style.clipPath =
          selected !== undefined
            ? holeIn({ x: 0, y: 0, width: this.view.width, height: this.view.height }, selected)
            : '';
        continue;
      }
      const id = element.dataset.shotId;
      const frame = this.shotFrame(id);
      if (frame === undefined) {
        continue;
      }
      const at = this.onScreen(frame);
      element.style.transform = `translate(${at.x}px, ${at.y}px)`;
      element.style.width = `${at.width}px`;
      element.style.height = `${at.height}px`;
      const isOther = selected !== undefined && id !== selectedBlock?.id;
      element.style.clipPath = isOther
        ? holeIn(
            { x: 0, y: 0, width: at.width, height: at.height },
            { ...selected, x: selected.x - at.x, y: selected.y - at.y },
          )
        : '';
    }
  };

  /** Where a rectangle of the workspace is on the screen */
  private onScreen(rect: Rect): Rect {
    const corner = toScreen(this.camera, rect);
    const { zoom } = this.camera;
    return { x: corner.x, y: corner.y, width: rect.width * zoom, height: rect.height * zoom };
  }

  /**
   * What a shot lines up with when it is moved or sized: the shot before it only, where the camera comes
   * from (lining up with every photo near made it hard to place freely)
   */
  private shotOthers(id: string): Rect[] {
    const { video } = this.workspace;
    const before = video !== undefined ? shotBefore(video, id) : undefined;
    return before !== undefined ? [before.frame] : [];
  }

  /** What is in view, on the workspace */
  get visibleArea(): Rect {
    return visibleRect(this.camera, this.view);
  }

  /** 100%: one unit of the workspace is one pixel, around the middle of the view */
  zoomToActualSize = (): void => {
    const middle = { x: this.view.width / 2, y: this.view.height / 2 };
    this.glideTo(zoomAt(this.camera, middle, 1 / this.camera.zoom));
  };

  /** The middle of the view, on the workspace */
  get middle(): Point {
    return toWorld(this.camera, { x: this.view.width / 2, y: this.view.height / 2 });
  }

  /** A new text in the middle of the view, its letters as large on the screen as at 100% */
  addText = (): string | undefined => {
    const { middle } = this;
    const fontSize = LABEL_FONT_SIZE / this.camera.zoom;
    const at = { x: middle.x - fontSize, y: middle.y - fontSize / 2 };
    return this.workspace.addText(at, fontSize)?.id;
  };

  /**
   * A sheet of paper under what is selected, a little larger than it, or else in the middle of the view,
   * most of its height
   */
  addBackground = (): void => {
    const selected = [...this.workspace.selection]
      .map((id) => this.items.get(id))
      .filter((item): item is WorkspaceItem => item !== undefined);
    const bounds = boundsOf(selected);
    if (bounds !== undefined) {
      const aspect = PAPER_FORMATS[0].aspect;
      const height = Math.max(bounds.height, bounds.width / aspect) * 1.15;
      this.workspace.addBackground(
        { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 },
        height,
      );
    } else {
      this.workspace.addBackground(this.middle, (this.view.height * 0.8) / this.camera.zoom);
    }
    // All of it in view, its edges and the handle in its corner too: around a large selection it can
    // be larger than the view, and then could not be taken hold of
    const sheet = this.workspace.selectedBackground;
    if (sheet !== undefined) {
      this.glideTo(fitCamera(sheet, this.view, 64, this.camera.zoom));
    }
  };

  /**
   * Crops an image, the one selected by default: the camera glides to show all of its photo, with room
   * around it for the tools of cropping
   */
  startCrop = (id?: string): void => {
    this.workspace.startCrop(id);
    const { cropping } = this.workspace;
    if (cropping !== undefined) {
      // All of the photo, as large as fits above a band kept free for the tools
      const above = { width: this.view.width, height: this.view.height - CROP_TOOLS_ROOM };
      this.glideTo(fitCamera(cropping.photo, above, CROP_PADDING, MAX_ZOOM));
    }
  };

  /**
   * The tools of cropping under the frame, in pixels of the screen; kept inside the view when the frame
   * reaches its edge
   */
  private placeCropTools() {
    const { cropping } = this.workspace;
    const tools = this.layers.cropTools;
    if (cropping === undefined) {
      return;
    }
    const { frame } = cropping;
    const corner = toScreen(this.camera, { x: frame.x, y: frame.y + frame.height });
    const width = tools.offsetWidth;
    const height = tools.offsetHeight;
    const left = Math.min(
      Math.max(corner.x, CROP_TOOLS_GAP),
      this.view.width - width - CROP_TOOLS_GAP,
    );
    const top = Math.min(corner.y + CROP_TOOLS_GAP, this.view.height - height - CROP_TOOLS_GAP);
    tools.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
  }

  /**
   * Positions the screen-space selection beacon when the selected layer(s) are either too small to see
   * clearly (< TINY_SELECTION_PIXELS) or completely off-screen.
   */
  private placeSelectionBeacon() {
    const beacon = this.layers.selectionBeacon;
    const { selection, cropping } = this.workspace;
    if (cropping !== undefined || selection.size === 0 || this.view.width <= 1) {
      beacon.hidden = true;
      this.lastBeaconKey = '';
      return;
    }
    const bounds = boundsOf(this.selectedItems());
    if (bounds === undefined) {
      beacon.hidden = true;
      this.lastBeaconKey = '';
      return;
    }
    const { x, y, zoom } = this.camera;
    const left = (bounds.x - x) * zoom;
    const top = (bounds.y - y) * zoom;
    const sw = bounds.width * zoom;
    const sh = bounds.height * zoom;
    const usableHeight = Math.max(BEACON_EDGE_MARGIN * 2, this.view.height - this.videoInset);
    const isOffscreen =
      left + sw < 0 || left > this.view.width || top + sh < 0 || top > usableHeight;
    const isTiny = !isOffscreen && Math.max(sw, sh) < TINY_SELECTION_PIXELS;
    if (!isOffscreen && !isTiny) {
      beacon.hidden = true;
      return;
    }
    const cx = left + sw / 2;
    const cy = top + sh / 2;
    beacon.hidden = false;
    if (isTiny) {
      beacon.dataset.state = 'tiny';
      beacon.style.transform = `translate3d(${cx}px, ${cy}px, 0)`;
      beacon.style.removeProperty('--beacon-angle');
    } else {
      const clampedX = Math.min(
        Math.max(cx, BEACON_EDGE_MARGIN),
        this.view.width - BEACON_EDGE_MARGIN,
      );
      const clampedY = Math.min(
        Math.max(cy, BEACON_EDGE_MARGIN),
        usableHeight - BEACON_EDGE_MARGIN,
      );
      const angle = (Math.atan2(cy - clampedY, cx - clampedX) * 180) / Math.PI;
      beacon.dataset.state = 'offscreen';
      beacon.style.transform = `translate3d(${clampedX}px, ${clampedY}px, 0)`;
      beacon.style.setProperty('--beacon-angle', `${angle.toFixed(1)}deg`);
    }
    const key = [...selection].join(',');
    if (key !== this.lastBeaconKey) {
      this.lastBeaconKey = key;
      beacon.classList.remove('is-pinging');
      // Force reflow so the one-shot ping replays on each newly selected tiny/off-screen layer
      void beacon.offsetWidth;
      beacon.classList.add('is-pinging');
    }
  }

  /** Where on the workspace a point of the window is, such as where something was dropped */
  worldAt = (point: { clientX: number; clientY: number }): Point =>
    toWorld(this.camera, this.pointerAt(point));

  /** The camera glides to one image or text, which then fills the view, as sharp as it is */
  lookAt = (id: string): void => {
    const item = this.items.get(id);
    if (item !== undefined) {
      this.glideTo(fitCamera(item, this.view, 24, MAX_ZOOM));
    }
  };

  // Input

  private handleWheel = (event: WheelEvent) => {
    // Also stops the browser from zooming the whole window on Ctrl + wheel
    event.preventDefault();
    if (isOnOverlay(event)) {
      return;
    }
    // The wheel held down to pan turns a notch now and then while it is dragged: that is no scrolling,
    // and moved the workspace away from under the pointer
    if ((event.buttons & MIDDLE_BUTTON) !== 0) {
      return;
    }
    this.stopGlide();
    const scale = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? WHEEL_LINE : 1;
    // Slow scrolling makes panning and zooming finer; sizing with Alt keeps its own pace
    const speed = event.altKey ? 1 : this.wheelSpeed;
    const dx = event.deltaX * scale * speed;
    const dy = event.deltaY * scale * speed;
    // A mouse wheel turns in notches: each one glides; a touchpad already sends a stream of small steps,
    // which move at once (gliding them would only make them lag)
    const isNotch =
      event.deltaMode === WheelEvent.DOM_DELTA_LINE ||
      Math.max(Math.abs(event.deltaX), Math.abs(event.deltaY)) >= NOTCH_DELTA;
    const at = this.pointerAt(event);
    if (event.ctrlKey || event.metaKey) {
      // A pinch on a touchpad comes in as Ctrl + wheel as well
      if (isNotch) {
        this.glideWheel(0, 0, Math.log(wheelZoomFactor(dy)), at);
      } else {
        this.moveCamera(zoomAt(this.camera, at, wheelZoomFactor(dy)));
      }
    } else if (event.altKey && this.workspace.cropping !== undefined) {
      // While cropping, the photo larger or smaller under the frame, around the pointer
      const { cropping } = this.workspace;
      const at = toWorld(this.camera, this.pointerAt(event));
      this.workspace.adjustCrop({
        photo: zoomPhoto(
          cropping.photo,
          cropping.frame,
          Math.exp(-(dy || dx) * WHEEL_SCALE_RATE),
          at,
        ),
      });
    } else if (event.altKey) {
      this.scaleByWheel(dy || dx);
    } else {
      const [panX, panY] = event.shiftKey && dx === 0 ? [-dy, 0] : [-dx, -dy];
      if (isNotch) {
        this.glideWheel(panX, panY, 0, at);
      } else {
        this.moveCamera(panBy(this.camera, panX, panY));
      }
    }
  };

  /**
   * A notch of the wheel glides instead of jumping: what it moves is added to what is still to go, and the
   * camera eases through it, a share in every frame, so turning on keeps one smooth movement. Pan is in
   * pixels of the screen, zoom as the logarithm of its factor, around `at` (the point under the pointer
   * stays where it is)
   */
  private glideWheel(panX: number, panY: number, zoom: number, at: Point) {
    const glide = this.wheelGlide ?? { x: 0, y: 0, zoom: 0, at, frame: undefined, time: undefined };
    glide.x += panX;
    glide.y += panY;
    glide.zoom += zoom;
    glide.at = at;
    this.wheelGlide = glide;
    if (glide.frame === undefined) {
      glide.frame = requestAnimationFrame(this.stepWheelGlide);
    }
  }

  private stepWheelGlide = (now: number) => {
    const glide = this.wheelGlide;
    if (glide === undefined) {
      return;
    }
    // The same pace at every frame rate: a share of what is left, by the time since the last frame. The
    // first frame counts as one frame (its time can lie just before the wheel turned: never backwards)
    const elapsed = glide.time === undefined ? FRAME_TIME : Math.max(0, now - glide.time);
    const share = 1 - Math.exp(-elapsed / WHEEL_GLIDE_TIME);
    glide.time = now;
    const isAlmostThere =
      Math.abs(glide.x) < 0.5 && Math.abs(glide.y) < 0.5 && Math.abs(glide.zoom) < 0.0005;
    const part = isAlmostThere ? 1 : share;
    const [x, y, zoom] = [glide.x * part, glide.y * part, glide.zoom * part];
    glide.x -= x;
    glide.y -= y;
    glide.zoom -= zoom;
    let camera = panBy(this.camera, x, y);
    if (zoom !== 0) {
      camera = zoomAt(camera, glide.at, Math.exp(zoom));
    }
    this.moveCamera(camera);
    if (isAlmostThere) {
      this.wheelGlide = undefined;
    } else {
      glide.frame = requestAnimationFrame(this.stepWheelGlide);
    }
  };

  /** Whatever moves the camera otherwise (a drag, a glide to something) takes over from the wheel */
  private stopWheelGlide() {
    if (this.wheelGlide?.frame !== undefined) {
      cancelAnimationFrame(this.wheelGlide.frame);
    }
    this.wheelGlide = undefined;
  }

  /**
   * Alt + wheel: what is selected larger (wheel up) or smaller, around its middle. The turns of one go of
   * the wheel are one sizing, from how things were when it began: one change to undo, nothing drifts
   */
  private scaleByWheel(delta: number) {
    const { workspace } = this;
    if (workspace.isLocked || workspace.selection.size === 0) {
      return;
    }
    let session = this.wheelScale;
    if (session === undefined || !sameSet(session.selection, workspace.selection)) {
      window.clearTimeout(session?.timer);
      const from = workspace.items.slice();
      const bounds = boundsOf(from.filter((item) => workspace.selection.has(item.id)));
      if (bounds === undefined) {
        return;
      }
      const middle = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
      session = { from, middle, factor: 1, selection: new Set(workspace.selection), timer: 0 };
      this.wheelScale = session;
    }
    window.clearTimeout(session.timer);
    session.timer = window.setTimeout(() => (this.wheelScale = undefined), WHEEL_SCALE_REST);
    // A notch of a mouse wheel (100) is about an eighth; a touchpad's small amounts add up smoothly
    session.factor *= Math.exp(-delta * WHEEL_SCALE_RATE);
    this.isScalingByWheel = true;
    try {
      workspace.scaleSelection(session.factor, session.middle, session.from);
    } finally {
      this.isScalingByWheel = false;
    }
  }

  private handlePointerDown = (event: PointerEvent) => {
    if (
      (event.button !== 0 && event.button !== 1) ||
      this.press !== undefined ||
      isOnOverlay(event)
    ) {
      return;
    }
    event.preventDefault();
    this.stopWheelGlide();
    if (event.button === 1 && (event.ctrlKey || event.metaKey)) {
      // Ctrl and the wheel pressed: slow scrolling on or off; the wheel alone still pans
      this.events.onToggleSlowScroll();
      return;
    }
    this.viewport.focus({ preventScroll: true });
    this.stopGlide();
    const gesture = this.gestureFor(event);
    if (gesture === undefined) {
      return;
    }
    this.viewport.setPointerCapture(event.pointerId);
    const at = { x: event.clientX, y: event.clientY };
    this.press = {
      pointerId: event.pointerId,
      gesture,
      start: at,
      startInWorld: toWorld(this.camera, this.pointerAt(at)),
      last: at,
      isAltDown: event.altKey,
      isShiftDown: event.shiftKey,
      hasMoved: false,
    };
    if (gesture.kind === 'pan') {
      this.viewport.dataset.panning = 'true';
    }
  };

  /**
   * What pressing here does: on something, move it (and what else is selected) or size it; on empty space,
   * draw a box that selects what it touches. The middle button, or Space held down, pans; so does any
   * drag on a locked workspace, where nothing can be selected.
   */
  private gestureFor(event: PointerEvent): Gesture | undefined {
    const workspace = this.workspace;
    const target = event.target as Element;
    const id = this.objectAt(target, event);
    const isAdditive = event.shiftKey || event.ctrlKey || event.metaKey;

    if (event.button === 1 || this.isSpaceDown) {
      return { kind: 'pan' };
    }
    // The shot being edited: moved, or sized by its corner. Also on a locked workspace, whose lock is for
    // its objects
    const shotId = target.closest<HTMLElement>('.workspace-shot[data-editing="true"]')?.dataset
      .shotId;
    const shot = this.shotFrame(shotId);
    if (shotId !== undefined && shot !== undefined) {
      const kind = target.closest('.workspace-shot-handle') !== null ? 'shot-size' : 'shot-move';
      return { kind, id: shotId, frame: shot, others: this.shotOthers(shotId) };
    }
    if (workspace.isLocked) {
      return { kind: 'pan' };
    }
    // Cropping: the frame's handles size it, a drag on the photo moves it under the frame, and a press
    // anywhere else is done with it
    const { cropping } = workspace;
    if (cropping !== undefined) {
      const handle = target.closest<HTMLElement>('[data-crop-handle]')?.dataset.cropHandle;
      if (handle !== undefined) {
        return { kind: 'crop-frame', handle: handle as CropHandle, frame: cropping.frame };
      }
      if (target.closest('.workspace-crop-photo, .workspace-crop-frame') !== null) {
        return { kind: 'crop-photo', photo: cropping.photo };
      }
      // Its tools are buttons of their own (seen here before React could keep the press from the surface)
      if (target.closest('.workspace-crop-tools') !== null) {
        return undefined;
      }
      workspace.applyCrop();
      return undefined;
    }
    // The handle, over everything: sizes what is selected, several together
    if (target.closest('.workspace-resize') !== null) {
      if (workspace.selection.size >= 2) {
        return this.scaleGesture();
      }
      const [selected] = this.selectedItems();
      return selected !== undefined
        ? { kind: 'resize', item: selected, width: selected.width }
        : undefined;
    }
    const before = isAdditive ? new Set(workspace.selection) : new Set<string>();
    if (id === undefined) {
      return { kind: 'select', before, isAdditive };
    }
    // A background that is not selected is like empty space: a drag on it draws a box, a click selects it
    if (this.items.get(id)?.kind === 'background' && !workspace.selection.has(id)) {
      return { kind: 'select', before, background: id, isAdditive };
    }
    if (isAdditive) {
      workspace.select(id, true);
      // Taken out of the selection: nothing to drag
      return workspace.selection.has(id) ? this.moveGesture(id) : undefined;
    }
    if (!workspace.selection.has(id)) {
      workspace.select(id, false);
    }
    // Brought to the front by the click when it is let go, or by the move: one change to undo, not two
    return this.moveGesture(id);
  }

  /**
   * What is under the pointer: the object of the element there, or an image drawn on the canvas. The tiles
   * are drawn over the backgrounds, so on a background's element it may be a tile
   */
  private objectAt(element: Element | null, event: MouseEvent): string | undefined {
    const id = element?.closest<HTMLElement>('.workspace-object')?.dataset.id;
    return id === undefined || this.items.get(id)?.kind === 'background'
      ? this.tileAt(event) ?? id
      : id;
  }

  /**
   * The front-most image under the pointer that is drawn on the canvas, having no element of its own (far
   * out, or larger than an element can be): a press on it is a press on that image, not on empty space
   */
  private tileAt(event: MouseEvent): string | undefined {
    const at = toWorld(this.camera, this.pointerAt({ x: event.clientX, y: event.clientY }));
    const under = this.index.query({ x: at.x - 0.5, y: at.y - 0.5, width: 1, height: 1 });
    const items = this.itemsBackToFront;
    for (let i = items.length - 1; i >= 0; i--) {
      const item = items[i];
      if (
        item.kind === 'image' &&
        under.has(item.id) &&
        !this.visible.has(item.id) &&
        at.x >= item.x &&
        at.x <= item.x + item.width &&
        at.y >= item.y &&
        at.y <= item.y + item.height
      ) {
        return item.id;
      }
    }
    return undefined;
  }

  /** Sizing what is selected together, by the handle of the frame around it */
  private scaleGesture(): Gesture | undefined {
    const ids = this.workspace.selection;
    const from = this.workspace.items.slice();
    // Of what is shown, as the frame with the handle is: a hidden layer is sized along
    const bounds = boundsOf(this.selectedItems());
    return bounds === undefined
      ? undefined
      : { kind: 'scale', from, bounds, others: this.othersNear(new Set(ids)) };
  }

  /** Dragging what is selected, from the one that was pressed */
  private moveGesture(pressed: string): Gesture {
    const ids = new Set(this.workspace.selection);
    const moving: WorkspaceItem[] = [];
    const others: WorkspaceItem[] = [];
    for (const id of this.nearby) {
      const item = this.items.get(id);
      if (item !== undefined && !ids.has(id)) {
        others.push(item);
      }
    }
    ids.forEach((id) => {
      const item = this.items.get(id);
      if (item !== undefined) {
        moving.push(item);
      }
    });
    const bounds = boundsOf(moving) ?? { x: 0, y: 0, width: 0, height: 0 };
    const isSheet = moving.length === 1 && moving[0].kind === 'background';
    const elements = this.elementsOf(ids);
    return {
      kind: 'move',
      ids,
      pressed,
      bounds,
      others,
      isSheet,
      elements,
      offset: { x: 0, y: 0 },
    };
  }

  private handlePointerMove = (event: PointerEvent) => {
    const press = this.press;
    if (press?.pointerId !== event.pointerId) {
      // Over an image on the canvas: the cursor says it can be picked up, as over an element
      const isOver =
        this.hasFewItems && event.target === this.viewport && this.tileAt(event) !== undefined;
      this.viewport.dataset.over = String(isOver);
      return;
    }
    const at = { x: event.clientX, y: event.clientY };
    const step = { x: at.x - press.last.x, y: at.y - press.last.y };
    press.last = at;
    press.isAltDown = event.altKey;
    press.isShiftDown = event.shiftKey;
    if (!press.hasMoved) {
      press.hasMoved = Math.hypot(at.x - press.start.x, at.y - press.start.y) >= CLICK_DISTANCE;
      if (!press.hasMoved) {
        return;
      }
    }
    if (press.gesture.kind === 'pan') {
      this.moveCamera(panBy(this.camera, step.x, step.y));
    } else {
      this.follow(press);
      this.scrollAtEdge(press);
    }
  };

  /**
   * The box, the drag or the sizing brought up to where the pointer is now, measured on the workspace from
   * where it was pressed: also when the view moves under a pointer that stays where it is (the wheel, a
   * zoom, scrolling at an edge), what was pressed stays under the pointer and the box keeps its start.
   */
  private follow(press: Press) {
    const now = toWorld(this.camera, this.pointerAt(press.last));
    const total = { x: now.x - press.startInWorld.x, y: now.y - press.startInWorld.y };
    const threshold = SNAP_PIXELS / this.camera.zoom;
    const { gesture } = press;
    switch (gesture.kind) {
      case 'pan':
        break;
      case 'move': {
        // Lined up with what is near when it comes close, unless Alt is held
        const where = {
          ...gesture.bounds,
          x: gesture.bounds.x + total.x,
          y: gesture.bounds.y + total.y,
        };
        const group = gesture.isSheet ? groupUnder(where, gesture.others) : undefined;
        const snapped = press.isAltDown
          ? { dx: total.x, dy: total.y, guides: [] }
          : snapMove(
              gesture.bounds,
              gesture.others,
              total.x,
              total.y,
              threshold,
              group !== undefined ? [group] : [],
            );
        gesture.offset = { x: snapped.dx, y: snapped.dy };
        this.dragged = { ids: gesture.ids, dx: snapped.dx, dy: snapped.dy };
        gesture.elements ??= this.elementsOf(gesture.ids);
        for (const element of gesture.elements) {
          element.style.transform = `translate(${snapped.dx}px, ${snapped.dy}px)`;
        }
        this.drawGuides(snapped.guides);
        this.requestFrame();
        break;
      }
      case 'resize': {
        const wanted = gesture.item.width + total.x;
        const snapped = press.isAltDown
          ? { width: wanted, guides: [] }
          : snapSize(gesture.item, this.othersNear(new Set([gesture.item.id])), wanted, threshold);
        const sized = resizeItem(gesture.item, snapped.width);
        gesture.width = sized.width;
        for (const element of this.elementsOf(new Set([gesture.item.id]))) {
          element.style.width = `${sized.width}px`;
          element.style.height = `${sized.height}px`;
        }
        this.drawGuides(snapped.guides);
        this.requestFrame();
        break;
      }
      case 'shot-move': {
        const snapped = press.isAltDown
          ? { dx: total.x, dy: total.y, guides: [] }
          : snapMove(gesture.frame, gesture.others, total.x, total.y, threshold);
        const { frame } = gesture;
        this.shotDraft = {
          id: gesture.id,
          frame: { ...frame, x: frame.x + snapped.dx, y: frame.y + snapped.dy },
        };
        this.drawGuides(snapped.guides);
        this.requestFrame();
        break;
      }
      case 'shot-size': {
        const { frame } = gesture;
        const wanted = Math.max(MIN_SHOT_PIXELS / this.camera.zoom, frame.width + total.x);
        const snapped = press.isAltDown
          ? { width: wanted, guides: [] }
          : snapSize(frame, gesture.others, wanted, threshold);
        const height = (snapped.width * frame.height) / frame.width;
        this.shotDraft = { id: gesture.id, frame: { ...frame, width: snapped.width, height } };
        this.drawGuides(snapped.guides);
        this.requestFrame();
        break;
      }
      case 'crop-frame': {
        const { cropping } = this.workspace;
        if (cropping !== undefined) {
          // Held to its shape when one was chosen, or while Shift is held
          const aspect =
            cropping.aspect ??
            (press.isShiftDown ? gesture.frame.width / gesture.frame.height : undefined);
          const frame = dragCropHandle(
            gesture.frame,
            cropping.photo,
            gesture.handle,
            total.x,
            total.y,
            MIN_CROP_PIXELS / this.camera.zoom,
            aspect,
          );
          this.workspace.adjustCrop({ frame });
        }
        break;
      }
      case 'crop-photo': {
        const { cropping } = this.workspace;
        if (cropping !== undefined) {
          this.workspace.adjustCrop({
            photo: movePhoto(gesture.photo, cropping.frame, total.x, total.y),
          });
        }
        break;
      }
      case 'scale': {
        // The frame's right and lower edges line up with what is near, as when sizing one object
        const { bounds } = gesture;
        const wanted = Math.max(1, bounds.width + total.x);
        const snapped = press.isAltDown
          ? { width: wanted, guides: [] }
          : snapSize(bounds, gesture.others, wanted, threshold);
        this.workspace.scaleSelection(
          snapped.width / bounds.width,
          { x: bounds.x, y: bounds.y },
          gesture.from,
        );
        this.drawGuides(snapped.guides);
        break;
      }
      case 'select': {
        // What the box touches is selected while it is drawn, not only when it is let go
        const area = {
          x: Math.min(press.startInWorld.x, now.x),
          y: Math.min(press.startInWorld.y, now.y),
          width: Math.abs(now.x - press.startInWorld.x),
          height: Math.abs(now.y - press.startInWorld.y),
        };
        this.drawMarquee(area);
        const touched = this.index.query(area);
        // A background only when the box takes it in whole: it is under everything else
        touched.forEach((id) => {
          const item = this.items.get(id);
          if (item?.kind === 'background' && !contains(area, item)) {
            touched.delete(id);
          }
        });
        gesture.before.forEach((id) => touched.add(id));
        // Only when it touches something else: the layers panel draws along
        if (!sameSet(touched, this.workspace.selection)) {
          this.workspace.selectMany(touched, false);
        }
        break;
      }
    }
  }

  /** What is near, but not these: what they can line up with */
  private othersNear(ids: ReadonlySet<string>): WorkspaceItem[] {
    const others: WorkspaceItem[] = [];
    for (const near of this.nearby) {
      const item = this.items.get(near);
      if (item !== undefined && !ids.has(near)) {
        others.push(item);
      }
    }
    return others;
  }

  /**
   * While the pointer is held near an edge of the view (or beyond it), the view scrolls that way by
   * itself, one step a frame, and the box or the drag goes along
   */
  private scrollAtEdge(press: Press) {
    const at = this.pointerAt(press.last);
    const speed = (distance: number) =>
      distance >= EDGE_PIXELS
        ? 0
        : (EDGE_SPEED * Math.min(EDGE_PIXELS, EDGE_PIXELS - distance)) / EDGE_PIXELS;
    const vx = speed(this.view.width - at.x) - speed(at.x);
    const vy = speed(this.view.height - at.y) - speed(at.y);
    if (vx === 0 && vy === 0) {
      this.stopEdgeScroll();
    } else if (this.edgeScroll === undefined) {
      const step = () => {
        if (this.press !== press) {
          this.stopEdgeScroll();
          return;
        }
        // The pointer may have moved since: how fast is worked out again every frame
        const now = this.pointerAt(press.last);
        const dx = speed(this.view.width - now.x) - speed(now.x);
        const dy = speed(this.view.height - now.y) - speed(now.y);
        if (dx === 0 && dy === 0) {
          this.stopEdgeScroll();
          return;
        }
        this.moveCamera(panBy(this.camera, -dx, -dy));
        this.edgeScroll = requestAnimationFrame(step);
      };
      this.edgeScroll = requestAnimationFrame(step);
    }
  }

  private stopEdgeScroll() {
    if (this.edgeScroll !== undefined) {
      cancelAnimationFrame(this.edgeScroll);
      this.edgeScroll = undefined;
    }
  }

  private handlePointerUp = (event: PointerEvent) => {
    const press = this.press;
    if (press?.pointerId !== event.pointerId) {
      return;
    }
    this.press = undefined;
    this.stopEdgeScroll();
    delete this.viewport.dataset.panning;
    const { gesture, hasMoved } = press;

    switch (gesture.kind) {
      case 'pan':
        break;
      case 'move':
        this.dragged = undefined;
        this.drawGuides([]);
        if (hasMoved) {
          // The elements keep their offset until they are drawn at their new place (WorkspaceImage)
          this.workspace.moveItems(gesture.ids, gesture.offset.x, gesture.offset.y);
        } else if (!(event.shiftKey || event.ctrlKey || event.metaKey)) {
          // A click selects the photo without changing its layer order (Layers panel owns z-order)
          this.workspace.select(gesture.pressed, false);
        }
        this.requestFrame();
        break;
      case 'scale':
        this.drawGuides([]);
        break;
      case 'shot-move':
      case 'shot-size': {
        this.drawGuides([]);
        const draft = this.shotDraft;
        this.shotDraft = undefined;
        // Only while the shot is as it was when pressed: not after it was taken off, or undone meanwhile
        if (hasMoved && draft !== undefined && this.shotFrame(gesture.id) === gesture.frame) {
          this.workspace.setShotFrame(gesture.id, draft.frame);
        }
        this.requestFrame();
        break;
      }
      case 'resize':
        this.drawGuides([]);
        if (hasMoved) {
          this.workspace.resizeItem(gesture.item.id, gesture.width);
        }
        break;
      case 'select':
        this.marquee.style.display = '';
        if (!hasMoved && gesture.background !== undefined) {
          this.workspace.select(gesture.background, gesture.isAdditive);
        } else if (!hasMoved && !gesture.isAdditive) {
          // A click on empty space lets go of what was selected
          this.workspace.clearSelection();
        }
        break;
    }
  };

  private handleDoubleClick = (event: MouseEvent) => {
    if (isOnOverlay(event) || this.workspace.cropping !== undefined) {
      return;
    }
    // Not the target of the event: while pressed, the pointer was held by the surface, which gets it
    const id = this.objectAt(document.elementFromPoint(event.clientX, event.clientY), event);
    const item = id !== undefined ? this.items.get(id) : undefined;
    if (item?.kind === 'text' && !this.workspace.isLocked) {
      this.events.onEditText(item.id);
    } else if (item !== undefined) {
      this.lookAt(item.id);
    }
  };

  /** Space held down: dragging pans, also over images */
  private handleKey = (event: KeyboardEvent) => {
    if (event.key === ' ') {
      event.preventDefault();
      // Held to pan: not a shortcut of the window as well
      event.stopPropagation();
      this.isSpaceDown = event.type === 'keydown';
      this.viewport.dataset.space = String(this.isSpaceDown);
    }
  };

  private handleBlur = () => {
    this.isSpaceDown = false;
    delete this.viewport.dataset.space;
  };

  /** A point of the window, in pixels from the top left of the view */
  private pointerAt(point: { clientX: number; clientY: number } | Point): Point {
    const rect = this.viewport.getBoundingClientRect();
    const x = 'clientX' in point ? point.clientX : point.x;
    const y = 'clientY' in point ? point.clientY : point.y;
    return { x: x - rect.left, y: y - rect.top };
  }

  private elementsOf(ids: ReadonlySet<string>): HTMLElement[] {
    const elements: HTMLElement[] = [];
    this.viewport.querySelectorAll<HTMLElement>('.workspace-object').forEach((element) => {
      if (ids.has(element.dataset.id ?? '')) {
        elements.push(element);
      }
    });
    return elements;
  }

  /** The lines along which things line up, on the screen */
  private drawGuides(guides: readonly SnapGuide[]) {
    const layer = this.guideLayer;
    while (layer.children.length > guides.length) {
      layer.lastElementChild!.remove();
    }
    while (layer.children.length < guides.length) {
      layer.appendChild(document.createElement('div'));
    }
    const { x, y, zoom } = this.camera;
    guides.forEach((guide, i) => {
      const line = layer.children[i] as HTMLElement;
      line.className = `workspace-guide ${guide.kind} ${guide.axis}`;
      // A line runs along the other direction than it is on; a gap along its own
      const isVertical = guide.kind === 'line' ? guide.axis === 'x' : guide.axis === 'y';
      const at = Math.round((guide.at - (isVertical ? x : y)) * zoom);
      const from = (guide.from - (isVertical ? y : x)) * zoom;
      const length = (guide.to - guide.from) * zoom;
      line.style.transform = isVertical
        ? `translate(${at}px, ${from}px)`
        : `translate(${from}px, ${at}px)`;
      line.style.width = isVertical ? '' : `${length}px`;
      line.style.height = isVertical ? `${length}px` : '';
    });
  }

  /** The box that selects, drawn over everything where the area of the workspace is on screen */
  private drawMarquee(area: Rect) {
    const a = toScreen(this.camera, area);
    const b = toScreen(this.camera, { x: area.x + area.width, y: area.y + area.height });
    const style = this.marquee.style;
    style.display = 'block';
    style.left = `${a.x}px`;
    style.top = `${a.y}px`;
    style.width = `${b.x - a.x}px`;
    style.height = `${b.y - a.y}px`;
  }

  // The camera

  private glideTo(target: Camera) {
    this.stopGlide();
    this.stopWheelGlide();
    const from = this.camera;
    const start = performance.now();
    const step = (now: number) => {
      const progress = Math.min(1, (now - start) / GLIDE_DURATION);
      // Fast at first, gently at the end
      const eased = 1 - Math.pow(1 - progress, 3);
      // Over before its last frame is drawn: what waits for the glide to arrive sees it has
      this.glide = progress < 1 ? requestAnimationFrame(step) : undefined;
      this.moveCamera(progress < 1 ? cameraBetween(from, target, eased, this.view) : target);
      this.drawNow();
    };
    this.glide = requestAnimationFrame(step);
  }

  private stopGlide() {
    if (this.glide !== undefined) {
      cancelAnimationFrame(this.glide);
      this.glide = undefined;
    }
  }

  private moveCamera(camera: Camera) {
    const isZooming = camera.zoom !== this.camera.zoom;
    this.camera = camera;
    // What is being drawn or dragged stays held where it was pressed on the workspace
    if (this.press?.hasMoved === true && this.press.gesture.kind !== 'pan') {
      this.follow(this.press);
    }
    if (!this.isMoving) {
      this.isMoving = true;
      // Only promote to a GPU layer while panning: changing scale() rapidly on a will-change: transform
      // container forces Chromium to re-rasterize massive GPU tile pyramids and can crash the renderer
      if (!isZooming) {
        this.worlds.forEach((world) => (world.style.willChange = 'transform'));
      }
    } else if (isZooming) {
      this.worlds.forEach((world) => (world.style.willChange = ''));
    }
    window.clearTimeout(this.settleTimer);
    window.clearTimeout(this.restTimer);
    this.isAtRest = false;
    this.settleTimer = window.setTimeout(this.settle, SETTLE_DELAY);
    this.requestFrame();
  }

  private settle = () => {
    this.isMoving = false;
    this.startResting();
    this.worlds.forEach((world) => (world.style.willChange = ''));
    this.readColors(); // the theme may have changed
    this.requestFrame();
    this.events.onSettle(this.camera);
  };

  private startResting() {
    this.restTimer = window.setTimeout(() => {
      this.isAtRest = true;
      this.requestFrame();
    }, FULL_PICTURE_REST);
  }

  /**
   * Measures the view again. Its observer does that after the page has been laid out; what needs the new
   * size in the same moment (the panel of video mode just opened) calls this
   */
  resize() {
    const { width, height } = this.viewport.getBoundingClientRect();
    this.view = { width: Math.max(1, width), height: Math.max(1, height) };
    this.requestFrame();
  }

  private readColors() {
    const style = getComputedStyle(this.viewport);
    this.colors = {
      line: style.getPropertyValue('--text-color').trim() || '#888',
      tile: style.getPropertyValue('--text-color-muted').trim() || '#555',
      accent: style.getPropertyValue('--accent-color').trim() || '#08f',
      ground: style.getPropertyValue('--background-color-alt').trim() || '#222',
    };
  }

  // Drawing

  private requestFrame() {
    if (this.frame === undefined) {
      this.frame = requestAnimationFrame(this.draw);
    }
  }

  /** In this frame already, for what is itself run in a frame */
  private drawNow() {
    if (this.frame !== undefined) {
      cancelAnimationFrame(this.frame);
    }
    this.draw();
  }

  private draw = () => {
    this.frame = undefined;
    const { x, y, zoom } = this.camera;
    const origin = originFor(this.origin, this.camera);
    if (origin !== this.origin) {
      this.placeOrigin(origin);
    }
    const transform = `translate(${(origin.x - x) * zoom}px, ${
      (origin.y - y) * zoom
    }px) scale(${zoom})`;
    this.worlds.forEach((world) => (world.style.transform = transform));
    const isMagnified = String(zoom > MAX_SHADOW_ZOOM);
    if (this.viewport.dataset.magnified !== isMagnified) {
      this.viewport.dataset.magnified = isMagnified;
    }
    // What has to be as large on the screen at every zoom (the handles of a crop) is sized by this
    this.layers.crop.style.setProperty('--zoom', String(zoom));
    this.placeCropTools();
    this.placeShots();
    this.placeSelectionBeacon();

    // Whether an image gets an element is decided at steps of the zoom, not in every frame: while zooming,
    // the images that change from a tile to an element and back do so a few at a time instead of always
    const steppedZoom = Math.pow(2, Math.floor(Math.log2(zoom) * 2) / 2);
    const margin = VIEW_MARGIN / zoom;
    const area = visibleRect(this.camera, this.view);
    const near = {
      x: area.x - margin,
      y: area.y - margin,
      width: area.width + 2 * margin,
      height: area.height + 2 * margin,
    };
    const nearby = this.index.query(near);
    const { dragged } = this;
    if (dragged !== undefined) {
      // What is dragged is drawn away from where it is stored: also near when its new place is
      const movedNear = { ...near, x: near.x - dragged.dx, y: near.y - dragged.dy };
      this.index.query(movedNear).forEach((id) => dragged.ids.has(id) && nearby.add(id));
    }
    this.nearby = nearby;
    const shown = new Set<string>();
    const isFew = this.hasFewItems;
    const minElementPixels = isFew ? MIN_ELEMENT_PIXELS_OF_FEW : MIN_ELEMENT_PIXELS;
    const croppedId = this.workspace.cropping?.id;
    // While an image is cropped, the crop shows it, in front of everything
    const inOrder = this.itemsBackToFront.filter(
      (item) => nearby.has(item.id) && item.id !== croppedId,
    );
    const isTiny = (item: WorkspaceItem) =>
      item.kind === 'image' && Math.max(item.width, item.height) * steppedZoom < minElementPixels;
    const onCanvas = drawnOnCanvas(
      inOrder
        // The backgrounds are under the canvas; what is tiny is on it, too small to matter what it is over
        .filter((item) => item.kind !== 'background' && !isTiny(item))
        .map((item) => ({
          id: item.id,
          // Where it is seen: a large photo dragged over others stays over them
          rect: this.asDragged(item),
          use: this.canvasUse(item, zoom),
        })),
    );
    // Back to front, like the elements
    const tiles: WorkspaceImageItem[] = [];
    for (const item of inOrder) {
      const hasElement = !isTiny(item) && !onCanvas.has(item.id);
      if (hasElement) {
        shown.add(item.id);
      }
      // Under its element as well, to be seen until that has its picture
      if (item.kind === 'image' && (!hasElement || (isFew && this.isOpaque(item)))) {
        tiles.push(item);
      }
    }
    this.drawCanvas(tiles, shown);
    this.drawSelection();
    if (!sameSet(shown, this.visible)) {
      this.visible = shown;
      this.events.onVisibleChange({ ids: shown });
      const press = this.press;
      if (press?.gesture.kind === 'move' && press.hasMoved) {
        // Elements that came for dragged images while it is dragged (the view scrolled, or zoomed in)
        // are moved along as soon as they are in the page
        press.gesture.elements = undefined;
        window.setTimeout(() => this.press === press && this.follow(press));
      }
    }
  };

  /** The zero of the page on the workspace: everything in each world moved by it (`.workspace-origin`) */
  private placeOrigin(origin: Point) {
    this.origin = origin;
    for (const world of this.worlds) {
      const zero = world.firstElementChild as HTMLElement;
      zero.style.left = `${-origin.x}px`;
      zero.style.top = `${-origin.y}px`;
    }
  }

  /** Whether something is drawn on the canvas or has an element, by itself (`drawnOnCanvas`) */
  private canvasUse(item: WorkspaceItem, zoom: number): CanvasUse {
    if (item.kind !== 'image') {
      return 'never';
    }
    if (Math.max(item.width, item.height) * zoom > MAX_ELEMENT_PIXELS) {
      return 'always';
    }
    if (!this.hasFewItems) {
      return 'possible';
    }
    // One that may be transparent, or move (a GIF), is only right as an element
    if (!this.isOpaque(item)) {
      return 'never';
    }
    return photoSpan(item) * zoom * window.devicePixelRatio > thumbnailMaxSize
      ? 'preferred'
      : 'possible';
  }

  /** Whether nothing under an image shows through it */
  private isOpaque(item: WorkspaceImageItem): boolean {
    const extension = this.sources.get(item.fileId)?.file.extension;
    return extension !== undefined && OPAQUE_FORMATS.has(extension);
  }

  /** Something where it is while it is dragged or sized, before that is stored */
  private asDragged<T extends WorkspaceItem>(item: T): T {
    const { dragged, press } = this;
    if (dragged !== undefined && dragged.ids.has(item.id)) {
      return { ...item, x: item.x + dragged.dx, y: item.y + dragged.dy };
    }
    if (press?.gesture.kind === 'resize' && press.hasMoved && press.gesture.item.id === item.id) {
      return resizeItem(item, press.gesture.width);
    }
    return item;
  }

  private selectedItems(): WorkspaceItem[] {
    const selected: WorkspaceItem[] = [];
    for (const id of this.workspace.selection) {
      const item = this.items.get(id);
      if (item !== undefined) {
        selected.push(item);
      }
    }
    return selected;
  }

  /** A ring around everything selected, a dashed frame around several, and the handle that sizes it */
  private drawSelection() {
    const { handle } = this.layers;
    const { cropping, isLocked } = this.workspace;
    const selected =
      cropping === undefined ? this.selectedItems().map((item) => this.asDragged(item)) : [];
    if (selected.length === 0) {
      handle.hidden = true;
      if (this.hasRings) {
        this.hasRings = false;
        this.prepare(this.layers.selection);
      }
      return;
    }
    this.hasRings = true;
    const { context, ratio } = this.prepare(this.layers.selection);
    if (context === null) {
      return;
    }
    const line = Math.max(1, Math.round(RING_PIXELS * ratio));
    // Around `rect`, outside it. What is far out of view is cut off just beyond its edges: a photo can be
    // millions of pixels large
    const addRing = (rect: Rect, minPixels: number) => {
      const { x, y, width, height } = this.onScreen(rect);
      const left = Math.max(x, -10 * RING_PIXELS) * ratio;
      const top = Math.max(y, -10 * RING_PIXELS) * ratio;
      const right = Math.min(x + width, this.view.width + 10 * RING_PIXELS) * ratio;
      const bottom = Math.min(y + height, this.view.height + 10 * RING_PIXELS) * ratio;
      if (right > left && bottom > top && Math.max(width, height) >= minPixels) {
        context.rect(left - line / 2, top - line / 2, right - left + line, bottom - top + line);
      }
    };
    context.strokeStyle = this.colors.accent;
    context.lineWidth = line;
    context.beginPath();
    const minPixels = selected.length >= 2 ? MIN_RING_PIXELS_OF_SEVERAL : MIN_RING_PIXELS;
    selected.forEach((item) => addRing(item, minPixels));
    context.stroke();

    const bounds = boundsOf(selected)!;
    if (selected.length >= 2 && !isLocked) {
      context.setLineDash(GROUP_DASH.map((length) => length * ratio));
      context.beginPath();
      addRing(bounds, MIN_RING_PIXELS);
      context.stroke();
      context.setLineDash([]);
    }
    const { x, y, width, height } = this.onScreen(bounds);
    const corner = { x: x + width, y: y + height };
    handle.hidden =
      isLocked ||
      Math.max(width, height) < MIN_SIZABLE_PIXELS ||
      corner.x < 0 ||
      corner.y < 0 ||
      corner.x > this.view.width ||
      corner.y > this.view.height;
    if (!handle.hidden) {
      handle.style.transform = `translate(${corner.x}px, ${corner.y}px)`;
    }
  }

  /** A canvas the size of the view in device pixels, cleared */
  private prepare(canvas: HTMLCanvasElement) {
    const ratio = window.devicePixelRatio || 1;
    const width = Math.round(this.view.width * ratio);
    const height = Math.round(this.view.height * ratio);
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    const context = canvas.getContext('2d');
    context?.clearRect(0, 0, width, height);
    return { context, ratio, width, height };
  }

  /**
   * The grid on the canvas under everything, and on the canvas over the backgrounds, in device pixels, the
   * images without an element of their own, and those under their element (`shown`)
   */
  private drawCanvas(tiles: readonly WorkspaceImageItem[], shown: ReadonlySet<string>) {
    const grid = this.prepare(this.layers.grid);
    const { zoom } = this.camera;
    if (this.grid === 'lines' && grid.context !== null) {
      const { context, width, height } = grid;
      const { fine, fineOpacity, major } = gridLevels(zoom);
      context.strokeStyle = this.colors.line;
      context.lineWidth = 1;
      context.globalAlpha = 0.05 * fineOpacity;
      this.strokeGrid(context, fine, zoom * grid.ratio, width, height, major);
      context.globalAlpha = 0.09;
      this.strokeGrid(context, major, zoom * grid.ratio, width, height);
      context.globalAlpha = 1;
    } else if (this.grid === 'dots' && grid.context !== null) {
      const { context, ratio, width, height } = grid;
      const { fine, fineOpacity, major } = gridLevels(zoom, MIN_DOT_SPACING);
      context.fillStyle = this.colors.line;
      // A dot stands for where two lines would cross, so it can be much stronger than a line; the fine
      // ones grow in as they spread apart, so a zoom never makes them pop
      context.globalAlpha = 0.38 * Math.sqrt(fineOpacity);
      this.dotGrid(
        context,
        fine,
        zoom * ratio,
        width,
        height,
        (0.7 + 0.4 * fineOpacity) * ratio,
        major,
      );
      context.globalAlpha = 0.45;
      this.dotGrid(context, major, zoom * ratio, width, height, 1.5 * ratio);
      context.globalAlpha = 1;
    }

    const { context, ratio, width, height } = this.prepare(this.layers.tiles);
    if (context === null) {
      return;
    }
    const { x, y } = this.camera;
    const scale = zoom * ratio;

    // What was asked for in an earlier frame and is not on screen now is not loaded first anymore
    this.tileImages.forgetUrgent();
    if (
      tiles.length >= MIN_OVERVIEW_TILES &&
      !this.hasFewItems &&
      this.dragged === undefined &&
      this.drawOverview(context, scale)
    ) {
      return;
    }
    const placed = tiles.flatMap((item) => {
      const tile = this.asDragged(item);
      const left = (tile.x - x) * scale;
      const top = (tile.y - y) * scale;
      // At least one device pixel, so that far away images are still dots instead of nothing
      const tileWidth = Math.max(1, tile.width * scale);
      const tileHeight = Math.max(1, tile.height * scale);
      const isInView =
        left <= width && top <= height && left + tileWidth >= 0 && top + tileHeight >= 0;
      return isInView ? [{ tile, left, top, tileWidth, tileHeight }] : [];
    });
    // Nested photos: what is behind one that covers all of the view is not seen, and not drawn
    let first = placed.length - 1;
    for (; first > 0; first--) {
      const { tile, left, top, tileWidth, tileHeight } = placed[first];
      if (
        left <= 0 &&
        top <= 0 &&
        left + tileWidth >= width &&
        top + tileHeight >= height &&
        this.isOpaque(tile) &&
        this.pictures.get(tile.fileId) !== undefined
      ) {
        break;
      }
    }
    first = Math.max(0, first);
    this.wantPictures(placed, first, scale, ratio);
    // More tiny images than can be kept would be loaded over and over: the rest are dots
    let tileImageBudget = MAX_TILES;
    for (const { tile, left, top, tileWidth, tileHeight } of placed.slice(first)) {
      const span = Math.max(tileWidth, tileHeight);
      if (
        this.hasFewItems &&
        !shown.has(tile.id) &&
        zoom <= MAX_SHADOW_ZOOM &&
        span >= MIN_ELEMENT_PIXELS * ratio
      ) {
        // The shadow and the ground an element has (workspace.scss)
        context.shadowColor = 'rgba(0, 0, 0, 0.4)';
        context.shadowBlur = 3 * scale;
        context.shadowOffsetY = scale;
        context.fillStyle = this.colors.ground;
        context.fillRect(left, top, tileWidth, tileHeight);
        context.shadowColor = 'transparent';
      }
      const picture =
        span >= MIN_ELEMENT_PIXELS * ratio ? this.pictures.get(tile.fileId) : undefined;
      const wantsTile =
        picture === undefined && span >= MIN_TILE_IMAGE_PIXELS * ratio && tileImageBudget-- > 0;
      const bitmap = picture ?? (wantsTile ? this.tileImages.get(tile.fileId) : undefined);
      // A large picture scaled down well, or its fine detail shimmers; for thousands of tiles that is slow
      context.imageSmoothingQuality = picture !== undefined ? 'high' : 'low';
      this.drawTileItem(context, tile, left, top, tileWidth, tileHeight, scale, bitmap);
    }
    context.globalAlpha = 1;
  }

  /**
   * Asks for the pictures of what is drawn on the canvas, the front-most first: previews of what is more
   * than a tile, and the large pictures of what is, or will soon be, about as large as the view. Once the
   * camera rests, all the detail of the front-most that has more to show. Behind what covers the view
   * (before `first`) only the previews, for zooming out
   */
  private wantPictures(
    placed: readonly { tile: WorkspaceImageItem }[],
    first: number,
    scale: number,
    ratio: number,
  ) {
    // Where there are many, a tile is enough for what is as small as tiles are
    const previewPixels = this.hasFewItems ? MIN_ELEMENT_PIXELS : 3 * MIN_ELEMENT_PIXELS * ratio;
    const previews = new Set<string>();
    const medium = new Set<string>();
    const large = new Set<string>();
    const full = new Set<string>();
    for (let i = placed.length - 1; i >= 0; i--) {
      const { tile } = placed[i];
      const span = photoSpan(tile) * scale;
      if (span >= previewPixels) {
        previews.add(tile.fileId);
      }
      if (i < first) {
        continue;
      }
      if (span > thumbnailMaxSize * PICTURE_AHEAD) {
        medium.add(tile.fileId);
      }
      if (span > MEDIUM_SIDE * PICTURE_AHEAD) {
        large.add(tile.fileId);
      }
      if (span > LARGE_SIDE && this.isAtRest) {
        full.add(tile.fileId);
      }
    }
    this.pictures.want({ previews, medium, large, full });
  }

  private resolveColor(color: string, fallback: string): string {
    const name = /^var\((--[\w-]+)\)$/.exec(color)?.[1];
    return (name !== undefined ? this.themeStyle.getPropertyValue(name).trim() : color) || fallback;
  }

  private drawTileItem(
    context: CanvasRenderingContext2D,
    item: WorkspaceImageItem,
    left: number,
    top: number,
    width: number,
    height: number,
    scale: number,
    bitmap: ImageBitmap | undefined,
  ) {
    const canvasW = context.canvas.width;
    const canvasH = context.canvas.height;
    let innerLeft = left;
    let innerTop = top;
    let innerWidth = width;
    let innerHeight = height;
    if (item.border !== undefined) {
      const { topBottom, sides } = borderInsets(item);
      const bx0 = Math.max(0, left);
      const by0 = Math.max(0, top);
      const bx1 = Math.min(canvasW, left + width);
      const by1 = Math.min(canvasH, top + height);
      if (bx1 > bx0 && by1 > by0) {
        context.globalAlpha = 1;
        context.fillStyle = this.resolveColor(item.border.color, PAPER_COLOR);
        context.fillRect(bx0, by0, bx1 - bx0, by1 - by0);
      }
      const dx = sides * scale;
      const dy = topBottom * scale;
      innerLeft += dx;
      innerTop += dy;
      innerWidth -= 2 * dx;
      innerHeight -= 2 * dy;
    }
    if (innerWidth <= 0 || innerHeight <= 0) {
      return;
    }
    // Clip destination rect to the canvas viewport so oversized nested backdrops draw in O(viewport)
    const dx0 = Math.max(0, innerLeft);
    const dy0 = Math.max(0, innerTop);
    const dx1 = Math.min(canvasW, innerLeft + innerWidth);
    const dy1 = Math.min(canvasH, innerTop + innerHeight);
    if (dx1 <= dx0 || dy1 <= dy0) {
      return;
    }
    if (bitmap !== undefined) {
      context.globalAlpha = 1;
      const [sx, sy, sw, sh] = cropSource(bitmap, item);
      const fx0 = (dx0 - innerLeft) / innerWidth;
      const fx1 = (dx1 - innerLeft) / innerWidth;
      const fy0 = (dy0 - innerTop) / innerHeight;
      const fy1 = (dy1 - innerTop) / innerHeight;
      context.drawImage(
        bitmap,
        sx + fx0 * sw,
        sy + fy0 * sh,
        (fx1 - fx0) * sw,
        (fy1 - fy0) * sh,
        dx0,
        dy0,
        dx1 - dx0,
        dy1 - dy0,
      );
    } else {
      this.fillWithColor(context, item.fileId, dx0, dy0, dx1 - dx0, dy1 - dy0);
    }
  }

  /** An image without its tiny version yet: its average colour when that is known, else a faint dot */
  private fillWithColor(
    context: CanvasRenderingContext2D,
    fileId: string,
    left: number,
    top: number,
    width: number,
    height: number,
  ) {
    const color = this.tileImages.colorOf(fileId);
    context.globalAlpha = color !== undefined ? 1 : 0.35;
    context.fillStyle = color ?? this.colors.tile;
    context.fillRect(left, top, width, height);
  }

  /**
   * Far away, everything at once from the overview, when it has at least as many pixels as the screen
   * needs. Returns whether it did; nearer by, the images are drawn one by one, which are then not many.
   */
  private drawOverview(context: CanvasRenderingContext2D, scale: number): boolean {
    if (this.isOverviewStale) {
      // Drawing every image into it takes a while: not while they keep changing (a slider of Arrange)
      const sinceChange = performance.now() - this.changedAt;
      if (sinceChange < OVERVIEW_REST) {
        window.clearTimeout(this.overviewTimer);
        this.overviewTimer = window.setTimeout(
          () => this.requestFrame(),
          OVERVIEW_REST - sinceChange,
        );
        return false;
      }
      this.buildOverview();
    }
    const overview = this.overview;
    if (overview === undefined || scale > overview.scale) {
      return false;
    }
    const { bounds } = overview;
    context.globalAlpha = 1;
    context.imageSmoothingQuality = 'medium';
    context.drawImage(
      overview.canvas,
      (bounds.x - this.camera.x) * scale,
      (bounds.y - this.camera.y) * scale,
      bounds.width * scale,
      bounds.height * scale,
    );
    return true;
  }

  /** Draws every image into the overview, from back to front: again whenever images moved */
  private buildOverview() {
    this.isOverviewStale = false;
    const bounds = boundsOf(this.itemsBackToFront);
    if (bounds === undefined) {
      this.overview = undefined;
      return;
    }
    const scale = Math.min(OVERVIEW_SIZE / bounds.width, OVERVIEW_SIZE / bounds.height);
    const canvas = this.overview?.canvas ?? document.createElement('canvas');
    canvas.width = Math.max(1, Math.ceil(bounds.width * scale));
    canvas.height = Math.max(1, Math.ceil(bounds.height * scale));
    this.overview = { canvas, bounds, scale };
    const context = canvas.getContext('2d');
    if (context === null) {
      return;
    }
    for (const item of this.itemsBackToFront) {
      if (item.kind === 'image') {
        this.drawOverviewTile(context, item);
      }
    }
  }

  /** A tiny image that just came in, into the overview as well */
  private drawIntoOverview(id: string) {
    const item = this.items.get(id);
    const context = this.overview?.canvas.getContext('2d');
    if (item?.kind === 'image' && context && !this.isOverviewStale) {
      this.drawOverviewTile(context, item);
    }
  }

  private drawOverviewTile(context: CanvasRenderingContext2D, item: WorkspaceImageItem) {
    const { bounds, scale } = this.overview!;
    const left = (item.x - bounds.x) * scale;
    const top = (item.y - bounds.y) * scale;
    const width = Math.max(1, item.width * scale);
    const height = Math.max(1, item.height * scale);
    const tile = this.tileImages.peek(item.fileId);
    this.drawTileItem(context, item, left, top, width, height, scale, tile);
  }

  /**
   * Dots `radius` device pixels large every `spacing` world units, in one path; leaves out the ones of the
   * level above, which are drawn larger
   */
  private dotGrid(
    context: CanvasRenderingContext2D,
    spacing: number,
    scale: number,
    width: number,
    height: number,
    radius: number,
    skipEvery?: number,
  ) {
    const { x, y } = this.camera;
    const skip = skipEvery !== undefined ? Math.round(skipEvery / spacing) : 0;
    context.beginPath();
    for (let i = Math.ceil(x / spacing); (i * spacing - x) * scale <= width; i++) {
      const px = (i * spacing - x) * scale;
      for (let j = Math.ceil(y / spacing); (j * spacing - y) * scale <= height; j++) {
        if (skip === 0 || i % skip !== 0 || j % skip !== 0) {
          const py = (j * spacing - y) * scale;
          context.moveTo(px + radius, py);
          context.arc(px, py, radius, 0, Math.PI * 2);
        }
      }
    }
    context.fill();
  }

  /** Lines every `spacing` world units, on whole device pixels; leaves out the ones of the level above */
  private strokeGrid(
    context: CanvasRenderingContext2D,
    spacing: number,
    scale: number,
    width: number,
    height: number,
    skipEvery?: number,
  ) {
    const { x, y } = this.camera;
    const skip = skipEvery !== undefined ? Math.round(skipEvery / spacing) : 0;
    context.beginPath();
    for (let i = Math.ceil(x / spacing); (i * spacing - x) * scale <= width; i++) {
      if (skip === 0 || i % skip !== 0) {
        const px = Math.round((i * spacing - x) * scale) + 0.5;
        context.moveTo(px, 0);
        context.lineTo(px, height);
      }
    }
    for (let j = Math.ceil(y / spacing); (j * spacing - y) * scale <= height; j++) {
      if (skip === 0 || j % skip !== 0) {
        const py = Math.round((j * spacing - y) * scale) + 0.5;
        context.moveTo(0, py);
        context.lineTo(width, py);
      }
    }
    context.stroke();
  }
}

/** The longest side the whole photo of an image has, in world units: of one that is cropped, more than it */
function photoSpan(item: WorkspaceImageItem): number {
  const crop = cropOf(item);
  return Math.max(item.width / crop.width, item.height / crop.height);
}

/** The part of a tile that an image shows: its crop, as the element shows it (`cropOf`) */
function cropSource(tile: ImageBitmap, item: WorkspaceImageItem): [number, number, number, number] {
  const crop = cropOf(item);
  return [
    crop.x * tile.width,
    crop.y * tile.height,
    crop.width * tile.width,
    crop.height * tile.height,
  ];
}

/**
 * Whether a press or a wheel is on something laid over the surface with controls of its own (the preview
 * of a video): those are its own. The surface listens on the element they are in, before React does, and
 * would otherwise take the pointer away from their buttons
 */
function isOnOverlay(event: Event): boolean {
  return (event.target as Element | null)?.closest('[data-surface-overlay]') != null;
}

/**
 * A clip path that keeps all of `box` (and what reaches out of it, such as a label) but for `hole`, both
 * in the element's own pixels. What is kept is the box joined with the hole: with the even-odd rule a hole
 * outside of it is drawn instead of cut, and a shot far larger than the screen (zoomed in on a small one)
 * then showed its lines only inside the selected shot
 */
function holeIn(box: Rect, hole: Rect): string {
  const reach = 64;
  const left = Math.min(box.x, hole.x) - reach;
  const top = Math.min(box.y, hole.y) - reach;
  const right = Math.max(box.x + box.width, hole.x + hole.width) + reach;
  const bottom = Math.max(box.y + box.height, hole.y + hole.height) + reach;
  const path = ({ x, y, width, height }: Rect) => `M${x} ${y} h${width} v${height} h${-width} Z`;
  const outer = { x: left, y: top, width: right - left, height: bottom - top };
  return `path(evenodd, '${path(outer)} ${path(hole)}')`;
}

function sameSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) {
    return false;
  }
  for (const id of a) {
    if (!b.has(id)) {
      return false;
    }
  }
  return true;
}
