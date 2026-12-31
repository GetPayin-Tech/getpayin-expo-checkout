# Changelog

All notable changes to this package are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the package follows
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.3.0] - 2026-12-25

### Breaking

- `CheckoutResultCode` has three new values: `wrong_return_state`, `payment_pending` and
  `card_acceptance_paused`. A `switch` over `result.code` that is exhaustive, or that treats
  every code it does not know as "check the invoice", needs a case for each. Of the three,
  `card_acceptance_paused` is the only one where nothing was charged.
- `FieldsFailure` has three new values: `payment_pending`, `payment_refused` and
  `card_acceptance_paused`. Before, each was read as `unknown`, which handed the payer to
  the hosted checkout. Now `payment_pending` and `card_acceptance_paused` end the sheet
  without a hand-over (`sendsPayerToHostedCheckout` is false for both, and
  `isFatalFieldsFailure` is true for both), and `payment_refused` is a retry on the same form.
- A charge the bank has not answered is no longer reported as a decline the payer can retry.
  The fields page now forwards `pending`, and the sheet ends with `payment_pending` and
  tells the payer not to pay again. Host the new `docs/paylink-fields.html`: a page copied
  from 0.2.0 never sends it, so the sheet cannot tell. A wallet payment held the same way
  ends the same way.
- The fields page states its protocol version. The card page sends `pageVersion` on `ready`
  and on every payment says whether the bank answered (`pending`, `false` included), and
  the wallet page writes `paylink-page-2` on its own address as soon as it has its token.
  A host that sees no version, or an older one, refuses the page before any charge, on the
  card form and on the wallet button, so a page copied from 0.2.0 is not trusted to read a
  held payment as a decline. The one exception is a wallet page that marks its charge in the
  4 seconds the button waits for a version: it is not refused, a paid answer from it is
  reported as paid, and any other answer ends the sheet as `outcome_unknown`. The app sees `checkout_unavailable`, with
  `onHandover(error).failure === 'page_outdated'` when the fallback is on and nothing
  handed over when it is off, or `outcome_unknown` when a wallet the payer opened or a
  charge already went out. A payment message without `pending` is refused the same way,
  and the sheet ends `outcome_unknown` because the charge was sent. Host the new
  `docs/paylink-fields.html`. `FIELDS_PAGE_VERSION` and `WALLET_PAGE_FRAGMENT_PREFIX` are
  exported, and `FieldsReady` has an optional `pageVersion`.
- The return link reader now also reads `state` and `external_reference`. A return link
  whose own query carries a name that folds onto either of them, such as `State`, `STATE`
  or `externalReference`, reads as `unreadable_return_link`, as `Success` and `invoiceId`
  already did. Rename any query parameter of your own on the return link that looks like
  one of the read names.
- `WalletSurfaceController` reads two new marks, `paylink-pending` and `paylink-paused`, off
  the wallet page's address, and only off the origin the integration registered: a mark on
  any other address is ignored. The wallet page you host has to be the 0.3.0 one for a held
  wallet payment to be reported, and for a merchant whose card payments are paused to end
  the sheet as `card_acceptance_paused` instead of leaving the wallet button up. A paused
  answer after the page marked its charge is read too, since the refusal comes before any
  charge is made. `WalletButtonProps` and `WalletSurfaceOptions` have three new optional
  callbacks, `onOutdated`, `onPaused` and `onChargingUnversioned`. A custom screen built on
  them that leaves them out does not hear about an outdated wallet page, so the page is not
  refused before a charge, does not hear about paused card payments, so the wallet button
  stays up for a charge that is refused every time, and does not hear that a charge came
  from a page that stated no version, so an old page's decline is read as retryable.
- `CardPagePort` has a required `address` member: `() => string | undefined`, the address the
  card page is on now. A custom port built on `CardFieldsController` has to add it. The box
  starts and charges only while that address is on the session's origin, so a port that
  returns `undefined` leaves the box failed like a page that did not load.
- `FieldsReady.amountMinor` is now optional. It is left out when the card page's `ready`
  message has no amount, or one that is not a finite whole number. Code that reads
  `amountMinor` off a `FieldsReady` has to handle `undefined`; the pay button shows its label
  then.

### Added

- `expectedReturnState`, on `GetPayInCheckout.open`, `GetPayInCheckoutView` and
  `PaymentSheetConfiguration`. Pass the `return_state` your server sent on `/init`: a return
  link whose `state` differs, or that carries none, is passed over, and a paid claim read
  from one is `not_paid` with `wrong_return_state`. A value that is not 1 to 128 letters,
  digits, `-` and `_` is refused with `GetPayInConfigError`. `readReturnState`,
  `returnStateMatches` and `RETURN_STATE_PATTERN` come with it, and `returnLinkAnswers`,
  `resolveReturn` and `settlePaidClaim` take the state too. `saveCard`, `readCardSave` and
  `cardSaveFromCheckout` refuse it with `GetPayInConfigError`: `tokens/init` takes no
  `return_state`, so a card save's return link never carries a `state`, and a save read
  against one could only come back `not_saved`.
- `externalReference` on `CheckoutResult` and `CardSaveResult`: the `external_reference` the
  return link carried, for information only. The app cannot check a signature, so your
  server verifies the link and acts only on the values that returns.
- A saved card's charge can be challenged by the issuer. `chargeSavedCard` still returns a
  `CheckoutResult`: when the issuer asks, open the challenge page of your server with
  `GetPayInCheckout.open`, passing the `return_state` your server made for that challenge
  as `expectedReturnState`, and return what it settles with. Pass the `202`'s `invoice_id`
  as `expectedInvoiceId` as well only when your server has charged before it answers the
  app. The challenge page must be served over `https:`. While `chargeSavedCard` runs, the
  sheet lends its place in the one-checkout-at-a-time guard to one checkout at a time: a
  checkout opened from anywhere takes it, because JavaScript cannot tell which call opened
  it, and another can take it once that one ends. A checkout opened while the sheet is up
  and no charge is running is refused. A `cancelled` result from a saved
  card ends the sheet as `outcome_unknown`, because the payer may have answered the issuer
  before closing. A `paid` result naming an `invoiceStatus` other than `PAID` is reported
  as `not_paid`, and any result carrying `payment_pending` is reported as `not_paid`.
- `payment_pending`, `payment_refused` and `card_acceptance_paused` in the sheet's state
  machine, with `pendingResult`, `pausedResult`, `stopResultFor` and `verdictForSavedCard`,
  and two new strings, `paymentPending` and `cardPaymentsPaused`.
- `WALLET_PENDING_FRAGMENT` and `WALLET_PAUSED_FRAGMENT`, and `pending` on `FieldsPayment`.
- `PaymentSheetViewProps.onLeavingChange`, called after every render with a function that
  gives what leaving the sheet means right now. `GetPayInProvider` wires it for you. A custom
  host that renders `PaymentSheetView` itself must wire it too, or the sheet gets no answer
  when that host goes away with the sheet open.

### Changed

- `docs/paylink-fields.html` forwards `pending` on a charge, and marks a held wallet charge
  on its own address. The Flutter package ships the same page from its matching release.
- The documentation lists every field of the return link and which of them are signed, says
  that keeping a card from a hosted fields payment needs `tokenize` and
  `tokenization_consent_text` on `/init`, calls the consent wording GetPayIn's own, and
  explains what `expectedReturnState` does and does not protect against.
- The sheet shows a saved card's failure on the card list, where before it was only shown on
  the card form.

### Fixed

- Closing the payment sheet while it says "Payment complete" now returns that `paid`
  result, for a card, a wallet and a saved card alike. Before, a close in that pause
  returned `cancelled` (or `outcome_unknown` while a charge was still marked in flight)
  even though the payment had gone through, and the app could take a second payment. This
  affects 0.2.0 too.
- A `GetPayInProvider` that unmounts with the payment sheet open now answers the sheet's
  caller, with the paid result if the payment had gone through, so `show()` settles and the
  one-checkout-at-a-time guard is released. Before, the promise never settled and the guard
  stayed busy for the rest of the process. A cancelled answer then says the provider was
  unmounted, as the hosted checkout does. React setting the provider's effect up again
  straight away, as StrictMode does in development and an `<Activity>` shown again within
  the same turn does, no longer answers a sheet or a hosted checkout that is still on
  screen. A provider hidden by `<Activity>` that stays hidden still counts as gone: its
  open sheet is answered and taken away, so showing the provider again does not bring back
  a sheet nobody is waiting on. A late answer from an abandoned sheet no longer settles one
  opened after it. This affects 0.2.0 too.
- A `GetPayInProvider` that unmounts while the hosted checkout is open, after its page has
  loaded, now answers `outcome_unknown` with the unmount reason instead of `cancelled`,
  because the payer may already have submitted. A checkout that passed over a link answers
  `outcome_unknown` with the unmount reason too, loaded or not. Otherwise it still answers
  `cancelled`. This affects 0.2.0 too.
- `GetPayInPaymentSheet.show()` called while a saved card's charge is running is now
  refused with `GetPayInSessionBusyError`. Before, it replaced the open sheet, so the first
  caller was never answered and the guard stayed busy for good.
- Two payment sheets presented in the same render no longer share one view, which left the
  second unable to settle.
- Once a checkout has passed over a return link that says `success=1`, a later paid result
  is reported as `not_paid` with `outcome_unknown`. This holds in the in-app checkout view,
  in `GetPayInCheckout.open`, in the browser sheet and on the wallet button.
- While a checkout is open, a link in the return scheme or in one of the app's own schemes
  that is not the exact return link counts as passed over, as a return link for another
  invoice does, so a later close reads as `outcome_unknown` rather than `cancelled`. A
  browser sheet that ends `success` with a URL that is not the return link counts the same
  way.
- The deep-link watcher marks the link the app was opened with as already used when it
  starts, so only a link that arrives while the checkout is open is read.
- `GetPayInPaymentSheet.show()`, `PaymentSheetView` and `WalletButton` bind to
  `session.invoiceId` when no `expectedInvoiceId` is given, as well as to the invoice in the
  checkout URL.
- The card box starts only after the loaded page's address is on the session's origin, and
  checks the current address again before a payment. Otherwise it fails the way a page that
  did not load fails.
- A link in the return scheme or one of the app's own schemes that arrives while the browser
  sheet is open counts as passed over. A passed-over link that says `success=1` makes a
  later paid result `not_paid` with `outcome_unknown`, whether it was an app link, the
  return link opened from a frame on iOS, or a browser sheet that ended `success` with a
  URL that is not the return link.

## [0.2.0] - 2026-11-30

### Added

- The payment sheet, `GetPayInPaymentSheet.show(configuration)`: a wallet row, the payer's
  saved cards and a card form, presented through the provider that already hosts the hosted
  checkout and sharing one guard with it, because a sheet and a checkout are two ways of
  taking one payment. It holds still while anything is in flight — including a wallet the
  payer opened, which it reads from a tap on the wallet row and the app going away — and
  `successPause` says how long it tells the payer the payment went through before closing.
- The payment sheet's core, with no component behind any of it: `fieldsSessionFromInit`
  and `PayLinkFieldsSession` for the `mode: "fields"` block `/init` answers with,
  `FieldsFailure` for every code GetPayIn's fields report, `parseFieldsEvent` and the
  commands that drive the card page, `applyFieldsEvent` for what each of those messages
  means to the box, `resultFromPayment` for turning a charge into a result by the rules
  every paid claim goes through, `SavedCard`, `PaymentWallet`, `BillingDetails` and
  `formatAmount`. The sheet itself follows; these are what decide what it shows and what
  it reports, and they are useful on their own to an integrator drawing their own.
- `settlePaidClaim`, the rule both a return link and a card charge are settled by.
- `buildFieldsPageHtml`, and the page it writes at `docs/paylink-fields.html` for you to
  host at your integration's registered origin. It is byte-identical to the one the Flutter
  package ships, so one hosted page serves an app built with either, and a test pins the
  committed copy to the builder. `walletPageUrl` and `paylinkSdkUrl` come with it.
- `CardFieldsController`, which drives that page: it starts the fields, charges the card,
  and reports what GetPayIn said. It reaches the page through one `run` function rather
  than a web view, so every rule it holds to is testable without a phone. `fieldsChannelShim`
  is what lets the page post to a React Native web view without changing a byte of it.

- `GetPayInCheckout.saveCard(tokenizationUrl, options)`, which runs a hosted card
  tokenization and reports whether the **card was saved** rather than whether an invoice
  was paid — a verification leaves its invoice unpaid on purpose. `CardSaveResult`,
  `CardSaveStatus`, `isCardSaved`, `readCardSave` and `cardSaveFromCheckout` come with it.
  The token is never in the result: it reaches your server on `card_token.created`.
- `CheckoutResultCode.OutcomeUnknown`, for a payer who was somewhere a payment could be
  completed and whose answer never came back. Never take payment again on it.
- `onPassedOver` and `onPageLoaded` on `GetPayInCheckoutView`, which say that the page went
  to a return link that is not this checkout's, and that the page has loaded.
- Lower-level exports: `readReturnClaim`, `readReturnInvoiceId`, `returnLinkAnswers`,
  `invoiceIdInCheckoutUrl` and `invoiceBoundTo`.

### Changed

- A checkout opened without `expectedInvoiceId` now binds to the invoice its own
  `checkout_url` names, which `/init` always puts there. A return link naming another
  invoice, or none, is passed over and the checkout goes on waiting for its own, where
  before it ended the checkout with `wrong_invoice`. A browser sheet closed after passing
  one over reports `outcome_unknown` rather than `cancelled`: on Android any link to the
  app brings it to the front, which reads exactly like the payer closing the sheet. A
  checkout in the app's own screen does the same, and so does one closed after the page
  failed once it had loaded — that failure can follow a charge, and the page that would
  have reported the charge may be the one that failed.
- An Android `intent:` link is read the way Chrome reads it. The app it names is handed to
  the phone, and when no app takes it the page it named is loaded in the checkout instead
  of the payer being told their phone was missing an app. Every target is held to the rules
  an ordinary link is held to.
- A return link whose field names carry a bracket or a control character is unreadable,
  as one carrying a name that collapses onto a read field already was.

## [0.1.1] - 2026-11-18

### Fixed

- On Android, a checkout in the app's own screen (`googlePayInApp: true`, or
  `GetPayInCheckoutView`) never came back to the app: the payer was left on GetPayIn's
  "Completing your payment..." page, and Close reported `cancelled` whatever the payment
  did. 0.1.0 accepts the return link only when the web view reports the navigation as the
  page's own (`isTopFrame`), and `react-native-webview` never sends that flag on Android, in
  any build, so every Android navigation was refused as a frame's. A missing flag on Android
  now means the page. The browser sheet was not affected.

### Changed

- The rule that a frame inside the checkout page can only load web content now holds on iOS
  only. Android cannot tell a frame from the page through `react-native-webview`, so there
  a frame can end the checkout or open another app, as before 0.1.0. Confirm payments with
  the `invoice.paid` webhook, as before.
- Docs: the webhook example matches `@getpayin/getpayin` and delivers only when the event
  says `success` and `PAID`. The Google Pay approval steps follow Google's console: choose
  Gateway, with no gateway values to enter, and upload five screenshots.

### Added

- `isTopFrameRequest(request, platform)`, which reads `isTopFrame` from a web view request
  with Android's missing flag read as the page. Use it when you embed the checkout in a web
  view of your own: passing `request.isTopFrame` straight through has the same Android bug.

## [0.1.0] - 2026-11-09

First release.

### Added

- `GetPayInProvider` and `GetPayInCheckout.open()` for taking a payment on the hosted
  GetPayIn checkout inside an Expo app.
- `GetPayInCheckoutView` for placing the checkout in a screen of your own navigation
  instead of the provider's modal.
- Apple Pay on iOS and card everywhere, drawn in the app's own screen.
- The in-app screen's top bar keeps clear of the status bar on Android, where the modal
  draws edge-to-edge. It uses `react-native-safe-area-context`, now a peer dependency,
  instead of React Native's own `SafeAreaView`, which is deprecated and pads only on iOS.
- Google Pay on Android, in the app's own screen behind `googlePayInApp` and in the
  phone's browser sheet before Google has approved the app.
- `expectedInvoiceId`, which reports a return link naming a different invoice as
  `not_paid` rather than taking it at its word. Pass it whenever you have it. It takes the
  invoice id as text or as the number init returns; both sides are reduced to trimmed text,
  with leading zeros ignored on a digits-only id, so the number a server sends and the text
  a link carries are one invoice. `null`, an empty value or a number that is not a safe
  integer is refused with `GetPayInConfigError` instead of quietly turning the check off or
  reporting every real payment as not paid.
- `createPaymentReturnRedirect()` for the `+native-intent` file an expo-router app needs.
  Matching is on whole path segments, so a similarly named route of your own still opens.
- `GetPayInCheckout.presentationFor()` and `GetPayInCheckout.busy` for diagnostics and for
  guarding a Pay button.
- Tested against Expo 58 (React Native 0.88, react-native-webview 14). The loading
  overlay no longer uses `StyleSheet.absoluteFillObject`, which React Native 0.88 removed;
  `StyleSheet.absoluteFill` is still there and is what it spreads. The toolchain and CI run
  on Node 22 and 24, which is what Expo 58's own dependencies require.
- `closeLabel`, `loadErrorMessage` and `linkErrorMessage`, so an app in another language,
  Arabic for example, shows the payer its own words instead of English ones. Blank text,
  which is what `t('key')` returns for a missing translation key, falls back to the
  English default rather than being shown, so a close button never loses its label.
- `invoiceStatus` and `code` on `CheckoutResult`. `invoiceStatus` is the invoice state the
  link reported; only `PAID` is `paid`, so an `AUTHORIZED` or `PARTIALLY_PAID` invoice is
  no longer reported as an order to fulfil. `code` says why a `not_paid` is not a decline:
  `unreadable_return_link`, `wrong_invoice` or `unexpected_invoice_status`. That is what
  tells an unreadable link apart from a genuine decline, and what to alert on.
- `hostAppSchemes()` and `schemesFromAppConfig()` are exported, so an app embedding the
  checkout in a web view of its own can build the list `createNavigationHandler` needs.
  `ownSchemes` is now required rather than defaulting to none: defaulted, the block was off
  for exactly the callers the documentation pointed at it.

### Changed

- `classifyNavigation(url, returnUrl, ownSchemes?)` is now
  `classifyNavigation(url, { returnUrl, ownSchemes, isTopFrame })`, and
  `createNavigationHandler`'s handler takes `{ url, isTopFrame }` rather than a URL.
  `ownSchemes` and `isTopFrame` are both required: each was a fail-open default on the one
  path the documentation pointed integrators at.
- `onLoadError` takes a second argument. The first is the text for the payer, in the app's
  language; the second is the developer-facing cause, which names the option and the value
  it got. An unusable `expectedInvoiceId` used to put that text on the payment screen.
- `@testing-library/react-native` and `react-test-renderer` are gone from the dev
  dependencies. Nothing imported them: the component logic lives in `webview/` and
  `sessions/`, where the suite covers it without a render harness.

### Security

The return link is a public app scheme that anything on the phone can invoke. The
following are built in; none of them replaces confirming the `invoice.paid` webhook on
your server. See [`docs/security.md`](docs/security.md).

- The link the app was launched with never settles a checkout opened afterwards. A link
  that cold-starts the app is taken out of circulation before any checkout can read
  it. Values pulled from `getInitialURL()` are consumed once per process; links pushed by
  the `url` event are not, so a second genuine checkout still works when its return link
  is byte-identical to the first.
- The return link is read by GetPayIn's own fields only (`success`, `invoice_id`,
  `invoice_status`, `message`), by their exact names. A link that repeats **any** field,
  `signature` included, or that carries a name only a looser reader would take for one of
  those four (`Success`, `invoiceId`, `%73uccess`) is `not_paid` with
  `unreadable_return_link`. A field GetPayIn does not send, such as `status=paid`, cannot
  change the outcome, and the package cannot read a different invoice out of a link than a
  server checking its signature would.
- A return link whose status cannot be read is reported as `not_paid`, never `paid`, and
  the link's own message is not shown: GetPayIn always sends one, so keeping it would make
  an unreadable link indistinguishable from a decline, and a link reading
  `success=true&message=Payment+completed` would have told the payer the payment had
  succeeded while the app was told it had not.
- A navigation a frame inside the checkout page asks for can only ever load ordinary web
  content. It never ends the checkout and never reaches another app. A 3-D Secure page is
  the issuer's and knows the real invoice id, so an `<iframe>` aimed at the return link
  would otherwise report a payment nobody made, which `expectedInvoiceId` cannot catch.
- A sheet URL that is not the return link no longer settles a checkout.
- `javascript:` and `vbscript:` navigations are refused rather than handed to the phone, as
  are schemes with no part in paying for anything: `market:`, `itms-apps:`,
  `itms-services:`, `sms:`, `smsto:`, `mms:`, `shortcuts:`, `content:` and `android-app:`.
  The link is opened with no confirmation of any kind, and a browser would refuse most of
  these from the same page. `tel:`, `mailto:` and Android's `intent:` stay allowed.
- Every scheme the app answers to is refused whenever it is not the return link: the
  return link's scheme, the other schemes in the app config, an Android intent filter's
  schemes, `ios.infoPlist.CFBundleURLTypes`, the iOS bundle identifier, the Android package
  name and the development-build scheme `exp+<slug>` (read through `expo-constants`, now a
  peer dependency). So a checkout page, which during a 3-D Secure step is hosted by the
  issuer, not by GetPayIn, cannot drive the host app's deep-link routes. Reading the app
  config cannot take the checkout screen down with it: `Constants.expoConfig` throws rather
  than returning null in a build with no embedded manifest.
- A handoff to another app (a bank app for 3-D Secure, `tel:`, `mailto:`) is opened with
  `Linking.openURL` directly, not after `Linking.canOpenURL`, which answers no for every
  scheme the app has not declared. No bank scheme has to be declared. A link nothing on the
  phone can open is reported through `onLoadError`, so the payer is told why the step did
  nothing and the top bar appears. With the failure swallowed, a payer on a screen with
  `headerShown` off had no way out and the `open()` promise never settled.
- The shipped bundle is checked on every build for a signing secret, an injected script, a
  message bridge, a user-agent override and the presence of the wallet settings.
