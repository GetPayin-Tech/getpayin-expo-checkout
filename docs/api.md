# API reference

Everything the package exports. Types are shipped with the package, so your editor has all
of this too.

## `GetPayInCheckout.open(checkoutUrl, options)`

```ts
open(checkoutUrl: string, options: OpenCheckoutOptions): Promise<CheckoutResult>
```

Presents the checkout and resolves once it ends. `checkoutUrl` is the `checkout_url` your
server received from `POST /api/integration/init`; it must be an `http(s)` URL and must be
passed in memory rather than through a navigation parameter.

Every failure arrives as a rejection, so one `catch` covers them all.

### `OpenCheckoutOptions`

| Option              | Type                    | Default             | What it does                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------- | ----------------------- | ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `returnUrl`         | `string`                | required            | The link the checkout returns to. Must match the integration's Mobile App Return Scheme.                                                                                                                                                                                                                                                                                          |
| `expectedInvoiceId` | `string \| number`      | none                | The invoice your server created this checkout for, as init returned it (a number is fine). Compared as trimmed text, leading zeros ignored. A return link naming a different invoice is reported as `not_paid`. Pass it whenever you have it; leave it out rather than passing `null`, `''` or a number that is not a safe integer, which are refused with `GetPayInConfigError`. |
| `googlePayInApp`    | `boolean`               | `false`             | Draw the checkout in the app's own screen on Android. Set it only after Google approves your app. Ignored on iOS.                                                                                                                                                                                                                                                                 |
| `title`             | `string`                | `'Secure checkout'` | Title in the in-app screen's top bar.                                                                                                                                                                                                                                                                                                                                             |
| `closeLabel`        | `string`                | `'Close'`           | Label of the top bar's close button, in your app's language. Also what a screen reader announces when set.                                                                                                                                                                                                                                                                        |
| `loadErrorMessage`  | `string`                | English text        | Shown to the payer when the checkout page cannot be loaded, in your app's language.                                                                                                                                                                                                                                                                                               |
| `linkErrorMessage`  | `string`                | English text        | Shown to the payer when the phone cannot open a link the checkout needed, such as a bank app for 3-D Secure that is not installed.                                                                                                                                                                                                                                                |
| `headerShown`       | `boolean`               | `true`              | Show the top bar, which is the payer's only way to close the checkout. The bar is shown anyway if the checkout fails to load, so a failure always has a way out.                                                                                                                                                                                                                  |
| `presentation`      | `'in-app' \| 'browser'` | none                | Overrides the platform rule. For tests and for diagnosing a build.                                                                                                                                                                                                                                                                                                                |

## `GetPayInCheckout.saveCard(tokenizationUrl, options)`

```ts
saveCard(tokenizationUrl: string, options: OpenCheckoutOptions): Promise<CardSaveResult>
```

Opens a hosted card tokenization and resolves once the payer has finished. Pass the
`tokenization_url` your server received from `POST /v2/integration/tokens/init`.

It is a hosted run like any other — the payer enters the card on PayLink's own page, where
one unit of currency is authorized to prove the card is live, the card is vaulted, and the
authorization is released — so it is presented exactly as a checkout is, and everything
`open` refuses, this refuses.

It is read differently, though. A verification leaves its invoice unpaid on purpose, and
the payment rules would call that a failure, so the result says whether the **card was
saved** rather than whether an invoice was paid.

The token is not in the result and never reaches the app: it arrives on your server with
the `card_token.created` webhook, which is also what makes the save real.

`options.expectedInvoiceId` is the verification's own invoice. Left out, it is read off the
`tokenization_url`, which names it.

```ts
const save = await GetPayInCheckout.saveCard(tokenizationUrl, {
  returnUrl: 'myapp://payment-return',
});

if (save.status === CardSaveStatus.Saved) {
  // Ask your server for the card once card_token.created has arrived.
}
```

### `CardSaveResult`

| Field                | Type                                    | What it is                                                         |
| -------------------- | --------------------------------------- | ------------------------------------------------------------------ |
| `status`             | `'saved' \| 'not_saved' \| 'cancelled'` | How the save ended.                                                |
| `invoiceId`          | `string?`                               | The verification invoice the run went against.                     |
| `verificationStatus` | `string?`                               | `AUTHORIZED` while the hold stands, `VOIDED` once it is released.  |
| `code`               | `CheckoutResultCodeName?`               | Only `unreadable_return_link`, `wrong_invoice`, `outcome_unknown`. |
| `message`            | `string?`                               | Text for the payer.                                                |
| `returnUrl`          | `string?`                               | The return link this was read from.                                |

`isCardSaved(save)` is the same question as `save.status === CardSaveStatus.Saved`.

## `GetPayInCheckout.presentationFor(options)`

```ts
presentationFor(options: Pick<OpenCheckoutOptions, 'googlePayInApp' | 'presentation'>): CheckoutPresentation
```

Returns `'in-app'` or `'browser'` for this phone and these options without opening
anything. Useful on a diagnostic screen.

## `GetPayInCheckout.busy`

```ts
readonly busy: boolean
```

True while a checkout is open. Guard your Pay button with it to avoid
`GetPayInSessionBusyError` on a double tap.

## `GetPayInProvider`

```tsx
<GetPayInProvider>{children}</GetPayInProvider>
```

Hosts the in-app checkout screen. Mount it once at the root of the app, above the
navigation. `open()` needs it to present an in-app checkout.

## `GetPayInCheckoutView`

```tsx
<GetPayInCheckoutView
  checkoutUrl={string}
  returnUrl={string}
  expectedInvoiceId={string | number | undefined}
  loadErrorMessage={string | undefined}
  linkErrorMessage={string | undefined}
  onComplete={(result: CheckoutResult) => void}
  onLoadError={(message: string, detail?: string) => void}
  onPassedOver={() => void}
/>
```

The checkout itself, for a screen of your own navigation. `onComplete` fires once per
checkout; changing `checkoutUrl` starts a new one. Handle `onLoadError`: it also reports
an unusable `checkoutUrl`, `returnUrl` or `expectedInvoiceId`, which is passed to you
rather than thrown, so a bad value from your server does not take the screen down.

`onLoadError`'s first argument is for the payer, already in your app's language. The second
is the developer-facing cause when there is one, naming the option and the value it got:
log it, and never put it on a payment screen.

`onPassedOver` fires when the page went to a return link naming another invoice, or none,
while this checkout was bound to one — by `expectedInvoiceId`, or by the invoice its own
`checkoutUrl` names. That link is not this checkout's answer, so the view stops it and goes
on waiting. The real payment may still be running, so a screen of your own closed after one
should report the payment as something nobody can confirm, never as cancelled.

Do not add `injectedJavaScript`, `onMessage` or any other script to this view or to a web
view of your own around it.

## `createPaymentReturnRedirect(returnUrl, initialPath?)`

```ts
createPaymentReturnRedirect(
  returnUrl: string,
  initialPath?: string,
): (event: NativeIntentEvent) => string | null
```

Builds the `redirectSystemPath` an expo-router app exports from `app/+native-intent.tsx`.
`initialPath` defaults to `'/'`. Matching is on whole path segments.

## Types

### `CheckoutResult`

```ts
interface CheckoutResult {
  readonly status: 'paid' | 'not_paid' | 'cancelled';
  readonly invoiceId?: string;
  readonly invoiceStatus?: string;
  readonly code?: 'unreadable_return_link' | 'wrong_invoice' | 'unexpected_invoice_status';
  readonly message?: string;
  readonly returnUrl?: string;
}
```

A report of what the return link said, never proof of payment.

`invoiceStatus` is the invoice state the link reported, as GetPayIn wrote it: `PAID`,
`UNPAID`, `PARTIALLY_PAID`, `AUTHORIZED`. Only `PAID` is reported as `paid`.

### `CheckoutStatus`

```ts
const CheckoutStatus = {
  Paid: 'paid',
  NotPaid: 'not_paid',
  Cancelled: 'cancelled',
} as const;
```

### `CheckoutResultCode`

```ts
const CheckoutResultCode = {
  UnreadableReturnLink: 'unreadable_return_link',
  WrongInvoice: 'wrong_invoice',
  UnexpectedInvoiceStatus: 'unexpected_invoice_status',
  OutcomeUnknown: 'outcome_unknown',
  CheckoutUnavailable: 'checkout_unavailable',
} as const;
```

Why a checkout was not reported as paid, when the reason is worth acting on. `message` is
text for the payer and changes with your app's language; this is the stable value to branch
on, and the key to look a message of your own up by.

| Code                        | What happened                                                                                               |
| --------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `unreadable_return_link`    | The link's own fields could not be read. Alert on it: the backend and this reader disagree about the shape. |
| `wrong_invoice`             | The link named an invoice other than the one the checkout was opened for.                                   |
| `unexpected_invoice_status` | The link reported `paid` with an `invoice_status` other than `PAID`.                                        |
| `outcome_unknown`           | The payer was somewhere a payment could be completed and the answer never came back.                        |
| `checkout_unavailable`      | The checkout could not be shown at all, so the payer never got to pay. Nothing was charged.                 |

A genuine decline carries no code at all, which is how it is told apart from a link that
could not be read. The payer may well have paid in all three cases, so none of them is a
reason to ask for payment again before the invoice has been checked on your server.

### Other exported types

`CheckoutOptions`, `CheckoutPresentation`, `CheckoutPresenter`, `CheckoutRequest`,
`CheckoutResultCodeName`, `CheckoutStatusName`, `GetPayInCheckoutViewProps`,
`GetPayInProviderProps`, `NavigationContext`, `NavigationRequest`, `PlatformName`,
`ReturnResolution`, `NativeIntentEvent`, `CardSaveResult`, `CardSaveStatusName`.

## Errors

All extend `GetPayInCheckoutError`.

| Error                          | When                                                                                                                             |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| `GetPayInConfigError`          | `checkoutUrl` is not an `http(s)` URL, `returnUrl` has no scheme, or `expectedInvoiceId` is `null`, empty or not a safe integer. |
| `GetPayInProviderMissingError` | An in-app checkout with no `<GetPayInProvider>` mounted above it.                                                                |
| `GetPayInSessionBusyError`     | Another checkout is still open.                                                                                                  |

## Lower-level exports

These are the package's own decision-making, exported because they are useful for tests
and diagnostics. You do not need them for a normal integration.

| Export                                                          | What it does                                                                                                 |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `readCheckoutResult(url)`                                       | Turns GetPayIn's return link (`success`, `invoice_id`, `invoice_status`, `message`) into a `CheckoutResult`. |
| `readReturnClaim(url)`                                          | What the link says, before the rule that an invoice not paid in full is not an order to fulfil.              |
| `resolveReturn(url, { expectedInvoiceId? })`                    | The same as `readCheckoutResult`, bound to an invoice. Both presentations use this.                          |
| `matchesReturnUrl(url, returnUrl)`                              | True when `url` is the return link, whatever its query.                                                      |
| `readReturnInvoiceId(url)`                                      | The invoice a return link names, read even when the rest of the link cannot be.                              |
| `returnLinkAnswers(url, expectedInvoiceId?)`                    | Whether a link can be the answer of a checkout bound to that invoice.                                        |
| `invoiceIdInCheckoutUrl(url)`                                   | The invoice a hosted checkout or tokenization URL names.                                                     |
| `invoiceBoundTo(expected, checkoutUrl)`                         | The invoice a checkout is bound to: the one you named, or the one its own URL names.                         |
| `readCardSave(url, expectedInvoiceId?)`                         | Reads a tokenization run's return link as a `CardSaveResult`.                                                |
| `cardSaveFromCheckout(checkout, expectedInvoiceId?)`            | The same, from a `CheckoutResult` the package already produced.                                              |
| `resolvePresentation({ platform, googlePayInApp?, override? })` | The platform rule, as a pure function.                                                                       |
| `classifyNavigation(url, context)`                              | `'return' \| 'external' \| 'load' \| 'block'` for one navigation.                                            |
| `createNavigationHandler(options)`                              | The web view's navigation decision, for embedding the checkout yourself.                                     |
| `hostAppSchemes()`                                              | Every URL scheme the host app answers to, read from its Expo app config.                                     |
| `schemesFromAppConfig(config)`                                  | The same rule over a config you hand it, for an app that holds its own.                                      |
| `isTopFrameRequest(request, platform)`                          | Whether the page itself asked for a navigation, with Android's missing `isTopFrame` read as yes.             |
| `buildCheckoutWebViewProps(platform)`                           | The web view settings the wallets need.                                                                      |

### Embedding the checkout in a web view of your own

`classifyNavigation` and `createNavigationHandler` both need the full picture of what the
app answers to, so neither has a default for it:

```ts
classifyNavigation(url, {
  returnUrl: 'myapp://payment-return',
  ownSchemes: hostAppSchemes(),
  isTopFrame: isTopFrameRequest(request, Platform.OS),
});

const handler = createNavigationHandler({
  returnUrl: 'myapp://payment-return',
  ownSchemes: hostAppSchemes(),
  expectedInvoiceId: init.invoice_id,
  onComplete: setResult,
  onExternal: (url) => Linking.openURL(url).catch(reportFailure),
});

handler({ url: request.url, isTopFrame: isTopFrameRequest(request, Platform.OS) });
```

`ownSchemes` is every other scheme the app answers to, and it is required: without it only
the return link's own scheme is refused, and a page inside the checkout could reach the
app's other deep-link routes. `hostAppSchemes()` reads them from the Expo app config.

`isTopFrame` says whether the page itself asked for the navigation, and it is required for
the same reason. A navigation from a frame inside the page can only ever load ordinary web
content: a 3-D Secure page is hosted by the issuer and knows the real invoice id, so an
`<iframe>` pointing itself at the return link would otherwise end the checkout as `paid`
with nothing paid.

Pass it through `isTopFrameRequest`, not straight from the request. `react-native-webview`
reports `isTopFrame` on iOS, but on Android it leaves the field out of every request, in
debug and release builds alike. Passed as it arrives, every Android navigation reads as a
frame's, the return link is refused, and a paid checkout never comes back to your app.
`isTopFrameRequest` reads a missing flag on Android as the page itself, and as a frame
everywhere else. So the frame rule holds on iOS only: on Android a frame can still end the
checkout, and the `invoice.paid` webhook on your server is what to trust.
