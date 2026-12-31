import { checkoutGuard } from './core/sessionGuard';
import {
  assertCheckoutUrl,
  assertExpectedInvoiceId,
  assertExpectedReturnState,
  assertReturnUrl,
} from './core/validate';
import { invoiceBoundTo, invoiceBoundToSession } from './core/returnUrl';
import { GetPayInProviderMissingError } from './errors';
import { getSheetPresenter } from './sessions/registry';
import { wasOpenedToKeepTheCard } from './sheet/fieldsSession';
import type { PaymentSheetConfiguration } from './sheet/paymentSheetConfiguration';
import type { CheckoutResult } from './types';

/**
 * The line an integrator gets when this payment's save was never going to happen.
 *
 * Names the one setting that would have asked for it, because that is the whole of what
 * there is to do about it.
 */
const CARD_SAVE_NOT_ASKED =
  'card save not asked: this payment was opened to keep the card and the sheet was not ' +
  'told to ask for it, so it will be paid and no card kept (set keepTheCard on the sheet)';

/**
 * The hosted GetPayIn checkout, drawn as a payment sheet in your app.
 *
 * The sheet is React Native — the wallet row, the saved cards, the pay button, every
 * label. Only the card number and security code are not, because they have to be rendered
 * by the gateway; they sit in a box on a page you host at your registered origin. Every
 * call behind it goes to GetPayIn.
 */
export const GetPayInPaymentSheet = {
  /**
   * Presents the sheet and resolves once the payment ends.
   *
   * The result is a report of what GetPayIn said, never proof of payment: confirm the
   * `payment.*` webhook on your server before you deliver anything.
   *
   * It holds the one-checkout-at-a-time guard while it is open, so a second sheet is
   * refused and `GetPayInCheckout.busy` is true.
   *
   * A payment opened with `tokenize` keeps nothing unless the payer agrees on GetPayIn's
   * own row, and that row is only drawn for a sheet told to keep the card. That is said
   * through `onDiagnostic` rather than refused: the payment is a good one, and a sale is
   * not worth failing over a card that was never asked for.
   *
   * @throws {GetPayInConfigError} when the return URL, the session's checkout URL,
   *   `expectedInvoiceId` or `expectedReturnState` is unusable.
   * @throws {GetPayInProviderMissingError} when no `<GetPayInProvider>` is mounted.
   * @throws {GetPayInSessionBusyError} when another checkout is still open.
   */
  async show(configuration: PaymentSheetConfiguration): Promise<CheckoutResult> {
    assertExpectedInvoiceId(configuration.expectedInvoiceId);
    assertExpectedReturnState(configuration.expectedReturnState);
    assertReturnUrl(configuration.returnUrl);
    assertCheckoutUrl(configuration.session.checkoutUrl);

    const presenter = getSheetPresenter();

    if (presenter === undefined) {
      throw new GetPayInProviderMissingError();
    }

    if (configuration.keepTheCard !== true && wasOpenedToKeepTheCard(configuration.session)) {
      configuration.onDiagnostic?.(CARD_SAVE_NOT_ASKED);
    }

    const bound = invoiceBoundTo(
      invoiceBoundToSession(configuration.expectedInvoiceId, configuration.session.invoiceId),
      configuration.session.checkoutUrl,
    );

    return checkoutGuard.run(() =>
      presenter({
        ...configuration,
        ...(bound === undefined ? {} : { expectedInvoiceId: bound }),
      }),
    );
  },
};
