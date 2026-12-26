import { describe, expect, it, vi } from 'vitest';

import { applyFieldsEvent, emptySnapshot } from '../src/sheet/cardFieldsSnapshot';
import {
  emptySheetState,
  pendingResult,
  resultOfLeaving,
  unconfirmedResult,
  verdictForPending,
  verdictForResult,
} from '../src/sheet/paymentSheetState';
import type { PaymentSheetState, SheetFlags } from '../src/sheet/paymentSheetState';
import { reportLeaving, startPause } from '../src/sheet/sheetLifecycle';
import { CheckoutResultCode, CheckoutStatus } from '../src/types';
import type { CheckoutResult } from '../src/types';

const CARD = applyFieldsEvent(emptySnapshot(), {
  type: 'ready',
  amountMinor: 100,
  currency: 'EGP',
});

/** The sheet's flags as they are when a saved card has just been tapped. */
function tapped(): SheetFlags {
  const { card, ...flags } = emptySheetState(CARD);

  void card;

  return { ...flags, chargingSavedCard: true };
}

function stateOf(flags: SheetFlags): PaymentSheetState {
  return { ...flags, card: CARD };
}

/**
 * The bank not answering the wallet's charge ends the sheet as held. It is the sheet's own
 * word, whatever the page said, and never a decline the payer can retry.
 */
describe('the wallet’s page saying the bank has not answered', () => {
  it('settles the sheet as held, with the sheet’s own words', () => {
    expect(verdictForPending(stateOf(tapped()))).toEqual({
      act: 'settle',
      result: pendingResult(),
    });
  });

  it('says it in the words the integrator gave the sheet', () => {
    expect(verdictForPending(stateOf(tapped()), { paymentPending: 'Un instant.' })).toMatchObject({
      act: 'settle',
      result: { code: CheckoutResultCode.PaymentPending, message: 'Un instant.' },
    });
  });

  it('is unconfirmed after a wallet charge nobody was holding for', () => {
    expect(verdictForPending({ ...stateOf(tapped()), walletStray: true })).toEqual({
      act: 'settle',
      result: unconfirmedResult(),
    });
  });

  /*
   * A page that stated no version reads a held payment as a decline, so a hold from it is
   * not one the sheet can trust to be what it says.
   */
  it('is unconfirmed after a charge from a page that stated no version', () => {
    expect(verdictForPending({ ...stateOf(tapped()), walletUnversioned: true })).toEqual({
      act: 'settle',
      result: unconfirmedResult(),
    });
  });

  it('is what any answer carrying that code is read as', () => {
    expect(verdictForPending(stateOf(tapped()))).toEqual(
      verdictForResult(stateOf(tapped()), pendingResult()),
    );
  });
});

/** After a charge from a page that stated no version, only a paid answer is believed. */
describe('an answer after a charge from a page that stated no version', () => {
  const state = { ...stateOf(tapped()), walletUnversioned: true };

  it('is unconfirmed when it is not paid and carries a code', () => {
    expect(
      verdictForResult(state, {
        status: CheckoutStatus.NotPaid,
        code: CheckoutResultCode.WrongReturnState,
      }),
    ).toEqual({ act: 'settle', result: unconfirmedResult() });
  });

  it('is left as it is when it is paid', () => {
    const paid = { status: CheckoutStatus.Paid, invoiceId: '4512' };

    expect(verdictForResult(state, paid)).toEqual({ act: 'settle', result: paid });
  });
});

describe('the pause in which the sheet says the payment went through', () => {
  const PAID: CheckoutResult = { status: CheckoutStatus.Paid, invoiceId: '4512' };

  function steps() {
    const order: string[] = [];
    let flags = tapped();
    let release: (() => void) | undefined;

    return {
      order,
      flags: () => flags,
      release: () => release?.(),
      steps: {
        setFlags: (update: (was: SheetFlags) => SheetFlags) => {
          order.push('flags');
          flags = update(flags);
        },
        showDone: () => order.push('done'),
        settle: vi.fn(() => order.push('settle')),
        later: (run: () => void) => {
          release = run;

          return 0 as unknown as ReturnType<typeof setTimeout>;
        },
      },
    };
  }

  it('records the answer before it shows anything, so leaving in the pause returns it', () => {
    const run = steps();

    startPause(PAID, 1200, run.steps);

    expect(run.order).toEqual(['flags', 'done']);
    expect(resultOfLeaving(stateOf(run.flags()))).toBe(PAID);
  });

  it('closes with the same answer only once the pause is up', () => {
    const run = steps();

    startPause(PAID, 1200, run.steps);

    expect(run.steps.settle).not.toHaveBeenCalled();

    run.release();

    expect(run.steps.settle).toHaveBeenCalledExactlyOnceWith(PAID);
  });

  it('waits for the pause it was given', () => {
    const later = vi.fn(() => 0 as unknown as ReturnType<typeof setTimeout>);

    startPause(PAID, 750, { ...steps().steps, later });

    expect(later).toHaveBeenCalledWith(expect.any(Function), 750);
  });
});

describe('telling a host what leaving the sheet means', () => {
  it('hands over a function that gives what leaving means for the state it was given', () => {
    const onLeavingChange = vi.fn();
    const state = stateOf(tapped());

    reportLeaving(onLeavingChange, state, undefined);

    const leave = onLeavingChange.mock.calls[0]?.[0] as () => CheckoutResult;

    expect(leave()).toEqual(unconfirmedResult());
  });

  it('uses the sheet’s own strings', () => {
    const onLeavingChange = vi.fn();

    reportLeaving(onLeavingChange, stateOf(tapped()), { outcomeUnknown: 'Ask the shop.' });

    const leave = onLeavingChange.mock.calls[0]?.[0] as () => CheckoutResult;

    expect(leave()).toEqual(unconfirmedResult({ outcomeUnknown: 'Ask the shop.' }));
  });

  it('does nothing for a host that did not ask', () => {
    expect(() => reportLeaving(undefined, stateOf(tapped()), undefined)).not.toThrow();
  });
});
