# qd3 · 栖灯浮岛资源包与开发预发布

2026-12-15，Paper 26.3 #277、JDK 25.0.5、协议 777，开发分支 `feat/qideng-pure-paper-26.3`。下载见[更新包、客户端资源与摘要](../cloud/release/README.md)。上一轮角色和语音基线见[六人实测](SKY-AGENTS.md)。

## 构建与回环

- 客户端包固定于 [7f1fd422](https://github.com/jcs130/minecraft-ai-friend/blob/7f1fd4227d9c389a01fced2f9059bbc888fd2b24/paper/qideng/cloud/release/qideng-sky-26.3.zip)，SHA-1 为 `a3623656f7939f96d799d6b88cc09b34ab21355b`。两次生成字节一致，117 项归档，含 37 个物品定义、37 个模型、40 幅纹理、2 个动画元数据和 97.1 格式说明。保留原 VFX 的 107 个文件。拒绝非预期路径、外部模型或纹理、错误动画索引、损坏 PNG 与错误包版本。
- 从已验收的九个栖灯组件中重建 cloud，qd3 SHA-256 为 `4c82cbe0f710c7e5ceeeccdfb1621294b2244997d1edb97fbc8f3c128b33ac37`。复用其余已测依赖，在全新 16 插件世界执行 [cloud/it.py](../cloud/it.py) 的两轮启动与存档核验。74 行 PASS，退出码 0。覆盖本机普通话、登录前语音锁、权限迁移、六人交谈、原生界面、茶点与工坊账本、往返、虚空救援、重启主题记忆和 4,340,588 格比对。
- [协议检查](../cloud/sky_check.py) 收到可选资源包的 URL 与摘要。未选择、拒绝、仅接受和下载完成均保持原版罗盘。模拟客户端报告加载成功后，罗盘包含广场、茶馆与档案馆三个专属模型键。关闭只移除该 UUID，图标恢复默认。
- 另开回环实例在加载后执行 `/sky pack preview`，收到首帧模型 `qiandeng:vfx/gs_slash_f0`，确认一个私人展示实体存在。执行 `/sky pack off` 后检查全维度无残留。此处验证网络协议与实体行为，未在图形客户端实测外网下载、图标造型和 34 帧的视觉表现。外部网络无法访问包时保留原版界面。
- 以上内容通过 Paper 自有接口实现。没有安装 ArcMenu、CraftEngine、YSMSync 或另开 HTTP 服务。打包只读取九个自研构建目录及许可和说明，解包后逐个复核插件与测试实例一致。

## 发布与线上读回

- [GitHub 开发预发布 qideng-paper-26.3-qd3](https://github.com/jcs130/minecraft-ai-friend/releases/tag/qideng-paper-26.3-qd3) 对应 [f4932770](https://github.com/jcs130/minecraft-ai-friend/commit/f4932770b797e05e1944fa85e7e912b2a1b08807)。[单次发布任务](https://github.com/jcs130/minecraft-ai-friend/actions/runs/49364598552) 成功。仅用于这次固定提交，后续开发提交不会自动发布。已核对标签、预发布标志、非草稿状态、两个 ZIP 和 SHA256SUMS 的文件大小与摘要。
- 2026-12-15 02:46（上海时间），两次检查栖灯在线人数均为 0。正常停服退出码 0。快照 `before-qd3-20261215-024631` 共 672 文件，逐项哈希相同。仅更换栖灯的 qideng-cloud.jar，保留地图、账号、语音环境和现有配置。未重启千灯纪或改网络规则。
- 首次启动耗时 13.328 秒。QidengSky 0.9.0-qd3 已启用，六个角色、四处交互台、24 个地标实体、`brain=local pack=optional`。16 个插件和回环候选一致，浮岛存档标记哈希未变，语音桥本机模式、默认不采集。常驻与登录自启有效，无 ERROR 级启动日志。TCP 25633 与 UDP 24633 均通过本机探测。未从外网进行真人联机。
