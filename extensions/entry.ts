/**
 * Spec-to-Code Extension: Autonomous two-phase workflow.
 *
 * Phase 1: /to-tickets  → generate ticket files from spec
 * Phase 2: serial TDD attempts with independent background retro and final draining
 *
 * Usage: /spec-to-code <slug>
 *   Spec at:  .scratch/<slug>/spec.md
 *   Tickets: .scratch/<slug>/implementation/*.md
 *
 * While phase 1 owns the session, the `ask` tool is auto-answered with a canned
 * "think it through yourself" reply instead of blocking on the dialog, and every
 * automatic intervention (an ask answer or an auto reply) burns one of a small,
 * fixed budget so a stuck phase can never loop forever. Outside the workflow the
 * native `ask` tool is delegated to unchanged.
 *
 * When `jev.enabled` is on in `config.json` (beside the config module) and a native
 * Jev judge is credentialed, `agent_end` asks Jev which canned reply to send. Round 1
 * only offers "请你仔细思考后回答这些问题" / "请生成文件", so the first automatic reply is
 * never a bare "请继续"; from round 2 on "请继续" is offered too. From round 2 on, a
 * ticket already on disk ends phase 1 immediately without another judge call, so a
 * published set is never re-nagged; the judge is only consulted while no ticket has
 * landed. Any failure in that chain falls back to the pre-Jev canned sequence.
 *
 * This module is the composition root: planning state lives in `workflow-session.ts`,
 * execution/retro state and persistence in `implementation-node/tdd-execution.ts`, host continuation in `retro-host.ts`,
 * the turn decision in `turn-policy.ts`, the judge port in `jev-judge.ts`, config
 * resolution in `config.ts`, and skill activation and preflight in `skill-activation.ts`.
 */

import * as fs from "node:fs/promises";
import * as path from "node:path";
import { type ExtensionAPI, type ExtensionCommandContext, type ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import { loadSpecToCodeConfig } from "./spec-to-code/config";
import { activateSkill, hasSkill, hasTddAgent } from "./spec-to-code/skill-activation";
import { createJudgeDecider } from "./spec-to-code/jev-judge";
import { lastAssistantStopReason, lastAssistantText, planTurn, type TurnPorts } from "./spec-to-code/turn-policy";
import { createWorkflowSession, MAX_AUTO_ACTIONS } from "./spec-to-code/workflow-session";
import { createRetroWorkflow, tddTicket, tddResult, type SerialPhase2 } from "./implementation-node/retro-host";
import type { ManualAcceptance } from "./implementation-node/local-tickets";
import { HyperGit } from "./hyper-auto-coding/git";
import { loadRepositories } from "./hyper-auto-coding/repositories";
import { createHyperHost } from "./hyper-auto-coding/subagent-host";
import { HyperWorkflow } from "./hyper-auto-coding/workflow";
import { registerHyperTools, startHyperPhase2 } from "./hyper-auto-coding/agent-tools";
import { createWorkflowProgress, type WorkflowProgressHandle } from "./spec-to-code/workflow-progress";

// ============================================================================
// Constants
// ============================================================================

/** Canned `ask` answer (one per question, so singular). */
const ASK_REPLY = "请你仔细思考后回答这个问题";
/** Model-facing description for the re-registered ask tool; mirrors the native prompt. */
const ASK_DESCRIPTION = `Ask user for clarification/input during task execution.

<conditions>
- Multiple approaches with significantly different tradeoffs user should weigh.
</conditions>

<instruction>
- recommended: <index> marks the default option (0-indexed); " (Recommended)" is added automatically.
- Use questions for related questions, not one at a time.
- Set multi: true on a question to allow multiple selections.
- Short option labels; explanatory tradeoffs in description, not labels.
- A custom input (Other) can be a clarifying question, not an answer (e.g. "what do you mean?", "explain X", "why?"). If so, answer it in response text first, then call ask again for the still-open question(s).
</instruction>

<caution>
- Provide 2-5 concise, distinct options.
</caution>

<critical>
- Default to action. Resolve ambiguity via repo conventions, existing patterns, reasonable defaults. Exhaust existing sources (code, configs, docs, history) before asking. Ask only when options have materially different tradeoffs the user must decide.
- If multiple choices acceptable: pick most conservative/standard option; proceed; state choice.
- Do NOT include "Other"; UI automatically adds "Other (type your own)" to every question.
</critical>`;

// ============================================================================
// Helpers
// ============================================================================

async function hasTicketFiles(slug: string): Promise<boolean> {
	const dir = `.scratch/${slug}/implementation`;
	try {
		const entries = await fs.readdir(dir);
		for (const entry of entries) {
			if (!entry.endsWith(".md")) continue;
			const stat = await fs.stat(path.join(dir, entry));
			if (stat.isFile() && stat.size > 0) return true;
		}
		return false;
	} catch {
		return false;
	}
}

interface AskAnswerQuestion {
	id?: string;
	question?: string;
	options?: readonly { label?: string }[];
	multi?: boolean;
}

/**
 * Build a native-shaped ask result whose answer is the canned custom input, so the
 * model sees a completed ask call instead of an error it might retry.
 */
function buildAskAnswer(questions: readonly AskAnswerQuestion[]): {
	content: { type: "text"; text: string }[];
	details: Record<string, unknown>;
} {
	const [first] = questions;

	if (questions.length <= 1) {
		return {
			content: [{ type: "text", text: `User provided custom input: ${ASK_REPLY}` }],
			details: {
				question: first?.question,
				options: (first?.options ?? [])
					.map((option) => option.label)
					.filter((label): label is string => typeof label === "string"),
				multi: first?.multi === true,
				selectedOptions: [],
				customInput: ASK_REPLY,
			},
		};
	}

	const results = questions.map((question) => ({
		id: question.id ?? "",
		question: question.question ?? "",
		options: (question.options ?? [])
			.map((option) => option.label)
			.filter((label): label is string => typeof label === "string"),
		multi: question.multi === true,
		selectedOptions: [] as string[],
		customInput: ASK_REPLY,
	}));
	return {
		content: [
			{
				type: "text",
				text: `User answers:\n${results.map((result) => `${result.id}: "${ASK_REPLY}"`).join("\n")}`,
			},
		],
		details: { results },
	};
}

// ============================================================================
// Phase 2: orchestrate TDD subagents
// ============================================================================

function startPhase2(pi: ExtensionAPI, slug: string, manualAcceptance?: ManualAcceptance): void {
	const handoff = manualAcceptance
		? "\nmanual/ 只交接给用户，不派发、不重试。实现票若依赖 manual/，报告无效依赖，不派发受阻票。收尾后读取 manualAcceptance.tickets 列出的文件，汇总原始 P ID、待用户执行的检查和证据路径。用户确认前，标记这些覆盖未验证。"
		: "";
	pi.sendUserMessage(
		`请读取 .scratch/${slug}/implementation/ 目录下的所有 ticket 文件。\n分析每个 ticket 的内容和依赖关系，按依赖顺序排列。\n\n对每个 ticket，使用 task 工具执行：\n  agent: "tdd"\n  name: ticket 的完整文件名（含 .md；retry 使用相同名称）\n  task: 包含 ticket 的完整内容和名称\n\n⚠️ 约束：\n- 每个 ticket 必须由一次独立的 task(agent="tdd") 调用执行\n- 绝不能将多个 ticket 合并到同一次 task 调用中\n- 必须等待每个 task 完成后，再开始下一个\n- 实现失败时按现有策略重新派发独立的 TDD task，保留相同票据 name；不要向失败的原 agent 发送实现续跑消息\n- 每次 TDD 结束（包含失败与 retry）后，宿主会在原会话启动后台 retro；无需等待 retro，也不要自行调用 retro 或等待其 agent\n- retro 失败不会影响 TDD；按依赖顺序继续执行下一票\n- 全部 TDD 及其 retry 结束后，必须调用 spec_to_code_finish 工具等待后台 retro 的成功或失败终态；只在队列结束时调用，不能在票与票之间调用\n- 收尾工具返回后，结合各次实现报告输出最终汇总：区分实现验收与复盘交付，列出失败、retry、未执行票据及文档路径；不因 retro 失败重跑实现${handoff}`,
		{ deliverAs: "followUp" },
	);
}

// ============================================================================
// Extension entry point
// ============================================================================

export default function specToCode(pi: ExtensionAPI): void {
	pi.setLabel("Spec-to-Code");

	const z = pi.zod;
	const session = createWorkflowSession();
	let serialPhase2: SerialPhase2 | undefined;
	let phase2Starting = false;
	let hyperMode = false;
	let hyperGit: HyperGit | undefined;
	let hyperWorkflow: HyperWorkflow | undefined;
	const progress = createWorkflowProgress(pi);
	let progressHandle: WorkflowProgressHandle | undefined;
	let sessionGeneration = 0;
	registerHyperTools(
		pi,
		() => hyperWorkflow,
		() => {
			if (!hyperWorkflow?.finished) return;
			progressHandle?.capture();
			hyperWorkflow = undefined;
			hyperGit = undefined;
		},
	);

	pi.on("tool_call", async (event, ctx) => {
		const workflow = serialPhase2?.workflow;
		if (!workflow?.owns(ctx.sessionManager.getSessionId(), ctx.agent.id) || event.toolName !== "task") return;
		try {
			const ticket = tddTicket(event.input);
			if (ticket !== undefined) await workflow.begin(event.toolCallId, ticket);
		} catch (error) {
			return { block: true, reason: error instanceof Error ? error.message : String(error) };
		}
	});

	pi.on("tool_result", async (event, ctx) => {
		const workflow = serialPhase2?.workflow;
		if (!workflow?.owns(ctx.sessionManager.getSessionId(), ctx.agent.id) || event.toolName !== "task") return;
		await workflow.settle(
			event.toolCallId,
			tddResult(event.details),
			event.isError
				? event.content
						.filter((item) => item.type === "text")
						.map((item) => item.text)
						.join("\n")
				: undefined,
		);
	});

	pi.registerTool({
		name: "spec_to_code_finish",
		label: "Finish Spec-to-Code",
		description:
			"After all Spec-to-Code TDD attempts and retries have ended, wait for their background retrospectives and return independent implementation/retro outcomes. Retro failures are terminal, not reasons to retry or block completion. Call before the final workflow summary; never between tickets.",
		parameters: z.object({}),
		approval: "read",
		async execute(_toolCallId, _params, signal, _onUpdate, ctx) {
			const phase2 = serialPhase2;
			if (!phase2?.workflow.owns(ctx.sessionManager.getSessionId(), ctx.agent.id)) {
				return {
					content: [{ type: "text" as const, text: "当前 session 没有待收尾的 Spec-to-Code Phase 2。" }],
					isError: true,
				};
			}
			const { workflow, manualAcceptance } = phase2;
			const cancel = () => {
				void workflow.cancel();
			};
			signal?.addEventListener("abort", cancel, { once: true });
			try {
				if (signal?.aborted) await workflow.cancel();
				const summary = await workflow.finish();
				if (serialPhase2 === phase2) {
					progressHandle?.capture();
					serialPhase2 = undefined;
				}
				return {
					content: [{ type: "text" as const, text: manualAcceptance
						? `${summary}\n${JSON.stringify({ manualAcceptance }, null, 2)}`
						: summary }],
					details: manualAcceptance ? { executions: workflow.records, manualAcceptance } : { executions: workflow.records },
				};
			} catch (error) {
				return {
					content: [{ type: "text" as const, text: error instanceof Error ? error.message : String(error) }],
					isError: true,
				};
			} finally {
				signal?.removeEventListener("abort", cancel);
			}
		},
	});

	// Event handlers have a short host timeout; long draining belongs in a tool execution.
	pi.on("session_stop", (_event, ctx) => {
		if (!serialPhase2?.workflow.owns(ctx.sessionManager.getSessionId(), ctx.agent.id)) return;
		return {
			decision: "block" as const,
			reason:
				"Spec-to-Code 尚未收尾。若仍有可执行票据或 TDD retry，请继续串行派发，勿等待后台 retro。所有 TDD 结束后，调用 spec_to_code_finish 等待复盘终态，再输出最终汇总。retro 失败也可正常收尾，不要重试 retro。",
		};
	});

	const cancelWorkflow = async (_event: unknown, ctx: ExtensionContext) => {
		const workflow = serialPhase2?.workflow;
		if (!workflow?.owns(ctx.sessionManager.getSessionId(), ctx.agent.id)) return;
		await workflow.cancel();
		if (serialPhase2?.workflow === workflow) serialPhase2 = undefined;
	};
	pi.on("session_before_switch", () => {
		sessionGeneration++;
		progress.clear();
	});
	pi.on("session_shutdown", () => {
		sessionGeneration++;
		progress.clear();
	});
	pi.on("session_before_switch", cancelWorkflow);
	pi.on("session_shutdown", cancelWorkflow);
	pi.on("session_start", (_event, ctx) => {
		sessionGeneration++;
		progress.restore(ctx);
	});

	// Config lives in `config.json` beside the config module (extensions/spec-to-code/).
	// Read once at extension load: editing it requires an extension reload / omp restart.
	const { config, error: configError } = loadSpecToCodeConfig();
	let configErrorShown = false;
	pi.on("session_start", (_event, ctx) => {
		if (configError === undefined || configErrorShown) return;
		configErrorShown = true;
		ctx.ui.notify(configError, "warning");
	});

	// `ask` blocks inside tool execution, so `agent_end` cannot fire while its dialog
	// waits. Re-registering the tool is the only in-process way to answer it: while this
	// workflow owns the session the canned answer returns immediately, and everywhere
	// else the native tool runs unchanged through ctx.invokeTool.
	const askParameters = z.object({
		questions: z
			.array(
				z.object({
					id: z.string().describe("question id"),
					question: z.string().describe("question text"),
					header: z.string().optional().describe("optional short display chip for rich ask dialogs"),
					options: z
						.array(
							z.object({
								label: z.string().describe("display label"),
								description: z.string().optional().describe("optional explanatory text displayed below the label"),
								preview: z.string().optional().describe("optional rich preview content for interactive ask dialogs"),
							}),
						)
						.describe("available options"),
					multi: z.boolean().optional().describe("allow multiple selections"),
					recommended: z.number().optional().describe("recommended option index"),
				}),
			)
			.min(1)
			.describe("questions to ask"),
	});

	pi.registerTool({
		name: "ask",
		label: "Ask",
		description: ASK_DESCRIPTION,
		parameters: askParameters,
		approval: "read",
		loadMode: "discoverable",
		async execute(_toolCallId, params, signal, onUpdate, ctx) {
			const delegate = async () => {
				if (ctx.invokeTool) {
					return await ctx.invokeTool({ ...params }, { signal, onUpdate });
				}
				return {
					content: [{ type: "text" as const, text: "ask is unavailable: this session has no interactive prompt." }],
					isError: true,
				};
			};

			if (!session.isActive || !session.owns(ctx.sessionManager.getSessionId())) {
				return await delegate();
			}

			if (!session.spendIntervention()) {
				const slug = session.slug;
				session.reset();
				ctx.ui.notify(
					`Spec-to-Code 自动模式已停止：达到 ${MAX_AUTO_ACTIONS} 次自动干预上限（${slug ?? "未知"}）。`,
					"warning",
				);
				return await delegate();
			}

			const parsed = askParameters.safeParse(params);
			return buildAskAnswer(parsed.success ? parsed.data.questions : []);
		},
	});

	pi.on("agent_end", async (event, ctx) => {
		if (!session.isActive || session.slug === undefined) return;
		const slug = session.slug;
		// End events fire for child sessions too; only the owning session may drive the workflow.
		if (!session.owns(ctx.sessionManager.getSessionId())) return;
		// OMP already scheduled a continuation (auto-retry, empty-stop recovery, ...); don't stack another.
		if (event.willContinue) return;

		const display = progressHandle;
		const round = session.advanceRound();
		const ports: TurnPorts = {
			decide: createJudgeDecider(pi, ctx, config),
			hasTickets: hasTicketFiles,
		};
		const plan = await planTurn(
			slug,
			{
				stopReason: lastAssistantStopReason(event.messages),
				lastReply: lastAssistantText(event.messages),
				round,
				firstReplySent: session.firstReplySent,
				canSpend: session.canSpend,
			},
			ports,
		);

		if (!display?.isCurrent()) return;
		if (plan.type === "reply") {
			if (session.spendIntervention()) {
				if (plan.fallback) session.markReplied();
				pi.sendUserMessage(plan.text, { deliverAs: "followUp" });
				return;
			}
			// The budget raced away between planning and applying; fall through to the budget stop.
		} else if (plan.type === "phase2") {
			session.reset();
			phase2Starting = true;
			try {
				if (hyperMode) {
					if (!hyperGit) throw new Error("集成分支尚未初始化。");
					const host = await createHyperHost(pi, ctx);
					hyperWorkflow = await HyperWorkflow.create(
						plan.slug,
						hyperGit,
						host,
						config.maxParallelTickets,
						ctx.sessionManager.getSessionId(),
						ctx.agent.id,
						ctx.sessionManager.getSessionFile() ?? null,
						config.retroEnabled,
					);
					display.attach(hyperWorkflow);
					startHyperPhase2(pi, hyperWorkflow);
				} else {
					serialPhase2 = await createRetroWorkflow(pi, ctx, plan.slug);
					display.attach(serialPhase2.workflow);
					startPhase2(pi, plan.slug, serialPhase2.manualAcceptance);
				}
			} catch (error) {
				display.stop(true);
				ctx.ui.notify(
					`${hyperMode ? "Hyper-Auto-Coding" : "Spec-to-Code"} 无法启动 Phase 2：${error instanceof Error ? error.message : String(error)}`,
					"error",
				);
			} finally {
				phase2Starting = false;
			}
			return;
		}

		session.reset();
		display.stop(plan.type === "stop" && plan.reason === "error");
		if (plan.type === "stop" && (plan.reason === "aborted" || plan.reason === "error")) {
			ctx.ui.notify(`Spec-to-Code 自动模式已停止：agent 以 ${plan.reason} 结束（${slug}）。`, "warning");
			return;
		}
		ctx.ui.notify(
			`Spec-to-Code 自动模式已停止：达到 ${MAX_AUTO_ACTIONS} 次自动干预上限，仍未检测到 .scratch/${slug}/implementation 下的票据。`,
			"warning",
		);
	});

	const commands = [
		{
			name: "spec-to-code",
			description: "Autonomous serial Spec → Tickets → Code workflow",
			hyperMode: false,
		},
		{
			name: "hyper-auto-coding",
			description: "Local integration-branch workflow with parallel ticket worktrees",
			hyperMode: true,
			async prepare(slug: string, ctx: ExtensionCommandContext): Promise<boolean> {
				try {
					hyperGit = await HyperGit.inspect(ctx.cwd, slug);
					await loadRepositories(slug, hyperGit);
					return true;
				} catch (error) {
					ctx.ui.notify(
						`Hyper-Auto-Coding 无法启动：${error instanceof Error ? error.message : String(error)}`,
						"error",
					);
					return false;
				}
			},
		},
	];
	for (const command of commands) {
		pi.registerCommand(command.name, {
			description: command.description,
			handler: async (args: string, ctx: ExtensionCommandContext): Promise<void> => {
				const commandGeneration = sessionGeneration;
				const control = args.trim();
				if (command.hyperMode && (control === "pause" || control === "resume")) {
					const sessionId = ctx.sessionManager.getSessionId();
					if (control === "pause") {
						const workflow = hyperWorkflow;
						if (!workflow?.owns(sessionId, ctx.agent.id) || workflow.finished) {
							ctx.ui.notify("当前会话没有可暂停的 Hyper-Auto-Coding Phase 2。", "error");
							return;
						}
						// Close admission immediately; draining must not hold the command handler open.
						const completion = workflow.pause();
						ctx.ui.notify("已请求暂停：停止新实现派发，等待已有 TDD、retro 和集成链路收尾。", "info");
						void completion.then(
							() => ctx.ui.notify(`Hyper-Auto-Coding 已暂停。状态已保存：${HyperWorkflow.checkpointPath(sessionId)}`, "info"),
							(error) => ctx.ui.notify(`Hyper-Auto-Coding 暂停失败：${error instanceof Error ? error.message : String(error)}`, "error"),
						);
						return;
					}
					if (session.isActive || serialPhase2 || phase2Starting || (hyperWorkflow && !hyperWorkflow.paused)) {
						ctx.ui.notify("当前工作流尚未暂停，不能恢复。", "error");
						return;
					}
					let restored: HyperWorkflow | undefined;
					let resumedDisplay: WorkflowProgressHandle | undefined;
					const resumeSessionId = ctx.sessionManager.getSessionId();
					phase2Starting = true;
					try {
						let workflow = hyperWorkflow;
						if (workflow && !workflow.owns(sessionId, ctx.agent.id)) throw new Error("该工作流不属于当前会话。");
						if (!workflow) {
							const host = await createHyperHost(pi, ctx);
							try {
								workflow = await HyperWorkflow.restore(
									HyperWorkflow.checkpointPath(sessionId), host, sessionId, ctx.agent.id,
									ctx.sessionManager.getSessionFile() ?? null, config.retroEnabled,
								);
								restored = workflow;
							} catch (error) {
								await host.close();
								throw error;
							}
						}
						if (commandGeneration !== sessionGeneration || ctx.sessionManager.getSessionId() !== resumeSessionId) {
							if (restored) await restored.host.close();
							return;
						}
						resumedDisplay = progress.begin(ctx, "hyper-auto-coding", workflow.slug);
						progressHandle = resumedDisplay;
						resumedDisplay.attach(workflow);
						const snapshot = await workflow.resume();
						hyperWorkflow = workflow;
						hyperGit = workflow.git;
						hyperMode = true;
						pi.sendUserMessage(
							`Hyper-Auto-Coding 已恢复。使用 hyper_auto_coding action=collect 获取恢复后的即时快照，继续原有调度；不要重建已登记的依赖图。若 planned=false，先读取票据并 action=plan；否则按 ready 派发剩余票据。全部票据 integrated 后 action=finish。只使用 hyper_auto_coding 编排票据，不直接调用 task 或操作集成工作区。\n当前状态：\n${JSON.stringify(snapshot, null, 2)}`,
							{ deliverAs: "followUp" },
						);
					} catch (error) {
						resumedDisplay?.stop(true);
						if (restored) await restored.host.close();
						ctx.ui.notify(`Hyper-Auto-Coding 无法恢复：${error instanceof Error ? error.message : String(error)}`, "error");
					} finally {
						phase2Starting = false;
					}
					return;
				}
				if (session.isActive || serialPhase2 || hyperWorkflow || phase2Starting) {
					ctx.ui.notify("已有 Spec-to-Code / Hyper-Auto-Coding 工作流在运行，等待其结束后再启动。", "error");
					return;
				}

				const slug = args.trim();

				if (!slug) {
					ctx.ui.notify(`用法: /${command.name} <slug>`, "error");
					return;
				}

				const spec = `.scratch/${slug}/spec.md`;
				const contract = `.scratch/${slug}/contract.md`;
				try {
					await Bun.file(spec).text();
				} catch {
					ctx.ui.notify(`spec 文件不存在: ${spec}`, "error");
					return;
				}

				const hasToTickets = await hasSkill("to-tickets");
				const hasTddSkill = await hasSkill("tdd");
				const tddAgentExists = hasTddSkill && (await hasTddAgent(ctx.cwd));

				if (!hasToTickets || !tddAgentExists) {
					const missing = [
						!hasToTickets && "to-tickets (skill)",
						!hasTddSkill && "tdd (skill)",
						hasTddSkill && !tddAgentExists && "tdd (agent)",
					]
						.filter(Boolean)
						.join(", ");
					ctx.ui.notify(`缺少: ${missing}。请检查安装。`, "error");
					return;
				}

				if (command.prepare && !(await command.prepare(slug, ctx))) return;
				if (commandGeneration !== sessionGeneration) return;
				hyperMode = command.hyperMode;
				const display = progress.begin(ctx, command.hyperMode ? "hyper-auto-coding" : "spec-to-code", slug);
				progressHandle = display;
				session.begin(slug, ctx.sessionManager.getSessionId());
				try {
					const success = await activateSkill(
						pi,
						"to-tickets",
						`请分析以下spec，生成独立的 ticket 文件。\nspec 路径：${spec}\ncontract 路径：${contract}` +
							(command.hyperMode ? `\n当前为 Hyper-Auto-Coding。本轮交付材料集中在协调仓 ${hyperGit!.root}。多仓交付时，在 .scratch/${slug}/repositories.json 发布本轮仓库清单，格式为 {"repositories":[{"id":"frontend","path":"."},{"id":"backend","path":"../backend"}]}，path 相对协调仓根目录或为绝对路径，必须包含协调仓，各仓使用用户已准备的本地集成分支。每票用 **Repositories:** 声明清单中的仓库 ID：开发票一个，跨仓联调／验收票列出参与仓库，并明确各仓检查分别通过的标准。跨仓交付需明确联调／验收票和依赖。自动化联调和证据准备归 implementation/，已批准的人工验收归 manual/。单仓无需仓库清单。` : ""),
					);
					if (!success && display.isCurrent()) {
						session.reset();
						hyperGit = undefined;
						display.stop(true);
						ctx.ui.notify("无法激活 to-tickets 技能", "error");
					}
				} catch (error) {
					if (!display.isCurrent()) return;
					session.reset();
					hyperGit = undefined;
					display.stop(true);
					ctx.ui.notify(`无法激活 to-tickets 技能：${error instanceof Error ? error.message : String(error)}`, "error");
				}
			},
		});
	}
}
