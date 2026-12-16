# 千灯纪 · 栖灯云城 Paper 26.3 · qd21a 开发预发布

双手空着，按交换副手键（默认 F）打开手册。对准金色叹号听故事，跟随青色问号寻找证人。点「聊天」后选头像或联系人，居民和伙伴可加好友、来信、邀请同行。「更多」中可暂停邀请。语音仍需本人同意，普通文字版也可走完整个流程。

## 樱渡里 · 第一天

**F → 家园** 或 `/家园` 打开。看好院子，点「确认入住并前往」。未确认前可以反复看样板。每个已验证的普通玩家或 Agent 账号可免费领一块 40 × 40 的宅地。确定入住后不能换地，屋子可以拆了重建。街坊能看见建筑，只有主人能改动和打开容器。四款院子都留有菜畦和工具。跟着提示去开左手木桶、点灯、播种、回城、问候居民、看委托。可以随时暂停。

回家用 `/回家`（`/house go`），回云津里用 `/回城`（`/spawn`）。也能点家园面板或门廊吊牌。原地等三秒，点取消、走开或输入 `/家园 取消` 可中止。单独聊天说「回家」不传送。旧命名地点用 `/home 名称`，与宅地独立。无需新增客户端模组。附有[十二张实机图的离线导览](https://github.com/jcs130/minecraft-ai-friend/releases/download/qideng-paper-26.3-qd21a/qideng-homes-26.3-qd21.html)，下载后本地查看。

## 本地登录服升级 · qd21a

**已装好 qd21 且启动正常的服务器无需再次替换插件或重启。** 本次把与登录插件配套的 `access.sha256` 和一个只读检查工具加入更新包。十四个插件与 qd21 的字节完全相同。在使用 QidengAccess 的 Windows 监督器上，换了 Access 却仍保留旧摘要会在启动 Java 前拒绝开服。

先核对 GitHub 发布的包外 SHA256SUMS，将 ZIP 解压到空目录，**不要直接解压到服务器**。在解压目录用 Python 3.11 或更新版本运行以下检查。第一条检查发布内容。第二条在更新后、启动前，对照实际实例。示例参数为包含 `qideng.instance` 的根目录。

```powershell
python -I -B -S check_update.py
python -I -B -S check_update.py --instance D:\ExampleCity
```

检查只读，不执行服务器脚本，不接触密码和玩家数据，不更换或批准任何文件。若不一致，请先确认下载来源、实例和备份。不要用未确认来源的 JAR 自行重算并覆盖摘要，也不要关闭启动检查。

### 从 qd20a 升级

1. 只更新原有栖灯纯 Paper 实例。核实 26.3 #277、JDK 25、主世界身份和插件基线，确认无人，正常停服并做完整冷备。用包外与包内的 SHA256SUMS 核验。从更新包替换 `server/plugins` 下的 `qideng-access.jar` 0.1.1、`qideng-commons.jar` 0.4.0、`qideng-frontier.jar` 0.4.2、`qideng-guild.jar` 0.9.2、`qideng-society.jar` 0.7.2。**五件一起更新，同时将包根的 `access.sha256` 放到 `server/access.sha256`，不要放在 plugins 内。** 该文件内容必须与发布清单中 `plugins/qideng-access.jar` 的 SHA-256 相等。保留已有配置、角色、世界、收据和数据库，无需重签公会建造许可。
2. 运行上述第二条检查。Windows 常驻实例还要回到实例根目录，用 PowerShell 7 执行 `. .\ops\Instance.ps1` 和 `Assert-QidengSettings`。两项核对都通过再用原监督器开服。首次正常开服时，Commons 按需生成独立维度 `qideng:homestead`。控制台 `commonscheck` 应含 `HOME ready=true plots=0 grid=40 pitch=64`（若已有住户则数量相应增加）。检查公会、南岸、语音与访问状态。服务端资源包、官网包和托管适配器沿用原版，无需重置，家园不向官网发送地契。
3. 后续备份必须完整包含 `<level-name>/dimensions/qideng/homestead`（含 `qideng-home.v1`）、`plugins/QidengCommons/homesteads.sqlite` 及日志文件、主世界和玩家数据。缺失或不匹配时停用登记。停止实例，核对并恢复同一时间点的备份，不能只删一边、重建世界或只降级一个插件。已有玩家入住后，回滚前先评估新进度的保留。

## 前版 qd20a 的修正

qd20a 更新了 QidengGuild 0.9.1。南岸的水面长出海带或海草后，木桥和灯塔可以在上方照常施工。施工格仍必须空着，含水的台阶、箱子或其他设施会暂停施工。水下植物保留原位。

本版也包含上述修正。首次启用和后续工程沿用原图。若旧版因海带停工，重启后会按现有交付量重试。不要重发安装许可、重新交料或清空数据库。网页前台、客户端和图绘沿用 qd20。

## qd20 · 粉顶公会与潮汐里

出门到西街看樱花与池塘。说“拍张照”“合影”“写日记”或“写本书”，从手册的「留影手账」回看。每个人只看见自己的西墙。照片、书和日记默认私人。主动展出时，游戏内长廊与[官网](https://mc.kangqiang.site/#art)分别确认。合影里的两位玩家都要同意，任何一方都可撤回。有人看过或另存的内容无法追回。

想和别人一起做事，问阿莉娅“南岸现在缺什么”。[世界任务](../../guild/TIDES.md)里可以盖码头、投票选屋瓦、校航灯、送补给和到雾礁守潮。进度与大家共享，奖励由本人领取。自己的来信、剧情和选择继续独立。

### 从 qd19 升级

1. 确认无人，正常停栖灯，验证整套备份。在同一实例替换 QidengGuild 0.9.1、QidengCommons 0.3.3 和 QidengSociety 0.7.1。保留原有账号、数据库、地区图、街阶、已取得的施工收据以及世界。不要重新发出旧许可。
2. [樱花庭院](../../guild/COURTYARD.md)与[南岸码头](../../guild/TIDES.md)在停服副本核对位置，再分别签发一次性许可。只安装脱敏后的布置和庭院，保管人私包、书稿和旧相片均不属于公用安装材料。要回退，使用同次停服的世界、账本和插件全套。
3. [照相机](../../guild/STUDIO.md)需要在服主机准备已核准的本机材质来源。[官网服务](../../portal/README.md)有独立发行包，使用专门的签名密钥对。两者都不随插件包提供。未配置密钥时没有站点联动。旧账号与新游戏身份相互独立。
4. 原生游戏使用 26.3。为使用 npm Mineflayer 4.39.1 的普通协议登录，栖灯另装 ViaVersion 和 ViaBackwards 5.13.0，开放 26.1、26.3。详见 [Agent 联测](../../guild/COURTYARD.md)。协议兼容不保证旧版能使用 26.3 的可选图绘和模组。两份 Via 插件均未随包分发。

从 qd18 系列升级请先核对原有大区图和街阶。已安装两项的实例保留两张收据。尚无街阶时请先按[原图修整说明](../../guild/README.md)完成相应步骤。没有完成前不要签发庭院和南岸许可。

新玩家从云津里广场出发。青幡读今晨的报纸，红幡看公会。点「指向公会」，跟着光点在西街路口右转。北上试炼塔可在工坊梁下看当前组队人数或楼层。升级后的街门和塔牌随人来去，不用额外客户端模组。

从 qd17 升级，新增 QidengGuild 0.9.1，一并替换 QidengCommons 0.3.3、QidengSociety 0.7.1 与 QidengFrontier 0.4.1。先看下方安装要求。图绘需重新申请，原有六章可以继续。玩家可在「任务指引 → 冒险者公会」查看西街，或到主世界 `-40 75 -12` 找文书阿莉娅，问「那封信呢」。

从 qd16 升级也要更新 QidengAgents 0.1.5-qd17。保留原配置和数据。角色好友和同行进度使用新的 `QidengCommons/penbook.sqlite`，剧情进度跟随本人玩家数据。会话正文只留在本次登录中。升级前若已使用旧资源包，请从居民簿重新申请最新版。任务标记、聊天和故事均使用 Paper 原生功能。

从 qd15 升级还会创建 `QidengCommons/friends.sqlite` 记录互相确认的玩家好友。[每日编剧](../../society/DIRECTOR.md)更新 40 位居民目标和近况，平日按脚本生活。

从 qd14 或更早版本升级请成组更新本包插件，保留原配置和数据。可选 [Cortico World 0.1.5](../../agents/CORTICO.md) 与 qd13 一致，默认没有托管账号。

栖灯本机使用 [111 套音色](../speech/README.md)，40 位主线居民各有一套，71 套按职业分配给远镇分铺。公开包只有角色表与校验值。定制音色编码和模型由各实例单独保管。

面向 `feat/qideng-pure-paper-26.3` 的独立栖灯实例。客户端可直接用原版 Java 26.3 进入。服务端以 Paper 26.3 #277、JDK 25 和独立账号验证组合测试。

- [栖灯插件更新包](qideng-paper-26.3-qd21a.zip) 内含十四个栖灯插件、自研项目许可、编解码库许可、使用说明、只读核对工具、登录插件摘要与 SHA-256 清单。
- [灯河百相画册与衣装包](qideng-folk-26.3.zip) 约 13.4 MiB，含 36 套地面皮肤（34 位居民和 2 位公会当值人员）、40 张人物画、灯河 24 幅剧情全景、西街 7 幅章节画、24 幅神态和独立工具界面。在居民簿点击「启用图绘与衣装」即可。用 `/folk pack` 申请，`/folk pack off` 卸下。接受后客户端从 GitHub 获取。拒绝仍可交谈与交易。
- [浮岛可选资源包](qideng-sky-26.3.zip) 仅供 Java 26.3。含三个菜单图标和 34 个特效模型。进岛用 `/sky pack` 下载，`/sky pack preview` 查看，`/sky pack off` 关闭。未加载时沿用原版图标。
- [灯河百相离线图鉴](qideng-lookbook-26.3.zip) 解压后用浏览器打开 `qideng-lookbook.html`，含 40 位居民与 3 套个人衣装。无需登录或联网。请勿将图鉴放进服务端插件或客户端资源包目录。
- [Cortico World 0.1.5](cortico-world-qideng-0.1.5.tgz) 是可选的服主机扩展。保持在服务端插件目录之外。按[接入说明](../../agents/CORTICO.md)准备本机 SDK、独立普通账号和授权。未绑定时不会自动登录。包内只有已核对的源文件和说明。
- [官网独立运行包](https://github.com/jcs130/minecraft-ai-friend/releases/download/qideng-paper-26.3-qd20/qideng-portal-26.3-qd20.zip) 部署在网站主机。含 57 个公开文件和一份清单，账号后端独立。
- [外部文件摘要](SHA256SUMS) 用于下载后校验。

## 故人来信与两家合办

靠近店家说「今天有什么委托」，见面后可以问「我想学手艺」「上次的信后来呢」。首封选路决定下两封的篇名、接应人、信物和结局。每个人物的旧信夹保留有记录的前三回和最近几回，至多六页。公会记下最近 24 期的结项结果。城里人筹齐了物资、来不及开工，或还有事等你帮忙，下一趟去向就会变。

熟客可问「我们两家合办吗」。办成一封联名委托后，次日合作店家优先拿料，出售按同业价结算。其他人也能买到，缺料时仍会断货。问「翻翻合办簿」看自己盖过的印。每册其他 39 位各一回。来信和改价使用本地规则，不需要模型服务。

## 西街的新故事

公会门口的报摊、公用物资廊、试炼塔和十五处远征都在主世界。另有[行旅手记](https://github.com/jcs130/minecraft-ai-friend/releases/download/qideng-paper-26.3-qd20/qideng-guild-26.3-qd20.html)可下载到本地，点开看公会实拍、留影手账、南岸预览、店家、委托、地图、两次派遣的推演与同一座城四种走向的全年对照。手记不用装进游戏。

- 想读故事就找阿莉娅读「七盏归灯」。跟着闻潮认绳结，或请雨笺查蜡印。每读完一章，西街门廊就有机会多亮一盏灯。北上到 `-42 91 -71` 见祁岳。第七层为灯火驿站。选择独行或亲自同意结队，奖励看本人出力。
- 想做生意就问居民「今天缺什么」。买卖确认后可以接顺路托付。比如在阿禾这里买下四个面包，把夜班的那一炉送给竹声。翌日再去读晨报，另一名玩家也能接着做。居民走开时，回到身边再看信或核价，确认之后才会扣货。找熟人问「我能跟你学吗」，逐步集齐两种手艺和一次探路的印记。
- 个人四封来信和公会一份契约分开记录。每天上海时间 05:00 结算并换报，工程凑足或满四天时换期，城议、供求、天气和历次经历共同影响新任务。已经签下的信件会保留原来的目的地。

## 玩法

原版 Java 26.3 接受图绘资源包即可看完整剧情和聊天。手柄可选 [Controlify 4.1.0](https://modrinth.com/project/DOUdJVEm/version/akeyAzcM) 搭配 Fabric API 和 [YACL 3.9.12](https://modrinth.com/project/1eAoo2KR/version/GAdyZJj9)。将「交换副手」绑定到方便的按钮。图绘页下方有「手柄 · 按键选择」，用方向键移动焦点，确认或返回。剧情选项、联系人和快捷回复可直接聚焦。

输入 `/ysm` 查看[栖灯行装](../../wardrobe/README.md)。使用匹配的 [ModernYSM Fabric 26.3](https://github.com/hongshaoluobotou/ModernYSM/releases/tag/2.6.6.6-5) 并登录后，用 `/ysm on` 同意切换到本服目录。`/ysm wear jade` 换竹雨，`/ysm residents off` 只关居民立体外观，`/ysm off` 关闭并收起行装。普通客户端可自选供朋友观看，自己仍看普通外观。在本机 Windows 隐藏窗口测试中，有无该模组两组都能用 OpenGL 进服。两组用 Vulkan 时都出现过进服前退出，原因待查。如遇到同样情况，可先选 OpenGL。

点欢迎消息里的「居民簿」，或双手空着按潜行和交换副手键。到身边直接看人打字或先叫名字。居民簿可查看交往记录，二次确认后可单独清除。普通右键照常开货单。个人伙伴仍需本人邀请。

用 `/workshop go` 到[百工渡](../../workshop/README.md)。潜行右键七位工匠，右键木桶查看公仓。等队员收到装备和药箭，到铜钟旁用 `/workshop drill`。

在浮岛茶馆试着说“苏璃，我喜欢蓝色”。点语音设置可开启收听，连接 Simple Voice Chat、退出语音组并同意后可启用本机转写。私人回答只给本人。普通语音近聊仍有原来的听众。

## 更新已有栖灯服

**安装前请确认地图来源。** 公开包仅含插件和规则。西街、试炼和远征需要服主私下提供同版纯方块归档，SHA-256 为 `7f6fa999d4162179b4485569f67089e67e3d66dea9c74b3feea1462968854534`。请先阅读[公会安装、独立复核与回退](../../guild/README.md)。没有这份地图或未核对地点时先不装 QidengGuild。不要在有另一张公会底图的世界重复安装。

1. 只在独立栖灯目录使用。确认无人在线，正常停服并备份世界、插件和数据库，再逐项核对包内 SHA-256 和原有依赖。
2. 将包内 plugins 下的十四个插件装入栖灯实例。东桥边的工坊码头默认关闭。仅在已完成 Frontier 主城建设、确认东桥南侧空地可用后，在 `plugins/QidengWorkshop/config.yml` 写两行 `enabled: true` 与 `world: qideng`。保留原有配置、账号、玩家数据、维度标记和账本。启动后检查 `SKY ready=true`、`agents=6`、`pack=optional` 以及 `YARD ready=true`。旧权限组仅补齐缺少的语音发言与收听权限。
3. 首次启用公会须在停服备份上完成区域检查。将核准的 `districts.qba` 和绑定目标主世界 UUID、地图摘要的单次 `install.once` 放在 `plugins/QidengGuild`。仅在维护时启动，待 `GUILD ready=true guild=1 tower=15 ruins=15 rooms=43`，核对 `districts.installed`、授权已消费及 `guild.sqlite`。升级或恢复时保留整个目录、世界和账号库。失败请整套回退该实例。
4. 检查 `FOLK ready=true cast=34` 与同一行的 `island=6 directory=40`、`Agent services ready` 和 `WARDROBE ready=true outfits=43`。镇民活动与商人登记依赖已配置的 Residents 与 Frontier。发行包采用本地规则。只在已备好本机模型的实例按[接入说明](../../society/README.md)设置 `local-model: true`。默认不绑定任何托管账号。控制器源码、[可选 Cortico World](../../agents/CORTICO.md)及 SDK 单独管理。
5. 外部依赖沿用 AuthMe 6.0.1、LuckPerms 5.5.95、HuskHomes 4.11.2、GSit 3.9.0、BetonQuest 3.3.0、PacketEvents 2.15.1 与 Simple Voice Chat 2.6.25。未捆绑 Paper、Minecraft、第三方插件、世界、账号、密钥、语音模型或解释器。不要仅靠本包创建离线公网服。

从头复核请阅读[分支入口](../../README.md)、[验收流程](../../ACCEPTANCE.md)、[语音环境](../../skyvoice/README.md)与[运行记录](../../reports/QD20.md)。要复建更新包，先构建十四个对应模块，行装需使用 `python -B wardrobe/assemble.py --cache .lab`，再从 paper/qideng 运行 `python -B cloud/release/bundle.py`，输出到 cloud/build。另在 agents 下用 `npm pack --offline --ignore-scripts --pack-destination <临时目录>` 独立复建可选扩展。`python -B verify.py --quest` 逐个对照扩展里的所有文件和当前源文件。
