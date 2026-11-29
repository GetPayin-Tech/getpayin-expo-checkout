/** Currencies whose amounts carry no decimals at all. */
const ZERO_DECIMAL = new Set([
  'BIF',
  'CLP',
  'DJF',
  'GNF',
  'JPY',
  'KMF',
  'KRW',
  'MGA',
  'PYG',
  'RWF',
  'UGX',
  'VND',
  'VUV',
  'XAF',
  'XOF',
  'XPF',
]);

/** Currencies whose amounts carry three. */
const THREE_DECIMAL = new Set(['BHD', 'IQD', 'JOD', 'KWD', 'LYD', 'OMR', 'TND']);

/** The symbols worth writing instead of the code. */
const SYMBOLS: Record<string, string> = {
  USD: '$',
  EUR: '€',
  GBP: '£',
  JPY: '¥',
  EGP: 'E£',
};

/** How many decimals `currency` is written with. */
export function decimalsFor(currency: string): number {
  const code = currency.trim().toUpperCase();

  if (ZERO_DECIMAL.has(code)) {
    return 0;
  }

  return THREE_DECIMAL.has(code) ? 3 : 2;
}

/**
 * `hundredths` as a whole number of the smallest unit written with `decimals`, and the
 * decimals it is written with.
 *
 * Whole numbers only, so nothing is lost to floating point. A no-decimal amount that is
 * not a whole number keeps its two decimals.
 */
function scaled(hundredths: number, decimals: number): readonly [number, number] {
  if (decimals === 3) {
    return [hundredths * 10, 3];
  }

  if (decimals === 0 && hundredths % 100 === 0) {
    return [hundredths / 100, 0];
  }

  return [hundredths, 2];
}

/** Puts a comma every three digits, which is what every currency here is written with. */
function group(whole: string): string {
  let out = '';

  for (let index = 0; index < whole.length; index += 1) {
    if (index > 0 && (whole.length - index) % 3 === 0) {
      out += ',';
    }

    out += whole[index];
  }

  return out;
}

/**
 * Writes `amountMinor` the way the payer expects to see it on a pay button.
 *
 * `amountMinor` is in hundredths whatever the currency, because that is how PayLink keeps
 * and charges every amount: ¥2,500 is 250000 and 25 KWD is 2500. Only the way it is
 * written follows the currency, with that currency's usual decimals. It is the amount
 * after any conversion, which is the only one worth showing: it is what will actually be
 * charged. Hundredths that a no-decimal currency cannot write are shown rather than
 * rounded away. A currency with no symbol of its own is written with its code, which is
 * better than a wrong symbol.
 */
export function formatAmount(amountMinor: number, currency: string): string {
  const code = currency.trim().toUpperCase();
  const truncated = Math.trunc(amountMinor);

  /*
   * An amount no number can hold is an amount no button can show. Writing it out would
   * put `$1e+.21` or `$N.aN` in front of the payer, so it is shown as nothing owed and
   * the gateway's own answer decides what is really charged.
   */
  const whole = Number.isSafeInteger(truncated) ? truncated : 0;
  const [value, decimals] = scaled(Math.abs(whole), decimalsFor(code));
  const sign = whole < 0 ? '-' : '';
  const digits = String(value).padStart(decimals + 1, '0');
  const units = digits.slice(0, digits.length - decimals);
  const fraction = decimals === 0 ? '' : `.${digits.slice(digits.length - decimals)}`;
  const grouped = group(units);
  const symbol = SYMBOLS[code];

  return symbol === undefined
    ? `${sign}${grouped}${fraction} ${code}`
    : `${sign}${symbol}${grouped}${fraction}`;
}
