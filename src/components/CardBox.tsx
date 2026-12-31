import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import { WebView } from 'react-native-webview';
import type { WebViewMessageEvent, WebViewNavigation, WebViewProps } from 'react-native-webview';

import { CardFieldsController } from '../sheet/cardFieldsController';
import type { CardFieldsOptions } from '../sheet/cardFieldsController';
import type { CardFieldsSnapshot } from '../sheet/cardFieldsSnapshot';
import { fieldsChannelShim } from '../sheet/fieldsChannel';
import { styleCssVariables } from '../sheet/sheetStyle';
import type { PaymentSheetStyle } from '../sheet/sheetStyle';
import { sheetStrings } from '../sheet/sheetStrings';
import type { PaymentSheetStrings } from '../sheet/sheetStrings';
import { isInterruptedLoad, isPageHttpFailure } from '../webview/loadFailure';
import { buildCheckoutWebViewProps } from '../webview/platformProps';
import { toNavigationRequest } from '../webview/topFrame';

/** The argument `onShouldStartLoadWithRequest` is called with. */
type ShouldStartLoadRequest = WebViewNavigation & { readonly isTopFrame?: boolean };

/**
 * The two failure events, as the web view reports them.
 *
 * Only two fields decide anything: the code a stopped load carries, and the address an
 * HTTP error was for.
 */
type LoadErrorEvent = { readonly nativeEvent: { readonly code?: number } };

type HttpErrorEvent = { readonly nativeEvent: { readonly url?: string } };

/** What the card page can be asked to do, which the library's own types do not expose. */
interface CardPageHandle {
  readonly injectJavaScript: (script: string) => void;
}

/**
 * The web view, typed so a ref can reach it.
 *
 * `react-native-webview` declares its export as a function component, which cannot take a
 * ref, while the component it exports is a forwardRef carrying `injectJavaScript` — the
 * one call the card box cannot work without, because every command it sends the page goes
 * through it.
 */
const CardPage = WebView as unknown as React.ComponentType<
  WebViewProps & { readonly ref?: React.Ref<CardPageHandle> }
>;

/** What the card box is given, over and above what its controller needs. */
export interface CardBoxProps extends Omit<
  CardFieldsOptions,
  'pageKey' | 'newAttempt' | 'style' | 'labels' | 'onChange'
> {
  /** Headers the page is asked for with, for an origin that will not serve it without. */
  readonly pageHeaders?: Record<string, string>;

  /** How the box is drawn, shared with the rest of the sheet. */
  readonly sheetStyle?: PaymentSheetStyle;

  /** What the box's own rows say before the payer types. */
  readonly strings?: PaymentSheetStrings;

  /** How tall the box is drawn, which the sheet works out from its rows. */
  readonly height: number;

  /** Called whenever the box's own state moved, so the sheet can draw itself again. */
  readonly onChange?: (snapshot: CardFieldsSnapshot) => void;

  /** Hands the sheet the box, so it can charge the card the payer entered. */
  readonly onReady?: (box: CardFieldsController) => void;
}

/** A code for one page or one charge: 16 random bytes, as hex. */
function newCode(): string {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));

  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * The card box: GetPayIn's card fields, inside the page the integrator hosts.
 *
 * The number and the security code are rendered by the gateway and nothing else on the
 * sheet is, so this is the one web view the sheet owns. Scripting it is deliberate and
 * safe: the page shows no wallet, and WebKit only turns Apple Pay off on a page the host
 * has scripted. The wallet lives on its own surface, which is never scripted.
 *
 * Every decision is the controller's; this only hands it what the web view reports and
 * runs what it asks for.
 *
 * The loaded flag is true once the page has finished loading, which an HTTP error is read
 * against. The latest ref holds everything the controller reads when it is called, rather
 * than when it is built.
 *
 * One controller is built per payment, once the view is there to run its commands in. It is
 * keyed to the session and the page, so a sheet handed another payment builds another box
 * rather than driving this one.
 *
 * A resource error is the box failing only when the page itself failed. A load the web view
 * stopped because another replaced it is not a failure: the SDK frames the issuer's 3-D
 * Secure step here, and one of its redirects replacing another would otherwise read as the
 * card page going away mid-payment.
 *
 * An HTTP error is one the page makes for every request it sends. Only one carrying the
 * page's own address, or, where the platform names none, one before the page has ever
 * finished, is the page refusing to load. The gateway's own frames answer for themselves.
 */
export function CardBox(props: CardBoxProps): React.JSX.Element {
  const { session, pageUrl, collectsBilling, keepsTheCard } = props;
  const { pageHeaders, sheetStyle, strings, height, onChange, onReady, ...options } = props;
  const view = useRef<CardPageHandle>(null);

  const loaded = useRef(false);
  const address = useRef<string | undefined>(undefined);
  const box = useRef<CardFieldsController>(null);
  const [pageKey] = useState(newCode);

  const latest = useRef({ ...options, sheetStyle, strings, onChange, onReady });

  useEffect(() => {
    latest.current = { ...options, sheetStyle, strings, onChange, onReady };
  });

  const platformProps = useMemo(() => buildCheckoutWebViewProps(Platform.OS), []);

  useEffect(() => {
    const words = sheetStrings(latest.current.strings);
    const controller = new CardFieldsController(
      {
        session: latest.current.session,
        pageUrl: latest.current.pageUrl,
        ...(latest.current.collectsBilling === undefined
          ? {}
          : { collectsBilling: latest.current.collectsBilling }),
        ...(latest.current.keepsTheCard === undefined
          ? {}
          : { keepsTheCard: latest.current.keepsTheCard }),
        pageKey,
        newAttempt: newCode,
        style: styleCssVariables(latest.current.sheetStyle),
        labels: {
          nameOnCard: words.nameOnCard,
          cardNumber: words.cardNumber,
          expiry: words.expiry,
          securityCode: words.securityCode,
        },
        onChange: (snapshot) => latest.current.onChange?.(snapshot),
        onPayment: (payment) => latest.current.onPayment?.(payment),
        onFailure: (error) => latest.current.onFailure?.(error),
        onEvent: (event) => latest.current.onEvent?.(event),
        onRefused: (note) => latest.current.onRefused?.(note),
      },
      {
        run: (script) => {
          const live = view.current;

          if (live === null) {
            return false;
          }

          live.injectJavaScript(script);

          return true;
        },
        address: () => address.current,
      },
    );

    box.current = controller;
    latest.current.onReady?.(controller);

    return () => {
      controller.dispose();
      box.current = null;
    };
  }, [pageKey, session, pageUrl, collectsBilling, keepsTheCard]);

  const handleMessage = useCallback(
    (event: WebViewMessageEvent) => box.current?.receive(event.nativeEvent.data),
    [],
  );

  const handleNavigation = useCallback((request: ShouldStartLoadRequest) => {
    const navigation = toNavigationRequest(request, Platform.OS);

    return box.current?.mayNavigateTo(navigation.url, navigation.isTopFrame) ?? false;
  }, []);

  const handleLoadStart = useCallback(() => box.current?.pageLoading(), []);

  const handleLoadEnd = useCallback((event: { nativeEvent: { url?: string } }) => {
    loaded.current = true;
    address.current = event.nativeEvent.url ?? address.current;
    box.current?.pageFinished();
  }, []);

  const handleNavigationState = useCallback((state: { url?: string }) => {
    address.current = state.url ?? address.current;
  }, []);

  const handleError = useCallback((event: LoadErrorEvent) => {
    if (isInterruptedLoad(event.nativeEvent.code)) {
      return;
    }

    box.current?.pageNotLoaded('The card page could not be loaded.');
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

      box.current?.pageNotLoaded('The card page could not be loaded.');
    },
    [pageUrl],
  );

  return (
    <View style={[styles.box, { height }]}>
      <CardPage
        {...platformProps}
        ref={view}
        source={{
          uri: pageUrl,
          ...(pageHeaders === undefined ? {} : { headers: pageHeaders }),
        }}
        injectedJavaScriptBeforeContentLoaded={fieldsChannelShim()}
        onMessage={handleMessage}
        onShouldStartLoadWithRequest={handleNavigation}
        onLoadStart={handleLoadStart}
        onLoadEnd={handleLoadEnd}
        onNavigationStateChange={handleNavigationState}
        onError={handleError}
        onHttpError={handleHttpError}
        style={styles.page}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  box: { overflow: 'hidden', width: '100%' },
  page: { backgroundColor: 'transparent', flex: 1 },
});
