import type { ReactNode } from 'react';

/**
 * The three outcomes a checkout can end in.
 *
 * `paid` and `not_paid` are what the return link reported; `cancelled` means the payer
 * closed the screen or the browser sheet without finishing.
 */
export const CheckoutStatus = {
  Paid: 'paid',
  NotPaid: 'not_paid',
  Cancelled: 'cancelled',
} as const;

/** Union of the {@link CheckoutStatus} values. */
export type CheckoutStatusName = (typeof CheckoutStatus)[keyof typeof CheckoutStatus];

/**
 * Why a checkout was not reported as paid, when the reason is worth acting on.
 *
 * `message` is text for the payer and changes with the app's language; this is the stable
 * value to branch on, and the key to look a message of your own up by.
 *
 * `unreadable_return_link` means the link's own fields could not be read: a genuine
 * decline carries no code at all, so the two are told apart by this rather than by text.
 * It is the one to alert on — it means GetPayIn and this reader disagree about the
 * shape of the link. `wrong_invoice` means the link named another invoice. The payer may
 * well have paid in both cases, so neither is a reason to ask for payment again before the
 * invoice has been checked on your server.
 *
 * `outcome_unknown` is the one result that is neither a payment nor a refusal: the payer
 * was sent somewhere a payment could be completed and the answer never came back. Do not
 * take payment again on it — read the invoice on your server, and wait for the
 * `invoice.paid` webhook, which arrives whether or not the app was still listening.
 *
 * `checkout_unavailable` means the checkout could not be shown at all, so the payer never
 * got to pay. Only the payment sheet reports it, and only with its fallback to the hosted
 * checkout turned off: nothing was charged and nothing was declined.
 *
 * `wrong_return_state` means the link did not carry the `return_state` the checkout was
 * opened with, so it is not this checkout's answer. Like `wrong_invoice`, it is no reason to
 * ask for payment again before the invoice has been checked on your server.
 *
 * `payment_pending` means the bank has not answered yet, so the payment may still go
 * through. Only the payment sheet reports it. Do not take payment again: wait for the
 * `invoice.paid` webhook, or read the invoice on your server, until it is settled.
 *
 * `card_acceptance_paused` means card payments are paused for this merchant, so nothing was
 * charged. Only the payment sheet reports it. The hosted checkout is paused too, so offering
 * it would only send the payer to the same refusal.
 */
export const CheckoutResultCode = {
  UnreadableReturnLink: 'unreadable_return_link',
  WrongInvoice: 'wrong_invoice',
  UnexpectedInvoiceStatus: 'unexpected_invoice_status',
  OutcomeUnknown: 'outcome_unknown',
  CheckoutUnavailable: 'checkout_unavailable',
  WrongReturnState: 'wrong_return_state',
  PaymentPending: 'payment_pending',
  CardAcceptancePaused: 'card_acceptance_paused',
} as const;

/** Union of the {@link CheckoutResultCode} values. */
export type CheckoutResultCodeName = (typeof CheckoutResultCode)[keyof typeof CheckoutResultCode];

/**
 * What a finished checkout hands back.
 *
 * This is a report of what the return link said, never proof of payment. Confirm the
 * `invoice.paid` webhook on your own server before you fulfil the order.
 */
export interface CheckoutResult {
  readonly status: CheckoutStatusName;
  readonly invoiceId?: string;

  /**
   * The invoice state the return link reported, as GetPayIn wrote it: `PAID`, `UNPAID`,
   * `PARTIALLY_PAID`, `AUTHORIZED` and so on.
   *
   * Only `PAID` is reported as `paid`. Anything else is `not_paid` with
   * `unexpected_invoice_status`, because an authorised or part-paid invoice is not an
   * order to fulfil. Absent when the link did not carry the field.
   */
  readonly invoiceStatus?: string;

  /**
   * The `external_reference` your server sent on `/init`, as the return link carried it.
   *
   * Information only. It is signed, but this package cannot check a signature: that takes
   * your hash token, which must never be in an app. Your server verifies the link with the
   * server SDK's `returnLinks.verify` and acts only on the values that returns, never on
   * this one. Absent when the link carried none.
   */
  readonly externalReference?: string;

  /** Why this is not a `paid`, when the reason is worth branching on. */
  readonly code?: CheckoutResultCodeName;

  readonly message?: string;
  readonly returnUrl?: string;
}

/**
 * Where the hosted checkout is drawn.
 *
 * `in-app` is a full-screen web view inside the app, `browser` is the phone's browser
 * sheet (Chrome Custom Tabs on Android, an authentication session on iOS).
 */
export type CheckoutPresentation = 'in-app' | 'browser';

/** The platforms the presentation rule distinguishes between. */
export type PlatformName = 'ios' | 'android' | string;

/** Options shared by every way of presenting a checkout. */
export interface CheckoutOptions {
  /**
   * The link the checkout sends the payer back to, for example `myapp://payment-return`.
   * It has to match the **Mobile App Return Scheme** on the GetPayIn integration.
   */
  readonly returnUrl: string;

  /**
   * Draw the checkout in the app's own screen on Android, which only offers Google Pay
   * after Google has approved the app. Leave it off until then, so Android payers get
   * the browser sheet where Google Pay needs no approval. Ignored on iOS, which always
   * uses the app's own screen.
   *
   * @defaultValue false
   */
  readonly googlePayInApp?: boolean;

  /**
   * The invoice this checkout is for, as your server reported it alongside the
   * `checkout_url`.
   *
   * Supply it whenever you have it. The return link is a public app scheme that any web
   * page, message or other app on the phone can invoke with whatever query it likes, so a
   * link naming a different invoice is not this checkout's result. With this set, such a
   * link is reported as `not_paid` instead of being taken at its word.
   *
   * A number is accepted as well as text: `POST /api/integration/init` and the
   * `@getpayin/getpayin` server SDK both return the invoice id as a number, while the
   * return link carries it as text. The two are compared as trimmed text, with leading
   * zeros ignored on a digits-only id.
   *
   * Leave it out when you have no invoice id. `null`, an empty value, a number that is not
   * a safe integer and anything that is not text or a number are refused with
   * `GetPayInConfigError`: taken as "not given" they would accept a paid link for any
   * invoice, and compared against they would report every real payment as not paid. A
   * field missing from your server's response arrives as `undefined`, which looks exactly
   * like leaving the option out and turns the check off — make sure your server always
   * sends the invoice id.
   */
  readonly expectedInvoiceId?: string | number;

  /**
   * The `return_state` your server sent on `/init`, as your server passed it to the app.
   *
   * The server copies it into the return link as `state`. Any app or web page on the phone
   * can open your return scheme with whatever it likes, and the app cannot check a
   * signature, so a value only your server and this app know is what lets the app refuse a
   * link it did not ask for. With this set, a link whose `state` differs, or that carries
   * none, is passed over and the checkout goes on waiting for its own.
   *
   * 1 to 128 letters, digits, `-` and `_`, which is the only thing the server accepts.
   * Anything else is refused with `GetPayInConfigError`. Make it unguessable, and send the
   * same value on `/init`: a checkout expecting a state the link never carries waits for a
   * link that does not come.
   */
  readonly expectedReturnState?: string;

  /** Overrides the presentation rule. Intended for tests and for diagnosing a build. */
  readonly presentation?: CheckoutPresentation;

  /**
   * The text shown to the payer when the checkout page cannot be loaded, in your app's
   * language.
   *
   * @defaultValue 'The checkout could not be loaded. Check the connection and try again.'
   */
  readonly loadErrorMessage?: string;

  /**
   * The text shown to the payer when the phone cannot open a link the checkout needed, in
   * your app's language.
   *
   * A 3-D Secure step that sends the payer to their bank's app is the case this covers: if
   * the app is not installed, the checkout cannot go on, so the payer is told why and given
   * the way out rather than being left on a screen whose button does nothing.
   *
   * @defaultValue 'The checkout needed another app on this phone, which could not be opened. Nothing has been charged.'
   */
  readonly linkErrorMessage?: string;
}

/** Options for {@link GetPayInCheckout.open}. */
export interface OpenCheckoutOptions extends CheckoutOptions {
  /** Title shown in the in-app screen's top bar. */
  readonly title?: string;

  /**
   * The label of the in-app screen's close button, in your app's language. When set, it
   * is also what a screen reader announces for the button (otherwise "Close checkout").
   *
   * @defaultValue 'Close'
   */
  readonly closeLabel?: string;

  /**
   * Show the in-app screen's top bar, which is the payer's only way to close the
   * checkout.
   *
   * @defaultValue true
   */
  readonly headerShown?: boolean;
}

/** A checkout the provider has been asked to present. */
export interface CheckoutRequest {
  readonly checkoutUrl: string;
  readonly options: OpenCheckoutOptions;
}

/** Presents a checkout and settles once it ends. */
export type CheckoutPresenter = (request: CheckoutRequest) => Promise<CheckoutResult>;

/** Props for {@link GetPayInProvider}. */
export interface GetPayInProviderProps {
  readonly children?: ReactNode;
}

/** Props for {@link GetPayInCheckoutView}. */
export interface GetPayInCheckoutViewProps extends CheckoutOptions {
  /** The `checkout_url` your server returned. Pass it in memory, never through a route. */
  readonly checkoutUrl: string;

  /** Called once, with the outcome, when the checkout ends. */
  readonly onComplete: (result: CheckoutResult) => void;

  /**
   * Called when the checkout cannot be shown.
   *
   * `message` is the text to show the payer, already in the app's language: whatever
   * `loadErrorMessage` or `linkErrorMessage` was set to, or the English default. `detail`
   * carries the developer-facing cause when there is one — an unusable `checkoutUrl`,
   * `returnUrl` or `expectedInvoiceId` names the option and the value it got. Log `detail`;
   * never show it to a payer.
   */
  readonly onLoadError?: (message: string, detail?: string) => void;

  /**
   * Called once the checkout page has loaded, a page that failed to load included.
   *
   * It tells a failure that may follow a charge from one before the checkout ever loaded.
   */
  readonly onPageLoaded?: () => void;

  /**
   * Called when the page went to a return link that names another invoice, or none, or to
   * a link in the return scheme or one of the app's own schemes that is not the return link.
   *
   * A return link is passed over only with `expectedInvoiceId` set, or when the
   * `checkoutUrl` names its own invoice. Such a link is not this checkout's answer, so the
   * view stops it and goes on; but the
   * real payment may still be running, so a screen of your own closed after it should
   * report the payment as one nobody can confirm, never as cancelled.
   */
  readonly onPassedOver?: () => void;
}
