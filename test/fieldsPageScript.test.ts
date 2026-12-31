import { runInContext, createContext } from 'node:vm';

import { describe, expect, it } from 'vitest';

import {
  FIELDS_PAGE_VERSION,
  WALLET_PAGE_FRAGMENT_PREFIX,
  buildFieldsPageHtml,
} from '../src/sheet/fieldsPage';

const SDK_URL = 'https://pay.getpayin.com/sdk/paylink-fields-v1.js';
const PAGE_URL = 'https://shop.example.com/paylink-fields.html';

type Handler = (event?: Record<string, unknown>) => void;

/** The handlers the page registered on the SDK's fields, by event name. */
type Handlers = Record<string, Handler[]>;

/** What the page did to its stubbed surroundings. */
interface PageRun {
  /** Every fragment the page wrote on its own address, in order. */
  readonly marks: string[];

  /** Every address the page navigated to. */
  readonly navigations: string[];

  /** Every message the page posted on its channel, parsed. */
  readonly posted: Record<string, unknown>[];

  /** The handlers the page registered on the fields the SDK gave it. */
  readonly handlers: Handlers;

  /** The options the SDK was given. */
  readonly sdkOptions: Record<string, unknown>[];

  /** Calls the host can make on the page. */
  readonly host: {
    start: (config: Record<string, unknown>) => void;
    pay: (options?: Record<string, unknown>) => void;
  };

  /** Lets the promises the page is waiting on settle. */
  readonly settle: () => Promise<void>;

  /** Fires every handler the page registered for `name`. */
  readonly emit: (name: string, event?: Record<string, unknown>) => void;
}

interface PageSetup {
  readonly hash?: string;
  readonly payResult?: Record<string, unknown> | Error;
}

/**
 * Runs the page's own script against a stubbed browser, and hands back what it did.
 *
 * The script is the one `buildFieldsPageHtml` writes, taken as it stands from between its
 * script tags. The SDK is a stub that records what the page asked of it and lets a test
 * fire the events GetPayIn's SDK fires.
 */
function loadPage(setup: PageSetup = {}): PageRun {
  const html = buildFieldsPageHtml({ sdkUrl: SDK_URL });
  const script = html.slice(html.indexOf('<script>') + 8, html.indexOf('</script>'));
  const marks: string[] = [];
  const navigations: string[] = [];
  const posted: Record<string, unknown>[] = [];
  const handlers: Handlers = {};
  const sdkOptions: Record<string, unknown>[] = [];
  let hash = setup.hash ?? '';

  const element = (): Record<string, unknown> => ({
    hidden: false,
    value: '',
    placeholder: '',
    dataset: {},
    addEventListener: () => undefined,
    getBoundingClientRect: () => ({ height: 0 }),
  });

  const sandbox: Record<string, unknown> = {
    URL,
    URLSearchParams,
    PayLinkFields: { postMessage: (raw: string) => posted.push(JSON.parse(raw)) },
    document: {
      getElementById: () => element(),
      querySelectorAll: () => [],
      createElement: () => ({}),
      documentElement: { style: { setProperty: () => undefined } },
      head: {
        appendChild: (tag: { onload?: () => void }) => {
          tag.onload?.();
        },
      },
    },
    PayLink: {
      fields: (options: Record<string, unknown>) => {
        sdkOptions.push(options);

        return {
          on: (name: string, handler: Handler) => {
            (handlers[name] ??= []).push(handler);
          },
          mount: () => Promise.resolve({ amountMinor: 9742, currency: 'USD' }),
          pay: () =>
            setup.payResult instanceof Error
              ? Promise.reject(setup.payResult)
              : Promise.resolve(setup.payResult ?? { success: true }),
          destroy: () => undefined,
        };
      },
    },
  };

  sandbox['window'] = sandbox;
  sandbox['location'] = {
    get hash() {
      return hash === '' ? '' : `#${hash}`;
    },
    set hash(value: string) {
      hash = value;
      marks.push(value);
    },
    get href() {
      return PAGE_URL;
    },
    set href(value: string) {
      navigations.push(value);
    },
  };
  createContext(sandbox);
  runInContext(script, sandbox);

  const host = sandbox['__paylinkHost'] as PageRun['host'];

  return {
    marks,
    navigations,
    posted,
    handlers,
    sdkOptions,
    host,
    settle: () => new Promise<void>((resolve) => setImmediate(resolve)),
    emit: (name, event) => {
      for (const handler of handlers[name] ?? []) {
        handler(event);
      }
    },
  };
}

const WALLET_START = 't=tok&w=APPLEPAY';

/**
 * The wallet page has no channel, so everything it tells the host is written on its own
 * address. These run the page's script, because a substring check cannot tell a mark that
 * is written from one that sits in a branch that never runs.
 */
describe('the wallet page, run', () => {
  async function startedWallet(setup: PageSetup = {}): Promise<PageRun> {
    const page = loadPage({ hash: WALLET_START, ...setup });

    await page.settle();

    return page;
  }

  it('states its version on its own address as soon as it has read its token', async () => {
    const page = loadPage({ hash: WALLET_START });

    expect(page.marks[0]).toBe(`${WALLET_PAGE_FRAGMENT_PREFIX}${FIELDS_PAGE_VERSION}`);
    await page.settle();
  });

  it('states no version when it was started with no token, because it does nothing', () => {
    const page = loadPage({ hash: 'w=APPLEPAY' });

    expect(page.marks).toEqual([]);
  });

  it('states its version before it says it cannot show the wallet', () => {
    const page = loadPage({ hash: 't=tok&w=APPLEPAY&s=https%3A%2F%2Fevil.example%2Fsdk.js' });

    expect(page.marks).toEqual([
      `${WALLET_PAGE_FRAGMENT_PREFIX}${FIELDS_PAGE_VERSION}`,
      'paylink-wallet-unavailable',
    ]);
  });

  it('says a 409 the bank has not answered is held, and not that the wallet is gone', async () => {
    const page = await startedWallet();

    page.emit('error', { code: 'payment_pending', message: 'Held.' });

    expect(page.marks.slice(1)).toEqual(['paylink-pending']);
  });

  it('says card payments paused is paused, and not that the wallet is gone', async () => {
    const page = await startedWallet();

    page.emit('error', { code: 'card_acceptance_paused', message: 'Paused.' });

    expect(page.marks.slice(1)).toEqual(['paylink-paused']);
  });

  it('says card payments paused is paused even once the button is up', async () => {
    const page = await startedWallet();

    page.emit('walletready', { paymentTypes: ['APPLEPAY'] });
    page.emit('error', { code: 'card_acceptance_paused' });

    expect(page.marks.slice(1)).toEqual(['paylink-paused']);
  });

  it('ends an issuer’s check that was up when card payments turned out to be paused', async () => {
    const page = await startedWallet();

    page.emit('authenticating', { stage: 'challenge' });
    page.emit('error', { code: 'card_acceptance_paused' });

    expect(page.marks.slice(1)).toEqual(['paylink-challenge', 'paylink-paused']);
  });

  it('says any other failure before the button is up is a wallet that cannot be shown', async () => {
    const page = await startedWallet();

    page.emit('error', { code: 'expired' });

    expect(page.marks.slice(1)).toEqual(['paylink-wallet-unavailable']);
  });

  it('keeps the button once it is up, whatever one attempt fails with', async () => {
    const page = await startedWallet();

    page.emit('walletready', { paymentTypes: ['APPLEPAY'] });
    page.emit('error', { code: 'expired' });

    expect(page.marks.slice(1)).toEqual([]);
  });

  it('says a held wallet charge is held, rather than going to the return link', async () => {
    const page = await startedWallet();

    page.emit('success', { pending: true, returnUrl: 'myapp://payment-return?success=0' });

    expect(page.marks.slice(1)).toEqual(['paylink-pending']);
    expect(page.navigations).toEqual([]);
  });

  it('goes to the return link when a wallet charge is answered', async () => {
    const page = await startedWallet();

    page.emit('success', { returnUrl: 'myapp://payment-return?success=1&invoice_id=4512' });
    page.emit('declined', { returnUrl: 'myapp://payment-return?success=0&invoice_id=4512' });

    expect(page.navigations).toEqual([
      'myapp://payment-return?success=1&invoice_id=4512',
      'myapp://payment-return?success=0&invoice_id=4512',
    ]);
  });

  it('goes nowhere when a wallet charge is answered with no return link', async () => {
    const page = await startedWallet();

    page.emit('success', {});
    page.emit('declined', undefined);

    expect(page.navigations).toEqual([]);
    expect(page.marks.slice(1)).toEqual([]);
  });

  it('marks the charge as out when the SDK says it is charging', async () => {
    const page = await startedWallet();

    page.emit('charging');

    expect(page.marks.slice(1)).toEqual(['paylink-charging']);
  });
});

/**
 * The card page answers on its channel, and every message that reaches the host is judged
 * by what it says. These run the page's script for the messages the host depends on.
 */
describe('the card page, run', () => {
  async function startedCard(setup: PageSetup = {}): Promise<PageRun> {
    const page = loadPage(setup);

    page.host.start({ clientToken: 'tok', sdkUrl: SDK_URL, pageKey: 'k1' });
    await page.settle();

    return page;
  }

  it('states its version, and its key, on ready', async () => {
    const page = await startedCard();

    expect(page.posted).toContainEqual({
      type: 'ready',
      pageVersion: FIELDS_PAGE_VERSION,
      amountMinor: 9742,
      currency: 'USD',
      pageKey: 'k1',
    });
  });

  it('says on every payment whether the bank answered, false included', async () => {
    const held = await startedCard({ payResult: { success: false, pending: true } });

    held.host.pay({ attempt: 'a1' });
    await held.settle();

    const declined = await startedCard({ payResult: { success: false } });

    declined.host.pay({ attempt: 'a1' });
    await declined.settle();

    expect(held.posted.find((message) => message['type'] === 'payment')).toMatchObject({
      pending: true,
      attempt: 'a1',
    });
    expect(declined.posted.find((message) => message['type'] === 'payment')).toMatchObject({
      pending: false,
    });
  });

  it('answers a charge that threw with the code the charge was sent with', async () => {
    const page = await startedCard({
      payResult: Object.assign(new Error('Held.'), { code: 'payment_pending' }),
    });

    page.host.pay({ attempt: 'a7' });
    await page.settle();

    expect(page.posted.find((message) => message['type'] === 'error')).toMatchObject({
      code: 'payment_pending',
      attempt: 'a7',
    });
    expect(page.marks).toEqual([]);
  });

  it('fails a charge it was asked for before it was started, with that charge’s code', () => {
    const page = loadPage();

    page.host.pay({ attempt: 'a1' });

    expect(page.posted[0]).toMatchObject({ type: 'error', code: 'not_mounted', attempt: 'a1' });
  });

  it('reports an error it was not given a code for as unknown, with no attempt', async () => {
    const page = await startedCard();

    page.emit('error', {});

    expect(page.posted.find((message) => message['type'] === 'error')).toMatchObject({
      code: 'unknown',
    });
    expect(page.posted.find((message) => message['type'] === 'error')).not.toHaveProperty(
      'attempt',
    );
  });
});
