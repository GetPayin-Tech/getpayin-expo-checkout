import type { CheckoutResult } from '../types';
import { resultOfLeaving, withAnswer } from './paymentSheetState';
import type { PaymentSheetState, SheetFlags } from './paymentSheetState';
import type { PaymentSheetStrings } from './sheetStrings';

/** What {@link startPause} needs from the view that is showing the sheet. */
export interface PauseSteps {
  /** Updates the sheet's flags, as a state setter does. */
  readonly setFlags: (update: (was: SheetFlags) => SheetFlags) => void;

  /** Shows the payer the payment went through. */
  readonly showDone: () => void;

  /** Ends the sheet with its answer. */
  readonly settle: (result: CheckoutResult) => void;

  /** Runs `run` after `ms` milliseconds, and returns what cancels it. */
  readonly later: (run: () => void, ms: number) => ReturnType<typeof setTimeout>;
}

/**
 * Starts the pause in which the sheet says the payment went through, then closes it.
 *
 * The answer is in hand before anything is shown: it is recorded in the flags first, so a
 * payer who closes the sheet during the pause, or a provider that goes away in it, gets
 * that answer back and not an unconfirmed one. The sheet then settles with the same result
 * once `pause` is up. Returns the timer, for the view to cancel when it goes away.
 */
export function startPause(
  result: CheckoutResult,
  pause: number,
  steps: PauseSteps,
): ReturnType<typeof setTimeout> {
  steps.setFlags((was) => withAnswer(was, result));
  steps.showDone();

  return steps.later(() => steps.settle(result), pause);
}

/**
 * Tells a host what leaving the sheet means right now, if it asked.
 *
 * A host that can go away with the sheet open has to answer for it, so it is handed a
 * function that reads `state` as it was when this was called.
 */
export function reportLeaving(
  onLeavingChange: ((leave: () => CheckoutResult) => void) | undefined,
  state: PaymentSheetState,
  strings: PaymentSheetStrings | undefined,
): void {
  onLeavingChange?.(() => resultOfLeaving(state, strings));
}
