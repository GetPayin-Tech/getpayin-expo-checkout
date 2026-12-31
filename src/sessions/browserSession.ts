import * as WebBrowser from 'expo-web-browser';

import { createDeferred } from '../core/deferred';
import {
  afterPaidLinkPassedOver,
  cancelledResult,
  invoiceBoundTo,
  matchesReturnUrl,
  resolveReturn,
  returnLinkAnswers,
  returnLinkSaysPaid,
} from '../core/returnUrl';
import type { ReturnResolution } from '../core/returnUrl';
import { CheckoutResultCode, CheckoutStatus } from '../types';
import type { CheckoutRequest, CheckoutResult } from '../types';
import type { DeepLinkWatcher } from './deepLink';
import { hostAppSchemes } from '../webview/appSchemes';
import { watchForReturnUrl } from './deepLink';

/**
 * How long a dismissed browser sheet waits for the return link before it is reported as
 * cancelled. On Android the sheet can report its own dismissal before the deep link it
 * was dismissed by reaches the app, and settling on that order would report a payment
 * the payer actually completed as cancelled.
 */
const DEEP_LINK_GRACE_MS = 600;

/**
 * Runs `work` and swallows any failure, for a call whose outcome changes nothing.
 *
 * Only one of the dismiss calls applies on a given platform and the other rejects, which
 * is not a problem worth surfacing to the payer.
 */
async function ignoreFailure(work: () => unknown): Promise<void> {
  try {
    await work();
  } catch {
    return;
  }
}

/** Closes the browser sheet, whichever kind of session the platform opened. */
async function closeBrowser(): Promise<void> {
  await ignoreFailure(() => WebBrowser.dismissAuthSession?.());
  await ignoreFailure(() => WebBrowser.dismissBrowser?.());
}

/**
 * The result for a sheet that closed with no answer after it had passed over a link.
 *
 * On Android any link to the app brings it to the front, and that reads exactly like the
 * payer closing the sheet. The payer may still be paying in the browser behind the app, so
 * the close is one nobody can confirm, never a cancel.
 */
const CLOSED_UNCONFIRMED: CheckoutResult = {
  status: CheckoutStatus.NotPaid,
  code: CheckoutResultCode.OutcomeUnknown,
  message: 'The payer closed the checkout.',
};

/** Resolves once `promise` settles or the grace period runs out, whichever is first. */
function withGrace(promise: Promise<CheckoutResult>): Promise<CheckoutResult | undefined> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(undefined), DEEP_LINK_GRACE_MS);

    void promise.then((result) => {
      clearTimeout(timer);
      resolve(result);
    });
  });
}

/**
 * Opens the checkout in the phone's browser sheet and waits for the result.
 *
 * This is the Android path until Google has approved the client's app: Google Pay runs in
 * a real browser without any approval, where in an app's own web view it does not.
 *
 * A watcher answers once, so one that has passed a link over is replaced rather than reused:
 * this checkout is still waiting for its own link, and the next one may be it.
 *
 * Once a link that says `success=1` has been passed over, a later paid result is reported as
 * `not_paid` with `outcome_unknown`. A sheet that ends `success` with a URL that is not the
 * return link counts as a link passed over, and so does a link in the return scheme or one
 * of the app's own schemes that arrives while the sheet is open.
 */
export async function runBrowserCheckout(request: CheckoutRequest): Promise<CheckoutResult> {
  const { checkoutUrl, options } = request;
  const bound = invoiceBoundTo(options.expectedInvoiceId, checkoutUrl);
  const state = options.expectedReturnState;
  const resolution: ReturnResolution = {
    ...(bound === undefined ? {} : { expectedInvoiceId: bound }),
    ...(state === undefined ? {} : { expectedReturnState: state }),
  };
  const deferred = createDeferred<CheckoutResult>();
  let watcher: DeepLinkWatcher | undefined;
  let passedOver = false;
  let paidLinkPassedOver = false;

  const ownSchemes = hostAppSchemes();

  const settleWith = (url: string): void => {
    const result = resolveReturn(url, resolution);

    deferred.resolve(paidLinkPassedOver ? afterPaidLinkPassedOver(result) : result);
  };

  const onOtherAppLink = (url: string): void => {
    passedOver = true;
    paidLinkPassedOver = paidLinkPassedOver || returnLinkSaysPaid(url);
  };

  const watch = (): DeepLinkWatcher =>
    watchForReturnUrl(options.returnUrl, onLink, onOtherAppLink, ownSchemes);

  const onLink = (url: string): void => {
    if (!returnLinkAnswers(url, bound, state)) {
      passedOver = true;
      paidLinkPassedOver = paidLinkPassedOver || returnLinkSaysPaid(url);
      watcher?.stop();
      watcher = watch();

      return;
    }

    settleWith(url);
  };

  watcher = watch();

  try {
    const session = await WebBrowser.openAuthSessionAsync(checkoutUrl, options.returnUrl);

    if (session.type === 'success' && typeof session.url === 'string') {
      if (!matchesReturnUrl(session.url, options.returnUrl)) {
        passedOver = true;
        paidLinkPassedOver = paidLinkPassedOver || returnLinkSaysPaid(session.url);
      } else if (returnLinkAnswers(session.url, bound, state)) {
        settleWith(session.url);
      } else {
        passedOver = true;
        paidLinkPassedOver = paidLinkPassedOver || returnLinkSaysPaid(session.url);
      }
    }

    if (deferred.settled()) {
      return await deferred.promise;
    }

    const late = await withGrace(deferred.promise);

    return (
      late ??
      (passedOver ? { ...CLOSED_UNCONFIRMED } : cancelledResult('The payer closed the checkout.'))
    );
  } finally {
    watcher?.stop();
    await closeBrowser();
  }
}
