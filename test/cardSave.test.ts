import { describe, expect, it } from 'vitest';

import { CardSaveStatus, cardSaveFromCheckout, isCardSaved, readCardSave } from '../src/cardSave';
import { GetPayInConfigError } from '../src/errors';
import { CheckoutResultCode, CheckoutStatus } from '../src/types';

const RETURN_URL = 'myapp://payment-return';

/** The link GetPayIn sends after a verification run. */
function savedLink(query: string): string {
  return `${RETURN_URL}?${query}`;
}

describe('readCardSave', () => {
  /**
   * A verification leaves its invoice unpaid on purpose, so the payment rules would call
   * every successful save a failure. Only `success` says whether the card was vaulted.
   */
  it('reads a save whose verification invoice is not paid', () => {
    const save = readCardSave(savedLink('success=1&invoice_id=4512&invoice_status=VOIDED'));

    expect(save.status).toBe(CardSaveStatus.Saved);
    expect(save.verificationStatus).toBe('VOIDED');
    expect(save.invoiceId).toBe('4512');
    expect(isCardSaved(save)).toBe(true);
  });

  it('reports the hold still standing as a save', () => {
    const save = readCardSave(savedLink('success=1&invoice_id=4512&invoice_status=AUTHORIZED'));

    expect(save.status).toBe(CardSaveStatus.Saved);
    expect(save.verificationStatus).toBe('AUTHORIZED');
  });

  it('reads a refused card as no save, with no code', () => {
    const save = readCardSave(savedLink('success=0&invoice_id=4512&message=Card+declined'));

    expect(save.status).toBe(CardSaveStatus.NotSaved);
    expect(save.code).toBeUndefined();
    expect(save.message).toBe('Card declined');
  });

  it('refuses a link whose own fields cannot be read, and drops its message', () => {
    const save = readCardSave(savedLink('success=true&message=Card+saved'));

    expect(save.status).toBe(CardSaveStatus.NotSaved);
    expect(save.code).toBe(CheckoutResultCode.UnreadableReturnLink);
    expect(save.message).not.toContain('Card saved');
  });

  it('refuses a save naming a verification other than the one opened', () => {
    const save = readCardSave(savedLink('success=1&invoice_id=9999'), 4512);

    expect(save.status).toBe(CardSaveStatus.NotSaved);
    expect(save.code).toBe(CheckoutResultCode.WrongInvoice);
  });

  it('accepts the number the server reported against the text in the link', () => {
    const save = readCardSave(savedLink('success=1&invoice_id=4512'), 4512);

    expect(save.status).toBe(CardSaveStatus.Saved);
  });

  /** A run that was refused names no invoice worth binding, so binding is not applied. */
  it('leaves a refusal alone when it was opened for another invoice', () => {
    const save = readCardSave(savedLink('success=0&invoice_id=9999'), 4512);

    expect(save.status).toBe(CardSaveStatus.NotSaved);
    expect(save.code).toBeUndefined();
  });

  it('refuses a save when the invoice it was opened for cannot be read', () => {
    const save = readCardSave(savedLink('success=1&invoice_id=4512'), '   ');

    expect(save.code).toBe(CheckoutResultCode.WrongInvoice);
  });
});

describe('cardSaveFromCheckout', () => {
  it('reports a payer who closed the screen as cancelled', () => {
    const save = cardSaveFromCheckout({
      status: CheckoutStatus.Cancelled,
      message: 'The payer closed the checkout.',
    });

    expect(save.status).toBe(CardSaveStatus.Cancelled);
    expect(save.message).toBe('The payer closed the checkout.');
  });

  /**
   * The checkout reader has already decided an unpaid invoice is not a success, which for
   * a verification run is backwards, so the save is read off the raw link instead.
   */
  it('reads the save off the link the checkout carried, not off its verdict', () => {
    const save = cardSaveFromCheckout({
      status: CheckoutStatus.NotPaid,
      code: CheckoutResultCode.UnexpectedInvoiceStatus,
      returnUrl: savedLink('success=1&invoice_id=4512&invoice_status=VOIDED'),
    });

    expect(save.status).toBe(CardSaveStatus.Saved);
  });

  it('keeps a checkout nobody could confirm as unconfirmed', () => {
    const save = cardSaveFromCheckout({
      status: CheckoutStatus.NotPaid,
      code: CheckoutResultCode.OutcomeUnknown,
      message: 'We could not confirm this.',
    });

    expect(save.status).toBe(CardSaveStatus.NotSaved);
    expect(save.code).toBe(CheckoutResultCode.OutcomeUnknown);
    expect(save.message).toBe('We could not confirm this.');
  });

  it('refuses a checkout that came back with no link and no code', () => {
    const save = cardSaveFromCheckout({ status: CheckoutStatus.NotPaid });

    expect(save.code).toBe(CheckoutResultCode.UnreadableReturnLink);
    expect(save.message).toContain('Check the card on your server');
  });

  it('binds the save to the verification it was opened for', () => {
    const save = cardSaveFromCheckout(
      { status: CheckoutStatus.NotPaid, returnUrl: savedLink('success=1&invoice_id=9999') },
      4512,
    );

    expect(save.code).toBe(CheckoutResultCode.WrongInvoice);
  });
});

describe('an expected return state on a card save', () => {
  const asAnyState = 'state-1' as never;

  it('is refused by readCardSave, which can never see one on the link', () => {
    expect(() =>
      readCardSave(savedLink('success=1&invoice_id=4512'), undefined, asAnyState),
    ).toThrow(GetPayInConfigError);
  });

  it('is refused by cardSaveFromCheckout', () => {
    const checkout = {
      status: CheckoutStatus.Paid,
      returnUrl: savedLink('success=1&invoice_id=4512'),
    };

    expect(() => cardSaveFromCheckout(checkout, undefined, asAnyState)).toThrow(
      GetPayInConfigError,
    );
  });

  it('is refused even for a checkout that has no link to read', () => {
    expect(() =>
      cardSaveFromCheckout({ status: CheckoutStatus.Cancelled }, undefined, asAnyState),
    ).toThrow(GetPayInConfigError);
  });

  it('reads a save with none given, as before', () => {
    expect(readCardSave(savedLink('success=1&invoice_id=4512')).status).toBe(CardSaveStatus.Saved);
  });
});
