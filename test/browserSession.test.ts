import { beforeEach, describe, expect, it, vi } from 'vitest';

import { runBrowserCheckout } from '../src/sessions/browserSession';
import type { CheckoutRequest } from '../src/types';
import { CheckoutResultCode, CheckoutStatus } from '../src/types';

const browser = vi.hoisted(() => ({
  openAuthSessionAsync: vi.fn(),
  dismissAuthSession: vi.fn(),
  dismissBrowser: vi.fn(),
}));

const linking = vi.hoisted(() => ({
  listeners: [] as Array<(event: { url: string }) => void>,
  removals: { count: 0 },
}));

vi.mock('expo-web-browser', () => browser);

vi.mock('expo-constants', () => ({ default: { expoConfig: null } }));
vi.mock('expo-linking', () => ({
  addEventListener: (_type: string, callback: (event: { url: string }) => void) => {
    linking.listeners.push(callback);

    return {
      remove: () => {
        linking.removals.count += 1;
        linking.listeners.splice(linking.listeners.indexOf(callback), 1);
      },
    };
  },
  getInitialURL: () => Promise.resolve(null),
}));

const RETURN_URL = 'myapp://payment-return';

const REQUEST: CheckoutRequest = {
  checkoutUrl: 'https://pay.getpayin.com/checkout/abc',
  options: { returnUrl: RETURN_URL },
};

let counter = 0;

function uniqueReturn(outcome: 'paid' | 'not_paid'): string {
  counter += 1;

  return `${RETURN_URL}?success=${outcome === 'paid' ? '1' : '0'}&invoice_id=B-${counter}`;
}

function emit(url: string): void {
  for (const listener of [...linking.listeners]) {
    listener({ url });
  }
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

beforeEach(() => {
  browser.openAuthSessionAsync.mockReset();
  browser.dismissAuthSession.mockReset();
  browser.dismissBrowser.mockReset();
  linking.listeners.length = 0;
  linking.removals.count = 0;
});

describe('runBrowserCheckout', () => {
  it('reads the result off the URL the browser sheet returned', async () => {
    const url = uniqueReturn('paid');

    browser.openAuthSessionAsync.mockResolvedValue({ type: 'success', url });

    await expect(runBrowserCheckout(REQUEST)).resolves.toMatchObject({
      status: CheckoutStatus.Paid,
      returnUrl: url,
    });
  });

  it('reports a decline the sheet returned', async () => {
    browser.openAuthSessionAsync.mockResolvedValue({
      type: 'success',
      url: `${uniqueReturn('not_paid')}&message=Card+declined`,
    });

    await expect(runBrowserCheckout(REQUEST)).resolves.toMatchObject({
      status: CheckoutStatus.NotPaid,
      message: 'Card declined',
    });
  });

  it('takes the result from a deep link that arrives while the sheet is open', async () => {
    const url = uniqueReturn('paid');

    browser.openAuthSessionAsync.mockImplementation(async () => {
      emit(url);
      await wait(10);

      return { type: 'dismiss' };
    });

    await expect(runBrowserCheckout(REQUEST)).resolves.toMatchObject({
      status: CheckoutStatus.Paid,
      returnUrl: url,
    });
  });

  it('waits out the grace period for a deep link the dismissal raced', async () => {
    const url = uniqueReturn('paid');

    browser.openAuthSessionAsync.mockImplementation(async () => {
      setTimeout(() => emit(url), 30);

      return { type: 'cancel' };
    });

    await expect(runBrowserCheckout(REQUEST)).resolves.toMatchObject({
      status: CheckoutStatus.Paid,
      returnUrl: url,
    });
  });

  it('reports a cancellation when no return link follows the dismissal', async () => {
    browser.openAuthSessionAsync.mockResolvedValue({ type: 'cancel' });

    await expect(runBrowserCheckout(REQUEST)).resolves.toMatchObject({
      status: CheckoutStatus.Cancelled,
    });
  });

  it('closes the sheet and stops listening once it is done', async () => {
    browser.openAuthSessionAsync.mockResolvedValue({
      type: 'success',
      url: uniqueReturn('paid'),
    });

    await runBrowserCheckout(REQUEST);

    expect(browser.dismissAuthSession).toHaveBeenCalledTimes(1);
    expect(browser.dismissBrowser).toHaveBeenCalledTimes(1);
    expect(linking.removals.count).toBe(1);
    expect(linking.listeners).toHaveLength(0);
  });

  it('still returns the result when a dismiss call is unavailable on the platform', async () => {
    browser.openAuthSessionAsync.mockResolvedValue({
      type: 'success',
      url: uniqueReturn('paid'),
    });
    browser.dismissAuthSession.mockImplementation(() => {
      throw new Error('iOS only');
    });
    browser.dismissBrowser.mockRejectedValue(new Error('no open browser'));

    await expect(runBrowserCheckout(REQUEST)).resolves.toMatchObject({
      status: CheckoutStatus.Paid,
    });
  });

  it('stops listening and closes the sheet when the browser call itself fails', async () => {
    browser.openAuthSessionAsync.mockRejectedValue(new Error('no browser available'));

    await expect(runBrowserCheckout(REQUEST)).rejects.toThrow('no browser available');
    expect(linking.removals.count).toBe(1);
    expect(browser.dismissBrowser).toHaveBeenCalledTimes(1);
  });

  it('reports a sheet URL that is not the return link as an outcome nobody can confirm', async () => {
    browser.openAuthSessionAsync.mockResolvedValue({
      type: 'success',
      url: 'https://pay.getpayin.com/checkout/abc?success=1',
    });

    await expect(runBrowserCheckout(REQUEST)).resolves.toMatchObject({
      status: CheckoutStatus.NotPaid,
      code: CheckoutResultCode.OutcomeUnknown,
    });
  });

  it('refuses a return link naming an invoice other than the one opened', async () => {
    browser.openAuthSessionAsync.mockResolvedValue({
      type: 'success',
      url: `${RETURN_URL}?success=1&invoice_id=INV-OTHER`,
    });

    await expect(
      runBrowserCheckout({
        ...REQUEST,
        options: { returnUrl: RETURN_URL, expectedInvoiceId: 'INV-REAL' },
      }),
    ).resolves.toMatchObject({ status: CheckoutStatus.NotPaid });
  });

  it('ignores a success result that carries no URL', async () => {
    browser.openAuthSessionAsync.mockResolvedValue({ type: 'success' });

    await expect(runBrowserCheckout(REQUEST)).resolves.toMatchObject({
      status: CheckoutStatus.Cancelled,
    });
  });
});

describe('a checkout bound to its own invoice', () => {
  const BOUND: CheckoutRequest = {
    checkoutUrl: 'https://pay.getpayin.com/checkout/abc?invoice_id=4512',
    options: { returnUrl: RETURN_URL },
  };

  /**
   * The checkout link names the invoice it was raised for, so a checkout opened without
   * `expectedInvoiceId` still knows which invoice is its own.
   */
  it('takes a deep link naming the invoice the checkout URL named', async () => {
    browser.openAuthSessionAsync.mockImplementation(async () => {
      emit(`${RETURN_URL}?success=1&invoice_id=4512`);
      await wait(10);

      return { type: 'dismiss' };
    });

    await expect(runBrowserCheckout(BOUND)).resolves.toMatchObject({
      status: CheckoutStatus.Paid,
    });
  });

  /**
   * A link for another invoice is not this checkout answering. Ending on it would settle a
   * payer who is still paying, so it is passed over and the next link is still read.
   */
  it('passes a link for another invoice over and still answers its own', async () => {
    browser.openAuthSessionAsync.mockImplementation(async () => {
      emit(`${RETURN_URL}?success=0&invoice_id=9999`);
      emit(`${RETURN_URL}?success=1&invoice_id=4512`);
      await wait(10);

      return { type: 'dismiss' };
    });

    await expect(runBrowserCheckout(BOUND)).resolves.toMatchObject({
      status: CheckoutStatus.Paid,
      invoiceId: '4512',
    });
  });

  /**
   * On Android any link to the app brings it to the front, which reads exactly like the
   * payer closing the sheet — and the payer may still be paying behind it.
   */
  it('reports a close after a passed-over link as one nobody can confirm', async () => {
    browser.openAuthSessionAsync.mockImplementation(async () => {
      emit(`${RETURN_URL}?success=1&invoice_id=9999`);
      await wait(10);

      return { type: 'dismiss' };
    });

    await expect(runBrowserCheckout(BOUND)).resolves.toMatchObject({
      status: CheckoutStatus.NotPaid,
      code: CheckoutResultCode.OutcomeUnknown,
    });
  });

  it('reports a later paid result as not paid once a paid link for another invoice was passed over', async () => {
    browser.openAuthSessionAsync.mockImplementation(async () => {
      emit(`${RETURN_URL}?success=1&invoice_id=9999`);
      emit(`${RETURN_URL}?success=1&invoice_id=4512`);
      await wait(10);

      return { type: 'dismiss' };
    });

    await expect(runBrowserCheckout(BOUND)).resolves.toMatchObject({
      status: CheckoutStatus.NotPaid,
      code: CheckoutResultCode.OutcomeUnknown,
    });
  });

  it('still reports a paid result after a link that says success=0 was passed over', async () => {
    browser.openAuthSessionAsync.mockImplementation(async () => {
      emit(`${RETURN_URL}?success=0&invoice_id=9999`);
      emit(`${RETURN_URL}?success=1&invoice_id=4512`);
      await wait(10);

      return { type: 'dismiss' };
    });

    await expect(runBrowserCheckout(BOUND)).resolves.toMatchObject({
      status: CheckoutStatus.Paid,
    });
  });

  it('reports a close after a link in the return scheme that is not the return link as unconfirmed', async () => {
    browser.openAuthSessionAsync.mockImplementation(async () => {
      emit('myapp://orders/42');
      await wait(10);

      return { type: 'dismiss' };
    });

    await expect(runBrowserCheckout(BOUND)).resolves.toMatchObject({
      status: CheckoutStatus.NotPaid,
      code: CheckoutResultCode.OutcomeUnknown,
    });
  });

  it('reports a later paid result as not paid after an app link that says success=1', async () => {
    browser.openAuthSessionAsync.mockImplementation(async () => {
      emit('myapp://orders/42?success=1');
      emit(`${RETURN_URL}?success=1&invoice_id=4512`);
      await wait(10);

      return { type: 'dismiss' };
    });

    await expect(runBrowserCheckout(BOUND)).resolves.toMatchObject({
      status: CheckoutStatus.NotPaid,
      code: CheckoutResultCode.OutcomeUnknown,
    });
  });

  it('keeps a paid result after an app link that does not say success=1', async () => {
    browser.openAuthSessionAsync.mockImplementation(async () => {
      emit('myapp://orders/42');
      emit(`${RETURN_URL}?success=1&invoice_id=4512`);
      await wait(10);

      return { type: 'dismiss' };
    });

    await expect(runBrowserCheckout(BOUND)).resolves.toMatchObject({
      status: CheckoutStatus.Paid,
    });
  });

  it('reports a later paid result as not paid after a sheet URL that says success=1 and is not the return link', async () => {
    browser.openAuthSessionAsync.mockImplementation(async () => {
      setTimeout(() => emit(`${RETURN_URL}?success=1&invoice_id=4512`), 30);

      return { type: 'success', url: 'https://pay.getpayin.com/checkout/abc?success=1' };
    });

    await expect(runBrowserCheckout(BOUND)).resolves.toMatchObject({
      status: CheckoutStatus.NotPaid,
      code: CheckoutResultCode.OutcomeUnknown,
    });
  });

  it('passes over a sheet URL naming another invoice', async () => {
    browser.openAuthSessionAsync.mockResolvedValue({
      type: 'success',
      url: `${RETURN_URL}?success=1&invoice_id=9999`,
    });

    await expect(runBrowserCheckout(BOUND)).resolves.toMatchObject({
      code: CheckoutResultCode.OutcomeUnknown,
    });
  });
});

describe('a checkout that expects a return state', () => {
  const STATE = 'k3-9_Zq';
  const EXPECTING: CheckoutRequest = {
    checkoutUrl: 'https://pay.getpayin.com/checkout/abc?invoice_id=4512',
    options: { returnUrl: RETURN_URL, expectedReturnState: STATE },
  };

  /**
   * A page or app on the phone can open the return scheme with the right invoice and an
   * outcome of its own. Only the real link carries the state, so the other one is passed
   * over and the real one is still read.
   */
  it('passes a link without the state over and still answers its own', async () => {
    browser.openAuthSessionAsync.mockImplementation(async () => {
      emit(`${RETURN_URL}?success=0&invoice_id=4512&message=Declined`);
      emit(`${RETURN_URL}?success=1&invoice_id=4512&state=${STATE}`);
      await wait(10);

      return { type: 'dismiss' };
    });

    await expect(runBrowserCheckout(EXPECTING)).resolves.toMatchObject({
      status: CheckoutStatus.Paid,
    });
  });

  it('passes over a sheet URL carrying another state', async () => {
    browser.openAuthSessionAsync.mockResolvedValue({
      type: 'success',
      url: `${RETURN_URL}?success=1&invoice_id=4512&state=guess`,
    });

    await expect(runBrowserCheckout(EXPECTING)).resolves.toMatchObject({
      code: CheckoutResultCode.OutcomeUnknown,
    });
  });

  it('takes a sheet URL carrying the state', async () => {
    browser.openAuthSessionAsync.mockResolvedValue({
      type: 'success',
      url: `${RETURN_URL}?success=1&invoice_id=4512&state=${STATE}`,
    });

    await expect(runBrowserCheckout(EXPECTING)).resolves.toMatchObject({
      status: CheckoutStatus.Paid,
    });
  });
});
