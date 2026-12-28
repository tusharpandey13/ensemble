import "../tz.ts";
// shadow-report: one synthetic wake.log plus ledger per class, run through the real tool (which runs `ens wakes --now` on ledger prefixes).
import { describe, it, before } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const TOOL = fileURLToPath(new URL("../../tools/shadow-report.ts", import.meta.url));
const T = (h: number, m = 0) => `2026-12-18T${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:00+05:30`;
const L = (ts: string, ev: string, d: object, by = "backend:G1") => JSON.stringify({ ts, by, ev, d, v: 1 });
const hash = (raw: string) => createHash("sha256").update(raw).digest("hex").slice(0, 12);

const DIR = "/ens/test-ledger";
const keyOf = new Map<string, string>();
const adds: string[] = [], waits: string[] = [], readys: string[] = [];
/** A task that waits (on an `at` time) from 09:00; its key is the hash of the TaskWaiting line. */
function waiter(id: string, at: string) {
  adds.push(L(T(8, 1), "TaskAdded", { task: id, goal: "G1" }));
  const w = L(T(9), "TaskWaiting", { task: id, on: { at } });
  waits.push(w);
  keyOf.set(id, `cleared-wait:${id}:${hash(w)}`);
}
const ready = (id: string, ts: string, by = "backend:G1") => readys.push(L(ts, "TaskReady", { task: id }, by));

waiter("G1.A", T(10)); // agree: ready 5 min after it opens
waiter("G1.B", T(10)); // agent wrong: ready an hour later, no turn
waiter("G1.C", T(10)); // parked
waiter("G1.D", T(10)); // ambiguous: busy
waiter("G1.E", T(10)); // wrong target: the log says backend:G2
waiter("G1.F", T(10)); // re-fire
waiter("G1.G", T(10)); // missing reason: no log record at all
waiter("G1.H", T(12)); // pending at now
ready("G1.A", T(10, 5));
ready("G1.E", T(10, 20), "backend:G1");
ready("G1.F", T(10, 30));
ready("G1.G", T(10, 40));
ready("G1.B", T(11));
ready("G1.C", T(11));
ready("G1.D", T(11));
const lines: string[] = [L(T(8), "GoalAdded", { goal: "G1" }, "lead"), ...adds, ...waits, ...readys]; // time order

const rec = (id: string, o: object) => ({ ev: "shadow", key: keyOf.get(id), to: "backend:G1", agent: null, target: "agent-" + id, ledger: DIR, since: T(10), first_seen: T(10), parked: null, closed_at: null, closed_by_line: null, agent_turns_between: null, ...o });
const open = (id: string, o: object = {}) => rec(id, o);
const close = (id: string, at: string, turns: number, o: object = {}) => rec(id, { closed_at: at, agent_turns_between: turns, ...o });

const logLines: any[] = [
  open("G1.A"), close("G1.A", T(10, 5), 1),
  open("G1.B"), close("G1.B", T(11), 0),
  open("G1.C", { parked: "run-limit" }), close("G1.C", T(11), 0, { parked: "run-limit" }),
  open("G1.D"), close("G1.D", T(11), 4),
  open("G1.E", { to: "backend:G2" }), close("G1.E", T(10, 20), 1, { to: "backend:G2" }),
  open("G1.F"), close("G1.F", T(10, 30), 1), open("G1.F"),
  { ev: "shadow", key: "cleared-wait:G1.X:aaaaaaaaaaaa", to: "backend:G1", agent: null, target: "agent-x", ledger: DIR, since: T(10), first_seen: T(10), parked: null, closed_at: null, closed_by_line: null, agent_turns_between: null },
  open("G1.H", { since: T(12), first_seen: T(12) }),
  { ev: "send", key: "ignored" }, // other log lines are skipped
];

let tmp: string;
const write = (name: string, text: string) => { const p = path.join(tmp, name); fs.writeFileSync(p, text); return p; };
const run = (args: string[]) => spawnSync(process.execPath, [TOOL, ...args], { encoding: "utf8", env: { ...process.env, TZ: "Asia/Kolkata" }, timeout: 120_000 });

describe("shadow-report", () => {
  let ledger: string, log: string;
  before(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shadow-report-test-"));
    ledger = write("ledger.jsonl", lines.join("\n") + "\n");
    log = write("wake.log", logLines.map((x) => JSON.stringify(x)).join("\n") + "\n");
  });

  it("classes every key and exits 1 on code wrong", () => {
    const r = run(["--log", log, "--ledger", ledger, "--now", T(12, 20), "--ledger-id", DIR, "--json"]);
    assert.equal(r.status, 1, r.stderr);
    const j = JSON.parse(r.stdout);
    const cls = (id: string) => j.rows.filter((x: any) => x.key === keyOf.get(id)).map((x: any) => x.class);
    assert.deepEqual(cls("G1.A"), ["agree"]);
    assert.deepEqual(cls("G1.B"), ["agent-wrong"]);
    assert.deepEqual(cls("G1.C"), ["parked"]);
    assert.deepEqual(cls("G1.D"), ["ambiguous"]);
    assert.deepEqual(cls("G1.E"), ["code-wrong"]);
    assert.match(j.rows.find((x: any) => x.key === keyOf.get("G1.E")).why, /wrong target/);
    assert.deepEqual(cls("G1.H"), ["pending"]);
    const never = j.rows.find((x: any) => x.key.includes("G1.X"));
    assert.equal(never.class, "code-wrong");
    assert.match(never.why, /never true/);
    // re-fire: the second episode of F
    const f = j.rows.filter((x: any) => x.key === keyOf.get("G1.F"));
    assert.equal(f.length, 2);
    assert.equal(f[1].class, "code-wrong");
    assert.match(f[1].why, /re-fire/);
    // missing reason: G1.G has no log record
    assert.equal(j.missing_reason.length, 1);
    assert.equal(j.missing_reason[0].key, keyOf.get("G1.G"));
    assert.match(j.missing_reason[0].why, /missing reason/);
    // closed_by_line is derived from the ledger by the prefix walk
    const a = j.rows.find((x: any) => x.key === keyOf.get("G1.A"));
    assert.equal(lines[a.closed_by_line - 1].includes('"TaskReady"'), true);
    assert.equal(j.counts["code-wrong"], 4); // E, X, F's re-fire, G's missing reason
    assert.equal(j.enough, false);
    assert.equal(j.needed, 30);
  });

  it("the Markdown report has the counts, the code-wrong rows with evidence, the ambiguous pile and the 30-key line", () => {
    const r = run(["--log", log, "--ledger", ledger, "--now", T(12, 20), "--ledger-id", DIR]);
    assert.equal(r.status, 1);
    assert.match(r.stdout, /\| agree \| 1 \|/);
    assert.match(r.stdout, /\| agent-wrong \| 1 \|/);
    assert.match(r.stdout, /## Code wrong \(4\)/);
    assert.match(r.stdout, /opening line: L\d+/);
    assert.match(r.stdout, /## Ambiguous, for the observer \(2\)/); // D, and F's first episode (30 min, 1 turn)
    assert.match(r.stdout, /Keys classed: \d+ of 30 needed/);
  });

  it("exit 0 when nothing is code wrong", () => {
    const clean = write("clean.log", [open("G1.A"), close("G1.A", T(10, 5), 1), open("G1.B"), close("G1.B", T(11), 0)].map((x) => JSON.stringify(x)).join("\n") + "\n");
    const small = write("small.jsonl", lines.filter((l) => !/G1\.[C-H]/.test(l)).join("\n") + "\n");
    const r = run(["--log", clean, "--ledger", small, "--now", T(12, 20), "--ledger-id", DIR, "--json"]);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    const j = JSON.parse(r.stdout);
    assert.equal(j.counts["code-wrong"], 0);
    assert.equal(j.counts.agree, 1);
    assert.equal(j.counts["agent-wrong"], 1);
  });

  it("--since drops keys first seen earlier", () => {
    const r = run(["--log", log, "--ledger", ledger, "--now", T(12, 20), "--since", T(11, 30), "--ledger-id", DIR, "--json"]);
    const j = JSON.parse(r.stdout);
    assert.deepEqual(j.rows.map((x: any) => x.key), [keyOf.get("G1.H")]);
  });

  it("exit 2 on bad input", () => {
    assert.equal(run([]).status, 2);
    assert.equal(run(["--log", "/nonexistent/wake.log", "--ledger", ledger]).status, 2);
    assert.equal(run(["--log", log, "--ledger", ledger, "--now", "soon"]).status, 2);
    assert.equal(run(["--log", log, "--ledger", ledger, "--bogus", "1"]).status, 2);
    const bad = write("bad.log", "{not json\n");
    assert.equal(run(["--log", bad, "--ledger", ledger]).status, 2);
  });
});
