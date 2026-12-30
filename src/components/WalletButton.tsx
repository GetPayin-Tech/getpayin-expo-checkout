import { useCallback, useEffect, useMemo, useRef } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import { WebView } from 'react-native-webview';
import type { WebViewNavigation } from 'react-native-webview';

import { invoiceBoundToSession } from '../core/returnUrl';
import type { CheckoutResult } from '../types';
import { walletPageUrl } from '../sheet/fieldsPage';
import type { PayLinkFieldsSession } from '../sheet/fieldsSession';
import type { PaymentWalletName } from '../sheet/savedCard';
import { WalletSurfaceController } from '../sheet/walletSurfaceController';
import { isInterruptedLoad, isPageHttpFailure } from '../webview/loadFailure';
import { buildCheckoutWebViewProps } from '../webview/platformProps';
import { toNavigationRequest } from '../webview/topFrame';

/** The argument `onShouldStartLoadWithRequest` is called with. */
type ShouldStartLoadRequest = WebViewNavigation & { readonly isTopFrame?: boolean };

/** A touch on the row, as React Native reports it. */
type TouchEvent = { readonly nativeEvent: { readonly pageX: number; readonly pageY: number } };

/** The two failure events, as the web view reports them. */
type LoadErrorEvent = { readonly nativeEvent: { readonly code?: number } };

type HttpErrorEvent = { readonly nativeEvent: { readonly url?: string } };

/** What the wallet button is given. */
export interface WalletButtonProps {
  /** The payment, as `/init` described it. */
  readonly session: PayLinkFieldsSession;

  /** The page you host on the origin registered for this integration. */
  readonly pageUrl: string;

  /** Headers the page is asked for with, for an origin that will not serve it without. */
  readonly pageHeaders?: Record<string, string>;

  /** The one wallet this payment's capture context carries. */
  readonly wallet: PaymentWalletName;

  /** The link the charge comes back to, which is what ends it. */
  readonly returnUrl: string;

  /** The invoice this payment is for, so a link naming another one is refused. */
  readonly expectedInvoiceId?: string | number;

  /** The `return_state` a return link has to carry, so a link from elsewhere is refused. */
  readonly expectedReturnState?: string;

  /** Other schemes this app answers to, refused like the return link's own. */
  readonly ownSchemes?: readonly string[];

  /** How tall the button is drawn. */
  readonly height: number;

  /** Called once, with the outcome, when the wallet charge comes back. */
  readonly onComplete: (result: CheckoutResult) => void;

  /** Called once, when the page says the wallet's charge is out and its answer is due. */
  readonly onCharging?: () => void;

  /** Called once, when the page marked its charge as the surface left the screen. */
  readonly onChargingAfterLeaving?: () => void;

  /** Called once, when the page marked its charge before it had stated any version. */
  readonly onChargingUnversioned?: () => void;

  /** Called once, when the page says the bank has not answered the wallet's charge. */
  readonly onPending?: () => void;

  /** Called once, when the page states no version, or an older one than this package speaks. */
  readonly onOutdated?: () => void;

  /** Called once, when the page says card payments are paused for this merchant. */
  readonly onPaused?: () => void;

  /** Called once, when the page says it cannot show the wallet. */
  readonly onUnavailable?: () => void;

  /** Called with whether the issuer's check is up on the wallet's own surface. */
  readonly onChallenge?: (showing: boolean) => void;

  /**
   * Called when the payer taps the button, which is the most this side can tell.
   *
   * The row is a web view: the tap that opens the wallet happens inside it, where nothing
   * out here can see it. A pointer that goes down and comes up without travelling is the
   * whole signal there is, and the sheet reads it together with the app going away — a
   * payer who scrolls, or who takes a call, has not opened a wallet.
   */
  readonly onTapped?: () => void;
}

/** How far a pointer may travel and still count as a tap on the wallet button. */
const TAP_SLOP = 18;

/**
 * The wallet button, rendered by GetPayIn inside a web view that is **never scripted**.
 *
 * It looks like one more row on the sheet and behaves like one, but it cannot be one: a
 * wallet sheet opens only from a real tap on the wallet's own button, and WebKit turns
 * Apple Pay off on any page the host app has added scripts to. So this surface injects
 * nothing, registers no message handler, and is told what to do through the fragment of
 * the address it loads. It answers the only way an unscripted page can — by navigating —
 * and every one of those navigations is judged by its controller.
 *
 * Keep it mounted until `onComplete`. A surface that leaves ends its page, and a charge
 * its page had already marked is reported to `onChargingAfterLeaving` instead.
 *
 * `latest` holds everything the controller reads when it is called, rather than when it is
 * built. The page carries the client token in its fragment, which a browser never sends to
 * a server, and it is spent on one payment within the hour. There is one surface per
 * payment: a surface that goes ends its page, because the web view outlives the view, and a
 * wallet charge it was still preparing would otherwise go out seconds later with nobody
 * holding for it. `touchFrom` is where a touch went down, until it is lifted or cancelled.
 *
 * The loaded flag is true once the page has finished loading, which an HTTP error is read
 * against.
 *
 * A load the web view stopped is not a wallet that cannot be shown. Only the page's own status
 * says the wallet cannot be shown.
 */
export function WalletButton(props: WalletButtonProps): React.JSX.Element {
  const { height, pageHeaders, session, pageUrl, wallet, returnUrl, expectedReturnState } = props;
  const expectedInvoiceId = invoiceBoundToSession(props.expectedInvoiceId, session.invoiceId);
  const surface = useRef<WalletSurfaceController>(null);

  const loaded = useRef(false);

  const latest = useRef(props);

  useEffect(() => {
    latest.current = props;
  });

  const platformProps = useMemo(() => buildCheckoutWebViewProps(Platform.OS), []);

  const uri = useMemo(
    () =>
      walletPageUrl({
        pageUrl,
        clientToken: session.clientToken,
        wallets: [wallet],
        sdkUrl: session.sdkUrl,
      }),
    [pageUrl, session, wallet],
  );

  useEffect(() => {
    const controller = new WalletSurfaceController({
      session,
      returnUrl,
      ...(expectedInvoiceId === undefined ? {} : { expectedInvoiceId }),
      ...(expectedReturnState === undefined ? {} : { expectedReturnState }),
      ownSchemes: latest.current.ownSchemes ?? [],
      onComplete: (result) => latest.current.onComplete(result),
      onCharging: () => latest.current.onCharging?.(),
      onChargingAfterLeaving: () => latest.current.onChargingAfterLeaving?.(),
      onChargingUnversioned: () => latest.current.onChargingUnversioned?.(),
      onPending: () => latest.current.onPending?.(),
      onOutdated: () => latest.current.onOutdated?.(),
      onPaused: () => latest.current.onPaused?.(),
      onUnavailable: () => latest.current.onUnavailable?.(),
      onChallenge: (showing) => latest.current.onChallenge?.(showing),
    });

    surface.current = controller;

    return () => {
      controller.stop();
      surface.current = null;
    };
  }, [session, returnUrl, expectedInvoiceId, expectedReturnState]);

  const handleNavigation = useCallback((request: ShouldStartLoadRequest) => {
    const navigation = toNavigationRequest(request, Platform.OS);

    return surface.current?.mayNavigateTo(navigation.url, navigation.isTopFrame) ?? false;
  }, []);

  const handleUrlChange = useCallback(
    (event: WebViewNavigation) => surface.current?.noticeUrl(event.url),
    [],
  );

  const handleLoadEnd = useCallback(() => {
    loaded.current = true;
    surface.current?.pageFinished();
  }, []);

  const handleError = useCallback((event: LoadErrorEvent) => {
    if (isInterruptedLoad(event.nativeEvent.code)) {
      return;
    }

    surface.current?.loadFailed();
  }, []);

  const handleHttpError = useCallback(
    (event: HttpErrorEvent) => {
      const failedUrl = event.nativeEvent.url;

      if (
        !isPageHttpFailure({
          ...(failedUrl === undefined ? {} : { failedUrl }),
          pageUrl,
          beforeFirstPage: !loaded.current,
        })
      ) {
        return;
      }

      surface.current?.loadFailed();
    },
    [pageUrl],
  );

  const touchFrom = useRef<{ readonly x: number; readonly y: number } | undefined>(undefined);

  const handleTouchStart = useCallback((event: TouchEvent) => {
    touchFrom.current = {
      x: event.nativeEvent.pageX,
      y: event.nativeEvent.pageY,
    };
  }, []);

  const handleTouchEnd = useCallback((event: TouchEvent) => {
    const from = touchFrom.current;

    touchFrom.current = undefined;

    if (from === undefined) {
      return;
    }

    const travelled = Math.hypot(
      event.nativeEvent.pageX - from.x,
      event.nativeEvent.pageY - from.y,
    );

    if (travelled > TAP_SLOP) {
      return;
    }

    latest.current.onTapped?.();
  }, []);

  const handleTouchCancel = useCallback(() => {
    touchFrom.current = undefined;
  }, []);

  return (
    <View
      style={[styles.row, { height }]}
      onTouchStart={handleTouchStart}
      onTouchEnd={handleTouchEnd}
      onTouchCancel={handleTouchCancel}
    >
      <WebView
        {...platformProps}
        source={{ uri, ...(pageHeaders === undefined ? {} : { headers: pageHeaders }) }}
        onShouldStartLoadWithRequest={handleNavigation}
        onNavigationStateChange={handleUrlChange}
        onLoadEnd={handleLoadEnd}
        onError={handleError}
        onHttpError={handleHttpError}
        style={styles.page}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  page: { backgroundColor: 'transparent', flex: 1 },
  row: { overflow: 'hidden', width: '100%' },
});
