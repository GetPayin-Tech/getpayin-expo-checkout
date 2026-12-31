import { GetPayInSessionBusyError } from '../errors';

/**
 * Lets one checkout run at a time.
 *
 * Two checkouts at once would stack a second web view over a live one, and the payer's
 * card details would go to whichever happened to be on top.
 */
export class SessionGuard {
  /** The run holding the guard, or `undefined`. Each run is its own object. */
  private holder: object | undefined;

  /** The loan the holder has made, or `undefined`. */
  private loan: Loan | undefined;

  /** The loan whose checkout is running, or `undefined`. It can outlive the holder. */
  private lentRun: Loan | undefined;

  /** True while a checkout is running, the one a holder lent its place to included. */
  get busy(): boolean {
    return this.holder !== undefined || this.lentRun !== undefined;
  }

  /**
   * Runs `work`, refusing to start while another run is in flight.
   *
   * @throws {GetPayInSessionBusyError} when a checkout is already running, unless this one
   *   takes the place the holder lent through {@link SessionGuard.lend}. A checkout that
   *   was lent a place counts as running until it ends, even after its holder has.
   */
  async run<T>(work: () => Promise<T>): Promise<T> {
    if (this.holder !== undefined) {
      return this.runLent(work);
    }

    if (this.lentRun !== undefined) {
      throw new GetPayInSessionBusyError();
    }

    const run = {};

    this.holder = run;

    try {
      return await work();
    } finally {
      this.holder = undefined;
    }
  }

  /**
   * Runs `work` with the holder's place lent to one checkout that starts while it runs.
   *
   * The payment sheet holds the guard while it is open, and a saved card's charge runs on
   * the merchant's own server, which can answer with an issuer challenge the app has to
   * open as a checkout of its own. Refusing that one would leave every saved card whose
   * issuer asks for a challenge unpayable.
   *
   * The loan covers one checkout at a time, and that checkout never frees the holder's
   * place. It ends with `work`, and it ends with the holder: a charge can outlast the sheet
   * that started it, and by then another checkout may hold the place. A checkout started
   * when no `lend` is running is refused as before. A loan whose holder has ended lends
   * nothing new, and a checkout that began on a loan keeps the guard busy until it ends.
   *
   * JavaScript has nothing that follows a call through its awaits, so the loan is a window
   * in time and not tied to the call that opened `work`: while `work` runs, the first
   * checkout to start, from wherever, takes it.
   */
  async lend<T>(work: () => Promise<T>): Promise<T> {
    const loan: Loan = { holder: this.holder, taken: false, ended: false };

    this.loan = loan;

    try {
      return await work();
    } finally {
      loan.ended = true;

      if (this.loan === loan) {
        this.loan = undefined;
      }
    }
  }

  /**
   * Runs a checkout started while the guard is held, if the holder lent it the place.
   *
   * Refused while another loan's checkout is still open: a checkout can outlive the work it
   * was lent to, and a second loan taking the place over it would free the guard when it
   * ended, with the first still on screen. Only the loan that set `lentRun` clears it.
   */
  private async runLent<T>(work: () => Promise<T>): Promise<T> {
    const loan = this.loan;

    if (
      loan === undefined ||
      loan.holder === undefined ||
      loan.holder !== this.holder ||
      loan.taken ||
      loan.ended ||
      this.lentRun !== undefined
    ) {
      throw new GetPayInSessionBusyError();
    }

    loan.taken = true;
    this.lentRun = loan;

    try {
      return await work();
    } finally {
      loan.taken = false;

      if (this.lentRun === loan) {
        this.lentRun = undefined;
      }
    }
  }
}

/** One holder's place, lent to the checkout that starts while its `work` runs. */
interface Loan {
  /** The run that lent its place, or `undefined` when nothing held the guard. */
  readonly holder: object | undefined;

  /** True while a checkout is running on the loan. */
  taken: boolean;

  /** True once the work the place was lent to has finished. */
  ended: boolean;
}

/**
 * The one guard the hosted checkout and the payment sheet share.
 *
 * One covers both, because a second checkout opened over a live one would stack a web
 * view under a dead one — and a sheet and a checkout are two ways of taking the same
 * payment, not two payments.
 */
export const checkoutGuard = new SessionGuard();
