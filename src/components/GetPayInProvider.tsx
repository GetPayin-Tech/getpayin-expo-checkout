import { useCallback, useEffect, useMemo, useState } from 'react';
import { Modal, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
// Not React Native's own SafeAreaView: that one is deprecated since 0.81 and only pads on
// iOS. On Android with edge-to-edge (always on for Expo 54 apps on Android 16) the modal
// draws under the status bar, so the top bar and its Close button need this padding.
// The modal gets its own SafeAreaProvider: on the old architecture the iOS view applies no
// padding at all unless a provider sits above it inside the same native view tree, and
// the app's own provider, if any, is outside the modal. It is handed initialWindowMetrics
// because the provider renders no children at all until insets arrive, and inside a modal
// there is no parent provider to inherit them from: without it the first frame of the
// checkout is an empty white screen with no top bar and no way out of it on iOS.
import {
  SafeAreaProvider,
  SafeAreaView,
  initialWindowMetrics,
} from 'react-native-safe-area-context';

import { createDeferred } from '../core/deferred';
import { fallbackText } from '../core/text';
import {
  registerPresenter,
  registerSheetPresenter,
  unregisterPresenter,
  unregisterSheetPresenter,
} from '../sessions/registry';
import { createSessionHost } from '../sessions/sessionHost';
import type { PaymentSheetConfiguration } from '../sheet/paymentSheetConfiguration';
import { createMountLink, createPresenterLink } from '../sheet/presenterLink';
import { createSheetSlot } from '../sheet/sheetSlot';
import type { CheckoutRequest, CheckoutResult, GetPayInProviderProps } from '../types';
import { GetPayInCheckoutView } from './GetPayInCheckoutView';
import { PaymentSheetView } from './PaymentSheetView';

const DEFAULT_TITLE = 'Secure checkout';
const DEFAULT_CLOSE_LABEL = 'Close';
const DEFAULT_CLOSE_ACCESSIBILITY_LABEL = 'Close checkout';

/*
 * Only the top and bottom edges are padded. The top is what keeps the bar clear of the
 * status bar, and the bottom keeps the checkout's own pay button clear of the Android
 * navigation bar and the iOS home indicator. The sides are left to the page, so a checkout
 * in landscape keeps the full width it was designed for.
 */
const SAFE_AREA_EDGES = ['top', 'bottom'] as const;

/** The sheet sits at the bottom, so only that edge needs keeping clear. */
const SHEET_EDGES = ['bottom'] as const;

/**
 * Hosts the in-app checkout screen.
 *
 * Mount it once at the root of the app, above the navigation. It draws the checkout in a
 * full-screen modal with the app's own top bar, which is what keeps the browser's own bar
 * off the payer's screen, and it is what {@link GetPayInCheckout.open} needs in order to
 * present anything.
 *
 * A checkout that cannot load would otherwise be a blank modal, and with `headerShown` off
 * there is no way out of it on iOS, where a modal has no hardware back button. The session
 * would never settle: the `open()` promise would stay pending and the guard would report
 * busy for the rest of the process, so every later checkout would be refused. The failure
 * therefore always carries its own way out.
 *
 * The payment sheet is its own modal, over whatever the app is showing, so a payment can be
 * taken without leaving the screen the payer was on. It cannot be dismissed by a drag or by
 * Back: a charge the gateway already has must not be swiped away, and the sheet's own Close
 * says what leaving means.
 *
 * The presenter link registers the hosted checkout's presenter, and closes an open checkout
 * once the provider is really gone. The close waits a microtask, as the sheet's does, so an
 * effect that React sets up again straight away, as StrictMode does, or as an `<Activity>`
 * does when it is shown again within the same turn, does not close a checkout that is still
 * on screen, a saved card's challenge included. An `<Activity>` that stays hidden longer
 * counts as gone, and closes it.
 *
 * The sheet state is the payment sheet this provider is showing, and what it answers to.
 *
 * The slot holds who the open sheet answers to, kept outside the sheet's state so that a
 * provider that unmounts with the sheet open can still answer it.
 *
 * The sheet presenter link registers the sheet presenter, and when the provider unmounts
 * with a sheet open, answers it with what leaving would give, so the caller's promise
 * settles and the checkout guard is released, and takes the sheet away so that showing the
 * provider again does not bring back a view nobody is waiting on. The answer waits a
 * microtask, so an effect that React sets up again straight away, as StrictMode does, or as
 * an `<Activity>` does when it is shown again within the same turn, does not answer a sheet
 * that is still on screen.
 *
 * The watchLeaving callback keeps what leaving the open sheet means, for an unmount that has
 * to answer for it.
 *
 * The closeSheet callback answers the sheet's caller once, and takes the sheet away. Only the
 * sheet with `key` is answered and taken away: a late answer from a view that was abandoned
 * must not settle one opened after it.
 *
 * The reportLoadError callback shows the failure, and lets the host decide what a close means
 * after it.
 */
export function GetPayInProvider({ children }: GetPayInProviderProps): React.JSX.Element {
  const [request, setRequest] = useState<CheckoutRequest | undefined>(undefined);
  const [loadError, setLoadError] = useState<string | undefined>(undefined);

  const host = useMemo(
    () =>
      createSessionHost((next) => {
        setLoadError(undefined);
        setRequest(next);
      }),
    [],
  );

  const hostLink = useMemo(
    () =>
      createMountLink(
        { register: registerPresenter, unregister: unregisterPresenter },
        host.dispose,
      ),
    [host],
  );

  useEffect(() => hostLink(host.present), [hostLink, host]);

  const [sheet, setSheet] = useState<
    | {
        readonly key: number;
        readonly configuration: PaymentSheetConfiguration;
        readonly answer: (result: CheckoutResult) => void;
      }
    | undefined
  >(undefined);

  const [slot] = useState(createSheetSlot);

  const present = useCallback(
    async (configuration: PaymentSheetConfiguration): Promise<CheckoutResult> => {
      const pending = createDeferred<CheckoutResult>();

      const key = slot.open(pending.resolve);

      setSheet({ key, configuration, answer: pending.resolve });

      return pending.promise;
    },
    [slot],
  );

  const presenterLink = useMemo(
    () =>
      createPresenterLink(
        slot,
        { register: registerSheetPresenter, unregister: unregisterSheetPresenter },
        () => setSheet(undefined),
      ),
    [slot],
  );

  useEffect(() => presenterLink(present), [presenterLink, present]);

  const watchLeaving = useCallback(
    (leave: () => CheckoutResult) => {
      slot.watchLeaving(leave);
    },
    [slot],
  );

  const closeSheet = useCallback(
    (result: CheckoutResult, key: number) => {
      slot.close(result, key);
      setSheet((open) => {
        if (open?.key !== key) {
          return open;
        }

        open.answer(result);

        return undefined;
      });
    },
    [slot],
  );

  const cancel = useCallback(() => host.cancel(), [host]);

  const dismissAfterFailure = useCallback(() => host.cancel(loadError), [host, loadError]);

  const reportLoadError = useCallback(
    (message: string) => {
      host.loadFailed();
      setLoadError(message);
    },
    [host],
  );

  const failed = loadError !== undefined;
  const headerShown = request?.options.headerShown !== false || failed;
  const closeLabel = fallbackText(request?.options.closeLabel, DEFAULT_CLOSE_LABEL);

  return (
    <>
      {children}
      <Modal
        visible={request !== undefined}
        animationType="slide"
        presentationStyle="fullScreen"
        onRequestClose={cancel}
      >
        <SafeAreaProvider initialMetrics={initialWindowMetrics}>
          <SafeAreaView style={styles.screen} edges={SAFE_AREA_EDGES}>
            {headerShown ? (
              <View style={styles.header}>
                <Text style={styles.title} numberOfLines={1}>
                  {request?.options.title ?? DEFAULT_TITLE}
                </Text>
                <Pressable
                  onPress={failed ? dismissAfterFailure : cancel}
                  accessibilityRole="button"
                  accessibilityLabel={fallbackText(
                    request?.options.closeLabel,
                    DEFAULT_CLOSE_ACCESSIBILITY_LABEL,
                  )}
                  hitSlop={12}
                  style={styles.closeButton}
                >
                  <Text style={styles.closeLabel}>{closeLabel}</Text>
                </Pressable>
              </View>
            ) : null}
            {failed ? (
              <View style={styles.failure}>
                <Text style={styles.failureText}>{loadError}</Text>
              </View>
            ) : null}
            {request && !failed ? (
              <GetPayInCheckoutView
                checkoutUrl={request.checkoutUrl}
                returnUrl={request.options.returnUrl}
                {...(request.options.expectedInvoiceId === undefined
                  ? {}
                  : { expectedInvoiceId: request.options.expectedInvoiceId })}
                {...(request.options.expectedReturnState === undefined
                  ? {}
                  : { expectedReturnState: request.options.expectedReturnState })}
                {...(request.options.loadErrorMessage === undefined
                  ? {}
                  : { loadErrorMessage: request.options.loadErrorMessage })}
                {...(request.options.linkErrorMessage === undefined
                  ? {}
                  : { linkErrorMessage: request.options.linkErrorMessage })}
                onComplete={host.finish}
                onLoadError={reportLoadError}
                onPageLoaded={host.pageLoaded}
                onPassedOver={host.holdUnconfirmed}
              />
            ) : null}
          </SafeAreaView>
        </SafeAreaProvider>
      </Modal>

      <Modal
        visible={sheet !== undefined}
        animationType="slide"
        transparent
        onRequestClose={() => undefined}
      >
        <SafeAreaProvider initialMetrics={initialWindowMetrics}>
          <View style={styles.sheetBackdrop}>
            <SafeAreaView edges={SHEET_EDGES} style={styles.sheetHolder}>
              {sheet === undefined ? null : (
                <PaymentSheetView
                  key={sheet.key}
                  configuration={sheet.configuration}
                  onComplete={(result) => closeSheet(result, sheet.key)}
                  onLeavingChange={watchLeaving}
                  {...(sheet.configuration.onHandover === undefined
                    ? {}
                    : { onHandOver: sheet.configuration.onHandover })}
                />
              )}
            </SafeAreaView>
          </View>
        </SafeAreaProvider>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  sheetBackdrop: {
    backgroundColor: '#00000066',
    flex: 1,
    justifyContent: 'flex-end',
  },
  sheetHolder: {
    backgroundColor: '#ffffff',
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    overflow: 'hidden',
  },
  screen: {
    flex: 1,
    backgroundColor: '#ffffff',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    height: Platform.OS === 'ios' ? 48 : 56,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#e2e2e6',
  },
  title: {
    flexShrink: 1,
    fontSize: 17,
    fontWeight: '600',
    color: '#111114',
  },
  closeButton: {
    paddingLeft: 16,
  },
  closeLabel: {
    fontSize: 16,
    color: '#0a67ff',
  },
  failure: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 32,
  },
  failureText: {
    fontSize: 15,
    lineHeight: 22,
    textAlign: 'center',
    color: '#5c5c63',
  },
});
