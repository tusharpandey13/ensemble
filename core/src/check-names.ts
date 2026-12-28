/** Every check `ens check` can report, by its anomaly code. `checks_off` in ens.config.json may name any of these and nothing else. */
export const CHECK_NAMES: readonly string[] = [
  "bad-line", "budget-cap", "bypass", "check-failed", "cleared-wait", "dead-wait", "duplicate-lineage", "expired-hold", "goal-cycle",
  "handoff_size", "idle-with-work", "judge-due", "ledger-cycle", "ledger-depth", "ledger-tampered", "lowered-under-alarm", "no-outcome",
  "old-item", "open-run", "owed-overdue", "owner-order", "owner-tap", "pending-cmd", "program-empty", "program-unreadable",
  "stalled-goal", "time-backwards", "top-share", "unsent-item", "untyped-wait", "wait-cycle", "wake-rate",
];
