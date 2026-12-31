import { describe, expect, it, vi } from 'vitest';

import { GetPayInSessionBusyError } from '../src/errors';
import { checkoutGuard } from '../src/core/sessionGuard';
import { createDeferred } from '../src/core/deferred';
import { CLOSED_BY_UNMOUNT } from '../src/sessions/sessionHost';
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

  it('says the provider was unmounted, not that the payer closed it, when cancelled', () => {
    const answer = vi.fn();
    const slot = createSheetSlot();

    slot.open(answer);
    slot.watchLeaving(() => ({ status: CheckoutStatus.Cancelled, message: 'The payer closed.' }));
    slot.abandon();

    expect(answer).toHaveBeenCalledExactlyOnceWith({
      status: CheckoutStatus.Cancelled,
      message: CLOSED_BY_UNMOUNT,
    });
  });

  it('uses the hosted checkout message for a sheet that never reported', () => {
    const answer = vi.fn();
    const slot = createSheetSlot();

    slot.open(answer);
    slot.abandon();

    expect(answer).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ message: CLOSED_BY_UNMOUNT }),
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

describe('a second sheet while one is open', () => {
  it('is refused without touching the first', () => {
    const first = vi.fn();
    const second = vi.fn();
    const slot = createSheetSlot();

    slot.open(first);
    slot.watchLeaving(() => PAID);

    expect(() => slot.open(second)).toThrow(GetPayInSessionBusyError);

    slot.close(PAID);

    expect(first).toHaveBeenCalledExactlyOnceWith(PAID);
    expect(second).not.toHaveBeenCalled();
  });

  it('gives each sheet its own key', () => {
    const slot = createSheetSlot();
    const first = slot.open(vi.fn());

    slot.close(PAID);

    const second = slot.open(vi.fn());

    expect(second).not.toBe(first);
  });

  it('can open again once the first has been answered', () => {
    const slot = createSheetSlot();

    slot.open(vi.fn());
    slot.close(PAID);

    expect(() => slot.open(vi.fn())).not.toThrow();
  });

  it('keeps the guard busy for the first while a lent second is refused', async () => {
    const slot = createSheetSlot();
    const first = createDeferred<CheckoutResult>();
    const shown = checkoutGuard.run(() => first.promise);

    slot.open(first.resolve);

    await expect(
      checkoutGuard.lend(() =>
        checkoutGuard.run(async () => {
          slot.open(vi.fn());

          return PAID;
        }),
      ),
    ).rejects.toBeInstanceOf(GetPayInSessionBusyError);

    expect(checkoutGuard.busy).toBe(true);

    slot.close(PAID);

    await expect(shown).resolves.toBe(PAID);
    expect(checkoutGuard.busy).toBe(false);
  });
});

describe('a late answer from an earlier sheet', () => {
  it('does not settle the sheet opened after it', () => {
    const first = vi.fn();
    const second = vi.fn();
    const slot = createSheetSlot();
    const firstKey = slot.open(first);

    slot.abandon();

    const secondKey = slot.open(second);

    slot.close(PAID, firstKey);

    expect(second).not.toHaveBeenCalled();

    slot.close(PAID, secondKey);

    expect(second).toHaveBeenCalledExactlyOnceWith(PAID);
  });

  /**
   * The late close carries the first sheet's key, so it must not clear what leaving the
   * second sheet means: a later abandon still has to give that sheet's own answer.
   */
  it('leaves what leaving the newer sheet means intact', () => {
    const second = vi.fn();
    const unknown: CheckoutResult = {
      status: CheckoutStatus.NotPaid,
      code: CheckoutResultCode.OutcomeUnknown,
    };
    const slot = createSheetSlot();
    const firstKey = slot.open(vi.fn());

    slot.abandon();
    slot.open(second);
    slot.watchLeaving(() => unknown);

    slot.close(PAID, firstKey);
    slot.abandon();

    expect(second).toHaveBeenCalledExactlyOnceWith(unknown);
  });
});
