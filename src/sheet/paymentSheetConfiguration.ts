import type { CheckoutResult } from '../types';
import type { BillingCountry } from './billingCountries';
import type { PayLinkFieldsSession } from './fieldsSession';
import type { FieldsError } from './fieldsProtocol';
import type { PaymentWalletName, SavedCard } from './savedCard';
import type { PaymentSheetStrings } from './sheetStrings';
import type { PaymentSheetStyle } from './sheetStyle';

/** Everything one run of the payment sheet needs. */
export interface PaymentSheetConfiguration {
  /** The payment your server created with `mode: "fields"`. */
  readonly session: PayLinkFieldsSession;

  /** The page you host on the origin registered for this integration. */
  readonly fieldsPageUrl: string;

  /** The link a wallet charge comes back to, and the one the hosted fallback uses. */
  readonly returnUrl: string;

  /**
   * Headers the fields page is asked for with, for an origin that will not serve it
   * without one.
   */
  readonly fieldsPageHeaders?: Record<string, string>;

  /**
   * Whether the payer is asked for the address their card is billed to.
   *
   * Off by default, and worth turning on only where the company collects one: the gateway
   * renders the card number and the security code and nothing else, so without an address
   * the charge goes out against the company's placeholder and the issuer's address check
   * is matched against that. Turning it on adds a name row to the card box as well, since
   * the gateway ignores an address that does not carry one.
   */
  readonly collectBillingAddress?: boolean;

  /** The countries the billing form offers. Narrow it, or translate it, as you like. */
  readonly billingCountries?: readonly BillingCountry[];

  /** The country the billing form starts on, as an ISO 3166-1 alpha-2 code. */
  readonly billingCountry?: string;

  /**
   * Whether the payer is asked to keep the card for next time, while paying with it.
   *
   * GetPayIn's own SDK draws that row and owns its wording, because the card networks want
   * explicit agreement before a credential is stored and only the party that showed the
   * words can evidence what was agreed to. The sheet gives it a place in the card box.
   */
  readonly keepTheCard?: boolean;

  /** A result naming another invoice is refused. Left out, the session's invoice is used. */
  readonly expectedInvoiceId?: string | number;

  /**
   * The `return_state` your server sent on `/init`, as your server passed it to the app.
   *
   * It comes back on the return link as `state`. A link that does not carry it, a wallet's
   * or a card's, is refused: any app or page on the phone can open your return scheme with
   * the right invoice and an outcome of its own, and only your server and this app know the
   * state. 1 to 128 letters, digits, `-` and `_`; anything else is refused with
   * `GetPayInConfigError`. Send the same value on `/init`.
   */
  readonly expectedReturnState?: string;

  /** What the pay button says until the gateway has priced the payment. */
  readonly amountLabel?: string;

  /** The wallets to offer. One is shown: the one that belongs on this platform. */
  readonly wallets?: readonly PaymentWalletName[];

  /** The payer's vaulted cards, from your own backend. */
  readonly savedCards?: readonly SavedCard[];

  /**
   * Charges a vaulted card. Your server's call.
   *
   * Answer with a `CheckoutResult` once the charge has an outcome. When the issuer wants to
   * challenge the payer, your server hands over the address of its own challenge page
   * before any charge is made, and you open it with `GetPayInCheckout.open`, passing the
   * `return_state` your server made for that challenge as `expectedReturnState`, and return
   * what that checkout settles with. GetPayIn's `202` reaches the page when it sends the
   * charge. Pass the `202`'s `invoice_id` as `expectedInvoiceId` as well only when your
   * server has charged before it answers the app, and so already has it. Serve the challenge page over `https:`: the package accepts `http:` only
   * so local development works.
   *
   * While this function runs, the sheet lends its place in the one-checkout-at-a-time
   * guard to one checkout at a time. JavaScript cannot tell which call opened a checkout,
   * so the first one opened from anywhere takes the place, and another can take it once
   * that one ends. A checkout opened while the sheet is up and no charge is running is
   * refused.
   *
   * What you return is a claim of payment, held to the rule every other one is: a `paid`
   * naming an `invoiceStatus` other than `PAID` is not paid, and a `paid` without one is
   * taken as it stands. Past that rule the sheet takes the result as your server reports
   * it: your server confirms the charge. It is not held to the sheet's `expectedInvoiceId`,
   * because a charge on a token makes an invoice of its own.
   *
   * - `cancelled` ends the sheet as `outcome_unknown`. The payer may have answered the
   *   issuer before closing the challenge, so it is never reported as nothing happening.
   * - `not_paid` with no `code` is a decline, and the payer may try another card.
   * - A payment your own server holds, because it may still go through, is
   *   `{ status: 'not_paid', code: 'payment_pending' }`: the sheet ends and offers no other
   *   card. Any status that carries `payment_pending` is reported as `not_paid`.
   * - A rejection is never offered to the payer as a decline: your server may have charged
   *   the card and then lost the answer, and "try another card" is how one payment becomes
   *   two. The sheet settles with `outcome_unknown` instead.
   */
  readonly chargeSavedCard?: (card: SavedCard) => Promise<CheckoutResult>;

  /** Extra schemes the wallet surface should refuse, on top of the app's own. */
  readonly ownSchemes?: readonly string[];

  /**
   * How long the sheet says the payment went through before it closes.
   *
   * A sheet that vanishes the instant the gateway answers leaves the payer wondering
   * whether it did. Set it to zero to close as soon as the answer arrives.
   */
  readonly successPause?: number;

  /** How the sheet is drawn. */
  readonly style?: PaymentSheetStyle;

  /** Every word it says. */
  readonly strings?: PaymentSheetStrings;

  /**
   * Whether the payer is sent to the hosted checkout when the fields cannot take this
   * payment.
   *
   * On by default, and the reason the sheet can be used without a second thought: a
   * company without hosted fields, an expired client token, a page on the wrong origin or
   * a subscription the fields cannot take all end with the payer paying rather than stuck.
   */
  readonly fallBackToHostedCheckout?: boolean;

  /** Called with a line for everything the card box reports, when you want to watch it. */
  readonly onDiagnostic?: (note: string) => void;

  /** Called when the sheet gives up and the payer should go to the hosted checkout. */
  readonly onHandover?: (error: FieldsError) => void;
}
