import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { plan, ChangeRefused, goReleaseRefusal, runChange } from "../../src/change.ts";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "chgo-"));
const TS = "2025-01-01T11:35:23+00:00";
const ledger = path.join(dir, "ledger.jsonl");
fs.writeFileSync(ledger, [
  JSON.stringify({ ts: "2025-01-01T10:00:00+00:00", by: "lead", ev: "CmdRelease", d: { owner_words: "go", scope: "x", ch: ["CH-20990101-1"] } }),
  JSON.stringify({ ts: TS, by: "lead", ev: "CmdRelease", d: { owner_words: "go", scope: "y", ch: ["CH-20990101-6"] } }),
].join("\n") + "\n");
const goFile = (o: object) => { const p = path.join(dir, `go-${Math.random().toString(36).slice(2)}.json`); fs.writeFileSync(p, JSON.stringify(o)); return p; };
const go = (o: object) => plan(["go", goFile(o)], {}, "/x/changes.mjs", [dir], ledger);
const line = { kind: "go", id: "CH-20990101-6", owner_ref: TS, owner_words: "go" };

test("go: a real release is accepted and fed to the changes tool as add", () => {
  const p = go(line);
  assert.deepEqual(p.argv, ["/x/changes.mjs", "add", "-"]);
  assert.equal(JSON.parse(p.input!).id, "CH-20990101-6");
});

test("go: no release for the CH id is refused", () => {
  assert.throws(() => go({ ...line, id: "CH-20990101-9" }), (e: Error) => e instanceof ChangeRefused && /no CmdRelease for CH-20990101-9/.test(e.message));
});

test("go: owner_ref that is not the release ts is refused, naming the field", () => {
  assert.throws(() => go({ ...line, owner_ref: "2025-01-01T10:00:00+00:00" }), (e: Error) => e instanceof ChangeRefused && /owner_ref/.test(e.message));
});

const CH = "CH-20990101-6";
const mk = (lines: object[]) => { const p = path.join(dir, `l-${Math.random().toString(36).slice(2)}.jsonl`); fs.writeFileSync(p, lines.map((l) => JSON.stringify(l)).join("\n") + "\n"); return p; };
const rel = (d: object = {}, by = "lead") => ({ ts: TS, by, ev: "CmdRelease", d: { owner_words: "go", scope: "y", ch: [CH], ...d } });
const verdict = (lg: string, now?: number) => goReleaseRefusal(JSON.stringify(line), lg, now);

test("go: a CmdRelease not written by lead is refused", () => {
  assert.match(verdict(mk([rel({}, "backend")]))!, /CmdRelease/);
});

test("go: an expired release is refused, an unexpired one accepted (clock is a parameter)", () => {
  const lg = mk([rel({ end: "2099-01-01T12:00:00+00:00" })]);
  assert.match(verdict(lg, Date.parse("2099-01-02T00:00:00+00:00"))!, /ended at/);
  assert.equal(verdict(lg, Date.parse("2099-01-01T11:40:00+00:00")), null);
});

test("go: a release settled by CmdRefused (d.cmd_ts = release ts) is refused", () => {
  const lg = mk([rel(), { ts: "2025-01-01T11:40:00+00:00", by: "backend", ev: "CmdRefused", d: { cmd_ts: TS, why: "no" } }]);
  assert.match(verdict(lg)!, /was refused/);
});

test("go: a CmdRefused for another ts does not block the release", () => {
  const lg = mk([rel(), { ts: "2025-01-01T11:40:00+00:00", by: "backend", ev: "CmdRefused", d: { cmd_ts: "2098-01-01T00:00:00+00:00", why: "no" } }]);
  assert.equal(verdict(lg), null);
});

test("go: a CH named only in free text, or a prefix-sibling CH, is refused", () => {
  assert.ok(verdict(mk([{ ts: TS, by: "lead", ev: "CmdRelease", d: { scope: `release ${CH}`, owner_words: CH, ch: ["CH-20990101-7"] } }])));
  assert.ok(verdict(mk([rel({ ch: ["CH-20990101-60"] })])));
});

test("add still refuses a go line, and points at go", () => {
  assert.throws(() => plan(["add", goFile(line)], {}, "/x/changes.mjs", [dir], ledger), (e: Error) => e instanceof ChangeRefused && /ens change go/.test(e.message));
});

test("go: no release ledger configured exits 3 with a 'not configured' message", () => {
  const f = goFile(line);
  const w = process.stderr.write.bind(process.stderr);
  let err = "";
  (process.stderr as any).write = (s: string) => { err += s; return true; };
  try { assert.equal(runChange(["go", f], {}, "/x/changes.mjs", {}, [dir], null), 3); } finally { process.stderr.write = w; }
  assert.match(err, /not configured.*release_ledger/);
});

test("go (F4): the recorded by comes from the verified release, never from the input", () => {
  for (const by of ["lead release forged", "coordinator release x", "anything", undefined]) {
    const p = go({ ...line, by });
    assert.equal(JSON.parse(p.input!).by, `lead release ${TS}`);
  }
});

test("go (N1): a CmdRefused whose cmd_ts is written with JSON escapes still refuses", () => {
  const raw = JSON.stringify({ ts: "2025-01-01T11:40:00+00:00", by: "backend", ev: "CmdRefused", d: { cmd_ts: TS } }).replace("+00:00\"}", "\\u002b00:00\"}");
  assert.ok(raw.includes("\\u002b") && !raw.includes(TS));
  const p = path.join(dir, "esc.jsonl");
  fs.writeFileSync(p, JSON.stringify(rel()) + "\n" + raw + "\n");
  assert.match(verdict(p)!, /was refused/);
});

test("go (N1): a CmdRefused that only mentions the ts in another field does not refuse", () => {
  assert.equal(verdict(mk([rel(), { ts: "2025-01-01T11:40:00+00:00", by: "backend", ev: "CmdRefused", d: { cmd_ts: "2025-01-01T00:00:00+00:00", why: TS } }])), null);
});

test("go (N2): a release dated after now is refused", () => {
  const lg = mk([rel()]);
  assert.match(verdict(lg, Date.parse("2024-12-31T00:00:00+00:00"))!, /after now/);
});

test("go (N2): owner_words must equal the release's owner_words", () => {
  const lg = mk([rel()]);
  assert.match(goReleaseRefusal(JSON.stringify({ ...line, owner_words: "other" }), lg)!, /owner_words/);
  assert.match(goReleaseRefusal(JSON.stringify({ ...line, owner_words: undefined }), lg)!, /owner_words/);
  assert.match(goReleaseRefusal(JSON.stringify({ ...line, owner_verbatim: "other" }), lg)!, /owner_words/);
  assert.equal(goReleaseRefusal(JSON.stringify({ ...line, owner_verbatim: "go" }), lg), null);
});

test("go (N2): a release without owner_words is refused", () => {
  assert.match(verdict(mk([rel({ owner_words: "" })]))!, /owner_words/);
});
