import { describe, expect, it } from 'vitest';

import { applyFieldsEvent, emptySnapshot } from '../src/sheet/cardFieldsSnapshot';
import {
  emptySheetState,
  pendingResult,
  unconfirmedResult,
  verdictForPending,
  verdictForResult,
} from '../src/sheet/paymentSheetState';
import type { PaymentSheetState, SheetFlags } from '../src/sheet/paymentSheetState';
import { CheckoutResultCode, CheckoutStatus } from '../src/types';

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
