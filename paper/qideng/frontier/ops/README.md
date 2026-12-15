# Windows 常驻服管理

当前栖灯实例已经完成[独立账号转换](../../access/README.md)，监督器根据 ops 内的 Offline.ps1 校验离线登录策略。下方原始安装步骤创建的是转换前的正版实例。离线实例必须使用专用空白名单和认证插件，请勿手工移除。

用 PowerShell 7.2 或更新版本运行。监督器在普通用户会话中运行。请只让受信任的服主账户修改实例目录和脚本。

## 新实例

复验开发结果请使用[回环测试](../README.md)，无需安装常驻服。仅在明确要部署对外服务、同意 [Minecraft EULA](https://aka.ms/MinecraftEULA) 后，从 `paper/qideng` 运行下列安装命令。示例盘符和目录可以更换。先准备空目录、下表的标记和独立 JDK 25，包含 java 和 javac。不要指定现有服务目录。

```powershell
python -B frontier/install.py --cache .lab --accept-eula --instance D:\ExampleCity --public
```

脚本校验依赖，生成 server 和 ops。已有任一目录时拒绝覆盖。不自动启动，不改登录项和防火墙。服务器开启正版及安全档案校验，16 人上限，无白名单，不启用 RCON、查询或管理接口。不要复制实验服的离线配置。无默认管理员或绑定的试点伙伴。以下命令在实例根目录执行。

首次启动前确认以下文件存在。脚本只读取这些配置，不会自动修改。

| 文件 | 要求 |
|---|---|
| `qideng.instance` | 单行 `qideng-paper-26.3` |
| `jdk\bin\java.exe` | 新服专用 Java 25 |
| `server\paper.jar` | 新服 Paper 26.3 |
| `server\server.properties` | 每项独立一行，`server-ip=`、`server-port=25633`、`online-mode=true`、`enable-rcon=false` |
| `server\plugins\voicechat\voicechat-server.properties` | `port=24633` |

## 启停和检查

```powershell
$watch = (Resolve-Path .\ops\Watch.ps1).Path
Start-Process -FilePath (Join-Path $PSHOME 'pwsh.exe') -ArgumentList ('-NoProfile -NonInteractive -File "{0}"' -f $watch) -WindowStyle Hidden -PassThru
pwsh -NoProfile -File .\ops\Control.ps1 -Action Status
pwsh -NoProfile -File .\ops\Control.ps1 -Action Stop -WaitSeconds 120
```

最后一行只在需要关服时执行。监督器持有 `run\watch.lock` 的独占文件句柄，在 `run\watch.json` 原子更新本次运行编号、监督器和 Java PID、进程启动时间及退出码。`Running` 表示已启动 Java。游戏和语音就绪情况分别检查 `server\logs\latest.log` 中的 `Done (` 和语音监听记录。监督器日志在 `logs\supervisor.log`，每次启动的标准输出、错误流独立保存在 `logs\java-*.log`。日志和运行目录留在本机。

`Control.ps1 -Action Stop` 仅为本次监督器创建本地空信号文件。监督器通过自己持有的标准输入发固定 `stop` 命令并等待正常保存退出。超时不会结束 PID。若监督器已经退出而 Java 仍存活，脚本会拒绝启动第二个实例。监督器在 Java 异常退出且退出码非零时，依次等待 10、30、90 秒，最多重启三次。正常退出、收到停服请求和配置校验失败均停止重试。

## 可选的当前用户登录启动

普通账户执行 `pwsh -NoProfile -File .\ops\Login.ps1 -Action Install`，以后该账户登录时启动隐藏的监督器。`-Action Status` 查询登记，`-Action Remove` 撤销登记。脚本只管理 [当前用户 Run 键](https://learn.microsoft.com/en-us/windows/win32/setupapi/run-and-runonce-registry-keys) 下名为 `QidengCity.Paper263` 的值。卸载前用原安装时的 PowerShell 路径撤销，退出用户会话前先正常停服。

## 可选的入站规则

仅在需要允许外部连接时，由管理员执行 `pwsh -NoProfile -File .\ops\Firewall.ps1 -Action Install`。`-Action Status` 检查，`-Action Remove` 只撤销本实例匹配的规则。两条 [Windows 防火墙入站规则](https://learn.microsoft.com/en-us/powershell/module/netsecurity/new-netfirewallrule) 都只匹配新服专用 `java.exe`。一条允许 TCP 25633，另一条允许 UDP 24633。适用于全部网络配置文件，未限制客户端来源地址。脚本不修改既有同名异配置规则，也不配置路由器或启动游戏服。

若 Windows 联网对话框已生成全端口 Query User 规则，请先检查 `Status` 的结果。[显式阻止优先于允许](https://learn.microsoft.com/en-us/windows/security/operating-system-security/network-security/windows-firewall/rules)。核实该程序确为新服独占后，可在 Install 时附加 `-LimitQueryRules`。仅对本机 Public 配置下匹配此程序和协议的系统对话框规则，停用多余的全端口允许，或把全端口阻止限定为除对应服务端口以外的范围。Remove 附加同一参数恢复缩窄的阻止规则，不会重新打开全端口允许。其他程序与未识别规则保持原样。

在源码的 `paper/qideng` 目录运行 `python -B frontier/status.py` 与 `python -B frontier/voice_status.py` 检查本机游戏状态和语音回包。两项都接受 `--host ::1` 或本机实际接口地址。命令在发送之前先绑定相同的本地源地址。语音检查只发一次随机挑战，不采音、不登录。跨网验证必须从另一网络进行。IPv4 转发和 IPv6 入站策略由网关决定，两种协议均需核对。不要向外开放管理接口。
