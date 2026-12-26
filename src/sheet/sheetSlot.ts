import { GetPayInSessionBusyError } from '../errors';
import { CLOSED_BY_UNMOUNT } from '../sessions/sessionHost';
import { CheckoutStatus } from '../types';
import type { CheckoutResult } from '../types';
import { emptySnapshot } from './cardFieldsSnapshot';
import { emptySheetState, resultOfLeaving } from './paymentSheetState';

/**
 * The payment sheet a provider has open, and the one place that answers its caller.
 *
 * The sheet's own state lives in the view, so the view hands over what leaving means as it
 * changes. When the provider goes away with the sheet still open, nothing else would ever
 * settle the caller's promise, and the one-checkout-at-a-time guard would stay busy for the
 * rest of the process. {@link SheetSlot.abandon} answers it with what leaving would give,
 * and a cancelled answer then says the provider was unmounted, as the hosted checkout's does,
 * because the payer did not close anything.
 */
export interface SheetSlot {
  /**
   * Notes that a sheet is open, and what to call to answer its caller.
   *
   * Returns a number no earlier sheet had, for a view to be keyed by: two sheets shown one
   * after the other in the same render would otherwise reuse the first one's view, state
   * and all.
   *
   * @throws {GetPayInSessionBusyError} when a sheet is already open. The open sheet is left
   *   as it was: a second one would take its place and the first caller would never be
   *   answered, which a saved card's charge can cause by opening a sheet while it runs.
   */
  readonly open: (answer: (result: CheckoutResult) => void) => number;

  /** Replaces what leaving the open sheet means right now. */
  readonly watchLeaving: (leave: () => CheckoutResult) => void;

  /**
   * Answers the open sheet's caller with `result`, once. Does nothing when none is open.
   *
   * With a `key`, only the sheet that `open` gave that number to is answered: a late
   * answer from a view that was abandoned must not settle a sheet opened after it.
   */
  readonly close: (result: CheckoutResult, key?: number) => void;

  /** Answers the open sheet's caller with what leaving means now, if a sheet is open. */
  readonly abandon: () => void;
}

/** Creates a {@link SheetSlot} with no sheet open. */
export function createSheetSlot(): SheetSlot {
  let answer: ((result: CheckoutResult) => void) | undefined;
  let leave: (() => CheckoutResult) | undefined;
  let opened = 0;

  const close = (result: CheckoutResult, key?: number): void => {
    if (key !== undefined && key !== opened) {
      return;
    }

    const answering = answer;

    answer = undefined;
    leave = undefined;
    answering?.(result);
  };

  return {
    open: (next) => {
      if (answer !== undefined) {
        throw new GetPayInSessionBusyError();
      }

      answer = next;
      leave = undefined;
      opened += 1;

      return opened;
    },
    watchLeaving: (next) => {
      leave = next;
    },
    close,
    abandon: () => {
      if (answer === undefined) {
        return;
      }

      const result = (leave ?? (() => resultOfLeaving(emptySheetState(emptySnapshot()))))();

      close(
        result.status === CheckoutStatus.Cancelled
          ? { ...result, message: CLOSED_BY_UNMOUNT }
          : result,
      );
    },
  };
}
