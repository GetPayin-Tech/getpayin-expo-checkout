import { describe, expect, it } from 'vitest';

import { invoiceBoundToSession, resolveReturn } from '../src/core/returnUrl';
import { CheckoutResultCode, CheckoutStatus } from '../src/types';

const RETURN_URL = 'myapp://payment-return';

describe('resolveReturn binds a link to the invoice it was opened for', () => {
  it('accepts a paid link for the expected invoice', () => {
    const result = resolveReturn(`${RETURN_URL}?success=1&invoice_id=INV-1`, {
      expectedInvoiceId: 'INV-1',
    });

    expect(result.status).toBe(CheckoutStatus.Paid);
    expect(result.invoiceId).toBe('INV-1');
  });

  it('accepts the invoice id as the number GetPayIn returns from init', () => {
    const result = resolveReturn(`${RETURN_URL}?success=1&invoice_id=4512`, {
      expectedInvoiceId: 4512,
    });

    expect(result.status).toBe(CheckoutStatus.Paid);
    expect(result.invoiceId).toBe('4512');
  });

  it('ignores spaces around the expected invoice id', () => {
    const result = resolveReturn(`${RETURN_URL}?success=1&invoice_id=4512`, {
      expectedInvoiceId: ' 4512 ',
    });

    expect(result.status).toBe(CheckoutStatus.Paid);
  });

  it.each([
    ['an empty string', ''],
    ['null from untyped code', null as unknown as string],
  ])(
    'fails closed on %s: a paid link binds to nothing, so it is refused',
    (_label, expectedInvoiceId) => {
      const result = resolveReturn(`${RETURN_URL}?success=1&invoice_id=4512`, {
        expectedInvoiceId,
      });

      expect(result.status).toBe(CheckoutStatus.NotPaid);
    },
  );

  /**
   * A real signed link for invoice 4000, arriving at a new checkout of invoice 5001.
   *
   * `invoiceId` is a name a looser reader would take for `invoice_id`, so the link is refused
   * as unreadable before the invoice is even compared.
   */
  it('refuses a link for another invoice that also carries a looser invoiceId name', () => {
    const arrived =
      `${RETURN_URL}?invoiceId=5001&success=1&invoice_id=4000` +
      '&invoice_status=PAID&signature=c2lnbmF0dXJl';

    const result = resolveReturn(arrived, { expectedInvoiceId: 5001 });

    expect(result.status).toBe(CheckoutStatus.NotPaid);
    expect(result.code).toBe(CheckoutResultCode.UnreadableReturnLink);
  });

  it('refuses a paid link that names a different number', () => {
    const result = resolveReturn(`${RETURN_URL}?success=1&invoice_id=4513`, {
      expectedInvoiceId: 4512,
    });

    expect(result.status).toBe(CheckoutStatus.NotPaid);
    expect(result.message).toMatch(/different invoice/i);
  });

  it('refuses a paid link that names a different invoice', () => {
    const result = resolveReturn(`${RETURN_URL}?success=1&invoice_id=INV-OTHER`, {
      expectedInvoiceId: 'INV-1',
    });

    expect(result.status).toBe(CheckoutStatus.NotPaid);
    expect(result.message).toMatch(/different invoice/i);
  });

  it('refuses a paid link that names no invoice at all', () => {
    const result = resolveReturn(`${RETURN_URL}?success=1`, { expectedInvoiceId: 'INV-1' });

    expect(result.status).toBe(CheckoutStatus.NotPaid);
  });

  it('takes a link at its word when no invoice was supplied to bind to', () => {
    expect(resolveReturn(`${RETURN_URL}?success=1&invoice_id=INV-9`, {}).status).toBe(
      CheckoutStatus.Paid,
    );
  });

  it('leaves a decline alone rather than rewriting the reason the payer was given', () => {
    const result = resolveReturn(`${RETURN_URL}?success=0&message=Card+declined`, {
      expectedInvoiceId: 'INV-1',
    });

    expect(result.status).toBe(CheckoutStatus.NotPaid);
    expect(result.message).toBe('Card declined');
  });
});

describe('invoiceBoundToSession', () => {
  it('uses the invoice the app named', () => {
    expect(invoiceBoundToSession('INV-1', 7001)).toBe('INV-1');
  });

  it('uses the session invoice when the app named none', () => {
    expect(invoiceBoundToSession(undefined, 7001)).toBe(7001);
    expect(invoiceBoundToSession(undefined, 'INV-7')).toBe('INV-7');
  });

  it('binds nothing when neither names an invoice anything can read', () => {
    expect(invoiceBoundToSession(undefined, undefined)).toBeUndefined();
    expect(invoiceBoundToSession(undefined, '')).toBeUndefined();
    expect(invoiceBoundToSession(undefined, 1.5)).toBeUndefined();
  });
});
