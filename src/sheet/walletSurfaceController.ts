import { matchesReturnUrl } from '../core/returnUrl';
import { linkForLog, parseUrl } from '../core/url';
import type { CheckoutResult } from '../types';
import { createNavigationHandler } from '../webview/navigationHandler';
import {
  FIELDS_PAGE_VERSION,
  WALLET_CHALLENGE_ENDED_FRAGMENT,
  WALLET_CHALLENGE_FRAGMENT,
  WALLET_CHARGING_FRAGMENT,
  WALLET_PAGE_FRAGMENT_PREFIX,
  WALLET_PAUSED_FRAGMENT,
  WALLET_PENDING_FRAGMENT,
  WALLET_UNAVAILABLE_FRAGMENT,
} from './fieldsPage';
import { sessionServesFrom } from './fieldsSession';
import type { PayLinkFieldsSession } from './fieldsSession';

/** Schemes a web view loads as a page that has no web address of its own. */
const PAGES_WITH_NO_ADDRESS = new Set(['about', 'data', 'blob', 'file']);

/**
 * How long after the page has loaded the surface waits for it to state its version.
 *
 * The page states it as soon as it has read its token, which is before the wallet button
 * can exist, so a page that has said nothing by now is one that cannot: it predates the
 * mark. Long enough for the platforms to report an address a page set on itself, and
 * short of the time a payer needs to reach the button.
 */
export const WALLET_VERSION_WAIT = 4_000;

/** What one wallet surface needs to know, and who it answers to. */
export interface WalletSurfaceOptions {
  /** The payment, as `/init` described it. */
  readonly session: PayLinkFieldsSession;

  /** The link the charge comes back to, which is what ends it. */
  readonly returnUrl: string;

  /** The invoice this payment is for, so a link naming another one is refused. */
  readonly expectedInvoiceId?: string | number;

  /** The `return_state` a return link has to carry, so a link from elsewhere is refused. */
  readonly expectedReturnState?: string;

  /** Other schemes this app answers to, refused like the return link's own. */
  readonly ownSchemes?: readonly string[];

  /** Called once, with the outcome, when the wallet charge comes back. */
  readonly onComplete: (result: CheckoutResult) => void;

  /**
   * Called once, when the page says the wallet's charge is out and its answer is due.
   *
   * The charge runs for a few seconds after the wallet's own sheet has closed, and a host
   * that closes in that window reports a payment that may well go through as one that did
   * not. Hold the surface still until `onComplete`.
   */
  readonly onCharging?: () => void;

  /**
   * Called once, when the page marked its charge just before the surface left the screen.
   *
   * That charge is out, and `onComplete` will not follow: its answer arrives on a page
   * that is gone. Report the payment as unconfirmed rather than trust any other answer,
   * including one from a new surface in this one's place.
   */
  readonly onChargingAfterLeaving?: () => void;

  /**
   * Called once, right after `onCharging`, when the page marked its charge before it had
   * stated any version.
   *
   * A page that predates the protocol states none, and reads a held payment as a decline.
   * Its charge mark can arrive inside the wait for a version, so the page is not refused as
   * outdated, and a decline from it cannot be trusted. Settle any answer from this surface
   * other than paid as `outcome_unknown`: never offer the wallet again and never report a
   * decline.
   */
  readonly onChargingUnversioned?: () => void;

  /**
   * Called once, when the page says the bank has not answered the wallet's charge.
   *
   * The payment may still go through. Report it as held, never as a decline, and offer the
   * payer no other way to pay it.
   */
  readonly onPending?: () => void;

  /**
   * Called once, when the page says card payments are paused for this merchant.
   *
   * Nothing was charged, and the hosted checkout is paused too. End the sheet with
   * `card_acceptance_paused` rather than leave the button up for a charge that is refused.
   * Called after the page marked its charge too: the refusal comes before any charge is
   * made, so a paused answer still means nothing was charged.
   */
  readonly onPaused?: () => void;

  /**
   * Called once, when the page states no version, or an older one than this package speaks.
   *
   * Nothing was charged, and a page that predates the protocol reads a held payment as a
   * decline. Report it as `page_outdated`, as the card box does, and take the surface away.
   * Never called after the page marked its charge.
   */
  readonly onOutdated?: () => void;

  /**
   * Called once, when the page says it cannot show the wallet.
   *
   * The page did not load or has gone, was sent to another website before it loaded,
   * refused the SDK address it was sent, could not start, or the wallet is not available
   * on this phone. Never called after the page marked its charge, so nothing was charged
   * through it. Take the surface away: left in place, it is an empty row where a wallet
   * should be.
   */
  readonly onUnavailable?: () => void;

  /**
   * Called with true when the page shows the issuer's 3-D Secure check, and with false
   * when the check has gone with no charge.
   *
   * GetPayIn's SDK draws the check over the whole page, so give the surface the room the
   * card's check gets until this says false or `onCharging` is called: a check that is
   * passed is followed by the charge. Keep the same surface on screen meanwhile, because a
   * new one loads a new page and the check is lost.
   */
  readonly onChallenge?: (showing: boolean) => void;

  /** Says a cause worth a developer's log, in a debug build only. */
  readonly log?: (note: string) => void;
}

/**
 * The wallet button's rules, with no web view behind them.
 *
 * The button is rendered by GetPayIn inside a web view that is **never scripted**: a wallet
 * sheet opens only from a real tap on the wallet's own button, and WebKit turns Apple Pay
 * off on any page the host app has added scripts to. So the page is told what to do
 * through the fragment of the URL it loads, and it answers the only way an unscripted page
 * can — by navigating. Every one of those navigations is judged here.
 */
export class WalletSurfaceController {
  constructor(options: WalletSurfaceOptions) {
    this.options = options;
    this.handler = createNavigationHandler({
      returnUrl: options.returnUrl,
      ...(options.expectedInvoiceId === undefined
        ? {}
        : { expectedInvoiceId: options.expectedInvoiceId }),
      ...(options.expectedReturnState === undefined
        ? {}
        : { expectedReturnState: options.expectedReturnState }),
      ownSchemes: options.ownSchemes ?? [],
      onComplete: (result) => options.onComplete(result),
      onExternal: (url) => {
        options.log?.(`GetPayIn wallet: refused a link to ${linkForLog(url)}`);
      },
    });
  }

  private readonly options: WalletSurfaceOptions;

  private readonly handler: (request: { url: string; isTopFrame: boolean }) => boolean;

  /** True once the host has been told the wallet's charge is out. */
  private chargingNoticed = false;

  /** True once the host has been told the bank has not answered the charge. */
  private pendingNoticed = false;

  /** True once the host has been told the page cannot show the wallet. */
  private unavailableNoticed = false;

  /** True while the host has been told the issuer's check is up. */
  private challengeNoticed = false;

  /** True once the wallet's page has finished loading for the first time. */
  private pageUp = false;

  /** The version the page stated on its address, or undefined while it has stated none. */
  private pageVersion: number | undefined;

  /** True once the host has been told the page is older than this package. */
  private outdatedNoticed = false;

  /** True once the host has been told card payments are paused. */
  private pausedNoticed = false;

  /** Waits for a page to state its version after it has loaded. */
  private versionWait: ReturnType<typeof setTimeout> | undefined;

  /** True once the surface has left the screen. */
  private stopped = false;

  /**
   * Says the page finished loading, after which a failure is the page's own.
   *
   * Nothing once the surface has gone: leaving loads a blank page, whose finish would
   * otherwise start a wait that nothing cancels.
   */
  pageFinished(): void {
    if (this.stopped || this.pageUp) {
      return;
    }

    this.pageUp = true;
    this.versionWait = setTimeout(() => {
      if (this.pageVersion === undefined) {
        this.outdated();
      }
    }, WALLET_VERSION_WAIT);
  }

  /**
   * Says the page could not be loaded at all.
   *
   * A page that never loaded cannot say anything, so a load that fails says it for the
   * page.
   */
  loadFailed(): void {
    this.unavailable();
  }

  /**
   * Ends the surface, and says what a charge marked after that means.
   *
   * The web view outlives the view, and the page in it goes on with whatever it was doing:
   * a wallet charge it was still preparing goes out seconds later. A host that takes the
   * surface away has stopped waiting on it, so a charge from it then is one nobody is
   * holding still for. Only the page's mark that its charge is out is passed on after
   * this, and to the other callback.
   */
  stop(): void {
    this.stopped = true;
    clearTimeout(this.versionWait);
  }

  /**
   * Reads a mark the page set on its own address, and passes it on once.
   *
   * Read off every navigation and every address change, because the platforms report a
   * fragment a page sets on itself differently: iOS asks the navigation delegate, Android
   * only reports the new address.
   *
   * A mark is read only off the origin the integration registered, which is where the
   * wallet page is served from. A page on any other origin, a page the surface was sent to
   * included, can write any fragment it likes on its own address, so it cannot say that a
   * charge is out, held or paused for this payment.
   *
   * A charge's mark is passed on after the surface has left too, to the host's other
   * callback: the page may have marked its charge just before it was emptied, and that
   * charge is out. The other marks are passed on only while the surface is on screen and
   * no charge has been marked.
   */
  noticeUrl(url: string | undefined): void {
    if (url === undefined || !sessionServesFrom(this.options.session, url)) {
      return;
    }

    const fragment = url.split('#')[1] ?? '';

    if (fragment.startsWith(WALLET_PAGE_FRAGMENT_PREFIX)) {
      this.versionStated(fragment.slice(WALLET_PAGE_FRAGMENT_PREFIX.length));

      return;
    }

    if (fragment === WALLET_UNAVAILABLE_FRAGMENT) {
      this.unavailable();

      return;
    }

    if (fragment === WALLET_CHALLENGE_FRAGMENT || fragment === WALLET_CHALLENGE_ENDED_FRAGMENT) {
      this.challenge(fragment === WALLET_CHALLENGE_FRAGMENT);

      return;
    }

    if (fragment === WALLET_PENDING_FRAGMENT) {
      this.pending();

      return;
    }

    if (fragment === WALLET_PAUSED_FRAGMENT) {
      this.paused();

      return;
    }

    if (this.chargingNoticed || fragment !== WALLET_CHARGING_FRAGMENT) {
      return;
    }

    this.chargingNoticed = true;
    this.challengeNoticed = false;

    if (this.stopped) {
      this.options.onChargingAfterLeaving?.();

      return;
    }

    this.options.onCharging?.();

    if (this.pageVersion === undefined) {
      this.options.onChargingUnversioned?.();
    }
  }

  /**
   * Whether the surface may follow one navigation, reading any mark it carries first.
   *
   * A surface that has left follows nothing but the blank page that empties it, so a page
   * loading behind a sheet that closed cannot hold the payment's token.
   */
  mayNavigateTo(url: string, isTopFrame: boolean): boolean {
    if (this.stopped) {
      if (isTopFrame) {
        this.noticeUrl(url);
      }

      return url === 'about:blank';
    }

    if (isTopFrame) {
      this.noticeUrl(url);

      if (!this.mayHoldTopFrame(url)) {
        this.options.log?.(`GetPayIn wallet: refused to let its page go to ${linkForLog(url)}`);

        if (!this.pageUp) {
          this.unavailable();
        }

        return false;
      }
    }

    return this.handler({ url, isTopFrame });
  }

  /**
   * Whether `url` may hold the top of the wallet's page: a web page only if it is the
   * shop's own or GetPayIn's.
   *
   * This page is the one the sheet takes the wallet's return link from, so a page it is
   * sent to could hand back a "paid" for this invoice. The shop's page is the wallet's
   * own, on the origin the integration registered. GetPayIn's is where a "Mobile App"
   * integration's return link goes first, a page that forwards the payer to the app's
   * link; any other integration's return link is the shop's own address. Anything that is
   * not a web page — the return link, a bank's app — is the navigation handler's to judge,
   * and so is a web return link. A page with no address of its own is none of the three,
   * so it is refused, as the card box refuses it. Frames are never judged here: the wallet
   * and the bank draw their own steps in them.
   */
  private mayHoldTopFrame(url: string): boolean {
    const scheme = parseUrl(url)?.scheme;

    if (scheme !== undefined && PAGES_WITH_NO_ADDRESS.has(scheme)) {
      return false;
    }

    if (
      (scheme !== 'http' && scheme !== 'https') ||
      matchesReturnUrl(url, this.options.returnUrl)
    ) {
      return true;
    }

    return sessionServesFrom(this.options.session, url) || this.isPayLinks(url);
  }

  /** Whether `url` is served from the GetPayIn the payment's checkout is on. */
  private isPayLinks(url: string): boolean {
    const page = parseUrl(url);
    const payLink = parseUrl(this.options.session.checkoutUrl);

    return (
      page !== undefined &&
      payLink !== undefined &&
      page.scheme === payLink.scheme &&
      page.authority === payLink.authority
    );
  }

  /** Reads the version the page stated, and refuses a page older than this package speaks. */
  private versionStated(stated: string): void {
    const version = /^[0-9]{1,6}$/.test(stated) ? Number(stated) : 0;

    this.pageVersion = Math.max(this.pageVersion ?? 0, version);

    if (this.pageVersion < FIELDS_PAGE_VERSION) {
      this.outdated();
    }
  }

  /**
   * Tells the host card payments are paused, once, while the surface is up.
   *
   * Also after the page marked its charge: a paused merchant's payment is refused
   * before any charge is made, so the mark came ahead of a charge that was refused. Marks are read only from the registered origin.
   */
  private paused(): void {
    if (this.stopped || this.pausedNoticed) {
      return;
    }

    this.pausedNoticed = true;
    this.options.onPaused?.();
  }

  /** Tells the host the page is older than this package, once, while nothing was charged. */
  private outdated(): void {
    if (this.stopped || this.chargingNoticed || this.unavailableNoticed || this.outdatedNoticed) {
      return;
    }

    this.outdatedNoticed = true;
    this.options.onOutdated?.();
  }

  /** Tells the host the bank has not answered the charge, once, while the surface is up. */
  private pending(): void {
    if (this.stopped || this.pendingNoticed) {
      return;
    }

    this.pendingNoticed = true;
    this.options.onPending?.();
  }

  /** Tells the host the wallet cannot be shown, once, while nothing has been charged. */
  private unavailable(): void {
    if (this.stopped || this.chargingNoticed || this.unavailableNoticed) {
      return;
    }

    this.unavailableNoticed = true;
    this.options.onUnavailable?.();
  }

  /**
   * Tells the host the issuer's check is up, or has gone with no charge, once per change.
   *
   * Both platforms can report the same mark twice: iOS as a navigation, Android as a new
   * address.
   */
  private challenge(showing: boolean): void {
    if (this.stopped || this.chargingNoticed || this.challengeNoticed === showing) {
      return;
    }

    this.challengeNoticed = showing;
    this.options.onChallenge?.(showing);
  }
}
