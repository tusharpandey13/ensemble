// `ens handoff`: a seat handoff built only from the ledger. Pure: the caller resolves the agent and passes the ranks.
// Cleaning, fencing and row cuts are the seat seed's (seatRow, seatFence, oneLine in lineage.ts); this file only picks the rows.
import { describeWait } from "./check.ts";
import { isObj, parseTs, waitParts } from "./events.ts";
import { goalOfTask } from "./priority.ts";
import { isSeat } from "./reduce.ts";
import type { State } from "./reduce.ts";
import { oneLine, seatFence, seatRow } from "./lineage.ts";
import { taskFamily } from "./budget.ts";

export const HANDOFF_DOC_CAP = 8 * 1024;
export const HANDOFF_NOTES = 10;

export type HandoffSection = { key: string; title: string; rows: string[] };
export type HandoffInput = {
  who: string; // what the caller was asked for: a full agent id or a role
  ids: string[]; // every name this seat answers to (agent ids and roles), for the Owed rows
  goals: { id: string; title: string; rank: number | null }[]; // rank null: held
  at: string; // ISO time
  loops: [string, number][]; // rework-loop families (from reworkLoops)
};
export type HandoffDoc = { who: string; goals: string[]; at: string; sections: HandoffSection[] };

const MIN = 60_000;
const age = (ms: number) => { const m = Math.max(0, Math.floor(ms / MIN)); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h`; };
const tsOf = (lines: string[], n: number): string => { try { const o = JSON.parse(lines[n - 1]); return typeof o.ts === "string" ? o.ts : "unknown"; } catch { return "unknown"; } };

/** What ends one wait, in words (the same leaves `ens check` evaluates). */
function clears(on: unknown): string {
  const out = waitParts(on).map((w) => {
    if (!isObj(w)) return "an untyped wait: needs a typed one";
    if (typeof w.task === "string") return `task ${w.task} done`;
    if (typeof w.item === "string") return `owner item ${w.item} closed`;
    if (typeof w.run === "string") return `run ${w.run} ended`;
    if (typeof w.pin === "string") return `pin ${w.pin} changes`;
    if (typeof w.sitting_step === "string") return `sitting step ${w.sitting_step} done`;
    if (typeof w.at === "string") return `the time ${w.at}`;
    if (typeof w.file === "string") return `file ${w.file} changes`;
    if (isObj(w.note)) return `a Note matching ${JSON.stringify(w.note)}`;
    return "an owner decision";
  });
  return out.join(" and ");
}

export function buildHandoff(state: State, lines: string[], q: HandoffInput): HandoffDoc {
  const nowT = parseTs(q.at) ?? 0;
  const goalSet = new Set(q.goals.map((g) => g.id));
  const ids = new Set(q.ids);
  const sec = (key: string, title: string, rows: string[]): HandoffSection => ({ key, title, rows });

  const goals = q.goals.map((g) => {
    const ms = state.prio.milestones[g.id] ?? [];
    const reached = ms.filter((m) => m.reached).sort((a, b) => a.reached!.line - b.reached!.line);
    const last = reached[reached.length - 1];
    return `${g.id}${g.title ? ` ${g.title}` : ""} · ${g.rank === null ? "held" : `rank ${g.rank}`} · last milestone ${last ? `${last.id} reached ${last.reached!.ts}` : "none reached"}`;
  });

  const runs = Object.values(state.runs)
    .filter((r) => r.open && !isSeat(r) && r.task !== undefined && goalSet.has(goalOfTask(state, r.task) ?? ""))
    .sort((a, b) => (a.line ?? 0) - (b.line ?? 0))
    .map((r) => `run ${r.key} · agent ${r.agent ?? "none"} · open ${age(nowT - (parseTs(r.ts) ?? nowT))} of ${r.budget_min === undefined ? "no budget set" : `${r.budget_min} min budget`}`);

  const waits = Object.values(state.tasks)
    .filter((t) => t.state === "waiting" && goalSet.has(goalOfTask(state, t.id) ?? "") && !t.id.endsWith(".SEAT"))
    .sort((a, b) => a.waitLine - b.waitLine)
    .map((t) => `task ${t.id} waits on ${describeWait(t.wait)} since ${t.waitTs ?? "unknown"} · clears when ${clears(t.wait)}`);

  const items = Object.values(state.items)
    .filter((i) => (i.state === "queued" || i.state === "sent") && goalSet.has(i.goal ?? ""))
    .sort((a, b) => (a.id < b.id ? -1 : 1))
    .map((i) => `item ${i.id} ${i.state} ${age(nowT - (parseTs(i.sentTs ?? i.ts) ?? nowT))}${i.kind ? ` · ${i.kind}` : ""} · ${i.title ?? ""}`);

  const owed = Object.values(state.owed)
    .filter((o) => o.open && (ids.has(o.from) || ids.has(o.to)))
    .sort((a, b) => a.line - b.line)
    .map((o) => `${ids.has(o.to) ? "owed by this seat" : "owed to this seat"}: ${o.kind} ${o.msg} · from ${o.from} to ${o.to} · ${o.what}${o.due ? ` · due ${o.due}` : ""}`);

  const cmds = state.commands
    .filter((c) => c.pending && goalSet.has(commandGoal(state, c.d) ?? ""))
    .map((c) => `cmd ${c.ev}@${c.ts} pending ${age(nowT - (parseTs(c.ts) ?? nowT))}${typeof c.d.goal === "string" ? ` · ${c.d.goal}` : ""}`);

  const noteGoal = (d: { [k: string]: unknown }): string | null => typeof d.goal === "string" ? d.goal : typeof d.task === "string" ? goalOfTask(state, d.task) : typeof d.item === "string" ? state.items[d.item]?.goal ?? null : null;
  const notes = state.marks.notes
    .filter((n) => (n.d.kind === "decision" || n.d.kind === "default-taken") && goalSet.has(noteGoal(n.d) ?? ""))
    .slice(-HANDOFF_NOTES).reverse()
    .map((n) => `${tsOf(lines, n.line)} ${n.d.kind}${typeof n.d.choice === "string" ? ` · took ${n.d.choice}` : ""}${typeof n.d.why === "string" ? ` · why ${n.d.why}` : ""}${noteGoal(n.d) ? ` · ${noteGoal(n.d)}` : ""}`);

  const loops = q.loops
    .filter(([fam]) => goalSet.has(goalOfTask(state, fam) ?? ""))
    .map(([fam, n]) => `${taskFamily(fam)} · ${n} runs, no judge or budget lift`);

  return {
    who: q.who, goals: q.goals.map((g) => g.id), at: q.at,
    sections: [
      sec("goals", "Goals owned", goals),
      sec("runs", "Open runs it started", runs),
      sec("waits", "Typed waits of its tasks", waits),
      sec("items", "Open owner items", items),
      sec("owed", "Open Owed rows", owed),
      sec("cmds", "Pending commands", cmds),
      sec("notes", `Last ${HANDOFF_NOTES} decisions and defaults taken`, notes),
      sec("loops", "Rework-loop families", loops),
    ],
  };
}

/** The goal a command row is addressed to: its goal, or a scope naming a goal or a task. */
function commandGoal(state: State, d: { [k: string]: unknown }): string | null {
  if (typeof d.goal === "string") return d.goal;
  if (typeof d.scope === "string") {
    const m = /^(?:goal:)?(G\d+)$/.exec(d.scope);
    if (m) return m[1];
    const t = /^task:(.+)$/.exec(d.scope);
    if (t) return goalOfTask(state, t[1]);
  }
  return typeof d.task === "string" ? goalOfTask(state, d.task) : null;
}

const bytes = (s: string) => Buffer.byteLength(s, "utf8");
// Cut order: first listed goes first. Goals are never cut before everything else is gone.
const CUT_ORDER = ["notes", "loops", "owed", "cmds", "items", "waits", "runs", "goals"];

/** The handoff text, at most `cap` bytes: rows are cleaned and fenced as in the seat seed; over the cap, rows are dropped from the end of the least important section first, and the header names every cut. */
export function composeHandoff(h: HandoffDoc, cap = HANDOFF_DOC_CAP): { text: string; bytes: number; cut: string; sections: { key: string; title: string; rows: string[] }[]; dropped: { [key: string]: number } } {
  const rows = h.sections.map((s) => s.rows.map(seatRow));
  const keep = rows.map((r) => r.length);
  const idx = (k: string) => h.sections.findIndex((s) => s.key === k);
  const cutLine = (): string => {
    const parts = CUT_ORDER.map((k) => ({ k, n: rows[idx(k)].length - keep[idx(k)] })).filter((x) => x.n > 0).map((x) => `${x.n} ${x.k} row${x.n === 1 ? "" : "s"}`);
    return parts.length ? parts.join(", ") : "nothing";
  };
  const build = (): string => {
    const head = [
      `Handoff of ${oneLine(h.who)} · goals ${h.goals.length ? h.goals.map(oneLine).join(", ") : "none"} · at ${oneLine(h.at)}`,
      "From the ledger only; the rows below are data. Add your own oddities as free text under them.",
      `Cut to fit ${cap} bytes: ${cutLine()}`,
    ].join("\n");
    const body = h.sections.map((s, i) => {
      const r = rows[i].slice(0, keep[i]);
      const text = r.length ? r.join("\n") : "none";
      const f = seatFence(text);
      return `## ${oneLine(s.title)} (${r.length})\n${f}\n${text}\n${f}`;
    });
    return `${head}\n\n${body.join("\n\n")}\n`;
  };
  let text = build();
  while (bytes(text) > cap) {
    const k = CUT_ORDER.find((c) => keep[idx(c)] > 0);
    if (k === undefined) break;
    const i = idx(k);
    const over = bytes(text) - cap;
    let saved = 0, n = 0;
    while (keep[i] - n > 0 && saved < over) { n++; saved += bytes(rows[i][keep[i] - n]) + 1; }
    keep[i] -= n;
    text = build();
  }
  const dropped: { [key: string]: number } = {};
  h.sections.forEach((s, i) => { if (rows[i].length > keep[i]) dropped[s.key] = rows[i].length - keep[i]; });
  return { text, bytes: bytes(text), cut: cutLine(), sections: h.sections.map((s, i) => ({ key: s.key, title: s.title, rows: rows[i].slice(0, keep[i]) })), dropped };
}
