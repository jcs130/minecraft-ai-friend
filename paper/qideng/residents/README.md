# 栖灯云城 · 智能居民 P2

QidengResidents 0.2.0 在独立测试世界里登记 12 名村民。角色包括木槿、闻潮、雨笺等，各有职业、擅长的话题和相互独立的近期见面记录。默认使用确定性选择。村民继续自己的原版日程，近处每 200 tick 轮到一位居民选择向邻居闲聊或保持安静。玩家只会旁听附近可见的公开交流。

## 重放

在 `paper/qideng` 下使用 Python 3.10+ 和 JDK 25。以下命令可加 `--cache <目录>` 复用已核验的 Paper 和 Mojang 下载文件。最后一条仅在同意 [Minecraft EULA](https://aka.ms/MinecraftEULA) 后运行。

```sh
python -B build.py residents
python -B residents/check_model.py
python -B residents/replay.py --accept-eula
```

第一个命令生成 `residents/build/qideng-residents.jar`，使用 Paper #277 自带的 JSON 解析库。第二个命令检查决策约束，用临时回环 HTTP 服务测试模型格式、请求范围、超时与断连。第三个命令调用 [共用回环服](../core/it/lab.py)，在新世界安装核心与居民模块，启动两个合成协议玩家，检查四次私聊的收件人、故障拒绝、空闲和集中活动、关服重开与重复登记。不会读取模型配置。测试脚本只比对固定标记，不保存对话包。

## 手动复核

以下管理命令需要 `qideng.residents.admin`，默认仅管理员可用。生成和基准命令还要求 JVM 启动参数 `-Dqideng.lab=true` 和 `server-ip=127.0.0.1`。只在新测试服使用。先将一名玩家放到平地中央，至少留出 7 格宽、5 格深、2 格高的净空。

| 输入 | 检查内容 |
|---|---|
| `qdr spawn QdCity` | 在这名合成玩家附近按 4 × 3 登记 12 位居民。同一数据目录只允许一次 |
| `qdr status` | 注册数、当前加载数、32 格内有玩家的居民数、待处理数 |
| `/qdr talk r01 hello` | 近处非管理员可以向 r01 到 r12 问好。再次见面会提供另一句回应 |
| `/qdr talk r01 work` | 询问近况。交谈需要 `qideng.residents.talk`，距离不超过 10 格且相互可见 |
| `qdr faults` | 30 tick 后检查模拟的断连、超时、无效候选、计划过期和身体代次失效，预期均未发言 |
| `qdr bench idle 200` | 只保留原版日常，等待 `P2 BENCH` 日志 |
| `qdr bench active 200` | 每隔 40 tick 为每位近场居民发起一次异步交流，等待下一条 `P2 BENCH` |

统计范围为 Paper 的 ServerTickEndEvent 报告值，队列时间为提交到工作线程开始的差值。P95 使用最近秩，偶数中位数取中间两项平均。模型请求数按窗口内已回收的任务计，必须同时核对 `pending`。测试期间暂停玩家对话和公开旁听，保留居民间的选择、转头与相遇记录。应在日间、无障碍、无人交易时比较两组数据。村民走散或进入避险会影响结果。

## 可选的灯河店主

在启用 QidengFrontier 的新世界中，将 `frontier-shops: true` 写入 `plugins/QidengResidents/config.yml` 后启动。缺省关闭。普通右键交易。双手空着，靠近四格内的店主，按住潜行键再右键即可私聊。默认决策下第一次问候，再聊会讲起自己的手艺。需要 `qideng.residents.talk` 权限。文字先发给交谈者，语音插件收到同一名听众的 `ResidentSpeechEvent`，仍须语音连接和本人同意。

店主由 Frontier 管理。交谈时核对实际村民的店铺标识、世界、职业、原名与工坊标签，按身体 UUID 临时登记。不同地区同名店主不共用记忆。居民服务不接管寻路、职业或交易，不扫描世界，也不把店主算入原有 12 人的基准。缓存上限 128 名店主，每人最多保留 32 个见面对象。实体离开、删除或换代会令旧回复失效。重启后需要重新认识。

已同意测试 EULA 后，可执行 `python -B residents/shop_replay.py --accept-eula`。脚本使用新的回环世界、实际生成的三处聚落和两名合成协议玩家。逐一核对 15 位店主的初见、特产与原版交易菜单，在最后一间店消费一颗绿宝石并读回特产标识。测试装入语音桥但不安装 SVC，验证文字退路。真实听感另验。

## 角色、语音和模型边界

- 磁盘只保存实体 UUID 与角色 ID 的绑定，实体 PDC 只存角色 ID。重启按 UUID 和 PDC 双重核验，不强制加载远方区块。生成中断会保留占位登记，管理员应核对原测试存档，避免重复生成。每个角色只在内存中记得最近 32 个交谈对象，重启清空。此轮没有接入长期记忆、传闻或 P1 的库存授权。
- 工作者接收只读场景、职业与本次有限选项。两个决策线程共用最多 12 个排队位置。主线程复查请求、身体代次、世界、距离、可见性、玩家权限、交易与避险。无效响应不执行动作，模型故障时保留原版日程。角色只会说出本地候选台词。
- 其他插件可在主线程通过 `Residents.characterId(UUID)`、`bodyId(String)`、`bodyGeneration(UUID)` 查询有效绑定。玩家收到文字时触发 `ResidentSpeechEvent`，可选语音插件只可向该名已同意的听众发声。文本回复不依赖语音插件。
- 实际模型仅在新测试服单独启用 `-Dqideng.qwen=true` 后读取进程环境 `QIDENG_QWEN_URL`（完整 chat completions 路径，HTTPS 或本机 IPv4 回环 HTTP）、`QIDENG_QWEN_MODEL` 和可选 `QIDENG_QWEN_KEY`。使用独立授权。请求只有当前人设、话题、天气、昼夜、是否见过和本次候选。模型仅返回如 `{"candidate":"work"}` 的选择。连接上限 2 秒，请求上限 3 秒，计划从提交起有效 4 秒。真实 Qwen4、图像输入和长上下文仍需独立环境复测。
