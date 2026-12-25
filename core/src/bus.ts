// ens ingest-bus: bus send records -> Owed / Settled events. Pure: no clock, no disk.
import { isObj, parseTs } from "./events.ts";
import type { Obj } from "./events.ts";
import type { State } from "./reduce.ts";

/** One bus send as the JSONL reader accepts it: {id, ts, from, to, type, text, re?, goal?, task?, due?}. */
export type BusSend = { id: string; ts: string; from: string; to: string; type: string; text: string; re?: string; goal?: string; task?: string; due?: string };

const busId = (v: unknown): string | null => {
  if (typeof v !== "string" || v.trim() === "") return null;
  const t = v.trim();
  return t.startsWith("bus/") ? t : `bus/${t}`;
};

/** Parse one JSONL row; null when it is not a usable send. */
export function parseSend(row: unknown): BusSend | null {
  if (!isObj(row)) return null;
  const id = busId(row.id);
  const re = row.re === undefined || row.re === null || row.re === "" ? undefined : busId(row.re);
  if (!id || re === null) return null;
  const str = (v: unknown) => (typeof v === "string" && v !== "" ? v : undefined);
  const from = str(row.from), to = str(row.to), type = str(row.type), ts = str(row.ts);
  if (!from || !to || !type || !ts || parseTs(ts) === null) return null;
  return { id, ts, from, to, type, text: typeof row.text === "string" ? row.text : "", re, goal: str(row.goal), task: str(row.task), due: str(row.due) };
}

/** The events (name + data) the sends add to `state`. Idempotent: an Owed whose msg, or a Settled whose reply id, is already in the ledger is skipped. No heuristic matching. */
export function busEvents(sends: BusSend[], state: State): { ev: string; d: Obj }[] {
  const out: { ev: string; d: Obj }[] = [];
  const owed = new Set(Object.keys(state.owed));
  const open = new Map<string, boolean>(Object.values(state.owed).map((o) => [o.msg, o.open]));
  const settledBy = new Set(Object.keys(state.settledBy));
  for (const s of sends) {
    if (s.type === "request" || s.type === "go") {
      if (owed.has(s.id)) continue;
      owed.add(s.id); open.set(s.id, true);
      const d: Obj = { msg: s.id, from: s.from, to: s.to, kind: s.type, what: s.text.replace(/\s+/g, " ").trim().slice(0, 140) };
      if (s.goal) d.goal = s.goal;
      if (s.task) d.task = s.task;
      if (s.due && parseTs(s.due) !== null) d.due = s.due;
      out.push({ ev: "Owed", d });
    } else if ((s.type === "result" || s.type === "answer") && s.re) {
      if (settledBy.has(s.id) || open.get(s.re) !== true) continue;
      settledBy.add(s.id); open.set(s.re, false);
      const d: Obj = { msg: s.re, by: s.id, outcome: s.type, match: "re" };
      const head = s.text.trimStart();
      if (/^LIVE\b/.test(head)) d.live = true;
      if (/^FAILED\b/.test(head)) d.failed = true;
      out.push({ ev: "Settled", d });
    }
  }
  return out;
}
