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
   * PayLink's own SDK draws that row and owns its wording, because the card networks want
   * explicit agreement before a credential is stored and only the party that showed the
   * words can evidence what was agreed to. The sheet gives it a place in the card box.
   */
  readonly keepTheCard?: boolean;

  /** A result naming another invoice is refused. Left out, the session's invoice is used. */
  readonly expectedInvoiceId?: string | number;

  /** What the pay button says until the gateway has priced the payment. */
  readonly amountLabel?: string;

  /** The wallets to offer. One is shown: the one that belongs on this platform. */
  readonly wallets?: readonly PaymentWalletName[];

  /** The payer's vaulted cards, from your own backend. */
  readonly savedCards?: readonly SavedCard[];

  /**
   * Charges a vaulted card. Your server's call; it may open the issuer's challenge itself.
   *
   * A rejection is never offered to the payer as a decline: your server may have charged
   * the card and then lost the answer, and "try another card" is how one payment becomes
   * two. The sheet settles with `outcome_unknown` instead.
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
