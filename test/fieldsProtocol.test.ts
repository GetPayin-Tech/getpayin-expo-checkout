import { describe, expect, it } from 'vitest';

import { CheckoutResultCode, CheckoutStatus } from '../src/types';
import {
  describeFieldsEvent,
  destroyCommand,
  fieldsPageKeyOf,
  parseFieldsEvent,
  payCommand,
  resultFromPayment,
  startFieldsCommand,
} from '../src/sheet/fieldsProtocol';
import type { FieldsPayment } from '../src/sheet/fieldsProtocol';
import { FieldsFailure } from '../src/sheet/fieldsSession';
import { applyFieldsEvent, emptySnapshot } from '../src/sheet/cardFieldsSnapshot';

const RETURN_URL = 'myapp://payment-return';

describe('parseFieldsEvent', () => {
  /** The page posts over a channel it could be navigated away from; nothing may throw. */
  it('is nothing for a message nobody can read', () => {
    expect(parseFieldsEvent('not json')).toBeUndefined();
    expect(parseFieldsEvent('[1,2]')).toBeUndefined();
    expect(parseFieldsEvent('"text"')).toBeUndefined();
    expect(parseFieldsEvent('{"type":"something-else"}')).toBeUndefined();
  });

  it('reads what the gateway will actually charge', () => {
    expect(parseFieldsEvent('{"type":"ready","amountMinor":9742,"currency":"USD"}')).toEqual({
      type: 'ready',
      amountMinor: 9742,
      currency: 'USD',
    });
  });

  it('reads a field change, defaulting the flags the way the page means them', () => {
    expect(
      parseFieldsEvent('{"type":"change","field":"number","valid":true,"empty":false}'),
    ).toEqual({ type: 'change', field: 'number', valid: true, empty: false, couldBeValid: true });
    expect(parseFieldsEvent('{"type":"change","field":"number"}')).toEqual({
      type: 'change',
      field: 'number',
      valid: false,
      empty: true,
      couldBeValid: true,
    });
  });

  it('carries the name the payer typed and nothing else they typed', () => {
    const event = parseFieldsEvent(
      '{"type":"change","field":"name","valid":true,"empty":false,"value":" Ada Lovelace "}',
    );

    expect(event).toMatchObject({ field: 'name', value: 'Ada Lovelace' });
  });

  it('tells the issuer being asked from the payer being asked', () => {
    expect(parseFieldsEvent('{"type":"authenticating"}')).toEqual({
      type: 'authenticating',
      stage: 'setup',
    });
    expect(parseFieldsEvent('{"type":"authenticating","stage":"challenge"}')).toMatchObject({
      stage: 'challenge',
    });
  });

  it('reads a charge and its answer', () => {
    expect(parseFieldsEvent('{"type":"charging"}')).toEqual({ type: 'charging' });
    expect(
      parseFieldsEvent(
        '{"type":"payment","success":true,"invoiceId":4512,"paidStatus":"PAID","attempt":"a1"}',
      ),
    ).toEqual({
      type: 'payment',
      success: true,
      invoiceId: 4512,
      paidStatus: 'PAID',
      attempt: 'a1',
    });
  });

  it('reads a failure, and anything it does not know as unknown', () => {
    expect(parseFieldsEvent('{"type":"error","code":"card_invalid","message":"Bad card"}')).toEqual(
      { type: 'error', failure: FieldsFailure.CardInvalid, message: 'Bad card' },
    );
    expect(parseFieldsEvent('{"type":"error"}')).toEqual({
      type: 'error',
      failure: FieldsFailure.Unknown,
    });
  });

  it('reads the consent row’s height and the wallet’s news', () => {
    expect(parseFieldsEvent('{"type":"consentheight","pixels":96}')).toEqual({
      type: 'consentheight',
      pixels: 96,
    });
    expect(parseFieldsEvent('{"type":"consentheight"}')).toMatchObject({ pixels: 0 });
    expect(parseFieldsEvent('{"type":"walletready","paymentTypes":["APPLEPAY",7]}')).toEqual({
      type: 'walletready',
      paymentTypes: ['APPLEPAY'],
    });
    expect(parseFieldsEvent('{"type":"walletready"}')).toEqual({
      type: 'walletready',
      paymentTypes: [],
    });
    expect(parseFieldsEvent('{"type":"walleterror","message":"no wallet"}')).toEqual({
      type: 'walleterror',
      message: 'no wallet',
    });
    expect(parseFieldsEvent('{"type":"walleterror"}')).toEqual({ type: 'walleterror' });
  });
});

describe('fieldsPageKeyOf', () => {
  /** The channel carries messages from every frame; only the page itself was handed the key. */
  it('reads the key the page puts on its messages', () => {
    expect(fieldsPageKeyOf('{"type":"ready","pageKey":"k1"}')).toBe('k1');
  });

  it('is nothing for a message with no key, or none anyone can read', () => {
    expect(fieldsPageKeyOf('{"type":"ready"}')).toBeUndefined();
    expect(fieldsPageKeyOf('not json')).toBeUndefined();
  });
});

describe('resultFromPayment', () => {
  const approved: FieldsPayment = {
    type: 'payment',
    success: true,
    invoiceId: 4512,
    paidStatus: 'PAID',
  };

  it('settles an approved charge as paid', () => {
    expect(resultFromPayment(approved)).toMatchObject({
      status: CheckoutStatus.Paid,
      invoiceId: '4512',
    });
  });

  /** Only PAID is paid, whatever the charge claimed. */
  it('refuses a paid claim whose invoice is not paid in full', () => {
    expect(resultFromPayment({ ...approved, paidStatus: 'AUTHORIZED' })).toMatchObject({
      status: CheckoutStatus.NotPaid,
      code: CheckoutResultCode.UnexpectedInvoiceStatus,
    });
  });

  it('refuses a paid claim for another invoice', () => {
    expect(resultFromPayment(approved, 9999)).toMatchObject({
      code: CheckoutResultCode.WrongInvoice,
    });
  });

  it('reports a decline as the page worded it', () => {
    expect(
      resultFromPayment({ type: 'payment', success: false, message: 'Card declined' }),
    ).toMatchObject({ status: CheckoutStatus.NotPaid, message: 'Card declined' });
  });

  /** The link is the artefact a server checks the signature of, so it wins. */
  it('prefers a return link the page handed back', () => {
    const result = resultFromPayment({
      ...approved,
      returnUrl: `${RETURN_URL}?success=0&invoice_id=4512&message=Declined+by+issuer`,
    });

    expect(result).toMatchObject({
      status: CheckoutStatus.NotPaid,
      message: 'Declined by issuer',
    });
  });

  /** The link goes through the same rules the JSON does, or a link could settle anything. */
  it('refuses a link naming an invoice other than the one opened', () => {
    const result = resultFromPayment(
      { ...approved, returnUrl: `${RETURN_URL}?success=1&invoice_id=4512&invoice_status=PAID` },
      9999,
    );

    expect(result).toMatchObject({
      status: CheckoutStatus.NotPaid,
      code: CheckoutResultCode.WrongInvoice,
    });
  });

  it('refuses a link whose invoice is not paid in full', () => {
    const result = resultFromPayment({
      ...approved,
      returnUrl: `${RETURN_URL}?success=1&invoice_id=4512&invoice_status=AUTHORIZED`,
    });

    expect(result.code).toBe(CheckoutResultCode.UnexpectedInvoiceStatus);
  });

  it('falls back to the message when the link cannot be read', () => {
    const result = resultFromPayment({ ...approved, returnUrl: `${RETURN_URL}?success=yes` });

    expect(result.status).toBe(CheckoutStatus.Paid);
  });
});

describe('describeFieldsEvent', () => {
  /** It says what happened, never what was typed. */
  it('never repeats a value the payer entered', () => {
    const line = describeFieldsEvent({
      type: 'change',
      field: 'name',
      valid: true,
      empty: false,
      couldBeValid: true,
      value: 'Ada Lovelace',
    });

    expect(line).toBe('change name valid');
    expect(line).not.toContain('Ada');
  });

  it('describes every event the page can send', () => {
    expect(describeFieldsEvent({ type: 'ready', amountMinor: 100, currency: 'EGP' })).toBe(
      'ready 100 EGP',
    );
    expect(
      describeFieldsEvent({
        type: 'change',
        field: 'number',
        valid: false,
        empty: true,
        couldBeValid: true,
      }),
    ).toBe('change number empty');
    expect(
      describeFieldsEvent({
        type: 'change',
        field: 'number',
        valid: false,
        empty: false,
        couldBeValid: true,
      }),
    ).toBe('change number incomplete');
    expect(describeFieldsEvent({ type: 'authenticating', stage: 'challenge' })).toBe(
      'authenticating challenge',
    );
    expect(describeFieldsEvent({ type: 'charging' })).toBe('charging');
    expect(
      describeFieldsEvent({
        type: 'payment',
        success: true,
        invoiceId: 4512,
        paidStatus: 'PAID',
        reasonCode: '100',
        message: 'Captured',
      }),
    ).toBe('payment approved 100 invoice 4512 PAID: Captured');
    expect(describeFieldsEvent({ type: 'payment', success: false })).toBe('payment declined');
    expect(
      describeFieldsEvent({ type: 'error', failure: FieldsFailure.CardInvalid, message: 'Bad' }),
    ).toBe('error card_invalid: Bad');
    expect(describeFieldsEvent({ type: 'consentheight', pixels: 96 })).toBe('consent height 96');
    expect(describeFieldsEvent({ type: 'walletready', paymentTypes: ['APPLEPAY'] })).toBe(
      'wallet ready APPLEPAY',
    );
    expect(describeFieldsEvent({ type: 'walleterror' })).toBe('wallet error');
    expect(describeFieldsEvent({ type: 'walleterror', message: 'no' })).toBe('wallet error: no');
  });
});

describe('the commands the host sends the page', () => {
  /** A token that names a payment has no business in a URL, a history or a Referer. */
  it('hands the client token over in the command, not in the page’s address', () => {
    const command = startFieldsCommand({
      clientToken: 'eyJpdiI6ZXhhbXBsZQ',
      style: { rowHeight: 56 },
      pageKey: 'k1',
      sdkUrl: 'https://pay.example.com/sdk/paylink-fields-v1.js',
      wallets: ['APPLEPAY'],
      collectConsent: true,
    });

    expect(command).toContain('eyJpdiI6ZXhhbXBsZQ');
    expect(command).toContain('"pageKey":"k1"');
    expect(command).toContain('"collectConsent":true');
    expect(command).toContain('"wallets":["APPLEPAY"]');
    expect(command.startsWith('!!(window.__paylinkHost')).toBe(true);
  });

  it('defaults every label and every flag', () => {
    const command = startFieldsCommand({ clientToken: 'tok', style: {} });

    expect(command).toContain('"nameLabel":"Name on card"');
    expect(command).toContain('"cardNumberLabel":"Card number"');
    expect(command).toContain('"expiryLabel":"MM / YY"');
    expect(command).toContain('"securityCodeLabel":"CVC"');
    expect(command).toContain('"collectName":false');
    expect(command).not.toContain('pageKey');
    expect(command).not.toContain('sdkUrl');
  });

  it('takes the fields down by name', () => {
    expect(destroyCommand()).toBe('window.__paylinkHost && window.__paylinkHost.destroy();');
  });

  it('charges with nothing to say when there is nothing to say', () => {
    expect(payCommand()).toBe('window.__paylinkHost && window.__paylinkHost.pay(null);');
  });

  /** An address the charge would ignore is left out, so the page is told one thing. */
  it('leaves out an address with nothing in it', () => {
    expect(payCommand({ billing: {} })).toContain('pay(null)');
  });

  it('carries the address, the save and the attempt code', () => {
    const command = payCommand({
      billing: { name: 'Ada Lovelace', address: '1 Main St' },
      keepTheCard: true,
      attempt: 'a1',
    });

    expect(command).toContain('"firstName":"Ada"');
    expect(command).toContain('"lastName":"Lovelace"');
    expect(command).toContain('"address":"1 Main St"');
    expect(command).toContain('"tokenize":true');
    expect(command).toContain('"attempt":"a1"');
  });

  /**
   * The rule lives here rather than at the call site: the gateway drops a block without
   * both names, so a half-named address would be sent and then silently ignored, and the
   * charge sent without the address while the sheet believed otherwise.
   */
  it('refuses to send an address the gateway would drop', () => {
    expect(payCommand({ billing: { name: 'Ada', city: 'Cairo', address: '1 Main St' } })).toBe(
      'window.__paylinkHost && window.__paylinkHost.pay(null);',
    );
  });
});

describe('a message carrying only what it must', () => {
  it('reads a payment with nothing optional on it', () => {
    expect(parseFieldsEvent('{"type":"payment","success":false}')).toEqual({
      type: 'payment',
      success: false,
    });
  });

  it('reads a failure that names the charge it came during', () => {
    expect(parseFieldsEvent('{"type":"error","code":"in_progress","attempt":"a1"}')).toEqual({
      type: 'error',
      failure: FieldsFailure.InProgress,
      attempt: 'a1',
    });
  });

  it('describes a failure that had nothing to say', () => {
    expect(describeFieldsEvent({ type: 'error', failure: FieldsFailure.Unknown })).toBe(
      'error unknown',
    );
  });
});

describe('an amount the page could not mean', () => {
  it.each([
    ['too large to hold', '{"type":"ready","amountMinor":1e21,"currency":"USD"}'],
    ['written as text', '{"type":"ready","amountMinor":"9742","currency":"USD"}'],
    ['not a whole number', '{"type":"ready","amountMinor":12.5,"currency":"USD"}'],
    ['missing', '{"type":"ready","currency":"USD"}'],
  ])('is read as no amount when it is %s', (_name, raw) => {
    const event = parseFieldsEvent(raw);

    expect(event).toMatchObject({ type: 'ready' });
    expect(event).not.toHaveProperty('amountMinor');
  });

  it('clears an amount an earlier ready message set', () => {
    const first = applyFieldsEvent(emptySnapshot(), {
      type: 'ready',
      amountMinor: 100,
      currency: 'EGP',
    });
    const second = applyFieldsEvent(first, { type: 'ready', currency: 'EGP' });

    expect(second.amountMinor).toBeUndefined();
  });

  it('describes a ready message with no amount', () => {
    expect(describeFieldsEvent({ type: 'ready', currency: 'EGP' })).toBe('ready no amount EGP');
  });
});

describe('a charge the gateway refused', () => {
  /**
   * The answer came back over the channel the sheet sent the charge on, carrying that
   * charge's code, so a decline on it is this payer's card being refused. Reading it as
   * another invoice's would close the sheet on a payer who only needs another card.
   */
  it('stays a decline the payer can try again after, whatever invoice it names', () => {
    const declined = resultFromPayment(
      { type: 'payment', success: false, message: 'Card declined' },
      4512,
    );

    expect(declined).toMatchObject({
      status: CheckoutStatus.NotPaid,
      message: 'Card declined',
    });
    expect(declined.code).toBeUndefined();

    const forAnother = resultFromPayment(
      { type: 'payment', success: false, invoiceId: 9999, message: 'Card declined' },
      4512,
    );

    expect(forAnother.code).toBeUndefined();
  });

  /** A claim of payment is held to the invoice it was made for, however it arrived. */
  it('is not the same as a payment claimed for another invoice', () => {
    expect(resultFromPayment({ type: 'payment', success: true, invoiceId: 9999 }, 4512).code).toBe(
      CheckoutResultCode.WrongInvoice,
    );
  });
});

/**
 * A page states its version on `ready` and whether the bank answered on every payment.
 * Reading what a page left out as `0` or `false` would pass an old page off as a current
 * one, so absent and false are different messages.
 */
describe('a field the page may or may not state', () => {
  it('keeps the version a ready message states', () => {
    expect(
      parseFieldsEvent('{"type":"ready","pageVersion":2,"amountMinor":5,"currency":"USD"}'),
    ).toEqual({ type: 'ready', pageVersion: 2, amountMinor: 5, currency: 'USD' });
  });

  it('leaves the version out of a ready message that states none', () => {
    expect(
      parseFieldsEvent('{"type":"ready","amountMinor":5,"currency":"USD"}'),
    ).not.toHaveProperty('pageVersion');
    expect(
      parseFieldsEvent('{"type":"ready","pageVersion":"2","amountMinor":5,"currency":"USD"}'),
    ).not.toHaveProperty('pageVersion');
  });

  it('keeps an explicit false for pending, and leaves it out when it is not stated', () => {
    expect(parseFieldsEvent('{"type":"payment","success":false,"pending":false}')).toHaveProperty(
      'pending',
      false,
    );
    expect(parseFieldsEvent('{"type":"payment","success":false}')).not.toHaveProperty('pending');
  });
});
