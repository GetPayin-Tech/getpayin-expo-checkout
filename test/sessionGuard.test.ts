import { describe, expect, it } from 'vitest';

import { SessionGuard } from '../src/core/sessionGuard';
import { GetPayInSessionBusyError } from '../src/errors';

describe('SessionGuard', () => {
  it('runs one checkout and hands back its result', async () => {
    const guard = new SessionGuard();

    await expect(guard.run(async () => 'done')).resolves.toBe('done');
    expect(guard.busy).toBe(false);
  });

  it('refuses a second checkout while the first is open', async () => {
    const guard = new SessionGuard();
    let release = (): void => {};
    const first = guard.run(() => new Promise<string>((resolve) => (release = () => resolve('a'))));

    expect(guard.busy).toBe(true);
    await expect(guard.run(async () => 'b')).rejects.toBeInstanceOf(GetPayInSessionBusyError);

    release();
    await expect(first).resolves.toBe('a');
  });

  it('frees the slot after a failure', async () => {
    const guard = new SessionGuard();

    await expect(
      guard.run(async () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');

    expect(guard.busy).toBe(false);
    await expect(guard.run(async () => 'next')).resolves.toBe('next');
  });
});

/**
 * The payment sheet holds the guard while it is open, and a saved card's charge runs on the
 * merchant's own server, which can answer with an issuer challenge the app has to open as a
 * checkout of its own. That one checkout is lent the sheet's place, and nothing else is.
 *
 * The held helper stands for a guard held by a sheet that has not finished.
 */
describe('SessionGuard.lend', () => {
  function held(): { guard: SessionGuard; release: () => void; sheet: Promise<void> } {
    const guard = new SessionGuard();
    let release = (): void => {};
    const sheet = guard.run(() => new Promise<void>((resolve) => (release = resolve)));

    return { guard, release, sheet };
  }

  it('lets the checkout it lends its place to run, and keeps the sheet’s place', async () => {
    const { guard, release, sheet } = held();

    await expect(guard.lend(() => guard.run(async () => 'challenge'))).resolves.toBe('challenge');
    expect(guard.busy).toBe(true);

    release();
    await sheet;
    expect(guard.busy).toBe(false);
  });

  it('lends its place to one checkout at a time', async () => {
    const { guard, release, sheet } = held();
    let finish = (): void => {};

    await guard.lend(async () => {
      const first = guard.run(
        () => new Promise<string>((resolve) => (finish = () => resolve('a'))),
      );

      await expect(guard.run(async () => 'b')).rejects.toBeInstanceOf(GetPayInSessionBusyError);
      finish();
      await expect(first).resolves.toBe('a');
      await expect(guard.run(async () => 'c')).resolves.toBe('c');
    });

    release();
    await sheet;
  });

  it('refuses a checkout opened when no lend is running', async () => {
    const { guard, release, sheet } = held();

    await expect(guard.run(async () => 'elsewhere')).rejects.toBeInstanceOf(
      GetPayInSessionBusyError,
    );
    release();
    await sheet;
  });

  it('lends nothing once the work it was lent to has finished', async () => {
    const { guard, release, sheet } = held();

    await guard.lend(async () => 'done');
    await expect(guard.run(async () => 'late')).rejects.toBeInstanceOf(GetPayInSessionBusyError);
    release();
    await sheet;
  });

  it('lends nothing when nothing held the guard as the loan was made', async () => {
    const guard = new SessionGuard();
    let release = (): void => {};
    let finishFirst = (): void => {};
    const lent = guard.lend(() => new Promise<void>((resolve) => (release = resolve)));
    const first = guard.run(() => new Promise<void>((resolve) => (finishFirst = resolve)));

    await expect(guard.run(async () => 'second')).rejects.toBeInstanceOf(GetPayInSessionBusyError);
    finishFirst();
    await first;
    release();
    await lent;
  });

  it('lends nothing once the checkout that lent it has ended', async () => {
    const { guard, release, sheet } = held();
    let answer = (): void => {};
    const charge = guard.lend(async () => {
      await new Promise<void>((resolve) => (answer = resolve));

      return guard.run(async () => 'challenge');
    });

    release();
    await sheet;

    let finishOther = (): void => {};
    const other = guard.run(() => new Promise<void>((resolve) => (finishOther = resolve)));

    answer();
    await expect(charge).rejects.toBeInstanceOf(GetPayInSessionBusyError);
    finishOther();
    await other;
  });

  it('stays busy while the lent checkout is open after the sheet has ended', async () => {
    const { guard, release, sheet } = held();
    let finishChallenge = (): void => {};
    let started = (): void => {};
    const challengeUp = new Promise<void>((resolve) => (started = resolve));
    const charge = guard.lend(() =>
      guard.run(
        () =>
          new Promise<string>((resolve) => {
            started();
            finishChallenge = () => resolve('challenge');
          }),
      ),
    );

    await challengeUp;
    release();
    await sheet;

    expect(guard.busy).toBe(true);
    finishChallenge();
    await expect(charge).resolves.toBe('challenge');
    expect(guard.busy).toBe(false);
  });

  it('refuses a new checkout while the lent one is open after the sheet has ended', async () => {
    const { guard, release, sheet } = held();
    let finishChallenge = (): void => {};
    let started = (): void => {};
    const challengeUp = new Promise<void>((resolve) => (started = resolve));
    const charge = guard.lend(() =>
      guard.run(
        () =>
          new Promise<string>((resolve) => {
            started();
            finishChallenge = () => resolve('challenge');
          }),
      ),
    );

    await challengeUp;
    release();
    await sheet;

    await expect(guard.run(async () => 'second')).rejects.toBeInstanceOf(GetPayInSessionBusyError);
    finishChallenge();
    await charge;
    await expect(guard.run(async () => 'after')).resolves.toBe('after');
  });

  it('refuses a second loan while the first one’s checkout is still open', async () => {
    const { guard, release, sheet } = held();
    let finish = (): void => {};
    let first: Promise<string> = Promise.resolve('');

    await guard.lend(async () => {
      first = guard.run(() => new Promise<string>((resolve) => (finish = () => resolve('first'))));
    });

    await expect(guard.lend(() => guard.run(async () => 'second'))).rejects.toBeInstanceOf(
      GetPayInSessionBusyError,
    );

    release();
    await sheet;
    expect(guard.busy).toBe(true);

    finish();
    await expect(first).resolves.toBe('first');
    expect(guard.busy).toBe(false);
  });

  it('treats a checkout started after the sheet ended as an ordinary one', async () => {
    const { guard, release, sheet } = held();
    let answer = (): void => {};
    const charge = guard.lend(async () => {
      await new Promise<void>((resolve) => (answer = resolve));

      return guard.run(async () => 'late');
    });

    release();
    await sheet;
    answer();

    await expect(charge).resolves.toBe('late');
    expect(guard.busy).toBe(false);
  });
});
