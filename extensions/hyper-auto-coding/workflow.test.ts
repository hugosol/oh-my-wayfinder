import { afterEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { SingleResult } from "@oh-my-pi/pi-coding-agent";
import type { ManualAcceptance } from "../implementation-node/local-tickets";
import type { TicketProgress } from "../implementation-node/tdd-execution";
import { HyperGit } from "./git";
import type { HyperHost, HyperRole, HyperRun } from "./subagent-host";
import { cleanupFixtures, git, initRepo, tempDir, ticketFile, write } from "./test-support";
import { HyperWorkflow, type TicketPlan } from "./workflow";

interface TicketSnapshot {
	ticket: string;
	status: "ready" | "running" | "integrating" | "integrated" | "failed";
	merged?: boolean;
	mergedHeads?: Record<string, string>;
	worktrees?: Record<string, { branch: string; cwd: string }>;
	report?: string;
	reportSuccessful?: boolean;
	integrationReport?: string;
	integrationAgentId?: string;
	error?: string;
}
interface StatusSnapshot {
	mode: "running" | "pausing" | "paused";
	planned: boolean;
	paused: boolean;
	pausing: boolean;
	checkpoint: string;
	temporaryDir: string;
	active: string[];
	integrating: string[];
	ready: string[];
	tickets: TicketSnapshot[];
}
interface CheckpointTicket {
	ticket: string;
	status: TicketSnapshot["status"];
	worktrees?: Record<string, { branch: string; cwd: string }>;
	integration?: { merged?: boolean;
	mergedHeads?: Record<string, string>; integrationReport?: string; integrationAgentId?: string };
}
interface CheckpointSnapshot {
	version: number;
	planned: boolean;
	temporaryDir: string;
	reports: string[];
	cleanup?: { attempts: { phase: string; warnings: string[] }[]; warnings: string[] };
	attempts: { ticket: string; id: string; report?: string; error?: string }[];
	retro: { tickets: string[]; records: { ticket: string; tool_call_id: string; retro_status: string; retro_error?: string }[] };
	tickets: CheckpointTicket[];
}
interface FinishSummary {
	reports: string[];
	manualAcceptance?: ManualAcceptance;
	warnings: string[];
	retainedBranches: { repository: string; branch: string }[];
	retainedWorktrees: { repository: string; branch: string; cwd: string }[];
	cleanupReport: string;
	cleanupCommit?: string;
	residualsConfirmed: boolean;
}
interface Ledger {
	manualAcceptance?: ManualAcceptance;
	attempts: { ticket: string; id: string; report?: string; error?: string }[];
	executions: {
		tool_call_id: string;
		agent_id?: string;
		ticket: string;
		run_id: string;
		tdd_status: string;
		retro_status: string;
		retro_error?: string;
		retro_document?: string;
	}[];
}

const workflows: HyperWorkflow[] = [];
const releases: (() => void)[] = [];
afterEach(async () => {
	for (const release of releases.splice(0)) release();
	for (const workflow of workflows.splice(0)) {
		await drain(workflow);
		await workflow.retro.finish();
		if (!workflow.finished && !workflow.paused) await workflow.pause();
		for (const tree of workflow.git.worktrees.values()) {
			if (await fs.stat(tree.cwd).catch(() => null))
				await git(workflow.git.root, "worktree", "remove", "--force", tree.cwd);
		}
		await fs.rm(workflow.temporaryDir, { recursive: true, force: true });
	}
	await fs.rm(HyperWorkflow.checkpointPath("parent"), { recursive: true, force: true });
	await cleanupFixtures();
});

function result(request: Pick<HyperRun, "role" | "task">, overrides: Partial<SingleResult> = {}): SingleResult {
	return { index: 0, id: randomUUID(), agent: request.role, agentSource: "project", task: request.task,
		exitCode: 0, output: "Required behavior verified; no unresolved acceptance items.", stderr: "",
		truncated: false, durationMs: 1, tokens: 1, requests: 1, ...overrides };
}
async function status(workflow: HyperWorkflow): Promise<StatusSnapshot> {
	return await workflow.execute({ action: "status" }) as unknown as StatusSnapshot;
}
function ticketSnapshot(state: StatusSnapshot, name: string): TicketSnapshot {
	const entry = state.tickets.find((ticket) => ticket.ticket === name);
	if (!entry) throw new Error(`Missing ticket ${name}`);
	return entry;
}
async function drain(workflow: HyperWorkflow): Promise<void> {
	while (true) {
		const state = await status(workflow);
		if (!state.active.length && !state.integrating.length) return;
		await workflow.execute({ action: "collect" });
	}
}
function gate() {
	let release!: () => void;
	const promise = new Promise<void>((resolve) => { release = resolve; });
	releases.push(release);
	return { promise, release };
}

async function fixture(options: {
	cap?: number;
	plan?: TicketPlan[];
	manualTicket?: string;
	retroEnabled?: boolean;
	implementationGate?: Promise<void>;
	retroGate?: Promise<void>;
	retroWork?: (ticket: string) => Promise<void>;
	throwImplementation?: () => boolean;
	implementationWork?: (request: HyperRun) => Promise<void>;
	integrationWork?: (request: HyperRun) => Promise<void | Partial<SingleResult>>;
	resumeWork?: (request: HyperRun & { id: string }) => Promise<void>;
	cleanupWork?: (request: HyperRun & { id: string }) => Promise<void | Partial<SingleResult>>;
	failRetro?: (ticket: string) => boolean;
} = {}) {
	const repo = await initRepo({ slug: "feature", branch: "feature/delivery", prefix: "hyper-workflow-test-",
		spec: "Deliver independent A and B, then dependent C.", contract: "P1: A; P2: B; P3: C sees A." });
	const { root } = repo;
	await write(path.join(root, "shared.txt"), "base\n");
	await git(root, "add", "shared.txt");
	await git(root, "commit", "-m", "shared base");
	const backend = await HyperGit.inspect(root, repo.slug);
	const plan = options.plan ?? [
		{ ticket: "a.md", blockedBy: [] }, { ticket: "b.md", blockedBy: [] }, { ticket: "c.md", blockedBy: ["a.md"] },
	];
	for (const { ticket } of plan) await ticketFile(repo, ticket);
	if (options.manualTicket) {
		await write(path.join(root, ".scratch", repo.slug, "manual", options.manualTicket),
			"# Observe assembled delivery\n\n**Delivers:** P2\n**Blocked by:** a.md\n**Status:** ready-for-human\n");
	}
	const events: string[] = [];
	const retroIds: string[] = [];
	const runs: { role: HyperRole; id: string; cwd: string; resumed: boolean }[] = [];
	const retroWarnings: string[] = [];
	const published = async () => (await fs.readdir(path.join(root, ".scratch", repo.slug))).sort();
	const host: HyperHost = {
		async run(request) {
			const execution = result(request);
			runs.push({ role: request.role, id: execution.id, cwd: request.cwd, resumed: false });
			if (request.role === "implement") {
				await options.implementationGate;
				if (options.throwImplementation?.()) throw new Error("implementation transport failed");
				const name = request.name[0];
				await write(path.join(request.cwd, `${name}.txt`), `delivered ${name}\n`);
				await options.implementationWork?.(request);
				await git(request.cwd, "add", ".");
				await git(request.cwd, "commit", "--allow-empty", "-m", `deliver ${name}`);
			} else if (request.role === "integrate") {
				Object.assign(execution, await options.integrationWork?.(request));
			}
			return execution;
		},
		async resume(request) {
			if (request.name.startsWith("cleanup-"))
				return result(request, { id: request.id, ...await options.cleanupWork?.(request) });
			runs.push({ role: request.role, id: request.id, cwd: request.cwd, resumed: true });
			await options.resumeWork?.(request);
			return result(request, { id: request.id });
		},
		async close() { events.push(`close:publication=${JSON.stringify(await published())}`); },
		retro: {
			async identify(execution) {
				return { agent: execution.agent, agent_id: execution.id, session_id: `session-${execution.id}`,
					session_file: null, execution_cwd: root };
			},
			async analyze(record, execution) {
				retroIds.push(execution.id);
				await options.retroGate;
				await options.retroWork?.(record.ticket);
				events.push(`retro:${record.ticket}:publication=${JSON.stringify(await published())}`);
				if (options.failRetro?.(record.ticket))
					return { ...execution, exitCode: 1, output: "", error: "retro turn returned no transcript" };
				return { ...execution, output: "Keep the successful behavioral verification; no instruction changes applied." };
			},
			warn(message) { retroWarnings.push(message); },
		},
	};
	const workflow = await HyperWorkflow.create("feature", backend, host, options.cap ?? 2, "parent", "Main", null, options.retroEnabled);
	workflows.push(workflow);
	await workflow.execute({ action: "plan", plan });
	return { root, workflow, host, retroIds, runs, retroWarnings, events };
}
async function complete(workflow: HyperWorkflow, ticket: string): Promise<void> {
	await workflow.execute({ action: "dispatch", tickets: [ticket] });
	await drain(workflow);
	expect(ticketSnapshot(await status(workflow), ticket).status).toBe("integrated");
}

/** Minimal host for create-time tests that never dispatch, integrate, or run retro. */
function stubHost(): HyperHost {
	return {
		retro: {
			identify: async () => ({ agent: "retro", agent_id: "retro", session_id: null, session_file: null, execution_cwd: null }),
			analyze: async (_record: unknown, result: SingleResult) => result,
			warn: () => {},
		},
	} as unknown as HyperHost;
}

test("phase 2 publishes both ticket lanes and rejects a manual blocker in the implementation graph", async () => {
	const repo = await initRepo({ slug: "feature", branch: "feature/delivery", prefix: "hyper-workflow-test-",
		spec: "S", contract: "C" });
	const backend = await HyperGit.inspect(repo.root, repo.slug);
	await ticketFile(repo, "a.md");
	const scratch = `.scratch/${repo.slug}`;
	const manual = `${scratch}/manual/02-check.md`;
	await write(path.join(repo.root, manual), "# Human check\n**Blocked by:** a.md\n");
	await write(path.join(repo.root, scratch, "contract.md"), "C\n|P1|[01](implementation/a.md)|\n|P2|[02](manual/02-check.md)|\n");
	const workflow = await HyperWorkflow.create("feature", backend, stubHost(), 1, "parent", "Main", null);
	workflows.push(workflow);
	expect(await git(repo.root, "status", "--porcelain")).toBe("");
	expect(await git(repo.root, "show", `HEAD:${manual}`)).toContain("# Human check");
	expect(await git(repo.root, "show", `HEAD:${scratch}/contract.md`)).toContain("|P2|[02](manual/02-check.md)|");
	await expect(workflow.execute({ action: "plan", plan: [{ ticket: "a.md", blockedBy: ["02-check.md"] }] }))
		.rejects.toThrow("未知依赖票据：02-check.md");
	await expect(workflow.execute({ action: "plan", plan: [{ ticket: "02-check.md", blockedBy: [] }] }))
		.rejects.toThrow("未知票据：02-check.md");
	const ready = await workflow.execute({ action: "plan", plan: [{ ticket: "a.md", blockedBy: [] }] }) as StatusSnapshot;
	expect(ready.ready).toEqual(["a.md"]);
});

for (const manualTicket of [undefined, "02-check.md"]) {
	test(`single-ticket finish preserves the manual handoff contract (${manualTicket ?? "no manual ticket"})`, async () => {
		const run = await fixture({ plan: [{ ticket: "a.md", blockedBy: [] }], manualTicket, retroEnabled: false });
		let { workflow } = run;
		const handoff = manualTicket
			? { status: "unverified", tickets: [`.scratch/feature/manual/${manualTicket}`] }
			: undefined;
		if (manualTicket) {
			const paused = await workflow.pause() as StatusSnapshot;
			workflow = await HyperWorkflow.restore(paused.checkpoint, run.host, "parent", "Main", null);
			workflows.push(workflow);
			await workflow.resume();
			await expect(workflow.execute({ action: "dispatch", tickets: [manualTicket] })).rejects.toThrow("未知票据");
			await expect(workflow.execute({ action: "retry_integration", tickets: [manualTicket] })).rejects.toThrow("未知票据");
		}
		await complete(workflow, "a.md");
		const summary = await workflow.execute({ action: "finish" }) as FinishSummary;
		expect(workflow.progress).toEqual({ total: 1, executed: 1, integrated: 1, failed: 0, mode: "finished" });
		expect(summary.manualAcceptance).toEqual(handoff);
		const ledgerFile = summary.reports.find((file) => file.endsWith("workflow.json"))!;
		const ledger = JSON.parse(await fs.readFile(ledgerFile, "utf8")) as Ledger;
		expect(ledger.manualAcceptance).toEqual(handoff);
		expect(ledger.executions.map((record) => record.ticket)).toEqual(["a.md"]);
		if (manualTicket) {
			expect(await git(run.root, "show", `HEAD:.scratch/feature/manual/${manualTicket}`)).toContain("ready-for-human");
		} else {
			expect(summary).not.toHaveProperty("manualAcceptance");
			await expect(fs.stat(path.join(run.root, ".scratch", "feature", "manual"))).rejects.toMatchObject({ code: "ENOENT" });
		}
	}, 15000);
}

test("phase 2 refuses to start when phase 1 left the checkout dirty", async () => {
	const repo = await initRepo({ slug: "feature", branch: "feature/delivery", prefix: "hyper-workflow-test-",
		spec: "S", contract: "C" });
	const backend = await HyperGit.inspect(repo.root, repo.slug);
	await ticketFile(repo, "a.md");
	// A tracked or untracked edit outside the published tickets and contract mapping
	// would make every integration merge fail assertClean, so create must stop now.
	await write(path.join(repo.root, "phase1-leftover.txt"), "uncommitted\n");
	await expect(HyperWorkflow.create("feature", backend, stubHost(), 1, "parent", "Main", null)).rejects.toThrow(/不干净/);
});

test("implementation slots are bounded; first merge releases dependencies while integration remains asynchronous", async () => {
	const implementing = gate(), integrating = gate();
	const { workflow, root } = await fixture({ cap: 2, implementationGate: implementing.promise,
		integrationWork: async () => { await integrating.promise; } });
	const dispatched = await workflow.execute({ action: "dispatch", tickets: ["a.md", "b.md"] }) as unknown as StatusSnapshot;
	expect(dispatched.active).toEqual(["a.md", "b.md"]);
	await expect(workflow.execute({ action: "dispatch", tickets: ["c.md"] })).rejects.toThrow("并发上限");
	implementing.release();
	while (!ticketSnapshot(await status(workflow), "a.md").merged)
		await workflow.execute({ action: "collect" });
	while ((await status(workflow)).active.length) await workflow.execute({ action: "collect" });
	const state = await status(workflow);
	expect(ticketSnapshot(state, "a.md").status).toBe("integrating");
	expect(workflow.progress).toEqual({ total: 3, executed: 2, integrated: 0, failed: 0, mode: "running" });
	expect(state.ready).toContain("c.md");
	expect(await fs.readFile(path.join(root, "a.txt"), "utf8")).toBe("delivered a\n");
	await workflow.execute({ action: "dispatch", tickets: ["c.md"] });
	const c = ticketSnapshot(await status(workflow), "c.md").worktrees!.coordinator;
	expect(await git(c.cwd, "show", "HEAD:a.txt")).toBe("delivered a");
	integrating.release();
	await drain(workflow);
	expect(workflow.progress).toEqual({ total: 3, executed: 3, integrated: 3, failed: 0, mode: "running" });
});

async function collectBeforeNextTurn(collection: Promise<object>): Promise<StatusSnapshot> {
	// Retained progress requires only an in-memory snapshot, not another I/O event.
	return await Promise.race([
		collection as Promise<StatusSnapshot>,
		new Promise<never>((_, reject) => {
			setImmediate(() => reject(new Error("collect missed pending progress")));
		}),
	]);
}

test("collect retains a first merge between calls and releases downstream without waiting for integration", async () => {
	const entered = gate(), integrating = gate();
	const { workflow } = await fixture({ integrationWork: async () => {
		entered.release();
		await integrating.promise;
	} });
	await workflow.execute({ action: "dispatch", tickets: ["a.md"] });
	const first = await workflow.execute({ action: "collect" }) as StatusSnapshot;
	expect(first.active).toEqual([]);
	await entered.promise;
	const collection = workflow.execute({ action: "collect" });
	try {
		const state = await collectBeforeNextTurn(collection);
		expect(state.ready).toContain("c.md");
		expect(state.integrating).toEqual(["a.md"]);
		await workflow.execute({ action: "dispatch", tickets: ["c.md"] });
		expect((await status(workflow)).active).toContain("c.md");
	} finally {
		integrating.release();
		await collection;
	}
});

async function waitForState(workflow: HyperWorkflow, matches: (state: StatusSnapshot) => boolean): Promise<StatusSnapshot> {
	while (true) {
		const state = await status(workflow);
		if (matches(state)) return state;
		await new Promise<void>((resolve) => setImmediate(resolve));
	}
}

test("collect coalesces earlier changes but retains completion after a previous snapshot", async () => {
	const integrating = gate();
	const { workflow } = await fixture({ integrationWork: async () => { await integrating.promise; } });
	await workflow.execute({ action: "dispatch", tickets: ["a.md", "b.md"] });
	await waitForState(workflow, (state) => state.active.length === 0 &&
		["a.md", "b.md"].every((name) => !!ticketSnapshot(state, name).merged));
	const snapshot = await collectBeforeNextTurn(workflow.execute({ action: "collect" }));
	expect(snapshot.integrating).toEqual(["a.md", "b.md"]);
	expect(snapshot.ready).toEqual(["c.md"]);

	// All earlier notifications were consumed by one check; another collect must wait.
	let returned = false;
	const waiting = workflow.execute({ action: "collect" }).then((state) => { returned = true; return state; });
	await new Promise<void>((resolve) => setImmediate(resolve));
	expect(returned).toBe(false);
	integrating.release();
	const completion = await waiting as StatusSnapshot;
	expect(completion.tickets.some((ticket) => ticket.status === "integrated")).toBe(true);
	await drain(workflow);
});

test("collect retains terminal progress even when no background tasks remain", async () => {
	const { workflow } = await fixture();
	await workflow.execute({ action: "dispatch", tickets: ["a.md"] });
	await waitForState(workflow, (state) => state.active.length === 0 && state.integrating.length === 0);
	const state = await collectBeforeNextTurn(workflow.execute({ action: "collect" }));
	expect(ticketSnapshot(state, "a.md").status).toBe("integrated");
	expect(state.ready).toContain("c.md");
	await expect(workflow.execute({ action: "collect" })).rejects.toThrow("没有运行中的实现或集成");
});

test("concurrent collect requests share progress without blocking dispatch", async () => {
	const implementing = gate(), bImplementing = gate(), integrating = gate();
	const { workflow } = await fixture({
		implementationGate: implementing.promise,
		implementationWork: async (request) => {
			if (request.name.startsWith("b.md")) await bImplementing.promise;
		},
		integrationWork: async () => { await integrating.promise; },
	});
	await workflow.execute({ action: "dispatch", tickets: ["a.md"] });
	const first = workflow.execute({ action: "collect" });
	const second = workflow.execute({ action: "collect" });
	try {
		await workflow.execute({ action: "dispatch", tickets: ["b.md"] });
		expect((await status(workflow)).active).toEqual(["a.md", "b.md"]);
		implementing.release();
		for (const state of await Promise.all([first, second]) as StatusSnapshot[]) {
			expect(state.active).toEqual(["b.md"]);
			expect(ticketSnapshot(state, "a.md").status).toBe("integrating");
		}
	} finally {
		implementing.release();
		bImplementing.release();
		integrating.release();
		await Promise.allSettled([first, second]);
	}
});

test("disabled retros stay skipped across pause and restore while tickets integrate", async () => {
	const { workflow, host, retroIds } = await fixture({ retroEnabled: false });
	await complete(workflow, "a.md");
	expect(workflow.retro.records[0].retro_status).toBe("skipped");
	expect(workflow.progress).toMatchObject({ integrated: 1, failed: 0 });
	const paused = await workflow.pause() as unknown as { checkpoint: string };
	const restored = await HyperWorkflow.restore(paused.checkpoint, host, "parent", "Main", null, false);
	workflows.push(restored);
	await restored.resume();
	await complete(restored, "b.md");
	await complete(restored, "c.md");
	expect(restored.retro.records.map(record => record.retro_status)).toEqual(["skipped", "skipped", "skipped"]);
	expect(retroIds).toEqual([]);
	expect(restored.progress).toMatchObject({ total: 3, integrated: 3, failed: 0 });
});

test("failed implementation retries reuse the original branch and worktree without main-agent acceptance", async () => {
	let fail = true;
	const retry = gate();
	const { workflow } = await fixture({ throwImplementation: () => fail,
		implementationWork: async () => { await retry.promise; } });
	const snapshots: TicketProgress[] = [];
	const unsubscribe = workflow.subscribeProgress(() => snapshots.push(workflow.progress));
	const unsubscribeBroken = workflow.subscribeProgress(() => { throw new Error("broken renderer"); });
	expect(snapshots).toEqual([]);
	await workflow.execute({ action: "dispatch", tickets: ["a.md"] });
	await drain(workflow);
	const first = ticketSnapshot(await status(workflow), "a.md");
	expect(first.status).toBe("failed");
	expect(first.merged).toBeUndefined();
	expect(workflow.progress).toEqual({ total: 3, executed: 1, integrated: 0, failed: 1, mode: "running" });
	fail = false;
	await workflow.execute({ action: "dispatch", tickets: ["a.md"] });
	expect(workflow.progress.executed).toBe(0);
	retry.release();
	await drain(workflow);
	expect(workflow.progress).toEqual({ total: 3, executed: 1, integrated: 1, failed: 0, mode: "running" });
	expect(snapshots.map((progress) => progress.executed)).toEqual([0, 1, 0, 1, 1]);
	expect(snapshots.at(-1)?.integrated).toBe(1);
	unsubscribe();
	unsubscribeBroken();
	const notificationCount = snapshots.length;
	await workflow.retro.drain();
	expect(snapshots).toHaveLength(notificationCount);
	expect(ticketSnapshot(await status(workflow), "a.md").worktrees).toEqual(first.worktrees);
	expect(await fs.readFile(path.join(workflow.git.root, "a.txt"), "utf8")).toBe("delivered a\n");
});

test("failed integrations can retry repeatedly in the original tree without repeating implementation or retro", async () => {
	const repairing = gate(), repairEntered = gate();
	let attempts = 0;
	const { workflow, root, runs, retroIds } = await fixture({ integrationWork: async (request) => {
		attempts++;
		if (attempts < 3) {
			await write(path.join(request.cwd, "repair.txt"), `repair attempt ${attempts}\n`);
			await git(request.cwd, "add", "repair.txt");
			await git(request.cwd, "commit", "-m", `retain repair attempt ${attempts}`);
			throw new Error(`integration attempt ${attempts} failed`);
		}
		repairEntered.release();
		await repairing.promise;
		expect(await fs.readFile(path.join(request.cwd, "repair.txt"), "utf8")).toBe("repair attempt 2\n");
		await write(path.join(request.cwd, "repair.txt"), "verified integration repair\n");
		await git(request.cwd, "add", "repair.txt");
		await git(request.cwd, "commit", "-m", "complete integration repair");
	} });
	await workflow.execute({ action: "dispatch", tickets: ["a.md"] });
	await drain(workflow);
	await workflow.retro.drain();
	const failed = ticketSnapshot(await status(workflow), "a.md");
	expect(failed).toMatchObject({ status: "failed", merged: true, reportSuccessful: true });
	expect(workflow.progress.failed).toBe(1);
	expect(Object.keys(failed.mergedHeads!)).toEqual(["coordinator"]);
	const originalTree = failed.worktrees!.coordinator;
	const originalReport = await fs.readFile(failed.report!, "utf8");
	const originalRetros = [...retroIds];
	expect(originalRetros).toHaveLength(1);
	expect(await fs.stat(originalTree.cwd)).toBeDefined();

	await workflow.execute({ action: "retry_integration", tickets: ["a.md"] });
	await drain(workflow);
	const failedAgain = ticketSnapshot(await status(workflow), "a.md");
	expect(failedAgain).toMatchObject({ status: "failed", error: "integration attempt 2 failed" });
	expect(failedAgain.worktrees).toEqual(failed.worktrees);
	expect(failedAgain.mergedHeads).toEqual(failed.mergedHeads);

	await workflow.execute({ action: "retry_integration", tickets: ["a.md"] });
	await repairEntered.promise;
	expect(workflow.progress.failed).toBe(0);
	expect(ticketSnapshot(await status(workflow), "a.md").status).toBe("integrating");
	await expect(workflow.execute({ action: "retry_integration", tickets: ["a.md"] })).rejects.toThrow();
	repairing.release();
	await drain(workflow);
	await workflow.retro.drain();
	const integrated = ticketSnapshot(await status(workflow), "a.md");
	expect(integrated).toMatchObject({ status: "integrated", merged: true, report: failed.report });
	expect(integrated.error).toBeUndefined();
	expect(integrated.worktrees).toEqual(failed.worktrees);
	expect(integrated.mergedHeads).toEqual(failed.mergedHeads);
	expect(await fs.readFile(failed.report!, "utf8")).toBe(originalReport);
	expect(await fs.readFile(path.join(root, "repair.txt"), "utf8")).toBe("verified integration repair\n");
	expect(await git(root, "status", "--porcelain")).toBe("");
	expect(await git(root, "merge-base", "--is-ancestor", failed.mergedHeads!.coordinator, "HEAD")).toBe("");
	expect(runs.filter((run) => run.role === "implement")).toHaveLength(1);
	const integrations = runs.filter((run) => run.role === "integrate");
	expect(integrations).toHaveLength(3);
	expect(new Set(integrations.map((run) => run.id)).size).toBe(3);
	expect(integrations.every((run) => !run.resumed && run.cwd === originalTree.cwd)).toBe(true);
	expect(retroIds).toEqual(originalRetros);
	await expect(workflow.execute({ action: "retry_integration", tickets: ["a.md"] })).rejects.toThrow();
});

test("integration retry rejects ready tickets, failed TDD, multiple tickets and pausing or paused workflows", async () => {
	let implementationFails = false;
	const retros = gate();
	const { workflow, runs } = await fixture({
		retroGate: retros.promise,
		throwImplementation: () => implementationFails,
		integrationWork: async () => { throw new Error("integration unavailable"); },
	});
	await expect(workflow.execute({ action: "retry_integration", tickets: ["a.md"] })).rejects.toThrow();
	await workflow.execute({ action: "dispatch", tickets: ["a.md"] });
	await drain(workflow);
	expect(ticketSnapshot(await status(workflow), "a.md").status).toBe("failed");
	implementationFails = true;
	await workflow.execute({ action: "dispatch", tickets: ["b.md"] });
	await drain(workflow);
	expect(ticketSnapshot(await status(workflow), "b.md")).toMatchObject({ status: "failed", error: "implementation transport failed" });
	await expect(workflow.execute({ action: "retry_integration", tickets: ["b.md"] })).rejects.toThrow();
	for (const tickets of [[], ["a.md", "b.md"], ["a.md", "a.md"]])
		await expect(workflow.execute({ action: "retry_integration", tickets })).rejects.toThrow();
	const pausing = workflow.pause();
	expect((await status(workflow)).mode).toBe("pausing");
	await expect(workflow.execute({ action: "retry_integration", tickets: ["a.md"] })).rejects.toThrow();
	retros.release();
	await pausing;
	await expect(workflow.execute({ action: "retry_integration", tickets: ["a.md"] })).rejects.toThrow();
	expect((await status(workflow)).mode).toBe("paused");
	expect(ticketSnapshot(await status(workflow), "a.md").status).toBe("failed");
	expect(runs.filter((run) => run.role === "integrate")).toHaveLength(1);
});

test("a restored failed integration retries with its original worktree, report and first-merge evidence", async () => {
	let fail = true;
	const { workflow, host, root, runs, retroIds } = await fixture({ integrationWork: async (request) => {
		if (fail) throw new Error("integration interrupted before repair");
		await write(path.join(request.cwd, "restored-repair.txt"), "repaired after restore\n");
		await git(request.cwd, "add", "restored-repair.txt");
		await git(request.cwd, "commit", "-m", "repair restored integration");
	} });
	await workflow.execute({ action: "dispatch", tickets: ["a.md"] });
	await drain(workflow);
	const failed = ticketSnapshot(await status(workflow), "a.md");
	expect(failed.status).toBe("failed");
	const paused = await workflow.pause() as StatusSnapshot;
	const beforeRetros = [...retroIds];
	const restored = await HyperWorkflow.restore(paused.checkpoint, host, "parent", "Main", null);
	workflows.push(restored);
	expect(ticketSnapshot(await status(restored), "a.md")).toMatchObject({
		status: "failed", report: failed.report, worktrees: failed.worktrees, mergedHeads: failed.mergedHeads,
	});
	await expect(restored.execute({ action: "retry_integration", tickets: ["a.md"] })).rejects.toThrow();
	await restored.resume();
	fail = false;
	await restored.execute({ action: "retry_integration", tickets: ["a.md"] });
	await drain(restored);
	await restored.retro.drain();
	const integrated = ticketSnapshot(await status(restored), "a.md");
	expect(integrated).toMatchObject({ status: "integrated", report: failed.report });
	expect(integrated.worktrees).toEqual(failed.worktrees);
	expect(integrated.mergedHeads).toEqual(failed.mergedHeads);
	expect(await fs.readFile(path.join(root, "restored-repair.txt"), "utf8")).toBe("repaired after restore\n");
	expect(runs.filter((run) => run.role === "implement")).toHaveLength(1);
	expect(runs.filter((run) => run.role === "integrate").map((run) => run.cwd)).toEqual([
		failed.worktrees!.coordinator.cwd, failed.worktrees!.coordinator.cwd,
	]);
	expect(retroIds).toEqual(beforeRetros);
});

test("post-test merge conflicts resume the same integration session in the original worktree and then terminate", async () => {
	const aTesting = gate(), releaseA = gate();
	const { workflow, root, runs } = await fixture({
		implementationWork: async (request) => {
			if (request.name.startsWith("b.md")) await write(path.join(request.cwd, "shared.txt"), "B\n");
		},
		integrationWork: async (request) => {
			if (!request.name.includes("a.md")) return;
			aTesting.release();
			await releaseA.promise;
			await write(path.join(request.cwd, "shared.txt"), "A fix\n");
			await git(request.cwd, "add", "shared.txt");
			await git(request.cwd, "commit", "-m", "A test fix");
		},
		resumeWork: async (request) => {
			expect(await git(root, "status", "--porcelain")).toBe("");
			expect(await git(request.cwd, "diff", "--name-only", "--diff-filter=U")).toBe("shared.txt");
			await write(path.join(request.cwd, "shared.txt"), "A fix with B\n");
			await git(request.cwd, "add", "shared.txt");
			await git(request.cwd, "commit", "-m", "resolve A and B");
		},
	});
	await workflow.execute({ action: "dispatch", tickets: ["a.md"] });
	await aTesting.promise;
	await workflow.execute({ action: "dispatch", tickets: ["b.md"] });
	while (ticketSnapshot(await status(workflow), "b.md").status !== "integrated")
		await workflow.execute({ action: "collect" });
	releaseA.release();
	await drain(workflow);
	expect(ticketSnapshot(await status(workflow), "a.md").status).toBe("integrated");
	expect(await fs.readFile(path.join(root, "shared.txt"), "utf8")).toBe("A fix with B\n");
	const aTree = ticketSnapshot(await status(workflow), "a.md").worktrees!.coordinator;
	const aIntegration = runs.filter((run) => run.role === "integrate" && run.cwd === aTree.cwd);
	expect(aIntegration.map((run) => run.resumed)).toEqual([false, true]);
	expect(aIntegration[1].id).toBe(aIntegration[0].id);
	expect([...workflow.git.worktrees.values()].map((tree) => tree.cwd).sort()).toEqual(
		(await status(workflow)).tickets.filter((ticket) => ticket.worktrees).map((ticket) => ticket.worktrees!.coordinator.cwd).sort(),
	);
});

test("first-merge conflict starts one integration child; its successful merge does not run validation again", async () => {
	const implementationDone = gate(), beginImplementation = gate();
	const { workflow, root, runs } = await fixture({
		implementationWork: async (request) => {
			if (!request.name.startsWith("a.md")) return;
			await write(path.join(request.cwd, "shared.txt"), "A\n");
			implementationDone.release();
			await beginImplementation.promise;
		},
		integrationWork: async (request) => {
			expect(await git(root, "status", "--porcelain")).toBe("");
			expect(await git(request.cwd, "diff", "--name-only", "--diff-filter=U")).toBe("shared.txt");
			await write(path.join(request.cwd, "shared.txt"), "resolved A and integration\n");
			await git(request.cwd, "add", "shared.txt");
			await git(request.cwd, "commit", "-m", "resolve initial integration conflict");
		},
	});
	await workflow.execute({ action: "dispatch", tickets: ["a.md"] });
	await implementationDone.promise;
	await write(path.join(root, "shared.txt"), "integration change\n");
	await git(root, "add", "shared.txt");
	await git(root, "commit", "-m", "parallel change");
	expect((await status(workflow)).ready).not.toContain("c.md");
	beginImplementation.release();
	await drain(workflow);
	expect(await fs.readFile(path.join(root, "shared.txt"), "utf8")).toBe("resolved A and integration\n");
	expect((await status(workflow)).ready).toContain("c.md");
	expect(runs.filter((run) => run.role === "integrate").map((run) => run.resumed)).toEqual([false]);
});

test("a fresh integration retry resolves the original tree's surviving Git conflict", async () => {
	const implementationDone = gate(), beginImplementation = gate();
	let attempts = 0;
	const { workflow, root, runs, retroIds } = await fixture({
		implementationWork: async (request) => {
			await write(path.join(request.cwd, "shared.txt"), "ticket change\n");
			implementationDone.release();
			await beginImplementation.promise;
		},
		integrationWork: async (request) => {
			attempts++;
			expect(await git(root, "status", "--porcelain")).toBe("");
			expect(await git(request.cwd, "diff", "--name-only", "--diff-filter=U")).toBe("shared.txt");
			if (attempts === 1) return { exitCode: 1, error: "conflict resolution interrupted", output: "Unresolved shared.txt conflict." };
			await write(path.join(request.cwd, "shared.txt"), "resolved ticket and integration\n");
			await git(request.cwd, "add", "shared.txt");
			await git(request.cwd, "commit", "-m", "resolve conflict in fresh integration session");
		},
	});
	await workflow.execute({ action: "dispatch", tickets: ["a.md"] });
	await implementationDone.promise;
	await write(path.join(root, "shared.txt"), "integration change\n");
	await git(root, "add", "shared.txt");
	await git(root, "commit", "-m", "parallel integration change before ticket merge");
	beginImplementation.release();
	await drain(workflow);
	await workflow.retro.drain();
	const failed = ticketSnapshot(await status(workflow), "a.md");
	expect(failed).toMatchObject({ status: "failed", merged: false, mergedHeads: {}, reportSuccessful: true });
	expect((await status(workflow)).ready).not.toContain("c.md");
	const tree = failed.worktrees!.coordinator;
	const mergeHead = await git(tree.cwd, "rev-parse", "--verify", "MERGE_HEAD");
	const failedReport = await fs.readFile(failed.integrationReport!, "utf8");
	expect(failedReport).toContain("Unresolved shared.txt conflict.");
	const originalRetros = [...retroIds];

	await workflow.execute({ action: "retry_integration", tickets: ["a.md"] });
	await drain(workflow);
	await workflow.retro.drain();
	const integrated = ticketSnapshot(await status(workflow), "a.md");
	expect(integrated).toMatchObject({ status: "integrated", merged: true, report: failed.report });
	expect(integrated.worktrees).toEqual(failed.worktrees);
	expect(integrated.integrationAgentId).not.toBe(failed.integrationAgentId);
	expect(integrated.integrationReport).not.toBe(failed.integrationReport);
	expect(await fs.readFile(failed.integrationReport!, "utf8")).toBe(failedReport);
	expect(await fs.readFile(path.join(root, "shared.txt"), "utf8")).toBe("resolved ticket and integration\n");
	expect(await git(root, "merge-base", "--is-ancestor", mergeHead, "HEAD")).toBe("");
	expect(await git(root, "status", "--porcelain")).toBe("");
	expect((await status(workflow)).ready).toContain("c.md");
	expect(runs.filter((run) => run.role === "implement")).toHaveLength(1);
	const integrations = runs.filter((run) => run.role === "integrate");
	expect(integrations.map((run) => ({ cwd: run.cwd, resumed: run.resumed }))).toEqual([
		{ cwd: tree.cwd, resumed: false }, { cwd: tree.cwd, resumed: false },
	]);
	expect(integrations[1].id).not.toBe(integrations[0].id);
	expect(retroIds).toEqual(originalRetros);
});

test("integrated tickets can be published without independent final verification", async () => {
	const retros = gate();
	const { workflow, root, events, retroIds, runs, retroWarnings } = await fixture({
		retroGate: retros.promise, failRetro: (ticket) => ticket === "b.md",
	});
	for (const name of ["a.md", "b.md", "c.md"]) await complete(workflow, name);
	const scratch = path.join(root, ".scratch", "feature");
	expect((await fs.readdir(scratch)).sort()).toEqual(["contract.md", "implementation", "spec.md"]);
	const before = await status(workflow);
	const branches = before.tickets.map((ticket) => ticket.worktrees!.coordinator.branch);
	const finishing = workflow.execute({ action: "finish" });
	retros.release();
	const summary = await finishing as unknown as FinishSummary;
	expect(summary.warnings).toEqual([]);
	expect(await git(root, "status", "--porcelain")).toBe("");
	for (const branch of branches) expect(await git(root, "branch", "--list", branch)).toBe("");
	expect((await git(root, "worktree", "list", "--porcelain")).match(/^worktree /gm)).toEqual(["worktree "]);
	for (const file of summary.reports)
		expect(await git(root, "ls-files", "--error-unmatch", path.relative(root, file))).toBe(path.relative(root, file).split(path.sep).join("/"));
	expect(summary.retainedBranches).toEqual([]);
	expect(summary.retainedWorktrees).toEqual([]);
	const cleanup = JSON.parse(await fs.readFile(summary.cleanupReport, "utf8"));
	expect(cleanup.retainedBranches).toEqual([]);
	expect(cleanup.retainedWorktrees).toEqual([]);
	expect(cleanup.residualsConfirmed).toBe(true);
	expect(await git(root, "log", "-2", "--format=%s")).toBe(
		"hyper-auto-coding: feature cleanup report\nhyper-auto-coding: feature execution reports",
	);
	const unpublished = JSON.stringify(["contract.md", "implementation", "spec.md"]);
	const published = JSON.stringify(["contract.md", "execution", "implementation", "retro", "spec.md"]);
	const probes = events.filter((event) => event.startsWith("retro:"));
	expect(probes.map((event) => event.split(":")[1]).sort()).toEqual(["a.md", "b.md", "c.md"]);
	expect(probes.filter((event) => !event.endsWith(`publication=${unpublished}`))).toEqual([]);
	expect(events.filter((event) => event.startsWith("close:"))).toEqual([`close:publication=${published}`]);
	expect(events[events.length - 1]).toBe(`close:publication=${published}`);
	expect(retroIds.slice().sort()).toEqual(runs.filter((run) => run.role === "implement").map((run) => run.id).sort());
	const ledgerFile = summary.reports.find((file) => file.endsWith("workflow.json"))!;
	const ledger = JSON.parse(await fs.readFile(ledgerFile, "utf8")) as Ledger;
	expect(ledger.executions.map((record) => record.agent_id).sort()).toEqual(retroIds.slice().sort());
	expect(ledger.executions.map((record) => record.tool_call_id).sort()).toEqual(ledger.attempts.map((attempt) => attempt.id).sort());
	for (const attempt of ledger.attempts) {
		const record = ledger.executions.find((entry) => entry.tool_call_id === attempt.id)!;
		expect(record.ticket).toBe(attempt.ticket);
		expect(record.tdd_status).toBe("completed");
		expect(record.retro_status).toBe(attempt.ticket === "b.md" ? "failed" : "completed");
		expect(summary.reports).toContain(path.join(scratch, "retro", attempt.ticket, `${record.run_id}.json`));
		if (attempt.ticket === "b.md") {
			expect(record.retro_error).toBeTruthy();
			expect(record.retro_document).toBeUndefined();
		}
	}
	expect(retroWarnings.some((warning) => warning.includes("b.md"))).toBe(true);
	expect(await fs.stat(before.temporaryDir).catch(() => null)).toBeNull();
}, 30000);

test("ticket cleanup waits only its retro, reuses both sessions in order and never occupies a scheduling slot", async () => {
	const retroA = gate(), retroB = gate(), implementationCleanup = gate(), cleanupStarted = gate();
	const removing = gate(), removeStarted = gate();
	const external = await tempDir("hyper-external-build-");
	const order: string[] = [];
	const { workflow, runs } = await fixture({
		cap: 1,
		retroWork: (ticket) => ticket === "a.md" ? retroA.promise : ticket === "b.md" ? retroB.promise : Promise.resolve(),
		implementationWork: async (request) => { await write(path.join(external, path.basename(request.cwd), "implement", "target.bin"), "build"); },
		integrationWork: async (request) => { await write(path.join(external, path.basename(request.cwd), "integrate", "target.bin"), "build"); },
		cleanupWork: async (request) => {
			const original = runs.find((run) => !run.resumed && run.role === request.role && run.cwd === request.cwd)!;
			expect(request.id).toBe(original.id);
			if (request.name.endsWith("a.md")) {
				order.push(request.role);
				if (request.role === "implement") { cleanupStarted.release(); await implementationCleanup.promise; }
			}
			await fs.rm(path.join(external, path.basename(request.cwd), request.role), { recursive: true });
		},
	});
	const remove = workflow.git.cleanupWorktree.bind(workflow.git);
	workflow.git.cleanupWorktree = async (ticket) => {
		if (ticket === "a.md") { order.push("worktree"); removeStarted.release(); await removing.promise; }
		return remove(ticket);
	};
	await complete(workflow, "a.md");
	const tree = workflow.git.worktrees.get("a.md")!;
	expect(order).toEqual([]);
	expect((await fs.stat(tree.cwd)).isDirectory()).toBe(true);
	await complete(workflow, "b.md");
	retroA.release();
	await cleanupStarted.promise;
	expect(order).toEqual(["implement"]);
	expect(await fs.readFile(path.join(external, path.basename(tree.cwd), "integrate", "target.bin"), "utf8")).toBe("build");
	implementationCleanup.release();
	await removeStarted.promise;
	expect(order).toEqual(["implement", "integrate", "worktree"]);
	expect(await fs.stat(path.join(external, path.basename(tree.cwd), "implement")).catch(() => null)).toBeNull();
	expect(await fs.stat(path.join(external, path.basename(tree.cwd), "integrate")).catch(() => null)).toBeNull();
	// Even deletion itself can be slow without holding the sole ticket slot.
	await complete(workflow, "c.md");
	const pausing = workflow.pause();
	expect(workflow.paused).toBe(false);
	removing.release();
	retroB.release();
	await pausing;
	expect(await fs.stat(tree.cwd).catch(() => null)).toBeNull();
	expect(workflow.paused).toBe(true);
}, 30000);

test("finish drains cleanup before closing sessions and cleanup failures skip to later steps", async () => {
	const held = gate(), entered = gate();
	const { workflow, events } = await fixture({
		cleanupWork: async (request) => {
			if (request.name === "cleanup-implement-a.md") throw new Error("implementation session unavailable");
			if (request.name === "cleanup-integrate-b.md") return { exitCode: 1, error: "build directory locked" };
			if (request.name === "cleanup-integrate-c.md") { entered.release(); await held.promise; }
		},
	});
	for (const name of ["a.md", "b.md", "c.md"]) await complete(workflow, name);
	await entered.promise;
	const finishing = workflow.execute({ action: "finish" });
	expect(workflow.finished).toBe(false);
	expect(events.some((event) => event.startsWith("close:"))).toBe(false);
	const lastTree = workflow.git.worktrees.get("c.md")!;
	expect((await fs.stat(lastTree.cwd)).isDirectory()).toBe(true);
	held.release();
	const summary = await finishing as FinishSummary;
	expect(summary.retainedWorktrees).toEqual([]);
	expect(summary.warnings.some((warning) => warning.includes("implementation session unavailable"))).toBe(true);
	expect(summary.warnings.some((warning) => warning.includes("build directory locked"))).toBe(true);
	const audit = JSON.parse(await fs.readFile(summary.cleanupReport, "utf8"));
	expect(audit.attempts.find((attempt: { ticket: string; phase: string }) => attempt.ticket === "a.md" && attempt.phase === "integrate-artifacts").session.result.exitCode).toBe(0);
	expect(workflow.finished).toBe(true);
}, 30000);

test("failed early cleanup is checkpointed, restored and retried after report publication", async () => {
	const { workflow, host, root } = await fixture();
	const remove = workflow.git.cleanupWorktree.bind(workflow.git);
	workflow.git.cleanupWorktree = async () => { throw new Error("worktree busy"); };
	await complete(workflow, "a.md");
	const paused = await workflow.pause() as StatusSnapshot;
	workflow.git.cleanupWorktree = remove;
	const state = JSON.parse(await fs.readFile(paused.checkpoint, "utf8")) as CheckpointSnapshot;
	expect(state.cleanup?.attempts.find((attempt) => attempt.phase === "integrated")).toMatchObject({ warnings: [expect.stringContaining("worktree busy")] });
	const restored = await HyperWorkflow.restore(paused.checkpoint, host, "parent", "Main", null);
	workflows.push(restored);
	await restored.resume();
	await complete(restored, "b.md");
	await complete(restored, "c.md");
	const cleanup = restored.git.cleanup.bind(restored.git);
	restored.git.cleanup = async () => {
		expect(await git(root, "log", "-1", "--format=%s")).toBe("hyper-auto-coding: feature execution reports");
		return cleanup();
	};
	const summary = await restored.execute({ action: "finish" }) as FinishSummary;
	expect(restored.finished).toBe(true);
	expect(summary.warnings.some((warning) => warning.includes("worktree busy"))).toBe(true);
	expect(summary.retainedBranches).toEqual([]);
	expect(summary.retainedWorktrees).toEqual([]);
	const report = JSON.parse(await fs.readFile(summary.cleanupReport, "utf8"));
	expect(report.attempts[0]).toEqual(state.cleanup!.attempts[0]);
	expect(report.attempts.slice(-2).map((attempt: { phase: string }) => attempt.phase)).toEqual(["finish-worktrees", "finish-branches"]);
});

test("dirty ticket worktrees and their branches survive final cleanup with precise residuals", async () => {
	const { workflow, root } = await fixture();
	const remove = workflow.git.cleanupWorktree.bind(workflow.git);
	workflow.git.cleanupWorktree = async (ticket) => {
		if (ticket === "a.md") {
			const tree = workflow.git.worktrees.get(ticket)!;
			await fs.writeFile(path.join(tree.cwd, "keep-uncommitted.txt"), "user work");
		}
		return remove(ticket);
	};
	for (const name of ["a.md", "b.md", "c.md"]) await complete(workflow, name);
	await workflow.pause();
	await workflow.resume();
	workflow.git.cleanupWorktree = remove;
	const tree = workflow.git.worktrees.get("a.md")!;
	const summary = await workflow.execute({ action: "finish" }) as FinishSummary;
	expect(workflow.finished).toBe(true);
	expect(summary.retainedWorktrees).toEqual([{ repository: "coordinator", ...tree }]);
	expect(summary.retainedBranches).toEqual([{ repository: "coordinator", branch: tree.branch }]);
	expect(summary.residualsConfirmed).toBe(true);
	expect(await fs.readFile(path.join(tree.cwd, "keep-uncommitted.txt"), "utf8")).toBe("user work");
	expect(await git(root, "status", "--porcelain")).toBe("");
	const report = JSON.parse(await fs.readFile(summary.cleanupReport, "utf8"));
	expect(report.retainedWorktrees).toEqual([{ repository: "coordinator", ...tree }]);
	expect(report.attempts.some((attempt: { warnings: string[] }) => attempt.warnings.some((warning) => warning.includes("a.md")))).toBe(true);
	expect(report.attempts.at(-2).warnings.length).toBeGreaterThan(0);
});

test("cleanup audit storage failure cannot fail an integrated ticket", async () => {
	const { workflow } = await fixture();
	await fs.writeFile(path.join(workflow.temporaryDir, "cleanup"), "blocked audit directory");
	await complete(workflow, "a.md");
	const paused = await workflow.pause() as StatusSnapshot;
	const state = JSON.parse(await fs.readFile(paused.checkpoint, "utf8")) as CheckpointSnapshot;
	expect(state.cleanup?.warnings.some((warning) => warning.includes("未能持久化"))).toBe(true);
});

test("legacy checkpoints without cleanup history restore with an empty audit", async () => {
	const { workflow, host } = await fixture();
	const paused = await workflow.pause() as StatusSnapshot;
	const state = JSON.parse(await fs.readFile(paused.checkpoint, "utf8")) as CheckpointSnapshot;
	delete state.cleanup;
	await fs.writeFile(paused.checkpoint, JSON.stringify(state));
	const restored = await HyperWorkflow.restore(paused.checkpoint, host, "parent", "Main", null);
	workflows.push(restored);
	expect(restored.status()).toMatchObject({ cleanup: { attempts: [], warnings: [] } });
	await restored.resume();
	await complete(restored, "a.md");
});

test("cleanup report commit failure warns about its index state and still finishes", async () => {
	const { workflow, root } = await fixture();
	for (const name of ["a.md", "b.md", "c.md"]) await complete(workflow, name);
	const commit = workflow.git.commitFiles.bind(workflow.git);
	workflow.git.commitFiles = async (files, message) => {
		if (message.endsWith("cleanup report")) {
			await git(root, "add", "--", files[0]);
			throw new Error("cleanup commit hook rejected");
		}
		return commit(files, message);
	};
	const summary = await workflow.execute({ action: "finish" }) as FinishSummary;
	expect(workflow.finished).toBe(true);
	expect(summary.cleanupCommit).toBeUndefined();
	expect(summary.warnings.some((warning) => warning.includes(summary.cleanupReport) && warning.includes("暂存区"))).toBe(true);
	expect(await git(root, "diff", "--cached", "--name-only")).toBe(path.relative(root, summary.cleanupReport).split(path.sep).join("/"));
	expect(await fs.stat(workflow.temporaryDir).catch(() => null)).toBeNull();
});

test("post-publication cleanup and residual query failures remain nonfatal", async () => {
	const { workflow } = await fixture();
	workflow.git.cleanupWorktree = async () => ["retain for final retry"];
	for (const name of ["a.md", "b.md", "c.md"]) await complete(workflow, name);
	workflow.git.cleanup = async () => { throw new Error("cleanup unavailable"); };
	workflow.git.cleanupBranches = async () => { throw new Error("branch cleanup unavailable"); };
	workflow.git.retainedBranches = async () => { throw new Error("branch query unavailable"); };
	workflow.git.retainedWorktrees = async () => { throw new Error("worktree query unavailable"); };
	const summary = await workflow.execute({ action: "finish" }) as FinishSummary;
	expect(workflow.finished).toBe(true);
	expect(summary.retainedBranches.map((item) => item.branch).sort()).toEqual([...workflow.git.worktrees.values()].map((tree) => tree.branch).sort());
	expect(summary.retainedWorktrees).toEqual([...workflow.git.worktrees.values()].map((tree) => ({ repository: "coordinator", ...tree })));
	expect(summary.residualsConfirmed).toBe(false);
	expect(summary.warnings.some((warning) => warning.includes("保守清单"))).toBe(true);
	expect(summary.warnings.some((warning) => warning.includes("branch cleanup unavailable"))).toBe(true);
});

async function waitFor(matches: () => boolean): Promise<void> {
	while (!matches()) await new Promise<void>((resolve) => setImmediate(resolve));
}

test("pause drains in-flight implementation, integration and delayed retro, then refuses new attempts", async () => {
	const implementing = gate(), retroDelay = gate(), integrating = gate();
	const { workflow, retroIds, retroWarnings, runs } = await fixture({
		implementationGate: implementing.promise,
		retroGate: retroDelay.promise,
		failRetro: (ticket) => ticket === "a.md",
		integrationWork: async () => { await integrating.promise; },
	});
	await workflow.execute({ action: "dispatch", tickets: ["a.md"] });
	const pausing = workflow.pause();
	// The gate closes synchronously, before the first await, so this call cannot admit an attempt.
	expect(workflow.pausing).toBe(true);
	expect(workflow.paused).toBe(false);
	await expect(workflow.execute({ action: "dispatch", tickets: ["b.md"] })).rejects.toThrow("正在暂停");
	await expect(workflow.execute({ action: "plan", plan: [] })).rejects.toThrow("正在暂停");
	await expect(workflow.execute({ action: "finish" })).rejects.toThrow("正在暂停");
	const collecting = workflow.execute({ action: "collect" });
	let paused = false;
	void pausing.then(() => { paused = true; });
	implementing.release();
	await waitFor(() => retroIds.length === 1 && runs.some((run) => run.role === "integrate"));
	await new Promise<void>((resolve) => setImmediate(resolve));
	expect(paused).toBe(false);
	retroDelay.release();
	integrating.release();
	const snapshot = await pausing as StatusSnapshot;
	expect(snapshot.mode).toBe("paused");
	expect(ticketSnapshot(snapshot, "a.md").status).toBe("integrated");
	expect(ticketSnapshot(snapshot, "b.md").status).toBe("ready");
	expect(ticketSnapshot(snapshot, "b.md").worktrees).toBeUndefined();
	expect(snapshot.active).toEqual([]);
	expect(snapshot.integrating).toEqual([]);
	expect(runs.filter((run) => run.role === "implement")).toHaveLength(1);
	expect(["pausing", "paused"]).toContain((await collecting as StatusSnapshot).mode);
	const saved = JSON.parse(await fs.readFile(snapshot.checkpoint, "utf8")) as CheckpointSnapshot;
	expect(saved.version).toBe(2);
	expect(saved.planned).toBe(true);
	expect(saved.attempts.map((attempt) => attempt.ticket)).toEqual(["a.md"]);
	expect(saved.retro.tickets.slice().sort()).toEqual(["a.md", "b.md", "c.md"]);
	expect(saved.retro.records.map((record) => record.retro_status)).toEqual(["failed"]);
	expect(saved.retro.records[0].retro_error).toBeTruthy();
	expect(retroWarnings.some((warning) => warning.includes("a.md"))).toBe(true);
	expect(saved.reports.length).toBeGreaterThan(0);
	const delivered = saved.tickets.find((ticket) => ticket.ticket === "a.md")!;
	expect(delivered.status).toBe("integrated");
	expect(delivered.integration?.merged).toBeTruthy();
	expect(saved.tickets.find((ticket) => ticket.ticket === "b.md")?.status).toBe("ready");
	await workflow.resume();
	expect(workflow.paused).toBe(false);
	expect(await fs.stat(snapshot.checkpoint).catch(() => null)).toBeNull();
});

test("pause with nothing in flight wakes a waiting collect and freezes pending tickets", async () => {
	const { workflow, runs } = await fixture();
	const pausing = workflow.pause();
	const collected = await workflow.execute({ action: "collect" }) as StatusSnapshot;
	expect(collected.mode).toBe("paused");
	expect(await pausing).toMatchObject({ mode: "paused" });
	const frozen = await collectBeforeNextTurn(workflow.execute({ action: "collect" })) as StatusSnapshot;
	expect(frozen.mode).toBe("paused");
	expect(frozen.paused).toBe(true);
	expect(frozen.ready.slice().sort()).toEqual(["a.md", "b.md"]);
	expect(runs).toEqual([]);
	await expect(workflow.execute({ action: "dispatch", tickets: ["a.md"] })).rejects.toThrow("已暂停");
	await expect(workflow.execute({ action: "finish" })).rejects.toThrow("已暂停");
	await expect(workflow.execute({ action: "plan", plan: [] })).rejects.toThrow("已暂停");
	await workflow.resume();
	expect((await status(workflow)).mode).toBe("running");
});

test("pause during a dispatch loop stops admission without checkpointing an attempt away", async () => {
	const { workflow, runs } = await fixture();
	const dispatching = workflow.execute({ action: "dispatch", tickets: ["a.md", "b.md"] });
	const pausing = workflow.pause();
	expect(workflow.pausing).toBe(true);
	expect((await dispatching as StatusSnapshot).mode).toBe("pausing");
	const paused = await pausing as StatusSnapshot;
	expect(paused.mode).toBe("paused");
	expect(paused.active).toEqual([]);
	expect(runs).toEqual([]);
	const saved = JSON.parse(await fs.readFile(paused.checkpoint, "utf8")) as CheckpointSnapshot;
	expect(saved.attempts).toEqual([]);
	expect(saved.tickets.every((ticket) => ticket.status === "ready")).toBe(true);
	// The worktree reserved by the interrupted loop is kept, so a resumed run reuses it.
	const reserved = saved.tickets.find((ticket) => ticket.ticket === "a.md")!.worktrees!.coordinator;
	expect(reserved.cwd).toBeTruthy();
	await workflow.resume();
	await complete(workflow, "a.md");
	expect(ticketSnapshot(await status(workflow), "a.md").worktrees!.coordinator).toEqual(reserved);
});

test("a restored pause keeps dependency evidence, the ledger and remaining scheduling", async () => {
	const { workflow, host, root } = await fixture({ failRetro: (ticket) => ticket === "c.md" });
	await complete(workflow, "a.md");
	const before = await status(workflow);
	expect(before.ready.slice().sort()).toEqual(["b.md", "c.md"]);
	const pauseModes: TicketProgress["mode"][] = [];
	const unsubscribePause = workflow.subscribeProgress(() => pauseModes.push(workflow.progress.mode));
	const paused = await workflow.pause() as StatusSnapshot;
	expect(pauseModes).toEqual(["pausing", "paused"]);
	unsubscribePause();
	expect(workflow.progress).toEqual({ total: 3, executed: 1, integrated: 1, failed: 0, mode: "paused" });
	expect(paused.mode).toBe("paused");
	expect(HyperWorkflow.checkpointPath("parent")).toBe(paused.checkpoint);
	const restored = await HyperWorkflow.restore(paused.checkpoint, host, "parent", "Main", null);
	workflows.push(restored);
	expect(restored.paused).toBe(true);
	expect(restored.finished).toBe(false);
	expect(restored.progress).toEqual({ total: 3, executed: 1, integrated: 1, failed: 0, mode: "paused" });
	const restoredProgress: TicketProgress[] = [];
	const unsubscribeRestored = restored.subscribeProgress(() => restoredProgress.push(restored.progress));
	expect(restoredProgress).toEqual([]);
	expect(restored.git.root).toBe(root);
	expect(restored.git.branch).toBe(workflow.git.branch);
	const reopened = await status(restored);
	expect(reopened.mode).toBe("paused");
	expect(reopened.planned).toBe(true);
	expect(reopened.ready.slice().sort()).toEqual(["b.md", "c.md"]);
	expect(ticketSnapshot(reopened, "a.md")).toMatchObject({
		status: "integrated",
		merged: ticketSnapshot(before, "a.md").merged,
		worktrees: ticketSnapshot(before, "a.md").worktrees,
	});
	await expect(restored.execute({ action: "plan", plan: [] })).rejects.toThrow("已暂停");
	await expect(restored.execute({ action: "dispatch", tickets: ["b.md"] })).rejects.toThrow("已暂停");
	await expect(restored.execute({ action: "finish" })).rejects.toThrow("已暂停");
	expect(await fs.stat(restored.temporaryDir).then((stat) => stat.isDirectory())).toBe(true);
	await restored.resume();
	expect(restored.paused).toBe(false);
	expect(restoredProgress).toEqual([{ total: 3, executed: 1, integrated: 1, failed: 0, mode: "running" }]);
	expect(await fs.stat(paused.checkpoint).catch(() => null)).toBeNull();
	// The next collect is served from the restored state without waiting for work.
	const immediate = await collectBeforeNextTurn(restored.execute({ action: "collect" })) as StatusSnapshot;
	expect(immediate.mode).toBe("running");
	expect(immediate.ready.slice().sort()).toEqual(["b.md", "c.md"]);
	// Only the restored dependency evidence releases the blocked ticket.
	await complete(restored, "c.md");
	await complete(restored, "b.md");
	const summary = await restored.execute({ action: "finish" }) as unknown as FinishSummary;
	expect(restored.progress).toEqual({ total: 3, executed: 3, integrated: 3, failed: 0, mode: "finished" });
	expect(restoredProgress.at(-1)).toEqual(restored.progress);
	unsubscribeRestored();
	expect(summary.warnings).toEqual([]);
	const ledgerFile = summary.reports.find((file) => file.endsWith("workflow.json"))!;
	const ledger = JSON.parse(await fs.readFile(ledgerFile, "utf8")) as Ledger;
	expect(ledger.attempts.map((attempt) => attempt.ticket)).toEqual(["a.md", "c.md", "b.md"]);
	expect(ledger.executions).toHaveLength(3);
	for (const attempt of ledger.attempts) {
		const record = ledger.executions.find((entry) => entry.tool_call_id === attempt.id)!;
		const failedRetro = attempt.ticket === "c.md";
		expect(record.tdd_status).toBe("completed");
		expect(record.retro_status).toBe(failedRetro ? "failed" : "completed");
		expect(Boolean(record.retro_error)).toBe(failedRetro);
		expect(summary.reports).toContain(
			path.join(root, ".scratch", "feature", "retro", attempt.ticket, `${record.run_id}.json`),
		);
	}
	const first = ledger.executions.find((entry) => entry.ticket === "a.md")!;
	const document = path.join(root, ".scratch", "feature", "retro", "a.md", `${first.run_id}.md`);
	expect(summary.reports).toContain(document);
	expect(await fs.readFile(document, "utf8")).toContain("Keep the successful behavioral verification");
	expect(await fs.stat(paused.checkpoint).catch(() => null)).toBeNull();
}, 30000);

test("a failed checkpoint write never claims a pause and stays retryable", async () => {
	const { workflow } = await fixture();
	const file = HyperWorkflow.checkpointPath("parent");
	await fs.mkdir(file);
	try {
		await expect(workflow.pause()).rejects.toThrow();
		expect(workflow.paused).toBe(false);
		expect(workflow.pausing).toBe(false);
		const state = await status(workflow);
		expect(state.mode).toBe("running");
		expect(state.checkpoint).toBe(file);
		await complete(workflow, "a.md");
	} finally {
		await fs.rm(file, { recursive: true, force: true });
	}
	const paused = await workflow.pause() as StatusSnapshot;
	expect(paused.mode).toBe("paused");
	const saved = JSON.parse(await fs.readFile(file, "utf8")) as CheckpointSnapshot;
	expect(saved.attempts.map((attempt) => attempt.ticket)).toEqual(["a.md"]);
});
