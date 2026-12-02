# Triage Labels

These labels apply to implementation and local manual acceptance tickets. For decision-ticket states, read the Wayfinding operations in `issue-tracker.md`.

| Role            | Label in our tracker | Meaning                                  |
| --------------- | -------------------- | ---------------------------------------- |
| needs-triage    | needs-triage         | Maintainer needs to evaluate this item   |
| needs-info      | needs-info           | Waiting on reporter for more information |
| ready-for-agent | ready-for-agent      | Fully specified, ready for an AFK agent  |
| ready-for-human | ready-for-human      | Requires human action                    |
| wontfix         | wontfix              | Will not be actioned                     |

For local manual acceptance, `ready-for-human` identifies who runs the check. Check `Blocked by` for prerequisites. Record acceptance only when the user confirms the result.

When a skill names a triage role, use its mapped label. Edit the "Label in our tracker" column to match existing labels.

Implementation progress uses `in-progress` while being implemented and `closed` when implemented, tested, and merged.
