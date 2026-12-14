# 栖灯云城 · CraftEngine 26.11 图标实验

## 纯 Paper 26.3 发布包

原生客户端使用 [qideng-sky-26.3.zip](../release/qideng-sky-26.3.zip)。它包含 34 个原特效模型和下表三个图标，命名空间为 `qiandeng` 与 `qideng_sky`。没有替换原版素材、字体、界面或语言文件。玩家可以选择加载。无需安装 CraftEngine，下面的独立 CE 源工程保留给后续创作。

在 `paper/qideng` 用 JDK 25 执行 `python -B build.py pilot-check`，再执行 `python -B cloud/craftengine/pack.py --list` 生成客户端包。用 `python -B cloud/craftengine/pack.py --check` 逐项检查。发行包 SHA-256 为 `1042e79b41a985d58795c113f7736fee40ed88a9ba8b1aef9be567189809515f`，共 117 个条目。更换发行包时需要同步 Java 端的下载地址、包标识及 SHA-1。

## CraftEngine 源工程

本目录只生成 CraftEngine 社区版的资源工程。它取用[本仓库的 VFX 预览包](../../../integrations/qiandeng-hud-pilot/PACK26.md)中的三张贴图和对应平面模型，保留几何与 UV。原模型平放在地面，库存和展示框视图绕 X 轴转 90°，缩至约 14 个模型单位。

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

- 显式添加 `--enabled` 导出一份新 ZIP，核验这份文件时也加 `--enabled`。只有隔离服已加载 [CraftEngine 26.11](https://modrinth.com/plugin/craftengine/version/L1AtPEWP) 并在 `plugins/CraftEngine/resources/qideng_sky.zip` 放入该启用版才会读取这些定义。同名解压目录优先，不要并存。脚本不安装或启动插件。
- CE 将 `resourcepack/assets/qideng_sky/models/item/sky/` 与 `textures/item/sky/` 下的资源合并到客户端包，自行生成 `assets/qideng_sky/items/*.json`。此工程 ZIP 不能直接推给玩家。兼容范围应限于 26.3，客户端需接受最终包才能显示图标。
- 如需额外合并完整 VFX 预览包，可用 [26.11 配置](https://github.com/Xiao-MoMi/craft-engine/blob/26.11/common-files/src/main/resources/config.yml#L17-L104) 的 `resource-pack.merge-external-zip-files`，其中路径[相对于插件目录](https://github.com/Xiao-MoMi/craft-engine/blob/26.11/core/src/main/java/net/momirealms/craftengine/core/pack/PackCacheData.java#L15-L24)，例如 `QidengSky/qiandeng-vfx-preview.zip`。这三件物品自带所需资源，可独立使用。
- 隔离验证可只配置 [generate、validate、zip](https://xiao-momi.github.io/craft-engine-wiki/getting_start/workflows/) 步骤，避免上传和发包。上游默认 `self` 可能在游戏端口提供 HTTP，需单独检查宿主配置及默认包，不应直接把未经审查的合并结果投放到生产。

本轮仅验证生成器、源模型及纹理引用、归档内容和开关。未运行 CE 解析器、未加载玩家背包、未验证原版客户端视觉及其他插件共存。脚本不访问网络，也不会读取服务器配置。
