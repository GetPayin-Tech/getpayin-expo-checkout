import { describe, expect, it, vi } from 'vitest';

import { applyFieldsEvent, emptySnapshot } from '../src/sheet/cardFieldsSnapshot';
import type { CardFieldsSnapshot } from '../src/sheet/cardFieldsSnapshot';
import {
  describeFieldsEvent,
  parseFieldsEvent,
  resultFromPayment,
} from '../src/sheet/fieldsProtocol';
import type { FieldsError, FieldsPayment } from '../src/sheet/fieldsProtocol';
import {
  FieldsFailure,
  fieldsFailureFromCode,
  isFatalFieldsFailure,
  sendsPayerToHostedCheckout,
} from '../src/sheet/fieldsSession';
import {
  emptySheetState,
  pendingResult,
  pausedResult,
  stopResultFor,
  verdictForFailure,
  verdictForResult,
} from '../src/sheet/paymentSheetState';
import type { PaymentSheetState } from '../src/sheet/paymentSheetState';
import { defaultSheetStrings } from '../src/sheet/sheetStrings';
import { WALLET_PENDING_FRAGMENT } from '../src/sheet/fieldsPage';
import { WalletSurfaceController } from '../src/sheet/walletSurfaceController';
import { CheckoutResultCode, CheckoutStatus } from '../src/types';

const RETURN_URL = 'myapp://payment-return';
const PAGE = 'https://shop.example.com/paylink-fields.html';

function filledCard(): CardFieldsSnapshot {
  return ['number', 'securityCode', 'expiry'].reduce(
    (snapshot, field) =>
      applyFieldsEvent(snapshot, {
        type: 'change',
        field,
        valid: true,
        empty: false,
        couldBeValid: true,
      }),
    applyFieldsEvent(emptySnapshot(), { type: 'ready', amountMinor: 100, currency: 'EGP' }),
  );
}

function sheet(overrides: Partial<PaymentSheetState> = {}): PaymentSheetState {
  return { ...emptySheetState(filledCard()), ...overrides };
}

function failure(code: string): FieldsError {
  return { type: 'error', failure: fieldsFailureFromCode(code) };
}

describe('a charge the bank has not answered', () => {
  it('is read off the page’s message', () => {
    expect(
      parseFieldsEvent('{"type":"payment","success":false,"pending":true,"invoiceId":4512}'),
    ).toEqual({ type: 'payment', success: false, pending: true, invoiceId: 4512 });
  });

  /* A message from a page that never heard of it must read exactly as it did. */
  it('is absent from a message that does not say so', () => {
    expect(parseFieldsEvent('{"type":"payment","success":false}')).toEqual({
      type: 'payment',
      success: false,
    });
    expect(parseFieldsEvent('{"type":"payment","success":false,"pending":"yes"}')).toEqual({
      type: 'payment',
      success: false,
    });
  });

  it('is described as held, never as declined', () => {
    expect(describeFieldsEvent({ type: 'payment', success: false, pending: true })).toBe(
      'payment held',
    );
  });

  /*
   * The payment may still go through, so it is neither a decline the payer can retry nor a
   * return link a hosted checkout could answer: the link the page hands back reads as a
   * plain decline.
   */
  it('is a result of its own, in the sheet’s words, never a decline', () => {
    const payment: FieldsPayment = {
      type: 'payment',
      success: false,
      pending: true,
      message: 'Try another card.',
      invoiceId: 4512,
      returnUrl: `${RETURN_URL}?success=0&invoice_id=4512&message=Try+another+card.`,
    };
    const result = resultFromPayment(payment);

    expect(result).toEqual({
      status: CheckoutStatus.NotPaid,
      code: CheckoutResultCode.PaymentPending,
      message: defaultSheetStrings.paymentPending,
      invoiceId: '4512',
    });
  });

  it('says it in the words the integrator gave the sheet', () => {
    const result = resultFromPayment(
      { type: 'payment', success: false, pending: true },
      undefined,
      { strings: { paymentPending: 'Un instant.' } },
    );

    expect(result.message).toBe('Un instant.');
  });

  it('settles the sheet, and never lets the payer try again', () => {
    const result = resultFromPayment({ type: 'payment', success: false, pending: true });

    expect(verdictForResult(sheet(), result)).toMatchObject({
      act: 'settle',
      result: { code: CheckoutResultCode.PaymentPending },
    });
  });

  /* A wallet or a saved card answers through its own server or page, in its own words. */
  it('is worded by the sheet when another path reports it', () => {
    const verdict = verdictForResult(
      sheet(),
      {
        status: CheckoutStatus.NotPaid,
        code: CheckoutResultCode.PaymentPending,
        message: 'Pay again',
      },
      { paymentPending: 'Being confirmed.' },
    );

    expect(verdict).toMatchObject({ act: 'settle', result: { message: 'Being confirmed.' } });
  });

  it('is unconfirmed after a wallet charge nobody was holding for', () => {
    expect(verdictForResult(sheet({ walletStray: true }), pendingResult())).toMatchObject({
      act: 'settle',
      result: { code: CheckoutResultCode.OutcomeUnknown },
    });
  });
});

describe('the new failure codes', () => {
  it('are read by name, and not as unknown', () => {
    expect(fieldsFailureFromCode('payment_pending')).toBe(FieldsFailure.PaymentPending);
    expect(fieldsFailureFromCode('payment_refused')).toBe(FieldsFailure.PaymentRefused);
    expect(fieldsFailureFromCode('card_acceptance_paused')).toBe(
      FieldsFailure.CardAcceptancePaused,
    );
  });

  /* The fields cannot take this payment, but the hosted checkout is no way round either. */
  it('never send the payer to the hosted checkout', () => {
    expect(sendsPayerToHostedCheckout(FieldsFailure.PaymentPending)).toBe(false);
    expect(sendsPayerToHostedCheckout(FieldsFailure.CardAcceptancePaused)).toBe(false);
    expect(sendsPayerToHostedCheckout(FieldsFailure.PaymentRefused)).toBe(false);
  });

  it('say which of them stop the fields', () => {
    expect(isFatalFieldsFailure(FieldsFailure.PaymentPending)).toBe(true);
    expect(isFatalFieldsFailure(FieldsFailure.CardAcceptancePaused)).toBe(true);
    expect(isFatalFieldsFailure(FieldsFailure.PaymentRefused)).toBe(false);
  });

  it('name the result of the two that stop the payment', () => {
    expect(stopResultFor(FieldsFailure.PaymentPending)).toEqual(pendingResult());
    expect(stopResultFor(FieldsFailure.CardAcceptancePaused)).toEqual(pausedResult());
    expect(stopResultFor(FieldsFailure.CardInvalid)).toBeUndefined();
  });
});

describe('payment_pending, a 409 on a payment the bank is still checking', () => {
  it('ends the sheet as held, with no hand-over and no retry', () => {
    expect(verdictForFailure(sheet(), failure('payment_pending'))).toEqual({
      act: 'settle',
      result: pendingResult(),
    });
  });

  it('ends it as held once the charge has left, which is the likelier time', () => {
    expect(
      verdictForFailure(
        sheet({ card: { ...filledCard(), chargeStarted: true } }),
        failure('payment_pending'),
      ),
    ).toEqual({ act: 'settle', result: pendingResult() });
  });

  it('never hands over when there is no fallback either', () => {
    expect(
      verdictForFailure(sheet(), failure('payment_pending'), { fallBackToHostedCheckout: false }),
    ).toMatchObject({ act: 'settle', result: { code: CheckoutResultCode.PaymentPending } });
  });

  it('waits for another payment that is in flight, which may be the one that is held', () => {
    expect(
      verdictForFailure(sheet({ chargingSavedCard: true }), failure('payment_pending')),
    ).toEqual({ act: 'hold', error: failure('payment_pending') });
  });

  it('is unconfirmed after a wallet nobody was holding for, or one that never answered', () => {
    expect(
      verdictForFailure(sheet({ walletStray: true }), failure('payment_pending')),
    ).toMatchObject({
      result: { code: CheckoutResultCode.OutcomeUnknown },
    });
    expect(
      verdictForFailure(sheet({ walletUnanswered: true }), failure('payment_pending')),
    ).toMatchObject({ result: { code: CheckoutResultCode.OutcomeUnknown } });
  });

  it('uses the integrator’s words', () => {
    expect(
      verdictForFailure(sheet(), failure('payment_pending'), {
        strings: { paymentPending: 'Un instant.' },
      }),
    ).toMatchObject({ result: { message: 'Un instant.' } });
  });
});

describe('payment_refused, an attempt refused before 3-D Secure began', () => {
  /* Nothing was charged, and the same mounted fields can try another card. */
  it('is a retry on the same form, in GetPayIn’s words', () => {
    expect(
      verdictForFailure(sheet(), { ...failure('payment_refused'), message: 'Not accepted.' }),
    ).toEqual({ act: 'retry', message: 'Not accepted.' });
  });

  it('falls back to the sheet’s own words', () => {
    expect(verdictForFailure(sheet(), failure('payment_refused'))).toEqual({
      act: 'retry',
      message: defaultSheetStrings.cardDeclined,
    });
  });
});

describe('card_acceptance_paused, a 423 for a merchant whose card payments are paused', () => {
  it('ends the sheet saying so, and never hands the payer over', () => {
    expect(verdictForFailure(sheet(), failure('card_acceptance_paused'))).toEqual({
      act: 'settle',
      result: pausedResult(),
    });
  });

  /* The hosted checkout is paused too, so a fallback would only repeat the refusal. */
  it('does so with the fallback on or off', () => {
    for (const fallBackToHostedCheckout of [true, false]) {
      expect(
        verdictForFailure(sheet(), failure('card_acceptance_paused'), { fallBackToHostedCheckout }),
      ).toMatchObject({ act: 'settle', result: { code: CheckoutResultCode.CardAcceptancePaused } });
    }
  });

  it('is nothing charged, so it is a refusal and not an unknown outcome', () => {
    expect(pausedResult()).toMatchObject({
      status: CheckoutStatus.NotPaid,
      code: CheckoutResultCode.CardAcceptancePaused,
      message: defaultSheetStrings.cardPaymentsPaused,
    });
  });

  it('waits for another payment in flight, then ends the same way', () => {
    expect(
      verdictForFailure(sheet({ walletOpen: true }), failure('card_acceptance_paused')),
    ).toMatchObject({ act: 'hold' });
  });

  it('is unconfirmed after a wallet that may have charged', () => {
    expect(
      verdictForFailure(sheet({ walletUnanswered: true }), failure('card_acceptance_paused')),
    ).toMatchObject({ result: { code: CheckoutResultCode.OutcomeUnknown } });
  });

  it('uses the integrator’s words', () => {
    expect(
      verdictForFailure(sheet(), failure('card_acceptance_paused'), {
        strings: { cardPaymentsPaused: 'Pause.' },
      }),
    ).toMatchObject({ result: { message: 'Pause.' } });
  });
});

describe('a wallet whose charge the bank has not answered', () => {
  function surface() {
    const onPending = vi.fn();
    const onComplete = vi.fn();
    const controller = new WalletSurfaceController({
      session: {
        clientToken: 'tok',
        sdkUrl: 'https://pay.getpayin.com/sdk/paylink-fields-v1.js',
        origin: 'https://shop.example.com',
        checkoutUrl: 'https://pay.getpayin.com/checkout/abc',
      },
      returnUrl: RETURN_URL,
      onComplete,
      onPending,
    });

    return { controller, onPending, onComplete };
  }

  it('is told by the page on its own address, once', () => {
    const { controller, onPending } = surface();

    controller.noticeUrl(`${PAGE}#${WALLET_PENDING_FRAGMENT}`);
    controller.noticeUrl(`${PAGE}#${WALLET_PENDING_FRAGMENT}`);

    expect(onPending).toHaveBeenCalledTimes(1);
  });

  it('is not reported to a surface that has left, whose answer nobody is holding for', () => {
    const { controller, onPending } = surface();

    controller.stop();
    controller.noticeUrl(`${PAGE}#${WALLET_PENDING_FRAGMENT}`);

    expect(onPending).not.toHaveBeenCalled();
  });

  it('is no wallet failure and no completed checkout', () => {
    const { controller, onComplete } = surface();

    controller.mayNavigateTo(`${PAGE}#${WALLET_PENDING_FRAGMENT}`, true);

    expect(onComplete).not.toHaveBeenCalled();
  });
});
