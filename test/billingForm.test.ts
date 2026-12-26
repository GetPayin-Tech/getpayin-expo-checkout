import { describe, expect, it } from 'vitest';

import {
  billingDetailsFor,
  billingFormRows,
  emptyBillingFields,
  hasRegion,
  isBillingCompleteFor,
} from '../src/sheet/billingForm';
import { defaultBillingCountries } from '../src/sheet/billingCountries';
import { billingRegionsOf } from '../src/sheet/billingRegions';
import { sheetStrings } from '../src/sheet/sheetStrings';

describe('billingRegionsOf', () => {
  /**
   * GetPayIn reads a state for the US and a province for Canada, and drops the rest.
   */
  it('has a list for the two countries whose regions the charge carries', () => {
    expect(billingRegionsOf('US').length).toBeGreaterThan(50);
    expect(billingRegionsOf('CA')).toHaveLength(13);
    expect(billingRegionsOf('EG')).toEqual([]);
  });
});

describe('defaultBillingCountries', () => {
  it('offers the set the dashboard offers, each with a code the charge can carry', () => {
    expect(defaultBillingCountries.length).toBeGreaterThan(150);

    for (const country of defaultBillingCountries) {
      expect(country.code).toMatch(/^[A-Z]{2}$/);
      expect(country.name).not.toBe('');
    }
  });

  it('names no country twice', () => {
    const codes = defaultBillingCountries.map((country) => country.code);

    expect(new Set(codes).size).toBe(codes.length);
  });
});

describe('billingDetailsFor', () => {
  it('bills the address to the name the card box collected', () => {
    const details = billingDetailsFor(
      { country: 'EG', city: 'Cairo', address: '1 Main St', postalCode: '11511' },
      'Ada Lovelace',
    );

    expect(details).toEqual({
      name: 'Ada Lovelace',
      country: 'EG',
      city: 'Cairo',
      address: '1 Main St',
      postalCode: '11511',
    });
  });

  /**
   * A payer who never opened the list is sending the one the list opened on.
   */
  it('sends the region the list opened on when the payer chose none', () => {
    expect(billingDetailsFor({ country: 'CA' }, 'Ada Lovelace').state).toBe(
      billingRegionsOf('CA')[0]?.code,
    );
  });

  it('sends the region the payer chose', () => {
    expect(billingDetailsFor({ country: 'US', region: 'NY' }, 'Ada Lovelace').state).toBe('NY');
  });

  it('sends no region for a country whose region the charge drops', () => {
    expect(
      billingDetailsFor({ country: 'EG', region: 'XX' }, 'Ada Lovelace').state,
    ).toBeUndefined();
  });

  it('starts empty on the country it was opened for', () => {
    expect(emptyBillingFields()).toEqual({ country: 'EG' });
    expect(emptyBillingFields('US').country).toBe('US');
    expect(hasRegion(emptyBillingFields('US'))).toBe(true);
    expect(hasRegion(emptyBillingFields())).toBe(false);
  });
});

describe('billingFormRows', () => {
  it('asks for a country, a street, a city and a postal code', () => {
    const rows = billingFormRows({ country: 'EG' });

    expect(rows.map((row) => row.field)).toEqual(['country', 'address', 'city', 'postalCode']);
  });

  it('asks for a region only where the charge carries one', () => {
    expect(billingFormRows({ country: 'US' }).map((row) => row.field)).toContain('region');
    expect(billingFormRows({ country: 'EG' }).map((row) => row.field)).not.toContain('region');
  });

  /**
   * A Canadian is not asked for a state, and only an American is asked for a ZIP.
   */
  it('names the two rows that are named differently from place to place', () => {
    const words = sheetStrings();
    const canadian = billingFormRows({ country: 'CA' });
    const american = billingFormRows({ country: 'US' });

    expect(canadian.find((row) => row.field === 'region')?.label).toBe(words.province);
    expect(american.find((row) => row.field === 'region')?.label).toBe(words.state);
    expect(american.find((row) => row.field === 'postalCode')?.label).toBe(words.zip);
    expect(canadian.find((row) => row.field === 'postalCode')?.label).toBe(words.postalCode);
  });

  it('carries the list a chosen row is chosen from', () => {
    const region = billingFormRows({ country: 'CA' }).find((row) => row.field === 'region');

    expect(region?.options).toBe(billingRegionsOf('CA'));
    expect(region?.value).toBe(billingRegionsOf('CA')[0]?.code);
  });

  it('says what the payer has answered so far', () => {
    const rows = billingFormRows({ country: 'EG', city: 'Cairo', address: '1 Main St' });

    expect(rows.find((row) => row.field === 'city')?.value).toBe('Cairo');
    expect(rows.find((row) => row.field === 'postalCode')?.value).toBe('');
  });

  it('says every row in the sheet’s own language', () => {
    const rows = billingFormRows({ country: 'EG' }, { city: 'Ville' });

    expect(rows.find((row) => row.field === 'city')?.label).toBe('Ville');
  });
});

describe('isBillingCompleteFor', () => {
  /**
   * The gateway drops an address that does not carry a name, and the name is one of the
   * card's own rows, so the two halves are judged together.
   */
  it('needs the street the payer typed and the name the card box collected', () => {
    const typed = { country: 'EG', address: '1 Main St' };

    expect(isBillingCompleteFor(typed, 'Ada Lovelace')).toBe(true);
    expect(isBillingCompleteFor(typed, 'Ada')).toBe(false);
    expect(isBillingCompleteFor(typed, undefined)).toBe(false);
    expect(isBillingCompleteFor({ country: 'EG' }, 'Ada Lovelace')).toBe(false);
  });
});
