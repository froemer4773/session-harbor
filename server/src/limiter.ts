/** Wird geworfen, wenn alle Plätze belegt sind und die Warteschlange voll ist. */
export class LimiterFull extends Error {
  constructor() {
    super("limiter full");
    this.name = "LimiterFull";
  }
}

/** Lässt höchstens `maxConcurrent` Aufgaben gleichzeitig laufen; bis zu `maxQueue` weitere warten der Reihe nach (FIFO). */
export class Limiter {
  private running = 0;
  private readonly waiting: (() => void)[] = [];

  constructor(
    private readonly maxConcurrent: number,
    private readonly maxQueue: number,
  ) {}

  /** Wahr, wenn ein weiterer Aufruf von `run` sofort `LimiterFull` würfe. */
  full(): boolean {
    return this.running >= this.maxConcurrent && this.waiting.length >= this.maxQueue;
  }

  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.running >= this.maxConcurrent) {
      if (this.waiting.length >= this.maxQueue) throw new LimiterFull();
      // Der Platz wird vom Vorgänger direkt weitergereicht (running bleibt gleich).
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    } else {
      this.running++;
    }
    try {
      return await fn();
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.running--;
    }
  }
}
