import { describe, expect, it } from 'vitest';

import {
  FieldsFailure,
  fieldsFailureFromCode,
  fieldsSessionFromInit,
  hasSessionExpired,
  isFatalFieldsFailure,
  sendsPayerToHostedCheckout,
  sessionServesFrom,
  wasOpenedToKeepTheCard,
} from '../src/sheet/fieldsSession';
import type { PayLinkFieldsSession } from '../src/sheet/fieldsSession';

const ORIGIN = 'https://shop.example.com';

function initResponse(
  overrides: { origin?: string; tokenizationId?: string; expiresAt?: string } = {},
): Record<string, unknown> {
  return {
    success: true,
    data: {
      checkout_url: 'https://pay.getpayin.com/checkout/abc',
      invoice_id: 90210,
      ...(overrides.tokenizationId === undefined
        ? {}
        : { tokenization_id: overrides.tokenizationId }),
      fields: {
        client_token: 'eyJpdiI6ZXhhbXBsZQ',
        sdk_url: 'https://pay.example.com/sdk/paylink-fields-v1.js',
        origin: overrides.origin ?? ORIGIN,
        ...(overrides.expiresAt === undefined ? {} : { expires_at: overrides.expiresAt }),
      },
    },
  };
}

function session(overrides: Parameters<typeof initResponse>[0] = {}): PayLinkFieldsSession {
  return fieldsSessionFromInit(initResponse(overrides)) as PayLinkFieldsSession;
}

describe('fieldsSessionFromInit', () => {
  it('reads what /init answered for a fields payment', () => {
    const read = session();

    expect(read.clientToken).toBe('eyJpdiI6ZXhhbXBsZQ');
    expect(read.sdkUrl).toBe('https://pay.example.com/sdk/paylink-fields-v1.js');
    expect(read.origin).toBe(ORIGIN);
    expect(read.checkoutUrl).toBe('https://pay.getpayin.com/checkout/abc');
    expect(read.invoiceId).toBe(90210);
  });

  /** A server that forwards "the payment" sends one or the other, and neither is wrong. */
  it('takes the data block on its own as readily as the whole envelope', () => {
    const data = initResponse()['data'] as Record<string, unknown>;

    expect(fieldsSessionFromInit(data)?.clientToken).toBeDefined();
  });

  it('is nothing when the payment carries no fields block', () => {
    expect(
      fieldsSessionFromInit({ data: { checkout_url: 'https://pay.getpayin.com/checkout/abc' } }),
    ).toBeUndefined();
  });

  it('is nothing when the fields block is missing a part of the session', () => {
    const response = initResponse();
    const data = response['data'] as Record<string, unknown>;
    const fields = data['fields'] as Record<string, unknown>;

    delete fields['client_token'];

    expect(fieldsSessionFromInit(response)).toBeUndefined();
  });

  it('is nothing when there is no checkout to fall back to', () => {
    const response = initResponse();
    const data = response['data'] as Record<string, unknown>;

    delete data['checkout_url'];

    expect(fieldsSessionFromInit(response)).toBeUndefined();
  });

  it('reads the card save a payment was opened with', () => {
    const read = session({ tokenizationId: '6c7291e89b594' });

    expect(read.tokenizationId).toBe('6c7291e89b594');
    expect(wasOpenedToKeepTheCard(read)).toBe(true);
    expect(wasOpenedToKeepTheCard(session())).toBe(false);
  });

  it('ignores an expiry nothing can read', () => {
    expect(session({ expiresAt: 'whenever' }).expiresAt).toBeUndefined();
  });
});

describe('hasSessionExpired', () => {
  it('is true once the client token’s hour is up', () => {
    expect(hasSessionExpired(session({ expiresAt: '2020-01-01T00:00:00.000Z' }))).toBe(true);
  });

  it('is false while it still has time, and when nothing said', () => {
    expect(hasSessionExpired(session({ expiresAt: '2099-01-01T00:00:00.000Z' }))).toBe(false);
    expect(hasSessionExpired(session())).toBe(false);
  });
});

describe('sessionServesFrom', () => {
  /**
   * The origin is baked into the capture context the gateway issues and checked on every
   * call, so a page served from anywhere else renders no fields at all.
   */
  it('accepts a page served from the registered origin, whatever the path', () => {
    expect(sessionServesFrom(session(), `${ORIGIN}/checkout/paylink-fields.html`)).toBe(true);
  });

  it('refuses another host, another scheme, and a page with no scheme', () => {
    expect(sessionServesFrom(session(), 'https://other.example.com/fields.html')).toBe(false);
    expect(sessionServesFrom(session(), 'http://shop.example.com/fields.html')).toBe(false);
    expect(sessionServesFrom(session(), 'not a url')).toBe(false);
  });

  it('refuses everything when the registered origin cannot be read', () => {
    expect(sessionServesFrom(session({ origin: 'nonsense' }), `${ORIGIN}/fields.html`)).toBe(false);
  });
});

describe('fieldsFailureFromCode', () => {
  it('reads GetPayIn’s codes however they are written', () => {
    expect(fieldsFailureFromCode(' Origin_Not_Allowed ')).toBe(FieldsFailure.OriginNotAllowed);
    expect(fieldsFailureFromCode('card_invalid')).toBe(FieldsFailure.CardInvalid);
  });

  /** A code this package has not heard of is one whose consequences it cannot reason about. */
  it('treats a code it does not know as unknown, and unknown as fatal', () => {
    expect(fieldsFailureFromCode('something_new')).toBe(FieldsFailure.Unknown);
    expect(fieldsFailureFromCode(undefined)).toBe(FieldsFailure.Unknown);
    expect(isFatalFieldsFailure(FieldsFailure.Unknown)).toBe(true);
  });

  it('knows which failures leave the fields usable', () => {
    expect(isFatalFieldsFailure(FieldsFailure.CardInvalid)).toBe(false);
    expect(isFatalFieldsFailure(FieldsFailure.SessionInvalid)).toBe(true);
  });

  /** A paid invoice has nothing left to take, and paying it again pays one order twice. */
  it('never sends a payer to the hosted checkout for an invoice already paid', () => {
    expect(sendsPayerToHostedCheckout(FieldsFailure.AlreadyPaid)).toBe(false);
    expect(sendsPayerToHostedCheckout(FieldsFailure.OriginNotAllowed)).toBe(true);
    expect(sendsPayerToHostedCheckout(FieldsFailure.CardInvalid)).toBe(false);
  });
});

describe('the names /init answers with', () => {
  /** A server that forwards the block as its own JSON names things its own way. */
  it('reads the session under either spelling', () => {
    const read = fieldsSessionFromInit({
      checkoutUrl: 'https://pay.getpayin.com/checkout/abc',
      invoiceId: 4512,
      expires_at: '2099-01-01T00:00:00.000Z',
      tokenizationId: '6c7291e89b594',
      fields: {
        clientToken: 'tok',
        sdkUrl: 'https://pay.example.com/sdk/paylink-fields-v1.js',
        origin: ORIGIN,
      },
    });

    expect(read).toMatchObject({
      clientToken: 'tok',
      checkoutUrl: 'https://pay.getpayin.com/checkout/abc',
      invoiceId: 4512,
      tokenizationId: '6c7291e89b594',
    });
    expect(read?.expiresAt).toBeInstanceOf(Date);
  });

  it('reads a payment that names no invoice at all', () => {
    const response = initResponse();
    const data = response['data'] as Record<string, unknown>;

    delete data['invoice_id'];

    expect(fieldsSessionFromInit(response)?.invoiceId).toBeUndefined();
  });
});
