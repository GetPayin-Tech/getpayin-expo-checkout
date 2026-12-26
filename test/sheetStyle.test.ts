import { describe, expect, it } from 'vitest';

import { defaultSheetStyle, sheetStyle, styleCssVariables } from '../src/sheet/sheetStyle';
import { defaultSheetStrings, sheetStrings } from '../src/sheet/sheetStrings';

describe('sheetStyle', () => {
  it('fills in everything the integrator left out', () => {
    expect(sheetStyle({ accent: '#112233' })).toEqual({
      ...defaultSheetStyle,
      accent: '#112233',
    });
    expect(sheetStyle()).toEqual(defaultSheetStyle);
  });
});

describe('styleCssVariables', () => {
  /**
   * The card box is drawn by the page and everything around it on this side, so the two
   * have to agree on these few values or the seam shows.
   */
  it('hands the page the values the card box is drawn with', () => {
    expect(styleCssVariables()).toEqual({
      border: '#E6E6E6',
      danger: '#DF1B41',
      placeholder: '#A3ACB9',
      text: '#30313D',
      surface: '#FFFFFF',
      radius: '8px',
      rowHeight: '56px',
    });
  });

  it('writes the sizes the way CSS reads them', () => {
    expect(styleCssVariables({ radius: 0, rowHeight: 44 })).toMatchObject({
      radius: '0px',
      rowHeight: '44px',
    });
  });

  /** Everything else on the sheet is drawn on this side, where it needs no crossing. */
  it('hands over nothing the page has no use for', () => {
    expect(styleCssVariables({ accent: '#112233' })).not.toHaveProperty('accent');
  });
});

describe('sheetStrings', () => {
  it('fills in every word the integrator left out', () => {
    expect(sheetStrings({ pay: 'Payer' }).pay).toBe('Payer');
    expect(sheetStrings({ pay: 'Payer' }).close).toBe(defaultSheetStrings.close);
    expect(sheetStrings()).toEqual(defaultSheetStrings);
  });

  it('says nothing to a payer that it has no word for', () => {
    for (const word of Object.values(defaultSheetStrings)) {
      expect(word).not.toBe('');
    }
  });
});
