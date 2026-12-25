import * as WebBrowser from 'expo-web-browser';

import { createDeferred } from '../core/deferred';
import {
  cancelledResult,
  invoiceBoundTo,
  matchesReturnUrl,
  resolveReturn,
  returnLinkAnswers,
} from '../core/returnUrl';
import type { ReturnResolution } from '../core/returnUrl';
import { CheckoutResultCode, CheckoutStatus } from '../types';
import type { CheckoutRequest, CheckoutResult } from '../types';
import type { DeepLinkWatcher } from './deepLink';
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

  /*
   * A watcher answers once, so one that has passed a link over is replaced rather than
   * reused: this checkout is still waiting for its own link, and the next one may be it.
   */
  const onLink = (url: string): void => {
    if (!returnLinkAnswers(url, bound, state)) {
      passedOver = true;
      watcher?.stop();
      watcher = watchForReturnUrl(options.returnUrl, onLink);

      return;
    }

    deferred.resolve(resolveReturn(url, resolution));
  };

  watcher = watchForReturnUrl(options.returnUrl, onLink);

  try {
    const session = await WebBrowser.openAuthSessionAsync(checkoutUrl, options.returnUrl);

    if (
      session.type === 'success' &&
      typeof session.url === 'string' &&
      matchesReturnUrl(session.url, options.returnUrl)
    ) {
      if (returnLinkAnswers(session.url, bound, state)) {
        deferred.resolve(resolveReturn(session.url, resolution));
      } else {
        passedOver = true;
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
