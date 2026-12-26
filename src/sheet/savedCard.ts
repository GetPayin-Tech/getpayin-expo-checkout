/** The card networks the sheet draws a logo for. */
export const CardBrand = {
  Visa: 'visa',
  Mastercard: 'mastercard',
  Amex: 'amex',
  Discover: 'discover',
  UnionPay: 'unionPay',
  Mada: 'mada',

  /** A network with no logo of its own here. */
  Unknown: 'unknown',
} as const;

/** Union of the {@link CardBrand} values. */
export type CardBrandName = (typeof CardBrand)[keyof typeof CardBrand];

/** What to call a brand in text, for a screen reader and for a card with no logo. */
const BRAND_LABELS: Record<CardBrandName, string> = {
  [CardBrand.Visa]: 'Visa',
  [CardBrand.Mastercard]: 'Mastercard',
  [CardBrand.Amex]: 'American Express',
  [CardBrand.Discover]: 'Discover',
  [CardBrand.UnionPay]: 'UnionPay',
  [CardBrand.Mada]: 'Mada',
  [CardBrand.Unknown]: 'Card',
};

/** The gateway's spellings for each network, collapsed to one form. */
const BRAND_NAMES: Record<string, CardBrandName> = {
  visa: CardBrand.Visa,
  mastercard: CardBrand.Mastercard,
  mc: CardBrand.Mastercard,
  master: CardBrand.Mastercard,
  amex: CardBrand.Amex,
  americanexpress: CardBrand.Amex,
  discover: CardBrand.Discover,
  unionpay: CardBrand.UnionPay,
  cup: CardBrand.UnionPay,
  mada: CardBrand.Mada,
};

/** What to call `brand` in text, with a card that names none still reading as a card. */
export function cardBrandLabel(brand: CardBrandName | undefined): string {
  return BRAND_LABELS[brand ?? CardBrand.Unknown] ?? BRAND_LABELS[CardBrand.Unknown];
}

/** The brand a gateway's name for it means, or `unknown`. */
export function cardBrandFromName(name: string | undefined): CardBrandName {
  const wanted = (name ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\s_-]/g, '');

  return BRAND_NAMES[wanted] ?? CardBrand.Unknown;
}

/**
 * A card the payer has already used, as your own backend remembers it.
 *
 * A token never reaches the app in either direction: a card is vaulted by a payment
 * created with `tokenize: true`, your server keeps what comes back on the
 * `card_token.created` webhook, and charging one is a call your server makes with your
 * hash token. The sheet only shows what you hand it and tells you which one the payer
 * picked.
 */
export interface SavedCard {
  /** Your own identifier for the vaulted card. The sheet hands it back, nothing more. */
  readonly id: string;

  /** The last four digits, which is all the payer needs to tell two cards apart. */
  readonly last4: string;

  /** The network, for the logo beside it. */
  readonly brand?: CardBrandName;

  /** Expiry month, when you have it, for an "expired" hint. */
  readonly expiryMonth?: number;

  /** Expiry year, when you have it. */
  readonly expiryYear?: number;

  /** Text shown instead of the brand name, for a card the payer named themselves. */
  readonly label?: string;
}

/** True when the card can no longer be charged, so the sheet can grey it out. */
export function hasCardExpired(card: SavedCard, now = new Date()): boolean {
  const { expiryMonth: month, expiryYear: year } = card;

  if (month === undefined || year === undefined) {
    return false;
  }

  const endOfMonth = new Date(year, month, 1);
  const thisMonth = new Date(now.getFullYear(), now.getMonth(), 1);

  return endOfMonth.getTime() <= thisMonth.getTime();
}

/**
 * A wallet the sheet can offer.
 *
 * One per payment: a charge is booked under the first wallet its capture context offered,
 * not the one the payer picked, so GetPayIn refuses a context that carries two.
 */
export const PaymentWallet = {
  /** Apple Pay. Needs your origin verified with Apple before it renders. */
  ApplePay: 'APPLEPAY',

  /** Google Pay. Available to any company that sells it. */
  GooglePay: 'GOOGLEPAY',
} as const;

/** Union of the {@link PaymentWallet} values. */
export type PaymentWalletName = (typeof PaymentWallet)[keyof typeof PaymentWallet];

/** The platform each wallet belongs on. */
const WALLET_PLATFORMS: Record<PaymentWalletName, string> = {
  [PaymentWallet.ApplePay]: 'ios',
  [PaymentWallet.GooglePay]: 'android',
};

/** The one wallet worth offering on `platform`, or `undefined` when none of `wanted` belongs. */
export function walletForPlatform(
  platform: string,
  wanted: readonly PaymentWalletName[],
): PaymentWalletName | undefined {
  return wanted.find((wallet) => WALLET_PLATFORMS[wallet] === platform);
}
