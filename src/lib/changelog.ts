/**
 * CHANGELOG.md, the English changelog the app shows: What's new after an
 * update, and the update screen before one (the new version's file, read
 * from its tag). Format, newest version first:
 *
 *   ## <version> · <YYYY-MM-DD> · <the release in a few words>
 *   One or two sentences on the release as a whole.
 *
 *   ### <a change, as the person sees it>
 *   headline: <two or three words, the slide's large type>
 *   chips: <short words>, <...>
 *   A short paragraph: what they can now see or do, and how.
 *
 * HTML comments are skipped.
 */

export interface ChangelogSlide {
  title: string;
  /** The words the slide's picture says in large type; the title without one. */
  headline: string;
  chips: string[];
  text: string;
}

export interface ChangelogRelease {
  version: string;
  date: string;
  title: string;
  summary: string;
  slides: ChangelogSlide[];
}

export function parseChangelog(md: string | null | undefined): ChangelogRelease[] {
  let text = String(md ?? "");
  for (;;) {
    const start = text.indexOf("<!--");
    if (start < 0) break;
    const end = text.indexOf("-->", start);
    text = text.slice(0, start) + (end < 0 ? "" : text.slice(end + 3));
  }
  const out: ChangelogRelease[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trimEnd();
    if (line.startsWith("## ")) {
      const [version = "", date = "", ...rest] = line.slice(3).split("·").map((s) => s.trim());
      out.push({ version: version.replace(/^v/, ""), date, title: rest.join(" · "), summary: "", slides: [] });
      continue;
    }
    const release = out[out.length - 1];
    if (!release) continue;
    if (line.startsWith("### ")) {
      const title = line.slice(4).trim();
      release.slides.push({ title, headline: title, chips: [], text: "" });
      continue;
    }
    const t = line.trim();
    if (!t) continue;
    const slide = release.slides[release.slides.length - 1];
    if (!slide) {
      release.summary = release.summary ? `${release.summary} ${t}` : t;
    } else if (t.startsWith("chips:")) {
      slide.chips = t.slice(6).split(",").map((c) => c.trim()).filter(Boolean);
    } else if (t.startsWith("headline:")) {
      slide.headline = t.slice(9).trim() || slide.title;
    } else {
      slide.text = slide.text ? `${slide.text} ${t}` : t;
    }
  }
  return out.filter((r) => r.version);
}

/** `1.2.10` vs `1.2.9`: positive when a is newer. */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string) => {
    const [core, pre = ""] = String(v).trim().replace(/^v/, "").split("-", 2);
    return { nums: core.split(".").map((n) => Number.parseInt(n, 10) || 0), pre };
  };
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < Math.max(x.nums.length, y.nums.length, 3); i += 1) {
    const d = (x.nums[i] ?? 0) - (y.nums[i] ?? 0);
    if (d) return d > 0 ? 1 : -1;
  }
  if (x.pre === y.pre) return 0;
  if (!x.pre) return 1;
  if (!y.pre) return -1;
  return x.pre > y.pre ? 1 : -1;
}

/** The releases after `current` up to and including `latest`, newest first. */
export function releasesBetween(all: ChangelogRelease[], current: string, latest: string): ChangelogRelease[] {
  return all.filter((r) => compareVersions(r.version, current) > 0 && compareVersions(r.version, latest) <= 0);
}

/** `2026-12-20` → `Dec 20, 2026`. */
export function prettyDate(date: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(date || "");
  if (!m) return date || "";
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const mi = Number(m[2]) - 1;
  if (mi < 0 || mi > 11) return date;
  return `${months[mi]} ${Number(m[3])}, ${m[1]}`;
}
