import { billingToWire } from './billingDetails';
import type { FieldsEvent } from './fieldsProtocol';

/** Every field the gateway has to be holding before a card can be charged. */
const CHARGEABLE = ['number', 'securityCode', 'expiry'] as const;

/** The row the gateway writes itself, where the payer agrees to the card being kept. */
export const CONSENT_FIELD = 'consent';

/** The one field in the box the page does not have the gateway render. */
const NAME_FIELD = 'name';

/**
 * What the card box knows about itself, at one moment.
 *
 * Separate from the controller that drives the page, because what the box *is* and what it
 * *talks to* change for different reasons: this moves when the payer types, and the
 * controller moves when the web view does. Keeping them apart is what lets every rule
 * below be tested with no page, no channel and no component.
 */
export interface CardFieldsSnapshot {
  /** True once the fields are live and the gateway has priced the payment. */
  readonly ready: boolean;

  /** True while the issuer's 3-D Secure challenge is up. */
  readonly authenticating: boolean;

  /** True once the charge is running and can no longer be called off. */
  readonly charging: boolean;

  /** What will actually be charged, in hundredths whatever the currency. */
  readonly amountMinor?: number;

  /** The currency it will be charged in, once the gateway has said. */
  readonly currency?: string;

  /** The last thing worth showing the payer about the card they entered. */
  readonly errorMessage?: string;

  /**
   * The name the payer typed on the card, which the charge is billed to.
   *
   * Typed into the card box rather than beside it, because the box's rows have to line up
   * and the gateway draws two of them. It is not cardholder data in the sense the number
   * and the security code are, so the page may hand it over and the sheet may hold it.
   */
  readonly cardholderName?: string;

  /**
   * True from the moment the gateway is handed this attempt's charge until it answers.
   *
   * What the sheet needs to know when something goes wrong is not whether an attempt is
   * running but whether the charge itself left: after it did, no failure can honestly be
   * reported as nothing having been charged. Asking the issuer comes first and charges
   * nothing, so 3-D Secure does not set it, and a failed or abandoned challenge stays a
   * step the payer can retry. A payment of either kind is an answer and clears it; a
   * failure does not, because the answer is what it lost.
   */
  readonly chargeStarted: boolean;

  /** The fields holding something chargeable, by the name the page calls them. */
  readonly valid: ReadonlySet<string>;

  /**
   * How tall the consent row is on the page, once it has said.
   *
   * Zero until then, and zero for a box without one. Every other row is the height the
   * sheet asked for; this one is GetPayIn's own, and its wording wraps in some languages.
   */
  readonly consentHeight: number;
}

/**
 * A box that has not mounted yet.
 *
 * Built fresh each time rather than shared: `readonly` is a compile-time promise, and one
 * box reaching into the starting state would leave every box made afterwards holding
 * fields nobody typed into.
 */
export function emptySnapshot(): CardFieldsSnapshot {
  return {
    ready: false,
    authenticating: false,
    charging: false,
    chargeStarted: false,
    valid: new Set<string>(),
    consentHeight: 0,
  };
}

/** True when every field in the box holds something chargeable and the box is live. */
export function isSnapshotComplete(snapshot: CardFieldsSnapshot): boolean {
  return snapshot.ready && CHARGEABLE.every((field) => snapshot.valid.has(field));
}

/**
 * True once the payer has agreed to the card being kept.
 *
 * Asked separately from {@link isSnapshotComplete} because a sheet that is not keeping the
 * card has no such row, and one that is cannot charge without it.
 */
export function hasConsent(snapshot: CardFieldsSnapshot): boolean {
  return snapshot.valid.has(CONSENT_FIELD);
}

/**
 * A copy carrying `message`, or none when it is `undefined`.
 *
 * A message is set and cleared deliberately, rather than by whichever caller happened to
 * omit it.
 */
export function withMessage(
  snapshot: CardFieldsSnapshot,
  message: string | undefined,
): CardFieldsSnapshot {
  const kept: Omit<CardFieldsSnapshot, 'errorMessage'> & { errorMessage?: string } = {
    ...snapshot,
  };

  delete kept.errorMessage;

  return { ...kept, ...(message === undefined ? {} : { errorMessage: message }) };
}

/** Whether `name` is a name the charge can be billed to. */
function isAName(name: string | undefined): boolean {
  return Object.keys(billingToWire({ name })).length > 0;
}

/**
 * The box after one field changed.
 *
 * A payer who is correcting a card should not still be reading why the last one was
 * refused, so typing into a field clears the message. An empty field is not a correction
 * yet, and clearing it there would take the explanation away the moment they touched the
 * form.
 *
 * A name that arrives with no value is a name the payer cleared, so it becomes empty text
 * rather than nothing: nothing keeps the old one, which would still be billed.
 */
function fieldChanged(
  snapshot: CardFieldsSnapshot,
  change: { field: string; valid: boolean; empty: boolean; value?: string },
): CardFieldsSnapshot {
  const isName = change.field === NAME_FIELD;
  const name = isName ? (change.value?.trim() ?? '') : undefined;
  const valid = new Set(snapshot.valid);

  if (isName ? isAName(name) : change.valid) {
    valid.add(change.field);
  } else {
    valid.delete(change.field);
  }

  const changed: CardFieldsSnapshot = {
    ...snapshot,
    valid,
    ...(name === undefined ? {} : { cardholderName: name }),
  };

  return change.empty ? changed : withMessage(changed, undefined);
}

/**
 * The state a box in `snapshot` is left in by `event`.
 *
 * Pure, and the only place that decides what an event means to the box. An event that says
 * nothing about this box hands the same snapshot back, which is how the controller knows
 * there is nothing to tell its listeners about.
 */
export function applyFieldsEvent(
  snapshot: CardFieldsSnapshot,
  event: FieldsEvent,
): CardFieldsSnapshot {
  switch (event.type) {
    case 'ready': {
      const next: { -readonly [K in keyof CardFieldsSnapshot]: CardFieldsSnapshot[K] } = {
        ...snapshot,
        ready: true,
        currency: event.currency,
      };

      if (event.amountMinor === undefined) {
        delete next.amountMinor;
      } else {
        next.amountMinor = event.amountMinor;
      }

      return next;
    }
    case 'change':
      return fieldChanged(snapshot, event);
    case 'authenticating':
      return { ...snapshot, authenticating: event.stage === 'challenge', charging: true };
    case 'charging':
      return { ...snapshot, charging: true, chargeStarted: true };
    case 'payment':
      return { ...snapshot, charging: false, authenticating: false, chargeStarted: false };
    case 'error':
      return withMessage({ ...snapshot, charging: false, authenticating: false }, event.message);
    case 'consentheight':
      return { ...snapshot, consentHeight: event.pixels };
    case 'walletready':
    case 'walleterror':
      return snapshot;
  }
}
