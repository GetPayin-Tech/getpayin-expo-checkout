import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';

import { CheckoutResultCode, CheckoutStatus } from '../types';
import type { CheckoutResult } from '../types';
import { formatAmount } from '../sheet/amount';
import { billingDetailsFor, emptyBillingFields, isBillingCompleteFor } from '../sheet/billingForm';
import type { BillingFields } from '../sheet/billingForm';
import type { CardFieldsController } from '../sheet/cardFieldsController';
import type { CardFieldsSnapshot } from '../sheet/cardFieldsSnapshot';
import { emptySnapshot } from '../sheet/cardFieldsSnapshot';
import { OUTDATED_PAGE_MESSAGE } from '../sheet/fieldsPage';
import type { FieldsError, FieldsEvent, FieldsPayment } from '../sheet/fieldsProtocol';
import { resultFromPayment } from '../sheet/fieldsProtocol';
import { FieldsFailure } from '../sheet/fieldsSession';
import {
  canPayByCard,
  emptySheetState,
  isSettling,
  pendingResult,
  resolveHeldFailure,
  resultOfLeaving,
  savedCardWouldBeSecond,
  unconfirmedResult,
  verdictForFailure,
  verdictForResult,
  verdictForSavedCard,
  verdictForWalletFailure,
  walletShown,
} from '../sheet/paymentSheetState';
import type { PaymentSheetState } from '../sheet/paymentSheetState';
import { cardBrandLabel, hasCardExpired } from '../sheet/savedCard';
import type { SavedCard, SavedCardAuthentication } from '../sheet/savedCard';
import { sheetStrings } from '../sheet/sheetStrings';
import { sheetStyle } from '../sheet/sheetStyle';
import { BillingFormView } from './BillingFormView';
import { CardBox } from './CardBox';
import { GetPayInCheckoutView } from './GetPayInCheckoutView';
import { WalletButton } from './WalletButton';
import type { PaymentSheetConfiguration } from '../sheet/paymentSheetConfiguration';

/** Which screen of the sheet the payer is on. */
type Screen = 'methods' | 'newCard' | 'stepUp' | 'done';

/** How tall the issuer's check is drawn for a saved card, which it needs room for. */
const STEP_UP_HEIGHT = 520;

/**
 * How long a tap on the wallet button counts as the payer reaching for the wallet.
 *
 * The app going away is read together with it: a payer who pulls down a notification,
 * takes a call or switches apps to copy a card number has not opened a wallet.
 */
const WALLET_TOUCH_WINDOW = 10_000;

/**
 * How long the sheet holds still after the payer comes back from a wallet.
 *
 * A wallet's charge starts a few seconds after its own sheet closes, and the page cannot
 * see that sheet at all. A payer who came back without paying is let go after this, so
 * they are not stranded; a wallet slower than this can still charge, which is why a saved
 * card stays off for the rest of the sheet.
 */
const WALLET_GRACE = 15_000;

/** How long the sheet says the payment went through before it closes. */
const DEFAULT_SUCCESS_PAUSE = 1_200;

/** Everything the sheet knows that the card box does not. */
type SheetFlags = Omit<PaymentSheetState, 'card'>;

/** A sheet that has just opened, before the box has said anything. */
function sheetFlags(): SheetFlags {
  const { card, ...flags } = emptySheetState(emptySnapshot());

  void card;

  return flags;
}

/** What the sheet is given: one payment, and where to send its answer. */
export interface PaymentSheetViewProps {
  /** Everything this run of the sheet needs. */
  readonly configuration: PaymentSheetConfiguration;

  /** Called once, with the outcome, when the payment ends. */
  readonly onComplete: (result: CheckoutResult) => void;

  /** Called when the sheet gives up and the payer should go to the hosted checkout. */
  readonly onHandOver?: (error: FieldsError) => void;
}

/**
 * The payment sheet: a wallet, the payer's saved cards, and a card form.
 *
 * Everything but the card box and the wallet button is drawn here; those two are web
 * views because the gateway has to render the card fields and GetPayIn has to render the
 * wallet. What the sheet shows and what it reports are decided by `paymentSheetState`,
 * which holds every rule about what is in flight and what leaving means.
 */
export function PaymentSheetView(props: PaymentSheetViewProps): React.JSX.Element {
  const { configuration: config, onComplete, onHandOver } = props;
  const words = sheetStrings(config.strings);
  const look = sheetStyle(config.style);

  const [screen, setScreen] = useState<Screen>('methods');
  const [card, setCard] = useState<CardFieldsSnapshot>(emptySnapshot);
  const [flags, setFlags] = useState<SheetFlags>(sheetFlags);
  const [billing, setBilling] = useState<BillingFields>(() =>
    emptyBillingFields(config.billingCountry),
  );
  const [error, setError] = useState<string | undefined>(undefined);
  const [stepUp, setStepUp] = useState<SavedCardAuthentication | undefined>(undefined);

  const box = useRef<CardFieldsController>(null);
  const finished = useRef(false);

  /** A failure kept while another payment was in flight, for once that one has ended. */
  const heldFailure = useRef<FieldsError | undefined>(undefined);

  /** True while a tap on the wallet button is recent enough to mean the wallet opened. */
  const walletTouched = useRef(false);
  const touchWindow = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const walletRelease = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const closing = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(
    () => () => {
      clearTimeout(touchWindow.current);
      clearTimeout(walletRelease.current);
      clearTimeout(closing.current);
    },
    [],
  );
  const latest = useRef({ onComplete, onHandOver });

  useEffect(() => {
    latest.current = { onComplete, onHandOver };
  });

  const state = useMemo<PaymentSheetState>(() => ({ ...flags, card }), [flags, card]);

  const failureOptions = useMemo(
    () => ({
      ...(config.strings === undefined ? {} : { strings: config.strings }),
      ...(config.fallBackToHostedCheckout === undefined
        ? {}
        : { fallBackToHostedCheckout: config.fallBackToHostedCheckout }),
    }),
    [config.strings, config.fallBackToHostedCheckout],
  );

  /** The sheet's state as of the latest render, for a callback that outlives the one it was made in. */
  const stateNow = useRef(state);

  useEffect(() => {
    stateNow.current = state;
  });

  /** Ends the sheet once, with what it knows. */
  const settle = useCallback((result: CheckoutResult) => {
    if (finished.current) {
      return;
    }

    finished.current = true;
    latest.current.onComplete(result);
  }, []);

  /**
   * Shows the payer the payment went through, then closes.
   *
   * A sheet that vanishes the instant the gateway answers leaves them wondering whether
   * it did. The answer is already in hand, so nothing here can change it.
   */
  const settleAfterSaying = useCallback(
    (result: CheckoutResult, pause: number) => {
      if (finished.current) {
        return;
      }

      setScreen('done');
      closing.current = setTimeout(() => settle(result), pause);
    },
    [settle],
  );

  /**
   * Acts on a card-box failure kept while another payment was in flight.
   *
   * Only now that that payment has ended without paying: the box was not what the payer
   * was paying with, and a handover offered mid-charge would free the sheet.
   */
  const takeHeldFailure = useCallback(() => {
    const held = heldFailure.current;

    heldFailure.current = undefined;

    if (held === undefined || finished.current) {
      return;
    }

    const resolution = resolveHeldFailure(stateNow.current, held, failureOptions);

    if (resolution === undefined) {
      return;
    }

    if (resolution.handOver !== undefined) {
      latest.current.onHandOver?.(resolution.handOver);
    }

    settle(resolution.result);
  }, [settle, failureOptions]);

  const act = useCallback(
    (verdict: ReturnType<typeof verdictForResult>, onRetry: (message: string) => void): void => {
      switch (verdict.act) {
        case 'settle': {
          const pause = config.successPause ?? DEFAULT_SUCCESS_PAUSE;

          if (verdict.result.status === CheckoutStatus.Paid && pause > 0) {
            settleAfterSaying(verdict.result, pause);

            return;
          }

          settle(verdict.result);

          return;
        }
        case 'retry':
          onRetry(verdict.message);
          takeHeldFailure();

          return;
        case 'hold':
          heldFailure.current = verdict.error;

          return;
        case 'stepUp':
          setError(undefined);
          setStepUp(verdict.authentication);
          setScreen('stepUp');

          return;
        case 'handOver':
          latest.current.onHandOver?.(verdict.error);
          settle({
            status: CheckoutStatus.NotPaid,
            code: CheckoutResultCode.CheckoutUnavailable,
            message: verdict.error.message ?? words.unavailable,
          });

          return;
        default:
          return;
      }
    },
    [config.successPause, settle, settleAfterSaying, takeHeldFailure, words.unavailable],
  );

  /**
   * Notes that the payer tapped the wallet button, for a while.
   *
   * The tap and the app going away are read together: either alone says nothing.
   */
  const onWalletTapped = useCallback(() => {
    walletTouched.current = true;
    clearTimeout(touchWindow.current);
    touchWindow.current = setTimeout(() => {
      walletTouched.current = false;
    }, WALLET_TOUCH_WINDOW);
  }, []);

  const onPayment = useCallback(
    (payment: FieldsPayment) => {
      const result = resultFromPayment(payment, config.expectedInvoiceId, {
        ...(config.expectedReturnState === undefined
          ? {}
          : { expectedReturnState: config.expectedReturnState }),
        ...(config.strings === undefined ? {} : { strings: config.strings }),
      });

      act(verdictForResult(state, result, config.strings), setError);
    },
    [act, config.expectedInvoiceId, config.expectedReturnState, config.strings, state],
  );

  const onFailure = useCallback(
    (failure: FieldsError) => {
      act(verdictForFailure(state, failure, failureOptions), setError);
    },
    [act, failureOptions, state],
  );

  const onEvent = useCallback((event: FieldsEvent) => config.onDiagnostic?.(event.type), [config]);

  const payByCard = useCallback(() => {
    setError(undefined);
    box.current?.pay(
      config.collectBillingAddress === true
        ? billingDetailsFor(billing, card.cardholderName)
        : { ...(card.cardholderName === undefined ? {} : { name: card.cardholderName }) },
    );
  }, [billing, card.cardholderName, config.collectBillingAddress]);

  const chargeSaved = useCallback(
    async (saved: SavedCard) => {
      const charge = config.chargeSavedCard;

      if (charge === undefined || savedCardWouldBeSecond(state)) {
        return;
      }

      setFlags((was) => ({ ...was, chargingSavedCard: true }));

      try {
        const answer = await charge(saved);
        const verdict = verdictForSavedCard(
          { ...state, chargingSavedCard: false },
          answer,
          config.strings,
        );

        if (verdict.act !== 'stepUp') {
          setFlags((was) => ({ ...was, chargingSavedCard: false }));
        }

        act(verdict, setError);
      } catch {
        /*
         * The integrator's own call to their own server. Their server may have charged the
         * card and then lost the answer, so this is never offered as a decline: "try
         * another card" is how one payment becomes two.
         */
        setFlags((was) => ({ ...was, chargingSavedCard: false }));
        settle(unconfirmedResult(config.strings));
      }
    },
    [act, config.chargeSavedCard, config.strings, settle, state],
  );

  /**
   * Takes what the issuer's check for a saved card ended with.
   *
   * The charge is no longer in flight, and the answer is read as any saved card's is.
   */
  const onStepUpComplete = useCallback(
    (result: CheckoutResult) => {
      setStepUp(undefined);
      setScreen('methods');
      setFlags((was) => ({ ...was, chargingSavedCard: false }));
      act(
        verdictForResult({ ...state, chargingSavedCard: false }, result, config.strings),
        setError,
      );
    },
    [act, config.strings, state],
  );

  const wallet = walletShown(state, Platform.OS, config.wallets ?? []);

  /**
   * Holds the sheet while the payer is in the wallet's own sheet, and for a while after.
   *
   * Any state but active counts as leaving, as it does for the browser checkout: Android
   * pauses the app behind Google Pay, iOS makes it inactive behind Apple Pay. It counts as
   * the wallet only on the screen that shows one, and only right after a touch on its
   * button, so a payer who pulls down a notification or takes a call is held by nothing
   * and can still cancel.
   *
   * Coming back starts the grace period rather than ending the hold, because a wallet's
   * charge goes out a few seconds after its own sheet closes.
   */
  useEffect(() => {
    const watch = AppState.addEventListener('change', (next) => {
      if (finished.current) {
        return;
      }

      if (next !== 'active') {
        if (
          screen !== 'methods' ||
          wallet === undefined ||
          flags.walletCharging ||
          !walletTouched.current
        ) {
          return;
        }

        clearTimeout(walletRelease.current);
        setError(undefined);
        setFlags((was) => ({ ...was, walletOpen: true, walletUnanswered: true }));

        return;
      }

      if (!flags.walletOpen) {
        return;
      }

      clearTimeout(walletRelease.current);
      walletRelease.current = setTimeout(() => {
        /*
         * The payer is back and nothing was charged, so the sheet is theirs again —
         * unless a charge nobody was holding for came in while they were away. That one
         * can still go through, and anything started now would be a second payment.
         */
        setFlags((was) => {
          if (was.walletStray) {
            settle(unconfirmedResult(config.strings));
          }

          return { ...was, walletOpen: false };
        });
      }, WALLET_GRACE);
    });

    return () => watch.remove();
  }, [screen, wallet, flags.walletCharging, flags.walletOpen, config.strings, settle]);

  const canPay = canPayByCard(state, {
    ...(config.keepTheCard === undefined ? {} : { keepTheCard: config.keepTheCard }),
    billingIsComplete:
      config.collectBillingAddress !== true || isBillingCompleteFor(billing, card.cardholderName),
  });

  const amount =
    card.amountMinor === undefined || card.currency === undefined
      ? (config.amountLabel ?? words.pay)
      : `${words.pay} ${formatAmount(card.amountMinor, card.currency)}`;

  return (
    <View style={[styles.sheet, { backgroundColor: look.background }]}>
      <View style={styles.header}>
        <Text style={[styles.title, { color: look.text }]}>
          {screen === 'newCard' ? words.addNewCard : words.selectCard}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={words.close}
          onPress={() => settle(resultOfLeaving(state, config.strings))}
        >
          <Text style={[styles.close, { color: look.mutedText }]}>{words.close}</Text>
        </Pressable>
      </View>

      {screen === 'stepUp' && stepUp !== undefined ? (
        <View style={{ height: STEP_UP_HEIGHT }}>
          <GetPayInCheckoutView
            checkoutUrl={stepUp.stepUpUrl}
            returnUrl={config.returnUrl}
            expectedInvoiceId={stepUp.invoiceId}
            {...(stepUp.returnState === undefined
              ? {}
              : { expectedReturnState: stepUp.returnState })}
            onComplete={onStepUpComplete}
            onLoadError={setError}
          />
        </View>
      ) : null}

      {screen === 'stepUp' && error !== undefined ? (
        <Text style={[styles.hint, { color: look.danger }]}>{error}</Text>
      ) : null}

      {screen === 'done' ? (
        <View style={styles.done}>
          <Text style={[styles.doneText, { color: look.text }]}>{words.paymentComplete}</Text>
        </View>
      ) : null}

      <ScrollView keyboardShouldPersistTaps="handled">
        {screen === 'methods' ? (
          <View style={styles.rows}>
            {error === undefined ? null : (
              <Text style={[styles.hint, { color: look.danger }]}>{error}</Text>
            )}

            {wallet === undefined ? null : (
              <WalletButton
                session={config.session}
                pageUrl={config.fieldsPageUrl}
                {...(config.fieldsPageHeaders === undefined
                  ? {}
                  : { pageHeaders: config.fieldsPageHeaders })}
                wallet={wallet}
                returnUrl={config.returnUrl}
                {...(config.expectedInvoiceId === undefined
                  ? {}
                  : { expectedInvoiceId: config.expectedInvoiceId })}
                {...(config.expectedReturnState === undefined
                  ? {}
                  : { expectedReturnState: config.expectedReturnState })}
                {...(config.ownSchemes === undefined ? {} : { ownSchemes: config.ownSchemes })}
                height={look.rowHeight}
                onComplete={(result) =>
                  act(verdictForResult(state, result, config.strings), setError)
                }
                onPending={() =>
                  act(
                    verdictForResult(state, pendingResult(config.strings), config.strings),
                    setError,
                  )
                }
                onCharging={() => setFlags((was) => ({ ...was, walletCharging: true }))}
                onChargingAfterLeaving={() => setFlags((was) => ({ ...was, walletStray: true }))}
                onOutdated={() =>
                  act(
                    verdictForWalletFailure(
                      state,
                      {
                        type: 'error',
                        failure: FieldsFailure.PageOutdated,
                        message: OUTDATED_PAGE_MESSAGE,
                      },
                      failureOptions,
                    ),
                    setError,
                  )
                }
                onPaused={() =>
                  act(
                    verdictForWalletFailure(
                      state,
                      { type: 'error', failure: FieldsFailure.CardAcceptancePaused },
                      failureOptions,
                    ),
                    setError,
                  )
                }
                onUnavailable={() => setFlags((was) => ({ ...was, walletUnavailable: true }))}
                onChallenge={(showing) => setFlags((was) => ({ ...was, walletChallenge: showing }))}
                onTapped={onWalletTapped}
              />
            )}

            {(config.savedCards ?? []).map((saved) => (
              <Pressable
                key={saved.id}
                accessibilityRole="button"
                disabled={savedCardWouldBeSecond(state) || hasCardExpired(saved)}
                onPress={() => void chargeSaved(saved)}
                style={[
                  styles.row,
                  {
                    borderColor: look.border,
                    borderRadius: look.radius,
                    height: look.rowHeight,
                  },
                ]}
              >
                <Text style={[styles.rowText, { color: look.text }]}>
                  {saved.label ?? `${cardBrandLabel(saved.brand)} ···· ${saved.last4}`}
                </Text>
                {hasCardExpired(saved) ? (
                  <Text style={[styles.hint, { color: look.danger }]}>{words.expired}</Text>
                ) : null}
              </Pressable>
            ))}

            <Pressable
              accessibilityRole="button"
              disabled={isSettling(state)}
              onPress={() => setScreen('newCard')}
              style={[
                styles.row,
                { borderColor: look.border, borderRadius: look.radius, height: look.rowHeight },
              ]}
            >
              <Text style={[styles.rowText, { color: look.text }]}>{words.newCard}</Text>
            </Pressable>
          </View>
        ) : null}

        {screen === 'newCard' ? (
          <View style={styles.rows}>
            <Text style={[styles.label, { color: look.mutedText }]}>{words.cardInformation}</Text>
            <CardBox
              session={config.session}
              pageUrl={config.fieldsPageUrl}
              {...(config.fieldsPageHeaders === undefined
                ? {}
                : { pageHeaders: config.fieldsPageHeaders })}
              collectsBilling={config.collectBillingAddress === true}
              keepsTheCard={config.keepTheCard === true}
              {...(config.style === undefined ? {} : { sheetStyle: config.style })}
              {...(config.strings === undefined ? {} : { strings: config.strings })}
              height={cardBoxHeight(look.rowHeight, config, card.consentHeight)}
              onChange={setCard}
              onReady={(ready) => {
                box.current = ready;
              }}
              onPayment={onPayment}
              onFailure={onFailure}
              onEvent={onEvent}
            />

            {config.collectBillingAddress === true ? (
              <>
                <Text style={[styles.label, { color: look.mutedText }]}>
                  {words.billingAddress}
                </Text>
                <BillingFormView
                  fields={billing}
                  onChange={setBilling}
                  {...(config.billingCountries === undefined
                    ? {}
                    : { countries: config.billingCountries })}
                  {...(config.style === undefined ? {} : { style: config.style })}
                  {...(config.strings === undefined ? {} : { strings: config.strings })}
                />
              </>
            ) : null}

            {error === undefined ? null : (
              <Text style={[styles.hint, { color: look.danger }]}>{error}</Text>
            )}

            <Pressable
              accessibilityRole="button"
              disabled={!canPay}
              onPress={payByCard}
              style={[
                styles.pay,
                {
                  backgroundColor: canPay ? look.accent : look.border,
                  borderRadius: look.radius,
                  height: look.rowHeight,
                },
              ]}
            >
              {isSettling(state) ? (
                <ActivityIndicator color={look.accentText} />
              ) : (
                <Text style={[styles.payText, { color: look.accentText }]}>{amount}</Text>
              )}
            </Pressable>
          </View>
        ) : null}
      </ScrollView>
    </View>
  );
}

/**
 * How tall the card box is drawn.
 *
 * Its rows are the sheet's own height, except the consent row, which GetPayIn frames and
 * words: it reports its own height, and the box grows by whatever it grew by.
 */
function cardBoxHeight(
  rowHeight: number,
  config: PaymentSheetConfiguration,
  consentHeight: number,
): number {
  const rows =
    (config.collectBillingAddress === true ? 3 : 2) + (config.keepTheCard === true ? 1 : 0);
  const grown = consentHeight > rowHeight ? consentHeight - rowHeight : 0;

  return rows * rowHeight + grown + rows + 1;
}

const styles = StyleSheet.create({
  close: { fontSize: 16 },
  done: { alignItems: 'center', paddingBottom: 32, paddingTop: 8 },
  doneText: { fontSize: 17, fontWeight: '600' },
  header: {
    alignItems: 'center',
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  hint: { fontSize: 13, paddingHorizontal: 4 },
  label: { fontSize: 13, paddingHorizontal: 4 },
  pay: { alignItems: 'center', justifyContent: 'center', marginTop: 4 },
  payText: { fontSize: 16, fontWeight: '600' },
  row: {
    alignItems: 'center',
    borderWidth: 1,
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
  },
  rowText: { fontSize: 16 },
  rows: { gap: 8, paddingBottom: 24, paddingHorizontal: 16 },
  sheet: { maxHeight: '90%', width: '100%' },
  title: { fontSize: 17, fontWeight: '600' },
});
