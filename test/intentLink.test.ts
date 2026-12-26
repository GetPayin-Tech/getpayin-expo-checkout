import { describe, expect, it } from 'vitest';

import { readIntentTargets } from '../src/core/intentLink';
import type { NavigationContext } from '../src/core/navigation';

const CONTEXT: NavigationContext = {
  returnUrl: 'myapp://payment-return',
  ownSchemes: ['com.shop.app'],
  isTopFrame: true,
};

describe('readIntentTargets', () => {
  it('is nothing for a link that is not an intent link', () => {
    expect(readIntentTargets('https://bank.example/step-up', CONTEXT)).toBeUndefined();
  });

  it('reads the app the link names and the page it falls back to', () => {
    const targets = readIntentTargets(
      'intent://pay/9f2#Intent;scheme=bankapp;S.browser_fallback_url=' +
        encodeURIComponent('https://bank.example/step-up') +
        ';end',
      CONTEXT,
    );

    expect(targets?.app).toBe('bankapp://pay/9f2');
    expect(targets?.web).toBe('https://bank.example/step-up');
  });

  /**
   * A `scheme` of `https` names a page, not an app. There is nothing to hand the phone,
   * and the payer was being told their phone was missing an app that was never needed.
   */
  it('reads a link whose own scheme is a web page as that page', () => {
    const targets = readIntentTargets(
      'intent://bank.example/step-up#Intent;scheme=https;end',
      CONTEXT,
    );

    expect(targets?.app).toBeUndefined();
    expect(targets?.web).toBe('https://bank.example/step-up');
  });

  it('prefers the named fallback over the link’s own page', () => {
    const targets = readIntentTargets(
      'intent://bank.example/step-up#Intent;scheme=https;S.browser_fallback_url=' +
        encodeURIComponent('https://bank.example/fallback') +
        ';end',
      CONTEXT,
    );

    expect(targets?.web).toBe('https://bank.example/fallback');
  });

  it('names nothing when the link carries no scheme', () => {
    const targets = readIntentTargets('intent://pay/9f2#Intent;end', CONTEXT);

    expect(targets).toEqual({});
  });

  it('refuses an app scheme a checkout may not open', () => {
    const targets = readIntentTargets(
      'intent://details?id=com.bank#Intent;scheme=market;end',
      CONTEXT,
    );

    expect(targets?.app).toBeUndefined();
  });

  it("refuses the host app's own scheme", () => {
    const targets = readIntentTargets('intent://orders/1#Intent;scheme=com.shop.app;end', CONTEXT);

    expect(targets?.app).toBeUndefined();
  });

  it('refuses an intent link naming another intent link', () => {
    const targets = readIntentTargets('intent://pay#Intent;scheme=intent;end', CONTEXT);

    expect(targets?.app).toBeUndefined();
  });

  it('refuses a fallback that is not a web page', () => {
    const targets = readIntentTargets(
      'intent://pay/9f2#Intent;scheme=bankapp;S.browser_fallback_url=' +
        encodeURIComponent('myapp://payment-return?success=1') +
        ';end',
      CONTEXT,
    );

    expect(targets?.app).toBe('bankapp://pay/9f2');
    expect(targets?.web).toBeUndefined();
  });

  it('refuses a fallback whose escapes cannot be decoded', () => {
    const targets = readIntentTargets(
      'intent://pay/9f2#Intent;scheme=bankapp;S.browser_fallback_url=https%3A%2F%2Fbank.example%2F%E0%A4%A;end',
      CONTEXT,
    );

    expect(targets?.web).toBeUndefined();
  });

  it('reads a link with no details block at all', () => {
    expect(readIntentTargets('intent://pay/9f2', CONTEXT)).toEqual({});
  });

  it('ignores a details part carrying no value', () => {
    const targets = readIntentTargets('intent://pay/9f2#Intent;end;scheme=bankapp;end', CONTEXT);

    expect(targets?.app).toBe('bankapp://pay/9f2');
  });
});

describe('a page the web view could not be handed', () => {
  /** It passes every rule and still loads nothing, so the payer would see a failed page. */
  it('is refused as a fallback', () => {
    const targets = readIntentTargets(
      'intent://pay/9f2#Intent;scheme=bankapp;S.browser_fallback_url=' +
        encodeURIComponent('https://[bad/path') +
        ';end',
      CONTEXT,
    );

    expect(targets?.web).toBeUndefined();
  });
});
