/**
 * The queue in front of the Raze API. A key has a rate a second for everything
 * (data, quotes, launch), and one page can ask for more than that at once. A
 * request the API refuses for its rate (429) waits here and goes again, so a
 * page fills in a little later instead of showing errors.
 *
 * Nothing waits until something is refused. Then everything goes through the
 * queue until it is empty: one try every `STEP_MS`, and two more at once for each
 * one let in, so it runs at the plan's rate without knowing it. A refused try
 * costs neither credits nor rate.
 *
 * One queue for the whole process: Next.js bundles its own copy of this file.
 */
const STEP_MS = 250;
/** The longest wait, then the 429 is the answer. */
const LONGEST_MS = 45_000;
/** Who has waited this long is not passed by a quote on screen any more. */
const PATIENT_MS = 3_000;

/**
 * Whether the key's rate refused it: `{ error: { code: "rate_limited" } }`. A
 * service behind the key has 429s of its own (launch: `ok: false`, so many a
 * minute), and those are the answer: the key let them in, so each try is paid.
 */
async function refused(r) {
  if (r.status !== 429) return false;
  if (typeof r.clone !== "function") return true;
  const j = await r.clone().json().catch(() => null);
  return j?.error?.code === "rate_limited" && !("ok" in j);
}

const KEY = Symbol.for("trade-ui.pace");

/** @returns {{ waiting: any[], timer: any, count: number }} */
const shared = () => (globalThis[KEY] ??= { waiting: [], timer: null, count: 0 });

/** The rank of a browser's quote: `trade=1` when an order waits for it, else it
 *  is on screen. With no `res` it is the order engine's: an order's too. */
export const quoteRank = (searchParams, res) => (!res || searchParams.get("trade") === "1" ? 3 : 1);

/** Aborted when the browser that asked for `res` has left. */
export function leaving(res) {
  const gone = new AbortController();
  res?.once("close", () => gone.abort());
  return gone.signal;
}

/**
 * `send` asks once and resolves with something that has a `status`; it is called
 * again when the key's rate refused it. `rank`: 3 a trade, the quote it asks for
 * itself or the live socket, 2 a launch, 1 a quote on screen, 0 anything read;
 * the higher goes first (`next`).
 * `signal`: whoever asked is gone, drop it.
 *
 * @template {{ status: number }} T
 * @param {() => Promise<T>} send
 * @param {{ rank?: number, signal?: AbortSignal | null }} [opts]
 * @returns {Promise<T>}
 */
export async function paced(send, { rank = 0, signal } = {}) {
  const q = shared();
  const since = Date.now();
  const n = (q.count += 1);
  if (!q.waiting.length) {
    const r = await send();
    if (!await refused(r)) return r;
  }
  return new Promise((resolve, reject) => {
    const item = { send, rank, signal, n, since, resolve, reject };
    q.waiting.push(item);
    q.timer ??= setInterval(() => step(q), STEP_MS);
  });
}

/**
 * Takes the next out of the queue: the highest rank, each rank in the order it
 * came. Quotes on screen are asked again every few seconds, and would hold
 * what is read for as long as they are open: from `PATIENT_MS` on, quotes and
 * reads go in the order they came, ahead of the later ones.
 */
function next(q) {
  const now = Date.now();
  const place = (o) => (o.rank <= 1 && now - o.since > PATIENT_MS ? 1.5 : o.rank);
  let first = q.waiting[0];
  for (const o of q.waiting) {
    if (place(o) > place(first) || (place(o) === place(first) && o.n < first.n)) first = o;
  }
  q.waiting = q.waiting.filter((o) => o !== first);
  return first;
}

function step(q) {
  q.waiting = q.waiting.filter((o) => {
    if (o.signal?.aborted) o.reject(o.signal.reason);
    return !o.signal?.aborted;
  });
  const item = next(q);
  if (!item) {
    clearInterval(q.timer);
    q.timer = null;
    return;
  }
  item.send().then(async (r) => {
    const over = await refused(r);
    if (!over || Date.now() - item.since > LONGEST_MS) item.resolve(r);
    else q.waiting.push(item);
    if (!over) for (let more = 0; more < 2 && q.waiting.length; more++) step(q);
    if (q.waiting.length) q.timer ??= setInterval(() => step(q), STEP_MS);
  }, item.reject);
}
