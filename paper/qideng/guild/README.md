# 千灯纪 · 冒险者公会

本目录只服务 QidengCity 的 Paper 26.3。不要将这里的 jar、安装许可、世界或表结构装到 Youer。运行时没有跨服读写和账号绑定。地图未安装时不生成建筑。

## 城区与旧内容的来源

* 原公会大厅在旧主城西北，门廊、告示处、柜台和家具按旧大厅单独提取。新西街位于云津里，落脚点为 `-40 75 -12`。南门开一条常通的无障碍通道，东侧是四口双箱的物资廊，西侧经阶梯直通试炼塔。原平台迁到 `-42 91 -71`，四座角楼、护栏、照明、台阶为新建。
* 原塔十五层和十五处副本的 43 间房按原建筑方块及楼层顺序迁移，保留场地编号、奖励资料、各房怪物和原有连廊。原独立副本也在新主世界，浮空岛维度不改。十五个地面集结点与旧房间按同一偏移换算，营地和古王朝另设南侧营地。六个旧候选刷怪点因装饰或断层挪到近旁的实地安全格。
* `port/catalog.py` 抽取旧服静态 dungeons、trial-waves、adventurer-grades、dynamic-board 表和仓库中的 DungeonRelics 公开规则。发布的 `expeditions.json` 可审计。物资门槛来自旧服八个 shared_stock 模板。地图和规则以 SHA-256 配对。
* `port/survey.py` 只解码区块方块状态。导出物仅含受限区域、方块名、属性、调色板索引和规则摘要，禁用命令方块、传送门、刷怪笼等。绝不转移箱内物、战利品表、告示正文、书籍、实体、玩家、权限、密码或旧日志。物资从空箱起步。遵照原建筑素材使用范围，地图留在服主私有存储，仓库与公共发布物不含地图归档。

## 独立复核

需要 JDK 25、Python 3.12、已准备的 Qideng 测试缓存；离线工具用 numpy、nbtlib 2.0.4、PyYAML。以下命令位于 `paper/qideng`。另一台机器可经服主私下交付的同摘要地图跳过提取。不要公开源世界或归档。

```powershell
python -B guild/port/atlas.py --snapshot $sourceBackup --out $privateAtlas
python -B guild/port/preflight.py $privateAtlas $targetBackupOverworld
$env:QIDENG_TEST_ATLAS=$privateAtlas
python -B guild/it/build_city.py --cache $cache --accept-eula --wardrobe
python -B guild/port/audit.py "$cache/$labName/lab/dimensions/minecraft/overworld"
```

`--accept-eula` 仅供已接受协议的服主在回环测试服使用。默认从零生成。需要重复实验时，`QIDENG_TEST_BASE` 仅允许同一缓存下已停机、同版本的 `qd-*` 测试目录，复制其 region 和 poi，不复制身份、数据库或实体。不得指向生产目录。端口与身份由脚本生成。

## 首次安装及回退

在空服维护期停新服，做同一时点的完整可核验备份，先在该备份的主世界维度路径跑 preflight 并人工核对选址。发现已有箱子、床、招牌等即停止。工具不能替代服主对已有普通方块建筑的核对。

* 主世界必须是 Frontier 已启用的目标世界。指定服务端目录下 `plugins/QidengGuild/districts.qba` 为审核过的私有归档。仅首次在同目录写入 `install.once`，唯一一行为主世界真实 UUID、空格、地图小写 SHA-256。测试专用 lab 标识须同时满足 JVM 实验开关及仅回环绑定。
* 服务器注册 Frontier 三维区域后才按需取区块，在主线程分批设置方块。等待期间拒绝玩家登录。分块持久标记防止同版重复施工，完成后写入 `districts.installed`、撤销许可。控制台 `qdguild` 应显示 ready=true installing=false。重启要保留地图、标记和数据目录。换图、换世界或许可错误不自动施工。
* 若失败，停止本次新服，保留诊断资料，从同一份维护前备份完整恢复新服世界、服务端插件和数据目录，再恢复原启动配置。不可仅删除标记、仅退 jar 或在已有玩家变动的世界强行重铺。旧服无需任何操作。

## 远征规则

* 在平台按钮或集合点选择难度、独行或发起组队。三种难度各保留塔与遗迹不同的生命、伤害及奖励系数。组队等待一分钟，最多四人，必须本人在场点加入，队长确认出发。离队不能中途空降领赏。
* 十五层塔的前六层采用旧服的普通阵容和高难波次。第七层休整、前六层实绩解锁驿站，十层和十五层有首领。登塔履历影响推荐难度及团队熟练度。护旗卫与号手保留，使用原有招式预警及躲避范围。野外各站可沿原连廊或从已清理房间确认集合；虚空城含投影与本体。关服或最后一人退出时收场，不保存半场怪物。
* 只有在场且有本间有效贡献的实名游戏实体入账。野外首捷秘宝要求每间都有贡献。每个房间按场次、序号和个人身份保存唯一回执。本人倒在进行中的战斗房内保留装备和经验。路人攻击、异常移除和观察菜单不能获得奖励。旧服的金币额度映射为新服绿宝石，塔层采用原奖励差额、每日物资和保底算法。装备以原版附魔实现，秘宝采用主手潜行使用、本人绑定与冷却。流风给短时加速，避免越过新地形与任务屏障。这里没有依赖 NeoForge 的魔力、护盾总线或旧服角色技能树。
* 个人箱存放未领取物资。领取或交付先构造完整的普通背包快照，保存一份带回执的转移意向，再把改变与同一回执写入玩家存档，最后结算 SQLite。在玩家保存前后中断均可在下次认证后按印记核账。公会 SQLite、地图标记与玩家资料须在同一备份时点恢复。
* 普通操作均有可聚焦的原版对话框按钮。可选 `/qdguild`、`/qdguild trial`、`/qdguild box`、`/qdguild leave` 与 `/qdguild <地点 ID>` 只服务本人。原版协议账号同样需实际在场、验证和选择，控制台没有发奖或放行指令。

### 复测附加项

用 `python -B guild/port/charter.py --snapshot $sourceBackup` 核对公开会籍与任务。先构建插件，再运行 `python -B guild/it/policy.py --cache $cache`。复用上面 build_city 的参数运行 `guild/it/expeditions.py`，分别无额外参数、`--tower`、`--adventure`、`--hard`、`--all`、`--rotate`、`--reverse`，以及 `guild/it/party.py`。脚本仅对自身创建的临时世界及虚构身份操作。换房移动和清怪用测试台加速；普通玩家点击、登录、背包、组队与攻击为真实协议路径。

## 西街和居民来信

在主世界双手空着按交换副手键，选「任务指引 → 冒险者公会」。也可到西街找阿莉娅说「今天缺什么」，或问居民「有什么委托」。点公会外报摊看本期工程，点厅内木牌看缺货、收购与货摊。试炼平台找祁岳。交易前会单独核对数量和绿宝石，先用公会个人箱，再扣普通背包物品。自定义物品与改名纪念品不扣。廊下四口双箱供共享，个人报酬与公共箱分开。

* 公会侧负责来信与交易，居民本体、代次、友好关系、前章、单人标记和语音归 Society。阿莉娅和祁岳只在附近有人时当值。开关可选图包只改变显示。控制器直接操作原生按钮。可选兼容入口为 `/mycli guild`，可附 `board`、`quests`、`trial`、`box`、`status` 或 `leave`。没有静默接单、替人选项或跳关入口。
* 40 位发信人各有原料收购、成品出售和本人的第一封信。六位有灯河故事的居民先读相遇前章，先前选项改变来信的开头。第一封里再作的选择决定下一封会遇见谁、听到什么。选择前可查是否包含远征。已接路线写入个人存档，允许四封并行，换日不清任务；任务可切换追踪、重读和询路。初次归档可立即读第二封，之后同一人下一次续信在次日五时。结局摘要保留最近 16 封，界面列最近 8 封。记录人物关系和路线结果，不写入玩家原始对话。
* 按上海时间每日 05:00 更新。七项工程轮换，未完工程最多延续四天，完成后根据不同活动中的选择优先决定下期。仓库缺口、天气、送货、远征情况、个人经历与职业共同影响新路线。每类活动每人每日最多三次计入工程，完成项目会给关联店家带来下一期优惠。公会仓按需消耗物资，公共箱只读计数，绝不自动取货。报摊的七盏灯显示工程进度，工程分数和缺口数量属于两种统计。路牌、陈列和摊位不永久存储实体，不为无人区保留新区块。
* 交付只接受现场可见、核验身份的目标及原本体代次。交谈、交货、清晨或入夜拜访、真实合成、钓获、抵达集合点、指定塔层和末室通关互不替代。旁观者、过期报价、售罄货单、重复确认和登出前的按钮均不入账。居民与日程使用本地数据，不调用外部模型。新服未带入任何旧玩家任务记录。

### 复核来信和当值

从 `paper/qideng` 运行。图形和手柄两项另需独立 Windows 客户端缓存，版本及校验见 `society/it/render_lab.py` 与 `society/it/pad.py`，不携带玩家档案。其余回环验收沿用上面的地图参数。

```powershell
python -B guild/it/continuity.py
python -B guild/it/policy.py --cache $cache
python -B guild/it/market.py --cache $cache --accept-eula --wardrobe
python -B guild/it/market.py --cache $cache --accept-eula --wardrobe --art
python -B guild/it/letters_route.py --cache $cache --accept-eula --wardrobe
python -B guild/it/letters_route.py --cache $cache --accept-eula --wardrobe --alternate
python -B guild/it/streets.py --cache $cache --accept-eula --client-home $client --wardrobe
python -B guild/it/pad_guild.py --cache $cache --accept-eula --client-home $client --wardrobe
```
