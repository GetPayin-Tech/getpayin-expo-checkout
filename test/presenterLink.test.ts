import { describe, expect, it, vi } from 'vitest';

import { createPresenterLink } from '../src/sheet/presenterLink';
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
