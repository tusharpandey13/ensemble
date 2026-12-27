// G12v: the lineage verbs, through the CLI only.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { ens, readLedger, skip, tmp } from "../helpers.ts";

const AGENT = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const L = "G12.D/r3";

function ledger(opts: { brief?: string; config?: object } = {}) {
  const d = tmp("g12v");
  ens(d, ["init"]);
  const ok = (r: { code: number | null; err: string }) => { assert.equal(r.code, 0, r.err); };
  fs.writeFileSync(path.join(d, "brief.md"), opts.brief ?? "BRIEF TEXT\n");
  if (opts.config) fs.writeFileSync(path.join(d, "ens.config.json"), JSON.stringify(opts.config));
  ok(ens(d, ["append", "TaskAdded", '{"task":"G12.D","goal":"G12"}']));
  ok(ens(d, ["append", "TaskStarted", JSON.stringify({ task: "G12.D", run: "r3", agent: AGENT, brief: "brief.md" })]));
  return d;
}
const row = (kind: string, n: number, extra: object = {}) => ({ v: 3, event_id: `${L}#${n}:${kind === "instance_end" ? "end" : "start"}`, kind, lineage_id: L, instance_id: `${L}#${n}`, ...extra });
const logOf = (d: string, rows: unknown[]) => {
  const p = path.join(d, "lineage.jsonl");
  fs.writeFileSync(p, rows.map((r) => (typeof r === "string" ? r : JSON.stringify(r))).join("\n") + "\n");
  fs.writeFileSync(path.join(d, "ens.config.json"), JSON.stringify({ lineage_log: p }));
  return p;
};
const rl = (d: string): any[] => readLedger(d).map((l) => JSON.parse(l));
const json = (r: { out: string }) => JSON.parse(r.out.trim().split("\n").pop()!);

describe("g12v verbs append their events", { skip }, () => {
  it("each verb writes its event; a lead may write them too", () => {
    const d = ledger();
    assert.equal(ens(d, ["lineage", "set", L, "--tokens", "300000", "--wall-minutes", "120", "--turns", "60", "--defer-minutes", "15", "--action", "respawn"]).code, 0);
    assert.equal(ens(d, ["respawn", L, "--why", "context is full"]).code, 0);
    assert.equal(ens(d, ["pause-clear", L, "--why", "release in flight"]).code, 0);
    assert.equal(ens(d, ["resume-clear", L, "--unpark"], { }).code, 0);
    assert.equal(ens(d, ["kill", L, "--why", "task cancelled", "--by", "lead"]).code, 0);
    const evs = rl(d).slice(-5).map((l: any) => [l.ev, l.by]);
    assert.deepEqual(evs, [["LineageSet", "backend"], ["RespawnRequested", "backend"], ["ClearPaused", "backend"], ["ClearResumed", "backend"], ["LineageKilled", "lead"]]);
    const set: any = rl(d).at(-5);
    assert.deepEqual(set.d, { lineage: L, tokens: 300000, wall_minutes: 120, turns: 60, defer_minutes: 15, action: "respawn" });
  });

  it("refuses a lineage with no TaskStarted, a bad id, an empty set, a bad action", () => {
    const d = ledger();
    assert.equal(ens(d, ["respawn", "G12.D/r9", "--why", "x"]).code, 2);
    assert.equal(ens(d, ["respawn", "nonsense", "--why", "x"]).code, 2);
    assert.equal(ens(d, ["lineage", "set", L]).code, 2);
    assert.equal(ens(d, ["lineage", "set", L, "--action", "boom"]).code, 2);
    assert.equal(ens(d, ["respawn", L]).code, 2); // --why is required
    assert.equal(ens(d, ["lineage", "show", "G12.D/r9", "--json"]).code, 2);
  });

  it("lineage events are the same through 'ens append'", () => {
    const d = ledger();
    assert.equal(ens(d, ["append", "ClearPaused", JSON.stringify({ lineage: L })]).code, 0);
    assert.equal(ens(d, ["append", "ClearPaused", JSON.stringify({ lineage: "G12.D/r8" })]).code, 2);
    assert.equal(ens(d, ["append", "InstanceStarted", JSON.stringify(row("instance_start", 0))]).code, 2); // only ingest writes them
  });

  it("--traits: the sealed trait set or none; anything else is exit 2 and nothing is written", () => {
    const d = ledger();
    const before = readLedger(d).length;
    const r = ens(d, ["respawn", L, "--traits", "other@2", "--why", "try"]);
    assert.equal(r.code, 2);
    assert.match(r.err, /trait change on respawn not supported yet/);
    assert.equal(readLedger(d).length, before);
    assert.equal(ens(d, ["respawn", L, "--traits", "none", "--why", "same"]).code, 0);
  });

  it("--traits equal to the sealed trait_set is accepted", () => {
    const d = tmp("g12v");
    ens(d, ["init"]);
    fs.mkdirSync(path.join(d, "evolve"));
    fs.writeFileSync(path.join(d, "evolve", "active.json"), JSON.stringify({ version: 3, rule_version: 1, scopes: { "build/opus": { model: "claude-opus-5-5", ch_id: "c1", champion: { trait_set: "T1@1", block: "be brief" }, challenger: null } } }));
    fs.writeFileSync(path.join(d, "ens.config.json"), JSON.stringify({ prioritizer: "enforce" }));
    fs.writeFileSync(path.join(d, "brief.md"), "{{TRAITS}}\nbody\n");
    assert.equal(ens(d, ["append", "TaskAdded", '{"task":"G12.D","goal":"G12"}']).code, 0);
    const s = ens(d, ["seal-brief", L, "--class", "build", "--model", "claude-opus-5-5", "--brief", "brief.md"]);
    assert.equal(s.code, 0, s.err);
    const t = ens(d, ["append", "TaskStarted", JSON.stringify({ task: "G12.D", run: "r3", agent: AGENT, brief: "brief.md", task_class: "build", model: "claude-opus-5-5" })]);
    assert.equal(t.code, 0, t.err);
    assert.equal(ens(d, ["respawn", L, "--traits", "T1@1", "--why", "same set"]).code, 0);
    assert.equal(ens(d, ["respawn", L, "--traits", "T2@1", "--why", "new set"]).code, 2);
  });
});

describe("g12v lineage show and requests", { skip }, () => {
  it("show merges each LineageSet over the last and keeps absent keys absent", () => {
    const d = ledger();
    assert.deepEqual(json(ens(d, ["lineage", "show", L, "--json"])), { lineage: L, config: {}, paused: false, parked: false, killed: false, instances: { last: null, open: [] } });
    ens(d, ["lineage", "set", L, "--tokens", "100", "--turns", "5"]);
    ens(d, ["lineage", "set", L, "--tokens", "200", "--action", "compact", "--defer-minutes", "0"]);
    assert.deepEqual(json(ens(d, ["lineage", "show", L, "--json"])).config, { tokens: 200, turns: 5, action: "compact", defer_minutes: 0 });
  });

  it("paused, parked (lifted only by --unpark) and killed", () => {
    const d = ledger();
    logOf(d, [row("instance_start", 0), row("lineage_parked", 0, { event_id: `${L}:parked:1`, kind: "lineage_parked" })]);
    assert.equal(ens(d, ["ingest-lineage"]).code, 0);
    ens(d, ["pause-clear", L]);
    let s = json(ens(d, ["lineage", "show", L, "--json"]));
    assert.equal(s.paused, true);
    assert.equal(s.parked, true);
    ens(d, ["resume-clear", L]);
    s = json(ens(d, ["lineage", "show", L, "--json"]));
    assert.equal(s.paused, false);
    assert.equal(s.parked, true); // a plain resume does not unpark
    ens(d, ["resume-clear", L, "--unpark"]);
    assert.equal(json(ens(d, ["lineage", "show", L, "--json"])).parked, false);
    ens(d, ["kill", L, "--why", "done"]);
    assert.equal(json(ens(d, ["lineage", "show", L, "--json"])).killed, true);
  });

  it("instances: last and the open ones", () => {
    const d = ledger();
    logOf(d, [row("instance_start", 0), row("instance_end", 0, { reason: "tokens" }), row("instance_start", 1)]);
    ens(d, ["ingest-lineage"]);
    assert.deepEqual(json(ens(d, ["lineage", "show", L, "--json"])).instances, { last: `${L}#1`, open: [`${L}#1`] });
  });

  it("a respawn request is open until an InstanceEnded respawn on a later line; a kill until killed", () => {
    const d = ledger();
    ens(d, ["respawn", L, "--why", "full"]); // line 3
    ens(d, ["kill", L, "--why", "stop"]); // line 4
    let r = json(ens(d, ["lineage", "requests", "--json"]));
    assert.deepEqual(r.map((x: any) => [x.line, x.kind, x.lineage, x.why]), [[3, "respawn", L, "full"], [4, "kill", L, "stop"]]);
    logOf(d, [row("instance_end", 0, { reason: "tokens" })]);
    ens(d, ["ingest-lineage"]);
    assert.equal(json(ens(d, ["lineage", "requests", "--json"])).length, 2); // a different reason closes nothing
    fs.appendFileSync(path.join(d, "lineage.jsonl"), JSON.stringify(row("instance_end", 1, { reason: "respawn" })) + "\n");
    ens(d, ["ingest-lineage"]);
    r = json(ens(d, ["lineage", "requests", "--json"]));
    assert.deepEqual(r.map((x: any) => x.kind), ["kill"]);
    fs.appendFileSync(path.join(d, "lineage.jsonl"), JSON.stringify(row("instance_end", 2, { reason: "killed" })) + "\n");
    ens(d, ["ingest-lineage"]);
    assert.deepEqual(json(ens(d, ["lineage", "requests", "--json"])), []);
    ens(d, ["respawn", L, "--why", "again"]); // a request after the end is open again
    assert.equal(json(ens(d, ["lineage", "requests", "--json"])).length, 1);
  });

  it("--since keeps only requests on a later line; traits are carried", () => {
    const d = ledger();
    ens(d, ["respawn", L, "--traits", "none", "--why", "a"]);
    ens(d, ["kill", L, "--why", "b"]);
    const all = json(ens(d, ["lineage", "requests", "--json"]));
    assert.equal(all[0].traits, "none");
    assert.equal(all[1].traits, undefined);
    const since = json(ens(d, ["lineage", "requests", "--since", String(all[0].line), "--json"]));
    assert.deepEqual(since.map((x: any) => x.kind), ["kill"]);
    assert.deepEqual(json(ens(d, ["lineage", "requests", "--since", String(all[1].line), "--json"])), []);
  });

  it("requests on a 10k-line ledger stays cheap", { skip: process.env.ENS_PERF_TESTS === "1" ? false : "set ENS_PERF_TESTS=1 to run timing budget tests" }, () => {
    const d = ledger();
    const lines: string[] = [];
    for (let i = 0; i < 10000; i++) lines.push(JSON.stringify({ ts: "2026-12-19T09:00:00+05:30", by: "backend", ev: "Note", d: { kind: "k", text: `filler ${i}` }, v: 1 }));
    fs.appendFileSync(path.join(d, "ledger.jsonl"), lines.join("\n") + "\n");
    ens(d, ["respawn", L, "--why", "x"]);
    const r = ens(d, ["lineage", "requests", "--json"]);
    assert.equal(r.code, 0, r.err);
    assert.equal(json(r).length, 1);
    const runs = [1, 2, 3].map(() => ens(d, ["lineage", "requests", "--json"]).ms);
    console.log(`# lineage requests on ${readLedger(d).length} lines: ${runs.join(", ")} ms (process start included)`);
    assert.ok(Math.min(...runs) < 2000, `too slow: ${runs}`);
  });
});

describe("g12v seed", { skip }, () => {
  const sd = (d: string, n: number) => ens(d, ["seed", L, "--instance", String(n)]);

  it("orders role, rules, brief, then the ledger lines, the result and the handoff", () => {
    const rd = tmp("g12v-res");
    fs.writeFileSync(path.join(rd, "G12.D-r3.json"), '{"status":"done","summary":"RESULT BODY"}');
    const d = ledger({ config: { seed_rules_ref: "Ground rules: /x/RULES.md", results_dir: rd } });
    logOf(d, [row("instance_start", 0), row("instance_end", 0, { reason: "tokens", handoff: "self", handoff_ref: "abc123" }), row("instance_start", 1)]);
    fs.writeFileSync(path.join(d, "ens.config.json"), JSON.stringify({ seed_rules_ref: "Ground rules: /x/RULES.md", results_dir: rd, lineage_log: path.join(d, "lineage.jsonl") }));
    ens(d, ["ingest-lineage"]);
    const r = sd(d, 1);
    assert.equal(r.code, 0, r.err);
    const t = r.out;
    const at = (s: string) => { const i = t.indexOf(s); assert.ok(i >= 0, `missing ${s}`); return i; };
    assert.ok(t.startsWith("Use the ens-worker skill.\nGround rules: /x/RULES.md\n\nBRIEF TEXT\n"));
    assert.ok(at("BRIEF TEXT") < at("Instance G12.D/r3#1"));
    assert.ok(at("Instance G12.D/r3#1") < at('"ev":"TaskStarted"'));
    assert.ok(at('"ev":"TaskStarted"') < at("RESULT BODY"));
    assert.ok(at("RESULT BODY") < at("abc123"));
    assert.match(t, /reason tokens, handoff self, ref abc123/);
  });

  it("the role line names the skill of the run", () => {
    const d = tmp("g12v");
    ens(d, ["init"]);
    fs.mkdirSync(path.join(d, "skills", "ens-lead"), { recursive: true });
    fs.writeFileSync(path.join(d, "skills", "ens-lead", "SKILL.md"), "s");
    fs.writeFileSync(path.join(d, "brief.md"), "B\n");
    ens(d, ["append", "TaskAdded", '{"task":"G12.D","goal":"G12"}']);
    ens(d, ["append", "TaskStarted", JSON.stringify({ task: "G12.D", run: "r3", agent: AGENT, brief: "brief.md", skill: "skills/ens-lead/SKILL.md" })]);
    assert.ok(sd(d, 0).out.startsWith("Use the ens-lead skill.\n"));
  });

  it("the stable bytes are identical across instances", () => {
    const d = ledger();
    const a = sd(d, 1).out, b = sd(d, 2).out;
    const stable = "Use the ens-worker skill.\n\nBRIEF TEXT\n";
    assert.ok(a.startsWith(stable) && b.startsWith(stable));
    const cut = (s: string) => s.slice(0, s.indexOf("\n---\n"));
    assert.equal(cut(a), cut(b));
    assert.notEqual(a, b);
  });

  it("only the newest 40 ledger lines of the task are used", () => {
    const d = ledger();
    for (let i = 0; i < 60; i++) ens(d, ["append", "Note", JSON.stringify({ kind: "k", task: "G12.D", n: i })]);
    ens(d, ["append", "Note", JSON.stringify({ kind: "k", task: "G99.X", n: "other" })]);
    const t = sd(d, 1).out;
    const noteLines = t.split("\n").filter((l) => l.includes('"ev":"Note"'));
    assert.equal(noteLines.length, 40);
    assert.ok(noteLines[0].includes('"n":20') && noteLines[39].includes('"n":59'));
    assert.ok(!t.includes("G99.X"));
  });

  it("over the cap the volatile part is cut first: oldest ledger lines, then the result", () => {
    const rd = tmp("g12v-res");
    const big = "R".repeat(60 * 1024);
    fs.writeFileSync(path.join(rd, "G12.D-r3.json"), big);
    const d = ledger({ brief: "BRIEF\n".repeat(10), config: { results_dir: rd } });
    for (let i = 0; i < 40; i++) ens(d, ["append", "Note", JSON.stringify({ kind: "k", task: "G12.D", n: i, pad: "p".repeat(2000) })]);
    const t = sd(d, 1).out;
    assert.ok(Buffer.byteLength(t) <= 96 * 1024, String(Buffer.byteLength(t)));
    assert.ok(t.startsWith("Use the ens-worker skill.\n\nBRIEF\n"));
    assert.ok(t.includes("RRRR")); // the result stays while it fits
    const kept = t.split("\n").filter((l) => l.includes('"ev":"Note"'));
    assert.ok(kept.length < 40 && kept.length > 0);
    assert.ok(kept[kept.length - 1].includes('"n":39')); // the newest lines survive
    fs.writeFileSync(path.join(rd, "G12.D-r3.json"), "R".repeat(100 * 1024));
    const t2 = sd(d, 1).out;
    assert.ok(Buffer.byteLength(t2) <= 96 * 1024);
    assert.ok(!t2.includes("RRRR")); // too big to ever fit: dropped
  });

  it("a brief that no longer matches its hash is exit 3", () => {
    const d = ledger();
    fs.writeFileSync(path.join(d, "brief.md"), "CHANGED\n");
    const r = sd(d, 1);
    assert.equal(r.code, 3);
    assert.match(r.err, /sha256 does not match/);
    assert.equal(r.out, "");
  });

  it("a stable part over the cap is exit 3", () => {
    const d = ledger({ brief: "x".repeat(97 * 1024) });
    const r = sd(d, 1);
    assert.equal(r.code, 3);
    assert.match(r.err, /over the 98304-byte cap/);
  });

  it("needs --instance and a started lineage", () => {
    const d = ledger();
    assert.equal(ens(d, ["seed", L]).code, 2);
    assert.equal(ens(d, ["seed", "G12.D/r9", "--instance", "0"]).code, 2);
  });
});

describe("g12v ingest-lineage", { skip }, () => {
  it("writes each row once, keeps its fields, and a re-read from 0 adds nothing", () => {
    const d = ledger();
    logOf(d, [row("instance_start", 0, { seed_sha256: "ab" }), row("instance_end", 0, { reason: "tokens", turns: 41, tokens: { input: 1, output: 2 }, ts: "2026-12-19T01:00:00+05:30" })]);
    const r = ens(d, ["ingest-lineage"]);
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(json(r), { ingested: 2, skipped: 0, bad: 0 });
    const ev = rl(d).slice(-2);
    assert.deepEqual(ev.map((x) => x.ev), ["InstanceStarted", "InstanceEnded"]);
    assert.equal(ev[0].d.seed_sha256, "ab");
    assert.equal(ev[1].d.turns, 41);
    assert.equal(ev[1].d.row_ts, "2026-12-19T01:00:00+05:30");
    assert.equal(ev[1].d.ts, undefined);
    assert.deepEqual(json(ens(d, ["ingest-lineage"])), { ingested: 0, skipped: 0, bad: 0 });
    fs.unlinkSync(path.join(d, ".lineage-cursor"));
    assert.deepEqual(json(ens(d, ["ingest-lineage"])), { ingested: 0, skipped: 2, bad: 0 }); // re-read from 0: known ids
    assert.equal(readLedger(d).length, 4);
  });

  it("the cursor is only an optimisation: with it, old rows are not re-read; appended rows are taken", () => {
    const d = ledger();
    const p = logOf(d, [row("instance_start", 0)]);
    ens(d, ["ingest-lineage"]);
    assert.ok(fs.existsSync(path.join(d, ".lineage-cursor")));
    fs.appendFileSync(p, JSON.stringify(row("instance_end", 0, { reason: "tokens" })) + "\n");
    assert.deepEqual(json(ens(d, ["ingest-lineage"])), { ingested: 1, skipped: 0, bad: 0 });
    // a damaged cursor, and a log replaced by another file, both read from 0
    fs.writeFileSync(path.join(d, ".lineage-cursor"), "garbage");
    assert.deepEqual(json(ens(d, ["ingest-lineage"])), { ingested: 0, skipped: 2, bad: 0 });
    fs.writeFileSync(p + ".new", [row("instance_start", 0), row("instance_end", 0), row("instance_start", 1)].map((x) => JSON.stringify(x)).join("\n") + "\n");
    fs.renameSync(p + ".new", p);
    assert.deepEqual(json(ens(d, ["ingest-lineage"])), { ingested: 1, skipped: 2, bad: 0 });
  });

  it("a half-written last line is left for the next run", () => {
    const d = ledger();
    const p = logOf(d, [row("instance_start", 0)]);
    fs.appendFileSync(p, JSON.stringify(row("instance_end", 0)).slice(0, 30));
    assert.deepEqual(json(ens(d, ["ingest-lineage"])), { ingested: 1, skipped: 0, bad: 0 });
    fs.writeFileSync(p, [row("instance_start", 0), row("instance_end", 0)].map((x) => JSON.stringify(x)).join("\n") + "\n");
    assert.deepEqual(json(ens(d, ["ingest-lineage"])), { ingested: 1, skipped: 0, bad: 0 });
  });

  it("malformed rows are skipped and counted on stderr, never fatal", () => {
    const d = ledger();
    logOf(d, [
      "not json", "[1,2]", JSON.stringify({ kind: "mystery", event_id: "x" }),
      row("instance_start", 0, { event_id: "bad id with spaces" }),
      { ...row("instance_start", 1), lineage_id: "nope" },
      { ...row("instance_start", 2), instance_id: "G12.D/r4#2" },
      { kind: "instance_start", lineage_id: L, instance_id: `${L}#3` },
      row("instance_start", 4),
    ]);
    const r = ens(d, ["ingest-lineage"]);
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(json(r), { ingested: 1, skipped: 0, bad: 7 });
    assert.match(r.err, /7 malformed rows skipped/);
  });

  it("refuses a symlink, a directory and a missing file; needs the config", () => {
    const d = ledger();
    assert.equal(ens(d, ["ingest-lineage"]).code, 2); // no lineage_log
    const real = path.join(d, "real.jsonl");
    fs.writeFileSync(real, JSON.stringify(row("instance_start", 0)) + "\n");
    const link = path.join(d, "link.jsonl");
    fs.symlinkSync(real, link);
    fs.writeFileSync(path.join(d, "ens.config.json"), JSON.stringify({ lineage_log: link }));
    let r = ens(d, ["ingest-lineage"]);
    assert.equal(r.code, 3);
    assert.match(r.err, /symlink/);
    fs.writeFileSync(path.join(d, "ens.config.json"), JSON.stringify({ lineage_log: d }));
    r = ens(d, ["ingest-lineage"]);
    assert.equal(r.code, 3);
    assert.match(r.err, /not a regular file/);
    fs.writeFileSync(path.join(d, "ens.config.json"), JSON.stringify({ lineage_log: path.join(d, "absent.jsonl") }));
    assert.equal(ens(d, ["ingest-lineage"]).code, 3);
    fs.writeFileSync(path.join(d, "ens.config.json"), JSON.stringify({ lineage_log: "relative.jsonl" }));
    assert.equal(ens(d, ["ingest-lineage"]).code, 3);
    assert.equal(readLedger(d).length, 2); // nothing written
  });

  it("a row too big for one line is cut to its core and marked truncated", () => {
    const d = ledger();
    logOf(d, [row("instance_end", 0, { reason: "tokens", pending_permissions: Array.from({ length: 400 }, (_, i) => ({ tool: "Bash", action: "cancelled", note: "x".repeat(60), i })) })]);
    assert.deepEqual(json(ens(d, ["ingest-lineage"])), { ingested: 1, skipped: 0, bad: 0 });
    const last: any = rl(d).at(-1);
    assert.equal(last.d.truncated, true);
    assert.equal(last.d.reason, "tokens");
    assert.equal(last.d.pending_permissions, undefined);
  });

  it("ens init lists the cursor in .gitignore", () => {
    const d = tmp("g12v-git");
    fs.mkdirSync(path.join(d, ".git"));
    ens(d, ["init"]);
    const lines = fs.readFileSync(path.join(d, ".gitignore"), "utf8").split("\n");
    assert.ok(lines.includes(".lineage-cursor"));
  });
});

describe("g12v check duplicate-lineage", { skip }, () => {
  it("an instance that starts while the one before it has no end is an error", () => {
    const d = ledger();
    logOf(d, [row("instance_start", 0), row("instance_end", 0, { reason: "tokens" }), row("instance_start", 1)]);
    ens(d, ["ingest-lineage"]);
    assert.ok(!ens(d, ["check"]).out.includes("duplicate-lineage"));
    fs.appendFileSync(path.join(d, "lineage.jsonl"), JSON.stringify(row("instance_start", 2)) + "\n");
    ens(d, ["ingest-lineage"]);
    const r = ens(d, ["check"]);
    assert.equal(r.code, 1);
    assert.match(r.out, /error duplicate-lineage G12\.D\/r3#2 /);
    fs.appendFileSync(path.join(d, "lineage.jsonl"), JSON.stringify(row("instance_end", 1, { reason: "respawn" })) + "\n");
    ens(d, ["ingest-lineage"]);
    // #1 is ended now, so #2 no longer overlaps it
    assert.ok(!ens(d, ["check"]).out.includes("duplicate-lineage"));
  });
});
