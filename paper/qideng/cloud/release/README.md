# 千灯纪 · 栖灯云城 Paper 26.3 · qd10 开发预发布

相对 [qd9](https://github.com/jcs130/minecraft-ai-friend/releases/tag/qideng-paper-26.3-qd9)，更新 QidengAgents 0.1.3、QidengFrontier 0.3.2、QidengSociety 0.3.1、QidengVoice 0.5.2 和 QidengSkyVoice 0.2.1。登记店主答话后会停留约三秒。普通玩家仍用 `/partner` 邀请伙伴，托管问答另外授权，默认无托管账号。接入本机语音后，允许收听才预载合成，允许私聊才预载识别。匹配六个千灯纪音色，未附带模型、声音样本或运行环境。

面向 `feat/qideng-pure-paper-26.3` 的独立栖灯实例。客户端可直接用原版 Java 26.3 进入。服务端以 Paper 26.3 #277、JDK 25 和独立账号验证组合测试。

- [栖灯插件更新包](qideng-paper-26.3-qd10.zip) 内含十三个栖灯插件、自研项目许可、编解码库许可、使用说明与 SHA-256 清单。
- [灯河百相衣装包](qideng-folk-26.3.zip) 供 34 位居民使用。用 `/folk pack` 申请，`/folk pack off` 卸下。接受后客户端从 GitHub 获取。拒绝仍可交谈与交易。
- [浮岛可选资源包](qideng-sky-26.3.zip) 仅供 Java 26.3。含三个菜单图标和 34 个特效模型。进岛用 `/sky pack` 下载，`/sky pack preview` 查看，`/sky pack off` 关闭。未加载时沿用原版图标。
- [外部文件摘要](SHA256SUMS) 用于下载后校验。

## 玩法

输入 `/ysm` 查看[栖灯行装](../../wardrobe/README.md)。使用匹配的 [ModernYSM Fabric 26.3](https://github.com/hongshaoluobotou/ModernYSM/releases/tag/2.6.6.6-5) 并登录后，用 `/ysm on` 同意切换到本服目录。`/ysm wear jade` 换竹雨，`/ysm residents off` 只关居民立体外观，`/ysm off` 关闭并收起行装。普通客户端可自选供朋友观看，自己仍看普通外观。Windows 隐藏窗口实测曾在卸载资源包或退出时异常结束，原因未定。遇到异常时可保持 `/ysm off` 并用普通皮肤。

登录后输入 `/folk` 打开[灯河百相](../../society/README.md)。走近居民输入 `/folk near`，在原版对话框里发问。用 `/folk news` 看街坊往来，`/folk memory` 看自己的记录，`/folk forget 闻潮` 二次确认后只清除这一位的记录，`/folk forget` 清除全部。商人仍可普通右键交易。若用双手空着的潜行右键问候，答复后松开潜行再右键即可看货。`/partner` 进入[个人伙伴](../../agents/README.md)菜单，启用跟随、照护和语音分别由本人选择。

用 `/workshop go` 到[百工渡](../../workshop/README.md)。潜行右键七位工匠，右键木桶查看公仓。等队员收到装备和药箭，到铜钟旁用 `/workshop drill`。

用 `/sky` 登岛，`/sky warp` 找地标，潜行右键角色或输入 `/sky talk`。六位角色按本地规则给出个人指引，记住上次谈过的服务。装有匹配版本 Simple Voice Chat 的玩家退出语音小组，靠近并看向角色，用 `/qdvoice on` 开启收听，再用 `/qdvoice talk` 选择本机识别，`/qdvoice stop` 结束私聊。仅文字玩法也能使用全部业务菜单。`/skin help` 查看自选正版签名皮肤的操作。

## 更新已有栖灯服

1. 只在独立栖灯目录使用。确认无人在线，正常停服并备份世界、插件和数据库，再逐项核对包内 SHA-256 和原有依赖。
2. 将包内 plugins 下的十三个插件装入栖灯实例。新码头默认关闭。仅在已完成 Frontier 主城建设、确认东桥南侧空地可用后，在 `plugins/QidengWorkshop/config.yml` 写两行 `enabled: true` 与 `world: qideng`。保留原有配置、账号、玩家数据、维度标记和账本。启动后检查 `SKY ready=true`、`agents=6`、`pack=optional` 以及 `YARD ready=true`。旧权限组仅补齐缺少的语音发言与收听权限。
3. 检查 `FOLK ready=true cast=34`、`Agent services ready` 和 `WARDROBE ready=true outfits=43`。镇民活动与商人登记依赖已配置的 Residents 与 Frontier。发行包采用本地规则。只在已备好本机模型的实例按[接入说明](../../society/README.md)设置 `local-model: true`。默认不绑定任何托管账号。控制器源码、[可选 Cortico World](../../agents/CORTICO.md)及 SDK 单独管理。
4. 外部依赖沿用 AuthMe 6.0.1、LuckPerms 5.5.95、HuskHomes 4.11.2、GSit 3.9.0、BetonQuest 3.3.0、PacketEvents 2.15.1 与 Simple Voice Chat 2.6.25。未捆绑 Paper、Minecraft、第三方插件、世界、账号、密钥、语音模型或解释器。不要仅靠本包创建离线公网服。

从头复核请阅读[分支入口](../../README.md)、[验收流程](../../ACCEPTANCE.md)、[语音环境](../../skyvoice/README.md)与[运行记录](../../reports/QD10.md)。要复建更新包，先构建十三个对应模块，行装需使用 `python -B wardrobe/assemble.py --cache .lab`，再从 paper/qideng 运行 `python -B cloud/release/bundle.py`，输出到 cloud/build。
