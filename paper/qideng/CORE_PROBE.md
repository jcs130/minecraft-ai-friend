# Paper 和共享核心的联测

在同一条主干上保留两条发布线。栖灯使用 Paper 26.3 的自有插件集合，千灯纪保留现有 Youer 环境和女仆桥接。发布时按目标服选择构建清单和回滚版本，禁止把整棵 paper 目录同步到运行目录。账号、世界、数据库、端口和私有素材分别配置。

## 常规检查

在 `paper/qideng` 中使用 Python 3.12、PyYAML 6、JDK 25。工作流 `qideng-checks.yml` 没有发布权限，不登录任何角色。插件编译依赖公开且校验过摘要的包，缓存未命中时会下载。MC 核心的构建和单测沿用主仓的 `public-source.yml`。本工作流本身不运行 Cortico 或启动服务器。

```powershell
python -B verify.py --quest
python -B -m unittest discover -s agents/tests
python -B cloud/release/rebuild.py --compile-only --cache .lab
```

## 检查共享 SDK 的下一个版本

默认 `agents/verify_world.py` 继续验证发布版依赖。可用 `--probe-sdk` 把 `0.5.7-rc.160-preview.360.joint.135` 只接入临时目录里的预发布适配器。测试不改正式 manifest，不给旧版包背书，不会更新任何线上依赖。此模式与 `--bundle` 互斥。两种模式都固定 SDK 摘要，校验包名和版本，拒绝任意替换。

使用准备好的 Cortico 0.2.21 开发目录和构建好的 SDK 压缩包，将其路径分别放入 `CORTICO_ROOT` 和 `MC_WORLD_TGZ`。本次候选取自 `1b5247342` 的 LF 源文件。SHA-256 为 `02cc5ca0b288d87f2567a95f1e35b1c9b9e73af3765f23f4e3f5261caf993823`。构建机上的工具链可能影响压缩包字节，更新固定版本或摘要前需复核输入文件和构建结果。

```powershell
python -B agents/verify_world.py --probe-sdk --framework "$env:CORTICO_ROOT" --node (Get-Command node.exe).Source --sdk "$env:MC_WORLD_TGZ" --cache .lab
```

以上命令只跑类型、扩展和离线行为检查。已同意 Minecraft EULA 且准备好隔离测试服时，可追加 `--accept-eula` 做一次普通玩家回环，再追加 `--social` 单独验近聊。只用合成账号。真实角色仍由原服务器唯一控制。

这个检查覆盖 `agents/world/continuity.ts` 使用的客户端 SDK。个人伙伴是 QidengAgents 中独立的服务端实体，跟随、对话、工作与授权另用 Paper 回环验证。引入新 SDK 需要给适配器分配新版本，重新打包并校验发布清单。两个服务器无需同时换版。
