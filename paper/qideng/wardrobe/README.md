# 栖灯行装

双手空着按换手键（默认 F），进入「我的衣橱」。选特别衣装或本机衣橱，点「试穿 12 秒」。试穿期间只有自己看到变化，双手空着按一次换手键即可回到确认页。点「穿上这套」保存，或等预览自动结束。带物品交换、潜行快捷键和试穿结束后的手册不变。手柄用换手键、方向键和确认键即可完成。

纸服保留村民、浮岛人形和普通玩家的服务器身份。安装 [ModernYSM Fabric 26.3 的 2.6.6.6-5](https://github.com/hongshaoluobotou/ModernYSM/releases/tag/2.6.6.6-5) 后，账号验证后自动切换本服模型目录，可在衣橱里关闭，同步偏好会保留。内置三套个人行装、40 套居民衣装和六套伙伴行装，基础目录首次传输约 366 KiB。同步时，客户端会在自己的游戏目录缓存全部行装，包括服主安装的[额外伙伴行装](COMPANIONS.md)。原版客户端也能用普通皮肤游玩。

### 穿衣与看见别人的外观

空手按 F → 我的衣橱。原生 YSM 选装界面首页显示可穿衣装。「街坊图鉴」收纳 40 位居民和六种伙伴职业外观，不能穿到本人身上。玩家选装和伙伴换装各自独立保存。上线清单与截图见 [qd27](../reports/QD27.md)。

| 双方实际安装的组件 | 本服可选择的个人衣装 |
| --- | --- |
| 仅匹配的 ModernYSM 及其依赖 | 三套栖灯行装和八套特别衣装，共 11 套 |
| 再装 [1.1.0 衣橱组件](../portal/client/README.md) | 加入 21 套本机内置衣装，共 32 套 |
| 完整 1.1.0 玩家包 | 再加入雪鸢，共 33 套 |

下载整合包后，等「本机衣橱已就绪」，点「选一套」即可找到大酒狐、小酒狐等。配色独立保存。只有接收端具备相应本机衣装时才显示，缺少时看普通皮肤。服务器初装仍是 49 个基础模型，其中三套玩家可穿。表中数字按栖灯实际安装的附加目录计算，排除普通皮肤和不同配色。

## 玩家操作

| 操作 | 效果 |
| --- | --- |
| `/ysm local` | 打开本机衣橱，需要客户端匹配并完成加载。 |
| `/ysm on` | 重新开启栖灯目录。仅支持匹配版本和协议的客户端。只需开启一次。 |
| `/ysm wear jade` | 竹雨，青绿色短披肩、盘发和随步摆动的发带。 |
| `/ysm wear maple` | 枫信，朱红衣襟、发结和金色滚边。 |
| `/ysm wear dusk` | 夜渡，深蓝水手帽和长衣摆。 |
| `/ysm clear` | 收起自己的行装，保留收看。 |
| `/ysm residents off` | 只把本人的居民视角切回普通外观。此前接受过 `/folk pack` 时恢复包内纹理。用 `/ysm residents on` 切回。 |
| `/ysm off` | 停止接收并收起自己的行装。重连后恢复模组的个人目录模式。 |
| `/skin help` | 设置普通玩家皮肤。普通客户端沿用这层外观。 |

没有模组的玩家也可以主动选择个人衣装，让已开启同步的朋友看到。近处的普通玩家不会因此收到模型或强制资源包。没有选择时服务器不指定个人模型。只关闭栖灯同步，无法替玩家管理模组自带的局部显示。每人每 30 秒最多发起一次目录握手。服务器拒绝穿用居民衣装，拒绝任意模型、路径或上传。

## 身份与显示

- 需要 Paper 26.3 #277、JDK 25、协议 777、QidengAccess、QidengSociety 0.3.0 及其依赖。六位浮岛角色使用 QidengSky 0.9.0-qd9 的已登记名单。只升级其中一个插件前请先在副本验证依赖，建议用[同批插件](../cloud/release/README.md)。
- 默认权限 `qideng.wardrobe.use` 给普通玩家。登录验证、本人客户端声明支持、未手动关闭同步三项均满足后才发版本问询。目录按本地固定表构建。每名观察者每两刻最多发三小包，全服每两刻合计至多十二包。第一次或个别连接中断时若没有看到新衣装，保留普通玩法，重连可重试。
- [Faces](../society/src/main/java/city/qideng/society/Faces.java) 仅重绘观察者正在追踪的登记实体。同一个实体编号和 UUID 继续接收交互。对端收到一份不列入 Tab 的临时资料以供模组识别人形，离开视野、切换维度或关闭后移除。浮岛角色额外隐藏重复姓名，保留地标的说明与入口。服务器没有为显示增加玩家、账号或机器人。客户端插件若直接数所有临时资料，读数可能多于 Tab，在线人数以服务器为准。
- 未启用的观察者照常看 34 位地面居民的人形，接受独立 `/folk pack` 后可看专属皮肤。浮岛沿用六种普通人形。只能看见自己的伙伴。其他野生村民、远镇分铺和交互板都不套用这批模型。模型开关不授权聊天、照护、模型推理或语音。
- 选择和接收开关写入自己的 Paper 玩家数据。插件目录中的 `catalog.bin` 是 120 字节的服务器缓存标识，随实例备份，勿随包分发。新目录会产生新标识。控制台 `ysm` 仅输出接收、下发、拒绝与超时计数。服务端计数无法证明客户端已经渲染。

## 离线图鉴

从开发预发布取 `qideng-lookbook-26.3.zip`，解压后用浏览器打开 `qideng-lookbook.html`。按地区、名字、职业或掌故搜索，点熟人翻到对方的小传。拖动转身或用左右键，空格暂停，双击回正。选择一套行旅衣装可以复制游戏内换装指令。

`python -B wardrobe/lookbook.py` 从 [地面人设](../society/src/main/resources/people.yml)、[浮岛人设](../cloud/src/main/java/org/qiandengji/hudpilot/SkyRole.java)和 [49 套原始造型](models.py)重建 `wardrobe/build/lookbook.html`。只用 Python 标准库，不需要服务器、声音或模型服务。图鉴用浏览器脚本绘制立体方块、前后衣纹和四种动作，无外部脚本、字体和请求。它展示设计数据，游戏里的光照、动作混合和遮挡以实际客户端为准。

可用 `python -B wardrobe/it/lookbook.py --browser "浏览器可执行文件路径"` 调用支持无头模式的 Chromium 系浏览器。每次建立空白临时配置，检查 49 套服装共 196 个姿势、8 个筛选按钮和熟人跳转。验证页面从源码即时生成，读取结果后即关闭浏览器。

## 复建与验收

从 `paper/qideng` 操作。先按[居民说明](../society/README.md)运行一次 `society/it/village.py` 构建原有依赖。显卡复验仅在具有合法 26.3 客户端文件和对应资源的 Windows 机器执行，客户端布局见[实景记录](../reports/QD8.md)。命令中的 `--accept-eula` 只供已经同意 Minecraft EULA 的服主使用。

```powershell
python -B wardrobe/assemble.py --cache .lab
python -B wardrobe/it/viewer.py --cache .lab --client-home ".\client-26.3" --modern-ysm ".\.lab\openysm-fabric-26.3-5.jar" --tour --accept-eula
python -B society/it/render.py --cache .lab --wardrobe --client-home ".\client-26.3" --accept-eula
python -B society/it/village.py --cache .lab --wardrobe --accept-eula
```

`assemble.py` 校验并读取固定版本的 [ModernYSM](https://github.com/hongshaoluobotou/ModernYSM/tree/924d41616ae02e8cb37e9a807bf5d033db2fc151)，编译[原创几何和动作](models.py)，用[居民人设](../society/src/main/resources/people.yml)生成贴图。模型沿用 [YSM 分组与定位规则](https://ysm.cfpa.team/wiki/tph2yetr/)。Java 编码检查在临时目录中执行。最终插件只带自研代码、原创模型、必要的 Java 编解码类及其[许可声明](src/main/resources/META-INF/NOTICE.md)，不安装客户端、第三方模型、原生库或 Web 服务。

`viewer.py` 使用合成账号、新客户目录、隐藏窗口与回环测试服。检查真实客户端模型 ID、普通观察者、准星交互、跨世界和清除。加 `--tour` 覆盖三镇、百工渡和资源包共存。测试目录可能含临时登录数据，交付时仅摘录脱敏结果，不复制日志原件或存档。

## 本机实拍与试听页

[离线导览生成器](tools/tour/build.py)把五张游戏实拍和六段定制音色放进单个 HTML 文件。只读指定文件。没有自动播放、麦克风、安装或上传操作。页面里的名字和字幕对应本服角色，打包前逐份看过截图并核对合成音色与台词。不要使用真人录音或带有玩家信息的画面。

- `--vanilla` 指向 [普通客户端](../society/it/render.py)的截图目录，读取 `shot-base.png` 与 `shot-folk.png`。
- `--ysm` 指向 [行装客户端](it/viewer.py)的截图目录，读取 `shot-peertown.png`、`shot-peertrade.png`、`shot-skybio.png`。五张截图都使用 1100 × 680 原图。
- `--voices` 指向本机已获授权的六段合成示例，文件名依次为 `linxi.wav`、`suli.wav`、`vera.wav`、`mia.wav`、`barton.wav`、`allen.wav`。每段上限十秒，单声道 PCM16，48 kHz。参看[音色表](../cloud/speech/README.md)与[页面台词](tools/tour/tour.html)。
- 默认生成独立页。加 `--links` 可链接同目录的四十人图鉴、城镇导览和工坊图，缺少任一文件时停止。输出文件须用新名字。媒体和生成页保留在私有工作目录，不放入服务端、仓库和发布附件。

在 `paper/qideng` 下运行。第二条命令用 Node 核对选择、试听、停止、错误处理和键盘操作的逻辑。

```powershell
python -B wardrobe/tools/tour/build.py --vanilla .lab/plain/screenshots --ysm .lab/ysm/screenshots --voices .lab/samples --out .lab/tour.html
node wardrobe/tools/tour/test.cjs
```
