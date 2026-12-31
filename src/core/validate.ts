import { GetPayInConfigError } from '../errors';
import { invoiceIdFrom } from './invoiceId';
import { RETURN_STATE_PATTERN } from './returnUrl';
import { parseUrl } from './url';

/**
 * Checks the checkout URL before anything is drawn, and hands back the trimmed value.
 *
 * The trimmed value is what is returned because it is what was validated. The native side
 * does not trim, so a stray leading space would pass a check made on the trimmed string
 * and then fail inside the web view or the browser sheet, where the cause is invisible.
 *
 * The usual cause of a bad value here is passing `checkout_url` through a navigation
 * parameter, which decodes it a second time and breaks the link's signature. Keep it in
 * memory and hand it straight to the package.
 */
export function assertCheckoutUrl(checkoutUrl: string): string {
  const trimmed = checkoutUrl.trim();
  const parsed = parseUrl(trimmed);

  if (!parsed || (parsed.scheme !== 'https' && parsed.scheme !== 'http')) {
    throw new GetPayInConfigError(
      `checkoutUrl must be an http(s) URL from your server; received "${checkoutUrl}".`,
    );
  }

  return trimmed;
}

/** Checks the return link the checkout is expected to come back to. */
export function assertReturnUrl(returnUrl: string): string {
  const trimmed = returnUrl.trim();
  const parsed = parseUrl(trimmed);

  if (!parsed || parsed.scheme === '') {
    throw new GetPayInConfigError(
      `returnUrl must start with your app's scheme, for example "myapp://payment-return"; ` +
        `received "${returnUrl}".`,
    );
  }

  return trimmed;
}

/**
 * Checks the invoice id a checkout is bound to, and hands back the text it is compared as.
 *
 * The normalised value is what is returned, so the comparison inside `resolveReturn` is
 * made on what was validated rather than on the raw option: the server reports the id as a
 * number and the return link carries it as text, and comparing those as they arrive would
 * turn every paid checkout into `not_paid`.
 *
 * Only `undefined` means "no invoice to bind to". Anything else that is not non-blank text
 * or a safe integer is refused — `null`, `''`, `NaN`, `true`, `1e21`, an object such as the
 * whole init response — because taking it as "not given" would quietly accept a genuine
 * paid link for any other invoice, and comparing against it would report every real payment
 * as not paid. A setup error shows the mistake while the app is being built instead.
 *
 * A field missing from the server's JSON arrives as `undefined` and cannot be told apart
 * from leaving the option out, so it is not caught here.
 */
export function assertExpectedInvoiceId(expectedInvoiceId: unknown): string | undefined {
  if (expectedInvoiceId === undefined) {
    return undefined;
  }

  const invoiceId = invoiceIdFrom(expectedInvoiceId);

  if (invoiceId !== undefined) {
    return invoiceId;
  }

  throw new GetPayInConfigError(
    'expectedInvoiceId must be the invoice_id your server received from init, as text or a ' +
      `safe integer; received ${describeValue(expectedInvoiceId)}. Leave it out only if you ` +
      'have no invoice id at all.',
  );
}

/**
 * Checks the `return_state` a checkout expects, and hands back the text it is compared as.
 *
 * Only `undefined` means "no state expected". Anything else that is not 1 to 128 letters,
 * digits, `-` and `_` is refused, because taking it as "not given" would turn off the
 * check the app asked for, and a value the server would never have accepted could never
 * match a link.
 */
export function assertExpectedReturnState(expectedReturnState: unknown): string | undefined {
  if (expectedReturnState === undefined) {
    return undefined;
  }

  if (typeof expectedReturnState === 'string' && RETURN_STATE_PATTERN.test(expectedReturnState)) {
    return expectedReturnState;
  }

  throw new GetPayInConfigError(
    'expectedReturnState must be the return_state your server sent to init: 1 to 128 ' +
      `letters, digits, "-" and "_"; received ${describeValue(expectedReturnState)}. Leave it ` +
      'out only if you sent none.',
  );
}

/** Names a bad value for an error message without serialising it (it may be circular). */
function describeValue(value: unknown): string {
  if (typeof value === 'string') {
    return JSON.stringify(value);
  }

  if (value === null || typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }

  return Array.isArray(value) ? 'an array' : `a value of type ${typeof value}`;
}
