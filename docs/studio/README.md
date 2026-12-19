# 千灯纪 AI 游戏工作室协作宪章（Orca 多智能体工作流）

本目录定义「千灯纪（Qiandengji）」如何通过多智能体并行开发工作台（例如 [Orca](https://github.com/stablyai/orca) 的 Git Worktree 编排），把日常研发、游戏内测试、运营巡检与运维发版组织成可审计、可回退、低冲突的协作闭环。

> **与现有文档的关系**：本宪章是仓库顶层 `AGENTS.md`、[玩法运营手册](../../paper/docs/AI_WORLD_OPERATIONS.md) 与 [维护与发布](../../paper/docs/OPERATIONS.md) 的多工位落地入口，不替代既有发布门禁与历史验收边界；发生冲突时以更严格的线上安全规则为准。

---

## 一、组织架构：一制作人 + 四部门工位

服主 / 制作人担任最终审批人（在 Orca 桌面端或移动端审阅 Diff、批准发版），AI 智能体按职责固定划分为 4 个部门：

| 部门 | 岗位手册 | 核心职责 | 写权限边界 |
| :--- | :--- | :--- | :--- |
| **研发部 (Dev)** | [dev.md](roles/dev.md) | 插件/模组、AI 居民大脑、官网门户、客户端源码开发与单测 | 仅限自身 Git Worktree 分支与 PR |
| **游戏内测试部 (QA)** | [qa.md](roles/qa.md) | 隔离测试服（Staging）Mineflayer / `/mycli` / 居民对话 / 门户端到端验收与回归 | 仅限测试脚本分支与隔离测试服，**禁写正式服** |
| **游戏运营部 (LiveOps)** | [liveops.md](roles/liveops.md) | 只读巡检日志与 NPC 对话质量、梳理卡点与平衡性、草拟配置/剧情/公告 PR | **只读线上数据**；配置/文案改动仅通过 PR 提交 |
| **运维发版部 (Release-SRE)** | [release-sre.md](roles/release-sre.md) | 唯一拥有正式服、托管运行时、云端门户与冷备写权限的发版门禁 | 仅在 PR 合入 + QA 验收 + 制作人批准后执行部署 |

---

## 二、端到端交付闭环

```mermaid
flowchart LR
    A["运营部 LiveOps<br/>只读巡检 / 玩家反馈"] -->|"提 Issue 提案"| B["制作人<br/>确认优先级与排期"]
    B -->|"派发 Worktree"| C["研发部 Dev<br/>独立分支开发 + CI + 卫生检查"]
    C -->|"提交 PR + SHA256"| D["游戏内测试部 QA<br/>Staging 隔离服实机验收"]
    D -->|"失败打回 / 附复现日志"| C
    D -->|"验收绿灯回执"| E["制作人审批<br/>Diff Review / 移动端确认"]
    E -->|"批准发布"| F["运维发版部 Release-SRE<br/>冷备 -> 预告 -> 停启/蓝绿 -> 读回验收"]
    F -->|"上线回执同步"| A
```

---

## 三、全工作室四条铁律（不可突破）

1. **单一真源（Single Source of Truth）**
   所有代码、玩法配置（`dungeons.yml`、`rpg-story.yml`、`route-contracts.yml`、`task-market.yml`）、权威设定（`world-canon.json`、`dossiers.json`）和官网改动，必须走主仓库 Git 分支与 PR。严禁在运行服目录热改后不回流主干。
2. **公开源码边界零泄露**
   本仓库为公开源码仓库，禁止写入本机私有路径、内网管理地址、数据库快照、密钥或凭据。任何提交前必须通过：
   ```bash
   python tools/check_public_source.py
   ```
   宿主机的私有目录映射、端口与本地启动脚本统一放在宿主机本地运维目录（仓库之外）。
3. **正式服写权限唯一收口**
   研发、测试、运营三个部门**严禁**直接替换正式服 JAR、修改运行中世界存档、执行正式服写操作 RCON 或推送云端容器。所有线上变更只能由运维发版部按窗口门禁执行。
4. **回退只换代码，不覆盖玩家进度；验收分层如实记录**
   出现线上故障时优先回退对应插件/代码/镜像，保留最新世界存档、背包、认证与动作账本。报告结果时必须严格区分：**单测/CI 通过**、**隔离服 Mineflayer/HTTP 实测通过**、**正式服冷启读回通过**、**真人客户端/基岩/实耳语音验收**，不得混为一谈。

---

## 四、Orca Worktree 命名与模型分层建议

### 4.1 分支与 Worktree 命名规范
建议在 Orca 中统一按部门前缀建分支，方便在左侧列表与 PR 中一眼分辨来源：
* 研发部：`dev/<module>-<topic>`（例如 `dev/agentfriend-illager-camp`、`dev/portal-bond-ui`）
* 测试部：`qa/<scope>-<date>`（例如 `qa/story-act1-5-regression-20261219`）
* 运营部：`ops/<topic>-<date>`（例如 `ops/canon-and-contracts-20261219`）
* 发版部：`release/<date>-<tag>`（例如 `release/20261219-af0490`）

### 4.2 并发与模型分层策略
* **起步规模**：同时保持 **3~4 个活跃 Worktree**（1 研发 + 1 QA + 1 运营巡检，发版时按需拉起 1 运维），避免审查债堆积和宿主机内存吃紧。
* **高配模型（云端主力 CLI，如 Codex / Claude Code）**：用于插件/Mixin 开发、复杂并发故障定位、架构重构与发版审批。
* **低成本/本地模型（如 OpenCode 接本地 LiteLLM / 本地 GPU 模型）**：用于每日只读日志巡检、NPC 对话质检、YAML/JSON 静态体检与常规回归脚本维护。

---

## 五、配套模板与工具索引

* **岗位手册**：[研发部](roles/dev.md) · [游戏内测试部](roles/qa.md) · [游戏运营部](roles/liveops.md) · [运维发版部](roles/release-sre.md)
* **GitHub 交接模板**：
  * [运营巡检 / 内容提案单](../../.github/ISSUE_TEMPLATE/studio-liveops-proposal.yml)
  * [QA 实机缺陷单](../../.github/ISSUE_TEMPLATE/studio-qa-bug.yml)
  * [研发 → QA → 运维标准 PR 模板](../../.github/PULL_REQUEST_TEMPLATE.md)
* **工作室基础脚本**：
  * `tools/studio/liveops_audit.py`：只读巡检服务端日志与 NPC 对话数据库（对照 `world-canon.json` 规则自动标出疑似穿帮、错误率与高频异常）。
  * `tools/studio/qa_smoke_plan.py`：静态配置合法性检查（YAML/JSON、`route-contracts.yml` 长度约束、`world-canon.json` 关键真源）+ 可选测试服/门户 HTTP 健康探针。
