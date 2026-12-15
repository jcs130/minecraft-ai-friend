# 千灯纪遗迹改造与实测

这套工具读取 1.21.1 冷备，在独立空目录生成待审地图和配置。它没有安装、重启或线上写入入口。输出的区域文件仍含原世界资料，只可在服务器内保管。不要把这些文件、存档、日志、测试凭据或导出的目录提交到源码库。

## 地形与路线

| 遗迹 | 现场可以辨认或选择的路线 |
| --- | --- |
| 深岩失落矿城 | 地面井架下接竖井，沿动力矿轨或检修廊深入，双层铜阶与避震区连到制动闸 |
| 失落王朝陵墓 | 沿湖灯舟道进入水闸，护送和验印在不同厅室分开，东西两岸各有返程水梯 |
| 亡灵墓穴 | 沿送葬长阶追随灯盏与灰环，可绕南北壁龛接近倒钟 |
| 蔓生墓穴 | 菌道旁分出通风支路，终点绕环岛走位 |
| 地下堡垒 | 可正面过闸，也可从排风沟接近 |
| 黑旗林营 | 保留既有营寨，从猎棚和林北步道穿行 |
| 艾恩葛朗特第一层 | 引敌路与侧楼马道连到吊闸和军旗吊桥 |
| 黑帆海盗湾 | 双缆、舷梯和贴近水面的入舱路线贯通甲板 |
| 熔火铸造厂 | 铸造带通往冷却坡和双阀桥 |
| 霜落古堡 | 残门、折光阶、双镜楼廊与冰脊形成高低差 |
| 翠藤古神祭坛 | 沿青玉长阶穿过树冠天井，从祭台两翼接近 |
| 云上守望塔 | 露天风道和挡风肋廊提供两条路线，三色风标引向观测台 |
| 潮汐沉没圣所 | 低位祭廊与高位检修桥绕水闸重聚 |
| 虚空回响城 | 回声廊、南钟桥与裂隙两翼连接卫所楼梯 |
| 永夜诅咒庄园 | 沿酒窖折梯上楼，穿过长桌两侧，回到舞厅 |

名称描述地图几何和现有交互点。可行走的支路不会自动变成任务计分点。计分、波次、入口选项及领奖以同一场次的服务端回执为准。

## 生成前核对

使用已正常停止且所有维度保存完毕的副本。主世界和艾恩葛朗特目录名分别是 `world` 与 `aincrad`。同一时点的 CoreProtect、WorldGuard、原生实体、POI、方块实体、计划刻与副本配置都需要保留。工具校验原版目录摘要及世界编号，遇到新配置会中止。禁止把活动实例或不同时点的几个文件夹拼成输入。

使用 Python 3.12、nbtlib 2.0.4、NumPy 2.5、PyYAML 和 Node.js 22。离线方块目录依赖本地的 minecraft-data 和 prismarine-block。下面的路径变量均指向本机私有测试目录。输出目标必须尚不存在。

```powershell
node blocks.cjs $catalog
python -B tests/test_terrain.py
python -B prepare.py --snapshot $snapshot --catalog $catalog --out $preview --check-only
python -B prepare.py --snapshot $snapshot --catalog $catalog --out $candidate
python -B tests/fixture.py --snapshot $snapshot --stage $candidate --out $fixture
```

先检查 `review.json` 的每处保护范围、保留格、走道、台阶、入口和出口。逐区块核对输入与输出摘要，以及新增的方块和告示牌。生成器只修改已完整生成的区块，保留未变记录、原标签和受保护的历史方块。检查材料支撑、液体封闭、走道连通性和区域交叠。任一步失败均不得使用该批次的部分结果。

本轮首份冷备重复生成了相同的 13 个区域文件、一份地图配置和一份审核清单。服内建筑和保护记录随时间变化。实际切换前必须从当次最新完整冷备重新生成、复查差异，不能复制前次候选覆盖后来的建设。替换地图前要结清场次和临时编辑日志。若需要回退，在保持停服且没有新游戏写入时按该次冷备恢复同批区域、插件和配置。

## 回环实测

先按 [隔离环境说明](../companion-1215/README.md) 准备一次性 Youer、普通合成号、Mineflayer、vec3 和 mineflayer-pathfinder。使用 `tests/fixture.py` 的脱敏地形，另准备独立的试炼塔测试区域。运行器通过本机的 `rN.stdin` 收控制命令，游戏只监听 127.0.0.1 的 29765 端口，禁用 RCON、Query 和外部服务。以下脚本会移动测试角色、清理测试怪物并写入测试存档。

```powershell
$env:QD_ISOLATED_RUN = 'r45'
node "$tests/room-protection.mjs" r45 QAElm walls
node "$tests/room-protection.mjs" r45 QASlate core
node "$tests/room-protection.mjs" r45 QAFlint tower
node "$tests/repeat-dig.mjs" r45 QAOrchid
node "$tests/trial-interactions.mjs" r45 QASnow
node "$tests/tour.mjs" r45 QARoad adventure deep_mineworks sunken_dynasty:escort
```

`crypt-walls.mjs` 专用于事发时的原版墓穴地形副本，不能套用改造后的墙面位置。每次使用新账号和单独的测试记录目录。将 `r45` 替换成当前隔离运行器编号。试炼塔测试和固定墓穴测试需分别有对应脱敏夹具。夹具中没有真实玩家、完整村庄保护资料、真实财产或线上凭据。测试范围和已知缺口见 [副本保护验收记录](../../docs/DUNGEON_PROTECTION_20261216.md)。
