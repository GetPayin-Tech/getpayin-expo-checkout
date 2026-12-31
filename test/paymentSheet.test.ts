import { beforeEach, describe, expect, it, vi } from 'vitest';

import { GetPayInCheckout } from '../src/checkout';
import { GetPayInConfigError, GetPayInProviderMissingError } from '../src/errors';
import { GetPayInPaymentSheet } from '../src/paymentSheet';
import { registerSheetPresenter, unregisterSheetPresenter } from '../src/sessions/registry';
import type { SheetPresenter } from '../src/sessions/registry';
import type { PayLinkFieldsSession } from '../src/sheet/fieldsSession';
import type { PaymentSheetConfiguration } from '../src/sheet/paymentSheetConfiguration';
import { CheckoutStatus } from '../src/types';

vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }));
vi.mock('expo-web-browser', () => ({
  openAuthSessionAsync: vi.fn(),
  dismissAuthSession: vi.fn(),
  dismissBrowser: vi.fn(),
}));
vi.mock('expo-constants', () => ({ default: { expoConfig: null } }));
vi.mock('expo-linking', () => ({
  addEventListener: () => ({ remove: () => {} }),
  getInitialURL: () => Promise.resolve(null),
}));

const SESSION: PayLinkFieldsSession = {
  clientToken: 'tok',
  sdkUrl: 'https://pay.getpayin.com/sdk/paylink-fields-v1.js',
  origin: 'https://shop.example.com',
  checkoutUrl: 'https://pay.getpayin.com/checkout/abc?invoice_id=4512',
};

function configuration(
  overrides: Partial<PaymentSheetConfiguration> = {},
): PaymentSheetConfiguration {
  return {
    session: SESSION,
    fieldsPageUrl: 'https://shop.example.com/paylink-fields.html',
    returnUrl: 'myapp://payment-return',
    ...overrides,
  };
}

let presenter: SheetPresenter | undefined;

function present(answer: SheetPresenter): void {
  if (presenter !== undefined) {
    unregisterSheetPresenter(presenter);
  }

  presenter = answer;
  registerSheetPresenter(answer);
}

beforeEach(() => {
  if (presenter !== undefined) {
    unregisterSheetPresenter(presenter);
    presenter = undefined;
  }
});

describe('GetPayInPaymentSheet.show', () => {
  it('hands the payment to the mounted provider and answers with what it says', async () => {
    const paid = { status: CheckoutStatus.Paid, invoiceId: '4512' };

    present(async () => paid);

    await expect(GetPayInPaymentSheet.show(configuration())).resolves.toBe(paid);
  });

  it('refuses to open with no provider mounted', async () => {
    await expect(GetPayInPaymentSheet.show(configuration())).rejects.toBeInstanceOf(
      GetPayInProviderMissingError,
    );
  });

  it.each([
    ['a return link with no scheme', { returnUrl: 'payment-return' }],
    ['an invoice id nothing can read', { expectedInvoiceId: '' }],
  ])('refuses %s', async (_name, overrides) => {
    present(async () => ({ status: CheckoutStatus.Paid }));

    await expect(
      GetPayInPaymentSheet.show(configuration(overrides as Partial<PaymentSheetConfiguration>)),
    ).rejects.toBeInstanceOf(GetPayInConfigError);
  });

  it('refuses a session whose checkout URL is not one the package would open', async () => {
    present(async () => ({ status: CheckoutStatus.Paid }));

    await expect(
      GetPayInPaymentSheet.show(
        configuration({ session: { ...SESSION, checkoutUrl: 'myapp://checkout' } }),
      ),
    ).rejects.toBeInstanceOf(GetPayInConfigError);
  });

  /** The checkout URL names the invoice it was raised for, and /init always puts it there. */
  it('binds the sheet to the invoice its own session names', async () => {
    const seen: PaymentSheetConfiguration[] = [];

    present(async (config) => {
      seen.push(config);

      return { status: CheckoutStatus.Paid };
    });

    await GetPayInPaymentSheet.show(configuration());

    expect(seen[0]?.expectedInvoiceId).toBe('4512');
  });

  it('binds the sheet to the invoice /init reported when the checkout URL names none', async () => {
    const seen: PaymentSheetConfiguration[] = [];

    present(async (config) => {
      seen.push(config);

      return { status: CheckoutStatus.Paid };
    });

    await GetPayInPaymentSheet.show(
      configuration({
        session: {
          ...SESSION,
          checkoutUrl: 'https://pay.getpayin.com/checkout/abc',
          invoiceId: 7001,
        },
      }),
    );

    expect(seen[0]?.expectedInvoiceId).toBe(7001);
  });

  it('binds nothing from a session invoice id nothing can read', async () => {
    const seen: PaymentSheetConfiguration[] = [];

    present(async (config) => {
      seen.push(config);

      return { status: CheckoutStatus.Paid };
    });

    await GetPayInPaymentSheet.show(
      configuration({
        session: {
          ...SESSION,
          checkoutUrl: 'https://pay.getpayin.com/checkout/abc',
          invoiceId: '',
        },
      }),
    );

    expect(seen[0]?.expectedInvoiceId).toBeUndefined();
  });

  it('keeps the invoice the integrator named over the session invoice', async () => {
    const seen: PaymentSheetConfiguration[] = [];

    present(async (config) => {
      seen.push(config);

      return { status: CheckoutStatus.Paid };
    });

    await GetPayInPaymentSheet.show(
      configuration({ expectedInvoiceId: 9999, session: { ...SESSION, invoiceId: 7001 } }),
    );

    expect(seen[0]?.expectedInvoiceId).toBe(9999);
  });

  it('keeps the invoice the integrator named', async () => {
    const seen: PaymentSheetConfiguration[] = [];

    present(async (config) => {
      seen.push(config);

      return { status: CheckoutStatus.Paid };
    });

    await GetPayInPaymentSheet.show(configuration({ expectedInvoiceId: 9999 }));

    expect(seen[0]?.expectedInvoiceId).toBe(9999);
  });

  /**
   * A payment opened with `tokenize` keeps nothing unless the payer agrees on GetPayIn's
   * own row, and that row is only drawn for a sheet told to keep the card.
   */
  it('says so when the card save it was opened for was not asked for', async () => {
    const notes: string[] = [];

    present(async () => ({ status: CheckoutStatus.Paid }));

    await GetPayInPaymentSheet.show(
      configuration({
        session: { ...SESSION, tokenizationId: '6c7291e89b594' },
        onDiagnostic: (note) => notes.push(note),
      }),
    );

    expect(notes.filter((note) => note.startsWith('card save not asked'))).toHaveLength(1);
  });

  it('says nothing when the sheet was asked to keep the card', async () => {
    const notes: string[] = [];

    present(async () => ({ status: CheckoutStatus.Paid }));

    await GetPayInPaymentSheet.show(
      configuration({
        session: { ...SESSION, tokenizationId: '6c7291e89b594' },
        keepTheCard: true,
        onDiagnostic: (note) => notes.push(note),
      }),
    );

    expect(notes).toEqual([]);
  });

  /** A sheet and a checkout are two ways of taking one payment, not two payments. */
  it('holds the same guard the hosted checkout holds', async () => {
    let release = (): void => {};

    present(
      async () =>
        new Promise((resolve) => {
          release = () => resolve({ status: CheckoutStatus.Paid });
        }),
    );

    const open = GetPayInPaymentSheet.show(configuration());

    expect(GetPayInCheckout.busy).toBe(true);

    release();
    await open;

    expect(GetPayInCheckout.busy).toBe(false);
  });
});
