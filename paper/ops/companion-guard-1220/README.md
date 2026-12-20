# 伙伴护卫状态隔离

本补丁在 0.1.95-trial-guard-observer.1 上生成 0.1.96-per-body-guard。只更新伙伴桥接插件，保留 AgentVision、旁观包、主人鉴权、受保护实例、入场判定、救援许可和技能消耗。

## 修复范围

每个存活实体各自保留目标、救援、命中计数、接近动作、装备切换和待处理决策。索引按实体 UUID 建立，同时核实对象实例和主人 UUID。实体重载、改属、移交控制和卸载时旧状态失效。快速轮询检查所有可用的护卫，正常更新仍由原有主线程执行。命中回调只读取造成伤害者的状态。

原生状态描述新增 `rescuing` 和 `guardReason`，表示最近一次护卫评估。可区分主人离线、不同世界、距离超限、自身低血、人工任务、无合格目标和无可用攻击方式。不附带坐标或主人身份。护卫正在待命、守护指令已生效以及目标可见，都不能单独证明本场已经参战。

## 只读核对试炼

1. 由参赛者自己读取 `/mycli guild party status --json` 的队员和在线状态。位置与距离只代表采样时刻。
2. 到集合台再查 `/mycli arena status --json`。按 UUID 对照 `MC_TRIAL_STATE.assembly.members`。未取得预览时应显示“尚未核对”。只在队伍回执明确给出 `online=false` 时显示“离线”。在线但没有出现在同一时刻集合台预览中的队员显示“未签到或未列入”，不推断具体原因。被拒绝时展示 `reason` 和 `detail`。缺装可确认者另列，不能自动替人确认。
3. 开场后用 `MC_TRIAL_ASSEMBLY` 的 `phase=result`、`runStarted=true` 和 `members[].status=entered` 认定已入场。参赛席、随行身体、造成伤害、救援和个人奖励分别核验。伙伴本人没有入场时，仅能按有效主人的本场资格和原有伙伴规则协战。共享主人不会给另一位角色授予主人权限。
4. 只查状态，无需执行开场、传送或付费命令。身份和当前场次必须一致，无法核验时保持未知。

## 独立验证

在本目录使用 Python 3 和 JDK 21。指定与现网匹配的上版插件、既有依赖列表、JDK bin 和全新的隔离输出目录。构建脚本验证基线哈希和运行类差异，只生成候选文件。

```text
python -B stage.py --bridge <observer-jar> --classpath <deps.txt> --jdk <jdk-bin> --out <new-stage>
javac -proc:none --release 21 -classpath <candidate-jar> -d <classes> GuardRosterTest.java
java -ea -classpath "<classes>;<candidate-jar>" local.tlmcompat.hybrid.GuardRosterTest
python -B ../companion-visibility-1220/tests/test_observer.py --jdk <jdk-bin> --gson <gson-jar> --candidate <candidate-jar>
```

GuardRosterTest 用两个模拟身体及候选插件里的实际 Guard 类进行 1000 轮交替访问。18 项断言覆盖不同目标、命中、轮询、同时救援、同 UUID 重载、移交和卸载。旁观事件回归另有 34 项，包含主动模拟的发送异常。两次构建输出相同，变更两个原有类和版本描述，新增两个类，其他 181 项逐字节保留。

候选 SHA-256 为 `0bc5c236e02f095c012eef5e2575b58b5fcc9ac95fa36e324e3c62ad516cbb72`。构建和隔离测试不能证明真实战斗已发生。正式安装后须核对版本、同服两位伙伴各自的状态与实际命中或救援记录，再由观战客户端核实事件。
