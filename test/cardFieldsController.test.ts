import { describe, expect, it, vi } from 'vitest';

import { emptySnapshot } from '../src/sheet/cardFieldsSnapshot';
import { CardFieldsController } from '../src/sheet/cardFieldsController';
import type { CardFieldsOptions } from '../src/sheet/cardFieldsController';
import { FIELDS_PAGE_VERSION } from '../src/sheet/fieldsPage';
import { FieldsFailure } from '../src/sheet/fieldsSession';
import { CheckoutResultCode, CheckoutStatus } from '../src/types';
import { emptySheetState, verdictForFailure } from '../src/sheet/paymentSheetState';
import type { PayLinkFieldsSession } from '../src/sheet/fieldsSession';

const PAGE_URL = 'https://shop.example.com/paylink-fields.html';

const SESSION: PayLinkFieldsSession = {
  clientToken: 'eyJpdiI6ZXhhbXBsZQ',
  sdkUrl: 'https://pay.getpayin.com/sdk/paylink-fields-v1.js',
  origin: 'https://shop.example.com',
  checkoutUrl: 'https://pay.getpayin.com/checkout/abc',
  invoiceId: 90210,
};

const PAGE_KEY = 'k1';

/**
 * A box over a page that records what it was told, with the codes fixed for the test.
 *
 * Its `post` writes a message as the current page does: `ready` states the page's version
 * and a payment says whether the bank answered. A test that wants a page that does not says
 * so with `undefined`, which JSON leaves out.
 *
 * The post helper writes one message from the page, carrying this page's key unless `null`
 * says otherwise. The fill helper makes the box hold every field the gateway holds, with the
 * payment priced.
 */
function buildBox(overrides: Partial<CardFieldsOptions> = {}) {
  const run = vi.fn((_script: string) => true);
  const onPayment = vi.fn();
  const onFailure = vi.fn();
  const onEvent = vi.fn();
  const onRefused = vi.fn();
  const onChange = vi.fn();
  let attempts = 0;
  const page = { address: PAGE_URL as string | undefined };

  const box = new CardFieldsController(
    {
      session: SESSION,
      pageUrl: PAGE_URL,
      pageKey: PAGE_KEY,
      newAttempt: () => {
        attempts += 1;

        return `a${attempts}`;
      },
      onPayment,
      onFailure,
      onEvent,
      onRefused,
      onChange,
      ...overrides,
    },
    { run, address: () => page.address },
  );

  const post = (message: Record<string, unknown>, key: string | null = PAGE_KEY): void => {
    const written =
      message['type'] === 'ready'
        ? { pageVersion: FIELDS_PAGE_VERSION, ...message }
        : message['type'] === 'payment'
          ? { pending: false, ...message }
          : message;

    box.receive(JSON.stringify(key === null ? written : { ...written, pageKey: key }));
  };

  const fill = (): void => {
    post({ type: 'ready', amountMinor: 9742, currency: 'USD' });

    for (const field of ['number', 'securityCode', 'expiry']) {
      post({ type: 'change', field, valid: true, empty: false });
    }
  };

  return { box, run, page, post, fill, onPayment, onFailure, onEvent, onRefused, onChange };
}

describe('the address of the page', () => {
  it('does not start a page whose address is not on the session origin', () => {
    const { box, run, page, onFailure } = buildBox();

    page.address = 'https://elsewhere.example/fields.html';
    box.pageFinished();

    expect(run).not.toHaveBeenCalled();
    expect(onFailure.mock.calls[0]?.[0]).toMatchObject({
      failure: FieldsFailure.Unknown,
      message: 'The card page could not be loaded.',
    });
  });

  it('does not start a page that has no address', () => {
    const { box, run, page, onFailure } = buildBox();

    page.address = undefined;
    box.pageFinished();

    expect(run).not.toHaveBeenCalled();
    expect(onFailure).toHaveBeenCalledTimes(1);
  });

  it('does not charge once the page is on another address', () => {
    const { box, run, page, fill, onFailure } = buildBox();

    box.pageFinished();
    fill();
    run.mockClear();
    page.address = 'https://elsewhere.example/fields.html';
    box.pay();

    expect(run).not.toHaveBeenCalled();
    expect(onFailure.mock.calls[0]?.[0]).toMatchObject({
      failure: FieldsFailure.Unknown,
      message: 'The card page could not be loaded.',
    });
  });

  it('charges while the page is on the session origin', () => {
    const { box, run, fill } = buildBox();

    box.pageFinished();
    fill();
    run.mockClear();
    box.pay();

    expect(run).toHaveBeenCalledTimes(1);
  });
});

describe('starting the page', () => {
  it('hands the client token over in the command, not in the page’s address', () => {
    const { box, run } = buildBox();

    box.pageFinished();

    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0]?.[0]).toContain('eyJpdiI6ZXhhbXBsZQ');
    expect(run.mock.calls[0]?.[0]).toContain('"pageKey":"k1"');
  });

  /** A page that loads again has no fields until it is started. */
  it('starts the page again every time it finishes loading', () => {
    const { box, run } = buildBox();

    box.pageFinished();
    box.pageFinished();

    expect(run).toHaveBeenCalledTimes(2);
  });

  /** A web view that has gone swallows the script, and the box must not sit waiting. */
  it('fails the box when the port says it reached no page', () => {
    const onFailure = vi.fn();
    const box = new CardFieldsController(
      {
        session: SESSION,
        pageUrl: PAGE_URL,
        pageKey: PAGE_KEY,
        newAttempt: () => 'a1',
        onFailure,
      },
      { run: () => false, address: () => PAGE_URL },
    );

    box.pageFinished();

    expect(onFailure.mock.calls[0]?.[0]).toMatchObject({ failure: FieldsFailure.Unknown });
  });

  it('fails the box when the page cannot be reached at all', () => {
    const run = vi.fn((_script: string): boolean => {
      throw new Error('web view is gone');
    });
    const onFailure = vi.fn();
    const box = new CardFieldsController(
      { session: SESSION, pageUrl: PAGE_URL, pageKey: PAGE_KEY, newAttempt: () => 'a1', onFailure },
      { run, address: () => PAGE_URL },
    );

    box.pageFinished();

    expect(onFailure.mock.calls[0]?.[0]).toMatchObject({ failure: FieldsFailure.Unknown });
  });

  /** An error page, or a proxy page, has no card page script to start. */
  it('fails the box when the address served a page without the card page’s script', () => {
    const { box, onFailure } = buildBox();

    box.receive(JSON.stringify({ paylinkHostStarted: false, pageKey: PAGE_KEY }));

    expect(onFailure.mock.calls[0]?.[0]).toMatchObject({ failure: FieldsFailure.Unknown });
  });

  it('says nothing when the page did have it', () => {
    const { box, onFailure } = buildBox();

    box.receive(JSON.stringify({ paylinkHostStarted: true, pageKey: PAGE_KEY }));

    expect(onFailure).not.toHaveBeenCalled();
  });

  /**
   * The channel is shared with every frame the page holds, so an answer anything else
   * could post is one anything else could use to fail a page that is live and correct.
   */
  it('refuses a start answer that does not carry this page’s key', () => {
    const { box, onFailure, onRefused } = buildBox();

    box.receive(JSON.stringify({ paylinkHostStarted: false }));
    box.receive(JSON.stringify({ paylinkHostStarted: false, pageKey: 'another-key' }));

    expect(onFailure).not.toHaveBeenCalled();
    expect(onRefused).toHaveBeenCalledTimes(2);
  });
});

describe('the page it was given', () => {
  it('may hold the top frame, and nothing else may', () => {
    const { box, onRefused } = buildBox();

    expect(box.mayNavigateTo(`${PAGE_URL}?step=2`, true)).toBe(true);
    expect(box.mayNavigateTo('https://elsewhere.example/page', true)).toBe(false);
    expect(onRefused).not.toHaveBeenCalled();
  });

  /** The gateway renders the card number in its own frame, and the SDK frames 3-D Secure. */
  it('leaves a frame inside the page alone', () => {
    const { box } = buildBox();

    expect(box.mayNavigateTo('https://gateway.example/field', false)).toBe(true);
  });

  it('says so once the box is live, rather than handing the payer over', () => {
    const { box, fill, onRefused, onFailure } = buildBox();

    fill();
    box.mayNavigateTo('https://elsewhere.example/page', true);

    expect(onFailure).not.toHaveBeenCalled();
    expect(onRefused.mock.calls[0]?.[0]).toContain('refused to let the card page go to');
    expect(onRefused.mock.calls[0]?.[0]).not.toContain('/page');
  });

  /**
   * The reference never loads such a page. Here the page belongs to the component, so
   * the box refuses to drive it: the client token is never put into it, and no charge is
   * ever sent to it.
   */
  it('never starts or charges a page on the wrong origin', async () => {
    const run = vi.fn((_script: string) => true);
    const box = new CardFieldsController(
      {
        session: SESSION,
        pageUrl: 'https://elsewhere.example/fields.html',
        pageKey: PAGE_KEY,
        newAttempt: () => 'a1',
      },
      { run, address: () => PAGE_URL },
    );

    await Promise.resolve();
    box.pageFinished();
    box.pay();

    expect(run).not.toHaveBeenCalled();
  });

  it('hands the payer over when a page on the wrong origin was given to start with', async () => {
    const { onFailure } = buildBox({ pageUrl: 'https://elsewhere.example/fields.html' });

    await Promise.resolve();

    expect(onFailure.mock.calls[0]?.[0]).toMatchObject({
      failure: FieldsFailure.OriginNotAllowed,
    });
    expect(onFailure).toHaveBeenCalledTimes(1);
  });
});

describe('a message the box did not ask for', () => {
  it('is refused when it is not one the page sends', () => {
    const { box, onRefused } = buildBox();

    box.receive('not json');

    expect(onRefused.mock.calls[0]?.[0]).toContain('not one the card page sends');
  });

  /** The channel carries every frame's messages, and no platform names the sender. */
  it('is refused when it does not carry this page’s key', () => {
    const { fill, post, onEvent } = buildBox();

    fill();
    onEvent.mockClear();
    post({ type: 'ready', amountMinor: 1, currency: 'USD' }, 'another-key');

    expect(onEvent).not.toHaveBeenCalled();
  });

  /**
   * Such a page posts no key, so it would charge the card and then post an answer the box
   * has to refuse. Its first message comes before the payer can pay.
   */
  it('hands the payer over when the page is older than this package', () => {
    const { post, onFailure } = buildBox();

    post({ type: 'ready', amountMinor: 1, currency: 'USD' }, null);
    post({ type: 'ready', amountMinor: 1, currency: 'USD' }, null);

    expect(onFailure).toHaveBeenCalledTimes(1);
    expect(onFailure.mock.calls[0]?.[0]).toMatchObject({ failure: FieldsFailure.PageOutdated });
  });

  it('only refuses a keyless message once the box is live', () => {
    const { fill, post, onFailure, onRefused } = buildBox();

    fill();
    post({ type: 'payment', success: true }, null);

    expect(onFailure).not.toHaveBeenCalled();
    expect(onRefused.mock.calls[onRefused.mock.calls.length - 1]?.[0]).toContain(
      "does not carry this page's key",
    );
  });
});

describe('charging the card', () => {
  it('does nothing until every field holds something chargeable', () => {
    const { box, run } = buildBox();

    box.pay();

    expect(run).not.toHaveBeenCalled();
  });

  it('sends the charge with the code its answer has to carry back', () => {
    const { box, fill, run } = buildBox();

    fill();
    box.pay({ name: 'Ada Lovelace', address: '1 Main St' });

    expect(run.mock.calls[0]?.[0]).toContain('"attempt":"a1"');
    expect(run.mock.calls[0]?.[0]).toContain('"firstName":"Ada"');
    expect(box.isCharging).toBe(true);
  });

  /** GetPayIn refuses the second one anyway, and a double tap is not a failed payment. */
  it('ignores a second tap while the first charge runs', () => {
    const { box, fill, run } = buildBox();

    fill();
    box.pay();
    box.pay();

    expect(run).toHaveBeenCalledTimes(1);
  });

  it('refuses to pay without the agreement when the card is being kept', () => {
    const { box, fill, run, post } = buildBox({ keepsTheCard: true });

    fill();
    box.pay();

    expect(run).not.toHaveBeenCalled();

    post({ type: 'change', field: 'consent', valid: true, empty: false });
    box.pay();

    expect(run).toHaveBeenCalledTimes(1);
  });

  it('reports the answer to the charge it sent', () => {
    const { box, fill, post, onPayment } = buildBox();

    fill();
    box.pay();
    post({ type: 'payment', success: true, invoiceId: 4512, paidStatus: 'PAID', attempt: 'a1' });

    expect(onPayment).toHaveBeenCalledTimes(1);
    expect(box.isCharging).toBe(false);
  });

  /** A frame on the shared channel must not answer for the charge the host sent. */
  it('refuses an answer carrying another charge’s code, or none', () => {
    const { box, fill, post, onPayment, onRefused } = buildBox();

    fill();
    box.pay();
    post({ type: 'payment', success: true, attempt: 'other' });
    post({ type: 'payment', success: true });

    expect(onPayment).not.toHaveBeenCalled();
    expect(onRefused.mock.calls[onRefused.mock.calls.length - 1]?.[0]).toContain(
      'answers no charge',
    );
  });

  it('refuses a payment when no charge is running at all', () => {
    const { fill, post, onPayment } = buildBox();

    fill();
    post({ type: 'payment', success: true, attempt: 'a1' });

    expect(onPayment).not.toHaveBeenCalled();
  });

  /** A failure ends the charge and frees the sheet; another frame's must not. */
  it('takes a failure during a charge only when it is that charge’s', () => {
    const { box, fill, post, onFailure } = buildBox();

    fill();
    box.pay();
    post({ type: 'error', code: 'card_invalid', attempt: 'other' });

    expect(onFailure).not.toHaveBeenCalled();

    post({ type: 'error', code: 'card_invalid', attempt: 'a1' });

    expect(onFailure).toHaveBeenCalledTimes(1);
  });

  it('takes a failure with no charge running as it comes', () => {
    const { fill, post, onFailure } = buildBox();

    fill();
    post({ type: 'error', code: 'card_invalid' });

    expect(onFailure).toHaveBeenCalledTimes(1);
  });
});

describe('a page that goes away', () => {
  /** The box would sit empty with nothing to say why. */
  it('fails the box when the page did not load', () => {
    const { box, onFailure } = buildBox();

    box.pageNotLoaded('The card page could not be loaded.');

    expect(onFailure).toHaveBeenCalledTimes(1);
  });

  it('holds a running charge for its answer whatever the page does', () => {
    const { box, fill, onFailure } = buildBox();

    fill();
    box.pay();
    box.pageNotLoaded('The card page could not be loaded.');

    expect(onFailure).not.toHaveBeenCalled();
  });

  /** The page that sent the charge is gone; the one replacing it knows nothing of it. */
  it('fails a charge whose page loaded again under it', () => {
    const { box, fill, onFailure } = buildBox();

    fill();
    box.pay();
    box.pageLoading();

    expect(onFailure.mock.calls[0]?.[0]).toMatchObject({ attempt: 'a1' });
  });

  it('takes a live box back to not ready when its page loads again', () => {
    const { box, fill, onChange } = buildBox();

    fill();
    onChange.mockClear();
    box.pageLoading();

    expect(box.isReady).toBe(false);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('says nothing for a page that loads again before it was ever ready', () => {
    const { box, onChange, onFailure } = buildBox();

    box.pageLoading();

    expect(onChange).not.toHaveBeenCalled();
    expect(onFailure).not.toHaveBeenCalled();
  });
});

describe('a box that is gone', () => {
  it('tells the page to let its fields go', () => {
    const { box, run } = buildBox();

    box.dispose();

    expect(run.mock.calls[run.mock.calls.length - 1]?.[0]).toContain('destroy()');
  });

  it('hears nothing after that, and says nothing', () => {
    const { box, fill, post, onEvent, onFailure } = buildBox();

    fill();
    box.dispose();
    onEvent.mockClear();
    post({ type: 'payment', success: true });
    box.pageNotLoaded('gone');
    box.pageFinished();
    box.pageLoading();

    expect(onEvent).not.toHaveBeenCalled();
    expect(onFailure).not.toHaveBeenCalled();
  });

  it('does not mind a page that is already gone', () => {
    const run = vi.fn((_script: string): boolean => {
      throw new Error('web view is gone');
    });
    const box = new CardFieldsController(
      { session: SESSION, pageUrl: PAGE_URL, pageKey: PAGE_KEY, newAttempt: () => 'a1' },
      { run, address: () => PAGE_URL },
    );

    expect(() => {
      box.dispose();
      box.dispose();
    }).not.toThrow();
  });
});

describe('what the box is holding', () => {
  it('hands the whole of it over in one piece', () => {
    const { box, fill } = buildBox();

    fill();

    expect(box.snapshot).toMatchObject({ ready: true, amountMinor: 9742, currency: 'USD' });
    expect(box.isComplete).toBe(true);
    expect(box.isAuthenticating).toBe(false);
    expect(box.chargeStarted).toBe(false);
  });

  /** A page can be sent elsewhere more than once; the payer is handed over once. */
  it('hands the payer over once, however often the page is sent elsewhere', async () => {
    const { box, onFailure } = buildBox({ pageUrl: 'https://elsewhere.example/fields.html' });

    await Promise.resolve();
    box.mayNavigateTo('https://elsewhere.example/again', true);

    expect(onFailure).toHaveBeenCalledTimes(1);
  });

  it('says nothing for an event that says nothing about the box', () => {
    const { fill, post, onChange } = buildBox();

    fill();
    onChange.mockClear();
    post({ type: 'walletready', paymentTypes: ['APPLEPAY'] });

    expect(onChange).not.toHaveBeenCalled();
  });

  /**
   * A sheet told about a failure can close itself on the spot, and the box it closed must
   * not then be reported to.
   */
  it('says nothing more to a sheet that closed it while being told', () => {
    const run = vi.fn((_script: string) => true);
    const onFailure = vi.fn();
    const box: CardFieldsController = new CardFieldsController(
      {
        session: SESSION,
        pageUrl: PAGE_URL,
        pageKey: PAGE_KEY,
        newAttempt: () => 'a1',
        onEvent: () => box.dispose(),
        onFailure,
      },
      { run, address: () => PAGE_URL },
    );

    box.pageNotLoaded('The card page could not be loaded.');

    expect(onFailure).not.toHaveBeenCalled();
  });
});

/**
 * A page from before this package states no version on `ready`, and one that predates the
 * `pending` flag reads a payment the bank has not answered as a decline. Both are refused
 * with `page_outdated`, the first before the payer can pay at all.
 */
describe('a page that does not speak this package’s protocol', () => {
  it('is refused when it states no version on ready, and the box never goes live', () => {
    const { post, onFailure, box } = buildBox();

    post({ type: 'ready', amountMinor: 9742, currency: 'USD', pageVersion: undefined });

    expect(onFailure).toHaveBeenCalledTimes(1);
    expect(onFailure.mock.calls[0]?.[0]).toMatchObject({ failure: FieldsFailure.PageOutdated });
    expect(box.isReady).toBe(false);
  });

  it('is refused when it states an older version', () => {
    const { post, onFailure, box } = buildBox();

    post({
      type: 'ready',
      amountMinor: 9742,
      currency: 'USD',
      pageVersion: FIELDS_PAGE_VERSION - 1,
    });

    expect(onFailure.mock.calls[0]?.[0]).toMatchObject({ failure: FieldsFailure.PageOutdated });
    expect(box.isReady).toBe(false);
  });

  it('is taken when it states a newer version', () => {
    const { post, onFailure, box } = buildBox();

    post({
      type: 'ready',
      amountMinor: 9742,
      currency: 'USD',
      pageVersion: FIELDS_PAGE_VERSION + 1,
    });

    expect(onFailure).not.toHaveBeenCalled();
    expect(box.isReady).toBe(true);
  });

  it('fails an answer that does not say whether the bank answered, as a charge that went out', () => {
    const { box, fill, post, onFailure, onPayment } = buildBox();

    fill();
    box.pay();
    post({ type: 'payment', success: false, attempt: 'a1', pending: undefined });

    expect(onPayment).not.toHaveBeenCalled();
    expect(onFailure.mock.calls[0]?.[0]).toMatchObject({ failure: FieldsFailure.PageOutdated });
    expect(box.chargeStarted).toBe(true);
  });

  /**
   * The sheet reads the box's state from its last render, and the box fails in the same
   * tick it marks the charge, so the verdict has to come from the failure itself.
   */
  it('settles the sheet as unconfirmed even when it still holds the state from before the charge', () => {
    let drawn = emptySnapshot();
    let latest = drawn;
    let verdict: ReturnType<typeof verdictForFailure> | undefined;
    const { box, fill, post } = buildBox({
      onChange: (next) => {
        latest = next;
      },
      onFailure: (failure) => {
        verdict = verdictForFailure(emptySheetState(drawn), failure);
      },
    });

    fill();
    drawn = latest;
    box.pay();
    drawn = latest;
    const drawnAtPay = drawn;
    post({ type: 'payment', success: false, attempt: 'a1', pending: undefined });

    expect(drawnAtPay.chargeStarted).toBe(false);
    expect(latest.chargeStarted).toBe(true);
    expect(verdict).toMatchObject({
      act: 'settle',
      result: { status: CheckoutStatus.NotPaid, code: CheckoutResultCode.OutcomeUnknown },
    });
  });

  it('passes an answer that says the bank did not hold it, so false is not absent', () => {
    const { box, fill, post, onPayment } = buildBox();

    fill();
    box.pay();
    post({ type: 'payment', success: false, attempt: 'a1', pending: false });

    expect(onPayment).toHaveBeenCalledTimes(1);
  });
});
