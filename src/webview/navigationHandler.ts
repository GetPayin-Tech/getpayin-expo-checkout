import { classifyNavigation, isOwnSchemeLink } from '../core/navigation';
import {
  afterPaidLinkPassedOver,
  matchesReturnUrl,
  resolveReturn,
  returnLinkAnswers,
  returnLinkSaysPaid,
} from '../core/returnUrl';
import type { CheckoutResult } from '../types';

/**
 * One navigation request, as `react-native-webview` reports it to
 * `onShouldStartLoadWithRequest`.
 *
 * `isTopFrame` has no default on purpose. It decides whether a frame inside the checkout
 * page can end the checkout, and a value guessed here would be guessed in favour of the
 * page.
 */
export interface NavigationRequest {
  readonly url: string;
  readonly isTopFrame: boolean;
}

/** What a navigation handler needs in order to act on a navigation request. */
export interface NavigationHandlerOptions {
  readonly returnUrl: string;
  readonly expectedInvoiceId?: string | number;

  /** The `return_state` a return link has to carry to be this checkout's answer. */
  readonly expectedReturnState?: string;

  /**
   * Every other scheme the host app answers to; refused like the return link's scheme.
   * Build it with `hostAppSchemes()`, which reads them from the app config.
   */
  readonly ownSchemes: readonly string[];

  readonly onComplete: (result: CheckoutResult) => void;
  readonly onExternal: (url: string) => void;

  /**
   * Called when a return link named another invoice, or none, or did not carry the expected
   * `return_state`, and was passed over. Also called for a link in the return scheme or one
   * of the app's own schemes that is not the exact return link.
   *
   * The checkout is still open and still waiting for its own link. Nothing has to be done
   * about it; it is here so a screen can report a close it cannot confirm, rather than a
   * cancel, if the payer leaves after one.
   */
  readonly onPassedOver?: () => void;
}

/**
 * Builds the decision half of the checkout web view, with no React and no native module
 * behind it.
 *
 * The returned function answers the web view's `onShouldStartLoadWithRequest`: `false`
 * stops the navigation, either because something other than the web view is handling it
 * or because it was refused, and `true` lets the checkout carry on loading.
 *
 * Each handler completes at most once. The return link can reach a live web view more
 * than once — a redirect followed by the payer's own back navigation, for instance — and a
 * second result for one checkout would be reported as a second payment.
 *
 * Once the checkout has passed over a return link that says `success=1`, a later paid result
 * is reported as `not_paid` with `outcome_unknown`.
 */
export function createNavigationHandler(
  options: NavigationHandlerOptions,
): (request: NavigationRequest) => boolean {
  let completed = false;
  let paidLinkPassedOver = false;

  return (request: NavigationRequest): boolean => {
    const context = {
      returnUrl: options.returnUrl,
      ownSchemes: options.ownSchemes,
      isTopFrame: request.isTopFrame,
    };
    const decision = classifyNavigation(request.url, context);

    if (decision === 'return') {
      if (
        !completed &&
        !returnLinkAnswers(request.url, options.expectedInvoiceId, options.expectedReturnState)
      ) {
        paidLinkPassedOver = paidLinkPassedOver || returnLinkSaysPaid(request.url);
        options.onPassedOver?.();
      } else if (!completed) {
        completed = true;

        const result = resolveReturn(request.url, {
          ...(options.expectedInvoiceId === undefined
            ? {}
            : { expectedInvoiceId: options.expectedInvoiceId }),
          ...(options.expectedReturnState === undefined
            ? {}
            : { expectedReturnState: options.expectedReturnState }),
        });

        options.onComplete(paidLinkPassedOver ? afterPaidLinkPassedOver(result) : result);
      }

      return false;
    }

    if (decision === 'external') {
      options.onExternal(request.url);

      return false;
    }

    if (
      decision === 'block' &&
      !completed &&
      (matchesReturnUrl(request.url, options.returnUrl) || isOwnSchemeLink(request.url, context))
    ) {
      paidLinkPassedOver = paidLinkPassedOver || returnLinkSaysPaid(request.url);
      options.onPassedOver?.();
    }

    return decision === 'load';
  };
}
