import React, { useEffect, useRef, useState } from 'react';

import { LineageFolderNode, LineageMatch } from 'common/lineage';
import { IconSet } from 'widgets';
import { useStore } from '../../contexts/StoreContext';

/**
 * A traced export shown large beside the original it came from, over the graph, so the graph and the strip
 * keep their place. The arrow keys step through the strip; Esc (handled by Lineage) closes it.
 */
const FramePreview = ({
  matches,
  index,
  sourceOf,
  galleryOf,
  onStep,
  onClose,
}: {
  matches: readonly LineageMatch[];
  index: number;
  sourceOf: (match: LineageMatch) => LineageFolderNode | undefined;
  galleryOf: (match: LineageMatch) => LineageFolderNode | undefined;
  onStep: (index: number) => void;
  onClose: () => void;
}) => {
  const { lineageStore, uiStore } = useStore();
  const match = matches[index];
  const roll = sourceOf(match);
  const gallery = galleryOf(match);
  const hasPrevious = index > 0;
  const hasNext = index < matches.length - 1;

  const self = useRef<HTMLElement>(null);
  useEffect(() => self.current?.focus({ preventScroll: true }), []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || uiStore.isLineageSettingsOpen) {
        return;
      }
      const target = e.target;
      if (
        target instanceof HTMLElement &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.key === 'ArrowLeft' && hasPrevious) {
        onStep(index - 1);
      } else if (e.key === 'ArrowRight' && hasNext) {
        onStep(index + 1);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [index, hasPrevious, hasNext, onStep, uiStore]);

  return (
    <section ref={self} className="lineage-preview" aria-label="Frame preview" tabIndex={-1}>
      <header className="lineage-preview-header">
        <span className="lineage-preview-title">{match.galleryFile.name}</span>
        <span className="lineage-preview-count">
          {index + 1} of {matches.length}
        </span>
        <div className="lineage-preview-actions">
          <button
            type="button"
            className="lineage-btn btn-icon"
            disabled={!hasPrevious}
            onClick={() => onStep(index - 1)}
            aria-label="Previous frame"
            data-tooltip="Previous frame (←)"
          >
            {IconSet.ARROW_LEFT}
          </button>
          <button
            type="button"
            className="lineage-btn btn-icon"
            disabled={!hasNext}
            onClick={() => onStep(index + 1)}
            aria-label="Next frame"
            data-tooltip="Next frame (→)"
          >
            {IconSet.ARROW_RIGHT}
          </button>
          {roll !== undefined && (
            <button
              type="button"
              className="lineage-btn btn-outlined"
              onClick={() => lineageStore.openFolderInLibrary(roll, match.sourceFile.id)}
              data-tooltip="Open its roll in the library, with the original selected"
            >
              Show in roll
            </button>
          )}
          <button
            type="button"
            className="lineage-btn btn-icon"
            onClick={onClose}
            aria-label="Close preview"
            data-tooltip="Close preview (Esc)"
          >
            ×
          </button>
        </div>
      </header>

      <div className="lineage-preview-pair">
        <figure className="lineage-preview-figure">
          <PreviewImage
            key={match.galleryFile.id}
            fileId={match.galleryFile.id}
            name={match.galleryFile.name}
          />
          <figcaption>
            <span className="lineage-preview-name">Export</span>
            <span>in {gallery?.name ?? 'its gallery'}</span>
          </figcaption>
        </figure>
        <figure className="lineage-preview-figure">
          <PreviewImage
            key={match.sourceFile.id}
            fileId={match.sourceFile.id}
            name={match.sourceFile.name}
          />
          <figcaption>
            <span className="lineage-preview-name">{match.sourceFile.name}</span>
            <span>original in {roll?.name ?? 'its roll'}</span>
          </figcaption>
        </figure>
      </div>
    </section>
  );
};

/** The thumbnail at once, then the file itself over it when the browser can show it */
const PreviewImage = ({ fileId, name }: { fileId: string; name: string }) => {
  const { lineageStore } = useStore();
  const [thumbnail, setThumbnail] = useState<string>();
  const [full, setFull] = useState<string>();
  const [isFullShown, setIsFullShown] = useState(false);
  useEffect(() => {
    let isCurrent = true;
    void lineageStore.frameSrc(fileId).then((src) => {
      if (isCurrent) {
        setThumbnail(src);
      }
    });
    void lineageStore.previewSrc(fileId).then((src) => {
      if (isCurrent) {
        setFull(src);
      }
    });
    return () => {
      isCurrent = false;
    };
  }, [fileId, lineageStore]);
  return (
    <div className="lineage-preview-image">
      {thumbnail !== undefined && <img src={thumbnail} alt={full === undefined ? name : ''} />}
      {full !== undefined && full !== thumbnail && (
        <img
          src={full}
          alt={name}
          decoding="async"
          data-shown={isFullShown}
          onLoad={() => setIsFullShown(true)}
        />
      )}
    </div>
  );
};

export default FramePreview;
