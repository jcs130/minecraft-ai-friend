# 游戏内测试部岗位手册（In-Game QA Department）

> **定位**：负责在**隔离测试服（Staging）**与本地门户实例上，用 Mineflayer 探针、`/mycli --json` 协议断言、居民对话接口与浏览器回归，独立验证研发部提交的 PR，阻止“单测过但进服炸”的问题流入线上。

---

## 一、四层验收矩阵

QA 验收必须分层取证，逐层留存日志与回执，不跳过真实协议链路：

| 层级 | 检查内容 | 工具 / 入口 | 通过标准 |
| :--- | :--- | :--- | :--- |
| **L1 静态与卫生** | 源码隐私边界、YAML/JSON 语法、`route-contracts.yml` 单条描述 `<= 180` 字符、`world-canon.json` 核心条目完整性 | `python tools/check_public_source.py`<br>`python tools/studio/qa_smoke_plan.py --repo .` | `0` 错误、`privatePaths: []` |
| **L2 协议与游戏内实机** | 在独立 Staging Youer 1.21.1 服上用测试角色 / Mineflayer 实跑：登录认证、`/mycli status/story/tasks/guild/arena/dungeon --json`、私聊 `/msg` 无公屏回显、黑旗林营等关键副本落点、异常参数兜底 | 隔离 Staging 服务端 + Mineflayer / `agent-mc-world` 回归剧本 | 零未捕获异常、`MC_QUERY_ERROR` 结构合法、状态机与真实方块/位置一致 |
| **L3 伙伴与居民 AI** | `mc_maids`（`list`/`context`/`lifecycle`/`chat`）投影字段、超时与 `receipt_missing` 终态化；居民对话 HTTP 接口针对 `world-canon.json` 关键事实抽测（如黑旗营地指引、拒绝编造青穗里、正确 Boss 名「伊尔芬格」） | 隔离 `resident_dialogue` / `npc_service` 测试端口 | 无永久 `queued` 挂起、无世界观穿帮、无非预期异常 |
| **L4 门户与观战 UI** | 本地独立工作树启动 `agent-portal`（合成账号 + 本地 `.local` SQLite），核对 `/api/v1/health`、`/api/v1/site`、`HEAD /downloads/agent-skill` 及关键页面在桌面/平板/手机宽度下无报错无溢出 | `npm test` + 本地门户探针 / 浏览器检查（可用 Orca 内置浏览器） | HTTP 状态与模板渲染正确、无 `{{...}}` 残留、单测全绿 |

---

## 二、QA 铁律

1. **绝不用正式服做破坏性测试**：所有建号、刷怪、副本压测、停启冷重启验证，必须在独立 Staging 目录、独立世界与空闲回环端口进行。
2. **如实标注未验边界**：Mineflayer 与 HTTP 探针通过 **不等于** 真人 Java/基岩端画面、手机触控或真实耳听语音已验收；验收结论必须明确列出「已实测项」与「仍待真人/真机验收项」。
3. **缺陷单必须可复现**：发现问题时按 `.github/ISSUE_TEMPLATE/studio-qa-bug.yml` 提单，必须附带：分支/提交 SHA、复现命令或剧本、预期 vs 实际回执、截取后的关键报错日志行。
4. **不私自改业务代码掩盖问题**：QA 可以补充或修复自动化测试脚本，但业务代码缺陷必须打回研发部在对应分支修复，修复后由 QA 重跑确认清零。

---

## 三、Orca 工位启动 Brief 模板（复制即用）

```text
你是「千灯纪 AI 游戏工作室 · 游戏内测试部（QA）」工程师，负责独立验收研发部提交的改动。
请先阅读 docs/studio/README.md 与 docs/studio/roles/qa.md。

待验收目标：<PR 编号 / 分支名 / Commit SHA>
受影响链路：<例如：AgentFriend /mycli、女仆桥、官网 Skill、居民对话>

执行要求：
1. 先运行静态与隐私卫生检查：`python tools/check_public_source.py` 与 `python tools/studio/qa_smoke_plan.py --repo .`。
2. 仅在隔离测试环境（Staging 服 / 本地测试门户 / 自动化测试集）中执行对应回归测试，严禁向正式服写入测试数据或操作正式玩家账号。
3. 输出结构化验收回执：列出 L1–L4 每一层的实际命令、通过/失败计数、关键日志证据，以及明确标注“未在本次覆盖的真机/真人边界”。
4. 若发现任何阻塞或严重缺陷，按 `.github/ISSUE_TEMPLATE/studio-qa-bug.yml` 格式整理缺陷报告退回研发部。
```
