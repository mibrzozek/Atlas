import { observer } from 'mobx-react-lite';
import React, { useEffect, useRef, useState } from 'react';

import {
  BACKDROP_PALETTE_DEFAULTS,
  BACKDROP_PALETTES,
  BackdropKind,
  BackdropPalette,
  resolvedBackdropColors,
  VideoBackdrop,
} from 'common/video';
import { drawVideoBackdrop } from 'common/video-backdrop';
import { Button, IconSet } from 'widgets';
import { ClientWorkspace } from '../../entities/Workspace';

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
 * The Backdrop studio tab of the Video panel (between Selected and Export):
 * live animated preview on the left matching the video's aspect ratio, with full color and
 * procedural shaping controls on the right.
 */
export const BackdropSettings = observer(({ workspace }: { workspace: ClientWorkspace }) => {
  const video = workspace.video!;
  const backdrop = video.backdrop;
  const [isPlaying, setIsPlaying] = useState(true);
  const [previewMode, setPreviewMode] = useState<'hero' | 'grid'>('hero');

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
    // Switching palette clears custom color overrides so the preset takes effect immediately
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

  const resolved = backdrop !== undefined ? resolvedBackdropColors(backdrop) : undefined;
  const activeColors = resolved?.colors ?? [...BACKDROP_PALETTE_DEFAULTS.wrapped.colors];
  const activeBase = resolved?.baseColor ?? video.background;

  const setColorAt = (index: number, value: string) => {
    const nextColors = [...activeColors];
    nextColors[index] = value;
    update({ colors: nextColors });
  };

  const randomize = () => {
    const seed = Math.floor(Math.random() * 999);
    update({ seed });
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
    <div className="workspace-backdrop-studio">
      <BackdropPreview
        width={video.width}
        height={video.height}
        background={video.background}
        backdrop={backdrop}
        isPlaying={isPlaying}
        onTogglePlay={() => setIsPlaying((p) => !p)}
        previewMode={previewMode}
        onChangePreviewMode={setPreviewMode}
      />

      <div className="workspace-backdrop-controls workspace-video-settings">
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
          <>
            <div className="workspace-video-row">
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
            </div>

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
          </>
        )}
      </div>
    </div>
  );
});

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

const BackdropPreview = ({
  width,
  height,
  background,
  backdrop,
  isPlaying,
  onTogglePlay,
  previewMode,
  onChangePreviewMode,
}: {
  width: number;
  height: number;
  background: string;
  backdrop: VideoBackdrop | undefined;
  isPlaying: boolean;
  onTogglePlay: () => void;
  previewMode: 'hero' | 'grid';
  onChangePreviewMode: (mode: 'hero' | 'grid') => void;
}) => {
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const timeRef = useRef(0);
  const [stageSize, setStageSize] = useState({ w: 280, h: 240 });

  useEffect(() => {
    const el = stageRef.current;
    if (el === null) {
      return;
    }
    const updateSize = () => {
      const w = Math.max(120, Math.floor(el.clientWidth));
      const h = Math.max(160, Math.floor(el.clientHeight));
      setStageSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
    };
    updateSize();
    const ro = new ResizeObserver(updateSize);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Fill as much of the stage as possible while keeping the video's exact aspect ratio
  const aspect = width > 0 && height > 0 ? width / height : 9 / 16;
  const availW = Math.max(80, stageSize.w - 8);
  const availH = Math.max(120, stageSize.h - 34);
  const displayW = availW / availH > aspect ? Math.max(60, Math.round(availH * aspect)) : availW;
  const displayH = availW / availH > aspect ? availH : Math.max(60, Math.round(availW / aspect));

  useEffect(() => {
    const canvas = canvasRef.current;
    if (canvas === null) {
      return;
    }
    const ctx = canvas.getContext('2d');
    if (ctx === null) {
      return;
    }
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const pw = Math.round(displayW * dpr);
    const ph = Math.round(displayH * dpr);
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }

    let rafId = 0;
    let lastNow = performance.now();
    const render = (now: number) => {
      if (isPlaying) {
        timeRef.current += Math.min(0.1, (now - lastNow) / 1000);
      }
      lastNow = now;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = 1;
      ctx.fillStyle = background;
      ctx.fillRect(0, 0, pw, ph);
      if (backdrop !== undefined) {
        drawVideoBackdrop(
          ctx,
          pw,
          ph,
          backdrop,
          timeRef.current,
          [],
          [],
          previewMode === 'grid' ? 0 : 1,
        );
      }
      if (isPlaying) {
        rafId = requestAnimationFrame(render);
      }
    };
    rafId = requestAnimationFrame(render);
    return () => cancelAnimationFrame(rafId);
  }, [displayW, displayH, background, backdrop, isPlaying, previewMode]);

  return (
    <div ref={stageRef} className="workspace-backdrop-preview-col">
      <canvas
        ref={canvasRef}
        className="workspace-backdrop-preview"
        style={{ width: displayW, height: displayH }}
      />
      <div className="workspace-backdrop-preview-bar">
        <button
          type="button"
          className="btn-icon"
          onClick={onTogglePlay}
          aria-label={isPlaying ? 'Pause backdrop preview' : 'Play backdrop preview'}
          data-tooltip={isPlaying ? 'Pause preview' : 'Play preview'}
        >
          {isPlaying ? IconSet.PAUSE : IconSet.PLAY}
        </button>
        {backdrop !== undefined && (
          <div className="workspace-video-choices" role="radiogroup" aria-label="Preview bloom">
            <button
              type="button"
              role="radio"
              aria-checked={previewMode === 'hero'}
              onClick={() => onChangePreviewMode('hero')}
            >
              Bloom
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={previewMode === 'grid'}
              onClick={() => onChangePreviewMode('grid')}
            >
              Dim
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
