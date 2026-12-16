# 栖灯云城 · 26.3 玩家整合包

[上线记录](../../reports/QD27.md) · [官网下载](https://mc.kangqiang.site/qideng/qideng-26.3-1.1.0.mrpack) · [进服指南](https://mc.kangqiang.site/#play) · [Modrinth 格式](https://support.modrinth.com/en/articles/8802351-modrinth-modpack-format-mrpack) · [Prism 导入说明](https://prismlauncher.org/wiki/help-pages/zip-import/)

下载后选择「添加实例 → 导入」，打开 `qideng-26.3-1.1.0.mrpack`，使用 Java 25 启动。多人游戏列表已预填「千灯纪 · 栖灯云城」和 `micro.kangqiang.site:25633`。首次按游戏提示注册，原版 Java 26.3 仍可直接加入。登录后兼容的模型自动同步。空手按 F，进入「我的衣橱」可给本人换装。伙伴使用「我的伙伴 → 行装与名字 → 挑选外观」。菜单可关闭同步。

请新建实例。不要直接解压到旧实例，包中的 `overrides/servers.dat` 是一份新服务器列表。整合包共 8,288,826 字节，启动器另从上游获取五个文件，共 41,586,348 字节。游戏本体与 Java 另计。包内含自研客户端组件与[雪鸢](https://ysmhub.top/models/import-831102311a4d-2e27044e)的 CC0 原始文件和署名。没有第三方模组本体、旧服素材、测试工具、录音、账号、游戏密码或游戏存档。官网页脚原服客户端仍适用于旧服。

| 组件 | 版本 |
| --- | --- |
| Minecraft Java / Fabric Loader | 26.3 / 0.20.1 |
| Fabric API | 0.169.4+26.3 |
| Simple Voice Chat | 2.6.25+26.3 |
| ModernYSM | 2.6.6.6-5 的 openysm-fabric-26.3-5.jar |
| Controlify | 4.1.0+mc26.3 |
| YetAnotherConfigLib | 3.9.12+26.3-fabric |

发布文件 SHA-256 为 `46065a732074ab941b5d2fa78e150e70fb54e0de93eb944b525e9c8985906f62`。索引逐项固定了 HTTPS 下载地址、文件大小、SHA-1 与 SHA-512。安装需要能访问 Modrinth CDN 和 GitHub Releases。

### 升级和显示范围

- 已有上述五项的 1.0.0 玩家可把[单独组件](https://mc.kangqiang.site/qideng/qideng-closet-1.1.0.jar)（SHA-256 为 `30a792340b7e7d5f98b841ea6c37da4eba337902a2e990753153bd1a38fe5558`）放进该实例 mods 文件夹，重启游戏。组件利用本机已有的 21 套免费内置衣装，含 17 套酒狐系列。要用雪鸢请直接导入完整包。
- 「特别衣装」由服务器发送，双方只需有兼容 ModernYSM 并开启同步。「本机衣橱」需双方都有相应版本和本地文件。旧客户端会显示普通皮肤。选择时优先打开原生模型面板也可以换装。模组的强制本地模式会阻止联网同步。1.1.0 组件还会在本服修复原生搜索的按钮与预览错位。只装旧版时也能从手册选装。
- 服务端插件不自带上述客户端组件。它通过一次性会话标志和固定表的可用位接收结果，不接收模型、个人文件名、路径或目录。两份客户端文件只从固定的发布版构建。

## 开发与核验

从 `paper/qideng` 执行。先用 `python -B wardrobe/client/build_closet.py --client-home $lab --mods .lab/client-1.1.0` 重建组件，再运行 `python -I -B -S portal/client/pack.py`。首次构建可传入 `--original <雪鸢原包.ysm>`，已发布的版本能直接从现有 mrpack 重新提取同一摘要的原件。下面第一组只读，核对可复现的归档、网站版式和下载接口。

```powershell
python -I -B -S portal/client/pack.py --check
python -B portal/client/check.py
node --test portal/tests/portal.test.mjs
python -B portal/tests/layout.py --live
python -B portal/tests/online.py --images
```

下面第二组需要新目录、curl、JDK 25、Windows、已准备的[独立客户端](../../reports/QD8.md)与[回环环境](../../wardrobe/COMPANIONS.md)。先自行同意 Minecraft EULA 再运行最后一项。只在独立测试目录使用测试工具。它会保持语音静音，使用合成账号连接回环地址，额外加载截图与虚拟手柄的测试工具。测试工具不进入发布包。

```powershell
$pack = '.lab/qideng-26.3-1.1.0.mrpack'
curl.exe -fSL 'https://mc.kangqiang.site/qideng/qideng-26.3-1.1.0.mrpack' -o $pack
python -B portal/client/check.py $pack --fetch .lab/client-1.1.0
python -B portal/tests/client_lab.py --mods .lab/client-1.1.0 --cache .lab --client-home $lab --accept-eula
```

可在新建的 `gpu-*` 实验目录用客户端的 `cp` 参数文件运行 `java @cp <CheckAddress.java 的绝对路径> <另行从公开包取出的 servers.dat 路径>`，由 Minecraft 读取服务器名称、IP 和资源包确认状态。图形测试会向自身临时目录添加回环测试服，故应检查未经启动修改的原始列表。

网站应用的下载清单包含新版、旧版和单独组件。使用 `python -I -B -S portal/package.py qideng-portal-26.3-qd27.zip` 构建。
