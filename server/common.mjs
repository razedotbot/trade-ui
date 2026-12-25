/** What every module of this server shares. */

/** An error the browser is told about: `code` for the page, `status` for HTTP.
 *  Any other error is logged here and answered as a plain 500 (api.mjs). */
export class AppError extends Error {
  /** @param {string} code @param {string} message @param {number} [status] */
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

/** A label or a name as kept: no control characters, at most `max` long, null when empty. */
export function cleanText(v, max) {
  if (v == null) return null;
  const s = String(v).replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, max);
  return s || null;
}
