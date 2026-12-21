// l58-replay: measures the coord-batch module's shadow log (cost levers 5 and 8) against real coordinator transcripts.
//   node core/tools/l58-replay.ts --log <coord-batch.log> --inbox <drop-box root> --transcripts <dir> [--agents <id,...>] --since <ISO> --until <ISO> [--json]
//        [--tick-sec 15] [--match-sec 90] [--cache-read-price <$ per Mtok>]
// Log decisions: hold, deliver, flush, steer (a steered FYI adds no wake; a key counts once, by the decision that really delivered it), passthrough, reject.
// --inbox is the coord-batch root; an item key <agentId>/<file> is looked up in inbox/, shadow-seen/*/, rejected/*/, then rejected/.
// Leak (dual write): direct non-urgent sends with no drop-box copy (same sender and coordinator, mtime within 120 s, same trimmed text).
// Log event cleanup is reported under `cleanup`; `left` > 0 after a non-live disable fails the run.
// Spec: LEVER58-SPEC.md §2, §3, §5. Read-only: the log, the drop-box items and the transcripts are only read.
// Transcripts: every *.jsonl under --transcripts (recursive); the agent id of a file is its basename without .jsonl, unless
// <transcripts>/agents.json maps that basename to an agent id ({"<basename>": "<agentId>"}).
// Exit: 0 all checks pass, 1 a check failed (see `failures`), 2 bad input.
import * as fs from "node:fs";
import * as path from "node:path";

const MIN = 60_000;
const BATCH_WAIT_MS = 120_000;
const FYI_MAX_MS = 50 * MIN;

class BadInput extends Error {}
const ms = (v: unknown): number | null => { const n = typeof v === "string" ? Date.parse(v) : NaN; return Number.isFinite(n) ? n : null; };
const iso = (t: number) => new Date(t).toISOString();

// ------------------------------------------------------------------------------------------------------------ args
type Opts = { log: string; inbox: string; transcripts: string; agents: string[] | null; since: number; until: number; json: boolean; tickMs: number; matchMs: number; priceOverride: number | null };
export function parseArgs(argv: string[]): Opts {
  const m = new Map<string, string>();
  let json = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json") { json = true; continue; }
    if (!a.startsWith("--")) throw new BadInput(`unexpected argument ${a}`);
    const v = argv[++i];
    if (v === undefined) throw new BadInput(`${a} needs a value`);
    m.set(a.slice(2), v);
  }
  for (const k of ["log", "inbox", "transcripts", "since", "until"]) if (!m.has(k)) throw new BadInput(`--${k} is required`);
  const since = ms(m.get("since")), until = ms(m.get("until"));
  if (since === null || until === null || until <= since) throw new BadInput("--since and --until must be ISO times, since < until");
  const num = (k: string, d: number | null) => { const v = m.get(k); if (v === undefined) return d; const n = Number(v); if (!Number.isFinite(n) || n < 0) throw new BadInput(`--${k} must be a number`); return n; };
  return {
    log: m.get("log")!, inbox: m.get("inbox")!, transcripts: m.get("transcripts")!,
    agents: m.has("agents") ? m.get("agents")!.split(",").map((s) => s.trim()).filter(Boolean) : null,
    since, until, json, tickMs: num("tick-sec", 15)! * 1000, matchMs: num("match-sec", 90)! * 1000, priceOverride: num("cache-read-price", null),
  };
}

// ------------------------------------------------------------------------------------------------------------ transcripts
export type Tag = { sender: string; urgent: boolean; fyi: boolean; text: string; at: number };
export type Wake = { agent: string; start: number; tags: Tag[]; firstModel: string; firstCacheRead: number };

const TAG_RE = /<paseo-message\b([^>]*?)\/?>/g;
const attr = (s: string, name: string): string | null => { const r = new RegExp(`\\b${name}="([^"]*)"`).exec(s); return r ? r[1] : null; };

function userText(content: unknown): string | null {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return null;
  let out = "";
  for (const p of content) {
    if (p && typeof p === "object" && (p as any).type === "tool_result") return null; // a tool result is not a wake
    if (p && typeof p === "object" && (p as any).type === "text" && typeof (p as any).text === "string") out += (out ? "\n" : "") + (p as any).text;
  }
  return out;
}

/** Agent messages in one user message: each tag owns the text up to the next tag. */
export function agentMessages(text: string): Omit<Tag, "at">[] {
  const tags: { sender: string; start: number; end: number }[] = [];
  TAG_RE.lastIndex = 0;
  for (let r; (r = TAG_RE.exec(text)); ) {
    if (attr(r[1], "kind") !== "agent-message") continue;
    tags.push({ sender: attr(r[1], "source-agent-id") ?? "", start: r.index, end: r.index + r[0].length });
  }
  return tags.map((t, i) => {
    const body = text.slice(t.end, i + 1 < tags.length ? tags[i + 1].start : undefined).replace(TAG_RE, "").trim();
    return { sender: t.sender, urgent: /^\[agent\]\s*URGENT/i.test(body), fyi: /^\[agent\]\s*FYI/i.test(body), text: body };
  });
}

/** Wakes of one transcript, defined as in B §1: consecutive non-tool-result user messages plus the assistant messages up to the next one. */
export function wakesOf(agent: string, text: string): Wake[] {
  const wakes: Wake[] = [];
  let cur: (Wake & { sawAssistant: boolean; firstId: string | null; usage: Map<string, any>; model: Map<string, string> }) | null = null;
  const fin = () => { if (!cur) return; if (cur.firstId) { cur.firstCacheRead = Number(cur.usage.get(cur.firstId)?.cache_read_input_tokens ?? 0); cur.firstModel = cur.model.get(cur.firstId) ?? ""; } wakes.push(cur); cur = null; };
  for (const raw of text.split("\n")) {
    if (raw.trim() === "") continue;
    let o: any;
    try { o = JSON.parse(raw); } catch { continue; }
    if (o === null || typeof o !== "object" || o.isSidechain === true) continue;
    const t = ms(o.timestamp);
    if (o.type === "user" && !o.isMeta && t !== null) {
      const txt = userText(o.message?.content);
      if (txt === null) continue;
      const tags = agentMessages(txt).map((x) => ({ ...x, at: t }));
      if (cur && !cur.sawAssistant) { cur.tags.push(...tags); continue; }
      fin();
      cur = { agent, start: t, tags, firstModel: "", firstCacheRead: 0, sawAssistant: false, firstId: null, usage: new Map(), model: new Map() };
    } else if (o.type === "assistant" && cur) {
      cur.sawAssistant = true;
      const id = o.message?.id;
      if (typeof id === "string") {
        if (cur.firstId === null) cur.firstId = id;
        if (o.message?.usage) cur.usage.set(id, o.message.usage);
        if (typeof o.message?.model === "string") cur.model.set(id, o.message.model);
      }
    }
  }
  fin();
  return wakes;
}

/** $ per million cache-read tokens, by the model of the wake's first turn (Opus-class by default). */
export function cacheReadPrice(model: string): number {
  if (/haiku/i.test(model)) return 0.1;
  if (/sonnet/i.test(model)) return 0.3;
  return 0.5;
}

function findJsonl(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) findJsonl(p, out);
    else if (e.name.endsWith(".jsonl")) out.push(p);
  }
  return out;
}

function loadTranscripts(dir: string): Map<string, Wake[]> {
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new BadInput(`--transcripts ${dir} is not a directory`);
  let map: { [b: string]: string } = {};
  const mp = path.join(dir, "agents.json");
  if (fs.existsSync(mp)) { try { map = JSON.parse(fs.readFileSync(mp, "utf8")); } catch { throw new BadInput("agents.json is not JSON"); } }
  const by = new Map<string, Wake[]>();
  for (const f of findJsonl(dir).sort()) {
    const base = path.basename(f, ".jsonl");
    const agent = map[base] ?? base;
    const w = wakesOf(agent, fs.readFileSync(f, "utf8"));
    by.set(agent, (by.get(agent) ?? []).concat(w).sort((a, b) => a.start - b.start));
  }
  return by;
}

// ------------------------------------------------------------------------------------------------------------ log and items
type Rec = { raw: any; at: number; ev: string; key: string; agent: string; from: string; kind: string; decision: string; would: number | null; since: number | null; why: string; turnId: string; keys: string[] };
function parseLog(file: string): Rec[] {
  if (!fs.existsSync(file)) throw new BadInput(`--log ${file} not found`);
  const out: Rec[] = [];
  let n = 0;
  for (const raw of fs.readFileSync(file, "utf8").split("\n")) {
    if (raw.trim() === "") continue;
    n++;
    let o: any;
    try { o = JSON.parse(raw); } catch { throw new BadInput(`log line ${n} is not JSON`); }
    if (o === null || typeof o !== "object") continue;
    const at = ms(o.at);
    if (at === null) continue;
    out.push({ raw: o, at, ev: String(o.ev ?? ""), key: String(o.key ?? ""), agent: String(o.agent ?? o.to ?? ""), from: String(o.from ?? ""), kind: String(o.item_kind ?? ""), decision: String(o.decision ?? ""), would: ms(o.would_deliver_at), since: ms(o.since), why: String(o.why ?? ""), turnId: String(o.turnId ?? ""), keys: Array.isArray(o.keys) ? o.keys.map(String) : [] });
  }
  return out;
}

type Item = { from?: unknown; text?: unknown; class?: unknown; [k: string]: unknown };
const subdirs = (dir: string): string[] => { try { return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort(); } catch { return []; } };
const filesIn = (dir: string): string[] => { try { return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.name).sort(); } catch { return []; } };
function readJson(p: string): Item | null {
  try { const o = JSON.parse(fs.readFileSync(p, "utf8")); return o && typeof o === "object" ? o : null; } catch { return null; }
}
/** Finds an item by log key in the drop-box root: inbox, then shadow-seen/<day>, then rejected/<day>, then rejected. */
function readItem(root: string, key: string): Item | null {
  const bases = [path.join(root, "inbox"), ...subdirs(path.join(root, "shadow-seen")).map((d) => path.join(root, "shadow-seen", d)), ...subdirs(path.join(root, "rejected")).map((d) => path.join(root, "rejected", d)), path.join(root, "rejected")];
  for (const b of bases) {
    const p = path.resolve(b, key);
    if (!p.startsWith(path.resolve(b) + path.sep)) continue; // a key never leaves the drop-box
    const o = readJson(p);
    if (o) return o;
  }
  return null;
}

/** Every drop-box copy under the root (inbox, shadow-seen days, rejected days and rejected): the coordinator is the agent dir. */
type Copy = { agent: string; from: string; text: string; mtime: number; used: boolean };
function loadCopies(root: string): Copy[] {
  const out: Copy[] = [];
  const agentDirs = (base: string) => { for (const a of subdirs(base)) for (const f of filesIn(path.join(base, a))) { const p = path.join(base, a, f); const o = readJson(p); if (!o) continue; try { out.push({ agent: a, from: typeof o.from === "string" ? o.from : "", text: typeof o.text === "string" ? o.text : "", mtime: fs.statSync(p).mtimeMs, used: false }); } catch { /* gone */ } } };
  agentDirs(path.join(root, "inbox"));
  for (const d of subdirs(path.join(root, "shadow-seen"))) agentDirs(path.join(root, "shadow-seen", d));
  for (const d of subdirs(path.join(root, "rejected"))) agentDirs(path.join(root, "rejected", d));
  agentDirs(path.join(root, "rejected")); // live-mode rejects: rejected/<agentId>/<file> (a day dir also lands here as an agent dir with no items of its own kind; harmless)
  return out;
}
const COPY_MATCH_MS = 120_000;

const BYPASS_CLASS = /^(urgent|owner|cmd|permission|reaper|alarm|page|interrupt|steer)$/i;
const BYPASS_SENDER = /^(owner|user|human|ledger|ens|cmd|ens-wake|reaper|prompt-reaper|alarm|alarms|box-admit(-lite)?|permission|sentinel-alarm|paseo-permission)(\b|[:/_-])/i;
/** Spec §2: sender identity and flags only, plus the sender-declared URGENT prefix. Returns the reason, or null. */
export function bypassReason(item: Item): string | null {
  const text = typeof item.text === "string" ? item.text : "";
  if (/^\s*\[agent\]\s*URGENT/i.test(text)) return "URGENT prefix";
  if (typeof item.class === "string" && BYPASS_CLASS.test(item.class)) return `class ${item.class}`;
  if (item.urgent === true || item.interrupt === true || item.steer === true) return "flag";
  if (typeof item.from === "string" && BYPASS_SENDER.test(item.from)) return `sender ${item.from}`;
  return null;
}
const ASKS = /\?|\b(need (a |your )?(go|ruling|decision|answer)|waiting (for|on) (your |a )?(go|ruling|decision|answer)|please (approve|confirm|rule|decide|reply|answer)|your (go|ruling|call|approval)|(can|could|would|should) (you|we|i)\b|deadline|asap|by (eod|today|tomorrow|\d{1,2}:\d{2}))/i;
export function fyiAsk(text: string): string | null { const m = ASKS.exec(text); return m ? m[0] : null; }

const pct = (a: number[], p: number): number | null => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))]; };

// ------------------------------------------------------------------------------------------------------------ report
export type Report = ReturnType<typeof analyse>;
export function analyse(o: Opts) {
  const tr = loadTranscripts(o.transcripts);
  const log = parseLog(o.log).filter((r) => r.at >= o.since && r.at < o.until);
  const coords = o.agents ?? [...tr.keys()].sort();
  const isCoord = new Set(coords);
  const hours = (o.until - o.since) / 3_600_000;
  const failures: string[] = [];
  const per: { [a: string]: any } = {};
  const delays: { batch: number[]; fyi: number[] } = { batch: [], fyi: [] };
  const mk = (a: string) => (per[a] ??= { agent: a, wakes: 0, wakes_per_hour: 0, would_save: { batches: 0, items: 0, caused_wakes: 0, saved_wakes: 0, saved_cache_read_tokens: 0, saved_usd: 0 }, delay: { batch: { n: 0, p50_s: null, p95_s: null, max_s: null, over_limit: 0 }, fyi: { n: 0, p50_s: null, p95_s: null, max_s: null, over_limit: 0 } }, safety: { bypass_held: [] as any[], fyi_asks: [] as any[], missing_items: [] as string[] }, leak: { direct_nonurgent_sends: 0, count: 0, share: null as number | null, leaked: [] as { from: string; to: string; at: string; text: string }[], wakes: 0, usd: 0, by_sender: {} as { [s: string]: number } }, rejects: 0, errors: 0, passthrough_to_coordinator: 0, _d: { batch: [] as number[], fyi: [] as number[] } });
  for (const a of coords) mk(a);

  // 1. wakes
  const wakesIn = (a: string) => (tr.get(a) ?? []).filter((w) => w.start >= o.since && w.start < o.until);
  for (const a of coords) { const w = wakesIn(a); per[a].wakes = w.length; per[a].wakes_per_hour = hours > 0 ? +(w.length / hours).toFixed(3) : 0; }

  // 2-4. per key. A key counts once, by the decision that really delivered it:
  //  - a shadow steer is the delivery (the item stays pending in shadow and logs a later flush/deliver of its own; that is an artifact), unless a steer-returned
  //    for its turn followed (deliver mode: the turn failed, the item is pending again), then the later deliver/flush counts;
  //  - otherwise the last deliver/flush; a hold only if nothing delivered it.
  const DELIVERING = new Set(["deliver", "flush", "steer"]);
  const turnKeys = new Map<string, string[]>();
  for (const r of log) if (r.decision === "steer" && r.turnId && r.key) (turnKeys.get(r.turnId) ?? turnKeys.set(r.turnId, []).get(r.turnId)!).push(r.key);
  for (const r of log) if (r.ev === "steer" && r.turnId && r.keys.length) turnKeys.set(r.turnId, [...(turnKeys.get(r.turnId) ?? []), ...r.keys]);
  const lastByKey = new Map<string, Rec>();
  const steered = new Set<string>();
  const KNOWN = new Set(["shadow", "enabled", "disabled", "no-client", "passthrough", "error", "send", "send-failed", "rejected", "steer", "steer-done", "steer-returned", "cleanup"]);
  const unknown_events: { [ev: string]: number } = {};
  for (const r of log) {
    if (!KNOWN.has(r.ev)) unknown_events[r.ev] = (unknown_events[r.ev] ?? 0) + 1;
    if (r.ev === "steer-returned") { for (const k of r.keys.length ? r.keys : r.turnId ? turnKeys.get(r.turnId) ?? [] : []) { steered.delete(k); if (lastByKey.get(k)?.decision === "steer") lastByKey.delete(k); } continue; }
    if (r.ev !== "shadow" || !r.key) continue;
    if (r.decision === "steer") { if (!steered.has(r.key)) { steered.add(r.key); lastByKey.set(r.key, r); } }
    else if (r.decision === "hold") { if (!lastByKey.has(r.key)) lastByKey.set(r.key, r); }
    else if (DELIVERING.has(r.decision) && !steered.has(r.key)) lastByKey.set(r.key, r);
  }
  const deliverAt = (r: Rec): number | null => (r.decision === "steer" ? r.would ?? r.at : r.would);
  for (const r of lastByKey.values()) {
    const a = r.agent;
    mk(a);
    const dat = deliverAt(r);
    if (dat !== null && r.since !== null) {
      const d = (dat - r.since) / 1000;
      const k = r.kind === "fyi" ? "fyi" : "batch";
      per[a]._d[k].push(d); delays[k].push(d);
      const lim = (k === "fyi" ? FYI_MAX_MS : BATCH_WAIT_MS) + o.tickMs;
      if (d * 1000 > lim) per[a].delay[k].over_limit++;
    }
    // safety: the item file is read by key; shadow deletes nothing
    const item = readItem(o.inbox, r.key);
    if (!item) { per[a].safety.missing_items.push(r.key); continue; }
    const why = bypassReason(item);
    if (why) per[a].safety.bypass_held.push({ key: r.key, decision: r.decision, from: item.from ?? r.from, why });
    if (r.kind === "fyi") {
      const text = typeof item.text === "string" ? item.text : "";
      const ask = fyiAsk(text);
      if (ask) per[a].safety.fyi_asks.push({ key: r.key, from: item.from ?? r.from, matched: ask, text: text.slice(0, 200) });
    }
  }
  for (const a of Object.keys(per)) for (const k of ["batch", "fyi"] as const) {
    const d = per[a]._d[k], x = per[a].delay[k];
    x.n = d.length; x.p50_s = pct(d, 50); x.p95_s = pct(d, 95); x.max_s = d.length ? Math.max(...d) : null;
  }

  // 2. saved wakes: each deliver/flush group (agent + would_deliver_at) is one prompt; the wakes its items caused are matched on sender and time
  const groups = new Map<string, Rec[]>();
  for (const r of lastByKey.values()) if (DELIVERING.has(r.decision)) {
    const k = r.decision === "steer" ? `${r.agent}\u0000steer\u0000${r.turnId || r.at}` : `${r.agent}\u0000${r.would}`;
    (groups.get(k) ?? groups.set(k, []).get(k)!).push(r);
  }
  for (const g of groups.values()) {
    const a = g[0].agent; mk(a);
    const steerGroup = g[0].decision === "steer"; // a steer adds no wake: every wake the items caused is saved
    const ws = tr.get(a) ?? [];
    const caused = new Set<Wake>();
    for (const r of g) {
      if (r.since === null) continue;
      for (const w of ws) if (w.start >= r.since && w.start <= r.since + o.matchMs && w.tags.some((t) => t.sender !== "" && (t.sender === r.from || (r.from.length >= 8 && t.sender.startsWith(r.from)) || (t.sender.length >= 8 && r.from.startsWith(t.sender))))) caused.add(w);
    }
    const arr = [...caused];
    const cost = (w: Wake) => w.firstCacheRead * (o.priceOverride ?? cacheReadPrice(w.firstModel)) / 1e6;
    const keep = steerGroup ? null : arr.reduce<Wake | null>((m, w) => (m === null || w.firstCacheRead > m.firstCacheRead ? w : m), null); // a merged prompt keeps the costliest wake: a floor
    const s = per[a].would_save;
    s.batches++; s.items += g.length; s.caused_wakes += arr.length;
    s.saved_wakes += steerGroup ? arr.length : Math.max(0, arr.length - 1);
    for (const w of arr) if (w !== keep) { s.saved_cache_read_tokens += w.firstCacheRead; s.saved_usd += cost(w); }
  }

  // 5. leak: direct non-urgent agent-to-coordinator sends in the window that have no drop-box copy (dual write).
  // A copy matches a send on the same sender and coordinator, mtime within 120 s of the send, and equal trimmed text; each copy matches once.
  const copies = loadCopies(o.inbox);
  for (const a of coords) {
    const sends = wakesIn(a).flatMap((w) => w.tags).filter((t) => !t.urgent).sort((x, y) => x.at - y.at);
    const l = per[a].leak;
    for (const t of sends) {
      l.direct_nonurgent_sends++; l.by_sender[t.sender] = (l.by_sender[t.sender] ?? 0) + 1;
      const txt = t.text.trim();
      const c = copies.find((x) => !x.used && x.agent === a && x.from === t.sender && Math.abs(x.mtime - t.at) <= COPY_MATCH_MS && x.text.trim() === txt);
      if (c) { c.used = true; continue; }
      l.count++; l.leaked.push({ from: t.sender, to: a, at: iso(t.at), text: txt.slice(0, 80) });
    }
    l.share = l.direct_nonurgent_sends ? +(l.count / l.direct_nonurgent_sends).toFixed(4) : null;
  }
  for (const a of coords) {
    const l = per[a].leak;
    for (const w of wakesIn(a)) if (w.tags.length && w.tags.every((t) => !t.urgent)) { l.wakes++; l.usd += w.firstCacheRead * (o.priceOverride ?? cacheReadPrice(w.firstModel)) / 1e6; }
  }

  // 6. reject / error / passthrough to coordinators
  for (const r of log) {
    if (r.decision === "reject") mk(r.agent).rejects++;
    if (r.ev === "error") mk(r.agent).errors++;
    if ((r.ev === "passthrough" || r.decision === "passthrough") && isCoord.has(r.agent)) mk(r.agent).passthrough_to_coordinator++;
  }

  // totals
  const rows = Object.values(per);
  const sum = (f: (p: any) => number) => rows.reduce((s, p) => s + f(p), 0);
  const dstat = (a: number[], limMs: number) => ({ n: a.length, p50_s: pct(a, 50), p95_s: pct(a, 95), max_s: a.length ? Math.max(...a) : null, over_limit: a.filter((d) => d * 1000 > limMs + o.tickMs).length });
  const total = {
    wakes: sum((p) => p.wakes), coordinators: coords.length, wakes_per_coordinator_hour: hours > 0 && coords.length ? +(sum((p) => p.wakes) / hours / coords.length).toFixed(3) : 0,
    would_save: { batches: sum((p) => p.would_save.batches), items: sum((p) => p.would_save.items), caused_wakes: sum((p) => p.would_save.caused_wakes), saved_wakes: sum((p) => p.would_save.saved_wakes), saved_cache_read_tokens: sum((p) => p.would_save.saved_cache_read_tokens), saved_usd: +sum((p) => p.would_save.saved_usd).toFixed(4) },
    delay: { batch: dstat(delays.batch, BATCH_WAIT_MS), fyi: dstat(delays.fyi, FYI_MAX_MS) },
    safety: { bypass_held: sum((p) => p.safety.bypass_held.length), fyi_asks: sum((p) => p.safety.fyi_asks.length), missing_items: sum((p) => p.safety.missing_items.length) },
    leak: { direct_nonurgent_sends: sum((p) => p.leak.direct_nonurgent_sends), count: sum((p) => p.leak.count), share: sum((p) => p.leak.direct_nonurgent_sends) ? +(sum((p) => p.leak.count) / sum((p) => p.leak.direct_nonurgent_sends)).toFixed(4) : null, leaked: rows.flatMap((p) => p.leak.leaked), wakes: sum((p) => p.leak.wakes), usd: +sum((p) => p.leak.usd).toFixed(4) },
    unknown_events, rejects: sum((p) => p.rejects), errors: sum((p) => p.errors), passthrough_to_coordinator: sum((p) => p.passthrough_to_coordinator),
  };
  for (const p of rows) { delete p._d; p.would_save.saved_usd = +p.would_save.saved_usd.toFixed(4); p.leak.usd = +p.leak.usd.toFixed(4); }
  // cleanup events (the revert): in shadow every dual-write copy must be out of inbox/, so `left` above 0 is a safety failure
  const strs = (v: unknown) => (Array.isArray(v) ? v.map(String) : []);
  const num0 = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  const cleanupEvents = log.filter((r) => r.ev === "cleanup").map((r) => ({
    at: iso(r.at), why: String(r.raw.why ?? ""), mode: String(r.raw.mode ?? ""), unmarked: num0(r.raw.unmarked), moved: num0(r.raw.moved), rejected: num0(r.raw.rejected), left: num0(r.raw.left),
    keys: strs(r.raw.keys), moved_keys: strs(r.raw.moved_keys), rejected_keys: strs(r.raw.rejected_keys),
  }));
  // in live mode the files are real undelivered messages and `left` is expected (README); only other modes must leave nothing
  const cleanupFailed = cleanupEvents.filter((c) => c.left > 0 && c.mode !== "live");
  const cleanup = { events: cleanupEvents, left: cleanupEvents.reduce((s, c) => s + c.left, 0), safety_failures: cleanupFailed.length };
  if (cleanupFailed.length) failures.push(`${cleanupFailed.length} cleanup event(s) left ${cleanupFailed.reduce((s, c) => s + c.left, 0)} drop-box file(s) after a disable`);
  if (total.safety.bypass_held) failures.push(`${total.safety.bypass_held} bypass item(s) held or digested`);
  if (total.delay.batch.over_limit) failures.push(`${total.delay.batch.over_limit} batch item(s) over 120 s + tick`);
  if (total.delay.fyi.over_limit) failures.push(`${total.delay.fyi.over_limit} FYI item(s) over 50 min + tick`);
  if (total.rejects) failures.push(`${total.rejects} reject(s)`);
  if (total.errors) failures.push(`${total.errors} error event(s)`);
  if (total.passthrough_to_coordinator) failures.push(`${total.passthrough_to_coordinator} passthrough(s) to coordinators`);
  return { since: iso(o.since), until: iso(o.until), hours: +hours.toFixed(3), per_agent: rows.sort((a, b) => a.agent.localeCompare(b.agent)), total, cleanup, pass: failures.length === 0, failures };
}

function text(r: Report): string {
  const L: string[] = [];
  const f = (n: number | null) => (n === null ? "-" : n.toFixed(1));
  L.push(`l58-replay ${r.since} .. ${r.until} (${r.hours} h)`);
  for (const p of [...r.per_agent, { ...r.total, agent: "TOTAL" } as any]) {
    L.push(`\n${p.agent}`);
    if (p.agent !== "TOTAL") L.push(`  wakes ${p.wakes} (${p.wakes_per_hour}/h)`); else L.push(`  wakes ${p.wakes} (${p.wakes_per_coordinator_hour}/coordinator-hour)`);
    const s = p.would_save; L.push(`  would save: ${s.saved_wakes} wakes of ${s.caused_wakes} caused by ${s.items} items in ${s.batches} prompts; ${s.saved_cache_read_tokens} cache-read tokens, $${s.saved_usd}`);
    for (const k of ["batch", "fyi"]) { const d = p.delay[k]; L.push(`  delay ${k}: n ${d.n}, p50 ${f(d.p50_s)} s, p95 ${f(d.p95_s)} s, over limit ${d.over_limit}`); }
    const sf = p.safety;
    const n = (v: any) => (Array.isArray(v) ? v.length : v);
    L.push(`  safety: bypass held ${n(sf.bypass_held)}, fyi asks (for a human) ${n(sf.fyi_asks)}, items not found ${n(sf.missing_items)}`);
    L.push(`  leak: ${p.leak.count} of ${p.leak.direct_nonurgent_sends} direct non-urgent sends have no drop-box copy (share ${p.leak.share === null ? "-" : p.leak.share}); ${p.leak.wakes} direct wakes, $${p.leak.usd}`);
    if (p.agent === "TOTAL") for (const m of p.leak.leaked) L.push(`  LEAKED ${m.from} -> ${m.to} @ ${m.at}: ${m.text}`);
    L.push(`  reject ${p.rejects}, error ${p.errors}, passthrough to coordinators ${p.passthrough_to_coordinator}`);
    if (Array.isArray(sf.bypass_held)) for (const b of sf.bypass_held) L.push(`  BYPASS HELD ${b.key} (${b.why})`);
    if (Array.isArray(sf.fyi_asks)) for (const b of sf.fyi_asks) L.push(`  FYI ASKS? ${b.key} [${b.matched}] ${b.text}`);
  }
  for (const c of r.cleanup.events) L.push(`\ncleanup @ ${c.at} (${c.why}, ${c.mode}): unmarked ${c.unmarked}, moved ${c.moved}, rejected ${c.rejected}, left ${c.left}${c.left > 0 && c.mode !== "live" ? "  SAFETY FAILURE" : ""}`);
  const ue = Object.entries(r.total.unknown_events);
  if (ue.length) L.push(`\nunknown events ignored: ${ue.map(([k, v]) => `${k} x${v}`).join(", ")}`);
  L.push(r.pass ? "\nPASS" : `\nFAIL: ${r.failures.join("; ")}`);
  return L.join("\n");
}

function main() {
  try {
    const o = parseArgs(process.argv.slice(2));
    const r = analyse(o);
    process.stdout.write((o.json ? JSON.stringify(r, null, 2) : text(r)) + "\n");
    process.exit(r.pass ? 0 : 1);
  } catch (e) {
    if (e instanceof BadInput) { process.stderr.write(`l58-replay: ${e.message}\n`); process.exit(2); }
    throw e;
  }
}
if (process.argv[1] && import.meta.url === new URL(`file://${path.resolve(process.argv[1])}`).href) main();
