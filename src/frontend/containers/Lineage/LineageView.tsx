import { observer } from 'mobx-react-lite';
import React, { useEffect, useMemo, useRef, useState } from 'react';

import {
  isOriginShown,
  LineageEdge,
  LineageFolderNode,
  LineageMatch,
  mediumName,
} from 'common/lineage';
import { IconSet } from 'widgets';
import { useStore } from '../../contexts/StoreContext';
import LineageSettings from './LineageSettings';
import OriginPicker from './OriginPicker';

type ScopeFilter = 'linked' | 'latest' | 'all';

type InspectedNode = { type: 'source' | 'gallery'; id: string } | undefined;

type SelectionState =
  | { type: 'source'; id: string }
  | { type: 'gallery'; id: string }
  | { type: 'edge'; id: string }
  | undefined;

const ROW_HEIGHT = 34;
const ROW_GAP = 4;
const ROW_STEP = ROW_HEIGHT + ROW_GAP;
const TOP_PAD = 18;
const BOTTOM_PAD = 24;
const LATEST_LIMIT = 40;
/** How long the pointer may be between two rows before what it traced lets go: none of them flashes */
const HOVER_LINGER = 120;

function truncateLabel(text: string, maxChars: number): string {
  return text.length > maxChars ? `${text.slice(0, maxChars - 1)}…` : text;
}

const LineageView = observer(() => {
  const { lineageStore, uiStore } = useStore();
  const { graph, isScanning, scanProgress, hasScanned, lastError, shownOrigins } = lineageStore;

  const [scopeFilter, setScopeFilter] = useState<ScopeFilter>('linked');
  const [selection, setSelection] = useState<SelectionState>(undefined);
  // Inspecting: a click on a roll or a gallery shows it alone with what it is linked to
  const [isInspecting, setIsInspecting] = useState(false);
  const [inspected, setInspected] = useState<InspectedNode>(undefined);
  const [hovered, setHoveredNow] = useState<SelectionState>(undefined);
  const letGo = useRef<number>();
  const setHovered = (next: SelectionState) => {
    window.clearTimeout(letGo.current);
    if (next === undefined) {
      letGo.current = window.setTimeout(() => setHoveredNow(undefined), HOVER_LINGER);
    } else {
      setHoveredNow(next);
    }
  };
  useEffect(() => () => window.clearTimeout(letGo.current), []);

  const stageRef = useRef<HTMLDivElement>(null);
  const [stageWidth, setStageWidth] = useState(1040);

  // Sync external focus requests (e.g. clicking "Show in Graph" from Inspector)
  useEffect(() => {
    const focus = uiStore.lineageFocus;
    if (focus !== undefined) {
      setSelection({ type: focus.type, id: focus.id });
      setScopeFilter('all');
      lineageStore.showOrigins('all');
      if (focus.inspect === true) {
        setIsInspecting(true);
        setInspected({ type: focus.type, id: focus.id });
      }
    }
  }, [uiStore.lineageFocus, lineageStore]);

  // Trigger initial scan on mount if not yet scanned
  useEffect(() => {
    if (!hasScanned && !isScanning) {
      void lineageStore.scan();
    }
  }, [hasScanned, isScanning, lineageStore]);

  // Track stage width for responsive SVG routing field
  useEffect(() => {
    const el = stageRef.current;
    if (el === null) {
      return;
    }
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width;
      if (w && w > 0) {
        setStageWidth(Math.max(680, Math.floor(w)));
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Close on Escape (or clear selection first)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // The settings dialog closes itself first
      if (e.key !== 'Escape' || uiStore.isLineageSettingsOpen) {
        return;
      }
      if (selection !== undefined) {
        setSelection(undefined);
      } else if (inspected !== undefined) {
        setInspected(undefined);
      } else {
        uiStore.closeLineage();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selection, inspected, uiStore]);

  // What is inspected with what it is linked to; otherwise the chosen origins with the galleries they lead
  // to, narrowed by the scope
  const visible = useMemo(() => {
    if (inspected !== undefined) {
      const isSource = inspected.type === 'source';
      const edges = graph.edges.filter(
        (e) => (isSource ? e.sourceFolderId : e.galleryFolderId) === inspected.id,
      );
      const sourceIds = new Set(isSource ? [inspected.id] : edges.map((e) => e.sourceFolderId));
      const galleryIds = new Set(isSource ? edges.map((e) => e.galleryFolderId) : [inspected.id]);
      return {
        sources: graph.sources.filter((s) => sourceIds.has(s.id)),
        galleries: graph.galleries.filter((g) => galleryIds.has(g.id)),
        edges,
      };
    }

    const shownSources = graph.sources.filter((s) => isOriginShown(shownOrigins, s.locationId));
    const shownSourceIds = new Set(shownSources.map((s) => s.id));
    const shownEdges = graph.edges.filter((e) => shownSourceIds.has(e.sourceFolderId));
    const reachedGalleryIds = new Set(shownEdges.map((e) => e.galleryFolderId));

    let sources = shownSources;
    let galleries =
      shownOrigins === 'all'
        ? graph.galleries
        : graph.galleries.filter((g) => reachedGalleryIds.has(g.id));

    if (scopeFilter === 'linked') {
      const linkedSourceIds = new Set(shownEdges.map((e) => e.sourceFolderId));
      const linkedGalleryIds = new Set(shownEdges.map((e) => e.galleryFolderId));
      sources = sources.filter((s) => linkedSourceIds.has(s.id));
      galleries = galleries.filter((g) => linkedGalleryIds.has(g.id));
    } else if (scopeFilter === 'latest') {
      sources = sources.slice(0, LATEST_LIMIT);
      const keptSourceIds = new Set(sources.map((s) => s.id));
      const connectedGalleryIds = new Set(
        shownEdges.filter((e) => keptSourceIds.has(e.sourceFolderId)).map((e) => e.galleryFolderId),
      );
      const topGalleries = galleries.filter((g) => connectedGalleryIds.has(g.id));
      galleries = topGalleries.length > 0 ? topGalleries : galleries.slice(0, LATEST_LIMIT);
    }

    const visibleSourceIds = new Set(sources.map((s) => s.id));
    const visibleGalleryIds = new Set(galleries.map((g) => g.id));
    const edges = shownEdges.filter(
      (e) => visibleSourceIds.has(e.sourceFolderId) && visibleGalleryIds.has(e.galleryFolderId),
    );

    return { sources, galleries, edges };
  }, [graph, shownOrigins, scopeFilter, inspected]);

  const sourceMap = useMemo(() => new Map(graph.sources.map((s) => [s.id, s])), [graph.sources]);
  const galleryMap = useMemo(
    () => new Map(graph.galleries.map((g) => [g.id, g])),
    [graph.galleries],
  );
  const edgeMap = useMemo(() => new Map(graph.edges.map((e) => [e.id, e])), [graph.edges]);

  // Active highlight target: pinned selection takes precedence over hover
  const active = selection ?? hovered;

  const highlight = useMemo(() => {
    if (active === undefined) {
      return undefined;
    }
    const activeSources = new Set<string>();
    const activeGalleries = new Set<string>();
    const activeEdges = new Set<string>();

    if (active.type === 'source') {
      activeSources.add(active.id);
      for (const e of visible.edges) {
        if (e.sourceFolderId === active.id) {
          activeEdges.add(e.id);
          activeGalleries.add(e.galleryFolderId);
        }
      }
    } else if (active.type === 'gallery') {
      activeGalleries.add(active.id);
      for (const e of visible.edges) {
        if (e.galleryFolderId === active.id) {
          activeEdges.add(e.id);
          activeSources.add(e.sourceFolderId);
        }
      }
    } else if (active.type === 'edge') {
      const edge = edgeMap.get(active.id);
      if (edge !== undefined) {
        activeEdges.add(edge.id);
        activeSources.add(edge.sourceFolderId);
        activeGalleries.add(edge.galleryFolderId);
      }
    }

    return { activeSources, activeGalleries, activeEdges };
  }, [active, visible.edges, edgeMap]);

  // SVG layout geometry
  const layout = useMemo(() => {
    const padX = 28;
    const colWidth = Math.min(280, Math.max(200, Math.floor((stageWidth - padX * 2) * 0.27)));
    const sourceX = padX;
    const sourceJackX = sourceX + colWidth;
    const galleryX = stageWidth - padX - colWidth;
    const galleryJackX = galleryX;

    const sourceY = new Map<string, number>();
    visible.sources.forEach((s, i) => {
      sourceY.set(s.id, TOP_PAD + i * ROW_STEP);
    });

    const galleryY = new Map<string, number>();
    visible.galleries.forEach((g, i) => {
      galleryY.set(g.id, TOP_PAD + i * ROW_STEP);
    });

    const rows = Math.max(visible.sources.length, visible.galleries.length, 1);
    const height = Math.max(360, TOP_PAD + rows * ROW_STEP + BOTTOM_PAD);

    return {
      width: stageWidth,
      height,
      colWidth,
      sourceX,
      sourceJackX,
      galleryX,
      galleryJackX,
      sourceY,
      galleryY,
    };
  }, [stageWidth, visible.sources, visible.galleries]);

  // Matched pairs for the bottom drawer
  const drawerData = useMemo(():
    | {
        title: string;
        subtitle: string;
        sourceNode?: LineageFolderNode;
        galleryNode?: LineageFolderNode;
        matches: LineageMatch[];
      }
    | undefined => {
    if (selection === undefined) {
      return undefined;
    }
    if (selection.type === 'source') {
      const node = sourceMap.get(selection.id);
      if (node === undefined) {
        return undefined;
      }
      const edges = graph.edges.filter((e) => e.sourceFolderId === node.id);
      const matches = edges.flatMap((e) => e.matches);
      return {
        title: node.name,
        subtitle: `${matches.length} of ${node.totalFiles} frames exported, to ${edges.length} ${
          edges.length === 1 ? 'gallery' : 'galleries'
        }`,
        sourceNode: node,
        matches,
      };
    }
    if (selection.type === 'gallery') {
      const node = galleryMap.get(selection.id);
      if (node === undefined) {
        return undefined;
      }
      const edges = graph.edges.filter((e) => e.galleryFolderId === node.id);
      const matches = edges.flatMap((e) => e.matches);
      return {
        title: node.name,
        subtitle: `${matches.length} of ${node.totalFiles} photos traced, to ${edges.length} ${
          edges.length === 1 ? 'origin' : 'origins'
        }`,
        galleryNode: node,
        matches,
      };
    }
    const edge = edgeMap.get(selection.id);
    if (edge === undefined) {
      return undefined;
    }
    const src = sourceMap.get(edge.sourceFolderId);
    const gal = galleryMap.get(edge.galleryFolderId);
    return {
      title: `${src?.name ?? 'Origin'} to ${gal?.name ?? 'gallery'}`,
      subtitle: `${edge.count} ${edge.count === 1 ? 'photo' : 'photos'}`,
      sourceNode: src,
      galleryNode: gal,
      matches: edge.matches,
    };
  }, [selection, sourceMap, galleryMap, edgeMap, graph.edges]);

  const totalLinks = useMemo(() => graph.edges.reduce((sum, e) => sum + e.count, 0), [graph.edges]);

  /**
   * A click on a roll or a gallery: while inspecting with nothing inspected yet, it is inspected alone with what
   * it is linked to; otherwise it is traced, so inside an inspected view each link can be traced on its own
   */
  const pick = (node: { type: 'source' | 'gallery'; id: string }) => {
    if (isInspecting && inspected === undefined) {
      setInspected(node);
      setSelection(node);
    } else {
      toggleSelection(node);
    }
  };

  const stopInspecting = () => {
    setInspected(undefined);
    setSelection(undefined);
  };
  const inspectedName =
    inspected === undefined
      ? undefined
      : (inspected.type === 'source' ? sourceMap : galleryMap).get(inspected.id)?.name;

  const toggleSelection = (next: SelectionState) => {
    if (
      next !== undefined &&
      selection !== undefined &&
      selection.type === next.type &&
      selection.id === next.id
    ) {
      setSelection(undefined);
    } else {
      setSelection(next);
    }
  };

  // Render dimmed edges first, active edges on top so glow halos & pills are never occluded
  const sortedEdges = useMemo(() => {
    if (highlight === undefined) {
      return visible.edges;
    }
    const inactive: LineageEdge[] = [];
    const activeList: LineageEdge[] = [];
    for (const e of visible.edges) {
      if (highlight.activeEdges.has(e.id)) {
        activeList.push(e);
      } else {
        inactive.push(e);
      }
    }
    return [...inactive, ...activeList];
  }, [visible.edges, highlight]);

  return (
    <div className="lineage-view" role="region" aria-label="Film and digital lineage graph">
      <header className="lineage-topbar">
        <div className="lineage-brand">
          <h1 className="lineage-title">Lineage</h1>
          <OriginPicker />
          <span className="lineage-totals">
            {graph.sources.length} {graph.sources.length === 1 ? 'origin' : 'origins'},{' '}
            {graph.galleries.length} {graph.galleries.length === 1 ? 'gallery' : 'galleries'},{' '}
            {totalLinks} {totalLinks === 1 ? 'photo' : 'photos'} traced
          </span>
        </div>

        <div className="lineage-controls">
          <div className="lineage-choices" role="radiogroup" aria-label="Show">
            {(
              [
                ['linked', 'Linked'],
                ['latest', `Latest ${LATEST_LIMIT}`],
                ['all', 'All'],
              ] as const
            ).map(([choice, name]) => (
              <button
                key={choice}
                type="button"
                role="radio"
                aria-checked={scopeFilter === choice}
                onClick={() => setScopeFilter(choice)}
              >
                {name}
              </button>
            ))}
          </div>

          {selection !== undefined && (
            <button
              type="button"
              className="lineage-btn"
              onClick={() => setSelection(undefined)}
              data-tooltip="Stop tracing (Esc)"
            >
              Clear
            </button>
          )}

          <button
            type="button"
            className="lineage-btn"
            aria-pressed={isInspecting}
            onClick={() => {
              setIsInspecting(!isInspecting);
              stopInspecting();
            }}
            data-tooltip="Click a roll or a gallery to show it alone, with what it is linked to"
          >
            Inspect
          </button>

          <button
            type="button"
            className="lineage-btn btn-icon"
            onClick={uiStore.openLineageSettings}
            aria-label="Lineage settings"
            data-tooltip="How Lineage works, exporting for it, and its Sources"
          >
            {IconSet.WRENCH}
          </button>
        </div>
      </header>
      <LineageSettings />

      {isScanning && (
        <div className="lineage-progress-track">
          <div
            className="lineage-progress-fill"
            style={{
              width:
                scanProgress && scanProgress.total > 0
                  ? `${Math.round((scanProgress.done / scanProgress.total) * 100)}%`
                  : '35%',
            }}
          />
        </div>
      )}

      {lastError !== undefined && (
        <div className="lineage-error" role="alert">
          The galleries could not be read: {lastError}
        </div>
      )}

      {inspected !== undefined && (
        <div className="lineage-inspecting">
          <span className="lineage-inspecting-label">Inspecting:</span>
          <span className="lineage-inspecting-name">
            {inspectedName ?? 'a folder that is gone'}
          </span>
          <button
            type="button"
            className="lineage-btn btn-icon"
            onClick={stopInspecting}
            aria-label="Stop inspecting"
            data-tooltip="Stop inspecting and show everything (Esc)"
          >
            ×
          </button>
        </div>
      )}

      <div className="lineage-column-headers">
        <div className="lineage-col-head">
          <span className="lineage-col-title">Origins</span>
          <span className="lineage-col-count">{visible.sources.length}</span>
        </div>
        <div className="lineage-col-head lineage-col-head-center">
          <span className="lineage-col-hint">
            {isInspecting && inspected === undefined
              ? 'Click a roll or a gallery to inspect it'
              : selection === undefined
              ? 'Click a roll, a gallery or a line to trace it'
              : 'Esc, or a click on the background, stops tracing'}
          </span>
        </div>
        <div className="lineage-col-head lineage-col-head-right">
          <span className="lineage-col-count">{visible.galleries.length}</span>
          <span className="lineage-col-title">Galleries</span>
        </div>
      </div>

      {/* Main Scrollable SVG Routing Stage */}
      <div
        ref={stageRef}
        className="lineage-stage"
        onClick={(e) => {
          if (e.target === e.currentTarget || (e.target as Element).tagName === 'svg') {
            setSelection(undefined);
          }
        }}
      >
        {visible.sources.length === 0 && visible.galleries.length === 0 && !isScanning ? (
          graph.sources.length === 0 && graph.galleries.length === 0 ? (
            <div className="lineage-empty">
              <div className="lineage-empty-title">No origins or galleries yet</div>
              <p className="lineage-empty-sub">
                Under the wrench, mark the Source with your scans and shoots as an origin, and the
                one you export into as a gallery.
              </p>
            </div>
          ) : graph.sources.every((s) => !isOriginShown(shownOrigins, s.locationId)) ? (
            <div className="lineage-empty">
              <div className="lineage-empty-title">No origins chosen</div>
              <p className="lineage-empty-sub">
                Pick the rolls and shoots to trace in the menu beside Lineage.
              </p>
              <div className="lineage-empty-actions">
                <button
                  type="button"
                  className="lineage-btn btn-outlined"
                  onClick={() => lineageStore.showOrigins('all')}
                >
                  Show all origins
                </button>
              </div>
            </div>
          ) : (
            <div className="lineage-empty">
              <div className="lineage-empty-title">Nothing is linked yet</div>
              <p className="lineage-empty-sub">
                Show all folders, or read the galleries again under the wrench.
              </p>
              <div className="lineage-empty-actions">
                <button
                  type="button"
                  className="lineage-btn btn-outlined"
                  onClick={() => {
                    setScopeFilter('all');
                    lineageStore.showOrigins('all');
                  }}
                >
                  Show all folders
                </button>
              </div>
            </div>
          )
        ) : (
          <svg
            className="lineage-svg"
            width={layout.width}
            height={layout.height}
            viewBox={`0 0 ${layout.width} ${layout.height}`}
          >
            <g className="lineage-edges">
              {sortedEdges.map((edge) => {
                const syTop = layout.sourceY.get(edge.sourceFolderId);
                const gyTop = layout.galleryY.get(edge.galleryFolderId);
                if (syTop === undefined || gyTop === undefined) {
                  return null;
                }
                const x1 = layout.sourceJackX + 4;
                const y1 = syTop + ROW_HEIGHT / 2;
                const x2 = layout.galleryJackX - 4;
                const y2 = gyTop + ROW_HEIGHT / 2;
                const dx = Math.max(80, (x2 - x1) * 0.46);
                const pathD = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;

                const isFocused = highlight !== undefined && highlight.activeEdges.has(edge.id);
                const isDimmed = highlight !== undefined && !isFocused;
                const width = Math.min(3, 1 + Math.log2(edge.count + 1) * 0.5);
                // The count stands at the far end of what is traced: beside the roll when a gallery is
                const isFromGallery = active?.type === 'gallery';

                return (
                  <g
                    key={edge.id}
                    className={`lineage-edge ${isFocused ? 'is-focused' : ''} ${
                      isDimmed ? 'is-dimmed' : ''
                    }`}
                    onMouseEnter={() => setHovered({ type: 'edge', id: edge.id })}
                    onMouseLeave={() => setHovered(undefined)}
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleSelection({ type: 'edge', id: edge.id });
                    }}
                  >
                    <path className="lineage-edge-hit" d={pathD} />
                    <path
                      className="lineage-edge-line"
                      d={pathD}
                      style={{ '--width': `${width}px` } as React.CSSProperties}
                    />
                    <text
                      className="lineage-edge-count"
                      x={isFromGallery ? x1 + 10 : x2 - 10}
                      y={(isFromGallery ? y1 : y2) - 8}
                      textAnchor={isFromGallery ? 'start' : 'end'}
                    >
                      {edge.count}
                    </text>
                  </g>
                );
              })}
            </g>

            <g className="lineage-sources">
              {visible.sources.map((node) => {
                const y = layout.sourceY.get(node.id);
                if (y === undefined) {
                  return null;
                }
                const isSelected = selection?.type === 'source' && selection.id === node.id;
                const isFocused = highlight !== undefined && highlight.activeSources.has(node.id);
                const isDimmed = highlight !== undefined && !isFocused;
                const maxChars = Math.max(14, Math.floor((layout.colWidth - 82) / 7.2));

                return (
                  <g
                    key={node.id}
                    className={`lineage-node ${isSelected ? 'is-selected' : ''} ${
                      isFocused ? 'is-focused' : ''
                    } ${isDimmed ? 'is-dimmed' : ''}`}
                    transform={`translate(${layout.sourceX}, ${y})`}
                    onMouseEnter={() => setHovered({ type: 'source', id: node.id })}
                    onMouseLeave={() => setHovered(undefined)}
                    onClick={(e) => {
                      e.stopPropagation();
                      pick({ type: 'source', id: node.id });
                    }}
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      lineageStore.openFolderInLibrary(node.folderPath);
                    }}
                  >
                    <title>
                      {`${node.name} (${mediumName(lineageStore.mediumOf(node))}): ${
                        node.linkedFiles
                      } of ${node.totalFiles} exported. Double-click to open it in the library`}
                    </title>
                    <NodeSurface width={layout.colWidth} />
                    <text
                      className="lineage-node-label"
                      x={12}
                      y={ROW_HEIGHT / 2}
                      dominantBaseline="central"
                    >
                      {truncateLabel(node.name, maxChars)}
                    </text>

                    <text
                      className="lineage-node-count"
                      x={layout.colWidth - 14}
                      y={ROW_HEIGHT / 2}
                      textAnchor="end"
                      dominantBaseline="central"
                    >
                      {node.linkedFiles}/{node.totalFiles}
                    </text>

                    <circle
                      className={`lineage-jack ${node.linkedFiles > 0 ? '' : 'is-unlinked'}`}
                      cx={layout.colWidth}
                      cy={ROW_HEIGHT / 2}
                      r={3}
                    />
                  </g>
                );
              })}
            </g>

            <g className="lineage-galleries">
              {visible.galleries.map((node) => {
                const y = layout.galleryY.get(node.id);
                if (y === undefined) {
                  return null;
                }
                const isSelected = selection?.type === 'gallery' && selection.id === node.id;
                const isFocused = highlight !== undefined && highlight.activeGalleries.has(node.id);
                const isDimmed = highlight !== undefined && !isFocused;
                const maxChars = Math.max(14, Math.floor((layout.colWidth - 82) / 7.2));

                return (
                  <g
                    key={node.id}
                    className={`lineage-node ${isSelected ? 'is-selected' : ''} ${
                      isFocused ? 'is-focused' : ''
                    } ${isDimmed ? 'is-dimmed' : ''}`}
                    transform={`translate(${layout.galleryX}, ${y})`}
                    onMouseEnter={() => setHovered({ type: 'gallery', id: node.id })}
                    onMouseLeave={() => setHovered(undefined)}
                    onClick={(e) => {
                      e.stopPropagation();
                      pick({ type: 'gallery', id: node.id });
                    }}
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      lineageStore.openFolderInLibrary(node.folderPath);
                    }}
                  >
                    <title>
                      {`${node.name}: ${node.linkedFiles} of ${node.totalFiles} traced. Double-click to open it in the library`}
                    </title>
                    <NodeSurface width={layout.colWidth} />
                    <circle
                      className={`lineage-jack ${node.linkedFiles > 0 ? '' : 'is-unlinked'}`}
                      cx={0}
                      cy={ROW_HEIGHT / 2}
                      r={3}
                    />
                    <text
                      className="lineage-node-label"
                      x={14}
                      y={ROW_HEIGHT / 2}
                      dominantBaseline="central"
                    >
                      {truncateLabel(node.name, maxChars)}
                    </text>
                    <text
                      className="lineage-node-count"
                      x={layout.colWidth - 12}
                      y={ROW_HEIGHT / 2}
                      textAnchor="end"
                      dominantBaseline="central"
                    >
                      {node.linkedFiles}/{node.totalFiles}
                    </text>
                  </g>
                );
              })}
            </g>
          </svg>
        )}
      </div>

      {drawerData !== undefined && (
        <section className="lineage-drawer" aria-label="Matched frames">
          <div className="lineage-drawer-header">
            <div className="lineage-drawer-meta">
              <span className="lineage-drawer-title">{drawerData.title}</span>
              <span className="lineage-drawer-sub">{drawerData.subtitle}</span>
            </div>
            <div className="lineage-drawer-actions">
              {drawerData.sourceNode !== undefined && (
                <button
                  type="button"
                  className="lineage-btn btn-outlined"
                  onClick={() => {
                    const folderPath = drawerData.sourceNode?.folderPath;
                    if (folderPath !== undefined) {
                      lineageStore.openFolderInLibrary(folderPath);
                    }
                  }}
                >
                  Open roll
                </button>
              )}
              {drawerData.galleryNode !== undefined && (
                <button
                  type="button"
                  className="lineage-btn"
                  onClick={() => {
                    const folderPath = drawerData.galleryNode?.folderPath;
                    if (folderPath !== undefined) {
                      lineageStore.openFolderInLibrary(folderPath);
                    }
                  }}
                >
                  Open gallery
                </button>
              )}
              <button
                type="button"
                className="lineage-btn btn-icon"
                onClick={() => setSelection(undefined)}
                aria-label="Stop tracing"
                data-tooltip="Stop tracing (Esc)"
              >
                ×
              </button>
            </div>
          </div>

          {drawerData.matches.length === 0 ? (
            <div className="lineage-drawer-empty">None of its photos are traced yet.</div>
          ) : (
            <div className="lineage-filmstrip">
              {drawerData.matches.map((match) => {
                const srcFolder = sourceMap.get(match.sourceFolderId);
                return (
                  <button
                    key={`${match.sourceFile.id}::${match.galleryFile.id}`}
                    type="button"
                    className="lineage-frame-tile"
                    data-tooltip={`Show ${match.sourceFile.name} in ${
                      srcFolder?.name ?? 'its roll'
                    }`}
                    onClick={() => {
                      if (srcFolder !== undefined) {
                        lineageStore.openFolderInLibrary(srcFolder.folderPath, match.sourceFile.id);
                      }
                    }}
                  >
                    <FrameThumb fileId={match.galleryFile.id} name={match.galleryFile.name} />
                    <div className="lineage-frame-labels">
                      <span className="lineage-frame-export">{match.galleryFile.name}</span>
                      <span className="lineage-frame-source">from {match.sourceFile.name}</span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </section>
      )}
    </div>
  );
});

/** An export in the drawer, shown from its thumbnail once that is ready */
const FrameThumb = ({ fileId, name }: { fileId: string; name: string }) => {
  const { lineageStore } = useStore();
  const [src, setSrc] = useState<string>();
  useEffect(() => {
    let isCurrent = true;
    void lineageStore.frameSrc(fileId).then((found) => {
      if (isCurrent) {
        setSrc(found);
      }
    });
    return () => {
      isCurrent = false;
    };
  }, [fileId, lineageStore]);
  return (
    <div className="lineage-frame-thumb">
      {src !== undefined && <img src={src} alt={name} decoding="async" />}
    </div>
  );
};

/** A folder's row: its surface, and a hit area over half of the gap to each neighbour */
const NodeSurface = ({ width }: { width: number }) => (
  <>
    <rect className="lineage-node-hit" x={0} y={-ROW_GAP / 2} width={width} height={ROW_STEP} />
    <rect className="lineage-node-bg" x={0} y={0} width={width} height={ROW_HEIGHT} rx={4} />
  </>
);

export default LineageView;
