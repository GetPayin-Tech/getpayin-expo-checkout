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

- **It must be the registered origin.** Not a different subdomain, not a temporary address you forgot
  to register. The gateway refuses to render into an origin it does not know.
- **It must be HTTPS.** A plain-HTTP page cannot host the fields at all.

The page needs your GetPayIn host, so it can load GetPayIn's SDK. Build the page with
`buildFieldsPageHtml({ sdkUrl })`, where `sdkUrl` is the `sdk_url` your server gets from
`/init`:

```ts
import { buildFieldsPageHtml } from '@getpayin/expo-checkout';

const html = buildFieldsPageHtml({ sdkUrl: 'https://pay.getpayin.com/sdk/paylink-fields-v1.js' });
```

Or, if you copy `paylink-fields.html`, replace both `<YOUR-GETPAYIN-HOST>` placeholders in
it with your GetPayIn host, for example `https://pay.getpayin.com`. Leave the rest of the
page's script as it is. Style the page as you like.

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
    expectedReturnState: returnState, // the return_state your server sent on /init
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
  expectedReturnState: returnState, // the return_state your server sent on /init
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
    // Confirm with the invoice id your server created, not the one in the result.
    await myApi.confirmPayment(session.invoiceId);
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
  expectedReturnState: returnState,
  fallBackToHostedCheckout: false, // the failures surface instead of being handled
});

console.log('the sheet ended with:', result);
```

Log the result. With the fallback off nothing is handed over, so `onHandover` is never
called; it logs only when the fallback is on.

## Saved cards

A token is never handed to your app's code, in either direction: the sheet is told which
card the payer picked, and your server is the only thing that can charge it. (The package
reads no token into any result: take it from the `card_token.created` webhook, never from
the link.) So saved cards work like this:

1. A card is vaulted by a payment carrying `tokenize: true`, either the sheet's own, as
   [Letting the payer keep the card](#letting-the-payer-keep-the-card) describes, or a hosted one, or by a verification
   run through `/v2/integration/tokens/init`, which the sheet cannot take.
2. Your server keeps the token it gets back against your own customer.
3. The sheet shows what you pass in `savedCards` and tells you which one the payer picked.
4. `chargeSavedCard` is **your server's** call to `/v2/integration/tokens/charge`, signed
   with your hash token. The app never holds it.
5. What `chargeSavedCard` returns is a claim of payment, held to the same rule as every
   other: a `paid` naming an `invoiceStatus` other than `PAID` is reported as `not_paid`.
   Always pass `invoiceStatus`: a `paid` without one is taken as it stands. A charge on a
   token makes its own invoice, so the sheet does not hold it to `expectedInvoiceId`.
   Return that invoice's `invoice_id` and `paid_status` as `invoiceId` and `invoiceStatus`.
   Past that rule the sheet takes the result as your server reports it: your server
   confirms the charge.
6. GetPayIn's answer says how the charge went. A `201` with `success: true` is a charge, a
   `202` is the issuer's challenge, and a `422` with `success: false` is a decline, which
   you return as `not_paid` with no code so the payer can try again. Anything else may have
   come after the card was charged: a server error, a timeout, an answer you cannot read.
   Return `CheckoutResultCode.OutcomeUnknown` for it, never a decline.
7. When the issuer wants to challenge the payer, your server gets back what the challenge
   needs. Open it with `GetPayInCheckout.open` inside `chargeSavedCard` and return what it
   settles with: the sheet holds the one-checkout-at-a-time guard, and lends its place to
   one checkout at a time while `chargeSavedCard` runs. The challenge answers on a return link, and your server has to tie
   that link to this charge. Make a fresh `return_state` for each challenge (1 to 128
   letters, digits, `-` and `_`), hand it to the app with the challenge URL, and put it as
   `state` on every return link the challenge page sends at the end: success, decline and
   unconfirmed. Pass it as `expectedReturnState`. Without it the first link to the return
   URL settles the checkout, whoever sent it. If your server has charged before it answers
   the app, pass that invoice's `invoice_id` as `expectedInvoiceId` as well. Serve the
   challenge page over `https:`; the package accepts `http:` only so local development
   works. A payer who closes the challenge may have answered the issuer first, so a
   `cancelled` from it is reported as `CheckoutResultCode.OutcomeUnknown`.
8. A server error from your own server after the charge left is not a decline: return
   `CheckoutResultCode.OutcomeUnknown`, never a result that invites another card. A
   rejected promise does the same.
9. A charge your server holds because the bank has not answered is returned as `not_paid`
   with `CheckoutResultCode.PaymentPending`. The sheet ends on it in its own words and
   offers no other card: that charge may still go through. Any answer carrying
   `payment_pending` is reported as `not_paid`, whatever status it came with. The one
   exception is `cancelled`: with `payment_pending` it is reported as
   `CheckoutResultCode.OutcomeUnknown`.

```tsx
await GetPayInPaymentSheet.show({
  session,
  fieldsPageUrl,
  returnUrl,
  expectedReturnState: returnState,
  savedCards: await myApi.savedCardsFor(customerId),
  chargeSavedCard: async (card) => {
    const charge = await myApi.chargeSavedCard(card.id, orderId);

    if (charge.challengeUrl === undefined) {
      return charge.result;
    }

    return GetPayInCheckout.open(charge.challengeUrl, {
      returnUrl,
      expectedReturnState: charge.returnState,
    });
  },
});
```

`charge.result`, `charge.challengeUrl` and `charge.returnState` are what your own server
answers with: it maps GetPayIn's answer into a `CheckoutResult` as steps 5 to 9 say, or
hands the app the address of its challenge page and the `return_state` it made for it. A result whose `status` is not `paid`, `not_paid` or `cancelled`,
such as your server's own body forwarded as it stands, is not read, and the sheet settles
with `outcome_unknown`.

### The challenge page on your server

The sheet never shows the issuer's page. Your server serves the page, and the app opens it
as a checkout. GetPayIn's `step_up_url` and `access_token` stay on your server and in that
page, and never reach the app's JavaScript or the answer `chargeSavedCard` returns. For a
charge that asks the issuer, your server does this:

1. It calls `tokens/authentication/setup` with the `card_token` and a `reference`. The
   answer holds a device data collection URL, an access token and a reference id.
2. It answers the app with the address of a page of its own, for example `/3ds/<reference>`,
   on an `https:` address, and with a fresh `return_state` for this challenge. That page posts the access token, in a form field named `JWT`,
   into a hidden frame on the device data collection URL, so the issuer can profile the
   device. The access token is in that page's form, never in the address.
3. When the profiling is done, or a short wait is up, the page asks your server to send
   `tokens/charge`. The charge carries the payer's `customer_ip` and `user_agent`, taken
   from the payer's own request and never invented, and the authentication fields: the
   `authentication_reference_id` from step 1 and the `authentication_return_url`, an
   address of your server the issuer sends the payer back to. A charge sent without them is
   not authenticated, and the issuer is never asked. Send each charge once: a reload of
   the page must not put a second charge on the card.
4. GetPayIn answers the charge with a `202`: `requires_authentication`, a `step_up_url`, an
   `access_token`, an `invoice_id` and an `authentication_transaction_id`. Nothing has been
   charged yet. The page now shows the challenge: a form that holds the token in a field
   named `JWT` and submits itself to GetPayIn's `step_up_url`. The issuer only renders its
   form for a POST that carries the token.
5. When the issuer sends the payer back to the `authentication_return_url`, your server
   calls `tokens/authentication/complete` with the `card_token`, `invoice_id` and
   `authentication_transaction_id` from the `202`. It answers with JSON, not a redirect, so
   your server builds the return link itself and ends the payer on a page that navigates
   to it.

A server that sends the charge only after the page has profiled the device does not have
the `202`'s `invoice_id` when it answers the app, so the app has none to pass as
`expectedInvoiceId`. The `return_state` binds the checkout instead: it exists before the
charge, and the return link below carries it. Your server confirms the charge either way,
and the link still carries the invoice.

The return link is your sheet's `returnUrl` with these query fields:

| Field            | Value                                                                             |
| ---------------- | --------------------------------------------------------------------------------- |
| `success`        | `1` when the charge is paid, `0` when it is not. Leave it out if you do not know. |
| `invoice_id`     | The invoice the charge made, the same as the `202`'s.                             |
| `invoice_status` | Optional. `PAID` when the charge is paid.                                         |
| `state`          | The `return_state` you gave the app. Send it on every link, whatever the outcome. |

For example
`myapp://payment-return?success=1&invoice_id=4512&invoice_status=PAID&state=7f3a9c1e2b4d5a60`.
When the outcome is not known, for example because `tokens/authentication/complete` timed
out, send no `success`, and still send the `state`. The checkout then ends with `unreadable_return_link`, which the sheet
does not offer a retry for, and your server reads the invoice.

A payer who closes the challenge during the check may already have answered the issuer, so
the sheet reports `outcome_unknown`, never `cancelled`.

**If `chargeSavedCard` rejects, the sheet does not offer the payer another card.** Your
server may have charged the card and then lost the answer, and "try another card" is how
one payment becomes two. The sheet settles with `outcome_unknown` instead, and your server
reads the invoice.

**The sheet's place is lent to one checkout at a time, and only while `chargeSavedCard`
runs.** JavaScript cannot tell which call opened a checkout, so during that time a checkout
opened from anywhere takes the place, the first one first. A checkout opened while another
is running on the loan is refused with `GetPayInSessionBusyError`, and once that one ends
the next can take the place again, until `chargeSavedCard` returns. Open nothing else
while a saved card is being charged. A checkout opened while the sheet is up and no charge
is running is refused too.

## Asking for a billing address

Off by default. The gateway renders the card number and the security code and nothing
else, so without an address the issuer has no billing address to check.

Turn it on where you collect one:

```ts
await GetPayInPaymentSheet.show({
  session,
  fieldsPageUrl,
  returnUrl,
  expectedReturnState: returnState,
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
| Close the sheet mid-payment                    | `outcome_unknown`, or the answer if in hand    |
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
