import { describe, expect, it } from 'vitest';

import { applyFieldsEvent, emptySnapshot } from '../src/sheet/cardFieldsSnapshot';
import {
  anotherPaymentIsOut,
  emptySheetState,
  flagsAfterSavedCardVerdict,
  flagsAfterStepUp,
  isSettling,
  pendingResult,
  resultOfLeaving,
  savedCardWouldBeSecond,
  unconfirmedResult,
  verdictForPending,
  verdictForResult,
  verdictForSavedCard,
  walletShown,
} from '../src/sheet/paymentSheetState';
import type { PaymentSheetState, SheetFlags } from '../src/sheet/paymentSheetState';
import { PaymentWallet } from '../src/sheet/savedCard';
import type { SavedCardAnswer } from '../src/sheet/savedCard';
import { CheckoutResultCode, CheckoutStatus } from '../src/types';

const CARD = applyFieldsEvent(emptySnapshot(), {
  type: 'ready',
  amountMinor: 100,
  currency: 'EGP',
});

const CHALLENGE: SavedCardAnswer = {
  requiresAuthentication: true,
  stepUpUrl: 'https://shop.example.com/step-up/abc',
  invoiceId: 4512,
};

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
 * The saved card stays in flight through the issuer's check. These are the two functions the
 * sheet sets its flag with, run through the sequence the sheet runs: a tap, an answer, and
 * the check ending.
 */
describe('a saved card’s charge, from the tap to the end of the check', () => {
  it('stays in flight when the answer is the issuer’s check', () => {
    const verdict = verdictForSavedCard(
      { ...stateOf(tapped()), chargingSavedCard: false },
      CHALLENGE,
    );
    const flags = flagsAfterSavedCardVerdict(tapped(), verdict);

    expect(verdict.act).toBe('stepUp');
    expect(flags.chargingSavedCard).toBe(true);
    expect(isSettling(stateOf(flags))).toBe(true);
    expect(anotherPaymentIsOut(stateOf(flags))).toBe(true);
  });

  it('keeps every other way to pay shut while the check is up', () => {
    const flags = flagsAfterSavedCardVerdict(
      tapped(),
      verdictForSavedCard(stateOf(tapped()), CHALLENGE),
    );

    expect(savedCardWouldBeSecond(stateOf(flags))).toBe(true);
    expect(walletShown(stateOf(flags), 'ios', [PaymentWallet.ApplePay])).toBeUndefined();
    expect(resultOfLeaving(stateOf(flags))).toEqual(unconfirmedResult());
  });

  it.each([
    ['a paid result', { status: CheckoutStatus.Paid } as SavedCardAnswer],
    ['a decline', { status: CheckoutStatus.NotPaid } as SavedCardAnswer],
    [
      'an answer the sheet cannot show',
      { requiresAuthentication: true, stepUpUrl: 'http://x', invoiceId: 1 } as SavedCardAnswer,
    ],
  ])('is no longer in flight when the answer is %s', (_label, answer) => {
    const verdict = verdictForSavedCard({ ...stateOf(tapped()), chargingSavedCard: false }, answer);
    const flags = flagsAfterSavedCardVerdict(tapped(), verdict);

    expect(flags.chargingSavedCard).toBe(false);
    expect(isSettling(stateOf(flags))).toBe(false);
  });

  it('is no longer in flight once the check has ended, whichever way', () => {
    const inCheck = flagsAfterSavedCardVerdict(
      tapped(),
      verdictForSavedCard(stateOf(tapped()), CHALLENGE),
    );
    const after = flagsAfterStepUp(inCheck);

    expect(after.chargingSavedCard).toBe(false);
    expect(isSettling(stateOf(after))).toBe(false);
    expect(savedCardWouldBeSecond(stateOf(after))).toBe(false);
  });

  it('changes nothing else about the sheet', () => {
    const before: SheetFlags = { ...tapped(), walletStray: true, walletUnanswered: true };

    expect(flagsAfterStepUp(before)).toEqual({ ...before, chargingSavedCard: false });
    expect(flagsAfterSavedCardVerdict(before, { act: 'ignore' })).toEqual({
      ...before,
      chargingSavedCard: false,
    });
  });
});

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

  it('is what any answer carrying that code is read as', () => {
    expect(verdictForPending(stateOf(tapped()))).toEqual(
      verdictForResult(stateOf(tapped()), pendingResult()),
    );
  });
});
