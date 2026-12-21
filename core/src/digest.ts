// ens digest: what is new in one ledger since a cursor. Pure: takes the ledger's lines, returns the digest.
// Read-only by construction; the caller reads the file once and never writes the cursor.
import { RE_GOAL, RE_ITEM, RE_TASK, isObj } from "./events.ts";
import { sha256 } from "./seal.ts";

export type Cursor = { line: number; sha?: string };
export type DigestLine = { n: number; ts: string | null; by: string | null; ev: string; summary: string };
export type Digest =
  | { new: 0 }
  | {
      ledger: string;
      from: number;
      to: number;
      new: number;
      cursor_reset: boolean;
      events: { [ev: string]: number };
      ids: { goals: string[]; tasks: string[]; items: string[]; ch: string[] };
      bad: number;
      lines: DigestLine[];
      truncated: boolean;
      next: { line: number; sha: string };
    };

export const SUMMARY_MAX = 140;
const RE_CH = /CH-\d{8}-\d+/g;
const RE_BLANKS = /[\p{Cc}\p{Zl}\p{Zp}]+/gu;
const DEPTH = 32;

/** One line of at most SUMMARY_MAX chars: control characters and runs of blanks become one space; a cut ends in an ellipsis. */
export function clip(s: string): string {
  const t = s.replace(RE_BLANKS, " ").replace(/ {2,}/g, " ").trim();
  return t.length <= SUMMARY_MAX ? t : t.slice(0, SUMMARY_MAX - 1) + "…";
}

const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);

/** The event and its main fields, in a fixed order: task/run, status, item, title, note. */
export function summarize(ev: string, d: { [k: string]: unknown }): string {
  const parts: string[] = [ev];
  const task = str(d.task), run = str(d.run), goal = str(d.goal), item = str(d.item), status = str(d.status);
  if (task) parts.push(run && !task.includes("/") ? `${task}/${run}` : task);
  else if (goal) parts.push(goal);
  if (status) parts.push(`status=${status}`);
  if (item) parts.push(`item=${item}`);
  for (const k of ["title", "note"]) { const v = str(d[k]); if (v) parts.push(`${k}=${JSON.stringify(v)}`); }
  return clip(parts.join(" "));
}

function walk(v: unknown, f: (s: string) => void, depth = 0): void {
  if (typeof v === "string") f(v);
  else if (depth < DEPTH && Array.isArray(v)) for (const x of v) walk(x, f, depth + 1);
  else if (depth < DEPTH && isObj(v)) for (const x of Object.values(v)) walk(x, f, depth + 1);
}

/** The cursor check: does the ledger still hold the line the cursor points at? */
function cursorHolds(lines: string[], c: Cursor): boolean {
  if (c.line === 0) return true;
  if (c.line > lines.length) return false;
  return c.sha === undefined || sha256(lines[c.line - 1]) === c.sha;
}

/** Ids are listed in first-seen order across the new lines. */
export function digest(ledger: string, lines: string[], cursor: Cursor, max: number): Digest {
  const ok = cursorHolds(lines, cursor);
  const start = ok ? cursor.line : 0;
  if (ok && start >= lines.length) return { new: 0 };
  // A plain number past the end of an empty ledger: nothing to read, and no cursor sha to mismatch.
  if (lines.length === 0 && cursor.sha === undefined) return { new: 0 };
  const events: { [ev: string]: number } = Object.create(null);
  const seen = { goals: new Set<string>(), tasks: new Set<string>(), items: new Set<string>(), ch: new Set<string>() };
  const keep: DigestLine[] = [];
  let bad = 0;
  for (let i = start; i < lines.length; i++) {
    let o: unknown;
    try { o = JSON.parse(lines[i]); } catch { o = undefined; }
    let row: DigestLine;
    if (!isObj(o) || typeof o.ev !== "string" || o.ev === "") {
      bad++;
      row = { n: i + 1, ts: null, by: null, ev: "bad", summary: "unparseable line" };
    } else {
      events[o.ev] = (events[o.ev] ?? 0) + 1;
      const d = isObj(o.d) ? o.d : {};
      const g = str(d.goal), t = str(d.task), it = str(d.item);
      if (g && RE_GOAL.test(g)) seen.goals.add(g);
      if (t) { const base = t.split("/")[0]; if (RE_TASK.test(base)) seen.tasks.add(base); }
      if (it && RE_ITEM.test(it)) seen.items.add(it);
      walk(o, (s) => { for (const m of s.match(RE_CH) ?? []) seen.ch.add(m); });
      row = { n: i + 1, ts: str(o.ts), by: str(o.by), ev: o.ev, summary: summarize(o.ev, d) };
    }
    keep.push(row);
    if (keep.length > max * 2) keep.splice(0, keep.length - max);
  }
  const shown = keep.length > max ? keep.slice(keep.length - max) : keep;
  const total = lines.length - start;
  return {
    ledger, from: start + 1, to: lines.length, new: total, cursor_reset: !ok, events,
    ids: { goals: [...seen.goals], tasks: [...seen.tasks], items: [...seen.items], ch: [...seen.ch] },
    bad, lines: shown, truncated: shown.length < total,
    next: { line: lines.length, sha: lines.length === 0 ? "" : sha256(lines[lines.length - 1]) },
  };
}

export function digestText(g: Digest): string {
  if (!("ledger" in g)) return "no new lines";
  const o = g;
  const ev = Object.entries(o.events).map(([k, n]) => `${k}=${n}`).join(" ") || "none";
  const ids = (["goals", "tasks", "items", "ch"] as const).map((k) => `${k}: ${o.ids[k].join(" ") || "none"}`).join("; ");
  return [
    `${o.new} new line(s)${o.new === 0 ? "" : `, ${o.from}-${o.to}`}${o.cursor_reset ? " (cursor reset: read from the start)" : ""}`,
    `events: ${ev}`,
    ids,
    `bad lines: ${o.bad}`,
    ...(o.truncated ? [`showing the newest ${o.lines.length}`] : []),
    ...o.lines.map((l) => `${l.n} ${l.ts ?? "-"} ${l.by ?? "-"} ${l.summary}`),
    `next: ${JSON.stringify(o.next)}`,
  ].join("\n");
}
