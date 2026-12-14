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
