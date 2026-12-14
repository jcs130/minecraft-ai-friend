# 灯河驿路 · 生存世界

从 [栖灯云城](../README.md) 的空白测试目录开始。不要在已有地图中热插拔地形或结构生成器。默认种子为 `2603277`。打开 [离线导览](guide.html) 可选择目的地、查看入口坐标和从原点出发的步行路线。可下载 HTML 后离线打开。

## 从原点出发

输入 `/trail` 查看所在地附近的酒馆、集市和遗迹。细查用 `/trail home`、`/trail hall`、`/trail tower`，也可以查询 `inn`、`market` 和 `vault`。数字按 X、Z 排列，北行时 Z 减小。三座地下城要从南门下楼。

| 城镇 | X | 集市 Z 18 | 酒馆 Z −16 | 地标 Z −55 | 地下城 Z −134 |
|---|---:|---|---|---|---|
| 中式 | 0 | 云津里 | 归帆居 | 听潮书院 | 潮汐水宫 |
| 日式 | −112 | 杉岚宿 | 松烟客栈 | 山灯神社 | 琥珀熔坊 |
| 欧式 | 112 | 白石镇 | 铜壶酒馆 | 暮钟堂 | 紫曜星库 |

- 沿东西向的五格驿路跨河。去北山可从城镇之间的两条山路绕上去，沿途有两座断烽台。入夜靠近会遇到两名游魂，每处冷却 5 分钟。
- 每个村落有五间工坊。正常右键打开交易，用一颗绿宝石换一件当地特产，每次库存四件。保留原版配方。原版可能释放职业方块记忆，工坊另按游戏日给特产补货，要求店主和工作站仍在、玩家靠近且交易菜单关闭。补货不累积。插件不承诺每个原版职业都按固定日程补货。
- 在启用店主对话的实例中，双手空着，四格内潜行右键问候，再聊一次听手艺故事。交谈只发给本人。详见[居民](../residents/README.md)。`/qdlamp` 打开南桥夜航簿。语音玩家可以用 `/qdvoice on` 自愿接收[居民提示音](../voice/README.md)。
- 生存玩家进入地下空间才触发首领与两名随从。潮汐司祭、琥珀炉主和紫曜织梦者分别奖励鹦鹉螺壳、烈焰棒和末影珍珠。离场会清理，冷却从生成起算 15 分钟。冷却和店主登记跨重启保留。多人共享同一处遭遇。
- 出生区 X −146 至 146、Z −161 至 57、Y ≥ 45 有基础防拆建、爆炸、火灾和流体边界保护。向南走到 Z 58 可以开始建造。未提供外围领地、容器私锁或完整防破坏系统。管理员绕过普通拆建需 `qideng.frontier.build`。

## 实现和复核

[地形包 Terralith 2.6.5](https://modrinth.com/datapack/terralith/version/fqnsIp6d) 和 [结构包 Dungeons and Taverns 6.2.0](https://modrinth.com/datapack/dungeons-and-taverns/version/oEMI4EMf) 在首次建图前安装，下载摘要见 [world.py](world.py)。两者与自研的 Paper 插件 QidengFrontier 分开安装。玩家无需装世界生成模组。

插件要求明确的启用标记、主世界名与种子。仅在新生成的区块中按 [BlockPopulator](https://jd.papermc.io/paper/26.3/org/bukkit/generator/BlockPopulator.html) 和 LimitedRegion 写入当前区块所属的部分。每个 1152 格的区域有一个聚落群，外围随机偏移并轮换风格。每个聚落群内部有驿路，群与群之间保留野外地形。工作站在附近有人且区块已加载时由主线程启用。店主登记写入 workers.db，缺失实体不会自动复制。世界、插件数据与冷却文件必须作为同一批存档备份。

以下命令在 `paper/qideng` 下执行，需要 JDK 25、Python 3.10+，仅在接受 [Minecraft EULA](https://aka.ms/MinecraftEULA) 后运行。脚本各自新建临时世界、回环端口、合成玩家与白名单，完成后正常关服。不会操作常驻实例。

```sh
python -B frontier/replay.py --accept-eula
python -B residents/shop_replay.py --accept-eula
```

管理员可运行 `/trail status`。用于几何检查与模拟售罄的 audit 仅限回环实验服控制台。独立复核者应同时检查两次启动日志和[记录](../reports/FRONTIER.md)，区分服务端几何检查、协议实测、真人游玩和跨网联机。
