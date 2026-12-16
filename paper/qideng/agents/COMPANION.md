# 伙伴手册

## 认识你的伙伴

普通玩家和通过同一验证的 Agent 账号都能领取。第一次登录完成验证后，伙伴会在旁边找一块安全的空地。右键伙伴，或按交换副手键在行旅手册里选择「我的伙伴」。点「暂停随行」可以让伙伴休息，重登仍会保留这个选择。备用入口为 `/伙伴`，旧式物品菜单用 `/partner classic`。

| 想做什么 | 怎么操作 | 会发生什么 |
| --- | --- | --- |
| 叫名字、问路或聊天 | 近处看向伙伴，或在附近频道先叫小名 | 只向本人回话。附近频道的提问仍是附近玩家能看见的普通聊天。私密内容请用好友窗口 |
| 出行 | 选择跟随或在这里等 | 等候十分钟后跟上。死亡、换世界、离线都结束上一次的工作 |
| 整理行囊 | 伙伴行囊下方选择取回、装备或拿在手里，再点物品。点击自己的物品交给伙伴 | 左键一组，右键一件。伙伴独有 36 个货位和头、身、腿、脚、双手 6 个装备位。不可套装潜影盒、收纳袋或个人相册和日记 |
| 收菜 | 在自家庭院选择「照料菜畦」再开始 | 找七格内成熟农作物，走到田边、收获、留种补苗。收成归伙伴行囊。可随时收工，最多五分钟或 32 株 |
| 家用箱子 | 看向自家庭院四格内关闭的单箱或木桶，点指定眼前的箱子 | 再选农产入库或取一种原料。取料最多八件。换身、下线、撤销、换箱后均需重新指定。门廊补给桶、双箱、战利品箱、上锁或有人打开的容器无法使用 |
| 生活制作 | 伙伴工坊可选配方，也可点伙伴的职业建议 | 只用伙伴自己的普通材料。需要完整九宫格时，到本人宅地内的工作台，或门廊右侧的工作台 |
| 领料再加工 | 指定箱里备好小麦，站在能看到箱子、伙伴和工作台的位置，选准备一份面包 | 伙伴先算行囊差额，确认后只补足缺口。缺一种获准材料、差额不超过八件的其他配方也可以这样做。箱内不足便不取。取出后工作台失效，原料留在伙伴行囊 |
| 学习照护 | 和伙伴一起靠近登记药师，在研习页先拜师再同意 | 本次随行中生命不高于六成才会消耗 8 点法力照护。换身后重新确认 |
| 守护 | 让伙伴穿上护具，在研习页选择开启本次守护 | 四格内减轻怪物近身伤害，每 30 秒一次。一至四件护具对应 20% 至 35%，每次最多减四点。不会攻击玩家或改变玩家对战伤害 |

职业、名字、同行记忆、学过的本领、物品和暂停状态都随伙伴身份保存。跟随身体是临时的。新身体没有上一位身体的照护、守护或家用箱授权。持有伙伴不会创建托管玩家，也不会打开麦克风。

## 为什么沿用栖灯的服务

[车万女仆](https://github.com/TartaricAcid/TouhouLittleMaid#license)将程序与美术资产分别授权。[扩展示例](https://github.com/TartaricAcid/TLMAdditionExample)和[工作接口](https://github.com/TartaricAcid/TouhouLittleMaid/wiki/添加新的工作模式（中）)展示了如何组织工作。栖灯借鉴工作切换、个人物品、目标选择、条件不足时等待等玩法，按 Paper 的事件、原生寻路与身份重写。没有移植上游模组 JAR、模型、角色立绘、音频或存档。

| 调研对象 | 取舍 |
| --- | --- |
| [MyPet](https://mypet-plugin.com/index.html)、[CompanionPets](https://modrinth.com/plugin/companionpets/)、[MCPets](https://modrinth.com/plugin/mcpets-ultimate/) | 背包、跟随、技能和装备可独立设计。栖灯已有唯一伙伴和成长档案，当前没有再装一套宠物插件接管实体 |
| [Jarvis](https://github.com/iamgadgetman/jarvis)、[MCPaimon](https://mcpaimon.github.io/npc/) | 对话后规划动作有参考价值。保留本机身份、授权和任务执行，普通账号无需提交模型密钥 |
| [Denizen 的 walk](https://meta.denizenscript.com/Docs/Commands/walk) 和 [inventory](https://meta.denizenscript.com/Docs/Commands/inventory) | 参考先走到地点再检查目标的方式。实际工作经栖灯宅地服务核对，伙伴不执行任意脚本或后台命令 |
| [Paper 26.3 的配方接口](https://jd.papermc.io/paper/26.3/org/bukkit/Server.html#getCraftingRecipe(org.bukkit.inventory.ItemStack%5B%5D,org.bukkit.World))、[PDC](https://docs.papermc.io/paper/dev/pdc/) | 用当前世界原版配方核实产物、余物、数量。对存取双方保存独立凭据，给容器本体做标记 |

`agents/host/recipes.py` 同时供协议玩家与伙伴使用。第二个账号不能操作本人的背包或家用箱。QidengCommons 管理地契与种植范围。没有该服务时禁用务农、家用箱以及完整工作台配方。托管席位仍为空，个人伙伴问答开关没有新增取物或代授权能力。

## 维护和复测

在独立目录内使用 JDK 25 和现有构建缓存。仅在已同意 EULA 的隔离服运行下列命令，脚本会自行准备测试身份和世界。

```sh
python -B agents/assemble.py --cache .lab
python -B -m unittest discover -s agents/tests
python -B agents/it/partner.py --cache .lab --accept-eula
python -B agents/it/consult.py --cache .lab --accept-eula
python -B agents/it/satchel.py --cache .lab --accept-eula
python -B agents/it/companion_garden.py --cache .lab --accept-eula
python -B agents/it/ward.py --cache .lab --accept-eula
```

`plugins/QidengAgents/partners.sqlite` 与玩家数据、宅地世界、成长和认证库需要一起冷备份和恢复。伙伴物品以 Paper 原始物品数据保存。外部物品移动前先写待核对记录，应用到游戏后再提交。跨 SQLite、玩家档案和区块的写入不能在崩溃时保证同时落盘。若出现待核对、回执或校验值不符，暂停相应行囊或箱子，保留现场和备份人工核对。不要清空记录后重试，也不要凭一次超时重复发物品。

### 26.3 #277 回环记录

- 59 项原有协议单测通过。真实 AuthMe 和 QidengAccess 校验前无控制权。首次获赠后改名、换职业、拜师、照护、暂停、重新召回和重连通过。合成账号生命从 9 恢复到 13，未授权时没有播报。另用邀请模式验证旧代次及跨主人请求被拒。
- 两名普通玩家各一位伙伴。一人暂停后关服重开，仅另一人的伙伴恢复。装备和行囊保持原数。一次点击一件、套箱拒绝、热键拒绝、重复回调无效。交给伙伴的一根橡木原木变成四块木板，玩家身上的另一根不动。
- 40 个配方经 Paper 核对产物及数量。实地收胡萝卜后原位补苗，未熟植株保留。主人背包无新增，伙伴入库成功。十个小麦中按需取三个做面包，箱中余七个。另测单次取八个、访客指定失败以及原坐标换箱不承继许可。
- 真实守护测试以三次相同的五点怪物伤害对照。未同意、已同意且穿戴一件护具、冷却中，生命依次从 20 到 15、11、6，手记只记一次。未穿护具不能启用。

### 伙伴换装和语音

右键自己的伙伴，打开「行装与名字」。四位女声职业和两位男声职业分别挑选同声部的外观和声音。在「挑选声音」先试听，再决定是否保留。改小名或换行装仍是同一位伙伴。每个职业记住上次的搭配。换装会换代，重新确认本次随行的照护、守护和箱子许可。关闭伙伴不会删除行囊。

普通客户端可用全部操作。接受服务器资源包可以看到专门绘制的皮肤与手册。自愿安装适配 26.3 的 ModernYSM 并开启行装和居民显示后，原地换成立体外观。只有主人收到自己伙伴的外观、交互及语音。六套公开的伙伴衣装与三套玩家衣装、四十套居民行装共同构成内置目录。玩家不能把居民或伙伴外观选到自己身上。

在语音面板开启收听，连接 Simple Voice Chat 后可以试听。另行同意本地识别并选定伙伴，试着说“伙伴，帮我做一份面包”。也能近距离看向伙伴或叫名字打字。普通聊天不会自动授权麦克风。跟随、等待可直接表达，取料、做物品、用箱子仍要确认。

#### 本机合成

- 安装包默认沿用 MOSS 本地音色库。内置 111 种声音，60 种女声、51 种男声。在新服单独的 plugins/QidengSkyVoice/partner.properties 写入 `backend=cormy` 后，伙伴优先走回环 8017 的 Cormy-TTS。目录中有 71 个一一对应的定制声线。遇到繁忙、缺少该音色或合成失败，回到同一人的本地音色，不借用别人的声音。
- `backend=litellm` 是备选入口。仅供管理员确认 127.0.0.1 的 4000 端口已将 Cormy-TTS 固定到同机服务时使用。需要单独保管的仅限本机模型的 litellm.key。接口沿用 [LiteLLM Speech](https://docs.litellm.ai/docs/voice)，本次未启用此模式。不使用旧服密钥，不允许任意 URL，不发到云端。
- 只给当前主人单播。身体、代次、距离、语音连接、同意状态在播报前再次验证。仅缓存少数写死的通用短句，聊天、动态答复和录音不进入该缓存。

#### 隔离回环复测

在 paper/qideng 下使用同一缓存和 JDK 25，先完成语音、社会、行装和伙伴构建。语音试验需要本机离线语音依赖，另将 QIDENG_LOCAL_SPEECH 指向新服的 speech 文件夹。所有脚本仅用合成身份。

```powershell
python -B agents/it/appearance_partner.py --cache .lab --accept-eula
python -B agents/it/voice_partner.py --cache .lab --accept-eula
python -B agents/it/voice_partner.py --cache .lab --accept-eula --cormy
python -B agents/it/voice_partner.py --cache .lab --accept-eula --cormy --input
python -B agents/it/partner_views.py --cache .lab --accept-eula --client-home $lab --modern-ysm .lab/openysm-fabric-26.3-5.jar
```

初测在 Paper 26.3 #277 上完成。双账号测试覆盖主人可见、旁人不可见、资源包切换、改名和按职业恢复装束。行装编解码 148 项通过。实机 Fabric 26.3、ModernYSM 2.6.6.6-5 和 Controlify 虚拟手柄验证右键打开、焦点移动、换装、音色列表、工坊、手记、行囊、切回普通外观和暂停召回。SVC 同一背景问答，MOSS 收到 200 个实体语音帧，Cormy 分两段收到 243 帧，离线识别回读通过。再用合成麦克风请求做面包，主人收到 104 帧，定制音色命中、无回退、无错误。合成速度与帧数随负载和声音而变。

### 名字和人设

初次见面叫“游戏账号名的伙伴”。旧存档已取的小名保留。可在「伙伴人设」取小名、恢复默认名、选择性格、写来历及心愿。职业名只决定初始设定和推荐搭配。换职业后仍然是同一位伙伴。对方只看得见自己的伙伴。输入会保存在本服，来历按第一人称填写，避免填写隐私信息。性格和来历影响问候及故事，和授权无关。

在独立测试世界执行 `python -B agents/it/identity.py --cache .lab --accept-eula`，固定 16 位普通合成账号和第二个玩家都通过了自己的登录验证。设置俏皮、花店来历和樱花心愿，拒绝网址，取小名后换修桥匠，询问过去和日常问候都得到自定义回答。另一人没有读取到任何设定。暂停召回、关服再开和恢复默认名后，伙伴 ID 和单独设定的人设保留。对照 `appearance_partner.py` 的普通皮肤、装束分职业记忆及双人隔离复验通过。
