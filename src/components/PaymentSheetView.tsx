import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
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
import type { FieldsError, FieldsEvent, FieldsPayment } from '../sheet/fieldsProtocol';
import { resultFromPayment } from '../sheet/fieldsProtocol';
import {
  canPayByCard,
  emptySheetState,
  isSettling,
  resultOfLeaving,
  savedCardWouldBeSecond,
  unconfirmedResult,
  verdictForFailure,
  verdictForResult,
  walletShown,
} from '../sheet/paymentSheetState';
import type { PaymentSheetState } from '../sheet/paymentSheetState';
import { cardBrandLabel, hasCardExpired } from '../sheet/savedCard';
import type { SavedCard } from '../sheet/savedCard';
import { sheetStrings } from '../sheet/sheetStrings';
import { sheetStyle } from '../sheet/sheetStyle';
import { BillingFormView } from './BillingFormView';
import { CardBox } from './CardBox';
import { WalletButton } from './WalletButton';
import type { PaymentSheetConfiguration } from '../sheet/paymentSheetConfiguration';

/** Which screen of the sheet the payer is on. */
type Screen = 'methods' | 'newCard';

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
 * views because the gateway has to render the card fields and PayLink has to render the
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

  const box = useRef<CardFieldsController>(null);
  const finished = useRef(false);
  const latest = useRef({ onComplete, onHandOver });

  useEffect(() => {
    latest.current = { onComplete, onHandOver };
  });

  const state = useMemo<PaymentSheetState>(() => ({ ...flags, card }), [flags, card]);

  /** Ends the sheet once, with what it knows. */
  const settle = useCallback((result: CheckoutResult) => {
    if (finished.current) {
      return;
    }

    finished.current = true;
    latest.current.onComplete(result);
  }, []);

  const act = useCallback(
    (verdict: ReturnType<typeof verdictForResult>, onRetry: (message: string) => void): void => {
      switch (verdict.act) {
        case 'settle':
          settle(verdict.result);

          return;
        case 'retry':
          onRetry(verdict.message);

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
    [settle, words.unavailable],
  );

  const onPayment = useCallback(
    (payment: FieldsPayment) => {
      const result = resultFromPayment(payment, config.expectedInvoiceId);

      act(verdictForResult(state, result, config.strings), setError);
    },
    [act, config.expectedInvoiceId, config.strings, state],
  );

  const onFailure = useCallback(
    (failure: FieldsError) => {
      act(
        verdictForFailure(state, failure, {
          ...(config.strings === undefined ? {} : { strings: config.strings }),
          ...(config.fallBackToHostedCheckout === undefined
            ? {}
            : { fallBackToHostedCheckout: config.fallBackToHostedCheckout }),
        }),
        setError,
      );
    },
    [act, config.strings, config.fallBackToHostedCheckout, state],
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
        const result = await charge(saved);

        setFlags((was) => ({ ...was, chargingSavedCard: false }));
        act(
          verdictForResult({ ...state, chargingSavedCard: false }, result, config.strings),
          setError,
        );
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

  const wallet = walletShown(state, Platform.OS, config.wallets ?? []);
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

      <ScrollView keyboardShouldPersistTaps="handled">
        {screen === 'methods' ? (
          <View style={styles.rows}>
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
                {...(config.ownSchemes === undefined ? {} : { ownSchemes: config.ownSchemes })}
                height={look.rowHeight}
                onComplete={(result) =>
                  act(verdictForResult(state, result, config.strings), setError)
                }
                onCharging={() => setFlags((was) => ({ ...was, walletCharging: true }))}
                onChargingAfterLeaving={() => setFlags((was) => ({ ...was, walletStray: true }))}
                onUnavailable={() => setFlags((was) => ({ ...was, walletUnavailable: true }))}
                onChallenge={(showing) => setFlags((was) => ({ ...was, walletChallenge: showing }))}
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
 * Its rows are the sheet's own height, except the consent row, which PayLink frames and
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
