# 灯河百相 · 居民画册

双手空着时，看着一名居民按潜行和交换副手键（默认 Shift + F）。在小传里选「启用图绘与衣装」，确认资源包下载。再次翻开就能看到人物画。也可以从居民簿名录开启或关闭。原有文字和语音交流都不需要先翻书。

按名册职业、服色和年龄绘制了 40 位居民的原创立绘。药师木槿手里有一枝薄荷，林汐提着接引灯，米娅抱着公会的委托簿。游戏里的皮肤和立体行装各自保留。

- 见面时，「悄悄说」打开单独的输入框。点「更多」再选「听一段往事」，请居民说说过去。
- 隔得远时，左上角的操作换成「去哪里」。查看档案不会唤醒居民或让对方记住玩家。
- 点击「技能」或「任务」看四行介绍。再次点同一位置看「手记」，也可以直接切到另一页。按「小传」回到人物页，在「更多」管理语音，在「通信」与角色加好友。「更多」保留完整小传、交往记录、熟人介绍和相应的委托入口。Esc 可以合卷。
- 不接受资源包、资源加载失败、主动关闭以及远镇分铺，沿用有完整功能的原生小传。无须加装模组。原生小传也有两种介绍按钮。

## 灯河六章

在手册的任务指引中选「灯河故事」，挑一个人听听往事。默认只用青色问号标出当前要找的角色。双手空着，对准带标记的人按交换副手键（默认 F）就能继续。手里拿着物品时保持普通操作。在故事目录隐藏标记后，仍可从目录或人物页继续。重新开启标记，还能看到附近新故事的金色叹号。

| 地方 | 故事 | 委托人和证人 | 两条线索 |
| --- | --- | --- | --- |
| 云津里 | 渡口的薄荷结 | 木槿、闻潮 | 缆绳上的短线头与岸边的新叶 |
| 云津里 | 月初晾票人 | 闻潮、木槿 | 叶尖朝左的回程票与雨里的薄荷香 |
| 杉岚宿 | 雾里的第三天 | 归帆、素织 | 水淹石阶与蓝布的风向 |
| 白石镇 | 空着的那一格 | 竹声、阿禾 | 师姐的口信与风铃上的蓝缎带 |
| 浮空岛 | 委托簿的茶渍 | 米娅、苏璃 | 留下的空椅与围坐到天亮的茶客 |
| 浮空岛 | 过桥前的热茶 | 苏璃、米娅 | 杯底茶印与风雪里递来的松饼 |

每章的开头与结尾各有一幅完整场景，发问、两种反应和再会使用四种神态。看你当时选的回答，证人会展示两幅线索画面中的一幅。靠近人物才能答应寻访、取证和回报。个人路签指向公开活动地点，走近后需与本人相见。每人同时进行一章，放下前需再次确认。通关后可回看这条路线和证词，回看不会发奖或改进度。

已同意收听、装有 Simple Voice Chat 且在本人身旁时，剧情使用该角色本机定制音色。继续翻页会切换当前语句。远程翻书和通关后的重温只展示文字和画面。没有语音模组也能玩。手柄可按方向键移动到台词选项，按确认键继续。在居民簿、行旅手册和任务地图里，直接用方向键选中鼠标可点的同一组图形按钮，按确认键打开，按返回键收起。

## 这页是怎么画出来的

[Paper 的 Dialog API](https://docs.papermc.io/paper/dev/dialogs/) 提供原生屏幕、文字与鼠标。参考 [Glyphwork 的 26.3 排版说明](https://github.com/flyingfinger1/Glyphwork#how-it-works-as-verified-against-the-263-client)，我们把画框、立绘、选项分别做成私有字体中的字形。位移字形移动横坐标，字形基线上下移动图像。中文仍由玩家原有字体绘制。文字和按钮图案使用同一个点击事件，只有当前玩家当前页面的操作有效，90 秒后过期。所有对白在提交时再检查玩家和居民状态。

[Folio.java](src/main/java/city/qideng/society/Folio.java) 负责排版，[Almanac.java](src/main/java/city/qideng/society/Almanac.java) 负责选择人物、页面和权限。[folio.py](folio.py) 读取 [40 张立绘](portraits)，生成画册，和 34 套居民皮肤一起用 `python -B society/pack.py` 构建。[StoryAtlas.java](art/StoryAtlas.java) 由原画导入固定游戏图块，[stories.py](stories.py) 和 [desk.py](desk.py) 打包画面、地图及聊天背景。[Chapter.java](src/main/java/city/qideng/society/Chapter.java) 存台词和两条证据，[Stories.java](src/main/java/city/qideng/society/Stories.java) 用固定角色 ID、阶段和分支选图。没有更换默认字体、全局按钮纹理或核心着色器，也没有为画册开设新端口。资源按固定 Git 对象与 SHA-1 请求。

[介绍页](src/main/java/city/qideng/society/Lessons.java) 显示技能条件、工坊分工、商品与剧情线索。米娅介绍的候选单，以游戏里本人当天的公会委托板为准。自由收集与居民心愿没有自动结算。翻页不会接任务、领取奖励、给伙伴授权或消耗道具。

立绘使用内置 ImageGen 按名册绘制为五幅四列两行的原稿。已编译的每个 161 × 249 图块独立入库。正常部署直接用资源包。如需用新的同规格画稿更新，按 [Atlas.java](art/Atlas.java) 的顺序排布，使用 Java 25 执行 `java society/art/Atlas.java 原稿目录 输出目录`，再单独复核人物与顺序。原稿名为 `sheet-1.png` 至 `sheet-5.png`。文字由原版客户端独立渲染。

## 同类项目的实际区别

| 参考 | 界面怎样工作 | 适合栖灯的地方 |
| --- | --- | --- |
| [ArcMenu 社区版](https://github.com/FENTAIIII/ArcMenu) · [旧文档](https://wiki.myarc.icu/doc/arcmenu) | [图片编码](https://github.com/FENTAIIII/ArcMenu/blob/0b73a94b8f9dbdd00cb51c74e1ac932d7daac7a7/paper/src/main/kotlin/com/fentai/arcmenu/paper/resource/ResourcePackService.kt#L203-L244)、[个人展示实体](https://github.com/FENTAIIII/ArcMenu/blob/0b73a94b8f9dbdd00cb51c74e1ac932d7daac7a7/paper/src/main/kotlin/com/fentai/arcmenu/paper/render/BukkitMenuRenderer.kt#L143-L205)与[视线投影](https://github.com/FENTAIIII/ArcMenu/blob/0b73a94b8f9dbdd00cb51c74e1ac932d7daac7a7/paper/src/main/kotlin/com/fentai/arcmenu/paper/input/PointerSource.kt#L449-L485) | 浮岛公示板、酒馆告示。历史社区源码的测试范围止于 26.2，展示的社交、剧情界面是设计示例。 |
| [ArcMenu Premium 的三种输入方式](https://docs.myarc.icu/gong-neng-pei-zhi/input-modes/) · [原生 Dialog](https://docs.myarc.icu/gong-neng-pei-zhi/dialog/) | 准星指向世界面板，或者用资源包将镜头变化表现为指针。原生 Dialog 又是单独的模式，可直接使用游戏的鼠标。 | [官方兼容说明](https://docs.myarc.icu/en/getting-started/requirements/)列出 26.x。若以后需要可视化编辑或演出动画，再独立检查实际版本和光影组合。 |
| [Glyphwork 实机图库](https://modrinth.com/plugin/glyphwork/gallery) · [编辑器](https://flyingfinger1.github.io/Glyphwork/designer.html) | 在原生弹窗用位图字体放置图形，点击直接落到绘制区域。 | 适合随身人物卡和任务簿。 |
| [UltraDialogue 图库](https://modrinth.com/plugin/ultra-dialogue/gallery) | 原生 Dialog 配头像、分支与多列选项。 | 适合无包玩家和文字输入。 |
| [Text Display Dialogue 演示](https://docs.borntocraftstudio.net/zh-Hans/extensions/paid/textdisplaydialogue/) | 把对白放在居民身边，滚轮选择，右键确认。 | 短答或情境对白，避免每次问路都弹窗。 |
| [MCGUI 实机图](https://hangar.papermc.io/ResourcePackAI/MCGUI) | 服务器把 HTML 与 CSS 绘制成地图画面。 | 适合多人共看的大幅地图和车站时刻表。 |

上述项目仅作设计与工程参考。本服没有安装这些插件或接入第三方菜单市场。
