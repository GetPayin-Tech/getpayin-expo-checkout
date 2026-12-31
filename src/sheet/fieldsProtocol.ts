import { readCheckoutResult, settlePaidClaim } from '../core/returnUrl';
import { CheckoutResultCode, CheckoutStatus } from '../types';
import type { CheckoutResult } from '../types';
import { billingToWire } from './billingDetails';
import type { BillingDetails } from './billingDetails';
import { fieldsFailureFromCode } from './fieldsSession';
import type { FieldsFailureName } from './fieldsSession';
import { sheetStrings } from './sheetStrings';
import type { PaymentSheetStrings } from './sheetStrings';

/**
 * What the fields page reports while the payer is on it.
 *
 * The page runs GetPayIn's own SDK and forwards its events; this is the host side of that
 * one channel. Parsing lives here, with no component behind it, because what the sheet
 * shows and what it finally reports are decided by these messages.
 */
export type FieldsEvent =
  | FieldsReady
  | FieldsChanged
  | FieldsAuthenticating
  | FieldsCharging
  | FieldsPayment
  | FieldsError
  | FieldsConsentHeight
  | FieldsWalletReady
  | FieldsWalletError;

/** The fields are live, and the gateway has said what will actually be charged. */
export interface FieldsReady {
  readonly type: 'ready';

  /**
   * The protocol version the page states, or absent when it states none.
   *
   * Absent is not a version: a page that says nothing predates the field, and the box
   * refuses it before any charge.
   */
  readonly pageVersion?: number;

  /**
   * What will be charged, after any conversion, in hundredths whatever the currency.
   *
   * Absent when the message gave no amount, or one that is not a finite whole number.
   */
  readonly amountMinor?: number;

  /** The currency it will be charged in. */
  readonly currency: string;
}

/** One hosted field changed, so the sheet can show its own validation. */
export interface FieldsChanged {
  readonly type: 'change';

  /** `number`, `securityCode`, `expiry` or `name`. */
  readonly field: string;

  /** Whether what the payer has typed is a usable value. */
  readonly valid: boolean;

  /** Whether the field is empty. */
  readonly empty: boolean;

  /** Whether it could still become valid as the payer keeps typing. */
  readonly couldBeValid: boolean;

  /**
   * What the payer typed, for the inputs the gateway does not host.
   *
   * Absent for the card number and the security code, and it must stay absent for them:
   * those are rendered inside the gateway's own frames precisely so that nothing on this
   * side of the channel ever sees them. The name on the card is not cardholder data in
   * that sense, and the sheet needs it to bill the charge to someone.
   */
  readonly value?: string;
}

/**
 * 3-D Secure started.
 *
 * In two stages, and the sheet owes the payer something different in each. `setup` is the
 * gateway talking to the issuer with nothing to show for it; `challenge` is the issuer
 * asking the payer a question, framed by the SDK inside the box, which then needs the
 * whole screen. Treating the first like the second strands the payer on a card form that
 * has stopped responding.
 */
export interface FieldsAuthenticating {
  readonly type: 'authenticating';

  /** `setup` or `challenge`. */
  readonly stage: string;
}

/** The charge is running and can no longer be cancelled. */
export interface FieldsCharging {
  readonly type: 'charging';
}

/** The charge answered, either way. A decline is an answer, not a failure. */
export interface FieldsPayment {
  readonly type: 'payment';

  /**
   * The code the host sent with the charge this answers, as the page sent it back.
   *
   * The channel is shared with every frame the page holds, the issuer's challenge among
   * them, and no platform names who posted a message. The code is handed to the page
   * itself, which a frame from another site cannot read, so an answer that does not carry
   * it is not the answer to the charge the host sent.
   */
  readonly attempt?: string;

  /** Whether the charge was approved. */
  readonly success: boolean;

  /**
   * True when the bank did not answer in time, so the payment may still go through.
   *
   * Always with `success: false`, and not a decline: the page's own message and return link
   * read as one, so a host that looked only at those would offer the payer another try.
   * The page states it on every answer, `false` included, so absent means a page that
   * predates the field and cannot say whether the bank answered.
   */
  readonly pending?: boolean;

  /** Text for the payer, as GetPayIn worded it. */
  readonly message?: string;

  /** The gateway's reason code, for a log. */
  readonly reasonCode?: string;

  /** The invoice the charge was booked against. */
  readonly invoiceId?: string | number;

  /** The invoice state afterwards: `PAID`, `UNPAID`, `AUTHORIZED`, and so on. */
  readonly paidStatus?: string;

  /** Where a browser would have been sent next. */
  readonly returnUrl?: string;
}

/** The attempt could not be completed. */
export interface FieldsError {
  readonly type: 'error';

  /** What went wrong, and whether the payer has to go to the hosted checkout. */
  readonly failure: FieldsFailureName;

  /** Text for the payer, when the page had any. */
  readonly message?: string;

  /** The code of the charge this failure came during, as the page sent it back. */
  readonly attempt?: string;

  /**
   * Set by the box, never by the page: the charge this failure ended had already been sent.
   *
   * It lets the sheet settle the failure as unconfirmed without waiting for a render to show
   * it the box's state.
   */
  readonly chargeSent?: boolean;
}

/**
 * How tall the consent row has become on the page.
 *
 * The only row of the box whose height the host cannot work out for itself: GetPayIn frames
 * the row, and its wording wraps to a second line in some languages. Everything else in
 * the box is a row of the height the sheet asked for.
 */
export interface FieldsConsentHeight {
  readonly type: 'consentheight';

  /** The row's height in CSS pixels, which are the sheet's own logical pixels. */
  readonly pixels: number;
}

/** The wallet button is rendered and can be tapped. */
export interface FieldsWalletReady {
  readonly type: 'walletready';

  /** Which wallets the context offered, as GetPayIn named them. */
  readonly paymentTypes: readonly string[];
}

/** The wallet could not load. The card fields are unaffected. */
export interface FieldsWalletError {
  readonly type: 'walleterror';

  /** Text for a log. The payer is simply shown no wallet button. */
  readonly message?: string;
}

function decode(raw: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(raw);

    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

function stringAt(source: Record<string, unknown>, key: string): string | undefined {
  const value = source[key];

  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

function intAt(source: Record<string, unknown>, key: string): number | undefined {
  const value = source[key];

  return typeof value === 'number' && Number.isSafeInteger(Math.trunc(value))
    ? Math.trunc(value)
    : undefined;
}

/** The number at `key` when it is a finite whole number, otherwise `undefined`. */
function wholeAt(source: Record<string, unknown>, key: string): number | undefined {
  const value = source[key];

  return typeof value === 'number' && Number.isSafeInteger(value) ? value : undefined;
}

function scalarAt(source: Record<string, unknown>, key: string): string | number | undefined {
  const value = source[key];

  return typeof value === 'string' || typeof value === 'number' ? value : undefined;
}

/**
 * Reads one message from the fields page, or `undefined` when it is not one.
 *
 * Never throws. The page is the only thing that posts here, but it posts over a channel a
 * page could in principle be navigated away from, and a malformed message must not take a
 * payment screen down: an unreadable message is no event at all.
 */
export function parseFieldsEvent(raw: string): FieldsEvent | undefined {
  const decoded = decode(raw);

  if (decoded === undefined) {
    return undefined;
  }

  switch (decoded['type']) {
    case 'ready': {
      const pageVersion = intAt(decoded, 'pageVersion');
      const amountMinor = wholeAt(decoded, 'amountMinor');

      return {
        type: 'ready',
        ...(pageVersion === undefined ? {} : { pageVersion }),
        ...(amountMinor === undefined ? {} : { amountMinor }),
        currency: stringAt(decoded, 'currency') ?? '',
      };
    }
    case 'change': {
      const value = stringAt(decoded, 'value');

      return {
        type: 'change',
        field: stringAt(decoded, 'field') ?? '',
        valid: decoded['valid'] === true,
        empty: decoded['empty'] !== false,
        couldBeValid: decoded['couldBeValid'] !== false,
        ...(value === undefined ? {} : { value }),
      };
    }
    case 'authenticating':
      return { type: 'authenticating', stage: stringAt(decoded, 'stage') ?? 'setup' };
    case 'charging':
      return { type: 'charging' };
    case 'payment': {
      const message = stringAt(decoded, 'message');
      const reasonCode = stringAt(decoded, 'reasonCode');
      const invoiceId = scalarAt(decoded, 'invoiceId');
      const paidStatus = stringAt(decoded, 'paidStatus');
      const returnUrl = stringAt(decoded, 'returnUrl');
      const attempt = stringAt(decoded, 'attempt');

      return {
        type: 'payment',
        success: decoded['success'] === true,
        ...(typeof decoded['pending'] === 'boolean' ? { pending: decoded['pending'] } : {}),
        ...(message === undefined ? {} : { message }),
        ...(reasonCode === undefined ? {} : { reasonCode }),
        ...(invoiceId === undefined ? {} : { invoiceId }),
        ...(paidStatus === undefined ? {} : { paidStatus }),
        ...(returnUrl === undefined ? {} : { returnUrl }),
        ...(attempt === undefined ? {} : { attempt }),
      };
    }
    case 'error': {
      const message = stringAt(decoded, 'message');
      const attempt = stringAt(decoded, 'attempt');

      return {
        type: 'error',
        failure: fieldsFailureFromCode(stringAt(decoded, 'code')),
        ...(message === undefined ? {} : { message }),
        ...(attempt === undefined ? {} : { attempt }),
      };
    }
    case 'consentheight':
      return { type: 'consentheight', pixels: intAt(decoded, 'pixels') ?? 0 };
    case 'walletready': {
      const types = decoded['paymentTypes'];

      return {
        type: 'walletready',
        paymentTypes: Array.isArray(types)
          ? types.filter((entry): entry is string => typeof entry === 'string')
          : [],
      };
    }
    case 'walleterror': {
      const message = stringAt(decoded, 'message');

      return { type: 'walleterror', ...(message === undefined ? {} : { message }) };
    }
    default:
      return undefined;
  }
}

/**
 * The key a message from the fields page carries, or `undefined` when it carries none.
 *
 * Never throws, like {@link parseFieldsEvent}: a message nobody can read has no key either.
 */
export function fieldsPageKeyOf(raw: string): string | undefined {
  const decoded = decode(raw);

  return decoded === undefined ? undefined : stringAt(decoded, 'pageKey');
}

/**
 * Turns the charge GetPayIn reported into a result, by the rules every claim goes through.
 *
 * Two sources can say an invoice was paid: the return link the hosted checkout comes back
 * with, and this message. They are read differently — one is a URL, the other is JSON — but
 * what a claim has to survive is the same, so both end at `settlePaidClaim`: only `PAID` is
 * paid, and a paid claim for another invoice is refused.
 *
 * A link is preferred when the page handed one back that reads as GetPayIn's own return
 * link, because that is the same artefact a server checks the signature of.
 *
 * A charge the bank has not answered is neither: it is `payment_pending`, in the sheet's own
 * words, whatever the link and the message say. They read as a decline, and a payer who is
 * offered another try may pay a second time for a payment that goes through.
 */
export function resultFromPayment(
  payment: FieldsPayment,
  expectedInvoiceId?: string | number,
  options: {
    readonly expectedReturnState?: string;
    readonly strings?: PaymentSheetStrings;
  } = {},
): CheckoutResult {
  if (payment.pending === true && !payment.success) {
    return {
      status: CheckoutStatus.NotPaid,
      code: CheckoutResultCode.PaymentPending,
      message: sheetStrings(options.strings).paymentPending,
      ...(payment.invoiceId === undefined ? {} : { invoiceId: String(payment.invoiceId) }),
    };
  }

  const link = payment.returnUrl;

  if (link !== undefined) {
    const fromLink = readCheckoutResult(link);

    if (fromLink.code !== CheckoutResultCode.UnreadableReturnLink) {
      return settlePaidClaim(fromLink, expectedInvoiceId, options.expectedReturnState);
    }
  }

  return settlePaidClaim(
    {
      status: payment.success ? CheckoutStatus.Paid : CheckoutStatus.NotPaid,
      ...(payment.invoiceId === undefined ? {} : { invoiceId: String(payment.invoiceId) }),
      ...(payment.paidStatus === undefined ? {} : { invoiceStatus: payment.paidStatus }),
      ...(payment.message === undefined ? {} : { message: payment.message }),
      ...(link === undefined ? {} : { returnUrl: link }),
    },
    expectedInvoiceId,
    options.expectedReturnState,
  );
}

/**
 * One line saying what the page reported, for a diagnostic someone will paste somewhere.
 *
 * It says what happened and never what was typed. The card number and the security code
 * are the gateway's and never reach this side at all, but the name on the card does, and a
 * trace carrying a payer's name is one nobody can safely send anywhere. A failure is the
 * exception: its message is the whole reason the line exists, especially for a code this
 * package does not recognise.
 */
export function describeFieldsEvent(event: FieldsEvent): string {
  switch (event.type) {
    case 'ready':
      return `ready ${event.amountMinor ?? 'no amount'} ${event.currency}`;
    case 'change':
      return `change ${event.field} ${event.empty ? 'empty' : event.valid ? 'valid' : 'incomplete'}`;
    case 'authenticating':
      return `authenticating ${event.stage}`;
    case 'charging':
      return 'charging';
    case 'payment':
      return (
        `payment ${event.success ? 'approved' : event.pending === true ? 'held' : 'declined'}` +
        `${event.reasonCode === undefined ? '' : ` ${event.reasonCode}`}` +
        `${event.invoiceId === undefined ? '' : ` invoice ${event.invoiceId}`}` +
        `${event.paidStatus === undefined ? '' : ` ${event.paidStatus}`}` +
        `${event.message === undefined ? '' : `: ${event.message}`}`
      );
    case 'error':
      return `error ${event.failure}${event.message === undefined ? '' : `: ${event.message}`}`;
    case 'consentheight':
      return `consent height ${event.pixels}`;
    case 'walletready':
      return `wallet ready ${event.paymentTypes.join(',')}`;
    case 'walleterror':
      return `wallet error${event.message === undefined ? '' : `: ${event.message}`}`;
  }
}

/** What the host asks the page to do, as the JavaScript it is sent. */
export interface StartFieldsOptions {
  readonly clientToken: string;
  readonly style: Record<string, unknown>;
  readonly wallets?: readonly string[];
  readonly sdkUrl?: string;
  readonly pageKey?: string;
  readonly collectName?: boolean;
  readonly collectConsent?: boolean;
  readonly nameLabel?: string;
  readonly cardNumberLabel?: string;
  readonly expiryLabel?: string;
  readonly securityCodeLabel?: string;
}

/**
 * The JavaScript that starts the fields, sent once the page has loaded.
 *
 * The client token is handed over this way rather than in the page's URL: a URL reaches
 * the host's access log, the browser's history and any `Referer` the page sends, and a
 * token that names a payment has no business in any of them.
 *
 * `sdkUrl` is where that payment's GetPayIn serves the SDK, as `/init` reported it. The page
 * is hosted once and a payment knows which GetPayIn it belongs to, so the host says which
 * one rather than the page deciding when it was generated.
 *
 * `pageKey` is a code the page puts on every message it sends back. The channel carries
 * messages from everything the page frames, and only the page itself was handed the key.
 *
 * The command's result answers whether the page had the card page's script to start, so a
 * host that runs it for its result can tell the card page from any other page at the same
 * address.
 */
export function startFieldsCommand(options: StartFieldsOptions): string {
  const config = JSON.stringify({
    clientToken: options.clientToken,
    ...(options.sdkUrl === undefined ? {} : { sdkUrl: options.sdkUrl }),
    ...(options.pageKey === undefined ? {} : { pageKey: options.pageKey }),
    wallets: options.wallets ?? [],
    style: options.style,
    collectName: options.collectName ?? false,
    collectConsent: options.collectConsent ?? false,
    nameLabel: options.nameLabel ?? 'Name on card',
    cardNumberLabel: options.cardNumberLabel ?? 'Card number',
    expiryLabel: options.expiryLabel ?? 'MM / YY',
    securityCodeLabel: options.securityCodeLabel ?? 'CVC',
  });

  return `!!(window.__paylinkHost && (window.__paylinkHost.start(${config}), true));`;
}

/**
 * The JavaScript that takes the fields down.
 *
 * The page holds a mounted fields instance and the capture context behind it, so a box
 * that goes away without saying so leaves both running for as long as the web view lives.
 */
export function destroyCommand(): string {
  return 'window.__paylinkHost && window.__paylinkHost.destroy();';
}

/**
 * The JavaScript that charges the card the payer entered, billed to `billing`.
 *
 * It carries no expiry: the expiry input sits inside the card box with the two hosted
 * fields, because a box whose three inputs are drawn by two different engines cannot be
 * kept aligned, and an expiry date is not cardholder data for the page to be trusted with.
 *
 * It does carry the address, for the opposite reason: the billing form is drawn by the
 * sheet, the gateway's token holds no address of its own, and the page has nothing to add
 * to one. The address is reduced to the wire form here rather than by the caller, so an
 * address the charge would ignore — one whose name does not split in two — is left out in
 * every case, and the page is told the same thing rather than having to decide.
 *
 * `attempt` is the code the page sends back with the answer, so the host can tell the
 * answer to this charge from a message anything else on the channel posted.
 */
export function payCommand(
  options: {
    readonly billing?: BillingDetails;
    readonly keepTheCard?: boolean;
    readonly attempt?: string;
  } = {},
): string {
  const wire = options.billing === undefined ? {} : billingToWire(options.billing);
  const asked = {
    ...(Object.keys(wire).length === 0 ? {} : { billing: wire }),
    ...(options.keepTheCard === true ? { tokenize: true } : {}),
    ...(options.attempt === undefined ? {} : { attempt: options.attempt }),
  };

  const argument = Object.keys(asked).length === 0 ? 'null' : JSON.stringify(asked);

  return `window.__paylinkHost && window.__paylinkHost.pay(${argument});`;
}
