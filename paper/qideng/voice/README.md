# 栖灯近场语音 · P3

安装 [Simple Voice Chat Bukkit 2.6.25](https://modrinth.com/plugin/simple-voice-chat/version/5OqsnSs7) 并在客户端连接语音后，验证后默认能听到角色回答。右键三镇街坊并看着对方即可直接说话，目标限四格内同一位，最长 30 秒。转身、告别、离开或断开会结束。交易和路过不会开启对话。打开设置可点聊天栏的 **〔语音交谈〕** 或居民资料页的语音按钮。地面和浮岛共用「灯河 · 语音交谈」面板。打开面板和关闭面板都不会授权。没有语音客户端仍可打字看字幕。

- **只听回答** 开启居民和已邀请伙伴的私有声音，不转写发言。
- **持续交谈**（旧版手动模式为「同意收听与本机转写」） 开启本次私聊。看着居民直接提问，或先叫名字，如「木槿，能说说薄荷的故事吗」。身边没有可见角色时暂停转写，私聊期间仍阻止普通近场转发。每句最多六秒，停顿 400 毫秒分句。岸上、三镇和浮岛角色都要符合各自的交互半径，最远八格。
- **结束私聊 · 保留收听** 停止转写，也可随时点聊天栏的 **〔结束私聊〕**。有可见角色时可以说「结束私聊」或「关闭居民语音」。私聊结束后先松开发言键半秒，再和玩家说话。**全部关闭** 同时关闭本插件的播报。只听回答与全部关闭会记住，点「恢复右键交谈」重新启用。QidengVoice/config.yml 设置 `automatic: false` 可使用原手动模式。

每页按钮限本人在 60 秒内使用一次。打开另一页、换世界或退出会令之前的按钮作废。组聊、失联、权限撤销或静音均停止私聊。换世界后私聊关闭，右键可重新交谈。音频只送本机识别器，不保存录音。角色可以记住玩家主动介绍的偏好。

## 权限和兼容命令

栖灯的 `QidengCommons 0.1.1` 在 LuckPerms 的 default 组单独初始化 `voicechat.speak` 和 `voicechat.listen`。已有基础等级的服务器也会迁移一次，不覆盖显式同名节点，不增加管理或语音组权限。QidengAccess 在验证前用个人权限附件禁止语音。仅有网络连接和 `READY` 状态不能证明能说或能听。

- `/qdvoice status` 查看本人的状态。SVC 连接与验证完成后自动收听，选择关闭的玩家除外。
- `/qdvoice on` 设为只听回答，会记住这一偏好。`/qdvoice off` 即时退出。
- `/qdvoice panel` 打开上述面板。`/qdvoice talk` 兼容已经开启收听、身边有可见居民的旧入口。普通玩家无需输入命令。
- `/qdvoice mute` 和 `/qdvoice unmute` 控制本插件静音。再次执行 `on` 不解除静音。`/qdvoice stop` 打断当前轮次并停止私聊，先松开发言键半秒再恢复普通语音。本人发言也会打断播放。退出、失联、切换世界、加入语音小组或静音会结束交谈。
- `/qdvoice test` 私发固定文字。已同意且有可用连接时，从 12 格内最近的可见村民发出一秒合成铃声，仅请求者可听。`/qdr talk r01 hello` 等居民对话沿用原有权限和可见性限制。

`voicechat` 与 `QidengResidents` 均为软依赖。每轮只向 `ResidentSpeechEvent` 或 [QidengSkyVoice](../skyvoice/README.md) 指定的单一听者回复。每次发送都核验 UUID、居民身体与代次、在线、权限、可见性、同世界、静音及实际 SVC 连接。半径取 12 格与 SVC 服务端距离的较小值。所有 SVC 小组参与者都拒绝接收。SVC 客户端自己的音量与本地静音由客户端处理，服务器不能据此证明实际听见。

使用官方 [SVC 插件接口](https://modrepo.de/minecraft/voicechat/api/getting_started) 创建实体频道。单线程池有 12 个排队位置，每个听者最多一轮，最多 12 轮，3 秒未完成编码即取消。后台生成 PCM 并编码，主线程每 tick 交替发送 3 和 2 个 20 ms 帧。被新轮次取代、打断、发言人失效、分组、连接不可用、玩家退出或插件关闭时，令旧票失效，停止后续发送，取消后台任务。编码器、探针解码器在 finally 关闭。SVC 已发出的网络包无法撤回。

本机可信语音插件可依赖 `QidengVoice` 后通过 Bukkit ServicesManager 注册 `city.qideng.voice.SpeechSynthesizer`，只在授权后收到一条居民回复，交回单声道 48 kHz signed PCM，最长 6 秒。提供方必须支持中断，不保留或转发输入和音频。未注册时普通居民使用铃声。浮岛单独注册 `SkySpeech` 与 `SkyNarrator` 两个服务，指定各角色合成器，首轮合成和编码限时 12 秒。

## 复验

在 `paper/qideng` 执行，需 JDK 25、Python 3.10+。离线策略测试不联网。只在明确同意 [Minecraft EULA](https://aka.ms/MinecraftEULA) 后运行第二条命令。

```sh
python -B voice/test.py
python -B voice/replay.py --accept-eula --cache .lab
```

第二条命令核验 Paper、原版与 SVC 的 SHA-256，构建核心、居民和语音模块，在 Windows 或 Linux 顺序新建两个回环测试服。每个服使用独立目录、白名单与随机空闲端口。当前脚本不会连接其他游戏服。预先下载时将 SVC 放在缓存根目录，文件名 `voicechat-bukkit-2.6.25.jar`，SHA-256 为 `f39f2e840873aa08e0ccec733fdc824ed4c3b9282e027fd6f18a79006eebad20`。只需构建时使用以下命令。

```sh
python -B build.py residents --cache .lab
python -B build.py voice --extra residents/build/qideng-residents.jar --extra .lab/voicechat-bukkit-2.6.25.jar --cache .lab
```

有 SVC 的一轮在首次启动前写入 `server.properties` 的 `server-ip=127.0.0.1`。按 [SVC 服务端配置](https://modrepo.de/minecraft/voicechat/wiki/server_config) 在 `plugins/voicechat/voicechat-server.properties` 设置 `bind_address=127.0.0.1`、`port=<独占的空闲 UDP 端口>`、`voice_host=127.0.0.1:<同一端口>`、`force_voice_chat=false`、`allow_recording=false`，每项一行。脚本核验实际监听地址及退出后端口释放。不要转发端口。

控制台 `qdvoice codec` 仅在内存用 SVC 编解码 50 帧合成铃声，检查非零信号与 48,000 个解码样本。`codec_ms` 是整段编解码时长。`qdvoice status` 的 `submitted` 统计首帧提交次数，`last_first_frame_ms` 表示最后一次从收到事件到服务端提交首帧的时间，未提交时值为 -1。客户端是否听见和首音时延需另行实测。

两轮均以原版协议 777 测试身份检查文字回退，不模拟客户端完成 SVC 登录。真实收听验收还需在单机回环配置下用不同测试身份分别核对近处同意者、远处、未同意、静音、组内、无语音客户端，再检查播放中打断与离开。只记合成场景的判定和时延，不上传日志、录音、原始话语或私人对话。

## 已绑定伙伴的单人回复

`QidengVoice 0.4.1` 提供 `boolean replyCompanion(Player owner, LivingEntity companion, long generation, String role, String line)`。仅从主线程为已有角色台词调用。成功表示进入编码队列。调用方先展示文本，返回失败或中途失效都保留文字。

- 可选插件 `QidengAgents` 通过 Bukkit 服务注册 `city.qideng.voice.CompanionBinding`。其 `generation(Player owner, LivingEntity body)` 只在当前有效的主人、身体和授权下返回正数，解绑、暂停和失效返回 -1。此方法每次播放都会调用，无阻塞、无区块加载。仅支持非玩家 Mob。
- 只信任 `QidengSkyVoice` 注册的 `CompanionCast`。必须已经启用本机 `tts.cast=qiandeng`。角色仅限 `linxi`、`suli`、`vera`、`mia`、`barton` 和 `allen`。调用方用预设台词，单行上限 96 个 UTF-16 单元，实际播读一个短句。
- 听众需要完成登录并主动 `/qdvoice on`，处于同世界可见且视线相通的位置。收听距离、静音、小组和 SVC 连接检查沿用居民语音。退出、取消、换身或改代次会中断。已在私聊或有回复时拒绝插播。此入口不开麦、不转写。

测试方法和收听结果见[伙伴接口联测](../reports/BINDING.md)。

## 灯河百相长句

QidengVoice 从 0.5.1 起对 34 位地面居民使用分句播放，0.5.3 起覆盖浮岛六人的个人闲聊。浮岛服务菜单仍只朗读一句提示。每段至多 17 个 UTF-16 码元，尽量落在标点上，原文逐段拼接不丢字。每次本地合成仍限制在 6 秒的单声道缓冲。整条回复沿用同一个 SVC 实体声道，只在最后一段刷新。当前段播出时最多提前准备下一段，只有第一帧增加提交计数。每个游戏刻复核听众、权限、距离、身体代次和会话，换人、离开、打断或撤销后取消后续段。录音上限不变。

先运行 `python -B voice/test.py`。具备本机语音依赖时，再按[居民复验](../society/README.md)验证多段收听以及 `--interrupt` 中途关闭。字幕相似度只用于合成问答回归，真人听感另验。
