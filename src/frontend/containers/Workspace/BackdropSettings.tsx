import { observer } from 'mobx-react-lite';
import React from 'react';

import {
  BACKDROP_PALETTE_DEFAULTS,
  BACKDROP_PALETTES,
  BackdropKind,
  BackdropPalette,
  resolvedBackdropColors,
  VideoBackdrop,
} from 'common/video';
import { Button, IconSet } from 'widgets';
import { ClientWorkspace } from '../../entities/Workspace';
import { VideoPlayer } from './VideoPlayer';

const STYLE_OPTIONS: ReadonlyArray<{ value: 'none' | BackdropKind; name: string }> = [
  { value: 'none', name: 'Solid' },
  { value: 'aurora', name: 'Aurora' },
  { value: 'topo', name: 'Topo' },
  { value: 'mesh', name: 'Mesh' },
];

const PALETTE_LABELS: Record<BackdropPalette, string> = {
  wrapped: 'Wrapped',
  emerald: 'Emerald',
  coral: 'Coral',
  lavender: 'Lavender',
  holo: 'Holo Foil',
};

const COUNT_LABEL: Record<BackdropKind, string> = {
  aurora: 'Ribbons',
  topo: 'Lines',
  mesh: 'Blobs',
};

const SPREAD_LABEL: Record<BackdropKind, string> = {
  aurora: 'Prism',
  topo: 'Wave',
  mesh: 'Orbit',
};

const DEFAULT_COUNT: Record<BackdropKind, number> = {
  aurora: 6,
  topo: 9,
  mesh: 5,
};

/**
 * The Backdrop tab of the Video panel (between Selected and Export): compact color and procedural
 * shaping controls that live-update the full-stage VideoPreview at the current playhead while
 * keeping the timeline directly accessible underneath.
 */
export const BackdropSettings = observer(
  ({ workspace, player }: { workspace: ClientWorkspace; player: VideoPlayer }) => {
    const video = workspace.video!;
    const backdrop = video.backdrop;

    const update = (patch: Partial<VideoBackdrop>) => {
      const base: VideoBackdrop = backdrop ?? { kind: 'aurora', palette: 'wrapped' };
      workspace.setVideoOptions({ backdrop: { ...base, ...patch } });
    };

    const setKind = (next: 'none' | BackdropKind) => {
      if (next === 'none') {
        workspace.setVideoOptions({ backdrop: undefined });
        return;
      }
      const current = backdrop;
      const defaultPalette: BackdropPalette =
        next === 'topo' ? 'emerald' : next === 'mesh' ? 'coral' : 'wrapped';
      workspace.setVideoOptions({
        backdrop: {
          ...(current ?? {}),
          kind: next,
          palette: current?.palette ?? defaultPalette,
          count: DEFAULT_COUNT[next],
        },
      });
    };

    const setPalette = (palette: BackdropPalette) => {
      const base: VideoBackdrop = backdrop ?? { kind: 'aurora' };
      workspace.setVideoOptions({
        backdrop: {
          ...base,
          palette,
          baseColor: undefined,
          colors: undefined,
        },
      });
    };

    const toSixDigitHex = (color: string, fallback = '#0a0814'): string => {
      const c = color.trim();
      if (/^#[0-9a-fA-F]{6}$/.test(c)) {
        return c;
      }
      if (/^#[0-9a-fA-F]{3}$/.test(c)) {
        return `#${c[1]}${c[1]}${c[2]}${c[2]}${c[3]}${c[3]}`;
      }
      return fallback;
    };

    const resolved = backdrop !== undefined ? resolvedBackdropColors(backdrop) : undefined;
    const activeColors = (resolved?.colors ?? [...BACKDROP_PALETTE_DEFAULTS.wrapped.colors]).map(
      (c) => toSixDigitHex(c, '#e85d75'),
    );
    const activeBase = toSixDigitHex(resolved?.baseColor ?? video.background);

    const setColorAt = (index: number, value: string) => {
      const nextColors = [...activeColors];
      nextColors[index] = value;
      update({ colors: nextColors });
    };

    const randomize = () => {
      update({ seed: Math.floor(Math.random() * 999) });
    };

    const reset = () => {
      if (backdrop === undefined) {
        return;
      }
      workspace.setVideoOptions({
        backdrop: {
          kind: backdrop.kind,
          palette: backdrop.palette ?? 'wrapped',
        },
      });
    };

    return (
      <div className="workspace-video-settings">
        <div className="workspace-video-row">
          <label>
            <span>Style</span>
            <div className="workspace-video-choices" role="radiogroup" aria-label="Backdrop style">
              {STYLE_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  role="radio"
                  aria-checked={(backdrop?.kind ?? 'none') === opt.value}
                  onClick={() => setKind(opt.value)}
                >
                  {opt.name}
                </button>
              ))}
            </div>
          </label>

          {backdrop !== undefined ? (
            <>
              <label>
                <span>Palette</span>
                <select
                  value={backdrop.palette ?? 'wrapped'}
                  onChange={(event) => setPalette(event.target.value as BackdropPalette)}
                >
                  {BACKDROP_PALETTES.map((pal) => (
                    <option key={pal} value={pal}>
                      {PALETTE_LABELS[pal]}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <span>Base</span>
                <input
                  type="color"
                  value={activeBase}
                  onChange={(event) => update({ baseColor: event.target.value })}
                />
              </label>
              <label>
                <span>Colors</span>
                <div className="workspace-backdrop-swatches">
                  {activeColors.map((hex, i) => (
                    <input
                      key={i}
                      type="color"
                      aria-label={`Color ${i + 1}`}
                      value={hex}
                      onChange={(event) => setColorAt(i, event.target.value)}
                    />
                  ))}
                </div>
              </label>
              <label className="workspace-backdrop-toggle">
                <input
                  type="checkbox"
                  checked={player.hideForeground}
                  onChange={(event) => player.setHideForeground(event.target.checked)}
                />
                <span>Hide foreground</span>
              </label>
              <label className="workspace-backdrop-toggle">
                <input
                  type="checkbox"
                  checked={player.animateBackdrop}
                  onChange={(event) => player.setAnimateBackdrop(event.target.checked)}
                />
                <span>Run animation</span>
              </label>
              <div className="workspace-video-actions">
                <Button
                  icon={IconSet.SHUFFLE}
                  text="Randomize"
                  tooltip="Try a new procedural variation (seed)"
                  onClick={randomize}
                />
                <Button
                  icon={IconSet.RELOAD}
                  text="Reset"
                  tooltip="Reset colors and shaping controls to preset defaults"
                  onClick={reset}
                />
              </div>
            </>
          ) : (
            <label>
              <span>Colour</span>
              <input
                type="color"
                value={video.background}
                onChange={(event) => workspace.setVideoOptions({ background: event.target.value })}
              />
            </label>
          )}
        </div>

        {backdrop !== undefined && (
          <div className="workspace-backdrop-sliders">
            <Slider
              label="Intensity"
              value={backdrop.intensity ?? 1}
              min={0}
              max={2}
              step={0.05}
              format={(v) => `${Math.round(v * 100)}%`}
              onChange={(intensity) => update({ intensity })}
            />
            <Slider
              label="Speed"
              value={backdrop.speed ?? 1}
              min={0.1}
              max={4}
              step={0.1}
              format={(v) => `${v.toFixed(1)}×`}
              onChange={(speed) => update({ speed })}
            />
            <Slider
              label="Softness"
              value={backdrop.blur ?? 1}
              min={0}
              max={2}
              step={0.05}
              format={(v) => `${Math.round(v * 100)}%`}
              onChange={(blur) => update({ blur })}
            />
            <Slider
              label={COUNT_LABEL[backdrop.kind]}
              value={backdrop.count ?? DEFAULT_COUNT[backdrop.kind]}
              min={2}
              max={12}
              step={1}
              format={(v) => String(Math.round(v))}
              onChange={(count) => update({ count: Math.round(count) })}
            />
            <Slider
              label="Scale"
              value={backdrop.scale ?? 1}
              min={0.3}
              max={2.5}
              step={0.05}
              format={(v) => `${v.toFixed(2)}×`}
              onChange={(scale) => update({ scale })}
            />
            <Slider
              label={SPREAD_LABEL[backdrop.kind]}
              value={backdrop.spread ?? 1}
              min={0}
              max={2}
              step={0.05}
              format={(v) => `${Math.round(v * 100)}%`}
              onChange={(spread) => update({ spread })}
            />
            <Slider
              label="Angle"
              value={backdrop.angle ?? 0}
              min={-180}
              max={180}
              step={5}
              format={(v) => `${Math.round(v)}°`}
              onChange={(angle) => update({ angle: Math.round(angle) })}
            />
            <Slider
              label="Grain"
              value={backdrop.grain ?? 0.45}
              min={0}
              max={1}
              step={0.05}
              format={(v) => `${Math.round(v * 100)}%`}
              onChange={(grain) => update({ grain })}
            />
          </div>
        )}
      </div>
    );
  },
);

const Slider = ({
  label,
  value,
  min,
  max,
  step,
  format,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  format: (value: number) => string;
  onChange: (value: number) => void;
}) => (
  <label className="workspace-backdrop-slider">
    <span>{label}</span>
    <input
      type="range"
      min={min}
      max={max}
      step={step}
      value={value}
      onChange={(event) => onChange(Number(event.target.value))}
    />
    <output>{format(value)}</output>
  </label>
);
