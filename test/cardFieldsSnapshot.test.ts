import { describe, expect, it } from 'vitest';

import {
  CONSENT_FIELD,
  applyFieldsEvent,
  emptySnapshot,
  hasConsent,
  isSnapshotComplete,
  withMessage,
} from '../src/sheet/cardFieldsSnapshot';
import type { CardFieldsSnapshot } from '../src/sheet/cardFieldsSnapshot';
import { FieldsFailure } from '../src/sheet/fieldsSession';

/** The box after the payer has filled in everything the gateway holds. */
function filled(): CardFieldsSnapshot {
  return ['number', 'securityCode', 'expiry'].reduce(
    (snapshot, field) =>
      applyFieldsEvent(snapshot, {
        type: 'change',
        field,
        valid: true,
        empty: false,
        couldBeValid: true,
      }),
    applyFieldsEvent(emptySnapshot(), { type: 'ready', amountMinor: 9742, currency: 'USD' }),
  );
}

describe('a box nothing has happened to', () => {
  it('is not live, not charging and holds nothing', () => {
    expect(emptySnapshot().ready).toBe(false);
    expect(isSnapshotComplete(emptySnapshot())).toBe(false);
    expect(hasConsent(emptySnapshot())).toBe(false);
  });

  /** One box reaching into the starting state would leave the next one holding its fields. */
  it('is a new box every time', () => {
    (emptySnapshot().valid as Set<string>).add('number');

    expect(emptySnapshot().valid.size).toBe(0);
  });
});

describe('isSnapshotComplete', () => {
  it('needs every field the gateway holds, and a live box', () => {
    expect(isSnapshotComplete(filled())).toBe(true);
  });

  /** A box that is not live has nothing to charge, however full it looks. */
  it('is false before the gateway has priced the payment', () => {
    const typed = applyFieldsEvent(emptySnapshot(), {
      type: 'change',
      field: 'number',
      valid: true,
      empty: false,
      couldBeValid: true,
    });

    expect(typed.ready).toBe(false);
    expect(isSnapshotComplete(typed)).toBe(false);
  });

  it('is false again once a field stops being usable', () => {
    const corrected = applyFieldsEvent(filled(), {
      type: 'change',
      field: 'expiry',
      valid: false,
      empty: false,
      couldBeValid: true,
    });

    expect(isSnapshotComplete(corrected)).toBe(false);
  });
});

describe('the name on the card', () => {
  it('counts only once it splits in two', () => {
    const half = applyFieldsEvent(filled(), {
      type: 'change',
      field: 'name',
      valid: true,
      empty: false,
      couldBeValid: true,
      value: 'Ada',
    });

    expect(half.valid.has('name')).toBe(false);
    expect(half.cardholderName).toBe('Ada');

    const whole = applyFieldsEvent(half, {
      type: 'change',
      field: 'name',
      valid: true,
      empty: false,
      couldBeValid: true,
      value: 'Ada Lovelace',
    });

    expect(whole.valid.has('name')).toBe(true);
    expect(whole.cardholderName).toBe('Ada Lovelace');
  });

  /** Nothing would keep the old name, which the charge would still be billed to. */
  it('becomes empty text when the payer clears it', () => {
    const named = applyFieldsEvent(emptySnapshot(), {
      type: 'change',
      field: 'name',
      valid: true,
      empty: false,
      couldBeValid: true,
      value: 'Ada Lovelace',
    });
    const cleared = applyFieldsEvent(named, {
      type: 'change',
      field: 'name',
      valid: false,
      empty: true,
      couldBeValid: true,
    });

    expect(cleared.cardholderName).toBe('');
    expect(cleared.valid.has('name')).toBe(false);
  });
});

describe('the message the payer is shown', () => {
  it('is cleared by a correction, and left alone by an empty field', () => {
    const refused = withMessage(filled(), 'Card declined');

    const corrected = applyFieldsEvent(refused, {
      type: 'change',
      field: 'number',
      valid: false,
      empty: false,
      couldBeValid: true,
    });

    expect(corrected.errorMessage).toBeUndefined();

    const emptied = applyFieldsEvent(refused, {
      type: 'change',
      field: 'number',
      valid: false,
      empty: true,
      couldBeValid: true,
    });

    expect(emptied.errorMessage).toBe('Card declined');
  });
});

describe('a charge running', () => {
  /** Asking the issuer charges nothing, so an abandoned challenge is still retryable. */
  it('is not started by 3-D Secure, and the challenge takes the screen', () => {
    const setup = applyFieldsEvent(filled(), { type: 'authenticating', stage: 'setup' });

    expect(setup.charging).toBe(true);
    expect(setup.authenticating).toBe(false);
    expect(setup.chargeStarted).toBe(false);

    const challenge = applyFieldsEvent(setup, { type: 'authenticating', stage: 'challenge' });

    expect(challenge.authenticating).toBe(true);
  });

  it('is started once the gateway has the charge', () => {
    const charging = applyFieldsEvent(filled(), { type: 'charging' });

    expect(charging.charging).toBe(true);
    expect(charging.chargeStarted).toBe(true);
  });

  /** A payment is an answer either way; a failure is the answer going missing. */
  it('is cleared by a payment and left standing by a failure', () => {
    const charging = applyFieldsEvent(filled(), { type: 'charging' });

    const paid = applyFieldsEvent(charging, { type: 'payment', success: false });

    expect(paid.charging).toBe(false);
    expect(paid.chargeStarted).toBe(false);

    const failed = applyFieldsEvent(charging, {
      type: 'error',
      failure: FieldsFailure.CardInvalid,
      message: 'Bad card',
    });

    expect(failed.charging).toBe(false);
    expect(failed.chargeStarted).toBe(true);
    expect(failed.errorMessage).toBe('Bad card');
  });
});

describe('the consent row', () => {
  it('is agreed to only once the page says so', () => {
    const ticked = applyFieldsEvent(filled(), {
      type: 'change',
      field: CONSENT_FIELD,
      valid: true,
      empty: false,
      couldBeValid: true,
    });

    expect(hasConsent(ticked)).toBe(true);
  });

  it('reports its own height, which the sheet cannot work out', () => {
    expect(applyFieldsEvent(filled(), { type: 'consentheight', pixels: 96 }).consentHeight).toBe(
      96,
    );
  });
});

describe('an event about something other than the box', () => {
  it('hands the same snapshot back', () => {
    const snapshot = filled();

    expect(applyFieldsEvent(snapshot, { type: 'walletready', paymentTypes: [] })).toBe(snapshot);
    expect(applyFieldsEvent(snapshot, { type: 'walleterror' })).toBe(snapshot);
  });
});
