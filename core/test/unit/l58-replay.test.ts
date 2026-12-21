// l58-replay: synthetic shadow log + inbox tree + fake transcripts, run through the real tool.
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { agentMessages, bypassReason, fyiAsk } from "../../tools/l58-replay.ts";

const TOOL = fileURLToPath(new URL("../../tools/l58-replay.ts", import.meta.url));
const HERE = path.dirname(fileURLToPath(import.meta.url));
const T = (h: number, m: number, s = 0) => `2026-12-21T${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.000Z`;
const SINCE = T(10, 0), UNTIL = T(11, 0);

let root = "";
const mkdir = (...p: string[]) => fs.mkdirSync(path.join(root, ...p), { recursive: true });
const write = (rel: string, body: string) => { mkdir(path.dirname(rel)); fs.writeFileSync(path.join(root, rel), body); };

// ---- transcript builders
const tag = (sender: string, body: string) => `<paseo-message kind="agent-message" message-id="m-${sender}" source-agent-id="${sender}" source-agent-title="t" length="${body.length}"/>\n${body}`;
const user = (ts: string, content: unknown) => JSON.stringify({ type: "user", timestamp: ts, message: { role: "user", content } });
const asst = (ts: string, id: string, cacheRead: number, model = "claude-opus-5-5") => JSON.stringify({ type: "assistant", timestamp: ts, message: { id, model, usage: { cache_read_input_tokens: cacheRead, output_tokens: 10 }, content: [{ type: "text", text: "ok" }] } });
const wake = (ts: string, content: unknown, id: string, cacheRead: number, model?: string) => [user(ts, content), asst(ts, id, cacheRead, model)];

// ---- log builders
const rec = (o: object) => JSON.stringify({ ev: "shadow", ...o });
const item = (agent: string, name: string, o: { from: string; text: string; class?: string }) => write(`inbox/${agent}/${name}`, JSON.stringify({ class: "batch", ...o }));

before(() => {
  root = fs.mkdtempSync(path.join(HERE, ".l58-"));
  // B1: seven in-window wakes plus one before the window
  write("tr/B1.jsonl", [
    ...wake(T(9, 0), tag("S0", "[agent] old report"), "a0", 100000),
    ...wake(T(10, 0), tag("S1", "[agent] report one"), "a1", 300000),
    ...wake(T(10, 0, 40), tag("S2", "[agent] report two"), "a2", 200000),
    ...wake(T(10, 10, 5), tag("S5", "[agent] FYI done"), "a6", 250000),
    ...wake(T(10, 20, 5), tag("S6", "[agent] FYI shipped"), "a7", 240000),
    ...wake(T(10, 30), tag("S3", "[agent] URGENT disk full"), "a3", 310000),
    ...wake(T(10, 40), "owner says hello", "a4", 320000),
    user(T(10, 40, 30), [{ type: "tool_result", tool_use_id: "x", content: "r" }]), // a tool result is not a wake
    asst(T(10, 40, 31), "a4b", 321000),
    ...wake(T(10, 50), tag("S4", "[agent] a direct report"), "a5", 330000),
  ].join("\n") + "\n");
  // B2 sits under a session name, mapped by agents.json
  write("tr/sess-b2.jsonl", [...wake(T(10, 5), "owner ping", "b1", 100000, "claude-sonnet-5-5"), ...wake(T(10, 6), "owner ping 2", "b2", 100000)].join("\n") + "\n");
  write("tr/agents.json", JSON.stringify({ "sess-b2": "B2" }));

  // items
  item("B1", "i1.json", { from: "S1", text: "[agent] report one" });
  item("B1", "i2.json", { from: "S2", text: "[agent] report two" });
  item("B1", "i3.json", { from: "S5", text: "[agent] FYI done. Need your go on X?", class: "fyi" });
  item("B1", "i4.json", { from: "S6", text: "[agent] FYI shipped", class: "fyi" });
  item("B1", "i5.json", { from: "owner", text: "hi" }); // bypass by sender
  item("B1", "i6.json", { from: "S7", text: "[agent] URGENT x" }); // bypass by prefix
  item("B1", "i8.json", { from: "S8", text: "[agent] note", class: "permission" }); // bypass by class
  const L = [
    // batch of i1, i2 delivered together at 10:02:00; i5 and i6 held with their own times
    rec({ at: T(10, 0, 1), key: "B1/i1.json", agent: "B1", from: "S1", item_kind: "batch", decision: "hold", would_deliver_at: T(10, 2), since: T(10, 0) }),
    rec({ at: T(10, 0, 41), key: "B1/i2.json", agent: "B1", from: "S2", item_kind: "batch", decision: "hold", would_deliver_at: T(10, 2), since: T(10, 0, 40) }),
    rec({ at: T(10, 2), key: "B1/i1.json", agent: "B1", from: "S1", item_kind: "batch", decision: "deliver", would_deliver_at: T(10, 2), since: T(10, 0) }),
    rec({ at: T(10, 2), key: "B1/i2.json", agent: "B1", from: "S2", item_kind: "batch", decision: "deliver", would_deliver_at: T(10, 2), since: T(10, 0, 40) }),
    // i3: steered into a turn, the turn was returned (failed), re-pended, then flushed alone (a key counts once, as the flush)
    rec({ at: T(10, 10, 1), key: "B1/i3.json", agent: "B1", from: "S5", item_kind: "fyi", decision: "hold", would_deliver_at: T(11, 0), since: T(10, 10) }),
    rec({ at: T(10, 10, 30), key: "B1/i3.json", agent: "B1", from: "S5", item_kind: "fyi", decision: "steer", turnId: "T1", would_steer: true, would_deliver_at: T(10, 10, 30), since: T(10, 10) }),
    JSON.stringify({ at: T(10, 11), ev: "steer-returned", to: "B1", turnId: "T1", why: "failed" }),
    rec({ at: T(10, 59, 50), key: "B1/i3.json", agent: "B1", from: "S5", item_kind: "fyi", decision: "flush", would_deliver_at: T(11, 0), since: T(10, 10) }),
    // i4: steered once; costs no wake, so its caused wake is saved
    rec({ at: T(10, 20, 1), key: "B1/i4.json", agent: "B1", from: "S6", item_kind: "fyi", decision: "hold", would_deliver_at: T(11, 10), since: T(10, 20) }),
    rec({ at: T(10, 20, 20), key: "B1/i4.json", agent: "B1", from: "S6", item_kind: "fyi", decision: "steer", turnId: "T2", would_steer: true, would_deliver_at: T(10, 20, 20), since: T(10, 20) }),
    // in shadow the steered item stays pending and later logs its own flush: an artifact, the steer is the delivery
    rec({ at: T(10, 59), key: "B1/i4.json", agent: "B1", from: "S6", item_kind: "fyi", decision: "flush", would_deliver_at: T(11, 10), since: T(10, 20) }),
    JSON.stringify({ at: T(10, 59, 30), ev: "mystery", agent: "B1" }),
    // violations: bypass items held
    rec({ at: T(10, 15), key: "B1/i5.json", agent: "B1", from: "owner", item_kind: "batch", decision: "hold", would_deliver_at: T(10, 17), since: T(10, 15) }),
    rec({ at: T(10, 16), key: "B1/i6.json", agent: "B1", from: "S7", item_kind: "batch", decision: "hold", would_deliver_at: T(10, 18), since: T(10, 16) }),
    rec({ at: T(10, 17), key: "B1/i8.json", agent: "B1", from: "S8", item_kind: "batch", decision: "hold", would_deliver_at: T(10, 19), since: T(10, 17) }),
    rec({ at: T(10, 18), key: "B1/ghost.json", agent: "B1", from: "S9", item_kind: "batch", decision: "hold", would_deliver_at: T(10, 20), since: T(10, 18) }),
    // reject, error, passthrough to a coordinator (counted) and to a worker (not counted)
    rec({ at: T(10, 21), key: "B1/bad.json", agent: "B1", decision: "reject", why: "not json", would_deliver_at: null }),
    JSON.stringify({ at: T(10, 22), ev: "error", agent: "B1", why: "boom" }),
    JSON.stringify({ at: T(10, 23), ev: "passthrough", agent: "B1", why: "x" }),
    JSON.stringify({ at: T(10, 24), ev: "passthrough", agent: "W9", why: "worker" }),
    // out of the window: ignored
    rec({ at: T(12, 0), key: "B1/late.json", agent: "B1", from: "owner", item_kind: "batch", decision: "hold", would_deliver_at: T(12, 2), since: T(12, 0) }),
  ];
  write("coord-batch.log", L.join("\n") + "\n");
});
after(() => fs.rmSync(root, { recursive: true, force: true }));

const run = (extra: string[], over: { log?: string; tr?: string } = {}) => {
  const r = spawnSync("node", [TOOL, "--log", path.join(root, over.log ?? "coord-batch.log"), "--inbox", root, "--transcripts", path.join(root, over.tr ?? "tr"), "--since", SINCE, "--until", UNTIL, ...extra], { encoding: "utf8" });
  return { code: r.status, out: r.stdout, err: r.stderr, json: () => JSON.parse(r.stdout) };
};

describe("l58-replay", () => {
  it("1 actual wakes: window, tool results, agents.json, per hour", () => {
    const r = run(["--json"]).json();
    const b1 = r.per_agent.find((p: any) => p.agent === "B1"), b2 = r.per_agent.find((p: any) => p.agent === "B2");
    assert.equal(b1.wakes, 7); // the 09:00 wake and the tool-result message do not count
    assert.equal(b1.wakes_per_hour, 7);
    assert.equal(b2.wakes, 2);
    assert.equal(r.total.wakes, 9);
    assert.equal(r.total.wakes_per_coordinator_hour, 4.5);
  });

  it("1b --agents limits the coordinators", () => {
    const r = run(["--json", "--agents", "B1"]).json();
    assert.deepEqual(r.per_agent.map((p: any) => p.agent), ["B1"]);
    assert.equal(r.total.wakes, 7);
  });

  it("2 saved wakes, tokens and $: a batch keeps the costliest wake; a steer saves its wake; a steer then re-pend then flush counts once", () => {
    const s = run(["--json"]).json().per_agent.find((p: any) => p.agent === "B1").would_save;
    // batch (i1, i2): caused 2, saved 1 = the cheaper one (200000). steer (i4): caused 1, saved 1 (240000). flush (i3): caused 1, saved 0, and not also a steer group.
    assert.equal(s.batches, 3);
    assert.equal(s.items, 4);
    assert.equal(s.caused_wakes, 4);
    assert.equal(s.saved_wakes, 2);
    assert.equal(s.saved_cache_read_tokens, 440000);
    assert.equal(s.saved_usd, 0.22); // opus 0.5 $/Mtok
  });

  it("2b --cache-read-price overrides the model price", () => {
    const s = run(["--json", "--cache-read-price", "1"]).json().total.would_save;
    assert.equal(s.saved_usd, 0.44);
  });

  it("3 delay: p50 and p95 for batch and FYI items; a steer's delay is the steer time minus mtime", () => {
    const d = run(["--json"]).json().per_agent.find((p: any) => p.agent === "B1").delay;
    // batch: i1 120 s, i2 80 s, i5 120 s, i6 120 s, i8 120 s, ghost 120 s
    assert.equal(d.batch.n, 6);
    assert.equal(d.batch.p50_s, 120);
    assert.equal(d.batch.p95_s, 120);
    assert.equal(d.batch.over_limit, 0);
    // fyi: i4 steered after 20 s, i3 flushed after 3000 s (its steer was superseded)
    assert.equal(d.fyi.n, 2);
    assert.equal(d.fyi.p50_s, 20);
    assert.equal(d.fyi.p95_s, 3000);
    assert.equal(d.fyi.over_limit, 0);
  });

  it("3b delay over the limit fails the run", () => {
    write("late.log", rec({ at: T(10, 0, 1), key: "B1/i1.json", agent: "B1", from: "S1", item_kind: "batch", decision: "deliver", would_deliver_at: T(10, 3, 30), since: T(10, 0) }) + "\n" +
      rec({ at: T(10, 0, 1), key: "B1/i4.json", agent: "B1", from: "S6", item_kind: "fyi", decision: "flush", would_deliver_at: T(11, 5), since: T(10, 10) }) + "\n");
    const r = run(["--json"], { log: "late.log" });
    assert.equal(r.code, 1);
    const j = r.json();
    assert.equal(j.total.delay.batch.over_limit, 1);
    assert.equal(j.total.delay.fyi.over_limit, 1);
    assert.equal(j.total.safety.bypass_held, 0);
  });

  it("4 safety: bypass items held are found by sender, URGENT prefix and class; FYI asks are listed; missing item files are listed", () => {
    const j = run(["--json"]).json();
    const sf = j.per_agent.find((p: any) => p.agent === "B1").safety;
    assert.deepEqual(sf.bypass_held.map((b: any) => b.key).sort(), ["B1/i5.json", "B1/i6.json", "B1/i8.json"]);
    assert.match(sf.bypass_held.find((b: any) => b.key === "B1/i6.json").why, /URGENT/);
    assert.deepEqual(sf.fyi_asks.map((b: any) => b.key), ["B1/i3.json"]);
    assert.deepEqual(sf.missing_items, ["B1/ghost.json"]);
    assert.equal(j.pass, false);
    assert.match(j.failures.join(";"), /3 bypass/);
  });

  it("5 leak: direct non-urgent agent messages in the window, by sender; URGENT ones are not sends (no copies here, so all leak)", () => {
    const l = run(["--json"]).json().per_agent.find((p: any) => p.agent === "B1").leak;
    assert.equal(l.direct_nonurgent_sends, 5); // S1, S2, S5, S6, S4; S3 is URGENT; S0 is before the window
    assert.equal(l.count, 5);
    assert.equal(l.share, 1);
    assert.equal(l.wakes, 5);
    assert.equal(l.by_sender.S4, 1);
    assert.equal(l.by_sender.S3, undefined);
    assert.equal(l.usd, 0.66); // (300+200+250+240+330)K * 0.5 / M
  });

  it("6a unknown events are ignored but counted", () => {
    assert.deepEqual(run(["--json"]).json().total.unknown_events, { mystery: 1 });
    assert.match(run([]).out, /unknown events ignored: mystery x1/);
  });

  it("6 reject, error and passthrough to coordinators; passthrough to a worker is not counted", () => {
    const t = run(["--json"]).json().total;
    assert.equal(t.rejects, 1);
    assert.equal(t.errors, 1);
    assert.equal(t.passthrough_to_coordinator, 1);
  });

  it("7 a clean log passes with exit 0 and prints a text report", () => {
    write("clean.log", [
      rec({ at: T(10, 0, 1), key: "B1/i1.json", agent: "B1", from: "S1", item_kind: "batch", decision: "hold", would_deliver_at: T(10, 2), since: T(10, 0) }),
      rec({ at: T(10, 2), key: "B1/i1.json", agent: "B1", from: "S1", item_kind: "batch", decision: "deliver", would_deliver_at: T(10, 2), since: T(10, 0) }),
      rec({ at: T(10, 2), key: "B1/i2.json", agent: "B1", from: "S2", item_kind: "batch", decision: "deliver", would_deliver_at: T(10, 2), since: T(10, 0, 40) }),
    ].join("\n") + "\n");
    const r = run([], { log: "clean.log" });
    assert.equal(r.code, 0);
    assert.match(r.out, /PASS/);
    assert.match(r.out, /would save: 1 wakes of 2 caused/);
  });

  it("8 bad input exits 2", () => {
    const r = spawnSync("node", [TOOL, "--log", path.join(root, "coord-batch.log")], { encoding: "utf8" });
    assert.equal(r.status, 2);
    assert.match(r.stderr, /--inbox is required/);
  });
});

describe("l58-replay helpers", () => {
  it("bypassReason uses sender, class, flags and the URGENT prefix only", () => {
    assert.equal(bypassReason({ from: "S1", text: "please do this urgent thing now" }), null);
    assert.match(bypassReason({ from: "S1", text: "[agent] URGENT x" })!, /URGENT/);
    assert.match(bypassReason({ from: "owner", text: "x" })!, /sender/);
    assert.match(bypassReason({ from: "S1", text: "x", class: "reaper" })!, /class/);
    assert.equal(bypassReason({ from: "S1", text: "x", interrupt: true }), "flag");
    assert.equal(bypassReason({ from: "ownership-agent", text: "x" }), null);
  });
  it("fyiAsk flags questions and requests for a go", () => {
    assert.ok(fyiAsk("is it live?"));
    assert.ok(fyiAsk("I need your go on this"));
    assert.equal(fyiAsk("shipped and verified"), null);
  });
  it("agentMessages splits tags and reads urgent and FYI", () => {
    const t = tag("A", "[agent] URGENT a") + "\n" + tag("B", "[agent] FYI b");
    assert.deepEqual(agentMessages(t), [{ sender: "A", urgent: true, fyi: false, text: "[agent] URGENT a" }, { sender: "B", urgent: false, fyi: true, text: "[agent] FYI b" }]);
  });
});

// ---- r2: item lookup across the drop-box root, the dual-write leak, the cleanup event
const copy = (rel: string, o: { from: string; text: string }, mtimeIso: string) => {
  write(rel, JSON.stringify({ class: "batch", ...o }));
  const d = new Date(mtimeIso);
  fs.utimesSync(path.join(root, rel), d, d);
};
const hold = (key: string, from: string) => rec({ at: T(10, 0, 1), key, agent: "C1", from, item_kind: "batch", decision: "hold", would_deliver_at: T(10, 2), since: T(10, 0) });

describe("l58-replay r2", () => {
  before(() => {
    write("tr2/C1.jsonl", [
      ...wake(T(10, 0), tag("S1", "[agent] one"), "c1", 100000),
      ...wake(T(10, 10), tag("S1", "[agent] two"), "c2", 100000),
      ...wake(T(10, 20), tag("S2", "[agent] three"), "c3", 100000),
      ...wake(T(10, 30), tag("S3", "[agent] four"), "c4", 100000),
      ...wake(T(10, 40), tag("S4", "[agent] URGENT five"), "c5", 100000),
      ...wake(T(10, 50), tag("S5", "[agent] six"), "c6", 100000),
    ].join("\n") + "\n");
    copy("inbox/C1/c1.json", { from: "S1", text: "[agent] one" }, T(10, 0, 30)); // matches
    copy("shadow-seen/2026-12-21/C1/c2.json", { from: "S1", text: "  [agent] two \n" }, T(10, 9, 0)); // matches: trimmed text, 60 s early
    copy("inbox/C1/c3.json", { from: "S2", text: "[agent] three" }, T(10, 25)); // 300 s late: no match
    copy("inbox/C2/c4.json", { from: "S3", text: "[agent] four" }, T(10, 30)); // another coordinator: no match
    copy("rejected/2026-12-21/C1/c6.json", { from: "S5", text: "[agent] six" }, T(10, 50, 10)); // matches
    copy("rejected/C1/live.json", { from: "S1", text: "x" }, T(10, 1));
    write("r2.log", [hold("C1/c1.json", "S1"), hold("C1/c2.json", "S1"), hold("C1/c6.json", "S5"), hold("C1/live.json", "S1"), hold("C1/none.json", "S1")].join("\n") + "\n");
    write("cl-ok.log", JSON.stringify({ at: T(10, 55), ev: "cleanup", why: "disabled", mode: "shadow", unmarked: 1, moved: 3, rejected: 1, left: 0, keys: ["C1/a.json"], moved_keys: ["C1/a.json"], rejected_keys: ["C1/b.json"] }) + "\n");
    write("cl-bad.log", JSON.stringify({ at: T(10, 55), ev: "cleanup", why: "disabled", mode: "shadow", unmarked: 0, moved: 1, rejected: 0, left: 2, keys: [], moved_keys: [], rejected_keys: [] }) + "\n");
    write("cl-live.log", JSON.stringify({ at: T(10, 55), ev: "cleanup", why: "disabled", mode: "live", unmarked: 2, moved: 0, rejected: 0, left: 3, keys: [], moved_keys: [], rejected_keys: [] }) + "\n");
  });

  it("9 item lookup: inbox, shadow-seen day, rejected day and rejected; the rest stay missing", () => {
    const sf = run(["--json"], { log: "r2.log", tr: "tr2" }).json().per_agent.find((p: any) => p.agent === "C1").safety;
    assert.deepEqual(sf.missing_items, ["C1/none.json"]);
  });

  it("10 leak: sends without a drop-box copy (sender, coordinator, 120 s, trimmed text); each copy matches once", () => {
    const j = run(["--json"], { log: "r2.log", tr: "tr2" }).json();
    const l = j.per_agent.find((p: any) => p.agent === "C1").leak;
    assert.equal(l.direct_nonurgent_sends, 5); // the URGENT one is not counted
    assert.equal(l.count, 2); // three (late copy) and four (copy for another coordinator)
    assert.equal(l.share, 0.4);
    assert.deepEqual(l.leaked.map((m: any) => [m.from, m.to, m.at, m.text]), [["S2", "C1", T(10, 20), "[agent] three"], ["S3", "C1", T(10, 30), "[agent] four"]]);
    assert.equal(j.total.leak.count, 2);
    assert.equal(j.total.leak.share, 0.4);
    assert.match(run([], { log: "r2.log", tr: "tr2" }).out, /LEAKED S2 -> C1/);
  });

  it("10b leak: the first 80 characters, and a copy is used once", () => {
    write("tr3/C1.jsonl", [...wake(T(10, 0), tag("S1", "[agent] " + "x".repeat(100)), "d1", 1), ...wake(T(10, 1), tag("S1", "[agent] " + "x".repeat(100)), "d2", 1)].join("\n") + "\n");
    copy("inbox/C1/d1.json", { from: "S1", text: "[agent] " + "x".repeat(100) }, T(10, 0, 30));
    const l = run(["--json"], { log: "r2.log", tr: "tr3" }).json().per_agent.find((p: any) => p.agent === "C1").leak;
    assert.equal(l.direct_nonurgent_sends, 2);
    assert.equal(l.count, 1); // two sends, one copy
    assert.equal(l.leaked[0].text.length, 80);
  });

  it("11 cleanup event is reported; left 0 passes", () => {
    const r = run(["--json"], { log: "cl-ok.log", tr: "tr2" });
    const c = r.json().cleanup;
    assert.equal(c.events.length, 1);
    assert.deepEqual(c.events[0], { at: T(10, 55), why: "disabled", mode: "shadow", unmarked: 1, moved: 3, rejected: 1, left: 0, keys: ["C1/a.json"], moved_keys: ["C1/a.json"], rejected_keys: ["C1/b.json"] });
    assert.equal(c.safety_failures, 0);
    assert.doesNotMatch(r.json().failures.join(";"), /cleanup/);
  });

  it("11b cleanup with left above 0 after a shadow disable is a safety failure; live mode keeps files by design", () => {
    const bad = run(["--json"], { log: "cl-bad.log", tr: "tr2" });
    assert.equal(bad.code, 1);
    assert.equal(bad.json().cleanup.left, 2);
    assert.equal(bad.json().cleanup.safety_failures, 1);
    assert.match(bad.json().failures.join(";"), /cleanup event/);
    assert.match(run([], { log: "cl-bad.log", tr: "tr2" }).out, /SAFETY FAILURE/);
    const live = run(["--json"], { log: "cl-live.log", tr: "tr2" }).json();
    assert.equal(live.cleanup.left, 3);
    assert.equal(live.cleanup.safety_failures, 0);
  });
});
