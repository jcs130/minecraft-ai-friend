# QidengSkyVoice · 地面与浮岛本机语音

[玩家步骤](../cloud/README.md) · [模型和环境](../cloud/speech/README.md) · [SVC 权限与打断](../voice/README.md)

## 路径与复验

JDK 25，Paper 26.3 #277，SVC 2.6.25。使用 [模型文件清单](../cloud/speech/models.sha256) 核验本地授权的运行时和模型。Git 仅包含代码与校验值。缺少模型时不创建语音服务，保留文字对话和游戏功能。离线测试可从 `paper/qideng` 执行。开服需自行同意 [EULA](https://aka.ms/MinecraftEULA)。

```powershell
python -B voice/test.py
python -B cloud/speech/test_cast.py
python -B voice/replay.py --cache .lab --accept-eula
python -B cloud/it.py --cache .lab --accept-eula
# 可选，改为自己准备的独立模型根目录
$env:QIDENG_LOCAL_SPEECH = (Resolve-Path .lab/speech).Path
python -B cloud/it.py --cache .lab --accept-eula
python -B skyvoice/it/tea_voice.py --cache .lab --accept-eula
```

最后一项是[苏璃茶馆的真实 SVC 回环](it/tea_voice.py)。使用测试账号、临时端口和合成语音，完成握手、提问、字幕、实体声道收包、解码与清理。测试工具不接收公网目标。离线运行前需在缓存中备齐 Paper、Mojang、SVC、项目依赖，以及 `auth-libraries`、`commons-libraries` 和 `commons-lp`，并单独准备上述模型。该进程限制可选版本查询，Paper 或 PacketEvents 的版本查询可能报错。若出现游戏功能错误需单独处理，不能用握手成功代替对话测试。

另有[原版界面与自然对话回环](it/natural.py)，使用已备好的千灯纪音色索引、上述环境变量和独立缓存。默认看向木槿，`--island` 改为苏璃，`--named` 让玩家低头并在语音开头叫出名字。脚本读取真实聊天按钮，核验旧面板无法授权、明确同意前没有转写进程、本人收到一轮角色声音、暂停后只收听以及全部关闭。

```powershell
python -B skyvoice/it/natural.py --cache .lab --accept-eula
python -B skyvoice/it/natural.py --cache .lab --accept-eula --island --named
```

测试脚本期望语音根下有 `asr/`、`tts/`、`asr-env/`、`tts-env/`。Windows 使用两个环境的 `Scripts/python.exe`，Linux 使用 `bin/python`。测试只在全新回环实例的本地配置写绝对路径。未设置环境变量时验证未启用模型的路径。完整集成会构建所有依赖。单独构建桥接插件时，先按各模块说明构建 cloud 和 voice，再执行

```sh
python -B build.py skyvoice --cache .lab --extra cloud/build/qideng-cloud.jar --extra voice/build/qideng-voice.jar
```

部署时把三件经过测试的 JAR 放在同一台栖灯服的 plugins，另建 `plugins/QidengSkyVoice/local.properties`。示例使用正斜线，路径由管理员配置，客户端不能改动。

```properties
asr.python=D:/Qideng/speech/asr-env/Scripts/python.exe
asr.home=D:/Qideng/speech/asr
tts.python=D:/Qideng/speech/tts-env/Scripts/python.exe
tts.home=D:/Qideng/speech/tts
```

启动只注册服务。仅连接 SVC 不会创建语音进程。登录后，已连接且允许收听的玩家使用 `/qdvoice on` 时会提前加载本机合成引擎，允许发言并通过现场检查后使用 `/qdvoice talk` 才预载识别。各进程只启动一次，不因多位玩家重复创建。已启动进程可以在玩家停止收听后留在内存复用，转写和播报权限仍按每位玩家当前状态检查。插件停用时关闭两者。若未能预载，首次实际请求仍会尝试创建进程。桥接 JAR 内含 `server.py`，每次启用重新释放。标准输入输出使用匿名管道，无语音模型监听端口。控制台 `skyvoice status` 看运行状态，`skyvoice probe` 用固定合成提问检查“任务”回读，不发送玩家包。`qdvoice codec` 单独检查 SVC 编解码和分句。若模型不可用，停服后移走 local.properties 即可停用本地桥。不要触动账号、维度标记、角色账本或玩家数据。

## 一轮对话的边界

QidengVoice 0.6.0 与 QidengSkyVoice 0.3.0、同批次 cloud 和 society 一起构建与部署。主线程在玩家明确同意后核验会话、组聊状态、SVC 距离和角色可见性。每句最多六秒 48 kHz 单声道，停顿分句。识别期间候选角色必须从说话开始就一直在场，核对实体、角色代次和世界。句首先叫名字可选定唯一在场角色，没有点名则只向持续注视的角色提问。旁人经过不能抢答。移出可见范围、停用私聊或有新发言时，过期结果会被丢弃。

QidengSkyVoice 以一个工作线程和三条排队上限送到本机 Paraformer。每句只接受当前登录者、本轮识别器和唯一请求编号匹配的结果，随后由地面或浮岛已有的居民流程作答。进程管道超时会结束该进程，下次请求重建。插件不记录语音波形或转写内容，不把玩家语音交给游戏命令系统。

浮岛的交易、旅行、任务仍由本地规则给出菜单，MOSS 合成其中一句较短的提示，完整内容看字幕。配合本分支配套的 QidengSociety 和 QidengVoice 使用时，六名浮岛角色的私人闲聊会分句朗读完整答复。千灯纪线上配置另加 `tts.cast=qiandeng`，使用[本机定制音色](../cloud/speech/README.md)。未设置时使用内置预设。两种回环测试会检测测试环境的 `tts/qiandeng.local.json` 并为临时实例选择对应模式。SVC 只向本轮玩家发送来源实体的语音。网络已发送的帧无法收回。低端 CPU 或多人同时发言可能排队或只收到文字。三镇和百工渡的登记居民也通过同一套主动同意流程接入。居民间的公开信件只显示文字。
