# qd8 · 伙伴同行与客户端实景

2026-12-15 本分支重建并在独立回环服复验。相对 [qd7](QD7.md) 只更换 QidengAgents 0.1.2。19 个插件在两次游戏画面测试中逐个对照，和两份可选资源包一同校验。[更新包](../cloud/release/qideng-paper-26.3-qd8.zip) SHA-256 为 `0baeffff37b1be7bb2cb76ffeb20bea926801971f18c1982f3c867cb2056e472`。没有更换模型服务或服务器核心，没有启用正式托管角色。

## 结伴

[分支提交 e147487e](https://github.com/jcs130/minecraft-ai-friend/commit/e147487e1b3cf201bdec5ae3320d6368f1bde12a) 包含[两套框架、真实账号、三镇原版交易和本机模型同行的详细结果](AGENTS_PORT.md)。插件与协作者提供的哈希一致。近聊只适用于已单独开通的托管角色。普通人仍按 48 格原本地聊天规则说话。伙伴停止跟随后，先前的照护授权失效。

## 实际客户端

开发端使用同机独立 Windows 测试目录，Java 25、Paper 26.3 #277、协议 777、Fabric Loader 0.20.1、Fabric API 0.165.0+26.3 和 NVIDIA OpenGL。仅在客户端测试时加载隐藏窗口与截屏工具。两轮均使用全新目录、一次性普通身份和真实 AuthMe 登录。未接入启动器账号。允许从固定 GitHub 原始文件地址获取居民包，以游戏内同一 SHA-1 校验。测试客户端不解析其他公网域名。隔离造成的 Realms、账户资料和发现服务失败属于预期。

| 状态 | 未装模型模组 | 安装 [ModernYSM 2.6.6.6-5](https://github.com/hongshaoluobotou/ModernYSM/releases/tag/2.6.6.6-5) |
| --- | --- | --- |
| 拒绝 / 接受 / 卸载衣装 | 同区 9 个角色，专属纹理 0 / 9 / 0 | 同样 0 / 9 / 0，模组进入客户端独立模式 |
| 木槿 | 三次拍摄同一实体，私有对话框显示 | 同一实体、私有对话框显示 |
| 结果 | 17 时 53 分 09 秒完成 | 17 时 50 分 28 秒完成 |

这两轮测试都没有服务端 YSM 同步。现代模型模组的个人显示与居民服务端人形外观是不同接口。34 人覆盖另见 [68 份客户端解码检查](QD6.md)。这里验证了真实显卡与实际下载，尚待另一台电脑独立验收。

早期复测发生一次 Windows 客户端退出 `0xC0000005`，时点在资源包重载，服务端正常。无可归因的崩溃栈。将第一次截图至重载间隔从 1.4 秒延长到 4 秒，并为临时目录设置独立的 JVM 错误文件。随后三次均通过，仍需观察。重跑遇到 PacketEvents 的可选版本检查网络告警，未影响握手或实体外观。

## 复验命令

从 `paper/qideng` 执行。需本人同意 Minecraft EULA，在独立回环测试缓存中先按[居民说明](../society/README.md)准备完整测试环境。仅使用你已有的正版 Java 26.3 游戏文件。客户端依据 [render_lab.py](../society/it/render_lab.py) 读取 `minecraft-26.3-client.jar`、`minecraft-version.json`、`fabric-profile.json`、`libraries`、`assets` 与对应 Fabric API。测试不读取已有游戏目录中的登录信息、配置、存档或模组目录。使用新建的 `gpu-*` 子目录保留日志和四张未编辑截图，仅验收端本地保留。

```powershell
python -B agents/assemble.py --cache .lab
python -B society/it/render.py --cache .lab --client-home ".\client-26.3" --accept-eula
python -B society/it/render.py --cache .lab --client-home ".\client-26.3" --modern-ysm ".\client-26.3\openysm-fabric-26.3-5.jar" --accept-eula
```

本次回放预先编译插件，复用了校验后的本地构建。上述命令会重新编译。普通玩家测试时不需要加载这些验收工具。生产服只需要服务端插件。

## 发布与运行记录

[qd8 预发布](https://github.com/jcs130/minecraft-ai-friend/releases/tag/qideng-paper-26.3-qd8) 的标签指向 `40ac152e`，归档来自已复验代码 `87493708`。四份下载物与本地发布目录逐字节相符。`verify.py --quest` 核对三个包、12 个插件、34 套纹理，剧情 21 个场景、19 项选择、8 套背包和 6 条路线通过。

北京时间 2026-12-15 17 时 57 分 48 秒，两次状态检查均为 0 人，栖灯服正常退出。仅在栖灯独立实例保存并逐文件校验 685 个文件的完整冷备份，只替换 `qideng-agents.jar`。17 时 58 分 15 秒启动完成。Paper 26.3 协议 777 响应，TCP 25633 与 UDP 24633 归同一个 Java 进程使用。守护与当前用户登录启动正常。19 个插件和本机语音脚本与隔离副本一致，34 名居民走同机模型，六位浮岛角色和七个工坊岗位就绪，本次重启新增方块 0。居民库快速检查通过，未启用托管玩家。

启动期 0 条 ERROR。PacketEvents 可选更新检查仍有告警。离线身份模式下语音服务发出加密安全提示，不要通过游戏或语音传递敏感数据。未改旧服。以上是本机上线检查，外网和另一台电脑上的独立验收仍需分别记录。
