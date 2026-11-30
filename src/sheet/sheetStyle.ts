/**
 * How the payment sheet is drawn, on both sides of the web view boundary.
 *
 * The card box is rendered by the page and everything around it by React Native, so the
 * two have to agree on the same few values or the seam shows. They are defined once here
 * and handed to the page as CSS custom properties.
 */
export interface PaymentSheetStyle {
  /** The sheet's own background. */
  readonly background?: string;

  /** The background of a row or a box on the sheet. */
  readonly surface?: string;

  /** The line around an unselected row. */
  readonly border?: string;

  /** The line around the row the payer picked. */
  readonly selectedBorder?: string;

  /** Ordinary text. */
  readonly text?: string;

  /** Secondary text: section labels, the second line of a row. */
  readonly mutedText?: string;

  /** Placeholder text inside an input. */
  readonly placeholder?: string;

  /** Error text and an invalid field's border. */
  readonly danger?: string;

  /** The pay button and the selected row's accent. */
  readonly accent?: string;

  /** Text on the pay button. */
  readonly accentText?: string;

  /** The corner radius shared by rows, boxes and the pay button. */
  readonly radius?: number;

  /** The height of a payment-method row. */
  readonly rowHeight?: number;
}

/** The sheet's own look. */
export const defaultSheetStyle: Required<PaymentSheetStyle> = {
  background: '#FFFFFF',
  surface: '#FFFFFF',
  border: '#E6E6E6',
  selectedBorder: '#0570DE',
  text: '#30313D',
  mutedText: '#6D6E78',
  placeholder: '#A3ACB9',
  danger: '#DF1B41',
  accent: '#0570DE',
  accentText: '#FFFFFF',
  radius: 8,
  rowHeight: 56,
};

/** The look a sheet is drawn with, with anything the integrator left out filled in. */
export function sheetStyle(style: PaymentSheetStyle = {}): Required<PaymentSheetStyle> {
  return { ...defaultSheetStyle, ...style };
}

/**
 * The values the page needs, as CSS custom properties.
 *
 * Only the few the card box itself is drawn with. Everything else on the sheet is drawn
 * on this side, where it needs no crossing.
 */
export function styleCssVariables(style: PaymentSheetStyle = {}): Record<string, string> {
  const whole = sheetStyle(style);

  return {
    border: whole.border,
    danger: whole.danger,
    placeholder: whole.placeholder,
    text: whole.text,
    surface: whole.surface,
    radius: `${whole.radius}px`,
    rowHeight: `${whole.rowHeight}px`,
  };
}
