import { describe, expect, it, vi } from 'vitest';

import { CardSaveStatus, cardSaveFromCheckout, readCardSave } from '../src/cardSave';
import {
  readCheckoutResult,
  readReturnClaim,
  readReturnState,
  resolveReturn,
  returnLinkAnswers,
  returnStateMatches,
  settlePaidClaim,
} from '../src/core/returnUrl';
import { assertExpectedReturnState } from '../src/core/validate';
import { GetPayInConfigError } from '../src/errors';
import { CheckoutResultCode, CheckoutStatus } from '../src/types';
import { buildCheckoutSource } from '../src/webview/checkoutSource';
import { createNavigationHandler } from '../src/webview/navigationHandler';

const RETURN_URL = 'myapp://payment-return';
const STATE = 'k3-9_Zq';
const PAID = `${RETURN_URL}?success=1&invoice_id=4512&invoice_status=PAID&message=ok`;

describe('readReturnState', () => {
  it('reads the one state the link carries', () => {
    expect(readReturnState(`${PAID}&state=${STATE}`)).toBe(STATE);
  });

  it('is nothing for a link with no state', () => {
    expect(readReturnState(PAID)).toBeUndefined();
  });

  it('is nothing for a state given twice, so two readers cannot take different copies', () => {
    expect(readReturnState(`${PAID}&state=${STATE}&state=other`)).toBeUndefined();
  });

  it.each(['State', 'STATE', '%73tate', 'st-ate'])(
    'is nothing when a name only a looser reader would take for state is present: %s',
    (name) => {
      expect(readReturnState(`${PAID}&${name}=${STATE}`)).toBeUndefined();
    },
  );

  it.each(['', 'has%20space', 'semi;colon', 'a'.repeat(129)])(
    'is nothing for a value the server would never have sent: %j',
    (value) => {
      expect(readReturnState(`${PAID}&state=${value}`)).toBeUndefined();
    },
  );
});

describe('returnStateMatches', () => {
  it('takes any link when no state was expected', () => {
    expect(returnStateMatches(PAID, undefined)).toBe(true);
    expect(returnStateMatches(`${PAID}&state=whatever`, undefined)).toBe(true);
  });

  it('takes a link carrying the state that was expected', () => {
    expect(returnStateMatches(`${PAID}&state=${STATE}`, STATE)).toBe(true);
  });

  it('refuses a link carrying another state', () => {
    expect(returnStateMatches(`${PAID}&state=other`, STATE)).toBe(false);
  });

  it('refuses a link with no state when one was expected', () => {
    expect(returnStateMatches(PAID, STATE)).toBe(false);
  });

  it('compares exactly, never by case', () => {
    expect(returnStateMatches(`${PAID}&state=${STATE.toUpperCase()}`, STATE)).toBe(false);
  });
});

describe('returnLinkAnswers with an expected state', () => {
  it('is this checkout when the state matches', () => {
    expect(returnLinkAnswers(`${PAID}&state=${STATE}`, 4512, STATE)).toBe(true);
  });

  it('passes over a link that names the right invoice with the wrong state', () => {
    expect(returnLinkAnswers(`${PAID}&state=guess`, 4512, STATE)).toBe(false);
  });

  it('passes over a link that names the right invoice and no state', () => {
    expect(returnLinkAnswers(PAID, 4512, STATE)).toBe(false);
  });

  it('checks the state with no invoice to bind to as well', () => {
    expect(returnLinkAnswers(PAID, undefined, STATE)).toBe(false);
    expect(returnLinkAnswers(`${PAID}&state=${STATE}`, undefined, STATE)).toBe(true);
  });

  it('keeps the invoice rule when the state matches', () => {
    expect(returnLinkAnswers(`${PAID}&state=${STATE}`, 9999, STATE)).toBe(false);
  });
});

/**
 * A decline carries no claim worth checking, and rewriting one takes the retry away.
 *
 * A charge's answer over the channel names no link, and nothing there can be checked.
 */
describe('a paid claim held to the state', () => {
  const paid = readCheckoutResult(`${PAID}&state=${STATE}`);

  it('stands when the link carries the expected state', () => {
    expect(settlePaidClaim(paid, 4512, STATE).status).toBe(CheckoutStatus.Paid);
  });

  it('is refused when the link carries another state', () => {
    const settled = settlePaidClaim(readCheckoutResult(`${PAID}&state=nope`), 4512, STATE);

    expect(settled.status).toBe(CheckoutStatus.NotPaid);
    expect(settled.code).toBe(CheckoutResultCode.WrongReturnState);
  });

  it('is refused when the link carries none', () => {
    const settled = settlePaidClaim(readCheckoutResult(PAID), 4512, STATE);

    expect(settled.code).toBe(CheckoutResultCode.WrongReturnState);
  });

  it('leaves a decline as it was', () => {
    const declined = readCheckoutResult(`${RETURN_URL}?success=0&invoice_id=4512&message=No`);

    expect(settlePaidClaim(declined, 4512, STATE)).toEqual(declined);
  });

  it('leaves a claim that came with no link as it was', () => {
    const claim = { status: CheckoutStatus.Paid, invoiceId: '4512' } as const;

    expect(settlePaidClaim(claim, 4512, STATE)).toEqual(claim);
  });

  it('is part of what resolveReturn settles', () => {
    expect(
      resolveReturn(`${PAID}&state=${STATE}`, {
        expectedInvoiceId: 4512,
        expectedReturnState: STATE,
      }).status,
    ).toBe(CheckoutStatus.Paid);
    expect(resolveReturn(PAID, { expectedInvoiceId: 4512, expectedReturnState: STATE }).code).toBe(
      CheckoutResultCode.WrongReturnState,
    );
  });
});

describe('external_reference', () => {
  it('is reported on the result, as sent', () => {
    const result = readCheckoutResult(`${PAID}&external_reference=ORD-77`);

    expect(result.externalReference).toBe('ORD-77');
  });

  it('is absent when the link carries none', () => {
    expect(readCheckoutResult(PAID).externalReference).toBeUndefined();
  });

  it('is read from the claim a card save reads too', () => {
    expect(readReturnClaim(`${PAID}&external_reference=ORD-77`).externalReference).toBe('ORD-77');
  });

  it('is never read from a name only a looser reader would take for it', () => {
    expect(readCheckoutResult(`${PAID}&External_Reference=ORD-77`).code).toBe(
      CheckoutResultCode.UnreadableReturnLink,
    );
  });

  it('refuses a link that repeats it', () => {
    expect(readCheckoutResult(`${PAID}&external_reference=A&external_reference=B`).code).toBe(
      CheckoutResultCode.UnreadableReturnLink,
    );
  });

  it('does not change what the link says about payment', () => {
    expect(readCheckoutResult(`${PAID}&external_reference=ORD-77`).status).toBe(
      CheckoutStatus.Paid,
    );
  });
});

describe('assertExpectedReturnState', () => {
  it('is nothing for no state', () => {
    expect(assertExpectedReturnState(undefined)).toBeUndefined();
  });

  it('hands back a state the server could have sent', () => {
    expect(assertExpectedReturnState(STATE)).toBe(STATE);
    expect(assertExpectedReturnState('a'.repeat(128))).toBe('a'.repeat(128));
  });

  it.each([null, '', ' ', 'has space', 'a'.repeat(129), 'semi;colon', 5, {}, 'café'])(
    'refuses %j rather than taking it as not given',
    (value) => {
      expect(() => assertExpectedReturnState(value)).toThrow(GetPayInConfigError);
    },
  );
});

describe('buildCheckoutSource with an expected state', () => {
  const CHECKOUT_URL = 'https://pay.getpayin.com/checkout/abc';

  it('carries the validated state', () => {
    expect(buildCheckoutSource(CHECKOUT_URL, RETURN_URL, 4512, STATE).expectedReturnState).toBe(
      STATE,
    );
  });

  it('reports an unusable state as an error instead of throwing', () => {
    const source = buildCheckoutSource(CHECKOUT_URL, RETURN_URL, 4512, 'bad state');

    expect(source.uri).toBe('about:blank');
    expect(source.error).toContain('expectedReturnState');
  });
});

describe('the navigation handler with an expected state', () => {
  function handler() {
    const onComplete = vi.fn();
    const onPassedOver = vi.fn();
    const navigate = createNavigationHandler({
      returnUrl: RETURN_URL,
      expectedInvoiceId: 4512,
      expectedReturnState: STATE,
      ownSchemes: [],
      onComplete,
      onExternal: vi.fn(),
      onPassedOver,
    });

    return { navigate, onComplete, onPassedOver };
  }

  it('goes on waiting past a link carrying the wrong state', () => {
    const { navigate, onComplete, onPassedOver } = handler();

    expect(navigate({ url: `${PAID}&state=guess`, isTopFrame: true })).toBe(false);
    expect(onComplete).not.toHaveBeenCalled();
    expect(onPassedOver).toHaveBeenCalledTimes(1);
  });

  it('completes on the link that carries it', () => {
    const { navigate, onComplete } = handler();

    navigate({ url: `${PAID}&state=${STATE}`, isTopFrame: true });

    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(onComplete.mock.calls[0]?.[0]).toMatchObject({ status: CheckoutStatus.Paid });
  });
});

describe('a card save held to the state', () => {
  const SAVED = `${RETURN_URL}?success=1&invoice_id=4512&invoice_status=VOIDED`;

  it('is a save when the link carries the expected state', () => {
    expect(readCardSave(`${SAVED}&state=${STATE}`, 4512, STATE).status).toBe(CardSaveStatus.Saved);
  });

  it('is no save when the link carries another state', () => {
    const save = readCardSave(`${SAVED}&state=nope`, 4512, STATE);

    expect(save.status).toBe(CardSaveStatus.NotSaved);
    expect(save.code).toBe(CheckoutResultCode.WrongReturnState);
  });

  it('is no save when the link carries none', () => {
    expect(readCardSave(SAVED, 4512, STATE).code).toBe(CheckoutResultCode.WrongReturnState);
  });

  it('leaves a refused card as it was', () => {
    const save = readCardSave(`${RETURN_URL}?success=0&invoice_id=4512`, 4512, STATE);

    expect(save.code).toBeUndefined();
  });

  it('reports the external reference the link carried', () => {
    expect(readCardSave(`${SAVED}&external_reference=ORD-77`).externalReference).toBe('ORD-77');
  });

  it('holds the checkout it was read out of to the state as well', () => {
    const checkout = { status: CheckoutStatus.Paid, returnUrl: SAVED } as const;

    expect(cardSaveFromCheckout(checkout, 4512, STATE).code).toBe(
      CheckoutResultCode.WrongReturnState,
    );
  });
});
