import { classifyNavigation } from './navigation';
import type { NavigationContext } from './navigation';
import { parseUrl } from './url';

/** Where an Android `intent:` link can go, under the rules every other link is held to. */
export interface IntentTargets {
  /**
   * The link in the app's own scheme, to hand to the phone, or `undefined` when the link
   * names none, or names one a checkout may not open.
   */
  readonly app?: string;

  /**
   * The web page to load in the checkout when no app takes `app`, or `undefined` when the
   * link names none, or names something that is not a web page.
   */
  readonly web?: string;
}

/** The part of an `intent:` link that carries its details. */
const DETAILS_MARKER = '#Intent;';

/** Schemes a fallback may use: it is loaded in the checkout, so it has to be a web page. */
const WEB_SCHEMES = new Set(['https', 'http']);

/**
 * Characters that have no place in a host, and that leave a link the web view cannot load.
 *
 * A link can pass every rule here and still be one no URL reader can make sense of — a
 * host with a bracket in it, or a space. Loading it would put a failed page in front of
 * the payer instead of the message that says what went wrong.
 */
const UNLOADABLE_HOST = /[[\]\s]/;

/** The `key=value` pairs between `#Intent;` and `end`. */
function detailsOf(details: string): Map<string, string> {
  const found = new Map<string, string>();

  for (const part of details.split(';')) {
    const equals = part.indexOf('=');

    if (equals > 0) {
      found.set(part.slice(0, equals), part.slice(equals + 1));
    }
  }

  return found;
}

/** Whether `link` is one the checkout hands to the phone, and not itself an `intent:` link. */
function opens(link: string, context: NavigationContext): boolean {
  return parseUrl(link)?.scheme !== 'intent' && classifyNavigation(link, context) === 'external';
}

/**
 * `page` when it is an ordinary web page this checkout is allowed to load.
 *
 * It has to be one the web view can be handed, too: a link that passes the rules but that
 * the URL reader cannot read would fail in the middle of the checkout's navigation instead
 * of telling the payer anything.
 */
function loadablePage(page: string, context: NavigationContext): string | undefined {
  const parsed = parseUrl(page);
  const isWebPage =
    parsed !== undefined &&
    WEB_SCHEMES.has(parsed.scheme) &&
    !UNLOADABLE_HOST.test(parsed.authority) &&
    classifyNavigation(page, context) === 'load';

  return isWebPage ? page : undefined;
}

/**
 * The fallback, decoded, when it is a web page the checkout may load.
 *
 * Decoding is where this one can fail: a cut-off escape throws, so any throw means there
 * is no page.
 */
function webPage(encoded: string | undefined, context: NavigationContext): string | undefined {
  if (encoded === undefined) {
    return undefined;
  }

  let page: string;

  try {
    page = decodeURIComponent(encoded);
  } catch {
    return undefined;
  }

  return loadablePage(page, context);
}

/**
 * `target` when the link names a page rather than an app, and the checkout may load it.
 *
 * A `scheme` of `https` names a web page: there is no app to hand it to, and the payer was
 * being told their phone was missing one. It is held to the same rule the fallback is, so
 * an `intent:` link still reaches nothing a plain link could not.
 *
 * After the fallback, never before it: a link that names both has named the page it wants
 * loaded when its app is not there, and the app is not here.
 */
function webPageIn(target: string | undefined, context: NavigationContext): string | undefined {
  return target === undefined ? undefined : loadablePage(target, context);
}

/**
 * Reads an Android `intent:` link the way Chrome does, or `undefined` for any other link.
 *
 * A bank's 3-D Secure step can send one, and no app answers to `intent:` as written: the
 * link names what it is for by its `scheme` — an app, or a page where the scheme is
 * `https` — and the web page for when no app takes it, by `S.browser_fallback_url`. All of
 * them are held to `context`'s rules, so an `intent:` link reaches nothing a plain link
 * could not: no refused app, none of the host app's own schemes, and as a page only an
 * ordinary web page.
 */
export function readIntentTargets(
  url: string,
  context: NavigationContext,
): IntentTargets | undefined {
  const link = url.trim();

  if (!link.toLowerCase().startsWith('intent:')) {
    return undefined;
  }

  const marker = link.indexOf(DETAILS_MARKER);
  const body = marker === -1 ? link : link.slice(0, marker);
  const details = detailsOf(marker === -1 ? '' : link.slice(marker + DETAILS_MARKER.length));
  const scheme = details.get('scheme');
  const target =
    scheme === undefined || scheme === '' ? undefined : `${scheme}:${body.slice('intent:'.length)}`;
  const app = target !== undefined && opens(target, context) ? target : undefined;
  const web = webPage(details.get('S.browser_fallback_url'), context) ?? webPageIn(target, context);

  return {
    ...(app === undefined ? {} : { app }),
    ...(web === undefined ? {} : { web }),
  };
}
