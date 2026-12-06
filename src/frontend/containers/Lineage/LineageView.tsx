import { observer } from 'mobx-react-lite';
import React, { useEffect, useMemo, useRef, useState } from 'react';

import { encodeFilePath } from 'common/fs';
import { LineageEdge, LineageFolderNode, LineageMatch, OriginKind } from 'common/lineage';
import { useStore } from '../../contexts/StoreContext';
import { LocationLineageRole } from '../../stores/LineageStore';

type KindFilter = 'all' | OriginKind;
type ScopeFilter = 'linked' | 'latest' | 'all';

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
  const { lineageStore, locationStore, uiStore } = useStore();
  const { graph, isScanning, scanProgress, hasScanned, lastError } = lineageStore;

  const [query, setQuery] = useState('');
  const [kindFilter, setKindFilter] = useState<KindFilter>('all');
  const [scopeFilter, setScopeFilter] = useState<ScopeFilter>('linked');
  const [selection, setSelection] = useState<SelectionState>(undefined);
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
  const [isSourcesOpen, setIsSourcesOpen] = useState(false);

  const stageRef = useRef<HTMLDivElement>(null);
  const [stageWidth, setStageWidth] = useState(1040);

  // Sync external focus requests (e.g. clicking "Show in Graph" from Inspector)
  useEffect(() => {
    const focus = uiStore.lineageFocus;
    if (focus !== undefined) {
      setSelection({ type: focus.type, id: focus.id });
      setScopeFilter('all');
      setKindFilter('all');
      setQuery('');
    }
  }, [uiStore.lineageFocus]);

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
      if (e.key !== 'Escape') {
        return;
      }
      if (isSourcesOpen) {
        setIsSourcesOpen(false);
      } else if (selection !== undefined) {
        setSelection(undefined);
      } else {
        uiStore.closeLineage();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isSourcesOpen, selection, uiStore]);

  // Filter sources, galleries, and edges based on search, kind, and scope
  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();

    const kindSources = graph.sources.filter((s) => kindFilter === 'all' || s.kind === kindFilter);
    const kindSourceIds = new Set(kindSources.map((s) => s.id));
    const kindEdges = graph.edges.filter((e) => kindSourceIds.has(e.sourceFolderId));

    let sources = kindSources;
    let galleries = graph.galleries;

    if (q.length > 0) {
      const matchedSourceIds = new Set(
        sources.filter((s) => s.name.toLowerCase().includes(q)).map((s) => s.id),
      );
      const matchedGalleryIds = new Set(
        galleries.filter((g) => g.name.toLowerCase().includes(q)).map((g) => g.id),
      );
      // Include opposite endpoints connected to matched nodes so ribbons remain intact
      for (const e of kindEdges) {
        if (matchedSourceIds.has(e.sourceFolderId)) {
          matchedGalleryIds.add(e.galleryFolderId);
        }
        if (matchedGalleryIds.has(e.galleryFolderId)) {
          matchedSourceIds.add(e.sourceFolderId);
        }
      }
      sources = sources.filter((s) => matchedSourceIds.has(s.id));
      galleries = galleries.filter((g) => matchedGalleryIds.has(g.id));
    } else if (scopeFilter === 'linked') {
      const linkedSourceIds = new Set(kindEdges.map((e) => e.sourceFolderId));
      const linkedGalleryIds = new Set(kindEdges.map((e) => e.galleryFolderId));
      sources = sources.filter((s) => linkedSourceIds.has(s.id));
      galleries = galleries.filter((g) => linkedGalleryIds.has(g.id));
    } else if (scopeFilter === 'latest') {
      sources = sources.slice(0, LATEST_LIMIT);
      const keptSourceIds = new Set(sources.map((s) => s.id));
      const connectedGalleryIds = new Set(
        kindEdges.filter((e) => keptSourceIds.has(e.sourceFolderId)).map((e) => e.galleryFolderId),
      );
      const topGalleries = galleries.filter((g) => connectedGalleryIds.has(g.id));
      galleries = topGalleries.length > 0 ? topGalleries : galleries.slice(0, LATEST_LIMIT);
    }

    const visibleSourceIds = new Set(sources.map((s) => s.id));
    const visibleGalleryIds = new Set(galleries.map((g) => g.id));
    const edges = kindEdges.filter(
      (e) => visibleSourceIds.has(e.sourceFolderId) && visibleGalleryIds.has(e.galleryFolderId),
    );

    return { sources, galleries, edges };
  }, [graph, kindFilter, scopeFilter, query]);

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

  const roleChoices: LocationLineageRole[] = ['origin', 'gallery', 'off'];

  return (
    <div className="lineage-view" role="region" aria-label="Film and digital lineage graph">
      <header className="lineage-topbar">
        <div className="lineage-brand">
          <h1 className="lineage-title">Lineage</h1>
          <span className="lineage-totals">
            {graph.sources.length} {graph.sources.length === 1 ? 'origin' : 'origins'},{' '}
            {graph.galleries.length} {graph.galleries.length === 1 ? 'gallery' : 'galleries'},{' '}
            {totalLinks} {totalLinks === 1 ? 'photo' : 'photos'} traced
          </span>
        </div>

        <div className="lineage-controls">
          <div className="lineage-search">
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter rolls, shoots and galleries"
              aria-label="Filter lineage folders"
            />
            {query.length > 0 && (
              <button
                type="button"
                className="lineage-search-clear"
                onClick={() => setQuery('')}
                aria-label="Clear filter"
                data-tooltip="Clear filter"
              >
                ×
              </button>
            )}
          </div>

          <div className="lineage-choices" role="radiogroup" aria-label="Kind">
            {(
              [
                ['all', 'All'],
                ['film', 'Film'],
                ['digital', 'Digital'],
              ] as const
            ).map(([choice, name]) => (
              <button
                key={choice}
                type="button"
                role="radio"
                aria-checked={kindFilter === choice}
                onClick={() => setKindFilter(choice)}
              >
                {name}
              </button>
            ))}
          </div>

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

          <div className="lineage-sources-wrap">
            <button
              type="button"
              className="lineage-btn"
              aria-pressed={isSourcesOpen}
              onClick={() => setIsSourcesOpen((v) => !v)}
              data-tooltip="Choose which Sources are origins and which are galleries"
            >
              Sources
            </button>
            {isSourcesOpen && (
              <div className="lineage-sources-popover" role="dialog" aria-label="Configure sources">
                <div className="lineage-popover-head">
                  <span>Origins and galleries</span>
                  <button
                    type="button"
                    className="lineage-btn"
                    onClick={() => setIsSourcesOpen(false)}
                  >
                    Done
                  </button>
                </div>
                <p className="lineage-popover-hint">
                  An origin holds your scans and shoots, a folder per roll. A gallery holds what you
                  exported from them.
                </p>
                <div className="lineage-popover-list">
                  {locationStore.locationList.map((loc) => {
                    const role = lineageStore.roleOf(loc.id);
                    return (
                      <div key={loc.id} className="lineage-role-row">
                        <div className="lineage-role-info" title={loc.path}>
                          <span className="lineage-role-name">{loc.name}</span>
                          <span className="lineage-role-path">{loc.path}</span>
                        </div>
                        <div
                          className="lineage-choices"
                          role="radiogroup"
                          aria-label={`Role of ${loc.name}`}
                        >
                          {roleChoices.map((choice) => (
                            <button
                              key={choice}
                              type="button"
                              role="radio"
                              aria-checked={role === choice}
                              onClick={() => lineageStore.setLocationRole(loc.id, choice)}
                            >
                              {choice === 'origin'
                                ? 'Origin'
                                : choice === 'gallery'
                                ? 'Gallery'
                                : 'Off'}
                            </button>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          <button
            type="button"
            className="lineage-btn"
            disabled={isScanning}
            onClick={() => void lineageStore.scan(true)}
            data-tooltip="Read every gallery's photos again"
          >
            {isScanning && scanProgress !== undefined && scanProgress.total > 0
              ? `Reading ${scanProgress.done} of ${scanProgress.total}`
              : isScanning
              ? 'Reading…'
              : 'Read again'}
          </button>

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
            className="lineage-btn btn-icon"
            onClick={uiStore.closeLineage}
            aria-label="Close lineage"
            data-tooltip="Close (Esc)"
          >
            ×
          </button>
        </div>
      </header>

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

      <div className="lineage-column-headers">
        <div className="lineage-col-head">
          <span className="lineage-col-title">Origins</span>
          <span className="lineage-col-count">{visible.sources.length}</span>
        </div>
        <div className="lineage-col-head lineage-col-head-center">
          <span className="lineage-col-hint">
            {selection === undefined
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
            setIsSourcesOpen(false);
          }
        }}
      >
        {visible.sources.length === 0 && visible.galleries.length === 0 && !isScanning ? (
          <div className="lineage-empty">
            <div className="lineage-empty-title">
              {graph.sources.length === 0 && graph.galleries.length === 0
                ? 'No origins or galleries yet'
                : 'Nothing matches this filter'}
            </div>
            <p className="lineage-empty-sub">
              {graph.sources.length === 0 && graph.galleries.length === 0
                ? 'Mark the Source with your scans and shoots as an origin, and the one you export into as a gallery.'
                : 'Clear the filter, or show all folders.'}
            </p>
            <div className="lineage-empty-actions">
              {graph.sources.length === 0 && graph.galleries.length === 0 ? (
                <button
                  type="button"
                  className="lineage-btn btn-outlined"
                  onClick={() => setIsSourcesOpen(true)}
                >
                  Choose origins and galleries
                </button>
              ) : (
                <button
                  type="button"
                  className="lineage-btn btn-outlined"
                  onClick={() => {
                    setQuery('');
                    setKindFilter('all');
                    setScopeFilter('all');
                  }}
                >
                  Show all folders
                </button>
              )}
            </div>
          </div>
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
                      toggleSelection({ type: 'source', id: node.id });
                    }}
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      lineageStore.openFolderInLibrary(node.folderPath);
                    }}
                  >
                    <title>
                      {`${node.name}, ${
                        node.kind === 'digital' ? 'a digital shoot' : 'a film roll'
                      }: ${node.linkedFiles} of ${
                        node.totalFiles
                      } exported. Double-click to open it in the library`}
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
                      toggleSelection({ type: 'gallery', id: node.id });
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
                    <div className="lineage-frame-thumb">
                      <img
                        src={encodeFilePath(match.galleryFile.absolutePath)}
                        alt={match.galleryFile.name}
                        loading="lazy"
                      />
                    </div>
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

/** A folder's row: its surface, and a hit area over half of the gap to each neighbour */
const NodeSurface = ({ width }: { width: number }) => (
  <>
    <rect className="lineage-node-hit" x={0} y={-ROW_GAP / 2} width={width} height={ROW_STEP} />
    <rect className="lineage-node-bg" x={0} y={0} width={width} height={ROW_HEIGHT} rx={4} />
  </>
);

export default LineageView;
