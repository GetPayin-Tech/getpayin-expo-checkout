import { FIELDS_CHANNEL_NAME } from './fieldsPage';

/**
 * The script that lets the hosted page post to a React Native web view.
 *
 * The page posts through `window[CHANNEL]`, which is what a Flutter JavaScript channel
 * looks like, and a React Native web view offers `window.ReactNativeWebView` instead. This
 * puts the one in front of the other, so the page both packages ask merchants to host is
 * byte-identical for both and neither needs its own copy.
 *
 * It runs before the page's own script, which is the only moment the channel can be in
 * place before the page first posts. It adds nothing else: scripting this web view is
 * deliberate and safe because the page shows no wallet, and the wallet lives on its own
 * surface, which is never scripted at all.
 */
export function fieldsChannelShim(channel: string = FIELDS_CHANNEL_NAME): string {
  const name = JSON.stringify(channel);

  return `(function () {
  var host = window.ReactNativeWebView;

  if (host && typeof host.postMessage === 'function') {
    window[${name}] = { postMessage: function (raw) { host.postMessage(raw); } };
  }
})();
true;`;
}

/** The field the host's own start answer carries, which no page event has. */
const START_ANSWER_KEY = 'paylinkHostStarted';

/** What one start answer said, and who said it. */
export interface StartAnswer {
  /** Whether the address served a page with the card page's script on it. */
  readonly started: boolean;

  /** The key the answer was posted with, which only this page was handed. */
  readonly pageKey?: string;
}

/**
 * The start command, wrapped so the page answers whether it had the card page's script.
 *
 * Flutter reads that answer from the script's own value. A React Native web view runs a
 * script and reports nothing back, so the answer is posted on the same channel the page's
 * events arrive on and read by {@link readStartAnswer}. An address that served some other
 * page — an error page, a development tunnel's own page — answers `false`, and a page that
 * did not load is not one the payer can be left in front of.
 *
 * It carries the key the page was handed, for the same reason every page event does: the
 * channel is shared with every frame the page holds, and an answer anything else could
 * post is one anything else could use to fail a page that is live and correct.
 *
 * A start that throws is an answer too. Without the catch the command would leave before
 * posting anything, and the box would wait for a page that is never coming.
 */
export function startAnswerCommand(
  startCommand: string,
  options: { readonly pageKey?: string; readonly channel?: string } = {},
): string {
  const name = JSON.stringify(options.channel ?? FIELDS_CHANNEL_NAME);
  const key = JSON.stringify(options.pageKey ?? null);

  return `(function () {
  var started = false;

  try {
    started = ${startCommand}
  } catch (cause) {
    started = false;
  }

  var channel = window[${name}];

  if (channel && typeof channel.postMessage === 'function') {
    channel.postMessage(JSON.stringify({
      ${JSON.stringify(START_ANSWER_KEY)}: !!started,
      pageKey: ${key}
    }));
  }
})();
true;`;
}

/**
 * The host's own start answer in `raw`, or `undefined` for everything else.
 *
 * Everything else is every message the page itself sends, which the box reads as an event.
 */
export function readStartAnswer(raw: string): StartAnswer | undefined {
  try {
    const parsed: unknown = JSON.parse(raw);

    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return undefined;
    }

    const fields = parsed as Record<string, unknown>;
    const started = fields[START_ANSWER_KEY];
    const pageKey = fields['pageKey'];

    if (typeof started !== 'boolean') {
      return undefined;
    }

    return { started, ...(typeof pageKey === 'string' ? { pageKey } : {}) };
  } catch {
    return undefined;
  }
}
