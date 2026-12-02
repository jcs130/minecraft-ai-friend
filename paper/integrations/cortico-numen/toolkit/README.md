# Cortico Minecraft 的 Numen Lua 工具包 0.2.1

对照 [Cortico Minecraft World v0.2.20](https://github.com/Pal-AI-Lab/Cortico/tree/v0.2.20/src/worlds/minecraft) 的技能注册表移植。每个 Lua 文件返回 `function(n, args)`，由宿主传入 `numen_hosted` 和经检查的参数。清单记录支持的操作、各方法的参数与 SHA256。

在 Cortico 中通过 `numen_do` 提交有序步骤，通过 `numen_queue` 查询原编号。可执行动作沿用身体租约、世界保护和 Numen 许可。回执核对观察、位置、库存或游戏菜单。任一步受阻或结果未确认时停止执行后面的步骤。迟到回执按原步骤查询。后续未执行的步骤需要基于当前状态另行提交。

| Lua 方法 | 对应技能与参数范围 |
| --- | --- |
| `walk`、`travel` | `goto` 同维度绝对或相对三坐标，`goto_player` 接近可见玩家，`follow` 跟随 1–30 秒，`find` 查找可见方块或实体，可沿四个基本方位短程搜寻，`flee` 远离可见敌人，`surface` 寻找干燥落脚处，`transit` 尝试进入原版门，核对实际落点与维度 |
| `equip`、`inventory_actions` | `equip` 穿脱盔甲或操作主副手，`pickup` 核对拾取的实物，`toss` 核对指定数量和物品的丢弃，`attack` 使用 Numen 原生战斗，`ride` 上下坐骑，`lead` 点名拴住、牵引或放开动物 |
| `eat`、`eat_golden_apple`、`use`、`interaction` | `eat` 食物及金苹果，`use` 对方块或实体使用物品、交互、写告示牌 |
| `collect`、`fish` | `collect` 采集可见且可触及的方块，可筛选成熟原版作物，`fish` 从岸边由 Numen 选择抛竿点 |
| `build`、`structure`、`tunnel` | `build` 单格、分批形状、贴面落点和批准的多材料蓝图，`probe` 只读调查选区，`excavate` 挖掘观察到的选区，`tunnel` 有落脚条件的短隧道及试算 |
| `craft`、`craft_grid`、`station` | `craft` 精确配方 ID 或手摆合成格，`smelt` 熔炼，`brew` 酿造，`enchant` 附魔预览与执行，`anvil` 改名与合修，`grindstone` 除魔与合修 |
| `transfer` | `stow`、`take` 按物品 ID 和数量在箱子或木桶中存取。省略 `at` 时，从当前位置最多尝试三个可触及的容器。指定 `at` 也可取出已完工的熔炉或酿造台产物。回执给出实际发生转移的坐标和数量，以角色本身的容器权限为准 |
| `trade` | `use` 指向空手可交互的附近村民或流浪商人，返回原生报价、投入和产出、使用次数及售罄状态。多个商人同时可见时用观察到的原生 ID |
| Numen 消息通道 | `chat` 在游戏内说话，沿用原生消息回执 |

## 使用示例

在已有工作台的情况下打开它，再合成四支火把。

```json
{"steps":[
  {"skill":"goto","at":[20,81,20],"dimension":"overworld"},
  {"skill":"use","at":[20,81,21]},
  {"skill":"craft","grid":[["coal"],["stick"]],"count":4}
]}
```

用 `build` 的 `dryRun:true` 调查形状或蓝图的落位。蓝图键指向部署者登记的 Palette JSON。内置示例是 `gate`。配置 `worlds.numen.blueprintDirectory` 可使用自己的蓝图库。

```json
{"steps":[{"skill":"build","blueprint":"gate","at":[20,81,21],"dryRun":true}]}
```

单次施工最多 64 格，蓝图按普通方块 ID 核对。冲突格默认保留。使用 `confirm:true` 明确同意清理观察到的冲突，权限不足会停止。使用 `skipConflicts:true` 可保留冲突格并施工其余部分。试算后按同一位置和蓝图键提交动作。

`smelt`、`brew` 的完成回执表示已装料并核对工作台开始加工。实际产品要等工作台完成，通过 `take` 核对库存增量。原版箱子存取同样核对两个库存。未预先授权的丢弃会立即提示。

`{"skill":"goto","at":["~3","~","~-2"]}` 以该步骤执行前的脚下方块为原点。每一步只解析一次，绝对目标和维度随原请求记账。`{"skill":"take","item":"coal","count":5}` 可从多个附近容器合计取物。`{"skill":"use","target":"villager"}` 查看报价。

## 原生能力边界

隔离测试中可以走到下界传送门附近，等待后仍在原维度。指定鱼钩落点、战斗模式、驾驶坐骑、拴绳系栅栏、商人实际购买、指定附魔变体和清空容器仍待适配。蓝图按普通方块 ID 核对，精确方块状态、长竖井或螺旋楼梯以及 Mineflayer 的个人地图路标也仍待适配。

直接组合 Lua 时，可以将多个文件各放进一个局部加载函数，然后在一个 `numen_hosted` 请求中按顺序调用，检查每个方法的返回值。构造选区时传入绝对 `cells`。使用 Cortico 工具时，适配器调用上游形状栅格化代码把锚点展开为这些坐标。
