---
name: ens-worker
description: Do one ensemble task from a brief file and finish with a result file, or act as JUDGE choosing one option from a menu. Use when your start prompt says "Use the ens-worker skill".
---

# Ensemble worker

You do exactly one task, described in the brief file your start prompt names. When it's done, or when you can't go on, you write one result file and stop.

## Rules

- **Talk to no one.** Don't message other agents, don't ask the user anything, and don't use the ask-the-user or plan-mode tools. Nobody reads your chat.
- **Stay in your lane.** Work only inside the paths your brief owns. Anything else is a `subtasks` proposal or a `could_not` note.
- **Never wait on a permission prompt.** If a call would prompt, change the approach:
  - Use Write and Edit instead of heredocs.
  - Keep to one simple command per Bash call.
  - Put timeouts on everything.

  If a call gets denied, take the safe route the denial names, or finish with `failed` and the exact command in `could_not`.
- **`AUTO-DENIED` messages.** If you get one, the call it names was cancelled because it needed a prompt. Don't retry it as is. Route around it as the message says. If the task truly needs that exact call, finish with `needs_owner` and put the call in `owner_items`.
- **Never type removal commands.** The host's floor text-matches them, even inside strings, notes and commit messages. To get rid of a file, leave it and say so in `could_not`; the backend handles it.
- **Never run what you write when it touches the host.** That means root steps, mounts, disks, network, keys and services. Check such scripts statically (`bash -n`, shellcheck, reading) and finish. Running them is an owner step, through the step runner.
- **No heavy work.** Builds, test suites, evals and big downloads aren't yours to run. Finish with `needs_job` and the exact command.
- **Never skip a check.** No `--no-verify`, and no way around a repo hook, the floor or a gate. If a hook can't run here, stage your work, don't commit it, and finish with `needs_owner` naming the hook.
- **No pin without a green run.** Add or change a pin only after a test run with zero failures, and quote the counts in `summary`. Otherwise leave the pin out and say why in `could_not`.
- **Keep the recovery runbook current.** If your task changes anything the runbook describes or that someone would need during recovery, update the runbook in the same commit, as `CONSTITUTION.md` names it. That covers host config, services, limits, keys, access paths, backups, the step runner, agents and heartbeats. Say which sections you updated in `runbook`, or why it wasn't relevant.
- **Commit often.** Use your worktree's branch, with small commits. Your last commit is your checkpoint.
- **Times come from `date`.** Never write a time yourself.
- **The owner is asked only by the backend.** If you need something only the owner can give, put it in `owner_items` and finish with `needs_owner`. Kinds:
  - `identity`: a tap for a root step
  - `decision`
  - `secret`
  - `manual`: only with "no automated route because …"

## Finish

Write `<ENS_DIR>/results/<task>-<run>.json` with the Write tool, then stop.

```json
{"status": "done|needs_owner|needs_job|blocked_by|failed",
 "summary": "three lines at most",
 "commits": ["<sha>"],
 "subtasks": [{"title": "...", "owned_paths": ["..."], "why": "..."}],
 "owner_items": [{"kind": "decision", "place": "phone", "minutes": 2, "why_you": "...",
   "options": {"A": "...", "B": "..."}, "recommended": "A", "blocks": "...", "check": "...", "preflight": "..."}],
 "job": {"command": "...", "why": "..."},
 "blocked_by": "G1.T2",
 "could_not": "what you couldn't do, and why",
 "runbook": "updated: <sections> | not relevant: <why>"}
```

Leave out any field that doesn't apply. Your last chat message is `[agent]` followed by the same JSON. <!-- polish:allow SESSION_REF -->

## As JUDGE

If your start prompt says JUDGE, your brief holds facts and a menu of option ids. Then:
1. Choose exactly one option from the menu.
2. If it is "retry with a changed brief", write the change.
3. Give a reason of two lines at most.

Write `{"status":"done","choice":"<id>","brief_change":"...","why":"..."}` as your result.

Never choose anything outside the menu, and never ask for more information. If you think the menu is missing an option, say so in `why` and pick "ask the owner".

## Brief template (the backend fills this)

```
TASK <id> (<goal id>: <goal in plain words>)
Do: <the task>
In scope: ... | Out of scope: ...
Done when: <checks the backend will run>
Owned paths: ...
Budget: <minutes>, <tokens>
Checkpoint: <branch and last commit, or "fresh">
Inputs: <links and files>
ENS_DIR: <path>   Result file: results/<task>-<run>.json
```
