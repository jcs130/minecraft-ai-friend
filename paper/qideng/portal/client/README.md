# 栖灯云城 · 26.3 玩家整合包

[上线记录](../../reports/QD23.md) · [官网下载](https://mc.kangqiang.site/qideng/qideng-26.3-1.0.0.mrpack) · [进服指南](https://mc.kangqiang.site/#play) · [Modrinth 格式](https://support.modrinth.com/en/articles/8802351-modrinth-modpack-format-mrpack) · [Prism 导入说明](https://prismlauncher.org/wiki/help-pages/zip-import/)

下载后选择「添加实例 → 导入」，打开 `qideng-26.3-1.0.0.mrpack`，使用 Java 25 启动。多人游戏列表已预填「千灯纪 · 栖灯云城」和 `micro.kangqiang.site:25633`。首次按游戏提示注册，原版 Java 26.3 仍可直接加入。语音、图绘和模型同步由本人选择。使用服务器行装可在入服后输入 `/ysm` 按提示开启。

请新建实例。不要直接解压到旧实例，包中的 `overrides/servers.dat` 是一份新服务器列表。整合包仅有 2,790 字节，启动器另从上游获取五个文件，共 41,586,348 字节。游戏本体与 Java 另计。包内没有第三方模组本体、旧服素材、测试工具、录音、账号、游戏密码或游戏存档。官网页脚原服客户端仍适用于旧服。

| 组件 | 版本 |
| --- | --- |
| Minecraft Java / Fabric Loader | 26.3 / 0.20.1 |
| Fabric API | 0.169.4+26.3 |
| Simple Voice Chat | 2.6.25+26.3 |
| ModernYSM | 2.6.6.6-5 的 openysm-fabric-26.3-5.jar |
| Controlify | 4.1.0+mc26.3 |
| YetAnotherConfigLib | 3.9.12+26.3-fabric |

发布文件 SHA-256 为 `d982ad013a4532428aef0a1a15243f4246f9ea1080b31833d35a745ae9902637`。索引逐项固定了 HTTPS 下载地址、文件大小、SHA-1 与 SHA-512。安装需要能访问 Modrinth CDN 和 GitHub Releases。

## 开发与核验

从 `paper/qideng` 执行。生成时运行 `python -I -B -S portal/client/pack.py`。下面第一组只读，核对可复现的归档、网站版式和下载接口。

```powershell
python -I -B -S portal/client/pack.py --check
python -B portal/client/check.py
node --test portal/tests/portal.test.mjs
python -B portal/tests/layout.py --live
python -B portal/tests/online.py --images
```

下面第二组需要新目录、curl、JDK 25、Windows、已准备的[独立客户端](../../reports/QD8.md)与[回环环境](../../wardrobe/COMPANIONS.md)。先自行同意 Minecraft EULA 再运行最后一项。只在独立测试目录使用测试工具。它会保持语音静音，使用合成账号连接回环地址，额外加载截图与虚拟手柄的测试工具。测试工具不进入发布包。

```powershell
$pack = '.lab/qideng-26.3-1.0.0.mrpack'
curl.exe -fSL 'https://mc.kangqiang.site/qideng/qideng-26.3-1.0.0.mrpack' -o $pack
python -B portal/client/check.py $pack --fetch .lab/client-1.0.0
python -B portal/tests/client_lab.py --mods .lab/client-1.0.0 --cache .lab --client-home $lab --accept-eula
```

可在新建的 `gpu-*` 实验目录用客户端的 `cp` 参数文件运行 `java @cp <CheckAddress.java 的绝对路径> <另行从公开包取出的 servers.dat 路径>`，由 Minecraft 读取服务器名称、IP 和资源包确认状态。图形测试会向自身临时目录添加回环测试服，故应检查未经启动修改的原始列表。

服务端插件发布标签 qd22 保留原版网页归档。新版前台单独用 `python -I -B -S portal/package.py qideng-portal-26.3-qd23.zip` 生成。网站应用的公开文件清单只增加一个固定文件名，不提供按路径读取或上传。
