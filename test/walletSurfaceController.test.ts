import { afterEach, describe, expect, it, vi } from 'vitest';

import { emptySnapshot } from '../src/sheet/cardFieldsSnapshot';
import { FIELDS_PAGE_VERSION } from '../src/sheet/fieldsPage';
import { emptySheetState, verdictForResult } from '../src/sheet/paymentSheetState';
import { WALLET_VERSION_WAIT, WalletSurfaceController } from '../src/sheet/walletSurfaceController';
import type { WalletSurfaceOptions } from '../src/sheet/walletSurfaceController';
import type { PayLinkFieldsSession } from '../src/sheet/fieldsSession';
import { CheckoutResultCode, CheckoutStatus } from '../src/types';

const PAGE = 'https://shop.example.com/paylink-fields.html';
const RETURN_URL = 'myapp://payment-return';

const SESSION: PayLinkFieldsSession = {
  clientToken: 'tok',
  sdkUrl: 'https://pay.getpayin.com/sdk/paylink-fields-v1.js',
  origin: 'https://shop.example.com',
  checkoutUrl: 'https://pay.getpayin.com/checkout/abc',
  invoiceId: 4512,
};

function buildSurface(overrides: Partial<WalletSurfaceOptions> = {}) {
  const onComplete = vi.fn();
  const onCharging = vi.fn();
  const onChargingAfterLeaving = vi.fn();
  const onUnavailable = vi.fn();
  const onChallenge = vi.fn();

  const surface = new WalletSurfaceController({
    session: SESSION,
    returnUrl: RETURN_URL,
    onComplete,
    onCharging,
    onChargingAfterLeaving,
    onUnavailable,
    onChallenge,
    ...overrides,
  });

  return { surface, onComplete, onCharging, onChargingAfterLeaving, onUnavailable, onChallenge };
}

/**
 * The page marking its charge. The unversioned mark is for a surface still on the screen:
 * once it has left, the charge is reported as one nobody was holding for, which already
 * ends unconfirmed.
 */
describe('the page marking its charge', () => {
  /**
   * The charge runs for seconds after the wallet's own sheet closes, and a host that
   * stops waiting in that window reports a payment that may well go through as one that
   * did not.
   */
  it('says the charge is out, once', () => {
    const { surface, onCharging } = buildSurface();

    surface.noticeUrl(`${PAGE}#paylink-charging`);
    surface.noticeUrl(`${PAGE}#paylink-charging`);

    expect(onCharging).toHaveBeenCalledTimes(1);
  });

  /** The page may have marked it just before it was emptied, and that charge is out. */
  it('says so to the other callback once the surface has left', () => {
    const { surface, onCharging, onChargingAfterLeaving } = buildSurface();

    surface.stop();
    surface.noticeUrl(`${PAGE}#paylink-charging`);

    expect(onCharging).not.toHaveBeenCalled();
    expect(onChargingAfterLeaving).toHaveBeenCalledTimes(1);
  });

  it('does not say the page stated no version once the surface has left', () => {
    const onChargingUnversioned = vi.fn();
    const { surface, onChargingAfterLeaving } = buildSurface({ onChargingUnversioned });

    surface.stop();
    surface.noticeUrl(`${PAGE}#paylink-charging`);

    expect(onChargingAfterLeaving).toHaveBeenCalledTimes(1);
    expect(onChargingUnversioned).not.toHaveBeenCalled();
  });

  it('says nothing else once a charge is out', () => {
    const { surface, onUnavailable, onChallenge } = buildSurface();

    surface.noticeUrl(`${PAGE}#paylink-charging`);
    surface.noticeUrl(`${PAGE}#paylink-wallet-unavailable`);
    surface.noticeUrl(`${PAGE}#paylink-challenge`);

    expect(onUnavailable).not.toHaveBeenCalled();
    expect(onChallenge).not.toHaveBeenCalled();
  });
});

describe('a wallet that cannot be shown', () => {
  it('is reported once, however it is found out', () => {
    const { surface, onUnavailable } = buildSurface();

    surface.noticeUrl(`${PAGE}#paylink-wallet-unavailable`);
    surface.loadFailed();

    expect(onUnavailable).toHaveBeenCalledTimes(1);
  });

  it('is not reported after the surface has left', () => {
    const { surface, onUnavailable } = buildSurface();

    surface.stop();
    surface.loadFailed();

    expect(onUnavailable).not.toHaveBeenCalled();
  });
});

describe('the issuer’s check', () => {
  /** Both platforms can report the same mark twice: iOS as a navigation, Android as an address. */
  it('is reported once per change, not once per message', () => {
    const { surface, onChallenge } = buildSurface();

    surface.noticeUrl(`${PAGE}#paylink-challenge`);
    surface.noticeUrl(`${PAGE}#paylink-challenge`);
    surface.noticeUrl(`${PAGE}#paylink-challenge-ended`);
    surface.noticeUrl(`${PAGE}#paylink-challenge-ended`);

    expect(onChallenge.mock.calls).toEqual([[true], [false]]);
  });

  /** A check that is passed is followed by the charge, not by the check going. */
  it('is left standing when the charge follows it', () => {
    const { surface, onChallenge, onCharging } = buildSurface();

    surface.noticeUrl(`${PAGE}#paylink-challenge`);
    surface.noticeUrl(`${PAGE}#paylink-charging`);

    expect(onChallenge.mock.calls).toEqual([[true]]);
    expect(onCharging).toHaveBeenCalledTimes(1);
  });
});

describe('what may hold the wallet’s page', () => {
  it('lets the shop’s own page and GetPayIn’s hold it', () => {
    const { surface } = buildSurface();

    expect(surface.mayNavigateTo(`${PAGE}#paylink-charging`, true)).toBe(true);
    expect(surface.mayNavigateTo('https://pay.getpayin.com/checkout/abc/step', true)).toBe(true);
  });

  /**
   * This page is the one the sheet takes the wallet's return link from, so a page it is
   * sent to could hand back a "paid" for this invoice.
   */
  it('refuses any other website', () => {
    const { surface, onUnavailable } = buildSurface();

    surface.pageFinished();

    expect(surface.mayNavigateTo('https://elsewhere.example/pay', true)).toBe(false);
    expect(onUnavailable).not.toHaveBeenCalled();
  });

  it('reports a wallet that was sent elsewhere before it ever loaded', () => {
    const { surface, onUnavailable } = buildSurface();

    expect(surface.mayNavigateTo('https://elsewhere.example/pay', true)).toBe(false);
    expect(onUnavailable).toHaveBeenCalledTimes(1);
  });

  it('refuses a page with no address of its own', () => {
    const { surface } = buildSurface();

    expect(surface.mayNavigateTo('about:blank', true)).toBe(false);
    expect(surface.mayNavigateTo('data:text/html,<p>hi', true)).toBe(false);
  });

  /** The wallet and the bank draw their own steps in frames. */
  it('never judges a frame', () => {
    const { surface } = buildSurface();

    expect(surface.mayNavigateTo('https://gateway.example/wallet', false)).toBe(true);
  });

  it('ends the checkout on the return link', () => {
    const { surface, onComplete } = buildSurface({ expectedInvoiceId: 4512 });

    expect(
      surface.mayNavigateTo(`${RETURN_URL}?success=1&invoice_id=4512&invoice_status=PAID`, true),
    ).toBe(false);
    expect(onComplete.mock.calls[0]?.[0]).toMatchObject({ status: CheckoutStatus.Paid });
  });

  it('passes over a return link for another invoice', () => {
    const { surface, onComplete } = buildSurface({ expectedInvoiceId: 4512 });

    surface.mayNavigateTo(`${RETURN_URL}?success=1&invoice_id=9999`, true);

    expect(onComplete).not.toHaveBeenCalled();
  });
});

describe('a surface that has left the screen', () => {
  /**
   * Android never asks about a page the app loads itself, so a page coming up behind the
   * blank one would be holding the payment's token.
   */
  it('follows nothing but the blank page that empties it', () => {
    const { surface } = buildSurface();

    surface.stop();

    expect(surface.mayNavigateTo('about:blank', true)).toBe(true);
    expect(surface.mayNavigateTo(PAGE, true)).toBe(false);
    expect(surface.mayNavigateTo('https://pay.getpayin.com/checkout/abc', true)).toBe(false);
  });

  it('still reads a charge its page marked on the way out', () => {
    const { surface, onChargingAfterLeaving } = buildSurface();

    surface.stop();
    surface.mayNavigateTo(`${PAGE}#paylink-charging`, true);

    expect(onChargingAfterLeaving).toHaveBeenCalledTimes(1);
  });

  it('answers nothing for a frame', () => {
    const { surface, onChargingAfterLeaving } = buildSurface();

    surface.stop();
    surface.mayNavigateTo(`${PAGE}#paylink-charging`, false);

    expect(onChargingAfterLeaving).not.toHaveBeenCalled();
  });
});

describe('an address with nothing to say', () => {
  it('is passed over', () => {
    const { surface, onCharging, onChallenge, onUnavailable } = buildSurface();

    surface.noticeUrl(undefined);
    surface.noticeUrl(PAGE);
    surface.noticeUrl(`${PAGE}#something-else`);

    expect(onCharging).not.toHaveBeenCalled();
    expect(onChallenge).not.toHaveBeenCalled();
    expect(onUnavailable).not.toHaveBeenCalled();
  });
});

describe('a return link for another invoice', () => {
  it('turns a later paid result into an outcome nobody can confirm', () => {
    const { surface, onComplete } = buildSurface({ expectedInvoiceId: 4512 });

    surface.pageFinished();
    surface.mayNavigateTo(`${RETURN_URL}?success=1&invoice_id=9999`, true);
    surface.mayNavigateTo(`${RETURN_URL}?success=1&invoice_id=4512`, true);

    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(onComplete.mock.calls[0]?.[0]).toMatchObject({
      status: CheckoutStatus.NotPaid,
      code: CheckoutResultCode.OutcomeUnknown,
    });
  });

  it('leaves a later paid result alone when the other link said success=0', () => {
    const { surface, onComplete } = buildSurface({ expectedInvoiceId: 4512 });

    surface.pageFinished();
    surface.mayNavigateTo(`${RETURN_URL}?success=0&invoice_id=9999`, true);
    surface.mayNavigateTo(`${RETURN_URL}?success=1&invoice_id=4512`, true);

    expect(onComplete.mock.calls[0]?.[0]).toMatchObject({ status: CheckoutStatus.Paid });
  });
});

describe('a link to another app', () => {
  /**
   * The wallet's page is GetPayIn's, and a bank app step belongs to the card box's own
   * check, not here: the surface opens nothing and says so where a developer can read it.
   */
  it('is refused rather than opened, and said in a log', () => {
    const log = vi.fn();
    const { surface } = buildSurface({ log });

    surface.pageFinished();

    expect(surface.mayNavigateTo('bankapp://pay/9f2', true)).toBe(false);
    expect(log.mock.calls[0]?.[0]).toContain('refused a link to bankapp:');
    expect(log.mock.calls[0]?.[0]).not.toContain('9f2');
  });
});

/**
 * The marks are written on the wallet page's own address, so they count only when that
 * address is on the origin the integration registered. A page on another origin can write
 * any fragment it likes, and it must not be able to end, hold or free this payment.
 */
describe('a mark on an address from another origin', () => {
  const ELSEWHERE = 'https://elsewhere.example.net/page.html';

  it.each([
    ['its charge being out', 'paylink-charging'],
    ['its charge being held', 'paylink-pending'],
    ['card payments being paused', 'paylink-paused'],
    ['the wallet being unavailable', 'paylink-wallet-unavailable'],
    ['the issuer’s check being up', 'paylink-challenge'],
    ['the issuer’s check being gone', 'paylink-challenge-ended'],
  ])('is not read as %s', (_name, mark) => {
    const onPending = vi.fn();
    const onPaused = vi.fn();
    const { surface, onCharging, onChargingAfterLeaving, onUnavailable, onChallenge } =
      buildSurface({ onPending, onPaused });

    surface.noticeUrl(`${ELSEWHERE}#${mark}`);
    surface.stop();
    surface.noticeUrl(`${ELSEWHERE}#${mark}`);

    expect(onCharging).not.toHaveBeenCalled();
    expect(onChargingAfterLeaving).not.toHaveBeenCalled();
    expect(onPending).not.toHaveBeenCalled();
    expect(onPaused).not.toHaveBeenCalled();
    expect(onUnavailable).not.toHaveBeenCalled();
    expect(onChallenge).not.toHaveBeenCalled();
  });

  it('is not read off GetPayIn’s own page either, which is not the wallet page', () => {
    const { surface, onCharging } = buildSurface();

    surface.noticeUrl('https://pay.getpayin.com/checkout/abc#paylink-charging');

    expect(onCharging).not.toHaveBeenCalled();
  });

  it('is not read when the navigation that carries it is the one being judged', () => {
    const { surface, onCharging, onUnavailable } = buildSurface();

    surface.pageFinished();
    surface.mayNavigateTo(`${ELSEWHERE}#paylink-charging`, true);

    expect(onCharging).not.toHaveBeenCalled();
    expect(onUnavailable).not.toHaveBeenCalled();
  });

  it('does not stop the registered origin’s own mark from being read after it', () => {
    const { surface, onCharging } = buildSurface();

    surface.noticeUrl(`${ELSEWHERE}#paylink-charging`);
    surface.noticeUrl(`${PAGE}#paylink-charging`);

    expect(onCharging).toHaveBeenCalledTimes(1);
  });
});

/**
 * The page states its version on its own address as soon as it has its token, and a surface
 * whose page has stated none by the time it has loaded, or an older one, reports it before
 * anything is charged.
 */
describe('a page that does not state the version this package speaks', () => {
  const CURRENT = `${PAGE}#paylink-page-${FIELDS_PAGE_VERSION}`;

  afterEach(() => {
    vi.useRealTimers();
  });

  function buildWaiting() {
    const onOutdated = vi.fn();
    const built = buildSurface({ onOutdated });

    return { ...built, onOutdated };
  }

  it('is reported when it has stated nothing a while after it loaded', () => {
    vi.useFakeTimers();

    const { surface, onOutdated } = buildWaiting();

    surface.pageFinished();
    vi.advanceTimersByTime(WALLET_VERSION_WAIT - 1);

    expect(onOutdated).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);

    expect(onOutdated).toHaveBeenCalledTimes(1);
  });

  it('is not reported when it stated the current version', () => {
    vi.useFakeTimers();

    const { surface, onOutdated } = buildWaiting();

    surface.noticeUrl(CURRENT);
    surface.pageFinished();
    vi.advanceTimersByTime(WALLET_VERSION_WAIT * 2);

    expect(onOutdated).not.toHaveBeenCalled();
  });

  it('is not reported when it stated a newer one', () => {
    vi.useFakeTimers();

    const { surface, onOutdated } = buildWaiting();

    surface.noticeUrl(`${PAGE}#paylink-page-${FIELDS_PAGE_VERSION + 1}`);
    surface.pageFinished();
    vi.advanceTimersByTime(WALLET_VERSION_WAIT * 2);

    expect(onOutdated).not.toHaveBeenCalled();
  });

  it('is reported at once when it stated an older one, or one that is not a number', () => {
    const { surface, onOutdated } = buildWaiting();

    surface.noticeUrl(`${PAGE}#paylink-page-1`);
    surface.noticeUrl(`${PAGE}#paylink-page-x`);

    expect(onOutdated).toHaveBeenCalledTimes(1);
  });

  it('is reported when the only version it stated came from another origin', () => {
    vi.useFakeTimers();

    const { surface, onOutdated } = buildWaiting();

    surface.noticeUrl(`https://elsewhere.example.net/#paylink-page-${FIELDS_PAGE_VERSION}`);
    surface.pageFinished();
    vi.advanceTimersByTime(WALLET_VERSION_WAIT);

    expect(onOutdated).toHaveBeenCalledTimes(1);
  });

  it('is not reported once the charge is out, which was not before any charge', () => {
    vi.useFakeTimers();

    const { surface, onOutdated } = buildWaiting();

    surface.pageFinished();
    surface.noticeUrl(`${PAGE}#paylink-charging`);
    vi.advanceTimersByTime(WALLET_VERSION_WAIT);

    expect(onOutdated).not.toHaveBeenCalled();
  });

  it('is not reported once the surface has gone, and its wait is cancelled', () => {
    vi.useFakeTimers();

    const { surface, onOutdated } = buildWaiting();

    surface.pageFinished();
    surface.stop();
    vi.advanceTimersByTime(WALLET_VERSION_WAIT);

    expect(onOutdated).not.toHaveBeenCalled();
  });

  it('starts no wait when a page finishes after the surface has gone', () => {
    vi.useFakeTimers();

    const { surface, onOutdated } = buildWaiting();

    surface.stop();
    surface.pageFinished();

    expect(vi.getTimerCount()).toBe(0);

    vi.advanceTimersByTime(WALLET_VERSION_WAIT);

    expect(onOutdated).not.toHaveBeenCalled();
  });

  it('waits once, however many times the page loads', () => {
    vi.useFakeTimers();

    const { surface, onOutdated } = buildWaiting();

    surface.pageFinished();
    surface.pageFinished();
    vi.advanceTimersByTime(WALLET_VERSION_WAIT * 3);

    expect(onOutdated).toHaveBeenCalledTimes(1);
  });
});

/**
 * Card payments paused for the merchant refuse every charge, so a page that says so ends
 * the sheet, once, however far the wallet got, unless its charge had already gone out.
 */
describe('the page marking card payments as paused', () => {
  function buildPaused() {
    const onPaused = vi.fn();
    const built = buildSurface({ onPaused });

    return { ...built, onPaused };
  }

  it('says so once', () => {
    const { surface, onPaused } = buildPaused();

    surface.noticeUrl(`${PAGE}#paylink-paused`);
    surface.noticeUrl(`${PAGE}#paylink-paused`);

    expect(onPaused).toHaveBeenCalledTimes(1);
  });

  it('says so after the charge mark too, because the refusal comes before any charge', () => {
    const { surface, onPaused } = buildPaused();

    surface.noticeUrl(`${PAGE}#paylink-charging`);
    surface.noticeUrl(`${PAGE}#paylink-paused`);

    expect(onPaused).toHaveBeenCalledTimes(1);
  });

  it('says nothing once the surface has gone', () => {
    const { surface, onPaused } = buildPaused();

    surface.stop();
    surface.noticeUrl(`${PAGE}#paylink-paused`);

    expect(onPaused).not.toHaveBeenCalled();
  });

  it('is read while the mark is on the navigation being judged', () => {
    const { surface, onPaused } = buildPaused();

    surface.pageFinished();
    surface.mayNavigateTo(`${PAGE}#paylink-paused`, true);

    expect(onPaused).toHaveBeenCalledTimes(1);
  });
});

/**
 * A page that states no version reads a held payment as a decline. When its charge mark
 * lands inside the wait for a version it is not refused as outdated, so the sheet must not
 * trust a decline from it. A page that stated the version keeps today's reading.
 */
/**
 * Runs the surface the way the sheet does, keeping its flag and the answer it gets.
 */
describe('a charge from a page that had stated no version', () => {
  const CURRENT = `${PAGE}#paylink-page-${FIELDS_PAGE_VERSION}`;
  const DECLINED = `${RETURN_URL}?success=0&invoice_id=4512&message=Declined`;
  const PAID = `${RETURN_URL}?success=1&invoice_id=4512&invoice_status=PAID`;

  afterEach(() => {
    vi.useRealTimers();
  });

  function runSurface(versionFirst: boolean, answerLink: string) {
    vi.useFakeTimers();

    let unversioned = false;
    const onOutdated = vi.fn();
    const onComplete = vi.fn();
    const { surface } = buildSurface({
      onComplete,
      onOutdated,
      onChargingUnversioned: () => {
        unversioned = true;
      },
    });

    surface.pageFinished();

    if (versionFirst) {
      surface.noticeUrl(CURRENT);
    }

    vi.advanceTimersByTime(WALLET_VERSION_WAIT - 1000);
    surface.noticeUrl(`${PAGE}#paylink-charging`);
    surface.mayNavigateTo(answerLink, true);
    vi.advanceTimersByTime(WALLET_VERSION_WAIT);

    const state = { ...emptySheetState(emptySnapshot()), walletUnversioned: unversioned };

    return {
      onOutdated,
      unversioned,
      verdict: verdictForResult(state, onComplete.mock.calls[0]?.[0]),
    };
  }

  it('settles a decline as outcome_unknown, never a retry', () => {
    const { verdict, onOutdated, unversioned } = runSurface(false, DECLINED);

    expect(unversioned).toBe(true);
    expect(onOutdated).not.toHaveBeenCalled();
    expect(verdict).toMatchObject({
      act: 'settle',
      result: { code: CheckoutResultCode.OutcomeUnknown },
    });
  });

  it('keeps today’s retry on a page that stated the version', () => {
    const { verdict, unversioned } = runSurface(true, DECLINED);

    expect(unversioned).toBe(false);
    expect(verdict).toMatchObject({ act: 'retry' });
  });

  it('judges a paid answer as it always did', () => {
    const { verdict } = runSurface(false, PAID);

    expect(verdict).toMatchObject({
      act: 'settle',
      result: { status: CheckoutStatus.Paid },
    });
  });
});
