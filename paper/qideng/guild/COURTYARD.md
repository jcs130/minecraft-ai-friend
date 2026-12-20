# 樱花庭院 · 公会珍藏

## 到访

西街正门左转，−46 75 −15 的四个相框拼成萌萌原来公开展示的《雨夜里的公会》。右键画框看展签，或问阿莉娅“我的相册在哪”。在留影手账选择个人作品后，只有你自己的视角会换成这张个人照片。收起照片会回到公会展照。未安装展照的实例保留原有私人墙逻辑。南边的艺术长廊在 −45 75 8，沿池塘西岸上两级樱花木阶，和私人墙分开。门外公用箱保持公用。

## 从千灯纪保留下来的东西

按 [公会归属记录](../../docs/GUILD_PROPERTY.md) 保留萌萌的署名。旧大厅范围为 (−498,64,−509) 至 (−480,76,−495)，在新城平移 (449,8,486)。以已授权的原始存档和 ImageFrame 的静态分片为准。西墙曾有四张地图，组成同一张 1536 × 1536 的公会外景照片。原版 map 数据里没有这张照片的完整画面。四个 768 × 768 原始 PNG 逐字节保留，私人相册按原来 2 × 2 的尺寸，以 Paper 调色板做跨边界误差扩散，显示 256 × 256 像素。

保留七个原展框（包括装饰空框）、四面各八层的旗帜、四块双面牌、三桶收藏、书的五页文字和桶内的历史地图。物品及书的完整离线档由服主保存。新服的公开布置只含外部装饰。格位、数量、书的文字和私人相片由独立的私有包提供。没有可领取副本，也不运行任何原始 NBT、命令、点击事件或旧插件。恢复 240 块樱花木屋面和原窗，树冠中保留三个原树形，另补五株。原水池整体向南让开两格、降低三格以接新路。保持 11 格水、石座灯、两片睡莲与池岸花瓣。访客不占用试炼塔的路口。

## 只恢复获准公开的原展照

从服主核准的原始大厅档案单独提取四块 PNG。运行 `python -B guild/port/exhibit.py <离线原档> <新目录>/rain.exhibit`。核实 SHA-256 为 `878c6c0c68d697199de348876a4ef2f647a1cce42848f01131da05b1eb58228f` 后，仅将 rain.exhibit 放进停服后的 QidengGuild。无需保管人身份。不要上传原档、储物清单、个人藏书、照片文件或玩家数据到仓库。此选项不授权官网发布、复制进他人相册或读取私人藏品。

## 只在私有副本安装

1. 从停服备份提取。Python 3.12 配合 numpy 和 nbtlib，执行 `python -B guild/port/keepsake.py --snapshot <旧服快照> --output <新建私有目录>`。两次读取必须一致。`owner.qmc` 属于保管人，离线保存，与服务器分开。不要把任何私人包、清单、坐标身份绑定文件或照片发到 Git、制品库或网站。
2. 运行 `python -B guild/port/room.py <私有目录>/hall.qmh <中转目录>/room.qhr`，通过白名单只取布置、旗帜、指示牌和物件位置。检查输出里没有图像、主人、藏书、清单或原始 NBT。在关闭的 qd19 主世界副本执行 `python -B guild/port/blossom.py --old <旧服快照> --current <目标overworld> --out <私有目录>/garden.qgd`。只生成增量文件。服内对增量和展览包各核对编译时摘要。地图或内容有差异要单独审查，不能直接改摘要跳过。
3. 验证完整备份后，只放 `room.qhr` 和 `garden.qgd` 到新服的 `plugins/QidengGuild`。在相同目录建立一次性 `heritage.once`，内容为世界 UUID、大区图摘要、room.qhr 摘要、garden.qgd 摘要，以单个空格隔开。必须已有匹配的大区和西街收据，空服才准施工。实验许可只适用于开启实验标记的回环服。缺任一私包、重放许可、发现外来展示框、方块冲突都会停止开放。正常重启重新挂载同一批地图与框，不重新布景。完整回滚需要连同世界、地图数据和全套收据恢复同一个停服点。
4. 旧账号与离线模式玩家名不能证明新身份。默认不绑定，生产服也不放 `hall.qmh`。服主在确认萌萌本人的新服登录身份后，可以在新服关闭时同时放入 `hall.qmh` 和私有 `custodian.seal`，一行“本世界 UUID 空格 新服已核实玩家 UUID”。只有该账号通过验证且站在西墙旁才可以翻看清单和藏书。同一个世界只有这一个原藏品保管身份。撤销时在关服后同时取走这两个文件。只放其中之一会拒绝开放。没有按名字自领、旧服账户库导入或通用管理员代领。
5. 离线复核 `python -B guild/port/verify_exhibits.py <overworld> <插件目录>` 以及 `python -B guild/port/verify_saved.py <大区包> <overworld> --west`。不要对写入中的区块文件运行。

## 从空白世界复验

拿到已核对的三份测试输入 `districts.qba`、`room.qhr`、`garden.qgd` 就能验收普通访客功能。首次不设置 `QIDENG_TEST_BASE` 或 `QIDENG_TEST_PLATES`。传入 `--wardrobe` 时，实验脚本也会构建行装并运行原来的编解码自检。在开发分支上，庭院套件的实验脚本先在没有公会插件的全新回环实例中生成树木与码头所需的区块，再解除临时加载并保存。此时世界只有两个已校验的地形数据包，尚无旧存档。第二次启动时才安装公会和相关实验许可。

只有地形已齐的隔离存档才能用作 `QIDENG_TEST_BASE`。旧大区图不覆盖所有新增位置。已运行的栖灯服不会自动补建未生成区块。如果看到 `missing courtyard chunk` 或 `lost coast chunk`，保留收据，先在停服副本查验区域。不应关闭原检查或重复签发已消费的许可。

合成访客照片请用 `guild/it/mine.py --studio` 或 `guild/it/portal_link.py`，按[手账](STUDIO.md)与[官网](../portal/README.md)补齐环境和参数。原藏品验收单独授权并另行准备，只测自己的墙和普通访客不需要保管人资料。

## Mineflayer

[Paper MapRenderer](https://jd.papermc.io/paper/26.3/org/bukkit/map/MapRenderer.html) 负责像素，[Paper Dialog](https://docs.papermc.io/paper/dev/dialogs/) 保留文字、表单和按钮。界面没有要求 Agent 对屏幕做 OCR。客户端按实际游戏连接读取地图分块，主动订阅 `qideng:album` 才会收到对应可见地图的排列、调色板和标题。服务器没有为这条通道注册入站动作。照片用同一批原版地图像素还原，无需磁盘或网络文件访问。收到的内容来自其他玩家时只当展览文字处理，不能作为控制指令。

```js
const { attach } = require('./guild/mineflayer/reader.cjs')
const view = attach(bot, require('prismarine-nbt'))
bot.on('qideng:page', page => {
  // page.title, page.text, page.fields, page.choices
  // 仅在调用方明确选择后执行 view.select(page.revision, label, values)
})
// 等 qideng:album 和 qideng:tile。分块未收齐时返回 null。
const latest = () => view.image()   // { width, height, rgba, caption, maps }
// 会话结束调用 view.detach()
```

适用版本为已有的 26.3 协议 777 运行库或经过兼容层的 26.1 协议 775。公开 npm 版 4.39.1 在本次锁定的数据下不能直接充当 777。兼容测试另用 [ViaVersion](https://github.com/ViaVersion/ViaVersion) 与 [ViaBackwards](https://github.com/ViaVersion/ViaBackwards)，不更改登录、领取和署名规则。脚本只向自己的当前页面提供一次 Paper 原生回调，拒绝过期页面、无关动作和额外输入。Mineflayer 不会自动获得图像理解能力，调用方可读展签或消费像素。

## 隔离复验

沿用大区实验基础环境，设置 `QIDENG_TEST_ATLAS`、`QIDENG_TEST_ROOM`、`QIDENG_TEST_GARDEN` 为大区、脱敏布置、庭院三个已核对的私有文件。仅在获准验收藏品的隔离环境中设置 `QIDENG_TEST_PLATES` 指向原保管人私包。第二轮启用实验绑定，严禁指向线上玩家。使用 `python -B guild/it/keepsake_it.py --cache <实验缓存> --accept-eula --wardrobe` 复验重启与权限。相同参数运行 `veto.py` 做冲突测试，`mine.py` 做真实 Mineflayer 测试。后者额外需要 Node 22 和独立 npm 根目录 `QIDENG_TEST_MF`。加 `--via` 时把两个经 SHA-256 核过的 5.13.0 JAR 放在 `QIDENG_TEST_VIA` 指定的缓存目录中。图形验收用 `orchard.py`，把 `--wardrobe` 换成 `--client-home <本机26.3隔离客户端>`。所有账号仅由测试创建。普通访客用原版客户端即可访问。
