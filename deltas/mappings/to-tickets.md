# to-tickets

## to-tickets/SKILL.md

### local-path

Publish approved local tickets by partition, with one sequence across the two folders. Real tracker publication keeps its existing rules.

```op
anchor: |
  Publish the approved tickets. **How** depends on the tracker `/setup-matt-pocock-skills` configured; the tickets are the same either way, only the shape of the blocking edges changes:

  - **Local files** → write one file per ticket under `.scratch/<feature-slug>/issues/<NN>-<slug>.md`, numbered from `01` in dependency order (blockers first). Each file's "Blocked by" lists the numbers/titles it depends on. Use the per-ticket file template below: one ticket per file, never a single combined file.
find: |-
  **How** depends on the tracker `/setup-matt-pocock-skills` configured; the tickets are the same either way, only the shape of the blocking edges changes:
content: |-
  Use the rules for the configured tracker:
find: |-
  write one file per ticket under `.scratch/<feature-slug>/issues/<NN>-<slug>.md`, numbered from `01` in dependency order (blockers first). Each file's "Blocked by" lists the numbers/titles it depends on. Use the per-ticket file template below: one ticket per file, never a single combined file.
content: |-
  use the matching template. Write one file per implementation ticket to `.scratch/<feature-slug>/implementation/<NN>-<slug>.md` and one per manual acceptance ticket to `.scratch/<feature-slug>/manual/<NN>-<slug>.md`. Create `manual/` only when publishing approved manual acceptance tickets. Use one sequence from `01` across both folders in dependency order (blockers first). List blockers by number in each ticket's `Blocked by` field. Use mapped triage labels for `Status` when configured.
```

### contract-input

A ticket set is cut from an approved contract: the description and opening paragraph say so.

```op
anchor: |
  ---
  name: to-tickets
  description: Break a plan, spec, or the current conversation into a set of tracer-bullet tickets, each declaring its blocking edges, published to the configured tracker (edges as text in one file per ticket locally, or native blocking links on a real tracker).
  disable-model-invocation: true
  ---

  # To Tickets

  Break a plan, spec, or conversation into a set of **tickets**: tracer-bullet vertical slices, each declaring the tickets that **block** it.

  The issue tracker and triage label vocabulary should have been provided to you. If not, tell the user to run `/setup-matt-pocock-skills`.

find: |-
   plan, spec, or the current conversation into a set of tracer-bullet tickets, each declaring its blocking edges, published to the configured tracker (edges as text in one file per ticket locally, or native blocking links on a real tracker).
  disable-model-invocation: true
  ---

  # To Tickets

  Break a plan, spec, or conversation into a set of **tickets**: tracer-bullet vertical slices, each declaring the tickets that **block** it.
content: |-
  n approved contract into tickets with promise coverage and blocking edges, then publish them to the configured tracker.
  disable-model-invocation: true
  ---

  # To Tickets

  Turn an approved contract into **tickets**. Each ticket names the promises it covers or unblocks and the tickets that **block** it.
```

### contract-gate

Gather context reads the contract, and stops when none exists.

```op
anchor: |

  ### 1. Gather context

  Work from whatever is already in the conversation context. If the user passes a reference (a spec path, an issue number or URL) as an argument, fetch it and read its full body and comments.

  ### 2. Explore the codebase (optional)

find: spec path, an issue number or URL) as an argument, fetch it and read its full body and comments.
content: |-
  contract path, an issue number or URL) as an argument, fetch it and read its full body and comments. The contract links the spec it came from, so read the spec too.

  **A ticket set is cut from an approved contract.** If no contract exists for this work, stop and tell the user to run `/to-contract` first. Do not reconstruct the promises or the seams here — a ticket set built without them is guesswork.
```

### delivers

Every ticket declares Delivers / enabling, and a split promise names the ticket that owns its tests.

```op
anchor: |

  Give each ticket its **blocking edges**: the other tickets that must complete before it can start. A ticket with no blockers can start immediately.

  <oh-my-wayfinder:insert>**Wide refactors are the exception to vertical slicing.** A **wide refactor** is one mechanical change (rename a column, retype a shared symbol) whose **blast radius** fans across the whole codebase, so a single edit breaks thousands of call sites at once and no vertical slice can land green. Don't force it into a tracer bullet; sequence it as **expand–contract**. First expand: add the new form beside the old so nothing breaks. Then migrate the call sites over in batches sized by blast radius (per package, per directory), each batch its own ticket blocked by the expand, keeping CI green batch to batch because the old form still exists. Finally contract: delete the old form once no caller remains, in a ticket blocked by every migrate batch. When even the batches can't stay green alone, keep the sequence but let them share an integration branch that all block a final integrate-and-verify ticket; green is promised only there.

  ### 4. Quiz the user
insert: |
  State what each ticket delivers, in the contract's terms:

  - **`Delivers: P1, P2`** — the promises this ticket makes observable.
  - **`enabling: unblocks P3`** — for a ticket that delivers no promise of its own (scaffolding, walking skeleton, prefactor). An enabling ticket earns its place by unblocking a promise, not by existing.

  Every promise in the contract must be delivered by at least one ticket, and every ticket must either deliver a promise or be labelled enabling.

  When a promise spans tickets, name **one implementation ticket to write each automated test**. If the test requires multiple implementation tickets, either give it to a verification ticket blocked by all contributors or write it on the first ticket and let it stay red until the last contributor lands.

```

### coverage-quiz

The quiz shows a coverage partition for split promises and asks the two coverage questions.

```op
anchor: |

  - **Title**: short descriptive name
  - **Blocked by**: which other tickets (if any) must complete first
  - **What it delivers**: the end-to-end behaviour this ticket makes work

  Ask the user:

  - Does the granularity feel right? (too coarse / too fine)
  - Are the blocking edges correct: does each ticket only depend on tickets that genuinely gate it?
  - Should any tickets be merged or split further?

  Iterate until the user approves the breakdown.
find: |-
  **What it delivers**: the end-to-end behaviour this ticket makes work

  Ask the user:

  - Does the granularity feel right? (too coarse / too fine)
  - Are the blocking edges correct: does each ticket only depend on tickets that genuinely gate it?
content: |-
  **Delivers**: the contract promise IDs this ticket makes observable — or the promise it unblocks, for an enabling slice
  - **What it delivers**: the end-to-end behaviour this ticket makes work

  For every promise that spans more than one ticket, also show a **coverage partition** — its coverage items mapped to the ticket and the test owner, so no item is orphaned and none is claimed twice:

  <coverage-partition>

  Promise P3 — coverage partition

  | Coverage item      | Ticket | Test owner |
  |--------------------|--------|------------|
  | nested directories | 02     | 02         |
  | empty directory    | 03     | 03         |
  | permission error   | 04     | 04         |

  </coverage-partition>

  For the local Rapid iteration partition, show every coverage item, even for unsplit promises. Use an **Owner** column for the test owner or the human acceptance owner. Show each ticket's folder and triage role in the breakdown.

  Ask the user:

  - Does the granularity feel right? (too coarse / too fine)
  - Are the blocking edges correct: does each ticket only depend on tickets that genuinely gate it?
  - Is every promise in the contract delivered by at least one ticket — and does every ticket either deliver a promise or earn its place as an enabling slice?
  - Does each coverage item shown have exactly one owner ticket and a named test or human acceptance owner?
```

### template-delivers-local

Local ticket template gains Delivers and Test owner lines.

```op
anchor: |

  **What to build:** the end-to-end behaviour this ticket makes work, from the user's perspective, not a layer-by-layer implementation list.

  **Blocked by:** the numbers/titles of the tickets that gate this one, or "None (can start immediately)".

  **Status:** ready-for-agent
find: **Blocked
content: |-
  **Delivers:** P1, P2 (or "enabling: unblocks P3")

  **Test owner for:** P3 (omit this line unless this ticket writes tests for a promise it does not itself complete)

  **Blocked
```

### local-repository-manifest

Optional local multi-repository hyper-auto-coding inputs are centralized in the coordinator. The upstream context heading anchors this behavior independently of contract gathering.

```op
anchor: |-
  ### 2. Explore the codebase (optional)
  <oh-my-wayfinder:insert>
insert: |

  For local `/hyper-auto-coding` multi-repository work, read or create `.scratch/<feature-slug>/repositories.json` in the coordinator repository with this exact shape: `{"repositories":[{"id":"frontend","path":"."},{"id":"backend","path":"../backend"}]}`. Paths are absolute or relative to the coordinator Git root. IDs match `[A-Za-z0-9][A-Za-z0-9_-]*` and are unique; entries identify distinct Git repositories, not aliases sharing a Git common directory. Exactly one entry resolves to the coordinator. Every target must have a clean named integration branch other than `main`/`master`; only the coordinator needs the spec and contract. Publish the manifest with the central tickets and contract. Without a manifest, existing single-repository behavior remains unchanged. This mode is local-only and does not change serial `/spec-to-code`.
```

### repository-ownership

Development stays single-repository; explicitly scoped integration/acceptance tickets own cross-repository observation. This is ticket scope, not an extra scheduler gate.

```op
anchor: |-
  Break the work into **tracer bullet** tickets.
  <oh-my-wayfinder:insert>
insert: |

  For local multi-repository `/hyper-auto-coding`, assign each development ticket exactly one repository ID. When the contract includes cross-repository behavior, draft an implementation ticket for integration/acceptance. List every repository it needs and require each repository's checks to pass separately. Its owner may modify any listed repository. Keep the ticket set and dependency graph in the coordinator. Name the contributing development tickets as blockers. The integration/acceptance ticket owns the cross-repository automated tests. Specify the required checks, how to run them against the repository worktrees, the evidence for its automated coverage, and any evidence it prepares for manual acceptance. A repository's global suite is not a substitute for these checks. Preserve the contract's approved seams and per-test ownership. Use the same implementation slots and first-merge scheduling as development tickets.
```

### local-manual-coverage

Partition approved local Rapid iteration coverage before drafting. This op follows `repository-ownership` so that op can use the original tracer-bullet anchor.

```op
anchor: |-
  ### 3. Draft vertical slices
  <oh-my-wayfinder:insert>
  Break the work into **tracer bullet** tickets.
find: Break the work into
content: Draft the implementation as
insert: |

  **Local Rapid iteration with approved human-led coverage.** Partition the contract's coverage before drafting tickets. Reserve only the approved human-led checks for manual acceptance. Keep implementation, automated checks, and evidence preparation in implementation tickets. Assign each coverage item to exactly one ticket under its original promise ID.

  For local Full automation or Rapid iteration without approved human-led coverage, publish implementation tickets only.

  Draft manual acceptance tickets around scenarios. One scenario may cover multiple promise IDs. List the implementation tickets that supply each scenario's behaviour or evidence as blockers. Implementation tickets depend only on other implementation tickets. A promise completes when its implementation is complete, its automated checks pass, and the user confirms its manual checks, if any.

```

### repository-ownership-quiz

Show target ownership during the existing breakdown approval, without adding a publication gate.

```op
anchor: |-
  - **Title**: short descriptive name
  <oh-my-wayfinder:insert>
insert: |
  - **Repositories** (implementation tickets in local multi-repository `/hyper-auto-coding`): manifest IDs, with the development or integration/acceptance owner and its required checks
```

### template-repositories-local

Local tickets declare their target repositories using a machine-readable field. The upstream status line remains available after the Delivers insertion.

```op
anchor: |-
  <oh-my-wayfinder:insert>**Status:** ready-for-agent
insert: |
  **Repositories:** frontend, backend

  <!-- In multi-repository hyper-auto-coding, replace these examples with nonempty comma-separated manifest IDs on every ticket: one for development, multiple when needed for integration/acceptance. In single-repository mode this field is optional and defaults to its sole repository ID. -->

```

### template-delivers-issue

Issue template gains the Delivers section.

```op
anchor: |

  The end-to-end behaviour this ticket makes work, from the user's perspective, not layer-by-layer implementation.

  ## <oh-my-wayfinder:insert>Acceptance criteria

  - [ ] Criterion 1
insert: |-
  Delivers

  - P1, P2 (or "enabling: unblocks P3")
  - Test owner for P3 (omit this line unless this ticket writes tests for a promise it does not itself complete)

  ## 
```

### manual-acceptance-template

Local manual acceptance tickets carry approved scenarios and the evidence the human will use.

```op
anchor: |-
  In either form, avoid specific file paths or code snippets: they go stale fast. Exception: if a prototype produced a snippet that encodes a decision more precisely than prose can (state machine, reducer, schema, type shape), inline it and note briefly that it came from a prototype. Trim to the decision-rich parts, not a working demo, just the important bits.
  <oh-my-wayfinder:insert>
insert: |

  For manual acceptance tickets, include evidence locations and the steps the user needs to verify the assigned coverage.

  <manual-ticket-template>

  # <NN>: <Ticket title>

  **Status:** ready-for-human

  **Delivers:** P1, P2 (the original promise IDs covered by the scenarios)

  **Blocked by:** the implementation ticket numbers that supply the behaviour or evidence, or "None".

  - [ ] P1, P2: <approved scenario, steps, and expected result>
    - Evidence: <what the agent prepares and where the human can find it>

  </manual-ticket-template>
```

### local-implementation-frontier

The local automated frontier contains implementation tickets only.

```op
anchor: |-
  Work the **frontier**: any ticket whose blockers are all done. For a purely linear chain that means top to bottom.
find: any ticket whose blockers are all done.
content: any ticket whose blockers are all done. For local files, take tickets only from `implementation/`.
```
