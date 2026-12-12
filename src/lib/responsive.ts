// Responsive inline styles: the app styles mostly with inline `style={{}}`,
// which cannot hold `@media`, so grid templates that must adapt are built here.

/**
 * Auto-fit grid columns that never overflow their container: each track is at
 * least `min(100%, minPx)`, so a container narrower than `minPx` gets a single
 * full-width column instead of the horizontal overflow of a bare
 * `minmax(Npx, 1fr)`, and at most `1fr`. Empty tracks collapse.
 */
export function fluidColsFit(minPx: number): string {
  return `repeat(auto-fit, minmax(min(100%, ${minPx}px), 1fr))`;
}
