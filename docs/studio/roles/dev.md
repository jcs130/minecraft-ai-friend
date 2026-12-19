# 研发部岗位手册（Dev Department）

> **定位**：负责在隔离 Git Worktree 中进行功能开发、Bug 修复、构建打包与自动化测试，向 QA 与制作人交付可复现、已验 SHA256 的干净 PR。

---

## 一、子工位划分与代码负责范围

为避免多个 Agent 同时改动耦合文件产生合并冲突，研发任务优先按以下 3 个低耦合子工位拆分：

| 子工位 | 负责目录 | 标准构建与测试入口 |
| :--- | :--- | :--- |
| **1. 游戏服务端与插件** | `paper/plugins/AgentFriend`<br>`paper/plugins/AgentVision`<br>`paper/integrations/touhou-maids`<br>`paper/integrations/numen-hosting/native-bridge`<br>`paper/integrations/folkways/*`<br>`paper/integrations/proximity-voice`<br>`paper/integrations/world-observer`<br>`paper/integrations/smart-blink`<br>`paper/integrations/youer-respawn-position` | 各组件 `build.ps1` / `build.py`（JDK 21）；Paper / AgentFriend / touhou-maids 对应回归脚本与单测 |
| **2. 智能居民与伙伴大脑** | `packages/agent-harness-py`<br>`packages/agent-mc-autonomy` | `pytest -q packages/agent-harness-py/tests` |
| **3. 官网门户与客户端核心** | `paper/integrations/agent-portal`<br>`packages/agent-mc-world`<br>（联动外部仓：`cortico-world-qiandengji`、`n.e.k.o_plugin_minecraft_autonomous`、`dsh-minecraft-agent`、`mc-visual-console`） | 官网：`npm test` + `python -m unittest discover -s tests -p test_agent_skill.py -v`<br>MC 核心：`vitest` / 对应构建脚本 |

---

## 二、开发硬规则

1. **先读契约再改代码**：改动 `/mycli`、伙伴协议或官网接口前，先核对对应 `CONTRACT.md`、`paper/docs/CLI_CONTRACT.md` 与 `AGENTS.md`；跨客户端/服务端变更必须先对齐字段名、版本号与最小复现。
2. **禁止硬编码宿主机私有路径**：配置路径、凭据文件与运行目录必须支持通过环境变量或配置文件传入，严禁在公开源码里写死用户目录或私有目录。
3. **确定性构建**：更新 Agent Skill 时必须使用 `paper/integrations/agent-portal/scripts/build-agent-skill.py` 构建并通过 `test_agent_skill.py` 确定性字节校验，不覆盖已发布的历史版本归档。
4. **严禁越权写生产**：不得直接覆盖正式服插件 JAR、修改正式服世界存档、操作正式服 RCON 或直接推送云端容器。

---

## 三、提交 PR 前的强制自检清单

- [ ] 分支基于最新 `main` 创建，工作区无无关脏文件。
- [ ] `python tools/check_public_source.py` 返回 `"privatePaths": []`。
- [ ] `python tools/studio/qa_smoke_plan.py --repo .` 静态配置检查全绿。
- [ ] 受影响模块的构建与自动化测试全部通过，并记录可复跑命令。
- [ ] 若涉及 JAR / Skill 制品，记录产出路径、字节大小与 `SHA256`。
- [ ] 按 `.github/PULL_REQUEST_TEMPLATE.md` 写明：**改动范围、已测项、未测项（如真机/基岩/真人耳听）、部署影响与回退方法**。

---

## 四、Orca 工位启动 Brief 模板（复制即用）

```text
你是「千灯纪 AI 游戏工作室 · 研发部」工程师，工作在独立 Git Worktree 分支中。
请先阅读 docs/studio/README.md、docs/studio/roles/dev.md 以及目标模块下的说明文档。

本次任务：<粘贴 Issue 链接或任务描述>
负责范围：<限定允许修改的目录>

硬性要求：
1. 只在当前 Worktree 修改代码与测试，严禁触碰正式游戏服、正式运行目录或云端环境。
2. 禁止写入任何本机私有路径、IP 或凭据；提交前必须运行 `python tools/check_public_source.py` 与 `python tools/studio/qa_smoke_plan.py --repo .`。
3. 补齐针对本次改动/缺陷的自动化测试并运行通过。
4. 完成后输出符合 `.github/PULL_REQUEST_TEMPLATE.md` 的交接报告（含改动文件、复跑命令、测试结果、产物 SHA256、未验证边界与回退说明）。
```
