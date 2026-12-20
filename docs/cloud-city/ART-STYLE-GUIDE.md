# 《栖灯云城》美术风格与视觉资产规范 v1.0（千灯漆金 × 星穹清辉）

> **文档状态**：协作规范 v1.0（2026-12-17，对齐上游 `qd29` 提交 `e922cd01` 与 Phase F-1 云城实现）<br>
> **关联文档**：[Pure Paper 协作路线图](./ROADMAP-PAPER-26.3.md)｜[总策划与系统架构](./SERVER-MASTER-DESIGN.md)｜[上游西街原画规范](../../paper/qideng/society/stations/ART.md)｜[浮空岛协作指南](../../paper/qideng/cloud/README.md)｜[角色、界面与选型](../../paper/qideng/cloud/AGENTS-AND-UI.md)

---

## 1. 总体审美定调：全服大一统的「千灯漆金 × 星穹清辉」

《栖灯云城》作为《千灯纪》的浮空维主城，**彻底告别早期 `1.21.1` 测试阶段偏未来科技/斜切金属的 HUD 风格**，全面收敛进上游已定型的「千灯纪」四层视觉体系，仅在浮空岛主题色上以**星靛夜空 + 鎏金黄铜 + 星青清辉**做轻度领域区分：

1. **主世界（三镇与西街）**：青绿水乡阴影、红砖樱木檐角与琥珀暖铜灯火。
2. **浮空云城（`qideng:sky`）**：浅灰石砖 + 深云杉梁柱 + 氧化铜青瓦与黄铜点缀；在 UI 漆器与高阶战斗视觉中以**星靛深底 + 鎏金边框 + 星青光效**作为云城标识，跨维传送零跳戏。

---

## 2. 上游对齐的核心色板规范（源码实证基准）

### 2.1 UI 漆金与容器基准色

| 来源模块 | 底漆 / 外框 | 主描边 / 黄铜金 | 亮金 / 高光点缀 | 正文与辅助色 |
| --- | --- | --- | --- | --- |
| [folio.py](../../paper/qideng/society/folio.py)（立绘面板） | `#0b1a24`（墨青） | `#b28655`（鎏金） | `#f6ce86`（亮金） | 按钮高亮 `#e8b96e` / 青玉 `#97e0c4` |
| [desk.py](../../paper/qideng/society/desk.py)（战报 / 双榜） | `#0b1924`（深底） | `#e3b473`（黄铜） | `#ffe6ac`（象牙） | `#94decf`（薄荷青玉） |
| [traveller.py](../../paper/qideng/society/traveller.py)（行囊 / 试衣） | `#080f1b` / `#11232e` | `#efbf7a`（金）/ `#91694a`（古铜） | `#fff0c5`（纸白） | `#83e3cc`（星青） |

### 2.2 `lacquer.py` 五套语义漆色主题（`Glaze` 对比度 `>= 4.5`）

| 主题编号 | 语义场景 | 顶/底深漆 | 边框与强调 | 浅辅色 |
| --- | --- | --- | --- | --- |
| `0` | 月夜与纪念档案 | `#291828` / `#121626` | `#7e405b` | `#dc9fa2` / `#ffd9b8` |
| `1` | 工坊手记与随笔 | `#2a211f` / `#191c29` | `#834331` | `#d6a564` / `#ffdc9b` |
| `2` | 河道指南与茶席日常 | `#102430` / `#0c1a29` | `#166060` | `#77c9bc` / `#f1d090` |
| **`3`（云城优先）** | **星环圣塔 / 云城试炼 / 赐福与战报** | `#18192e` / `#0f1c31` | `#40427f` | `#9b9acf` / `#e7d8ad` |
| `4` | 商铺交易与物资结算 | `#112a28` / `#13222a` | `#315848` | `#94c790` / `#ffda8b` |

> [SkyUiCards.java](../../paper/qideng/cloud/src/main/java/org/qiandengji/hudpilot/SkyUiCards.java) 的 `buildGlazedBody` 对包含「圣塔 / 星环 / 云城 / 赐福」标题默认启用主题 `3`（星靛），确保浮空岛高阶试炼卡片视觉统一。

### 2.3 云城六位角色官方外观与立绘索引

| 角色 | `Painted` 立绘编号 | 角色职责 | [models.py](../../paper/qideng/wardrobe/models.py) 七色编码（发/肤/衣/饰） | 主视觉意象 |
| --- | --- | --- | --- | --- |
| 林汐 | `34` | 云城接引官 | `3A2C32 F4BC9D 955F38 F0B454 4E485A FFE9A1 503243` | 琥珀金披肩与引路暖灯 |
| 苏璃 | `35` | 茶饮与烘焙店主 | `5C3429 F1B897 407665 70BCA2 FFF1CB EBA342 573932` | 青瓷绣裙与奶白茶盏 |
| 薇拉 | `36` | 星光附魔与图书学者 | `2D2B45 D88E70 684C93 8C7CCC 483568 FFE69C 423050` | 星靛紫斗篷与金星象饰 |
| 米娅 | `37` | 冒险者公会主管 | `732F35 EDBA9A 617849 BB556D 482B46 FFE5AB 4C2937` | 绯红公会服与鎏金边 |
| 巴顿 | `38` | 锻造与炼金宗师 | `372329 A56244 382420 805038 344454 F7AE54 291F1F` | 锻铁皮围裙与熔炉橙金 |
| 艾伦 | `39` | 东斗技场首席裁判官 | `272536 BF815D 306288 426B91 20314B C0DFED 263140` | 海军苍蓝制服与冰蓝饰边 |

### 2.4 战斗视觉特效（VFX）统一色板（[SkyCombatRules.java](../../paper/qideng/cloud/src/main/java/org/qiandengji/hudpilot/SkyCombatRules.java)）

| 常量标识 | RGB Hex | 语义对应机制 |
| --- | --- | --- |
| `COLOR_STAR_CYAN` | `#83E3CC` | 清辉主斩、星芒连星（通用）、轻风垫步 (`rune_gale_step`)、吸血露 (`rune_vampiric_dew`) |
| `COLOR_BRASS_GOLD` | `#EFBF7A` | 震荡重锋 (`trait_quake_edge`)、护壁生辉回血 (`护壁生辉`)、圣塔二幕「铁壁」词缀 (`BULWARK`) |
| `COLOR_FROST_ICE` | `#7DE2FF` | 霜息符文触发 (`rune_frost_edge`) |
| `COLOR_EMBER_RED` | `#FF7B6B` | 余烬火花触发 (`rune_ember_spark`)、圣塔二幕「狂澜」词缀 (`FRENZY`) |
| `COLOR_STAR_VIOLET` | `#B388FF` | 星轨回响 (`trait_orbit_echo`)、破甲印记 (`rune_pierce_mark`)、长枪穿星破甲、星幕破盾、圣塔二幕「疾星」词缀 (`HASTE`) |

---

## 3. 四层级视觉实施标准与红线

1. **2D 立绘与 3:1 全景横幅**：遵循 [ART.md](../../paper/qideng/society/stations/ART.md) ——精致二次元奇幻水彩配水粉高光与细墨线、青绿冷影对比黄铜琥珀暖光、满画幅出血、画内零方块像素、零可读文字与零 UI 框。
2. **Paper 26.3 纯原版 UI 框体**：严格遵守 `Painted.LOADED` 门控与不污染 `assets/minecraft/` 红线；`Painted.show(..., false)` 的漆金紧凑按钮标签须控制像素宽度 `<= 68px`（中文一般 `<= 7` 字），保证正常渲染漆金底与图标而非回退普通文字；未启包或拒包玩家保留完整功能原生 `Paper Dialog`。
3. **3D 建筑与微距陈设**：沿用零方块破坏的 `BlockDisplay` / `ItemDisplay`（如上游 [SouthDesk.java](../../paper/qideng/cloud/src/main/java/org/qiandengji/hudpilot/SouthDesk.java) 与云城 [SkyDecor.java](../../paper/qideng/cloud/src/main/java/org/qiandengji/hudpilot/SkyDecor.java)），全部设为 `persistent=false`、`invulnerable=true`、`viewRange=0.78f`，发光部件显式配 `Brightness(15, 15)`，并严格避开 `SkyWalks` 巡逻格与 `Interaction` 交互包围盒。
4. **物品外观与可玩装备图标（Phase F-2 规格基准）**：
   - 采用 **`16×16` 原版和谐精像素**（深精钢、暗靛布纹、黄铜金边、星青晶体微光，高阶 `T3/T4` 装备可选配轻量立体手持模型）；
   - 全部挂在独立命名空间（`qideng_sky:`），不修改 `assets/minecraft/` 默认贴图；拒包客户端自动无损退回原版铁/钻工具与药水展示。

---

## 4. 实施分期与当前进度

- **Phase F-1（当前落地）**：
  - 合入上游 `qd29`（`e922cd01`，含 `SkyWalks` 6 向导工位走动、`SouthDesk` 南桥 35 实体接引亭、`SkyMenus.FixedMenu` 防拖拽与新版 `Painted` / `Desk` / `Traveller`）；
  - [SkyUiCards.java](../../paper/qideng/cloud/src/main/java/org/qiandengji/hudpilot/SkyUiCards.java) 适配 `qd29` 接口并将全员 6 位立绘（`34`–`39`）接入薇拉档案、巴顿速配工坊与艾伦东斗技场选关弹窗；
  - 新增 [SkyDecor.java](../../paper/qideng/cloud/src/main/java/org/qiandengji/hudpilot/SkyDecor.java) 为巴顿工坊、苏璃茶馆、东斗技场兵器架与西北星环圣塔四角星柱添加零方块修改的微距陈设；
  - [SkyCombatRules.java](../../paper/qideng/cloud/src/main/java/org/qiandengji/hudpilot/SkyCombatRules.java)、[SkyCourt.java](../../paper/qideng/cloud/src/main/java/org/qiandengji/hudpilot/SkyCourt.java)、[SkyDuel.java](../../paper/qideng/cloud/src/main/java/org/qiandengji/hudpilot/SkyDuel.java) 与 [SkySpire.java](../../paper/qideng/cloud/src/main/java/org/qiandengji/hudpilot/SkySpire.java) 实装统一色板的私有低噪符文/特质/词缀粒子点缀。
- **Phase F-2（已落地并归档）**：
  - [generate_icons.py](../../paper/qideng/cloud/art/generate_icons.py) 为 [content.yml](../../paper/integrations/qiandeng-hud-pilot/content.yml) 中的 `44` 项高频道具（`16` 武器 + `12` 战甲 + `8` 符文徽章 + `8` 茶点炼金）生成确定性 `16×16` 原版和谐精像素贴图，并通过 [SkyPack.java](../../paper/qideng/cloud/src/main/java/org/qiandengji/hudpilot/SkyPack.java) / [SkyMenus.java](../../paper/qideng/cloud/src/main/java/org/qiandengji/hudpilot/SkyMenus.java) / [SkyGear.java](../../paper/qideng/cloud/src/main/java/org/qiandengji/hudpilot/SkyGear.java) 仅在加载 `/sky pack` 后路由到 `qideng_sky:gear/<id>`；
  - [BannerTextures.java](../../paper/qideng/cloud/art/BannerTextures.java) 与 [BANNERS.md](../../paper/qideng/cloud/art/BANNERS.md) 将浮空岛 `4` 幅 `3:1` 水彩场景横幅（星泉广场 `plaza`、巴顿工坊 `forge`、东斗技场 `court`、西北星环圣塔 `spire`）编译为 `12` 枚 `192×192` 切片并注册至 `qideng_sky:banners`（`U+E700`–`U+E70B` + `-1px` 字距位 `U+E70F`），由 [SkyUiCards.java](../../paper/qideng/cloud/src/main/java/org/qiandengji/hudpilot/SkyUiCards.java) 接入工坊、强化、擂台、战报、圣塔与双榜弹窗；
  - [pack.py](../../paper/qideng/cloud/craftengine/pack.py) 已重新打成 [qideng-sky-26.3.zip](../../paper/qideng/cloud/release/qideng-sky-26.3.zip)（格式 `97.1`，共 `262` 个条目，`1,424,540 bytes`，`SHA-1: 5f0ce2527345d4f1c7fcc7e96c1a13ec8329543b`，`SHA-256: 1f65bd6555dca0f78fb91017e7ff66b1c13e900fc142965423b4cbde23ebfeb1`，`Pack UUID: 3e207cd3-d202-3a2b-af53-37b78112b8d2`），[SHA256SUMS](../../paper/qideng/cloud/release/SHA256SUMS) 与 `verify.py` 校验通过。
