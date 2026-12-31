import { parseUrl } from '../core/url';

/**
 * Why hosted card fields could not take this payment.
 *
 * Straight from GetPayIn's hosted-fields contract. The fatal ones are where the fields
 * cannot run at all, and all of them but `already_paid`, `payment_pending` and
 * `card_acceptance_paused` send the payer to `checkout_url`; everything else is about one
 * attempt and the payer can try again on the same form.
 */
export const FieldsFailure = {
  /** Hosted fields are off for this company, or the gateway refused a capture context. */
  FieldsUnavailable: 'fields_unavailable',

  /** This payment is a card verification, a subscription or an installment plan. */
  FieldsUnsupported: 'fields_unsupported',

  /** The client token expired (60 minutes) or was never valid. */
  SessionInvalid: 'session_invalid',

  /** The page is not served from the integration's registered origin. */
  OriginNotAllowed: 'origin_not_allowed',

  /** The integration itself has been switched off in the GetPayIn dashboard. */
  IntegrationInactive: 'integration_inactive',

  /** The payment the client token names is gone, or was never there. */
  PaymentNotFound: 'payment_not_found',

  /**
   * GetPayIn says the invoice is already paid.
   *
   * Sent at every step of the fields, the first one included, so it can be the payer's own
   * payment from a minute ago in another tab. It is the one fatal failure that does not
   * send the payer to the hosted checkout: the sheet reports `outcome_unknown`, so the app
   * reads the invoice rather than creating a second payment for the order.
   */
  AlreadyPaid: 'already_paid',

  /** The invoice can no longer be paid: cancelled, voided or otherwise closed. */
  NotPayable: 'not_payable',

  /** The payment's checkout has expired. */
  Expired: 'expired',

  /** The card field library could not load: a content blocker, or a CSP that forbids it. */
  LibraryUnavailable: 'library_unavailable',

  /**
   * The card fields page you host is older than this package.
   *
   * Not one of GetPayIn's codes: this package reports it, in four cases. The page's first
   * message carries no key, because such a page would charge the card and then post an
   * answer the box has to refuse. The page states no version, or an older one, on `ready`.
   * The wallet page has not written its version mark within 4 seconds. Or a charge was
   * answered by a payment message without `pending`, which cannot say whether the bank
   * answered: that one comes after the charge was sent, so the sheet settles it as
   * `outcome_unknown` rather than handing the payer over. The other three are caught before
   * the payer can pay.
   */
  PageOutdated: 'page_outdated',

  /** Card payments for this merchant are temporarily refused by failed-payment velocity. */
  PaymentsPaused: 'payments_paused',

  /** The card the payer entered is not usable. */
  CardInvalid: 'card_invalid',

  /** The payment keeps the card, and the payer has not ticked the box that agrees to it. */
  ConsentRequired: 'consent_required',

  /** The expiry the payer entered is not usable. */
  ExpiryInvalid: 'expiry_invalid',

  /** 3-D Secure came back as not authenticated. */
  AuthenticationFailed: 'authentication_failed',

  /** The payer cancelled the 3-D Secure challenge, or it timed out. */
  AuthenticationAbandoned: 'authentication_abandoned',

  /** The fields were mounted twice on one instance. */
  AlreadyMounted: 'already_mounted',

  /** A charge for this payment is already running. */
  InProgress: 'in_progress',

  /**
   * The bank has not answered an earlier charge on this payment, so it may still go through.
   *
   * A 409 that also says `pending: true`. Never retried and never handed to the hosted
   * checkout, which would be a second way to pay the same order: the sheet reports
   * `payment_pending` and the app waits for the `invoice.paid` webhook.
   */
  PaymentPending: 'payment_pending',

  /**
   * The attempt was refused before 3-D Secure began, and the card was not charged.
   *
   * About one attempt: the payer can try another card on the same mounted fields.
   */
  PaymentRefused: 'payment_refused',

  /**
   * Card payments are paused for this merchant (a 423), so nothing was charged.
   *
   * The hosted checkout is paused too, so the sheet stops and says so rather than handing
   * the payer to it.
   */
  CardAcceptancePaused: 'card_acceptance_paused',

  /** Something this package does not recognise, treated as fatal. */
  Unknown: 'unknown',
} as const;

/** Union of the {@link FieldsFailure} values. */
export type FieldsFailureName = (typeof FieldsFailure)[keyof typeof FieldsFailure];

/** The failures where the fields cannot run at all for this payment. */
const FATAL = new Set<FieldsFailureName>([
  FieldsFailure.FieldsUnavailable,
  FieldsFailure.FieldsUnsupported,
  FieldsFailure.SessionInvalid,
  FieldsFailure.OriginNotAllowed,
  FieldsFailure.IntegrationInactive,
  FieldsFailure.PaymentNotFound,
  FieldsFailure.AlreadyPaid,
  FieldsFailure.NotPayable,
  FieldsFailure.Expired,
  FieldsFailure.LibraryUnavailable,
  FieldsFailure.PageOutdated,
  FieldsFailure.PaymentsPaused,
  FieldsFailure.PaymentPending,
  FieldsFailure.CardAcceptancePaused,
  FieldsFailure.Unknown,
]);

/** The failures after which the hosted checkout is no way out, whatever else they mean. */
const NO_HANDOVER = new Set<FieldsFailureName>([
  FieldsFailure.AlreadyPaid,
  FieldsFailure.PaymentPending,
  FieldsFailure.CardAcceptancePaused,
]);

const BY_WIRE_NAME = new Map<string, FieldsFailureName>(
  Object.values(FieldsFailure).map((failure) => [failure, failure]),
);

/**
 * The failure `code` names, or `unknown` when it names none of them.
 *
 * Unknown is deliberately fatal: a code this package has not heard of is a code whose
 * consequences it cannot reason about, and the hosted checkout always works.
 */
export function fieldsFailureFromCode(code: string | undefined): FieldsFailureName {
  if (code === undefined) {
    return FieldsFailure.Unknown;
  }

  return BY_WIRE_NAME.get(code.trim().toLowerCase()) ?? FieldsFailure.Unknown;
}

/** True when the fields cannot run at all for this payment. */
export function isFatalFieldsFailure(failure: FieldsFailureName): boolean {
  return FATAL.has(failure);
}

/**
 * True when the only way left to take this payment is the hosted checkout.
 *
 * Never for `already_paid`: a paid invoice has nothing left to take, and sending the payer
 * to pay it again is how one order is paid for twice. Never for `payment_pending` either,
 * for the same reason: the payment may still go through. And never for
 * `card_acceptance_paused`, because the hosted checkout is paused too.
 */
export function sendsPayerToHostedCheckout(failure: FieldsFailureName): boolean {
  return isFatalFieldsFailure(failure) && !NO_HANDOVER.has(failure);
}

/**
 * One payment, as `POST /v2/integration/init` with `mode: "fields"` described it.
 *
 * Your server makes that call — it is signed with your hash token, which must never reach
 * the app — and passes this block on. Everything here is safe on a device: the client token
 * is encrypted, lasts 60 minutes, names exactly one payment, and cannot create, refund or
 * read anything.
 */
export interface PayLinkFieldsSession {
  /** Authorises the fields calls. Carried as a bearer token, never in a URL. */
  readonly clientToken: string;

  /** Where GetPayIn serves the fields SDK the page loads. */
  readonly sdkUrl: string;

  /** The origin registered on the integration, which the fields page must be served from. */
  readonly origin: string;

  /** The hosted checkout, which is the fallback for everything the fields cannot do. */
  readonly checkoutUrl: string;

  /** The invoice this payment is for, as `/init` reported it. */
  readonly invoiceId?: string | number;

  /** When the client token stops working. */
  readonly expiresAt?: Date;

  /**
   * The card save this payment was opened with, when it was opened with one.
   *
   * `/init` answers with one for a payment asked for with `tokenize`, and with nothing for
   * an ordinary sale. It is GetPayIn's own reference for the save and there is nothing to do
   * with it here; the sheet reads it to know what this payment was for.
   */
  readonly tokenizationId?: string;
}

function mapAt(source: Record<string, unknown>, key: string): Record<string, unknown> | undefined {
  const value = source[key];

  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function stringAt(source: Record<string, unknown>, key: string): string | undefined {
  const value = source[key];

  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

function scalarAt(source: Record<string, unknown>, key: string): string | number | undefined {
  const value = source[key];

  return typeof value === 'string' || typeof value === 'number' ? value : undefined;
}

/**
 * Reads the session out of what `/init` answered.
 *
 * Takes either the whole envelope or its `data` block, because a server that forwards "the
 * payment" to its app sends one or the other and neither is wrong. `undefined` when the
 * response carries no `fields` block at all, which is what a company without hosted fields
 * gets: the caller falls back to `checkout_url`.
 */
export function fieldsSessionFromInit(
  response: Record<string, unknown>,
): PayLinkFieldsSession | undefined {
  const data = mapAt(response, 'data') ?? response;
  const fields = mapAt(data, 'fields');
  const checkoutUrl = stringAt(data, 'checkout_url') ?? stringAt(data, 'checkoutUrl');

  if (fields === undefined || checkoutUrl === undefined) {
    return undefined;
  }

  const clientToken = stringAt(fields, 'client_token') ?? stringAt(fields, 'clientToken');
  const sdkUrl = stringAt(fields, 'sdk_url') ?? stringAt(fields, 'sdkUrl');
  const origin = stringAt(fields, 'origin');

  if (clientToken === undefined || sdkUrl === undefined || origin === undefined) {
    return undefined;
  }

  const invoiceId = scalarAt(data, 'invoice_id') ?? scalarAt(data, 'invoiceId');
  const expiry = stringAt(fields, 'expires_at') ?? stringAt(data, 'expires_at');
  const expiresAt = expiry === undefined ? undefined : new Date(expiry);
  const tokenizationId = stringAt(data, 'tokenization_id') ?? stringAt(data, 'tokenizationId');

  return {
    clientToken,
    sdkUrl,
    origin,
    checkoutUrl,
    ...(invoiceId === undefined ? {} : { invoiceId }),
    ...(expiresAt === undefined || Number.isNaN(expiresAt.getTime()) ? {} : { expiresAt }),
    ...(tokenizationId === undefined ? {} : { tokenizationId }),
  };
}

/** True once the client token can no longer be used, so the caller can mint a new one. */
export function hasSessionExpired(session: PayLinkFieldsSession, now = new Date()): boolean {
  return session.expiresAt !== undefined && session.expiresAt.getTime() <= now.getTime();
}

/**
 * True when this payment was opened to keep the payer's card as well as charge it.
 *
 * The save needs the payer's agreement on GetPayIn's own row, which the sheet draws when it
 * is configured with `keepTheCard`. A payment opened for a save and taken without that row
 * is paid and keeps no card.
 */
export function wasOpenedToKeepTheCard(session: PayLinkFieldsSession): boolean {
  return session.tokenizationId !== undefined;
}

/**
 * True when `pageUrl` is served from the origin this session was issued for.
 *
 * The origin is baked into the capture context CyberSource issues and checked on every
 * call, so a page served from anywhere else renders no fields at all. Checking it here
 * turns that silence into an error the integrator can read.
 */
export function sessionServesFrom(session: PayLinkFieldsSession, pageUrl: string): boolean {
  const page = parseUrl(pageUrl);
  const registered = parseUrl(session.origin);

  if (page === undefined || registered === undefined) {
    return false;
  }

  return page.scheme === registered.scheme && page.authority === registered.authority;
}
