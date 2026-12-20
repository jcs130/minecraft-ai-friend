# QiandengHudPilot (v0.9.0)

> **栖灯联合开发分支 `feat/qideng-pure-paper-26.3`** 使用 [QidengSky 实例入口及依赖矩阵](../../qideng/cloud/README.md)。从 `paper/qideng` 执行 `python -B build.py pilot-check` 编译全部原型源码并运行本地测试。原型单世界入口默认关闭，禁止与栖灯同时启用。下面保留的是 1.21.1 原型说明和历史验收，旧资源包、命令和 MCP 服务均未在栖灯开放。

零客户端 Mod 的 Paper `1.21.1` 星轨 HUD、3D `ItemDisplay` 战斗特效、「云城罗盘」全闭环交互与伴侣 MCP 桥接插件，配套全功能对等的原生/基岩 `FALLBACK` 降级通道与 11 表 SQLite WAL 持久化。

## 目录结构

| 路径 | 说明 |
| --- | --- |
| `src/QiandengHudPlugin.java` | 插件主入口、玩家实时 HUD、双情境底栏、右上角目标追踪条、3 标签「云城罗盘」菜单、3D 全息终端与资源包 HTTP 分发 |
| `src/HubWorldController.java` | 主城地标与 NPC 生成、FTUE 引导、每日 3 选 2 委托板、观星祈愿、`/hub` 传送与空岛边界守护 |
| `src/HubGameplayMenus.java` | 巴顿铁匠工坊 GUI（16 武器/12 防具/8 符文/+1~+5 强化/整修/回收）、苏璃茶馆与实物消耗品喂食、东斗技场 4 守卫 1v1 擂台与 8 区快捷传送 |
| `src/HubStore.java` | 线程安全 11 表 SQLite WAL 存储（档案、5 副业、委托、原子经济账本、待领邮箱、交易行、图鉴、擂台战报、分享码与 MCP 令牌） |
| `src/HubConfig.java` | 可热重载的世界、出生点、斗技场边界、交互地标、资源包端口与 MCP 配对配置管理 |
| `src/ContentRegistry.java` | 驱动 `content.yml` 的只读目录（18 种材料、16 把武器、12 套防具、8 枚符文、8 种茶点消耗品、5 级强化、16 份委托模板） |
| `src/EquipmentEngine.java` | PDC 装备与消耗品铸造、武器特质/符文铭刻/强化重算、实战软耐久磨损与一键整修 |
| `src/SafeDeliveryService.java` | 满包防吞 Pending Inbox 安全投递、`RECOVERY_COMPASS` 防误丢保护与一次性 SHA-256 `/recycle` 原子回收 |
| `src/CloudMcpServer.java` | 回环只读 Streamable HTTP JSON-RPC 2.0 伴侣 MCP 桥接（5 分钟短码配对、SHA-256 Bearer 鉴权、Origin 拦截与游戏内二次确认） |
| `src/MyCliCommand.java` | 玩家与 AI Agent 同源只读查询指令（`/mycli ... [--json]`，带节流保护） |
| `src/HudPackGenerator.java` | 纯 Java 4D RGBA Median-Cut 资源包生成器（输出 `< 512 KB` `qiandeng-hud.zip`，含核心着色器 `rendertype_text.vsh` 与像素字库） |
| `src/VfxPackBuilder.java` | 34 个 3D `ItemDisplay` 曲面几何模型与程序化纹理/流光动画（挂载于 `minecraft:echo_shard`） |
| `src/VfxDirector.java` | 四系武器技能与平 A 刀光、盾反星盾、命中星芒及 `SERENE/COMPACT/FULL/OFF` 档位编排 |
| `src/CombatEngine.java` | 四系武器数值原型、测伤木桩、`TargetSnapshot` 5s 滑动 `DPS` 统计、闪避/盾反、技能触发与耐久结算 |
| `src/WeaponArchetype.java` | 武器原型参数（重剑/长枪/星光法杖/连发手弩）与面板快照计算 |
| `src/PacketBridge.java` | `PacketEvents` 协议桥接（编译期依赖，运行时为 `softdepend`），用于屏蔽原版 `DAMAGE_INDICATOR` 与法杖雪球实体发包 |
| `config.yml` | 服务端世界、NPC/台座坐标、资源包 HTTP 与本地 MCP 端口默认配置 |
| `content.yml` | 数据驱动的材料、武器、防具、符文、茶点、强化与委托目录 |
| `mythicmobs/` | 示例 MythicMobs 怪物与技能配置（`qiandeng_mobs.yml`、`qiandeng_skills.yml`） |
| `plugin.yml` | Paper 插件清单（`api-version: '1.21'`，`softdepend: [packetevents, MythicMobs, floodgate]`） |
| `build.sh` | 便携构建脚本（纯源码仓库默认不提交 `.jar`/`.zip` 构建产物及 `.db` 数据文件） |

## 依赖与构建

- **编译要求**：JDK 21、`Paper 1.21.1` 服务端依赖 JAR（`PAPER_SERVER_DIR` 或 `PAPER_CLASSPATH`，含 Paper 附带的 SQLite JDBC 驱动）以及 `PacketEvents` Spigot API JAR（`PACKETEVENTS_JAR` 或位于 `$PAPER_SERVER_DIR/plugins/packetevents*.jar`）。
- **运行时软依赖**：`packetevents`、`MythicMobs`、`floodgate`（未安装时仅关闭对应可选协议拦截、演武召唤或基岩识别，不影响主城闭环与 HUD 降级展示）。

```sh
cd paper/integrations/qiandeng-hud-pilot
chmod +x build.sh
PAPER_SERVER_DIR=/path/to/paper-server \
PACKETEVENTS_JAR=/path/to/packetevents-spigot.jar \
./build.sh
```

默认输出至 `./build/qiandeng-hud.zip`（自动校验体积 `< 524,288 bytes`）与 `./build/QiandengHudPilot.jar`。可通过 `OUT_DIR` 指定其他输出路径。

## 运行配置与存储

- **持久化数据库**：启用后在插件数据目录生成 `cloud-city.db`（SQLite WAL 模式）；支持通过 `/hub reload` 热重载 `config.yml` 与 `content.yml`。
- **云端伴侣 MCP 桥接**：默认仅绑定回环地址 `127.0.0.1:25975`（见 `config.yml` 中 `mcp` 段）；玩家需先通过 `/hub pair` 获取一次性 5 分钟短码，写入配置提案后必须在游戏内通过 `/hub confirm-proposal` 确认方可生效。

## 指令速览

- `/hud <demo|mode|menu|bless|event|holo|cast|style|pack>`：切换实时/演示 HUD、打开 3 标签「云城罗盘」菜单、切换观星赐福与微事件胶囊、切换 `CORNER/FALLBACK` 模式及 3D 全息终端。
- `/combat <kit|equip|dummy|cast|combo|dodge|parrydemo|spar|showcase|serenedemo|vfx|clear>`：领取四系试挥套装、部署测伤木桩、演练武器战技与三段连击、切换特效清晰度（`serene|compact|full|off`）。
- `/hub <status|commissions|stargaze|warp|forge|tea|arena|inbox|pair|confirm-proposal|revoke|share-code|repair|enhance|mint|ftue|landmarks|reload|set-landmark|set-spawn|respawn-npcs|reset-ftue>`：主城快捷传送、工坊/茶馆/斗技场 GUI、MCP 配对/确认/吊销及管理员地标维护。
- `/spawn [玩家]`：返回中心星泉广场。
- `/inbox`：打开满包防吞待领邮箱（Pending Inbox）。
- `/recycle [quote|confirm <quoteId>]`：一次性 `quoteId` 原子安全回收主背包多余物品。
- `/mycli <status|commissions|professions|inbox|companion|landmarks|catalog|changelog> [--json]`：真人与 AI Agent 同源只读状态查询。

## 关联策划文档

- [总策划与系统架构](../../../docs/cloud-city/SERVER-MASTER-DESIGN.md)
- [日常体验与核心机制细案](../../../docs/cloud-city/DAILY-EXPERIENCE-AND-MECHANICS.md)
- [Phase 1–2 内容配表与 FTUE 脚本](../../../docs/cloud-city/CONTENT-TABLES-AND-FTUE.md)
- [千灯云城浮岛主城资产](../../../assets/cloud-city/README.md)
