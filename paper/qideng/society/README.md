# 灯河百相

三镇一渡与浮空岛的 40 位居民共用一张居民簿。各人有自己的名字、职业、外观、脾气、旧事、心愿、熟人和经历。云津里、杉岚宿和白石镇各有四名街坊、五位店主，百工渡有七名工匠。[地面人设表](src/main/resources/people.yml)中的首列是稳定角色 ID。浮岛六位沿用 [SkyRole](../cloud/src/main/java/org/qiandengji/hudpilot/SkyRole.java) 的身份、身体和服务。个人伙伴由[伙伴插件](../agents/README.md)管理。

[灯河六章](FOLIO.md)为六名委托人和同章证人提供独立的画面、选择与线索。看向带标记的人，双手空着按交换副手键即可。故事按玩家保存，在居民小传点「通信」可进入[朋友会话](../commons/README.md)。

## 在城里试一试

对话只在普通近聊中识别。`!` 全服、私信和 @玩家 保持原频道。识别到明确点名，即使够不着或对方忙也不会把话改发给旁人。未识别到收件人的普通文字仍是附近聊天。开启本次语音私聊期间会拦下普通近场转发。未开启私聊或已退出时，普通语音仍有原来的听众。别说密码或私人信息。

| 想做什么 | 用法 |
| --- | --- |
| 认人 | 双手空着按潜行和交换副手键，默认 Shift + F。也可点欢迎消息里的「居民簿」。翻看小传、作息、心愿和今日手记。 |
| 看画册 | 登录后自动请求[五地画册和角色衣装](FOLIO.md)，接受后从 GitHub 获取约 15 MiB。`/folk pack off` 只卸下这一个包。拒绝仍可看原版人物、文字小传和职业配色。 |
| 立体衣装 | 使用匹配的 ModernYSM 模组时，默认开启[栖灯行装](../wardrobe/README.md)。用 `/ysm residents off` 切回当前的普通外观，保留原交易和对话。 |
| 右键 | 普通右键街坊即可读到本人的台词，直接输入回复。手持绿宝石可交易，店主照常打开货单。接受登录时的可选资源包后，立绘与伙伴皮肤无需 YSM。`/folk pack off` 可停用自动提示，`/folk pack` 恢复。 |
| 聊天 | 靠近并看着居民打字，或叫名字，例如“木槿，今天去哪儿？”店主 4 格，工匠 6 格，街坊和浮岛 8 格。目光要落在本人身上，隔墙、打烊或忙碌时请稍后再试。居民簿也保留输入框。普通右键照常交易。 |
| 改变行动 | 在桥头对木槿说“我喜欢蓝色，能去棚下避雨吗”。她会自行决定是否动身。下次再问“还记得我喜欢什么颜色吗”。另可用 `/folk talk 木槿 你小时候是怎么认路的`。 |
| 介绍街坊 | 在沈穗身边说“请你捎信给江舟，问问鱼行最近的生意吧”。只向同区、已加载、64 格内的居民提出联系。收信人自己回答。两人交流时不转发玩家原话。 |
| 看工匠协作 | 用 `/workshop go` 到百工渡，在锦书的页面点“去找白绒”。等工单空闲，观察两人走近、交谈、接受或婉拒。羊毛足、双方在桶旁且锦书还缺料时，白绒可以亲自备六团。 |
| 看镇报 | `/folk news` 只列居民之间实际完成的往来。每对街坊显示最近一件，最多六对。点击名字看小传。没有新往来时会显示空报。 |
| 看和清除自己的记录 | `/folk memory`、`/folk memory 木槿`。`/folk forget 闻潮` 只清除与闻潮的记录，或 `/folk forget` 全部清除。两者都要再次确认。清除居民记忆不影响伙伴档案、交易和街坊关系。 |
| 语音 | 连接 Simple Voice Chat 并退出语音组，点提示或居民簿的语音按钮，同意后对着本人说话，或在附近先叫名字。可以暂停识别、只收听、全部关闭。详见[音色表](../cloud/speech/README.md)。 |

请勿把密码、联系方式或私人信息写在命令或对话里。对话框只送给服务器。服务器及其他插件可能有独立日志。不要把离线游戏连接视为保密通道。

## 在浮空岛认识苏璃

输入 `/sky` 登岛，在 `/sky warp` 选择茶馆。普通右键打开茶点，潜行右键私聊。`/folk 浮空岛` 可以查六位的小传。`/folk near` 打开最近一人的档案。对苏璃说“我喜欢蓝色”，再问“我喜欢什么颜色”。换一个人说话，对方不会读到这条记录。

点“指指米娅的位置”，苏璃会转身指向公会，显示米娅所在的坐标。点“请给米娅捎信”，两人各自决定要不要聊，旁人只有在能看见其中一人、离她不超过十格时才能看见这封公开信和回信。信里不会转述玩家原话。林汐和薇拉、巴顿和艾伦也各有往来。无人旁观时不安排新信件，同一对居民两次通信至少间隔半分钟。

[岛上居民](src/main/java/city/qideng/society/IslandLife.java)与地面居民共用私人交谈队列与日记。自动通信服从同一间隔，每封信最多一问一答，有私聊时让路。`/folk news` 只显示已完成的通信摘要。原来的上次服务主题和个人交往记录分别保存在玩家存档与居民日记里。`/folk forget 苏璃` 确认后清除这两项，不改变余额、任务、羁绊、居民之间的通信或她对其他玩家的记忆。

## 改口、追问和清除

比如先说“我喜欢蓝色”，再说“我爱吃面包，也喜欢苹果”。下次可分开问“还记得我喜欢什么颜色吗”和“我爱吃什么”。说“我现在喜欢绿色”只更换颜色。“我不喜欢红色”不会抹去绿色。说“我不再喜欢绿色了”会移除这项偏好。

记忆采用[有限词表](src/main/java/city/qideng/society/Taste.java)，按颜色、食物、饮品、植物、天气、活动和其他话题区分。每类保留最近一次明确介绍的内容，一句话同一类别最多三项。未识别的内容不会当成长期偏好。旧版的单条偏好可以直接读取。忘记一位居民时，可先输入 `/folk memory 闻潮` 查看范围，再用该页按钮确认。操作只影响这位居民对你个人的记录。

## 谁决定行动

1. [Society](src/main/java/city/qideng/society/Society.java) 根据 Residents 存档、Frontier 店铺登记和 Workshop 当班名单认人。无主标签或普通村民不能注册。换身体后重验 UUID 和代次，百工渡休班不保留实体。远镇分店按店址独立记忆和配色，共用本职业的基础衣装。
2. [Life](src/main/java/city/qideng/society/Life.java) 只安排有已验证观察者的活动。每轮选人看天气和工作，生成熟人以及一位同区候选街坊。优先补上还没见过或久未见的街坊，点名时只联系指定的人。面谈、镇邮和工坊走动均有距离、忙闲和代次检查。无人区不会为了对话加载区块。
3. [Brain](src/main/java/city/qideng/society/Brain.java) 只把玩家直接互动交给可选的本机模型。每人独立上下文，模型只选本轮允许的动作。计划、街坊交谈和书信先分流给[每日编剧与作息脚本](DIRECTOR.md)，不占模型工作线程。后台脚本和玩家问题分别统计。
4. 主线程执行前再验身份、可见性、距离和工单。走路交还原寻路逻辑，工匠任务优先，店主只在登记店铺内活动。六团白羊毛由工坊库存接口在同一主线程实际扣入、取出和验账。只有成功交接才会增加合作次数。原版交易仍以实际商品窗口为准。
5. [Diary](src/main/java/city/qideng/society/Diary.java) 使用本机 SQLite。玩家按角色与玩家 UUID 区分，街坊按双方角色 ID 区分。只记次数、合作次数、话题标签、分门别类的明确偏好、最近结果、约定和时间，不持久化语音或对话原文。容量 8192 条，写入合并，双方同一事务，清除需等提交后回执。镇报只读取双方都有的居民记录。
6. [Faces](src/main/java/city/qideng/society/Faces.java) 仅在协议 777 上把已登记村民的外观送为 Mannequin，保留服务端 Villager、实体 ID、UUID、交易、寻路和声音。只有相应玩家的资源包成功回执才能切换为专属纹理。无须客户端模组。可选衣装使用[原版纹理覆盖](https://www.minecraft.net/en-us/article/minecraft-java-edition-1-21-9)与[资源包回执](https://docs.papermc.io/adventure/resource-pack/)。居民簿使用 [Paper Dialog](https://docs.papermc.io/paper/dev/dialogs/)，按钮绑定本人和当次窗口，90 秒内限用一次。

## 本机设置

发行包的 `plugins/QidengSociety/config.yml` 默认关闭模型，使用规则。依赖已启用的城镇生活、店主、工坊、语音桥和 PacketEvents。模型设置示例仅适用于已具备本机服务的机器。

```yaml
local-model: true
models:
  r01: qwen4-35b-a3b-nvfp4
  suli: qwen4-35b-a3b-nvfp4
ambient-seconds: 35
visuals: true
```

未覆盖的角色使用同一个默认模型名。仅允许本机 `http://127.0.0.1:18110/v1/chat/completions`，禁代理和跳转，无密钥。服务须支持 JSON Schema。单个后台工作线程、队列两个、同一决策最多使用 3.9 秒的推理预算，每次响应至多 16 KiB。若格式或记忆核对失败且时间充足，可在原预算内请求一次更短的表述，不重复发起游戏动作。拒绝不合约的动作或话语。模型不可用时退回本机规则，单次答复格式失败不会影响其他居民。多人聊天、账号和权限信息不作输入。操作员可用控制台 `folk` 看队列、回退和行动统计，`folk where r01` 查当代位置。自动安排间隔 15 至 300 秒，启动后首轮另有短暂等待。

## 独立复验

使用 Python 3.10+、JDK 25、已填好依赖的隔离缓存和独立回环目录。从 `paper/qideng` 运行。只在接受 [Minecraft EULA](https://aka.ms/MinecraftEULA) 后使用带此参数的测试。不要将旧服玩家数据放入缓存。跨版本测试只使用仓库内已校验的 qd6 更新包创建合成历史。完整测试先编译各模块，随后可单独运行断言。规则版无需模型或音色服务。

```powershell
python -B society/pack.py society/build/gallery.html
python -B society/it/village.py --cache .lab --accept-eula --rules-only
python -B society/check.py --cache .lab
python -B society/it/village.py --cache .lab --accept-eula --local-model
python -B society/it/memories.py --cache .lab --accept-eula --local-model
python -B society/it/neighbors.py --cache .lab --accept-eula --local-model
python -B society/it/speech.py --cache .lab --accept-eula --local-model
python -B society/it/speech.py --cache .lab --accept-eula --interrupt
python -B society/it/island.py --cache .lab --accept-eula --local-model
python -B society/it/sky_letters.py --cache .lab --accept-eula --local-model
python -B society/it/census.py --cache .lab --accept-eula
python -B society/it/census.py --cache .lab --accept-eula --local-model
python -B society/it/shop_wait.py --cache .lab --accept-eula --local-model
python -B society/it/approach.py --cache .lab --accept-eula --wardrobe
python -B society/it/test_speech.py
python -B society/it/speech.py --cache .lab --accept-eula --island --local-model --wardrobe
python -B society/it/speech.py --cache .lab --accept-eula --island --interrupt --wardrobe
```

全员走访 `census.py` 会启用 20 个插件。合成访客在三镇和百工渡由测试控制台移到每位实际居民身边，登岛后通过原有地标菜单走访六位岛民。问话由普通玩家打开档案、提交对话框并接收私聊。脚本逐人检查职业、往事、心愿和首访状态，轮换四种颜色，并请苏璃和米娅互通书信。重启后用一次 `/folk memory` 核对每条记录的姓名、次数、偏好和可点击的档案 ID。由本人确认清除后，再从镇报和只读数据库核实两人的书信仍在。资源包协议回执仅用于检查 34 个地面外观与实际实体的对应关系。实际渲染另见下文。

开启 `--local-model` 时另查每次有效回复的本机计数。模型不可用、超时、回答被拒绝而转入规则，或并发回退导致来源难以确定时，脚本不会把这一轮计为全员模型通过。遇到移动中的店主还应检查距离、双向视线、实体代次与 `dropped`，保留首轮结果。

全员走访和岛上测试须先按照[行装说明](../wardrobe/README.md)构建行装 JAR。去掉 `--local-model` 可复验规则版。语音测试还需按[语音说明](../skyvoice/README.md)配置 `QIDENG_LOCAL_SPEECH`、授权的千灯纪音色和本机识别模型。协议测试会模拟资源包成功与拒绝两类回执，真机需另验实际渲染、语音空间感和按键。见[本次结果](../reports/QD6.md)。

回录长于六秒的回答时，验证脚本在中点附近优先选择能量最低的停顿分段，保持每一帧原始采样，只送往本机识别。每段至多六秒。离线测试检查边界、整帧覆盖和原样保留。识别仍可能受发音和用词影响，门槛包括字幕匹配、故事词以及第二段偏好回忆，结果需分别看。

### 客户端解码与真实交易的交叉检查

`python -B society/it/merchant.py --accept-eula --cache .lab` 在同一回环中开启临时托管买家和一个接受衣装包的独立观察者，核对交易与外观使用的实体 ID。需要 Agents 0.1.1 或更新版本。完整进程退出后测试身份随实验结束，不向线上发包。

如已持有原版 Java 26.3 的本机发行文件，可额外执行下列命令。最后一个参数使用上一步输出的独立测试样本目录，仅含受管村民外观元数据。检查器只读本机已有客户端 JAR、版本 JSON 与 libraries，不需要玩家登录或打开游戏，不下载客户端。

```powershell
python -B society/it/appearance.py --accept-eula --cache .lab
python -B society/check_client.py --jar "<26.3.jar>" --version "<26.3.json>" --libraries "<libraries>" --samples "<folk-client-check>"
```

客户端自带的实体数据编解码器、人物皮肤覆盖、资源包管理器和 PNG 解码器将复验 68 条协议样本，并交换浮岛包与衣装包的优先顺序。此项不负责 GPU 渲染、着色器或客户端模组兼容性。

## 问候和交易

自 qd12 起请一起安装 QidengSociety 0.4.1 和 QidengFrontier 0.3.3。访客在四格内与店主彼此可见、身份和实体代次都有效，提交的问题进入队列后，店主会先停步朝向访客。等候绑定该次提问，最多 120 刻。交谈取消、访客离开或失去视线、进入交易、店主遇险时提前释放。回复时再次核对身份、距离、视线和交易状态。无效回答不发送、不配音、不写交往记录。仅浏览档案不触发停步。

店主答复普通寒暄、招手或婉拒后另留 60 刻，便于访客打开货单。明确去柜台时按原有路径前往。期间不更改村民 AI 标志、工作点、有效交易距离或定价。控制台 `trail status` 的 `listening` 是停步中的店主数，`awaiting` 是其中等候回答的人数。`folk` 的 `shopQuestions` 是本次启动成功开启等候的累计问题数。

`shop_wait.py` 需要本机模型，分别在青岚和鲁本等候回答时离开及开货单，再与相同店主交谈。它核对迟到回答作废、记忆只写入一次、原交易和本机模型计数。为区分模型与规则结果，建议与 `census.py --local-model` 依次运行。

2026-12-15，在 Paper 26.3 #277 的 20 插件隔离服，曾复现沈穗答话后离开 2.95 格托管交互范围，动作按原门槛拒绝。修正后再次运行 `society/it/merchant.py --wardrobe --accept-eula --cache .lab`，三镇均完成同一店主的问候和一笔真实特产交易，旁观者看到的衣装和实际店主共用实体编号。另以 `python -B society/it/courtesy.py --accept-eula --cache .lab` 复验，等待店铺区块进入更新后，由真实协议的潜行点击触发，各次收到对应店主的回答。三人答复后观察 1.15 秒，位移均为零。千代约三秒后恢复寻路，艾妲在访客离开后和沈穗在打开交易后各约 0.2 秒内释放。关服后 15 位店主仍在各自店内。

另用 `approach.py` 让买家从门内走向当前可见的店主，先核对身份与代次。未在互动范围内时读回拒绝，再通过普通移动靠近。只对明确在发出前被拒的距离或目标变化做有限次重新观察，不重发交易。买家按实际打开的货单成交，由另一名访客同时观察衣装与实体对应。

前两次过早操作新商铺的测试中有一次未看到停留，一次没收到预期问候。后者在新区块未生成完立即停服时同时出现 Paper 的异步 POI 报错。测试现核验实际姓名前缀，失败也先退出访客并执行存盘。没有修改服务端内核或放宽权限。
