# 26.3 特效开发预览

用 Python 3.10+ 标准库读取本目录 `HudPackGenerator` 生成的历史 ZIP。目标文件必须是新路径，脚本离线运行，不安装、不分发，也不会启动插件。

```sh
python pack26.py build/qiandeng-hud.zip build/qiandeng-vfx-preview.zip --list
```

兼容范围固定为 [Java 26.3 的资源包版本 97.1](https://www.minecraft.net/en-us/article/minecraft-java-edition-26-3)，[最低和最高格式](https://www.minecraft.net/en-us/article/minecraft-java-edition-1-21-9) 都是 `[97,1]`。预览包有 34 个物品定义、34 个原模型、37 张纹理、2 个动画描述和根目录元数据。只写入 `assets/qiandeng/`，排除原版资源覆盖、旧 HUD、字体、语言、着色器和回响碎片路由。

## 选择特效

`--list` 显示完整的旧 CMD 与新 `minecraft:item_model` 对照。每个 ID 与模型同名，举例如下。

| 旧 CMD | 新 item_model | 效果 |
| --- | --- | --- |
| 9100 | `qiandeng:vfx/gs_slash_f0` | 弧斩首帧 |
| 9120 | `qiandeng:vfx/st_pillar` | 八帧法柱 |
| 9131 | `qiandeng:vfx/cb_bolt` | 四帧光矢 |
| 9149 | `qiandeng:vfx/sr_dart` | 轻量飞针 |

原型 `VfxDirector.vfxItem` 当前只写 `custom_model_data`，不会自动选中这些模型。后续接入时须在特效展示物上显式设置对应的 `minecraft:item_model`，例如独立开发存档中可用 `/give @s minecraft:paper[minecraft:item_model="qiandeng:vfx/gs_slash_f0"]` 手工预览。详见[物品模型选择规则](https://feedback.minecraft.net/hc/en-us/articles/31658318322957-Minecraft-Java-Edition-Snapshot-24w45a)。

脚本检查旧编号、模型面引用、纹理尺寸、动画描述与 ZIP 完整性。静态检查无法确认客户端渲染、透明度和动画效果，仍需在独立开发客户端验收。
