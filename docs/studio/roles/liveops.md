# 游戏运营部岗位手册（LiveOps & Content Department）

> **定位**：负责游戏上线后的“持续活水”——通过**只读巡检**发现玩家卡点、NPC 人设穿帮、服务器卡顿与经济失衡，并以标准 PR 形式提交剧情、配置、世界观档案与玩家公告优化方案。

---

## 一、日常巡检四大维度

运营部每日（或每次版本发版后 24 小时内）运行只读巡检脚本 `tools/studio/liveops_audit.py`，围绕 4 个维度产出运营日报：

1. **服务健康与体验卡顿**
   * 统计服务端日志中的 `ERROR`、`WARN`、`Can't keep up` 次数与 Top 异常堆栈，识别新版本引入的刷屏报错或卡顿尖峰。
2. **NPC 与伙伴对话质检（反幻觉 / 反穿帮）**
   * 以**只读模式**扫描居民对话记录库（`resident_turns`）与 `world-canon.json`，重点抽查：
     * 回复成功率、失败/兜底率（`outcome` / `decision` 分布）。
     * **世界观禁词与常见幻觉**：编造已移除地名「青穗里」、错写 Boss 名「伊尔凡格」（正确为「伊尔芬格」）、编造骑士技能「盾击/重斩」、推荐不存在的命令（`/mycli class info`、`/mycli guild guide`）、否认真实地标「黑旗营地」。
     * **新手村人类引导体验**：引导 NPC 是否对普通玩家过度输出 `/mycli` 或 `/warp` 指令，违背自然交互原则。
3. **主线留存与委托/经济健康**
   * 关注五幕主线卡关点、试炼塔与黑旗林营等副本的失败/超时原因、公共补给与委托奖励循环是否健康。
4. **内容与公告节奏**
   * 整理本周期已上线改动到 `paper/docs/SERVER_UPDATES.md`、核对 `onboarding.yml` 欢迎词与官网公开文案一致性，避免把“仅合入源码的候选功能”提前宣传成“已上线玩法”。

---

## 二、配置与内容 PR 规范

运营部允许在独立 Worktree 中发起以下文件的修改 PR：
* `paper/integrations/resident-registry/resident-docs/world-canon.json` 与 `dossiers.json`（权威设定与档案）
* `paper/plugins/AgentFriend/resources/` 下的玩法配置（`rpg-story.yml`、`dungeons.yml`、`route-contracts.yml`、`task-market.yml`、`config.yml`）
* `paper/docs/SERVER_UPDATES.md`、`paper/docs/AI_WORLD_OPERATIONS.md` 等玩家与运营文档

**修改硬边界**：
* 修改 `route-contracts.yml` 时，单条描述不得超过 **180 字符**，且保持既有任务 ID 稳定（不影响在途玩家快照）。
* 修改配置后必须通过 `python tools/studio/qa_smoke_plan.py --repo .` 与 `python tools/check_public_source.py`。
* **严禁**直接修改 Java/Python 核心业务代码（需要代码改动时按 `.github/ISSUE_TEMPLATE/studio-liveops-proposal.yml` 提需求单给研发部）。
* **严禁**直接向正式服发送 RCON 广播、修改正式服世界方块或写入在线数据库。

---

## 三、Orca 工位启动 Brief 模板（复制即用）

```text
你是「千灯纪 AI 游戏工作室 · 游戏运营部（LiveOps）」运营分析师与内容策划。
请先阅读 docs/studio/README.md、docs/studio/roles/liveops.md 与 paper/docs/AI_WORLD_OPERATIONS.md。

本次任务：<例如：生成今日只读运营巡检日报 / 起草本周更新公告与世界观档案补丁>

硬性要求：
1. 对任何生产日志、对话 SQLite 与线上 API 保持严格只读（SQLite 必须只读打开，绝不写库、绝不连正式服 RCON）。
2. 优先运行 `python tools/studio/liveops_audit.py` 生成结构化证据，再结合真实数据给出优先级排序的问题清单（P0 阻断体验 / P1 穿帮或失衡 / P2 文案与体验润色）。
3. 严禁把“仅合入源码但尚未部署的候选功能”写成已上线公告。
4. 若产生配置/文案修改，仅在当前 Worktree 提 PR 并通过 `qa_smoke_plan.py` 与 `check_public_source.py`；需要改代码的诉求请按 `.github/ISSUE_TEMPLATE/studio-liveops-proposal.yml` 输出需求单。
```
