import { describe, expect, it } from 'vitest';

import { applyFieldsEvent, emptySnapshot } from '../src/sheet/cardFieldsSnapshot';
import type { CardFieldsSnapshot } from '../src/sheet/cardFieldsSnapshot';
import { FieldsFailure } from '../src/sheet/fieldsSession';
import { PaymentWallet } from '../src/sheet/savedCard';
import { defaultSheetStrings } from '../src/sheet/sheetStrings';
import {
  anotherPaymentIsOut,
  canPayByCard,
  chargeIsOut,
  emptySheetState,
  isSettling,
  pausedResult,
  pendingResult,
  resolveHeldFailure,
  resultOfLeaving,
  savedCardWouldBeSecond,
  unconfirmedResult,
  verdictForFailure,
  verdictForResult,
  verdictForWalletFailure,
  walletShown,
  withAnswer,
} from '../src/sheet/paymentSheetState';
import type { PaymentSheetState } from '../src/sheet/paymentSheetState';
import { CheckoutResultCode, CheckoutStatus } from '../src/types';

/** A card box with every field the gateway holds filled in. */
function filledCard(): CardFieldsSnapshot {
  return ['number', 'securityCode', 'expiry'].reduce(
    (snapshot, field) =>
      applyFieldsEvent(snapshot, {
        type: 'change',
        field,
        valid: true,
        empty: false,
        couldBeValid: true,
      }),
    applyFieldsEvent(emptySnapshot(), { type: 'ready', amountMinor: 100, currency: 'EGP' }),
  );
}

function sheet(overrides: Partial<PaymentSheetState> = {}): PaymentSheetState {
  return { ...emptySheetState(filledCard()), ...overrides };
}

const BOTH_WALLETS = [PaymentWallet.ApplePay, PaymentWallet.GooglePay];

describe('what is in flight', () => {
  /**
   * Each of these can finish after the sheet would have closed, and reporting that as
   * cancelled reports a payment that may well have gone through as one that did not.
   */
  it('counts everything a close would lose the answer to', () => {
    expect(isSettling(sheet())).toBe(false);

    for (const state of [
      sheet({ card: { ...filledCard(), charging: true } }),
      sheet({ card: { ...filledCard(), authenticating: true } }),
      sheet({ card: { ...filledCard(), chargeStarted: true } }),
      sheet({ chargingSavedCard: true }),
      sheet({ walletCharging: true }),
      sheet({ walletOpen: true }),
      sheet({ walletChallenge: true }),
    ]) {
      expect(isSettling(state)).toBe(true);
    }
  });

  it('knows a charge the gateway already has', () => {
    expect(chargeIsOut(sheet())).toBe(false);
    expect(chargeIsOut(sheet({ card: { ...filledCard(), chargeStarted: true } }))).toBe(true);
  });

  it('tells a payment the box is not running from one it is', () => {
    expect(anotherPaymentIsOut(sheet({ card: { ...filledCard(), charging: true } }))).toBe(false);
    expect(anotherPaymentIsOut(sheet({ chargingSavedCard: true }))).toBe(true);
  });

  /** A saved card is charged on an invoice of its own, so the two would be two payments. */
  it('refuses a saved card while a wallet that never answered could still charge', () => {
    expect(savedCardWouldBeSecond(sheet())).toBe(false);
    expect(savedCardWouldBeSecond(sheet({ walletUnanswered: true }))).toBe(true);
  });
});

describe('the wallet the sheet shows', () => {
  it('is the one that belongs on the phone', () => {
    expect(walletShown(sheet(), 'ios', BOTH_WALLETS)).toBe(PaymentWallet.ApplePay);
    expect(walletShown(sheet(), 'android', BOTH_WALLETS)).toBe(PaymentWallet.GooglePay);
  });

  it('is gone for good once its page says it cannot show it', () => {
    expect(walletShown(sheet({ walletUnavailable: true }), 'ios', BOTH_WALLETS)).toBeUndefined();
  });

  /** It is one tap from a second charge while anything else is in flight. */
  it('is taken away while another payment is out', () => {
    expect(walletShown(sheet({ chargingSavedCard: true }), 'ios', BOTH_WALLETS)).toBeUndefined();
  });

  /** Its surface is where its own payment runs, so it stays for that one. */
  it('stays while its own payment is the one in flight', () => {
    expect(walletShown(sheet({ walletOpen: true }), 'ios', BOTH_WALLETS)).toBe(
      PaymentWallet.ApplePay,
    );
    expect(walletShown(sheet({ walletCharging: true }), 'ios', BOTH_WALLETS)).toBe(
      PaymentWallet.ApplePay,
    );
    expect(walletShown(sheet({ walletChallenge: true }), 'ios', BOTH_WALLETS)).toBe(
      PaymentWallet.ApplePay,
    );
  });
});

describe('whether the card can be charged', () => {
  it('needs a complete box and nothing else in flight', () => {
    expect(canPayByCard(sheet())).toBe(true);
    expect(canPayByCard(sheet({ card: emptySnapshot() }))).toBe(false);
    expect(canPayByCard(sheet({ chargingSavedCard: true }))).toBe(false);
  });

  it('needs the agreement when the card is being kept', () => {
    expect(canPayByCard(sheet(), { keepTheCard: true })).toBe(false);

    const ticked = applyFieldsEvent(filledCard(), {
      type: 'change',
      field: 'consent',
      valid: true,
      empty: false,
      couldBeValid: true,
    });

    expect(canPayByCard(sheet({ card: ticked }), { keepTheCard: true })).toBe(true);
  });

  /**
   * The gateway ignores an incomplete address outright, and a payer charged without one
   * would never learn why their bank's address check failed.
   */
  it('needs the address when the sheet is collecting one', () => {
    expect(canPayByCard(sheet(), { billingIsComplete: false })).toBe(false);
    expect(canPayByCard(sheet(), { billingIsComplete: true })).toBe(true);
  });
});

/**
 * What leaving means for the sheet. The charge that produced a paid answer is still marked
 * in flight while the sheet tells the payer the payment went through, so a close in that
 * pause must return the answer, not unconfirmed, and never cancelled.
 */
describe('what leaving means', () => {
  it('is cancelled when nothing was ever in flight', () => {
    expect(resultOfLeaving(sheet())).toMatchObject({ status: CheckoutStatus.Cancelled });
  });

  it('is unconfirmed while anything is in flight', () => {
    expect(resultOfLeaving(sheet({ walletOpen: true }))).toMatchObject({
      code: CheckoutResultCode.OutcomeUnknown,
    });
    expect(resultOfLeaving(sheet({ walletUnanswered: true })).code).toBe(
      CheckoutResultCode.OutcomeUnknown,
    );
    expect(resultOfLeaving(sheet({ walletStray: true })).code).toBe(
      CheckoutResultCode.OutcomeUnknown,
    );
  });

  it('is the answer the sheet already has', () => {
    const paid = { status: CheckoutStatus.Paid, invoiceId: '4512' };

    expect(resultOfLeaving(sheet({ answer: paid, walletOpen: true }))).toBe(paid);
  });

  it.each([
    ['a card charge', { card: { ...filledCard(), chargeStarted: true } }],
    ['a wallet charge', { walletCharging: true, walletOpen: true }],
    ['a saved card charge', { chargingSavedCard: true }],
    ['nothing marked', {}],
  ] as const)('is the paid answer during the pause after %s', (_name, flags) => {
    const paid = { status: CheckoutStatus.Paid, invoiceId: '4512' };
    const verdict = verdictForResult(sheet(flags), paid);

    expect(verdict).toMatchObject({ act: 'settle', result: paid });

    if (verdict.act !== 'settle') {
      return;
    }

    const { card, ...held } = sheet(flags);
    const paused = { ...withAnswer(held, verdict.result), card };

    expect(resultOfLeaving(paused)).toBe(paid);
  });

  /** What the page or the server said may well say to try another card. */
  it('says it in the sheet’s own words', () => {
    expect(unconfirmedResult({ outcomeUnknown: 'Ask your bank.' }).message).toBe('Ask your bank.');
  });
});

describe('what a failure means', () => {
  const declined = { type: 'error', failure: FieldsFailure.CardInvalid } as const;
  const fatal = { type: 'error', failure: FieldsFailure.SessionInvalid } as const;

  /** Nobody knows whether this payer paid. */
  it('is unconfirmed once the charge has left', () => {
    expect(
      verdictForFailure(sheet({ card: { ...filledCard(), chargeStarted: true } }), declined),
    ).toMatchObject({ act: 'settle' });
    expect(verdictForFailure(sheet({ walletStray: true }), declined)).toMatchObject({
      act: 'settle',
    });
  });

  /** Offering a retry would free the sheet mid-charge. */
  it('waits while another payment is in flight', () => {
    expect(verdictForFailure(sheet({ walletOpen: true }), fatal)).toMatchObject({ act: 'hold' });
    expect(verdictForFailure(sheet({ walletOpen: true }), declined)).toMatchObject({
      act: 'ignore',
    });
  });

  it('is a retry for a card the gateway refused', () => {
    expect(verdictForFailure(sheet(), declined)).toMatchObject({ act: 'retry' });
    expect(verdictForFailure(sheet(), { ...declined, message: 'Bad card' })).toMatchObject({
      message: 'Bad card',
    });
  });

  /** Something paid it, and the sheet cannot say what. */
  it('is unconfirmed for an invoice GetPayIn says is already paid', () => {
    expect(
      verdictForFailure(sheet(), { type: 'error', failure: FieldsFailure.AlreadyPaid }),
    ).toMatchObject({ act: 'settle', result: { code: CheckoutResultCode.OutcomeUnknown } });
  });

  it('hands the payer to the hosted checkout when the fields cannot run', () => {
    expect(verdictForFailure(sheet(), fatal)).toMatchObject({ act: 'handOver' });
  });

  /** That wallet can still charge, so the hosted checkout would be a second way to pay. */
  it('is unconfirmed after a wallet that never answered', () => {
    expect(verdictForFailure(sheet({ walletUnanswered: true }), fatal)).toMatchObject({
      act: 'settle',
      result: { code: CheckoutResultCode.OutcomeUnknown },
    });
  });

  it('says the checkout could not be shown when there is no fallback', () => {
    expect(verdictForFailure(sheet(), fatal, { fallBackToHostedCheckout: false })).toMatchObject({
      act: 'settle',
      result: { code: CheckoutResultCode.CheckoutUnavailable },
    });
  });
});

describe('what an answer means', () => {
  it('lets the payer try again after a plain decline', () => {
    expect(
      verdictForResult(sheet(), { status: CheckoutStatus.NotPaid, message: 'Declined' }),
    ).toEqual({ act: 'retry', message: 'Declined' });
  });

  it('ends the sheet on a payment, and on a refusal with a code', () => {
    expect(verdictForResult(sheet(), { status: CheckoutStatus.Paid })).toMatchObject({
      act: 'settle',
    });
    expect(
      verdictForResult(sheet(), {
        status: CheckoutStatus.NotPaid,
        code: CheckoutResultCode.WrongInvoice,
      }),
    ).toMatchObject({ act: 'settle' });
  });

  /** Another try could be a second payment, and a payment could be one of two. */
  it('ends unconfirmed after a wallet charge nobody was holding for', () => {
    expect(
      verdictForResult(sheet({ walletStray: true }), { status: CheckoutStatus.Paid }),
    ).toMatchObject({ act: 'settle', result: { code: CheckoutResultCode.OutcomeUnknown } });
  });
});

/**
 * The wallet's surface reports a failure only while nothing has been charged through it, so
 * the wallet the payer opened, and the issuer's check on it, are over by then. Read as a
 * card-box failure while they still count as in flight, it would be held for an answer that
 * never comes.
 */
describe('a failure the wallet’s surface reported', () => {
  const outdated = { type: 'error' as const, failure: FieldsFailure.PageOutdated };

  it('is unconfirmed after a wallet the payer opened, which the sheet marks open and unanswered', () => {
    expect(
      verdictForWalletFailure(sheet({ walletOpen: true, walletUnanswered: true }), outdated),
    ).toMatchObject({
      act: 'settle',
      result: { code: CheckoutResultCode.OutcomeUnknown },
    });
  });

  /**
   * The sheet always sets `walletUnanswered` together with `walletOpen`, so this state is
   * one it never reaches. It only shows what the function does by itself: it stops counting
   * the wallet as open, where the card box's own verdict would hold for it.
   */
  it('stops counting the wallet as open, in a state the sheet does not reach', () => {
    expect(verdictForWalletFailure(sheet({ walletOpen: true }), outdated)).toEqual({
      act: 'handOver',
      error: outdated,
    });
    expect(verdictForFailure(sheet({ walletOpen: true }), outdated)).toEqual({
      act: 'hold',
      error: outdated,
    });
  });

  it('is unconfirmed when a wallet the payer opened never answered, because it can still charge', () => {
    expect(verdictForWalletFailure(sheet({ walletUnanswered: true }), outdated)).toMatchObject({
      act: 'settle',
      result: { code: CheckoutResultCode.OutcomeUnknown },
    });
  });

  it('still waits for a saved card that is in flight', () => {
    expect(verdictForWalletFailure(sheet({ chargingSavedCard: true }), outdated)).toEqual({
      act: 'hold',
      error: outdated,
    });
  });
});

/**
 * The wallet button stays up after a failure, so a merchant whose card payments are paused
 * would otherwise be left with a button that is refused every time it is tapped.
 */
describe('card payments paused, reported by the wallet’s surface', () => {
  const paused = { type: 'error' as const, failure: FieldsFailure.CardAcceptancePaused };

  it('ends the sheet as paused, with nothing charged and no hand-over', () => {
    expect(verdictForWalletFailure(sheet(), paused)).toEqual({
      act: 'settle',
      result: {
        status: CheckoutStatus.NotPaid,
        code: CheckoutResultCode.CardAcceptancePaused,
        message: defaultSheetStrings.cardPaymentsPaused,
      },
    });
  });

  it('ends the sheet as paused though the wallet’s own sheet and check were open', () => {
    expect(
      verdictForWalletFailure(
        sheet({ walletOpen: true, walletUnanswered: true, walletChallenge: true }),
        paused,
      ),
    ).toMatchObject({ act: 'settle', result: { code: CheckoutResultCode.CardAcceptancePaused } });
  });

  it('ends the sheet as paused after the wallet’s charge mark, which the refusal came before', () => {
    expect(
      verdictForWalletFailure(
        sheet({ walletOpen: true, walletUnanswered: true, walletCharging: true }),
        paused,
      ),
    ).toMatchObject({ act: 'settle', result: { code: CheckoutResultCode.CardAcceptancePaused } });
  });

  it('is unconfirmed when a charge nobody was holding for may have gone through', () => {
    expect(verdictForWalletFailure(sheet({ walletStray: true }), paused)).toMatchObject({
      act: 'settle',
      result: { code: CheckoutResultCode.OutcomeUnknown },
    });
  });
});

/**
 * A card-box failure is kept while another payment is in flight, and acted on once that one
 * has ended without paying. It is judged by the rule a failure arriving with nothing in
 * flight is, so the hosted checkout, which says nothing was charged, is never offered for a
 * payment something has already paid.
 */
describe('a card-box failure kept while another payment was in flight', () => {
  const held = (failure: (typeof FieldsFailure)[keyof typeof FieldsFailure]) => ({
    type: 'error' as const,
    failure,
    message: 'Page words.',
  });

  it('is unconfirmed when it said the invoice was already paid, and never handed over', () => {
    expect(resolveHeldFailure(sheet(), held(FieldsFailure.AlreadyPaid))).toEqual({
      result: unconfirmedResult(),
    });
  });

  it('is unconfirmed after a wallet charge nobody was holding for, whatever it said', () => {
    expect(
      resolveHeldFailure(sheet({ walletStray: true }), held(FieldsFailure.LibraryUnavailable)),
    ).toEqual({ result: unconfirmedResult() });
  });

  it('is unconfirmed after a wallet the payer opened that never answered', () => {
    expect(
      resolveHeldFailure(sheet({ walletUnanswered: true }), held(FieldsFailure.PageOutdated)),
    ).toEqual({ result: unconfirmedResult() });
  });

  it('ends a held payment as held, and a paused one as paused, with no hand-over', () => {
    expect(resolveHeldFailure(sheet(), held(FieldsFailure.PaymentPending))).toEqual({
      result: pendingResult(),
    });
    expect(resolveHeldFailure(sheet(), held(FieldsFailure.CardAcceptancePaused))).toEqual({
      result: pausedResult(),
    });
  });

  it('hands the payer over for a failure that means only that the fields cannot run', () => {
    const failure = held(FieldsFailure.LibraryUnavailable);

    expect(resolveHeldFailure(sheet({ chargingSavedCard: true }), failure)).toEqual({
      handOver: failure,
      result: {
        status: CheckoutStatus.NotPaid,
        code: CheckoutResultCode.CheckoutUnavailable,
        message: 'Page words.',
      },
    });
  });

  it('words a hand-over with the sheet’s own text when the page had none', () => {
    expect(
      resolveHeldFailure(
        sheet(),
        { type: 'error', failure: FieldsFailure.LibraryUnavailable },
        { strings: { unavailable: 'Use the website.' } },
      ),
    ).toMatchObject({ result: { message: 'Use the website.' } });
  });

  it('does not hand the payer over when the integrator turned the fall back off', () => {
    const resolved = resolveHeldFailure(sheet(), held(FieldsFailure.LibraryUnavailable), {
      fallBackToHostedCheckout: false,
    });

    expect(resolved).not.toHaveProperty('handOver');
    expect(resolved).toMatchObject({ result: { code: CheckoutResultCode.CheckoutUnavailable } });
  });

  it('is nothing to do for a failure that is only a retry on the same form', () => {
    expect(resolveHeldFailure(sheet(), held(FieldsFailure.CardInvalid))).toBeUndefined();
  });
});
