# 栖灯云城 · CraftEngine 26.11 图标实验

## 纯 Paper 26.3 发布包

原生客户端使用 [qideng-sky-26.3.zip](../release/qideng-sky-26.3.zip)。它包含 34 个原特效模型、3 个罗盘图标、44 枚云城 `16×16` 道具图标（`qideng_sky:gear/*`）以及 4 幅 `3:1` 实景横幅（`qideng_sky:banners` 位图字体，共 12 枚 `192×192` 切片），命名空间仅限于 `qiandeng` 与 `qideng_sky`。没有替换原版素材、字体、界面或语言文件。玩家可以选择加载。无需安装 CraftEngine，下面的独立 CE 源工程保留给后续创作。

在 `paper/qideng` 用 JDK 25 执行 `python -B build.py pilot-check`，再执行 `python -B cloud/craftengine/pack.py --force --out cloud/release/qideng-sky-26.3.zip`（或 `--list` 查看全量路由）生成客户端包。用 `python -B cloud/craftengine/pack.py --check --out cloud/release/qideng-sky-26.3.zip` 逐项检查。发行包 SHA-256 为 `1f65bd6555dca0f78fb91017e7ff66b1c13e900fc142965423b4cbde23ebfeb1`（SHA-1 `5f0ce2527345d4f1c7fcc7e96c1a13ec8329543b`，共 `262` 个条目，`1,424,540 bytes`）。更换发行包时需要同步 Java 端 `SkyPack.java` 的下载地址、包标识及 SHA-1。

## CraftEngine 源工程

`preview.py` 离线生成 CraftEngine 社区版资源工程。它取用[本仓库的 VFX 预览包](../../../integrations/qiandeng-hud-pilot/PACK26.md)中的三张贴图和对应平面模型，保留几何与 UV。原模型平放在地面，库存和展示框视图绕 X 轴转 90°，缩至约 14 个模型单位。

| 物品 ID | 原模型 | 建议用途 |
| --- | --- | --- |
| `qideng_sky:plaza_halo` | `sr_halo` | 云环广场入口 |
| `qideng_sky:tea_bloom` | `sr_bloom` | 茶馆菜单 |
| `qideng_sky:sky_seal` | `sr_seal` | 云城纪念印 |

## 离线复现

使用 Python 3.10+ 标准库，从 `paper/qideng` 运行。输入是 `cloud/build/qiandeng-vfx-preview.zip`，可用已有 `pilot-check` 构建结果，也可以用 `--source` 指向同格式的本地副本。第一条仅在内存校验，第二条要求新路径并默认写入 `enable: false`。第三条再按条目检查归档，拒绝未知路径、重复条目和被改动的文件。

```sh
python -B cloud/craftengine/preview.py
python -B cloud/craftengine/preview.py --out cloud/build/qideng_sky.zip
python -B cloud/craftengine/preview.py --check cloud/build/qideng_sky.zip
```

## 资源与配置

[26.11 的归档读取器](https://github.com/Xiao-MoMi/craft-engine/blob/26.11/core/src/main/java/net/momirealms/craftengine/core/pack/PackSource.java#L21-L38)要求 ZIP 根有 `pack.yml`。[包加载器](https://github.com/Xiao-MoMi/craft-engine/blob/26.11/core/src/main/java/net/momirealms/craftengine/core/pack/AbstractPackManager.java#L527-L616)读取 `enable` 和 `namespace`。工程有八个文件，其中 `configuration/icons.yml` 的首条为

```yaml
items:
  qideng_sky:plaza_halo:
    material: paper
    custom_model_data: 0
    item_model: qideng_sky:plaza_halo
    data:
      item_name: "<!i><aqua>云环广场"
    model:
      type: minecraft:model
      path: qideng_sky:item/sky/plaza_halo
```

[物品解析器](https://github.com/Xiao-MoMi/craft-engine/blob/26.11/core/src/main/java/net/momirealms/craftengine/core/item/AbstractItemManager.java#L556-L667)允许以 0 禁用旧 CMD 分配，以独立 `item_model` 选择模型。名称与模型字段参考[上游物品示例](https://github.com/Xiao-MoMi/craft-engine/blob/26.11/common-files/src/main/resources/resources/default_assets/configuration/items/cap.yml)和[模型说明](https://xiao-momi.github.io/craft-engine-wiki/configuration/item/models/)。纸是基础材质，未定义 `minecraft:paper`，没有原版覆盖、配方、发放命令或菜单点击逻辑。

## 单独实验时的激活条件

- 显式添加 `--enabled` 导出一份新 ZIP，核验这份文件时也加 `--enabled`。只有隔离服已加载 [CraftEngine 26.11](https://modrinth.com/plugin/craftengine/version/L1AtPEWP) 并在 `plugins/CraftEngine/resources/qideng_sky.zip` 放入该启用版才会读取这些定义。同名解压目录优先，不要并存。离线生成器不安装或启动插件。
- CE 将 `resourcepack/assets/qideng_sky/models/item/sky/` 与 `textures/item/sky/` 下的资源合并到客户端包，自行生成 `assets/qideng_sky/items/*.json`。此工程 ZIP 不能直接推给玩家。兼容范围应限于 26.3，客户端需接受最终包才能显示图标。
- 如需额外合并完整 VFX 预览包，可用 [26.11 配置](https://github.com/Xiao-MoMi/craft-engine/blob/26.11/common-files/src/main/resources/config.yml#L17-L104) 的 `resource-pack.merge-external-zip-files`，其中路径[相对于插件目录](https://github.com/Xiao-MoMi/craft-engine/blob/26.11/core/src/main/java/net/momirealms/craftengine/core/pack/PackCacheData.java#L15-L24)，例如 `QidengSky/qiandeng-vfx-preview.zip`。这三件物品自带所需资源，可独立使用。
- 隔离验证可只配置 [generate、validate、zip](https://xiao-momi.github.io/craft-engine-wiki/getting_start/workflows/) 步骤，避免上传和发包。上游默认 `self` 可能在游戏端口提供 HTTP，需单独检查宿主配置及默认包，不应直接把未经审查的合并结果投放到生产。

## 纸张兼容版

想让持有道具又拒绝资源包的访客看到原版纸张，可选择兼容工程。以下生成和逐文件核验均保持默认关闭。

```sh
python -B cloud/craftengine/preview.py --paper-fallback --out cloud/build/sky-paper.zip
python -B cloud/craftengine/preview.py --paper-fallback --check cloud/build/sky-paper.zip
```

这份九文件工程的 SHA-256 为 `e4f7d44561604c5c8af4cb5f3baa600083aad591e7cd40051e03e246c7b19eaa`。它通过 CE 的 [components 处理器](https://github.com/Xiao-MoMi/craft-engine/blob/26.11/core/src/main/java/net/momirealms/craftengine/core/item/processor/ComponentsProcessor.java) 写入 `minecraft:custom_model_data.strings[0]`，仅匹配表中三个完整的 ID。未匹配时仍引用普通纸的模型。背包物品本身保持原版纸的模型键，玩家未载入包时也不会缺图。额外调整了手持与掉落物的旋转和比例。

此选项**会提供客户端的 `assets/minecraft/items/paper.json`**。若其他包使用同一条路由，需要先合并双方条件并做视觉复测。两种工程使用同一组物品 ID，应二选一。不要把工程文件当成成品资源包，也不要同时在一个服放入两个版本。线上原生罗盘仅在玩家成功加载 `/sky pack` 后使用图标，没有新增 CE 依赖。

## Paper 26.3 #277 实测

2026-12-15，本机 Windows、JDK 25 和 Python 3.11+。从 `paper/qideng` 先按[行装构建说明](../../wardrobe/README.md)准备全部依赖与 `qideng-wardrobe.jar`，再运行 `python -B build.py pilot-check --cache .lab` 准备输入。已接受 EULA 后才能加相应参数。

```sh
python -B cloud/craftengine/it.py --cache .lab --accept-eula --paper-fallback
python -B cloud/craftengine/it.py --cache .lab --accept-eula --client-home <26.3实验客户端目录> --vulkan --paper-fallback
```

- `it.py` 从 [Modrinth 固定版本](https://modrinth.com/plugin/craftengine/version/L1AtPEWP) 获取 CE 26.11，校验 SHA-256 `db19ed94236963fb367c2d134a6d5538af2426943e3c3b54cfbebc7caa0d76c5` 和上游 SHA-512。首次运行还需联网下载库。只在一次性目录生成启用版，正式发行物不附带第三方插件。可省去 `--paper-fallback` 复现独立模型版的拒包表现。
- 20 个正式栈插件加 CE，在新服回环世界实测。禁止自动上传、进服推包、拒绝踢人、自托管、统计与 PacketEvents 注入。仅使用[外部托管](https://xiao-momi.github.io/craft-engine-wiki/getting_start/set_up_host/external)指向测试进程临时回环地址。服务程序只返回已核验的内存 ZIP，不提供文件目录。两轮 Paper 进程都仅监听回环游戏 TCP，语音绑定回环 UDP。
- `ce reload pack` 完成生成、校验与压缩。逐项比较源纹理、几何、UV、模型路由。CE 额外添加 `particle: #0`、`assets/minecraft/sounds.json` 和 `assets/minecraft/sounds/internal/silence.ogg`。实际普通测试号在 AuthMe 通过后用控制台发放三件物品，各一件。由服务端库存和客户端实收共同核验。
- 隔离客户端使用 Fabric 客户端测试驱动，无 YSM 或 CE 客户端模组。显式发包时，独立模型版拒绝会出现黑紫缺图，接受后加载三个模型。兼容版拒绝时是四张正常的纸，全程未请求 ZIP，也未掉线。再次允许后只请求一次 ZIP，前三格为专属图案，第四格对照仍为纸。客户端正常退出，服务端正常存盘。测试验证普通玩家收取与显示，未在生产测试掉落、合成或修改经济。
