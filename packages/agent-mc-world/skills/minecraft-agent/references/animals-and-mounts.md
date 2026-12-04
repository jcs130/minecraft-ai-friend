# 驯服宠物、畜牧繁殖、牵引与陆地/轨道载具

这份指南说明如何正确使用底层 `use`、`ride`、`lead` 与内置 `mc_script` 例程来完成宠物互动、牧场繁殖和陆地/铁轨出行。实际实体 ID 与物品请以当前连接观测与背包为准。

## 1. 驯服宠物（狼 / 猫 / 鹦鹉）与坐立控制

- 道具对应：
  - 狼（`wolf`）：骨头 `bone`
  - 猫（`cat`）：生鳕鱼 `cod` 或生鲑鱼 `salmon`
  - 鹦鹉（`parrot`）：任意种子（如 `wheat_seeds`、`melon_seeds`、`pumpkin_seeds`、`beetroot_seeds`、`torchflower_seeds`）
- **带 `times` 连点驯服**（推荐）：
  ```json
  {"skill":"use","target":"wolf","entityId":42,"item":"bone","times":8}
  ```
  底层会在 `tamedByMe` 确认归属本人后**立刻自动停手**，不会浪费多余骨头，也不会误点把宠物点坐下。
- **明确切换坐下 / 起立跟随**（不传 `item`）：
  ```json
  {"skill":"use","target":"wolf","entityId":42,"sit":true}
  {"skill":"use","target":"wolf","entityId":42,"sit":false}
  ```
- **狼铠与其它动物互动**：
  - 给狼穿/剪狼铠：`use item:"wolf_armor" target:"wolf"` / `use item:"shears" target:"wolf"`
  - 水桶捞鱼或美西螈/蝌蚪：`use item:"water_bucket" target:"axolotl"`
  - 碗对哞菇盛汤：`use item:"bowl" target:"mooshroom"`
  - 箱子给驴/骡/羊驼装箱：`use item:"chest" target:"donkey"`

也可直接读取或运行内置例程 `mc_script {"routine":{"op":"read","id":"tame_pet"}}`。

## 2. 喂养繁殖与畜牧（必须喂两只不同实体）

- **繁殖常见坑**：如果连续两次只写 `target:"cow"` 而不带 `entityId`，两次都会点击最近的那同一只牛，无法繁殖。
- **正确做法**：先观察或通过附近实体读到两只成年同物种的不同 `entityId`，依次喂食（或直接调用例程 `breed_pair`）：
  - 牛/羊/哞菇/山羊：`wheat`
  - 猪：`carrot` / `potato` / `beetroot`
  - 鸡：种子类；兔：`carrot` / `golden_carrot` / `dandelion`
  - 马/驴：`golden_carrot` / `golden_apple`（须先驯服）
  - 羊驼：`hay_block`（草垛繁殖）；骆驼：`cactus`；蜜蜂：任意花朵
- 一键例程：`mc_script {"routine":{"op":"read","id":"breed_pair"}}`。

## 3. 拴绳牵引（`lead`）

- 支持带 `entityId` 精准拴指定动物，分段每 8 格等跟上再走（不会拉断），可选 `tie:[x,y,z]` 系到栅栏上：
  ```json
  {"skill":"lead","target":"cow","entityId":42,"to":[-146,71,103],"tie":[-145,67,103]}
  ```
- 羊驼不支持骑手直接控制移动方向；想带羊驼队搬东西时先驯服，再用 `lead` 牵走。

## 4. 马 / 驴 / 骡 / 骆驼 / 猪 / 炽足兽 / 矿车 / 箱船

1. **驯马/驴/骡/羊驼**：用 `{"skill":"ride","target":"horse","entityId":88,"tame":true}`，会自动反复空手上马直到驯服（也可先喂苹果/金胡萝卜提高成功率）。
2. **给坐骑装鞍 / 马铠 / 地毯**：骑上后直接 `{"skill":"ride","equip":"saddle"}`（或 `iron_horse_armor`、`white_carpet`），底层会打开坐骑背包自动放入对应槽位并关闭窗口。
   - 标准一键流程：读取 `mc_script {"routine":{"op":"read","id":"tame_and_saddle_mount"}}`。
3. **驾驶与跳跃**：
   - 马/驴/骡（已驯+有鞍）、骆驼（有鞍）、猪（有鞍+手持 `carrot_on_a_stick`）、炽足兽（有鞍+手持 `warped_fungus_on_a_stick`）：直接 `{"skill":"ride","to":[x,y,z]}`。
   - 马/驴/骡/骆驼蓄力跳：`{"skill":"ride","jump":80}`（`1–100`）。
   - 羊驼：支持 `tame:true`、`equip:"white_carpet"` 与乘骑，移动带队请用 `lead`。
4. **箱船存取**：右键箱船 `{"skill":"use","target":"oak_chest_boat","entityId":...}` 可直接查看内容，也可用 `take`/`stow` 存取物品。
5. **矿车与铁轨**：
   - 放矿车：对已观察的铁轨坐标 `{"skill":"use","item":"minecart","at":[x,y,z]}`（返回新矿车 `entityId`）。
   - 乘矿车沿铁轨前推或走充能铁轨：`{"skill":"ride","target":"minecart","entityId":...,"to":[x,y,z]}`。
