# qd21a · 常驻启动与线上复核

[家园与七步](QD21.md) · [玩家说明](../commons/README.md) · [Agent 接口](../guild/mineflayer/HOME.md) · [更新步骤](../cloud/release/README.md)

## 修订内容

面向 `feat/qideng-pure-paper-26.3`，Paper 26.3 #277、JDK 25.0.5。更新包 `qideng-paper-26.3-qd21a.zip` 的 SHA-256 为 `0b35845cd8e44a196cf56359aae064a5a5b42afa8cf0968de693ebcee2d0732b`。与 qd21 相比，十四份插件逐字节相同。新增 `access.sha256`、`check_update.py`，修订说明和清单。qd21 已经正常启动的实例无需停服或再次安装。

Windows 监督器在启动 Java 前会按 `server/access.sha256` 核对 QidengAccess。我在第一次升级时只换了五个 JAR，遗漏这个独立文件。原来的回环实验直接启动 Paper，覆盖了游戏内登录、权限与协议，但没有经过 Windows 的启动前检查。监督器如期拒绝启动。复核冷备、GitHub 下载包与干净重编后，将单独的摘要与新版 Access 配对，保留现有认证策略和所有完整性检查，重新按原监督器启动。

新包把摘要从**发布包内的登录插件**生成。核对器只读固定名称的清单、标记、脚本文件存在性和插件摘要，不执行实例脚本，不读玩家档案，不自动修改配置。包内清单不能替代来自可信发布渠道的 ZIP 校验值。

## 新增回归

* 在临时目录用 qd20a 的十四件、自带的 Windows Instance.ps1 与 Offline.ps1、原版固定依赖和合成配置做启动前检查。旧版通过。只换这五件后，新核对器和原启动前检查都拒绝，错误为 `Offline plugin integrity check failed: Access`。换入配套摘要后两项通过。测试在预检处结束，不启动 Java。
* 对实例所有文件做核对前后 SHA-256 比较，结果相同。Windows 和 Unix 两种换行都能通过。重复摘要、清单目录越界和混用插件均被拒绝。
* 在实际常驻实例再次只读执行检查。十四件与新包相同，Access 的 SHA-256 为 `9ce7d0de4975eeb290969801a738556aabfb89a41d1102ab9dfb2af17d425906`，原监督器预检通过，无需二次重启。

## 线上记录

下列时间为 2026-12-16 北京时间。更新仅在栖灯纯 Paper 服务器上进行。原 Youer 游戏服务器没有停止或写入。没有用任何正式身份试领地、触发剧情或代替玩家开启语音。

1. qd21 的九件公开附件均已下载并比对。重新在独立空世界里直接从源码运行原生 777 双人七步和重连。另一个空世界以 775 客户端经兼容层跑真实相机、合照、插图、匿名网页、单独发表许可和撤展。两个原已打开的浏览器页面自动清除了撤回的照片和配图日记。再次重启后仍为撤展状态。
2. 16:33:09 和 16:33:11 两次确认栖灯为空，16:33:12 正常退出，退出码 0。冷备的 782 个文件逐一核验。282 个区域来源记录、58 个房间、716 个落脚点、28 处通道、粉色屋顶、八株树、十一格池水、二十张空白底图与南岸阶段核验通过。仅更新五件自研插件及上述登录摘要。
3. 16:33:26 首次启动被旧摘要拦住，Java 未运行。16:35:06 再启动，16:35:24 记录 `HOME ready=true plots=0 grid=40 pitch=64`，16:35:28 Paper、语音和网站推送均正常。没有占用任何人的名额。公会、相册与南岸沿用原进度，旧庭院 `changed=0`。
4. 监测到世界数据接口在 16:33:12 至 16:35:30 间暂时不可用。抽样期间首页及原账号入口仍返回 200。16:35:30 和 16:35:38 均已得到新的世界快照。独立外网主机收到游戏 TCP 25633 的协议 777 状态和语音 UDP 24633 的回包。匿名网站巡检核对 47 个静态文件，40 位居民、88 份订单和 58 个房间，两个相隔的时间戳都已更新。PacketEvents 自身的 GitHub 更新查询偶发 403，游戏、相册、语音和网站回归均通过。

## 独立验收与公开下载

[qd21a 开发预发布](https://github.com/jcs130/minecraft-ai-friend/releases/tag/qideng-paper-26.3-qd21a) · [构建与发布检查](https://github.com/jcs130/minecraft-ai-friend/actions/runs/49756405474) · [家园玩家手册](https://github.com/jcs130/minecraft-ai-friend/releases/download/qideng-paper-26.3-qd21a/qideng-homes-26.3-qd21.html)

1. 已验源码为 `fe93a39646fb25a8ecbbb5667205f3dc201927c0`。独立 Git 归档重编的 14 件插件、整包及校验表均一致。原有相册 48 项、南岸工程和潮汐、16,129 个格位、去重与重连、只读 Agent 接口、Windows 升级检查通过。
2. 公开标签 `qideng-paper-26.3-qd21a` 指向 `de216c1cf2c106e31859c6ea2debfa29917a4b21`。GitHub 在 Ubuntu 核验五份归档、包内登录摘要与检查工具，重建三份派生附件后完成发布。另行从公开下载地址取回全部九件，各自和本地交付文件逐字节一致。
3. 16:46 用公开 ZIP 内的工具只读核对线上实例。十四件和配套摘要均通过，监督器与 Java 保持运行。对外游戏状态为协议 777，语音收到 UDP 回包，官网 47 个静态文件一致，世界快照仍在更新。发布修订包时没有再次停服或写入实例。

另一台电脑可以先核对下面的 SHA-256，解压更新包后运行 `python -I -B -S check_update.py`。这一步不需要游戏账号或运行中的服务器。需要实测时请使用隔离副本，按[家园复验](QD21.md)、[验收步骤](../ACCEPTANCE.md)和[升级说明](../cloud/release/README.md)进行。

| 附件 | 字节 | SHA-256 |
| --- | ---: | --- |
| `cortico-world-qideng-0.1.5.tgz` | 64911 | `dbcf52606e66db29f34d385872fc5cf317ded22b2b6e9122677830c1ee3cb4a7` |
| `qideng-folk-26.3.zip` | 13998020 | `c2efd231d1cb64e13287b421d0bd38c0fea89efbdd32b9a32cadf472033692ea` |
| `qideng-guild-26.3-qd20.html` | 74361780 | `7e0172e2b581d170b690a79279998c2614ea9d6add5fccfbade7a152249c02b4` |
| `qideng-homes-26.3-qd21.html` | 13567166 | `b8d476d4353fd2a569f8b565d41da1ccb18f9a0295ebc4da7c8d7275145b153a` |
| `qideng-lookbook-26.3.zip` | 170250 | `f684afecc87ac3da6d82bef354806e581e660a5e113bea6293ae3da59317a1a6` |
| `qideng-paper-26.3-qd21a.zip` | 1969495 | `0b35845cd8e44a196cf56359aae064a5a5b42afa8cf0968de693ebcee2d0732b` |
| `qideng-portal-26.3-qd20.zip` | 8575182 | `e573f1a1e7611dd0760f1a0e7fc6a8dfcd0db1bf07926254e3b87f99b1befbd1` |
| `qideng-sky-26.3.zip` | 238076 | `1042e79b41a985d58795c113f7736fee40ed88a9ba8b1aef9be567189809515f` |
| `SHA256SUMS` | 455 | `bf505aae7ae2dacb50381fe22974a5a2bb8fec052f61d3d51aac20481bd7fa23` |
