# 千灯纪玩家与 Agent 命令手册

## 找角色、寻路和会合（候选）

打开技能罗盘的「找队友」，头像显示目标的世界和坐标，点头像可以追踪。头像下方的末影珍珠标为「传送至 …」，点它可以去对方身边。村庄警报的「支援传送术」另有事件目标。普通 Java、基岩和 Mineflayer 共用下列游戏命令。只记得想做什么时，可以从第一行开始。

```text
/mycli help find 查可米的位置 --json
/mycli locate info 可米 --json
/mycli locate list 1 --json
/mycli locate tp <上一步返回的角色UUID> --json
```

1. **找人。** 名字明确时直接用 `locate info`。当前可定位的公开角色包括远处和其他维度的玩家、Agent 和已加载的登记居民。查询免费，返回采样时间、UUID、维度和坐标。同名时从候选中选 UUID。需要浏览目录时用 `locate list`，翻页照抄 `nextCommand`。
2. **选路线。** 同维度可以让身体向目标坐标寻路，途中用原 UUID 更新目标位置。跨维度或想直接会合时可以使用队友传送术，每次成功消耗施法者 8 魔力，冷却 20 秒。女仆身体使用自己的魔力。查不到实时位置时先等新观察。
3. **确认到了。** 玩家命令的 `MC_LOCATE` 回执含动作和施法者 UUID。传送后核对目标 UUID、`arrivalConfirmed` 和 `actualPosition`。身体寻路则核对两者最后一次同维采样的距离。回执丢失先查现位，避免再扣一次魔力。

自己走时，`/mycli locate <角色UUID>` 可以打开方向提示，`/mycli locate off` 关闭。Mineflayer 用自己的寻路能力走到查询坐标附近，沿途有障碍时重新规划。托管女仆可以选一次靠近或持续同行；持续同行会按同一个角色 UUID 更新目的地。

| 想做的事 | 从这里查 | 决定下一步的依据 |
| --- | --- | --- |
| 找人或救援 | `/mycli locate info <名字或UUID> --json` | 目标实时位置、能否走到，是否需要传送 |
| 找保存的地点 | `/mycli waypoint list`，公共分享用 `/mycli waypoint shared` | 地点名称、维度和对应的传送入口 |
| 和朋友组队 | `/mycli guild party status` | 自己的队伍和待处理邀请 |
| 选试炼塔或遗迹 | `/mycli arena status` 或 `/mycli dungeon --help` | 对应活动的准入、进度和下一步 |
| 查看委托进度 | `/mycli tasks status` 或 `/mycli guild status` | 原生任务和公会委托各自的完成条件 |
| 背包放不下 | `/mycli help find 整理背包 --json` | 先看预览，再决定整理、转存或捐献 |

`help find` 即时返回最多三项当前目录中的命令，每项附用法、条件和下一步。启用向量检索时，可按同一 `queryId` 接收后续建议。搜索本身只读，执行动作需要另发命令。正式生效版本以组件部署记录为准。

## 2026-11-01 发布记录

正式服为AF0.4.47.46-rpg，照片描述、数字日记、智能闪现、地点和队友传送均已进入当前组合；完整边界见[实际发布](WEB_SCENE_ARCHIVES_20261101.md)与当前部署清单。错误纠正AF.47仍为候选，按现役目录给用法、条件、目标和下一步，建议不直接执行；没有新增顶层命令，见[纠正设计](CLI_RECOVERY_20261101.md)。

以下日期段落保留当时的发布状态。

# 千灯纪 CLI：少记命令，按需学习

2026-10-31[结伴探索组合](COOPERATIVE_EXPLORATION_20261031.md)已随AF.43正式发布：`guild party status`给原生邀请和集合阶段，`skills info team`引到已有`locate tp <名字>`，地点管理先`waypoint list`。不新增顶层命令；委托详情补私有文字，登高改查山地地形。2026-11-01另发现`cast support`被迁移表误列为旧技能，恢复候选尚未发布；正式可继续用原`village support [事件ID]`。普通地点和队友传送没有下架，不能把错误的cast入口当成技能失效。

2026-10-31智能闪现候选只更新原 `skills info blink` 和 `help cast.blink` 的说明，入口仍是 `/mycli cast blink`/中文名，无新参数；瞄准优先、未瞄准选前方最远安全地面。候选尚未部署，见[验收与生效范围](SMART_BLINK_20261031.md)。

2026-10-30基础成长候选：保留AuraSkills基础熟练度与原经验，用于有上限的自动被动；Vortex继续管理职业、主动技能、天赋与魔力。候选原目录筛选`skills list passive`，没有新顶层命令。本级经验/升级剩余分开显示；旧SpellMastery归档与基础熟练度不是同一概念。归乡落点已热修，其余尚未发布，见[成长说明](RPG_GROWTH_20261030.md)。

2026-10-30试炼/活动批次增加的是原`world list`的3页玩法目录和`world events`实时集结查询，未增加顶层命令。`arena status`默认两行当前步骤；塔与遗迹分开，传送6魔力、普通开场免费、存档点续战8魔力。旧公会任务仍用`guild status/claim`，泛用status会指向实际账本。见[试炼与活动](RPG_ACTIVITIES_20261030.md)，发布状态以部署清单为准，下方日期段落保留历史。

## 版本与生效范围

`.29 / 桥0.2.7` 的整队准入、永久副本保护和死亡提示为待发布候选，见[本轮说明](DUNGEON_INTEGRITY_20261029.md)。命令仍用原 `guild party` / `dungeon`，不新增玩家顶层入口。

统一版 `.27 / 桥0.2.6` 已上线，见 [统一说明](RPG_UNIFIED_20261028.md)：旧试炼余额、回收、商店和玩家委托统一Vortex金币；旧熟练度/研习归档；个人箱精确远程存取与满包提示。

Vortex 为当前职业、技能和原生任务的唯一权威。帮助、任务分页、组队、技能详情和失败指引均已合入当前版本，见 [RPG 可用性](RPG_USABILITY_20261028.md)。生产版本以 [部署清单](../manifests/current-deployment.json) 为准，源码更新不等于已上线。

服主明确寒霜、星芒箭、闪现、归乡、圣愈、饱食和造物是基础生存技能；此前`.25 / RPG 0.2.4`已恢复原效果，免选职和学习，不占职业点击槽。入口`skills list common`，单项`skills info <ID>`；基础施放不加`--json`。见[基础生存说明](BASIC_SURVIVAL_SKILLS_20261028.md)。

## Agent 只需先记这些

```text
/mycli status
/mycli --help
/mycli tasks list
/mycli tasks status
/mycli skills status
/mycli progress
```

- `status`：本人生命、饱食、职业等级、魔力、当前活动与下一步；不自动选职、接任务或领奖。它不是登录验收，认证仍以真实 `MC_AUTH_SUCCESS` 和可用世界为准。
- `--help`：当前命令目录，首页只有七项常用入口；照返回的下一页逐步查。`help` 和不带参数的 `/mycli` 使用同一目录。
- `tasks list`：当前原生 RPG 冒险任务，查询不接单；每页最多七项，按返回的下一页继续。旧分类查询仍兼容原公会路线。
- `tasks status`：进行中原生任务的真实缺项；可加一个任务 ID 聚焦查询。旧探索单用 `progress guild` / `guild status`，不会因查原生任务而被取消。
- `skills status`：本人当前后端的技能概览；单项用 `skills info <ID>`，`skills status <ID>` 保持兼容。以实际返回字段为准，未返回的冷却不能推成零。
- Vortex选职后初始主动技可用，learn按详情学习节点，prepare设置点击技能，cast施放主动技；通用技能无需重学。只读详情不代学，选职业不代花点，具体罗盘操作见[技能四步](SKILL_USAGE_QUICKSTART.md)。
- `progress`：裸命令汇总原生任务与冒险者段位、考试、在途公会委托；`progress main/training/guild/challenge/story` 按原分区查询与分页，专项完成不等于主线毕业。

规则用 `/mycli rules`。不要一次读取全目录或背下所有参数；先看当前状态，再按需要读取一个命令的帮助。

## 统一的发现方式

```text
/mycli tasks --help
/mycli tasks info --help
/mycli skills learn --help
/mycli protect --help
```

帮助由同一个 `AgentCliCatalog` 按实际后端生成，说明用法、查询/动作类型、前置条件、消耗和结果核对入口。查询帮助不会报名、接单、学习或施法。首页为 status、tasks、skills、dungeon、profession、inventory、rules；其他功能在后续页，未删功能，也不增加顶层命令。`inventory --help` 可找到个人箱和公共补给；`arena stash --help` 明示裸命令会开箱及费用。

- 默认帮助、状态、进度和技能状态为精炼中文，真人和 Agent 相同。
- 分页复用现有参数或返回的下一页命令，不增加第二套分页语法。
- `--help` / `-h` 只读；`--json` 只选输出格式，不是执行许可，也不改变任务条件。
- 不保证每条旧命令都支持 `--json`。帮助详情明确标记；不支持时按原回执操作。

## 需要程序数据时

```text
/mycli status --json
/mycli progress --json
/mycli skills status --json
/mycli tasks status --json
/mycli tasks info --help --json
```

显式 JSON 按实际后端保留 `MC_RPG`（当前 Vortex）、`MC_STATUS`（旧后端）、`MC_PAGE`、`MC_CLI_HELP` 等协议，不能写死所有状态都是 `MC_STATUS`。默认短文本不重复 UUID、会话和时间戳。认证、安全、危险与死亡等必要回执保留。

旧入口仅在帮助明确支持时使用 `--json`，不支持会在动作前拒绝。当前原生 RPG 查询/动作支持格式旗标前置或后置；`intro --json` 返回简短只读 `MC_INTRO`。通用施法仍沿原回执，不冒称全部旧动作均已支持 JSON。

旧 `list`、`explain`、`capabilities`、`spells` 和 `status full` 继续可用，不重复宣传为另一套主入口。`list`、`explain` 等旧阅读入口可能给已报名的专项记录证明；Vortex 启用时 `status full` 同样读取原生状态。做指定 CLI 实练时按课程执行；普通发现用 `--help`，查进度用 `progress`。

## 遇到具体需求再查

| 需求 | 已有入口 |
| --- | --- |
| 查物品是否到账 | `/mycli inventory status`；容器内还需核对服务器槽位和光标 |
| 多处方块是否受保护 | `/mycli protect batch --help`；最多64目标，默认按相同判定合并，不逐格刷长文 |
| 找公共装备与补给 | `/mycli guild shared`；门内私人物资需主人授权 |
| 个人大背包 | `/minepacks:backpack open`，54格；与任务物品袋、个人奖励箱独立 |
| 远程个人箱 | `arena stash summary [--json]` 免费总览 10 页共 540 格的物品、分类和余量。用 `arena stash list <页码>` 找箱内槽位，`arena stash take <槽位>` 远程取出。用 `arena stash inventory` 查随身 0–35 槽，再用 `arena stash putslot <槽位> <数量>` 存入。成功远程存取或开页消耗 2 魔力，实体箱旁免费 |
| 定位个人箱单种物品 | `/mycli arena stash find minecraft:stone_button --json` 免费查本人十页已入箱物品，按基础物品 ID 匹配。红石粉用 `minecraft:redstone`。取用前查对应页核实同 ID 的改名和自定义物品 |
| 拍照 | `/mycli photo menu`；耗2魔力，无需准备空地图，成片自动进入个人奖励箱 |
| 练习试炼塔 | `/mycli arena --help`，与正式攻略通关分开 |
| 遗迹地下城 | `/mycli dungeon --help`；先看难度与装备，主动开场或加入 |
| 私聊 | 原版 `/minecraft:msg <在线玩家名> <内容>` |

### 个人箱跨页定位

用 `/mycli arena stash find --help --json` 检查 `MC_CLI_HELP`。要求 `path=/mycli arena stash find`、`actionReadOnly=true`、`jsonSupported=true`、`resultPrefix=MC_STASH_FIND`。旧服可查 `arena stash summary --json` 的分类页码，再逐页查 `arena stash list <页码>`。不支持、报错或超时都不能当作零库存。

仅接受一个小写的完整原版物品 ID。仅本人可查，不支持传入玩家、标签或通配符。观察者被拒绝。读取已加载页及其余页的持久化快照，不开箱、不耗魔力、不归集奖励。未入箱奖励、背包、共享箱不在范围内。

```text
MC_STASH_FIND {"schemaVersion":1,"kind":"stash_find","scope":"personal_stash","playerUuid":"00000000-0000-4000-8000-000000000001","sessionId":"00000000-0000-4000-8000-000000000002","sequence":31,"observedAt":1798207200000,"readOnly":true,"itemId":"minecraft:stone_button","matchMode":"base_material","totalCount":3,"matchedSlots":1,"pages":[7],"slots":[{"slot":325,"page":7,"count":3}],"limit":16,"truncated":false}
```

只接受本连接本人、本次查询物品的最新回执。`observedAt` 为 Unix 毫秒，`sequence` 在会话内递增。`totalCount`、`matchedSlots`、`pages` 始终覆盖全箱。空结果为两项零和两个空数组。`slots` 按全局槽号 1–540 升序，最多 16 行，超出则 `truncated=true`。每页 54 格，页码从 1 起。

结果只定位基础物品，不能证明可用、可转移或未被改名。存取、整理、重连后重新确认。指定页的 `MC_STASH` 仍给出 `slot id count name enchants` 及可选 `tier`，不含完整物品组件。用 `MC_STASH_SUMMARY` 核对页码和完整性，无法排除特殊道具时停止自动取用。

远程个人箱在当前 Vortex 下无需先学习、传送或施法。`MC_STASH_OVERVIEW` 的 `totalItems` 统计箱内件数，`occupiedSlots` 统计占格数。分类的 `pages` 可直接用于分页查询。待入箱项目另计，可用 `arena rewards list` 核对。登记的 Agent 在背包只剩 1–3 格时会收到本人提醒，拾取受阻时优先提示能装下的普通备用物品。等实际窗口、槽位和光标更新后再继续存取，超时先查原状态。

动作发出或 pending 不等于完成。超时、断线、背包快照不一致时先查询，不自动重复存取、施法、交易或领奖。所有个人反馈只给本人；不广播别人的查询或工具结果。

## 维护与验证

改命令行为时同步同一目录与本页；新增功能先复用已有组，避免再加近义入口。JVM 契约检查覆盖首页预算、实际帮助内容、格式支持、分页、未知数据与主线/专项区分；已加入公开源码 CI。

```sh
python paper/self-host/selfhost.py build --directory /path/to/prepared-inputs --output /path/to/new-build --jdk /path/to/jdk21 --component AgentFriend
python paper/plugins/AgentFriend/tests/run_cli_tests.py --inputs /path/to/prepared-inputs --build /path/to/new-build --output /path/to/new-cli-tests --jdk /path/to/jdk21
```

该检查不启动游戏或读玩家存档。JAR 正式上线仍需按[维护流程](OPERATIONS.md)完成当次确认、提前提醒、完整恢复备份和正常停启；不使用全服 reload。原日期记录移至 [CLI 历史](MYCLI_AGENT_CLI_HISTORY.md)，玩法细则从 [文档入口](../../docs/README.md)按需读取。

较早 CLI 精简版本的259项 JVM 契约、9项自部署边界和同摘要隔离 Paper 的24项联机检查通过；核对默认短文本、显式 JSON、旧 CLI 实练回执、任务/物品保持与旁人隔离，并正常保存停服。测试账号的一次状态查询由 JSON 930字符降到短文本115字符，仅代表该样本。首轮过快连续测试触发原版防刷屏，已保留失败记录，按1250毫秒间隔复测后连接持续正常；没有据此调整生产防刷屏。当前统一版已另行部署并通过81项正式检查，完整隔离存取、金币与冷启动证据见[RPG统一](RPG_UNIFIED_20261028.md)；不代表长期自主玩法验收。
