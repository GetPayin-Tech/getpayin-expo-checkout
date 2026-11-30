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

/**
 * The start command, wrapped so the page answers whether it had the card page's script.
 *
 * Flutter reads that answer from the script's own value. A React Native web view runs a
 * script and reports nothing back, so the answer is posted on the same channel the page's
 * events arrive on and read by {@link readStartAnswer}. An address that served some other
 * page — an error page, a tunnel's interstitial — answers `false`, and a page that did not
 * load is not one the payer can be left in front of.
 */
export function startAnswerCommand(startCommand: string): string {
  const started = JSON.stringify(START_ANSWER_KEY);

  return `(function () {
  var started = ${startCommand}
  var channel = window[${JSON.stringify(FIELDS_CHANNEL_NAME)}];

  if (channel && typeof channel.postMessage === 'function') {
    var answer = {};
    answer[${started}] = !!started;
    channel.postMessage(JSON.stringify(answer));
  }
})();
true;`;
}

/**
 * Whether `raw` is the host's own start answer, and what it said.
 *
 * `undefined` for everything else, which is every message the page itself sends.
 */
export function readStartAnswer(raw: string): boolean | undefined {
  try {
    const parsed: unknown = JSON.parse(raw);

    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return undefined;
    }

    const answer = (parsed as Record<string, unknown>)[START_ANSWER_KEY];

    return typeof answer === 'boolean' ? answer : undefined;
  } catch {
    return undefined;
  }
}
