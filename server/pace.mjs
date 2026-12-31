/**
 * The queue in front of the Raze API. A key has a rate a second for everything
 * (data, quotes, launch), and one page can ask for more than that at once. A
 * request the API refuses for its rate (429) waits here and goes again, so a
 * page fills in a little later instead of showing errors.
 *
 * Nothing waits until something is refused. Then everything goes through the
 * queue, one try every `STEP_MS`, until it is empty: a refused try costs neither
 * credits nor rate, so this follows the rate of any plan without knowing it.
 *
 * One queue for the whole process: Next.js bundles its own copy of this file.
 */
const STEP_MS = 250;
/** The longest wait, then the 429 is the answer. */
const LONGEST_MS = 45_000;

const KEY = Symbol.for("trade-ui.pace");

/** @returns {{ waiting: any[], timer: any, count: number }} */
const shared = () => (globalThis[KEY] ??= { waiting: [], timer: null, count: 0 });

/**
 * `send` asks once and resolves with something that has a `status`; it is called
 * again after a 429. `first`: a trade or the live socket, before any reading.
 * `signal`: whoever asked is gone, drop it.
 *
 * @template {{ status: number }} T
 * @param {() => Promise<T>} send
 * @param {{ first?: boolean, signal?: AbortSignal | null }} [opts]
 * @returns {Promise<T>}
 */
export async function paced(send, { first = false, signal } = {}) {
  const q = shared();
  const since = Date.now();
  const n = (q.count += 1);
  if (!q.waiting.length) {
    const r = await send();
    if (r.status !== 429) return r;
  }
  return new Promise((resolve, reject) => {
    const item = { send, first, signal, n, since, resolve, reject };
    put(q, item);
    q.timer ??= setInterval(() => step(q), STEP_MS);
  });
}

/** In the order they came, the `first` ones ahead. */
function put(q, item) {
  const at = q.waiting.findIndex((o) => (item.first && !o.first) || (item.first === o.first && item.n < o.n));
  if (at < 0) q.waiting.push(item);
  else q.waiting.splice(at, 0, item);
}

function step(q) {
  q.waiting = q.waiting.filter((o) => {
    if (o.signal?.aborted) o.reject(o.signal.reason);
    return !o.signal?.aborted;
  });
  const item = q.waiting.shift();
  if (!item) {
    clearInterval(q.timer);
    q.timer = null;
    return;
  }
  item.send().then((r) => {
    if (r.status !== 429 || Date.now() - item.since > LONGEST_MS) return item.resolve(r);
    put(q, item);
    q.timer ??= setInterval(() => step(q), STEP_MS);
  }, item.reject);
}
