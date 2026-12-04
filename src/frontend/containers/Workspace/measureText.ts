import { MeasureText } from 'common/workspace';

/** The weight and display font family texts on a workspace are drawn in (see `.workspace-text` in workspace.scss) */
export const TEXT_FONT_WEIGHT = 700;
export const TEXT_FONT_FAMILY = 'Bahnschrift, "Avenir Next", "Helvetica Neue", sans-serif';

let context: CanvasRenderingContext2D | undefined;

/** How wide a line of a text on a workspace is, measured in the font it is drawn in */
export const measureText: MeasureText = (line, fontSize) => {
  if (context === undefined) {
    context = document.createElement('canvas').getContext('2d')!;
  }
  context.font = `${TEXT_FONT_WEIGHT} ${fontSize}px ${TEXT_FONT_FAMILY}`;
  return context.measureText(line).width;
};
