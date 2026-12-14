# P4 剧情实机记录 · 第七盏灯不亮

2026-12-14 · 重放代码 `5e66cb163fce0d7c14e25763cd64c8cb3e660238`。Windows 11 x64，Temurin 25.0.5+8，CPython 3.12.14，Paper 26.3 #277 STABLE。全新回环离线服，JVM 512 MiB 至 2 GiB。6 名合成协议玩家，无管理员权限。独立验收尚待另一台电脑复核。

在 `paper/qideng` 下按[复核步骤](../story/README.md)执行 `python -B story/replay.py --accept-eula`。脚本调用 `build.py` 编译同场核心。下表为加测缺纸和重连的第二轮输入文件及运行目录 SHA-256。

| 文件 | SHA-256 |
|---|---|
| QidengCore 0.2.0 | `3f2eb065c061f8c17b5e3897e515df5d717fb13dcce5f5eb16b9a0f116ef7fbb` |
| [BetonQuest 3.3.0](https://modrinth.com/plugin/betonquest/version/GevYWxIb) | `b4bd53d9c04138cd7a4b245c22b4dcccee162b52939a2cc5702563869584d508` |
| 原样包 lamp.yml | `248c2790cc65bb3d577f6422a3b135ed0f285b4784c1d401367a37ef33e861a9` |
| 原样包 package.yml | `21a52ac983c53a69f8ac7b0e4a173b4ad7e313ba76f9a3e715816bdf33627b4c` |
| 插件自动写入版号后的测试副本 package.yml | `3598ea9a8a63da3dd5a02a7144db00a62193e8d11f14e232b175b05873f6eaaa` |
| story/replay.py | `cf17c701b2659df9dae2af53e78cf8a77bbbebfad6e6b6478b6acf15c5e7c76a` |

本机样包在新增 .gitattributes 前已检出，表中两份原样包使用 CRLF。干净检出使用 LF 时，lamp.yml 为 `9b4dde2a2f2ce8be0206f6f72120f861eb3137e125fccee2324e6d959a39366f`，package.yml 为 `cf130b9ba6d6819504b99395f4e4200278ac3a5ab8a6397e29d3265c29c62401`。

原始插件下载后先比对 Modrinth 版本元数据的 SHA-512，复跑脚本锁定上述 SHA-256。关闭插件自动更新、FastStats、bStats。剧情逻辑仅由 BetonQuest 样包执行。同场核心与 P1 代码提交的产物摘要相同。

| 检查 | 期望与实测 | 判定 |
|---|---|---|
| 样包与菜单 | 原始配置直接复制。BetonQuest 自动在测试副本 package.yml 写入 `3.2.0-QUEST-2` 格式版本，lamp.yml 字节不变。启动及 `bq reload` 确认 1 个包、9 动作、11 条件、1 对话、4 物品、1 菜单、1 菜单项。6 名玩家实际发出 `/qdlamp`、左击书并按收件人的动态选项作答 | 通过 |
| 条件与反悔 | 空包仅能退出，取得物品后各自恢复。误点七灯收到提醒，核对航图、六灯归航后两种确认页都能反悔。一份证言加齐物品仍不能轮值 | 通过 |
| 缺纸与重连 | 2 人取得两份证言后缺纸仍不能轮值。合上书、断开、以同一身份重连并各补 1 纸，恢复公会听证并允许轮值 | 通过 |
| 两起点三结局 | 从茶摊和码头各走到《人人识路》《一人一灯》《七家夜饭》。六名玩家各收到自己的终章。逐人核对背包，面包、线、纸各 1，共 18 件 | 6/6 通过 |
| 标签与跨玩家隔离 | 停服后只读 SQLite，个人路线、证词、靠岸、结局共 26 条完全匹配，每人恰好一个结局。重启后 6 人打开原书回看本人结局，第二次停服后 26 条仍完全匹配 | 通过 |

未用管理动作直接写标签。未测试图形客户端的呈现、真人操作、奖励系统或居民剧情联动。协议夹具在首次位置确认时有移动过快警告，仍完成所有交互。世界和原始日志只保留在本机。
