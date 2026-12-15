# 千灯纪 · 冒险者公会

本目录只服务 QidengCity 的 Paper 26.3。不要将这里的 jar、安装许可、世界或表结构装到 Youer。运行时没有跨服读写和账号绑定。地图未安装时不生成建筑。

## 城区与旧内容的来源

* 原公会大厅在旧主城西北，门廊、告示处、柜台和家具按旧大厅单独提取。新西街位于云津里，落脚点为 `-40 75 -12`。南门开一条常通的无障碍通道，东侧是四口双箱的物资廊，西侧经阶梯直通试炼塔。原平台迁到 `-42 91 -71`，四座角楼、护栏、照明、台阶为新建。
* 原塔十五层和十五处副本的 43 间房按原建筑方块及楼层顺序迁移，保留场地编号、奖励资料、各房怪物和原有连廊。原独立副本也在新主世界，浮空岛维度不改。十五个地面集结点与旧房间按同一偏移换算，营地和古王朝另设南侧营地。六个旧候选刷怪点因装饰或断层挪到近旁的实地安全格。
* `port/catalog.py` 抽取旧服静态 dungeons、trial-waves、adventurer-grades、dynamic-board 表和仓库中的 DungeonRelics 公开规则。发布的 `expeditions.json` 可审计。物资门槛来自旧服八个 shared_stock 模板。地图和规则以 SHA-256 配对。
* `port/survey.py` 只解码区块方块状态。导出物仅含受限区域、方块名、属性、调色板索引和规则摘要，禁用命令方块、传送门、刷怪笼等。绝不转移箱内物、战利品表、告示正文、书籍、实体、玩家、权限、密码或旧日志。物资从空箱起步。遵照原建筑素材使用范围，地图留在服主私有存储，仓库与公共发布物不含地图归档。

## 独立复核

需要 JDK 25、Python 3.12、已准备的 Qideng 测试缓存；离线工具用 numpy、nbtlib 2.0.4、PyYAML。以下命令位于 `paper/qideng`。另一台机器可经服主私下交付的同摘要地图跳过提取。不要公开源世界或归档。

```powershell
python -B guild/port/atlas.py --snapshot $sourceBackup --out $privateAtlas
python -B guild/port/preflight.py $privateAtlas $targetBackupOverworld
$env:QIDENG_TEST_ATLAS=$privateAtlas
python -B guild/it/build_city.py --cache $cache --accept-eula --wardrobe
python -B guild/port/audit.py "$cache/$labName/lab/dimensions/minecraft/overworld"
```

`--accept-eula` 仅供已接受协议的服主在回环测试服使用。默认从零生成。需要重复实验时，`QIDENG_TEST_BASE` 仅允许同一缓存下已停机、同版本的 `qd-*` 测试目录，复制其 region 和 poi，不复制身份、数据库或实体。不得指向生产目录。端口与身份由脚本生成。

## 首次安装及回退

在空服维护期停新服，做同一时点的完整可核验备份，先在该备份的主世界维度路径跑 preflight 并人工核对选址。发现已有箱子、床、招牌等即停止。工具不能替代服主对已有普通方块建筑的核对。

* 主世界必须是 Frontier 已启用的目标世界。指定服务端目录下 `plugins/QidengGuild/districts.qba` 为审核过的私有归档。仅首次在同目录写入 `install.once`，唯一一行为主世界真实 UUID、空格、地图小写 SHA-256。测试专用 lab 标识须同时满足 JVM 实验开关及仅回环绑定。
* 服务器注册 Frontier 三维区域后才按需取区块，在主线程分批设置方块。等待期间拒绝玩家登录。分块持久标记防止同版重复施工，完成后写入 `districts.installed`、撤销许可。控制台 `qdguild` 应显示 ready=true installing=false。重启要保留地图、标记和数据目录。换图、换世界或许可错误不自动施工。
* 若失败，停止本次新服，保留诊断资料，从同一份维护前备份完整恢复新服世界、服务端插件和数据目录，再恢复原启动配置。不可仅删除标记、仅退 jar 或在已有玩家变动的世界强行重铺。旧服无需任何操作。
