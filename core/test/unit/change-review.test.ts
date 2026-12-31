import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawnSync } from "node:child_process";
import { parseCriticLine, criticMismatch } from "../../src/critic.ts";
import { plan, ChangeRefused, installConfig, runChange, switchedShas } from "../../src/change.ts";

const CH = "CH-20990101-6";
const SHA = "a".repeat(40);
const OTHER = "b".repeat(40);

test("critic line: the fixed form parses with CH and sha", () => {
  assert.deepEqual(parseCriticLine(`PASS ${CH} ${SHA}`), { verdict: "PASS", ch: CH, sha: SHA });
  assert.deepEqual(parseCriticLine(`PASS-WITH-FIXES ${CH} ${SHA}`), { verdict: "PASS-WITH-FIXES", ch: CH, sha: SHA });
  assert.deepEqual(parseCriticLine(`FAIL ${CH} ${SHA}\r`), { verdict: "FAIL", ch: CH, sha: SHA });
});

test("critic line: the old form parses as no CH and never matches", () => {
  assert.deepEqual(parseCriticLine(`PASS ${SHA}`), { verdict: "PASS", ch: null, sha: SHA });
  assert.match(criticMismatch(`PASS ${SHA}`, CH, SHA)!, /names no CH/);
});

test("critic line: other shapes are refused", () => {
  for (const l of ["", "PASS", `pass ${CH} ${SHA}`, `PASS ${CH} ${SHA.slice(1)}`, `PASS ${CH} ${SHA.toUpperCase()}`, `PASS ${CH} ${SHA} extra`, `PASS CH-1-1 ${SHA}`, `MAYBE ${CH} ${SHA}`]) {
    assert.equal(parseCriticLine(l), null, JSON.stringify(l));
  }
});

test("critic mismatch: verdict, CH and sha are each checked", () => {
  assert.equal(criticMismatch(`PASS ${CH} ${SHA}`, CH, SHA), null);
  assert.equal(criticMismatch(`PASS-WITH-FIXES ${CH} ${SHA}`, CH, SHA), null);
  assert.match(criticMismatch(`FAIL ${CH} ${SHA}`, CH, SHA)!, /FAIL/);
  assert.match(criticMismatch(`PASS CH-20990101-7 ${SHA}`, CH, SHA)!, /names CH-20990101-7, the go line is for CH-20990101-6/);
  assert.match(criticMismatch(`PASS ${CH} ${OTHER}`, CH, SHA)!, /names sha b+, the go line has a+/);
  assert.match(criticMismatch(`PASS ${CH} ${SHA}`, CH, undefined)!, /no sha/);
  assert.match(criticMismatch("looks fine", CH, SHA)!, /first line must be/);
});

// ---- go with a critic file ----
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "chrev-"));
const TS = "2025-01-01T11:35:23+00:00";
const ledger = path.join(dir, "ledger.jsonl");
fs.writeFileSync(ledger, JSON.stringify({ ts: TS, by: "lead", ev: "CmdRelease", d: { owner_words: "go", scope: "y", ch: [CH] } }) + "\n");
const file = (name: string, text: string) => { const p = path.join(dir, name); fs.writeFileSync(p, text); return p; };
const goLine = (extra: object = {}) => ({ kind: "go", id: CH, sha: SHA, owner_ref: TS, owner_words: "go", ...extra });
const goPlan = (o: object, review?: "off" | "warn" | "enforce") => plan(["go", file(`go-${Math.random().toString(36).slice(2)}.json`, JSON.stringify(o))], {}, "/x/changes.mjs", [dir], ledger, null, { review });
const refusedWith = (re: RegExp) => (e: Error) => e instanceof ChangeRefused && re.test(e.message);

test("go: a critic file with the matching first line is accepted with no warning", () => {
  const c = file("c-ok.txt", `PASS ${CH} ${SHA}\nbody\n`);
  const p = goPlan(goLine({ critic: c }), "enforce");
  assert.deepEqual(p.warnings, []);
  assert.equal(JSON.parse(p.input!).critic, c);
});

test("go: a critic file that names another sha, another CH, FAIL or the old form is refused naming the mismatch", () => {
  const cases: [string, RegExp][] = [
    [`PASS ${CH} ${OTHER}\n`, /names sha b+, the go line has a+/],
    [`PASS CH-20990101-7 ${SHA}\n`, /names CH-20990101-7/],
    [`FAIL ${CH} ${SHA}\n`, /FAIL/],
    [`PASS ${OTHER}\n`, /names no CH/],
  ];
  for (const [text, re] of cases) assert.throws(() => goPlan(goLine({ critic: file("c-bad.txt", text) }), "warn"), refusedWith(re), text);
});

test("go: old critic line form with the go line's sha: one warning under warn and off, refused under enforce", () => {
  for (const mode of ["warn", "off", undefined] as const) {
    for (const v of ["PASS", "PASS-WITH-FIXES"]) {
      const p = goPlan(goLine({ critic: file("c-old.txt", `${v} ${SHA}\nbody\n`) }), mode);
      assert.equal(p.warnings!.length, 1, `${mode} ${v}`);
      assert.match(p.warnings![0], /^review recording: old critic line form/);
    }
  }
  assert.throws(() => goPlan(goLine({ critic: file("c-old.txt", `PASS ${SHA}\n`) }), "enforce"), refusedWith(/names no CH/));
});

test("go: old critic line form still refused for FAIL, another sha, a wrong CH or an unparsable line", () => {
  const cases: [string, RegExp][] = [
    [`FAIL ${SHA}\n`, /names no CH/],
    [`PASS ${OTHER}\n`, /names no CH/],
    [`PASS CH-20990101-7 ${SHA}\n`, /names CH-20990101-7/],
    [`PASS ${SHA.slice(1)}\n`, /first line must be/],
  ];
  for (const mode of ["warn", "off"] as const) for (const [text, re] of cases) assert.throws(() => goPlan(goLine({ critic: file("c-oldbad.txt", text) }), mode), refusedWith(re), `${mode} ${text}`);
});

test("go: no critic file: a warning under warn (the default), a refusal under enforce, nothing under off", () => {
  const w = goPlan(goLine(), undefined);
  assert.equal(w.warnings!.length, 1);
  assert.match(w.warnings![0], /^review recording: .*CH-20990101-6.*review_recording":"enforce"/);
  assert.equal(goPlan(goLine({ critic: "PASS looks fine" }), "warn").warnings!.length, 1); // text, not a path
  assert.throws(() => goPlan(goLine(), "enforce"), refusedWith(/review recording/));
  assert.deepEqual(goPlan(goLine(), "off").warnings, []);
});

test("runChange: a critic mismatch exits 3, enforce without a critic exits 3, warn writes the line and one warning", () => {
  const bad = file("c-run-bad.txt", `PASS ${CH} ${OTHER}\n`);
  const run = (o: object, mode?: string) => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), "chrev-ens-"));
    if (mode) fs.writeFileSync(path.join(d, "ens.config.json"), JSON.stringify({ review_recording: mode }));
    let err = "";
    const orig = process.stderr.write;
    process.stderr.write = ((s: string) => { err += s; return true; }) as typeof process.stderr.write;
    let code: number;
    try { code = runChange(["go", file(`g-${Math.random().toString(36).slice(2)}.json`, JSON.stringify(o))], { ENS_DIR: d }, "/nonexistent/changes.mjs", {}, [dir], ledger, file("changes.jsonl", "")); } finally { process.stderr.write = orig; }
    return { code, err };
  };
  const a = run(goLine({ critic: bad }));
  assert.equal(a.code, 3);
  assert.match(a.err, /names sha/);
  const b = run(goLine(), "enforce");
  assert.equal(b.code, 3);
  assert.match(b.err, /review recording/);
  const c = run(goLine(), "warn"); // the tool path does not exist, so it fails after the checks: the warning came first
  assert.equal(c.err.split("\n").filter((l) => /ens: warning: review recording/.test(l)).length, 1);
  const d = run(goLine(), "sometimes");
  assert.equal(d.code, 3);
  assert.match(d.err, /review_recording must be/);
});

// ---- switched lines and the main branch ----
function repo() {
  const r = fs.mkdtempSync(path.join(os.tmpdir(), "chrev-git-"));
  const git = (...a: string[]) => { const x = spawnSync("git", ["-C", r, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...a], { encoding: "utf8" }); assert.equal(x.status, 0, x.stderr); return x.stdout.trim(); };
  git("init", "-q", "-b", "main");
  fs.writeFileSync(path.join(r, "a"), "1");
  git("add", "a"); git("commit", "-q", "-m", "one");
  const onMain = git("rev-parse", "HEAD");
  git("checkout", "-q", "-b", "feature");
  fs.writeFileSync(path.join(r, "b"), "2");
  git("add", "b"); git("commit", "-q", "-m", "two");
  const offMain = git("rev-parse", "HEAD");
  git("checkout", "-q", "main");
  return { r, onMain, offMain };
}
const addPlan = (o: object, opts: object) => plan(["add", file(`add-${Math.random().toString(36).slice(2)}.json`, JSON.stringify(o))], {}, "/x/changes.mjs", [dir], null, null, opts);

test("switchedShas reads sha and shas of switched lines only", () => {
  assert.deepEqual(switchedShas(JSON.stringify({ kind: "switched", id: CH, sha: SHA, shas: [OTHER] })), [SHA, OTHER]);
  assert.deepEqual(switchedShas(JSON.stringify({ kind: "record", id: CH, sha: SHA })), []);
  assert.deepEqual(switchedShas([JSON.stringify({ kind: "status", id: CH }), JSON.stringify({ kind: "switched", id: CH, sha: SHA })].join("\n")), [SHA]);
});

test("add switched: a sha on main is accepted silently; off main or unknown warns and still adds; enforce refuses", () => {
  const g = repo();
  const opts = { mainRepo: g.r, mainRef: "main" };
  const enf = { ...opts, mainCheck: "enforce" as const };
  const ok = addPlan({ kind: "switched", id: CH, sha: g.onMain }, opts);
  assert.deepEqual(ok.warnings, []);
  const off = addPlan({ kind: "switched", id: CH, sha: g.offMain }, opts);
  assert.equal(off.warnings!.length, 1);
  assert.match(off.warnings![0], new RegExp(`${g.offMain} is not on main`));
  assert.ok(off.input);
  assert.equal(addPlan({ kind: "switched", id: CH, sha: "c".repeat(40) }, opts).warnings!.length, 1);
  assert.equal(addPlan({ kind: "switched", id: CH, shas: [g.onMain, g.offMain] }, opts).warnings!.length, 1);
  assert.deepEqual(addPlan({ kind: "switched", id: CH, sha: g.onMain }, enf).warnings, []);
  assert.throws(() => addPlan({ kind: "switched", id: CH, sha: g.offMain }, enf), refusedWith(new RegExp(`${g.offMain} is not on main`)));
  assert.throws(() => addPlan({ kind: "switched", id: CH, sha: "c".repeat(40) }, enf), refusedWith(/is not on main/));
  assert.throws(() => addPlan({ kind: "switched", id: CH, shas: [g.onMain, g.offMain] }, enf), refusedWith(/is not on main/));
  // the ref comes from the config: the same off-main sha is on the feature branch
  assert.deepEqual(addPlan({ kind: "switched", id: CH, sha: g.offMain }, { mainRepo: g.r, mainRef: "feature" }).warnings, []);
});

test("add switched: commit is read; a short sha on main is accepted, a short sha off main or a non-hex one is refused", () => {
  const g = repo();
  const opts = { mainRepo: g.r, mainRef: "main" };
  assert.deepEqual(switchedShas(JSON.stringify({ kind: "switched", id: CH, commit: "abc1234" })), ["abc1234"]);
  assert.deepEqual(addPlan({ kind: "switched", id: CH, commit: g.onMain.slice(0, 8) }, opts).warnings, []);
  assert.equal(addPlan({ kind: "switched", id: CH, commit: g.offMain.slice(0, 8) }, opts).warnings!.length, 1);
  assert.throws(() => addPlan({ kind: "switched", id: CH, commit: g.offMain.slice(0, 8) }, { ...opts, mainCheck: "enforce" }), refusedWith(/is not on main/));
  assert.throws(() => addPlan({ kind: "switched", id: CH, commit: "abc12" }, opts), refusedWith(/7 to 40 lowercase hex/));
  assert.throws(() => addPlan({ kind: "switched", id: CH, commit: "ABCDEF1234" }, opts), refusedWith(/7 to 40 lowercase hex/));
  assert.throws(() => addPlan({ kind: "switched", id: CH, commit: "--all" }, opts), refusedWith(/7 to 40 lowercase hex/));
});

test("add switched: a line naming no sha, shas or commit warns with or without main_repo; refused with main_repo only under enforce", () => {
  const w = addPlan({ kind: "switched", id: CH }, {});
  assert.equal(w.warnings!.length, 1);
  assert.match(w.warnings![0], /names no sha, shas or commit/);
  const g = repo();
  const w2 = addPlan({ kind: "switched", id: CH }, { mainRepo: g.r, mainRef: "main" });
  assert.equal(w2.warnings!.length, 1);
  assert.match(w2.warnings![0], /names no sha, shas or commit/);
  assert.ok(w2.input);
  assert.throws(() => addPlan({ kind: "switched", id: CH }, { mainRepo: g.r, mainRef: "main", mainCheck: "enforce" }), refusedWith(/names no sha, shas or commit/));
});

test("add switched: without main_repo it is accepted with one warning; other kinds are never checked", () => {
  const w = addPlan({ kind: "switched", id: CH, sha: SHA }, {});
  assert.equal(w.warnings!.length, 1);
  assert.match(w.warnings![0], /^main check: no main_repo/);
  assert.deepEqual(addPlan({ kind: "record", id: CH, sha: SHA }, {}).warnings, []);
  const g = repo();
  assert.deepEqual(addPlan({ kind: "record", id: CH, sha: g.offMain }, { mainRepo: g.r }).warnings, []);
});

test("installConfig reads main_repo (absolute only) and main_ref (default main)", () => {
  const f = file("inst.json", JSON.stringify({ main_repo: "/abs/repo", main_ref: "release/1" }));
  assert.equal(installConfig(f).mainRepo, "/abs/repo");
  assert.equal(installConfig(f).mainRef, "release/1");
  assert.equal(installConfig(f).mainCheck, "warn");
  assert.equal(installConfig(file("inst3.json", JSON.stringify({ main_repo_check: "enforce" }))).mainCheck, "enforce");
  assert.equal(installConfig(file("inst4.json", JSON.stringify({ main_repo_check: "bogus" }))).mainCheck, "warn");
  const g = file("inst2.json", JSON.stringify({ main_repo: "rel/repo", main_ref: "--bad; rm" }));
  assert.equal(installConfig(g).mainRepo, null);
  assert.equal(installConfig(g).mainRef, "main");
  assert.equal(installConfig(path.join(dir, "absent.json")).mainRef, "main");
});
