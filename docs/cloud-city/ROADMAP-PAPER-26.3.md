# 《栖灯云城》Pure Paper 26.3 协作总路线图（Phase A–E）

> **文档状态**：协作执行路线图 v1.5（2026-12-16，已合入上游 `qd21a` 基线 `7a05a2c9`，完成 Phase A–D 全闭环与 Phase E-1 公平 1v1 约战闭环交付）  
> **关联文档**：[总策划与系统架构](./SERVER-MASTER-DESIGN.md)｜[日常机制细案](./DAILY-EXPERIENCE-AND-MECHANICS.md)｜[内容配表与 FTUE](./CONTENT-TABLES-AND-FTUE.md)｜[Pure Paper 总入口](../../paper/qideng/README.md)｜[浮空岛协作指南](../../paper/qideng/cloud/README.md)｜[角色、界面与选型](../../paper/qideng/cloud/AGENTS-AND-UI.md)｜[qd3 发布与实测记录](../../paper/qideng/reports/QD3.md)｜[qd20a 发布记录](../../paper/qideng/reports/QD20A.md)

---

## 一、统一基线与双方职责划分

### 1.1 运行与构建基线

- **共享分支**：`jcs130/minecraft-ai-friend:feat/qideng-pure-paper-26.3`（已合入上游 `qd20` `1603d9a0`、`qd20a` `69c83f4a` 与 `qd21a` `7a05a2c9`，早期合并点 `77feabf8` 保留 `62428eea`）。
- **核心版本**：`Minecraft Java 26.3`（协议 `777`）+ `Paper 26.3 #277`（`io.papermc.paper:paper-api:26.3.build.277-stable`）+ **JDK 25**（`25.0.5.1+2`，`javac --release 25`）+ `Python 3.10+`。
- **确定性构建入口**：统一通过 [build.py](../../paper/qideng/build.py) 构建与校验；基线 `qd3`（`a9077389`）曾实测 Windows / macOS arm64 双平台逐字节一致（现行最新 `qideng-cloud.jar` 实测哈希见第五节）：
  - `qideng-sky-26.3.zip`（格式 `97.1`，`117` 文件，`238,076 bytes`）SHA-256：`1042e79b41a985d58795c113f7736fee40ed88a9ba8b1aef9be567189809515f` / SHA-1：`a3623656f7939f96d799d6b88cc09b34ab21355b`
- **废止旧路径**：不再在旧 `1.21.1` 本地工作台目录维护双份副本；后续代码直接在 `paper/qideng/cloud/`（线上维度插件）推进，通用账本、配表与模型源按需从 `paper/integrations/qiandeng-hud-pilot/` 编译引用。

### 1.2 分工矩阵

| 负责范围 | 归属模块 / 文档 | 核心发力方向 |
| --- | --- | --- |
| **主世界三镇与外围生态** | `core`、`frontier`、`commons`、`residents`、`voice`、`skyvoice`、`growth`、`story`、`society`、`guild`、`workshop`、`wardrobe`、`agents`、`access`；[architecture.md](../../paper/qideng/docs/architecture.md)、[companions.md](../../paper/qideng/docs/companions.md)、[items.md](../../paper/qideng/docs/items.md)、[quests.md](../../paper/qideng/docs/quests.md) | 灯河驿路三镇（云津里 / 杉岚宿 / 白石镇）生活与爆炸修复、西街冒险者公会与 15 层试炼塔 / 15 处远征 / 40 商铺及个人提货箱、`QidengSociety` 40 人图鉴与自由对话、`AuthMe` + `LuckPerms` + `HuskHomes`、`Qwen4 35B A3B` 共享居民大脑、`SVC 2.6.25` 汉语语音与主城剧情 |
| **浮空主城 `qideng:sky` 与动作玩法** | `QidengSky`（[cloud/](../../paper/qideng/cloud/README.md)）、[assets/cloud-city/](../../assets/cloud-city/README.md)、[qiandeng-hud-pilot/](../../paper/integrations/qiandeng-hud-pilot/PACK26.md) | 浮空维度 `qideng:sky`、`Paper 26.3` 原生动作战斗与 `34` 帧 `3D` 刀光、东斗技场守卫与测伤木桩、工坊配装 / `+1 → +5` 强化 / 安全回收、观星滑翔日常与可选视觉包精修 |

---

## 二、双方共守的五条工程红线

1. **单一可选资源包入口与零强制体验**：全服仅按需下发独立命名空间资源包（如 `/sky pack` 的 `qideng-sky-26.3.zip`），禁止替换原版字体、界面贴图或全局文本着色器；拒绝资源包的客户端与基岩端（后续联调）须保持 100% 核心功能可玩。
2. **主世界生存背包与经济严格隔离**：`qideng:sky` 试玩装备、虚拟擂台数值与茶点体验不得直接漏入主世界生存背包；未来跨模块发放纪念品或材料必须经过单一权威账本与幂等键核验。
3. **强制登录门禁与实体单人私有隔离**：所有指令、交互台、武器技能、弹窗与特效触发均须校验 `Session.ready(player)`；所有临时战斗展示实体与擂台守卫统一设 `setVisibleByDefault(false)` + `setPersistent(false)`，做到多人并发零冲突、关服零残留。
4. **共享基线统一构建与协作约定**：一切构建依赖 `build.py` 锁定的 `Paper 26.3 #277` + `JDK 25`（严禁回退使用无公开 API 约束的内部类或未登记端口 `25974/25975`）；提交前拉取 `feat/qideng-pure-paper-26.3` 最新提交并完整保留双方提交历史。
5. **可重放自动化证据门禁**：任何合入分享分支的功能提交都必须附带对应阶段测试通过结果（`verify.py`、`build.py pilot-check`、`build.py cloud`、`cloud/it.py`、`sky_verify.py`）与脱敏验收记录，并在交付前由真实图形客户端补充视觉/交互确认。

---

## 三、`Paper 26.3` 原生能力工具箱（经 `paper-api-26.3.build.277-stable.jar` 实测确认）

以下全部为无须客户端 Mod 的纯 `Paper 26.3` 原生接口，优先于旧 `1.21.1` 时代插件 hack 方案采用：

| 原生接口 / 组件 | 在 `26.3` 中的用途定位 | 当前使用状态 |
| --- | --- | --- |
| `io.papermc.paper.dialog.Dialog` | 私人问答弹窗、工坊确认、`/recycle` 二次核验、擂台选关与表单输入 | 已在 `SkyAgents` / `SkyMenus` / `SkyCourt` 落地，并经 `SkyDialogue` 接入 `QidengSociety` 图文框架 |
| `org.bukkit.entity.Mannequin` + `ResolvableProfile` | 零玩家名额占用的原生人形 NPC、东斗技场 4 守卫、西长廊雕像与镜像展示 | 已用于 6 位浮空岛居民、东斗技场 4 守卫及测伤木桩 |
| `DataComponentTypes.BLOCKS_ATTACKS` | 为重剑、长枪原生赋予举剑格挡与盾反机制（无须副手硬塞盾牌） | 已在 `SkyGear` / `SkyCourt` 落地 |
| `PIERCING_WEAPON` / `KINETIC_WEAPON` | 原生长枪穿刺与移速冲锋判定（适配四系长枪原型） | 已在 `SkyGear` / `SkyCourt` 落地 |
| `ATTACK_RANGE` / `MINIMUM_ATTACK_CHARGE` / `ATTACK_ANIMATION` | 按武器原型差异化设定最小/最大攻击距离、蓄力门槛与挥击动画 | 已在 `SkyGear` / `SkyCourt` 落地（含 `ATTACK_SPEED` 同步与远程普攻） |
| `USE_COOLDOWN` | 原生快捷栏分组冷却转圈遮罩，隔离各武器战技与道具 CD | 已在 `SkyGear` 落地（战技、闪避、药水及滑翔 `BREEZE_ROD`） |
| `CONSUMABLE` / `USE_EFFECTS` / `USE_REMAINDER` | 苏璃茶馆茶点与炼金药剂原生饮用/进食动画与效果结算 | 已在 `SkyGear` / `SkyMenus` 落地茶馆分享茶点原生饮用体验 |
| `GLIDER` / `DEATH_PROTECTION` | 西北星环圣塔「轻羽赐福」无鞘翅滑翔与擂台防死收刀保护 | `GLIDER` 与滑翔 `BREEZE_ROD` 已落地；擂台使用虚拟血量防死，`DEATH_PROTECTION` 暂无需启用 |
| `ITEM_MODEL` / `TOOLTIP_STYLE` / `TOOLTIP_DISPLAY` | 命名空间 3D 模型路由（替代劫持 `echo_shard`）与阶位专属提示框外观 | `ITEM_MODEL` 与 `TOOLTIP_DISPLAY` 已在 `SkyPack` / `SkyGear` / `SkyMenus` 启用 |
| `Player#getCurrentInput()`（`org.bukkit.Input`） | 实时读取 `W/A/S/D`、跳跃、潜行、冲刺输入，驱动精准 8 向闪避翻滚 | 已在 `SkyCourt` / `SkyGear` 接入方向闪避循环 |
| `Player#addResourcePack(UUID, ...)` / `removeResourcePack` | 独立多包挂载与一键卸载，互不覆盖既有资源包 | 已在 `SkyPack` 启用 |
| `Attribute.CAMERA_DISTANCE` / `WAYPOINT_*` / `NAME_TAG_DISTANCE` | 进擂台/登高塔动态镜头拉远、原版定位条导引与名牌可见距控制 | `CAMERA_DISTANCE` 已在 `SkyGear`（`+1.5`）落地；其余定位条按需启用 |

---

## 四、五阶段演进与收口总纲（Phase A → E）

> **与原策划 [SERVER-MASTER-DESIGN.md](./SERVER-MASTER-DESIGN.md) 对账收口**：主世界野外三生态/远征（`QidengFrontier`/`QidengGuild`）、40 商铺与个人箱（`QidengGuild`）、15 层合作爬塔（`QidengGuild`）及自由对话/`Qwen4`/本地语音（`QidengSociety`/`QidengSkyVoice`）已由上游承接；`QidengSky` 在纯 Paper 26.3 落地了 11 处空间映射、6 维数值、4 系武器与动作循环、34 帧 3D VFX、东斗技场/木桩、保底强化、炼金耗材、原子回收、8 枚战术符文、西北星环圣塔 3 波单人速通与 `Painted`/`Desk`/`Glaze` 双态界面。后续保留三段云城独有高价值能力：

### Phase A · 异机独立复验与 `26.3` 图形客户端视觉验收（1–2 天，已完成）

- **目标**：补齐 [ACCEPTANCE.md](../../paper/qideng/ACCEPTANCE.md) 与 [QD3.md](../../paper/qideng/reports/QD3.md) 中仍标为“待测”的异机独立验证与真机图形视觉闭环。
- **执行清单**：
  1. 在非开发主机的第二环境（macOS arm64 + JDK `25.0.5.1+2`）完成离线校验（`verify.py`、`build_qiandeng_v3.py --validate-only`、`build.py pilot-check`、`build.py cloud`）及产物哈希对账；
  2. 在同意 Minecraft EULA 的临时隔离 `.lab/` 环境执行全流程双轮启停回环验收：`python -B cloud/it.py --accept-eula`（含 `sky_check.py` 协议与包校验、`sky_verify.py` 4,340,588 格逐格核对、`sky.db` 账本核对及零 `ERROR` 日志检查）；
  3. 使用 `Minecraft Java 26.3` 图形客户端登录加载 `/sky pack`，实际目视检查 `3` 个菜单图标（`plaza_halo`、`tea_bloom`、`sky_seal`）与 `/sky pack preview` `34` 帧 3D 特效的角度、缩放、透明度及动画衔接，确认拒包后原生图标与逻辑正常。
- **出口门槛（DoD）**：macOS arm64 构建哈希与 `qd3` 逐字节一致；`cloud/it.py` 全部断言 `PASS` 且退出码 `0`；图形客户端实测无遮挡、缺贴图或方向错误。

### Phase B · `Paper 26.3` 原生动作擂台与浮空岛日常精修（核心已完成，保留动态镜头等次级精调项）

- **我方主线任务（`paper/qideng/cloud/`）**：
  1. **东斗技场 `SkyCourt 2.0`**：
     - 四位守卫升级为 `Mannequin` 原生人形（独立皮肤、护甲外观与武器姿势），继续单人私有并发（`setVisibleByDefault(false)`）；
     - 实装仅在擂台边界内生效、离场/下线/切换维度自动收回且严禁带入生存背包的 `26.3` 原生组件体验武器与护甲（重剑 `BLOCKS_ATTACKS` + 盾反判定、长枪 `PIERCING_WEAPON` + `KINETIC_WEAPON` + `ATTACK_RANGE`、法杖与手弩 `USE_COOLDOWN` 冷却遮罩）；
     - 接入 `Player#getCurrentInput()` 实现方向感知闪避翻滚，并用 `CAMERA_DISTANCE` 适度拉远擂台交战视野；
     - 将 `SkyPack` 内置的 `34` 个 `qiandeng:vfx/*` 3D 立体模型（[PACK26.md](../../paper/integrations/qiandeng-hud-pilot/PACK26.md)）接入连击、战技、盾反星盾与命中星芒实战触发，同时对未加载资源包的玩家自动保留高清晰 `DUST / CRIT / END_ROD` 粒子兜底；
     - 补入东斗技场测伤木桩（`ARM 0` / `ARM 100`）与 `5s` 滑动 `DPS` 私有 `BossBar`。
  2. **原生交互与观星体验升级**：
     - 巴顿工坊配装、守卫挑选与二次确认接入原生 `Paper Dialog`；
     - 西北星环圣塔「轻羽赐福」实装离塔边界约束下的原生 `GLIDER` 短程滑翔体验；
     - 为苏璃茶馆补齐岛内专属的茶点原生饮用动画/颗粒气泡反馈（严守跨界物品隔离）。
- **上游同期并行**：三镇 `growth` 常驻控制器、P1 茶摊伙伴自动绑定、`BetonQuest 3.3.0 + Magic 11.3` 魔法学院第一节课（参见 [items.md](../../paper/qideng/docs/items.md) Step 1）。
- **出口门槛（DoD）**：在 `cloud/it.py` 新增四系技能/盾反/木桩/34 帧 VFX 私有展示实体与 `Dialog` 协议回归测试并全通过；图形客户端完成开包/拒包双态实战验收；主城 `p95 MSPT` 保持稳定。

### Phase C · 聚焦云城独有成长闭环与纯原版图文界面升级（已完成并过审，待图形端开包视觉巡检）

- **上游 `qd10`–`qd18a` 已完成并结案的重叠项（不再在 `QidengSky` 重复建设）**：
  - **6 位居民自由对话、共享 `Qwen4` 与本地语音**：上游已通过 `SkyDialogue`（[IslandLife.java](../../paper/qideng/society/src/main/java/city/qideng/society/IslandLife.java) + [Brain.java](../../paper/qideng/society/src/main/java/city/qideng/society/Brain.java)）接入 `QidengSociety` 与 111 条本地语音路由，`SkyAgents` 仅保留业务账本规则判断与可选 `SkyAdvisor` 推荐入口。
  - **主世界公会、15 层合作试炼塔、15 处远征与 40 商铺经济**：已由 `QidengGuild` 在主世界西街落地（[guild/README.md](../../paper/qideng/guild/README.md)），含 `guild.sqlite`、个人提货箱及七章悬疑；浮空岛不重复开发试炼塔或商铺订单模块。
  - **`CraftEngine 26.11` 隔离验收**：已在 21 插件隔离服实测完毕（[craftengine/README.md](../../paper/qideng/cloud/craftengine/README.md)），正式服维持关闭，坚持纯原版自愿可选资源包方案。
- **Phase C 云城差异化双轨**：
  1. **Track C1 · 巴顿工坊 `+1 → +5` 保底强化、原子 `/sky recycle` 与炼金耗材**：
     - 复用 `ContentRegistry.EnhanceLevelSpec`（`+1..+5` 配表）与 `HubStore`（新增同事务 `gear_enhancements(uuid, item_id, enhance_level, pity_pct, updated_at)` 表；实物暂存与商店订单已由上游 `QidengGuild` `Vault`/`Market` 归口，浮空岛不再重造 `pending_inbox` 或 `market_listings`），并在 `SkyMenus` / `SkyGear` / `SkyCourt` 中补齐 `+N` 战力加成展示与 3 项炼金耗材（`potion_vital_dew`、`potion_iron_bark`、`ammo_arcane_bolt`）的擂台界内生效。
     - **严守跨维经济隔离红线**：`/sky recycle` 必须拒收 `Material.EMERALD`（防 `QidengGuild` 主世界货币洗钱）及任何 `hasItemMeta()` 定制/公会/临时物品；`T1–T4` 武器护甲与 `+1..+5` 强化保持 `sky.db` + `SkyGear` 虚拟状态，绝不实体化漏入主世界生存背包。
  2. **Track C2 · 可选纯原版 26.3 图文 `Dialog` 升级（`Painted` / `Desk`）**：
     - 在 `paper/qideng/build.py` 为 `cloud` 引入 `shared/city/qideng/ui/{Painted,Desk}.java`，复用 `qideng:folio`（薇拉立绘索引 `36`）与 `qideng:desk` / `qideng:story` 图文布局能力，升级薇拉个人档案卡与东斗技场战报展示。
     - **强制门禁**：必须检查 `QidengSociety` 颁发的 `Painted.LOADED` 玩家元数据（严禁按 `SkyPack.active` 门控），确保拒包、仅开 `/sky pack` 或未装 `QidengSociety` 的玩家 100% 回退至原生 `Paper Dialog`，无缺字方块。
- **出口门槛（DoD）**：无双套经济账本、无 `EMERALD`/定制物品误回收或跨世界泄漏；`Painted`/`Desk` 开包与拒包双态回归全通过；多端并发（含后续 Mineflayer / Geyser 777 联调）零异常。

### Phase D-1 · `qd20` `Glaze` 双态弹窗、8 枚战术符文实战化与西北星环圣塔 3 波速通（已实现并过审）

- **上游 `qd20` 合入**：合入 `origin/feat/qideng-pure-paper-26.3`（`1603d9a0`，`qd19`–`qd20`）共享 UI 原语 [Glaze.java](../../paper/qideng/shared/city/qideng/ui/Glaze.java)，保持 `verify.py`、`guild/`、`society/`、`commons/` 与 `portal/` 零跨界入侵改动，仅在 [SkyUiCards.java](../../paper/qideng/cloud/src/main/java/org/qiandengji/hudpilot/SkyUiCards.java) 新增 `Glaze` 封装并在 `Painted.LOADED` 门控下为巴顿流派速配、保底强化、原子回收确认、艾伦选关与圣塔弹窗启用漆面卡片，未开包用户自动回退原生 `Dialog`。
- **8 枚战术符文完整实装**：在 `SkyGear` 与 `SkyCourt` 中实装全部 8 枚符文的主动/被动战斗机制——`rune_frost_edge`（战技/重击 2s 20% 减速 + 下击 +15% 增伤）、`rune_bulwark_start`（开局 4s 18%HP 吸收盾 + 前 2 次受击 -20%）、`rune_ember_spark`（3 层爆炎 35% Attack 范围灼伤）、`rune_gale_step`（翻滚 CD 2.5s → 1.7s）、`rune_vampiric_dew`（8% 吸血上限 10HP，CD 1.0s）、`rune_guard_revenge`（弹反/格挡反震 25% Attack + 15% ARM 真伤）、`rune_pierce_mark`（4 层叠印降敌 25% ARM 4s）、`rune_mana_surge`（战技后下击 +20% SP）。
- **西北星环圣塔解冻**：零方块修改解冻 `nw_spire_seal`（`Y=110` 内部圣堂半径 `9.2` 边界、敌人限定北厅 `[-69.5..-61.5, -74.5..-70.5]` 避开祭坛与螺旋阶梯），开放 `/sky spire [start|bless]` 3 波单人轻肉鸽速通与波次赐福（`edge`/`aegis`/`haste`），最佳用时记入 `player_codex`（`spire_speedrun` / `act1_solo`），战绩记入 `arena_matches`（`SPIRE_SOLO`）并汇聚至 `/sky report`。

### Phase D-2 · 代码解耦、T3/T4 装备特质实装与全符文回归收口（已实现并过审）

- **上游 `qd20a` 对齐**：合并上游 `69c83f4a`（`qd20a` 水线修复与 `portal/tests`），保持零跨界改动并通过 `verify.py`。
- **`SkyCourt` 单一职责重构（SRP）**：将战斗/符文/特质规则引擎抽离至独立纯 Java 类 `SkyCombatRules`，将西北星环圣塔 3 波次状态机与赐福结算抽离至 `SkySpire`，降低主城擂台主类耦合度。
- **6 类 T3/T4 装备特质实装**（含普通与`（强）`两档，按 [content.yml](../../paper/integrations/qiandeng-hud-pilot/content.yml) 与 [CONTENT-TABLES-AND-FTUE.md](./CONTENT-TABLES-AND-FTUE.md) 落地）：
  - 武器：`震荡重锋`（`t3/t4_greatsword`，重击/战技扩散震波 + 短暂减速）、`星芒连星`（`t3/t4_spear` & `t3/t4_crossbow`，连击/连射 3 次紫晶穿透爆点，强档附带破甲或装填返还）、`星轨回响`（`t3/t4_staff`，战技触发 1/2 道飞剑星芒追击）；
  - 防具：`护壁生辉`（`t3/t4_bulwark`，格挡/弹反/击倒后 3s 翠绿护壁减伤，强档每秒 +2% HP）、`遁影披风`（`t3/t4_gale`，低血 30% 触发烟雾移速与闪避加成，强档下击必暴）、`星幕护盾`（`t3/t4_starweave`，入场/战技获 18%/24% HP 吸收盾，强档破盾反冲）。
- **全覆盖离线单测与全旅程扩展**：`SkyCombatRules.main()` 离线覆盖全部 `8` 枚符文与 `12` 档装备特质边界；`player_journey_test.py` 新增 `Step 12` 实测 `t3_greatsword`（`震荡重锋`）与 `rune_gale_step`（`1.7s` 翻滚 CD）；真机图形客户端开/拒包视觉检查完成后可将 PR `#707` 转 Ready 送审。

### Phase D-3 · 云城轻社交竞技与圣塔深化（复用已有 `HubStore` 表，零新表膨胀）（已实现并过审）

- **10 位配装分享码**（`/sky build` / `/sky build share` / `/sky build import <code>`）：由 [SkySocial.java](../../paper/qideng/cloud/src/main/java/org/qiandengji/hudpilot/SkySocial.java) 复用 [HubStore.java](../../paper/integrations/qiandeng-hud-pilot/src/HubStore.java) 已有的 `strategy_share_codes` 表生成与导入 `QD` 开头 10 位配装码（含剪贴板复制与 `uses` 计数），并在 `SkyMenus.equipUnlockedBuild` 严格校验个人已解锁集合、禁止跨人白嫖未解锁装备。
- **云城荣誉双榜**（`/sky board [elo|act1|act2]`）：通过 `HubStore.listTopElo` 与 `listTopCodex` 聚合 `companion_state.elo` 与 `player_codex`（`act1_solo` / `act2_solo`），在 `Painted.LOADED` 门控下启用 [SkyUiCards.java](../../paper/qideng/cloud/src/main/java/org/qiandengji/hudpilot/SkyUiCards.java) `Desk(5)` 图文榜，未开包时 100% 回退至原生 `Paper Dialog`。
- **西北星环圣塔 Act 2「星冕深层」**：[SkySpire.java](../../paper/qideng/cloud/src/main/java/org/qiandengji/hudpilot/SkySpire.java) 与 [SkyCombatRules.java](../../paper/qideng/cloud/src/main/java/org/qiandengji/hudpilot/SkyCombatRules.java) 在零方块修改前提下新增第 2 幕 210s 3 波（`星冕重盾卫` [铁壁] / `星冕曜法使` [疾星] / `星冕裁决主` [狂澜]），通关首胜奖励 `+75` 灯币、`+15` 星徽与 `+28` 积分并记录 `act2_solo` 与 `SPIRE_ACT2`。

### Phase E · 联机对战闭环与远期按需储备

- **Phase E-1 · 同台玩家公平 1v1 约战（已交付）**：新增 [SkyDuel.java](../../paper/qideng/cloud/src/main/java/org/qiandengji/hudpilot/SkyDuel.java) 并在 [SkyGear.java](../../paper/qideng/cloud/src/main/java/org/qiandengji/hudpilot/SkyGear.java) / [SkyCourt.java](../../paper/qideng/cloud/src/main/java/org/qiandengji/hudpilot/SkyCourt.java) / [SkyCity.java](../../paper/qideng/cloud/src/main/java/org/qiandengji/hudpilot/SkyCity.java) 接入 `/sky duel <player|accept|decline|leave>`；复用东斗技场围盒与 `SkyGear` 体验装零背包污染隔离（`0.70×` PvP 伤害缩放、`8` 向垫步闪避、`90s` 倒计时、`+15/-8` 同日防刷分 ELO、每日首胜 `+30c/+5t` 与 `PVP_DUEL` 战报），并封堵体验装期间 `/house`、`/家园`、`/backhome`、`/回家` 越界脱离。
- **跨协议联调（储备）**：对齐上游 Via 26.1 / 协议 `775` 与后续基岩 `Geyser` 降级菜单及粒子适配。
- **可选第二档独立星轨 HUD 包（储备）**：若玩家明确期待《栖灯云城》早期星轨角标与双情境底栏视觉，再基于 `26.3` 原版 `shaders/core/text.vsh`（`#ifdef IS_GUI` + UBO）重构为完全独立 UUID 的第二档可选包，经 `Player#addResourcePack(UUID, ...)` 独立开关，绝不影响默认原版通道。

---

## 五、本机复验实测记录

| 阶段 / 日期 | 执行环境与提交号 | 实测项目与结果 | 未覆盖 / 待完成项 |
| --- | --- | --- | --- |
| **Phase A · 离线校验与可复现构建**（2026-12-15） | macOS arm64（Apple Silicon）、Temurin JDK `25.0.5.1+2`、Python `3.12.16`（`uv`）、提交 `a9077389` | 1. `verify.py`：7 份文档、23 项哈希、决策演示全部通过；<br>2. `build_qiandeng_v3.py --validate-only`：11 建筑、16 树布局检查通过；<br>3. `build.py pilot-check`：16 个 Pilot 源文件在 `PacketEvents 2.15.1` 下编译通过，`HUBSTORE_11TABLE_TESTS_PASSED`、`CONTENT_AND_EQUIPMENT_TESTS_PASSED`，`qiandeng-vfx-preview.zip` 静态校验通过；<br>4. 9 个自研插件 JAR（`cloud` / `core` / `residents` / `growth` / `voice` / `frontier` / `access` / `commons` / `skyvoice`）及 `pack.py --check` 输出 `qideng-sky-26.3.zip` 实测 SHA-256 全部与 `qd3` 发行归档逐字节一致（`9/9` + 客户端包 `MATCH: True`）。 | — |
| **Phase A · 异机双轮回环验收**（2026-12-15） | 同上 macOS arm64 隔离 `.lab/` 回环环境（预先缓存 `.lab/commons-libraries` 与 `.lab/commons-lp` 以规避冷启动 `MavenLibraryResolver` / `SpigotLibraryLoader` 超时）、Paper `26.3 #277`、协议 `777` | 执行未修改的 `python -B cloud/it.py --accept-eula` 退出码 `0`（总耗时 `2m11s`，第 2 轮开服 `6.882s`）：<br>1. `73` 条协议与端到端 `PASS` 断言全部通过（含 `15` 插件协同、AuthMe 门禁、`qideng:sky` 往返、`/sky pack` 接受/拒包/移除协议握手、桥面保护、6 `Mannequin` + 4 `Interaction`、苏璃原生 `0x8F` `Dialog`、茶点分享与巴顿工坊/艾伦 4 守卫擂台零污染、Y<20 虚空救援、`QDVOICE` 编解码 `PASS` 与重启记忆保留）；<br>2. 停服 `sky_verify.py` 比对 `4,340,588` 格、`444,682` 非空气方块、`96` 方块实体、`4` 幅画全部 `0` 差异；<br>3. `sky.db` 断言一致，服务端日志零 `/ERROR]` 或 `ConcurrentModificationException`，测试后无残留后台 Java 进程。 | 1. 尚未使用 `Minecraft Java 26.3` 真实图形客户端登录完成 `3` 图标与 `34` 帧特效的目视视觉验收；<br>2. `cloud/it.py` 未配置 `QIDENG_LOCAL_SPEECH` 本机汉语语音模型（仅覆盖了 `QDVOICE` 编解码与无客户端拒听边界，保留 `skyvoice` 本机模型路线的真实语音实测）。 |
| **Phase B · 真实数值体系、动作擂台与七项体验精修**（2026-12-15） | 同上 macOS arm64 + JDK `25.0.5.1+2`、Paper `26.3 #277`、协议 `777`；产出 `qideng-cloud.jar` SHA-256 `7ff805c14bf3b1418158e48f2cce9de7babc1eeb90bf29fb0b7a3511e1d1be7c` | 1. **真实数值闭环**：接入 `ArenaStats`（裸装 `HP 100 / ATK 6 / SP 6 / ARM 0 / CRIT 5%`、`1.5×` 暴击、`ARM/(ARM+100)` 减伤、`1.0/1.0/1.35` 三连击），打通 `STAFF` / `CROSSBOW` 远程普攻与四守卫平衡（`HEAVY 240`、`IRON 320`、`STAR 250`、`SHADOW 280`）；<br>2. **体验打磨**：私有 3D `TextDisplay` 浮空伤害、受击闪红与分层音效、双血条 BossBar + `0.3s` 预警、木桩 `peakHit`、每日首胜徽章、`Display.Brightness(15,15)`、滑翔 `BREEZE_ROD` 跃升与高度 HUD、入城/传送/失足托举反馈、委托高亮与锻造实时面板；<br>3. **全量验证通过**：`player_journey_test.py` 退出码 `0`（`ALL REAL-PLAYER JOURNEY CHECKS PASSED`，服务端零 `/ERROR]`）、`cloud/it.py` 退出码 `0`（`80` 项 `PASS`、`4,340,588/4,340,588` 格零失配）、`build.py pilot-check` 与 `verify.py` 全部通过；`Minecraft Java 26.3`（`SkyTest263`）桌面端以 `V_26_3/23` 正常登入联机冒烟通过，双端零错误。 | 1. `/sky pack` `34` 帧特效真机开包/拒包截屏细项验收；<br>2. `Attribute.CAMERA_DISTANCE` 动态镜头等次级手感精调；<br>3. Phase C（工坊 `+1 → +5` 强化、`/recycle`、幂等 `Pending Inbox` 与共享 `Qwen4` 接入）。 |
| **Phase B.5 · qd10–qd18a 合入与跨维安全加固**（2026-12-16） | macOS arm64 + JDK `25.0.5.1+2`、Paper `26.3 #277`、协议 `777`（合入上游 `fa97fbd4` / `QidengSky 0.9.0-qd14`）；产出 `qideng-cloud.jar` SHA-256 `0f7d51a015c388fdde506d9cec5764ef4ebe6aa0302e8ad1583d72a26d420c99` | 1. **四项跨维背包与并发安全加固**：修复 `PlayerDeathEvent` 早于重生清理导致生存背包被抹除（改由 `PlayerPostRespawnEvent` 恢复）、补齐体验装期间 `/bp`/外置容器开启与鼠标光标防越界拦截、退场还原时保留会话期新增的非临时生存物品（如公会个人箱领取物）、`/sky back` 异步加载区块前立即清理 `SkyCourt`/`SkyGear`/`Dialog` 并补全 `returning(p)` 门禁与 `dialogTokens` 离线清理；<br>2. **回归验证通过**：`verify.verify_archives()`（`5` 归档、`14` 插件、`36` 皮肤、`43` 模型）、`build.py pilot-check`、`build.py cloud`、`cloud/it.py --accept-eula`（`80` 项 `PASS`、`4,340,588/4,340,588` 格零失配）及 `player_journey_test.py --accept-eula`（Steps 1–9 全 `PASS`，`ALL REAL-PLAYER JOURNEY CHECKS PASSED`，服务端零 `/ERROR]`）全部通过。 | 1. `/sky pack` `34` 帧特效与 `Painted`/`Desk` 图文扩展的真机视觉巡检；<br>2. Phase C（Track C1 巴顿强化/`/sky recycle`/幂等收件箱 + Track C2 `Painted.LOADED` 门控图文档案与战报）；<br>3. 注：上游 `fa97fbd4` 更新 `guild/preview.py` 后自身 `verify.py` `verify_west_street` 哈希待上游同步，未跨范围改动。 |
| **Phase B.6 · 跨模块止血、qd18b 合入与性能优化**（2026-12-16） | macOS arm64 + JDK `25.0.5.1+2`、Paper `26.3 #277`、协议 `777`（合入上游 `7f8fd37b` / `qd18b` 含 `af8b72dc`）；产出 `qideng-cloud.jar` SHA-256 `dcd151b87885069b9586f61f1f9f26a95766302891bbb183842ec47eeb6fa0f3`，资源包 `34` 物品 / `37` 贴图 SHA-256 `dfb87f3e4e029e342198a43bf221de1b4998dc8e24c458c4675366c59a292d16` | 1. **跨模块冲突止血与文档收敛**：`IslandGuard` 放行 `CONSUMABLE` 右键空气与 `GSit` 座椅交互并保留方块/容器防护；`SkyAgents` 收敛 `SkyDialogue.ask` 触发条件避免抢占 `QidengGuild` 对话；`SkyGear` 为体验装补充 `TEMP_LOADOUT_META` 并拦截 `/qdguild`/`/guild`/`/bp`/`/backpack`；同步更新 `SkyRole`/`SkyMenus`/`IslandMind` 文案、`README.md`、`AGENTS-AND-UI.md` 与本路线图 Track C1；<br>2. **主线程 MSPT 与 DRY/YAGNI 清理**：`HubStore` 缓存时区/日期与幂等键并删除死方法 `addCompanionBondXp`；`SkyPack`/`SkyAgents`/`SkyMenus`/`SkyCity` 缓存哈希/模型表/三角表与档案透传，消除 `observe()` 冗余射线与高频查询并加入进服异步预热；`SkyGear`/`SkyCourt` 启用零拷贝 PDC 视图、缓存 `featherExpiresAtMs`、原地替换擂台配装、修复木桩首击音效计数并移除 `projectile()`/`dodgeUntil` 等死代码；<br>3. **回归验证通过**：`build.py pilot-check --cache .lab`（`HUBSTORE_11TABLE_TESTS_PASSED`、`CONTENT_AND_EQUIPMENT_TESTS_PASSED`、`16` Pilot 源码编译 `PASS`）、`build.py cloud`、`cloud/it.py --accept-eula`（`80` 项 `PASS`、`4,340,588/4,340,588` 格零失配、`96/96` 方块实体与 `4` 幅画作一致）及 `player_journey_test.py --accept-eula`（Steps 1–9 全 `PASS`，`ALL REAL-PLAYER JOURNEY CHECKS PASSED`）全部通过。 | 1. 进入 Phase C 实施（Track C1 巴顿强化/`/sky recycle` + Track C2 `Painted.LOADED` 门控图文档案与战报）；<br>2. 上游 `af8b72dc` 调整 `guild/plugin.yml` 与 `guild/preview.py` 后其自身 `verify.py` 待上游发布新归档同步，本次未跨范围修改上游 `guild/` 与 `verify.py`。 |
| **Phase C · Track C1 成长闭环与 Track C2 双态图文界面**（2026-12-16） | 同上 macOS arm64 + JDK `25.0.5.1+2`、Paper `26.3 #277`、协议 `777`（基线 `67d740d7` 之上）；产出 `qideng-cloud.jar` SHA-256 `c135d0a5e26d3b215a77e3ba0daea0022ecd4e606881140d4d55594349b0a60d` | 1. **Track C1（巴顿强化、炼金耗材与原子回收）**：`HubStore` 扩充第 `12` 张 `gear_enhancements` 表、同事务 `enhanceGearAtomic` 与 `listRecentArenaMatches`；`SkyMenus`/`SkyGear`/`SkyCourt` 打通 `+1 → +5` 属性倍率与 3 项虚空隔离炼金耗材（`potion_vital_dew`、`potion_iron_bark`、`ammo_arcane_bolt`）；新增 [SkyRecycle.java](../../paper/qideng/cloud/src/main/java/org/qiandengji/hudpilot/SkyRecycle.java) 实现 `/sky recycle` 报价与 SHA-256 校验，严格拒收 `EMERALD` 及 `hasItemMeta()` 定制物品并拦截体验装期间触发；<br>2. **Track C2（`Painted`/`Desk` 双态界面）**：`build.py` 为 `cloud` 编译接入 `Painted.java`/`Desk.java`，新增 [SkyUiCards.java](../../paper/qideng/cloud/src/main/java/org/qiandengji/hudpilot/SkyUiCards.java) 升级薇拉档案（立绘索引 `36`）与艾伦战报簿 `/sky report`（`Desk(5)`），严格按 `QidengSociety` `Painted.LOADED` 门控回退原生 `Dialog`；<br>3. **全套验证通过**：`build.py pilot-check --cache .lab`（`HUBSTORE_12TABLE_TESTS_PASSED`、`CONTENT_AND_EQUIPMENT_TESTS_PASSED`、`16` Pilot 源码编译 `PASS`）、`SkyUiCards.main`（`SKY_UI_CARDS_LAYOUT_PASSED`）、`cloud/it.py --accept-eula`（`80` 项 `PASS`、`4,340,588/4,340,588` 格零失配、`96/96` 方块实体与 `4` 幅画作一致）及 `player_journey_test.py --accept-eula`（Steps `1`–`10` 与 `sky.db` 落盘全部 `PASS`，`ALL REAL-PLAYER JOURNEY CHECKS PASSED`，服务端零 `ERROR]`）全部通过。 | 1. 在安装 `QidengSociety` 并加载 `/folk pack` 后用真实图形客户端目视核验 `Painted(36)` 与 `Desk(5)` 版式渲染；<br>2. Phase D 远期储备按线上数据评估。 |
| **Phase D-1 · `qd20` 合入、`Glaze` 双态、8 符文实装与圣塔解冻**（2026-12-16） | macOS arm64 + JDK `25.0.5.1+2`、Python `3.12.16`、Paper `26.3 #277`、协议 `777`（合入上游 `origin/feat/qideng-pure-paper-26.3` `1603d9a0` / `qd20`）；产出 `qideng-cloud.jar` SHA-256 `4f1940fa5bd0794729cb5e957556dea86bf10aba96d6a21657ece10cf69dc10d` | 1. **上游 `qd20` 接入与 `Glaze` 双态弹窗**：无侵入合入 `qd20` 共享 `Glaze.java` 并恢复 `SkyRole.java` 米娅头衔使上游 [verify.py](../../paper/qideng/verify.py) 全绿；`SkyUiCards.glazedOrNative` 为巴顿速配/强化/原子回收、艾伦选关与圣塔试炼/赐福提供 `Painted.LOADED` 门控的漆面卡片与原生回退；<br>2. **8 枚战斗符文完整机制与西北星环圣塔**：在 `SkyGear` / `SkyCourt` 实装全部 8 枚战术符文触发与数值逻辑，并在零方块修改下开放 `/sky spire` 3 波单人速通（北厅 `[-69.5..-61.5, -74.5..-70.5]`、波次赐福 `edge`/`aegis`/`haste`、`player_codex` `spire_speedrun`、`SPIRE_SOLO` 战绩）；<br>3. **全套复验全部通过**：`verify.py`（`5` 归档、`36` 文档、West Street `7e0172e2...` 全绿）、`build.py pilot-check --cache paper/qideng/.lab`（`HUBSTORE_12TABLE_TESTS_PASSED`、`CONTENT_AND_EQUIPMENT_TESTS_PASSED`、`16` Pilot 源码编译 `PASS`）、`SkyUiCards.main`（`SKY_UI_CARDS_LAYOUT_PASSED`）、`cloud/it.py --accept-eula`（`80` 项 `PASS`、`0` `/ERROR]`、`4,340,588/4,340,588` 格零失配、`npcs=6 pedestals=4 actors=24`）及 `player_journey_test.py --accept-eula`（`17` 项 `PASS` 覆盖 Steps `1`–`11b` 与 `sky.db` `spire_speedrun`/`SPIRE_SOLO`、`ALL REAL-PLAYER JOURNEY CHECKS PASSED`、`0` `/ERROR]`）全部通过。 | 1. 在同时开启 `QidengSociety` `/folk pack` 后用真实图形客户端目视核验 `Painted(36)`、`Desk(5)` 与 `Glaze` 卡面及其余 7 枚符文手感；<br>2. Phase D 后续更高幕次与独立二档星轨 HUD 按线上数据评估。 |
| **Phase D-2 · `qd20a` 对齐、SRP 拆解、T3/T4 特质实装与全回归**（2026-12-16） | macOS arm64 + JDK `25.0.5.1+2`、Python `3.12.16`、Paper `26.3 #277`、协议 `777`（合入上游 `origin/feat/qideng-pure-paper-26.3` `69c83f4a` / `qd20a`）；产出 `qideng-cloud.jar` SHA-256 `059a91497d57695a973a01fff00d8191e88ee28d6aa7d29d4731ef779a73830a` | 1. **`SkyCourt` 单一职责重构与 `qd20a` 同步**：无侵入合并上游 `qd20a` 并抽离 [SkyCombatRules.java](../../paper/qideng/cloud/src/main/java/org/qiandengji/hudpilot/SkyCombatRules.java) 与 [SkySpire.java](../../paper/qideng/cloud/src/main/java/org/qiandengji/hudpilot/SkySpire.java)，在 `SkyCourt` 中保留战斗主循环与私有粒子/音效展示并补齐星幕破盾反击击杀返回保护；<br>2. **6 类 T3/T4 武器与防具特质全部落地**：实装 `震荡重锋`、`星芒连星`（长枪破甲/轻弩返还战技冷却）、`星轨回响`、`护壁生辉`、`遁影披风`、`星幕护盾` 普通与`（强）`两阶（共 12 档特质）及全部 8 枚战术符文规则；<br>3. **全套复验全部通过**：`verify.py`（`5` 归档、`36` 文档全绿）、`build.py pilot-check --cache paper/qideng/.lab`（`HUBSTORE_12TABLE_TESTS_PASSED`、`CONTENT_AND_EQUIPMENT_TESTS_PASSED`、`16` Pilot 源码编译 `PASS`）、`SkyCombatRules.main`（`SKY_COMBAT_RULES_TESTS_PASSED`）、`SkyUiCards.main`（`SKY_UI_CARDS_LAYOUT_PASSED`）、`cloud/it.py --accept-eula`（`80` 项 `PASS`、`0` `/ERROR]`、`4,340,588/4,340,588` 格零失配、`96` 方块实体、`4` 幅画作一致）及 `player_journey_test.py --accept-eula`（`18` 项 `PASS` 覆盖 Steps `1`–`12` 含钻石原子回收 `+420`、`t3_greatsword` `✦震荡` 与 `rune_gale_step` `1.7s` 及 `sky.db` 落盘、`ALL REAL-PLAYER JOURNEY CHECKS PASSED`、`0` `/ERROR]`）。 | 1. 在安装 `QidengSociety` 并开启 `/folk pack` 后用真实图形客户端完成 `Painted`/`Desk`/`Glaze` 卡面、3D 特效与全符文/T3-T4 特质目视验收；<br>2. PR `#707` 保持 Draft，待目视验收通过后转 Ready，视线上数据推进 Phase D-3。 |
| **Phase D-3 · 配装分享码、荣誉双榜与圣塔二幕「星冕深层」**（2026-12-16） | macOS arm64 + JDK `25.0.5.1+2`、Python `3.12.16`、Paper `26.3 #277`、协议 `777`（基于 `f6678c1d`，`qd20a` `69c83f4a` 之上，零新表膨胀）；产出 `qideng-cloud.jar` SHA-256 `19a0b6f6724f5d98b7c6a2ded64f652a2064031c83ef06b1a48c13a1c1d4e7e8` | 1. **10 位配装分享码与零白嫖导入**（[SkySocial.java](../../paper/qideng/cloud/src/main/java/org/qiandengji/hudpilot/SkySocial.java) / [SkyMenus.java](../../paper/qideng/cloud/src/main/java/org/qiandengji/hudpilot/SkyMenus.java)）：复用 `strategy_share_codes` 实现 `/sky build`（`share` / `import`）10 位分享码与 `equipUnlockedBuild` 个人解锁校验，严格阻止未解锁玩家白嫖 T3/T4 装备；<br>2. **云城荣誉双榜**（[HubStore.java](../../paper/integrations/qiandeng-hud-pilot/src/HubStore.java) / [SkyUiCards.java](../../paper/qideng/cloud/src/main/java/org/qiandengji/hudpilot/SkyUiCards.java)）：新增只读 `listTopElo` / `listTopCodex` 与 `/sky board [elo\|act1\|act2]` 双态榜单（`Painted.LOADED` 下渲染 `Desk(5)`，未开包零位图泄漏回退原生 `Dialog`）；<br>3. **西北星环圣塔 Act 2「星冕深层」**（[SkySpire.java](../../paper/qideng/cloud/src/main/java/org/qiandengji/hudpilot/SkySpire.java) / [SkyCombatRules.java](../../paper/qideng/cloud/src/main/java/org/qiandengji/hudpilot/SkyCombatRules.java) / `SkyCourt.java`）：实装 `BULWARK`（铁壁）、`HASTE`（疾星）、`FRENZY`（狂澜）三波词缀、`210s` 时限与 `+75c/+15t/+28elo` 结算，记录 `act2_solo` 与 `SPIRE_ACT2`；<br>4. **全套复验全部通过**：`verify.py`（`5` 归档、`36` 文档全绿）、`build.py pilot-check`（`HUBSTORE_12TABLE_TESTS_PASSED` 含只读双榜排序测试、`CONTENT_AND_EQUIPMENT_TESTS_PASSED`、`16` Pilot 源码编译 `PASS`）、`SkyCombatRules.main`（`SKY_COMBAT_RULES_TESTS_PASSED`）、`SkySocial.main`（`SKY_SOCIAL_TESTS_PASSED`）、`SkyUiCards.main`（`SKY_UI_CARDS_LAYOUT_PASSED`）、`cloud/it.py --accept-eula`（`80` 项 `PASS`、`0` `/ERROR]`、`4,340,588/4,340,588` 格零失配、`96` 方块实体、`4` 幅画作一致）及 `player_journey_test.py --accept-eula`（`21` 项 `PASS` 覆盖 Steps `1`–`13` 含 `/sky build`、`QdOther` 防白嫖、圣塔二幕与 `/sky board` 及 `sky.db` 落盘、`ALL REAL-PLAYER JOURNEY CHECKS PASSED`、`0` `/ERROR]`）。 | 1. 在安装 `QidengSociety` 并开启 `/folk pack` 后用真实图形客户端完成 `Painted`/`Desk`/`Glaze`（含 `showHonorBoard`）卡面与全词缀手感目视验收；<br>2. PR `#707` 保持 Draft 待图形客户端复查后转 Ready，后续按需推进 Phase E。 |
| **Phase E-1 · `qd21a` 上游合入、个人庭院体验装防越界与 `/sky duel` 公平 1v1**（2026-12-16） | macOS arm64 + JDK `25.0.5.1+2`、Python `3.12.16`、Paper `26.3 #277`、协议 `777`（合入上游 `origin/feat/qideng-pure-paper-26.3` `7a05a2c9` / `qd21a` 个人庭院与访问码）；产出 `qideng-cloud.jar` SHA-256 `6e61f34caf767b0086b7c5106fe45103ad40ebc5c2ad91413b739a0950fa79e3` | 1. **个人庭院体验装防越界**：[SkyGear.java](../../paper/qideng/cloud/src/main/java/org/qiandengji/hudpilot/SkyGear.java) 的 `commandGuard` 新增 `house`/`家园`/`backhome`/`回家` 拦截，阻断临时体验装期间传送进入个人庭院或污染跨维背包；<br>2. **东斗技场同台 1v1 公平约战**：新增 [SkyDuel.java](../../paper/qideng/cloud/src/main/java/org/qiandengji/hudpilot/SkyDuel.java) 并由 [SkyCourt.java](../../paper/qideng/cloud/src/main/java/org/qiandengji/hudpilot/SkyCourt.java) / [SkyCity.java](../../paper/qideng/cloud/src/main/java/org/qiandengji/hudpilot/SkyCity.java) 接入 `/sky duel <player\|accept\|decline\|leave>` 与互斥锁（`0.70×` PvP 伤害缩放、`8` 向垫步闪避、`30s` 邀请、`90s` 对战限时、`+15/-8` 同日防刷分 ELO、每日首胜 `+30c/+5t`、零新表复用 `arena_matches` `PVP_DUEL` 与 `sky.db` 战报）；<br>3. **全套复验全部通过**：`verify.py`（`5` 归档、`36` 文档全绿）、`build.py pilot-check`（`HUBSTORE_12TABLE_TESTS_PASSED`、`CONTENT_AND_EQUIPMENT_TESTS_PASSED`、`16` Pilot 源码编译 `PASS`）、`SkyDuel.main`（`SKY_DUEL_TESTS_PASSED`）等离线单测、`cloud/it.py --accept-eula`（`80` 项 `PASS`、`0` `/ERROR]`、`QidengCommons 0.4.0` 个人庭院共存就绪、`4,340,588/4,340,588` 格零失配、`96` 方块实体与 `4` 幅画作一致）及 `player_journey_test.py --accept-eula`（`22` 项 `PASS` 覆盖 Steps `1`–`14` 含 `/sky duel` `QdCity` vs `QdOther` 1v1 KO `+30c`、`/house` 拦截、双人洁净还原与 `PVP_DUEL` 落盘、`ALL REAL-PLAYER JOURNEY CHECKS PASSED`、`0` `/ERROR]`）。 | 1. 使用两台真实图形客户端在东斗技场联机目视验收 `/sky duel` 近战/远程技能与 `3D` 特效对抗手感；<br>2. PR `#707` 保持 Draft 待真机复查后转 Ready。 |
