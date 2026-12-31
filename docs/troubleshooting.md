# Troubleshooting

Most of what goes wrong here fails **silently**: the wallet button is simply absent, or the
payment completes and your app never hears about it. Nothing appears in the log. This page
is ordered by symptom.

## The payment works but my app never gets the result

1. **You are running in Expo Go.** It cannot receive your app's return link. Use
   `npx expo run:ios` / `npx expo run:android`, or an EAS build. This is the single most
   common cause.
2. **The return scheme does not match.** `options.returnUrl` must match the **Mobile App
   Return Scheme** on the integration, and that must match `expo.scheme` in `app.json`.
   All three.
3. **You changed `app.json` without rebuilding.** The scheme is native configuration.

## Payers see "Unmatched Route" after paying

You use expo-router and have not added `app/+native-intent.tsx`. See
[Setup](setup.md#expo-router).

## The checkout answers HTTP 403

The link's signature no longer matches what was signed.

1. **You passed `checkoutUrl` through a navigation parameter.** expo-router decodes it a
   second time. Keep it in memory and hand it straight to `open()`.
2. **The order title contains unusual characters.** Keep `order_title` to letters, numbers
   and spaces.

## No Apple Pay button on iPhone

1. **Something added a script to the page.** WebKit turns Apple Pay off on any page the
   host app has added scripts to. If you wrapped the checkout in a web view of your own,
   remove every `injectedJavaScript`, `injectedJavaScriptBeforeContentLoaded` and
   `onMessage`. Use `GetPayInCheckoutView` as it is.
2. **The device has no card in Wallet**, or you are on a simulator without one.
3. **Apple Pay is not enabled on the GetPayIn company.** Ask support.

## No Google Pay button on Android

In the app's own screen (`googlePayInApp: true`):

1. **Google has not approved your app yet.** This is the usual answer. Set
   `googlePayInApp: false` until it has. Google Pay then works in the browser sheet with
   no approval. See [Google Pay on Android](google-pay.md).
2. **Android System WebView is older than 137**, or **Google Play services older than
   25.18.30**.
3. **Something overrode the user agent.** Google checks it and requires it to end with
   `GOOGLE_PAY_SUPPORTED`. Do not set `userAgent` on the web view.

In the browser sheet (`googlePayInApp: false`): the payer has no card in Google Pay, or the
sheet opened in a browser without Google Pay support.

## A blank white checkout screen

The page could not load. The provider shows the message and a Close button; if you render
`GetPayInCheckoutView` yourself, handle `onLoadError` or you get a blank screen with no way
out.

Check that the `checkoutUrl` your server returned is reachable from the device, and that
the link has not expired.

## The payment sheet sends every payer to the hosted checkout

The fields could not take the payment, so the sheet handed the payer over rather than
leaving them stuck. That is `fallBackToHostedCheckout`, and it is on by default. The usual
causes, in the order worth checking:

1. **The fields page is not on the registered origin.** The gateway refuses to render into
   an origin it does not know. `session.origin` is the one it expects; your
   `fieldsPageUrl` must be on it, over HTTPS.
2. **The client token has expired.** It is minted per payment and short-lived. Create the
   payment and show the sheet in the same run; do not cache it.
3. **Hosted fields are not enabled on the company.** Then `/init` carries no `fields` block
   at all and `fieldsSessionFromInit` returns `undefined` — see
   [the hosted fields](hosted-fields.md#if-hosted-fields-are-not-available).

To see which, turn the fallback off and read the failure instead of being handed over:

```ts
fallBackToHostedCheckout: false,
```

Then log the result the sheet ends with. With the fallback off nothing is handed over, so
`onHandover` is never called; it logs only when the fallback is on.

```ts
const result = await GetPayInPaymentSheet.show({
  session,
  fieldsPageUrl,
  returnUrl,
  expectedReturnState: returnState,
  fallBackToHostedCheckout: false,
});

console.log(result);
```

Turn it back on before you ship. The fallback is what keeps a payer paying.

## The sheet refuses the fields page as outdated

The fields page you host is older than this package: it states no version, or a lower one
than the package speaks, and the sheet refuses it before any charge rather than read a held
payment as a decline. The one exception is a wallet page that marks its charge within the
first 4 seconds after it loads, before it has stated a version: it is not refused, a paid
answer from it is reported as paid, and any other answer ends the sheet as
`outcome_unknown`. There is no `page_outdated` result code. The app sees
`checkout_unavailable`, with `onHandover(error).failure === 'page_outdated'` when
`fallBackToHostedCheckout` is on (nothing is handed over when it is off), or
`outcome_unknown` when a wallet the payer opened or a charge had already gone out. A
payment message that does not say whether the bank answered is refused the same way. Copy `docs/paylink-fields.html` from the release your app depends on
and host that file at `fieldsPageUrl`, then clear any cache in front of it. The card form
and the wallet button are checked the same way.

## The payment sheet shows no saved cards

The sheet does not fetch them. It shows what you pass in `savedCards`, and charges one
through the `chargeSavedCard` you pass with it — both come from your own server, because
the token that names a saved card never reaches a device. With neither, the sheet shows a
card form and a wallet, which is the correct behaviour for a payer who has saved nothing.

## `GetPayInProviderMissingError`

An in-app checkout was opened with no `<GetPayInProvider>` mounted above it. Mount it at
the root of the app. Note that iOS always uses the in-app screen, so an app that only ever
tested the Android browser sheet will hit this the first time it runs on an iPhone.

## `GetPayInSessionBusyError`

Another checkout is still open, almost always a double tap on Pay. Guard the button with
`GetPayInCheckout.busy`, or catch and ignore it.

The payment sheet counts as an open checkout. While your `chargeSavedCard` runs, it lends
its place to one checkout at a time, meant for the issuer's challenge, opened with
`GetPayInCheckout.open`. During that time a checkout opened from anywhere takes the place,
the first one first, and another can take it once that one ends. One opened while the sheet
is up and no charge is running, or while another is on the loan, is refused with this
error.

## A real payment came back as `cancelled`

The browser sheet reported its own dismissal and no return link followed within the grace
period. Check that the return scheme matches in all three places, as above. Your server's
`invoice.paid` webhook is the authority here, and it will have fired.

## A result came back as `not_paid` with a message about a different invoice

`expectedInvoiceId` did its job: the return link named an invoice other than the one this
checkout was opened for. Either the link did not come from this checkout, or your code passed the wrong
`expectedInvoiceId`. Check which invoice your server actually created.

## The checkout never ends, or ends as `outcome_unknown`, after the payer paid

If you pass `expectedReturnState`, the return link has to carry it as `state`. It only does
when your server sent the same value as `return_state` on `/init`, or, for a saved card's
challenge, put it on the final link your own server builds. A link without it, or with
another one, is passed over, and the checkout goes on waiting for a link that does not come.
Check that the value your server sent or built is the value your app passes, and that it is
1 to 128 letters, digits, `-` and `_`, which is all `/init` accepts.

## A return link reads as `unreadable_return_link` since 0.3.0

The reader refuses a return link whose query carries a name that is not one it reads but
that a looser reader could take for one: `State`, `STATE`, `externalReference` and the like
now fold onto `state` and `external_reference`. If your own return URL adds parameters of
your own, rename any that looks like `success`, `invoice_id`, `invoice_status`, `message`,
`external_reference` or `state`, in any case or spelling, for example `order_state` or
`order_ref`.

## The sheet ended with `payment_pending`

The bank has not answered the charge, so the payment may still go through. Do not ask the
payer to pay again. If it went through, the `invoice.paid` webhook follows. If it did not,
the invoice becomes payable again later.

## The sheet ended with `card_acceptance_paused`

Card payments are paused for this merchant, so nothing was charged, and the hosted checkout
is paused too, which is why the sheet does not hand the payer over. Ask your account manager why
card payments are paused. The wallet button ends the sheet the same way, provided the page you
host is the one from this release.

## A 3-D Secure bank app does not open

The package opens the bank's link directly, with no scheme to declare. If nothing opens,
the bank's app is most likely not installed on that phone. The payer is shown
`linkErrorMessage` and the top bar appears so they can close the checkout; they can finish
the step on the bank's web page if it offers one.

On Android, some bank pages use `intent://` links, which a web view cannot follow the way
Chrome does. If a bank's step works in the browser sheet but not in your app's own screen,
please report it with the bank's name.

The package deliberately refuses some links rather than handing them to the phone:

1. Script schemes: `javascript:`, `vbscript:`.
2. Your own app's schemes, when the link is not the return link. That is every scheme your
   app answers to, not only the return link's. See [Security model](security.md).
3. Schemes with no part in paying: `market:`, `itms-apps:`, `itms-services:`, `sms:`,
   `smsto:`, `mms:`, `shortcuts:`, `content:`, `android-app:`.
4. Anything a frame inside the checkout page asks for, other than ordinary web content. On
   iOS only: Android does not report frames, so there every navigation counts as the
   page's.

`tel:`, `mailto:` and `intent:` are allowed. If a legitimate flow needs one of the refused
ones, it is a bug, so please report it with the bank's name.

## Reporting a bug

Include the package version, the phone and OS version, whether it is a dev or store build,
which presentation was used (`GetPayInCheckout.presentationFor({})` tells you), and the
`CheckoutResult` you received. Never include real card numbers or live credentials.

For a suspected vulnerability, report privately. See [`SECURITY.md`](../SECURITY.md).
