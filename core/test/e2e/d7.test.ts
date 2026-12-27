// D7: ens digest. Black box: the CLI is spawned against a fresh ENS_DIR.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { ens, skip, tmp } from "../helpers.ts";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const L = (n: number, ev: string, d: object, by = "backend") => JSON.stringify({ ts: `2026-12-21T10:${String(n % 60).padStart(2, "0")}:00+05:30`, by, ev, d, v: 1 });

const BASE = [
  L(1, "GoalAdded", { goal: "G1" }),
  L(2, "TaskAdded", { task: "G1.A", goal: "G1" }),
  L(3, "TaskStarted", { task: "G1.A", run: "r1" }),
];

function mk(lines: string[]): { d: string; ledger: string } {
  const d = tmp("d7");
  const ledger = path.join(d, "ledger.jsonl");
  fs.writeFileSync(ledger, lines.join("\n") + "\n");
  return { d, ledger };
}
const dig = (d: string, args: string[]) => ens(d, ["digest", ...args]);
const json = (d: string, args: string[]) => JSON.parse(dig(d, [...args, "--json"]).out);
const cursor = (d: string, line: number, text: string, name = "cur.json") => {
  const p = path.join(d, name);
  fs.writeFileSync(p, JSON.stringify({ line, sha: sha(text) }));
  return p;
};

describe("ens digest", { skip }, () => {
  it("prints exactly {\"new\":0} when nothing is new, by number and by cursor file", () => {
    const { d } = mk(BASE);
    const a = dig(d, ["--since", "3", "--json"]);
    assert.equal(a.code, 0);
    assert.equal(a.out.trim(), '{"new":0}');
    const b = dig(d, ["--since", cursor(d, 3, BASE[2]), "--json"]);
    assert.equal(b.code, 0);
    assert.equal(b.out.trim(), '{"new":0}');
    assert.match(dig(d, ["--since", "3"]).out, /no new lines/);
  });

  it("lists new lines after a cursor with exact events, ids (a CH id inside a note), lines and next", () => {
    const more = [
      L(4, "TaskStarted", { task: "G1.B", run: "r1", status: "running" }),
      L(5, "OwnerItemQueued", { item: "I7", goal: "G2", title: "Pick one", note: "see CH-20990101-3 and CH-20990101-3 again" }),
      L(6, "TaskStarted", { task: "G1.A", run: "r2" }),
    ];
    const all = [...BASE, ...more];
    const { d } = mk(all);
    const r = json(d, ["--since", cursor(d, 3, BASE[2])]);
    assert.equal(r.ledger, fs.realpathSync(d) + "/ledger.jsonl");
    assert.equal(r.from, 4);
    assert.equal(r.to, 6);
    assert.equal(r.new, 3);
    assert.equal(r.cursor_reset, false);
    assert.deepEqual(r.events, { TaskStarted: 2, OwnerItemQueued: 1 });
    assert.deepEqual(r.ids, { goals: ["G2"], tasks: ["G1.B", "G1.A"], items: ["I7"], ch: ["CH-20990101-3"] });
    assert.equal(r.bad, 0);
    assert.equal(r.truncated, false);
    assert.deepEqual(r.lines.map((l: any) => [l.n, l.ev, l.by]), [[4, "TaskStarted", "backend"], [5, "OwnerItemQueued", "backend"], [6, "TaskStarted", "backend"]]);
    assert.equal(r.lines[0].summary, "TaskStarted G1.B/r1 status=running");
    assert.match(r.lines[1].summary, /^OwnerItemQueued G2 item=I7 title="Pick one" note="see CH-20990101-3/);
    assert.deepEqual(r.next, { line: 6, sha: sha(all[5]) });
    const t = dig(d, ["--since", "3"]).out;
    assert.match(t, /3 new line\(s\), 4-6/);
    assert.match(t, /next: \{"line":6,"sha":"[0-9a-f]{64}"\}\n?$/);
  });

  it("a summary is at most 140 characters, one line, with no free text past the cut", () => {
    const { d } = mk([L(1, "OwnerItemQueued", { item: "I1", note: "x".repeat(500) + "\nSECRET-TAIL" })]);
    const r = json(d, ["--since", "0"]);
    assert.ok(r.lines[0].summary.length <= 140);
    assert.ok(!r.lines[0].summary.includes("SECRET-TAIL"));
    assert.ok(!r.lines[0].summary.includes("\n"));
  });

  it("a cursor whose line was edited resets to line 0", () => {
    const { d, ledger } = mk(BASE);
    const cur = cursor(d, 2, BASE[1]);
    const edited = [BASE[0], L(2, "TaskAdded", { task: "G1.Z", goal: "G1" }), BASE[2]];
    fs.writeFileSync(ledger, edited.join("\n") + "\n");
    const r = json(d, ["--since", cur]);
    assert.equal(r.cursor_reset, true);
    assert.equal(r.from, 1);
    assert.equal(r.new, 3);
    assert.deepEqual(r.next, { line: 3, sha: sha(BASE[2]) });
  });

  it("a cursor past the end resets to line 0, by number and by file", () => {
    const { d } = mk(BASE);
    const a = json(d, ["--since", "50"]);
    assert.equal(a.cursor_reset, true);
    assert.equal(a.new, 3);
    const b = json(d, ["--since", cursor(d, 50, "whatever")]);
    assert.equal(b.cursor_reset, true);
    assert.equal(b.from, 1);
  });

  it("a missing cursor file means from the start; a corrupt one is exit 2", () => {
    const { d } = mk(BASE);
    const r = json(d, ["--since", path.join(d, "none.json")]);
    assert.equal(r.new, 3);
    assert.equal(r.cursor_reset, false);
    for (const [name, body] of [["bad1.json", "not json"], ["bad2.json", "[]"], ["bad3.json", '{"line":-1}'], ["bad4.json", '{"line":2}'], ["bad5.json", '{"line":"2","sha":"x"}']]) {
      fs.writeFileSync(path.join(d, name), body);
      const x = dig(d, ["--since", path.join(d, name), "--json"]);
      assert.equal(x.code, 2, `${name}: ${x.err}`);
    }
    assert.equal(dig(d, ["--json"]).code, 2);
    assert.equal(dig(d, ["--since", "0", "--max", "0"]).code, 2);
    assert.equal(dig(d, ["--since", "0", "--max", "x"]).code, 2);
  });

  it("a bad line in the range is counted, listed, and the digest goes on", () => {
    const { d } = mk([...BASE, "{this is not json SECRET", "[1,2]", L(7, "TaskStarted", { task: "G1.C", run: "r1" })]);
    const r = json(d, ["--since", "3"]);
    assert.equal(r.new, 3);
    assert.equal(r.bad, 2);
    assert.deepEqual(r.events, { TaskStarted: 1 });
    assert.deepEqual(r.lines.map((l: any) => l.ev), ["bad", "bad", "TaskStarted"]);
    assert.ok(!JSON.stringify(r).includes("SECRET"));
    assert.deepEqual(r.ids.tasks, ["G1.C"]);
  });

  it("--max keeps the newest lines and still counts all", () => {
    const many = Array.from({ length: 30 }, (_, i) => L(i, "TaskStarted", { task: `G1.T${i}`, run: "r1" }));
    const { d } = mk(many);
    const r = json(d, ["--since", "0", "--max", "5"]);
    assert.equal(r.new, 30);
    assert.equal(r.events.TaskStarted, 30);
    assert.equal(r.ids.tasks.length, 30);
    assert.equal(r.truncated, true);
    assert.deepEqual(r.lines.map((l: any) => l.n), [26, 27, 28, 29, 30]);
    assert.equal(json(d, ["--since", "0"]).truncated, false);
    assert.equal(json(d, ["--since", "0", "--max", "30"]).truncated, false);
  });

  it("an empty ledger with a cursor file past 0 resets to 0 and still gives next (no crash)", () => {
    const { d } = mk([]);
    fs.writeFileSync(path.join(d, "ledger.jsonl"), "");
    const r = dig(d, ["--since", cursor(d, 5, "x"), "--json"]);
    assert.equal(r.code, 0, r.err);
    const o = JSON.parse(r.out);
    assert.equal(o.cursor_reset, true);
    assert.equal(o.new, 0);
    assert.deepEqual(o.next, { line: 0, sha: "" });
    assert.match(dig(d, ["--since", path.join(d, "cur.json")]).out, /cursor reset/);
  });

  it("a missing ledger file exits 3 with the missing-ledger message, for a cursor file and for numbers", () => {
    const d = tmp("d7");
    for (const since of [cursor(d, 5, "x"), "3", "0"]) {
      const r = dig(d, ["--since", since, "--json"]);
      assert.equal(r.code, 3, r.err);
      assert.ok(r.err.includes(path.join(fs.realpathSync(d), "ledger.jsonl")), r.err);
      assert.match(r.err, /run 'ens init' in that ENS_DIR if this is a new program/);
    }
  });

  it("a numeric --since past the end of an empty ledger is {\"new\":0}", () => {
    const { d } = mk([]);
    fs.writeFileSync(path.join(d, "ledger.jsonl"), "");
    const r = dig(d, ["--since", "7", "--json"]);
    assert.equal(r.code, 0, r.err);
    assert.equal(r.out.trim(), '{"new":0}');
  });

  it("a cursor file past the end of a non-empty ledger resets to line 0 with next", () => {
    const { d } = mk(BASE);
    const r = json(d, ["--since", cursor(d, 9, "x")]);
    assert.equal(r.cursor_reset, true);
    assert.equal(r.from, 1);
    assert.equal(r.new, 3);
    assert.deepEqual(r.next, { line: 3, sha: sha(BASE[2]) });
    const n = json(d, ["--since", "9"]);
    assert.equal(n.cursor_reset, true);
    assert.equal(n.new, 3);
  });

  it("writes nothing: the ledger, the board and the directory are unchanged byte for byte", () => {
    const { d } = mk(BASE);
    fs.writeFileSync(path.join(d, "BOARD.md"), "board\n");
    const snap = () => fs.readdirSync(d).sort().map((f) => [f, fs.readFileSync(path.join(d, f), "utf8")]);
    const before = snap();
    json(d, ["--since", "0"]);
    json(d, ["--since", "3"]);
    dig(d, ["--since", path.join(d, "none.json")]);
    json(d, ["--since", "99"]);
    assert.deepEqual(snap(), before);
  });

  it("is quick on a 100 000-line ledger with the cursor near the end", { skip: process.env.ENS_PERF_TESTS === "1" ? false : "set ENS_PERF_TESTS=1 to run timing budget tests" }, () => {
    const lines: string[] = [];
    for (let i = 0; i < 100000; i++) lines.push(L(i, "TaskStarted", { task: `G1.T${i % 50}`, run: "r1" }));
    const { d } = mk(lines);
    const cur = cursor(d, 99990, lines[99989]);
    const t0 = process.cpuUsage();
    const r = ens(d, ["digest", "--since", cur, "--json"]);
    assert.equal(r.code, 0);
    assert.equal(JSON.parse(r.out).new, 10);
    // spawnSync wall time includes node start-up; the budget is generous for a loaded runner.
    assert.ok(r.ms < 3000, `took ${r.ms} ms (parent cpu ${process.cpuUsage(t0).user / 1000} ms)`);
  });
});
