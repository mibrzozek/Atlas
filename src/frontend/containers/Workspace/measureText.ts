import { MeasureText } from 'common/workspace';

/** The weight and display font family texts on a workspace are drawn in (see `.workspace-text` in workspace.scss) */
export const TEXT_FONT_WEIGHT = 700;
export const TEXT_FONT_FAMILY = 'Bahnschrift, "Avenir Next", "Helvetica Neue", sans-serif';

/**
 * Formats an optional font family override safely for Canvas `context.font` and CSS `fontFamily`:
 * quotes multi-word single family names (like `"Franklin Gothic Medium"`) and appends the default
 * fallback stack so missing local faces never revert to 10px sans-serif.
 */
export function formatFontFamily(fontFamily?: string): string {
  const trimmed = fontFamily?.trim();
  if (trimmed === undefined || trimmed.length === 0) {
    return TEXT_FONT_FAMILY;
  }
  const hasStackOrQuotes = /[,"']/.test(trimmed);
  const quoted = hasStackOrQuotes
    ? trimmed
    : /[^A-Za-z0-9_-]/.test(trimmed)
    ? `"${trimmed.replace(/"/g, '\\"')}"`
    : trimmed;
  return `${quoted}, ${TEXT_FONT_FAMILY}`;
}

let context: CanvasRenderingContext2D | undefined;

/** How wide a line of a text on a workspace is, measured in the font it is drawn in */
export const measureText: MeasureText = (line, fontSize, fontFamily, fontWeight) => {
  if (context === undefined) {
    context = document.createElement('canvas').getContext('2d')!;
  }
  const weight = fontWeight ?? TEXT_FONT_WEIGHT;
  const family = formatFontFamily(fontFamily);
  context.font = `${weight} ${fontSize}px ${family}`;
  return context.measureText(line).width;
};
