import { describe, expect, it } from 'vitest';

import { fieldsChannelShim, readStartAnswer, startAnswerCommand } from '../src/sheet/fieldsChannel';

/** Runs a script the way a web view would, over a fake React Native bridge. */
function inPage(script: string, host?: { postMessage: (raw: string) => void }): string[] {
  const posted: string[] = [];
  const window: Record<string, unknown> = {};

  if (host !== undefined) {
    window['ReactNativeWebView'] = {
      postMessage: (raw: string) => {
        host.postMessage(raw);
        posted.push(raw);
      },
    };
  }

  new Function('window', script)(window);

  return posted;
}

describe('fieldsChannelShim', () => {
  /*
   * The page posts through a channel named on the window, which is what a Flutter channel
   * looks like. Putting the React Native bridge behind that name is what lets both
   * packages ask merchants to host one page.
   */
  it('puts the React Native bridge behind the name the page posts to', () => {
    const posted: string[] = [];
    const window: Record<string, unknown> = {
      ReactNativeWebView: { postMessage: (raw: string) => posted.push(raw) },
    };

    new Function('window', fieldsChannelShim())(window);

    const channel = window['PayLinkFields'] as { postMessage: (raw: string) => void };

    channel.postMessage('{"type":"ready"}');

    expect(posted).toEqual(['{"type":"ready"}']);
  });

  it('names whichever channel it was built for', () => {
    expect(fieldsChannelShim('Other')).toContain('window["Other"]');
  });

  it('leaves a window with no bridge alone rather than failing', () => {
    const window: Record<string, unknown> = {};

    expect(() => {
      new Function('window', fieldsChannelShim())(window);
    }).not.toThrow();
    expect(window['PayLinkFields']).toBeUndefined();
  });
});

describe('startAnswerCommand', () => {
  /* A React Native web view reports nothing back, so the page says it on the channel. */
  it('posts that the page had the card page’s script', () => {
    const script = `${fieldsChannelShim()}\n${startAnswerCommand('!!(window.__paylinkHost && true);')}`;
    const posted = inPage(script, { postMessage: () => {} });

    expect(posted).toHaveLength(1);
    expect(readStartAnswer(posted[0] as string)).toBe(false);
  });

  it('posts that it did when the page is the card page', () => {
    const window: Record<string, unknown> = {};
    const posted: string[] = [];

    window['ReactNativeWebView'] = { postMessage: (raw: string) => posted.push(raw) };
    window['__paylinkHost'] = { start: () => {} };

    const script = `${fieldsChannelShim()}\n${startAnswerCommand(
      '!!(window.__paylinkHost && (window.__paylinkHost.start({}), true));',
    )}`;

    new Function('window', script)(window);

    expect(readStartAnswer(posted[0] as string)).toBe(true);
  });
});

describe('readStartAnswer', () => {
  it('is nothing for every message the page itself sends', () => {
    expect(readStartAnswer('{"type":"ready","amountMinor":1}')).toBeUndefined();
    expect(readStartAnswer('not json')).toBeUndefined();
    expect(readStartAnswer('[true]')).toBeUndefined();
    expect(readStartAnswer('{"paylinkHostStarted":"yes"}')).toBeUndefined();
  });
});
