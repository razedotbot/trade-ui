/** Deterministic FNV-1a hash for seeding random number generators. */
export function hash(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h = (h ^ str.charCodeAt(i)) * 16777619;
  }
  return h >>> 0;
}
