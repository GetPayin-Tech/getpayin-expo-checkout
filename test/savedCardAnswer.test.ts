import { describe, expect, it } from 'vitest';

import { applyFieldsEvent, emptySnapshot } from '../src/sheet/cardFieldsSnapshot';
import {
  emptySheetState,
  pendingResult,
  unconfirmedResult,
  verdictForSavedCard,
} from '../src/sheet/paymentSheetState';
import type { PaymentSheetState } from '../src/sheet/paymentSheetState';
import { CheckoutResultCode, CheckoutStatus } from '../src/types';
import type { CheckoutResult } from '../src/types';

/** A sheet with a saved card's charge out, as it is when the answer arrives. */
function sheet(overrides: Partial<PaymentSheetState> = {}): PaymentSheetState {
  return {
    ...emptySheetState(
      applyFieldsEvent(emptySnapshot(), { type: 'ready', amountMinor: 100, currency: 'EGP' }),
    ),
    ...overrides,
  };
}

/**
 * `chargeSavedCard` returns a checkout result, whether the charge was plain or the app
 * opened the issuer's challenge itself. The sheet reads it the way it reads every other
 * answer that is in flight.
 */
describe('a saved card’s answer, read as a result', () => {
  it('ends the sheet as paid for a paid result', () => {
    expect(verdictForSavedCard(sheet(), { status: CheckoutStatus.Paid, invoiceId: '9' })).toEqual({
      act: 'settle',
      result: { status: CheckoutStatus.Paid, invoiceId: '9' },
    });
  });

  it('offers another try for a decline with no code', () => {
    expect(
      verdictForSavedCard(sheet(), { status: CheckoutStatus.NotPaid, message: 'Declined' }),
    ).toEqual({ act: 'retry', message: 'Declined' });
  });

  it('ends the sheet for a decline that carries a code', () => {
    const result: CheckoutResult = {
      status: CheckoutStatus.NotPaid,
      code: CheckoutResultCode.WrongInvoice,
    };

    expect(verdictForSavedCard(sheet(), result)).toEqual({ act: 'settle', result });
  });

  it('is unconfirmed after a wallet charge nobody was holding for', () => {
    expect(
      verdictForSavedCard(sheet({ walletStray: true }), { status: CheckoutStatus.NotPaid }),
    ).toEqual({ act: 'settle', result: unconfirmedResult() });
  });
});

/**
 * A challenge the payer closes settles as `cancelled`. The payer can close it after
 * answering the issuer, with the charge already on its way, so the sheet cannot tell that
 * from nothing having happened.
 */
describe('a saved card’s answer of cancelled', () => {
  it('is outcome_unknown, never cancelled', () => {
    expect(verdictForSavedCard(sheet(), { status: CheckoutStatus.Cancelled })).toEqual({
      act: 'settle',
      result: unconfirmedResult(),
    });
  });

  it('is outcome_unknown even when it carries payment_pending', () => {
    expect(
      verdictForSavedCard(sheet(), {
        status: CheckoutStatus.Cancelled,
        code: CheckoutResultCode.PaymentPending,
      }),
    ).toEqual({ act: 'settle', result: unconfirmedResult() });
  });

  it('says it in the integrator’s words', () => {
    expect(
      verdictForSavedCard(
        sheet(),
        { status: CheckoutStatus.Cancelled },
        { outcomeUnknown: 'Ask.' },
      ),
    ).toMatchObject({ result: { code: CheckoutResultCode.OutcomeUnknown, message: 'Ask.' } });
  });
});

/**
 * A paid answer is a claim of payment, held to the rule every other claim is: only an
 * invoice that is `PAID` is paid. It is not held to the sheet's own invoice, because a charge
 * on a token makes an invoice of its own.
 */
describe('a saved card’s claim of payment', () => {
  it.each(['UNPAID', 'AUTHORIZED', 'PARTIALLY_PAID'])(
    'is not paid when the invoice status is %s',
    (invoiceStatus) => {
      expect(
        verdictForSavedCard(sheet(), { status: CheckoutStatus.Paid, invoiceStatus }),
      ).toMatchObject({
        act: 'settle',
        result: {
          status: CheckoutStatus.NotPaid,
          code: CheckoutResultCode.UnexpectedInvoiceStatus,
        },
      });
    },
  );

  it('is paid when the invoice status is PAID, in any case', () => {
    expect(
      verdictForSavedCard(sheet(), { status: CheckoutStatus.Paid, invoiceStatus: 'paid' }),
    ).toMatchObject({ act: 'settle', result: { status: CheckoutStatus.Paid } });
  });

  it('is taken as it stands with no invoice status', () => {
    expect(verdictForSavedCard(sheet(), { status: CheckoutStatus.Paid })).toEqual({
      act: 'settle',
      result: { status: CheckoutStatus.Paid },
    });
  });

  it('is not held to an invoice of the sheet’s own', () => {
    expect(
      verdictForSavedCard(sheet(), {
        status: CheckoutStatus.Paid,
        invoiceId: '77',
        invoiceStatus: 'PAID',
      }),
    ).toMatchObject({ result: { status: CheckoutStatus.Paid, invoiceId: '77' } });
  });
});

/**
 * A charge the bank has not answered may still go through. It is `not_paid` and held,
 * whether it came as `paid` or `not_paid`, and no other card is offered. A `cancelled` status
 * with it is `outcome_unknown` instead, as every cancelled answer is.
 */
describe('a saved card’s answer that carries payment_pending', () => {
  it.each([CheckoutStatus.NotPaid, CheckoutStatus.Paid])(
    'ends the sheet as not_paid and held when the status is %s',
    (status) => {
      expect(
        verdictForSavedCard(sheet(), { status, code: CheckoutResultCode.PaymentPending }),
      ).toEqual({ act: 'settle', result: pendingResult() });
    },
  );

  it('stays held when the answer also carries an unpaid invoice status', () => {
    expect(
      verdictForSavedCard(sheet(), {
        status: CheckoutStatus.Paid,
        code: CheckoutResultCode.PaymentPending,
        invoiceStatus: 'PENDING',
      }),
    ).toMatchObject({ act: 'settle', result: pendingResult() });
  });

  it('keeps the invoice the answer named', () => {
    expect(
      verdictForSavedCard(sheet(), {
        status: CheckoutStatus.NotPaid,
        code: CheckoutResultCode.PaymentPending,
        invoiceId: '4512',
      }),
    ).toMatchObject({ result: { invoiceId: '4512', code: CheckoutResultCode.PaymentPending } });
  });

  it('says it in the integrator’s words', () => {
    expect(
      verdictForSavedCard(
        sheet(),
        { status: CheckoutStatus.NotPaid, code: CheckoutResultCode.PaymentPending },
        { paymentPending: 'Un instant.' },
      ),
    ).toMatchObject({ result: { message: 'Un instant.' } });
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
    ['a request for the issuer’s check', { requiresAuthentication: true, invoiceId: 4512 }],
  ])('is unconfirmed with %s', (_label, answer) => {
    expect(verdictForSavedCard(sheet(), answer as unknown as CheckoutResult)).toEqual({
      act: 'settle',
      result: unconfirmedResult(),
    });
  });

  it.each([
    ['nothing', undefined],
    ['null', null],
    ['text', 'paid'],
  ])('is unconfirmed when it is %s', (_label, answer) => {
    expect(verdictForSavedCard(sheet(), answer as unknown as CheckoutResult)).toEqual({
      act: 'settle',
      result: unconfirmedResult(),
    });
  });

  it('says it in the words the integrator gave the sheet', () => {
    expect(
      verdictForSavedCard(sheet(), { status: 'nope' } as unknown as CheckoutResult, {
        outcomeUnknown: 'Ask.',
      }),
    ).toMatchObject({ act: 'settle', result: { message: 'Ask.' } });
  });
});
