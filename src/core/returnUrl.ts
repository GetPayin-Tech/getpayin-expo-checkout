import type { CheckoutResult } from '../types';
import { CheckoutResultCode, CheckoutStatus } from '../types';
import { invoiceIdFrom, normalizeInvoiceId } from './invoiceId';
import {
  decodeQueryComponent,
  isSameTarget,
  normalizeToken,
  parseUrl,
  rawQueryNames,
  readQuery,
} from './url';

/*
 * The fields of GetPayIn's return link, as GetPayIn sends it:
 *
 *   myapp://payment-return?success=1&invoice_id=4512&invoice_status=PAID&message=…&signature=…
 *
 * `success` is `1` or `0`. Only `success`, `invoice_id`, `invoice_status`, `message` and
 * `external_reference` are read into a result, and `state` is read to check a link against
 * the `return_state` the app expected. A reader that also accepted other names (`status`,
 * `result`, …) would let a field GetPayIn adds later decide the outcome without anyone
 * noticing.
 *
 * The names must match exactly and the values are taken as sent. A link that repeats any
 * field, or that carries a name only a looser reader would take for one of these, such as
 * `Success`, `invoiceId` or `%73uccess`, is unreadable. That keeps this reader and a server
 * that checks the link's `signature` from ever reading different values out of the same
 * link. None of this proves a payment happened; that is what the `invoice.paid` webhook on
 * the server is for.
 */
const SUCCESS_KEY = 'success';
const INVOICE_KEY = 'invoice_id';
const INVOICE_STATUS_KEY = 'invoice_status';
const MESSAGE_KEY = 'message';
const EXTERNAL_REFERENCE_KEY = 'external_reference';
const STATE_KEY = 'state';
const READ_KEYS = new Set([
  SUCCESS_KEY,
  INVOICE_KEY,
  INVOICE_STATUS_KEY,
  MESSAGE_KEY,
  EXTERNAL_REFERENCE_KEY,
  STATE_KEY,
]);

/**
 * What a `return_state` can be: 1 to 128 letters, digits, `-` and `_`.
 *
 * The server refuses anything else on `/init`, and none of those characters is ever
 * percent-encoded, so the value a link carries is byte for byte the value that was sent.
 */
export const RETURN_STATE_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

/**
 * The read keys with case and separators collapsed, for spotting a name that is not one of
 * them but that another reader of the same link could take for one.
 */
const READ_TOKENS = new Set([...READ_KEYS].map((key) => normalizeToken(key)));

/**
 * The one `invoice_status` that means the invoice is settled in full.
 *
 * `UNPAID`, `PARTIALLY_PAID` and `AUTHORIZED` are not orders to fulfil, so a link carrying
 * one of them is reported as `not_paid` however its `success` flag reads.
 */
const PAID_INVOICE_STATUSES = new Set(['paid']);

const UNREADABLE_MESSAGE =
  'The checkout returned without a status this package recognises. Confirm the invoice on ' +
  'your server before you treat it as paid.';

const WRONG_INVOICE_MESSAGE =
  'The return link named a different invoice from the one this checkout was opened for, ' +
  "so it is not this checkout's result.";

const WRONG_RETURN_STATE_MESSAGE =
  "The return link did not carry the return state this checkout was opened with, so it is not this checkout's result.";

const UNEXPECTED_STATUS_MESSAGE =
  'The checkout reported the invoice as something other than paid in full. Confirm it on ' +
  'your server before you treat it as paid.';

/** True when `url` is the return link the checkout was opened with. */
export function matchesReturnUrl(url: string, returnUrl: string): boolean {
  return isSameTarget(url, returnUrl);
}

/** The single value of `key`, or `undefined` when it is absent or empty. */
function readField(
  params: ReadonlyMap<string, readonly string[]>,
  key: string,
): string | undefined {
  const value = params.get(key)?.[0];

  return value === undefined || value === '' ? undefined : value;
}

/** The link's own message, with blank text treated as no message at all. */
function readMessage(params: ReadonlyMap<string, readonly string[]>): string | undefined {
  const value = readField(params, MESSAGE_KEY);

  return value === undefined || value.trim() === '' ? undefined : value;
}

/**
 * True when the link repeats any field.
 *
 * Every field, not only the four that are read: a repeated `signature` is how a server
 * that checks it and this reader could be made to disagree about which copy of the link
 * they are looking at.
 */
function repeatsAField(params: ReadonlyMap<string, readonly string[]>): boolean {
  return [...params.values()].some((values) => values.length > 1);
}

/** A bracket or a control character in a field name. */
// eslint-disable-next-line no-control-regex
const UNSAFE_CHARACTER = /[[\]\x00-\x1F\x7F]/;

/** True when `name` holds a bracket or a control character, as written or once decoded. */
function hasUnsafeCharacter(name: string): boolean {
  return UNSAFE_CHARACTER.test(name) || UNSAFE_CHARACTER.test(decodeQueryComponent(name));
}

/**
 * True when a field name is not one of those read, yet collapses onto one of them.
 *
 * `Success`, `INVOICE_ID`, `invoiceId` and `%73uccess` all reach a reader that folds case,
 * ignores separators or decodes names before matching. A server verifying the signature
 * over the raw query string would not see them as those fields, so the link is refused
 * rather than read one way here and another way there. A name with a bracket or a control
 * character in it, written or encoded, is refused too, because a server may read it as one
 * of them.
 */
function hasAmbiguousName(names: readonly string[]): boolean {
  return names.some(
    (name) =>
      hasUnsafeCharacter(name) ||
      (!READ_KEYS.has(name) &&
        (READ_TOKENS.has(normalizeToken(name)) ||
          READ_TOKENS.has(normalizeToken(decodeQueryComponent(name))))),
  );
}

/** Maps GetPayIn's `success` flag onto an outcome; anything but `1` or `0` is unreadable. */
function readStatus(success: string | undefined): CheckoutResult['status'] | undefined {
  if (success === '1') {
    return CheckoutStatus.Paid;
  }

  if (success === '0') {
    return CheckoutStatus.NotPaid;
  }

  return undefined;
}

/**
 * The result for a link whose own fields could not be read.
 *
 * The link's own `message` is dropped rather than shown. GetPayIn's bridge always sends
 * one, so keeping it would make this indistinguishable from a genuine decline — and a link
 * reading `success=true&message=Payment+completed` would tell the payer the payment
 * succeeded while the app was told it had not. `code` is what an app branches on.
 */
function unreadableResult(url: string): CheckoutResult {
  return {
    status: CheckoutStatus.NotPaid,
    code: CheckoutResultCode.UnreadableReturnLink,
    message: UNREADABLE_MESSAGE,
    returnUrl: url,
  };
}

/**
 * Refuses a `paid` whose `invoice_status` is not `PAID`.
 *
 * Only a downgrade, never an upgrade: a `success=0` carrying `invoice_status=PAID` stays
 * `not_paid`. A link with no `invoice_status` at all is left as it was, so a change that
 * stops GetPayIn sending the field does not turn every payment into a failure.
 */
function bindToInvoiceStatus(result: CheckoutResult): CheckoutResult {
  if (result.status !== CheckoutStatus.Paid || result.invoiceStatus === undefined) {
    return result;
  }

  if (PAID_INVOICE_STATUSES.has(normalizeToken(result.invoiceStatus))) {
    return result;
  }

  return {
    ...result,
    status: CheckoutStatus.NotPaid,
    code: CheckoutResultCode.UnexpectedInvoiceStatus,
    message: UNEXPECTED_STATUS_MESSAGE,
  };
}

/**
 * What the link says, before any rule about what it is allowed to mean.
 *
 * A link whose fields cannot be read becomes `not_paid` with `unreadable_return_link`,
 * never `paid`: the app is not allowed to decide that something succeeded. Everything else
 * is reported as sent, so a reader that is not settling a payment — a card save, where the
 * invoice is meant to stay unpaid — can decide for itself what the claim is worth.
 */
export function readReturnClaim(url: string): CheckoutResult {
  const query = parseUrl(url)?.query ?? '';
  const params = readQuery(query);

  if (repeatsAField(params) || hasAmbiguousName(rawQueryNames(query))) {
    return unreadableResult(url);
  }

  const status = readStatus(readField(params, SUCCESS_KEY));

  if (status === undefined) {
    return unreadableResult(url);
  }

  const invoiceId = readField(params, INVOICE_KEY);
  const invoiceStatus = readField(params, INVOICE_STATUS_KEY);
  const message = readMessage(params);
  const externalReference = readField(params, EXTERNAL_REFERENCE_KEY);

  return {
    status,
    ...(invoiceId === undefined ? {} : { invoiceId }),
    ...(invoiceStatus === undefined ? {} : { invoiceStatus }),
    ...(message === undefined ? {} : { message }),
    ...(externalReference === undefined ? {} : { externalReference }),
    returnUrl: url,
  };
}

/**
 * Turns a return link into a payment result.
 *
 * The claim the link makes, with the one rule every payment claim goes through: an invoice
 * that is not paid in full is not an order to fulfil. The `invoice.paid` webhook on your
 * server is what settles it either way.
 */
export function readCheckoutResult(url: string): CheckoutResult {
  return bindToInvoiceStatus(readReturnClaim(url));
}

/**
 * The invoice a return link names, read even when the rest of the link cannot be.
 *
 * `undefined` when the link names none, or names one more than once. It says only which
 * checkout the link is for, never how that checkout ended: {@link readReturnClaim} decides
 * that.
 */
export function readReturnInvoiceId(url: string): string | undefined {
  const values = readQuery(parseUrl(url)?.query ?? '').get(INVOICE_KEY);

  return values === undefined || values.length !== 1 || values[0] === '' ? undefined : values[0];
}

/**
 * The `state` a return link carries, or `undefined` when it carries none the server could
 * have sent.
 *
 * That is `undefined` for a state given twice, for a name only a looser reader would take
 * for `state` (`State`, `%73tate`), and for a value that is not 1 to 128 letters, digits,
 * `-` and `_`. The link is read the way a server checking it reads it, so a link cannot show
 * this reader one value and another reader a different one.
 */
export function readReturnState(url: string): string | undefined {
  const query = parseUrl(url)?.query ?? '';
  const values = readQuery(query).get(STATE_KEY);
  const otherNames = rawQueryNames(query).some(
    (name) =>
      name !== STATE_KEY &&
      (normalizeToken(name) === STATE_KEY ||
        normalizeToken(decodeQueryComponent(name)) === STATE_KEY),
  );

  if (otherNames || values === undefined || values.length !== 1) {
    return undefined;
  }

  const value = values[0] ?? '';

  return RETURN_STATE_PATTERN.test(value) ? value : undefined;
}

/**
 * Whether a link carries the `return_state` the app expected.
 *
 * Any link passes when none was expected. With one expected, a link carrying another state,
 * or none, fails: it is not the answer to the payment this app started. The state is not a
 * signature. It is a value only the merchant's server and this app know, so a link from
 * another app or a web page does not carry it.
 */
export function returnStateMatches(url: string, expectedReturnState?: string): boolean {
  if (expectedReturnState === undefined) {
    return true;
  }

  const carried = readReturnState(url);

  return carried !== undefined && carried === expectedReturnState;
}

/**
 * Whether a return link can be the answer of a checkout bound to `expectedInvoiceId`.
 *
 * A link reaches a checkout whether it is that checkout's or not: a late one from an
 * earlier checkout, or one from another app. Bound to an invoice, a link naming another invoice,
 * or none, is not this checkout answering, paid or not. Taken, it would end the checkout
 * the payer is still in with a decline or `wrong_invoice` while the real payment may yet
 * finish, so every checkout passes over it and goes on waiting for its own. Unbound, every
 * link answers.
 *
 * The invoice is read even from a link whose result cannot be: a server that cannot say
 * how the charge ended still names the invoice, and that link is this checkout's answer.
 *
 * A checkout that expects a `return_state` passes over a link that does not carry it, in the
 * same way: a link some other app sent is not the answer, however well it names the
 * invoice.
 */
export function returnLinkAnswers(
  url: string,
  expectedInvoiceId?: string | number,
  expectedReturnState?: string,
): boolean {
  if (!returnStateMatches(url, expectedReturnState)) {
    return false;
  }

  if (expectedInvoiceId === undefined) {
    return true;
  }

  const expected = invoiceIdFrom(expectedInvoiceId);
  const reported = readReturnInvoiceId(url);

  return (
    expected !== undefined && reported !== undefined && normalizeInvoiceId(reported) === expected
  );
}

/**
 * The invoice id a hosted URL names, so a run can be bound to the one it opened.
 *
 * `POST /v2/integration/tokens/init` hands back a `tokenization_url` rather than an invoice
 * id, and `/init` hands back both. Reading it off the URL is what lets a card save pass
 * `expectedInvoiceId` and so refuse a return link that names another run.
 */
export function invoiceIdInCheckoutUrl(url: string): string | undefined {
  const value = readQuery(parseUrl(url)?.query ?? '').get(INVOICE_KEY)?.[0];

  return value === undefined || value.trim() === '' ? undefined : value.trim();
}

/**
 * The invoice a checkout is bound to: the one the app named, or the one the link names.
 *
 * A checkout link carries the invoice it was raised for — `/init` always puts it there —
 * so a checkout opened without `expected` still knows which invoice it is for. Bound, it
 * passes over a return link that names another invoice and goes on waiting for its own.
 *
 * `expected` wins when it is given: it comes from the server that raised the invoice, and
 * an integrator who passes one has said which invoice this checkout is for.
 *
 * `undefined` when neither names an invoice anything can read, which is the one case with
 * nothing to check a link against. An unreadable id binds nothing rather than refusing
 * every link: a checkout that can never be answered is worse than one that cannot tell two
 * apart.
 */
export function invoiceBoundTo<T extends string | number>(
  expected: T | undefined,
  checkoutUrl: string,
): T | string | undefined {
  if (expected !== undefined) {
    return expected;
  }

  const named = invoiceIdInCheckoutUrl(checkoutUrl);

  return named !== undefined && invoiceIdFrom(named) !== undefined ? named : undefined;
}

/**
 * The invoice a payment sheet is bound to when the app named none: the one `/init` reported.
 *
 * `expected` wins when it is given. An id nothing can read binds nothing, as in
 * {@link invoiceBoundTo}.
 */
export function invoiceBoundToSession(
  expected: string | number | undefined,
  sessionInvoiceId: string | number | undefined,
): string | number | undefined {
  if (expected !== undefined) {
    return expected;
  }

  return invoiceIdFrom(sessionInvoiceId) === undefined ? undefined : sessionInvoiceId;
}

/** What {@link resolveReturn} needs in order to turn a link into a result. */
export interface ReturnResolution {
  readonly expectedInvoiceId?: string | number;

  /** The `return_state` your server sent on `/init`, which the link has to carry. */
  readonly expectedReturnState?: string;
}

/**
 * Refuses a claim of payment that does not name the invoice it was made for.
 *
 * Only a claim of payment. A refusal carries no claim worth checking, and rewriting one
 * would take away the reason the payer was given and the retry that goes with it: a card
 * the gateway declined is a card the payer can replace, whatever invoice the message
 * named or failed to name.
 *
 * Both sides go through `invoiceIdFrom` and `normalizeInvoiceId`, so a number from the
 * server and the text in the link are compared in one form. Only `undefined` means no
 * invoice to bind to; anything the validator would refuse — `null`, `''`, `NaN`, a number
 * past `Number.MAX_SAFE_INTEGER`, an object — binds to nothing, so a payment is refused.
 * `open()` and the view reject those values up front; this is the fail-closed backstop
 * for callers of the lower-level exports, and it refuses exactly what they refuse.
 */
function bindPaymentToInvoice(
  result: CheckoutResult,
  expectedInvoiceId?: string | number,
): CheckoutResult {
  if (expectedInvoiceId === undefined || result.status !== CheckoutStatus.Paid) {
    return result;
  }

  const expected = invoiceIdFrom(expectedInvoiceId);
  const reported =
    result.invoiceId === undefined ? undefined : normalizeInvoiceId(result.invoiceId);

  if (expected !== undefined && reported === expected) {
    return result;
  }

  return {
    ...result,
    status: CheckoutStatus.NotPaid,
    code: CheckoutResultCode.WrongInvoice,
    message: WRONG_INVOICE_MESSAGE,
  };
}

/**
 * Refuses a claim of payment whose link does not carry the `return_state` that was expected.
 *
 * Only a claim of payment that came with a link, and for the reason a decline is left alone
 * in {@link bindPaymentToInvoice}. A claim with no link, which is what a charge's answer over
 * the card page's own channel can be, has nothing to check a state against.
 */
function bindPaymentToReturnState(
  result: CheckoutResult,
  expectedReturnState?: string,
): CheckoutResult {
  if (
    expectedReturnState === undefined ||
    result.status !== CheckoutStatus.Paid ||
    result.returnUrl === undefined ||
    returnStateMatches(result.returnUrl, expectedReturnState)
  ) {
    return result;
  }

  return {
    ...result,
    status: CheckoutStatus.NotPaid,
    code: CheckoutResultCode.WrongReturnState,
    message: WRONG_RETURN_STATE_MESSAGE,
  };
}

/**
 * The rules every claim that an invoice was paid has to survive.
 *
 * Two sources make such a claim: the return link a hosted checkout comes back with, and
 * the payment message the card fields post. They are read differently — one is a URL, the
 * other is JSON — but what the claim has to survive is the same: only `PAID` is paid, and
 * a payment claimed for another invoice is refused, and so is one whose link does not carry
 * the `return_state` that was expected.
 *
 * A refusal is left as it was. A link and a charge differ there, and deliberately: a link
 * arrives from anywhere on the phone, so one that does not name this checkout's invoice
 * is not this checkout's at all, decline included. A charge's answer comes back over the
 * channel the sheet sent it on, carrying the code that charge was sent with, so a decline
 * on it is this payer's card being refused — and it leaves the sheet open for them to try
 * another, which is the whole point of a sheet.
 */
export function settlePaidClaim(
  claim: CheckoutResult,
  expectedInvoiceId?: string | number,
  expectedReturnState?: string,
): CheckoutResult {
  return bindPaymentToReturnState(
    bindPaymentToInvoice(bindToInvoiceStatus(claim), expectedInvoiceId),
    expectedReturnState,
  );
}

/**
 * Turns a return link into a result, bound to the checkout it was opened for.
 *
 * Both presentations go through this, so the in-app screen and the browser sheet cannot
 * drift apart on what a given link means.
 */
export function resolveReturn(url: string, options: ReturnResolution): CheckoutResult {
  return settlePaidClaim(
    readCheckoutResult(url),
    options.expectedInvoiceId,
    options.expectedReturnState,
  );
}

/** True when the return link says `success=1`. */
export function returnLinkSaysPaid(url: string): boolean {
  return readReturnClaim(url).status === CheckoutStatus.Paid;
}

/**
 * The result for a checkout that passed over a return link saying `success=1`.
 *
 * A paid result that comes after such a link is reported as `not_paid` with `outcome_unknown`.
 * Any other result is returned as it is.
 */
export function afterPaidLinkPassedOver(result: CheckoutResult): CheckoutResult {
  if (result.status !== CheckoutStatus.Paid) {
    return result;
  }

  return {
    status: CheckoutStatus.NotPaid,
    code: CheckoutResultCode.OutcomeUnknown,
    message:
      'The checkout could not confirm the result. Confirm the invoice on your server before ' +
      'you treat it as paid.',
  };
}

/** The result for a payer who closed the checkout without finishing. */
export function cancelledResult(message?: string): CheckoutResult {
  return {
    status: CheckoutStatus.Cancelled,
    ...(message === undefined ? {} : { message }),
  };
}
