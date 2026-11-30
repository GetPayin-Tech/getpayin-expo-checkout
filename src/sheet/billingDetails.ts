/**
 * The address a card is billed to, as the payer typed it.
 *
 * The gateway renders the card number and the security code and nothing else, so the token
 * it mints carries no address at all. Without this the charge goes out against the
 * placeholder address configured on the company, and that is what the issuer's address
 * check is matched against — for a payer who is sitting right there able to answer.
 *
 * Held as one value rather than six fields on the sheet because it travels as one: the
 * same address goes on the 3-D Secure enrolment and on the charge, and the two disagreeing
 * is a refusal from the directory server after the payer has already answered their bank.
 */
export interface BillingDetails {
  /** The cardholder's name, as printed on the card. */
  readonly name?: string;

  /** The billing country, as an ISO 3166-1 alpha-2 code. */
  readonly country?: string;

  /** The state, province or region, for the countries that have one. */
  readonly state?: string;

  /** The city or town. */
  readonly city?: string;

  /** The street address. */
  readonly address?: string;

  /** The postal or ZIP code. */
  readonly postalCode?: string;
}

/** A billing address under the names PayLink's SDK reads it by. */
export interface BillingWire {
  readonly firstName?: string;
  readonly lastName?: string;
  readonly country?: string;
  readonly state?: string;
  readonly city?: string;
  readonly address?: string;
  readonly postalCode?: string;
}

function trimmed(value: string | undefined): string | undefined {
  const text = (value ?? '').trim();

  return text === '' ? undefined : text;
}

/**
 * The name split the way the gateway wants it, or `undefined` when it will not split.
 *
 * Everything after the first word is the surname, which is the reading that keeps
 * "Ada King Lovelace" intact rather than dropping a name the card carries.
 */
function namesOf(name: string | undefined): readonly [string, string] | undefined {
  const parts = (name ?? '')
    .trim()
    .split(/\s+/)
    .filter((part) => part !== '');

  if (parts.length < 2) {
    return undefined;
  }

  return [parts[0] as string, parts.slice(1).join(' ')];
}

/**
 * This address under the names PayLink's SDK reads it by.
 *
 * Empty when the name is not two names: the charge ignores a block without both, so
 * sending half of one would put an address on the wire that no authorization ever sees.
 * Everything else is left out when the payer left it out, so the company's own fallbacks
 * still apply field by field.
 */
export function billingToWire(billing: BillingDetails): BillingWire {
  const names = namesOf(billing.name);

  if (names === undefined) {
    return {};
  }

  const [firstName, lastName] = names;
  const country = trimmed(billing.country);
  const state = trimmed(billing.state);
  const city = trimmed(billing.city);
  const address = trimmed(billing.address);
  const postalCode = trimmed(billing.postalCode);

  return {
    firstName,
    lastName,
    ...(country === undefined ? {} : { country: country.toUpperCase() }),
    ...(state === undefined ? {} : { state }),
    ...(city === undefined ? {} : { city }),
    ...(address === undefined ? {} : { address }),
    ...(postalCode === undefined ? {} : { postalCode }),
  };
}

/**
 * True once there is enough here to be worth charging against.
 *
 * A street and a name that splits in two. The gateway drops an address with one name on
 * it, and an address check with no street to check is only a postal code.
 */
export function isBillingComplete(billing: BillingDetails): boolean {
  return namesOf(billing.name) !== undefined && trimmed(billing.address) !== undefined;
}
