import * as Linking from 'expo-linking';

import { isOwnSchemeLink } from '../core/navigation';
import { matchesReturnUrl } from '../core/returnUrl';

/** Stops a watcher started by {@link watchForReturnUrl}. */
export interface DeepLinkWatcher {
  readonly stop: () => void;
}

/**
 * Watches for the return link arriving as a deep link.
 *
 * Only a link that arrives while the watcher runs is read, so the link the app was opened
 * with is never passed on. Each watcher passes on the return link at most once.
 *
 * A link in the return scheme or in one of `ownSchemes` that is not the return link is
 * passed to `onOtherAppLink`, as often as it arrives.
 */
export function watchForReturnUrl(
  returnUrl: string,
  onMatch: (url: string) => void,
  onOtherAppLink?: (url: string) => void,
  ownSchemes: readonly string[] = [],
): DeepLinkWatcher {
  let matched = false;

  const handle = (url: string): void => {
    if (matchesReturnUrl(url, returnUrl)) {
      if (!matched) {
        matched = true;
        onMatch(url);
      }

      return;
    }

    if (isOwnSchemeLink(url, { returnUrl, ownSchemes, isTopFrame: true })) {
      onOtherAppLink?.(url);
    }
  };

  const subscription = Linking.addEventListener('url', ({ url }) => handle(url));

  return {
    stop: () => {
      subscription.remove();
    },
  };
}
