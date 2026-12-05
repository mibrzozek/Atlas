import { observer } from 'mobx-react-lite';
import React, { useEffect, useRef } from 'react';

import {
  BACKDROP_NUMBERS,
  BACKDROP_PALETTES,
  BackdropKind,
  backdropNumber,
  BackdropNumber,
  BackdropPalette,
  resolvedBackdropColors,
  VideoBackdrop,
} from 'common/video-backdrop';
import { Button, IconSet } from 'widgets';
import { ClientWorkspace } from '../../entities/Workspace';
import { VideoPlayer } from './VideoPlayer';
import { Choices } from './VideoSettings';

const STYLES: readonly { value: 'none' | BackdropKind; name: string; detail: string }[] = [
  { value: 'none', name: 'Solid', detail: 'One colour' },
  { value: 'aurora', name: 'Aurora', detail: 'Ribbons of light' },
  { value: 'topo', name: 'Topo', detail: 'Glowing contour lines' },
  { value: 'mesh', name: 'Mesh', detail: 'Soft blobs of colour' },
  { value: 'eclipse', name: 'Eclipse', detail: 'Prismatic halo and corona' },
];

const PALETTE_NAMES: Record<BackdropPalette, string> = {
  wrapped: 'Wrapped',
  emerald: 'Emerald',
  coral: 'Coral',
  lavender: 'Lavender',
  holo: 'Holo Foil',
};

/** The palette each style begins with */
const FIRST_PALETTE: Record<BackdropKind, BackdropPalette> = {
  aurora: 'wrapped',
  topo: 'emerald',
  mesh: 'coral',
  eclipse: 'wrapped',
};

const COUNT_NAMES: Record<BackdropKind, string> = {
  aurora: 'Ribbons',
  topo: 'Lines',
  mesh: 'Blobs',
  eclipse: 'Flares',
};

const SPREAD_NAMES: Record<BackdropKind, { name: string; hint: string }> = {
  aurora: { name: 'Prism', hint: 'How far the colours spread across a ribbon' },
  topo: { name: 'Wave', hint: 'How much the lines wave' },
  mesh: { name: 'Orbit', hint: 'How far the blobs move from the middle' },
  eclipse: { name: 'Prism', hint: 'Chromatic ring separation' },
};

const percent = (value: number) => `${Math.round(value * 100)}%`;

/**
 * The Backdrop tab of the video: what is behind everything, shown in the preview as it is changed. Every
 * change made before the controls are left (or pressed again) is one change to undo
 */
export const BackdropSettings = observer(
  ({ workspace, player }: { workspace: ClientWorkspace; player: VideoPlayer }) => {
    const video = workspace.video!;
    const { backdrop } = video;
    const hasBackdrop = backdrop !== undefined;
    useEffect(() => {
      if (hasBackdrop) {
        player.setHideForeground(true);
        player.setAnimateBackdrop(true);
      }
      return () => player.endBackdropPreview();
    }, [player, hasBackdrop]);

    const isRemembered = useRef(false);
    const startAgain = () => (isRemembered.current = false);
    const change = (options: Parameters<typeof workspace.setVideoOptions>[0]) => {
      if (!isRemembered.current) {
        workspace.rememberVideo();
        isRemembered.current = true;
      }
      workspace.setVideoOptions(options);
    };
    /** A change that is a step of its own, however often its button is pressed */
    const choose = (next: VideoBackdrop | undefined) => {
      startAgain();
      change({ backdrop: next });
      startAgain();
    };
    const chooseStyle = (style: 'none' | BackdropKind) =>
      choose(
        style === 'none'
          ? undefined
          : {
              ...backdrop,
              kind: style,
              palette: backdrop?.palette ?? FIRST_PALETTE[style],
              // As many as the style usually has
              count: undefined,
            },
      );
    const styleChoice = (
      <Choices
        label="Style"
        options={STYLES}
        value={backdrop?.kind ?? 'none'}
        onChange={chooseStyle}
      />
    );

    if (backdrop === undefined) {
      return (
        <div className="workspace-video-settings" onPointerDown={startAgain} onFocus={startAgain}>
          <div className="workspace-video-row">
            {styleChoice}
            <label>
              <span>Colour</span>
              <input
                type="color"
                value={video.background}
                onChange={(event) => change({ background: event.target.value })}
              />
            </label>
          </div>
        </div>
      );
    }

    const { baseColor, colors } = resolvedBackdropColors(backdrop);
    const update = (changes: Partial<VideoBackdrop>) =>
      change({ backdrop: { ...backdrop, ...changes } });
    const slider = (
      name: BackdropNumber,
      label: string,
      hint: string,
      step: number,
      shown: (value: number) => string,
    ) => {
      const value = backdropNumber(backdrop, name);
      const { min, max } = BACKDROP_NUMBERS[name];
      return (
        <label data-tooltip={hint}>
          <span>{label}</span>
          <input
            type="range"
            min={min}
            max={max}
            step={step}
            value={value}
            onChange={(event) => update({ [name]: Number(event.target.value) })}
          />
          <output>{shown(value)}</output>
        </label>
      );
    };
    const spread = SPREAD_NAMES[backdrop.kind];
    const countName = COUNT_NAMES[backdrop.kind];
    return (
      <div className="workspace-video-settings" onPointerDown={startAgain} onFocus={startAgain}>
        <div className="workspace-video-row">
          {styleChoice}
          <label>
            <span>Palette</span>
            <select
              value={backdrop.palette ?? 'wrapped'}
              onChange={(event) =>
                choose({
                  ...backdrop,
                  palette: event.target.value as BackdropPalette,
                  baseColor: undefined,
                  colors: undefined,
                })
              }
            >
              {BACKDROP_PALETTES.map((palette) => (
                <option key={palette} value={palette}>
                  {PALETTE_NAMES[palette]}
                </option>
              ))}
            </select>
          </label>
          <label data-tooltip="What is behind the light">
            <span>Base</span>
            <input
              type="color"
              value={baseColor}
              onChange={(event) => update({ baseColor: event.target.value })}
            />
          </label>
          <div className="workspace-video-field" role="group" aria-label="Colours">
            <span>Colours</span>
            <div className="workspace-backdrop-swatches">
              {colors.map((color, i) => (
                <input
                  key={i}
                  type="color"
                  aria-label={`Colour ${i + 1}`}
                  value={color}
                  onChange={(event) =>
                    update({ colors: colors.map((c, j) => (j === i ? event.target.value : c)) })
                  }
                />
              ))}
            </div>
          </div>
          <div className="workspace-video-actions">
            <Button
              icon={IconSet.SHUFFLE}
              text="Randomize"
              tooltip="Another variation of it"
              onClick={() =>
                choose({ ...backdrop, seed: Math.floor(Math.random() * BACKDROP_NUMBERS.seed.max) })
              }
            />
            <Button
              icon={IconSet.RELOAD}
              text="Reset"
              tooltip="The colours and sliders as they were at first"
              onClick={() => choose({ kind: backdrop.kind, palette: backdrop.palette })}
            />
          </div>
        </div>
        <div className="workspace-backdrop-shape">
          <div className="workspace-backdrop-sliders">
            {slider('intensity', 'Intensity', 'How bright it is', 0.05, percent)}
            {slider('speed', 'Speed', 'How fast it moves', 0.1, (v) => `${v.toFixed(1)}×`)}
            {slider('blur', 'Softness', 'How soft its edges are', 0.05, percent)}
            {slider('count', countName, `How many ${countName.toLowerCase()}`, 1, String)}
            {slider('scale', 'Scale', 'How large it is', 0.05, (v) => `${v.toFixed(2)}×`)}
            {slider('spread', spread.name, spread.hint, 0.05, percent)}
            {slider('angle', 'Angle', 'How far it is turned', 5, (v) => `${v}°`)}
            {slider('grain', 'Grain', 'Film grain over it', 0.05, percent)}
          </div>
          <div className="workspace-backdrop-preview">
            <label
              className="workspace-video-snap"
              data-tooltip="Only the backdrop in the preview, as bright as it gets"
            >
              <input
                type="checkbox"
                checked={player.hideForeground}
                onChange={(event) => player.setHideForeground(event.target.checked)}
              />
              Hide foreground
            </label>
            <label
              className="workspace-video-snap"
              data-tooltip="The backdrop moves in the preview while the video is paused"
            >
              <input
                type="checkbox"
                checked={player.animateBackdrop}
                onChange={(event) => player.setAnimateBackdrop(event.target.checked)}
              />
              Run animation
            </label>
          </div>
        </div>
      </div>
    );
  },
);
