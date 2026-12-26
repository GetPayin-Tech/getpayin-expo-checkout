import { describe, expect, it } from 'vitest';

import { decimalsFor, formatAmount } from '../src/sheet/amount';

describe('decimalsFor', () => {
  it('knows the currencies written without decimals', () => {
    expect(decimalsFor('JPY')).toBe(0);
    expect(decimalsFor(' krw ')).toBe(0);
  });

  it('knows the currencies written with three', () => {
    expect(decimalsFor('KWD')).toBe(3);
  });

  it('writes everything else with two', () => {
    expect(decimalsFor('USD')).toBe(2);
    expect(decimalsFor('')).toBe(2);
  });
});

describe('formatAmount', () => {
  /**
   * GetPayIn keeps every amount in hundredths, whatever decimals the currency is written with.
   */
  it('writes hundredths as the currency is written', () => {
    expect(formatAmount(9742, 'USD')).toBe('$97.42');
    expect(formatAmount(250000, 'JPY')).toBe('¥2,500');
    expect(formatAmount(2500, 'KWD')).toBe('25.000 KWD');
  });

  it('writes a currency with no symbol by its code', () => {
    expect(formatAmount(10000, 'SAR')).toBe('100.00 SAR');
  });

  it('groups thousands', () => {
    expect(formatAmount(123456789, 'USD')).toBe('$1,234,567.89');
  });

  it('keeps the sign in front of the symbol', () => {
    expect(formatAmount(-9742, 'USD')).toBe('-$97.42');
  });

  /**
   * Rounding them away would show a payer an amount that is not the one being charged.
   */
  it('shows hundredths a no-decimal currency cannot write', () => {
    expect(formatAmount(250050, 'JPY')).toBe('¥2,500.50');
  });

  it('pads an amount smaller than one unit', () => {
    expect(formatAmount(5, 'USD')).toBe('$0.05');
    expect(formatAmount(0, 'EGP')).toBe('E£0.00');
  });

  it('reads the currency however it was written', () => {
    expect(formatAmount(100, ' egp ')).toBe('E£1.00');
  });
});

describe('an amount no button could show', () => {
  /**
   * The page could post one; writing it out would put `$1e+.21` in front of the payer.
   */
  it('is shown as nothing owed rather than as nonsense', () => {
    expect(formatAmount(1e21, 'USD')).toBe('$0.00');
    expect(formatAmount(Number.POSITIVE_INFINITY, 'USD')).toBe('$0.00');
    expect(formatAmount(Number.NaN, 'USD')).toBe('$0.00');
  });
});
