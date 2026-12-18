// E1b through the CLI: ens seal-brief and the TaskStarted seal checks.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { append, ens, ensAsync, readLedger, skip, tmp, written } from "../helpers.ts";

const AGENT = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const MODEL = "claude-opus-5-5";
const CH = "CH-evolve-0001";
const CHAMP = { trait_set: "sha256:champ", block: "TRAIT champion line" };
const CHALL = { trait_set: "sha256:chall", block: "TRAIT challenger line" };
const FLOORS = "FLOORS and principles text";
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const inChallenger = (ch: string, task: string) => parseInt(sha(ch + task).slice(0, 8), 16) / 2 ** 32 < 0.5;
const TEMPLATE = "# brief\n{{TRAITS}}\nthe work\n";

type Active = { challenger?: object | null; champion?: object; ch_id?: string; model?: string };
const activeFile = (a: Active = {}) => JSON.stringify({
  version: 3, rule_version: 4,
  scopes: { "review/opus": { model: a.model ?? MODEL, ch_id: a.ch_id ?? CH, champion: a.champion ?? CHAMP, challenger: a.challenger === undefined ? CHALL : a.challenger } },
});

/** An ENS_DIR in enforce mode with a floors file, an active.json, and tasks G1.T1..T12. */
function setup(opts: { active?: string | null; mode?: string } = {}) {
  const dir = tmp("e1b"), out = tmp("e1b-out");
  assert.equal(append(dir, "GoalAdded", { goal: "G1", text: "g" }).code, 0);
  for (let i = 1; i <= 12; i++) assert.equal(append(dir, "TaskAdded", { task: `G1.T${i}`, goal: "G1" }).code, 0);
  const floors = path.join(out, "floors.md");
  fs.writeFileSync(floors, FLOORS + "\n");
  fs.writeFileSync(path.join(dir, "ens.config.json"), JSON.stringify({ prioritizer: opts.mode ?? "enforce", floors }));
  if (opts.active !== null) {
    fs.mkdirSync(path.join(dir, "evolve"));
    fs.writeFileSync(path.join(dir, "evolve", "active.json"), opts.active ?? activeFile());
  }
  return { dir, out };
}
const brief = (dir: string, name = "b.md", text = TEMPLATE) => { fs.writeFileSync(path.join(dir, name), text); return name; };
const seal = (dir: string, tr: string, b: string, extra: string[] = [], cls = "review", model = MODEL) => ens(dir, ["seal-brief", tr, "--class", cls, "--model", model, "--brief", b, ...extra]);
const seals = (dir: string) => readLedger(dir).map((l) => JSON.parse(l)).filter((o) => o.ev === "BriefSealed");
const text = (dir: string, b: string) => fs.readFileSync(path.join(dir, b), "utf8");
const start2 = (dir: string, b: string, task: string) => append(dir, "TaskStarted", { task, run: "r1", agent: AGENT, task_class: "review", brief: b, model: MODEL });
const taskWhere =(challenger: boolean, notIn: string[] = []) => {
  for (let i = 1; i <= 12; i++) if (inChallenger(CH, `G1.T${i}`) === challenger && !notIn.includes(`G1.T${i}`)) return `G1.T${i}`;
  throw new Error("no task in that arm");
};

describe("e1b seal-brief", { skip }, () => {
  it("seals: the block and then the floors replace the marker, one line, prints only sealed", () => {
    const { dir } = setup();
    const t = taskWhere(false);
    const b = brief(dir);
    const r = seal(dir, `${t}/r1`, b);
    assert.equal(r.code, 0, r.err);
    assert.equal(r.out.trim(), "sealed");
    const body = text(dir, b);
    assert.equal(body, `# brief\n${CHAMP.block}\n\n${FLOORS}\nthe work\n`);
    assert.ok(!body.includes("{{TRAITS}}"));
    const s = seals(dir);
    assert.equal(s.length, 1);
    assert.deepEqual(s[0].d, { task: t, run: "r1", model: MODEL, trait_set: CHAMP.trait_set, brief_hash: sha(body), ch_id: CH, rule_version: 4 });
    assert.equal(fs.readdirSync(dir).filter((f) => f.endsWith(".tmp")).length, 0);
  });

  it("the challenger arm gets the challenger block", () => {
    const { dir } = setup();
    const t = taskWhere(true);
    const b = brief(dir);
    assert.equal(seal(dir, `${t}/r1`, b).code, 0);
    assert.match(text(dir, b), /TRAIT challenger line/);
    assert.equal(seals(dir)[0].d.trait_set, CHALL.trait_set);
  });

  it("resealing the same task/run with the same file prints sealed and writes nothing", () => {
    const { dir } = setup();
    const b = brief(dir);
    assert.equal(seal(dir, "G1.T1/r1", b).code, 0);
    const before = readLedger(dir).length, body = text(dir, b);
    const r = seal(dir, "G1.T1/r1", b);
    assert.equal(r.code, 0, r.err);
    assert.equal(r.out.trim(), "sealed");
    assert.equal(readLedger(dir).length, before);
    assert.equal(text(dir, b), body);
  });

  it("the same task/run with a different brief is refused", () => {
    const { dir } = setup();
    assert.equal(seal(dir, "G1.T1/r1", brief(dir)).code, 0);
    const r = seal(dir, "G1.T1/r1", brief(dir, "c.md"));
    assert.equal(r.code, 2);
    assert.match(r.err, /already sealed/);
    assert.equal(seals(dir).length, 1);
  });

  it("run 2 reuses the first seal's block and ch_id while the test is open, whatever the model", () => {
    const { dir } = setup();
    const t = taskWhere(true);
    assert.equal(seal(dir, `${t}/r1`, brief(dir, "b1.md")).code, 0);
    const r = seal(dir, `${t}/r2`, brief(dir, "b2.md"), [], "review", "claude-sonnet-5-5");
    assert.equal(r.code, 0, r.err);
    assert.match(text(dir, "b2.md"), /TRAIT challenger line/);
    const s = seals(dir);
    assert.equal(s[1].d.trait_set, CHALL.trait_set);
    assert.equal(s[1].d.ch_id, CH);
  });

  it("after the test closes a later run gets the scope's current champion", () => {
    const { dir } = setup();
    const t = taskWhere(true);
    assert.equal(seal(dir, `${t}/r1`, brief(dir, "b1.md")).code, 0);
    const promoted = { trait_set: "sha256:promoted", block: "TRAIT promoted line" };
    fs.writeFileSync(path.join(dir, "evolve", "active.json"), activeFile({ challenger: null, champion: promoted, ch_id: "CH-evolve-0002" }));
    assert.equal(seal(dir, `${t}/r2`, brief(dir, "b2.md")).code, 0);
    assert.match(text(dir, "b2.md"), /TRAIT promoted line/);
    assert.equal(seals(dir)[1].d.trait_set, "sha256:promoted");
    assert.equal(seals(dir)[1].d.ch_id, "CH-evolve-0002");
  });

  it("a brief outside ENS_DIR is refused, and so is a symlink", () => {
    const { dir, out } = setup();
    const outside = path.join(out, "o.md");
    fs.writeFileSync(outside, TEMPLATE);
    const r = seal(dir, "G1.T1/r1", outside);
    assert.equal(r.code, 2);
    assert.match(r.err, /inside ENS_DIR/);
    assert.equal(fs.readFileSync(outside, "utf8"), TEMPLATE);
    fs.symlinkSync(outside, path.join(dir, "link.md"));
    const r2 = seal(dir, "G1.T1/r1", "link.md");
    assert.equal(r2.code, 2);
    assert.equal(fs.readFileSync(outside, "utf8"), TEMPLATE);
    fs.mkdirSync(path.join(dir, "real"));
    fs.writeFileSync(path.join(dir, "real", "x.md"), TEMPLATE);
    fs.symlinkSync(path.join(dir, "real"), path.join(dir, "sd"));
    assert.equal(seal(dir, "G1.T1/r1", "sd/x.md").code, 2);
    assert.equal(seals(dir).length, 0);
  });

  it("a brief without the marker is refused", () => {
    const { dir } = setup();
    const b = brief(dir, "n.md", "# no marker\n");
    const r = seal(dir, "G1.T1/r1", b);
    assert.equal(r.code, 2);
    assert.match(r.err, /TRAITS/);
    assert.equal(seals(dir).length, 0);
    assert.equal(text(dir, b), "# no marker\n");
  });

  it("a brief already carrying the block, with no seal in the ledger, is sealed on retry without rewriting", () => {
    const { dir } = setup();
    const t = taskWhere(false);
    const b = brief(dir);
    // Simulate an append that failed after the rewrite: seal in a twin ENS_DIR and copy the sealed brief over.
    const twin = setup();
    assert.equal(seal(twin.dir, `${t}/r1`, brief(twin.dir)).code, 0);
    fs.writeFileSync(path.join(dir, b), text(twin.dir, b));
    const body = text(dir, b);
    assert.equal(seals(dir).length, 0);
    const r = seal(dir, `${t}/r1`, b);
    assert.equal(r.code, 0, r.err);
    assert.equal(r.out.trim(), "sealed");
    assert.equal(text(dir, b), body);
    const s = seals(dir);
    assert.equal(s.length, 1);
    assert.equal(s[0].d.trait_set, CHAMP.trait_set);
    assert.equal(s[0].d.brief_hash, sha(body));
    assert.equal(start2(dir, b, t).code, 0);
  });

  it("a scope that is active needs enforce mode", () => {
    const { dir } = setup({ mode: "warn" });
    const r = seal(dir, "G1.T1/r1", brief(dir));
    assert.equal(r.code, 2);
    assert.match(r.err, /enforce/);
  });

  it("the scope key is class/family: opus finds review/opus, sonnet gets none and starts without a rejection", () => {
    const { dir } = setup();
    const o = seal(dir, "G1.T1/r1", brief(dir, "o.md"), [], "review", "claude-opus-5-5");
    assert.equal(o.code, 0, o.err);
    assert.ok(seals(dir)[0].d.trait_set !== "none", "opus: sealed with the scope");
    assert.equal(seals(dir)[0].d.ch_id, CH);
    const s = seal(dir, "G1.T2/r1", brief(dir, "s.md"), [], "review", "claude-sonnet-5-5");
    assert.equal(s.code, 0, s.err);
    assert.equal(seals(dir)[1].d.trait_set, "none");
    assert.equal(seals(dir)[1].d.ch_id, undefined);
    const r = append(dir, "TaskStarted", { task: "G1.T2", run: "r1", agent: AGENT, task_class: "review", brief: "s.md", model: "claude-sonnet-5-5" });
    assert.equal(r.code, 0, r.err);
    const u = seal(dir, "G1.T3/r1", brief(dir, "u.md"), [], "review", "mystery-9");
    assert.equal(u.code, 0, u.err);
    assert.equal(seals(dir)[2].d.trait_set, "none");
  });

  it("no scope for the class or model: arm none, the marker becomes the floors only", () => {
    const { dir } = setup();
    const r = seal(dir, "G1.T1/r1", brief(dir), [], "build");
    assert.equal(r.code, 0, r.err);
    assert.equal(text(dir, "b.md"), `# brief\n${FLOORS}\nthe work\n`);
    const d = seals(dir)[0].d;
    assert.equal(d.trait_set, "none");
    assert.equal(d.ch_id, undefined);
    assert.equal(seal(dir, "G1.T2/r1", brief(dir, "c.md"), [], "review", "claude-haiku-5-5").code, 0);
    assert.equal(seals(dir)[1].d.trait_set, "none");
  });

  it("an unreadable trait store seals as none and is counted", () => {
    const { dir } = setup({ active: "{not json" });
    const r = seal(dir, "G1.T1/r1", brief(dir));
    assert.equal(r.code, 0, r.err);
    assert.equal(r.out.trim(), "sealed");
    const d = seals(dir)[0].d;
    assert.equal(d.trait_set, "none");
    assert.equal(d.store_unreadable, true);
    assert.equal(text(dir, "b.md"), `# brief\n${FLOORS}\nthe work\n`);
  });

  it("a missing trait store is no scope: none, and not counted as unreadable", () => {
    const { dir } = setup({ active: null });
    assert.equal(seal(dir, "G1.T1/r1", brief(dir)).code, 0);
    const d = seals(dir)[0].d;
    assert.equal(d.trait_set, "none");
    assert.equal(d.store_unreadable, undefined);
  });

  it("--planted writes planted and forces the arm", () => {
    const { dir } = setup();
    const t = taskWhere(false);
    const r = seal(dir, `${t}/r1`, brief(dir), ["--planted", "item-3", "--arm", "challenger"]);
    assert.equal(r.code, 0, r.err);
    assert.equal(r.out.trim(), "sealed");
    const d = seals(dir)[0].d;
    assert.equal(d.planted, "item-3");
    assert.equal(d.trait_set, CHALL.trait_set);
    assert.match(text(dir, "b.md"), /TRAIT challenger line/);
    assert.equal(seal(dir, `${taskWhere(true)}/r1`, brief(dir, "c.md"), ["--planted", "item-4", "--arm", "none"]).code, 0);
    assert.equal(seals(dir)[1].d.trait_set, "none");
    assert.equal(seal(dir, "G1.T3/r1", brief(dir, "d.md"), ["--planted", "x"]).code, 2);
    assert.equal(seal(dir, "G1.T3/r1", brief(dir, "d.md"), ["--planted", "x", "--arm", "bogus"]).code, 2);
  });

  it("no ledger line carries arm or p_arm, and ens append refuses to write the seal or to carry them", () => {
    const { dir } = setup();
    assert.equal(seal(dir, `${taskWhere(false)}/r1`, brief(dir)).code, 0);
    assert.equal(seal(dir, taskWhere(true) + "/r1", brief(dir, "c.md")).code, 0);
    for (const l of readLedger(dir)) assert.ok(!/"p?_?arm"/.test(l), l);
    assert.equal(append(dir, "BriefSealed", { task: "G1.T4", run: "r1", model: MODEL, trait_set: "none", brief_hash: "0".repeat(64) }).code, 2);
    assert.equal(append(dir, "TaskStarted", { task: "G1.T4", run: "r1", agent: AGENT, arm: "challenger" }).code, 2);
    assert.equal(append(dir, "TaskStarted", { task: "G1.T4", run: "r1", agent: AGENT, trait_set: "x" }).code, 2);
  });

  it("concurrent seals of the same task give one first seal", async () => {
    const { dir } = setup();
    const t = taskWhere(true);
    const names = ["a", "b", "c", "d"].map((x) => brief(dir, `${x}.md`));
    const rs = await Promise.all(names.map((b, i) => ensAsync(dir, ["seal-brief", `${t}/r${i + 1}`, "--class", "review", "--model", MODEL, "--brief", b])));
    for (const r of rs) assert.equal(r.code, 0, r.err);
    const s = seals(dir);
    assert.equal(s.length, 4);
    assert.equal(new Set(s.map((x) => x.d.trait_set)).size, 1);
    assert.equal(s[0].d.trait_set, CHALL.trait_set);
  });
});

describe("e1b TaskStarted checks", { skip }, () => {
  const start = (dir: string, extra: object = {}, run = "r1", task = "G1.T1") => append(dir, "TaskStarted", { task, run, agent: AGENT, task_class: "review", ...extra });

  it("a sealed brief starts, and the seal's trait_set, ch_id and rule_version are copied", () => {
    const { dir } = setup();
    const b = brief(dir);
    assert.equal(seal(dir, "G1.T1/r1", b).code, 0);
    const r = start(dir, { brief: b, model: MODEL });
    assert.equal(r.code, 0, r.err);
    const d = written(r).d;
    assert.equal(d.trait_set, seals(dir)[0].d.trait_set);
    assert.equal(d.ch_id, CH);
    assert.equal(d.rule_version, 4);
    assert.equal(d.brief_hash, seals(dir)[0].d.brief_hash);
    assert.equal(d.arm, undefined);
    assert.equal(d.p_arm, undefined);
  });

  it("a brief changed after sealing is rejected", () => {
    const { dir } = setup();
    const b = brief(dir);
    assert.equal(seal(dir, "G1.T1/r1", b).code, 0);
    fs.appendFileSync(path.join(dir, b), "tampered\n");
    const r = start(dir, { brief: b, model: MODEL });
    assert.equal(r.code, 2);
    assert.match(r.err, /sha256|sealed/);
    assert.equal(readLedger(dir).filter((l) => l.includes('"TaskStarted"')).length, 0);
  });

  it("a run-1 model that differs from the sealed model is rejected; a later run may differ", () => {
    const { dir } = setup();
    assert.equal(seal(dir, "G1.T1/r1", brief(dir, "b1.md")).code, 0);
    const bad = start(dir, { brief: "b1.md", model: "claude-sonnet-5-5" });
    assert.equal(bad.code, 2);
    assert.match(bad.err, /d\.model/);
    assert.equal(start(dir, { brief: "b1.md", model: MODEL }).code, 0);
    assert.equal(append(dir, "RunEnded", { task: "G1.T1", run: "r1", status: "done" }).code, 0);
    assert.equal(seal(dir, "G1.T1/r2", brief(dir, "b2.md"), [], "review", "claude-sonnet-5-5").code, 0);
    const r2 = start(dir, { brief: "b2.md", model: "claude-sonnet-5-5" }, "r2");
    assert.equal(r2.code, 0, r2.err);
  });

  it("with a scope active, a run with no seal is rejected; with none, TaskStarted is as before", () => {
    const a = setup();
    const r = start(a.dir, { brief: brief(a.dir), model: MODEL });
    assert.equal(r.code, 2);
    assert.match(r.err, /BriefSealed/);
    const n = setup({ active: null });
    assert.equal(start(n.dir, { brief: brief(n.dir) }).code, 0);
  });

  it("a sealed run must give its brief, and a scope that is active needs enforce mode", () => {
    const { dir } = setup();
    assert.equal(seal(dir, "G1.T1/r1", brief(dir)).code, 0);
    assert.equal(start(dir, { model: MODEL }).code, 2);
    fs.writeFileSync(path.join(dir, "ens.config.json"), JSON.stringify({ prioritizer: "warn" }));
    const r = start(dir, { brief: "b.md", model: MODEL });
    assert.equal(r.code, 2);
    assert.match(r.err, /enforce/);
  });
});
