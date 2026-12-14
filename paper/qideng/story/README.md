# 第七盏灯不亮 · BetonQuest 实机复核

在 `paper/qideng` 使用 JDK 25 和 Python 3.10+。同意 [Minecraft EULA](https://aka.ms/MinecraftEULA) 后运行以下命令。可选 `--cache <目录>` 复用已校验下载。

```sh
python -B story/replay.py --accept-eula
```

脚本启动一台新的 [本机回环服](../core/it/lab.py)，只装 QidengCore 和 [BetonQuest 3.3.0](https://modrinth.com/plugin/betonquest/version/GevYWxIb)。副本直接取自[原创剧情样包](../examples/quest/README.md)，不改剧情文件。关闭 BetonQuest 自动更新、bStats 和 FastStats。校验插件 SHA-256 后才安装，首次下载仍需网络。测试目录存放合成存档和原始日志，不要提交。

## 操作与断言

1. 控制台发出 `bq reload`，核对实际注册的动作、条件、对话、物品和菜单。6 名非管理员测试玩家同时进入原版协议 777。每人发出 `/qdlamp`，核对菜单标题和书名，使用服务端给出的窗口和状态编号左键点击槽位 4。
2. 沿两条路线先空背包进入。只应有退出选项。关闭后每人各给 1 面包、1 线，四名普通结局玩家另得 1 纸，再次打开原菜单。根据本次服务端发给当前玩家的可点击指令作答，不写任务进度。
3. 各自经历点灯纠错、核对航图、六灯引航和公会听证。仅听一份证词时，即使物品齐全也不能选择轮值。先后在立航牌和个人守夜的确认页返回，只有选择轮值者补听第二份证言。二人缺纸时仍不可轮值，合书、断开、原身份重连后补给 1 纸，从公会听证处继续。
4. 核对各玩家收到的终章文字和背包内三种物品。正常停服后只读 SQLite，按玩家 UUID 和当前档案关联核对全部剧情标签。同一世界重新启动，让原玩家再次打开书，核对个人终章和标签集合未改变。

| 终章 | 茶摊 | 码头 | 结局标签 |
|---|---|---|---|
| 人人识路 | QdTea | QdOther | `end_posted` |
| 一人一灯 | QdNear | QdFar | `end_steward` |
| 七家夜饭 | QdCity | QdGrowth | `end_together` |

普通路线应有起点、首份证言、靠岸和唯一结局四个标签，轮值另有一份证言，合计 26 条。测试读取协议数据，不能证明图形界面排版、真人操作感受、真实居民见闻或奖励联动。
