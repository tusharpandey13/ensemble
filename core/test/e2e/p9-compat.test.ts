// P9 compatibility: a ledger that holds seat runs, read by the pre-P9 binary (commit 1c3c698).
// Design §3 of /Users/t/src/ensemble/.private/ens-core/P9-DESIGN.md: the old reducer reports exactly one
// `bad-line` per seat TaskStarted line, applies the event anyway, and no read exits 3.
// The old sources come out of git into a temp dir; nothing from core/src is imported here.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { line, tmp, writeLedger } from "../helpers.ts";

const PRE_P9 = "1c3c698";
const REPO = fileURLToPath(new URL("../../../", import.meta.url));
const A1 = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c01";
const A2 = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c02";
const A3 = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c03";

const git = (...args: string[]) => spawnSync("git", ["-C", REPO, ...args], { encoding: "utf8", maxBuffer: 64 << 20 });
const haveCommit = git("cat-file", "-e", `${PRE_P9}^{commit}`).status === 0;
const skipCompat: string | false = haveCommit ? false : `commit ${PRE_P9} is not in this checkout (shallow clone?)`;

/** Copy the named paths of the pre-P9 tree into `dest`, keeping their layout. */
function extract(dest: string, ...roots: string[]): void {
  const ls = git("ls-tree", "-r", "--name-only", PRE_P9, "--", ...roots);
  assert.equal(ls.status, 0, ls.stderr);
  for (const f of ls.stdout.split("\n").filter(Boolean)) {
    const show = spawnSync("git", ["-C", REPO, "show", `${PRE_P9}:${f}`], { maxBuffer: 64 << 20 });
    assert.equal(show.status, 0, String(show.stderr));
    const to = path.join(dest, f);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to, show.stdout);
    if (f === "core/ens") fs.chmodSync(to, 0o755);
  }
}

/** A seat ledger written line by line, as a P9 binary would leave it: a first start, a relabel, a replacement after RunLost. */
function seatLedger(): { lines: string[]; seatStartLines: number[] } {
  const ownerCmd = line(30, "lead", "CmdGoalOwner", { goal: "G3", agent: "backend:G3", why: "seat pilot" });
  const cmdTs = JSON.parse(ownerCmd).ts as string;
  const lines = [
    line(40, "backend", "GoalAdded", { goal: "G3" }),
    ownerCmd,
    line(29, "backend", "GoalOwnerSet", { goal: "G3", agent: "backend:G3", why: "seat pilot", cmd_ts: cmdTs }),
    line(28, "backend:G3", "TaskAdded", { task: "G3.SEAT", goal: "G3" }),
    line(27, "backend:G3", "TaskStarted", { task: "G3.SEAT", run: "r1", runner: "seat", agent: A1, brief: "seat-brief.md", brief_hash: "a".repeat(64) }),
    line(20, "backend:G3", "RunEnded", { task: "G3.SEAT", run: "r1", status: "done", note: "relabelled" }),
    line(19, "backend:G3", "TaskStarted", { task: "G3.SEAT", run: "r2", runner: "seat", agent: A1, brief: "seat-brief.md", brief_hash: "b".repeat(64) }),
    line(10, "backend:G3", "RunLost", { task: "G3.SEAT", run: "r2" }),
    line(9, "backend:G3", "TaskStarted", { task: "G3.SEAT", run: "r3", runner: "seat", agent: A2, brief: "seat-brief.md", brief_hash: "b".repeat(64) }),
    line(2, "backend:G3", "Note", { kind: "k", text: "after the replacement" }),
  ];
  const seatStartLines = lines.flatMap((l, i) => (/"runner":"seat"/.test(l) && JSON.parse(l).ev === "TaskStarted" ? [i + 1] : []));
  return { lines, seatStartLines };
}

describe("p9 compatibility: the pre-P9 reducer reads a seat ledger", { skip: skipCompat }, () => {
  it("exactly one bad-line per seat TaskStarted, and the known events still apply", () => {
    const { lines, seatStartLines } = seatLedger();
    assert.equal(seatStartLines.length, 3);
    const work = tmp("p9-compat-src");
    extract(work, "core/src/events.ts", "core/src/reduce.ts");
    fs.writeFileSync(
      path.join(work, "replay.ts"),
      [
        'import * as fs from "node:fs";',
        'import { reduce } from "./core/src/reduce.ts";',
        'const s = reduce(fs.readFileSync(process.argv[2], "utf8").split("\\n").filter(Boolean));',
        "console.log(JSON.stringify({ bad: s.bad, runs: Object.values(s.runs).map((r: any) => ({ key: r.key, open: r.open })) }));",
      ].join("\n") + "\n",
    );
    const lp = path.join(work, "ledger.jsonl");
    fs.writeFileSync(lp, lines.join("\n") + "\n");
    const r = spawnSync("node", [path.join(work, "replay.ts"), lp], { encoding: "utf8", cwd: work });
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.deepEqual(out.bad.map((b: any) => b.line), seatStartLines, "one bad line per seat start, and no other");
    for (const b of out.bad) assert.match(b.reason, /runner/, b.reason);
    // Each bad TaskStarted is still applied: the old reader sees the three runs (r3 open, the others ended or lost).
    const byKey = Object.fromEntries(out.runs.map((x: any) => [x.key, x.open]));
    assert.deepEqual(byKey, { "G3.SEAT/r1": false, "G3.SEAT/r2": false, "G3.SEAT/r3": true });
  });

  it("the old CLI never exits 3 on the ledger; check reports one bad-line per seat start; append still works", () => {
    const { lines, seatStartLines } = seatLedger();
    const home = tmp("p9-compat-cli");
    extract(home, "core/ens", "core/ens.ts", "core/src");
    const old = path.join(home, "core", "ens.ts");
    const d = tmp("p9-compat-ledger");
    fs.writeFileSync(path.join(d, "seat-brief.md"), "SEAT BRIEF\n");
    writeLedger(d, lines);
    const run = (...args: string[]) => spawnSync("node", [old, ...args], { env: { ...process.env, ENS_DIR: d }, cwd: d, encoding: "utf8", timeout: 60000, maxBuffer: 64 << 20 });

    // `check` text rows: `<severity> <code> <subject> <detail>`; a bad line's subject is `line:<n>`.
    const badLines = (out: string): number[] => [...out.matchAll(/^\s*(?:error|warn)\s+bad-line\s+line:(\d+)/gm)].map((m) => Number(m[1]));
    const chk = run("check");
    assert.ok(chk.status === 0 || chk.status === 1, `check exit ${chk.status}: ${chk.stderr}`);
    assert.deepEqual(badLines(chk.stdout), seatStartLines, chk.stdout);

    for (const cmd of [["state", "--json"], ["board"], ["wakes", "--json"], ["digest", "--since", "0"]]) {
      const r = run(...cmd);
      assert.notEqual(r.status, 3, `${cmd.join(" ")} exited 3: ${r.stderr}`);
      assert.ok(r.status === 0 || r.status === 1, `${cmd.join(" ")} exit ${r.status}: ${r.stderr}`);
    }

    // An old append checks only the line it writes: it still works on a ledger with seat lines in it.
    const w = run("append", "Note", JSON.stringify({ kind: "after", text: "old binary appends" }));
    assert.equal(w.status, 0, w.stderr);
    const again = run("check");
    assert.ok(again.status === 0 || again.status === 1, again.stderr);
    assert.deepEqual(badLines(again.stdout), seatStartLines, "no new bad line, none repeated");
  });
});
