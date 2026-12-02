// A loop that runs one piece of work on an interval.
//
// Three properties matter more than the timing:
//   * a tick never overlaps the previous one, so a slow pass delays the next
//     instead of racing it;
//   * a failing tick is reported and the loop carries on, because the next
//     tick may succeed (the database came back) and the process should not
//     die over a transient fault;
//   * stop() waits for the tick in flight, so SIGTERM never abandons a
//     transaction half-way through the work.

export interface LoopStatus {
  readonly name: string;
  readonly running: boolean;
  readonly ticks: number;
  readonly failures: number;
  readonly consecutiveFailures: number;
  readonly lastSuccessAt: string | undefined;
  readonly lastError: string | undefined;
}

export interface PeriodicOptions {
  readonly name: string;
  readonly intervalMs: number;
  readonly tick: () => Promise<void>;
  readonly onError: (error: unknown) => void;
  readonly now?: () => Date;
}

export class Periodic {
  readonly #options: PeriodicOptions;
  readonly #now: () => Date;
  #timer: NodeJS.Timeout | undefined;
  #inFlight: Promise<void> | undefined;
  #running = false;
  #ticks = 0;
  #failures = 0;
  #consecutiveFailures = 0;
  #lastSuccessAt: string | undefined;
  #lastError: string | undefined;

  public constructor(options: PeriodicOptions) {
    this.#options = options;
    this.#now = options.now ?? ((): Date => new Date());
  }

  public start(): void {
    if (this.#running) return;
    this.#running = true;
    this.#schedule(0);
  }

  /** Run one tick now, outside the schedule. Resolves when it has finished. */
  public async runOnce(): Promise<void> {
    if (this.#inFlight !== undefined) {
      await this.#inFlight;
      return;
    }
    this.#inFlight = this.#tick();
    try {
      await this.#inFlight;
    } finally {
      this.#inFlight = undefined;
    }
  }

  public async stop(): Promise<void> {
    this.#running = false;
    if (this.#timer !== undefined) {
      clearTimeout(this.#timer);
      this.#timer = undefined;
    }
    await this.#inFlight;
  }

  public status(): LoopStatus {
    return {
      name: this.#options.name,
      running: this.#running,
      ticks: this.#ticks,
      failures: this.#failures,
      consecutiveFailures: this.#consecutiveFailures,
      lastSuccessAt: this.#lastSuccessAt,
      lastError: this.#lastError,
    };
  }

  #schedule(delayMs: number): void {
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      void this.runOnce().finally(() => {
        if (this.#running) this.#schedule(this.#options.intervalMs);
      });
    }, delayMs);
  }

  async #tick(): Promise<void> {
    this.#ticks += 1;
    try {
      await this.#options.tick();
      this.#consecutiveFailures = 0;
      this.#lastSuccessAt = this.#now().toISOString();
      this.#lastError = undefined;
    } catch (error) {
      this.#failures += 1;
      this.#consecutiveFailures += 1;
      this.#lastError = error instanceof Error ? error.message : String(error);
      this.#options.onError(error);
    }
  }
}
