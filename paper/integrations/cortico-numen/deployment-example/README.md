# 桐人的 Cortico 部署

本模板用官方 Cortico 0.2.20 的 Cormini 运行桐人，复用千灯纪已授权的 Numen 身体。部署根下分别保存角色、模型端点与安装的 World。启动脚本在首次准备时写入模板，后续启动沿用本机配置和记忆。[官方部署目录说明](https://github.com/Pal-AI-Lab/Cortico/blob/v0.2.20/docs/deployment.md)

## 第一次准备

准备官方 Cortico 检出目录、Node.js 24 LTS、pnpm 以及装有兼容 `agent-mc-harness` 的 Python。按 [hosted-seat.example.json](hosted-seat.example.json) 的字段提供私有的 Numen 绑定文件。使用角色当前的身体 ID 和授权所有者 ID。将绑定文件、引用的令牌和动作账本保存在独立的私有目录。

```powershell
$kirito = @{
    CorticoRoot = 'E:/Cortico-official-0.2.20'
    DeploymentRoot = 'E:/Agent-Deployments/kirito-cortico'
    Python = 'E:/Agent-Runtime/kirito-python/python.exe'
    SeatConfig = 'E:/Agent-Private/kirito-seat.json'
}
& ./Start-Kirito.ps1 @kirito -PrepareOnly
```

在上述部署根创建的扩展目录安装 World，路径按实际位置调整。

```powershell
Push-Location (Join-Path $kirito.DeploymentRoot 'extensions')
try { corepack pnpm add 'link:E:/cortico-world-numen' }
finally { Pop-Location }
```

保存桐人专用的 LiteLLM 密钥。可由服务的进程环境提供 `KIRITO_LITELLM_API_KEY`，也可写进私有的 `providers/litellm-qwen-flash/.env`。模板端点使用 `http://127.0.0.1:4000/v1`。采用 Token Plan 时，可在该端点的 `config.json` 中换成授权的 Chat Completions 基础 URL，并替换本机密钥，模型仍填 `qwen3.8-flash`。端点类型沿用内建的 `llamacpp`，以外部服务方式请求 `/chat/completions`。[官方 Provider 配置](https://github.com/Pal-AI-Lab/Cortico/blob/v0.2.19/docs/providers.md)

## 启动与验收

切换现有角色前，让原托管循环正常停下并对账，确认控制权已交回。每具身体只交给一套运行中的控制器。用已授权的测试座位先运行下方命令，确认正常后再给现有角色切换。

```powershell
& ./Start-Kirito.ps1 @kirito
```

WebUI 默认只监听 `http://127.0.0.1:17788`。启动脚本默认恢复事件投递，`-Paused` 可在验收时暂缓投递。即使暂缓投递，已启用的 Numen World 仍会尝试绑定身体，请使用已交回的测试座位。已经启用的一分钟 Cormini 心跳在空闲时会逐步退避至八分钟，外部活动会把它恢复到基础间隔。观察 World 的连接事件和模型调用后，核对一次 `numen_status`，确认名称、维度、位置、血量与饥饿来自原身体，再做一次短距离移动并按原请求号核对结果。

角色方向设定放在 `kirito/prompts/ORIENTATION.md`，Cortico 的记忆工作区是 `kirito/workspace/`，模型运行数据在 `kirito/data/`。换模型可改端点配置，继续使用这份部署。旧托管运行时的记忆与动作账本按其原格式保存，可把核实过的角色经历单独整理成 Cormini 工作区笔记。
