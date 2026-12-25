# The hosted fields

Hosted fields take a card payment **inside your app**. The payer never leaves it: a wallet
button, their saved cards and a card form, drawn over your own screen by the package's
payment sheet.

The card number and the security code are not yours to hold. They are rendered by the
gateway inside a page you host, so they never touch your JavaScript, your state or your
server. That page is what makes them "hosted", and setting it up is the one extra step
this needs over the [hosted checkout](taking-payments.md).

If you only want to take a payment and do not mind the payer leaving your app, use the
hosted checkout instead. It needs no page of your own.

## The flow

```text
your app  ──▶  your server  ──▶  GetPayIn     creates the payment with mode: "fields"
your app  ◀──  your server                    the whole /init response
your app  ──▶  this package                   fieldsSessionFromInit(response)
your app  ──▶  this package                   GetPayInPaymentSheet.show({ ... })
                                              payer pays, in your app
your app  ◀──  this package                   { status, invoiceId, message }
your app  ──▶  your server                    confirm before you deliver anything
          ◀──  GetPayIn                       invoice.paid webhook, the real answer
```

As with the hosted checkout, the result the sheet gives you is a **report**, not proof.
Your server is the only place that knows whether a payment happened.

## Before you start

You need four things. The first two are one-off.

| What                                     | Where                                                       |
| ---------------------------------------- | ----------------------------------------------------------- |
| Hosted fields enabled on your company    | Ask your account manager                                    |
| An origin registered on your integration | Dashboard → your integration                                |
| The fields page, served from that origin | [Host the fields page](#1-host-the-fields-page-your-server) |
| `GetPayInProvider` around your app       | [Setup](setup.md#the-provider)                              |

Without the first, `/init` answers with no `fields` block and the sheet cannot run — see
[If hosted fields are not available](#if-hosted-fields-are-not-available).

## 1. Host the fields page \[your server\]

The gateway will only render card fields into a page served from the origin registered on
your integration. That is what stops anyone else from putting your card form on their site.

Copy [`paylink-fields.html`](paylink-fields.html) out of this package and serve it from that
origin, over HTTPS. Any static host will do — it has no server-side logic.

```text
https://shop.example.com/paylink-fields.html
```

Two rules, and both fail quietly if you break them:

- **It must be the registered origin.** Not a different subdomain, not a tunnel you forgot
  to register. The gateway refuses to render into an origin it does not know.
- **It must be HTTPS.** A plain-HTTP page cannot host the fields at all.

Do not edit the page's script. Style it as you like.

## 2. Create the payment \[your server\]

Your server calls `POST /v2/integration/init` the same way it does for a hosted checkout,
with one addition: `mode: "fields"`.

```json
{
  "mode": "fields",
  "order_title": "Wireless headphones",
  "order_amount": "499.00",
  "currency": "EGP",
  "first_name": "Ada",
  "last_name": "Lovelace",
  "email": "ada@example.com"
}
```

The response now carries a `fields` block alongside the usual `checkout_url`:

```json
{
  "data": {
    "invoice_id": 12345,
    "checkout_url": "https://pay.getpayin.com/integration/checkout?...",
    "fields": {
      "client_token": "...",
      "sdk_url": "https://pay.getpayin.com/sdk/paylink-fields-v1.js",
      "origin": "https://shop.example.com",
      "expires_at": "2026-01-31T12:00:00Z"
    }
  }
}
```

To have the app refuse a return link it did not ask for, also send a `return_state` here: a
random value of your own, 1 to 128 letters, digits, `-` and `_`, and a fresh one for each
`/init`: a value reused is a value a link from an earlier payment can carry. See
[Refusing a link your app did not ask for](taking-payments.md#refusing-a-link-your-app-did-not-ask-for).

**Send the whole response to your app.** Not just the pieces you think it needs — the
package reads them for you in the next step.

The `client_token` authorises the card fields for this one payment and expires. Treat it
like a one-use ticket: do not cache it, do not reuse it for a second payment.

## 3. Build the session \[your app\]

`fieldsSessionFromInit` reads the `fields` block out of whatever your server forwarded. It
takes the whole envelope or just its `data` block — both work.

```ts
import { fieldsSessionFromInit } from '@getpayin/expo-checkout';

const response = await myApi.createPayment(order);
const session = fieldsSessionFromInit(response);
```

It returns `undefined` when there is no `fields` block. That is not an error — it is what a
company without hosted fields gets — so fall back to the hosted checkout:

```ts
if (!session) {
  return GetPayInCheckout.open(response.data.checkout_url, {
    returnUrl: 'myapp://payment-return',
    expectedInvoiceId: response.data.invoice_id,
  });
}
```

## 4. Show the sheet \[your app\]

```tsx
import { GetPayInPaymentSheet, PaymentWallet } from '@getpayin/expo-checkout';

const result = await GetPayInPaymentSheet.show({
  session,
  fieldsPageUrl: 'https://shop.example.com/paylink-fields.html',
  returnUrl: 'myapp://payment-return',
  amountLabel: 'EGP 499.00',
  wallets: [PaymentWallet.ApplePay, PaymentWallet.GooglePay],
});
```

Four of those are required: `session`, `fieldsPageUrl`, `returnUrl`, and the provider
around your app. Everything else is optional.

| Option                | What it does                                                                                    |
| --------------------- | ----------------------------------------------------------------------------------------------- |
| `session`             | What step 3 built.                                                                              |
| `fieldsPageUrl`       | Your page from step 1. Must be on the session's `origin`.                                       |
| `returnUrl`           | Where a wallet charge comes back to. Your app's scheme: see [Setup](setup.md#your-apps-scheme). |
| `amountLabel`         | What the pay button says until the gateway prices the payment.                                  |
| `wallets`             | Which wallets to offer. One is shown: the one that belongs on this platform.                    |
| `expectedReturnState` | The `return_state` your server sent on `/init`. A return link without it is refused.            |

Name both wallets. The sheet shows Apple Pay on iOS and Google Pay on Android, and nothing
on a device that supports neither. Apple Pay also needs your origin verified with Apple —
see [Google Pay on Android](google-pay.md) for the Android side.

## 5. Read the result \[your app\]

The sheet resolves with the same `CheckoutResult` the hosted checkout gives you, so the
code you already have for reading one still applies.

```tsx
switch (result.status) {
  case 'paid':
    await myApi.confirmPayment(result.invoiceId);
    break;

  case 'not_paid':
    // A code means the package decided this itself, and a genuine decline has
    // none. Most codes mean nobody knows how the charge ended: check the invoice
    // and do not ask the payer to pay again. `card_acceptance_paused` is the
    // exception, because nothing was charged. See the table below.
    if (result.code) {
      await myApi.checkInvoice(session.invoiceId);
    }
    break;

  case 'cancelled':
    // The payer closed the sheet. Nothing was charged.
    break;
}
```

The rules for `code` are the same as for the hosted checkout, and they matter more here
because the sheet stays open after a decline: see
[`code` on a `not_paid`](taking-payments.md#code-on-a-not_paid).

### Held, refused and paused payments

Three answers from GetPayIn have their own handling, because the wrong one either charges
the payer twice or sends them somewhere that cannot help.

| What GetPayIn said                                        | What the sheet does                                                                      | `code` on the result     |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ------------------------ |
| `pending: true` on a charge, or a `409` `payment_pending` | Ends, and tells the payer it is being confirmed and they must not pay again.             | `payment_pending`        |
| `payment_refused`                                         | Stays open. The attempt was refused before 3-D Secure began, so the payer can try again. | none, while it retries   |
| `card_acceptance_paused` (a `423`)                        | Ends, and tells the payer card payments are paused. The hosted checkout is paused too.   | `card_acceptance_paused` |

**`payment_pending` means the payment may still go through.** The bank did not answer in
time. Do not offer another payment, and do not open the hosted checkout. If the payment went
through, the `invoice.paid` webhook follows and your server's status check reports it paid.
If it did not, the invoice becomes payable again later. The same holds
for a wallet payment. A saved card your own server holds the same way is returned as
`{ status: 'not_paid', code: 'payment_pending' }`, which the sheet words and ends on in the
same manner.

**`card_acceptance_paused` means nothing was charged.** Tell the payer to try later or to
contact the merchant. Neither a retry nor the hosted checkout can work while it lasts.

Every `code` the sheet can report, and what to do:

| `code`                                                                                       | Was the payer charged? | What to do                                                   |
| -------------------------------------------------------------------------------------------- | ---------------------- | ------------------------------------------------------------ |
| none                                                                                         | No                     | Show `message`. The payer can try again.                     |
| `payment_pending`                                                                            | Maybe                  | Wait for the webhook. Do not take payment again.             |
| `outcome_unknown`                                                                            | Maybe                  | Check the invoice on your server. Do not take payment again. |
| `card_acceptance_paused`                                                                     | No                     | Tell the payer to try later.                                 |
| `checkout_unavailable`                                                                       | No                     | Only with `fallBackToHostedCheckout` off. Offer another way. |
| `wrong_invoice`, `wrong_return_state`, `unreadable_return_link`, `unexpected_invoice_status` | Maybe                  | Check the invoice on your server.                            |

## 6. Confirm it \[your server\]

Nothing above is proof of payment. Confirm the invoice on your server, and treat the
`invoice.paid` webhook as the answer — it arrives whether or not the app was still open.
[Security model](security.md) explains why.

## Falling back to the hosted checkout

Some payments the fields simply cannot take: a company without hosted fields, an expired
client token, a page served from the wrong origin.

The hosted checkout is not offered for every failure. It is not offered when the payment may
still go through (`payment_pending`), when the invoice is already paid, or when card
payments are paused (`card_acceptance_paused`): in each, another way to pay is the wrong
answer. See [Held, refused and paused payments](#held-refused-and-paused-payments).

By default the sheet hands those payers to the hosted checkout rather than leaving them
stuck. That is `fallBackToHostedCheckout`, and it is on. Leave it on unless you are
deliberately testing the failures:

```ts
const result = await GetPayInPaymentSheet.show({
  session,
  fieldsPageUrl,
  returnUrl,
  fallBackToHostedCheckout: false, // the failures surface instead of being handled
});

console.log('the sheet ended with:', result);
```

Log the result. With the fallback off nothing is handed over, so `onHandover` is never
called; it logs only when the fallback is on.

## Saved cards

The sheet can show cards the payer has already saved, but it cannot charge one for you.
The token that names a saved card never reaches a device — GetPayIn delivers it to your
webhook — and charging it is signed with your hash token. So both halves belong to your
server, and you pass them in.

```tsx
await GetPayInPaymentSheet.show({
  session,
  fieldsPageUrl,
  returnUrl,
  savedCards: await myApi.savedCardsFor(customerId),
  chargeSavedCard: (card) => myApi.chargeSavedCard(card.id, orderId),
});
```

`chargeSavedCard` returns a `CheckoutResult`, the same shape as everything else, or a
request to show the issuer's check (below). Map your server's answer into one of those:
a result whose `status` is not `paid`, `not_paid` or `cancelled`, such as your server's
own body forwarded as it stands, is not read, and the sheet settles with `outcome_unknown`.

**If the issuer wants to challenge the payer**, GetPayIn answers your server's charge with a
`202`: `requires_authentication`, a `step_up_url` and an `access_token`. Nothing has been
charged yet. A result cannot say that, so answer with a request instead:

```tsx
chargeSavedCard: async (card) => {
  const charge = await myApi.chargeSavedCard(card.id, orderId);

  if (charge.requiresAuthentication) {
    return {
      requiresAuthentication: true,
      stepUpUrl: charge.stepUpPageUrl,
      invoiceId: charge.invoiceId,
      returnState: charge.returnState,
    };
  }

  return charge.result;
},
```

The sheet loads `stepUpUrl` in its own web view and ends with the result the return link at
the end of the check carries.

- **`stepUpUrl` is a page of your server, not GetPayIn's `step_up_url`.** The issuer only
  renders its form for a POST that carries the `access_token`. Your page makes the POST: it
  is a page with a form that holds the token in a field named `JWT` and submits itself to
  GetPayIn's `step_up_url`, served to the app by your server. The token does reach the
  device's web view that way, inside your page. It stays out of the app's JavaScript and out
  of the answer `chargeSavedCard` returns. **Never put the token in `stepUpUrl`**: an address
  is kept in the web view's history and in logs.
- **`stepUpUrl` has to be an `https:` address.** The page carries the access token in a form,
  so a plain `http:` address, or any other scheme, is not shown: the sheet settles with
  `outcome_unknown` and does not offer another card, because the charge is alive on your
  server. Test it against an `https:` address too, for example a tunnel.
- **`invoiceId` is the invoice the charge made**, from the `202`. The check ends on a return
  link, and this is what ties the link to this charge: a link naming another invoice, or
  none, is passed over and the sheet goes on waiting.
- **Your server completes the authentication.** When the issuer sends the payer back, your
  server calls `tokens/authentication/complete` with the `card_token`, `invoice_id` and
  `authentication_transaction_id` from the `202`. It answers with JSON, not a redirect, so
  your server builds the return link itself and ends the payer on a page that navigates to
  it.
- **The return link is the sheet's `returnUrl` with these query fields:**

  | Field            | Value                                                                             |
  | ---------------- | --------------------------------------------------------------------------------- |
  | `success`        | `1` when the charge is paid, `0` when it is not. Leave it out if you do not know. |
  | `invoice_id`     | The invoice the charge made, the same as the `202`'s.                             |
  | `invoice_status` | Optional. `PAID` when the charge is paid.                                         |
  | `state`          | The value you pass as `returnState`.                                              |

  For example `myapp://payment-return?success=1&invoice_id=4512&invoice_status=PAID&state=k3-9_Zq`.
  When the outcome is not known, for example because `tokens/authentication/complete` timed
  out, send no `success`. The sheet then ends with `unreadable_return_link` and offers no
  retry, and your server reads the invoice.

- **Put a state on that link and pass it as `returnState`.** `tokens/charge` takes no
  `return_state`, so the value is yours to choose: your server picks it when it builds the
  link, and hands the same value to the app in the answer, as `returnState`. Use a fresh one
  for each charge. The sheet then takes only a link that carries it, and passes over any
  other, including one a web page or another app made up. The sheet does not use the
  payment's `expectedReturnState` here: a saved card charge makes its own invoice.

A payer who closes the sheet during the check may already have answered the issuer, so the
sheet reports `outcome_unknown`, never `cancelled`.

**If it rejects, the sheet does not offer the payer another card.** Your server may have
charged the card and then lost the answer, and "try another card" is how one payment
becomes two. The sheet settles with `outcome_unknown` instead, and your server reads the
invoice.

## Asking for a billing address

Off by default. The gateway renders the card number and the security code and nothing
else, so without an address the charge goes out against your company's placeholder, and
the issuer's address check is matched against that.

Turn it on where your company collects one:

```ts
await GetPayInPaymentSheet.show({
  session,
  fieldsPageUrl,
  returnUrl,
  collectBillingAddress: true,
  billingCountry: 'EG',
});
```

This adds a name row to the card box as well, because the gateway ignores an address that
does not carry one.

## Letting the payer keep the card

```ts
keepTheCard: true,
```

This adds a row to the card box asking the payer to keep the card for next time. The
wording is GetPayIn's own, not yours: the card networks want explicit agreement before a
card is stored, and only the party that showed the words can evidence what was agreed to.

Setting `keepTheCard` on the sheet is not enough on its own. Your server has to ask for the
card to be kept when it creates the payment, with two fields on `/init`:

```json
{
  "mode": "fields",
  "tokenize": true,
  "tokenization_consent_text": "Save this card for faster checkout next time."
}
```

- **`tokenize: true`** keeps the card from the sale the payer is already making.
- **`tokenization_consent_text`** is the wording your own screen showed the payer. Without
  it, `/init` answers `422 tokenize_consent_required`.

Your text is your account of what the payer saw. It is not the agreement. Nothing is kept
until the payer ticks GetPayIn's row in the card box, which is why the sheet has to draw it.
A payment opened with `tokenize` and shown without `keepTheCard` is paid, and keeps no card.

The saved card's token arrives on your `card_token.created` webhook, never in the app.

## Styling and wording

Every colour and every word can be replaced.

```ts
style: { accent: '#009C95', radius: 12 },
strings: { pay: 'Pay now' },
```

See `PaymentSheetStyle` and `PaymentSheetStrings` in the [API reference](api.md).

## Building your own screen

If the sheet's layout is not what you want, the pieces it is built from are exported:
`PaymentSheetView`, `CardBox`, `WalletButton` and `BillingFormView`. You own the layout;
they keep the card fields and the wallet behaving.

That is a larger job than configuring the sheet, and you take on the states the sheet
handles for you — expiry, failure, hand-over. Start from the sheet and move to the pieces
only when you must.

## If hosted fields are not available

`fieldsSessionFromInit` returning `undefined` is the signal. It means `/init` answered with
no `fields` block, which happens when:

- hosted fields are not enabled on your company, or
- the integration has no registered origin.

Both are account settings rather than code. Until they are sorted, the fallback in step 3
keeps your app taking payments through the hosted checkout.

## Testing it

| What to try                                    | What you should see                            |
| ---------------------------------------------- | ---------------------------------------------- |
| Pay with a test card                           | The sheet prices the payment, then confirms it |
| Close the sheet mid-payment                    | `cancelled`, nothing charged                   |
| Serve the page from an unregistered origin     | The payer goes to the hosted checkout          |
| Turn `fallBackToHostedCheckout` off and repeat | A `not_paid` with a `code`                     |

Watch what the card box reports while you work:

```ts
onDiagnostic: (note) => console.log(note),
```

## Next

- [Taking payments](taking-payments.md) — the hosted checkout, and reading a result in full
- [Google Pay on Android](google-pay.md) — approval and device requirements
- [Security model](security.md) — what the package guarantees and what your server must do
- [Troubleshooting](troubleshooting.md) — the failures that are silent
- [API reference](api.md) — every export, option and type
