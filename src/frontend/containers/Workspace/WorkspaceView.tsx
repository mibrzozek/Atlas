import { reaction } from 'mobx';
import { observer } from 'mobx-react-lite';
import React, { useCallback, useEffect, useRef, useState } from 'react';

import { videoLength } from 'common/video';
import { isStartCamera, textInk, WorkspaceItem } from 'common/workspace';
import { useStore } from '../../contexts/StoreContext';
import { comboMatches, getKeyCombo, parseKeyCombo } from '../../hotkeyParser';
import { ClientWorkspace } from '../../entities/Workspace';
import CropOverlay, { CropTools } from './CropOverlay';
import { GroupLayersDialog } from './GroupLayersDialog';
import LayersPanel from './LayersPanel';
import { carriesLibraryBatch, dropEffectFor, readLibraryBatch } from './libraryDrop';
import VideoPanel from './VideoPanel';
import { VideoPlayer } from './VideoPlayer';
import VideoPreview from './VideoPreview';
import VideoShots from './VideoShots';
import WorkspaceObject from './WorkspaceObject';
import { WorkspaceImages } from './WorkspaceImages';
import { VisibleItems, WorkspaceSurface } from './WorkspaceSurface';

/** Which way each arrow key moves the shot being edited */
const SHOT_NUDGES: Record<string, [dx: number, dy: number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

/**
 * A workspace on screen, over the Library (which stays as it was underneath, scroll position and all), with
 * its layers panel next to it. The surface (`WorkspaceSurface`) moves the camera; this only puts what is
 * in view in the page.
 */
const WorkspaceView = observer(({ workspace }: { workspace: ClientWorkspace }) => {
  const { uiStore, workspaceStore } = useStore();
  const viewport = useRef<HTMLDivElement>(null);
  const world = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const backgroundWorld = useRef<HTMLDivElement>(null);
  const tileCanvas = useRef<HTMLCanvasElement>(null);
  const cropWorld = useRef<HTMLDivElement>(null);
  const selectionCanvas = useRef<HTMLCanvasElement>(null);
  const handle = useRef<HTMLDivElement>(null);
  const cropTools = useRef<HTMLDivElement>(null);
  const shots = useRef<HTMLDivElement>(null);
  const selectionBeacon = useRef<HTMLButtonElement>(null);
  const placeShots = useCallback(() => surface.current?.placeShots(), []);
  // The playhead and the preview of the video; not stored
  const [player] = useState(() => new VideoPlayer());
  const surface = useRef<WorkspaceSurface>();
  // How much of the workspace the video panel lies over (it does not take room from it), as tall as it
  // is now: what the camera glides to, and the preview, stay above that
  const videoCover =
    uiStore.isWorkspaceVideoMode && workspace.video !== undefined ? uiStore.videoPanelHeight : 0;
  useEffect(() => surface.current?.setVideoInset(videoCover), [videoCover]);
  const [visible, setVisible] = useState<VisibleItems>({ ids: new Set() });
  // Prepared by the store when the workspace was opened, and kept while switching tabs
  const images = workspaceStore.imagesOf(workspace)!;
  // Images are given their pixels for the zoom once the camera has stopped, not in every frame
  const [settledZoom, setSettledZoom] = useState(workspace.camera.zoom);
  // While a tag, collection, folder or images of the Library are held over it
  const [isDropTarget, setIsDropTarget] = useState(false);

  useEffect(() => {
    const created = new WorkspaceSurface(
      viewport.current!,
      {
        grid: canvas.current!,
        backgrounds: backgroundWorld.current!,
        tiles: tileCanvas.current!,
        world: world.current!,
        crop: cropWorld.current!,
        selection: selectionCanvas.current!,
        handle: handle.current!,
        cropTools: cropTools.current!,
        shots: shots.current!,
        selectionBeacon: selectionBeacon.current!,
      },
      workspace,
      images.tiles,
      {
        onVisibleChange: setVisible,
        onSettle: (camera) => {
          workspace.setCamera(camera);
          setSettledZoom(camera.zoom);
        },
        onEditText: uiStore.editWorkspaceText,
        onToggleSlowScroll: uiStore.toggleWorkspaceSlowScroll,
      },
    );
    surface.current = created;
    workspaceStore.surface = created;
    // What is on it, whenever that changes
    const stopFollowing = reaction(
      () => workspace.shownItems,
      (items) => created.setItems(items),
      { fireImmediately: true },
    );
    const stopFollowingSources = reaction(
      () => images.sources,
      (sources) => created.setSources(sources),
      { fireImmediately: true },
    );
    // A workspace that was never looked at opens with everything on it in view
    if (isStartCamera(workspace.camera)) {
      created.fitEverything();
    }
    return () => {
      stopFollowing();
      stopFollowingSources();
      created.dispose();
      if (workspaceStore.surface === created) {
        workspaceStore.surface = undefined;
      }
    };
  }, [workspace, workspaceStore, images, uiStore]);

  const grid = uiStore.workspaceGrid;
  useEffect(() => surface.current?.setGrid(grid), [grid]);
  const isSlowScroll = uiStore.isWorkspaceSlowScroll;
  useEffect(() => surface.current?.setSlowScroll(isSlowScroll), [isSlowScroll]);

  // Video mode: a workspace without a video gets one, its frame on what is in view
  const isVideoMode = uiStore.isWorkspaceVideoMode;
  useEffect(() => {
    if (!isVideoMode) {
      player.close();
      return;
    }
    const area = surface.current?.visibleArea;
    if (area !== undefined && workspace.video === undefined) {
      workspace.startVideo(area);
    }
  }, [isVideoMode, workspace, player]);
  // Then, in the room left by the panel (which is shown once there is a video, and is in the page by
  // now): the surface measures it at once, and keeps the frame where it is on the screen from then on
  const hasVideo = workspace.video !== undefined;
  useEffect(() => {
    surface.current?.resize();
    surface.current?.setVideoMode(isVideoMode && hasVideo);
  }, [isVideoMode, hasVideo]);
  // The ` key: what the camera sees at the playhead over the whole window, and back. While it is shown
  // Space plays and pauses and Escape goes back, wherever the focus is (not while typing)
  useEffect(() => {
    if (!isVideoMode) {
      return;
    }
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.matches('input, textarea, select, [contenteditable="true"]')) {
        return;
      }
      if (event.code === 'Backquote' && !event.ctrlKey && !event.altKey && !event.metaKey) {
        event.preventDefault();
        player.toggleFullscreen();
      } else if (
        (event.key === 'Enter' || event.key === 'Escape') &&
        workspace.isEditingShot &&
        // Only while the shots are what is on screen: the preview, a crop, a dialog or a focused
        // button have the key to themselves
        !player.isShowing &&
        workspace.cropping === undefined &&
        target?.closest('dialog[open], button') == null
      ) {
        // The shot being edited stays where it is, wherever the focus is (the button that freed it is
        // gone from the page)
        event.preventDefault();
        workspace.lockShot();
      } else if (
        event.key in SHOT_NUDGES &&
        workspace.isEditingShot &&
        !player.isShowing &&
        workspace.cropping === undefined &&
        target?.closest('dialog[open]') == null
      ) {
        // The shot being edited moved by a pixel, or ten with Shift; also with the focus on the button
        // that freed it, which has no use for the arrows
        event.preventDefault();
        const [dx, dy] = SHOT_NUDGES[event.key];
        const step = event.shiftKey ? 10 : 1;
        workspace.nudgeShot(dx * step, dy * step, event.repeat);
      } else if (player.isFullscreen && event.key === 'Escape') {
        event.preventDefault();
        player.close();
      } else if (player.isFullscreen && event.key === ' ' && workspace.video !== undefined) {
        event.preventDefault();
        if (event.repeat) {
          // Held down: once
        } else if (player.isPlaying) {
          player.pause();
        } else {
          player.play(videoLength(workspace.video));
        }
      } else {
        return;
      }
      event.stopPropagation();
    };
    // A focused button takes Space on its way up, and would toggle the playing straight back
    const onKeyUp = (event: KeyboardEvent) => {
      if (player.isFullscreen && event.key === ' ') {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('keyup', onKeyUp, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('keyup', onKeyUp, true);
    };
  }, [isVideoMode, player, workspace]);

  // The keys are in Settings, Shortcuts; Backspace, Escape and copying always do what they do
  const handleKeyDown = (event: React.KeyboardEvent) => {
    const combo = getKeyCombo(event.nativeEvent);
    const { hotkeyMap } = uiStore;
    const matches = (keys: string) => comboMatches(combo, parseKeyCombo(keys));
    // Escape leaves the preview of the video, back to editing
    if (event.key === 'Escape' && player.isShowing) {
      player.close();
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (workspace.cropping !== undefined) {
      // While cropping, keys only end it: anything else would act on what is under it
      if (event.key === 'Enter' || matches(hotkeyMap.workspaceCrop)) {
        workspace.applyCrop();
      } else if (event.key === 'Escape' || matches(hotkeyMap.undo)) {
        workspace.cancelCrop();
      }
      if (event.key !== ' ') {
        event.preventDefault();
        event.stopPropagation();
      }
      return;
    }
    if (matches(hotkeyMap.deleteSelection) || event.key === 'Backspace') {
      workspace.removeSelected();
    } else if (matches(hotkeyMap.redo)) {
      workspace.redo();
    } else if (matches(hotkeyMap.undo)) {
      workspace.undo();
    } else if (matches(hotkeyMap.selectAll)) {
      workspace.selectAll();
    } else if (event.key === 'Escape') {
      workspace.clearSelection();
    } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'c') {
      workspaceStore.copy(workspace);
    } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'v') {
      if (surface.current !== undefined) {
        workspaceStore.paste(workspace, surface.current.middle);
      }
    } else if (matches(hotkeyMap.workspaceLock)) {
      workspace.toggleLock();
    } else if (matches(hotkeyMap.workspaceGrid)) {
      uiStore.toggleWorkspaceGrid();
    } else if (matches(hotkeyMap.workspaceFitAll)) {
      surface.current?.fitEverything();
    } else if (matches(hotkeyMap.workspaceActualSize)) {
      // Before the menu's Ctrl+0, which would set the zoom of the whole window
      surface.current?.zoomToActualSize();
    } else if (matches(hotkeyMap.workspaceUngroup)) {
      workspace.ungroupSelection();
    } else if (matches(hotkeyMap.workspaceGroup)) {
      uiStore.openLayerGrouping();
    } else if (matches(hotkeyMap.workspaceCrop)) {
      surface.current?.startCrop();
    } else if (matches(hotkeyMap.workspaceSwap)) {
      workspace.swapSelection();
    } else if (matches(hotkeyMap.shuffle)) {
      // As it was arranged last, in another order (the gallery's Shuffle key)
      workspace.shuffleSelection();
    } else if (matches(hotkeyMap.workspaceAddText)) {
      const id = surface.current?.addText();
      if (id !== undefined) {
        uiStore.editWorkspaceText(id);
      }
    } else {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
  };

  const { selection, isLocked, cropping } = workspace;
  const shown: WorkspaceItem[] = [];
  const backgrounds: WorkspaceItem[] = [];
  for (const item of workspace.shownItems) {
    if (visible.ids.has(item.id)) {
      (item.kind === 'background' ? backgrounds : shown).push(item);
    }
  }
  // Back to front by their order in the page, not by z-index: a z-index makes every image a layer of its
  // own, which the browser has to sort out again in every frame of a zoom
  shown.sort((a, b) => a.z - b.z);
  backgrounds.sort((a, b) => a.z - b.z);
  const objectOf = (item: WorkspaceItem) => (
    <WorkspaceObject
      key={item.id}
      item={item}
      source={item.kind === 'image' ? images.sources.get(item.fileId) : undefined}
      zoom={settledZoom}
      isSelected={selection.has(item.id)}
      // While it is cropped, the crop shows it, in front of everything
      isCropped={cropping?.id === item.id}
      // A sheet under a text in view is in view too
      ink={item.kind === 'text' ? textInk(item, backgrounds) : undefined}
    />
  );

  return (
    <div className="workspace-area">
      <div className="workspace-row">
        <div
          ref={viewport}
          className="workspace"
          tabIndex={-1}
          aria-label={workspace.name}
          data-locked={isLocked}
          data-drop-target={isDropTarget}
          data-cropping={cropping !== undefined}
          onKeyDown={handleKeyDown}
          onDragOver={(event) => {
            if (!isLocked && carriesLibraryBatch(event.dataTransfer)) {
              event.preventDefault();
              event.dataTransfer.dropEffect = dropEffectFor(event.dataTransfer);
              setIsDropTarget(true);
            }
          }}
          onDragLeave={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
              setIsDropTarget(false);
            }
          }}
          onDrop={(event) => {
            setIsDropTarget(false);
            const batch = readLibraryBatch(event.dataTransfer, workspaceStore.rootStore);
            if (batch !== undefined && surface.current !== undefined) {
              event.preventDefault();
              // Its top left where it was let go
              workspaceStore.addBatch(workspace, batch, surface.current.worldAt(event));
              viewport.current?.focus();
            }
          }}
        >
          {/* From the bottom: the grid, the backgrounds, the tiles of small images, everything else */}
          <canvas ref={canvas} className="workspace-backdrop" />
          <div ref={backgroundWorld} className="workspace-world">
            <div className="workspace-origin">{backgrounds.map(objectOf)}</div>
          </div>
          <canvas ref={tileCanvas} className="workspace-backdrop" />
          <div ref={world} className="workspace-world">
            <div className="workspace-origin">{shown.map(objectOf)}</div>
          </div>
          {/* Over all of it, which is blurred while an image is cropped */}
          <div ref={cropWorld} className="workspace-world workspace-crop-world">
            <div className="workspace-origin">
              {cropping !== undefined && (
                <CropOverlay
                  workspace={workspace}
                  source={(() => {
                    const croppedItem = workspace.items.find((i) => i.id === cropping.id);
                    return croppedItem?.kind === 'image'
                      ? images.sources.get(croppedItem.fileId)
                      : undefined;
                  })()}
                  zoom={settledZoom}
                />
              )}
            </div>
          </div>
          {/* Around what is selected, and the handle that sizes it: drawn and placed by the surface */}
          <canvas ref={selectionCanvas} className="workspace-selection" />
          <div
            ref={handle}
            className="workspace-resize"
            aria-label="Drag to make what is selected larger or smaller (or Alt and the wheel)"
            hidden
          />
          {/* The shots of the video's camera, over their frames: where the surface puts them */}
          <div ref={shots} className="workspace-video-shots">
            {isVideoMode && !player.isShowing && cropping === undefined && (
              <VideoShots workspace={workspace} place={placeShots} />
            )}
          </div>
          {/* The tools of cropping, in pixels of the screen: placed by the surface */}
          <div ref={cropTools} className="workspace-crop-tools-layer">
            {cropping !== undefined && <CropTools workspace={workspace} />}
          </div>
          {/* Screen-space beacon for selected layers that are tiny or off-screen: click to glide to them */}
          <button
            ref={selectionBeacon}
            type="button"
            className="workspace-selection-beacon"
            data-surface-overlay
            hidden
            aria-label="Go to selected layer"
            data-tooltip="Selected layer — click to zoom to it"
            onClick={() => {
              const firstSelected: string | undefined = workspace.selection.values().next().value;
              if (firstSelected !== undefined) {
                surface.current?.lookAt(firstSelected);
              }
            }}
          >
            <span className="workspace-beacon-ping" aria-hidden="true" />
            <span className="workspace-beacon-ring" aria-hidden="true" />
            <span className="workspace-beacon-arrow" aria-hidden="true" />
          </button>
          <PreparingOverlay images={images} />
          {isVideoMode && player.isShowing && workspace.video !== undefined && (
            <VideoPreview
              workspace={workspace}
              player={player}
              sources={images.sources}
              bottom={videoCover}
            />
          )}
          <div
            className="workspace-slow-scroll"
            data-active={isSlowScroll}
            aria-hidden={!isSlowScroll}
          >
            Slow scrolling <span>Ctrl + wheel click to turn off</span>
          </div>
        </div>
        {uiStore.isWorkspaceLayersOpen && <LayersPanel workspace={workspace} images={images} />}
      </div>
      {isVideoMode && <VideoPanel workspace={workspace} player={player} />}
      {uiStore.isNamingLayerGroup && <GroupLayersDialog workspace={workspace} />}
    </div>
  );
});

/**
 * While the images of a large workspace are still being prepared: how far it got, in the middle of the
 * surface. It fades in only after a moment, so that a small workspace that is ready at once never shows it.
 */
const PreparingOverlay = observer(({ images }: { images: WorkspaceImages }) => {
  const { progress } = images;
  return (
    <div className="workspace-preparing" data-active={progress !== undefined} aria-live="polite">
      {progress !== undefined && (
        <>
          <div className="workspace-spinner" />
          <span>
            Preparing {progress.done.toLocaleString()} of {progress.total.toLocaleString()} images
          </span>
        </>
      )}
    </div>
  );
});

export default WorkspaceView;
