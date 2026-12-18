// A1 through the CLI: `ens append` reads d from --file, from stdin ('-' or piped), or inline.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { spawnSync } from "node:child_process";
import { ENS, ens, readLedger, skip, tmp } from "../helpers.ts";

const withStdin = (dir: string, args: string[], input: string) =>
  (ens(dir, ["init"]), spawnSync(ENS, args, { env: { ...process.env, ENS_DIR: dir }, input, encoding: "utf8", timeout: 30000 }));
const dOf = (out: string) => JSON.parse(out.trim().split("\n").pop()!).d;
const write = (dir: string, name: string, s: string | Buffer) => { const p = path.join(dir, name); fs.writeFileSync(p, s); return p; };

describe("a1 append payload from a file or stdin", { skip }, () => {
  const text = `restart "the box" now\nline two\twith a tab, a back\\slash, 'single' and $HOME \`tick\` é 日本`;

  it("--file round-trips free text exactly (trailing newline ok)", () => {
    const d = tmp(), f = tmp("payload");
    const p = write(f, "d.json", JSON.stringify({ goal: "G1", text }) + "\n");
    const r = ens(d, ["append", "GoalAdded", "--file", p]);
    assert.equal(r.code, 0, r.err);
    assert.equal(dOf(r.out).text, text);
    assert.equal(readLedger(d).length, 1);
  });

  it("stdin via '-' and via --file -", () => {
    const d = tmp();
    const a = withStdin(d, ["append", "GoalAdded", "-"], JSON.stringify({ goal: "G1", text }) + "\n");
    assert.equal(a.status, 0, a.stderr);
    assert.equal(dOf(a.stdout).text, text);
    const b = withStdin(d, ["append", "GoalAdded", "--file", "-"], JSON.stringify({ goal: "G2", text: "two" }));
    assert.equal(b.status, 0, b.stderr);
    assert.equal(readLedger(d).length, 2);
  });

  it("inline form is unchanged", () => {
    const d = tmp();
    const r = ens(d, ["append", "GoalAdded", '{"goal":"G1","text":"x"}']);
    assert.equal(r.code, 0, r.err);
    assert.equal(dOf(r.out).text, "x");
  });

  it("--by works with --file", () => {
    const d = tmp(), f = tmp("payload");
    const p = write(f, "d.json", JSON.stringify({ text: "x" }));
    const r = ens(d, ["append", "CmdGoal", "--file", p, "--by", "lead"]);
    assert.equal(r.code, 0, r.err);
  });

  it("an inline payload together with --file is refused (2), nothing written", () => {
    const d = tmp(), f = tmp("payload");
    const p = write(f, "d.json", '{"goal":"G1"}');
    const r = ens(d, ["append", "GoalAdded", '{"goal":"G1"}', "--file", p]);
    assert.equal(r.code, 2);
    assert.equal(readLedger(d).length, 0);
  });

  it("a missing file is refused with exit 2 (bad input), nothing written", () => {
    const d = tmp(), f = tmp("payload");
    const r = ens(d, ["append", "GoalAdded", "--file", path.join(f, "nope.json")]);
    assert.equal(r.code, 2);
    assert.match(r.err, /--file/);
    assert.equal(readLedger(d).length, 0);
  });

  it("a directory is refused (2)", () => {
    const d = tmp(), f = tmp("payload");
    assert.equal(ens(d, ["append", "GoalAdded", "--file", f]).code, 2);
  });

  it("a FIFO is refused without hanging", () => {
    const d = tmp(), f = tmp("payload");
    const fifo = path.join(f, "p");
    assert.equal(spawnSync("mkfifo", [fifo]).status, 0);
    const r = ens(d, ["append", "GoalAdded", "--file", fifo]);
    assert.equal(r.code, 2);
    assert.match(r.err, /plain file/);
    assert.ok(r.ms < 10000);
  });

  it("over 64 KiB is refused (2) naming the limit, from a file and from stdin", () => {
    const d = tmp(), f = tmp("payload");
    const big = JSON.stringify({ goal: "G1", text: "x".repeat(70000) });
    const r = ens(d, ["append", "GoalAdded", "--file", write(f, "big.json", big)]);
    assert.equal(r.code, 2);
    assert.match(r.err, /64 KiB/);
    const s = withStdin(d, ["append", "GoalAdded", "-"], big);
    assert.equal(s.status, 2);
    assert.match(s.stderr, /64 KiB/);
    assert.equal(readLedger(d).length, 0);
  });

  it("invalid JSON and invalid UTF-8 are refused (2)", () => {
    const d = tmp(), f = tmp("payload");
    assert.equal(ens(d, ["append", "GoalAdded", "--file", write(f, "a.json", "{nope")]).code, 2);
    assert.equal(ens(d, ["append", "GoalAdded", "--file", write(f, "b.json", Buffer.from([0x7b, 0xff, 0x7d]))]).code, 2);
    assert.equal(readLedger(d).length, 0);
  });

  it("the same validation applies: a bad event body from a file gives 2", () => {
    const d = tmp(), f = tmp("payload");
    assert.equal(ens(d, ["append", "GoalAdded", "--file", write(f, "c.json", "{}")]).code, 2);
  });
});
