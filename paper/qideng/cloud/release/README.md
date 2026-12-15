# 千灯纪 · 栖灯云城 Paper 26.3 · qd5 开发预发布

相对 [qd4](https://github.com/jcs130/minecraft-ai-friend/releases/tag/qideng-paper-26.3-qd4)，增加 QidengWorkshop 0.1.0，更新 QidengCommons 0.1.2、QidengResidents 0.3.1、QidengVoice 0.4.1 和 QidengSkyVoice 0.1.2。保留六个原有居民的本机定制音色选择。新增[居民和伙伴接口](../../reports/BINDING.md)，完整托管玩家控制器另行集成。

面向 `feat/qideng-pure-paper-26.3` 的独立栖灯实例。客户端可直接用原版 Java 26.3 进入。服务端以 Paper 26.3 #277、JDK 25 和独立账号验证组合测试。

- [栖灯插件更新包](qideng-paper-26.3-qd5.zip) 内含十个栖灯插件、MIT 许可、使用说明与 SHA-256 清单。
- [可选资源包](qideng-sky-26.3.zip) 仅供 Java 26.3。含三个菜单图标和 34 个特效模型。进岛用 `/sky pack` 下载，`/sky pack preview` 查看，`/sky pack off` 关闭。未加载时沿用原版图标。
- [外部文件摘要](SHA256SUMS) 用于下载后校验。

## 玩法

登录后用 `/workshop go` 到[百工渡](../../workshop/README.md)。潜行右键七位工匠，右键木桶查看公仓。等队员收到装备和药箭，到铜钟旁用 `/workshop drill`。

用 `/sky` 登岛，`/sky warp` 找地标，潜行右键角色或输入 `/sky talk`。六位角色按本地规则给出个人指引，记住上次谈过的服务。装有匹配版本 Simple Voice Chat 的玩家在岛上退出语音小组，用 `/qdvoice on` 开启收听，再用 `/qdvoice talk` 选择本机识别，`/qdvoice stop` 结束私聊。仅文字玩法也能使用全部业务菜单。`/skin help` 查看自选正版签名皮肤的操作。

## 更新已有栖灯服

1. 只在独立栖灯目录使用。确认无人在线，正常停服并备份世界、插件和数据库，再逐项核对包内 SHA-256 和原有依赖。
2. 将包内 plugins 下的十个插件装入栖灯实例。新码头默认关闭。仅在已完成 Frontier 主城建设、确认东桥南侧空地可用后，在 `plugins/QidengWorkshop/config.yml` 写两行 `enabled: true` 与 `world: qideng`。保留原有配置、账号、玩家数据、维度标记和账本。启动后检查 `SKY ready=true`、`agents=6`、`pack=optional` 以及 `YARD ready=true`。旧权限组仅补齐缺少的语音发言与收听权限。
3. 外部依赖沿用 AuthMe 6.0.1、LuckPerms 5.5.95、HuskHomes 4.11.2、GSit 3.9.0、BetonQuest 3.3.0、PacketEvents 2.15.1 与 Simple Voice Chat 2.6.25。未捆绑 Paper、Minecraft、第三方插件、世界、账号、密钥、语音模型或解释器。不要仅靠本包创建离线公网服。

从头复核请阅读[分支入口](../../README.md)、[验收流程](../../ACCEPTANCE.md)、[语音环境](../../skyvoice/README.md)与[运行记录](../../reports/SKY-AGENTS.md)。要复建更新包，先构建十个对应模块，再从 paper/qideng 运行 `python -B cloud/release/bundle.py`，输出到 cloud/build。
