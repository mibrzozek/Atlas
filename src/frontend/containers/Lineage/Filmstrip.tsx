import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

import { LineageMatch } from 'common/lineage';
import { IconSet } from 'widgets';
import { useStore } from '../../contexts/StoreContext';

/** How fast hovering an arrow glides the strip along, in pixels per millisecond */
const GLIDE_SPEED = 0.6;

/**
 * The traced exports in a row, each from its thumbnail. An arrow at either end shows there is more that
 * way: hovering it glides there, a click goes a page. Both arrows keep their room when hidden, so nothing moves.
 */
const Filmstrip = ({
  matches,
  current,
  onOpen,
}: {
  matches: readonly LineageMatch[];
  /** The frame shown large, if any */
  current: number | undefined;
  onOpen: (index: number) => void;
}) => {
  const strip = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState({ left: false, right: false });
  const [loadedIds, setLoadedIds] = useState<ReadonlySet<string>>(() => new Set());

  useEffect(() => {
    const root = strip.current;
    if (root === null) {
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        const newlyVisible: string[] = [];
        for (const entry of entries) {
          if (entry.isIntersecting) {
            const fileId = (entry.target as HTMLElement).dataset.fileId;
            if (fileId !== undefined) {
              newlyVisible.push(fileId);
            }
            observer.unobserve(entry.target);
          }
        }
        if (newlyVisible.length > 0) {
          setLoadedIds((prev) => {
            if (newlyVisible.every((id) => prev.has(id))) {
              return prev;
            }
            const next = new Set(prev);
            for (const id of newlyVisible) {
              next.add(id);
            }
            return next;
          });
        }
      },
      { root, rootMargin: '0px 240px' },
    );
    for (const child of Array.from(root.children)) {
      observer.observe(child);
    }
    return () => observer.disconnect();
  }, [matches]);

  const measure = useCallback(() => {
    const el = strip.current;
    if (el === null) {
      return;
    }
    const left = el.scrollLeft > 1;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
    setRoom((was) => (was.left === left && was.right === right ? was : { left, right }));
  }, []);

  useLayoutEffect(() => {
    measure();
    const el = strip.current;
    if (el === null) {
      return;
    }
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [measure, matches]);

  // The frame shown large stays in view while stepping through them
  useEffect(() => {
    if (current !== undefined) {
      strip.current?.children
        .item(current)
        ?.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
    }
  }, [current]);

  const glide = useRef<number>();
  const stopGlide = useCallback(() => {
    if (glide.current !== undefined) {
      cancelAnimationFrame(glide.current);
      glide.current = undefined;
    }
  }, []);
  const startGlide = (direction: -1 | 1) => {
    stopGlide();
    let last = performance.now();
    const step = (now: number) => {
      const el = strip.current;
      if (el === null) {
        return;
      }
      el.scrollLeft += direction * (now - last) * GLIDE_SPEED;
      last = now;
      const isAtEnd =
        direction < 0 ? el.scrollLeft <= 0 : el.scrollLeft + el.clientWidth >= el.scrollWidth;
      // A hidden arrow gets no mouseleave: the end stops the glide
      glide.current = isAtEnd ? undefined : requestAnimationFrame(step);
    };
    glide.current = requestAnimationFrame(step);
  };
  useEffect(() => stopGlide, [stopGlide]);

  const page = (direction: -1 | 1) => {
    const el = strip.current;
    el?.scrollBy({ left: direction * el.clientWidth * 0.8, behavior: 'smooth' });
  };

  const arrow = (direction: -1 | 1) => {
    const isShown = direction < 0 ? room.left : room.right;
    return (
      <button
        type="button"
        className="lineage-filmstrip-arrow"
        data-shown={isShown}
        tabIndex={isShown ? 0 : -1}
        aria-hidden={!isShown}
        aria-label={direction < 0 ? 'Earlier frames' : 'Later frames'}
        onMouseEnter={() => startGlide(direction)}
        onMouseLeave={stopGlide}
        onClick={() => page(direction)}
      >
        {direction < 0 ? IconSet.ARROW_LEFT : IconSet.ARROW_RIGHT}
      </button>
    );
  };

  return (
    <div className="lineage-filmstrip">
      {arrow(-1)}
      <div
        ref={strip}
        className="lineage-filmstrip-frames"
        onScroll={measure}
        onWheel={(e) => {
          // The strip only goes sideways: a mouse wheel moves it along
          if (strip.current !== null && Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
            strip.current.scrollLeft += e.deltaY;
          }
        }}
      >
        {matches.map((match, index) => (
          <button
            key={`${match.sourceFile.id}::${match.galleryFile.id}`}
            type="button"
            className="lineage-frame-tile"
            data-file-id={match.galleryFile.id}
            aria-current={index === current}
            data-tooltip={`Show ${match.galleryFile.name} large, beside its original`}
            onClick={() => onOpen(index)}
          >
            <FrameThumb
              fileId={match.galleryFile.id}
              name={match.galleryFile.name}
              isVisible={loadedIds.has(match.galleryFile.id)}
            />
            <div className="lineage-frame-labels">
              <span className="lineage-frame-export">{match.galleryFile.name}</span>
              <span className="lineage-frame-source">from {match.sourceFile.name}</span>
            </div>
          </button>
        ))}
      </div>
      {arrow(1)}
    </div>
  );
};

/** An export in the strip, shown from its thumbnail once that is ready */
const FrameThumb = ({
  fileId,
  name,
  isVisible,
}: {
  fileId: string;
  name: string;
  isVisible: boolean;
}) => {
  const { lineageStore } = useStore();
  const [src, setSrc] = useState<string>();
  useEffect(() => {
    if (!isVisible) {
      return;
    }
    let isCurrent = true;
    void lineageStore.frameSrc(fileId).then((found) => {
      if (isCurrent) {
        setSrc(found);
      }
    });
    return () => {
      isCurrent = false;
    };
  }, [fileId, isVisible, lineageStore]);
  return (
    <div className="lineage-frame-thumb">
      {src !== undefined && <img src={src} alt={name} decoding="async" />}
    </div>
  );
};

export default Filmstrip;
