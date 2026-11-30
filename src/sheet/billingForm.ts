import { billingRegionsOf } from './billingRegions';
import type { BillingRegion } from './billingRegions';
import { isBillingComplete } from './billingDetails';
import type { BillingDetails } from './billingDetails';
import type { PaymentSheetStrings } from './sheetStrings';
import { sheetStrings } from './sheetStrings';

/**
 * What the billing form is holding.
 *
 * Separate from the form that draws it: the sheet needs the answers when the payer taps
 * pay, long after the view that collected them has been drawn again.
 */
export interface BillingFields {
  /** The country the payer is billed in, as an ISO 3166-1 alpha-2 code. */
  readonly country: string;

  /** The region the payer chose, for a country that has a list of them. */
  readonly region?: string;

  /** The street address. */
  readonly address?: string;

  /** The city or town. */
  readonly city?: string;

  /** The postal or ZIP code. */
  readonly postalCode?: string;
}

/** An empty set of answers, starting on `country`. */
export function emptyBillingFields(country = 'EG'): BillingFields {
  return { country };
}

/** True where this country's region is one the charge carries. */
export function hasRegion(fields: BillingFields): boolean {
  return billingRegionsOf(fields.country).length > 0;
}

/**
 * The address as the payer has it so far, billed to `name`.
 *
 * The name comes from the card box rather than from here, because it is one of the card's
 * own rows; it is the half of this address the gateway cannot do without.
 *
 * A country with a region list always sends one: the payer who never opened the list is
 * sending the one the list opened on, which is the first.
 */
export function billingDetailsFor(fields: BillingFields, name: string | undefined): BillingDetails {
  const regions = billingRegionsOf(fields.country);
  const region = regions.length === 0 ? undefined : (fields.region ?? regions[0]?.code);

  return {
    ...(name === undefined ? {} : { name }),
    country: fields.country,
    ...(region === undefined ? {} : { state: region }),
    ...(fields.city === undefined ? {} : { city: fields.city }),
    ...(fields.address === undefined ? {} : { address: fields.address }),
    ...(fields.postalCode === undefined ? {} : { postalCode: fields.postalCode }),
  };
}

/**
 * True once the address the payer has typed is one worth charging against.
 *
 * Asked with the name from the card box, because the gateway drops an address that does
 * not carry one and the name is one of the card's own rows.
 */
export function isBillingCompleteFor(fields: BillingFields, name: string | undefined): boolean {
  return isBillingComplete(billingDetailsFor(fields, name));
}

/** One row of the billing form, as the form draws it. */
export interface BillingFormRow {
  /** Which answer the row collects. */
  readonly field: 'country' | 'address' | 'city' | 'region' | 'postalCode';

  /** What the row is called, in the sheet's own language. */
  readonly label: string;

  /** What the payer has answered so far. */
  readonly value: string;

  /** The list to choose from, for a row that is chosen rather than typed into. */
  readonly options?: readonly BillingRegion[];
}

/**
 * The rows this country's billing form asks for, in order.
 *
 * The region row is there only for a country whose region the charge carries, and the two
 * rows that are named differently from place to place are named here rather than at the
 * view: a Canadian is asked for a province, and only an American is asked for a ZIP.
 */
export function billingFormRows(
  fields: BillingFields,
  strings: PaymentSheetStrings = {},
): readonly BillingFormRow[] {
  const words = sheetStrings(strings);
  const regions = billingRegionsOf(fields.country);

  return [
    { field: 'country', label: words.country, value: fields.country },
    { field: 'address', label: words.addressLine, value: fields.address ?? '' },
    { field: 'city', label: words.city, value: fields.city ?? '' },
    ...(regions.length === 0
      ? []
      : [
          {
            field: 'region' as const,
            label: fields.country === 'CA' ? words.province : words.state,
            value: fields.region ?? regions[0]?.code ?? '',
            options: regions,
          },
        ]),
    {
      field: 'postalCode',
      label: fields.country === 'US' ? words.zip : words.postalCode,
      value: fields.postalCode ?? '',
    },
  ];
}
