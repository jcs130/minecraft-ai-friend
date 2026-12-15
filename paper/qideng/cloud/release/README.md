# 千灯纪 · 栖灯云城 Paper 26.3 · qd13 开发预发布

相对 [qd12](https://github.com/jcs130/minecraft-ai-friend/releases/tag/qideng-paper-26.3-qd12)，这次更新[托管玩家](../../agents/README.md)和配套的 [Cortico World](../../agents/CORTICO.md) 到 0.1.5。首次登录稍后确认出生坐标。会合只重查原先约好的方向与落点。店主挪步时，先认准原角色、实体与代次，走近后重新观察，再用普通交互开货单。换人、看不见或没有路就停下。

已有 qd12 的服主可按需单独更新托管端。服务端 QidengAgents 只有插件版本标记改变，Java 类、默认配置、协议和权限保持一致。仅更新服务端不能改变托管客户端的行为。其余十二个栖灯插件与三个客户端包沿用 qd12。个人伙伴仍由本人邀请，默认没有托管账号。

三镇一渡和浮空岛共 40 位居民可查阅、交谈与单独清除记忆。岛上居民可以指路、写信并分句朗读。仅在服主开启本机推理时使用语言模型。账号、世界、经济与六套定制音色留在各自实例。

面向 `feat/qideng-pure-paper-26.3` 的独立栖灯实例。客户端可直接用原版 Java 26.3 进入。服务端以 Paper 26.3 #277、JDK 25 和独立账号验证组合测试。

- [栖灯插件更新包](qideng-paper-26.3-qd13.zip) 内含十三个栖灯插件、自研项目许可、编解码库许可、使用说明与 SHA-256 清单。
- [灯河百相衣装包](qideng-folk-26.3.zip) 供 34 位居民使用。用 `/folk pack` 申请，`/folk pack off` 卸下。接受后客户端从 GitHub 获取。拒绝仍可交谈与交易。
- [浮岛可选资源包](qideng-sky-26.3.zip) 仅供 Java 26.3。含三个菜单图标和 34 个特效模型。进岛用 `/sky pack` 下载，`/sky pack preview` 查看，`/sky pack off` 关闭。未加载时沿用原版图标。
- [灯河百相离线图鉴](qideng-lookbook-26.3.zip) 解压后用浏览器打开 `qideng-lookbook.html`，含 40 位居民与 3 套个人衣装。无需登录或联网。请勿将图鉴放进服务端插件或客户端资源包目录。
- [Cortico World 0.1.5](cortico-world-qideng-0.1.5.tgz) 是可选的服主机扩展。保持在服务端插件目录之外。按[接入说明](../../agents/CORTICO.md)准备本机 SDK、独立普通账号和授权。未绑定时不会自动登录。包内只有已核对的源文件和说明。
- [外部文件摘要](SHA256SUMS) 用于下载后校验。

## 玩法

输入 `/ysm` 查看[栖灯行装](../../wardrobe/README.md)。使用匹配的 [ModernYSM Fabric 26.3](https://github.com/hongshaoluobotou/ModernYSM/releases/tag/2.6.6.6-5) 并登录后，用 `/ysm on` 同意切换到本服目录。`/ysm wear jade` 换竹雨，`/ysm residents off` 只关居民立体外观，`/ysm off` 关闭并收起行装。普通客户端可自选供朋友观看，自己仍看普通外观。Windows 隐藏窗口实测曾在卸载资源包或退出时异常结束，原因未定。遇到异常时可保持 `/ysm off` 并用普通皮肤。

登录后输入 `/folk` 打开[灯河百相](../../society/README.md)。走近居民输入 `/folk near`，在原版对话框里发问。用 `/folk news` 看街坊往来，`/folk memory` 看自己的记录，`/folk forget 闻潮` 二次确认后只清除这一位的记录，`/folk forget` 清除全部。商人仍可普通右键交易。若用双手空着的潜行右键问候，答复后松开潜行再右键即可看货。`/partner` 进入[个人伙伴](../../agents/README.md)菜单，启用跟随、照护和语音分别由本人选择。

用 `/workshop go` 到[百工渡](../../workshop/README.md)。潜行右键七位工匠，右键木桶查看公仓。等队员收到装备和药箭，到铜钟旁用 `/workshop drill`。

用 `/sky` 登岛，`/sky warp` 找地标，潜行右键角色或输入 `/sky talk`。用 `/folk 浮空岛` 查看六位居民。到茶馆输入 `/folk 苏璃`，在她的档案留言、请她指路或给米娅捎信。个人闲聊用居民日记，业务建议与上次服务仍由原有岛上规则提供。装有匹配版本 Simple Voice Chat 的玩家退出语音小组，靠近并看向角色，用 `/qdvoice on` 开启收听，再用 `/qdvoice talk` 选择本机识别，`/qdvoice stop` 结束私聊。仅文字玩法也能使用全部业务菜单。`/skin help` 查看自选正版签名皮肤的操作。

## 更新已有栖灯服

1. 只在独立栖灯目录使用。确认无人在线，正常停服并备份世界、插件和数据库，再逐项核对包内 SHA-256 和原有依赖。
2. 将包内 plugins 下的十三个插件装入栖灯实例。新码头默认关闭。仅在已完成 Frontier 主城建设、确认东桥南侧空地可用后，在 `plugins/QidengWorkshop/config.yml` 写两行 `enabled: true` 与 `world: qideng`。保留原有配置、账号、玩家数据、维度标记和账本。启动后检查 `SKY ready=true`、`agents=6`、`pack=optional` 以及 `YARD ready=true`。旧权限组仅补齐缺少的语音发言与收听权限。
3. 检查 `FOLK ready=true cast=34` 与同一行的 `island=6 directory=40`、`Agent services ready` 和 `WARDROBE ready=true outfits=43`。镇民活动与商人登记依赖已配置的 Residents 与 Frontier。发行包采用本地规则。只在已备好本机模型的实例按[接入说明](../../society/README.md)设置 `local-model: true`。默认不绑定任何托管账号。控制器源码、[可选 Cortico World](../../agents/CORTICO.md)及 SDK 单独管理。
4. 外部依赖沿用 AuthMe 6.0.1、LuckPerms 5.5.95、HuskHomes 4.11.2、GSit 3.9.0、BetonQuest 3.3.0、PacketEvents 2.15.1 与 Simple Voice Chat 2.6.25。未捆绑 Paper、Minecraft、第三方插件、世界、账号、密钥、语音模型或解释器。不要仅靠本包创建离线公网服。

从头复核请阅读[分支入口](../../README.md)、[验收流程](../../ACCEPTANCE.md)、[语音环境](../../skyvoice/README.md)与[运行记录](../../reports/QD13.md)。要复建更新包，先构建十三个对应模块，行装需使用 `python -B wardrobe/assemble.py --cache .lab`，再从 paper/qideng 运行 `python -B cloud/release/bundle.py`，输出到 cloud/build。另在 agents 下用 `npm pack --offline --ignore-scripts --pack-destination <临时目录>` 独立复建可选扩展。`python -B verify.py --quest` 逐个对照扩展里的所有文件和当前源文件。
