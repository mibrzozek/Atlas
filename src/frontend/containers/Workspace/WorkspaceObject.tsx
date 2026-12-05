import React, { memo, useEffect, useLayoutEffect, useRef, useState } from 'react';

import { encodeFilePath } from 'common/fs';
import { borderInsets, Crop, cropOf, innerImageRect } from 'common/crop';
import { getSharpSize, OPAQUE_FORMATS, steppedSharpSize } from 'common/sharp-size';
import {
  TEXT_LINE_HEIGHT,
  WorkspaceImageItem,
  WorkspaceItem,
  WorkspaceTextItem,
} from 'common/workspace';
import { sharpImages } from '../../image/SharpImages';
import { WorkspaceImageSource } from '../../stores/WorkspaceStore';
import { formatFontFamily, TEXT_FONT_WEIGHT } from './measureText';

/** How long a size has to hold before the image is drawn sharp at it, in ms */
const SHARP_DELAY = 100;
/** A picture up to this wide is kept when a smaller one would do: zooming out a little, nothing is loaded */
const MAX_KEPT_WIDTH = 3000;

interface FrameProps {
  item: WorkspaceItem;
  /** The zoom the camera came to rest at: how many screen pixels one unit of the workspace is */
  zoom: number;
  isSelected: boolean;
  /** The colour of a text (`textInk`): its own, or the one that reads on the paper under it */
  ink?: string;
}

/**
 * Something on the workspace, where it is: an image, a text or a background. While it is dragged or sized,
 * `WorkspaceSurface` moves it in the page directly; that also draws the ring around it when it is selected.
 */
const WorkspaceObject = memo(function WorkspaceObject(
  props: FrameProps & { source: WorkspaceImageSource | undefined },
) {
  const { item, zoom, isSelected, source, ink } = props;
  const element = useRef<HTMLDivElement>(null);

  // Drawn at its new place: the offset of the drag is done with, in the same frame
  useLayoutEffect(() => {
    element.current?.style.removeProperty('transform');
  }, [item.x, item.y]);

  return (
    <div
      ref={element}
      className={`workspace-object workspace-${item.kind}`}
      data-id={item.id}
      // Its picture is on the canvas under it until it is here: seen through it meanwhile
      data-opaque={source !== undefined && OPAQUE_FORMATS.has(source.file.extension)}
      aria-selected={isSelected}
      style={{
        left: item.x,
        top: item.y,
        width: item.width,
        height: item.height,
        background:
          item.kind === 'image' && item.border !== undefined ? item.border.color : undefined,
      }}
    >
      {item.kind === 'image' ? (
        <WorkspaceImage item={item} source={source} zoom={zoom} />
      ) : item.kind === 'text' ? (
        <WorkspaceText item={item} ink={ink} />
      ) : (
        // A background is its colour
        <div className="workspace-paper" style={{ background: item.color }} />
      )}
    </div>
  );
});

export default WorkspaceObject;

/**
 * Where the whole photo lies in a frame that shows the part `crop` of it, as a style: the frame cuts off
 * the rest
 */
export function photoInFrame(crop: Crop): React.CSSProperties {
  return {
    left: `${(-crop.x / crop.width) * 100}%`,
    top: `${(-crop.y / crop.height) * 100}%`,
    width: `${100 / crop.width}%`,
    height: `${100 / crop.height}%`,
  };
}

/** An image, the part of its photo it shows (`cropOf`), with as many pixels as it takes up on the screen */
function WorkspaceImage(props: {
  item: WorkspaceImageItem;
  source: WorkspaceImageSource | undefined;
  zoom: number;
}) {
  const { item, source, zoom } = props;
  const crop = cropOf(item);
  const inner = innerImageRect(item);
  // As sharp as the whole photo is large on the screen: a small part of it is shown large
  const sharpSrc = useSharpSource(
    source,
    (inner.width / crop.width) * zoom,
    (inner.height / crop.height) * zoom,
  );
  const src = sharpSrc ?? source?.src;
  // Broken for this source only: a thumbnail that was not made yet, or a sharp one, may still come
  const [brokenSrc, setBrokenSrc] = useState<string>();
  if (source === undefined) {
    return null;
  }
  const { topBottom, sides } = borderInsets(item);
  // Percentages scale smoothly in place while the outer frame is dragged to another size
  const insetStyle =
    item.border !== undefined
      ? {
          left: `${(sides / item.width) * 100}%`,
          right: `${(sides / item.width) * 100}%`,
          top: `${(topBottom / item.height) * 100}%`,
          bottom: `${(topBottom / item.height) * 100}%`,
        }
      : undefined;
  const isBroken = brokenSrc !== undefined && brokenSrc === src;
  return isBroken ? (
    <span className="workspace-image-name">{source.name}</span>
  ) : (
    <div className="workspace-image-crop" style={insetStyle}>
      <img
        src={src}
        alt={source.name}
        style={photoInFrame(crop)}
        decoding="async"
        draggable={false}
        onError={() => setBrokenSrc(src)}
      />
    </div>
  );
}

/** A text, in the letters it was measured in (`measureText`), so that its frame fits around it */
function WorkspaceText({ item, ink }: { item: WorkspaceTextItem; ink?: string }): JSX.Element {
  const shadow =
    item.shadow === false
      ? 'none'
      : `0 ${Math.max(1, item.fontSize * 0.04)}px ${Math.max(
          2,
          item.fontSize * 0.22,
        )}px rgba(0, 0, 0, 0.55)`;
  return (
    <span
      style={{
        fontSize: item.fontSize,
        fontFamily: item.fontFamily !== undefined ? formatFontFamily(item.fontFamily) : undefined,
        fontWeight: item.fontWeight ?? TEXT_FONT_WEIGHT,
        lineHeight: TEXT_LINE_HEIGHT,
        color: ink,
        textShadow: shadow,
      }}
    >
      {item.text}
    </span>
  );
}

/**
 * The image drawn with as many pixels as it covers on the screen, when its thumbnail has fewer: drawn at
 * the next of a few sizes in the background by the workers of `SharpImages`, and from the size of the image
 * itself on, the file itself. Only swapped in once it is decoded, so that it never blinks; until then, and
 * when it becomes small again, the thumbnail. One that was drawn before is there from the start.
 */
export function useSharpSource(
  source: WorkspaceImageSource | undefined,
  screenWidth: number,
  screenHeight: number,
): string | undefined {
  const needed =
    source !== undefined
      ? getSharpSize(source.file, screenWidth, screenHeight, 'cover', window.devicePixelRatio)
      : undefined;
  const size = needed !== undefined ? steppedSharpSize(source!.file, needed) : undefined;
  const fileId = source?.file.id;
  const [last, setSharp] = useState<{ fileId: string; src: string; width: number } | undefined>(
    () => {
      const src = size !== undefined ? sharpImages.peek(fileId!, size) : undefined;
      return src !== undefined ? { fileId: fileId!, src, width: size!.width } : undefined;
    },
  );
  // Not the one of another image: the crop goes on to the next with the same element
  const sharp = last?.fileId === fileId ? last : undefined;
  const isFullSize = size !== undefined && size.width >= source!.file.width;
  const sizeKey =
    size === undefined ? 'thumbnail' : isFullSize ? 'full' : `${size.width}x${size.height}`;

  useEffect(() => {
    if (source === undefined || size === undefined) {
      // Small again: the thumbnail, and the large picture can be let go of
      setSharp(undefined);
      return;
    }
    if (sharp !== undefined && sharp.width >= size.width && sharp.width <= MAX_KEPT_WIDTH) {
      return;
    }
    let isWanted = true;
    let cancel = () => undefined as void;
    // Only once the size holds for a moment: while a slider of Arrange moves, sizes change in every frame
    const timer = setTimeout(() => {
      const request = isFullSize
        ? {
            promise: Promise.resolve(encodeFilePath(source.file.absolutePath)),
            cancel: () => undefined,
          }
        : sharpImages.request(source.file, size);
      cancel = request.cancel;
      request.promise
        .then(async (url) => {
          const preload = new Image();
          preload.src = url;
          await preload.decode();
          if (isWanted) {
            setSharp({ fileId: source.file.id, src: url, width: size.width });
          }
        })
        .catch(() => undefined); // the thumbnail stays
    }, SHARP_DELAY);
    return () => {
      isWanted = false;
      clearTimeout(timer);
      cancel();
    };
    // Only when the size it needs changes, not with every new object for the same size
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source, sizeKey]);

  return sharp?.src;
}
