import { AppError } from "./errors.js";

export class Semaphore {
  private active = 0;
  private readonly waiters: Array<() => void> = [];

  constructor(private readonly max: number) {
    if (max < 1) throw new Error("Semaphore max must be >= 1");
  }

  get activeCount(): number {
    return this.active;
  }

  async run<T>(fn: () => Promise<T>): Promise<T> {
    await this.acquire();
    try {
      return await fn();
    } finally {
      this.release();
    }
  }

  private acquire(): Promise<void> {
    if (this.active < this.max) {
      this.active += 1;
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      this.waiters.push(() => {
        this.active += 1;
        resolve();
      });
    });
  }

  private release(): void {
    this.active -= 1;
    const next = this.waiters.shift();
    if (next) next();
  }
}

/** Reject immediately when at capacity (no queue) — better for HTTP APIs under load. */
export class ConcurrencyGate {
  private active = 0;

  constructor(private readonly max: number) {
    if (max < 1) throw new Error("ConcurrencyGate max must be >= 1");
  }

  get activeCount(): number {
    return this.active;
  }

  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.max) {
      throw new AppError(
        "CONCURRENCY_LIMIT",
        "Too many concurrent audits; try again shortly",
        503,
        { max: this.max },
      );
    }
    this.active += 1;
    try {
      return await fn();
    } finally {
      this.active -= 1;
    }
  }
}
