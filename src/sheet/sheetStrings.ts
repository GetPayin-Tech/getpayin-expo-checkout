/** Every word the payment sheet shows a payer, so an app in another language replaces them. */
export interface PaymentSheetStrings {
  /** The divider above the card list. */
  readonly orPayUsing?: string;

  /** The heading over the payer's vaulted cards. */
  readonly saved?: string;

  /** The heading over the ways to pay that are not saved. */
  readonly newPaymentMethod?: string;

  /** The row that opens the card form. */
  readonly newCard?: string;

  /** The link to the full list of saved cards. */
  readonly viewMore?: string;

  /** The title of the saved-card list. */
  readonly selectCard?: string;

  /** The title of the card form. */
  readonly addNewCard?: string;

  /** The label over the card box. */
  readonly cardInformation?: string;

  /** The placeholder in the card box's own name row. */
  readonly nameOnCard?: string;

  /** The placeholder in the card number field, which the gateway renders. */
  readonly cardNumber?: string;

  /** The placeholder in the expiry field. */
  readonly expiry?: string;

  /** The placeholder in the security code field, which the gateway renders. */
  readonly securityCode?: string;

  /** The label over the billing address. */
  readonly billingAddress?: string;

  /** What the sheet says once the payment has gone through. */
  readonly paymentComplete?: string;

  /** What it says while the charge is running and there is nothing to answer. */
  readonly processing?: string;

  /**
   * Never "try another card": the card may already have been charged, and asking again is
   * how one payment becomes two.
   */
  readonly outcomeUnknown?: string;

  /**
   * What the sheet says when the bank has not answered a charge, so it may still go through.
   * Never "try another card": that is how one payment becomes two.
   */
  readonly paymentPending?: string;

  /** What the sheet says when card payments are paused for this merchant. */
  readonly cardPaymentsPaused?: string;

  /** The label on the country list. */
  readonly country?: string;

  /** The placeholder for the street address. */
  readonly addressLine?: string;

  /** The placeholder for the city or town. */
  readonly city?: string;

  /** What a region is called in the United States. */
  readonly state?: string;

  /** What a region is called in Canada. */
  readonly province?: string;

  /** What a postal code is called outside the United States. */
  readonly postalCode?: string;

  /** What a postal code is called in the United States. */
  readonly zip?: string;

  /** What a screen reader announces for the close button. */
  readonly close?: string;

  /** What a screen reader announces for the back button. */
  readonly back?: string;

  /** The pay button, which is followed by the amount. */
  readonly pay?: string;

  /** Shown beside a saved card that can no longer be charged. */
  readonly expired?: string;

  /** Shown when a charge came back refused with nothing more to say. */
  readonly cardDeclined?: string;

  /** Shown while the sheet hands a payment the fields cannot take to the checkout. */
  readonly unavailable?: string;
}

/** The sheet's own wording, in English. */
export const defaultSheetStrings: Required<PaymentSheetStrings> = {
  orPayUsing: 'Or pay using',
  saved: 'Saved',
  newPaymentMethod: 'New payment method',
  newCard: 'New card',
  viewMore: 'View more',
  selectCard: 'Select card',
  addNewCard: 'Add new card',
  cardInformation: 'Card information',
  nameOnCard: 'Name on card',
  cardNumber: 'Card number',
  expiry: 'MM / YY',
  securityCode: 'CVC',
  billingAddress: 'Billing address',
  paymentComplete: 'Payment complete',
  processing: 'Processing your payment',
  outcomeUnknown: 'We could not confirm this payment. Check with your bank before paying again.',
  paymentPending:
    'Your payment is being confirmed with your bank. Do not pay again. You will be told once it is settled.',
  cardPaymentsPaused:
    'Card payments are paused for this merchant right now. Please try again later.',
  country: 'Country or region',
  addressLine: 'Address',
  city: 'City',
  state: 'State',
  province: 'Province',
  postalCode: 'Postal code',
  zip: 'ZIP',
  close: 'Close',
  back: 'Back',
  pay: 'Pay',
  expired: 'Expired',
  cardDeclined: 'The payment did not go through. Try another card.',
  unavailable: 'This payment cannot be taken here. Continuing in the checkout.',
};

/** The wording a sheet shows, with anything the integrator left out filled in. */
export function sheetStrings(strings: PaymentSheetStrings = {}): Required<PaymentSheetStrings> {
  return { ...defaultSheetStrings, ...strings };
}
