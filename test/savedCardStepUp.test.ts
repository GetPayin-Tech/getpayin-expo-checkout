import { describe, expect, it } from 'vitest';

import { applyFieldsEvent, emptySnapshot } from '../src/sheet/cardFieldsSnapshot';
import {
  emptySheetState,
  unconfirmedResult,
  verdictForSavedCard,
} from '../src/sheet/paymentSheetState';
import type { PaymentSheetState } from '../src/sheet/paymentSheetState';
import { needsAuthentication } from '../src/sheet/savedCard';
import type { SavedCardAnswer } from '../src/sheet/savedCard';
import { CheckoutResultCode, CheckoutStatus } from '../src/types';

const STEP_UP = 'https://shop.example.com/step-up/abc';

function sheet(overrides: Partial<PaymentSheetState> = {}): PaymentSheetState {
  return {
    ...emptySheetState(
      applyFieldsEvent(emptySnapshot(), { type: 'ready', amountMinor: 100, currency: 'EGP' }),
    ),
    chargingSavedCard: true,
    ...overrides,
  };
}

function challenge(overrides: Record<string, unknown> = {}): SavedCardAnswer {
  return {
    requiresAuthentication: true,
    stepUpUrl: STEP_UP,
    invoiceId: 4512,
    ...overrides,
  } as SavedCardAnswer;
}

describe('a saved card’s answer', () => {
  it('tells a request for the issuer’s check from a result', () => {
    expect(needsAuthentication(challenge())).toBe(true);
    expect(needsAuthentication({ status: CheckoutStatus.Paid })).toBe(false);
    expect(
      needsAuthentication({
        requiresAuthentication: false,
        status: CheckoutStatus.NotPaid,
      } as never),
    ).toBe(false);
  });

  it('is read as every other answer when it is a result', () => {
    expect(verdictForSavedCard(sheet(), { status: CheckoutStatus.Paid, invoiceId: '9' })).toEqual({
      act: 'settle',
      result: { status: CheckoutStatus.Paid, invoiceId: '9' },
    });
    expect(
      verdictForSavedCard(sheet(), { status: CheckoutStatus.NotPaid, message: 'Declined' }),
    ).toEqual({ act: 'retry', message: 'Declined' });
  });
});

describe('a saved card the issuer wants to challenge', () => {
  /*
   * Nothing is charged yet, and the sheet has no way to show a page by itself, so the answer
   * says where the page is and which invoice the challenge answers for.
   */
  it('asks the sheet to show the step-up, bound to the invoice the charge made', () => {
    expect(verdictForSavedCard(sheet(), challenge())).toEqual({
      act: 'stepUp',
      authentication: { requiresAuthentication: true, stepUpUrl: STEP_UP, invoiceId: '4512' },
    });
  });

  it('carries a return state the page’s return link has to carry', () => {
    expect(verdictForSavedCard(sheet(), challenge({ returnState: 'k3-9_Zq' }))).toMatchObject({
      act: 'stepUp',
      authentication: { returnState: 'k3-9_Zq' },
    });
  });

  it('trims the address it was given, as the checkout does', () => {
    expect(verdictForSavedCard(sheet(), challenge({ stepUpUrl: ` ${STEP_UP} ` }))).toMatchObject({
      authentication: { stepUpUrl: STEP_UP },
    });
  });

  /*
   * The charge is alive on the merchant's server, and the sheet cannot show a challenge it
   * cannot bind to its invoice or load. It is reported as one nobody can confirm.
   */
  it.each([
    ['no invoice', { invoiceId: undefined }],
    ['an empty invoice', { invoiceId: '' }],
    ['an address that is not a web page', { stepUpUrl: 'myapp://step-up' }],
    ['an address that is not an address', { stepUpUrl: 'not a url' }],
    ['a return state the server would never send', { returnState: 'a b' }],
  ])('is unconfirmed with %s', (_label, overrides) => {
    expect(verdictForSavedCard(sheet(), challenge(overrides))).toEqual({
      act: 'settle',
      result: unconfirmedResult(),
    });
  });

  it('is unconfirmed after a wallet charge nobody was holding for', () => {
    expect(verdictForSavedCard(sheet({ walletStray: true }), challenge())).toMatchObject({
      act: 'settle',
      result: { code: CheckoutResultCode.OutcomeUnknown },
    });
  });

  it('says it in the integrator’s words', () => {
    expect(
      verdictForSavedCard(sheet(), challenge({ invoiceId: '' }), { outcomeUnknown: 'Ask.' }),
    ).toMatchObject({ result: { message: 'Ask.' } });
  });
});

/**
 * The step-up page carries the access token in a form it submits, so the sheet shows it
 * only over `https:`. Anything else leaves a charge alive on the merchant's server that
 * nobody can confirm.
 */
describe('a step-up address that is not https', () => {
  it.each([
    ['plain http', 'http://shop.example.com/step-up'],
    ['upper-case plain http', 'HTTP://shop.example.com/step-up'],
    ['a script', 'javascript:alert(1)'],
    ['a data page', 'data:text/html,<p>step</p>'],
    ['a file', 'file:///step-up.html'],
    ['no scheme', '//shop.example.com/step-up'],
  ])('is unconfirmed for %s, and is never shown', (_label, stepUpUrl) => {
    expect(verdictForSavedCard(sheet(), challenge({ stepUpUrl }))).toEqual({
      act: 'settle',
      result: unconfirmedResult(),
    });
  });

  it('is shown for https in any case', () => {
    expect(
      verdictForSavedCard(sheet(), challenge({ stepUpUrl: 'HTTPS://shop.example.com/step-up' })),
    ).toMatchObject({ act: 'stepUp' });
  });
});

/**
 * `chargeSavedCard` is the integrator's own function, so what it returns is typed and not
 * checked. A server's body forwarded as it stands has a `status` in the server's words, and
 * a result the app cannot act on must not end the sheet as if it were an answer.
 */
describe('a saved card answer the sheet cannot read', () => {
  it.each([
    ['a status in the server’s own words', { status: 'PAID', invoice_id: 4512 }],
    ['a status the package does not know', { status: 'declined' }],
    ['no status at all', { invoiceId: '4512' }],
    ['a status that is not text', { status: 1 }],
    ['an empty answer', {}],
  ])('is unconfirmed with %s', (_label, answer) => {
    expect(verdictForSavedCard(sheet(), answer as unknown as SavedCardAnswer)).toEqual({
      act: 'settle',
      result: unconfirmedResult(),
    });
  });

  it.each([
    ['nothing', undefined],
    ['null', null],
    ['text', 'paid'],
  ])('is unconfirmed when it is %s', (_label, answer) => {
    expect(verdictForSavedCard(sheet(), answer as unknown as SavedCardAnswer)).toEqual({
      act: 'settle',
      result: unconfirmedResult(),
    });
  });

  it('says it in the words the integrator gave the sheet', () => {
    expect(
      verdictForSavedCard(sheet(), { status: 'nope' } as unknown as SavedCardAnswer, {
        outcomeUnknown: 'Ask.',
      }),
    ).toMatchObject({ act: 'settle', result: { message: 'Ask.' } });
  });

  it.each([CheckoutStatus.Paid, CheckoutStatus.NotPaid, CheckoutStatus.Cancelled])(
    'still reads a result whose status is %s',
    (status) => {
      expect(verdictForSavedCard(sheet(), { status, code: undefined })).toMatchObject({
        act: expect.stringMatching(/settle|retry/),
      });
    },
  );
});
