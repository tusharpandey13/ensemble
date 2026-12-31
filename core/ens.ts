// ens CLI: argument parsing, exit codes, nothing else.
import { INGESTED, RE_UUID, TASK_CLASSES, itemIdsSeen, nextItemId, buildLine, crossCheck, endCheck, runDataRules, CODE_ONLY, eventHelp, legacyIds, startCheck, isObj, tooDeep, lineTooLong, parseTs, quote, validateEvent, ownerItemRules, ownerCardRule, waitFilePaths, waitLedgers, waitPins } from "./src/events.ts";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { digest, digestText, summarize } from "./src/digest.ts";
import type { Cursor } from "./src/digest.ts";
import { isSeat, reduce } from "./src/reduce.ts";
import type { Run, State } from "./src/reduce.ts";
import { check, filesToStat, needsPins } from "./src/check.ts";
import { LIFT_RUNS, startOverBudget } from "./src/budget.ts";
import type { Facts } from "./src/check.ts";
import { board } from "./src/board.ts";
import { busEvents, parseSend } from "./src/bus.ts";
import type { BusSend } from "./src/bus.ts";
import { handoffSizes } from "./src/handoff.ts";
import { HANDOFF_DOC_CAP, buildHandoff, composeHandoff } from "./src/handoff-doc.ts";
import { reworkLoops } from "./src/budget.ts";
import { status, statusText } from "./src/status.ts";
import { focus, goalOfTask, rankText, score } from "./src/priority.ts";
import { alarmSet, nextDeadline } from "./src/alarms.ts";
import { AGENT_STATUSES, wakes } from "./src/wakes.ts";
import type { Agents } from "./src/wakes.ts";
import { seats } from "./src/wakes.ts";
import { loadTree, neglectOverrides } from "./src/tree.ts";
import type { Tree } from "./src/tree.ts";
import { inGoalTree, ledgerUsesOwnership, needsState, prioCheck } from "./src/prio-rules.ts";
import { AppendRefused, LedgerError, logRefusal, NothingToWrite, appendLine, readConfinedText, readLineageLog, readResultFile, saveLineageCursor, confined, hashConfined, initLedger, ignoreAnchor, anchorNote, readActiveText, briefHashDiffers, readCostState, readFloors, nowIso, parseNow, prioMode, modelMode, cardsMode, classRecordingMode, retiresRecordingMode, budgetRecordingMode, readConfig, readLines, readOther, readPayload, readPinsFile, replaceFile, requireLedger, sealTarget, statFile, treeIo, verifyLedger, writeBoard } from "./src/ledger.ts";
import type { SeatHandoff as SeatHandoffArg } from "./src/lineage.ts";
import { redactSecrets } from "./src/secrets.ts";
import { hostLimit, runChange } from "./src/change.ts";
import { CONTROL, SEAT_CAP, SEED_CAP, SEED_LEDGER_LINES, composeSeatSeed, composeSeed, hasStarted, lineageCross, lineageRows, lineageShow, openRequests, skillName, splitLineage, startedLine } from "./src/lineage.ts";
import { REASON_MAX, missingRunFields, modelPolicyBreach, modelReport, reasonOk, modelReportText, policyHint } from "./src/models.ts";
import { ARMS, AlreadySealed, MARKER, RE_PLANTED_ITEM, decide, fill, findSeal, insertion, parseActive, runOk, scopesActive, seals, sha256, startSealCheck, taskOk } from "./src/seal.ts";

const USAGE = `usage:
  ens append <Event> '<json d>' [--by lead|backend|backend:<goal>]
  ens append <Event> --file <path> [--by ...]   (d from a file; or '-' / piped stdin: d from stdin; at most 64 KiB)
  ens seal-brief <task>/<run> --class <c> --model <m> --brief <path> [--model-reason <text>] [--skill <path>] [--planted <item> --arm <champion|challenger|none>]
  ens init  (creates the empty ledger and its anchor; only when the ledger is missing)
  ens verify [--json] [--full] [--full-every <minutes>]   (checks the ledger against .ledger-anchor; exit 4 on a mismatch)
  ens state [--json]
  ens seat [<role|goal>] [--json]   (who holds each goal's seat: [{goal,role,agent,run,status,source}]; read-only)
  ens handoff <agent-id|role|goal> [--max-bytes N] [--now <epoch s | ISO time with offset>] [--json]   (a seat handoff from the ledger alone, at most 8 KiB; exit 2 for an unknown agent; read-only)
  ens check [--json] [--run-minutes N] [--unsent-minutes N] [--since <ISO time of the previous check>]
  ens board [--write]
  ens status [--json]   (one screen, at most 20 lines: goals, running runs, owner items, holds, check errors, last outcome; read-only)
  ens report models [--since <ISO time with offset>] [--json]   (runs per task_class x model family, from the ledger; read-only)
  ens rank [--json]
  ens focus --agent <leader|backend|backend:Gn>
  ens next-deadline [--json]
  ens wakes [--json] [--now <epoch s | ISO time with offset>] [--agents - | --agents-file <path>]   (the open reasons to wake an agent; read-only; "hold" while verify fails)
  ens digest --since <line n | cursor file> [--json] [--max <k>]   (the lines after line n, with counts and ids; read-only; {"new":0} when nothing is new)
  ens lineage set <task>/<run> [--tokens N] [--wall-minutes N] [--turns N] [--defer-minutes N] [--action respawn|compact] [--by ...]
  ens lineage show <task>/<run> [--json]   |   ens lineage requests [--since <ledger line>] [--json]
  ens respawn <task>/<run> [--traits <id>|none] --why TEXT | ens pause-clear <task>/<run> [--why TEXT] | ens resume-clear <task>/<run> [--unpark] | ens kill <task>/<run> --why TEXT
  ens seed <task>/<run> --instance <n> [--handoff <path>]   (the start prompt on stdout, at most 96 KiB; --handoff only for a seat run)
  ens ingest-lineage   (reads ens.config.json "lineage_log" into the ledger; prints {ingested, skipped, bad})
  ens change alloc <to> | add <abs-json> | note <abs-file> | go <abs-json> | check   (CH records through the install's changes tool; add refuses go lines, go checks the coordinator's release)
  ens change ship merge CH-ID BRANCH SHA | ship revert CH-ID SHA (runs the install's ship tool after checking the changes record)
  ens ingest-bus <sends.jsonl>   (bus sends, one JSON per line {id,ts,from,to,type,text,re?,goal?,task?,due?}, into Owed / Settled events; prints {owed, settled, bad})
  ens append --help | ens append <Event> --help   (events, writers, fields)
  common: [--dir <path>]   (else $ENS_DIR; there is no fallback to the current directory)`;

const COMMANDS = ["append", "seal-brief", "init", "verify", "state", "check", "board", "status", "report", "rank", "next-deadline", "wakes", "digest", "focus", "lineage", "respawn", "pause-clear", "resume-clear", "kill", "seed", "ingest-lineage", "ingest-bus", "seat", "handoff", "change"];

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

/** Open seat runs whose brief `ens seed` would now refuse, by run key, with the reason. Matching briefs and runs without a brief_hash are left out. */
function badSeatBriefs(dir: string, state: State, cfg: ReturnType<typeof readConfig>): { [run: string]: string } {
  const out: { [run: string]: string } = Object.create(null);
  const open = Object.values(state.runs).filter((r) => r.open && isSeat(r) && r.brief !== undefined && r.brief_hash !== undefined);
  if (open.length === 0) return out;
  let c = cfg;
  if (!c) try { c = readConfig(dir); } catch { /* a brief inside ENS_DIR reads without a config */ }
  for (const r of open) {
    const file = path.resolve(dir, r.brief!);
    try {
      if (briefHashDiffers(r.brief_hash, readConfinedText(dir, r.brief!, c, "brief").sha256)) out[r.key] = `brief ${file} changed after TaskStarted recorded it`;
    } catch (e) {
      out[r.key] = `brief ${file} is missing or unreadable (${String((e as Error)?.message ?? e).slice(0, 300)})`;
    }
  }
  return out;
}

function load(dir: string, runMinutes?: number, unsentMinutes?: number, since?: number, retry = false, nowMs?: number) {
  requireLedger(dir);
  const lines = readLines(dir);
  const state = reduce(lines);
  const files: { [k: string]: number | null } = Object.create(null);
  const paths = filesToStat(state);
  const cfg = paths.length > 0 || needsPins(state) || state.prio.used || needsOthers(state) ? readConfig(dir) : null;
  for (const p of paths) files[p] = statFile(dir, p, cfg);
  let handoffs: { [p: string]: number } = {};
  try { handoffs = handoffSizes(dir, (cfg ?? readConfig(dir))?.roots ?? []); } catch { handoffs = handoffSizes(dir, []); }
  let checksOff: string[] = [];
  try { checksOff = (cfg ?? readConfig(dir))?.checks_off ?? []; } catch (e) { if (e instanceof LedgerError && /checks_off/.test(e.message)) throw e; } // a bad checks_off fails closed; other config errors are not this path's to raise
  const facts: Facts = { checksOff, handoffs, briefs: badSeatBriefs(dir, state, cfg), now: nowMs === undefined ? nowIso() : nowIso(new Date(nowMs)), runMinutes, unsentMinutes, files, pins: needsPins(state) ? readPinsFile(cfg) : null, pinsPath: cfg?.pins, tauHours: cfg?.tau_hours, cmdExpiryH: cfg?.cmd_expiry_h, prioritizer: modeOf(dir, cfg), since, ...otherLedgers(dir, state, cfg, retry) };
  return { lines, state, facts, anomalies: check(state, facts) };
}

let limit: { max: number | null } | undefined;
/** The board with what only this install and config know. `max_workers` is read once, so a bad value warns once. */
function renderBoard(state: State, anomalies: ReturnType<typeof check>, facts: Facts): string {
  if (!limit) {
    const l = hostLimit();
    if (l.bad) process.stderr.write("ens: warning: max_workers in ens.install.json is not a whole number of at least 1; ignored\n");
    limit = { max: l.max };
  }
  return board(state, anomalies, facts.now, facts.prioritizer === "enforce", facts.tree, facts.tauHours, { cmdExpiryH: facts.cmdExpiryH, maxWorkers: limit.max });
}

/** `--agents -` (JSON on stdin) or `--agents-file <path>`: {"<agent id>": "running"|"idle"|"error"|"closed"|"archived"}. None given: null. */
function readAgents(opt: { [k: string]: string | true }): Agents | null {
  const viaStdin = opt.agents !== undefined, file = opt["agents-file"];
  if (viaStdin && opt.agents !== "-") throw new Usage("--agents takes '-' (JSON on stdin); use --agents-file <path> for a file");
  if (viaStdin && file !== undefined) throw new Usage("give --agents - or --agents-file, not both");
  if (!viaStdin && file === undefined) return null;
  let text: string;
  try {
    if (typeof file === "string") {
      const st = fs.statSync(file);
      if (!st.isFile() || st.size > 1 << 20) throw new Usage("--agents-file must be a regular file of at most 1 MiB");
      text = fs.readFileSync(file, "utf8");
    } else text = fs.readFileSync(0, "utf8");
  } catch (e) { if (e instanceof Usage) throw e; throw new Usage(`cannot read the agent statuses: ${(e as NodeJS.ErrnoException)?.code ?? "error"}`); }
  let o: unknown;
  try { o = JSON.parse(text); } catch { throw new Usage("the agent statuses are not valid JSON"); }
  if (!isObj(o)) throw new Usage('the agent statuses must be an object like {"<agent id>":"idle"}');
  const out: Agents = Object.create(null);
  for (const [k, v] of Object.entries(o)) {
    if (typeof v !== "string" || !AGENT_STATUSES.includes(v)) throw new Usage(`agent ${quote(k)}: status must be one of ${AGENT_STATUSES.join(", ")}`);
    out[k] = v as Agents[string];
  }
  return out;
}

/** The release version, from the VERSION file next to the real path of this file (checkout: one level up; installed copy: beside it). */
function version(): string {
  const here = path.dirname(fs.realpathSync(fileURLToPath(import.meta.url)));
  for (const f of [path.join(here, "VERSION"), path.join(here, "..", "VERSION")]) {
    try { return fs.readFileSync(f, "utf8").trim(); } catch { /* try the next */ }
  }
  return "unknown";
}

function main(argv: string[]): number {
  const [cmd, ...rest] = argv;
  if (cmd === "--version" || cmd === "-V") { out(`ens ${version()}`); return 0; }
  if (!cmd || cmd === "--help" || cmd === "-h") { out(USAGE); return cmd ? 0 : 2; }
  if (cmd === "append" && rest.some((a) => a === "--help" || a === "-h")) {
    const name = rest.find((a) => !a.startsWith("-"));
    const h = eventHelp(name);
    if (h === null) throw new Usage(`unknown event ${quote(name)}; run 'ens append --help' for the list`);
    out(h);
    return 0;
  }
  if (cmd === "change") return runChange(rest);
  const { pos, opt } = parse(rest, ["dir", "by", "file", "run-minutes", "unsent-minutes", "agent", "since", "class", "model", "brief", "skill", "planted", "arm", "agents", "agents-file", "full-every", "tokens", "wall-minutes", "turns", "defer-minutes", "action", "traits", "why", "instance", "now", "model-reason", "max", "max-bytes", "handoff"], ["json", "write", "full", "unpark"]);
  if (!COMMANDS.includes(cmd)) throw new Usage(`unknown command ${quote(cmd)}`);
  const envDir = process.env.ENS_DIR;
  if (typeof opt.dir !== "string" && !envDir) throw new LedgerError(`ENS_DIR is not set (refusing to use the current directory ${process.cwd()}); set ENS_DIR or pass --dir <path>`, "unset");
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
      const fe = typeof opt["full-every"] === "string" ? Number(opt["full-every"]) : undefined;
      if (fe !== undefined && !(Number.isInteger(fe) && fe >= 1)) throw new Usage("--full-every takes a whole number of minutes, at least 1");
      const clock = process.env.ENS_NOW; // tests only; a bad value falls back to the real clock here
      const clockMs = clock ? parseNow(clock) : null;
      const v = verifyLedger(dir, { full: opt.full === true, fullEvery: fe, nowSec: clockMs === null ? undefined : clockMs / 1000 });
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
      if (!fromFile && pos.length === 1) throw new Usage("append needs a payload: '<json d>', --file <path>, or '-' to read d from stdin");
      let text: string;
      if (fromFile || pos[1] === "-") {
        try { text = readPayload(fromFile && opt.file !== "-" ? (opt.file as string) : null); } catch (e) {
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
      if (pos[0] === "BriefSealed") return reject("BriefSealed: written only by 'ens seal-brief'");
      if (Object.values(INGESTED).includes(pos[0])) return reject(`${pos[0]}: written only by 'ens ingest-lineage'`);
      if (pos[0] === "TaskStarted" && isObj(d)) for (const f of CODE_ONLY.TaskStarted) if (Object.hasOwn(d, f)) return reject(`d.${f}: not allowed; the tool sets it (a caller cannot give it)`);
      const err = validateEvent(by, pos[0], allocate ? { ...(d as object), item: "I0" } : d, false, () => (ids ??= legacyIds(readLines(dir))));
      if (err) return reject(err);
      if (!isObj(d)) return reject("d: must be a JSON object");
      const forLedger = isObj(d.for) ? [String(d.for.ledger)] : [];
      const needCfg = waitFilePaths(d.on).some((p) => p.startsWith("/")) || waitPins(d.on).length > 0 || waitLedgers(d.on).length > 0 || forLedger.length > 0;
      const sessionRun = pos[0] === "RunEnded" && typeof d.session === "string";
      const hashedPaths = pos[0] === "TaskStarted" && (typeof d.skill === "string" || typeof d.brief === "string");
      const cfg = needCfg || pos[0] === "OwnerItemQueued" || pos[0] === "TaskAdded" || pos[0] === "TaskStarted" || pos[0] === "RunEnded" ? readConfig(dir) : null;
      const mode = prioMode(cfg);
      if (mode !== "off") {
        const rules: string[] = [];
        const r1 = ownerItemRules(pos[0], d);
        if (r1) rules.push(r1);
        rules.push(...runDataRules(pos[0], d, pos[0] === "RunEnded" ? readLines(dir) : []));
        if (rules.length > 0 && mode === "enforce") return reject(rules[0]);
        for (const rule of rules) process.stderr.write(`ens: warning: ${rule} (the line is written; set "prioritizer":"enforce" in ens.config.json to reject it)\n`);
      }
      const cm = cardsMode(cfg);
      if (cm !== "off") {
        const cr = ownerCardRule(pos[0], d);
        if (cr && cm === "enforce") return reject(cr);
        if (cr) process.stderr.write(`ens: warning: ${cr} (the line is written; set "owner_cards":"enforce" in ens.config.json to reject it)\n`);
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
      if (pos[0] === "TaskAdded") {
        const rrm = retiresRecordingMode(cfg);
        if (rrm !== "off" && d.retires === undefined) {
          const msg = `retires recording: TaskAdded ${String(d.task)} has no "retires"; give an array of the mechanism ids it retires (path, unit, hook, schedule or change id), or "none: <reason>"`;
          if (rrm === "enforce") return reject(msg);
          process.stderr.write(`ens: warning: ${msg} (the line is written; set "retires_recording":"enforce" in ens.config.json to reject it)\n`);
        }
      }
      if (pos[0] === "TaskStarted") {
        const all = seals(readLines(dir));
        const r = startSealCheck(d, all, parseActive(readActiveText(dir)), mode === "enforce");
        if ("error" in r) return reject(r.error);
        Object.assign(d, r.copy);
        if (r.warn) process.stderr.write(`ens: warning: ${r.warn}\n`);
        const mm = modelMode(cfg);
        if (mm !== "off") {
          const miss = missingRunFields(d);
          if (miss && mm === "enforce") return reject(miss);
          if (miss) process.stderr.write(`ens: warning: ${miss}${policyHint(mm)}\n`);
          const seal = typeof d.task === "string" && typeof d.run === "string" ? findSeal(all, d.task, d.run) : undefined;
          const breach = modelPolicyBreach({ task: String(d.task), run: String(d.run), cls: d.task_class, model: d.model, runner: d.runner, reason: d.model_reason, sealReason: seal?.model_reason, runs: Object.values(reduce(readLines(dir)).runs), seals: all });
          if (breach && mm === "enforce") return reject(breach);
          if (breach) process.stderr.write(`ens: warning: ${breach}${policyHint(mm)}\n`);
        }
        const brm = budgetRecordingMode(cfg);
        if (brm !== "off" && typeof d.task === "string" && typeof d.run === "string" && !isSeat({ runner: typeof d.runner === "string" ? d.runner : undefined })) {
          const over = startOverBudget(reduce(readLines(dir)), d.task, d.run);
          if (over) {
            const how = `append a JudgeChose for a task of ${over.family}, or a Note {"kind":"budget-lift","task":"${over.family}","why":"..."}; a lift allows ${LIFT_RUNS} more starts`;
            const msg = `budget recording: ${d.task}/${d.run} would be run ${over.runs} of family ${over.family} with no judge or budget lift; ${how}`;
            if (brm === "enforce") return reject(msg);
            process.stderr.write(`ens: warning: ${msg} (the line is written; set "budget_recording":"enforce" in ens.config.json to reject it)\n`);
          }
        }
        const crm = classRecordingMode(cfg);
        if (crm !== "off") {
          const cmiss = missingRunFields(d, "class recording", true);
          // model_policy already warned about the same fields for a plain agent run
          if (cmiss && crm === "enforce") return reject(cmiss);
          if (cmiss && (mm === "off" || missingRunFields(d) === null)) process.stderr.write(`ens: warning: ${cmiss} (the line is written; set "class_recording":"enforce" in ens.config.json to reject it)\n`);
        }
      }
      const cross = crossCheck(pos[0], d, readLines(dir));
      if (cross) return reject(cross);
      if (CONTROL.has(pos[0])) { const lc = lineageCross(pos[0], d, readLines(dir)); if (lc) return reject(lc); }
      const start = startCheck(pos[0], d, readLines(dir), dir);
      if (start) return reject(start);
      if (pos[0] === "TaskStarted" && isSeat({ runner: typeof d.runner === "string" ? d.runner : undefined }) && typeof d.brief === "string") {
        // A seat's brief must resolve inside ENS_DIR itself: a symlinked directory that leads into a configured root is not enough.
        let inside = false;
        try {
          const root = fs.realpathSync(dir);
          const rel = path.relative(root, fs.realpathSync(path.resolve(root, d.brief)));
          inside = rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
        } catch { /* a brief that does not resolve is not inside */ }
        if (!inside) return reject(`d.brief: a seat's brief must resolve to a file inside ENS_DIR itself (no symlink out of it, and not a configured root), got ${quote(d.brief)}`);
      }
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
      // The rules that read the ledger's current lines are decided again under the lock, so racing appends act as if serial.
      // The checks above only reject fast; this one is decisive.
      const underLock = (lines: string[]) => {
        const refuse = (m: string | null | undefined) => { if (m) throw new AppendRefused(m); };
        refuse(crossCheck(pos[0], dd, lines));
        if (CONTROL.has(pos[0])) refuse(lineageCross(pos[0], dd, lines));
        refuse(startCheck(pos[0], dd, lines, dir));
        refuse(endCheck(pos[0], dd, lines));
        // prioCheck reads owners and hand-over lines from the state, which another append can change: same rule.
        if (need !== "no" && (need === "yes" || ledgerUsesOwnership(lines))) refuse(prioCheck(by, pos[0], dd, reduce(lines)));
      };
      const build = (lines: string[]) => {
        underLock(lines);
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
        // Test-only hook: widen the gap between the early checks and the lock, so a race shows on any machine.
        const gap = Number(process.env.ENS_TEST_PRELOCK_DELAY_MS);
        if (gap > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.min(gap, 5000));
        line = appendLine(dir, build, () => {
          const { state, facts, anomalies } = load(dir);
          writeBoard(dir, renderBoard(state, anomalies, facts));
        }, { create: false, info });
      } catch (e) {
        if (e instanceof AppendRefused) return reject(e.message);
        throw e;
      }
      out(line);
      process.stderr.write(`ens: wrote ${info.path}${info.n > 0 ? ` line ${info.n}` : ""}\n`);
      return 0;
    }
    case "seal-brief": return sealBrief(dir, pos, opt);
    case "lineage": return lineageCmd(dir, pos, opt);
    case "respawn": case "pause-clear": case "resume-clear": case "kill": return lineageControl(dir, cmd, pos, opt);
    case "seed": return seed(dir, pos, opt);
    case "ingest-lineage": return ingestLineage(dir);
    case "ingest-bus": return ingestBus(dir, pos);
    case "seat": {
      if (pos.length > 1) throw new Usage("ens seat takes one role or goal, or none");
      const which = pos[0] ?? null;
      if (which !== null && !/^(G\d+|backend(:G\d+)?|leader(:[A-Za-z0-9._-]+)?|[A-Za-z][A-Za-z0-9._:-]{0,63})$/.test(which)) throw new Usage(`ens seat: ${quote(which)} is not a role or goal`);
      requireLedger(dir);
      const { state } = load(dir);
      out(JSON.stringify(seats(state, which)));
      return 0;
    }
    case "handoff": return handoffCmd(dir, pos, opt);
    case "state": {
      const { state } = load(dir);
      out(opt.json ? stateJson(state) : summary(state));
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
      const { anomalies, state: chk, facts } = load(dir, rm, um, since, true);
      const an = anchorNote(dir);
      if (an) process.stderr.write(`ens: warning: ${an}\n`);
      const agentRuns = Object.values(chk.runs).filter((r) => r.agent !== undefined);
      const unclassed = agentRuns.filter((r) => !r.task_class || !r.model).length;
      if (unclassed > 0) process.stderr.write(`ens: class recording: ${unclassed} of ${agentRuns.length} agent starts (${Math.round((100 * unclassed) / agentRuns.length)}%) name no class or no model\n`);
      const weekAgo = (parseNow(facts.now) ?? Date.now()) - 7 * 864e5;
      let added = 0, retired = 0, none = 0, unstated = 0;
      for (const t of Object.values(chk.tasks)) {
        const at = t.addedTs ? parseNow(t.addedTs) : null;
        if (at === null || at < weekAgo) continue;
        added++;
        if (Array.isArray(t.retires)) retired += t.retires.length;
        else if (typeof t.retires === "string") none++;
        else unstated++;
      }
      if (added > 0) process.stderr.write(`ens: retires, last 7 days: ${added} tasks added, ${retired} mechanism ids retired, ${none} "none", ${unstated} not stated; net ${added - retired - none}\n`);
      if (opt.json) out(JSON.stringify(anomalies));
      else for (const a of anomalies) out(`${a.severity} ${a.code} ${a.subject} ${a.detail}`);
      return anomalies.some((a) => a.severity === "error") ? 1 : 0;
    }
    case "board": {
      const { state, facts, anomalies } = load(dir);
      const text = renderBoard(state, anomalies, facts);
      if (opt.write) writeBoard(dir, text);
      else out(text);
      return 0;
    }
    case "status": {
      const { state, facts, anomalies } = load(dir);
      const rk = score(state, facts.now, { tauHours: facts.tauHours, tree: facts.tree, neglectHours: facts.tree ? neglectOverrides(state, facts.tree, parseTs(facts.now) ?? 0) : undefined });
      const st = status(state, anomalies, facts.now, rk);
      out(opt.json ? JSON.stringify(st) : statusText(st));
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
    case "report": {
      if (pos.length !== 1 || pos[0] !== "models") throw new Usage("report takes one report name: models");
      let sinceMs: number | null = null;
      if (typeof opt.since === "string") {
        const t = parseTs(opt.since);
        if (t === null) throw new Usage(`--since needs an ISO time with an offset, got ${quote(opt.since)}`);
        sinceMs = t;
      }
      requireLedger(dir);
      const lines = readLines(dir);
      const rep = modelReport(Object.values(reduce(lines).runs), seals(lines), sinceMs, typeof opt.since === "string" ? opt.since : null);
      out(opt.json ? JSON.stringify(rep) : modelReportText(rep));
      return 0;
    }
    case "digest": {
      if (typeof opt.since !== "string") throw new Usage("digest needs --since <line number | cursor file>");
      let max = 200;
      if (opt.max !== undefined) {
        if (typeof opt.max !== "string" || !/^[1-9]\d{0,8}$/.test(opt.max)) throw new Usage("--max takes a whole number, at least 1");
        max = Number(opt.max);
      }
      let cursor: Cursor;
      if (/^\d{1,15}$/.test(opt.since)) cursor = { line: Number(opt.since) };
      else {
        let text: string | null = null;
        try {
          const st = fs.statSync(opt.since);
          if (!st.isFile() || st.size > 1 << 16) throw new Usage("the cursor file must be a regular file of at most 64 KiB");
          text = fs.readFileSync(opt.since, "utf8");
        } catch (e) { if (e instanceof Usage) throw e; if ((e as NodeJS.ErrnoException)?.code !== "ENOENT") throw new Usage(`cannot read the cursor file: ${(e as NodeJS.ErrnoException)?.code ?? "error"}`); }
        if (text === null) cursor = { line: 0 };
        else {
          let o: unknown;
          try { o = JSON.parse(text); } catch { throw new Usage('the cursor file is not valid JSON; it holds {"line":n,"sha":"<sha256 hex>"}'); }
          if (!isObj(o) || typeof o.line !== "number" || !Number.isSafeInteger(o.line) || o.line < 0 || (o.line > 0 && (typeof o.sha !== "string" || o.sha === ""))) throw new Usage('the cursor file must be {"line":n,"sha":"<sha256 hex of line n>"} with a whole number n >= 0');
          cursor = o.line === 0 ? { line: 0 } : { line: o.line, sha: o.sha as string };
        }
      }
      requireLedger(dir);
      const g = digest(path.join(fs.realpathSync(dir), "ledger.jsonl"), readLines(dir), cursor, max);
      out(opt.json ? JSON.stringify(g) : digestText(g));
      return 0;
    }
    case "wakes": {
      const agents = readAgents(opt);
      const nowRaw = typeof opt.now === "string" ? opt.now : process.env.ENS_NOW;
      const nowMs = nowRaw === undefined || nowRaw === "" ? undefined : parseNow(nowRaw);
      if (nowMs === null) throw new Usage(`${typeof opt.now === "string" ? "--now" : "ENS_NOW"} takes epoch seconds or an ISO time with offset, got ${quote(nowRaw)}`);
      requireLedger(dir);
      const real = fs.realpathSync(dir);
      let hold: string | null = null;
      try {
        const v = verifyLedger(dir, { readOnly: true });
        if (v.status === "tampered") hold = `TAMPERED ${v.kind}: ${v.detail} (first bad line ${v.first_bad_line || "unknown"})`;
      } catch (e) { if (e instanceof LedgerError) hold = e.message; else throw e; }
      if (hold !== null) {
        out(opt.json ? JSON.stringify({ mode: "hold", ledger: real, verify: hold, wakes: [] }) : `hold: ledger fails verify: ${hold}`);
        return 0;
      }
      const cfg = readConfig(dir);
      const { lines, state, facts } = load(dir, undefined, undefined, undefined, false, nowMs);
      const set = wakes(lines, state, facts, agents);
      const mode = cfg?.wake ?? "off";
      if (opt.json) out(JSON.stringify({ mode, ledger: real, lines: state.lines, now: facts.now, next_deadline: set.next_deadline, wakes: set.wakes }));
      else {
        out(`mode ${mode}; ${set.wakes.length} open reason(s); next deadline ${set.next_deadline ?? "none"}`);
        for (const w of set.wakes) out(`${w.severity} ${w.kind} ${w.subject} -> ${w.to}${w.agent ? ` (${w.agent}${w.fallback ? ", fallback" : ""})` : ""}${w.parked ? ` [parked: ${w.parked}]` : ""} since ${w.since ?? "unknown"}: ${w.reason}`);
      }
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

/** ens seal-brief <task>/<run> --class c --model m --brief <path> [--planted <item> --arm <a>] [--skill <path>]: prints "sealed", never the arm. */
function sealBrief(dir: string, pos: string[], opt: { [k: string]: string | true }): number {
  const need = (k: string) => { const v = opt[k]; if (typeof v !== "string" || v === "") throw new Usage(`seal-brief needs --${k}`); return v; };
  if (pos.length !== 1) throw new Usage("seal-brief takes one <task>/<run>, like G1.T1/r1");
  const cls = need("class"), model = need("model"), briefPath = need("brief");
  const planted = typeof opt.planted === "string" ? opt.planted : undefined;
  const arm = typeof opt.arm === "string" ? opt.arm : undefined;
  if ((planted === undefined) !== (arm === undefined)) throw new Usage("--planted <item> and --arm <champion|challenger|none> go together");
  if (planted !== undefined && !RE_PLANTED_ITEM.test(planted)) return reject(`--planted: must match ${RE_PLANTED_ITEM}`);
  if (arm !== undefined && !ARMS.includes(arm)) return reject(`--arm: must be one of ${ARMS.join("|")}`);
  if (!TASK_CLASSES.includes(cls)) return reject(`--class: must be one of ${TASK_CLASSES.join("|")}`);
  const by = typeof opt.by === "string" ? opt.by : "backend";
  const slash = pos[0].lastIndexOf("/");
  const task = slash < 0 ? "" : pos[0].slice(0, slash), run = slash < 0 ? "" : pos[0].slice(slash + 1);
  if (!taskOk(task, planted !== undefined) || !runOk(run)) return reject(`<task>/<run>: must look like G3.T2/r1 (or EVP.<name>/r1 with --planted), got ${quote(pos[0])}`);
  const modelReason = typeof opt["model-reason"] === "string" ? opt["model-reason"] : undefined;
  if (opt["model-reason"] !== undefined && !reasonOk(modelReason)) return reject(`--model-reason: must be non-empty text of at most ${REASON_MAX} characters`);
  const cfg = readConfig(dir);
  const active = parseActive(readActiveText(dir));
  if (active.kind === "bad") process.stderr.write("ens: warning: evolve/active.json is unreadable or has an unknown version; sealing as none\n");
  if (scopesActive(active) && prioMode(cfg) !== "enforce") return reject('a scope is active: ens.config.json must set "prioritizer":"enforce" before sealing');
  try {
    let skillHash: string | undefined;
    if (typeof opt.skill === "string") skillHash = hashConfined(dir, opt.skill, cfg, "skill");
    sealTarget(dir, briefPath); // confinement and symlink errors, before the lock
    const done = () => { out("sealed"); return 0; };
    const prior = findSeal(seals(readLines(dir)), task, run);
    if (prior && sha256(sealTarget(dir, briefPath).text) === prior.brief_hash) return done();
    const mm = modelMode(cfg);
    if (mm !== "off") {
      const breach = modelPolicyBreach({ task, run, cls, model, reason: modelReason, runs: Object.values(reduce(readLines(dir)).runs), seals: seals(readLines(dir)) });
      if (breach && mm === "enforce") return reject(breach);
      if (breach) process.stderr.write(`ens: warning: ${breach}${policyHint(mm)}\n`);
    }
    const floors = readFloors(cfg);
    if (cfg?.floors && floors === null) return reject("config floors: the floors and principles file cannot be read; not sealing");
    const build = (lines: string[]) => {
      // Under the ledger lock: the first seal of a task is decided here, so concurrent seals agree on one.
      const all = seals(lines);
      const t = sealTarget(dir, briefPath);
      const again = findSeal(all, task, run);
      if (again) {
        if (sha256(t.text) === again.brief_hash) throw new AlreadySealed();
        throw new AppendRefused(`${task}/${run} is already sealed with a different brief; use a new run id`);
      }
      const c = decide({ all, task, run, cls, model, active, planted: planted !== undefined ? { item: planted, arm: arm! } : undefined });
      const ins = insertion(c.block, floors);
      let filled = fill(t.text, ins);
      // Recovery: an earlier seal rewrote the brief but its append failed. The file already carries this exact block and the ledger has no seal for it: record the seal.
      const recovered = filled === null && ins !== "" && !t.text.includes(MARKER) && t.text.includes(ins);
      if (recovered) filled = t.text;
      if (filled === null) throw new AppendRefused(`--brief: must contain ${MARKER} exactly once`);
      const d: { [k: string]: unknown } = { task, run, model, trait_set: c.trait_set, brief_hash: sha256(filled) };
      if (c.ch_id !== undefined) d.ch_id = c.ch_id;
      if (c.rule_version !== undefined) d.rule_version = c.rule_version;
      if (skillHash !== undefined) d.skill_hash = skillHash;
      if (modelReason !== undefined) d.model_reason = modelReason;
      if (planted !== undefined) d.planted = planted;
      if (c.store_unreadable) d.store_unreadable = true;
      const line = buildLine(nowIso(), by, "BriefSealed", d);
      if (lineTooLong(line)) throw new AppendRefused("line: longer than 16 KiB");
      if (!recovered) replaceFile(t.full, filled, t.mode);
      return line;
    };
    appendLine(dir, build, undefined, { create: false });
    return done();
  } catch (e) {
    if (e instanceof AlreadySealed) { out("sealed"); return 0; }
    if (e instanceof AppendRefused) return reject(e.message);
    throw e;
  }
}

const numOpt = (opt: { [k: string]: string | true }, k: string, zero = false): number | undefined => {
  const v = opt[k];
  if (v === undefined) return undefined;
  const n = typeof v === "string" && /^\d+$/.test(v) ? Number(v) : NaN;
  if (!Number.isSafeInteger(n) || (!zero && n < 1)) throw new Usage(`--${k} needs a whole number${zero ? "" : " above 0"}`);
  return n;
};

/** Append one validated lineage event the way `ens append` does: validation, ledger cross-checks, then one locked write and the board. */
function appendEv(dir: string, name: string, d: { [k: string]: unknown }, by: string): number {
  requireLedger(dir);
  const err = validateEvent(by, name, d);
  if (err) return reject(err);
  const cross = lineageCross(name, d, readLines(dir));
  if (cross) return reject(cross);
  let line: string;
  const info = { path: "", n: 0 };
  try {
    line = appendLine(dir, (() => {
      const l = buildLine(nowIso(), by, name, d);
      if (lineTooLong(l)) throw new AppendRefused("line: longer than 16 KiB; shorten the text fields");
      return l;
    })(), () => {
      const { state, facts, anomalies } = load(dir);
      writeBoard(dir, renderBoard(state, anomalies, facts));
    }, { create: false, info });
  } catch (e) {
    if (e instanceof AppendRefused) return reject(e.message);
    throw e;
  }
  out(line);
  process.stderr.write(`ens: wrote ${info.path}${info.n > 0 ? ` line ${info.n}` : ""}\n`);
  return 0;
}

const lineageArg = (pos: string[], n: number): string => {
  if (pos.length !== n || !splitLineage(pos[n - 1])) throw new Usage("give one lineage <task>/<run>, like G12.D/r3");
  return pos[n - 1];
};

/** ens lineage set|show|requests */
function lineageCmd(dir: string, pos: string[], opt: { [k: string]: string | true }): number {
  const sub = pos[0];
  const by = typeof opt.by === "string" ? opt.by : "backend";
  if (sub === "set") {
    const lineage = lineageArg(pos.slice(1), 1);
    const d: { [k: string]: unknown } = { lineage };
    const set = (k: string, v: unknown) => { if (v !== undefined) d[k] = v; };
    set("tokens", numOpt(opt, "tokens"));
    set("wall_minutes", numOpt(opt, "wall-minutes"));
    set("turns", numOpt(opt, "turns"));
    set("defer_minutes", numOpt(opt, "defer-minutes", true));
    if (opt.action !== undefined) d.action = opt.action;
    return appendEv(dir, "LineageSet", d, by);
  }
  if (sub === "show") {
    const lineage = lineageArg(pos.slice(1), 1);
    requireLedger(dir);
    const lines = readLines(dir);
    if (!hasStarted(lines, lineage)) return reject(`lineage: ${quote(lineage)} matches no TaskStarted in the ledger`);
    const v = lineageShow(lineageRows(lines), lineage);
    if (opt.json) out(JSON.stringify(v));
    else out([`lineage ${v.lineage}`, `config ${JSON.stringify(v.config)}`, `paused ${v.paused} parked ${v.parked} killed ${v.killed}`, `instances last ${v.instances.last ?? "none"} open ${v.instances.open.join(" ") || "none"}`].join("\n"));
    return 0;
  }
  if (sub === "requests") {
    if (pos.length !== 1) throw new Usage("lineage requests takes no lineage");
    let since = 0;
    if (typeof opt.since === "string") {
      if (!/^\d+$/.test(opt.since)) throw new Usage("--since needs a ledger line number");
      since = Number(opt.since);
    }
    requireLedger(dir);
    const reqs = openRequests(lineageRows(readLines(dir)), since);
    if (opt.json) out(JSON.stringify(reqs));
    else for (const r of reqs) out(`${r.line} ${r.ts} ${r.kind} ${r.lineage}${r.traits ? ` traits=${r.traits}` : ""} ${r.why}`);
    return 0;
  }
  throw new Usage("lineage needs set, show or requests");
}

/** ens respawn | pause-clear | resume-clear | kill: each appends its event. */
function lineageControl(dir: string, cmd: string, pos: string[], opt: { [k: string]: string | true }): number {
  const lineage = lineageArg(pos, 1);
  const by = typeof opt.by === "string" ? opt.by : "backend";
  const why = typeof opt.why === "string" ? opt.why : undefined;
  const d: { [k: string]: unknown } = { lineage };
  if (cmd === "respawn") {
    if (why === undefined) throw new Usage("respawn needs --why TEXT");
    d.why = why;
    if (typeof opt.traits === "string") d.traits = opt.traits;
    return appendEv(dir, "RespawnRequested", d, by);
  }
  if (cmd === "kill") {
    if (why === undefined) throw new Usage("kill needs --why TEXT");
    d.why = why;
    return appendEv(dir, "LineageKilled", d, by);
  }
  if (cmd === "pause-clear") {
    if (why !== undefined) d.why = why;
    return appendEv(dir, "ClearPaused", d, by);
  }
  if (opt.unpark === true) d.unpark = true;
  return appendEv(dir, "ClearResumed", d, by);
}

/** The newest `n` lines of the ledger whose d.task is `task`, oldest first. */
function taskLines(lines: string[], task: string, n: number): string[] {
  const found: string[] = [];
  for (let i = lines.length - 1; i >= 0 && found.length < n; i--) {
    if (!lines[i].includes(`"${task}"`)) continue;
    try { const o = JSON.parse(lines[i]); if (isObj(o) && isObj(o.d) && o.d.task === task) found.push(lines[i]); } catch { /* skip */ }
  }
  return found.reverse();
}

/** ens seed <lineage> --instance <n>: the start prompt, composed from files only. Exit 3 when the brief does not match its seal or the stable part is over the cap. */
function seed(dir: string, pos: string[], opt: { [k: string]: string | true }): number {
  const lineage = lineageArg(pos, 1);
  const n = numOpt(opt, "instance", true);
  if (n === undefined) throw new Usage("seed needs --instance <n>");
  requireLedger(dir);
  const lines = readLines(dir);
  const started = startedLine(lines, lineage);
  if (!started) return reject(`lineage: ${quote(lineage)} matches no TaskStarted in the ledger`);
  const { task, run } = splitLineage(lineage)!;
  const seat = isSeat({ runner: typeof started.runner === "string" ? started.runner : undefined });
  if (opt.handoff !== undefined && !seat) return reject(`--handoff: only for a seat run (runner "seat"); ${lineage} is not one`);
  const cfg = readConfig(dir);
  if (typeof started.brief !== "string") throw new LedgerError(`seed failed: the TaskStarted of ${lineage} names no brief`);
  const brief = readConfinedText(dir, started.brief, cfg, "brief");
  const sealed = findSeal(seals(lines), task, run);
  for (const [what, h] of [["BriefSealed", sealed?.brief_hash], ["TaskStarted", started.brief_hash]] as const) {
    if (briefHashDiffers(h, brief.sha256)) throw new LedgerError(`seed failed: the brief's sha256 does not match the ${what} brief_hash of ${lineage}; the brief changed after it was recorded`);
  }
  let end: { [k: string]: any } | undefined;
  for (const r of lineageRows(lines)) if (r.ev === "InstanceEnded" && r.d.lineage_id === lineage) end = r.d;
  const hs = (v: unknown) => (typeof v === "string" && v !== "" ? v : "none");
  if (seat) return seatSeed(dir, { lineage, n, task, run, started, brief: brief.text, cfg, end, handoffPath: typeof opt.handoff === "string" ? opt.handoff : undefined, now: typeof opt.now === "string" ? opt.now : undefined });
  const handoff = end ? `last ended instance ${hs(end.instance_id)}: reason ${hs(end.reason)}, handoff ${hs(end.handoff)}, ref ${hs(end.handoff_ref)}` : "none: no InstanceEnded has been ingested for this lineage";
  const res = readResultFile(cfg, task, run, SEED_CAP);
  const seedOut = composeSeed({
    role: skillName(typeof started.skill === "string" ? started.skill : undefined),
    rules: cfg?.seed_rules_ref,
    brief: brief.text,
    header: `Instance ${lineage}#${n}. Your context was cleared; carry on from the brief above and the records below.`,
    ledgerLines: taskLines(lines, task, SEED_LEDGER_LINES),
    result: res ?? undefined,
    handoff,
  });
  if (!seedOut) throw new LedgerError(`seed failed: the stable part (role, rules and brief) is over the ${SEED_CAP}-byte cap`);
  process.stdout.write(seedOut.text);
  return 0;
}

const HANDOFF_MAX = 64 * 1024;

/** A handoff file for a seat seed: inside ENS_DIR or a configured root, a plain file (no final symlink, FIFO or directory) of at most 64 KiB. Invalid UTF-8 is replaced. */
function readHandoff(dir: string, rel: string, cfg: ReturnType<typeof readConfig>): { full: string; text: string; size: number } | { error: string } {
  if (!confined(dir, rel, cfg)) return { error: `--handoff: ${quote(rel)} must lie inside ENS_DIR or a root listed in ENS_DIR/ens.config.json` };
  const full = path.resolve(fs.realpathSync(dir), rel);
  let fd: number;
  try { fd = fs.openSync(full, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK); } catch (e) { return { error: `--handoff: cannot open ${quote(rel)}: ${(e as NodeJS.ErrnoException)?.code ?? "error"}` }; }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) return { error: `--handoff: ${quote(rel)} is not a regular file` };
    if (st.size > HANDOFF_MAX) return { error: `--handoff: ${quote(rel)} is larger than 64 KiB` };
    const buf = Buffer.alloc(st.size);
    let got = 0;
    while (got < buf.length) {
      const r = fs.readSync(fd, buf, got, buf.length - got, got);
      if (r === 0) break;
      got += r;
    }
    return { full, text: new TextDecoder("utf-8").decode(buf.subarray(0, got)), size: got };
  } catch (e) {
    return { error: `--handoff: cannot read ${quote(rel)}: ${(e as NodeJS.ErrnoException)?.code ?? "error"}` };
  } finally { fs.closeSync(fd); }
}

/** The `agent` of the latest run of the same task before this one (a seat run's previous agent). The reducer's `prevAgent` wins when it has one. */
function prevRunOf(state: State, r: Run): Run | undefined {
  let best: Run | undefined;
  for (const x of Object.values(state.runs)) {
    if (x.task !== r.task || x.key === r.key || x.line === undefined || (r.line !== undefined && x.line >= r.line)) continue;
    if (!best || (best.line ?? 0) < x.line) best = x;
  }
  return best;
}

/** `ens state --json`: the state, with `prev_agent` on each seat run that has an earlier run. */
function stateJson(s: State): string {
  const runs: { [k: string]: unknown } = Object.create(null);
  for (const [k, r] of Object.entries(s.runs)) {
    const prev = isSeat(r) ? r.prevAgent ?? prevRunOf(s, r)?.agent : undefined;
    runs[k] = prev === undefined ? r : { ...r, prev_agent: prev };
  }
  return JSON.stringify({ ...s, runs });
}

const MIN = 60_000;
const ageText = (ms: number) => { const m = Math.max(0, Math.floor(ms / MIN)); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h`; };
const hoursText = (h: number) => `${Math.max(0, Math.floor(h))} h`;

/** A goal's display name, as the board shows it: the text before the first ": " when that is within 60 characters, else all of it. */
function goalTitle(g: { text?: string; cmdText?: string }): string {
  const flat = (g.text ?? g.cmdText ?? "").replace(/\s+/g, " ").trim();
  const i = flat.indexOf(": ");
  return i > 0 && i <= 60 ? flat.slice(0, i) : flat;
}

/** The goal a command is for: its goal, else a scope naming a goal or a task, else its task. */
function commandGoal(state: State, d: { [k: string]: unknown }): string | null {
  if (typeof d.goal === "string") return d.goal;
  if (typeof d.scope === "string") {
    const m = /^(?:goal:)?(G\d+)$/.exec(d.scope);
    if (m) return m[1];
    const t = /^task:(.+)$/.exec(d.scope);
    if (t) return goalOfTask(state, t[1]);
  }
  return typeof d.task === "string" ? goalOfTask(state, d.task) : null;
}

/** ens handoff <agent-id|role|goal>: what a seat has open, from the ledger alone. Read-only; exit 2 when nothing is owned by the name. */
function handoffCmd(dir: string, pos: string[], opt: { [k: string]: string | boolean }): number {
  if (pos.length !== 1) throw new Usage("ens handoff takes one agent id, role or goal");
  const who = pos[0];
  if (!RE_UUID.test(who) && !/^(G\d+|[A-Za-z][A-Za-z0-9._:-]{0,63})$/.test(who)) throw new Usage(`ens handoff: ${quote(who)} is not an agent id, role or goal`);
  let cap = HANDOFF_DOC_CAP;
  if (typeof opt["max-bytes"] === "string") {
    cap = Number(opt["max-bytes"]);
    if (!Number.isInteger(cap) || cap < 256) throw new Usage("--max-bytes needs a whole number of at least 256");
  }
  const nowRaw = typeof opt.now === "string" ? opt.now : process.env.ENS_NOW;
  const nowMs = nowRaw === undefined || nowRaw === "" ? undefined : parseNow(nowRaw);
  if (nowMs === null) throw new Usage(`${typeof opt.now === "string" ? "--now" : "ENS_NOW"} takes epoch seconds or an ISO time with offset, got ${quote(nowRaw)}`);
  const { lines, state, facts } = load(dir, undefined, undefined, undefined, false, nowMs);
  const nowT = parseTs(facts.now) ?? Date.now();

  // Resolve: an agent id owns the goals whose latest GoalOwnerSet names it, or whose open seat run it holds; a role or goal resolves as `ens seat` does.
  const rows = seats(state, RE_UUID.test(who) ? null : who);
  const ownerOf = (g: string) => state.prio.owners[g]?.agent ?? `backend:${g}`;
  // An agent id stands for its role: it holds every goal that role owns, not only the goals whose owner line names the id.
  const roles = RE_UUID.test(who) ? new Set(rows.filter((r) => state.prio.owners[r.goal]?.agent_id === who || r.agent === who).map((r) => r.role)) : null;
  const mine = (roles ? rows.filter((r) => roles.has(r.role)) : rows).map((r) => r.goal);
  if (mine.length === 0) { process.stderr.write(`ens: handoff: ${quote(who)} owns no goal in this ledger (no GoalOwnerSet names it, and it holds no seat)\n`); return 2; }
  const rk = score(state, facts.now, { tauHours: facts.tauHours, neglectHours: facts.tree ? neglectOverrides(state, facts.tree, nowT) : undefined });
  const rankOf = new Map(rk.ranked.map((s) => [s.goal, s.rank]));
  const goals = mine.map((g) => ({ id: g, title: state.goals[g] ? goalTitle(state.goals[g]) : "", rank: rankOf.get(g) ?? null }))
    .sort((a, b) => (a.rank ?? 1e9) - (b.rank ?? 1e9) || (Number(a.id.slice(1)) || 0) - (Number(b.id.slice(1)) || 0));
  const ids = new Set<string>([who, ...mine.map(ownerOf)]);
  for (const r of rows) if (mine.includes(r.goal) && r.agent) ids.add(r.agent);
  for (const g of mine) { const a = state.prio.owners[g]?.agent_id; if (a) ids.add(a); }
  const doc = buildHandoff(state, lines, { who, ids: [...ids], goals, at: facts.now, loops: reworkLoops(state) });
  const out2 = composeHandoff(doc, cap);
  if (opt.json) {
    const sections: { [k: string]: string[] } = {};
    for (const s of out2.sections) sections[s.key] = s.rows;
    out(JSON.stringify({ who, goals: doc.goals, at: doc.at, max_bytes: cap, bytes: out2.bytes, cut: out2.cut, dropped: out2.dropped, sections }));
  } else process.stdout.write(out2.text);
  return 0;
}

type SeatArgs = { lineage: string; n: number; task: string; run: string; started: { [k: string]: any }; brief: string; cfg: ReturnType<typeof readConfig>; end: { [k: string]: any } | undefined; handoffPath?: string; now?: string };

/** ens seed for a seat run: the §2 format of the P9 design. Reads only; exit 2 for a bad --handoff, 3 when the stable part is over the cap. */
function seatSeed(dir: string, a: SeatArgs): number {
  const nowRaw = a.now ?? process.env.ENS_NOW;
  const nowMs = nowRaw === undefined || nowRaw === "" ? undefined : parseNow(nowRaw);
  if (nowMs === null) throw new Usage(`${a.now !== undefined ? "--now" : "ENS_NOW"} takes epoch seconds or an ISO time with offset, got ${quote(nowRaw)}`);
  let handoff: SeatHandoffArg;
  if (a.handoffPath !== undefined) {
    const h = readHandoff(dir, a.handoffPath, a.cfg);
    if ("error" in h) return reject(h.error);
    handoff = { label: `${h.full}, ${h.size} bytes`, text: h.text, source: h.full };
  } else if (a.end) {
    const hs = (v: unknown) => (typeof v === "string" && v !== "" ? v : "none");
    handoff = { label: "ingested InstanceEnded", text: `last ended instance ${hs(a.end.instance_id)}: reason ${hs(a.end.reason)}, handoff ${hs(a.end.handoff)}, ref ${hs(a.end.handoff_ref)}`, source: "the ledger" };
  } else handoff = { none: "none: no handoff given and no InstanceEnded ingested" };

  const real = fs.realpathSync(dir);
  let hold: string | undefined;
  try {
    const v = verifyLedger(dir, { readOnly: true });
    if (v.status === "tampered") hold = `ledger fails verify: TAMPERED ${v.kind}: ${v.detail} (first bad line ${v.first_bad_line || "unknown"})`;
  } catch (e) { if (e instanceof LedgerError) hold = `ledger fails verify: ${e.message}`; else throw e; }

  const { lines, state, facts } = load(dir, undefined, undefined, undefined, false, nowMs);
  const now = facts.now;
  const nowT = parseTs(now) ?? Date.now();
  const seatGoal = goalOfTask(state, a.task) ?? a.task.split(".")[0];
  const role = state.prio.owners[seatGoal]?.agent ?? `backend:${seatGoal}`;
  const owned = (g: string) => (state.prio.owners[g]?.agent ?? "backend") === role;

  // Goals: the open goals this role owns, plus the seat's own goal; ranked first (as `ens rank` orders them), held goals last.
  const rk = score(state, now, { tauHours: facts.tauHours, neglectHours: facts.tree ? neglectOverrides(state, facts.tree, nowT) : undefined });
  const scored = new Map(rk.ranked.map((s) => [s.goal, s]));
  const order = [...rk.ranked.map((s) => s.goal), ...rk.held];
  const pos = (g: string) => { const i = order.indexOf(g); return i < 0 ? 1e9 : i; };
  const goals = Object.values(state.goals).filter((g) => g.id === seatGoal || (g.state === "open" && owned(g.id))).map((g) => g.id).sort((x, y) => pos(x) - pos(y) || (Number(x.slice(1)) || 0) - (Number(y.slice(1)) || 0));
  const goalSet = new Set(goals);

  const isSeatTask = (t: { id: string; runner?: string }) => isSeat(t) || t.id.endsWith(".SEAT");
  const tasksOf = (g: string) => Object.values(state.tasks).filter((t) => goalOfTask(state, t.id) === g && !isSeatTask(t));
  const open = goals.map((g) => {
    const goal = state.goals[g];
    const sc = scored.get(g);
    const last = state.prio.lastReached[g];
    const sinceMs = parseTs(last) ?? parseTs(goal?.opened ?? goal?.ts) ?? nowT;
    const neglect = sc ? sc.neglect_h : Math.max(0, (nowT - sinceMs) / 3_600_000);
    const outcome = last === undefined || neglect >= 12 ? `no outcome ${hoursText(neglect)}` : `outcome ${hoursText(neglect)} ago`;
    const ms = state.prio.milestones[g] ?? [];
    const next = ms.find((m) => !m.reached);
    const milestone = next ? `next milestone ${next.id}${next.outcome ? ` ${JSON.stringify(next.outcome)}` : ""}` : ms.length ? "all milestones reached" : "no milestones set";
    const title = goal ? goalTitle(goal) : "";
    const tag = goal?.kind === "internal" ? ` (internal${goal.serves?.length ? `, serves ${goal.serves.join(", ")}` : ""})` : goal?.kind === "program" ? " (program)" : "";
    const cols = [`${g}${title ? ` ${title}` : ""}${tag}`];
    if (sc && sc.rate !== null) cols.push(`rank ${sc.rank}`, `score ${(Math.round(sc.r_eff * 10) / 10).toFixed(1)}`);
    else if (!sc) cols.push("held");
    cols.push(outcome, milestone);
    const rows: string[] = [];
    for (const it of Object.values(state.items)) if (it.goal === g && (it.state === "queued" || it.state === "sent")) rows.push(`item ${it.id} ${it.state} ${ageText(nowT - (parseTs(it.sentTs ?? it.ts) ?? nowT))} · ${it.title ?? ""}${it.class ? ` · class ${it.class}` : ""}`);
    for (const c of state.commands) if (c.pending && commandGoal(state, c.d) === g) rows.push(`cmd ${c.ev}@${c.ts} pending ${ageText(nowT - (parseTs(c.ts) ?? nowT))}`);
    for (const r of Object.values(state.runs)) if (r.open && goalOfTask(state, r.task) === g) rows.push(`run ${r.key} open ${ageText(nowT - (parseTs(r.ts) ?? nowT))} · agent ${r.agent ?? "none"}${isSeat(r) ? " · seat" : r.task_class ? ` · ${r.task_class}` : ""}`);
    const ts = tasksOf(g);
    for (const t of ts) if (t.state === "waiting") rows.push(`task ${t.id} waiting on ${JSON.stringify(t.wait)} since ${t.waitTs ?? "unknown"}`);
    for (const t of ts) if (t.state === "ready") rows.push(`task ${t.id} ready`);
    for (const t of ts) if (t.state === "added" && t.deps.every((d) => state.tasks[d]?.state === "done")) rows.push(`task ${t.id} added, deps done`);
    for (const h of Object.values(state.holds)) {
      const m = /^(?:goal:)?(G\d+)$/.exec(h.scope), t = /^task:(.+)$/.exec(h.scope);
      if ((m && m[1] === g) || (t && goalOfTask(state, t[1]) === g)) rows.push(`hold ${h.scope} until ${h.end ?? "released"}`);
    }
    return { id: g, line: cols.join(" · "), rows };
  });

  // Secret scan (agent-state SPEC §11.3): the same patterns as awt's emit. A hit is replaced by [secret removed] and alarmed on stderr
  // (section and row number or byte offset, never the secret); the ledger is not written, and the exit code stays 0.
  // Every text is scanned in full, before any length cut.
  const alarm = (section: string, where: number) => process.stderr.write(`ens: alarm secret-in-seed ${section} ${where}\n`);
  const scrub = (section: string, s: string, where: number): string => {
    const r = redactSecrets(s);
    for (const _ of r.hits) alarm(section, where);
    return r.text;
  };

  const wakeRows = hold !== undefined ? [] : wakes(lines, state, facts, null).wakes.filter((w) => w.to === role).map((w) => `${w.severity} ${w.kind} ${w.subject}${w.parked ? ` [parked: ${w.parked}]` : ""} since ${w.since ?? "unknown"} · ${w.reason} · key ${w.key}`);

  // Recent: the last 24 h of events of these goals, newest first, in the digest's summary form.
  const recent: string[] = [];
  for (let i = lines.length - 1; i >= 0; i--) {
    let o: unknown;
    try { o = JSON.parse(lines[i]); } catch { continue; }
    if (!isObj(o) || typeof o.ev !== "string" || typeof o.ts !== "string" || !isObj(o.d)) continue;
    const t = parseTs(o.ts);
    if (t === null || t > nowT || t < nowT - 24 * 3_600_000) continue;
    const d = o.d;
    const g = typeof d.goal === "string" ? d.goal : typeof d.task === "string" ? goalOfTask(state, d.task) : typeof d.item === "string" ? state.items[d.item]?.goal ?? null : null;
    if (g && goalSet.has(g)) {
      // The summary clips at 140 characters, so scan the full text fields first: a token across the cut must not leak its prefix.
      const sd: { [k: string]: unknown } = { ...d };
      for (const k of ["task", "run", "goal", "item", "status", "title", "note"]) if (typeof sd[k] === "string") sd[k] = scrub("recent", sd[k] as string, recent.length + 1);
      recent.push(`${o.ts} ${summarize(o.ev, sd)}`);
    }
  }

  const thisRun = state.runs[a.lineage];
  const prevRun = thisRun ? prevRunOf(state, thisRun) : undefined;
  const prevAgent = thisRun?.prevAgent ?? prevRun?.agent;
  // The previous agent is ledger free text: print it only when it is a UUID.
  const prev = prevAgent ? `${RE_UUID.test(prevAgent) ? prevAgent : "(invalid agent id)"}${prevRun ? ` (${prevRun.run} ${prevRun.endEv ? `ended ${prevRun.endEv}` : "is still open"})` : ""}` : undefined;

  const scrubRows = (section: string, rows: string[]) => rows.map((r, i) => scrub(section, r, i + 1));
  const scrubbedHold = hold === undefined ? undefined : scrub("wakes", hold, 1);
  let unit = 0;
  const scrubbedOpen = open.map((b) => ({ ...b, line: scrub("open", b.line, ++unit), rows: b.rows.map((r) => scrub("open", r, ++unit)) }));
  let scrubbedHandoff = handoff;
  if ("text" in handoff) {
    const r = redactSecrets(handoff.text);
    for (const h of r.hits) alarm("handoff", h.offset);
    scrubbedHandoff = { ...handoff, text: r.text };
  }
  if ("label" in scrubbedHandoff) scrubbedHandoff = { ...scrubbedHandoff, label: scrub("header", scrubbedHandoff.label, 1) };

  const roleOut = scrub("header", role, 1);
  const seedOut = composeSeatSeed({
    role: skillName(typeof a.started.skill === "string" ? a.started.skill : undefined, true),
    rules: a.cfg?.seed_rules_ref,
    brief: a.brief,
    instance: `${a.lineage}#${a.n}`,
    seat: a.lineage, seatRole: roleOut, goals: goals.map((g) => scrub("header", g, 1)), ledger: scrub("header", real, 1), at: now, prev: prev === undefined ? undefined : scrub("header", prev, 1),
    wakesRole: roleOut, wakeRows: scrubRows("wakes", wakeRows), hold: scrubbedHold, open: scrubbedOpen, handoff: scrubbedHandoff, recent: scrubRows("recent", recent),
  });
  if (!seedOut) throw new LedgerError(`seed failed: the stable part (role, rules and brief) is over the ${SEAT_CAP}-byte cap`);
  process.stdout.write(seedOut.text);
  return 0;
}

/** Keep the core of a row and drop its biggest other fields until the line fits (marks `truncated`). Null when even the core does not fit. */
function fitRow(ev: string, d: { [k: string]: unknown }): string | null {
  const core = new Set(["event_id", "lineage_id", "instance_id", "kind", "reason"]);
  const build = () => buildLine(nowIso(), "backend", ev, d);
  let line = build();
  while (lineTooLong(line)) {
    const drop = Object.keys(d).filter((k) => !core.has(k) && k !== "truncated").sort((a, b) => JSON.stringify(d[b]).length - JSON.stringify(d[a]).length)[0];
    if (drop === undefined) return null;
    delete d[drop];
    d.truncated = true;
    line = build();
  }
  return line;
}

/** ens ingest-lineage: each row of the configured pcic log becomes one event, once (by event_id). */
function ingestLineage(dir: string): number {
  requireLedger(dir);
  const cfg = readConfig(dir);
  if (!cfg?.lineage_log) return reject('ens.config.json has no "lineage_log" (an absolute path of pcic\'s lineage.jsonl)');
  const log = readLineageLog(dir, cfg.lineage_log);
  const cands: { id: string; line: string }[] = [];
  let bad = 0;
  const note = (m: string) => { if (bad <= 20) process.stderr.write(`ens: ingest-lineage: skipped a malformed row: ${m}\n`); };
  for (const raw of log.rows) {
    let row: unknown;
    try { row = JSON.parse(raw); } catch { bad++; note("not JSON"); continue; }
    if (!isObj(row) || tooDeep(row)) { bad++; note("not an object, or nested too deeply"); continue; }
    const ev = typeof row.kind === "string" && Object.hasOwn(INGESTED, row.kind) ? INGESTED[row.kind] : null;
    if (ev === null) { bad++; note(`unknown kind ${quote(row.kind)}`); continue; }
    const d: { [k: string]: unknown } = { ...row };
    if (Object.hasOwn(d, "ts")) { d.row_ts = d.ts; delete d.ts; }
    if (Object.hasOwn(d, "__proto__")) { bad++; note("__proto__"); continue; }
    const e = validateEvent("backend", ev, d);
    if (e) { bad++; note(e); continue; }
    const line = fitRow(ev, d);
    if (line === null) { bad++; note("row too large"); continue; }
    cands.push({ id: String(d.event_id), line });
  }
  let ingested = 0, skipped = 0;
  const BATCH = 500;
  for (let i = 0; i < cands.length || i === 0; i += BATCH) {
    const slice = cands.slice(i, i + BATCH);
    if (slice.length === 0) break;
    let wrote = 0, dup = 0;
    try {
      appendLine(dir, (lines) => {
        const known = new Set<string>();
        for (const l of lines) {
          if (!l.includes('"event_id"')) continue;
          try { const o = JSON.parse(l); if (isObj(o) && isObj(o.d) && typeof o.d.event_id === "string") known.add(o.d.event_id); } catch { /* skip */ }
        }
        const fresh: string[] = [];
        for (const c of slice) {
          if (known.has(c.id)) { dup++; continue; }
          known.add(c.id);
          fresh.push(c.line);
        }
        if (fresh.length === 0) throw new NothingToWrite();
        wrote = fresh.length;
        return fresh.join("\n");
      }, () => {
        const { state, facts, anomalies } = load(dir);
        writeBoard(dir, renderBoard(state, anomalies, facts));
      }, { create: false });
    } catch (e) {
      if (!(e instanceof NothingToWrite)) throw e;
    }
    ingested += wrote;
    skipped += dup;
  }
  saveLineageCursor(dir, log.next);
  if (bad > 0) process.stderr.write(`ens: ingest-lineage: ${bad} malformed row${bad === 1 ? "" : "s"} skipped\n`);
  out(JSON.stringify({ ingested, skipped, bad }));
  return 0;
}

/** ens ingest-bus <jsonl>: each request/go becomes Owed, each result/answer with a matching `re` becomes Settled, once (by bus id). */
function ingestBus(dir: string, pos: string[]): number {
  requireLedger(dir);
  if (pos.length !== 1) throw new Usage("give one path: ens ingest-bus <sends.jsonl>");
  let text: string;
  try { text = fs.readFileSync(pos[0], "utf8"); } catch (e) { return reject(`cannot read ${quote(pos[0])}: ${(e as Error).message}`); }
  const sends: BusSend[] = [];
  let bad = 0;
  for (const raw of text.split("\n")) {
    if (raw.trim() === "") continue;
    let row: unknown;
    try { row = JSON.parse(raw); } catch { bad++; continue; }
    const sd = parseSend(row);
    if (sd) sends.push(sd); else bad++;
  }
  let owed = 0, settled = 0;
  try {
    appendLine(dir, (lines) => {
      const evs = busEvents(sends, reduce(lines));
      const built: string[] = [];
      for (const e of evs) {
        const err = validateEvent("backend", e.ev, e.d);
        if (err) { bad++; continue; }
        const line = buildLine(nowIso(), "backend", e.ev, e.d);
        if (lineTooLong(line)) { bad++; continue; }
        built.push(line);
        if (e.ev === "Owed") owed++; else settled++;
      }
      if (built.length === 0) throw new NothingToWrite();
      return built.join("\n");
    }, () => {
      const { state, facts, anomalies } = load(dir);
      writeBoard(dir, renderBoard(state, anomalies, facts));
    }, { create: false });
  } catch (e) {
    if (!(e instanceof NothingToWrite)) throw e;
  }
  if (bad > 0) process.stderr.write(`ens: ingest-bus: ${bad} row${bad === 1 ? "" : "s"} skipped\n`);
  out(JSON.stringify({ owed, settled, bad }));
  return 0;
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
    if (e.why) logRefusal(e.why, process.argv.slice(2));
    process.exitCode = 3;
  } else {
    process.stderr.write(`ens: internal error: ${quote((e as Error)?.message ?? e)}\n`);
    process.exitCode = 3;
  }
}
