# 千灯云城浮岛主城资产（`qiandeng-v3`）

在 [栖灯 Paper 26.3 开发分支](../../paper/qideng/cloud/README.md)中，构建直接打包本目录的 `.schem`。运行 `python -B build_qiandeng_v3.py --validate-only` 可离线检查布局。重建时由作者自行导出并复核，不再自动向工作台服务器的 FAWE 目录写文件。

本目录包含《栖灯云城》轻量新服基准主城浮空岛的成品世界结构蓝图与程序化生成脚本。

## 文件说明

| 文件 | 说明 |
| --- | --- |
| `qiandeng-v3.schem` | WorldEdit / FAWE 可直接导入的 Minecraft `1.21.1` 纯原版建筑蓝图（尺寸 `164 × 133 × 199`，`444,682` 非空气方块，`148` 种纯净 `1.21.1` 原版基础方块，SHA-256 `44dd2468b161e8e0029c5b6a86fbf5174259f21b61932966518a89e8533d1be7`） |
| `build_qiandeng_v3.py` | 模块化建筑生成脚本（基于 Ouranix `v1.5.3` / `OuranixMCP` 生成 `S-00` ~ `S-06` 七大功能分区，运行重生成需本地启动 Ouranix Studio 与配套 `ouranix_mcp_client`；直接部署主城只需使用 `qiandeng-v3.schem`） |

## 部署基准参数

- **基准地面高度**：`BASE_Y = 96`
- **空间包围盒**：`X ∈ [-84, 79]`、`Y ∈ [42, 174]`、`Z ∈ [-88, 110]`
- **中心回城广场落点**：`(0.5, 97.0, 10.5)`（朝正北 `180°`）；首次登岛南引桥：`(0.5, 97.0, 104.5)`

## 关联文档与插件

- [总策划与空间 1:1 绑定表](../../docs/cloud-city/SERVER-MASTER-DESIGN.md)
- [日常体验与核心机制细案](../../docs/cloud-city/DAILY-EXPERIENCE-AND-MECHANICS.md)
- [QiandengHudPilot 原型源码](../../paper/integrations/qiandeng-hud-pilot/README.md)
