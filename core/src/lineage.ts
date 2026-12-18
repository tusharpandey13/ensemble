// Lineages (G12): views over the lineage events and the seed text. Pure: no clock, no disk.
import { isObj, RE_TASK_RUN } from "./events.ts";
import type { Obj } from "./events.ts";
import { findSeal, seals } from "./seal.ts";

export const SEED_CAP = 96 * 1024;
export const SEED_LEDGER_LINES = 40;

const WANT = ['"ev":"Lineage', '"ev":"Respawn', '"ev":"Clear', '"ev":"Instance'];

export type Row = { line: number; ts: string; ev: string; d: Obj };

/** The lineage events of the ledger in order, with their 1-based line numbers. Only lines that can hold one are parsed, so this stays cheap on a long ledger. */
export function lineageRows(lines: string[]): Row[] {
  const out: Row[] = [];
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    if (!WANT.some((w) => raw.includes(w))) continue;
    let o: unknown;
    try { o = JSON.parse(raw); } catch { continue; }
    if (!isObj(o) || !("v" in o) || typeof o.ev !== "string" || !isObj(o.d) || typeof o.ts !== "string") continue;
    out.push({ line: i + 1, ts: o.ts, ev: o.ev, d: o.d });
  }
  return out;
}

const lineageOf = (r: Row): string | undefined => {
  const v = r.d.lineage ?? r.d.lineage_id;
  return typeof v === "string" ? v : undefined;
};

export function instanceNum(id: unknown): number | null {
  if (typeof id !== "string") return null;
  const m = /#(\d+)$/.exec(id);
  return m ? Number(m[1]) : null;
}

/** Split `<task>/<run>`; null when it is not one. */
export function splitLineage(l: string): { task: string; run: string } | null {
  if (!RE_TASK_RUN.test(l)) return null;
  const at = l.lastIndexOf("/");
  return { task: l.slice(0, at), run: l.slice(at + 1) };
}

/** True when the ledger holds a TaskStarted for this lineage. */
export function hasStarted(lines: string[], lineage: string): boolean {
  const p = splitLineage(lineage);
  if (!p) return false;
  for (const raw of lines) {
    if (!raw.includes('"ev":"TaskStarted"') || !raw.includes(`"${p.task}"`)) continue;
    let o: unknown;
    try { o = JSON.parse(raw); } catch { continue; }
    if (isObj(o) && "v" in o && o.ev === "TaskStarted" && isObj(o.d) && o.d.task === p.task && o.d.run === p.run) return true;
  }
  return false;
}

/** The events a backend or lead writes for a lineage; each needs a started run. */
export const CONTROL = new Set(["LineageSet", "RespawnRequested", "ClearPaused", "ClearResumed", "LineageKilled"]);

/** The latest TaskStarted of a run, as written. */
export function startedLine(lines: string[], lineage: string): Obj | null {
  const p = splitLineage(lineage);
  if (!p) return null;
  let found: Obj | null = null;
  for (const raw of lines) {
    if (!raw.includes('"ev":"TaskStarted"') || !raw.includes(`"${p.task}"`)) continue;
    let o: unknown;
    try { o = JSON.parse(raw); } catch { continue; }
    if (isObj(o) && "v" in o && o.ev === "TaskStarted" && isObj(o.d) && o.d.task === p.task && o.d.run === p.run) found = o.d;
  }
  return found;
}

/** The trait set the run was sealed with (BriefSealed, else the TaskStarted copy), `none` when it has neither. */
export function sealedTraits(lines: string[], lineage: string): string {
  const p = splitLineage(lineage);
  if (!p) return "none";
  const sealed = findSeal(seals(lines), p.task, p.run);
  if (sealed && typeof sealed.trait_set === "string") return sealed.trait_set;
  const t = startedLine(lines, lineage)?.trait_set;
  return typeof t === "string" ? t : "none";
}

/** Checks that need the ledger: the lineage has a started run, and a respawn changes no trait set (v1). Returns a rejection or null. */
export function lineageCross(name: string, d: Obj, lines: string[]): string | null {
  if (!CONTROL.has(name) || typeof d.lineage !== "string") return null;
  if (!hasStarted(lines, d.lineage)) return `d.lineage: ${JSON.stringify(d.lineage.slice(0, 200))} matches no TaskStarted in the ledger; a lineage is <task>/<run> of a run that was started`;
  if (name === "RespawnRequested" && typeof d.traits === "string" && d.traits !== "none" && d.traits !== sealedTraits(lines, d.lineage)) {
    return "d.traits: trait change on respawn not supported yet (give the run's sealed trait_set or none)";
  }
  return null;
}

export type Config = { tokens?: number; wall_minutes?: number; turns?: number; defer_minutes?: number; action?: string };
export type Show = {
  lineage: string;
  config: Config;
  paused: boolean;
  parked: boolean;
  killed: boolean;
  instances: { last: string | null; open: string[] };
};

const KEYS = ["tokens", "wall_minutes", "turns", "defer_minutes", "action"] as const;

/** `ens lineage show`: each LineageSet merges over the earlier ones; paused, parked and killed come from the later events. */
export function lineageShow(rows: Row[], lineage: string): Show {
  const config: { [k: string]: unknown } = {};
  let paused = false;
  let parkedAt = 0, unparkAt = 0;
  let killed = false;
  const started = new Map<number, string>();
  const ended = new Set<number>();
  let last: { n: number; id: string } | null = null;
  const see = (id: unknown) => {
    const n = instanceNum(id);
    if (n !== null && (last === null || n > last.n)) last = { n, id: String(id) };
    return n;
  };
  for (const r of rows) {
    if (lineageOf(r) !== lineage) continue;
    switch (r.ev) {
      case "LineageSet": for (const k of KEYS) if (r.d[k] !== undefined) config[k] = r.d[k]; break;
      case "ClearPaused": paused = true; break;
      case "ClearResumed": paused = false; if (r.d.unpark === true) unparkAt = r.line; break;
      case "LineageKilled": killed = true; break;
      case "LineageParked": parkedAt = r.line; break;
      case "InstanceStarted": { const n = see(r.d.instance_id); if (n !== null) started.set(n, String(r.d.instance_id)); break; }
      case "InstanceEnded": { const n = see(r.d.instance_id); if (n !== null) ended.add(n); break; }
    }
  }
  const open = [...started.entries()].filter(([n]) => !ended.has(n)).sort((a, b) => a[0] - b[0]).map(([, id]) => id);
  return { lineage, config: config as Config, paused, parked: parkedAt > unparkAt, killed, instances: { last: (last as { id: string } | null)?.id ?? null, open } };
}

export type Request = { line: number; ts: string; kind: "respawn" | "kill"; lineage: string; traits?: string; why: string };

/**
 * The open requests across lineages. A respawn request is open until an InstanceEnded for the lineage with reason `respawn` on a later line;
 * a kill, until one with reason `killed`. `since` keeps only requests on a later line than it.
 */
export function openRequests(rows: Row[], since = 0): Request[] {
  const out: Request[] = [];
  const closed: { [key: string]: number } = Object.create(null); // "<kind>\0<lineage>" -> last line of its closing InstanceEnded
  for (const r of rows) {
    if (r.ev !== "InstanceEnded") continue;
    const l = lineageOf(r);
    const reason = r.d.reason;
    if (l === undefined || (reason !== "respawn" && reason !== "killed")) continue;
    closed[`${reason === "respawn" ? "respawn" : "kill"}\0${l}`] = r.line;
  }
  for (const r of rows) {
    const kind = r.ev === "RespawnRequested" ? "respawn" : r.ev === "LineageKilled" ? "kill" : null;
    const l = lineageOf(r);
    if (kind === null || l === undefined || r.line <= since) continue;
    if ((closed[`${kind}\0${l}`] ?? 0) > r.line) continue;
    const q: Request = { line: r.line, ts: r.ts, kind, lineage: l, why: typeof r.d.why === "string" ? r.d.why : "" };
    if (kind === "respawn" && typeof r.d.traits === "string") q.traits = r.d.traits;
    out.push(q);
  }
  return out;
}

/** Instance ids that started while the one before them had no InstanceEnded: [{lineage, instance, prev}] . */
export function duplicateStarts(inst: { [lineage: string]: { started: number[]; ended: number[] } }): { lineage: string; n: number }[] {
  const out: { lineage: string; n: number }[] = [];
  for (const [l, v] of Object.entries(inst)) {
    const ended = new Set(v.ended);
    for (const n of new Set(v.started)) if (n > 0 && !ended.has(n - 1)) out.push({ lineage: l, n });
  }
  return out;
}

export type SeedParts = {
  role: string;
  rules?: string;
  brief: string;
  header: string;
  ledgerLines: string[]; // oldest first
  result?: { name: string; text: string };
  handoff: string;
};

/** The skill name a role line uses: the folder of a SKILL.md, else the file name without its extension; ens-worker when the run named no skill. */
export function skillName(path: string | undefined): string {
  if (!path) return "ens-worker";
  const parts = path.split("/").filter((x) => x !== "");
  const base = parts[parts.length - 1] ?? "";
  if (base.toLowerCase() === "skill.md" && parts.length > 1) return parts[parts.length - 2];
  return base.replace(/\.[^.]*$/, "") || "ens-worker";
}

const bytes = (s: string) => Buffer.byteLength(s, "utf8");

/** The stable part: the same bytes for every instance of the lineage. */
export function stablePart(p: Pick<SeedParts, "role" | "rules" | "brief">): string {
  const head = [`Use the ${p.role} skill.`, p.rules?.trim() ? p.rules.trim() : ""].filter((x) => x !== "").join("\n");
  return `${head}\n\n${p.brief.replace(/\n*$/, "")}\n`;
}

/**
 * The seed: stable part, then the volatile part. Over `cap` bytes the volatile part is cut first: the oldest ledger lines one at a time,
 * then the result file, then the handoff. Returns null when the stable part alone is over the cap.
 */
export function composeSeed(p: SeedParts, cap = SEED_CAP): { text: string; stable: string; cut: { ledger: number; result: boolean; handoff: boolean } } | null {
  const stable = stablePart(p);
  if (bytes(stable) > cap) return null;
  let first = 0;
  let result = p.result;
  let handoff = p.handoff;
  const build = () => {
    const kept = p.ledgerLines.slice(first);
    const parts = [`\n---\n${p.header}`];
    parts.push(`## Ledger (newest lines of this task)\n${kept.length ? kept.join("\n") : "none"}`);
    if (result) parts.push(`## Latest result (${result.name})\n${result.text.replace(/\n*$/, "")}`);
    if (handoff) parts.push(`## Handoff\n${handoff}`);
    return stable + parts.join("\n\n") + "\n";
  };
  let text = build();
  while (bytes(text) > cap) {
    if (first < p.ledgerLines.length) first++;
    else if (result) result = undefined;
    else if (handoff) handoff = "";
    else { text = stable; break; }
    text = build();
  }
  return { text, stable, cut: { ledger: first, result: !!p.result && !result, handoff: !!p.handoff && !handoff } };
}
