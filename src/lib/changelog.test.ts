/**
 * CHANGELOG.md as the app reads it (What's new, the update window).
 * Run: `npm test` (or `node --test src/lib/changelog.test.ts`).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { compareVersions, parseChangelog, prettyDate, releasesBetween } from "./changelog.ts";

const MD = `# Changelog
<!--
## 9.9.9 · not a release
-->
## 0.7.0 · 2026-12-21 · Newer
Summary one.
Summary two.

### First
headline: Big words
chips: A, B ,, C
Line one.
Line two.

### Second
Text.

## 0.6.0 · 2026-12-20 · Updates inside the app
### Only
x
`;

test("versions, slides, headlines and chips; comments skipped", () => {
  const r = parseChangelog(MD);
  assert.deepEqual(r.map((x) => x.version), ["0.7.0", "0.6.0"]);
  assert.equal(r[0].summary, "Summary one. Summary two.");
  assert.deepEqual(r[0].slides[0], { title: "First", headline: "Big words", chips: ["A", "B", "C"], text: "Line one. Line two." });
  assert.equal(r[0].slides[1].headline, "Second");
  assert.equal(r[1].title, "Updates inside the app");
});

test("the versions between the installed one and the newest", () => {
  const r = parseChangelog(MD);
  assert.deepEqual(releasesBetween(r, "0.5.5", "0.7.0").map((x) => x.version), ["0.7.0", "0.6.0"]);
  assert.deepEqual(releasesBetween(r, "0.6.0", "0.7.0").map((x) => x.version), ["0.7.0"]);
  assert.equal(compareVersions("0.10.0", "0.9.9"), 1);
  assert.equal(prettyDate("2026-12-20"), "Dec 20, 2026");
  assert.equal(prettyDate("2026-12-20T10:00:00Z"), "Dec 20, 2026");
});

test("CHANGELOG.md has this version's section, with slides", () => {
  const pkg = JSON.parse(fs.readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
  const r = parseChangelog(fs.readFileSync(new URL("../../CHANGELOG.md", import.meta.url), "utf8"));
  const mine = r.find((x) => x.version === pkg.version);
  assert.ok(mine, `CHANGELOG.md needs a section for ${pkg.version}`);
  assert.match(mine.date, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(mine.slides.length > 0 && mine.slides.every((s) => s.text));
  assert.ok(compareVersions(r[0].version, pkg.version) >= 0, "the newest section first (it may be the next release's)");
});
