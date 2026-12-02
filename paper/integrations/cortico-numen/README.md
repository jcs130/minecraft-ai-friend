# Cortico World for Numen

用官方 Cortico 运行桐人的人格、记忆和决策。Numen World 通过服务器现有的托管接口使用已授权的身体，游戏继续沿用该身体的 UUID、装备和服务器进度。包的 World ID 是 `numen`，使用 Cortico 扩展 API 6。

## 安装

使用官方 Cortico 0.2.20 和 Node.js 24 LTS。兼容的 Node.js 22 需要提供 `node:module.registerHooks`。将本目录作为 World 包安装至 Cortico 的扩展页，或从独立扩展目录运行 `corepack pnpm add "link:<本目录绝对路径>"`。启动时选定该扩展目录，启用 `worlds.numen` 并提供安装了兼容 `agent-mc-harness` 的 Python 和私有座位配置。[Cortico 扩展文档](https://github.com/Pal-AI-Lab/Cortico/blob/v0.2.20/docs/extensions.md)

[桐人部署模板](deployment-example/README.md) 包含官方 Cormini 配置、人格覆盖、模型端点和启动脚本。切换现有角色时，先正常停下原控制器并对账，交回该身体后再启用新的 World。同一身体只交给一个活跃控制器。

自建 Python 环境时，保留服务端同版的 minecraft-ai-friend 检出目录。用该环境的 Python 安装：

```powershell
python -m pip install "E:/minecraft-ai-friend/packages/agent-harness-py[numen]"
$env:AGENT_HARNESS_PY_REPO_ROOT = 'E:/minecraft-ai-friend'
```

Cortico 子进程继承这个变量，以定位仓库的 Numen 驱动。托管端点目前要求本机回环地址和绑定该身体的令牌；身体应由服主分配。其他部署使用各自的绑定文件、动作账本和模型密钥。

## 模型连接

Cortico 0.2.19 的内建 `llamacpp` Provider 支持外部 Chat Completions。保留基础 URL、Bearer 密钥变量和模型，省略 `options.runtime` 与 `options.autoStart` 即连接外部服务。[官方 Provider 实现](https://github.com/Pal-AI-Lab/Cortico/blob/v0.2.19/src/providers/llamacpp/index.ts)

- **LiteLLM**。模板使用 `http://127.0.0.1:4000/v1` 和 `qwen3.8-flash`。请为桐人使用有权限调用该模型的独立密钥，将它保存在端点目录的 `.env`，也可由服务进程的环境变量提供。`KIRITO_LITELLM_API_KEY` 是模板的变量名。
- **Token Plan**。使用桐人授权配置里的 Chat Completions 基础 URL，仍选择 `llamacpp`，模型为 `qwen3.8-flash`。将密钥注入私有环境变量。在 Cortico 0.2.19 的官方传输上，已收到该模型的真实流式回执，并成功完成空参数和带参数的测试工具调用。

## 工具

`numen_status`、`numen_inventory` 和 `numen_survey` 读取实际身体。移动、进食、装备、攻击、聊天和玩家 `/mycli` 调用交给 Numen 执行。`numen_result` 查询原请求号，`numen_stop` 停止当前动作。已受理和已完成是不同的回执状态。结果未知时查询原请求，避免重复执行。

## 游戏语音

服主启用 Simple Voice Chat 和支持托管 Numen 的 QiandengVoice，为对应身体登记音色。Java 玩家使用 SVC 客户端在角色附近说话。服务器通过现有转写链路把发言送给该身体，Cortico 以游戏事件接收。回复使用 numen_voice，并复用登记的身体、音色和距离限制。声音进入队列与玩家实际听到是两种证据。基岩客户端的实时麦克风需要专门的语音接入。

## 游戏内文字和会话

启用 QiandengVoice 的托管居民对话后，在私有座位配置里添加 socialDirectory，指向服务器为本角色生成的绝对路径 world/data/tlm-companion-memory/<body UUID>。已有托管实例把身体交给 Cortico 时，同时设置 handoffFile 指向同一个受监管的交接标记。会话读取及回复均要求该身体的控制席就绪。远程接入不能访问这个目录时，服务端须提供等效的授权通道。

附近点名和 /npcsocial <居民名> tell 的会话保留说话者与原始受众。numen_reply 只接收原会话 ID 和该会话提供的方式，numen_dialogue_result 查询服务端最终交付。超时或发件人离场时以服务端回执为准。新的控制进程只接收仍在 120 秒回复窗口内、尚未提交过答案的会话。普通的附近聊天也保留说话者和来源。

## 游戏操作和恢复

numen_catalogue 列出此身体可用的委托、队伍和遗迹等操作，再使用 numen_adventure_query 或 numen_adventure_action。numen_skills 查技能，numen_cast 按服务端回执判断施法结果。numen_craft 按精确配方制作一批，最多请求 64 件。做纸、面包等 3×3 配方时，站到可见工作台旁，两手和光标均空，用 `numen_craft {"recipeId":"minecraft:paper","count":3,"useNearbyTable":true}` 可在原请求中打开已有工作台并合成。`numen_do` 的精确配方 `craft` 步骤支持同一个选项。工作台由原生交互打开，合成完成后回执记录实际产量。numen_use_item 只接收该身体配置的 itemUseIds。金苹果可在饱食时使用，通过原生进食动作从背包消耗一枚。核对原回执的库存变化，再读取实际血量。adventurePartner 可选，用来启用既有固定同伴操作。

服务端有维护标记时，可在私有绑定中设置 maintenanceFile 指向绝对路径。维护时暂停派发，原请求可按原编号查询。维护结束或连接断开后，扩展会等待该身体的控制席空闲，再重新接入。


在同一传送目标的原结果尚未确认时，适配器只查询原请求。新请求返回 `blocked_by_safety` 与 `dispatch_skipped`，`previous_request_id` 指向原请求。原回执查明后，用 `numen_status` 看当前位置。仍需传送时，再用提示中的目标命令发起新请求。重试被拦截的请求 ID 只返回其原回执。

制作被现有界面挡住时，先用 `numen_container {"operation":"status"}` 读取自己当前的菜单。看到 `canClose:true` 后，使用 `numen_container {"operation":"close","expectedMenu":"ContainerMerchant"}`，把示例类型替换为实际 `menu`。关闭前会再次检查当前菜单类型、光标和临时工作格。类型只能区分菜单类别，同名菜单没有实例编号。工具不会取走或移出暂存物品。关闭结果不明时，用原 `requestId` 查 `numen_result`。

## Cortico 技能序列

0.2.3 起通过官方 Cortico 0.2.19 的技能解析器校验 `numen_do` 输入，由已有 Numen 身体执行。首批支持 `goto`（同维度的绝对三坐标）、`equip`（指定主/副手物品）、`eat`（目录内食物）、`use`（近处木门或工作台）、`craft`（指定名称的原版配方，在已打开且为空的合成网格）和 `chat`。服务器扩展能力仍通过原 `numen_*` 接口提供。

每次可提交 1–6 步。处理上一条时新序列会返回当前请求号。响应中的 accepted 表示受理，`numen.skill_result` 和 `numen_queue {requestId}` 提供终态和每步编号。用 `numen_stop` 停止序列。失败、结果未知、跨维度或身体离线时停止后续步骤。复用原请求号读取旧记录，进程重启后不会主动恢复未完成步骤。可以用 `numen_result` 查询某个原步骤的结果。

0.2.4 增加以下生存动作，使用 Numen 原生操作并核对结果。

| 动作 | 支持的参数和效果 |
| --- | --- |
| `stow` / `take` | `at:[x,y,z]`、`item`、`count`。指定伸手可及的普通箱子。核对容器和背包的数量变化，取出仍经过原角色的容器权限，数量不足时不开始搬运。 |
| `fish` | 不带参数。在脚下是干地且可抛竿时钓一次，读取实际进入背包的鱼获。 |
| `collect` | `block`、`count`。从可见、可触及的方块中采 1–4 格，核对本次掉落入包。 |
| `build` | `material`、`anchors:[[x,y,z]]`。以游戏内右键在平整的实心地面放置一格普通建材，核对方块和材料消耗。目标已相同则不重复消耗。 |

蓝图、形状施工、指定水格钓鱼、自动找箱、清空箱子、指定目标战斗、传送门和 Mineflayer 多任务队列策略仍未适配。

## Lua 工具包

0.2.5 将这些玩法的方法抽取为独立的 Lua 文件。Cortico 的技能序列和直接组合 Lua 的开发者共用同一套源码。工具包的来源、方法签名、版本和复用方式见 [toolkit 说明](toolkit/README.md)。

0.2.6 加载 Lua 工具包 0.2.0。工具入口覆盖上游 30 个技能名称，原生执行范围见工具包文档。可配置 `worlds.numen.blueprintDirectory` 使用已批准的 Palette JSON 蓝图库。

0.2.7 加载 Lua 工具包 0.2.1。`goto` 支持同维度相对坐标，`stow` 和 `take` 支持省略箱子坐标，`use` 支持查看附近商人的原生报价。见 [使用示例和能力范围](toolkit/README.md)。

0.2.8 的 `numen_move` 通过 Numen 的纯步行模式前往附近落脚点。身体正上方一格只有空气或按钮、下面也为空时，会提示改走楼梯或梯井。可以继续按原请求号查询旧版与新版的移动回执。

0.2.9 可用 `numen_survey {"ladders":true}` 只读采样附近连续梯段，回传首末梯格、朝向和实测有支撑的接近点。未传参数时仍读取原有平面地图。

0.2.10 在重考前读取本人当前的实练证明，保留原超时考试记录。两种勘测超时均保留原请求，按原编号查询迟到结果。连续两场遗迹在同一房间以相同原因结束时，返回失败复核提醒和 `retry_after_ms`；等待最多到原结算时间后五分钟，重复查询不会续期，也不会要求先通过新一场才能解除。仍在进行的场次优先按原场次回场，结果未知的动作不得重新派发。
