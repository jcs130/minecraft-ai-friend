# 野外巡逻的验证方法

## 候选构建

以 Java 21 编译包含 EncounterProtection 的 AgentFriend。以下命令在仓库根目录运行，变量分别指向同版依赖、本地 Java 和新建的候选目录。OlEncounters 配置生成脚本需要 PyYAML，只会新建文件。保留原有 OlEncounters、MythicMobs、FAWE 和 setups 配置。此版本在 MeteorPreStartEvent 拒绝所有原生陨石事件，自动巡逻仅复用选点、活动定义和 MythicMobs 刷怪，不粘贴或恢复地形。

~~~powershell
python paper/ops/build-world-variety-plugin.py --libraries $libraries --plugins $plugins --java-home $jdk --output "$out/WorldVariety.jar" --classes "$out/classes"
python paper/plugins/WorldVariety/prepare-ol-config.py "$plugins/OlEncounters/config.yml" "$out/OlEncounters-candidate.yml"
python paper/plugins/WorldVariety/tests/run.py --jdk $jdk --agentfriend "$out/AgentFriend.jar" --worldvariety "$out/WorldVariety.jar" --javac-args "$out/classes/javac.args"
~~~

编译脚本会收集整个插件目录下的 Java 文件。测试脚本把 .java.in 模板复制到临时目录编译，以免测试类进入发行包。

可选参数 --replay 文件每行用单空格分隔，保留区写为 reserved a minX minZ maxX maxZ，核对授权区实体类型、边界、优先级、无继承及规则后写为 grant 区域名 minX minZ maxX maxZ，其他区域写为 other 匿名代号 minX minZ maxX maxZ。历史取消点写为 point a x z 0，最后一项为 1 时断言保留拒绝。禁止在测试中记录玩家 UUID 或聊天。回放只复核区域判定，地形、已加载区块、CoreProtect 和实际玩法保护仍由服务器逐点检查。

## 隔离服联测

使用仅本机可访问的全新测试世界。在没有真实玩家资料和旧事件的环境中一次启用一个已核准的 profile，分两次运行。测试员使用生存模式，在安全野外附近等待自动事件。如果使用小范围、超平坦世界或增强测试员抗性，只据此判断功能。

1. 执行 /mycli world events status --json，核对无活动仍可选择黑旗林营或亡灵墓穴。
2. 出现野外公告后复查地点。分别在 96 格内报名、退出、重新参加，靠近至 64 格开战。真人用公告和聊天按钮，Agent 用 /mycli world events join 或 leave。
3. qd_pillager_patrol 两波依次为三名掠夺者、一名卫道士。qd_undead_patrol 两波依次为三只僵尸、两只骷髅。两次都须实际战斗，核对清场后每个合格参战者只收到面包 4、铁锭 2、绿宝石 1。非参战玩家不得领到。核对可选线索和未完成副本标记，随后确认状态为空且不能再次报名。
4. 使用 tests/verify_patrol.py 文件一 文件二 校验两份脱敏 JSON 记录。每份记录包含活动 id、profile、hits、按实体编号去重的 seen、按面包/铁锭/绿宝石排列的 before 与 after，以及按接收顺序保存的 evidence 系统行数组。使用 --json 或测试 Agent 原生回执。
5. 对照日志确认选点时只搜索生成过的区块，停止、退出或失败不恢复旧地图，不改在场角色的伤害与物品。发布邀约才进入 50 分钟间隔，选点失败按 1、2、4 分钟后降至每 15 分钟探测。上一搜索未完成时不得并发启动。未确认场地安全时不得开战。

## 首选点排除与兜底

在已停机的冷备副本上执行以下两条命令，需要 Python 3.10+、nbtlib、NumPy、PyYAML。输出到新路径，保留旧文件。

~~~powershell
python -B paper/plugins/WorldVariety/tests/test_patrol_catalogue.py
python -B paper/plugins/WorldVariety/prepare-patrol-sites.py $snapshot "$out/patrol-sites.yml" --count 96
~~~

- 只读取已有完整区块、保护目录和匿名化的放置统计。地形提示文件只含版本、世界、出生点和 XYZ。它用于排序，不能代替线上审批。现场的插件版本、出生点或世界变化时暂停使用旧提示。
- 将候选复制到隔离服插件数据目录 WorldVariety/patrol-sites.yml。保留原 state.yml 的巡逻冷却。缺少提示文件时仍走原生随机搜索。启用提示时，仅在已核验的 OlEncounters 1.7.0-qd-youer1 串行、不生成新区块的配置下运行。一次最多检查五个候选，共享原生区块总预算和截止时间。中心区块在历史查询期间卸载时，用同一预算和原生接口只复核这一个已生成区块。无需牵引玩家、常驻区块或加载邻接新区块。
- CoreProtect 只排除在中心地面下超过 24 格的六种已核实环境来源。玩家、未知来源、同名相似来源、近地记录或超限一律不放行。仍要经过历史、真实地表、世界边界、全局保护、领地、原生结构、活动区、在场玩家和选点冷却的检查。未加载或无法确认时跳过。
- 路线来自本服公开罗盘白名单。navigation 只给出直线方向、距离与可选公共点，不保证沿途可以通行，传送仍由原旅行术判断。离报名区较远时不推荐重复报名，进范围后提供绑定本场 ID 的按钮。保留旧的无参数报名和退出。检查上一场按钮、重复报名、离场与实际参战资格。
- 线上部署前先用隔离地形和合成历史做回归。tests/patrol-route.mjs 只接受独立回环 29715 测试夹具。该夹具提供同版本 server.properties、测试用控制台管道、已知出生区及保留的地形列，预设第一个候选有 QA 放置记录。为测试时效使用抗性和定位，不能据此推断普通玩家难度或跑图时间。每次使用新场次名，用 verify_patrol.py 读取生成的 outcome.json。
