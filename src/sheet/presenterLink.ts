import type { SheetPresenter } from '../sessions/registry';
import type { SheetSlot } from './sheetSlot';

/** Where a provider's sheet presenter is made known, and taken back. */
export interface PresenterRegistry {
  readonly register: (present: SheetPresenter) => void;
  readonly unregister: (present: SheetPresenter) => void;
}

/**
 * Ties a provider's sheet presenter to its mount, and answers an open sheet when the mount
 * ends for good.
 *
 * The returned function is what a provider's effect runs: it registers `present` and hands
 * back the cleanup. The cleanup takes the presenter away at once, but answers the open sheet
 * only after a microtask, and only when no later setup came in between. React runs a
 * cleanup and then a setup straight away for StrictMode's dev double-invoke, and for a
 * Suspense boundary above the provider that reveals its content again. Answering in that gap
 * would settle a sheet that is still on screen, and a paid answer that came later would be
 * dropped.
 *
 * A provider hidden by `<Activity>` runs the same cleanup. It is treated as not leaving
 * only when it is shown again within the same turn: nothing here can tell a hidden provider
 * from an unmounted one for longer than that, so for now one that stays hidden counts as
 * gone and its open sheet is answered.
 */
export function createPresenterLink(
  slot: SheetSlot,
  registry: PresenterRegistry,
): (present: SheetPresenter) => () => void {
  let setups = 0;

  return (present) => {
    setups += 1;

    const mine = setups;

    registry.register(present);

    return () => {
      registry.unregister(present);
      void Promise.resolve().then(() => {
        if (setups === mine) {
          slot.abandon();
        }
      });
    };
  };
}
