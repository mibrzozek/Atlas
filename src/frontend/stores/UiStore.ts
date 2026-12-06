import { shell } from 'electron';
import fse from 'fs-extra';
import { action, computed, makeObservable, observable, reaction, runInAction } from 'mobx';

import {
  READ_ONLY_MESSAGE,
  SOURCE_FILES_READ_ONLY,
  maxNumberOfExternalFilesBeforeWarning,
} from 'common/config';
import { clamp, notEmpty } from 'common/core';
import {
  DEFAULT_SCREENSAVER_SETTINGS,
  ScreensaverSettings,
  clampIdleMinutes,
  clampSecondsPerImage,
} from 'common/screensaver';
import { ID } from '../../api/id';
import { StartupPhase, startupPhases } from 'common/startup';
import { RendererMessenger } from '../../ipc/renderer';
import { AppToaster } from '../components/Toaster';
import { ClientFile } from '../entities/File';
import { ClientFileSearchCriteria, ClientTagSearchCriteria } from '../entities/SearchCriteria';
import { ClientTag } from '../entities/Tag';
import { ClientCollection } from '../entities/Collection';
import { ClientWorkspace } from '../entities/Workspace';
import { LAYOUT_GAP, WorkspaceGridStyle, WorkspaceLayout } from 'common/workspace';
import { comboMatches, getKeyCombo, parseKeyCombo } from '../hotkeyParser';
import {
  MAX_THUMBNAIL_SIZE,
  MIN_THUMBNAIL_SIZE,
  getThumbnailSize,
} from '../containers/ContentView/utils';
import RootStore from './RootStore';

/** The scroll bar and the padding of the gallery, which its images do not use (MasonryRenderer) */
const GALLERY_EDGES = 16;

/** How much one notch of the mouse wheel changes the size of the thumbnails, in pixels */
const THUMBNAIL_SIZE_STEP = 40;

export const enum ViewMethod {
  List,
  Grid,
  MasonryVertical,
  MasonryHorizontal,
}
export type ThumbnailSize = 'small' | 'medium' | 'large' | number;
type ThumbnailShape = 'square' | 'letterbox';
export type UpscaleMode = 'smooth' | 'pixelated';
/** The tabs of the video panel of a workspace */
export type VideoPanelTab = 'video' | 'block' | 'backdrop' | 'export';
export const PREFERENCES_STORAGE_KEY = 'preferences';

export interface IHotkeyMap {
  // Outliner actions
  toggleOutliner: string;
  replaceQuery: string;

  // Inspector actions
  toggleInspector: string;
  toggleSettings: string;
  toggleHelpCenter: string;

  // Toolbar actions (these should only be active when the content area is focused)
  deleteSelection: string;
  openTagEditor: string;
  selectAll: string;
  deselectAll: string;
  viewList: string;
  viewGrid: string;
  viewMasonryVertical: string;
  viewMasonryHorizontal: string;
  viewSlide: string;
  search: string;
  advancedSearch: string;
  shuffle: string;
  switchCollageImages: string;

  // Workspace (while one is open; Delete and select all are the ones above)
  workspaceAddText: string;
  workspaceLock: string;
  workspaceGrid: string;
  workspaceFitAll: string;
  workspaceActualSize: string;
  workspaceSwap: string;
  workspaceCrop: string;
  workspaceGroup: string;
  workspaceUngroup: string;
  undo: string;
  redo: string;

  // Other
  openPreviewWindow: string;
  openExternal: string;
}

// https://blueprintjs.com/docs/#core/components/hotkeys.dialog
export const defaultHotkeyMap: IHotkeyMap = {
  toggleOutliner: '1',
  toggleInspector: '2',
  replaceQuery: 'r',
  toggleSettings: 's',
  toggleHelpCenter: 'h',
  deleteSelection: 'del',
  openTagEditor: 't',
  selectAll: 'mod + a',
  deselectAll: 'mod + d',
  viewSlide: 'enter', // TODO: backspace and escape are hardcoded hotkeys to exist slide mode
  viewList: 'alt + 1',
  viewGrid: 'alt + 2',
  viewMasonryVertical: 'alt + 3',
  viewMasonryHorizontal: 'alt + 4',
  search: 'mod + f',
  advancedSearch: 'mod + shift + f',
  shuffle: 'alt + r',
  switchCollageImages: 'alt + s',
  workspaceAddText: 't',
  workspaceLock: 'l',
  workspaceGrid: 'g',
  workspaceFitAll: 'f',
  workspaceActualSize: 'mod + 0',
  // The same as swapping two images in the collage
  workspaceSwap: 'alt + s',
  workspaceCrop: 'c',
  workspaceGroup: 'mod + g',
  workspaceUngroup: 'mod + shift + g',
  undo: 'mod + z',
  redo: 'mod + shift + z',
  openPreviewWindow: 'space',
  openExternal: 'mod + enter',
};

/**
 * From: https://mobx.js.org/best/store.html
 * Things you will typically find in UI stores:
 * - Session information
 * - Information about how far your application has loaded
 * - Information that will not be stored in the backend
 * - Information that affects the UI globally:
 *  - Window dimensions
 *  - Accessibility information
 *  - Current language
 *  - Currently active theme
 * - User interface state as soon as it affects multiple, further unrelated components:
 *  - Current selection
 *  - Visibility of toolbars, etc.
 *  - State of a wizard
 *  - State of a global overlay
 */

/** These fields are stored and recovered when the application opens up */
type PersistentPreferenceFields =
  | 'theme'
  | 'isOutlinerOpen'
  | 'isInspectorOpen'
  | 'thumbnailDirectory'
  | 'importDirectory'
  | 'method'
  | 'thumbnailSize'
  | 'thumbnailShape'
  | 'upscaleMode'
  | 'hotkeyMap'
  | 'isThumbnailTagOverlayEnabled'
  | 'isThumbnailFilenameOverlayEnabled'
  | 'isThumbnailResolutionOverlayEnabled'
  | 'outlinerWidth'
  | 'inspectorWidth'
  | 'isStartupIntroEnabled'
  | 'isLogoThemed'
  | 'isScreensaverEnabled'
  | 'screensaverIdleMinutes'
  | 'screensaverSecondsPerImage'
  | 'isScreensaverOnAllMonitors'
  | 'isScreensaverSingleImage'
  | 'isScreensaverOnlyInFront'
  | 'screensaverTagIds'
  | 'screensaverCollectionIds'
  | 'closedWorkspaceTabIds'
  | 'isSearchBarVisible'
  | 'isWorkspaceGridShown'
  | 'workspaceGridStyle'
  | 'isWorkspaceLayersOpen'
  | 'videoPanelHeight';

class UiStore {
  static MIN_OUTLINER_WIDTH = 192; // default of 12 rem
  static MIN_INSPECTOR_WIDTH = 288; // default of 18 rem

  private readonly rootStore: RootStore;

  // Theme
  @observable theme: 'light' | 'dark' = 'dark';

  // UI
  @observable isOutlinerOpen: boolean = true;
  @observable isInspectorOpen: boolean = true;
  @observable isSettingsOpen: boolean = false;
  @observable isHelpCenterOpen: boolean = false;
  @observable isAboutOpen: boolean = false;
  /** The tag whose inspector window is open (`TagInspector`) */
  @observable private inspectedTagId: ID | undefined = undefined;
  @observable isLocationRecoveryOpen: ID | null = null;
  @observable isPreviewOpen: boolean = false;
  @observable isAdvancedSearchOpen: boolean = false;
  @observable isFolderCreatorOpen: boolean = false;
  /** Where the folder creator starts, when the dialog that opened it has a folder in mind (`openFolderCreator`) */
  @observable folderCreatorStart: string | undefined = undefined;
  /** The folder the folder creator made last: a new workspace saves to it, once the folder creator is closed */
  @observable lastCreatedFolder: string | undefined = undefined;
  /** The dialog that names a new workspace and how its files are named (`NewWorkspaceDialog`) */
  @observable isNewWorkspaceOpen: boolean = false;
  /** Whether the bar above the gallery is there: the search with the tags that are shown, sorting and view */
  @observable isSearchBarVisible: boolean = true;
  /** The page where tags and collections are edited */
  @observable isTagManagerOpen: boolean = false;
  /** The workspace whose tab is open instead of the Library: see `activeWorkspace` */
  @observable private activeWorkspaceId: ID | undefined = undefined;
  /**
   * How wide the gallery is, told by the gallery whenever it changes (it stays in the page under a
   * workspace); not observable: nothing is drawn from it, a new workspace is laid out by it
   */
  galleryWidth = 1600;
  /** Whether the wheel pans and zooms workspaces slowly, for placing things finely (Ctrl + wheel click) */
  @observable isWorkspaceSlowScroll: boolean = false;
  /** The workspace that is asked about before it is deleted */
  @observable.ref workspaceToDelete: ClientWorkspace | undefined = undefined;
  /** Whether the name of a new group of layers is being asked for */
  @observable isNamingLayerGroup: boolean = false;
  /** Whether workspaces have a grid behind their images */
  @observable isWorkspaceGridShown: boolean = true;
  /** Lines or dots: what the grid is when it is shown */
  @observable workspaceGridStyle: WorkspaceGridStyle = 'lines';
  /** Whether the layers panel is open next to a workspace, or folded away into its button */
  @observable isWorkspaceLayersOpen: boolean = true;
  /** Whether workspaces show their video: its frame on the surface and the panel along the bottom */
  @observable isWorkspaceVideoMode: boolean = false;
  /** How tall the video panel is, in pixels */
  @observable videoPanelHeight: number = 360;
  @observable videoPanelTab: VideoPanelTab = 'video';
  /** A text on a workspace whose words are to be changed in the layers panel: it gets the focus */
  @observable workspaceTextToEdit: string | undefined = undefined;
  /** Whether the screensaver is being shown right now */
  @observable isScreensaverActive: boolean = false;
  /** Until when the screensaver may not start (`holdScreensaver`), in ms since 1970; not stored */
  screensaverHeldUntil = 0;
  @observable isScreensaverEnabled: boolean = DEFAULT_SCREENSAVER_SETTINGS.isEnabled;
  @observable screensaverIdleMinutes: number = DEFAULT_SCREENSAVER_SETTINGS.idleMinutes;
  @observable screensaverSecondsPerImage: number = DEFAULT_SCREENSAVER_SETTINGS.secondsPerImage;
  /** Whether the screensaver covers every monitor, or only the one Atlas is on */
  @observable isScreensaverOnAllMonitors: boolean = true;
  /** Whether the screensaver always shows one large image per monitor, however many images there are */
  @observable isScreensaverSingleImage: boolean = false;
  /** Whether the screensaver only starts while Atlas is the window being used */
  @observable isScreensaverOnlyInFront: boolean = DEFAULT_SCREENSAVER_SETTINGS.onlyWhenInFront;
  /** The tags whose images the screensaver shows. None picked: the home gallery */
  readonly screensaverTagIds = observable<ID>([]);
  /** The collections whose images the screensaver shows as well */
  readonly screensaverCollectionIds = observable<ID>([]);
  /** Workspaces whose tab was closed: they are still there, in the Workspaces panel, and opening one brings its tab back */
  readonly closedWorkspaceTabIds = observable<ID>([]);
  /** Goes up whenever the panels of the outliner should collapse. The outliner keeps their state itself */
  @observable outlinerCollapseRequest: number = 0;
  @observable searchMatchAny = false;
  @observable method: ViewMethod = ViewMethod.Grid;
  @observable isSlideMode: boolean = false;
  @observable isLineageOpen: boolean = false;
  @observable isLineageSettingsOpen: boolean = false;
  /** The last folder asked to be opened and selected in the Sources panel; the outliner and the panel take it from here */
  @observable.ref sourcesRevealRequest: { locationId: ID; path: string } | undefined = undefined;
  /** What Lineage opens on: traced, or with `inspect` shown alone with what it is linked to */
  @observable lineageFocus:
    | { type: 'source' | 'gallery'; id: string; inspect?: boolean }
    | undefined = undefined;
  @observable isFullScreen: boolean = false;
  @observable outlinerWidth: number = UiStore.MIN_OUTLINER_WIDTH;
  @observable inspectorWidth: number = UiStore.MIN_INSPECTOR_WIDTH;
  /** Whether to show the tags on images in the content view */
  @observable isThumbnailTagOverlayEnabled: boolean = true;
  @observable isThumbnailFilenameOverlayEnabled: boolean = false;
  @observable isThumbnailResolutionOverlayEnabled: boolean = false;
  /** Whether the start shows the logo and the name (the splash screen) before the home gallery fades in */
  @observable isStartupIntroEnabled: boolean = true;
  /** Whether the logo always takes the theme's colours, instead of its own wherever they stand out */
  @observable isLogoThemed: boolean = false;
  /**
   * Where the start is (`common/startup.ts`): the gallery is laid out and drawn unseen ('waiting'), the logo
   * and the name come and go ('intro'), the images fade in ('reveal'). Other windows are 'done' from the start
   */
  @observable startupPhase: StartupPhase = 'done';
  /** Index of the first item in the viewport. Also acts as the current item shown in slide mode */
  // TODO: Might be better to store the ID to the file. I believe we were storing the index for performance, but we have instant conversion between index/ID now
  @observable firstItem: number = 0;
  @observable thumbnailSize: ThumbnailSize | number = 'medium';
  @observable thumbnailShape: ThumbnailShape = 'square';
  @observable upscaleMode: UpscaleMode = 'smooth';

  @observable isToolbarTagPopoverOpen: boolean = false;
  /** Dialog for removing unlinked files from Atlas's database */
  @observable isToolbarFileRemoverOpen: boolean = false;
  /** Dialog for moving files to the system's trash bin, and removing from Atlas's database */
  @observable isMoveFilesToTrashOpen: boolean = false;
  /** Dialog to warn the user when he tries to open too many files externally */
  @observable isManyExternalFilesOpen: boolean = false;

  // Selections
  // Observable arrays recommended like this here https://github.com/mobxjs/mobx/issues/669#issuecomment-269119270.
  // However, sets are more suitable because they have quicker lookup performance.
  readonly fileSelection = observable(new Set<ClientFile>());
  readonly tagSelection = observable(new Set<ClientTag>());

  readonly searchCriteriaList = observable<ClientFileSearchCriteria>([]);

  @observable thumbnailDirectory: string = '';
  @observable importDirectory: string = ''; // for browser extension. Must be a (sub-folder of a) Location

  @observable readonly hotkeyMap: IHotkeyMap = observable(defaultHotkeyMap);

  constructor(rootStore: RootStore) {
    this.rootStore = rootStore;
    makeObservable(this);

    // Whatever changes what the Library shows (a click in the outliner, a search, the home button)
    // also brings the Library back in front of a workspace
    const { fileStore } = rootStore;
    reaction(
      () => [
        ...this.searchCriteriaList,
        this.searchMatchAny,
        fileStore.showsQueryContent,
        fileStore.showsUntaggedContent,
        fileStore.showsMissingContent,
      ],
      () => this.openLibrary(),
    );
  }

  /////////////////// UI Actions ///////////////////
  @computed get isList(): boolean {
    return this.method === ViewMethod.List;
  }

  @computed get isGrid(): boolean {
    return this.method === ViewMethod.Grid;
  }

  @computed get isMasonryVertical(): boolean {
    return this.method === ViewMethod.MasonryVertical;
  }

  @computed get isMasonryHorizontal(): boolean {
    return this.method === ViewMethod.MasonryHorizontal;
  }

  @action.bound setThumbnailSize(size: ThumbnailSize): void {
    this.thumbnailSize = size;
  }

  /** Larger (positive) or smaller (negative) thumbnails, in steps of the size slider: Ctrl + mouse wheel */
  @action.bound growThumbnails(steps: number): void {
    const size = getThumbnailSize(this.thumbnailSize) + steps * THUMBNAIL_SIZE_STEP;
    this.thumbnailSize = clamp(size, MIN_THUMBNAIL_SIZE, MAX_THUMBNAIL_SIZE);
  }

  @action.bound setThumbnailShape(shape: ThumbnailShape): void {
    this.thumbnailShape = shape;
  }

  @action.bound setUpscaleModeSmooth(): void {
    this.setUpscaleMode('smooth');
  }

  @action.bound setUpscaleModePixelated(): void {
    this.setUpscaleMode('pixelated');
  }

  @action.bound setUpscaleMode(mode: UpscaleMode): void {
    this.upscaleMode = mode;
  }

  @action.bound setFirstItem(index: number = 0): void {
    if (isFinite(index) && index < this.rootStore.fileStore.fileList.length) {
      this.firstItem = index;
    }
  }

  @action setMethod(method: ViewMethod): void {
    this.method = method;
  }

  @action.bound setMethodList(): void {
    this.method = ViewMethod.List;
  }

  @action.bound setMethodGrid(): void {
    this.method = ViewMethod.Grid;
  }

  @action.bound setMethodMasonryVertical(): void {
    this.method = ViewMethod.MasonryVertical;
  }

  @action.bound setMethodMasonryHorizontal(): void {
    this.method = ViewMethod.MasonryHorizontal;
  }

  @action.bound enableSlideMode(): void {
    this.isSlideMode = true;
  }

  @action.bound disableSlideMode(): void {
    this.isSlideMode = false;
  }

  @action.bound toggleSlideMode(): void {
    this.isSlideMode = !this.isSlideMode;
  }

  /** This does not actually set the window to full-screen, just for bookkeeping! Use RendererMessenger instead */
  @action.bound setFullScreen(val: boolean): void {
    this.isFullScreen = val;
  }

  @action.bound enableThumbnailTagOverlay(): void {
    this.isThumbnailTagOverlayEnabled = true;
  }

  @action.bound disableThumbnailTagOverlay(): void {
    this.isThumbnailTagOverlayEnabled = false;
  }

  @action.bound toggleThumbnailTagOverlay(): void {
    this.isThumbnailTagOverlayEnabled = !this.isThumbnailTagOverlayEnabled;
  }

  @action.bound toggleThumbnailFilenameOverlay(): void {
    this.isThumbnailFilenameOverlayEnabled = !this.isThumbnailFilenameOverlayEnabled;
  }

  @action.bound toggleThumbnailResolutionOverlay(): void {
    this.isThumbnailResolutionOverlayEnabled = !this.isThumbnailResolutionOverlayEnabled;
  }

  @action.bound toggleStartupIntro(): void {
    this.isStartupIntroEnabled = !this.isStartupIntroEnabled;
  }

  @action.bound toggleLogoThemed(): void {
    this.isLogoThemed = !this.isLogoThemed;
  }

  /** For the start of the main window: the gallery stays unseen until `playStartup` */
  @action.bound holdStartup(): void {
    this.startupPhase = 'waiting';
  }

  /** Once the gallery is drawn and the window shown: the splash screen, when it is on, then the images fade in */
  @action.bound playStartup(): void {
    const phases = startupPhases({
      isSplashShown: this.isStartupIntroEnabled,
      isMotionReduced: window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    });
    for (const { phase, at } of phases) {
      const enter = action(() => (this.startupPhase = phase));
      at === 0 ? enter() : window.setTimeout(enter, at);
    }
  }

  @action.bound openOutliner(): void {
    this.setIsOutlinerOpen(true);
  }

  /** Opens the Sources panel down to a folder and selects it */
  @action.bound revealInSources(locationId: ID, path: string): void {
    this.setIsOutlinerOpen(true);
    this.sourcesRevealRequest = { locationId, path };
  }

  @action.bound toggleOutliner(): void {
    this.setIsOutlinerOpen(!this.isOutlinerOpen);
  }

  @action.bound openPreviewWindow(): void {
    // Don't open when no files have been selected
    if (this.fileSelection.size === 0) {
      return;
    }

    // If only one image was selected, open all images, but focus on the selected image. Otherwise, open selected images
    // TODO: FIXME: Disabled for now: makes it a lot less "snappy", takes a while for the message to come through
    // this.fileSelection.size === 1
    //   ? this.rootStore.fileStore.fileList
    //   : Array.from(this.fileSelection);

    RendererMessenger.sendPreviewFiles({
      ids: Array.from(this.fileSelection, (file) => file.id),
      activeImgId: this.getFirstSelectedFileId(),
      thumbnailDirectory: this.thumbnailDirectory,
      viewMethod: this.method,
    });

    this.isPreviewOpen = true;

    // remove focus from element so closing preview with spacebar does not trigger any ui elements
    if (document.activeElement && document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
  }

  @action.bound openExternal(warnIfTooManyFiles: boolean = true): void {
    // Don't open when no files have been selected
    if (this.fileSelection.size === 0) {
      return;
    }

    if (warnIfTooManyFiles && this.fileSelection.size > maxNumberOfExternalFilesBeforeWarning) {
      this.isManyExternalFilesOpen = true;
      return;
    }

    const absolutePaths = Array.from(this.fileSelection, (file) => file.absolutePath);
    absolutePaths.forEach((path) => shell.openExternal(`file://${path}`).catch(console.error));
  }

  @action.bound toggleInspector(): void {
    this.isInspectorOpen = !this.isInspectorOpen;
  }

  @action.bound openInspector(): void {
    this.isInspectorOpen = true;
  }

  @action.bound toggleSettings(): void {
    this.isSettingsOpen = !this.isSettingsOpen;
  }

  @action.bound closeSettings(): void {
    this.isSettingsOpen = false;
  }

  @action.bound toggleHelpCenter(): void {
    this.isHelpCenterOpen = !this.isHelpCenterOpen;
  }

  @action.bound closeHelpCenter(): void {
    this.isHelpCenterOpen = false;
  }

  @action.bound toggleAbout(): void {
    this.isAboutOpen = !this.isAboutOpen;
  }

  @action.bound openTagInspector(tag: ClientTag): void {
    this.inspectedTagId = tag.id;
  }

  @action.bound closeTagInspector(): void {
    this.inspectedTagId = undefined;
  }

  /** The tag being inspected, while it still exists */
  get inspectedTag(): ClientTag | undefined {
    return this.inspectedTagId !== undefined
      ? this.rootStore.tagStore.get(this.inspectedTagId)
      : undefined;
  }

  @action.bound closeAbout(): void {
    this.isAboutOpen = false;
  }

  /** Opens the folder creator, starting in `startDirectory` when given (else where it starts usually) */
  @action.bound openFolderCreator(startDirectory?: string): void {
    this.isFolderCreatorOpen = true;
    this.folderCreatorStart = startDirectory;
    this.lastCreatedFolder = undefined;
  }

  @action.bound closeFolderCreator(): void {
    this.isFolderCreatorOpen = false;
  }

  @action.bound openNewWorkspace(): void {
    this.isNewWorkspaceOpen = true;
  }

  @action.bound closeNewWorkspace(): void {
    this.isNewWorkspaceOpen = false;
  }

  /** The workspace whose tab is open; none means the Library */
  @computed get activeWorkspace(): ClientWorkspace | undefined {
    const id = this.activeWorkspaceId;
    return id === undefined
      ? undefined
      : this.rootStore.workspaceStore.workspaceList.find((workspace) => workspace.id === id);
  }

  @action.bound openWorkspace(workspace: ClientWorkspace): void {
    this.rootStore.workspaceStore.prepareImages(workspace);
    this.closedWorkspaceTabIds.remove(workspace.id);
    this.activeWorkspaceId = workspace.id;
    this.isLineageOpen = false;
  }

  @action.bound askToDeleteWorkspace(workspace: ClientWorkspace): void {
    this.workspaceToDelete = workspace;
  }

  @action.bound closeDeleteWorkspace(): void {
    this.workspaceToDelete = undefined;
  }

  /** The workspaces that have a tab, in the order of the Workspaces panel */
  @computed get workspaceTabs(): ClientWorkspace[] {
    const closed = new Set(this.closedWorkspaceTabIds.slice());
    return this.rootStore.workspaceStore.workspaceList.filter(
      (workspace) => !closed.has(workspace.id),
    );
  }

  /**
   * Takes the tab of a workspace away, as a browser closes a tab; the workspace itself stays. When it was
   * the open one, the tab after it opens, or else the one before, or else the Library.
   */
  @action.bound closeWorkspaceTab(workspace: ClientWorkspace): void {
    const tabs = this.workspaceTabs;
    const index = tabs.indexOf(workspace);
    if (index === -1) {
      return;
    }
    if (workspace === this.activeWorkspace) {
      const neighbour = tabs[index + 1] ?? tabs[index - 1];
      if (neighbour !== undefined) {
        this.openWorkspace(neighbour);
      } else {
        this.openLibrary();
      }
    }
    this.closedWorkspaceTabIds.push(workspace.id);
  }

  @action.bound openLibrary(): void {
    this.activeWorkspaceId = undefined;
    this.isLineageOpen = false;
  }

  @action.bound openLineage(focus?: {
    type: 'source' | 'gallery';
    id: string;
    inspect?: boolean;
  }): void {
    this.activeWorkspaceId = undefined;
    this.isLineageOpen = true;
    // Opened plainly, it opens on nothing: an earlier focus would be applied again
    this.lineageFocus = focus;
    const { lineageStore } = this.rootStore;
    if (!lineageStore.hasScanned && !lineageStore.isScanning) {
      void lineageStore.scan();
    }
  }

  @action.bound closeLineage(): void {
    this.isLineageOpen = false;
    this.isLineageSettingsOpen = false;
  }

  @action.bound openLineageSettings(): void {
    this.isLineageSettingsOpen = true;
  }

  @action.bound closeLineageSettings(): void {
    this.isLineageSettingsOpen = false;
  }

  @action.bound toggleLineage(): void {
    if (this.isLineageOpen) {
      this.closeLineage();
    } else {
      this.openLineage();
    }
  }

  /**
   * How the Library lays its images out right now, to lay them out the same on a workspace: the view
   * (rows, columns or grid), the size of the thumbnails, and as wide as the gallery is on screen.
   * Mirrors the masonry layout (wasm/masonry/src/layout.rs).
   */
  get galleryLayout(): WorkspaceLayout {
    const cell = getThumbnailSize(this.thumbnailSize);
    const width = Math.max(cell, this.galleryWidth - GALLERY_EDGES);
    const columns = Math.max(1, Math.floor(width / cell));
    const columnStep = Math.floor(width / columns);
    switch (this.method) {
      case ViewMethod.MasonryVertical:
        return { kind: 'columns', columns, columnWidth: columnStep - LAYOUT_GAP };
      case ViewMethod.Grid:
        // Square thumbnails are cut to the square; letterboxed ones are shown whole
        return {
          kind: 'grid',
          columns,
          cell: columnStep - LAYOUT_GAP,
          crop: this.thumbnailShape === 'square' ? '1:1' : undefined,
        };
      default:
        return { kind: 'rows', width, rowHeight: cell };
    }
  }

  /** Asks for the name of the group the selected layers of the open workspace become (`GroupLayersDialog`) */
  @action.bound openLayerGrouping(): void {
    if ((this.activeWorkspace?.selection.size ?? 0) >= 2) {
      this.isNamingLayerGroup = true;
    }
  }

  @action.bound closeLayerGrouping(): void {
    this.isNamingLayerGroup = false;
  }

  @action.bound toggleWorkspaceSlowScroll(): void {
    this.isWorkspaceSlowScroll = !this.isWorkspaceSlowScroll;
  }

  @action.bound toggleWorkspaceGrid(): void {
    this.isWorkspaceGridShown = !this.isWorkspaceGridShown;
  }

  /** The grid as lines or as dots, shown; or none */
  @action.bound setWorkspaceGrid(style: WorkspaceGridStyle | 'none'): void {
    this.isWorkspaceGridShown = style !== 'none';
    if (style !== 'none') {
      this.workspaceGridStyle = style;
    }
  }

  /** The grid as it is drawn now, or undefined when it is hidden */
  get workspaceGrid(): WorkspaceGridStyle | undefined {
    return this.isWorkspaceGridShown ? this.workspaceGridStyle : undefined;
  }

  @action.bound toggleWorkspaceLayers(): void {
    this.isWorkspaceLayersOpen = !this.isWorkspaceLayersOpen;
  }

  /**
   * Video mode on or off. Off, no workspace changes a shot or layout any more (every one, not only the
   * open one: a layout selected in another stayed selected and took over its changes); nothing of the
   * video is lost. (On, the workspace starts its video if it has none: `WorkspaceView` knows what is in
   * view.)
   */
  @action.bound toggleWorkspaceVideoMode(): void {
    this.isWorkspaceVideoMode = !this.isWorkspaceVideoMode;
    if (!this.isWorkspaceVideoMode) {
      this.rootStore.workspaceStore.workspaceList.forEach((w) => w.clearBlockSelection());
    }
  }

  @action.bound setVideoPanelHeight(height: number): void {
    this.videoPanelHeight = Math.round(Math.min(Math.max(height, 140), 640));
  }

  @action.bound setVideoPanelTab(tab: VideoPanelTab): void {
    this.videoPanelTab = tab;
  }

  /** Opens the layers panel with the words of a text ready to be changed */
  @action.bound editWorkspaceText(id: string): void {
    this.isWorkspaceLayersOpen = true;
    this.workspaceTextToEdit = id;
  }

  @action.bound clearWorkspaceTextToEdit(): void {
    this.workspaceTextToEdit = undefined;
  }

  @action.bound toggleSearchBar(): void {
    this.isSearchBarVisible = !this.isSearchBarVisible;
  }

  @action.bound openTagManager(): void {
    // Deleting and merging act on all selected tags: nothing is selected from in there
    this.clearTagSelection();
    this.isTagManagerOpen = true;
  }

  @action.bound closeTagManager(): void {
    // What was selected in there should not stay marked in the side panel
    this.clearTagSelection();
    this.isTagManagerOpen = false;
  }

  @computed get screensaverSettings(): ScreensaverSettings {
    return {
      isEnabled: this.isScreensaverEnabled,
      idleMinutes: this.screensaverIdleMinutes,
      secondsPerImage: this.screensaverSecondsPerImage,
      onlyWhenInFront: this.isScreensaverOnlyInFront,
    };
  }

  @action.bound toggleScreensaverOnlyInFront(): void {
    this.isScreensaverOnlyInFront = !this.isScreensaverOnlyInFront;
  }

  /** The tags picked for the screensaver that still exist */
  @computed get screensaverPickedTags(): ClientTag[] {
    const { tagStore } = this.rootStore;
    return this.screensaverTagIds
      .map((id) => tagStore.get(id))
      .filter((tag): tag is ClientTag => tag !== undefined);
  }

  /** The collections picked for the screensaver that still exist */
  @computed get screensaverPickedCollections(): ClientCollection[] {
    const { collectionList } = this.rootStore.collectionStore;
    return this.screensaverCollectionIds
      .map((id) => collectionList.find((collection) => collection.id === id))
      .filter((collection): collection is ClientCollection => collection !== undefined);
  }

  /**
   * The tags whose images the screensaver shows: the picked tags and those of the picked collections,
   * or the tag of the home gallery when nothing is picked
   */
  @computed get screensaverTags(): ClientTag[] {
    const { tagStore } = this.rootStore;
    const tags = new Set(this.screensaverPickedTags);
    for (const collection of this.screensaverPickedCollections) {
      collection.tags.forEach((tag) => tags.add(tag));
    }
    if (this.isScreensaverUsingHomeGallery && tagStore.homeTag !== undefined) {
      tags.add(tagStore.homeTag);
    }
    return Array.from(tags);
  }

  /** Whether the screensaver shows the home gallery because nothing else was picked */
  @computed get isScreensaverUsingHomeGallery(): boolean {
    return (
      this.screensaverPickedTags.length === 0 && this.screensaverPickedCollections.length === 0
    );
  }

  @action.bound addScreensaverCollection(collection: ClientCollection): void {
    if (!this.screensaverCollectionIds.includes(collection.id)) {
      this.screensaverCollectionIds.push(collection.id);
    }
  }

  @action.bound removeScreensaverCollection(collection: ClientCollection): void {
    this.screensaverCollectionIds.remove(collection.id);
  }

  @action.bound clearScreensaverSelection(): void {
    this.screensaverTagIds.clear();
    this.screensaverCollectionIds.clear();
  }

  @action.bound addScreensaverTag(tag: ClientTag): void {
    if (!this.screensaverTagIds.includes(tag.id)) {
      // Tags that were deleted since are dropped along the way
      const { tagStore } = this.rootStore;
      this.screensaverTagIds.replace([
        ...this.screensaverTagIds.filter((id) => tagStore.get(id) !== undefined),
        tag.id,
      ]);
    }
  }

  @action.bound removeScreensaverTag(tag: ClientTag): void {
    this.screensaverTagIds.remove(tag.id);
  }

  /**
   * Keeps the screensaver from starting for `ms` from now (and ends one that runs): while work is done
   * on the window that the user is not there to see. Not stored; it runs out by itself
   */
  @action.bound holdScreensaver(ms: number): void {
    this.screensaverHeldUntil = Date.now() + ms;
    if (this.isScreensaverActive) {
      this.stopScreensaver();
    }
  }

  @action.bound startScreensaver(): void {
    this.isScreensaverActive = true;
  }

  @action.bound stopScreensaver(): void {
    this.isScreensaverActive = false;
  }

  @action.bound toggleScreensaver(): void {
    this.isScreensaverEnabled = !this.isScreensaverEnabled;
  }

  @action.bound toggleScreensaverSingleImage(): void {
    this.isScreensaverSingleImage = !this.isScreensaverSingleImage;
  }

  @action.bound toggleScreensaverOnAllMonitors(): void {
    this.isScreensaverOnAllMonitors = !this.isScreensaverOnAllMonitors;
  }

  @action.bound setScreensaverIdleMinutes(minutes: number): void {
    this.screensaverIdleMinutes = clampIdleMinutes(minutes);
  }

  @action.bound setScreensaverSecondsPerImage(seconds: number): void {
    this.screensaverSecondsPerImage = clampSecondsPerImage(seconds);
  }

  /** Whether the images with the home tag, and nothing else, are being shown */
  @computed get isHomeGallery(): boolean {
    const { fileStore, tagStore } = this.rootStore;
    const [crit] = this.searchCriteriaList;
    return (
      fileStore.showsQueryContent &&
      this.searchCriteriaList.length === 1 &&
      crit instanceof ClientTagSearchCriteria &&
      crit.value !== undefined &&
      crit.value === tagStore.homeTag?.id
    );
  }

  /** Shows the images with the home tag, with the panels of the outliner collapsed */
  @action.bound async viewHomeGallery(): Promise<void> {
    try {
      const homeTag = await this.rootStore.tagStore.getOrCreateHomeTag();
      runInAction(() => {
        this.isLineageOpen = false;
        this.outlinerCollapseRequest += 1;
        this.replaceSearchCriteria(new ClientTagSearchCriteria('tags', homeTag.id));
      });
    } catch (e) {
      console.error('Could not open the home gallery', e);
    }
  }

  /**
   * For start-up: opens the home gallery as the home button does, from its top with the panels of the
   * outliner collapsed, instead of where the previous session was.
   * It does not load the images: the file store does that when it initializes.
   */
  @action.bound startInHomeGallery(homeTagId: ID): void {
    this.outlinerCollapseRequest += 1;
    this.searchCriteriaList.replace([new ClientTagSearchCriteria('tags', homeTagId)]);
  }

  @action.bound openToolbarFileRemover(): void {
    if (!this.rootStore.fileStore.showsMissingContent) {
      this.rootStore.fileStore.fetchMissingFiles();
    }
    this.isToolbarFileRemoverOpen = true;
  }

  @action.bound closeToolbarFileRemover(): void {
    this.isToolbarFileRemoverOpen = false;
  }

  @action.bound openMoveFilesToTrash(): void {
    if (SOURCE_FILES_READ_ONLY) {
      AppToaster.show({ message: READ_ONLY_MESSAGE, timeout: 6000 }, 'read-only');
      return;
    }
    this.isMoveFilesToTrashOpen = true;
  }

  @action.bound closeMoveFilesToTrash(): void {
    this.isMoveFilesToTrashOpen = false;
  }

  @action.bound closeManyExternalFiles(): void {
    this.isManyExternalFilesOpen = false;
  }

  @action.bound toggleToolbarTagPopover(): void {
    this.isToolbarTagPopoverOpen = !this.isToolbarTagPopoverOpen;
  }

  @action.bound openToolbarTagPopover(): void {
    if (this.fileSelection.size > 0) {
      this.isToolbarTagPopoverOpen = true;
    }
  }

  @action.bound closeToolbarTagPopover(): void {
    this.isToolbarTagPopoverOpen = false;
  }

  @action.bound openLocationRecovery(locationId: ID): void {
    this.isLocationRecoveryOpen = locationId;
  }

  @action.bound closeLocationRecovery(): void {
    this.isLocationRecoveryOpen = null;
  }

  @action.bound closePreviewWindow(): void {
    this.isPreviewOpen = false;
  }

  @action.bound setThumbnailDirectory(dir: string = ''): void {
    this.thumbnailDirectory = dir;
  }

  @action.bound setImportDirectory(dir: string): void {
    this.importDirectory = dir;
  }

  @action.bound setTheme(theme: 'light' | 'dark' = 'dark'): void {
    this.theme = theme;
    RendererMessenger.setTheme({ theme });
  }

  @action.bound toggleAdvancedSearch(): void {
    this.isAdvancedSearchOpen = !this.isAdvancedSearchOpen;
  }

  @action.bound closeAdvancedSearch(): void {
    this.isAdvancedSearchOpen = false;
  }

  @action.bound toggleSearchMatchAny(): void {
    this.searchMatchAny = !this.searchMatchAny;
  }

  /////////////////// Selection actions ///////////////////
  @action.bound selectFile(file: ClientFile, clear?: boolean): void {
    if (clear === true) {
      this.clearFileSelection();
    }
    this.fileSelection.add(file);
    this.setFirstItem(this.rootStore.fileStore.getIndex(file.id));
  }

  @action.bound deselectFile(file: ClientFile): void {
    this.fileSelection.delete(file);
  }

  @action.bound toggleFileSelection(file: ClientFile, clear?: boolean): void {
    if (this.fileSelection.has(file)) {
      this.fileSelection.delete(file);
    } else {
      if (clear) {
        this.fileSelection.clear();
      }
      this.fileSelection.add(file);
    }
  }

  @action.bound selectFileRange(start: number, end: number, additive?: boolean): void {
    if (!additive) {
      this.fileSelection.clear();
    }
    for (let i = start; i <= end; i++) {
      this.fileSelection.add(this.rootStore.fileStore.fileList[i]);
    }
  }

  @action.bound selectAllFiles(): void {
    this.fileSelection.replace(this.rootStore.fileStore.fileList);
  }

  @action.bound clearFileSelection(): void {
    this.fileSelection.clear();
  }

  @action.bound selectTag(tag: ClientTag, clear?: boolean): void {
    if (clear === true) {
      this.clearTagSelection();
    }
    this.tagSelection.add(tag);
  }

  @action.bound deselectTag(tag: ClientTag): void {
    this.tagSelection.delete(tag);
  }

  @action.bound toggleTagSelection(tag: ClientTag): void {
    if (this.tagSelection.has(tag)) {
      this.tagSelection.delete(tag);
    } else {
      this.tagSelection.add(tag);
    }
  }

  /** Selects a range of tags, where indices correspond to the flattened tag list. */
  @action.bound selectTagRange(start: number, end: number, additive?: boolean): void {
    const tagTreeList = this.rootStore.tagStore.tagList;
    if (!additive) {
      this.tagSelection.replace(tagTreeList.slice(start, end + 1));
      return;
    }
    for (let i = start; i <= end; i++) {
      this.tagSelection.add(tagTreeList[i]);
    }
  }

  @action.bound selectAllTags(): void {
    this.tagSelection.replace(this.rootStore.tagStore.tagList);
  }

  @action.bound clearTagSelection(): void {
    this.tagSelection.clear();
  }

  @action.bound async removeSelectedTags(): Promise<void> {
    const ctx = this.getTagContextItems();
    return this.rootStore.tagStore.deleteTags(ctx);
  }

  @action.bound colorSelectedTagsAndCollections(activeElementId: ID, color: string): void {
    const ctx = this.getTagContextItems(activeElementId);
    const colorCollection = (tag: ClientTag) => {
      tag.setColor(color);
      tag.subTags.forEach((tag) => tag.setColor(color));
    };
    ctx.forEach(colorCollection);
  }

  /**
   * Returns the tags and tag collections that are in the context of an action,
   * e.g. all selected items when choosing to delete an item that is selected,
   * or only a single item when moving a single tag that is not selected.
   * @returns The collections and tags in the context. Tags belonging to collections in the context are not included,
   * but can be easily found by getting the tags from each collection.
   */
  @action.bound getTagContextItems(activeItemId?: ID): ClientTag[] {
    const { tagStore } = this.rootStore;

    // If no id was given, the context is the tag selection. Else, it might be a single tag/collection
    let isContextTheSelection = activeItemId === undefined;

    const contextTags: ClientTag[] = [];

    // If an id is given, check whether it belongs to a tag or collection
    if (activeItemId) {
      const selectedTag = tagStore.get(activeItemId);
      if (selectedTag) {
        if (selectedTag.isSelected) {
          isContextTheSelection = true;
        } else {
          contextTags.push(selectedTag);
        }
      }
    }

    // If no id is given or when the selected tag or collection is selected, the context is the whole selection
    if (isContextTheSelection) {
      contextTags.push(...this.tagSelection);
    }

    return contextTags;
  }

  /**
   * @param targetId Where to move the selection to
   */
  @action.bound moveSelectedTagItems(id: ID, pos = 0): void {
    const { tagStore } = this.rootStore;

    const target = tagStore.get(id);
    if (!target) {
      throw new Error('Invalid target to move to');
    }

    // Find all tags + collections in the current context (all selected items)
    const ctx = this.getTagContextItems();

    // Move tags and collections
    ctx.forEach((tag) => target.insertSubTag(tag, pos));
  }

  /////////////////// Search Actions ///////////////////
  @action.bound clearSearchCriteriaList(): void {
    if (this.searchCriteriaList.length > 0) {
      this.searchCriteriaList.forEach((c) => c.dispose());
      this.searchCriteriaList.clear();
      this.viewAllContent();
    }
  }

  @action.bound addSearchCriteria(query: Exclude<ClientFileSearchCriteria, 'key'>): void {
    this.searchCriteriaList.push(query);
    this.viewQueryContent();
  }

  @action.bound addSearchCriterias(queries: Exclude<ClientFileSearchCriteria[], 'key'>): void {
    this.searchCriteriaList.push(...queries);
    this.viewQueryContent();
  }

  @action.bound toggleSearchCriterias(queries: Exclude<ClientFileSearchCriteria[], 'key'>): void {
    // TODO: can be improved
    const deepEqual = (a: any, b: any) => JSON.stringify(a) === JSON.stringify(b);

    // With control, add or remove the criteria based on whether they're already being searched with
    const existingMatchingCriterias = queries.map((crit) =>
      this.searchCriteriaList.find((other) =>
        deepEqual(other.serialize(this.rootStore), crit.serialize(this.rootStore)),
      ),
    );
    if (existingMatchingCriterias.every(notEmpty)) {
      // If they're already in there, remove them
      existingMatchingCriterias.forEach((query) => {
        this.searchCriteriaList.remove(query);
        query.dispose();
      });
      if (this.searchCriteriaList.length > 0) {
        this.viewQueryContent();
      } else {
        this.viewAllContent();
      }
    } else {
      // If they're not already in there, add them
      this.addSearchCriterias(queries);
    }
  }

  @action.bound removeSearchCriteria(query: ClientFileSearchCriteria): void {
    query.dispose();
    this.searchCriteriaList.remove(query);
    if (this.searchCriteriaList.length > 0) {
      this.viewQueryContent();
    } else {
      this.viewAllContent();
    }
  }

  @action.bound replaceSearchCriteria(query: Exclude<ClientFileSearchCriteria, 'key'>): void {
    this.replaceSearchCriterias([query]);
  }

  @action.bound replaceSearchCriterias(queries: Exclude<ClientFileSearchCriteria[], 'key'>): void {
    this.searchCriteriaList.forEach((c) => c.dispose());

    this.searchCriteriaList.replace(queries);

    if (this.searchCriteriaList.length > 0) {
      this.viewQueryContent();
    } else {
      this.viewAllContent();
    }
  }

  /** Shows the images that have any of the given tags, or one of their sub-tags */
  @action.bound viewAnyOfTags(tags: readonly ClientTag[]): void {
    // Before the search is replaced: that is what loads the images
    this.searchMatchAny = true;
    this.replaceSearchCriterias(tags.map((tag) => new ClientTagSearchCriteria('tags', tag.id)));
  }

  @action.bound removeSearchCriteriaByIndex(i: number): void {
    const removedCrits = this.searchCriteriaList.splice(i, 1);

    removedCrits.forEach((c) => c.dispose());

    if (this.searchCriteriaList.length > 0) {
      this.viewQueryContent();
    } else {
      this.viewAllContent();
    }
  }

  @action.bound addTagSelectionToCriteria(): void {
    const newCrits = Array.from(
      this.tagSelection,
      (tag) => new ClientTagSearchCriteria('tags', tag.id),
    );
    this.addSearchCriterias(newCrits);
    this.clearTagSelection();
  }

  @action.bound replaceCriteriaWithTagSelection(): void {
    this.replaceSearchCriterias(
      Array.from(this.tagSelection, (tag) => new ClientTagSearchCriteria('tags', tag.id)),
    );
    this.clearTagSelection();
  }

  @action.bound replaceCriteriaItem(
    oldCrit: ClientFileSearchCriteria,
    crit: ClientFileSearchCriteria,
  ): void {
    const index = this.searchCriteriaList.indexOf(oldCrit);
    if (index !== -1) {
      this.searchCriteriaList[index].dispose();
      this.searchCriteriaList[index] = crit;
      this.viewQueryContent();
    }
  }

  @action.bound remapHotkey(action: keyof IHotkeyMap, combo: string): void {
    this.hotkeyMap[action] = combo;
  }

  @action.bound processGlobalShortCuts(e: KeyboardEvent): void {
    if ((e.target as HTMLElement | null)?.matches('input')) {
      return;
    }
    const combo = getKeyCombo(e);
    const matches = (c: string): boolean => {
      return comboMatches(combo, parseKeyCombo(c));
    };
    const { hotkeyMap } = this;
    let isMatch = true;
    // UI
    if (matches(hotkeyMap.toggleOutliner)) {
      this.toggleOutliner();
    } else if (matches(hotkeyMap.toggleInspector)) {
      this.toggleInspector();
    } else if (matches(hotkeyMap.openTagEditor)) {
      // Windows
    } else if (matches(hotkeyMap.toggleSettings)) {
      this.toggleSettings();
    } else if (matches(hotkeyMap.toggleHelpCenter)) {
      this.toggleHelpCenter();
    } else if (this.activeWorkspace !== undefined) {
      // The rest act on the Library, which is hidden under the workspace: Space would open the preview
      // of what is selected there while it pans, Enter its viewer. The workspace has keys of its own
      isMatch = false;
    } else if (matches(hotkeyMap.openPreviewWindow)) {
      this.openPreviewWindow();
      e.preventDefault(); // prevent scrolling with space when opening the preview window
    } else if (matches(hotkeyMap.openExternal)) {
      this.openExternal();
      // Search
    } else if (matches(hotkeyMap.search)) {
      (document.querySelector('.searchbar input') as HTMLElement).focus();
    } else if (matches(hotkeyMap.advancedSearch)) {
      this.toggleAdvancedSearch();
      // View
    } else if (matches(hotkeyMap.viewList)) {
      this.setMethodList();
    } else if (matches(hotkeyMap.viewGrid)) {
      this.setMethodGrid();
    } else if (matches(hotkeyMap.viewMasonryVertical)) {
      this.setMethodMasonryVertical();
    } else if (matches(hotkeyMap.viewMasonryHorizontal)) {
      this.setMethodMasonryHorizontal();
    } else if (matches(hotkeyMap.viewSlide)) {
      this.toggleSlideMode();
    } else if (matches(hotkeyMap.shuffle)) {
      this.rootStore.fileStore.shuffle();
    } else if (matches(hotkeyMap.switchCollageImages)) {
      this.rootStore.fileStore.swapSelectedFilesInCollage();
    } else {
      isMatch = false;
    }

    if (isMatch) {
      e.preventDefault();
    }
  }

  @action.bound moveOutlinerSplitter(x: number, width: number): void {
    if (this.isOutlinerOpen) {
      const w = clamp(x, UiStore.MIN_OUTLINER_WIDTH, width * 0.75);
      this.outlinerWidth = w;

      // Automatically collapse if less than 3/4 of min-width?
      if (x < UiStore.MIN_OUTLINER_WIDTH * 0.75) {
        this.isOutlinerOpen = false;
      }
    } else if (x >= UiStore.MIN_OUTLINER_WIDTH) {
      this.isOutlinerOpen = true;
    }
  }

  @action.bound moveInspectorSplitter(x: number, width: number): void {
    // The inspector is on the right side, so we need to calculate the offset.
    const offsetX = width - x;
    if (this.isInspectorOpen) {
      const w = clamp(offsetX, UiStore.MIN_INSPECTOR_WIDTH, width * 0.75);
      this.inspectorWidth = w;

      if (offsetX < UiStore.MIN_INSPECTOR_WIDTH * 0.75) {
        this.isInspectorOpen = false;
      }
    } else if (offsetX >= UiStore.MIN_INSPECTOR_WIDTH) {
      this.isInspectorOpen = true;
    }
  }

  // Storing preferences
  @action recoverPersistentPreferences(): void {
    const prefsString = localStorage.getItem(PREFERENCES_STORAGE_KEY);
    if (prefsString) {
      try {
        const prefs = JSON.parse(prefsString);
        // Anything else is handed to the main process, which throws on it
        if (prefs.theme === 'light' || prefs.theme === 'dark') {
          this.setTheme(prefs.theme);
        }
        this.setIsOutlinerOpen(prefs.isOutlinerOpen);
        this.isInspectorOpen = Boolean(prefs.isInspectorOpen);
        if (prefs.thumbnailDirectory) {
          this.setThumbnailDirectory(prefs.thumbnailDirectory);
        }
        if (prefs.importDirectory) {
          this.setImportDirectory(prefs.importDirectory);
        }
        this.setMethod(Number(prefs.method));
        if (prefs.thumbnailSize) {
          this.setThumbnailSize(prefs.thumbnailSize);
        }
        if (prefs.thumbnailShape) {
          this.setThumbnailShape(prefs.thumbnailShape);
        }
        if (prefs.upscaleMode) {
          this.setUpscaleMode(prefs.upscaleMode);
        }
        this.isThumbnailTagOverlayEnabled = Boolean(prefs.isThumbnailTagOverlayEnabled ?? true);
        this.isThumbnailFilenameOverlayEnabled = Boolean(prefs.isThumbnailFilenameOverlayEnabled ?? false); // eslint-disable-line prettier/prettier
        this.isThumbnailResolutionOverlayEnabled = Boolean(prefs.isThumbnailResolutionOverlayEnabled ?? false); // eslint-disable-line prettier/prettier
        this.outlinerWidth = Math.max(Number(prefs.outlinerWidth), UiStore.MIN_OUTLINER_WIDTH);
        this.inspectorWidth = Math.max(Number(prefs.inspectorWidth), UiStore.MIN_INSPECTOR_WIDTH);
        Object.entries<string>(prefs.hotkeyMap).forEach(
          ([k, v]) => k in defaultHotkeyMap && (this.hotkeyMap[k as keyof IHotkeyMap] = v),
        );

        this.isScreensaverEnabled = Boolean(
          prefs.isScreensaverEnabled ?? DEFAULT_SCREENSAVER_SETTINGS.isEnabled,
        );
        this.screensaverIdleMinutes = clampIdleMinutes(prefs.screensaverIdleMinutes);
        this.screensaverSecondsPerImage = clampSecondsPerImage(prefs.screensaverSecondsPerImage);
        this.isScreensaverOnAllMonitors = Boolean(prefs.isScreensaverOnAllMonitors ?? true);
        this.isScreensaverSingleImage = Boolean(prefs.isScreensaverSingleImage ?? false);
        this.isScreensaverOnlyInFront = Boolean(
          prefs.isScreensaverOnlyInFront ?? DEFAULT_SCREENSAVER_SETTINGS.onlyWhenInFront,
        );
        this.isSearchBarVisible = Boolean(prefs.isSearchBarVisible ?? true);
        this.isWorkspaceGridShown = Boolean(prefs.isWorkspaceGridShown ?? true);
        this.workspaceGridStyle = prefs.workspaceGridStyle === 'dots' ? 'dots' : 'lines';
        this.isWorkspaceLayersOpen = Boolean(prefs.isWorkspaceLayersOpen ?? true);
        if (typeof prefs.videoPanelHeight === 'number') {
          this.setVideoPanelHeight(prefs.videoPanelHeight);
        }
        if (Array.isArray(prefs.screensaverCollectionIds)) {
          this.screensaverCollectionIds.replace(
            prefs.screensaverCollectionIds.filter((id: unknown) => typeof id === 'string'),
          );
        }
        if (Array.isArray(prefs.closedWorkspaceTabIds)) {
          this.closedWorkspaceTabIds.replace(
            prefs.closedWorkspaceTabIds.filter((id: unknown) => typeof id === 'string'),
          );
        }
        if (Array.isArray(prefs.screensaverTagIds)) {
          this.screensaverTagIds.replace(
            prefs.screensaverTagIds.filter((id: unknown) => typeof id === 'string'),
          );
        }

        this.isStartupIntroEnabled = Boolean(prefs.isStartupIntroEnabled ?? true);
        this.isLogoThemed = Boolean(prefs.isLogoThemed ?? false);
        console.info('recovered', prefs);
      } catch (e) {
        console.error('Cannot parse persistent preferences', e);
      }
      // Set the native window theme based on the application theme
      RendererMessenger.setTheme({ theme: this.theme === 'dark' ? 'dark' : 'light' });
    }

    // Set default thumbnail directory in case none was specified
    if (this.thumbnailDirectory.length === 0) {
      RendererMessenger.getDefaultThumbnailDirectory().then((defaultThumbDir) => {
        this.setThumbnailDirectory(defaultThumbDir);
        fse.ensureDirSync(this.thumbnailDirectory);
      });
    }
  }

  getPersistentPreferences(): Partial<Record<keyof UiStore, unknown>> {
    const preferences: Record<PersistentPreferenceFields, unknown> = {
      theme: this.theme,
      isOutlinerOpen: this.isOutlinerOpen,
      isInspectorOpen: this.isInspectorOpen,
      thumbnailDirectory: this.thumbnailDirectory,
      importDirectory: this.importDirectory,
      method: this.method,
      thumbnailSize: this.thumbnailSize,
      thumbnailShape: this.thumbnailShape,
      upscaleMode: this.upscaleMode,
      hotkeyMap: { ...this.hotkeyMap },
      isThumbnailFilenameOverlayEnabled: this.isThumbnailFilenameOverlayEnabled,
      isThumbnailTagOverlayEnabled: this.isThumbnailTagOverlayEnabled,
      isThumbnailResolutionOverlayEnabled: this.isThumbnailResolutionOverlayEnabled,
      outlinerWidth: this.outlinerWidth,
      inspectorWidth: this.inspectorWidth,
      isStartupIntroEnabled: this.isStartupIntroEnabled,
      isLogoThemed: this.isLogoThemed,
      isScreensaverEnabled: this.isScreensaverEnabled,
      screensaverIdleMinutes: this.screensaverIdleMinutes,
      screensaverSecondsPerImage: this.screensaverSecondsPerImage,
      isScreensaverOnAllMonitors: this.isScreensaverOnAllMonitors,
      isScreensaverSingleImage: this.isScreensaverSingleImage,
      isScreensaverOnlyInFront: this.isScreensaverOnlyInFront,
      screensaverTagIds: this.screensaverTagIds.slice(),
      screensaverCollectionIds: this.screensaverCollectionIds.slice(),
      closedWorkspaceTabIds: this.closedWorkspaceTabIds.slice(),
      isSearchBarVisible: this.isSearchBarVisible,
      isWorkspaceGridShown: this.isWorkspaceGridShown,
      workspaceGridStyle: this.workspaceGridStyle,
      isWorkspaceLayersOpen: this.isWorkspaceLayersOpen,
      videoPanelHeight: this.videoPanelHeight,
    };
    return preferences;
  }

  clearPersistentPreferences(): void {
    localStorage.removeItem(PREFERENCES_STORAGE_KEY);
  }

  /////////////////// Helper methods ///////////////////
  @action.bound clearSelection(): void {
    this.tagSelection.clear();
    this.fileSelection.clear();
  }

  getFirstSelectedFileId(): ID | undefined {
    return this.firstSelectedFile?.id;
  }

  @computed get firstSelectedFile(): ClientFile | undefined {
    for (const file of this.fileSelection) {
      return file;
    }
    return undefined;
  }

  /** Return {@link UiStore.firstItem}: first item visible in viewport, and the current item in SlideMode */
  @computed get firstFileInView(): ClientFile | undefined {
    return this.firstItem < this.rootStore.fileStore.fileList.length
      ? this.rootStore.fileStore.fileList[this.firstItem]
      : undefined;
  }

  @action private viewAllContent(): void {
    this.rootStore.fileStore.fetchAllFiles();
  }

  @action private viewQueryContent(): void {
    this.rootStore.fileStore.fetchFilesByQuery();
  }

  @action private setIsOutlinerOpen(value: boolean = true) {
    this.isOutlinerOpen = value;
  }
}

export default UiStore;
