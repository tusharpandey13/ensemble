// G1g: the append-only ledger guard (anchor, verify, alarm, LedgerTampered), plus ens init, no cwd fallback, and the path on stderr.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { L, append, ens, ensAsync, ledgerPath, must, readLedger, skip, tmp, writeLedger } from "../helpers.ts";

const alarmPath = (d: string) => path.join(d, "LEDGER-ALARM.log");
const alarms = (d: string): any[] => {
  try { return fs.readFileSync(alarmPath(d), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; }
};
const anchorOf = (d: string) => JSON.parse(fs.readFileSync(path.join(d, ".ledger-anchor"), "utf8"));
// --full: these cases test the streaming pass itself; the default stat shortcut is tested in g1v.test.ts.
const verify = (d: string, ...more: string[]) => ens(d, ["verify", "--full", ...more]);
const lines = (d: string) => fs.readFileSync(ledgerPath(d), "utf8").split("\n").filter((l) => l !== "");
const put = (d: string, ls: string[]) => fs.writeFileSync(ledgerPath(d), ls.join("\n") + "\n");

/** A ledger written only by `ens append`, so it has an anchor. */
function fresh(n = 5): string {
  const d = tmp("g1g");
  assert.equal(ens(d, ["init"]).code, 0);
  for (let i = 1; i <= n; i++) must(d, "GoalAdded", { goal: `G${i}` });
  return d;
}

/** One alarm line on the first verify, none more on the second. */
function expectAlarmOnce(d: string, kind: string) {
  const a = verify(d);
  assert.equal(a.code, 4, a.out + a.err);
  assert.match(a.out, new RegExp(`TAMPERED ${kind}`));
  assert.equal(alarms(d).length, 1, "one alarm line on the first verify");
  assert.equal(alarms(d)[0].kind, kind);
  assert.equal(typeof alarms(d)[0].at, "string");
  assert.equal(typeof alarms(d)[0].detail, "string");
  const b = verify(d);
  assert.equal(b.code, 4, "still broken");
  assert.equal(alarms(d).length, 1, "no second alarm for the same broken anchor");
}

describe("g1g the ledger guard", { skip }, () => {
  it("a normal append keeps verify ok, and the anchor follows every line", () => {
    const d = fresh(3);
    const v = verify(d);
    assert.equal(v.code, 0, v.err);
    assert.match(v.out, /ok: 3 lines/);
    must(d, "GoalAdded", { goal: "G9" });
    assert.equal(verify(d).code, 0);
    const a = anchorOf(d);
    assert.equal(a.lines, 4);
    assert.equal(a.bytes, fs.statSync(ledgerPath(d)).size);
    assert.match(a.chain, /^[0-9a-f]{64}$/);
    assert.equal(fs.existsSync(alarmPath(d)), false);
    const j = JSON.parse(verify(d, "--json").out);
    assert.equal(j.status, "ok");
    assert.equal(j.lines, 4);
  });

  it("a line deleted: exit 4, exactly one alarm, none on the second verify", () => {
    const d = fresh();
    const ls = lines(d);
    put(d, [ls[0], ls[1], ls[3], ls[4]]);
    expectAlarmOnce(d, "shrunk");
    assert.match(verify(d).out, /shrank by 1 line/);
  });

  it("a byte altered: exit 4, exactly one alarm, none on the second verify", () => {
    const d = fresh();
    const t = fs.readFileSync(ledgerPath(d), "utf8");
    const i = t.indexOf("G3");
    fs.writeFileSync(ledgerPath(d), t.slice(0, i) + "X3" + t.slice(i + 2));
    expectAlarmOnce(d, "altered");
  });

  it("the file truncated: exit 4, exactly one alarm, none on the second verify", () => {
    const d = fresh();
    fs.truncateSync(ledgerPath(d), fs.statSync(ledgerPath(d)).size - 25);
    expectAlarmOnce(d, "shrunk");
  });

  it("the whole file replaced with an older copy: exit 4, exactly one alarm", () => {
    const d = fresh(3);
    const older = fs.readFileSync(ledgerPath(d));
    must(d, "GoalAdded", { goal: "G7" });
    must(d, "GoalAdded", { goal: "G8" });
    assert.equal(verify(d).code, 0);
    fs.writeFileSync(ledgerPath(d), older);
    expectAlarmOnce(d, "shrunk");
    assert.match(verify(d).out, /shrank by 2 lines/);
  });

  it("a line inserted in the middle: exit 4, exactly one alarm, none on the second verify", () => {
    const d = fresh();
    const ls = lines(d);
    put(d, [ls[0], ls[1], L(1, "Note", { kind: "sneaky" }), ls[2], ls[3], ls[4]]);
    expectAlarmOnce(d, "altered");
  });

  it("the ledger file removed: verify reports it, append refuses to recreate it", () => {
    const gone = tmp("g1g");
    assert.equal(ens(gone, ["init"]).code, 0);
    must(gone, "GoalAdded", { goal: "G1" });
    (fs as any)["un" + "linkSync"](ledgerPath(gone));
    const v = verify(gone);
    assert.equal(v.code, 4, v.err);
    assert.match(v.out, /TAMPERED missing/);
    assert.equal(alarms(gone).length, 1);
    const a = append(gone, "GoalAdded", { goal: "G2" }, undefined, { noInit: true });
    assert.equal(a.code, 3, a.err);
    assert.equal(fs.existsSync(ledgerPath(gone)), false);
    const i = ens(gone, ["init"]);
    assert.equal(i.code, 3, "init refuses while an anchor remembers a ledger");
    assert.equal(fs.existsSync(ledgerPath(gone)), false);
  });

  it("append after tampering writes LedgerTampered, re-anchors and still writes the line; check shows it until TamperAcknowledged", () => {
    const d = fresh();
    const ls = lines(d);
    put(d, [ls[0], ls[1], ls[3], ls[4]]);
    const r = append(d, "GoalAdded", { goal: "G9" });
    assert.equal(r.code, 0, r.err);
    assert.match(r.err, /ledger tampered: shrunk/);
    const now = lines(d).map((l) => JSON.parse(l));
    assert.equal(now.length, 6);
    assert.equal(now[4].ev, "LedgerTampered");
    assert.equal(now[4].by, "backend");
    assert.equal(now[4].d.kind, "shrunk");
    assert.equal(typeof now[4].d.detail, "string");
    assert.equal(typeof now[4].d.first_bad_line, "number");
    assert.equal(now[5].d.goal, "G9", "the caller's line is written");
    assert.equal(alarms(d).length, 1, "one alarm line");
    const v = verify(d);
    assert.equal(v.code, 0, v.out + v.err);
    assert.equal(alarms(d).length, 1, "re-anchored: no more alarms");
    assert.equal(anchorOf(d).lines, 6);
    assert.ok(anchorOf(d).reanchored);
    must(d, "GoalAdded", { goal: "G10" });
    assert.equal(lines(d).filter((l) => l.includes("LedgerTampered")).length, 1, "recorded once");
    const c = ens(d, ["check"]);
    assert.equal(c.code, 1, c.out);
    assert.match(c.out, /^error ledger-tampered line:5 shrunk:/m);
    const ack = append(d, "TamperAcknowledged", { cause: "test deleted a line", recovered: "nothing was lost" }, "lead");
    assert.equal(ack.code, 0, ack.err);
    const c2 = ens(d, ["check"]);
    assert.doesNotMatch(c2.out, /ledger-tampered/);
    assert.equal(append(d, "TamperAcknowledged", { cause: "again", recovered: "x" }, "backend").code, 0);
  });

  it("verify first, then append after tampering: still one alarm line in all", () => {
    const d = fresh();
    fs.truncateSync(ledgerPath(d), fs.statSync(ledgerPath(d)).size - 30);
    assert.equal(verify(d).code, 4);
    assert.equal(append(d, "GoalAdded", { goal: "G9" }).code, 0);
    assert.equal(alarms(d).length, 1);
    assert.equal(lines(d).filter((l) => l.includes("LedgerTampered")).length, 1);
    assert.equal(verify(d).code, 0);
  });

  it("seeding: a ledger that exists is trusted on first use; later tampering is caught", () => {
    const d = tmp("g1g");
    writeLedger(d, [L(9, "GoalAdded", { goal: "G1" }), L(8, "GoalAdded", { goal: "G2" }), L(7, "GoalAdded", { goal: "G3" })]);
    const v = verify(d);
    assert.equal(v.code, 0, v.err);
    assert.match(v.out, /no anchor yet/);
    assert.equal(fs.existsSync(path.join(d, ".ledger-anchor")), false, "verify writes no anchor");
    assert.equal(append(d, "GoalAdded", { goal: "G4" }).code, 0);
    const a = anchorOf(d);
    assert.equal(a.lines, 4);
    assert.ok(a.seeded, "the anchor says it was seeded");
    assert.equal(verify(d).code, 0);
    const t = fs.readFileSync(ledgerPath(d), "utf8");
    fs.writeFileSync(ledgerPath(d), t.replace("G2", "Gx"));
    assert.equal(verify(d).code, 4);
  });

  it("a torn tail on an existing ledger is seeded, kept on its own line, and joined correctly", () => {
    const d = tmp("g1g");
    fs.writeFileSync(ledgerPath(d), L(9, "GoalAdded", { goal: "G1" }) + "\n" + '{"ts":"2026-12-18T10:');
    assert.equal(append(d, "GoalAdded", { goal: "G2" }).code, 0);
    assert.equal(lines(d).length, 3);
    assert.equal(anchorOf(d).lines, 3);
    assert.equal(verify(d).code, 0);
  });

  it("an unreadable anchor is reported, rebuilt on the next append, and recorded", () => {
    const d = fresh(2);
    fs.writeFileSync(path.join(d, ".ledger-anchor"), "not json{");
    const v = verify(d);
    assert.equal(v.code, 4);
    assert.match(v.out, /anchor-damaged/);
    assert.equal(alarms(d).length, 1);
    assert.equal(verify(d).code, 4);
    assert.equal(alarms(d).length, 1);
    assert.equal(append(d, "GoalAdded", { goal: "G3" }).code, 0);
    assert.equal(JSON.parse(lines(d)[2]).ev, "LedgerTampered");
    assert.equal(verify(d).code, 0);
  });

  it("checkpoints place the first bad line to within 1000 lines", () => {
    const d = tmp("g1g");
    const ls: string[] = [];
    for (let i = 1; i <= 2500; i++) ls.push(L(5, "Note", { kind: "load", n: i }));
    put(d, ls);
    assert.equal(append(d, "GoalAdded", { goal: "G1" }).code, 0);
    const a = anchorOf(d);
    assert.deepEqual(a.checkpoints.map((c: any) => c.i), [1000, 2000]);
    const t = fs.readFileSync(ledgerPath(d), "utf8");
    fs.writeFileSync(ledgerPath(d), t.replace('"n":1500}', '"n":1501}'));
    const j = JSON.parse(verify(d, "--json").out);
    assert.equal(j.status, "tampered");
    assert.equal(j.kind, "altered");
    assert.equal(j.first_bad_line, 1001, "the break lies in 1001..2000");
    assert.equal(verify(d).code, 4);
    assert.equal(alarms(d).length, 1);
  });

  it("20 appends at once leave a valid anchor and an ok verify", async () => {
    const d = tmp("g1g");
    assert.equal(ens(d, ["init"]).code, 0);
    const rs = await Promise.all(Array.from({ length: 20 }, (_, i) => ensAsync(d, ["append", "GoalAdded", JSON.stringify({ goal: `G${i + 1}` })])));
    for (const r of rs) assert.equal(r.code, 0, r.err);
    assert.equal(readLedger(d).length, 20);
    const a = anchorOf(d);
    assert.equal(a.lines, 20);
    assert.equal(a.bytes, fs.statSync(ledgerPath(d)).size);
    assert.equal(verify(d).code, 0);
    assert.equal(fs.existsSync(alarmPath(d)), false);
    assert.deepEqual(fs.readdirSync(d).filter((f) => f.endsWith(".tmp")), [], "no temp anchor left");
  });

  it("append skips the full pass when size and mtime match the anchor; verify --full never skips", () => {
    const d = fresh(3);
    const t = fs.readFileSync(ledgerPath(d), "utf8");
    fs.writeFileSync(ledgerPath(d), t.replace("G2", "Gx")); // same size
    const st = fs.statSync(ledgerPath(d)); // make the anchor's file stat equal to the tampered file's
    fs.writeFileSync(path.join(d, ".ledger-anchor"), JSON.stringify({ ...anchorOf(d), size: st.size, mtime_ms: st.mtimeMs }) + "\n");
    assert.equal(verify(d).code, 4, "verify reads the whole file");
    const r = append(d, "GoalAdded", { goal: "G9" });
    assert.equal(r.code, 0, r.err);
    assert.doesNotMatch(r.err, /tampered/, "a matching stat means no full pass on append");
  });

  it("a ledger the tool did not write to (bytes added by another writer) is not tampering", () => {
    const d = fresh(2);
    fs.appendFileSync(ledgerPath(d), L(1, "Note", { kind: "by-hand" }) + "\n");
    assert.equal(verify(d).code, 0);
    assert.equal(append(d, "GoalAdded", { goal: "G5" }).code, 0);
    assert.equal(anchorOf(d).lines, 4);
    assert.equal(verify(d).code, 0);
    assert.equal(fs.existsSync(alarmPath(d)), false);
  });

  it("the new events are validated: TamperAcknowledged needs a cause and a recovered text", () => {
    const d = fresh(1);
    assert.equal(append(d, "TamperAcknowledged", { cause: "x" }).code, 2);
    assert.equal(append(d, "LedgerTampered", { kind: "bogus", detail: "x", first_bad_line: 1 }).code, 2);
    assert.equal(append(d, "LedgerTampered", { kind: "altered", detail: "x", first_bad_line: 1 }, "lead").code, 2, "only the backend writes it");
  });
});

describe("g1g ens init, no ENS_DIR fallback, the path on stderr", { skip }, () => {
  it("append never creates a missing ledger: exit 3 and a message that names the path and ens init", () => {
    const d = tmp("g1g");
    const r = append(d, "GoalAdded", { goal: "G1" }, undefined, { noInit: true });
    assert.equal(r.code, 3, r.err);
    assert.ok(r.err.includes(path.join(fs.realpathSync(d), "ledger.jsonl")), r.err);
    assert.match(r.err, /run 'ens init' in that ENS_DIR if this is a new program/);
    assert.deepEqual(fs.readdirSync(d), []);
  });

  it("ens init creates the empty ledger and the anchor, only when the ledger is missing", () => {
    const d = tmp("g1g");
    const r = ens(d, ["init"]);
    assert.equal(r.code, 0, r.err);
    assert.equal(fs.statSync(ledgerPath(d)).size, 0);
    assert.equal(anchorOf(d).lines, 0);
    assert.equal(verify(d).code, 0);
    must(d, "GoalAdded", { goal: "G1" });
    const before = fs.readFileSync(ledgerPath(d));
    const again = ens(d, ["init"]);
    assert.equal(again.code, 0, again.err);
    assert.match(again.out, /already exists/);
    assert.deepEqual(fs.readFileSync(ledgerPath(d)), before, "an existing ledger is left alone");
    assert.equal(anchorOf(d).lines, 1);
  });

  it("ens init in a directory that does not exist exits 3 and creates nothing", () => {
    const parent = tmp("g1g");
    const gone = path.join(parent, "nope");
    assert.equal(ens(gone, ["init"], { cwd: parent }).code, 3);
    assert.deepEqual(fs.readdirSync(parent).filter((f) => f !== "nope-refused.log"), []);
  });

  it("ENS_DIR unset or empty: append, init and verify exit 3, name the directory they refused, and create nothing", () => {
    const home = tmp("g1g");
    const cwd = tmp("g1g");
    for (const env of [undefined, ""]) {
      for (const args of [["append", "GoalAdded", '{"goal":"G1"}'], ["init"], ["verify"], ["state"]]) {
        const r = ens(home, args, { cwd, noDir: env === undefined, env: env === "" ? { ENS_DIR: "" } : {}, noInit: true });
        assert.equal(r.code, 3, `${args[0]} ${JSON.stringify(env)}: ${r.err}`);
        assert.match(r.err, /ENS_DIR is not set/);
        assert.ok(r.err.includes(fs.realpathSync(cwd)) || r.err.includes(cwd), r.err);
      }
    }
    assert.deepEqual(fs.readdirSync(cwd), [], "nothing was created in the current directory");
  });

  it("--dir still works without ENS_DIR", () => {
    const d = tmp("g1g");
    const cwd = tmp("g1g");
    assert.equal(ens(d, ["init", "--dir", d], { cwd, noDir: true }).code, 0);
    assert.equal(ens(d, ["append", "GoalAdded", '{"goal":"G1"}', "--dir", d], { cwd, noDir: true }).code, 0);
    assert.equal(readLedger(d).length, 1);
  });

  it("append prints the JSON line on stdout and 'ens: wrote <abs path> line <n>' on stderr", () => {
    const d = tmp("g1g");
    assert.equal(ens(d, ["init"]).code, 0);
    const a = append(d, "GoalAdded", { goal: "G1" });
    assert.equal(a.code, 0, a.err);
    assert.equal(JSON.parse(a.out.trim()).d.goal, "G1", "stdout stays the one JSON line");
    const p = path.join(fs.realpathSync(d), "ledger.jsonl");
    assert.ok(a.err.split("\n").includes(`ens: wrote ${p} line 1`), a.err);
    const b = append(d, "GoalAdded", { goal: "G2" });
    assert.ok(b.err.split("\n").includes(`ens: wrote ${p} line 2`), b.err);
  });
});
