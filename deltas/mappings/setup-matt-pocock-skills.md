# setup-matt-pocock-skills

## setup-matt-pocock-skills/SKILL.md

### setup-choice-wording

Describe meaningful choices directly rather than using Git-adjacent terminology.

```op
anchor: |-
  Give a one-line explainer only when the choice genuinely branches;
find: choice genuinely branches;
content: options have meaningfully different consequences;
```

### triage-labels-bullet

Triage applies to implementation and local manual acceptance tickets; decision lifecycle is fixed by the tracker.

```op
anchor: |
  - **Triage labels**: the strings used for the five canonical triage roles
find: strings used for the five canonical triage roles
content: triage vocabulary for implementation and local manual acceptance tickets
```

### section-b-defaults

Section B configures triage roles, separate from decision-ticket lifecycle states.

```op
anchor: |
  The defaults are the five canonical roles, each label string equal to its name: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. On **yes**, write them as-is. Only if the user says no, usually because their tracker already uses other names (e.g. `bug:triage` for `needs-triage`), collect the overrides so `triage` applies existing labels instead of creating duplicates.
find: The defaults are the five canonical roles, each label string equal to its name: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. On **yes**, write them as-is. Only if the user says no, usually because their tracker already uses other names (e.g. `bug:triage` for `needs-triage`), collect the overrides so `triage` applies existing labels instead of creating duplicates.
content: The default triage labels are `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, and `wontfix`. On **yes**, write them as-is. Otherwise map those roles to the tracker’s existing labels.
```

## setup-matt-pocock-skills/triage-labels.md

### triage-labels-body

Keep implementation triage roles and overrides here; point to tracker conventions for decision states.

```op
anchor: |
  The skills speak in terms of five canonical triage roles. This file maps those roles to the actual label strings used in this repo's issue tracker.

  | Label in mattpocock/skills | Label in our tracker | Meaning                                  |
  | -------------------------- | -------------------- | ---------------------------------------- |
  | `needs-triage`             | `needs-triage`       | Maintainer needs to evaluate this issue  |
  | `needs-info`               | `needs-info`         | Waiting on reporter for more information |
  | `ready-for-agent`          | `ready-for-agent`    | Fully specified, ready for an AFK agent  |
  | `ready-for-human`          | `ready-for-human`    | Requires human implementation            |
  | `wontfix`                  | `wontfix`            | Will not be actioned                     |

  When a skill mentions a role (e.g. "apply the AFK-ready triage label"), use the corresponding label string from this table.

  Edit the "Label in our tracker" column to match whatever vocabulary you actually use.
find: |-
   skills speak in terms of five canonical triage roles. This file maps those roles to the actual label strings used in this repo's issue tracker.

  | Label in mattpocock/skills | Label in our tracker | Meaning                                  |
  | -------------------------- | -------------------- | ---------------------------------------- |
  | `needs-triage`             | `needs-triage`       | Maintainer needs to evaluate this issue  |
  | `needs-info`               | `needs-info`         | Waiting on reporter for more information |
  | `ready-for-agent`          | `ready-for-agent`    | Fully specified, ready for an AFK agent  |
  | `ready-for-human`          | `ready-for-human`    | Requires human implementation            |
  | `wontfix`                  | `wontfix`            | Will not be actioned                     |

  When a skill mentions a role (e.g. "apply the AFK-ready triage label"), use the corresponding label string from this table.

  Edit the "Label in our tracker" column to match whatever vocabulary you actually use.
content: |-
  se labels apply to implementation and local manual acceptance tickets. For decision-ticket states, read the Wayfinding operations in `issue-tracker.md`.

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
```

## setup-matt-pocock-skills/issue-tracker-local.md

### local-conventions

Document the local ticket folders and the shared sequence for tickets cut from the contract.

```op
anchor: |
  - Implementation issues are one file per ticket at `.scratch/<feature-slug>/issues/<NN>-<slug>.md`, numbered from `01`, never a single combined tickets file
find: Implementation issues are one file per ticket at `.scratch/<feature-slug>/issues/<NN>-<slug>.md`, numbered from `01`, never a single combined tickets file
content: |-
  **Decision tickets** (planning): `.scratch/<feature-slug>/decision/<NN>-<slug>.md`, numbered from `01`
    → Produced by `/wayfinder`; see Wayfinding operations below.
  - **Implementation tickets**: `.scratch/<feature-slug>/implementation/<NN>-<slug>.md`
  - **Manual acceptance tickets**: `.scratch/<feature-slug>/manual/<NN>-<slug>.md` for approved Rapid iteration checks.
  - `/to-tickets` publishes one file per implementation or manual acceptance ticket, using one sequence from `01` across both folders.
```

### local-decision-handoff

Keep current decision handoffs separate from append-only discussion history; Wayfinder owns their contents and lifecycle.

```op
anchor: |-
  - Comments and conversation history append to the bottom of the file under a `## Comments` heading
find: |-
  Comments and conversation history append to the bottom of the file under a `## Comments` heading
content: |-
  Discussion history belongs under `## Comments`. Decision tickets keep one current `## Handoff` before `## Question`; Wayfinder's Local ticket handoff section defines its contents and updates.
```

### local-status-field

Keep lifecycle independent of implementation triage.

```op
anchor: |
  - Triage state is recorded as a `Status:` line near the top of each issue file (see `triage-labels.md` for the role strings)
find: Triage state is recorded as a `Status:` line near the top of each issue file (see `triage-labels.md` for the role strings)
content: Record a `Status:` line near the top of each ticket. Decision tickets use the lifecycle below. Implementation and manual acceptance tickets use the triage roles from `triage-labels.md` when configured.
```

### local-blocking

A resolved disposition is not evidence that a prerequisite was supplied.

```op
anchor: |
  - **Blocking**: a `Blocked by: NN, NN` line near the top. A ticket is unblocked when every file it lists is `resolved`.
find: file it lists is `resolved`.
content: listed decision ticket is `resolved` and its recorded outcome satisfies the prerequisite. For a blocker listed in the map’s Out of scope, follow wayfinder’s disposition dependency review; status alone never unblocks its dependents.
```

### local-publish

Publish each local ticket in the folder for its type.

```op
anchor: |-
  Create a new file under `.scratch/<feature-slug>/` (creating the directory if needed).
find: under `.scratch/<feature-slug>/` (creating the directory if needed)
content: in the ticket's folder listed under Conventions. Create that folder only if needed
```

### local-map-and-child

Child tickets are decision tickets with the open/claimed/resolved vocabulary.

```op
anchor: |
  - **Map**: `.scratch/<effort>/map.md` (the Notes / Decisions-so-far / Fog body).
  - **Child ticket**: `.scratch/<effort>/issues/NN-<slug>.md`, numbered from `01`, with the question in the body. A `Type:` line records the ticket type (`research`/`prototype`/`grilling`/`task`); a `Status:` line records `claimed`/`resolved`.
find: **Child ticket**: `.scratch/<effort>/issues/NN-<slug>.md`, numbered from `01`, with the question in the body. A `Type:` line records the ticket type (`research`/`prototype`/`grilling`/`task`); a `Status:` line records `claimed`/`resolved`.
content: **Decision ticket**: `.scratch/<effort>/decision/<NN>-<slug>.md`, numbered from `01`, with the question in the body. `Type:` records the processing method (`research`/`prototype`/`grilling`/`task`). `Status:` is only `open` (unclaimed), `claimed` (being worked), or `resolved` (decision or confirmed out-of-scope disposition recorded, independent of production delivery).
```

### local-frontier

Keep the planning frontier limited to decision tickets.

```op
anchor: |
  - **Frontier**: scan `.scratch/<effort>/issues/` for files that are open, unblocked, and unclaimed; first by number wins.
find: `.scratch/<effort>/issues/`
content: `.scratch/<effort>/decision/`
```

### local-resolve

Delegate completion to wayfinder instead of duplicating its step order.

```op
anchor: |
  - **Resolve**: append the answer under an `## Answer` heading, set `Status: resolved`, then append a context pointer (gist + link) to the map's Decisions-so-far in `map.md`.
find: append the answer under an `## Answer` heading, set `Status: resolved`, then append a context pointer (gist + link) to the map's Decisions-so-far in `map.md`.
content: follow wayfinder’s Work through the map procedure. For a confirmed out-of-scope disposition, use its Out of scope procedure.
```
