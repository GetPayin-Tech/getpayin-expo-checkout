import { describe, expect, it, vi } from 'vitest';

import { CLOSED_BY_UNMOUNT, createSessionHost } from '../src/sessions/sessionHost';
import { createMountLink, createPresenterLink } from '../src/sheet/presenterLink';
import { createSheetSlot } from '../src/sheet/sheetSlot';
import { CheckoutStatus } from '../src/types';
import type { CheckoutResult } from '../src/types';

const PAID: CheckoutResult = { status: CheckoutStatus.Paid, invoiceId: '4512' };

function setup() {
  const slot = createSheetSlot();
  const answer = vi.fn();
  const registry = { register: vi.fn(), unregister: vi.fn() };
  const link = createPresenterLink(slot, registry);
  const present = vi.fn();

  slot.open(answer);
  slot.watchLeaving(() => PAID);

  return { answer, link, present, registry, slot };
}

describe('the provider mount, as seen by an open sheet', () => {
  it('registers the presenter on setup and unregisters it on cleanup', () => {
    const { link, present, registry } = setup();

    link(present)();

    expect(registry.register).toHaveBeenCalledExactlyOnceWith(present);
    expect(registry.unregister).toHaveBeenCalledExactlyOnceWith(present);
  });

  it('answers the open sheet once the provider is really gone', async () => {
    const { answer, link, present } = setup();

    link(present)();

    expect(answer).not.toHaveBeenCalled();

    await Promise.resolve();

    expect(answer).toHaveBeenCalledExactlyOnceWith(PAID);
  });

  it('leaves the sheet open when the effect is set up again straight after cleanup', async () => {
    const { answer, link, present, slot } = setup();

    link(present)();
    link(present);

    await Promise.resolve();

    expect(answer).not.toHaveBeenCalled();

    slot.close(PAID);

    expect(answer).toHaveBeenCalledExactlyOnceWith(PAID);
  });

  it('still answers when a later setup is itself cleaned up for good', async () => {
    const { answer, link, present } = setup();

    link(present)();
    link(present)();

    await Promise.resolve();

    expect(answer).toHaveBeenCalledExactlyOnceWith(PAID);
  });
});

describe('a provider that stays hidden', () => {
  it('tells the provider to take the sheet away once it answers the sheet', async () => {
    const slot = createSheetSlot();
    const answer = vi.fn();
    const onAbandon = vi.fn();
    const link = createPresenterLink(slot, { register: vi.fn(), unregister: vi.fn() }, onAbandon);

    slot.open(answer);
    slot.watchLeaving(() => PAID);
    link(vi.fn())();

    expect(onAbandon).not.toHaveBeenCalled();

    await Promise.resolve();

    expect(answer).toHaveBeenCalledExactlyOnceWith(PAID);
    expect(onAbandon).toHaveBeenCalledOnce();
  });

  it('does not take the sheet away when the provider is shown again at once', async () => {
    const slot = createSheetSlot();
    const onAbandon = vi.fn();
    const link = createPresenterLink(slot, { register: vi.fn(), unregister: vi.fn() }, onAbandon);
    const present = vi.fn();

    slot.open(vi.fn());
    link(present)();
    link(present);

    await Promise.resolve();

    expect(onAbandon).not.toHaveBeenCalled();
  });
});

describe('the hosted checkout mount', () => {
  function hosted() {
    const registry = { register: vi.fn(), unregister: vi.fn() };
    const dispose = vi.fn();

    return { dispose, link: createMountLink(registry, dispose), registry };
  }

  it('closes the checkout only after a microtask, once the provider is really gone', async () => {
    const { dispose, link } = hosted();

    link(vi.fn())();

    expect(dispose).not.toHaveBeenCalled();

    await Promise.resolve();

    expect(dispose).toHaveBeenCalledOnce();
  });

  it('leaves an open checkout alone when the effect is set up again straight away', async () => {
    const { dispose, link } = hosted();
    const present = vi.fn();

    link(present)();
    link(present);

    await Promise.resolve();

    expect(dispose).not.toHaveBeenCalled();
  });

  /**
   * Wired to a real session host, as the provider does: the checkout is answered once, a
   * microtask after the cleanup, and not at all when the setup comes back first.
   */
  describe('wired to a session host', () => {
    const REQUEST = {
      checkoutUrl: 'https://pay.getpayin.com/checkout/abc',
      options: { returnUrl: 'myapp://payment-return' },
    };

    it('gives the open checkout its unmount answer once, after the microtask', async () => {
      const host = createSessionHost(vi.fn());
      const link = createMountLink({ register: vi.fn(), unregister: vi.fn() }, host.dispose);
      const settled = vi.fn();

      const cleanup = link(host.present);
      void host.present(REQUEST).then(settled);

      cleanup();

      await Promise.resolve();
      await Promise.resolve();

      expect(settled).toHaveBeenCalledExactlyOnceWith({
        status: CheckoutStatus.Cancelled,
        message: CLOSED_BY_UNMOUNT,
      });
      expect(host.current()).toBeUndefined();
    });

    it('leaves the open checkout alone when the setup comes back before the microtask', async () => {
      const host = createSessionHost(vi.fn());
      const link = createMountLink({ register: vi.fn(), unregister: vi.fn() }, host.dispose);
      const settled = vi.fn();

      const cleanup = link(host.present);
      void host.present(REQUEST).then(settled);

      cleanup();
      link(host.present);

      await Promise.resolve();
      await Promise.resolve();

      expect(settled).not.toHaveBeenCalled();
      expect(host.current()).toBe(REQUEST);
    });
  });
});
