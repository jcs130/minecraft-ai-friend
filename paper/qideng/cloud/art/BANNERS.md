# 栖灯云城场景横幅规范

四幅原创浮空云城横幅用于玩家自愿加载 `qideng-sky-26.3.zip`（`/sky pack`）后的纯 Paper `Dialog` 顶部展示，采用 `3:1` 全画幅水彩与水粉高光画风，与主世界 `stations/` 系列保持同一视觉语言；未启用纹理包或未开启图鉴字体时自动隐藏，不影响原生对话框功能。

## 编译流程

- `BannerTextures.java` 读取四张原始场景原画（`plaza`、`forge`、`court`、`spire`），按 `min(w, h*3)` 居中裁切为 `3:1`，以区域平均采样缩放至 `576 × 192` 后拆分为每组 `3` 枚 `192 × 192` 无损 PNG 切片，输出至 `paper/qideng/cloud/art/banners/`。
- 从仓库根目录运行 JDK 25 单文件源码命令即可离线重编 `12` 枚切片：

```sh
java paper/qideng/cloud/art/BannerTextures.java <原始原画目录> paper/qideng/cloud/art/banners
```

- `paper/qideng/cloud/craftengine/pack.py` 将 `12` 枚切片打包至 `assets/qideng_sky/textures/banner/<id><0..2>.png`，并在 `assets/qideng_sky/font/banners.json` 中按 `ascent: 7`、`height: 96` 绑定私用区码位 `U+E700..U+E70B`（辅以 `-1px` 字距补偿位 `U+E70F`）。

## 场景清单与码位索引

| 索引 | 标识 | 对应云城地标 | `qideng_sky:banners` 码位 | 视觉要素 |
| --- | --- | --- | --- | --- |
| `0` | `plaza` | 中心星泉广场 | `U+E700`–`U+E702` | 深青瓷瓦重檐亭台、白石喷泉星青水雾、弧形柱廊暖灯与云海远岛 |
| `1` | `forge` | 巴顿工坊 | `U+E703`–`U+E705` | 黄铜冶炼炉琥珀火光、铁砧工钳、星青炼金药瓶、案头重剑与窗外悬瀑 |
| `2` | `court` | 东斗技场 | `U+E706`–`U+E708` | 悬崖石砌圆环擂台、鎏金几何星纹地嵌、左亭战旗灯笼与右前景兵器架 |
| `3` | `spire` | 西北星环圣塔 | `U+E709`–`U+E70B` | 浮岩九霄重檐星塔、三重星青与鎏金星轨环、紫青拱门封印与弧形灯桥 |
