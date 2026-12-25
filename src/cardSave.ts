import { invoiceIdFrom, normalizeInvoiceId } from './core/invoiceId';
import { readReturnClaim, returnStateMatches } from './core/returnUrl';
import { CheckoutResultCode, CheckoutStatus } from './types';
import type { CheckoutResult, CheckoutResultCodeName } from './types';

/** How a card save ended. */
export const CardSaveStatus = {
  /** The card was vaulted. The token is on your server, not here. */
  Saved: 'saved',

  /** The card was not vaulted, or the link could not be trusted to say it was. */
  NotSaved: 'not_saved',

  /** The payer closed the screen without finishing. */
  Cancelled: 'cancelled',
} as const;

/** Union of the {@link CardSaveStatus} values. */
export type CardSaveStatusName = (typeof CardSaveStatus)[keyof typeof CardSaveStatus];

/**
 * What a finished card save hands back.
 *
 * A tokenization run is not a payment: GetPayIn authorizes one unit of currency to prove the
 * card is live, vaults it, and releases the authorization straight away. So the invoice it
 * runs against is *meant* to end unpaid, and reading it with the payment rules would report
 * every successful save as a failure.
 *
 * This is still only a report of what the return link said. **The token is never on it**:
 * the app-return bridge carries `success`, `invoice_id`, `invoice_status`, `message` and
 * `signature`, and nothing else. The card token reaches you on the `card_token.created`
 * webhook, which is also what tells you the save is real.
 */
export interface CardSaveResult {
  /** How the save ended. */
  readonly status: CardSaveStatusName;

  /** The verification invoice the run went against, when the link named one. */
  readonly invoiceId?: string;

  /**
   * The `external_reference` your server sent on `/init`, as the link carried it.
   *
   * Information only: this package cannot check a signature. Your server verifies the link
   * with the server SDK's `returnLinks.verify`.
   */
  readonly externalReference?: string;

  /**
   * What the link reported as the state of that verification.
   *
   * `AUTHORIZED` while the one-unit hold stands, `VOIDED` once it is released, `CAPTURED`
   * if it was taken. None of them is a failure of the save, and none of them is `PAID`.
   */
  readonly verificationStatus?: string;

  /**
   * Why this is not a save, when the reason is worth branching on.
   *
   * Only `unreadable_return_link`, `wrong_invoice`, `wrong_return_state` and
   * `outcome_unknown` can appear. A card
   * the gateway refused carries no code, exactly as a declined payment does not.
   */
  readonly code?: CheckoutResultCodeName;

  /** Text for the payer, in the language the checkout produced it in. */
  readonly message?: string;

  /** The return link this was read from, when there was one. */
  readonly returnUrl?: string;
}

const UNREADABLE_MESSAGE =
  'The card save returned without a status this package recognises. Check the card on ' +
  'your server before you offer it to the payer again.';

const WRONG_RETURN_STATE_MESSAGE =
  'The return link did not carry the return state this card save was opened with, so it ' +
  "is not this run's result.";

const WRONG_INVOICE_MESSAGE =
  'The return link named a different verification from the one this card save was opened ' +
  "for, so it is not this run's result.";

/** True when the card was vaulted. Still not the token, and still not proof. */
export function isCardSaved(save: CardSaveResult): boolean {
  return save.status === CardSaveStatus.Saved;
}

/**
 * Reads a tokenization run's return link.
 *
 * The link is read by the same strict rules a payment's is — exact field names, values as
 * sent, and a link that repeats a field or carries a name only a looser reader would take
 * for one of them is refused — because it is the same link, signed the same way. What
 * differs is only what a success is allowed to mean: here the invoice is expected to end
 * unpaid, so the state of the verification is reported rather than held against it.
 */
export function readCardSave(
  url: string,
  expectedInvoiceId?: string | number,
  expectedReturnState?: string,
): CardSaveResult {
  const claim = readReturnClaim(url);

  if (claim.code === CheckoutResultCode.UnreadableReturnLink) {
    return {
      status: CardSaveStatus.NotSaved,
      code: CheckoutResultCode.UnreadableReturnLink,
      message: UNREADABLE_MESSAGE,
      returnUrl: url,
    };
  }

  const save: CardSaveResult = {
    status: claim.status === CheckoutStatus.Paid ? CardSaveStatus.Saved : CardSaveStatus.NotSaved,
    ...(claim.invoiceId === undefined ? {} : { invoiceId: claim.invoiceId }),
    ...(claim.invoiceStatus === undefined ? {} : { verificationStatus: claim.invoiceStatus }),
    ...(claim.message === undefined ? {} : { message: claim.message }),
    ...(claim.externalReference === undefined
      ? {}
      : { externalReference: claim.externalReference }),
    returnUrl: url,
  };

  if (save.status === CardSaveStatus.Saved && !returnStateMatches(url, expectedReturnState)) {
    return {
      ...save,
      status: CardSaveStatus.NotSaved,
      code: CheckoutResultCode.WrongReturnState,
      message: WRONG_RETURN_STATE_MESSAGE,
    };
  }

  if (save.status !== CardSaveStatus.Saved || expectedInvoiceId === undefined) {
    return save;
  }

  const expected = invoiceIdFrom(expectedInvoiceId);
  const reported = save.invoiceId === undefined ? undefined : normalizeInvoiceId(save.invoiceId);

  if (expected !== undefined && reported === expected) {
    return save;
  }

  return {
    ...save,
    status: CardSaveStatus.NotSaved,
    code: CheckoutResultCode.WrongInvoice,
    message: WRONG_INVOICE_MESSAGE,
  };
}

/**
 * Reads a card save out of the checkout the package already ran.
 *
 * Both presentations hand back a `CheckoutResult` carrying the raw return link, so the save
 * is read off that link rather than off the payment verdict: a payment reader has already
 * decided that an unpaid invoice is not a success, which for a verification run is exactly
 * backwards.
 *
 * A checkout that went with no link and nobody able to confirm it keeps its
 * `outcome_unknown`: the card may have been saved, which is not a bug.
 */
export function cardSaveFromCheckout(
  checkout: CheckoutResult,
  expectedInvoiceId?: string | number,
  expectedReturnState?: string,
): CardSaveResult {
  if (checkout.status === CheckoutStatus.Cancelled) {
    return {
      status: CardSaveStatus.Cancelled,
      ...(checkout.message === undefined ? {} : { message: checkout.message }),
    };
  }

  if (checkout.returnUrl === undefined) {
    return {
      status: CardSaveStatus.NotSaved,
      code: checkout.code ?? CheckoutResultCode.UnreadableReturnLink,
      message: checkout.message ?? UNREADABLE_MESSAGE,
    };
  }

  return readCardSave(checkout.returnUrl, expectedInvoiceId, expectedReturnState);
}
