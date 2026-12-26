import type { CheckoutResult } from '../types';
import { emptySnapshot } from './cardFieldsSnapshot';
import { emptySheetState, resultOfLeaving } from './paymentSheetState';

/**
 * The payment sheet a provider has open, and the one place that answers its caller.
 *
 * The sheet's own state lives in the view, so the view hands over what leaving means as it
 * changes. When the provider goes away with the sheet still open, nothing else would ever
 * settle the caller's promise, and the one-checkout-at-a-time guard would stay busy for the
 * rest of the process. {@link SheetSlot.abandon} answers it with what leaving would give.
 */
export interface SheetSlot {
  /** Notes that a sheet is open, and what to call to answer its caller. */
  readonly open: (answer: (result: CheckoutResult) => void) => void;

  /** Replaces what leaving the open sheet means right now. */
  readonly watchLeaving: (leave: () => CheckoutResult) => void;

  /** Answers the open sheet's caller with `result`, once. Does nothing when none is open. */
  readonly close: (result: CheckoutResult) => void;

  /** Answers the open sheet's caller with what leaving means now, if a sheet is open. */
  readonly abandon: () => void;
}

/** Creates a {@link SheetSlot} with no sheet open. */
export function createSheetSlot(): SheetSlot {
  let answer: ((result: CheckoutResult) => void) | undefined;
  let leave: (() => CheckoutResult) | undefined;

  const close = (result: CheckoutResult): void => {
    const answering = answer;

    answer = undefined;
    leave = undefined;
    answering?.(result);
  };

  return {
    open: (next) => {
      answer = next;
      leave = undefined;
    },
    watchLeaving: (next) => {
      leave = next;
    },
    close,
    abandon: () => {
      if (answer === undefined) {
        return;
      }

      close((leave ?? (() => resultOfLeaving(emptySheetState(emptySnapshot()))))());
    },
  };
}
