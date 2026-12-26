import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  getPresenter,
  getSheetPresenter,
  registerPresenter,
  registerSheetPresenter,
  unregisterPresenter,
  unregisterSheetPresenter,
} from '../src/sessions/registry';
import type { CheckoutResult } from '../src/types';
import { CheckoutStatus } from '../src/types';

const presenter = vi.fn(async () => ({ status: CheckoutStatus.Paid }));
const other = vi.fn(async () => ({ status: CheckoutStatus.Paid }));

describe('presenter registry', () => {
  beforeEach(() => {
    unregisterPresenter(presenter);
    unregisterPresenter(other);
  });

  it('has no presenter before a provider mounts', () => {
    expect(getPresenter()).toBeUndefined();
  });

  it('hands back the mounted provider', () => {
    registerPresenter(presenter);

    expect(getPresenter()).toBe(presenter);
  });

  it('lets a remount replace the previous provider', () => {
    registerPresenter(presenter);
    registerPresenter(other);

    expect(getPresenter()).toBe(other);
  });

  it('clears the registration on unmount', () => {
    registerPresenter(presenter);
    unregisterPresenter(presenter);

    expect(getPresenter()).toBeUndefined();
  });

  it('ignores an unmount from a provider that was already replaced', () => {
    registerPresenter(presenter);
    registerPresenter(other);
    unregisterPresenter(presenter);

    expect(getPresenter()).toBe(other);
  });
});

describe('the sheet presenter', () => {
  it('is the mounted provider, until it goes', async () => {
    const present = async (): Promise<CheckoutResult> => ({ status: CheckoutStatus.Paid });

    expect(getSheetPresenter()).toBeUndefined();

    registerSheetPresenter(present);

    expect(getSheetPresenter()).toBe(present);

    unregisterSheetPresenter(present);

    expect(getSheetPresenter()).toBeUndefined();
  });

  /** A provider going away must not clear the one that replaced it. */
  it('is left alone when an older provider goes', async () => {
    const older = async (): Promise<CheckoutResult> => ({ status: CheckoutStatus.Paid });
    const newer = async (): Promise<CheckoutResult> => ({ status: CheckoutStatus.Cancelled });

    registerSheetPresenter(older);
    registerSheetPresenter(newer);
    unregisterSheetPresenter(older);

    expect(getSheetPresenter()).toBe(newer);

    unregisterSheetPresenter(newer);
  });
});
