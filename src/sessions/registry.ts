import type { PaymentSheetConfiguration } from '../sheet/paymentSheetConfiguration';
import type { CheckoutPresenter, CheckoutResult } from '../types';

let current: CheckoutPresenter | undefined;

/** Registers the mounted provider as the one that draws in-app checkouts. */
export function registerPresenter(presenter: CheckoutPresenter): void {
  current = presenter;
}

/** Clears `presenter`, if it is still the registered one. */
export function unregisterPresenter(presenter: CheckoutPresenter): void {
  if (current === presenter) {
    current = undefined;
  }
}

/** The mounted provider's presenter, or `undefined` when no provider is mounted. */
export function getPresenter(): CheckoutPresenter | undefined {
  return current;
}

/** Presents one payment sheet and resolves once the payment ends. */
export type SheetPresenter = (configuration: PaymentSheetConfiguration) => Promise<CheckoutResult>;

let sheet: SheetPresenter | undefined;

/** Registers the mounted provider as the one that draws the payment sheet. */
export function registerSheetPresenter(presenter: SheetPresenter): void {
  sheet = presenter;
}

/** Clears `presenter`, if it is still the registered one. */
export function unregisterSheetPresenter(presenter: SheetPresenter): void {
  if (sheet === presenter) {
    sheet = undefined;
  }
}

/** The mounted provider's sheet presenter, or `undefined` when none is mounted. */
export function getSheetPresenter(): SheetPresenter | undefined {
  return sheet;
}
