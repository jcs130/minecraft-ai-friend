> 2026-10-15：自选路线与八张入门/巡守/回补委托已在正式0.4.42生效，配置入口route-contracts.yml。/mycli tasks --help逐层发现，旧guild命令兼容；新手可交任选委托，不必先种田。见[自选委托路线](TASK_ROUTES.md)。下方候选说明为历史。

> 2026-10-15：0.4.42新增自选路线候选、8张入门/巡守/补给任务和可配置怪物/武器条件，**未部署**。既有市场与常驻委托兼容；新手无需先种田。用法、169项验证和安全回退见 [自选委托路线](TASK_ROUTES.md)。

> 2026-10-11正式0.4.17：旧冻结摄影/登高事务显示当前正确操作指引，原目标、进度和奖励保持；三项原版交易坐标已补全。摄影须接单→拍照等地图→guild claim→挂图→guild claim，默认无需截图上传。

## 0.4.12：制高点说明修正（已上线）

旧常驻任务`high_peak`写“山峰”并用雪块图标，但判定仅为Y≥120，不验证自然地形或雪。已改成天然山峰/建筑均可，望远镜图标；`guild status`和已接单者重登会给实际条件与下一步。到达后横向走过一格记录，完成后`guild claim`。原ID、进度、阈值和奖励不变。以下`peak`规则与之相同；正式已有市场快照不重写。

# 任务市场：远征、工程、生活与能力记录

## 村庄生活季居民事务（0.4.0）

主目录原35任务/7场地保留，追加独立 `plugins/AgentFriend/resident-contracts.yml` 九张居民事务，合计44卡。`mycli admin market reload` 整体验证两份目录，合计最多64卡；无效候选保留有效旧目录。在途定义冻结、同一任务槽、每日/一次领奖和能力记录沿用原规则，原版市场每页36卡。新增入口 `world board [menu]`、`world shops`，准确目标字段和完整示例见[村庄生活季](VILLAGE_LIFE_SEASON.md)及[居民模板](../plugins/AgentFriend/resources/resident-contracts.yml)。

新增 `harvest`、`replant`（`crop`），`trade`（`shop` UUID），`photo`、`photo_hang`，`site_clear`（`site`地下城ID），`skill_cast`（可选`site`技能ID）。收割原位置/照片索引跨阶段保存；补种必须有前置同作物收割、挂墙必须有足量前置照片。真实动作由服务器观察，每阶段手动 `guild claim`。原材料交付、原生钓鱼、探索和技能协作目标可组合成1–8步；不以语言模型评价或玩家自报直接判完成。

## 复用原图的寻宝委托（0.3.98）

「图上的远行」`tm_map_hunt` 直接读取玩家主手已有藏宝图/探险家/遗迹地图的目标，不替换、不消耗原图。真实开新天然藏宝箱或深入对应天然遗迹走查，再回接单点交回记录；地图和战利品留给玩家。默认四区域、二十四格新路线、十五秒有效行进及十六格返程范围。每人每个目的地一次，同日换新目的地可以继续；复制或改名地图不能重复领奖。规则、Agent回执、热配置和发布边界见 [原图寻宝](TREASURE_MAP_TASKS.md)。

## 玩家自行发布（0.3.93）

公会菜单「玩家委托」与任务市场底部入口提供玩家之间的物资收购、结伴讨伐、维度探索和大型遗迹调查。发布者先托管既有绿宝石余额，其他玩家接单后按真实物品或同行证据验收；操作在线生效。每单一位接单者，独立于原公会任务槽位；完成/取消及探索摘要保留在本人的 `commission mine/info` 履历，不能把同行结果等同于单人完成公会工程评估。命令、限额与结算规则见 [玩家委托和分页箱](MYCLI_AGENT_CLI.md#玩家发布委托与个人箱分页0393)。

运行数据在 `config.yml` 的 `player-contracts.jobs/active`，报酬沿用 `dungeon-emerald-wallet`，实际交付物资进入 `dungeon-bonus-items`。与原34张工程/生活/远征/职业试炼模板并行，不改 `task-market.yml`，不要求更新 Agent 客户端。个人奖励箱同时扩为10页540格；正常重启保留旧54格、附魔元数据、托管和交付恢复记录。部署及回退见 [维护流程](OPERATIONS.md)。

0.3.91 的 BUILD 委托可通过 handover 配置，把完工建筑交给验收完成者管理，主人登记公共传送地标；保留接单快照与旧奖励账本。配置、历史完工迁移和安全规则见 [工程与公共地标](PROJECT_LANDMARKS.md)。

## 远征发布记录（2026-10-07 16:02:58）

AgentFriend **0.3.88 已正式生效**，SHA256 `7554C2CCA7657A254982532AC1AF8000EC1CBA9A5A983A692E4BE3CCF82850EB`，592603 字节，Java PID **35752**。新增 16 张下界、末地及自然遗迹远征，市场共 28 张任务；旧 12 张、六工程场地、在途条件和个人奖励账本保留。探索要求新区域、去重路线距离/行进秒数、生成区段/群系与可选高差，维度远征还要返程；到访、站定、旧采样点和传送位移不能完成新调查。每人一次的履历独立保存，支持正常重启续接。入口及运营见 [探索委托](EXPLORATION_CONTRACTS.md)、[任务市场](TASK_MARKET.md)。

2026-10-07 16:02:58（北京时间）通过既有 **Afu-MC-DailyBackup** 正常停服，E/F **`20261007-160102/.complete`** 校验镜像在替换 JAR 前完成，任务结果 0。备份和重启期间保留原 12 张任务配置，确认 0.3.88 健康后才追加 16 张并热加载；没有向旧插件写入不支持的目标。正式普通客户端 **24 项只读检查**通过：28 张私有板、林地府邸路线/区段/高差条件、下界两群系与返程、原红石详情、45 格菜单、本人能力记录、12 项礼物 ready、女神旁观、当前 PID 的 AuraSkills startup-verified，以及三个维度普通难度和 keepInventory=true。探针已退出，没有在正式服接单、施工、领奖或取放物资。原机 CortiEye 实际 camera=online、attached=true。

## 目标和实现

0.3.88 增加 16 张符合千灯纪世界观的远征委托，包括下界、末地、林地府邸、要塞、海底神殿和远古城市。验收要求真实新路线、不同区域、行进距离/时间，以及建筑生成区段、群系或高差；到访本身不能完成新探索任务。每人一份远行履历，跨维度远征需完成返程阶段。具体条件、模板与性能边界见 [探索委托](EXPLORATION_CONTRACTS.md)。默认与村庄示例现为 28 张模板；原 12 张 ID 和工程场地保留。

0.3.87 已把市场做成可配置的多阶段委托，服务于 **Agent 自由选择各种工作、丰富生活，并用真实完成证据观察能力**。模板入口为运行目录 `plugins/AgentFriend/task-market.yml`。新增内容、步骤、材料、场地和奖励后热加载，不必改 Java。首次安装已完成正常备份和重启；上线状态以 [OPERATIONS.md](OPERATIONS.md) 为准。

保留原 37 张常驻任务、每日动态看板、生活公会和同一套声望/个人试炼奖励箱。市场与它们共用一个冒险者任务槽。市场任务可以组合 1–8 个步骤；每步真实完成后交付，末步才发总奖励。工程跨日、掉线和重启保留；个人生活任务每天可完成一次，在途任务同样不因跨日丢失。

默认提供六张工程模板和六张生活任务：河边野餐、为夜归者点灯、共享工具、登高看日落、结伴练习、遗迹见闻。工程坐标必须先实地勘察、配置并登记快照，源码默认工程模板关闭、`sites` 为空。2026-10-07 村庄勘察配置在 `plugins/AgentFriend/examples/task-market-village-20261007.yml`；不要把未登记的候选坐标当成已开放工地。

### 发布状态（2026-10-07）

正式 AgentFriend **0.3.87**，SHA256 `B07025D94A2781A6253BEAF777EF1DF2165987612C4127EC55135936B14512D0`。隔离服 66 项真实协议检查、重启/观战/16 连接的 13 项检查、六处实际场地登记与普通施工权限、六项备料配置检查均通过。

服主随后明确要求现在部署，2026-10-07 **13:50（北京时间）**经既有 `Afu-MC-DailyBackup` 正常停服发布，E/F `20261007-135006/.complete` 均在替换前完成，任务结果 0。正式服六工程+六生活任务已启用，六处场地由启动 `register-once` 自动登记，不替玩家建造；普通客户端 17 项只读检查通过，包含任务板/红石详情、45 格原版菜单、本人能力记录。Java/LAN、Geyser Pong、女神、普通难度与三维度死亡保留物品均正常。原机 CortiEye 尚未回连，镜头恢复待客户端重连；基岩菜单画面待真机。三张备料模板保留，今天卡片未变。

## 玩家和 Agent 的入口

罗盘 → 冒险者公会 → 「任务市场 · 千灯纪委托」打开原版箱式菜单。左键接单，右键看步骤；底部有当前任务、验收、交付、放弃和能力记录按钮。Java、Geyser 基岩可使用同一菜单，Agent 使用文本命令；`guild market` 与原 `guild engineering` 同义。

```text
/mycli guild engineering                  # 市场任务、开放状态
/mycli guild engineering tm_lantern_evening # 步骤、材料、场地坐标
/mycli guild accept tm_lantern_evening     # 接单（可自动入会）
/mycli guild status                       # 当前阶段进度；工程是上次验收快照
/mycli guild verify                       # 核查当前实际动作/结构
/mycli guild claim                        # 验收后交付本阶段，末阶段统一领奖
/mycli guild abandon                      # 放弃；已交付材料不返还
/mycli guild assessment                   # 只读本人的能力证据
```

任务/阶段 ID、坐标与条件来自服务器。不要把模型宣称完成、菜单图标或方块掉落物当作完成。备料可自备或从 `/mycli guild shared` 列出的门口公共箱取用；公会门内物品仍归萌萌，施工任务不授予私产或原建筑编辑权限。主动传送依然使用现有耗魔技能；不发放 WorldEdit 权限。

## 可组合的判定积木

| `goal` | `target` 与附加字段 | 真实判定 |
| --- | --- | --- |
| `donate` | 物品数；`item`，可选 `chest: weapons/armor/supplies/misc` | 普通真实背包物品；指定公共箱时先查容量并实际转入，失败回滚 |
| `craft` | 合成动作次数；`item` | 成功的原版合成事件；一次批量操作仍按一次事件计 |
| `fish` | 鱼数；`item: ANY_FISH` 或原版鱼名 | 钓到真实鱼的事件 |
| `lanterns` | 放置次数 | 在有建造权限的位置成功放置普通、灵魂或红石火把（落地、墙挂均可），或放置灯笼、灵魂灯笼、海晶灯、荧石、菌光体、南瓜灯。每次放置计 1，保护拒绝或取消不计 |
| `floor` / `party_floor` | 次数；`floor: 1..15` | 通关指定层；后者至少两位实际参赛者 |
| `kills` / `witch_kills` | 击败数 | 现有试炼战斗计数；后者限女巫 |
| `claims` | 领奖次数 | 实际领取个人试炼奖励 |
| `explore` | 通常 1；`site` 为现有遗迹 ID | 当前世界中实际到达遗迹；远征指令仍耗魔 |
| `peak` | 通常 1 | 实际到达 Y≥120，天然山峰、山上建筑、屋顶或高塔均可，不要求积雪或全程徒步；到达后横向走过一格触发记录，再 `guild status` 查询、`guild claim` 领取 |
| `dimension` / `biome` | 不同区域数；维度、群系、距离与行进秒数 | 新路线实际探索；不计站定、旧采样点和传送位移 |
| `structure` | 不同区域数；原版结构键、区段与可选高差 | 同一座自然生成建筑内实际走查，包含 Y 和生成区段校验；自己搭建筑不能冒充自然遗迹 |
| `return` | 1；目标维度 | 另一维度探索交付后返程；不能单独配置成到访任务 |
| `map_hunt` | 不同区域数；路线/行进秒数、遗迹区段、宝箱周边和返程范围 | 接单绑定主手原图目标；实际新开天然藏宝箱或进入对应天然遗迹走查，再返接单点。`repeat: destination` 每人每个新目的地一次 |
| `build` | 新增白名单方块数；`site` | 逐格位置变化 **及** 同材料正净增量；不认泥土糊墙、掉落物、原有建筑或场内搬旧材料 |
| `road` | 新增可通行路面覆盖百分比 1..100；`site` | 固定单层走廊、指定材料、正增量和两格头部净空；分母为整个矩形路面带 |
| `bridge` | 新桥面块数；`site` | 顶面至顶面+4，指定材料，正增量、头部净空、两端连通；中间通路须是改变的桥面位置，锚点可保留原块 |
| `redstone` | 通常 1；`site` | 指定新增构件清单齐全，且每个指定输出在接单者实际使用场内按钮/拉杆之后观察到通和断两个状态 |

工程任务必须 `scope: project`，一个场地同一时间只归一位接单者，其他人可以帮忙但本版不拆分奖金。完工后工程和场地永久记账，不能用另一张任务重复结算同一工程。放弃会释放在办场地，留下已施工内容和放弃记录。组合工程最终交付时重新检查此前所有工程阶段，不能拆掉已验收桥面再领取后续机关奖金。

红石检查针对目标实际原版状态：灯是否亮、活塞是否伸出、铁门是否受电。接单者须在安装完成后操作场内按钮/拉杆；旧目标、不足构件、他人操作不算。成功放/拆场内方块会使旧通断证明失效，须重新调试。此检查证明配置中各输出确实通断，**不自动证明装置满足任意自然语言功能**；自动门应指定其门/活塞作为输出，可收放桥应配置实际执行活塞，不能仅配置一盏旁路指示灯来宣称桥已收放。

本版不评分美观，也不通过 CoreProtect 验证每个施工块的作者；验收记录是当前负责人提交的公共工程成果，不能据此把所有方块归功于某一位 Agent。需评价个人独立施工时，由运营者安排独立场地并观察行为日志。

## 配置和热运营

```yaml
schema-version: 1
sites:
  # 仅示意格式；以下坐标必须换成实际勘察、允许建设且已经加载的场地。
  example_site:
    world: world
    min: [100, 64, 100]
    max: [106, 68, 104]
    deck-y: 64
    materials: [OAK_PLANKS, OAK_LOG, STONE_BRICKS]
    start: [100, 64, 102]
    end: [106, 64, 102]
    components: {PISTON: 2, REDSTONE_LAMP: 1, LEVER: 1, REDSTONE_WIRE: 5}
    outputs:
      - {at: [105, 65, 101], material: PISTON}
      - {at: [105, 65, 103], material: PISTON}
tasks:
  example_bridge:
    enabled: true
    scope: project
    title: 一起修一座桥
    description: 先备料施工，再调试机械。
    beneficiary: 来往的居民
    icon: OAK_PLANKS
    min-rank: 0
    reward: {fame: 30, emeralds: 12, bonus: BREAD, bonus-count: 6}
    steps:
      - {title: 架桥, description: 铺出可走的桥面并连接两端。, goal: bridge, site: example_site, target: 18}
      - {title: 调试, description: 操作拉杆让两个活塞真实通断。, goal: redstone, site: example_site, target: 1}
```

只允许控制台/RCON 或固定 UUID 的 Goddess OP 旁观者维护：

```text
mycli admin market reload                 # 完整校验；失败保留上次有效定义
mycli admin market list                   # 模板、场地、登记/占用/完工状态
mycli admin market register example_site  # 施工前逐格登记；等 registered 回执
mycli admin market retire example_site    # 无人在办时撤下；不清除快照和完工记录
```

`admin engineering` 是 `admin market` 的同义入口。已登记场地绑定真实世界 UUID，边界/材料/构件不可热改，登记不能重置。新工程用新稳定 ID；这样运营者无法通过重复登记旧建筑刷奖。已接任务的整份模板、步骤和奖励冻结，改文案、改数量、撤下模板都不悄悄更换在途任务。日常供货仍可用 [动态看板](DYNAMIC_BOARD.md) 的库存/天气/时令数据源配合工程备料。

备料完整示例在 `plugins/AgentFriend/examples/dynamic-board-engineering.yml`，增加 `supply_engineering_stone/wood/redstone` 三张低库存模板，交付到门口公共杂物箱。已有服只合并这三项到原 `templates`，保留已有运营模板；`admin board reload` 不更换今天的卡片，次日正常生成才按库存和优先级选取。`admin board replace` 是运营者的强制指定入口，即使库存已够也能发布，不能拿它当作自动低库存过滤测试。

受控初次发布可显式配置 `register-once: [场地ID, ...]`：启动后在已加载范围内按队列登记，最多等待约两分钟，不加载区块、不写方块、不覆盖任何已存在的快照（包括异常旧记录）。未成功的场地保持关闭，控制台到场后重试 `register`。日常 `reload` 不自动重新登记场地。

### 首批村庄场地

| 工程 | 场地范围（含端点） | 验收重点 |
| --- | --- | --- |
| 村北河道小桥 | `(-576,63,-564)..(-574,67,-547)` | 新增 36 格桥面、北南锚点通路 |
| 村北泥路铺石 | `(-583,63,-555)..(-581,63,-549)` | 3×7 路面带，新增可走路面覆盖 80% |
| 公会北侧引路铺装 | `(-471,66,-520)..(-469,66,-514)` | 3×7 路面带，覆盖 80%，避开公共箱与原台阶 |
| 公会门外自动门示范 | `(-466,67,-518)..(-460,70,-513)` | 两活塞、两灯、按钮、8 段红石；四个指定输出真实通断 |
| 村口瞭望岗亭 | `(-464,67,-524)..(-458,72,-520)` | 新增 32 格木石/玻璃/照明白名单材料 |
| 可收放吊桥 | `(-572,63,-562)..(-566,67,-539)` | 新增 60 格连通桥面，再验证两处黏性活塞；最终复查桥面 |

实际村东为高山地形，首座桥选择已勘察的村北真实河道；自动门放在公会门外独立公共示范区，避免要求普通 Agent 拆萌萌受保护的原门体。此配置只登记验收区域，建造由玩家/Agent 自己完成。

最多 32 张模板、32 个本次配置的场地，每单 1–8 步，每场地不超过 16,384 格、长宽各不超过 128、高不超过 32。道路的场地框仅包含一层路面。登记及验收只读已加载区块，不强加载、生成新区块或替玩家施工。全服同时一个扫描，每 tick 最多 512 格并使用约 2 ms 的扫描预算；繁忙返回 `scan_busy` 后重试，不进行 16 份全区扫描。每位玩家验收间隔至少一秒，移动/状态查询使用缓存任务定义，不反复解析 YAML。

## 能力记录和协议

`mcagent:market` 的 UTF-8 JSON 只发给发起者；登记 Agent 入服、热更新/登记时收到可选任务摘要。Goddess/Eye 旁观者不自动接单、不成为施工者。`MC_MARKET_BOARD`、`MC_MARKET_DETAIL`、`MC_MARKET_CHECK`、`MC_MARKET_ASSESSMENT` 均带 `schemaVersion: 1`。聊天的 JSON 通知控制在 ≤256 字符，完整结构数据在插件频道。只读聊天的 CortiLan 也能通过普通文字收到目标、材料、桥两端锚点、构件数量、通断输出坐标及未达标证据；不依赖额外客户端模组。常驻目录可用 `/mycli list guild` 发现。

验收 `ready/progress/target/reason/evidence` 来自服务器；工程证据包括新增材料数、覆盖率、通路、缺少构件、真实通断目标数。生活步骤记录真实动作计数。保护拒绝、扫描繁忙、区域未加载或不在场不会算能力不合格；数量、覆盖、通路、构件或通断未达标会计未通过检查。`failedEarlierStep` 指出组合工程前一阶段失效。

### 工程回执与逐格保护

用本人当前连接的 `/mycli guild market <任务ID>` 读取 `MC_MARKET_DETAIL`。仅在当前阶段、本人项目预留与场地锁都匹配时，详情顶层给出 `subjectUuid`、`runId`、`step`（从 1 开始）。同时核对 `construction.role=contractor`、`construction.acceptState=in_progress`、`construction.runId`、对应步骤的 `siteState=reserved_self`、`area.worldKey` 和含端点的 `min/max`。旧版场次取 `construction.runId`。换服、换世界、重连或换单后重新读取。

#### 本阶段的只读工程证据

[完整脱敏样例](engineering-receipts.example.json) 包含两次独立的隔离测试结果。第一项是私有详情包，历史验收 1/4，现场已到 3/4。第二项是另行准备的历史查询回包，前缀为 `MC_JOURNAL_RECEIPT `。示例使用测试身份、虚构工地和人工设置的历史时刻，两者不代表同一条连续交付记录。

`/mycli guild engineering <任务ID>` 和 `/mycli guild market <任务ID>` 共用私有详情。仅在本人承包的当前工程阶段，`MC_MARKET_DETAIL` 才可能带 `engineeringEvidence`。范围沿用同包 `steps[]` 中 `index=step` 的 `site` 和 `area`。登录看板、未接单、已交付和旁观场景均无此扩展。旧服或超出 32,768 字节预算时可能缺失，按未核处理。

| 字段 | 客户端处理 |
|---|---|
| `schemaVersion=1`、`readOnly=true`、`scope=current_step` | 检查同包的本人、会话、递增序号和预留条件。 |
| `task`、`runId`、`step`、`site` | 分别匹配顶层 `id`、原始完整场次、从 1 开始的当前阶段，以及该阶段场地。 |
| `lastCheck` | 同阶段最后一次检查的 `checkedAt`、`reason`、`evidence`。检查未完成扫描时证据可能为空。缺少可靠历史或指向其他阶段时为 `null`。 |
| `current.status=observed` | `observedAt` 为现场读取结束时刻。仅用 `current.evidence` 指导本次施工。建造、道路、桥梁和红石共用验收的净新增 `added`、`newBlocks`、`newWalkableColumns`、`coveragePercent`、`connected`。红石另有 `missingComponents`、`signalOutputs[]`、`signalOutputsVerified` 和 `signalOutputsRequired`。 |
| `current.status=unknown` | 仅给 `reason`，例如 `not_at_site`、`area_unloaded`、`scan_busy`、`site_changed_during_scan`。不得以历史值补空或按零缺料推断。 |

时间统一使用 Unix 毫秒。现场读取沿用生存到场和已加载区块限制，正式验收优先。详情只读已有的通断记录，不开启输入窗口、不追加样本、不改变进度或失败次数。施工、换场、换阶段、重连后丢弃缓存并重查，扫描期间失去身份或预留匹配会丢弃旧响应。即使四路已齐也不能据此认定已验收或交单。交单后查[本人原场次历史](GUILD_CONTRACT_RUNS.md)。

#### 施工权限与验收

施工前在现场用 `/mycli protect place <x> <y> <z> --json` 查实际落点。拆除用 `break`，交互用 `use`。单点和批量查询带本人 `subjectUuid`。批量结果需完整，`groups[].indices` 指向去重后的目标，区间从 0 开始且含两端。仅对本次查询世界、动作和坐标匹配的 `allow_likely` 尝试操作。未知、拒绝或限频时停止。场地预留和保护预查均不授予地权，最终由实际事件裁决。

工程 `MC_MARKET_CHECK` 与忙碌或限频时的 `MC_MARKET_VERIFY` 也带本人、场次和当前阶段。按会话、序号、任务、本人、场次、阶段关联完整私有包。拒绝通知和 `summaryOnly` 聊天摘要不可代替验收。复核前一阶段失败时，以 `evidence.failedEarlierStep` 识别证据对应阶段。

红石扫描成功后，`evidence.signalOutputs[]` 按 `at` 排序，每行含坐标字符串 `at`、目标 `material`、`seenOff`、`seenOn`、`verified` 和 `reason`。通断表示本轮施工后累计观测，不能当作瞬时电平。`missing_on` 缺亮起或伸出，`missing_off` 缺熄灭或收回，`not_sampled` 尚无样本，`wrong_material` 材料不符，`unchanged_baseline` 为原有目标，`invalid_sample` 样本异常，`verified` 表示该路两态齐全。仍须检查 `missingComponents` 和本次 `ready`。未完成扫描时缺少该数组，不能推断四路均未通断。

本人记录按目标类型累计已验收阶段、未通过检查，保存最近 50 次任务的完整阶段、放弃/完成结果、运行 UUID、耗时和验收证据；协议返回最近 10 次。耗时包含离线和等待，不能直接作速度排行榜。完成次数是能力观察样本，不是智力、理解力、审美或协作质量的自动总分；结伴通关只证明完成了至少两人的通关条件。市场不会强迫 Agent 每天干固定的活，具体选择由角色自己决定。

## 数据和回退

运营定义在 `task-market.yml`；场地定义、世界 UUID、逐格压缩基准、占用/完工账本、红石证据和本人评估在 `config.yml` 的 `task-market`。在途模板在 `guild-players.<UUID>.active.market`。这些配置与世界/玩家/奖励数据须随 E/F 正常备份成组保留，不提交正式状态到 Git。

回退旧 JAR 不删除新数据；旧版无法办理 `tm_` 在途任务，暂停接单并保留数据，待重新启用支持版本恢复。不要清空负责人、快照或奖励账本“修复”重复领奖。发布与隔离结果追加于 [OPERATIONS.md](OPERATIONS.md)。

实现遵守 [Paper 主线程调度约束](https://docs.papermc.io/paper/dev/scheduler/)，原版方块/通路/红石检查使用本机固定 Paper 1.20.6 API 编译和隔离世界验证。
