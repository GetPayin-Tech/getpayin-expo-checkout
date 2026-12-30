import { Platform } from 'react-native';

import { cardSaveFromCheckout } from './cardSave';
import type { CardSaveResult } from './cardSave';
import { resolvePresentation } from './core/presentation';
import { invoiceBoundTo } from './core/returnUrl';
import { checkoutGuard } from './core/sessionGuard';
import {
  assertCheckoutUrl,
  assertExpectedInvoiceId,
  assertExpectedReturnState,
  assertReturnUrl,
} from './core/validate';
import { GetPayInConfigError, GetPayInProviderMissingError } from './errors';
import { runBrowserCheckout } from './sessions/browserSession';
import { getPresenter } from './sessions/registry';
import type {
  CheckoutPresentation,
  CheckoutRequest,
  CheckoutResult,
  OpenCheckoutOptions,
} from './types';

/** Hands the request to the mounted provider. */
async function runInAppCheckout(request: CheckoutRequest): Promise<CheckoutResult> {
  const presenter = getPresenter();

  if (presenter === undefined) {
    throw new GetPayInProviderMissingError();
  }

  return presenter(request);
}

/**
 * Opens the hosted GetPayIn checkout and waits for the payer to finish.
 *
 * Pass the `checkout_url` your server received from `POST /api/integration/init`. Nothing
 * here signs anything and the package never sees your hash token, so the URL has to
 * arrive already signed from your own server.
 */
export const GetPayInCheckout = {
  /**
   * Presents `checkoutUrl` and resolves once the checkout ends.
   *
   * The result reports what the return link said. It is not proof of payment — any app can
   * open yours with a return link of its own, so confirm the `invoice.paid` webhook on your
   * server before you deliver the order.
   *
   * @throws {GetPayInConfigError} when `checkoutUrl` or `options.returnUrl` is unusable, or
   *   `options.expectedInvoiceId` is given but empty, `null` or not a finite number, or
   *   `options.expectedReturnState` is given and is not what the server accepts.
   * @throws {GetPayInProviderMissingError} when an in-app checkout has no provider mounted.
   * @throws {GetPayInSessionBusyError} when another checkout is still open.
   *
   * Every failure arrives as a rejection, including a bad `checkoutUrl`, so one
   * `catch` covers them all.
   */
  async open(checkoutUrl: string, options: OpenCheckoutOptions): Promise<CheckoutResult> {
    assertExpectedInvoiceId(options.expectedInvoiceId);
    assertExpectedReturnState(options.expectedReturnState);

    const request: CheckoutRequest = {
      checkoutUrl: assertCheckoutUrl(checkoutUrl),
      options: { ...options, returnUrl: assertReturnUrl(options.returnUrl) },
    };

    const presentation = GetPayInCheckout.presentationFor(options);

    return checkoutGuard.run(() =>
      presentation === 'in-app' ? runInAppCheckout(request) : runBrowserCheckout(request),
    );
  },

  /**
   * Opens a hosted card tokenization and resolves once the payer has finished.
   *
   * Pass the `tokenization_url` your server received from
   * `POST /v2/integration/tokens/init`. It is a hosted run like any other — the payer
   * enters the card on GetPayIn's own page, where one unit of currency is authorized to
   * prove the card is live, the card is vaulted, and the authorization is released — so it
   * is presented exactly as a checkout is, and everything `open` refuses, this refuses.
   *
   * It is read differently, though. A verification leaves its invoice unpaid on purpose,
   * and the payment rules would call that a failure, so the result says whether the **card
   * was saved** rather than whether an invoice was paid.
   *
   * The token is not in the result and never reaches the app: it arrives on your server
   * with the `card_token.created` webhook, which is also what makes the save real.
   *
   * `options.expectedInvoiceId` is the verification's own invoice. Left out, it is read
   * off the `tokenization_url`, which names it — `invoiceIdInCheckoutUrl` is the same
   * reader, for a server that wants it before the run.
   *
   * There is no `expectedReturnState` here. `tokens/init` takes no `return_state`, so the
   * return link of a card save never carries a `state`, and an app that expected one
   * would never see a save match. Giving it is refused.
   *
   * @throws {GetPayInConfigError} when `options.expectedReturnState` is given, as well as
   *   everything `open` throws.
   */
  async saveCard(
    tokenizationUrl: string,
    options: Omit<OpenCheckoutOptions, 'expectedReturnState'>,
  ): Promise<CardSaveResult> {
    if ((options as OpenCheckoutOptions).expectedReturnState !== undefined) {
      throw new GetPayInConfigError(
        'saveCard does not take expectedReturnState: tokens/init has no return_state, so the ' +
          'return link of a card save carries no state to match. Leave it out.',
      );
    }

    const checkout = await GetPayInCheckout.open(tokenizationUrl, options);
    const bound = invoiceBoundTo(options.expectedInvoiceId, tokenizationUrl);

    return cardSaveFromCheckout(checkout, bound);
  },

  /**
   * Where `options` would draw the checkout on this phone.
   *
   * Useful for a diagnostic screen that has to show whether a build will offer Google Pay
   * in the app or in the browser sheet.
   */
  presentationFor(
    options: Pick<OpenCheckoutOptions, 'googlePayInApp' | 'presentation'>,
  ): CheckoutPresentation {
    return resolvePresentation({
      platform: Platform.OS,
      ...(options.googlePayInApp === undefined ? {} : { googlePayInApp: options.googlePayInApp }),
      ...(options.presentation === undefined ? {} : { override: options.presentation }),
    });
  },

  /** True while a checkout is open. */
  get busy(): boolean {
    return checkoutGuard.busy;
  },
};
