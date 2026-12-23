// The Sonnet-first model policy (cost lever 4) and its ledger report. Pure: the inputs are reduced runs and seals; no clock, no disk.
import type { Run } from "./reduce.ts";
import { findSeal, modelFamily } from "./seal.ts";
import type { Seal } from "./seal.ts";

export type ModelPolicy = "off" | "warn" | "enforce";
/** The classes the rule limits: worker work. Review and other are never limited. */
export const LIMITED_CLASSES = ["build", "fix", "research", "mechanical"];
export const REASON_MAX = 200;

/** A usable model_reason: a non-empty string of at most 200 characters (not only blanks). */
export const reasonOk = (r: unknown): r is string => typeof r === "string" && r.trim() !== "" && r.length <= REASON_MAX;

const endedBadly = (r: Run) => r.endEv === "RunLost" || r.endEv === "RunError" || (r.endEv === "RunEnded" && (r.status === "failed" || (r.status ?? "").startsWith("needs_")));

/** The model family of a run: its TaskStarted model, else its seal's. */
const runFamily = (r: Run, all: Seal[]): string | undefined => modelFamily(r.model ?? findSeal(all, r.task, r.run)?.model);

/** True when an earlier run of the task (other than `run`) ended failed, needs_*, lost or in error on sonnet or haiku. */
export function sonnetFailed(runs: Run[], seals: Seal[], task: string, run: string): boolean {
  return runs.some((r) => r.task === task && r.run !== run && endedBadly(r) && ["sonnet", "haiku"].includes(runFamily(r, seals) ?? ""));
}

export type PolicyIn = { task: string; run: string; cls: unknown; model: unknown; runner?: unknown; reason?: unknown; sealReason?: unknown; runs: Run[]; seals: Seal[] };

/** The rule's breach as a message, or null when the run is allowed. */
export function modelPolicyBreach(i: PolicyIn): string | null {
  if (i.runner !== undefined && i.runner !== "agent") return null;
  if (typeof i.cls !== "string" || !LIMITED_CLASSES.includes(i.cls)) return null;
  if (modelFamily(i.model) !== "opus") return null;
  if (reasonOk(i.reason) || reasonOk(i.sealReason)) return null;
  if (sonnetFailed(i.runs, i.seals, i.task, i.run)) return null;
  const bad = i.reason !== undefined && !reasonOk(i.reason) ? ` (the model_reason given is empty or longer than ${REASON_MAX} characters)` : "";
  return `model policy: ${i.task}/${i.run} is an opus ${i.cls} run with no model_reason and no earlier sonnet or haiku run of the task that failed${bad}; use a sonnet model, or give a reason of at most ${REASON_MAX} characters ("model_reason" on TaskStarted, "--model-reason" on ens seal-brief)`;
}

/**
 * The "state your class and model" rule: an agent run (runner missing or "agent") must carry task_class and model on its TaskStarted line
 * (model may come from the run's seal, copied before this check). Returns a message naming the missing fields, or null.
 */
export function missingRunFields(d: { [k: string]: unknown }, label = "model policy", needAgentField = false): string | null {
  if (needAgentField) { if (d.agent === undefined || (d.runner !== undefined && d.runner !== "agent" && d.runner !== "seat")) return null; } else if (d.runner !== undefined && d.runner !== "agent") return null;
  const missing: string[] = [];
  if (typeof d.task_class !== "string" || d.task_class === "") missing.push("task_class");
  if (typeof d.model !== "string" || d.model === "") missing.push("model");
  if (missing.length === 0) return null;
  return `${label}: ${String(d.task)}/${String(d.run)} is an agent run with no ${missing.join(" and no ")}; every agent run states its class and model ("task_class" and "model" on TaskStarted)`;
}

/** The model_policy mode text for a message: how a warning can become a rejection, or the reverse. */
export const policyHint = (mode: ModelPolicy) => (mode === "enforce" ? "" : ' (the line is written; set "model_policy":"enforce" in ens.config.json to reject it)');

// ---------------------------------------------------------------------------------------------------------------- the report

export type ModelRow = {
  task_class: string; family: string; runs: number; done: number; failed: number; lost: number; other: number;
  tasks: number; runs_per_task: number; escalations: number; first_runs: number; first_runs_with_reason: number; reason_share: number | null;
};
export type ModelReport = { since: string | null; runs: number; rows: ModelRow[] };

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Per task_class x model family, over the agent runs started at or after `sinceMs` (all, when null). Runs with no class count under "none",
 * with no known family under "unknown". Runs with a runner other than agent are left out (the rule does not limit them).
 * failed: RunEnded failed or needs_*; lost: RunLost or RunError; other: still open, blocked_by, stopped.
 * escalations (opus rows): tasks with an opus run after an earlier sonnet or haiku run of the task ended badly, counted in the class of that opus run.
 * first_runs / first_runs_with_reason (opus rows): opus runs that are the first run of their task, and how many carry a usable model_reason.
 */
export function modelReport(runs: Run[], seals: Seal[], sinceMs: number | null, sinceText: string | null): ModelReport {
  const ordered = [...runs].sort((a, b) => (a.line ?? Infinity) - (b.line ?? Infinity));
  const cells = new Map<string, ModelRow & { _tasks: Set<string>; _esc: Set<string> }>();
  let total = 0;
  const seen = new Map<string, Run[]>(); // runs of each task so far, in ledger order
  for (const r of ordered) {
    const before = seen.get(r.task) ?? [];
    seen.set(r.task, [...before, r]);
    if (r.runner !== undefined && r.runner !== "agent") continue;
    if (sinceMs !== null) { const t = Date.parse(r.ts); if (!Number.isFinite(t) || t < sinceMs) continue; }
    const cls = r.task_class ?? "none", fam = runFamily(r, seals) ?? "unknown";
    const key = `${cls}\u0000${fam}`;
    let c = cells.get(key);
    if (!c) { c = { task_class: cls, family: fam, runs: 0, done: 0, failed: 0, lost: 0, other: 0, tasks: 0, runs_per_task: 0, escalations: 0, first_runs: 0, first_runs_with_reason: 0, reason_share: null, _tasks: new Set(), _esc: new Set() }; cells.set(key, c); }
    total++;
    c.runs++;
    c._tasks.add(r.task);
    if (r.endEv === "RunEnded" && r.status === "done") c.done++;
    else if (endedBadly(r)) { if (r.endEv === "RunLost" || r.endEv === "RunError") c.lost++; else c.failed++; }
    else c.other++;
    if (fam === "opus") {
      if (before.length === 0) {
        c.first_runs++;
        if (reasonOk(r.model_reason) || reasonOk(findSeal(seals, r.task, r.run)?.model_reason)) c.first_runs_with_reason++;
      }
      if (before.some((p) => endedBadly(p) && ["sonnet", "haiku"].includes(runFamily(p, seals) ?? ""))) c._esc.add(r.task);
    }
  }
  const rows: ModelRow[] = [];
  for (const c of cells.values()) {
    const { _tasks, _esc, ...row } = c;
    row.tasks = _tasks.size;
    row.runs_per_task = round2(row.runs / row.tasks);
    row.escalations = _esc.size;
    row.reason_share = row.first_runs > 0 ? round2(row.first_runs_with_reason / row.first_runs) : null;
    rows.push(row);
  }
  rows.sort((a, b) => (a.task_class < b.task_class ? -1 : a.task_class > b.task_class ? 1 : a.family < b.family ? -1 : a.family > b.family ? 1 : 0));
  return { since: sinceText, runs: total, rows };
}

export function modelReportText(r: ModelReport): string {
  const head = ["class", "family", "runs", "done", "failed", "lost", "other", "tasks", "runs/task", "escal", "opus-first", "with-reason"];
  const body = r.rows.map((x) => [x.task_class, x.family, x.runs, x.done, x.failed, x.lost, x.other, x.tasks, x.runs_per_task, x.escalations, x.family === "opus" ? x.first_runs : "-", x.family === "opus" ? (x.reason_share === null ? "-" : `${x.first_runs_with_reason} (${Math.round(x.reason_share * 100)}%)`) : "-"].map(String));
  const w = head.map((h, i) => Math.max(h.length, ...body.map((b) => b[i].length)));
  const fmt = (cells: string[]) => cells.map((c, i) => c.padEnd(w[i])).join("  ").trimEnd();
  return [`model runs${r.since ? ` since ${r.since}` : ""}: ${r.runs}`, fmt(head), ...body.map(fmt)].join("\n");
}
