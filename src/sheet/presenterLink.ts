import type { SheetPresenter } from '../sessions/registry';
import type { SheetSlot } from './sheetSlot';

/** Where a provider's sheet presenter is made known, and taken back. */
export interface PresenterRegistry {
  readonly register: (present: SheetPresenter) => void;
  readonly unregister: (present: SheetPresenter) => void;
}

/** Where something a provider registers is made known, and taken back. */
export interface MountRegistry<T> {
  readonly register: (item: T) => void;
  readonly unregister: (item: T) => void;
}

/**
 * Ties something a provider registers to its mount, and runs `onGone` when the mount ends
 * for good.
 *
 * The returned function is what a provider's effect runs: it registers the item and hands
 * back the cleanup. The cleanup takes the item away at once, but runs `onGone` only after a
 * microtask, and only when no later setup came in between. React runs a cleanup and then a
 * setup straight away for StrictMode's dev double-invoke, and for an `<Activity>` above the
 * provider that reveals its content again within the same turn. Answering in that gap
 * would settle something that is still on screen, and a paid answer that came later would be
 * dropped. A Suspense boundary that hides the provider runs no such cleanup, because React
 * keeps passive effects mounted there.
 */
export function createMountLink<T>(
  registry: MountRegistry<T>,
  onGone: () => void,
): (item: T) => () => void {
  let setups = 0;

  return (item) => {
    setups += 1;

    const mine = setups;

    registry.register(item);

    return () => {
      registry.unregister(item);
      void Promise.resolve().then(() => {
        if (setups === mine) {
          onGone();
        }
      });
    };
  };
}

/**
 * Ties a provider's sheet presenter to its mount, and answers an open sheet when the mount
 * ends for good, as {@link createMountLink} describes.
 *
 * A provider hidden by `<Activity>` runs the same cleanup. It is treated as not leaving
 * only when it is shown again within the same turn: nothing here can tell a hidden provider
 * from an unmounted one for longer than that, so one that stays hidden counts as gone. Its
 * open sheet is answered, and `onAbandon` then tells the provider to take the sheet away,
 * so that showing the provider again does not bring back a view that no one is waiting on.
 */
export function createPresenterLink(
  slot: SheetSlot,
  registry: PresenterRegistry,
  onAbandon: () => void = () => undefined,
): (present: SheetPresenter) => () => void {
  return createMountLink(registry, () => {
    slot.abandon();
    onAbandon();
  });
}
