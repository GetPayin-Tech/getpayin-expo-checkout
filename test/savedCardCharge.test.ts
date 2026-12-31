import { describe, expect, it } from 'vitest';

import { SessionGuard } from '../src/core/sessionGuard';
import { GetPayInSessionBusyError } from '../src/errors';
import { applyFieldsEvent, emptySnapshot } from '../src/sheet/cardFieldsSnapshot';
import { emptySheetState, unconfirmedResult } from '../src/sheet/paymentSheetState';
import { holdChargingFlag, runSavedCardCharge } from '../src/sheet/savedCardCharge';
import { CheckoutResultCode, CheckoutStatus } from '../src/types';
import type { CheckoutResult } from '../src/types';

const CARD = { id: 'pm_1', last4: '4242' };

const STATE = {
  ...emptySheetState(
    applyFieldsEvent(emptySnapshot(), { type: 'ready', amountMinor: 100, currency: 'EGP' }),
  ),
  chargingSavedCard: true,
};

/** A guard held by a sheet that has not finished, and the call that frees it. */
function heldGuard(): { guard: SessionGuard; release: () => void; sheet: Promise<void> } {
  const guard = new SessionGuard();
  let release = (): void => {};
  const sheet = guard.run(() => new Promise<void>((resolve) => (release = resolve)));

  return { guard, release, sheet };
}

/**
 * The integrator's charge may open the issuer's challenge itself, and the sheet already holds
 * the one-checkout guard, so the charge runs with the sheet's place lent to that checkout.
 */
describe('a saved card’s charge', () => {
  it('hands the card to the integrator and reads what it returns', async () => {
    const seen: string[] = [];
    const { guard, release, sheet } = heldGuard();
    const verdict = await runSavedCardCharge(
      async (card) => {
        seen.push(card.id);

        return { status: CheckoutStatus.Paid, invoiceId: '9' };
      },
      CARD,
      STATE,
      undefined,
      guard,
    );

    expect(seen).toEqual(['pm_1']);
    expect(verdict).toEqual({
      act: 'settle',
      result: { status: CheckoutStatus.Paid, invoiceId: '9' },
    });
    release();
    await sheet;
  });

  it('lets the integrator open one checkout from inside the charge', async () => {
    const { guard, release, sheet } = heldGuard();
    const verdict = await runSavedCardCharge(
      async () => guard.run(async (): Promise<CheckoutResult> => ({ status: 'paid' })),
      CARD,
      STATE,
      undefined,
      guard,
    );

    expect(verdict).toMatchObject({ act: 'settle', result: { status: CheckoutStatus.Paid } });
    expect(guard.busy).toBe(true);
    release();
    await sheet;
    expect(guard.busy).toBe(false);
  });

  it('still refuses a checkout opened once the charge has answered', async () => {
    const { guard, release, sheet } = heldGuard();

    await runSavedCardCharge(async () => ({ status: 'paid' }), CARD, STATE, undefined, guard);
    await expect(guard.run(async () => 'later')).rejects.toBeInstanceOf(GetPayInSessionBusyError);
    release();
    await sheet;
  });

  it('is never a decline when the integrator’s call rejects', async () => {
    const { guard, release, sheet } = heldGuard();
    const verdict = await runSavedCardCharge(
      async () => {
        throw new Error('network went away');
      },
      CARD,
      STATE,
      undefined,
      guard,
    );

    expect(verdict).toEqual({ act: 'settle', result: unconfirmedResult() });
    release();
    await sheet;
  });

  it('is never a decline when the integrator’s call throws before it returns a promise', async () => {
    const { guard, release, sheet } = heldGuard();
    const verdict = await runSavedCardCharge(
      () => {
        throw new Error('boom');
      },
      CARD,
      STATE,
      undefined,
      guard,
    );

    expect(verdict).toMatchObject({
      result: { status: CheckoutStatus.NotPaid, code: CheckoutResultCode.OutcomeUnknown },
    });
    release();
    await sheet;
  });

  it('says a rejection in the words the integrator gave the sheet', async () => {
    const { guard, release, sheet } = heldGuard();
    const verdict = await runSavedCardCharge(
      async () => {
        throw new Error('x');
      },
      CARD,
      STATE,
      { outcomeUnknown: 'Ask.' },
      guard,
    );

    expect(verdict).toMatchObject({ result: { message: 'Ask.' } });
    release();
    await sheet;
  });

  it('reports a challenge the payer closed as outcome_unknown', async () => {
    const { guard, release, sheet } = heldGuard();
    const verdict = await runSavedCardCharge(
      async () => guard.run(async (): Promise<CheckoutResult> => ({ status: 'cancelled' })),
      CARD,
      STATE,
      undefined,
      guard,
    );

    expect(verdict).toEqual({ act: 'settle', result: unconfirmedResult() });
    release();
    await sheet;
  });
});

/**
 * The flag that keeps the payer from paying another way has to cover the issuer's challenge
 * too, since that is part of the charge, and has to be down before the verdict is acted on.
 */
describe('the flag held while a saved card is charged', () => {
  it('stays up through the challenge checkout and comes down with the verdict', async () => {
    const { guard, release, sheet } = heldGuard();
    const seen: boolean[] = [];
    let flag = false;
    let finishChallenge = (): void => {};
    let challengeUp = (): void => {};
    const up = new Promise<void>((resolve) => (challengeUp = resolve));
    const charging = holdChargingFlag(
      (charging) => {
        flag = charging;
        seen.push(charging);
      },
      () =>
        runSavedCardCharge(
          () =>
            guard.run(
              () =>
                new Promise<CheckoutResult>((resolve) => {
                  challengeUp();
                  finishChallenge = () => resolve({ status: CheckoutStatus.Paid, invoiceId: '9' });
                }),
            ),
          CARD,
          STATE,
          undefined,
          guard,
        ),
    );

    await up;
    expect(flag).toBe(true);
    finishChallenge();

    await expect(charging).resolves.toEqual({
      act: 'settle',
      result: { status: CheckoutStatus.Paid, invoiceId: '9' },
    });
    expect(flag).toBe(false);
    expect(seen).toEqual([true, false]);
    release();
    await sheet;
  });

  it('comes down when the charge rejects', async () => {
    let flag = false;

    await expect(
      holdChargingFlag(
        (charging) => (flag = charging),
        async () => {
          throw new Error('lost');
        },
      ),
    ).rejects.toThrow('lost');
    expect(flag).toBe(false);
  });
});
