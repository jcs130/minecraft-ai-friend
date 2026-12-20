# 栖灯云城 · 服务器开发与独立验收

当前验收以 `main` 或 PR 的实际提交号为准，先读[两服开发与发布](../../SERVER_DEVELOPMENT.md)。参阅[共主干验收记录](reports/SHARED_MAIN.md)。下方按版本保留的分支名只用于复现当期结果。

**qd31 已上线**　[登录后 OP 与复验记录](reports/QD31.md) · [更新包](cloud/release/qideng-paper-26.3-qd31.zip) · [绑定及撤销](access/README.md)。已有授权的管理员正常登录即可，离线后收回本次权限。无需重新安装客户端。

**qd30**　[线上核验](reports/QD30-LIVE.md) · [独立复验步骤与结果](reports/QD30.md) · [更新包](cloud/release/qideng-paper-26.3-qd30.zip)。核对约战邀请、翻滚、玩家背包、回收故障恢复和旧版圣塔标牌。仅在空白测试实例复验。

**qd29**　[上线核验](reports/QD29-LIVE.md) · [插件更新包](cloud/release/qideng-paper-26.3-qd29.zip) · [手柄试穿和 40 位居民问路联测](reports/QD29.md) · [官网进服指南](https://mc.kangqiang.site/#play)。试穿期间双手空着按换手键，直接回到试衣间。点「穿上这套」才会保存。玩家继续使用官网整合包 1.1.0。

**qd28**　[上线核验](reports/QD28-LIVE.md) · [插件更新包](cloud/release/qideng-paper-26.3-qd28.zip) · [找人、新手七步和独立复验](reports/QD28.md) · [衣橱上线记录](reports/QD27-LIVE.md)。空手按 F 看「新手引导」。直接说「木槿在哪」或在「任务指引 → 找人」点名字，跟着金色光点走。继续使用官网整合包 1.1.0。

**qd27**　[更新包](cloud/release/qideng-paper-26.3-qd27.zip) · [客户端 1.1.0](portal/client/README.md) · [双客户端实测与复验](reports/QD27.md)。登录后进入「我的衣橱」，原生 YSM 面板也可换装和配色。

[返回开发入口](README.md) · [架构](docs/architecture.md)

## qd26 · 菜单与行囊

按 [对照图和回归入口](reports/QD26.md) 复验。手柄与鼠标应选中同一组原生按钮。先核实空装备和操作栏没有可拿取物品，再测试真实物资和重启返还。另验不加载图绘时的工作模式与原生命令兼容。

## qd25 · 进城、交谈与远征

按 [qd25 实测](reports/QD25.md) 依次验登录前后背包、满包重试、问好、近聊字幕与手柄直选。按[逐站清单](guild/SITE_AUDIT.md)复核 15 处远征与试炼塔。重点在黑旗林营分别点集合台双箱、营内陈设和报名钮，检查界面与个人奖励相互独立。只使用自己的隔离服。

## qd24 · 初次进城

从 qd22 的独立测试环境按下文复建。使用 [qd24 更新包](cloud/release/qideng-paper-26.3-qd24.zip) 与本次源码。多人试验只用合成角色。记录见 [QD24](reports/QD24.md)。

1. 按 [整合包实机步骤](portal/client/README.md) 跑 `portal/tests/client_lab.py`。用新实例，确认账号验证、自动请求图绘、无需手动开启 YSM、右键木槿后的立绘和输入框、伙伴菜单和手柄焦点。拒绝资源包时检查无异常字形和文字回复。
2. 运行 `python -B agents/it/appearance_partner.py --cache .lab --accept-eula` 检查原版客户端收包后的专属外观、试穿和观察者隔离。另跑 `society/it/courtesy.py` 检查商家原生货单。
3. 用本机测试音色目录设置 QIDENG_LOCAL_SPEECH。运行 `python -B society/it/speech.py --cache .lab --accept-eula --direct` 检查 SVC 连接后空闲不转写，普通右键直接收到播报与回答，转身后结束。另改为 `--click` 检查手动模式和关闭播报。
4. 按 [西墙资料](guild/COURTYARD.md) 准备原展照。使用独立世界的公会测试参数，另指定 QIDENG_TEST_EXHIBIT 为 rain.exhibit 的绝对路径，运行 `python -B guild/it/public_display.py --cache .lab --accept-eula --wardrobe`。检查普通访客可看展照、无法打开藏书清单。另跑 `python -B guild/it/album_privacy.py --cache .lab`。

## qd22 · 个人伙伴与街市

完整下载 GitHub 附件的验收者可直接运行 `python -B verify.py --quest --downloads .lab/qd22-download`。将九个文件放到该目录，先核对发布版再测试。

先读[复验记录与已知限制](reports/QD22.md)、[线上结果与附件校验](reports/QD22-LIVE.md)、[玩家手册](agents/COMPANION.md)与[更新说明](cloud/release/README.md)。从同一个提交的独立检出开始。下列命令均在 `paper/qideng` 运行，使用本机 JDK 25、Python 3.11+、PowerShell 7.2+，独立缓存目录不指向服务器。只有测试机操作者已同意 Minecraft EULA 时才运行带 `--accept-eula` 的命令。

```powershell
python -B verify.py --quest
python -B cloud/release/rebuild.py --cache .lab
python -B cloud/release/update_cases.py --cache .lab
python -B wardrobe/it/profile_pins.py
python -B -m unittest discover -s agents/tests
python -B residents/it/market_walk.py --cache .lab --accept-eula
python -B residents/it/sky_walk.py --cache .lab --accept-eula
python -B society/it/island.py --cache .lab --accept-eula
python -B society/it/village.py --cache .lab --accept-eula
foreach ($case in 'identity','appearance_partner','satchel','companion_garden','ward','consult','outing') {
    python -B "agents/it/$case.py" --cache .lab --accept-eula
    if ($LASTEXITCODE) { throw $case }
}
python -B agents/it/frontier_trade.py --drift --cache .lab --accept-eula
```

1. 重新编译的 14 个插件须逐字节相同。从 qd21a 变化九件，登录插件与摘要相同。禁止将世界、账号、模型原包、语音、私人画册或服务端运行目录提交。
2. 按[行装步骤](wardrobe/COMPANIONS.md)生成四位原创角色。运行 `studio.py` 后以相同参数运行 `agents/it/model_identity.py`。双账号分离保存，重启找回名字、职业、行囊和愿望。未安装特别素材时应仍有六套普通行装。使用自己的两个测试账号，覆盖拒绝资源包、语音关闭、重连和换装。
3. 在百相资源包与普通客户端上核对预设名、声音和实际外观。同名替换文件必须拒绝配表。选「整套采用」再换回原设定，不得消耗背包或改变技能。再测试保护区、换箱、撤销、暂停和断线。只在本机已配置离线语音时跑[语音复验](agents/COMPANION.md)。
4. 公会完整升级需按 qd20 准备无账户的回环地图和授权陈列。将 `QIDENG_TEST_LENS` 指向两行配置，第一行为本机 26.3 客户端文件，第二行为已核验的 [qd21a 图绘包](https://github.com/jcs130/minecraft-ai-friend/releases/download/qideng-paper-26.3-qd21a/qideng-folk-26.3.zip)，均使用绝对路径。设 `QIDENG_TEST_COMPAT=1`、`QIDENG_TEST_TIDELINE=1`、`QIDENG_TEST_VIA` 后运行 `python -B agents/it/upgrade.py --wardrobe --cache .lab --accept-eula`。只在一次性实例中装入旧版。两次重启前分别保留旧图绘和切换新版。原伙伴的暂停与名字、地契及五份凭据都要不变。新账号只有一位伙伴。单独跑 Mineflayer 时关闭 `QIDENG_TEST_COMPAT`，让 `--via` 装一次协议桥。
5. 用 `cloud/release/cortico-world-qideng-0.1.6.tgz` 验证普通和 `--social` 两条路径，见 [Cortico](agents/CORTICO.md)。验收只用临时普通账号，默认 `hosted: {}`。实机手柄验收需要能切焦点、确认、取消与在试衣超时后恢复。移动、治疗、物品与箱子授权要分别检查。

以下为历次验收记录。旧版命令、摘要和版本号用于对应历史提交。

## qd21a · Windows 常驻启动前检查

qd21a 与 qd21 使用同一组十四个插件。先读[更新步骤](cloud/release/README.md)和[实测](reports/QD21A.md)。从开发树在 Windows PowerShell 7.2+、Python 3.11+ 和现有 JDK 25、缓存上执行。只使用自行创建的临时实例，校验配对，不拉起正式服或测试服。

```powershell
python -B verify.py --quest
python -B cloud/release/rebuild.py --cache $cache
python -B cloud/release/update_cases.py --cache $cache
```

从可信发布渠道核对下载包外部摘要后，在空目录解压执行 `python -I -B -S check_update.py`。它应验证 14 件和 `access.sha256`。跨版本检查应证明旧基线能过、只替换新插件却保留旧摘要会被两个独立入口拒绝，补齐匹配摘要后再过。不要将运维故障样本应用到正式实例。

## qd21 · 樱渡里、驿车和第一天

先看[本次记录](reports/QD21.md)和[普通玩家操作](commons/README.md)。按下方 qd20 的说明准备缓存、脱敏建筑、回环实例和 EULA。不要指定已在运行的服务器。测试脚本会建立独立目录。普通配对实验不需要保管人、相册旧片、托管账号、语音同意或推理服务。首次构建按开发入口和发布目录重建十四个插件。

```powershell
python -B -S commons/guide.py "$env:TEMP/qideng-homes-26.3-qd21.html"
python -B commons/gardens.py --cache $cache
node guild/it/home_reader.cjs
python -B guild/it/homestead.py --cache $cache --wardrobe --accept-eula
python -B guild/it/homestead.py --cache $cache --wardrobe --accept-eula --via
python -B guild/it/garden_views.py --cache $cache --wardrobe --accept-eula --client-home $clientLab
python -B guild/it/home_upgrade.py --cache $cache --wardrobe --accept-eula
python -B guild/it/tide.py --cache $cache --wardrobe --accept-eula
```

* 原生与兼容客户端分两轮跑。按[手账](guild/STUDIO.md)准备 Mineflayer 和 Via 的本地依赖，使用 `--via` 时不要重复设置 `QIDENG_TEST_COMPAT`。可设 `QIDENG_TEST_TIDELINE=1` 同时启用实验服南岸。图形回归要求另备 26.3 隔离客户端和 Controlify。无需上传客户端。
* 两人用相同样式分别入住，检查重复按钮、跨世界、旧命名地点、取消、木桶、耕作、越界与重连。实际在近聊发「回家」「回城」「家园」「安家」，另一人能收到，发话人不应离开或弹出宅地界面。按 `/回城` 再走动时无进度。独立账号已保存的 `/home 名称` 仍可用。
* 用 [reader.cjs](guild/mineflayer/reader.cjs) 的可选 `home` 信息比对地契、实际方块和系统回执，确认一人七步完成，另一人可暂停，不能代读。控制器回归检查从交换副手键到选院、看房、确认和退出。先看房不登记。
* 升级脚本只在新建、已验证回环地址的实验目录切换五个 JAR。第一次启动用已发布的 qd20a，第二次验证升级，第三次故意让样本标记不成对，应仅有一次 `HOME unavailable`。还原配对标记后再次启动，同一账号同一地契。**不要在正式环境破坏标记或试领地**。只用控制台 `commonscheck` 查汇总。
* 至少同时回归一次世界任务及个人账本。官网或相册如需复测，用下面 qd20 的专用网页实验，不绑定真实作品。

## qd20a · 海草、占位与续建

按下一节准备缓存、独立测试实例和三份脱敏建筑文件。在 `paper/qideng` 执行以下检查。详情见[本版记录](reports/QD20A.md)。这些命令只处理脚本自行创建的回环实验服，不接收外部服务器地址。

```text
python -B guild/it/quay_upgrade.py --cache <cache> --accept-eula --wardrobe
python -B guild/it/tide_veto.py --cache <cache> --accept-eula --wardrobe --waterlogged
python -B guild/it/harbor_stages.py --cache <cache> --accept-eula --wardrobe --plants
```

第一项先用锁定的旧版故意触发一次暂停，再只换公会插件。应自动续建且不丢交付份数。第二项故意在含水台阶、装物品的木桶处各拒建一次，除此之外不应出现服务端错误。第三项应留下三处水草，完成五期、4,766 格与 11 条步行路线。关闭后的测试副本可用[海湾离线验收](guild/TIDES.md)检查。不要向线上发测试许可或代替玩家推进进度。

## qd20 · 新服、西墙与官网

检出 `feat/qideng-pure-paper-26.3`。先读[本轮记录](reports/QD20.md)。以下均在开发副本运行。手记与站点的安装包只依赖公开源文件，不含世界。复核三份清单从 `paper/qideng` 执行。

```text
python -B verify.py --quest
python -B cloud/release/rebuild.py --cache <cache>
python -B guild/it/album_privacy.py --cache <cache>
python -B guild/it/harbor_cases.py --cache <cache>
npm ci --prefix portal --ignore-scripts --no-audit --no-fund
node --test portal/tests/portal.test.mjs
```

1. 在已确认 EULA 的独立世界，按[庭院](guild/COURTYARD.md)、[手账](guild/STUDIO.md)和[官网联动](portal/README.md)准备输入。只做普通访客验收时，使用脱敏的房间与庭院，保持旧影和保管人绑定为空。命令 `python -B guild/it/portal_link.py --cache <cache> --accept-eula --wardrobe --pages` 测到浏览器。再加 `--via` 测 26.1 兼容层。用相应协议的 Mineflayer，分别核验同墙不同像素、双人合影、个人书页和署名、同意范围、撤图联撤以及重启后旧号。
2. 执行[世界任务](guild/TIDES.md)中的否决、共建、战斗和五期实物复核。首期两人交付 5 和 3 份，必须拦住旧订单，个人箱按本人结算。未参战的旁观者不改变进度。查占位拒建与三份原物品保留。加速日历只在合成世界运行。用 `python -B guild/it/portal_tide.py --cache <cache> --accept-eula --wardrobe` 在一个保持打开的世界任务页面查看交付、首领剩余生命、停服与恢复、平潮。
3. 核对[网站部署边界](portal/README.md)。在合成测试中让浏览器用匿名身份读取。游戏和官网的展出权限分开，同意官网后，合影第二人也须确认。检索一张已撤展作品的图、预览和正文都应为 404。断开回环上报后公共数据返回 503。网站不提供私人相册或新服指令通道。
4. 只读线上复查运行 `python -B -S portal/tests/online.py --images`。该脚本用 Python 标准库检查匿名接口、时间戳变化、旧站入口、下载、地图与 47 个静态文件。另用 `python -B portal/tests/layout.py --live` 打开六页并检查旧账号入口，不进行登录。用日常客户端连服前另看[客户端说明](cloud/release/README.md)。请勿在正式角色或地图上做破坏性验收。

首次实验请检出发行后的开发分支验收脚本。没有 `QIDENG_TEST_BASE` 时庭院与南岸的回环套件会先生成 37 个区块并释放临时加载，再进入装有公会的实验。只需脱敏建筑、独立账号和本机测试环境。不要为此恢复保管人档案。带 `--pages` 的照片测试会保持两份真实网页同时打开，等待游戏撤展使照片与插图日记从网页上消失。复核输出中应有 `PASS already open photo and illustrated diary cleared without manual refresh`。

## qd19 · 故人来信和两家合办

开发分支 `feat/qideng-pure-paper-26.3`。本期公会 0.8.1。先看[本版报告](reports/QD19.md)和[西街说明](guild/README.md)。已装好 qd18b 的栖灯实例升级时，**仅在栖灯空服停机并验证整套备份后替换公会插件，不重装地图**。独立复验用新建回环测试服和合成角色，不复制正式账号库或角色。公开更新包只含代码与规则，地图由服主单独保管。

1. 按下方说明重建，再运行 `python -B guild/it/continuity.py` 和 `python -B guild/it/policy.py --cache $cache --outcomes "$env:TEMP/qd19-outcomes.tsv"`。检查 92 个开篇路径、80 条续篇、1,120 组项目与选择、3,120 次合办结算。用 `Get-FileHash` 比对导出数据与 `reports/qd19/outcomes.tsv`。手记在「街巷百工」搜「少一拍的船谣」，试试切换第一回选项。第二、三回各自可选，落款默认折叠。切换上期工程和结果，核对接应人的名字、去向和材料。
2. 用独立缓存、私有方块归档和自己的 EULA 授权，按[公会复测说明](guild/README.md)启动全新的临时目录。分别复验途中升版、两名访客的不同账户、到期未完成的工程、旧卷和没有记录的城议。试着拿上次的旧按钮点第二遍，不应再扣货、推进或发奖。
3. 跑完合办实测，检查第四回得三印、买空阿禾的面包，第五回发布「不响的面包铃」。原来四个面包不抵新做的一份，收完回信只有一家盖印。第二天两人都能按同业价交易，另一人看不到原主的落款、印记或合办进度。再试第六回出城，接单后换期不能改搭档。加速战斗只验回执，普通难度另测。远征后在第一位见证人跟前打开「往来书」，走远再按「听…说」。应提示「这一步替你留着」，信件、合办簿和物资未变。回到身边再看，旧按钮无效，新按钮只推进这封信的一步。自动复验在这一步应出现 `PASS fresh joint confirmation, stale click ignored` 和 `forced`。最终读回六封信、两个不同的合办印。
4. 客户端可选项用独立 Fabric 26.3 环境。保留未加参数的 `remember.py` 所在测试目录，向 `pad_letters.py --completed` 传它的 `qd-xxxxxxxx` 目录名。原本没有旧档或不愿启用语音也能读信。虚拟 Controlify 验收翻回第一回、前往下一封、返回、按篇名续读和确认。

以下是公会依赖和隔离地图已准备好后的命令。在 `paper/qideng` 执行。所有测试脚本使用各自的新目录。来信回归只在新库预置首期工程为夜航复灯，收货和换期仍由插件结算。地图转换脚本不参与这次操作。

```powershell
python -B guild/it/letters_route.py --cache $cache --wardrobe --accept-eula --from-qd18b
python -B guild/it/remember.py --cache $cache --wardrobe --accept-eula --finish
python -B guild/it/remember.py --cache $cache --wardrobe --accept-eula
python -B guild/it/remember.py --cache $cache --wardrobe --accept-eula --legacy
python -B guild/it/cooperate.py --cache $cache --wardrobe --accept-eula
python -B guild/it/pad_letters.py --cache $cache --wardrobe --client-home $client --accept-eula --completed $readerLab
```

## qd18b 回归入口

公会 0.7.5。已装 qd18a 的实例升级时只换公会 jar，保留两份安装记录，**不发任何施工许可**。用 `letters_route.py --from-qd18a` 在一次性回环服先装 qd18a 签雨笺的信并交出纸，再关停升级，核对两份记录、已签步骤和回执，续到第二封。不要用线上玩家测试。

先编译公会及依赖，再运行 `python -B guild/it/roster.py --cache $cache --accept-eula`，独立空服比较 4,000 对，要求 `fixedExtras=0`。旧方法的额外生成数随随机数变化。用私有图另跑 `live_trial.py`，从出生地步行、询问、完成普通前三层和手册离队。记录食物、层末生命、物品、出勤和退出后的房间占用。配装和坐标查询见 [实测边界](guild/REPORT.md)，不要把一次通过当成固定通关率。再跑三档矩阵，按加速结算另记。

手记的「灯河年历」应当能按键换日。第一天四组同路，第五天四组路线不同。点击各自派遣应跳到对应地图位置。导出两份样本请按 [公会说明](guild/README.md) 核对。

### qd18a 街阶升级和回归

0.7.4 在 qd18 的海岸版地图上运行。空白回环服首次施工后，核对 `WEST steps=4 lanes=4 changed=30` 只出现一次。另用 `east_steps.py` 从 qd18 存档升级，对照无许可、有许可、隔次启动三种状态。加 `--block` 的一轮会在工作台去处放一只木桶，预期拒绝两处施工并保留三块面包。脚本从仓内保留的 qd18 发行包取旧版公会插件，只在一次性实验目录使用。

新号和老号各走一次。首次落在广场的玩家面向街门，老号在塔前退出再登录应保留原下线位置。步行验收时不要用传送替代走路。按 `west_walk.py` 走一次广场、青幡、红幡、公会、报亭、塔前工坊。关注新号落点、桌子移位、路签转向和重连位置。面对叹号会直接与当事人互动，开手册要移开视线并保持双手空着。逐店用例 `all_counters.py` 允许实验台提供移动和材料，独立核对 40 位居民、80 笔买卖、拒接不签单、提货和浮空岛小票回城重启后续接。组队另核对塔牌不显示姓名。真实客户端手柄用例见 [公会复验](guild/README.md)。

先核对 [西街交接记录](reports/QD18.md) 和 [公会分阶段记录](guild/REPORT.md)。沿用下文的 Paper 26.3 #277、JDK 25、Python 3.12 与插件缓存。独立验收请检出整个开发分支。除了构建需要的资源，`verify.py` 还核对 `docs/cloud-city`、`paper/docs`、`paper/integrations` 和 `paper/plugins/AgentFriend` 中的文档和规则链接。公开仓库没有主世界和私有建筑归档。离线读代码、重建手记和验证规则无需世界、账号或模型。请从 `paper/qideng` 执行。

```powershell
python -B verify.py --quest
python -B -S guild/preview.py "$env:TEMP/qideng-guild-26.3-qd20.html"
Get-FileHash "$env:TEMP/qideng-guild-26.3-qd20.html"
```

完整复建请在单独的开发工作树使用 JDK 25.0.5 和 Python 3.12。需要仓库里的 `assets/cloud-city/qiandeng-v3.schem` 与 `paper/integrations/qiandeng-hud-pilot`，避免只检出 `paper/qideng`。运行 `python -B cloud/release/rebuild.py --cache .lab`，按模块构建并逐字节核验十四个 jar、更新包、图绘、立体图鉴和清单。只写构建目录与依赖缓存，缺少的编译依赖从原有下载地址获取并校验，不启动服务器。压缩库或 JDK 不同须区分编译差异与 ZIP 压缩差异。

如果先做无服务器的策略测试，将已验过摘要的更新包解压到临时目录并传入 `--plugin`。依赖从隔离缓存下的 libraries 获取。与仓内 4480 组样本对照。另看四行 `PASS year` 和一行 `PASS matching weather and visitor`。同一天气下的 365 日推演及边界见[公会报告 N](guild/REPORT.md)。

```powershell
python -B guild/it/policy.py --cache .lab --plugin "$extracted/plugins/qideng-guild.jar" --routes "$env:TEMP/qd18-routes.tsv"
Get-FileHash "$env:TEMP/qd18-routes.tsv",reports/qd18/routes.tsv
```

实服流程仅可在已同意 EULA 的独立回环测试目录使用合成身份。按 [guild/README](guild/README.md) 准备 nbtlib、numpy 及对应的服主私有 `districts.qba`。新验收不要借用任何线上世界、安装令、数据库或账号。初次可直接使用随交付的地图，跳过提取。

```powershell
$env:QIDENG_TEST_ATLAS=(Resolve-Path -LiteralPath $privateAtlas).Path
if ((Get-FileHash $env:QIDENG_TEST_ATLAS).Hash -ne '7f6fa999d4162179b4485569f67089e67e3d66dea9c74b3feea1462968854534') {throw 'unexpected atlas'}
Remove-Item Env:QIDENG_TEST_BASE -ErrorAction SilentlyContinue
foreach ($case in 'permit','build_city','east_steps','west_walk','market','all_counters','party','letters_route','apprentice','homecoming') {
    python -B "guild/it/$case.py" --cache .lab --accept-eula --wardrobe
    if ($LASTEXITCODE) {throw $case}
}
python -B guild/it/permit.py --cache .lab --accept-eula --wardrobe --block
python -B guild/it/east_steps.py --cache .lab --accept-eula --wardrobe --block
python -B guild/it/homecoming.py --cache .lab --accept-eula --wardrobe --by-sea
python -B guild/it/parcels.py --cache .lab --accept-eula --wardrobe --dawn --news
foreach ($mode in 'all','rotate','reverse','tower','adventure','hard') {
    python -B guild/it/expeditions.py --cache .lab --accept-eula --wardrobe "--$mode"
    if ($LASTEXITCODE) {throw $mode}
}
```

从 build_city 的输出取得 `$labName`，关闭后的副本执行 `python -B guild/port/verify_saved.py "$env:QIDENG_TEST_ATLAS" ".lab/$labName/lab/dimensions/minecraft/overworld" --west`，核对 137 个落脚点、282 个区块标记、58 间、716 个候选刷怪点和 28 段连接。

独立验收请额外记录实际账号权限类别、日期、版本、构建摘要、实验目录编号及失败步骤。带 `--block` 和许可不匹配的用例预期拒建，不能从中移除原有容器。两次完整长篇分别走不同证人与结局，检查换日不改签、远离委托人不扣物、旧按钮不可重放、跨人接续只写一份晨报、公灯与个人履历独立。手柄和可选图绘需另用有授权的 Java 26.3 客户端。基础矩阵使用加速战斗，普通难度的实战节奏请单列。复验不需要访问现役千灯纪。

## qd17 复验入口

请先看[灯河六章的记录和实拍](reports/QD17.md)。在独立工作树按下文准备 JDK 25、Python、缓存和各模块依赖。核对 `cloud/release/SHA256SUMS`。以下命令从 `paper/qideng` 运行。带 `--accept-eula` 的命令仅供已经接受 Minecraft EULA 的测试者使用，只在新的本地回环测试目录建立世界，使用合成账号。各脚本依次执行，避免共用写入中的构建目录。

```powershell
python -B verify.py --quest
python -B -m unittest discover -s agents/tests
python -B society/it/chapters.py --cache .lab --accept-eula --wardrobe
python -B society/it/chapters.py --cache .lab --accept-eula --wardrobe --alternate
foreach ($case in 'letters','invitations','correspondence','channels','guide','natural','village','island') {
    python -B "society/it/$case.py" --cache .lab --accept-eula --wardrobe
    if ($LASTEXITCODE) { throw $case }
}
python -B society/preview.py .lab/qd17-preview.html
```

- 两个客户端站在同一处。甲走到木槿前，双手空着按交换副手键，选择一条线索。拉远后不应能用旧按钮答应，回到现场再确认。乙隐藏标记后，不能收到甲的问号。拿着物品按键仍应正常换手。
- 通过「打开任务指引」看路签。去找闻潮，再回木槿身边。确认开场、神态、证词和结尾，重启后查看手记和来信。第二轮使用另一组答案，六章都应有不同证词和记忆。重读不再次推进。
- 测试旅人、居民、伙伴三类联系人。验证主动邀约、拒绝、静音、暂停伙伴后旧界面失效、地标与当面会合、跨重启同意状态和清空正文。用第二个合成访客核对隐私。不要在日志或测试数据里使用实际玩家信息。
- 有独立测试客户端时，用 `python -B society/it/render.py --client-home <测试客户端> --cache .lab --accept-eula --wardrobe --handbook` 检查资源包和鼠标命中。把 [pad.py](society/it/pad.py) 中校验的两个可选模组放入缓存，用同样命令换成 `pad.py` 并移除 `--handbook`，验证虚拟手柄。可追加 `--modern-ysm <匹配的模组文件>` 检查两者共存。真手柄另按[安装说明](cloud/release/README.md)核对绑定、滚动和退出。
- 有本机语音素材的测试机可将 `QIDENG_LOCAL_SPEECH` 指向隔离语音目录，运行 `python -B society/it/speech.py --cache .lab --accept-eula --wardrobe --chapter`。再追加 `--island` 验证浮岛。未同意不播放，听故事无需开麦。

## qd14 复验入口

见[新版记录](reports/QD14.md)。在独立目录构建插件，准备缓存、JDK 25 和 Python。以下实服命令仅用于已同意 Minecraft EULA 的测试者，需用新世界和合成玩家。所有命令从 `paper/qideng` 执行。先按下文准备 13 个自研插件与行装包。不要与其他测试共用写入中的构建目录。

```powershell
python -B cloud/speech/test_cast.py
python -B voice/test.py
python -B society/it/director.py --cache .lab
python -B society/it/natural.py --cache .lab --accept-eula --wardrobe
python -B society/it/neighbors.py --cache .lab --accept-eula --wardrobe
python -B society/it/sky_letters.py --cache .lab --accept-eula --wardrobe
```

- 新角色应能通过欢迎提示进入居民簿。拿纸换手仍换手，双手空着潜行换手打开居民簿。实测点今日手记和返回小传。
- 普通玩家注视或在附近点名，木槿和苏璃各回答本人两次。核对旁人、日志与私人记忆。普通近聊、点名玩家、全服和私信分别核对。
- 日切、事务回滚、停服多日与见闻隔离由导演测试覆盖。给邻里和书信测试增加 `--local-model` 时，自动回合的 `scripts` 增加，`local` 仅在有效玩家互动后增加。
- 带授权音色的机器另跑 `python -B cloud/speech/audition.py <测试语音根目录>`。设置 `QIDENG_LOCAL_SPEECH` 指向该目录，执行 `python -B skyvoice/it/natural.py --cache .lab --accept-eula --wardrobe`，地面看人及追加 `--island --named` 的浮岛点名各一轮。确认同意前不采集、旧按钮无效、暂停和关闭有效。普通安装不含本机音色和模型。
- 界面实拍用 `python -B society/it/render.py --client-home <测试客户端> --cache .lab --accept-eula --wardrobe`。按发行说明比对包哈希。

## qd13 复验入口

见[实测记录](reports/QD13.md)及[本机扩展说明](agents/CORTICO.md)。使用干净目录、Paper 26.3 #277、JDK 25、Python 3.10+ 和独立回环世界。所有带 `--accept-eula` 的测试须由测试机操作者确认已接受 Minecraft EULA。不要复制正式世界、凭据或居民日记。

1. 在 `paper/qideng` 下运行 `python -B verify.py --quest`。核对五个归档、自研插件、扩展文件与提示内容。用 `python -B agents/assemble.py --cache .lab` 编译，再运行 `python -B -m unittest discover -s agents/tests` 与 `python -B core/it/test_spawn.py`。
2. 运行 `python -B agents/it/frontier_trade.py --drift --cache .lab --accept-eula`。检查三次实际扣款、实物变体、店主身份、实体代次和对应单据。店主在交谈后移动时，应先靠近原店主，再重核货单。新身体不得沿用之前的观察。
3. 运行 `python -B agents/it/outing.py --cache .lab --accept-eula`。本机模型已就绪时加 `--local-model` 再跑一次。核对同一邀请与回复、原方向与落点、双方步数、末距、停止和首登坐标。分别统计托管账号与普通旁观号的 `moved too quickly`。保留失败轮，方向不可达时不要改选另一条路来通过。
4. 按[框架步骤](agents/CORTICO.md)将 `--bundle` 指向 `cloud/release/cortico-world-qideng-0.1.5.tgz`。分别验普通与 `--social`，检查关闭后普通访客仍在。没有配套 SDK 时把框架项记为未测，继续独立的服务器测试。
5. 按 qd12 → qd11 的流程继续验居民、衣装、语音与异地联网。普通玩家可以不装任何托管工具。异机记录中不要包含玩家原话、语音、实际地址与登录信息。

## qd12 复验入口

从 `paper/qideng` 使用已同意 EULA 的独立回环世界和合成访客，沿用 qd11 的 20 插件组合。按[行装构建](wardrobe/README.md)准备依赖，更新 QidengFrontier、QidengSociety、QidengAgents 后再运行[逐人走访和中断测试](society/README.md)。实测范围和已知限制见[本轮记录](reports/QD12.md)。

1. 先用规则执行 `society/it/census.py`，若有本机推理服务再用 `--local-model`。需收到 40 位本人的独立回答，15 位店主均进入等候。重启后核对 40 行交往记录。本人确认清除后个人记录为零，苏璃和米娅的两条街坊关系仍在。
2. 单独执行 `society/it/shop_wait.py --local-model`。离开青岚、向鲁本打开交易时，等候应释放，旧答复不会出现在个人日记中。再上前告诉同一店主另一个喜好，重启前应各留一条新记录。两项模型测试均核对是否采用本机回答，另记超时与回退。
3. 使用 `society/it/courtesy.py`、`society/it/merchant.py --wardrobe` 和 `society/it/approach.py --wardrobe` 复核原生问候、普通交易、三镇商品、实际扣款及交易单据。均加 `--cache .lab --accept-eula`，最后再按 qd11 步骤检查资源包、语音和异机接入。
4. 从 [QidengAgents](agents/README.md) 复建 0.1.4。执行 `python -B -m unittest discover -s agents/tests`，再跑 `agents/it/steps.py`、`survival.py`、`outing.py`、`consult.py` 和 `partner.py`，使用同样的缓存与授权参数。原地看不到台阶另一侧时应拒绝直达。上去后重新取景再下台阶，增加低梁或更换岩浆块后仍应拒绝。依 [Cortico 复核](agents/CORTICO.md)用同一份 0.1.4 包测普通模式及 `--social`。只用隔离身份。

## qd11 复验入口

核对[发行记录](reports/QD11.md)和[人物、记忆与声音](reports/ISLAND_SOCIETY.md)。本轮继续使用 Paper 26.3 #277、JDK 25、空白本机世界和合成访客。沿用前轮依赖，不向本机以外发送问话，不启用真实托管身份。

1. 从 `paper/qideng` 运行 `python -B verify.py --quest`，核对四个归档。按[复建顺序](wardrobe/README.md)准备插件，运行 `python -B society/check.py --cache .lab`。行装复建后再做以下 20 插件联测。
2. 依[命令表](society/README.md)执行 `island.py`、`sky_letters.py`。分别用规则和可用的本机模型验证六位身份、两位玩家记忆、原菜单价格、互通信件、回城取消和重启清除。控制台预期 `cast=34 island=6`，各项计数不能串到地面镇邮。
3. 具备本机音色和 ASR 时运行 `speech.py` 的地面、`--island`、`--island --interrupt` 三种组合。验证来源实体、偏好追问、逐段朗读、撤销和无额外收听人。测试机也需使用合成话语。
4. 用[离线图鉴](wardrobe/README.md)检验 43 套造型及熟人跳转。实机另带匹配的 ModernYSM 执行 `viewer.py --tour`。核对林汐的居民簿与原有地标菜单、三镇交易和回城外观。保留普通客户端与 Windows 两种渲染后端的复核记录。若意外关闭，请登记当时阶段、后端和退出码。
5. 外网由第二台设备实际连接游戏和 UDP 语音复验，分别记下使用的网络、登录与收发结果。请勿提交真实 IP、账号数据、音频或玩家原话。

## qd10 复验入口

请核对[本轮实测与边界](reports/QD10.md)。在自己的隔离目录完成下列测试，保留原有 qd9 复验。不得使用真实托管账号或复制生产凭据。

1. 按[伙伴问答验收记录](reports/AGENTS_PORT.md)核对 40 个单测、配方、问答授权、暂停换代、重连和可选的两套 Cortico。
2. 按[行装构建](wardrobe/README.md)准备完整依赖后，执行 `python -B society/it/courtesy.py --accept-eula --cache .lab` 以及 `python -B society/it/merchant.py --wardrobe --accept-eula --cache .lab`。三位店主在答复后都要短暂停留，分别在超时、客人离开或切入交易后释放。三镇各买一次特产，各扣一枚绿宝石。
3. 有授权的本机模型和六个音色时，按[语音环境](skyvoice/README.md)设置 `QIDENG_LOCAL_SPEECH`，分别执行 `python -B society/it/speech.py --accept-eula --cache .lab --local-model --wardrobe` 和把 `--local-model` 改为 `--interrupt` 的用例。仅连接时不启动引擎，允许收听才预载 TTS，明确私聊后才预载识别。对照两次现场语音和中途撤销。
4. [可选 CE 实验](cloud/craftengine/README.md)只在单独的 21 插件回环服中做。保留一张普通纸对照，兼容版拒包无缺图，接受后仅前三件物品有专属贴图。生产栈仍为 20 个插件。

## qd9 复验入口

先核对[实测](reports/QD9.md)、[灯河百相](society/README.md)和[栖灯行装复建步骤](wardrobe/README.md)。使用独立目录、空白世界、合成账号和本机回环。无需从任何线上实例复制账号、模型目录标识、存档或配置。

1. `python -B verify.py --quest` 检查归档内容、13 个栖灯插件、34 张居民纹理和 43 个立体模型。按[上一阶段](reports/QD8.md)复建 19 个原有插件，再用 `python -B wardrobe/assemble.py --cache .lab` 构建第 20 个。核对输出的校验值与[清单](cloud/release/SHA256SUMS)内对应归档。
2. 普通客户端复核登录前无权限，登录后不强制下载。执行 `/folk pack` 并分别拒绝和接受，检查交易、档案、卸载与恢复。没有安装模组的观察者不应收到衣装握手。
3. 在已安装匹配 ModernYSM 的隔离客户端输入 `/ysm on`，观察另一位普通玩家选择三套衣装、跨世界、重新进入和收起。启用与关闭居民衣装，检查实体 ID、Tab、普通观察者、商人窗口和浮岛导览。检查 `/ysm off` 后的档案清理与普通外观。
4. 按行装说明运行 `--tour`，对照 34 位地面居民和六位浮岛角色。另用 `society/it/village.py --wardrobe` 检查居民双人隔离、工作与重启。只有已备好本机推理服务才加 `--local-model`。写明 Java、客户端版本、渲染后端、退出码、测试目录及未覆盖项。只交付脱敏摘要，不上传含账号的日志。

## qd8 复验入口

先读[本机实测](reports/QD8.md)和[独立账号增量](reports/AGENTS_PORT.md)。在另一台机器重构 QidengAgents 0.1.2，核对十二个自研插件及两份资源包。不要从正式服务器复制账号或世界。

1. 用 `agents/it/nearby.py` 复核登录、真正听众、点名、喊话与私聊排除，站在伙伴旁看向伙伴并点名另一位玩家。伙伴不能抢答。
2. 用 `agents/it/outing.py` 和 `agents/it/partner.py` 复核两人邀请、接话、移动、到达后稳定停下、暂停和重连。使用规则即可。仅已配置同机模型的实验环境可选 `--local-model`。不能用正式角色。
3. [实际画面测试](reports/QD8.md)在独立 Windows 游戏目录分两轮运行，分别带和不带 ModernYSM，查看同一居民更衣、回退和私有档案。有条件时换不同显卡、分辨率复验，关注资源重载是否会导致客户端异常退出。
4. 跑完下方 qd7 的回归，包含 `society/it/merchant.py`。记录操作、期望、实测、版本、截屏或脱敏证据及未覆盖项。保持 `hosted: {}`，未授权角色不得取得控制权。

## qd7 复验入口

在第二台机器单独填写结果。先核对[安装清单](cloud/release/SHA256SUMS)，按[居民说明](society/README.md)在独立缓存运行回环测试。对照[本次报告](reports/QD7.md)、[首次上线记录](reports/QD6.md)和[伙伴测试](reports/AGENTS_PORT.md)。请勿导入正式账号、世界、数据库、声音或服务器密钥。

1. 同时登录两个普通测试号，一人接受 `/folk pack`，一人拒绝。跨镇观察 34 套衣装、头饰、名牌、走路和手部动作。普通村民保持原貌，右键三个店主分别成交一次，只有一次实际扣货。再叠加并分别移除浮岛包和居民包。
2. 用甲号向木槿介绍自己的喜好并请求避雨，检查真实坐标和乙号的空记录。核验换区、断线、过期按钮和未认证时没有额外动作。重启后追问，再确认清除。观察居民无人指示时的交往，点名介绍同镇街坊，检查镇报只出现双方已完成的往来。
3. 实物条件足够时，请锦书拜访白绒，核对两桶羊毛总数、合作记录和重启。缺料、忙碌或离得太远时不应有虚假成交。分别验本机模型和关闭模型两种路径。模型不可用的机器请将本机推理列为未验。
4. 使用本人授权的语音环境测试两轮近聊、转身走远和停止，旁观号听不到私语。确认伙伴默认不在场，邀请、照护、暂停、重登和语音分别复测。托管普通玩家仅使用合成身份。确认登录前无控制权，旧世界动作和重复提交均无副作用。
5. 使用 `society/it/memories.py` 让 qd6 写两条合成访客的记录，再在同一回环目录升级。分别追问颜色和喜欢的食物，核对改口和否定句，测试 `/folk forget 闻潮` 的无效名、取消与确认，重启后检查另一位居民的记录仍保留。结合 `society/it/merchant.py` 同时观察原版交易与衣装。客户端可按[解码步骤](society/README.md)复验两个叠加顺序。
6. 先运行 `agents/assemble.py` 再运行测试。使用[普通托管玩家试验](agents/README.md)核对随身及工作台合成、未授权容器拒绝、授权存取、旧窗口和报价校验，三镇交易均只扣一次。默认不绑定任何人。

## 之前阶段

浮岛交付见[合并与逐格核验](reports/SKY.md)和[六位居民、交谈与语音](reports/SKY-AGENTS.md)。请独立填写复验结论。

开发侧结果见[分阶段记录](README.md)和[联合实测](reports/CITY.md)。**另一台电脑的判定仍为待测**。运行者在服务器侧用新测试世界验证，复核者在 Agent 端按提交和同一输入重放测试。通过一项只标该项。未测、受阻和失败分开记录，不能以文档或接口编译代替运行证据。

## 异机复验顺序

[qd4](reports/QD4.md) 增加千灯纪六套定制音色。执行 `python -B cloud/speech/test_cast.py`。有授权的本机按[配音设置](cloud/speech/README.md)准备六项，在回环中核对 `cast=qiandeng`、合成提问、茶馆私有回音和重启。没有授权文件的机器可复验 `cast=builtin` 和损坏配置的拒绝路径，请单独标记定制听感未验。真人戴耳机按顺序与六位角色交谈，记录米娅听感、发音、串音与打断效果。请勿在验收日志或仓库上传音色文件。

沿用 [qd3](reports/QD3.md) 的资源包握手测试。图形客户端还需实测从 GitHub 下载、自选加载、三个图标、`/sky pack preview` 和关闭后清理。另一名未加载的玩家应继续看到原版图标且看不到私有预览。

从目标分支单独克隆，先记录提交号与工具版本。不要在现役工作目录切分支，不执行仓库根目录的服务脚本。以下命令从 `paper/qideng` 运行，开服前须已同意 [Minecraft EULA](https://aka.ms/MinecraftEULA)。使用 JDK 25 和普通 Python 3.10+，关闭 Python 优化模式。首轮只跑核心，后续各项各建自己的新世界，避免交叉污染。

| 对应检查 | 复验命令 | 应独立核对 |
|---|---|---|
| 百工渡 | `python -B workshop/it/yard.py --accept-eula --cache .lab` 与 `python -B workshop/it/soak.py --accept-eula --cache .lab` | [开发实测](reports/QD5.md) · 双人互斥、交接、原生按钮、配方、演练、实物旗纹和重启不重发。图形端再核对手持物、脚步、气泡、旁观和声音。 |
| 伙伴语音接口 | `python -B skyvoice/it/companion.py --accept-eula --cache .lab` | [联测](reports/BINDING.md) · 未绑定、错代次、撤销、单听众与本机音色。缺少本机音色时只测文字。 |
| 合成普通话客户端 | 按[本地语音环境](skyvoice/README.md)准备缓存与模型，`python -X utf8 -B skyvoice/it/tea_voice.py --accept-eula --cache .lab` | [开发侧实测](reports/SKY-AGENTS.md) · 登录前拒绝语音、协议握手、主动授权、苏璃委托字幕、人形声道、连续帧与结束标志、本机回读、关闭与返程 |
| 浮岛居民 | `python -B voice/test.py`，按[语音说明](skyvoice/README.md)选择模型，再运行下一行的浮岛集成测试 | 原版客户端观察六套服装、四处交互台、对话框、本人换肤和重启记忆。两名 SVC 客户端验证仅本人听到问答、改目标、静音、小组、停用和跨世界。记录设备、首音、口音与同音词偏差，不上传录音 |
| 独立浮空岛 | `python -B build.py pilot-check` 和 `python -B cloud/it.py --accept-eula` | [依赖矩阵与复验](cloud/README.md) · 上游 16 源文件、账本和装备自测。核对新账号跨维、拒绝拆建、回原地、跃空救援、双次装配扣款、离场清理、背包和重启后 MCA 逐格比对 |
| 野外爆炸修复 | `python -B commons/replay.py --accept-eula` | [实测与上线记录](reports/REPAIRS.md) · 测试缩短为 4 秒，常驻 600 秒。观察野外坑、主城防炸、空箱、掉落、玩家补砖、占位暂缓及重启续修 |
| 城务与建筑保护 | `python -B commons/replay.py --accept-eula` | [城务实测](reports/COMMONS.md)和[地标实测](reports/LANDMARKS.md) · 私聊、同意传送、3/5/8 个家、背包、三镇交易与居民重启。另核对主城、神龛保护，矿洞与矿井可挖，起始与城外地宫门柱提示、穿门和范围外同材质拆建 |
| 独立账号 | `python -B access/replay.py --accept-eula` | [实测](reports/ACCESS.md) · 10 插件同服、注册、同地址双账号、未登录指令与语音权限、错误登录、重启和缺包拒绝 |
| 生存世界 | `python -B frontier/replay.py --accept-eula` | [实测](reports/FRONTIER.md) · 全新世界、双数据包、24 条室内路线、22 段道路、特产补货、三组首领和夜袭、重启后不复制 |
| 店主 | `python -B residents/shop_replay.py --accept-eula` | [实测](reports/SHOPS.md) · 15 人私聊与报价、普通右键、实际消费 1 颗绿宝石、特产标记 |
| P0 | `python -B core/it/lab.py --accept-eula` | 两次协议登录、指令、任务 1→0；P0 报告为历史 0.1.0，当前核心 0.2.0 摘要见 P1 |
| P1-01、02、06 | `python -B core/it/tea.py --accept-eula` | 两段距离均 ≤1.5、柜台与原槽、背包、唯一签收、拒绝与重逢 |
| P0-02、P1-03、05 | `python -B core/it/edges.py --accept-eula` | 卸载后不加载、原版警钟、跨世界、断连、换身与满包 |
| P1-04 | `python -B core/it/recovery.py --accept-eula` | 三个窗口累计好感 0→1→2→3，重发不重复 |
| P1-04 异常退出 | 上一条追加 `--abrupt` | 只终止脚本在新世界启动的子进程；另核三次停点和背包 |
| P1 矛盾证据 | `python -B core/it/reconcile.py --accept-eula` | 撤销停止导航，制造柜台冲突后不自动裁决、不记好感 |
| P2 | `python -B residents/check_model.py` 和 `python -B residents/replay.py --accept-eula` | 本机桩、双玩家、12 人、两段统计与重启；真实模型单列 |
| P3 | `python -B voice/test.py` 和 `python -B voice/replay.py --accept-eula` | 策略、SVC 编解码、端口释放和纯文字；Windows 或 Linux |
| P4 | `python -B growth/it.py --accept-eula` 和 `python -B story/replay.py --accept-eula` | 实物、交易、生命、施法事件与 6 个结局组合、26 条个人标签 |
| 联合运行 | `python -B city.py --accept-eula` | 交付的原包裹解锁证词，原玩家仍持有两份面包，关闭后无语音监听 |

运行记录只提交脱敏摘要，单独标明开发机和异机判定。新机器若未具备任何真实模型或客户端条件，保留对应待测项，不使用现役凭据代测。

## 首个里程碑

| 编号 | 操作 | 可判定的通过条件 |
|---|---|---|
| P0-01 | 从提交号干净构建核心，记录 JDK、工具版本、命令、产物 SHA-256，单独放入空 Paper 服 | 无旧模组、模型、语音、玩家型机器人或其他可选插件也能启动，记录 Paper 构建号和核心版本，原版玩家可进 |
| P0-02 | 关闭再启动，卸载测试区块，核对调度任务和实体 | 无多余实体、遗留控制器或重复注册。关闭时待处理操作可追踪 |
| P1-01 | 同一世界登记柜台和收件人，来源 2、在途 0、收件 0。居民接受订单，去茶摊取两份面包并交付 | 逐步观测 `2/0/0 → 0/2/0 → 0/0/2`。到达靠坐标证明，交付靠实际物品与回执证明。仅一次成功，随后恢复原日程 |
| P1-02 | 同号同参重发，再同号改目标。另一个玩家尝试领取 | 重试读回原结果，改参和越权被拒。总数恒为 2，无第二笔交易 |
| P1-03 | 分别测试障碍、原版避险、撤销同行、离开世界和目标区块不可用 | 有明确失败或待核对状态，停止旧路径，不强制加载远端，未到场不记交付 |
| P1-04 | 在取货前、在途、交付变动后但确认前各模拟一次中断，重启并重发 | 无复制、吞货或重复好感。无法证明结果时暂停对账，记录每种窗口的恢复结果 |
| P1-05 | 收件人背包已满，恢复空间后重试。途中切换控制器并让旧回调迟到 | 在途物品保留，旧请求不操纵新身体。接受授权的订单最终只交一份两件包裹 |
| P1-06 | 一位居民提出晚些同行，另一位拒绝。结伴后再分别，重新见面 | 职业、技能与关系历史保持。拒绝时不执行。解除后的共享权限即时失效 |

## 后续里程碑

- **P2 自主性。** 用 12 个合成角色对比空闲和集中活动，记录同场人数、观察时长、MSPT 的中位数与 P95、排队时间和模型请求数。验证模型断连、超时、无效候选、过期计划、记忆边界及无串话。模拟与真实 Qwen4 结果分开，真实环境另查图像输入和上下文配置。
- **P3 语音。** 安排近处同意者、远处玩家、未同意者、静音者和无 SVC 玩家。分别验证听众、打断与文字退路。记录识别和首音延迟，不上传音频与原始话语。
- **P4 成长。** 生物伙伴和村民各自测试换装、交易后背包、学习前后、换身、目标撤销、法力不足、同刻两位施法者、事件取消和插件关闭。接口返回值、效果事件、实际结果分别记录。用[剧情样包](examples/quest/README.md)验两路三结局及跨玩家隔离。
- **可选身体。** 直连玩家、协议桥和托管身体分开记录。验证交接、保存、权限、菜单、旧代次失效，不能把外观显示当作背包或玩家能力已可用。

## 每次交回什么

把实现和自动化测试推到开发分支，附一份脱敏记录。每项记录代码提交号、构建命令与摘要、测试环境、初始条件、复现步骤、期望与实际结果、判定和遗留问题。示例格式如下。

```text
代码提交 <完整 Git SHA>
环境 <Paper 构建号 / JDK / 插件版本 / 空白世界>
复现 <命令或可复现步骤>
P1-01  待测
前后库存 <来源 / 在途 / 收件>
路径与回执 <相对距离 / 合成请求编号 / 状态变化 / 结算次数>
未通过项 <症状与下一步>
```

报告可在 `paper/qideng/reports/` 中另作提交，指回被测代码。公开仓库仅收合成测试身份和脱敏摘要。真实世界、日志原件、角色记忆、对话、录音、模型地址与授权材料留在各自环境。独立验收完成前，开发进度与生产发布分开。
