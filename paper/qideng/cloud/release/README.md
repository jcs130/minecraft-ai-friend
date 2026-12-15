# 千灯纪 · 栖灯云城 Paper 26.3 · qd16 开发预发布

右键三镇问路使，或点欢迎消息的「栖灯手册」。从任务介绍打开路签，跟随屏幕上方的方向和距离。好友簿里点名字发邀请，双方确认后才能成为好友。点「聊天」写附近消息、全服喊话或私信。私信只面向当前在线收件人。

从 qd15 更新，成对替换 QidengCommons 0.2.0 和 QidengSociety 0.5.2，备份并保留原配置和数据。首次运行会在 QidengCommons 下新建 friends.sqlite。与 qd15 共用[居民画册](../../society/FOLIO.md)资源包，不加客户端依赖。[每日编剧](../../society/DIRECTOR.md)更新 40 位居民的目标和近况，平日按脚本生活。

从 qd14 或更早版本升级请成组更新本包插件，保留原配置和数据。可选 [Cortico World 0.1.5](../../agents/CORTICO.md) 与 qd13 一致，默认没有托管账号。

栖灯本机使用 [111 套音色](../speech/README.md)，40 位主线居民各有一套，71 套按职业分配给远镇分铺。公开包只有角色表与校验值。定制音色编码和模型由各实例单独保管。

面向 `feat/qideng-pure-paper-26.3` 的独立栖灯实例。客户端可直接用原版 Java 26.3 进入。服务端以 Paper 26.3 #277、JDK 25 和独立账号验证组合测试。

- [栖灯插件更新包](qideng-paper-26.3-qd16.zip) 内含十三个栖灯插件、自研项目许可、编解码库许可、使用说明与 SHA-256 清单。
- [灯河百相画册与衣装包](qideng-folk-26.3.zip) 约 4.4 MiB，含 34 套地面皮肤与 40 张立绘。在居民簿点击「启用图绘与衣装」即可。用 `/folk pack` 申请，`/folk pack off` 卸下。接受后客户端从 GitHub 获取。拒绝仍可交谈与交易。
- [浮岛可选资源包](qideng-sky-26.3.zip) 仅供 Java 26.3。含三个菜单图标和 34 个特效模型。进岛用 `/sky pack` 下载，`/sky pack preview` 查看，`/sky pack off` 关闭。未加载时沿用原版图标。
- [灯河百相离线图鉴](qideng-lookbook-26.3.zip) 解压后用浏览器打开 `qideng-lookbook.html`，含 40 位居民与 3 套个人衣装。无需登录或联网。请勿将图鉴放进服务端插件或客户端资源包目录。
- [Cortico World 0.1.5](cortico-world-qideng-0.1.5.tgz) 是可选的服主机扩展。保持在服务端插件目录之外。按[接入说明](../../agents/CORTICO.md)准备本机 SDK、独立普通账号和授权。未绑定时不会自动登录。包内只有已核对的源文件和说明。
- [外部文件摘要](SHA256SUMS) 用于下载后校验。

## 玩法

输入 `/ysm` 查看[栖灯行装](../../wardrobe/README.md)。使用匹配的 [ModernYSM Fabric 26.3](https://github.com/hongshaoluobotou/ModernYSM/releases/tag/2.6.6.6-5) 并登录后，用 `/ysm on` 同意切换到本服目录。`/ysm wear jade` 换竹雨，`/ysm residents off` 只关居民立体外观，`/ysm off` 关闭并收起行装。普通客户端可自选供朋友观看，自己仍看普通外观。Windows 隐藏窗口实测曾在卸载资源包或退出时异常结束，原因未定。遇到异常时可保持 `/ysm off` 并用普通皮肤。

点欢迎消息里的「居民簿」，或双手空着按潜行和交换副手键。到身边直接看人打字或先叫名字。居民簿可查看交往记录，二次确认后可单独清除。普通右键照常开货单。个人伙伴仍需本人邀请。

用 `/workshop go` 到[百工渡](../../workshop/README.md)。潜行右键七位工匠，右键木桶查看公仓。等队员收到装备和药箭，到铜钟旁用 `/workshop drill`。

在浮岛茶馆试着说“苏璃，我喜欢蓝色”。点语音设置可开启收听，连接 Simple Voice Chat、退出语音组并同意后可启用本机转写。私人回答只给本人。普通语音近聊仍有原来的听众。

## 更新已有栖灯服

1. 只在独立栖灯目录使用。确认无人在线，正常停服并备份世界、插件和数据库，再逐项核对包内 SHA-256 和原有依赖。
2. 将包内 plugins 下的十三个插件装入栖灯实例。新码头默认关闭。仅在已完成 Frontier 主城建设、确认东桥南侧空地可用后，在 `plugins/QidengWorkshop/config.yml` 写两行 `enabled: true` 与 `world: qideng`。保留原有配置、账号、玩家数据、维度标记和账本。启动后检查 `SKY ready=true`、`agents=6`、`pack=optional` 以及 `YARD ready=true`。旧权限组仅补齐缺少的语音发言与收听权限。
3. 检查 `FOLK ready=true cast=34` 与同一行的 `island=6 directory=40`、`Agent services ready` 和 `WARDROBE ready=true outfits=43`。镇民活动与商人登记依赖已配置的 Residents 与 Frontier。发行包采用本地规则。只在已备好本机模型的实例按[接入说明](../../society/README.md)设置 `local-model: true`。默认不绑定任何托管账号。控制器源码、[可选 Cortico World](../../agents/CORTICO.md)及 SDK 单独管理。
4. 外部依赖沿用 AuthMe 6.0.1、LuckPerms 5.5.95、HuskHomes 4.11.2、GSit 3.9.0、BetonQuest 3.3.0、PacketEvents 2.15.1 与 Simple Voice Chat 2.6.25。未捆绑 Paper、Minecraft、第三方插件、世界、账号、密钥、语音模型或解释器。不要仅靠本包创建离线公网服。

从头复核请阅读[分支入口](../../README.md)、[验收流程](../../ACCEPTANCE.md)、[语音环境](../../skyvoice/README.md)与[运行记录](../../reports/QD16.md)。要复建更新包，先构建十三个对应模块，行装需使用 `python -B wardrobe/assemble.py --cache .lab`，再从 paper/qideng 运行 `python -B cloud/release/bundle.py`，输出到 cloud/build。另在 agents 下用 `npm pack --offline --ignore-scripts --pack-destination <临时目录>` 独立复建可选扩展。`python -B verify.py --quest` 逐个对照扩展里的所有文件和当前源文件。
