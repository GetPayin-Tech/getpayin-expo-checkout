import { describe, expect, it } from 'vitest';

import {
  CardBrand,
  PaymentWallet,
  cardBrandFromName,
  cardBrandLabel,
  hasCardExpired,
  walletForPlatform,
} from '../src/sheet/savedCard';

describe('cardBrandFromName', () => {
  it('reads the gateway’s spellings', () => {
    expect(cardBrandFromName('VISA')).toBe(CardBrand.Visa);
    expect(cardBrandFromName('master-card')).toBe(CardBrand.Mastercard);
    expect(cardBrandFromName('American Express')).toBe(CardBrand.Amex);
    expect(cardBrandFromName('cup')).toBe(CardBrand.UnionPay);
    expect(cardBrandFromName('mada')).toBe(CardBrand.Mada);
  });

  it('is unknown for a network with no logo here', () => {
    expect(cardBrandFromName('jcb')).toBe(CardBrand.Unknown);
    expect(cardBrandFromName(undefined)).toBe(CardBrand.Unknown);
  });

  it('names every brand in text', () => {
    expect(cardBrandLabel(CardBrand.Amex)).toBe('American Express');
    expect(cardBrandLabel(CardBrand.Unknown)).toBe('Card');
  });
});

describe('hasCardExpired', () => {
  const now = new Date(2026, 10, 30);

  it('is false for a card with no expiry to judge', () => {
    expect(hasCardExpired({ id: 'pm_1', last4: '7492' }, now)).toBe(false);
    expect(hasCardExpired({ id: 'pm_1', last4: '7492', expiryYear: 2026 }, now)).toBe(false);
  });

  /* A card is good to the last day of its month, which is what the networks mean by it. */
  it('is false in the card’s own expiry month', () => {
    expect(
      hasCardExpired({ id: 'pm_1', last4: '7492', expiryMonth: 11, expiryYear: 2026 }, now),
    ).toBe(false);
  });

  it('is true the month after', () => {
    expect(
      hasCardExpired({ id: 'pm_1', last4: '7492', expiryMonth: 10, expiryYear: 2026 }, now),
    ).toBe(true);
  });

  it('is false for a card years away', () => {
    expect(
      hasCardExpired({ id: 'pm_1', last4: '7492', expiryMonth: 1, expiryYear: 2030 }, now),
    ).toBe(false);
  });
});

describe('walletForPlatform', () => {
  /* One per payment: a charge is booked under the wallet the capture context carried. */
  it('offers the one that belongs on the phone', () => {
    const both = [PaymentWallet.ApplePay, PaymentWallet.GooglePay];

    expect(walletForPlatform('ios', both)).toBe(PaymentWallet.ApplePay);
    expect(walletForPlatform('android', both)).toBe(PaymentWallet.GooglePay);
  });

  it('offers none when none belongs', () => {
    expect(walletForPlatform('ios', [PaymentWallet.GooglePay])).toBeUndefined();
    expect(walletForPlatform('web', [PaymentWallet.ApplePay])).toBeUndefined();
    expect(walletForPlatform('ios', [])).toBeUndefined();
  });
});

describe('a card handed over with no brand', () => {
  it('still reads as a card', () => {
    expect(cardBrandLabel(undefined)).toBe('Card');
  });
});
