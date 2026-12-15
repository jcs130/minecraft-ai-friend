# 云城本机语音进程

千灯纪纯 Paper 版用 Sherpa-ONNX 中文 Paraformer 识别，MOSS-TTS-Nano 合成。Java 允许收听时预载合成，单独允许私聊时预载识别。两者均为本机 CPU 子进程，使用匿名管道，不监听端口、不存录音、不调用云服务。发言与收听由游戏插件控制。

## 千灯纪定制配音

在 QidengSkyVoice 的 local.properties 设置 `tts.cast=qiandeng`。由有权限的维护者在 `tts.home` 单独放置 `qiandeng.local.json`。文件仅含下表六个音色 ID 对应的 MOSS 编码，禁止提交到仓库或打包分发。六人是按职业与人设重新配对，均沿用原音高、原速、原随机种子规则和峰值软限幅。

| 浮岛角色 | 千灯纪音色来源 | 音色 ID |
|---|---|---|
| 林汐 | 引路人灯芽 | qdj-public-glass-bead-seller |
| 苏璃 | 面包坊阿暖 | qdj-public-pear-basket-sorter |
| 薇拉 | 档案书吏艾琳 | qdj-public-book-indexer |
| 米娅 | 商旅向导米禾 | qdj-public-grain-sieve-maker |
| 巴顿 | 铁匠老陈 | qdj-public-gate-cobbler |
| 艾伦 | 试炼管理员祁岳 | qdj-public-mountain-hunter |

本机 UTF-8 JSON 对象不超过 128 KiB。键名须与表中完全相符，值为 8 至 128 帧的二维数组，每帧 16 个 0 至 1023 的整数。拒绝重复、缺失、越界和多余项。不要将完整音色库、个人伙伴或录音导入。定制模式遇到缺失文件或无效数据保留文字，不自动切回预设。控制台 `skyvoice status` 显示选定模式，`skyvoice probe` 才会实际执行合成与回读。

## 启动与复验

以下路径相对于新服的 `speech/` 目录。在该目录执行，前两条是给 Java 的两组启动参数，各自等待标准输入。第三条独立复验，不用预先启动工作进程。

```powershell
$asrPy = './asr-env/Scripts/python.exe'
$asr = './asr'
$tts = './tts'
$ttsPy = './tts-env/Scripts/python.exe'
& $asrPy -I -B server.py asr $asr
& $ttsPy -I -B server.py tts $tts
& $asrPy -I -B check.py $asrPy $asr $ttsPy $tts
# 定制模式单独复验
& $asrPy -I -B check.py $asrPy $asr $ttsPy $tts --qiandeng
```

实测环境为 Windows、Python 3.12.14。ASR 环境有 `sherpa-onnx` 和 `sherpa-onnx-core` 1.13.8、NumPy 2.5.4。TTS 环境有 ONNX Runtime CPU 1.32.0、SentencePiece 0.2.3、NumPy 2.5.5。将工作目录设到新服自己的路径，分开使用解释器，保留 `-I -B`。模型根目录可以只读挂载或单独复制。最小副本按 [models.sha256](models.sha256) 保持目录结构，清单中的 `asr/` 和 `tts/` 分别对应上述两个根目录。ASR 81,904,027 字节，TTS 550,149,623 字节，均未计算解释器和虚拟环境。

只使用已核对来源的模型和运行时。首次部署核对清单。TTS 启动时还会校验 `ort_cpu_runtime.py`，版本不符则退出。清单不附带权重、音色或授权。单独启动定制合成进程时将命令中的 `tts` 模式替换为 `tts-qiandeng`，模型路径保持原样。

## 管道约定

- 每个进程同一时间只发一个请求。输入为一行 ASCII，LF 或 CRLF，输出一行 LF。成功回标准 Base64，失败回单个 `-`。无启动横幅，关闭输入即退出，初始化失败回 `-` 后退出。
- ASR 输入为 48 kHz 单声道有符号 16 位小端 PCM 的 Base64，时长 0.2–6 秒，无 WAV 头。结果为中文 UTF-8 文本的 Base64。过短、过长、静音和空转写均失败。
- TTS 输入为小写角色 ID、一个 ASCII 空格、中文 UTF-8 句子的 Base64。输出同格式 PCM，最长 576,000 字节，即 768,000 个 Base64 字符。建议传 15–22 字的完整短句，超过 512 字拒绝，合成只取前 48 字，最多 6 秒并在末尾淡出。完整回复以文字为准。
- 建议初次等 15 秒，后续 8 秒。不要占用游戏主线程。超时、断线或会话过期时丢弃该轮，先关输入，再结束未退出的进程及其子进程，避免迟到的结果进入下一轮。失败保留文字，不能把玩家声音转交到线上接口。

## 未配置定制音色的独立安装

未设置 `tts.cast` 或明确设置为 `builtin` 时使用下表，仅读公开模型。

| 服务角色 | 角色 ID | 普通话预设 | 播放速率 |
| --- | --- | --- | --- |
| 接引官林汐 | linxi | Xiaoyu | 1.00 |
| 茶馆苏璃 | suli | Lingyu | 1.05 |
| 档案员薇拉 | vera | Lingyu | 0.94 |
| 公会米娅 | mia | Yuewen | 1.02 |
| 铁匠巴顿 | barton | Weiguo | 0.97 |
| 裁判艾伦 | allen | Junhao | 1.06 |

内置普通话女声共三种，苏璃与薇拉共用一个。速率调整也会轻微改变音高。

## 早期内置预设实测

使用合成测试句，未连接游戏或语音服务。独立测试分别向两个进程送入 20 个请求，含各 7 个异常输入。TTS 共 13.83 秒，ASR 共 1.70 秒。六个角色说同一句的 PCM 摘要互不相同。六条独立测试句中，去标点后五条准确，林汐一句把“栖灯”识别成“七灯”。同音地名不能直接当作操作授权。六秒边界、异常输入后继续处理和正常退出均通过。

另一次逐条计时中，短句合成约 0.59–1.26 秒，识别约 29–66 毫秒，长句合成 2.22 秒。Windows 子进程工作集峰值分别约 933 MiB 和 183 MiB。另用最小副本冷启动，首句合成 3.49 秒，识别 1.24 秒，随后连续 3 秒空闲未观测到 CPU 时间增加。未验证真人口音、麦克风回声、多人排队、客户端听感或生存服负载。
