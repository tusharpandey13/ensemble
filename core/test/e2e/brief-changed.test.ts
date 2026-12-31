// `ens check` brief-changed: an open seat run whose brief `ens seed` would refuse. Through the CLI, synthetic data only.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { L, ens, skip, tmp } from "../helpers.ts";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const AGENT = "55555555-5555-4555-8555-555555555555";

/** A ledger with one seat run per goal: G1 matches, G2 edited, G3 missing, G4 edited but ended, G5 edited but no hash. */
function setup(): string {
  const d = tmp("brief");
  const lines: string[] = [];
  const seat = (g: string, hash: boolean) => {
    fs.writeFileSync(path.join(d, `${g}.md`), "as recorded\n");
    lines.push(
      L(700, "GoalAdded", { goal: g }),
      L(690, "TaskAdded", { task: `${g}.SEAT`, goal: g }),
      L(600, "TaskStarted", { task: `${g}.SEAT`, run: "r1", runner: "seat", agent: AGENT, brief: `${g}.md`, ...(hash ? { brief_hash: sha("as recorded\n") } : {}) }),
    );
  };
  for (const g of ["G1", "G2", "G3", "G4"]) seat(g, true);
  seat("G5", false);
  lines.push(L(500, "RunEnded", { task: "G4.SEAT", run: "r1", status: "done", note: "relabelled" }));
  fs.writeFileSync(path.join(d, "ledger.jsonl"), lines.join("\n") + "\n");
  for (const g of ["G2", "G4", "G5"]) fs.writeFileSync(path.join(d, `${g}.md`), "edited\n");
  fs.rmSync(path.join(d, "G3.md"));
  return d;
}
const briefLines = (out: string) => out.split("\n").filter((l) => l.includes(" brief-changed "));

describe("ens check brief-changed", { skip }, () => {
  const d = setup();
  const r = ens(d, ["check"]);
  const found = briefLines(r.out);
  const of = (run: string) => found.find((l) => l.startsWith(`warn brief-changed ${run} `));

  it("warns only for the open seats whose brief differs or is missing", () => {
    assert.deepEqual(found.map((l) => l.split(" ")[2]).sort(), ["G2.SEAT/r1", "G3.SEAT/r1"], r.out + r.err);
  });
  it("names the run, the agent, the file and the fix for an edited brief", (t) => {
    const l = of("G2.SEAT/r1")!;
    t.diagnostic(l);
    assert.ok(l.includes(`agent ${AGENT}`), l);
    assert.ok(l.includes(`brief ${path.join(d, "G2.md")} changed`), l);
    assert.ok(l.includes("end this run and start the next one on a brief nobody edits"), l);
  });
  it("says a missing brief is missing", () => {
    const l = of("G3.SEAT/r1")!;
    assert.ok(l.includes(`brief ${path.join(d, "G3.md")} is missing or unreadable`), l);
  });
  it("is a warning: the exit code stays 0", () => {
    assert.equal(r.code, 0, r.out + r.err);
  });
  it("agrees with ens seed: refused exactly for the warned runs", () => {
    for (const [g, code] of [["G1", 0], ["G2", 3], ["G3", 3]] as const) {
      const s = ens(d, ["seed", `${g}.SEAT/r1`, "--instance", "1"]);
      assert.equal(s.code, code, `${g}: ${s.err}`);
    }
  });
  it("checks_off can name it", () => {
    fs.writeFileSync(path.join(d, "ens.config.json"), JSON.stringify({ checks_off: ["brief-changed"] }));
    const off = ens(d, ["check"]);
    assert.equal(off.code, 0, off.out + off.err);
    assert.deepEqual(briefLines(off.out), []);
  });
});
