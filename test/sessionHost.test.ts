import { describe, expect, it, vi } from 'vitest';

import { CLOSED_BY_UNMOUNT, createSessionHost } from '../src/sessions/sessionHost';
import type { CheckoutRequest } from '../src/types';
import { CheckoutResultCode, CheckoutStatus } from '../src/types';

const REQUEST: CheckoutRequest = {
  checkoutUrl: 'https://pay.getpayin.com/checkout/abc',
  options: { returnUrl: 'myapp://payment-return' },
};

describe('createSessionHost', () => {
  it('announces the checkout to show and resolves with its result', async () => {
    const onChange = vi.fn();
    const host = createSessionHost(onChange);
    const promise = host.present(REQUEST);

    expect(onChange).toHaveBeenLastCalledWith(REQUEST);
    expect(host.current()).toBe(REQUEST);

    host.finish({ status: CheckoutStatus.Paid, invoiceId: 'INV-1' });

    await expect(promise).resolves.toMatchObject({
      status: CheckoutStatus.Paid,
      invoiceId: 'INV-1',
    });
    expect(onChange).toHaveBeenLastCalledWith(undefined);
    expect(host.current()).toBeUndefined();
  });

  it('reports a closed screen as cancelled', async () => {
    const host = createSessionHost(vi.fn());
    const promise = host.present(REQUEST);

    host.cancel();

    await expect(promise).resolves.toMatchObject({ status: CheckoutStatus.Cancelled });
  });

  it('carries a reason when one is given', async () => {
    const host = createSessionHost(vi.fn());
    const promise = host.present(REQUEST);

    host.cancel('went away');

    await expect(promise).resolves.toEqual({
      status: CheckoutStatus.Cancelled,
      message: 'went away',
    });
  });

  it('settles an open checkout when the provider is unmounted', async () => {
    const host = createSessionHost(vi.fn());
    const promise = host.present(REQUEST);

    host.dispose();

    await expect(promise).resolves.toMatchObject({ status: CheckoutStatus.Cancelled });
  });

  it('settles once, so a close after a result does not change it', async () => {
    const onChange = vi.fn();
    const host = createSessionHost(onChange);
    const promise = host.present(REQUEST);

    host.finish({ status: CheckoutStatus.Paid });
    host.cancel();
    host.dispose();

    await expect(promise).resolves.toMatchObject({ status: CheckoutStatus.Paid });
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it('ignores a close when nothing is open', () => {
    const onChange = vi.fn();
    const host = createSessionHost(onChange);

    host.cancel();
    host.dispose();
    host.finish({ status: CheckoutStatus.Paid });

    expect(onChange).not.toHaveBeenCalled();
  });

  it('presents a second checkout after the first ended', async () => {
    const host = createSessionHost(vi.fn());

    host.finish({ status: CheckoutStatus.Paid });

    const first = host.present(REQUEST);
    host.finish({ status: CheckoutStatus.Paid });
    await first;

    const second = host.present(REQUEST);
    host.cancel();

    await expect(second).resolves.toMatchObject({ status: CheckoutStatus.Cancelled });
  });
});

describe('a close nobody can confirm', () => {
  /**
   * The link was passed over and the checkout is still waiting, but the real payment may
   * be running. A payer who gives up and closes has not cancelled anything.
   */
  it('reports a close after a passed-over link as unconfirmed', async () => {
    const host = createSessionHost(() => {});
    const pending = host.present(REQUEST);

    host.holdUnconfirmed();
    host.cancel();

    await expect(pending).resolves.toMatchObject({
      status: CheckoutStatus.NotPaid,
      code: CheckoutResultCode.OutcomeUnknown,
    });
  });

  it('reports an ordinary close as cancelled', async () => {
    const host = createSessionHost(() => {});
    const pending = host.present(REQUEST);

    host.cancel();

    await expect(pending).resolves.toMatchObject({ status: CheckoutStatus.Cancelled });
  });

  it('holds nothing when no checkout is open', async () => {
    const host = createSessionHost(() => {});

    host.holdUnconfirmed();

    const pending = host.present(REQUEST);

    host.cancel();

    await expect(pending).resolves.toMatchObject({ status: CheckoutStatus.Cancelled });
  });

  it('starts the next checkout as one a close would cancel', async () => {
    const host = createSessionHost(() => {});
    const first = host.present(REQUEST);

    host.holdUnconfirmed();
    host.cancel();
    await first;

    const second = host.present(REQUEST);

    host.cancel();

    await expect(second).resolves.toMatchObject({ status: CheckoutStatus.Cancelled });
  });

  /** A failure after the page loaded may come after the charge; before it, nothing ran. */
  it('reports a failure after the page loaded as unconfirmed', async () => {
    const host = createSessionHost(() => {});
    const pending = host.present(REQUEST);

    host.pageLoaded();
    host.loadFailed();
    host.cancel('The checkout could not be loaded.');

    await expect(pending).resolves.toMatchObject({
      code: CheckoutResultCode.OutcomeUnknown,
    });
  });

  it('reports a failure before the page loaded as cancelled', async () => {
    const host = createSessionHost(() => {});
    const pending = host.present(REQUEST);

    host.loadFailed();
    host.cancel('The checkout could not be loaded.');

    await expect(pending).resolves.toMatchObject({
      status: CheckoutStatus.Cancelled,
      message: 'The checkout could not be loaded.',
    });
  });

  it('keeps an unmount that follows a passed-over link unconfirmed', async () => {
    const host = createSessionHost(() => {});
    const pending = host.present(REQUEST);

    host.holdUnconfirmed();
    host.dispose();

    await expect(pending).resolves.toEqual({
      status: CheckoutStatus.NotPaid,
      code: CheckoutResultCode.OutcomeUnknown,
      message: CLOSED_BY_UNMOUNT,
    });
  });
});

describe('a provider that unmounts with a checkout open', () => {
  it('answers cancelled with the unmount reason before the page loaded', async () => {
    const host = createSessionHost(() => {});
    const pending = host.present(REQUEST);

    host.dispose();

    await expect(pending).resolves.toEqual({
      status: CheckoutStatus.Cancelled,
      message: CLOSED_BY_UNMOUNT,
    });
  });

  /** The payer may have submitted on a page that loaded, so nobody can say nothing was charged. */
  it('answers outcome_unknown with the unmount reason after the page loaded', async () => {
    const host = createSessionHost(() => {});
    const pending = host.present(REQUEST);

    host.pageLoaded();
    host.dispose();

    await expect(pending).resolves.toEqual({
      status: CheckoutStatus.NotPaid,
      code: CheckoutResultCode.OutcomeUnknown,
      message: CLOSED_BY_UNMOUNT,
    });
  });

  it('answers once, so a second dispose or a late finish changes nothing', async () => {
    const onChange = vi.fn();
    const host = createSessionHost(onChange);
    const pending = host.present(REQUEST);

    host.pageLoaded();
    host.dispose();
    host.dispose();
    host.finish({ status: CheckoutStatus.Paid });

    await expect(pending).resolves.toMatchObject({ code: CheckoutResultCode.OutcomeUnknown });
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it('forgets that a page loaded when the next checkout starts', async () => {
    const host = createSessionHost(() => {});
    const first = host.present(REQUEST);

    host.pageLoaded();
    host.dispose();
    await first;

    const second = host.present(REQUEST);

    host.dispose();

    await expect(second).resolves.toMatchObject({ status: CheckoutStatus.Cancelled });
  });
});
