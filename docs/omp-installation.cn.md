# OMP 扩展安装指南

[English](./omp-installation.md) · [仓库 README](../README.cn.md)

`/spec-to-code` 与 `/hyper-auto-coding` 共享同一套 OMP 扩展，由 `extensions/entry.ts` 同时注册。**安装一次即可使用两个命令，无需分别安装或重复加载。** 通用 Markdown skills 不依赖此扩展，仅复制 skills 不会安装这两个命令。

## 安装

从本仓库复制以下产物，保持相对布局：

```text
<extension root>/
  entry.ts              # 共享扩展入口，注册两个命令
  implementation-node/  # 共用 TDD 执行记录与 retro 生命周期
  integration-node/     # 单票合并、集成测试与冲突续跑
  spec-to-code/          # 共用 Phase 1 与配置模块
  hyper-auto-coding/     # 并行命令配套模块，入口以相对路径导入
  agents/
    tdd.md               # blocking 的 `tdd` task agent，自动加载 `tdd` skill，自带模型声明
```

进度辅助模块及其测试位于 `spec-to-code/` 下（`workflow-progress.ts` 和 `workflow-progress.test.ts`），不放在扩展根目录。OMP 按目录发现扩展时会把根目录的 TypeScript 文件当作扩展入口；内部模块与测试必须保留在子目录中。

更新已有安装时，替换原有布局，并将按文件配置的扩展入口改为 `entry.ts`；只加载一个入口，避免重复注册工具和命令。

自带的 `tdd.md` 在 frontmatter 中固定了 `deepseek/deepseek-flash:high`；模型配置不同时，请修改安装后的副本。

按 OMP 的常规方式加载入口：

- 自动发现：`<cwd>/.omp/extensions/`（项目）或 agent 目录下的 `extensions/`（默认 `~/.omp/agent/extensions/`）。
- 显式配置：把根目录加入 `~/.omp/agent/config.yml`（用户）或 `<cwd>/.omp/config.yml`（项目；`.omp/settings.json` 亦可）的 `extensions:`，或以 `omp -e <path>` 启动。

`agents/tdd.md` 需要放在 OMP 能发现 task agent 的位置：作为**目录形式**扩展根的 `agents/` 兄弟目录（`config.yml` 条目或 `omp -e <dir>`），或放入 `<cwd>/.omp/agents/`（项目）／`~/.omp/agent/agents/`（用户）。只以文件形式加载入口时，没有可扫描的 `agents/` 兄弟目录。

## 依赖

- 需要 `to-tickets` 与 `tdd` 两个 skill（本仓库的改造版，随[快速开始](../README.cn.md)中的覆盖步骤安装）以及 `tdd` agent。命令启动前自动检查，缺什么就报什么，无需人工确认。
- 复盘加载已安装、未修改的上游 `retro` 与 `writing-for-agents` skill；两者不在启动检查范围内：缺任一个时，该次执行的复盘报告为未交付，TDD 继续执行。

实现使用安装后的 TDD agent 模型，辅助工作使用宿主 task agent 的模型设置。

## 安装后

根据工作方式选择命令，各自的运行准备、配置和结果说明见：

- [Spec-to-code 使用指南](./spec-to-code.cn.md)：串行实现。
- [Hyper-auto-coding 使用指南](./hyper-auto-coding.cn.md)：并行实现与自动集成（实验性功能），支持本地多仓库。
