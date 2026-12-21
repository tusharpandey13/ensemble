// Brief sealing for the evolution loop (E1b). Pure: no clock, no disk. The CLI reads the files and the ledger and passes them in.
import { createHash } from "node:crypto";
import { RE_SHA, RE_RUN, RE_TASK, isObj } from "./events.ts";

export const MARKER = "{{TRAITS}}";
export const RE_PLANTED_TASK = /^EVP\.[A-Za-z0-9._-]{1,60}$/;
export const RE_PLANTED_ITEM = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
export const ARMS = ["champion", "challenger", "none"];

/** Thrown inside the append lock when the same task/run was sealed (by a rival) with this very file. */
export class AlreadySealed extends Error {}

export type Block = { trait_set: string; block: string };
export type Scope = { model: string; ch_id: string; champion: Block; challenger: Block | null };
/** none: no file. bad: unreadable, unparseable or an unknown version. ok: scopes keyed by `<task class>/<model family>`. */
export type Active = { kind: "none" } | { kind: "bad" } | { kind: "ok"; rule_version: number; scopes: { [cls: string]: Scope } };

export type Seal = { task: string; run: string; trait_set: string; ch_id?: string; rule_version?: number; model: string; brief_hash?: string; planted?: string; store_unreadable?: boolean; model_reason?: string };

const isBlock = (b: unknown): b is Block => isObj(b) && typeof b.trait_set === "string" && b.trait_set !== "" && typeof b.block === "string" && b.block.length <= 16 * 1024;

/** Parse ENS_DIR/evolve/active.json. `text` is null when the file is absent. Only the evolution scorer and appender write it. */
export function parseActive(text: string | null | undefined): Active {
  if (text === null || text === undefined) return { kind: "none" };
  let o: unknown;
  try { o = JSON.parse(text); } catch { return { kind: "bad" }; }
  if (!isObj(o) || (o.version !== 2 && o.version !== 3) || !isObj(o.scopes)) return { kind: "bad" };
  const rv = Number.isInteger(o.rule_version) ? (o.rule_version as number) : 1;
  const scopes: { [cls: string]: Scope } = Object.create(null);
  for (const [cls, s] of Object.entries(o.scopes)) {
    if (!isObj(s) || typeof s.model !== "string" || typeof s.ch_id !== "string" || !isBlock(s.champion)) return { kind: "bad" };
    if (s.challenger !== null && s.challenger !== undefined && !isBlock(s.challenger)) return { kind: "bad" };
    scopes[cls] = { model: s.model, ch_id: s.ch_id, champion: s.champion, challenger: s.challenger ? (s.challenger as Block) : null };
  }
  return { kind: "ok", rule_version: rv, scopes };
}

export const scopesActive = (a: Active) => a.kind === "ok" && Object.keys(a.scopes).length > 0;

export const FAMILIES = ["opus", "sonnet", "haiku"];
/** The model family: opus, sonnet or haiku, found case-insensitively as a substring of the model id. Undefined when unknown. */
export function modelFamily(model: unknown): string | undefined {
  if (typeof model !== "string") return undefined;
  const m = model.toLowerCase();
  return FAMILIES.find((f) => m.includes(f));
}
/** The scope key `<class>/<family>`; undefined for an unknown family. */
export function scopeKey(cls: unknown, model: unknown): string | undefined {
  const f = modelFamily(model);
  return typeof cls === "string" && f ? `${cls}/${f}` : undefined;
}

/** u = sha256(ch_id + task)[0:8] / 2^32: the challenger arm when u < 0.5. */
export function inChallenger(chId: string, task: string): boolean {
  const u = parseInt(createHash("sha256").update(chId + task).digest("hex").slice(0, 8), 16) / 2 ** 32;
  return u < 0.5;
}

export const sha256 = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");

/** The BriefSealed lines of the ledger, in order. */
export function seals(lines: string[]): Seal[] {
  const out: Seal[] = [];
  for (const raw of lines) {
    let o: unknown;
    try { o = JSON.parse(raw); } catch { continue; }
    if (isObj(o) && "v" in o && o.ev === "BriefSealed" && isObj(o.d) && typeof o.d.task === "string" && typeof o.d.run === "string") out.push(o.d as unknown as Seal);
  }
  return out;
}
export const findSeal = (all: Seal[], task: string, run: string) => all.find((s) => s.task === task && s.run === run);
/** The task's first seal: its scope and arm are fixed there. */
export const firstSeal = (all: Seal[], task: string) => all.find((s) => s.task === task);

export type Choice = { trait_set: string; ch_id?: string; rule_version?: number; block: string; store_unreadable?: boolean };
const NONE: Choice = { trait_set: "none", block: "" };

export type DecideIn = { all: Seal[]; task: string; run: string; cls: string; model: string; active: Active; planted?: { item: string; arm: string } };

/** Which block a seal puts in the brief. The arm itself is never returned to the caller or written. */
export function decide(i: DecideIn): Choice {
  const a = i.active;
  if (a.kind === "bad") return { ...NONE, store_unreadable: true };
  if (a.kind === "none") return NONE;
  const key = i.cls !== "other" ? scopeKey(i.cls, i.model) : undefined;
  const scope = key !== undefined ? a.scopes[key] : undefined;
  const mine = scope;
  const pick = (s: Scope, b: Block): Choice => ({ trait_set: b.trait_set, ch_id: s.ch_id, rule_version: a.rule_version, block: b.block });
  if (i.planted) {
    // The arm is forced. The host guard and the scorer's cross-check cover who may do this.
    if (i.planted.arm === "none") return NONE;
    if (!scope) return { ...NONE };
    const b = i.planted.arm === "challenger" ? scope.challenger : scope.champion;
    return b ? pick(scope, b) : { ...NONE };
  }
  const first = firstSeal(i.all, i.task);
  if (first && first.ch_id) {
    // A later run reuses the first seal's block and ch_id while that test is open, whatever the model.
    for (const s of Object.values(a.scopes)) {
      if (s.ch_id !== first.ch_id || !s.challenger) continue;
      const b = [s.champion, s.challenger].find((x) => x.trait_set === first.trait_set);
      if (b) return pick(s, b);
    }
  }
  if (!mine) return NONE;
  if (first) return pick(mine, mine.champion); // a later run: the scope's current champion
  if (mine.challenger && inChallenger(mine.ch_id, i.task)) return pick(mine, mine.challenger);
  return pick(mine, mine.champion);
}

/** The text that replaces the marker: the arm's block, then the floors and principles, so the order holds whatever the template says. */
export function insertion(block: string, floors: string | null): string {
  return [block.trim(), (floors ?? "").trim()].filter((x) => x !== "").join("\n\n");
}

/** Replace the one marker. Null when the marker is not there exactly once. */
export function fill(text: string, ins: string): string | null {
  const at = text.indexOf(MARKER);
  if (at < 0 || text.indexOf(MARKER, at + 1) >= 0) return null;
  return text.slice(0, at) + ins + text.slice(at + MARKER.length);
}

export const taskOk = (t: string, planted: boolean) => (RE_TASK.test(t) || (planted && RE_PLANTED_TASK.test(t)));
export const runOk = (r: string) => RE_RUN.test(r);
export const hashOk = (h: unknown) => typeof h === "string" && RE_SHA.test(h);

/**
 * TaskStarted against the seals (needs the brief hash `d.brief_hash`, already computed from the file).
 * Returns an error, or the fields to copy from the seal onto the line.
 */
export function startSealCheck(d: { [k: string]: any }, all: Seal[], active: Active, enforce: boolean): { error: string } | { copy: { [k: string]: unknown }; warn?: string } {
  const task = String(d.task), run = String(d.run);
  // A run with no Paseo agent (owner, job, sitting, backend) is never sealed.
  if (d.runner !== undefined && d.runner !== "agent") return { copy: {} };
  const seal = findSeal(all, task, run);
  // The family comes from the run's sealed model, else the line's own model.
  const key = scopeKey(d.task_class, seal ? seal.model : d.model);
  const scoped = key !== undefined && active.kind === "ok" && Object.hasOwn(active.scopes, key);
  if (scoped && !enforce) return { error: 'a scope is active: ens.config.json must set "prioritizer":"enforce"' };
  if (scopesActive(active) && typeof d.task_class !== "string") {
    const m = `d.task_class: required while a scope is active (${Object.keys((active as { scopes: object }).scopes).join(", ")}); the run cannot be classed`;
    if (enforce) return { error: m };
    if (!seal) return { copy: {}, warn: m };
  }
  if (!seal) return scoped ? { error: `${task}/${run} has no BriefSealed line; run 'ens seal-brief' before TaskStarted` } : { copy: {} };
  if (typeof d.brief !== "string") return { error: `d.brief: ${task}/${run} is sealed; give the sealed brief path` };
  if (d.brief_hash !== seal.brief_hash) return { error: `d.brief: the file's sha256 does not match the BriefSealed line of ${task}/${run}; the brief changed after sealing` };
  const first = firstSeal(all, task);
  if (first && first.run === run && typeof d.model === "string" && d.model !== seal.model) return { error: `d.model: run 1 of ${task} was sealed for ${seal.model}, got ${d.model}` };
  const copy: { [k: string]: unknown } = {};
  for (const k of ["trait_set", "ch_id", "rule_version"] as const) if (seal[k] !== undefined) copy[k] = seal[k];
  if (typeof d.model !== "string") copy.model = seal.model;
  return { copy };
}
