// ens CLI: argument parsing, exit codes, nothing else.
import { isatty } from "node:tty";
import { itemIdsSeen, nextItemId, buildLine, crossCheck, endCheck, runDataRules, CODE_ONLY, eventHelp, legacyIds, startCheck, isObj, tooDeep, lineTooLong, parseTs, quote, validateEvent, ownerItemRules, waitFilePaths, waitLedgers, waitPins } from "./src/events.ts";
import { reduce } from "./src/reduce.ts";
import type { State } from "./src/reduce.ts";
import { check, filesToStat, needsPins } from "./src/check.ts";
import type { Facts } from "./src/check.ts";
import { board } from "./src/board.ts";
import { focus, rankText, score } from "./src/priority.ts";
import { alarmSet, nextDeadline } from "./src/alarms.ts";
import { loadTree, neglectOverrides } from "./src/tree.ts";
import type { Tree } from "./src/tree.ts";
import { inGoalTree, ledgerUsesOwnership, needsState, prioCheck } from "./src/prio-rules.ts";
import { AppendRefused, LedgerError, appendLine, confined, hashConfined, initLedger, ignoreAnchor, anchorNote, readCostState, nowIso, prioMode, readConfig, readLines, readOther, readPayload, readPinsFile, requireLedger, statFile, treeIo, verifyLedger, writeBoard } from "./src/ledger.ts";

const USAGE = `usage:
  ens append <Event> '<json d>' [--by lead|backend|backend:<goal>]
  ens append <Event> --file <path> [--by ...]   (d from a file; or '-' / piped stdin: d from stdin; at most 64 KiB)
  ens init   (creates the empty ledger and its anchor; only when the ledger is missing)
  ens verify [--json]   (checks the ledger against .ledger-anchor; exit 4 on a mismatch)
  ens state [--json]
  ens check [--json] [--run-minutes N] [--unsent-minutes N] [--since <ISO time of the previous check>]
  ens board [--write]
  ens rank [--json]
  ens focus --agent <leader|backend|backend:Gn>
  ens next-deadline [--json]
  ens append --help | ens append <Event> --help   (events, writers, fields)
  common: [--dir <path>]   (else $ENS_DIR; there is no fallback to the current directory)`;

const COMMANDS = ["append", "init", "verify", "state", "check", "board", "rank", "next-deadline", "focus"];

class Usage extends Error {}

function parse(argv: string[], valued: string[], flags: string[]) {
  const pos: string[] = [];
  const opt: { [k: string]: string | true } = Object.create(null);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const k = a.slice(2);
      if (valued.includes(k)) {
        const v = argv[++i];
        if (v === undefined) throw new Usage(`--${k} needs a value`);
        opt[k] = v;
      } else if (flags.includes(k)) opt[k] = true;
      else throw new Usage(`unknown option ${quote(a)}`);
    } else pos.push(a);
  }
  return { pos, opt };
}

function out(s: string) { process.stdout.write(s.endsWith("\n") ? s : s + "\n"); }

function summary(s: State): string {
  const count = (vals: { state: string }[]) => {
    const c: { [k: string]: number } = {};
    for (const v of vals) c[v.state] = (c[v.state] ?? 0) + 1;
    const e = Object.entries(c);
    return e.length ? e.map(([k, n]) => `${k}=${n}`).join(" ") : "none";
  };
  const open = Object.values(s.runs).filter((r) => r.open).map((r) => r.key);
  return [
    `lines: ${s.lines}`,
    `goals: ${count(Object.values(s.goals))}`,
    `tasks: ${count(Object.values(s.tasks))}`,
    `runs open: ${open.length ? open.join(" ") : "none"}`,
    `items: ${count(Object.values(s.items))}`,
    `holds: ${Object.keys(s.holds).join(" ") || "none"}`,
    `commands pending: ${s.commands.filter((c) => c.pending).length}`,
    `backend last: ${s.backend.lastTs ?? "never"}`,
    `bad lines: ${s.bad.length}`,
  ].join("\n");
}

/** The other ledgers a state needs: the sub-ledgers of its program goals, and the ledgers its item waits point at. */
function otherLedgers(dir: string, state: State, cfg: ReturnType<typeof readConfig>, retry = true): { tree?: Tree; remote?: { [ledger: string]: State | null } } {
  const out: { tree?: Tree; remote?: { [ledger: string]: State | null } } = {};
  if (Object.values(state.goals).some((g) => g.kind === "program" && g.state === "open")) {
    const io = treeIo(dir, cfg);
    out.tree = loadTree(state, io, [io.real(dir)], retry);
  }
  const ledgers = new Set<string>();
  for (const t of Object.values(state.tasks)) if (t.state === "waiting") for (const l of waitLedgers(t.wait)) ledgers.add(l);
  if (ledgers.size > 0) {
    out.remote = Object.create(null);
    for (const l of ledgers) { const lines = readOther(dir, l, cfg); out.remote![l] = lines ? reduce(lines) : null; }
  }
  return out;
}

const needsOthers = (state: State) =>
  Object.values(state.goals).some((g) => g.kind === "program" && g.state === "open") ||
  Object.values(state.tasks).some((t) => t.state === "waiting" && waitLedgers(t.wait).length > 0);

/** The ledger's prioritizer setting. A config that cannot be read counts as missing here: the setting must never make a command fail. */
function modeOf(dir: string, cfg: ReturnType<typeof readConfig>) {
  if (cfg) return prioMode(cfg);
  try { return prioMode(readConfig(dir)); } catch { return prioMode(null); }
}

function load(dir: string, runMinutes?: number, unsentMinutes?: number, since?: number, retry = false) {
  requireLedger(dir);
  const state = reduce(readLines(dir));
  const files: { [k: string]: number | null } = Object.create(null);
  const paths = filesToStat(state);
  const cfg = paths.length > 0 || needsPins(state) || state.prio.used || needsOthers(state) ? readConfig(dir) : null;
  for (const p of paths) files[p] = statFile(dir, p, cfg);
  const facts: Facts = { now: nowIso(), runMinutes, unsentMinutes, files, pins: needsPins(state) ? readPinsFile(cfg) : null, pinsPath: cfg?.pins, tauHours: cfg?.tau_hours, prioritizer: modeOf(dir, cfg), since, ...otherLedgers(dir, state, cfg, retry) };
  return { state, facts, anomalies: check(state, facts) };
}

function main(argv: string[]): number {
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === "--help" || cmd === "-h") { out(USAGE); return cmd ? 0 : 2; }
  if (cmd === "append" && rest.some((a) => a === "--help" || a === "-h")) {
    const name = rest.find((a) => !a.startsWith("-"));
    const h = eventHelp(name);
    if (h === null) throw new Usage(`unknown event ${quote(name)}; run 'ens append --help' for the list`);
    out(h);
    return 0;
  }
  const { pos, opt } = parse(rest, ["dir", "by", "file", "run-minutes", "unsent-minutes", "agent", "since"], ["json", "write"]);
  if (!COMMANDS.includes(cmd)) throw new Usage(`unknown command ${quote(cmd)}`);
  const envDir = process.env.ENS_DIR;
  if (typeof opt.dir !== "string" && !envDir) throw new LedgerError(`ENS_DIR is not set (refusing to use the current directory ${process.cwd()}); set ENS_DIR or pass --dir <path>`);
  const dir = typeof opt.dir === "string" ? opt.dir : (envDir as string);

  switch (cmd) {
    case "init": {
      const r = initLedger(dir);
      out(r.created ? `ens: created ${r.path}` : `ens: ledger already exists at ${r.path}; nothing changed`);
      const ig = ignoreAnchor(dir);
      if (ig) process.stderr.write(`ens: ${ig}\n`);
      return 0;
    }
    case "verify": {
      const v = verifyLedger(dir);
      const an = anchorNote(dir);
      if (an) process.stderr.write(`ens: warning: ${an}\n`);
      if (opt.json) out(JSON.stringify(v));
      else if (v.status === "ok") out(`ok: ${v.lines} lines match the anchor`);
      else if (v.status === "unanchored") out(`ok: no anchor yet (${v.lines} lines); the next append seeds it from the ledger as it is`);
      else out(`TAMPERED ${v.kind}: ${v.detail} (first bad line ${v.first_bad_line || "unknown"})`);
      return v.status === "tampered" ? 4 : 0;
    }
    case "append": {
      const fromFile = typeof opt.file === "string";
      if (pos.length < 1 || pos.length > 2) throw new Usage("append takes <Event> and one payload: '<json d>', --file <path>, or '-' for stdin");
      if (fromFile && pos.length === 2) return reject("payload: give exactly one of '<json d>', --file <path> and '-' (stdin)");
      if (!fromFile && pos.length === 1 && isatty(0)) throw new Usage("append needs a payload: '<json d>', --file <path>, or '-' with d piped on stdin");
      let text: string;
      if (fromFile || pos.length === 1 || pos[1] === "-") {
        try { text = readPayload(fromFile ? (opt.file as string) : null); } catch (e) {
          if (e instanceof AppendRefused) return reject(e.message);
          throw e;
        }
      } else text = pos[1];
      pos[1] = text;
      const by = typeof opt.by === "string" ? opt.by : "backend";
      let d: unknown;
      try { d = JSON.parse(pos[1]); } catch { return reject(`d: not valid JSON: ${quote(pos[1])}`); }
      if (tooDeep(d)) return reject("d: nested too deeply (at most 32 levels)");
      let ids: ReturnType<typeof legacyIds> | undefined;
      // OwnerItemQueued without d.item: the tool allocates the id under the lock; validate the rest with a stand-in.
      const allocate = pos[0] === "OwnerItemQueued" && isObj(d) && !Object.prototype.hasOwnProperty.call(d, "item");
      const err = validateEvent(by, pos[0], allocate ? { ...(d as object), item: "I0" } : d, false, () => (ids ??= legacyIds(readLines(dir))));
      if (err) return reject(err);
      if (!isObj(d)) return reject("d: must be a JSON object");
      const forLedger = isObj(d.for) ? [String(d.for.ledger)] : [];
      const needCfg = waitFilePaths(d.on).some((p) => p.startsWith("/")) || waitPins(d.on).length > 0 || waitLedgers(d.on).length > 0 || forLedger.length > 0;
      const sessionRun = pos[0] === "RunEnded" && typeof d.session === "string";
      const hashedPaths = pos[0] === "TaskStarted" && (typeof d.skill === "string" || typeof d.brief === "string");
      const cfg = needCfg || pos[0] === "OwnerItemQueued" || pos[0] === "TaskStarted" || pos[0] === "RunEnded" ? readConfig(dir) : null;
      const mode = prioMode(cfg);
      if (mode !== "off") {
        const rules: string[] = [];
        const r1 = ownerItemRules(pos[0], d);
        if (r1) rules.push(r1);
        rules.push(...runDataRules(pos[0], d));
        if (rules.length > 0 && mode === "enforce") return reject(rules[0]);
        for (const rule of rules) process.stderr.write(`ens: warning: ${rule} (the line is written; set "prioritizer":"enforce" in ens.config.json to reject it)\n`);
      }
      for (const p of waitFilePaths(d.on)) {
        if (!confined(dir, p, cfg)) return reject(`d.on.file: must stay inside ENS_DIR or a root listed in ENS_DIR/ens.config.json, got ${quote(p)}`);
      }
      for (const p of [...waitLedgers(d.on), ...forLedger]) {
        if (!confined(dir, p, cfg)) return reject(`ledger: ${quote(p)} must lie inside ENS_DIR or a root listed in ENS_DIR/ens.config.json`);
      }
      if (waitPins(d.on).length > 0 && !cfg?.pins) return reject('d.on.pin: needs ENS_DIR/ens.config.json with {"pins":"<abs path of the pins file>"}; the file is missing or has no "pins"');
      if (hashedPaths) {
        // The tool computes the hash of each named file; a hash the caller gave must agree.
        try {
          for (const k of ["skill", "brief"]) {
            if (typeof d[k] !== "string") continue;
            const h = hashConfined(dir, d[k], cfg, k);
            if (Object.prototype.hasOwnProperty.call(d, `${k}_hash`) && d[`${k}_hash`] !== h) return reject(`d.${k}_hash: does not match the sha256 of ${quote(d[k])} (${h}); leave it out and the tool writes it`);
            d[`${k}_hash`] = h;
          }
        } catch (e) {
          if (e instanceof AppendRefused) return reject(e.message);
          throw e;
        }
      }
      const cross = crossCheck(pos[0], d, readLines(dir));
      if (cross) return reject(cross);
      const start = startCheck(pos[0], d, readLines(dir));
      if (start) return reject(start);
      const end = endCheck(pos[0], d, readLines(dir));
      if (end) return reject(end);
      if (sessionRun) {
        // Before the lock: the numbers come from the transcript, never from the caller. A transcript problem never fails the append.
        for (const f of CODE_ONLY.RunEnded) delete d[f];
        const nums = readCostState(cfg, String(d.session));
        if (nums) Object.assign(d, nums);
        else {
          d.cost_missing = true;
          process.stderr.write(`ens: warning: no cost-state line for session ${quote(d.session)} (no transcript root, no file, or no cost line); cost_missing is set\n`);
        }
      }
      const need = needsState(by, pos[0], d);
      if (need !== "no") {
        const all = readLines(dir);
        if (need === "yes" || ledgerUsesOwnership(all)) {
          const st0 = reduce(all);
          const pr = prioCheck(by, pos[0], d, st0);
          if (pr) return reject(pr);
          if (pos[0] === "OwnerItemQueued" && isObj(d.for)) {
            // d.for.ledger must be the program goal's sub-ledger or one below it in the tree (compared by realpath).
            const io = treeIo(dir, cfg);
            const tree = loadTree(st0, io, [io.real(dir)], false);
            if (!inGoalTree(tree, String(d.goal), String(d.for.ledger), io.real)) return reject(`d.for.ledger: ${quote(d.for.ledger)} is not the ledger of ${d.goal} or one below it in its ledger tree`);
          }
        }
      }
      if (pos[0] === "GoalAdded" && d.kind === "program") {
        const pcfg = readConfig(dir);
        if (!confined(dir, String(d.ledger), pcfg)) return reject(`d.ledger: must lie inside ENS_DIR or a root listed in ENS_DIR/ens.config.json, got ${quote(d.ledger)}`);
      }
      const dd = d;
      const build = (lines: string[]) => {
        let item = dd.item;
        if (pos[0] === "OwnerItemQueued") {
          // Under the lock: an id is used once (always enforced), and a missing one is the next free id.
          const seen = itemIdsSeen(lines);
          if (allocate) item = nextItemId(seen);
          else if (typeof item === "string" && seen.has(item)) throw new AppendRefused(`d.item: ${quote(item)} is already in the ledger; an item id is used once, the next free id is ${nextItemId(seen)} (or leave d.item out and use the id ens prints)`);
        }
        if (sessionRun && lines.some((raw) => { try { const o = JSON.parse(raw); return o?.ev === "RunEnded" && o?.d?.session === dd.session; } catch { return false; } })) dd.session_shared = true;
        const line = buildLine(nowIso(), by, pos[0], allocate ? { item, ...dd } : dd);
        if (lineTooLong(line)) throw new AppendRefused("line: longer than 16 KiB; shorten the text fields");
        return line;
      };
      let line: string;
      const info = { path: "", n: 0 };
      try {
        line = appendLine(dir, pos[0] === "OwnerItemQueued" || sessionRun ? build : build([]), () => {
          const { state, facts, anomalies } = load(dir);
          writeBoard(dir, board(state, anomalies, facts.now, facts.prioritizer === "enforce", facts.tree, facts.tauHours));
        }, { create: false, info });
      } catch (e) {
        if (e instanceof AppendRefused) return reject(e.message);
        throw e;
      }
      out(line);
      process.stderr.write(`ens: wrote ${info.path} line ${info.n}\n`);
      return 0;
    }
    case "state": {
      const { state } = load(dir);
      out(opt.json ? JSON.stringify(state) : summary(state));
      return 0;
    }
    case "check": {
      let rm: number | undefined;
      if (typeof opt["run-minutes"] === "string") {
        rm = Number(opt["run-minutes"]);
        if (!Number.isFinite(rm) || rm <= 0) throw new Usage("--run-minutes needs a positive number");
      }
      let um: number | undefined;
      if (typeof opt["unsent-minutes"] === "string") {
        um = Number(opt["unsent-minutes"]);
        if (!Number.isFinite(um) || um <= 0) throw new Usage("--unsent-minutes needs a positive number");
      }
      let since: number | undefined;
      if (typeof opt.since === "string") {
        const t = parseTs(opt.since);
        if (t === null) throw new Usage("--since needs an ISO time with offset, the time of the previous check");
        since = t;
      }
      const { anomalies } = load(dir, rm, um, since, true);
      const an = anchorNote(dir);
      if (an) process.stderr.write(`ens: warning: ${an}\n`);
      if (opt.json) out(JSON.stringify(anomalies));
      else for (const a of anomalies) out(`${a.severity} ${a.code} ${a.subject} ${a.detail}`);
      return anomalies.some((a) => a.severity === "error") ? 1 : 0;
    }
    case "board": {
      const { state, facts, anomalies } = load(dir);
      const text = board(state, anomalies, facts.now, facts.prioritizer === "enforce", facts.tree, facts.tauHours);
      if (opt.write) writeBoard(dir, text);
      else out(text);
      return 0;
    }
    case "rank": {
      requireLedger(dir);
      const st = reduce(readLines(dir));
      const cfg = readConfig(dir);
      const now = nowIso();
      const tree = otherLedgers(dir, st, cfg, false).tree;
      const rk = score(st, now, { tauHours: cfg?.tau_hours, neglectHours: tree ? neglectOverrides(st, tree, parseTs(now) ?? 0) : undefined });
      out(opt.json ? JSON.stringify(rk) : rankText(rk, tree, now));
      return 0;
    }
    case "next-deadline": {
      requireLedger(dir);
      const st = reduce(readLines(dir));
      const cfg = readConfig(dir);
      const o = otherLedgers(dir, st, cfg);
      const nd = nextDeadline(st, nowIso(), { tauHours: cfg?.tau_hours, tree: o.tree, remote: o.remote, prioritizer: modeOf(dir, cfg) });
      out(opt.json ? JSON.stringify(nd) : nd.at ? `${nd.at} ${nd.why}` : "none");
      return 0;
    }
    case "focus": {
      if (typeof opt.agent !== "string") throw new Usage("focus needs --agent <leader|backend|backend:Gn>");
      requireLedger(dir);
      const st = reduce(readLines(dir));
      const cfg = readConfig(dir);
      const now = nowIso();
      const tree = otherLedgers(dir, st, cfg, false).tree;
      const alarmOf: { [g: string]: string } = {};
      const ownerBound: string[] = [];
      if (st.prio.used) {
        for (const a of alarmSet(st, now, { tauHours: cfg?.tau_hours, tree, prioritizer: modeOf(dir, cfg) }).alarms) {
          if (a.goal && !alarmOf[a.goal]) alarmOf[a.goal] = a.code;
          if (a.code === "lowered-under-alarm") ownerBound.push(`${a.subject}: ${a.detail}`);
        }
      }
      const lines = focus(st, opt.agent, now, { tauHours: cfg?.tau_hours, neglectHours: tree ? neglectOverrides(st, tree, parseTs(now) ?? 0) : undefined, tree, alarmOf, ownerBound });
      if (!lines) throw new Usage(`--agent must be leader, backend or backend:<goal> like backend:G3, got ${quote(opt.agent)}`);
      out(lines.join("\n"));
      return 0;
    }
    default:
      throw new Usage(`unknown command ${quote(cmd)}`);
  }
}

function reject(msg: string): number {
  process.stderr.write(`ens: rejected: ${msg}\n`);
  return 2;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (e) {
  if (e instanceof Usage) {
    process.stderr.write(`ens: ${e.message}\n${USAGE}\n`);
    process.exitCode = 2;
  } else if (e instanceof LedgerError) {
    process.stderr.write(`ens: ${e.message}\n`);
    process.exitCode = 3;
  } else {
    process.stderr.write(`ens: internal error: ${quote((e as Error)?.message ?? e)}\n`);
    process.exitCode = 3;
  }
}
