import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import {
  FIELDS_CHANNEL_NAME,
  WALLET_PENDING_FRAGMENT,
  buildFieldsPageHtml,
  paylinkSdkUrl,
  walletPageUrl,
} from '../src/sheet/fieldsPage';

const SDK_URL = 'https://pay.getpayin.com/sdk/paylink-fields-v1.js';

describe('paylinkSdkUrl', () => {
  it('names where a GetPayIn serves its SDK', () => {
    expect(paylinkSdkUrl('https://pay.getpayin.com')).toBe(SDK_URL);
  });

  /** Either way the page's own check of the address has to match what /init reported. */
  it('drops a closing slash on the host', () => {
    expect(paylinkSdkUrl('https://pay.getpayin.com//')).toBe(SDK_URL);
  });
});

describe('buildFieldsPageHtml', () => {
  it('writes in the SDK the sheet will load, and the channel it answers on', () => {
    const html = buildFieldsPageHtml({ sdkUrl: SDK_URL });

    expect(html).toContain(`var DEFAULT_SDK = ${JSON.stringify(SDK_URL)};`);
    expect(html).toContain(`var CHANNEL = ${JSON.stringify(FIELDS_CHANNEL_NAME)};`);
  });

  /**
   * The wallet button reads its configuration from the page's own link, and anyone can
   * send a payer a link to the page, so only an SDK the page was built for may load.
   */
  it('lists every GetPayIn whose wallet payments the page takes', () => {
    const html = buildFieldsPageHtml({
      sdkUrl: SDK_URL,
      otherSdkUrls: ['https://other.getpayin.com/sdk/paylink-fields-v1.js'],
    });

    expect(html).toContain(
      'var KNOWN_SDKS = ["https://pay.getpayin.com/sdk/paylink-fields-v1.js",' +
        '"https://other.getpayin.com/sdk/paylink-fields-v1.js"];',
    );
  });

  it('compares an SDK address by its origin and path, never its query', () => {
    const html = buildFieldsPageHtml({ sdkUrl: `${SDK_URL}?v=2` });

    expect(html).toContain(`var KNOWN_SDKS = ["${SDK_URL}"];`);
  });

  /** A host written with a trailing slash would otherwise never match the page's own half. */
  it('writes a doubled slash in the path the one way the page writes it', () => {
    const html = buildFieldsPageHtml({
      sdkUrl: 'https://pay.getpayin.com//sdk/paylink-fields-v1.js',
    });

    expect(html).toContain(`var KNOWN_SDKS = ["${SDK_URL}"];`);
  });

  it('writes an address with no web origin in as it stands', () => {
    const html = buildFieldsPageHtml({ sdkUrl: '<YOUR-GETPAYIN-HOST>/sdk/paylink-fields-v1.js' });

    expect(html).toContain('var KNOWN_SDKS = ["<YOUR-GETPAYIN-HOST>/sdk/paylink-fields-v1.js"];');
  });

  it('adds no script of its own beyond the one it is built around', () => {
    const html = buildFieldsPageHtml({ sdkUrl: SDK_URL });

    expect(html.startsWith('<!doctype html>')).toBe(true);
    expect(html).toContain('</html>');
  });
});

describe('a charge the bank has not answered', () => {
  const html = buildFieldsPageHtml({ sdkUrl: SDK_URL });

  /**
   * The card path reads it off the payment message, because the page's message and return
   * link read as a plain decline and the payer would be offered another try.
   */
  it('is forwarded with the payment the card form reports', () => {
    expect(html).toContain('pending: !!result.pending,');
  });

  /** The wallet page has no channel, so it says so on its own address. */
  it('is marked on the wallet page’s own address', () => {
    expect(WALLET_PENDING_FRAGMENT).toBe('paylink-pending');
    expect(html).toContain(`var PENDING = ${JSON.stringify(WALLET_PENDING_FRAGMENT)};`);
    expect(html).toContain('if (result && result.pending) { walletPending(); return; }');
  });

  it('is marked for the 409 that says so as well, and not read as a wallet that is gone', () => {
    expect(html).toContain("if (inWallet && failure.code === 'payment_pending') {");
  });
});

describe('the copy at docs/paylink-fields.html', () => {
  /**
   * The merchant hosts that file. If the builder and the file ever disagree, a merchant
   * serving the committed copy is serving a page this package does not speak to.
   */
  it('is what the builder writes, with the host left to fill in', () => {
    const committed = readFileSync('docs/paylink-fields.html', 'utf8');

    expect(committed).toBe(
      buildFieldsPageHtml({ sdkUrl: '<YOUR-GETPAYIN-HOST>/sdk/paylink-fields-v1.js' }),
    );
  });
});

describe('walletPageUrl', () => {
  /** A browser never sends a fragment to the server, so the token stays out of the log. */
  it('carries the client token in the fragment', () => {
    expect(
      walletPageUrl({
        pageUrl: 'https://shop.example.com/paylink-fields.html',
        clientToken: 'tok en',
        wallets: ['APPLEPAY'],
        sdkUrl: SDK_URL,
      }),
    ).toBe(
      'https://shop.example.com/paylink-fields.html#t=tok%20en&w=APPLEPAY&' +
        's=https%3A%2F%2Fpay.getpayin.com%2Fsdk%2Fpaylink-fields-v1.js',
    );
  });

  it('leaves out what it was not given, and replaces any fragment already there', () => {
    expect(
      walletPageUrl({
        pageUrl: 'https://shop.example.com/paylink-fields.html#old',
        clientToken: 'tok',
        wallets: [],
      }),
    ).toBe('https://shop.example.com/paylink-fields.html#t=tok');
  });
});

describe('an SDK address the page would read differently', () => {
  /**
   * The page builds its half with `URL`, as origin + pathname. An address written any
   * other way would never match its own half, and the payer would get a page that
   * quietly shows no wallet.
   */
  it('drops a default port, as the page does', () => {
    const html = buildFieldsPageHtml({
      sdkUrl: 'https://pay.getpayin.com:443/sdk/paylink-fields-v1.js',
    });

    expect(html).toContain(`var KNOWN_SDKS = ["${SDK_URL}"];`);
  });

  /** The page compares what `URL` calls the origin, which carries nothing in front of it. */
  it('drops anything in front of the host when comparing', () => {
    const html = buildFieldsPageHtml({
      sdkUrl: 'https://user:secret@pay.getpayin.com/sdk/paylink-fields-v1.js',
    });

    expect(html).toContain(`var KNOWN_SDKS = ["${SDK_URL}"];`);
  });

  it('keeps a closing slash the address really has', () => {
    const html = buildFieldsPageHtml({ sdkUrl: 'https://pay.getpayin.com/sdk/' });

    expect(html).toContain('var KNOWN_SDKS = ["https://pay.getpayin.com/sdk/"];');
  });

  it('reads an address with no path at all as the root', () => {
    const html = buildFieldsPageHtml({ sdkUrl: 'https://pay.getpayin.com' });

    expect(html).toContain('var KNOWN_SDKS = ["https://pay.getpayin.com/"];');
  });
});
