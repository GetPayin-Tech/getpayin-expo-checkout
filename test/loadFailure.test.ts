import { describe, expect, it } from 'vitest';

import { isInterruptedLoad, isPageHttpFailure } from '../src/webview/loadFailure';

const PAGE = 'https://pay.getpayin.com/checkout/abc';

describe('isInterruptedLoad', () => {
  /**
   * One bank redirect replacing another during 3-D Secure cancels the first. Read as a
   * failure it would put an error over a payment that is still going.
   */
  it('knows the two iOS codes that mean a load was stopped', () => {
    expect(isInterruptedLoad(-999)).toBe(true);
    expect(isInterruptedLoad(102)).toBe(true);
  });

  it('leaves every real failure alone', () => {
    for (const code of [-1, -2, -8, -16, 404, 500, undefined]) {
      expect(isInterruptedLoad(code)).toBe(false);
    }
  });
});

describe('isPageHttpFailure', () => {
  /** An HTTP error is reported for every request the page makes, not only the document. */
  it('is the page only when the error carries the page’s own address', () => {
    expect(isPageHttpFailure({ failedUrl: PAGE, pageUrl: PAGE })).toBe(true);
    expect(isPageHttpFailure({ failedUrl: `${PAGE}?x=1`, pageUrl: PAGE })).toBe(true);
    expect(
      isPageHttpFailure({ failedUrl: 'https://analytics.example/beacon.js', pageUrl: PAGE }),
    ).toBe(false);
  });

  /** iOS names no address, and reports one only for a document the web view loads. */
  it('takes an unnamed error before the first page as that page answering', () => {
    expect(isPageHttpFailure({ pageUrl: PAGE, beforeFirstPage: true })).toBe(true);
    expect(isPageHttpFailure({ pageUrl: PAGE, beforeFirstPage: false })).toBe(false);
    expect(isPageHttpFailure({ pageUrl: PAGE })).toBe(false);
  });

  it('is nothing when there is no page to compare against', () => {
    expect(isPageHttpFailure({ failedUrl: PAGE })).toBe(false);
  });
});
