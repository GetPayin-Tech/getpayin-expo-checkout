import { createDeferred } from '../core/deferred';
import type { Deferred } from '../core/deferred';
import { cancelledResult } from '../core/returnUrl';
import { CheckoutResultCode, CheckoutStatus } from '../types';
import type { CheckoutPresenter, CheckoutRequest, CheckoutResult } from '../types';

/** The lifecycle of the one checkout a provider is showing. */
export interface CheckoutSessionHost {
  /** Presents a checkout and resolves once it ends. */
  readonly present: CheckoutPresenter;

  /** Settles the open checkout with `result`. */
  readonly finish: (result: CheckoutResult) => void;

  /** Settles the open checkout as cancelled, or as unconfirmed once `holdUnconfirmed` ran. */
  readonly cancel: (message?: string) => void;

  /**
   * Says that from now on a close is a close nobody can confirm, never a cancel.
   *
   * Called when the page went to a return link that is not this checkout's. That link was
   * passed over and the checkout is still waiting, but the real payment may be running, so
   * a payer who gives up and closes has not cancelled anything.
   */
  readonly holdUnconfirmed: () => void;

  /** Says the checkout page has loaded, a page that failed to load included. */
  readonly pageLoaded: () => void;

  /**
   * Says the checkout could not be shown, which may be a failure that follows a charge.
   *
   * After the page had loaded it is: the page that would have reported the charge may be
   * the one that failed, so a close from then on is one nobody can confirm. Before it
   * loaded nothing was charged, and a close is still a cancel.
   */
  readonly loadFailed: () => void;

  /**
   * Settles anything still open, for a provider that is going away.
   *
   * After the page loaded the payer may already have submitted, and a checkout that passed
   * over a link may still be paid, so either answers one nobody can confirm. Otherwise
   * nothing was charged, so the answer is a cancel.
   */
  readonly dispose: () => void;

  /** The checkout being shown, or `undefined` when there is none. */
  readonly current: () => CheckoutRequest | undefined;
}

interface ActiveSession {
  readonly request: CheckoutRequest;
  readonly deferred: Deferred<CheckoutResult>;
}

const CLOSED_BY_PAYER = 'The payer closed the checkout.';

/** What a close means once a link for another invoice has been passed over. */
const CLOSED_UNCONFIRMED: CheckoutResult = {
  status: CheckoutStatus.NotPaid,
  code: CheckoutResultCode.OutcomeUnknown,
  message: CLOSED_BY_PAYER,
};
/** What a checkout answers with when the provider showing it goes away. */
export const CLOSED_BY_UNMOUNT = 'The checkout closed because the provider was unmounted.';

/**
 * Builds the session lifecycle a provider drives, with no React behind it.
 *
 * `onChange` is called with the checkout to show, and with `undefined` once it ends, which
 * is what a provider turns into a re-render.
 */
export function createSessionHost(
  onChange: (request: CheckoutRequest | undefined) => void,
): CheckoutSessionHost {
  let active: ActiveSession | undefined;
  let unconfirmed = false;
  let loaded = false;

  const settle = (result: CheckoutResult): void => {
    const settling = active;

    if (settling === undefined) {
      return;
    }

    active = undefined;
    unconfirmed = false;
    loaded = false;
    settling.deferred.resolve(result);
    onChange(undefined);
  };

  const close = (message: string): void => {
    settle(unconfirmed ? { ...CLOSED_UNCONFIRMED } : cancelledResult(message));
  };

  return {
    present: (request: CheckoutRequest) => {
      const session: ActiveSession = { request, deferred: createDeferred<CheckoutResult>() };

      active = session;
      unconfirmed = false;
      loaded = false;
      onChange(request);

      return session.deferred.promise;
    },
    finish: settle,
    cancel: (message = CLOSED_BY_PAYER) => close(message),
    holdUnconfirmed: () => {
      unconfirmed = active !== undefined;
    },
    pageLoaded: () => {
      loaded = active !== undefined;
    },
    loadFailed: () => {
      unconfirmed = unconfirmed || (loaded && active !== undefined);
    },
    dispose: () =>
      settle(
        unconfirmed || loaded
          ? { ...CLOSED_UNCONFIRMED, message: CLOSED_BY_UNMOUNT }
          : cancelledResult(CLOSED_BY_UNMOUNT),
      ),
    current: () => active?.request,
  };
}
