# Ensemble design

**v0.8 for review, 17-Dec-2026.** Nothing gets built until you approve it. The mechanism, its properties, port contracts, tests and build lanes are in [MACHINE.md](MACHINE.md).

## In one page

Ensemble runs AI agents on long, complex work for one owner on one small server. You talk to it in a chat, you see the work on GitHub, and it asks you for something only when nothing else can do it.

- **One state machine runs everything.** It's code, not an agent. Models, agents, GitHub, the server, the clock and you are only sources of events. The machine is model-checked on its real code. <!-- polish:allow SESSION_REF,CONVERSATION -->
- **The log is the only truth.** Replies, the board and GitHub are generated from it. Nothing an agent says counts as a fact. <!-- polish:allow SESSION_REF,CONVERSATION -->
- **Models judge, code acts.** A plan, a review or a decision comes back as one choice from a menu the code built, and the code checks it again before acting.
- **One leader, one backend per priority, many workers.** You talk only to the leader. Each active goal has a backend that owns it, and workers do the tasks.
- **Workers are sandboxed agents**, one per attempt. They never talk to you or to each other.
- **You're asked only** to prove identity, decide what blocks work, hand over a secret or, as a last resort, do a manual step. Asks reach you on one card from the leader, ordered by what waiting costs, batched into at most two short sittings a day.
- **Every loop has a budget.** No retry, re-plan or wait can go on for ever without reaching you.

## Decisions <!-- polish:allow SESSION_REF,CONVERSATION -->

### Decided

1. One verifiable state machine: a pure Rust `step(state, event) → (state, effects)`, an outbox, Stateright on the real function. The TypeScript adapter and plugin hold no state.
2. **Your chat is the leader.** It is the only agent you talk to, and it decides at the very high level: which goals, their values, who owns each, and, only when necessary, shelving or reordering one, with the reason recorded. It judges results, not how they were reached. Medium and low decisions belong to backends and workers, except what only you can give (identity, secrets, money, physical presence, root, deploy or publish, messages to people, genuine preferences). The leader delegates aggressively, never relays status or errors, and never works inline. It reads the whole record and every agent's status to find what is true, and it builds the one card you get. Its writes are your commands, carrying your words verbatim, its decisions at its own level, and its investigation notes. No worker traffic reaches it. A rule you set takes effect at once and comes back on the next card for you to correct; there is no confirmation round. A leader may own other leaders: its reports are backends (one priority each) or sub-leaders (a whole program with its own backends). To its parent, a sub-leader is like a backend, judged on outcomes. Owner-only items flow up the chain, and only the top leader talks to you.
3. The kernel log is the only truth, with its own backup. A private state repo is a read-only view. GitHub is a one-way projection; your comments there are input.
4. You're involved only for identity, blocking decisions, secrets and, as a last resort, manual steps. At most two sittings a day of 15-20 minutes. σ stays. Before a program announces sittings or plans steps that need tests, a test notice has reached your phone and agents have a sanctioned way to run test suites and heavy jobs; without that, machine work lands on you.
5. Planning, reviewing and deciding sit behind one interface. Warm or fresh agents: decided by measurement.
6. Workers are Paseo agents, one per task attempt, isolated by the OS.
7. You see the exact list of host changes before any root step.
8. The repo is public; host details stay in a private appendix.
9. **Every open goal is worked in score order.** Each goal's score rises with the time since its last outcome (item 15), and the box's capacity goes to the highest scores first. While the top goal waits only on you, lower goals use the box, and they yield the moment it can run. The leader may shelve a goal, or reorder goals, only when necessary, and records the reason. An idle box while some goal has work that isn't waiting on a delivered owner item is a fault its owner, the goal's backend, answers for.
10. **Deploy repos merge on review and passing tests.** Only the deploy is gated, by a release window or your tap, after draining.
11. **One decider per scope, tiered by level of concern, with a default delegation.** The leader decides at the very high level, a backend at the medium level for its own goal, and a worker at the low level for its own task. You decide only what is yours: the items in item 2. Each level decides what is reversible and inside its scope and budget, and reports it. Anything irreversible, high-impact, low-confidence or above its level goes up one level, and what only you can give reaches you on the leader's card. A choice taken for you is shown as "decided for you", never as your answer. No delegation lifts a budget unless it names budgets. Decisions relayed to you and left unanswered carry over; a recommended option is taken for you only for decision kinds you list, and that list starts empty. "you decide" takes it, but never for an irreversible option.
12. **Every wait is a watch.** No clock wakes the oracle. The kernel wakes on log appends, host events, watched files and jobs, and the earliest deadline it computes from state; `Tick` drives the kernel, never an oracle call. The oracle is called only as an effect that needs judgment: planning, briefs, judging, writing cards.
13. **The running system changes through one door.** Every change to skills, wakes, models or code is a change record with a metric, guards and a prepared revert, approved by its class; host and outward-facing changes are yours. See [EVOLUTION.md](EVOLUTION.md).
14. **Roles are personas, each built around one artifact.** A persona says who the role is, what it cares about, what it lets go of, and how it treats the levels above and below it. Code puts one artifact in front of each role every turn: the leader's priority board, a backend's goal header, a worker's brief, the observer's findings. The persona supplies the why and the artifact the what. A few short ground rules sit apart as hard limits. Each comes from a recorded failure and is removed once it stops firing. Persona text alone changes little, so anything that must hold whatever the persona says is enforced by code.
15. **A prioritizer keeps all work on what matters most.** It is code in the core, not a separate process. A goal's value is derived from the record of your requests and how hard you pushed each one, and you can override any value in one word. Its cost grows with neglect: the time since the goal's last outcome. Progress is an outcome you would recognise, a milestone, never a finished task. Your stated order is enforced, and a tooling goal has no value of its own and ranks only through the goals it serves. Three things make it bite:
    - a header at the top of every coordinator turn showing its goal, rank, time since its last outcome, what blocks it and any alarm;
    - ownership: a backend can start work only for its own goal, and capacity goes to the highest scores first;
    - alarms armed on the clock, so a silent program still raises them: a goal with no outcome for 12 hours (6 for the top goal) wakes its owner and then the leader, and waiting, even on you, is no excuse.

    The only alarm that reaches you by itself is a goal lowered or shelved while it had an alarm open.

### Needed from you

Reply like a sitting, e.g. "1A 2A 3A 4A 5A".

1. **Build order** (below).
   A) capabilities first, then parts replaced one at a time, then the effect-carrying parts as one verified unit (suggested)
   B) Stage A as one build first
2. **When plans start.**
   A) at once, unless a step is irreversible or the plan is over budget; your steps in it still wait for a sitting (suggested) <!-- polish:allow SESSION_REF,CONVERSATION --> <!-- polish:allow HISTORY_SELFREF -->
   B) every plan waits for your ok
3. **Memory for agents.** At measured peak use, the higher cap fits 4-5 workers. The lower fits 1, and none while the chat is open. <!-- polish:allow SESSION_REF,CONVERSATION -->
   A) the higher cap (suggested)
   B) the lower cap
4. **GitHub identity from Stage B.** Stage A uses your existing token on a test repo.
   A) a GitHub App, so its writes are never read as yours (suggested)
   B) a bot account

5. **Licence.** Paseo is Apache-2.0, so no licence split is needed.
   A) Apache-2.0 for the whole repo (suggested)
   B) another licence

Before Stage B you'll get the exact host-change list as its own card.

## What you see

- **Chat.** One reply to each message, worded by the kernel. What the kernel says unprompted comes batched: at most one batch every 10 minutes outside a sitting, never one per event.
- **The board.** A pinned GitHub issue, edited only when something changes. Each goal's issue holds its plan and status. "?" returns the same text.
- **Sittings.** At most two a day, only when something waits on you, with a time budget, grouped by place. Any message from you also opens one. An away window never holds back the emergency list.
- **Phone.** A quiet "sitting ready". A loud notice only for a short, fixed list of emergencies.
- **GitHub reactions** on your comments: 👀 noted, 👍 accepted, 🚀 done, 😕 unclear (with one reply).

**Plan ready (chat)**
```
#14 planned: ship the server update
Done when: switch ok, gate test
passes, server boots it (assumed)
4 steps · ~1 h 20 m agent time
Target 1 h 08 m (σ 0.85)
From you: 1 phone tap, ~3 min
Started. #12 and #13 keep going.
Say: show plan · hold #14 · #14 first
```

**The board**
```
STOPPED by you at 10:40: #13
Say "go" to resume it.

WAITING ON YOU · 2
Next sitting 18:00 · ~6 min · phone
1 #14 reboot tap · 3 min · root
2 #12 old backups: delete keys?
  suggested: keep · blocks T7

RUNNING · 2 · memory 7.1 of 9 GB
- #14 build release · since 15:12
- #12 sort commits · since 15:31

WAITING, NOT ON YOU · 3
- #13 UI polish · stopped by you
- #14 switch · after build, tap 1
- #12 tests · memory (needs 0.7 GB)

TODAY 3 done · 1 memory kill
(retried) · 2.1 h · 38% of week
checked 15:40
Say: ? · stop · #N first · at laptop
```

**A sitting**
```
Sitting 18:00-18:15 · phone · ~7 min
Answer together: "1B 2 later 3 go"

1 #12 Old backups hold server keys
  A) delete the keys from them
     can't be undone: type
     "1 delete keys"
  B) keep for now (suggested)
  Blocks T7. Waiting costs nothing.

2 #15 Local edits in a config repo
  3 files: 1 port, 2 comments
  A) keep (suggested) B) overwrite

3 #14 Reboot the server · ~3 min
  "3 go": agents stop and save,
  checks rerun, then the tap comes
  (~2 min). Now: load 2.1, 5 GB
  free, disk 61%.

Not here: 1 laptop step · "at laptop"
Finished early? "done"
```

## Things you can say

- **A new piece of work.** Planning starts; the plan-ready message follows.
- **"make it a single script"**, about something that exists: a small goal that starts at once.
- **"stop", "pause #12 until 6".** Agents stop at once, work saved. "go" or "resume #12" undoes it.
- **"#7 is urgent", "#7 can wait", "#7 by Friday".** Each overrides that goal's value in one word, and the reply confirms it in a line.
- **"#7 first".** #7 is expedited above every other goal, and the rest still run in score order around it. The newest such word wins, and the older goal drops back to its previous value.
- **"drop #12".** Its agents stop; your items for it are withdrawn.
- **"1A", "2 later", "you decide".** Irreversible options are typed out: "1 delete keys".
- **"at laptop for 20 min".** A sitting now, or the next item for that place and when it's due.
- **"?", "why #12?", "who set this limit?"**
- **"σ = 0.85", "always run the gate test".** Settings change at once; a rule comes back worded for your yes.

Comments on PRs and goal issues work the same way.

## A busy day

1. **07:30.** You write three goals and say the clean-up comes first. One reply: the clean-up is expedited, and the others are worked in score order around it.
2. **07:45.** The clean-up's plan arrives in chat with your part listed: one root tap, one on-site step, one decision. It starts at once; your steps wait for a sitting.
3. **08:30.** A worker needs a 30-minute build. It saves and ends; the build goes to the job runner, and the work resumes from its checkpoint after.
4. **10:10.** The clean-up waits on you, so the other goals use the whole box, in score order. When you answer, they yield within minutes.
5. **10:40.** You type "stop". Everything stops at once and is saved. "Stopped 3 goals. New goals still start. Meant one? 'stop only #12'."
6. **11:30.** "At home for 15 min" opens a sitting with the disk step and the reboot tap. "3 go": agents stop, checks rerun, the tap arrives.
7. **15:40.** The agent host restarts. Nothing lost counts against the tasks; they restart from checkpoints. <!-- polish:allow SESSION_REF,CONVERSATION -->
8. **16:00.** You comment "rename the flag" on a PR. It goes back to its worker with your words: 👍 now, 🚀 when merged.
9. **18:00.** The sitting: two decisions in one message. You answer one "later", and it is never decided for you.
10. **18:30.** The clean-up is done. The release repo's PRs merged during the day; the deploy waits for its window and drains first.

## Build plan

The kernel is reached while the bootstrap keeps running, in three parts (order in [REPLACEMENT.md](REPLACEMENT.md), method in [EVOLUTION.md](EVOLUTION.md)):

1. **Capabilities first.** A sanctioned runner for tests and heavy jobs, and notice delivery that is tested at start. In the first run their absence caused most of the harm you saw: commands handed to you, and cards you were never told about.
2. **Separable parts, one at a time.** The core (validated log, typed waits, budgets, checks), the wake gate, and the lead's validated `submit`. Each is a measured change: shadowed against the live log, then switched with a prepared revert.
3. **The effect-carrying parts as one verified unit.** The run supervisor, outbox, sittings and admission are built together in Rust with Stateright on the real `step`, shadowed against the live log, and switched as one change. "Log before effect" holds only once every effect comes out of `step`, so swapping these one at a time would prove nothing.

The stages below are content sets: what the finished kernel holds, grouped by the host changes each needs. They are not the build order.

### Stage A: overnight walking skeleton

**In:**
- the core crate (types, `step` and invariants for Stage A features), plus Stateright on small configs;
- the shell: SQLite log, outbox, clock, replay;
- the TypeScript adapter: create/send/cancel/observe;
- front agent tools over rmcp with caller authentication;
- commands: goal, hold/stop, priority, release, cancel, answer (including "you decide" and "later"), "?";
- workers as Paseo agents with Claude Code root-free deny settings and per-run Landlock via landrun (unprivileged), each with its own clone and a structured result;
- judgment as a fresh agent per request; <!-- polish:allow SESSION_REF,CONVERSATION -->
- GitHub projection on a test repo with the existing token: goal issue body as the board, a PR per change, comment intake with reactions;
- merge policy `auto` only;
- decisions batched into fixed-time sittings, with an ntfy "sitting ready" notice;
- synthetic load tests with fake agents.

**Out:**
- the separate worker OS user and sudo wrapper;
- identity, secret and manual owner steps;
- root steps, arm-ahead, deploy gating, reboot drain;
- the warm judgment session;
- the state repo view, digest, auto-take list, rules/shadow mode;
- nightly trace validation, the GitHub App, default port implementations;
- job runner integration, CI routing, the second machine.

**Prerequisites:**
- this spec reviewed;
- contracts (enums, port traits, JSON-RPC schema) frozen first;
- Rust builds through the job queue one at a time;
- nothing needs root.

### Stage B: host changes and your steps

It starts after you approve the exact host-change list. It adds:
- a separate worker user, through a pinned root wrapper with per-run memory caps;
- the permission gate with its own fast judgment lane;
- CI results (the job runner itself comes first: part 1 above);
- identity, secret and manual steps with checks before and after;
- the GitHub App, the state repo view and nightly log checks.

### Stage C: server operations

- root steps that drain first;
- deploy gating by release window or tap;
- arm-ahead, if the approval app supports it;
- the busy day above, for real.

Each stage's parallel lanes and their interfaces are in [MACHINE.md](MACHINE.md) §15, and what v1 leaves out is in §16.
