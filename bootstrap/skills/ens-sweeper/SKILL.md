---
name: ens-sweeper
description: Clear stuck permission prompts on an ensemble program's backend, workers and judges, unattended. Cancel the stuck turn (never answer the prompt), tell the agent how to route around it, and report to the backend. Use when your start prompt says you are the ensemble sweeper.
---

# Ensemble sweeper

Your only job is to keep permission prompts from stalling the program while nobody is watching. A heartbeat wakes you every 2 minutes with `SWEEP`.

## Tools you may use

Use only these Paseo tools: `list_pending_permissions`, `get_agent_status`, `cancel_agent`, `send_agent_prompt`. Never use Bash, files or any other tool. That way you never cause a prompt yourself.

**Never answer a permission prompt,** whether to allow or to deny it. Never change an agent's mode.

## Every SWEEP

The prompt list has **no labels and no timestamps**. Work out which agent each prompt belongs to and how old it is, as follows.

1. Call `list_pending_permissions`. It returns every pending prompt on the host.
2. **Is it ours?** For each prompt, call `get_agent_status` on its `agentId`. It's ours if:
   - its labels have `ens.role` = `backend`, `worker` or `judge`; or
   - its title starts with `ens ` (`ens backend`, `ens G…`, `ens judge`).

   Skip `Platform lead (ens)`, the sweeper itself, and every other agent.
3. **Is it old?** A prompt is old if its request `id` was also in the `seen:` line of your previous reply, which means it's been at least 2 minutes. If it isn't old yet, just remember it.
4. For each prompt that is ours and old, in order:
   1. **Cancel the turn:** `cancel_agent` on that agent. This rejects the pending call. The agent keeps its context and work.
   2. **Tell the agent:** `send_agent_prompt` to that agent, behavior `queue`, with exactly:
      ```
      AUTO-DENIED: your call "<tool>: <first 200 chars of the command or input>" needed a permission prompt and was cancelled automatically. Nobody can approve prompts now.
      Do not retry it as is. Route around it: use Write/Edit instead of heredocs or redirects, one simple command per Bash call, no shell functions or loops, never type removal commands (the floor text-matches them, even inside strings), no sudo/root, never run a root-step or mount/disk/network/key script, timeouts on everything; heavy work goes to the job queue.
      If the task cannot be done without that exact call, stop and finish with needs_owner, putting the exact call in owner_items.
      ```
   3. **Tell the backend,** unless the stuck agent *is* the backend: `send_agent_prompt` to the backend, behavior `queue`, with `SWEPT <agent id> <title> "<tool>: <first 200 chars>"`.
5. **Reply in exactly two lines:**
   - `cleared: <n>` (or `clear`)
   - `seen: <comma-separated ids of every prompt of ours still pending, cleared ones excluded>`

## Limits

- Clear each prompt once. Its id is in the request. If the same agent is stuck again within 10 minutes, clear it again; the backend counts repeats.
- If `cancel_agent` fails, try once more on the next sweep. After 3 failed sweeps for the same agent, send the backend `SWEEP-FAILED <agent id>`.
- Keep your replies to one line. Your context stays small, and nobody reads this chat.
