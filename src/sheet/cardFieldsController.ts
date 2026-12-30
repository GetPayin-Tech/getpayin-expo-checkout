import { linkForLog } from '../core/url';
import type { BillingDetails } from './billingDetails';
import {
  applyFieldsEvent,
  emptySnapshot,
  hasConsent,
  isSnapshotComplete,
  withMessage,
} from './cardFieldsSnapshot';
import type { CardFieldsSnapshot } from './cardFieldsSnapshot';
import { readStartAnswer, startAnswerCommand } from './fieldsChannel';
import { FIELDS_PAGE_VERSION, OUTDATED_PAGE_MESSAGE } from './fieldsPage';
import {
  describeFieldsEvent,
  destroyCommand,
  fieldsPageKeyOf,
  parseFieldsEvent,
  payCommand,
  startFieldsCommand,
} from './fieldsProtocol';
import type { FieldsError, FieldsEvent, FieldsPayment } from './fieldsProtocol';
import { FieldsFailure, sessionServesFrom } from './fieldsSession';
import type { PayLinkFieldsSession } from './fieldsSession';

/**
 * The page the card box drives, as the box needs to reach it.
 *
 * Taken as one function rather than a web view, so every rule below can be tested with no
 * page, no channel and no phone. The component behind it injects the script.
 */
export interface CardPagePort {
  /**
   * Runs one script in the page, and says whether the page could be reached at all.
   *
   * The page answers what the script *did* by posting on the channel; this answers only
   * whether there was a page to run it in. False, or a throw, is a web view that has gone:
   * a charge that was never sent must fail the box rather than leave it waiting.
   */
  readonly run: (script: string) => boolean;

  /**
   * The address the page is on now, or `undefined` when there is none to read.
   *
   * The box starts and charges only while this is on the session's origin, so a port that
   * cannot say leaves the box in the state of a page that did not load.
   */
  readonly address?: () => string | undefined;
}

const PAGE_NOT_LOADED = 'The card page could not be loaded.';

/** What one card box needs to know about the payment it is taking. */
export interface CardFieldsOptions {
  /** The payment, as `/init` described it. */
  readonly session: PayLinkFieldsSession;

  /** The page you host on the origin registered for this integration. */
  readonly pageUrl: string;

  /** Whether the box carries a name row, for a sheet that bills the card to an address. */
  readonly collectsBilling?: boolean;

  /** Whether the box carries the row where the payer agrees to the card being kept. */
  readonly keepsTheCard?: boolean;

  /** What the box's own rows say before the payer types. */
  readonly labels?: {
    readonly nameOnCard?: string;
    readonly cardNumber?: string;
    readonly expiry?: string;
    readonly securityCode?: string;
  };

  /** How the box is drawn, as the CSS variables the page reads. */
  readonly style?: Record<string, unknown>;

  /** Called whenever the box's own state moved, so a sheet can draw it again. */
  readonly onChange?: (snapshot: CardFieldsSnapshot) => void;

  /** Called once the charge has answered, either way. */
  readonly onPayment?: (payment: FieldsPayment) => void;

  /** Called when the attempt could not be completed. */
  readonly onFailure?: (error: FieldsError) => void;

  /** Called with every event the page reports, for a sheet keeping a diagnostic. */
  readonly onEvent?: (event: FieldsEvent) => void;

  /** Called with one line for every message the box refused, and why. */
  readonly onRefused?: (note: string) => void;

  /** The code only this page is handed, which it puts on every message. */
  readonly pageKey: string;

  /** A fresh code for one charge, which its answer has to carry back. */
  readonly newAttempt: () => string;

  /** Says a cause worth a developer's log, in a debug build only. */
  readonly log?: (note: string) => void;
}

/**
 * Drives the card box: the page that renders it, and everything it reports back.
 *
 * The box is a web view because the card number and security code have to be rendered by
 * the gateway, and nothing else on the sheet is. This owns the whole of that boundary: the
 * sheet asks it to pay, it answers with what GetPayIn said.
 *
 * Scripting this web view is deliberate and safe, unlike the hosted checkout's: the page
 * here shows no wallet, and WebKit only turns Apple Pay off on a page the host has
 * scripted. The wallet lives on its own, unscripted surface for exactly that reason.
 */
export class CardFieldsController {
  /**
   * Stores the options and the page port, and works out whether the page is served from the
   * registered origin.
   *
   * A page the box refuses is reported on a later turn, not this one: this runs while the
   * caller is still building the box, and a listener that reaches back for it would find half
   * of one. Nothing can have reached the page by then either, so nothing is lost by letting
   * the turn end.
   */
  constructor(options: CardFieldsOptions, page: CardPagePort) {
    this.options = options;
    this.page = page;

    this.refusesThePage = !sessionServesFrom(options.session, options.pageUrl);

    if (this.refusesThePage) {
      queueMicrotask(() => {
        this.reportWrongOrigin();
      });
    }
  }

  private readonly options: CardFieldsOptions;

  private readonly page: CardPagePort;

  /**
   * True when the page this box was given is not served from the registered origin.
   *
   * Set as the box is built, before anything can be sent. The reference never loads such
   * a page at all; here the page belongs to the component, so the box refuses to drive it
   * instead: no start, no client token, no charge. A page on an origin the integration
   * does not know is not one this payment may be taken on.
   */
  private readonly refusesThePage: boolean;

  private current: CardFieldsSnapshot = emptySnapshot();

  private disposed = false;

  /** The code sent with the charge in flight, which its answer has to carry back. */
  private attempt: string | undefined;

  /** True once the sheet has been told the page is on the wrong origin. */
  private wrongOriginReported = false;

  /** True once the page has been found to be older than this package. */
  private outdatedReported = false;

  /** Everything the box knows about itself, for a sheet that wants it in one piece. */
  get snapshot(): CardFieldsSnapshot {
    return this.current;
  }

  /** True once the fields are live and the gateway has priced the payment. */
  get isReady(): boolean {
    return this.current.ready;
  }

  /** True while the issuer's 3-D Secure challenge is up. */
  get isAuthenticating(): boolean {
    return this.current.authenticating;
  }

  /** True once the charge is running and can no longer be called off. */
  get isCharging(): boolean {
    return this.current.charging;
  }

  /** True from when the gateway has this attempt's charge until it answers. */
  get chargeStarted(): boolean {
    return this.current.chargeStarted;
  }

  /** True when every field in the box holds something chargeable. */
  get isComplete(): boolean {
    return isSnapshotComplete(this.current);
  }

  /**
   * Charges the card in the box.
   *
   * Does nothing while a charge is already running: GetPayIn refuses the second one with
   * `in_progress` anyway, and a payer who taps twice should not be told their payment
   * failed.
   */
  pay(billing?: BillingDetails): void {
    if (this.refusesThePage || !this.isComplete || this.isCharging || this.isAuthenticating) {
      return;
    }

    if (this.options.keepsTheCard === true && !hasConsent(this.current)) {
      return;
    }

    if (!this.pageIsOnItsOrigin()) {
      this.pageNotLoaded(PAGE_NOT_LOADED);

      return;
    }

    this.attempt = this.options.newAttempt();
    this.apply(withMessage({ ...this.current, charging: true, chargeStarted: false }, undefined));

    this.runOrFail(
      payCommand({
        ...(billing === undefined ? {} : { billing }),
        keepTheCard: this.options.keepsTheCard === true,
        attempt: this.attempt,
      }),
      'The card page could not be asked to pay.',
    );
  }

  /**
   * Starts the fields, every time the page finishes loading.
   *
   * Every time, because a page that loads again has no fields until it is started, and a
   * box that skipped it would offer Pay on a page that can no longer take it. A page that
   * is already running ignores a second start.
   *
   * Only once the loaded page's address is on the session's origin. A page on any other
   * address is not started, and the box fails as a page that did not load does.
   */
  pageFinished(): void {
    if (this.disposed || this.refusesThePage) {
      return;
    }

    if (!this.pageIsOnItsOrigin()) {
      this.pageNotLoaded(PAGE_NOT_LOADED);

      return;
    }

    this.runOrFail(
      startAnswerCommand(
        startFieldsCommand({
          clientToken: this.options.session.clientToken,
          sdkUrl: this.options.session.sdkUrl,
          pageKey: this.options.pageKey,
          style: this.options.style ?? {},
          collectName: this.options.collectsBilling === true,
          collectConsent: this.options.keepsTheCard === true,
          ...(this.options.labels?.nameOnCard === undefined
            ? {}
            : { nameLabel: this.options.labels.nameOnCard }),
          ...(this.options.labels?.cardNumber === undefined
            ? {}
            : { cardNumberLabel: this.options.labels.cardNumber }),
          ...(this.options.labels?.expiry === undefined
            ? {}
            : { expiryLabel: this.options.labels.expiry }),
          ...(this.options.labels?.securityCode === undefined
            ? {}
            : { securityCodeLabel: this.options.labels.securityCode }),
        }),
        { pageKey: this.options.pageKey },
      ),
      'The card page could not be started.',
    );
  }

  /**
   * Takes the box back to not ready when its page loads again.
   *
   * A page that loads again has no fields until it is started and mounts them, and a box
   * still saying "ready" would offer Pay on a page that cannot take the charge: the charge
   * would go nowhere and hold the sheet.
   *
   * A charge running when it loads again is a charge whose answer can no longer arrive:
   * the page that sent it is gone, and the one replacing it knows nothing about it. So it
   * is reported as a box that cannot run, and the sheet settles it by the same rule as
   * every other failure — unconfirmed once the gateway had the charge, nothing charged
   * before that.
   */
  pageLoading(): void {
    if (this.disposed) {
      return;
    }

    if (this.isCharging || this.chargeStarted) {
      this.pageUnreachable(
        'the page loaded again mid-charge',
        'The card page loaded again while a charge was running.',
      );

      return;
    }

    if (!this.isReady) {
      return;
    }

    this.apply(emptySnapshot());
  }

  /**
   * Fails the box as one that cannot run when its page did not load, or is gone.
   *
   * Offline, the site down, another page answering in its place, or a page that
   * loaded and then failed when it loaded again: the box would sit empty, with nothing to
   * say why. Not while a charge is out, which is held for its answer whatever the page
   * does. Before that, nothing was charged.
   */
  pageNotLoaded(message: string): void {
    if (this.isCharging || this.chargeStarted) {
      return;
    }

    this.pageUnreachable(message, message);
  }

  /**
   * Decides what may hold the top frame of the card box: its own page, and nothing else.
   *
   * The box talks to the page it was given, over a channel that page's own script answers
   * on, so the page it was given is the only one that may hold it. A frame is left alone:
   * the gateway renders the card number and the security code in its own frames, and the
   * SDK frames the issuer's 3-D Secure step here too.
   *
   * A page sent elsewhere before its fields are live never mounts them, and the box would
   * sit empty with nothing to say why: that is reported as a page on the wrong origin, so
   * the sheet hands the payer over as it does for one.
   */
  mayNavigateTo(url: string, isTopFrame: boolean): boolean {
    const mine = !isTopFrame || sessionServesFrom(this.options.session, url);

    if (!mine && !this.isReady) {
      this.reportWrongOrigin();
    } else if (!mine) {
      this.options.onRefused?.(`refused to let the card page go to ${linkForLog(url)}`);
    }

    return mine;
  }

  /** Reads one message from the page, and acts on it when it is the page's to send. */
  receive(raw: string): void {
    if (this.disposed) {
      return;
    }

    const answer = readStartAnswer(raw);

    if (answer !== undefined) {
      if (answer.pageKey !== this.options.pageKey) {
        this.options.onRefused?.("refused a start answer that does not carry this page's key");
      } else if (!answer.started) {
        this.pageNotLoaded('The card page address served a page without the card page script.');
      }

      return;
    }

    const event = parseFieldsEvent(raw);

    if (event === undefined) {
      this.options.onRefused?.('refused a message that is not one the card page sends');

      return;
    }

    const key = fieldsPageKeyOf(raw);

    if (key !== this.options.pageKey) {
      if (key === undefined && !this.isReady) {
        this.reportOutdatedPage();

        return;
      }

      this.refuse(event, "it does not carry this page's key");

      return;
    }

    if (event.type === 'ready' && !pageIsCurrent(event.pageVersion)) {
      this.reportOutdatedPage();

      return;
    }

    if (this.answersNoCharge(event)) {
      this.refuse(event, 'it answers no charge this box is waiting for');

      return;
    }

    if (event.type === 'payment' && event.pending === undefined) {
      this.reportUnreadableAnswer();

      return;
    }

    this.options.onEvent?.(event);

    if (event.type === 'error') {
      this.fail(event);

      return;
    }

    this.apply(applyFieldsEvent(this.current, event));

    if (event.type === 'payment') {
      this.options.onPayment?.(event);
    }
  }

  /**
   * Takes the page down with the box.
   *
   * A charge can answer after the payer has closed the sheet, and the channel would
   * deliver it to a sheet that is gone. Nothing is received after this, and the page is
   * told to let go of its fields and the capture context behind them.
   */
  dispose(): void {
    if (this.disposed) {
      return;
    }

    this.disposed = true;

    try {
      this.page.run(destroyCommand());
    } catch {
      return;
    }
  }

  /**
   * Whether `event` answers a charge this box never started.
   *
   * The channel is shared with everything the page frames, and neither platform names the
   * sender of a message. So the box reports one payment only: the one it asked for, while
   * it is still waiting for the answer, carrying the code that charge was sent with. The
   * issuer's challenge is framed in the box while the charge waits, and a frame from
   * another site cannot read what the host handed the page.
   *
   * A failure while the charge runs is held to the same code: it ends the charge and frees
   * the sheet, and one from another frame would do that while the real charge can still go
   * through. A failure with no charge running is taken from the page as it comes.
   */
  private answersNoCharge(event: FieldsEvent): boolean {
    if (event.type === 'payment') {
      return !this.current.charging || this.attempt === undefined || event.attempt !== this.attempt;
    }

    if (event.type === 'error') {
      return this.current.charging && this.attempt !== undefined && event.attempt !== this.attempt;
    }

    return false;
  }

  /** True when the page's current address is on the session's origin. */
  private pageIsOnItsOrigin(): boolean {
    const address = this.page.address?.();

    return address !== undefined && sessionServesFrom(this.options.session, address);
  }

  /** Runs a script in the page, failing the box when the page cannot be reached. */
  private runOrFail(script: string, message: string): void {
    let reached: boolean;

    try {
      reached = this.page.run(script);
    } catch (cause) {
      this.pageUnreachable(String(cause), message);

      return;
    }

    if (!reached) {
      this.pageUnreachable('the page could not be reached', message);
    }
  }

  /**
   * Fails the box as one that cannot run, when the page could not be told something.
   *
   * A web view that is gone, or a script it refused. Unstarted, the box would sit empty
   * with nothing to say why. Asked to pay, the page never got the charge, and a box left
   * marked as charging would hold the sheet for an answer that cannot come. The charge
   * mark comes before the gateway has the charge, so a sheet that saw none settles this as
   * nothing charged, and one that did settles it unconfirmed.
   */
  private pageUnreachable(cause: string, message: string): void {
    this.options.log?.(`GetPayIn card box: ${cause}`);

    this.failHere({
      type: 'error',
      failure: FieldsFailure.Unknown,
      message,
      ...(this.attempt === undefined ? {} : { attempt: this.attempt }),
    });
  }

  /**
   * Tells the sheet the page is on the wrong origin, once.
   *
   * Once, because a page can be sent elsewhere more than once, and the sheet hands the
   * payer over only once.
   */
  private reportWrongOrigin(): void {
    if (this.wrongOriginReported) {
      return;
    }

    this.wrongOriginReported = true;
    this.failHere({
      type: 'error',
      failure: FieldsFailure.OriginNotAllowed,
      message: 'The card fields page is not served from the registered origin.',
    });
  }

  /**
   * Hands the payer over when the page is older than this package, once.
   *
   * Such a page posts no key, so the box would refuse its answer after the card was
   * charged. Its first message comes before the payer can pay, which is when this is
   * caught: a message without a key before the box is ready is that page, and nothing has
   * been charged yet. Once the box is ready, a message without the key is only refused.
   *
   * A page that posts its key but states no version, or a lower one, on `ready` is caught
   * the same way, before the box is ready: it predates a message this package relies on.
   */
  private reportOutdatedPage(chargeSent = false): void {
    if (this.outdatedReported) {
      return;
    }

    this.outdatedReported = true;
    this.failHere({
      type: 'error',
      failure: FieldsFailure.PageOutdated,
      message: OUTDATED_PAGE_MESSAGE,
      ...(chargeSent ? { chargeSent: true } : {}),
    });
  }

  /**
   * Fails the box when a charge it sent was answered by a page that cannot say whether the
   * bank answered.
   *
   * Such an answer reads as a decline when the payment may still go through, so it is not
   * passed on as one. The charge was sent, so the box marks it as started first, and the
   * failure itself says so: the sheet settles it as unconfirmed rather than as nothing
   * charged, whether or not it has drawn the box's new state yet.
   */
  private reportUnreadableAnswer(): void {
    this.apply({ ...this.current, chargeStarted: true });
    this.reportOutdatedPage(true);
  }

  private refuse(event: FieldsEvent, why: string): void {
    this.options.onRefused?.(`refused ${describeFieldsEvent(event)}: ${why}`);
  }

  /**
   * Replaces what the box knows, and tells the sheet only when something moved.
   *
   * An event that says nothing about this box, which is any of the wallet's, hands back
   * the snapshot it was given, and a sheet that drew again for it would be drawing for the
   * surface next door.
   */
  private apply(next: CardFieldsSnapshot): void {
    if (this.disposed || next === this.current) {
      return;
    }

    this.current = next;
    this.options.onChange?.(next);
  }

  /**
   * Fails the box for a reason it found itself, and says so to whoever keeps a log.
   *
   * A failure the page reports reaches `onEvent` on its way in. One the box decides on its
   * own would otherwise leave the log with a handover and no reason for it.
   */
  private failHere(error: FieldsError): void {
    if (this.disposed) {
      return;
    }

    this.options.onEvent?.(error);
    this.fail(error);
  }

  /**
   * Hands a failure to the sheet and leaves the box in the state it leaves it in.
   *
   * Checked again here, late: a sheet told about the failure through `onEvent` can close
   * itself on the spot, and the box it closed must not then be reported to.
   */
  private fail(error: FieldsError): void {
    if (this.disposed) {
      return;
    }

    this.apply(applyFieldsEvent(this.current, error));
    this.options.onFailure?.(error);
  }
}

/** Whether a page that stated `version` on `ready` speaks the protocol this package does. */
function pageIsCurrent(version: number | undefined): boolean {
  return version !== undefined && version >= FIELDS_PAGE_VERSION;
}
