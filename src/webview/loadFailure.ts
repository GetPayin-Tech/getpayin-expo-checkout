import { isSameTarget } from '../core/url';

/*
 * Which failures a web view reports are the page failing, and which are noise a payment
 * must not be interrupted by.
 *
 * `react-native-webview` routes a sub-resource's failure to its own callback, so an error
 * reaching `onError` is the page's own frame by construction — an analytics beacon on the
 * issuer's 3-D Secure page cannot take a working checkout down with it. What still has to
 * be told apart is a load the web view stopped, and an HTTP status that belongs to
 * something the page asked for rather than to the page.
 */

/** iOS `NSURLErrorCancelled`: a load dropped because another took its place. */
const LOAD_CANCELLED = -999;

/** iOS `WebKitErrorFrameLoadInterruptedByPolicyChange`: a load the host refused. */
const LOAD_INTERRUPTED = 102;

/**
 * Whether an error the web view reported is a load it stopped rather than one that failed.
 *
 * iOS reports both as navigation failures: `-999` is a load cancelled because another took
 * its place, as one bank redirect does another during 3-D Secure, and `102` is WebKit
 * stopping a load the checkout refused to let through. Neither is the page failing, and
 * read as one it would put an error over a payment that is still going. Android's codes
 * run from `-1` to `-16`, so these two never name one of its failures.
 */
export function isInterruptedLoad(errorCode: number | undefined): boolean {
  return errorCode === LOAD_CANCELLED || errorCode === LOAD_INTERRUPTED;
}

/** What an HTTP error has to say before it is taken as the page refusing to load. */
export interface PageHttpFailure {
  /** The address the failing request was for, when the platform names one. */
  readonly failedUrl?: string;

  /** The page the payer is on. */
  readonly pageUrl?: string;

  /** Whether the page has yet to finish loading for the first time. */
  readonly beforeFirstPage?: boolean;
}

/**
 * Whether an HTTP error the web view reported was the checkout page itself answering.
 *
 * An HTTP error is reported for every request the page makes, not only for the document,
 * so the status of some third-party script must not blank out a checkout that loaded. The
 * page the payer is on is what counts, and only an error carrying that same URL is the
 * page refusing to load — which is what a double-decoded `checkout_url` looks like: HTTP
 * 403 on the document itself.
 *
 * iOS names no address on an HTTP error, and reports one only for a document the web view
 * loads, never for a script or a data request. So an error with no address that arrives
 * before the first page has finished is that page answering, and one after it is not taken
 * as the page: a frame's document could be the one that failed.
 */
export function isPageHttpFailure(failure: PageHttpFailure): boolean {
  if (failure.failedUrl === undefined) {
    return failure.beforeFirstPage === true;
  }

  if (failure.pageUrl === undefined) {
    return false;
  }

  return isSameTarget(failure.failedUrl, failure.pageUrl);
}
