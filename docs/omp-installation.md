# OMP extension installation guide

[中文文档](./omp-installation.cn.md) · [Repository README](../README.md)

`/spec-to-code` and `/hyper-auto-coding` share one OMP extension, with both commands registered by `extensions/entry.ts`. **Install once to get both commands; do not install or load the entry twice.** Portable Markdown skills do not require this extension, and copying skills alone does not install either command.

## Install

Copy the following artifacts from this repository, preserving their relative layout:

```text
<extension root>/
  entry.ts              # shared extension entry; registers both commands
  implementation-node/  # shared TDD execution records and retrospective lifecycle
  integration-node/     # per-ticket merge, integration testing, and conflict continuation
  spec-to-code/          # shared Phase 1 and configuration modules
  hyper-auto-coding/     # parallel command modules, imported relatively by the entry
  agents/
    tdd.md               # blocking `tdd` task agent; autoloads the `tdd` skill, pins its own model
```

The progress helper and its tests live under `spec-to-code/` (`workflow-progress.ts` and `workflow-progress.test.ts`), not at the extension root. OMP directory discovery treats root-level TypeScript files as extension entries; internal modules and tests must remain in their subdirectories.

When updating an existing installation, replace the previous layout and update any file-based extension configuration to `entry.ts`; load only one entry to avoid duplicate tool and command registration.

The shipped `tdd.md` pins `deepseek/deepseek-flash:high` in its frontmatter; edit the installed copy if your model setup differs.

Load the entry the usual OMP ways:

- Auto-discovery: `<cwd>/.omp/extensions/` (project) or the agent dir's `extensions/` (`~/.omp/agent/extensions/` by default).
- Configured: add the root to `extensions:` in `~/.omp/agent/config.yml` (user) or `<cwd>/.omp/config.yml` (project; `.omp/settings.json` works too), or start OMP with `omp -e <path>`.

Keep `agents/tdd.md` where OMP discovers task agents: as the `agents/` sibling of a directory-style extension root (a `config.yml` entry or `omp -e <dir>`), or in `<cwd>/.omp/agents/` (project) / `~/.omp/agent/agents/` (user). A file-only entry has no `agents/` sibling to scan.

## Dependencies

- The `to-tickets` and `tdd` skills (this repository's reworked versions, installed by the overlay step in the [quick start](../README.md#quick-start)) and the `tdd` agent are required. The command checks for them before starting and reports exactly what is missing — nothing to confirm by hand.
- Retros load the installed upstream `retro` and `writing-for-agents` skills unmodified. They are not part of the start-up check: if either is missing, that execution's retro is reported undelivered while TDD continues.

Implementations use the installed TDD agent model; helpers use the host task agent model settings.

## After installation

Choose a command for your workflow. Each guide covers its run prerequisites, configuration, and results:

- [Spec-to-code guide](./spec-to-code.md): serial implementation.
- [Hyper-auto-coding guide](./hyper-auto-coding.md): parallel implementation and automatic integration (experimental feature), with local multi-repository support.
