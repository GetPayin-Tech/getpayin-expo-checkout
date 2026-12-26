import { describe, expect, it } from 'vitest';

import { billingToWire, isBillingComplete } from '../src/sheet/billingDetails';

describe('billingToWire', () => {
  /**
   * The gateway drops a block without both names, so half a name is no address at all.
   */
  it('is empty when the name does not split in two', () => {
    expect(billingToWire({ name: 'Ada', address: '1 Main St' })).toEqual({});
    expect(billingToWire({ address: '1 Main St' })).toEqual({});
  });

  it('keeps every word after the first as the surname', () => {
    expect(billingToWire({ name: 'Ada King Lovelace' })).toMatchObject({
      firstName: 'Ada',
      lastName: 'King Lovelace',
    });
  });

  it('upper-cases the country and trims the rest', () => {
    expect(
      billingToWire({
        name: 'Ada Lovelace',
        country: ' eg ',
        city: ' Cairo ',
        address: ' 1 Main St ',
        postalCode: ' 11511 ',
        state: ' Cairo Governorate ',
      }),
    ).toEqual({
      firstName: 'Ada',
      lastName: 'Lovelace',
      country: 'EG',
      state: 'Cairo Governorate',
      city: 'Cairo',
      address: '1 Main St',
      postalCode: '11511',
    });
  });

  /**
   * Left out rather than sent blank, so a skipped field is simply not sent.
   */
  it('leaves out what the payer left out', () => {
    expect(billingToWire({ name: 'Ada Lovelace', city: '   ' })).toEqual({
      firstName: 'Ada',
      lastName: 'Lovelace',
    });
  });

  it('reads a name separated by any whitespace', () => {
    expect(billingToWire({ name: '  Ada\t Lovelace ' })).toMatchObject({
      firstName: 'Ada',
      lastName: 'Lovelace',
    });
  });
});

describe('isBillingComplete', () => {
  it('needs a street and a name that splits in two', () => {
    expect(isBillingComplete({ name: 'Ada Lovelace', address: '1 Main St' })).toBe(true);
    expect(isBillingComplete({ name: 'Ada Lovelace' })).toBe(false);
    expect(isBillingComplete({ name: 'Ada', address: '1 Main St' })).toBe(false);
  });
});
