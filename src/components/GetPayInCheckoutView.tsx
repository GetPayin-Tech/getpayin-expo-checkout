import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Platform, StyleSheet, View } from 'react-native';
import { WebView } from 'react-native-webview';
import type { WebViewNavigation } from 'react-native-webview';

import { readIntentTargets } from '../core/intentLink';
import { fallbackText } from '../core/text';
import { linkForLog } from '../core/url';
import type { GetPayInCheckoutViewProps } from '../types';
import { hostAppSchemes } from '../webview/appSchemes';
import { buildCheckoutSource } from '../webview/checkoutSource';
import type { CheckoutSource } from '../webview/checkoutSource';
import { openExternalLink } from '../webview/externalLink';
import { createNavigationHandler } from '../webview/navigationHandler';
import type { NavigationRequest } from '../webview/navigationHandler';
import { isInterruptedLoad, isPageHttpFailure } from '../webview/loadFailure';
import { buildCheckoutWebViewProps } from '../webview/platformProps';
import { toNavigationRequest } from '../webview/topFrame';

/**
 * The two failure events, as the web view reports them.
 *
 * `react-native-webview` does not re-export its event types from the package root, and
 * only two fields decide anything here: the code a stopped load carries, and the address
 * an HTTP error was for.
 */
type LoadErrorEvent = { readonly nativeEvent: { readonly code?: number } };

type HttpErrorEvent = { readonly nativeEvent: { readonly url?: string } };

const LOAD_FAILED = 'The checkout could not be loaded. Check the connection and try again.';
const LINK_FAILED =
  'The checkout needed another app on this phone, which could not be opened. Nothing has ' +
  'been charged.';

/**
 * The argument `onShouldStartLoadWithRequest` is called with.
 *
 * `react-native-webview` names this `ShouldStartLoadRequest` but does not re-export it from
 * the package root, and `WebViewNavigation` alone is missing `isTopFrame` — the field that
 * says whether the page or a frame inside it asked for the navigation. It is optional here
 * because Android leaves it out (see `isTopFrameRequest`).
 */
type ShouldStartLoadRequest = WebViewNavigation & { readonly isTopFrame?: boolean };

/**
 * The hosted checkout drawn in the app's own screen.
 *
 * `<GetPayInProvider>` renders this for {@link GetPayInCheckout.open}. Use it directly to
 * put the checkout in a screen of your own navigation instead of a modal.
 *
 * Nothing is injected into the page and no page-to-app messaging is registered, because
 * WebKit turns Apple Pay off on any page the host app has added scripts to.
 *
 * An unusable `checkoutUrl`, `returnUrl`, `expectedInvoiceId` or `expectedReturnState` is
 * reported through `onLoadError` rather than thrown (see `buildCheckoutSource`). They arrive
 * from a server at runtime, and a bad one should not take the screen down with it.
 *
 * The fallback state holds the page an `intent:` link named for when no app took it, once
 * nothing has. The web view navigates by its source, so a fallback is loaded by holding it
 * here rather than by calling the view. It is kept with the checkout it was named in, and a
 * new checkout starts on its own page: a bank's fallback belongs to the payment it came from,
 * not to the next one.
 *
 * The latest ref holds everything the navigation handler reads when a navigation happens
 * rather than while rendering, so a fresh inline callback or a changed message does not
 * rebuild it.
 *
 * The session is one object per checkout, which is what the navigation handler is keyed to.
 *
 * The active ref is built on first use per checkout, not during render, and kept until the
 * checkout changes. The handler completes at most once, so it has to be rebuilt when the
 * checkout changes and must NOT be rebuilt merely because the caller passed a fresh inline
 * `onComplete`: that would reset the latch and report one payment twice. The callbacks
 * therefore reach it through a ref, which is read when a navigation happens rather than while
 * rendering.
 *
 * The handToPhone callback hands a URL to the phone, or for an `intent:` link, the app it
 * names, then its page. No app answers to `intent:` as written, so it is read the way Chrome
 * reads it, under the same rules as every other link. What the phone cannot open is shown to
 * the payer. The phone answers later. By then the app may have swapped in another checkout,
 * or taken this one away, and this bank's page belongs to neither: it is loaded only into the
 * checkout it came from, while that one is still on screen.
 *
 * The loaded ref is true until the page has finished loading once, which an HTTP error is
 * read against.
 *
 * The reportLoadFailure callback shows the payer the page could not be loaded, and says the
 * page has stopped loading.
 *
 * The handleError callback treats a resource error as the page failing only when it is the
 * page's own. A sub-frame that fails, such as an analytics beacon on the issuer's 3-D Secure
 * page, does not take a working checkout down with it. A load the web view stopped because
 * another replaced it is not a failure at all: one bank redirect does that to another during
 * a challenge, and reading it as a failure would put an error over a payment that is still
 * going.
 *
 * The handleHttpError callback treats an HTTP error as one the page makes for every request
 * it sends. The status of some third-party script must not blank out a checkout that loaded,
 * so only an error carrying the page's own address, or, where the platform names none, one
 * that arrives before the page has ever finished, is the page refusing to load.
 */
export function GetPayInCheckoutView(props: GetPayInCheckoutViewProps): React.JSX.Element {
  const {
    checkoutUrl,
    returnUrl,
    expectedInvoiceId,
    expectedReturnState,
    loadErrorMessage,
    linkErrorMessage,
    onComplete,
    onLoadError,
    onPageLoaded,
    onPassedOver,
  } = props;
  const [loading, setLoading] = useState(true);

  const [fallback, setFallback] = useState<
    { readonly session: CheckoutSource; readonly page: string } | undefined
  >(undefined);

  const latest = useRef({
    onComplete,
    onLoadError,
    onPageLoaded,
    onPassedOver,
    loadErrorMessage,
    linkErrorMessage,
  });

  useEffect(() => {
    latest.current = {
      onComplete,
      onLoadError,
      onPageLoaded,
      onPassedOver,
      loadErrorMessage,
      linkErrorMessage,
    };
  }, [onComplete, onLoadError, onPageLoaded, onPassedOver, loadErrorMessage, linkErrorMessage]);

  const session = useMemo<CheckoutSource>(
    () => buildCheckoutSource(checkoutUrl, returnUrl, expectedInvoiceId, expectedReturnState),
    [checkoutUrl, returnUrl, expectedInvoiceId, expectedReturnState],
  );

  const platformProps = useMemo(() => buildCheckoutWebViewProps(Platform.OS), []);
  const ownSchemes = useMemo(() => hostAppSchemes(), []);

  useEffect(() => {
    if (session.error !== undefined) {
      latest.current.onLoadError?.(
        fallbackText(latest.current.loadErrorMessage, LOAD_FAILED),
        session.error,
      );
    }
  }, [session]);

  const active = useRef<
    { session: CheckoutSource; handler: (request: NavigationRequest) => boolean } | undefined
  >(undefined);

  const handToPhone = useCallback(
    (url: string, forSession: CheckoutSource): void => {
      const intent = readIntentTargets(url, {
        returnUrl: forSession.returnUrl,
        ownSchemes,
        isTopFrame: true,
      });
      const target = intent === undefined ? url : intent.app;
      const page = intent?.web;

      const unopened = (): void => {
        if (active.current?.session !== forSession) {
          return;
        }

        if (page !== undefined) {
          setFallback({ session: forSession, page });

          return;
        }

        latest.current.onLoadError?.(
          fallbackText(latest.current.linkErrorMessage, LINK_FAILED),
          `The phone could not open a link to ${linkForLog(url)}.`,
        );
      };

      if (target === undefined) {
        unopened();

        return;
      }

      openExternalLink(target, unopened);
    },
    [ownSchemes],
  );

  const handleNavigation = useCallback(
    (request: ShouldStartLoadRequest) => {
      const navigation = toNavigationRequest(request, Platform.OS);
      const current = active.current;

      if (current === undefined || current.session !== session) {
        const handler = createNavigationHandler({
          returnUrl: session.returnUrl,
          ...(session.expectedInvoiceId === undefined
            ? {}
            : { expectedInvoiceId: session.expectedInvoiceId }),
          ...(session.expectedReturnState === undefined
            ? {}
            : { expectedReturnState: session.expectedReturnState }),
          ownSchemes,
          onComplete: (result) => latest.current.onComplete(result),
          onPassedOver: () => latest.current.onPassedOver?.(),
          onExternal: (url) => handToPhone(url, session),
        });

        active.current = { session, handler };

        return handler(navigation);
      }

      return current.handler(navigation);
    },
    [session, ownSchemes, handToPhone],
  );

  const loaded = useRef(false);

  const handleLoadEnd = useCallback(() => {
    setLoading(false);
    loaded.current = true;
    latest.current.onPageLoaded?.();
  }, []);

  const reportLoadFailure = useCallback(() => {
    setLoading(false);
    loaded.current = true;
    latest.current.onPageLoaded?.();
    latest.current.onLoadError?.(fallbackText(latest.current.loadErrorMessage, LOAD_FAILED));
  }, []);

  const handleError = useCallback(
    (event: LoadErrorEvent) => {
      if (isInterruptedLoad(event.nativeEvent.code)) {
        return;
      }

      reportLoadFailure();
    },
    [reportLoadFailure],
  );

  const handleHttpError = useCallback(
    (event: HttpErrorEvent) => {
      const failedUrl = event.nativeEvent.url;

      if (
        !isPageHttpFailure({
          ...(failedUrl === undefined ? {} : { failedUrl }),
          pageUrl: session.uri,
          beforeFirstPage: !loaded.current,
        })
      ) {
        return;
      }

      reportLoadFailure();
    },
    [reportLoadFailure, session.uri],
  );

  return (
    <View style={styles.container}>
      <WebView
        {...platformProps}
        source={{ uri: fallback?.session === session ? fallback.page : session.uri }}
        onShouldStartLoadWithRequest={handleNavigation}
        onLoadEnd={handleLoadEnd}
        onError={handleError}
        onHttpError={handleHttpError}
        style={styles.webView}
      />
      {loading ? (
        <View style={styles.loading} pointerEvents="none">
          <ActivityIndicator size="large" />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#ffffff',
  },
  webView: {
    flex: 1,
    backgroundColor: '#ffffff',
  },
  loading: {
    ...StyleSheet.absoluteFill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#ffffff',
  },
});
