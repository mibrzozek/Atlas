import { MeasureText, WorkspaceTextItem } from 'common/workspace';

/** The weight of a text on a workspace without one of its own */
export const TEXT_FONT_WEIGHT = 600;

/** How the Director's title cards and captions are set, where nothing else was asked for */
export const CARD_TEXT = {
  fontFamily: 'Bahnschrift, "Avenir Next", "Helvetica Neue", sans-serif',
  fontWeight: 700,
  shadow: true,
} as const;

/**
 * The letters of a text, as CSS and a canvas take them: its own font (the name of one, or a list), with the
 * app's after it for where it is not installed, or else the app's
 */
export function fontFamilyOf({ fontFamily }: Pick<WorkspaceTextItem, 'fontFamily'>): string {
  const usual = getComputedStyle(document.body).fontFamily || 'sans-serif';
  if (fontFamily === undefined) {
    return usual;
  }
  const isList = /[,"']/.test(fontFamily);
  return `${isList ? fontFamily : `"${fontFamily}"`}, ${usual}`;
}

/** The soft shadow behind a text that has one, for letters of a size: how far down and how blurred */
export const textShadowOf = ({ shadow }: Pick<WorkspaceTextItem, 'shadow'>, fontSize: number) =>
  shadow === true
    ? {
        down: Math.max(1, fontSize * 0.04),
        blur: Math.max(2, fontSize * 0.22),
        color: 'rgba(0, 0, 0, 0.55)',
      }
    : undefined;

let context: CanvasRenderingContext2D | undefined;

/** How wide a line of a text on a workspace is, measured in the font it is drawn in */
export const measureText: MeasureText = (line, fontSize, fontFamily, fontWeight) => {
  if (context === undefined) {
    context = document.createElement('canvas').getContext('2d')!;
  }
  context.font = `${fontWeight ?? TEXT_FONT_WEIGHT} ${fontSize}px ${fontFamilyOf({ fontFamily })}`;
  return context.measureText(line).width;
};
