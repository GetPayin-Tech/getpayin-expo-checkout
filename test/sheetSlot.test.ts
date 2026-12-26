import { describe, expect, it, vi } from 'vitest';

import { checkoutGuard } from '../src/core/sessionGuard';
import { createDeferred } from '../src/core/deferred';
import { createSheetSlot } from '../src/sheet/sheetSlot';
import { CheckoutResultCode, CheckoutStatus } from '../src/types';
import type { CheckoutResult } from '../src/types';

const PAID: CheckoutResult = { status: CheckoutStatus.Paid, invoiceId: '4512' };

describe('a provider that goes away with the sheet open', () => {
  it('answers with a paid answer in hand', () => {
    const answer = vi.fn();
    const slot = createSheetSlot();

    slot.open(answer);
    slot.watchLeaving(() => PAID);
    slot.abandon();

    expect(answer).toHaveBeenCalledExactlyOnceWith(PAID);
  });

  it('answers with what leaving means when something is in flight', () => {
    const answer = vi.fn();
    const slot = createSheetSlot();
    const unknown = { status: CheckoutStatus.NotPaid, code: CheckoutResultCode.OutcomeUnknown };

    slot.open(answer);
    slot.watchLeaving(() => unknown);
    slot.abandon();

    expect(answer).toHaveBeenCalledExactlyOnceWith(unknown);
  });

  it('answers cancelled when the sheet never said what leaving means', () => {
    const answer = vi.fn();
    const slot = createSheetSlot();

    slot.open(answer);
    slot.abandon();

    expect(answer).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ status: CheckoutStatus.Cancelled }),
    );
  });

  it('answers nothing when no sheet is open or it was already answered', () => {
    const answer = vi.fn();
    const slot = createSheetSlot();

    slot.abandon();
    slot.open(answer);
    slot.close(PAID);
    slot.abandon();
    slot.close(PAID);

    expect(answer).toHaveBeenCalledExactlyOnceWith(PAID);
  });

  it('frees the one-checkout-at-a-time guard', async () => {
    const slot = createSheetSlot();
    const pending = createDeferred<CheckoutResult>();
    const shown = checkoutGuard.run(() => pending.promise);

    slot.open(pending.resolve);
    slot.watchLeaving(() => PAID);

    expect(checkoutGuard.busy).toBe(true);

    slot.abandon();

    await expect(shown).resolves.toBe(PAID);
    expect(checkoutGuard.busy).toBe(false);
  });
});
