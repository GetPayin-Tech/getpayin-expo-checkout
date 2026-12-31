import { checkoutGuard } from '../core/sessionGuard';
import type { SessionGuard } from '../core/sessionGuard';
import type { CheckoutResult } from '../types';
import { unconfirmedResult, verdictForSavedCard } from './paymentSheetState';
import type { PaymentSheetState, SheetVerdict } from './paymentSheetState';
import type { SavedCard } from './savedCard';
import type { PaymentSheetStrings } from './sheetStrings';

/**
 * Runs the integrator's `chargeSavedCard` for the card the payer picked, and says what the
 * sheet does next.
 *
 * The call runs with the sheet's place in the one-checkout-at-a-time guard lent to it, so
 * the integrator can open the issuer's challenge with `GetPayInCheckout.open` from inside it.
 *
 * A rejection is never a decline. It is the integrator's own call to their own server, which
 * may have charged the card and then lost the answer, and "try another card" is how one
 * payment becomes two: it settles as unconfirmed.
 */
export async function runSavedCardCharge(
  charge: (card: SavedCard) => Promise<CheckoutResult>,
  card: SavedCard,
  state: PaymentSheetState,
  strings?: PaymentSheetStrings,
  guard: SessionGuard = checkoutGuard,
): Promise<SheetVerdict> {
  try {
    const answer = await guard.lend(() => charge(card));

    return verdictForSavedCard({ ...state, chargingSavedCard: false }, answer, strings);
  } catch {
    return { act: 'settle', result: unconfirmedResult(strings) };
  }
}

/**
 * Keeps the sheet's `chargingSavedCard` flag up for as long as `run` is pending.
 *
 * The flag is what stops the payer paying another way while a saved card is charged, and
 * the charge includes the issuer's challenge, so it has to stay up until `run` settles, and
 * come down before the verdict is acted on, whether `run` resolves or rejects. It lives here
 * and not in the component so a test can pin its lifetime.
 */
export async function holdChargingFlag<T>(
  setCharging: (charging: boolean) => void,
  run: () => Promise<T>,
): Promise<T> {
  setCharging(true);

  try {
    return await run();
  } finally {
    setCharging(false);
  }
}
