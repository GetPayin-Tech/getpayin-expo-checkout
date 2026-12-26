import { settlePaidClaim } from '../core/returnUrl';
import { CheckoutResultCode, CheckoutStatus } from '../types';
import type { CheckoutResult } from '../types';
import type { CardFieldsSnapshot } from './cardFieldsSnapshot';
import { hasConsent, isSnapshotComplete } from './cardFieldsSnapshot';
import { isFatalFieldsFailure, sendsPayerToHostedCheckout } from './fieldsSession';
import { FieldsFailure } from './fieldsSession';
import type { FieldsFailureName } from './fieldsSession';
import type { FieldsError } from './fieldsProtocol';
import { walletForPlatform } from './savedCard';
import type { PaymentWalletName } from './savedCard';
import { sheetStrings } from './sheetStrings';
import type { PaymentSheetStrings } from './sheetStrings';

/** Everything the sheet's own decisions are made from. */
export interface PaymentSheetState {
  /** What the card box knows about itself. */
  readonly card: CardFieldsSnapshot;

  /** True while the integrator's own server is charging a saved card. */
  readonly chargingSavedCard: boolean;

  /** True while the payer is in a wallet this sheet opened. */
  readonly walletOpen: boolean;

  /** True once the wallet's page said its charge is out. */
  readonly walletCharging: boolean;

  /** True while the issuer's check is up on the wallet's surface. */
  readonly walletChallenge: boolean;

  /** True once the wallet's page said it cannot show the wallet. */
  readonly walletUnavailable: boolean;

  /**
   * True when a wallet the payer opened has not answered and the sheet has let go.
   *
   * The hold lets go after a grace period so a payer who dismissed the wallet is not
   * stranded, but a wallet slower than that can still charge.
   */
  readonly walletUnanswered: boolean;

  /**
   * True once a wallet charge was marked that nobody was holding for.
   *
   * Its answer reaches a surface that is gone, so from then on no answer this sheet can
   * see is the whole story.
   */
  readonly walletStray: boolean;

  /**
   * True once a wallet page marked its charge before it had stated any version.
   *
   * Such a page predates the protocol and reads a held payment as a decline, so no answer
   * from it other than paid can be trusted to be one.
   */
  readonly walletUnversioned: boolean;

  /** The answer the sheet already has, if any. */
  readonly answer?: CheckoutResult;
}

/** Everything the sheet knows that the card box does not. */
export type SheetFlags = Omit<PaymentSheetState, 'card'>;

/** A sheet that has just opened. */
export function emptySheetState(card: CardFieldsSnapshot): PaymentSheetState {
  return {
    card,
    chargingSavedCard: false,
    walletOpen: false,
    walletCharging: false,
    walletChallenge: false,
    walletUnavailable: false,
    walletUnanswered: false,
    walletStray: false,
    walletUnversioned: false,
  };
}

/**
 * True from when the gateway has the charge until it answers.
 *
 * In between, nothing the page reports can mean "nothing was charged": the answer may
 * simply not have come back.
 */
export function chargeIsOut(state: PaymentSheetState): boolean {
  return state.card.chargeStarted;
}

/**
 * True while closing the sheet would lose the answer to something already under way.
 *
 * An attempt the card box is running, from the tap on Pay — the SDK asks the issuer and
 * then charges, and goes on doing both after the sheet has gone — a charge the gateway
 * has, a saved card your own server is charging, a wallet the payer has opened or whose
 * charge the page has sent, or an issuer's challenge the payer is partway through, on the
 * card or on the wallet. Each can finish after the sheet would have closed, and reporting
 * that as cancelled reports a payment that may well have gone through as one that did not.
 */
export function isSettling(state: PaymentSheetState): boolean {
  return (
    state.card.charging ||
    state.card.authenticating ||
    chargeIsOut(state) ||
    state.chargingSavedCard ||
    state.walletCharging ||
    state.walletOpen ||
    state.walletChallenge
  );
}

/**
 * True while a payment the card box is not running is in flight: a saved card, or a wallet
 * the payer has opened, whose issuer's check is up, or whose charge is out.
 */
export function anotherPaymentIsOut(state: PaymentSheetState): boolean {
  return (
    state.chargingSavedCard || state.walletCharging || state.walletOpen || state.walletChallenge
  );
}

/**
 * True while charging a saved card would be a second payment for this order.
 *
 * Anything in flight, and a wallet the payer opened that has not answered. A saved card is
 * charged on an invoice of its own, so the two would be two payments, which no per-invoice
 * rule on GetPayIn's side can refuse. The card form stays open either way: it pays this
 * invoice, and a second charge on one invoice is refused.
 */
export function savedCardWouldBeSecond(state: PaymentSheetState): boolean {
  return isSettling(state) || state.walletUnanswered;
}

/**
 * The wallet the sheet shows right now, if any.
 *
 * Taken away while anything else is in flight, because it is one tap from a second charge,
 * and kept while its own payment is, because its surface is where that runs.
 */
export function walletShown(
  state: PaymentSheetState,
  platform: string,
  wallets: readonly PaymentWalletName[],
): PaymentWalletName | undefined {
  const itsOwnPaymentIsOut = state.walletCharging || state.walletOpen || state.walletChallenge;

  if (state.walletUnavailable || (isSettling(state) && !itsOwnPaymentIsOut)) {
    return undefined;
  }

  return walletForPlatform(platform, wallets);
}

/**
 * Whether there is enough on the card screen to charge, with nothing else in flight.
 *
 * The box answers for the card. The address is asked separately because the gateway
 * ignores an incomplete one outright, and a payer who filled in half a billing form and
 * was charged without it would never learn why their bank's address check failed.
 */
export function canPayByCard(
  state: PaymentSheetState,
  options: { readonly keepTheCard?: boolean; readonly billingIsComplete?: boolean } = {},
): boolean {
  if (isSettling(state) || !isSnapshotComplete(state.card)) {
    return false;
  }

  if (options.keepTheCard === true && !hasConsent(state.card)) {
    return false;
  }

  return options.billingIsComplete !== false;
}

/**
 * What the sheet settles with when a charge may have gone through and nobody knows.
 *
 * Always the sheet's own words. What the page or your server said goes to the log: it may
 * well say to try another card, which is how one payment becomes two.
 */
export function unconfirmedResult(strings: PaymentSheetStrings = {}): CheckoutResult {
  return {
    status: CheckoutStatus.NotPaid,
    code: CheckoutResultCode.OutcomeUnknown,
    message: sheetStrings(strings).outcomeUnknown,
  };
}

/**
 * What the sheet settles with when the bank has not answered a charge.
 *
 * The payment may still go through, so this is not a decline and never offers a retry or a
 * hand-over: either could be a second payment for the same order. Always the sheet's own
 * words, for the reason {@link unconfirmedResult} gives.
 */
export function pendingResult(strings: PaymentSheetStrings = {}): CheckoutResult {
  return {
    status: CheckoutStatus.NotPaid,
    code: CheckoutResultCode.PaymentPending,
    message: sheetStrings(strings).paymentPending,
  };
}

/**
 * What the sheet settles with when card payments are paused for this merchant.
 *
 * Nothing was charged, and the hosted checkout is paused too, so the payer is told rather
 * than handed over.
 */
export function pausedResult(strings: PaymentSheetStrings = {}): CheckoutResult {
  return {
    status: CheckoutStatus.NotPaid,
    code: CheckoutResultCode.CardAcceptancePaused,
    message: sheetStrings(strings).cardPaymentsPaused,
  };
}

/**
 * What a failure that ends the payment settles with, or `undefined` for any other failure.
 *
 * Two do: `payment_pending` and `card_acceptance_paused`. Neither is a retry, and neither
 * is a reason to go to the hosted checkout.
 */
export function stopResultFor(
  failure: FieldsFailureName,
  strings: PaymentSheetStrings = {},
): CheckoutResult | undefined {
  if (failure === FieldsFailure.PaymentPending) {
    return pendingResult(strings);
  }

  return failure === FieldsFailure.CardAcceptancePaused ? pausedResult(strings) : undefined;
}

/**
 * What leaving the sheet right now means: the payment it is showing, unconfirmed while
 * anything is in flight or a wallet the payer opened has not answered, and cancelled
 * otherwise.
 */
export function resultOfLeaving(
  state: PaymentSheetState,
  strings: PaymentSheetStrings = {},
): CheckoutResult {
  if (state.answer !== undefined) {
    return state.answer;
  }

  if (isSettling(state) || state.walletUnanswered || state.walletStray) {
    return unconfirmedResult(strings);
  }

  return { status: CheckoutStatus.Cancelled, message: 'The payer closed the checkout.' };
}

/**
 * The sheet's flags once it has an answer it is about to show.
 *
 * Set when the sheet starts telling the payer the payment went through, before it closes:
 * the charge that produced the answer is still marked in flight until then, so a leave in
 * that pause would otherwise be read as unconfirmed, or as cancelled when nothing is marked.
 * With the answer recorded, leaving returns it, and the timer that would have closed the
 * sheet settles with the same result.
 */
export function withAnswer(flags: SheetFlags, answer: CheckoutResult): SheetFlags {
  return { ...flags, answer };
}

/** What the sheet does next about something that happened. */
export type SheetVerdict =
  /** Settle the sheet with this result. */
  | { readonly act: 'settle'; readonly result: CheckoutResult }
  /** Show the payer this message and let them try again. */
  | { readonly act: 'retry'; readonly message: string }
  /** Hand the payer to the hosted checkout, for this reason. */
  | { readonly act: 'handOver'; readonly error: FieldsError }
  /** Keep this failure until whatever else is in flight has answered. */
  | { readonly act: 'hold'; readonly error: FieldsError }
  /** Do nothing at all. */
  | { readonly act: 'ignore' };

/**
 * What a failure the card box reported means for this payment.
 *
 * After the charge left (the state says so, or the failure itself says the box had sent it),
 * or after a wallet charge nobody was holding for, nobody knows whether this payer paid, so
 * the sheet settles unconfirmed. Before that, a failure about this attempt is shown for
 * another try, and one that means the fields cannot run hands the payer to the hosted
 * checkout.
 *
 * While another payment is in flight, the box is not what the payer is paying with. A
 * failure that means it cannot run waits for that payment's answer, and any other is left
 * to the box's own message: offering a retry would free the sheet mid-charge. That
 * includes GetPayIn saying the invoice is already paid, which is what the wallet's own
 * charge does to it: its answer says more than the box can.
 *
 * An invoice already paid with nothing else in flight settles unconfirmed: something paid
 * it, and the sheet cannot say what.
 *
 * Two failures end the payment where it stands: `payment_pending`, which says the payment
 * may still go through, and `card_acceptance_paused`, which says nothing was charged and the
 * hosted checkout is paused too. Neither is a retry and neither hands the payer over. They
 * give way to another payment in flight, and to a wallet that may have charged, which can
 * only be reported as unconfirmed.
 *
 * `payment_refused` is the other kind: one attempt, retried on the same form.
 *
 * After a wallet the payer opened that never answered, a failure that means the box cannot
 * run settles unconfirmed. That wallet can still charge, so the hosted checkout would be a
 * second way to pay, and `checkout_unavailable` would say nothing was charged.
 */
export function verdictForFailure(
  state: PaymentSheetState,
  error: FieldsError,
  options: {
    readonly strings?: PaymentSheetStrings;
    readonly fallBackToHostedCheckout?: boolean;
  } = {},
): SheetVerdict {
  const words = sheetStrings(options.strings);
  const stop = stopResultFor(error.failure, options.strings);

  if (
    stop !== undefined &&
    !anotherPaymentIsOut(state) &&
    !state.walletStray &&
    !state.walletUnanswered
  ) {
    return { act: 'settle', result: stop };
  }

  if (chargeIsOut(state) || error.chargeSent === true || state.walletStray) {
    return { act: 'settle', result: unconfirmedResult(options.strings) };
  }

  if (anotherPaymentIsOut(state)) {
    return isFatalFieldsFailure(error.failure) ? { act: 'hold', error } : { act: 'ignore' };
  }

  if (error.failure === FieldsFailure.AlreadyPaid || stop !== undefined) {
    return { act: 'settle', result: unconfirmedResult(options.strings) };
  }

  if (!sendsPayerToHostedCheckout(error.failure)) {
    return { act: 'retry', message: error.message ?? words.cardDeclined };
  }

  if (state.walletUnanswered) {
    return { act: 'settle', result: unconfirmedResult(options.strings) };
  }

  if (options.fallBackToHostedCheckout === false) {
    return {
      act: 'settle',
      result: {
        status: CheckoutStatus.NotPaid,
        code: CheckoutResultCode.CheckoutUnavailable,
        message: error.message ?? words.unavailable,
      },
    };
  }

  return { act: 'handOver', error };
}

/** What the sheet does with a card-box failure it kept while another payment was in flight. */
export interface HeldFailureResolution {
  /** What the sheet settles with. */
  readonly result: CheckoutResult;

  /** The failure to hand the payer over for, when the sheet is handing them over. */
  readonly handOver?: FieldsError;
}

/**
 * What a card-box failure kept while another payment was in flight means once that payment
 * has ended without paying, or `undefined` when nothing is left to do.
 *
 * Judged by the same rule as a failure that arrives with nothing in flight, so a failure
 * that said the invoice was already paid ends unconfirmed, a payment held or paused ends as
 * that, and the hosted checkout is offered only to a payer who may be offered it. The
 * payment that ended is no longer in flight, whatever the state the caller still holds says.
 * A wallet the payer opened that never answered, or a charge nobody was holding for, still
 * counts, because either can charge later.
 */
export function resolveHeldFailure(
  state: PaymentSheetState,
  held: FieldsError,
  options: {
    readonly strings?: PaymentSheetStrings;
    readonly fallBackToHostedCheckout?: boolean;
  } = {},
): HeldFailureResolution | undefined {
  const verdict = verdictForFailure(
    {
      ...state,
      chargingSavedCard: false,
      walletCharging: false,
      walletOpen: false,
      walletChallenge: false,
    },
    held,
    options,
  );

  if (verdict.act === 'settle') {
    return { result: verdict.result };
  }

  if (verdict.act !== 'handOver') {
    return undefined;
  }

  return {
    handOver: verdict.error,
    result: {
      status: CheckoutStatus.NotPaid,
      code: CheckoutResultCode.CheckoutUnavailable,
      message: verdict.error.message ?? sheetStrings(options.strings).unavailable,
    },
  };
}

/**
 * What a failure the wallet's surface reported means for this payment.
 *
 * The surface reports it only while nothing has been charged through it, so the wallet the
 * payer opened, and the issuer's check on it, are over. Read as any card-box failure is,
 * they would be another payment in flight, and a failure that ends the payment would wait
 * for an answer that is never coming. A wallet the payer opened that never answered still
 * counts: it can charge later, so the payment is reported as unconfirmed.
 *
 * `card_acceptance_paused` is the exception: the server refuses before any charge is made,
 * so the wallet's charge mark and the wait for its answer are over with it, and the sheet
 * ends as paused.
 */
export function verdictForWalletFailure(
  state: PaymentSheetState,
  error: FieldsError,
  options: {
    readonly strings?: PaymentSheetStrings;
    readonly fallBackToHostedCheckout?: boolean;
  } = {},
): SheetVerdict {
  const refusedBeforeCharging = error.failure === FieldsFailure.CardAcceptancePaused;

  return verdictForFailure(
    {
      ...state,
      walletOpen: false,
      walletChallenge: false,
      ...(refusedBeforeCharging ? { walletCharging: false, walletUnanswered: false } : {}),
    },
    error,
    options,
  );
}

/**
 * What an answer means for the sheet.
 *
 * A plain decline — not paid, with no code on it — is the payer's to try again after.
 * Anything else ends the sheet, a payment the bank has not answered among it, which is put
 * in the sheet's own words. After a wallet charge nobody was holding for, any answer
 * ends it unconfirmed: another try could be a second payment, and a payment could be one
 * of two. After a charge from a page that stated no version, any answer but paid ends it
 * unconfirmed too: that page reads a held payment as a decline.
 */
export function verdictForResult(
  state: PaymentSheetState,
  result: CheckoutResult,
  strings: PaymentSheetStrings = {},
): SheetVerdict {
  if (state.walletStray) {
    return { act: 'settle', result: unconfirmedResult(strings) };
  }

  if (state.walletUnversioned && result.status !== CheckoutStatus.Paid) {
    return { act: 'settle', result: unconfirmedResult(strings) };
  }

  if (result.status === CheckoutStatus.NotPaid && result.code === undefined) {
    return { act: 'retry', message: result.message ?? sheetStrings(strings).cardDeclined };
  }

  if (result.code === CheckoutResultCode.PaymentPending) {
    return {
      act: 'settle',
      result: { ...result, message: sheetStrings(strings).paymentPending },
    };
  }

  return { act: 'settle', result };
}

/**
 * Whether a saved card's answer is one the sheet can read: a result whose `status` is
 * `paid`, `not_paid` or `cancelled`.
 *
 * The answer comes from the integrator's own function, typed but not checked, and it is
 * easy to forward a server's body as it stands, with its own `status` in its own words.
 * Settled as it is, that would end the sheet with a result that has no status the app can
 * act on.
 */
function isKnownAnswer(answer: CheckoutResult): boolean {
  if (typeof answer !== 'object' || answer === null) {
    return false;
  }

  return (
    answer.status === CheckoutStatus.Paid ||
    answer.status === CheckoutStatus.NotPaid ||
    answer.status === CheckoutStatus.Cancelled
  );
}

/**
 * What the sheet does when the wallet's page says the bank has not answered its charge.
 *
 * Read as any answer is: the payment may still go through, so it ends held, and after a
 * wallet charge nobody was holding for it ends unconfirmed like every other answer.
 */
export function verdictForPending(
  state: PaymentSheetState,
  strings: PaymentSheetStrings = {},
): SheetVerdict {
  return verdictForResult(state, pendingResult(strings), strings);
}

/**
 * What a saved card's answer means for the sheet.
 *
 * `chargeSavedCard` is the integrator's own call to their own server, and when the issuer
 * challenges the payer it is also where the challenge runs, so whatever it returns is the
 * end of that charge. The sheet reads it the way it reads anything in flight:
 *
 * - An answer that is not a result with a known `status` is unconfirmed: the charge may be
 *   alive on the merchant's server, as it is for any answer the sheet cannot read.
 * - `cancelled` is unconfirmed too. It is what a challenge settles with when the payer
 *   closes it, and a payer can close it after answering the issuer, with the charge already
 *   on its way, so it is never reported as nothing having happened.
 * - Anything else is a claim of payment and goes through the rule every claim does: only an
 *   invoice that is `PAID` is paid. A charge on a token makes an invoice of its own, so it
 *   is not held to the sheet's `expectedInvoiceId`.
 * - Any answer carrying `payment_pending` ends the sheet as `not_paid` and held, whatever
 *   invoice status it came with and whether its status is `paid` or `not_paid`: a held
 *   charge is not a payment, and no other card is offered. A `cancelled` status is the
 *   exception: it is read first, so with `payment_pending` it ends as `outcome_unknown`.
 *   The `payment_pending` rule itself is read before the paid-claim rule, which would
 *   otherwise replace its code with an unexpected invoice status.
 *
 * What is left is read as every other answer is: a plain decline is the payer's to try
 * again after, and anything else ends the sheet.
 */
export function verdictForSavedCard(
  state: PaymentSheetState,
  answer: CheckoutResult,
  strings: PaymentSheetStrings = {},
): SheetVerdict {
  if (!isKnownAnswer(answer) || answer.status === CheckoutStatus.Cancelled) {
    return { act: 'settle', result: unconfirmedResult(strings) };
  }

  if (answer.code === CheckoutResultCode.PaymentPending) {
    return verdictForResult(state, { ...answer, status: CheckoutStatus.NotPaid }, strings);
  }

  return verdictForResult(state, settlePaidClaim(answer), strings);
}
