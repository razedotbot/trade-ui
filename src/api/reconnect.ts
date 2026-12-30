/** The first wait, doubled at every try up to the longest. */
const FIRST_MS = 1_500;
const LONGEST_MS = 30_000;
/**
 * A socket that closed sooner than this counts as a failed try. The API bills
 * every started minute of a connection, so one that opens and drops at once
 * costs a minute per try: with this and the longest wait, two a minute at most.
 */
const STABLE_MS = 30_000;

/** How long the live WebSocket waits before it is opened again. */
export class ReconnectWaits {
  /** Tries in a row that did not give a socket that stayed open. */
  private failed = 0;
  private random: () => number;

  constructor(random: () => number = Math.random) {
    this.random = random;
  }

  /**
   * The wait before the next try. Up to a quarter longer at random: tabs that
   * lost the API together do not all come back in the same second.
   */
  next(): number {
    const wait = Math.min(LONGEST_MS, FIRST_MS * 2 ** Math.min(this.failed, 5));
    this.failed += 1;
    return wait * (1 + this.random() / 4);
  }

  /** The socket closed `ms` after it opened: one that held starts over from the first wait. */
  closedAfter(ms: number): void {
    if (ms >= STABLE_MS) this.failed = 0;
  }

  reset(): void {
    this.failed = 0;
  }
}
