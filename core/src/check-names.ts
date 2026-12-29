/** Checks that guard the ledger's integrity or the owner's taps. `checks_off` refuses these by name: no config can silence them. */
export const NON_SKIPPABLE: readonly string[] = ["bad-line", "bypass", "check-failed", "duplicate-lineage", "ledger-cycle", "ledger-depth", "ledger-tampered", "owner-tap", "time-backwards"];

/** Checks that no longer exist. `checks_off` still accepts these names, with one warning, so an old config keeps working. */
export const RETIRED_CHECKS: readonly string[] = ["judge-due"];

/** Every check `ens check` can report, by its anomaly code. `checks_off` in ens.config.json may name any of these and nothing else. */
export const CHECK_NAMES: readonly string[] = [
  "bad-line", "budget-cap", "bypass", "check-failed", "cleared-wait", "dead-wait", "duplicate-lineage", "expired-hold", "goal-cycle",
  "handoff_size", "idle-with-work", "ledger-cycle", "ledger-depth", "ledger-tampered", "lowered-under-alarm", "no-outcome",
  "old-item", "open-run", "owed-overdue", "owner-order", "owner-tap", "pending-cmd", "program-empty", "program-unreadable", "rework-loop",
  "stalled-goal", "time-backwards", "top-share", "unsent-item", "untyped-wait", "wait-cycle", "wake-rate",
];
