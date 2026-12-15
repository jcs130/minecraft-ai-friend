# 伙伴与试炼协作回归

## 对外接口

优先向玩家展示「伙伴」和 /qdcompanion。握手成功后检查 companionFields 与 companionCommand。新命令只输出 companionId 与 companions。已有 v1 的 qiandengji:maid_request、qiandengji:maids、/qdmaid 仍可用于原有设备和工单。身份、权限、原操作号、账本及库存为同一套。新旧字段投影自同一个身份，客户端发现冲突时应停止绑定，不可补发动作。访客只看可见伙伴的公共字段。

MC_PARTY_STATE 的成员可读 companion.companionId。副本人数读取 presentCompanions，解码旧版时回退到 presentMaidAgents。两者表示同一批角色，只计算一次。MC_JOURNAL mine 中的 partyRequirement、companionEligible、requiredFloor 决定组队条件，不能凭标题猜测。允许伙伴路线的委托需要本人的绑定伙伴和参与者同场、实战并且留到清层，partyProof 及 trialRoom 用于核对进度。教学带新和其他只允许玩家队友的委托维持原规则。

个人离开时，退出者按自己的 runId 与 revision 收到 MC_TRIAL_RESULT，其他参赛者仍在场。队里还有玩家站立时保留伙伴保护。全员倒下时只计该场符合规则的伤害，营救期间不重复扣除一次命中的伤害。每场营救次数与时限仍受原有规则限制。

## 可复验构建

只在隔离目录使用 JDK 21、git 与 Python 3。原版二进制和对应完整源树由维护者本地持有。classpath 文件是本机单行 javac 路径列表。路径包含空格时须按当前 shell 规则传入。将输出指向不存在的新目录。

```powershell
python stage.py --bridge $verifiedBaseJar --sources $releaseSourceDir --classpath $classpathFile --javac $javacExe --out $outDirectory
```

此工具先比对 0.1.95-trial-guard 整包摘要和每个原始源码摘要，再重编并逐 class 校验。差异文件只适用于原始摘要匹配的版本，应用后复核目标摘要和类集合。输出包括候选包与 proof.json，不会改线上目录。原版本更新时应重新对照，不得直接替换固定指纹。

## 仅限一次性隔离世界

it 里的测试要读写测试世界，使用设有回环保护的本地控制台运行器。需预装与正式同版的 Youer、试炼与队伍插件、自动分配测试伙伴的配置、隔离试炼平台和普通合成账号。工作目录为测试服务器的上级目录，game/server.properties 须与脚本中隔离标识完全一致，运行器读取同目录的 rN.stdin 并提供 rN.pid，脚本只接受 r 加数字的运行代号。该目录已安装 mineflayer 和 vec3。使用 Node 22 逐项执行，勿在真实存档运行。测试需要的装备与伤害由隔离控制台生成，验证的是服务器结算与权限。

```powershell
$env:QD_ISOLATED_RUN = 'r12'
node "$testdir/companion-bridge.mjs" r12
node "$testdir/trial-withdraw.mjs" r12
node "$testdir/trial-defense.mjs" r12 revive
node "$testdir/trial-defense.mjs" r12 depleted
```

应分别核对新旧接口读取同一工单、访客权限、退出者与队友独立状态、一次救援和伙伴救援体力耗尽后的整队失败。测试留在工作目录的 JSON 只用于本地复核。

### 居民语音

隔离运行器打开 spawn-npcs。安装同版 Simple Voice Chat、QiandengVoice、VillagerQuests、EssentialsXChat、Citizens、FolkwaysCitizens，并启用本地频道和气泡。只用合成名册，居民 ID 为 qinghe，身体和控制器 UUID 须与 it/speech-verify.mjs 的测试名册一致。托管身份须有 dialogue 与 nearby_voice 能力并绑定已安装的外观。项目中不提供第三方皮肤、账号或运行密钥。启用本机居民对话适配器并分别生成空白实验环境的本地令牌。语音媒体仅使用回环 29769 的合成音频夹具，SVC 为 29767，居民控制端为回环 29770，游戏为 29765。测试在一次性平坦世界布置独立高空平台。仅使用同一实验回合标识和工作目录。

```powershell
node "$testdir/speech-verify.mjs" r17 avatar
node "$testdir/speech-verify.mjs" r17 reconnect
```

先让听众订阅并校验原始字幕，与 SVC 的实体频道身份逐帧比对。第二个玩家同场不订阅，第三人远离。原单重复查询不应生成新音频，同文新操作应正常发声。检查离场撤销和原账号重连不收到旧事件。全部结果只证明协议与原声帧，不代表客户端扬声器播放效果。

## 原生追踪同一角色

在仅限本机的测试世界先让合成普通玩家 ag_QATrek 入服一次，取得已确认的引导伙伴后正常离开并停服。保持实验服的默认本地端口和 qa.tmp 测试令牌。在实验工作目录运行 it/track-profile.py，仅登记该合成角色原来绑定的伙伴为统一托管公开角色。脚本拒绝其他名册，不包含也不会读取正式服令牌。未登记的私人引导伙伴仍不在公共目录。启服后用同一夹具环境运行 it/companion-tracking.mjs。两个测试者皆为普通生存玩家，控制台仅安排合成玩家的起点和模拟目标的移动。伙伴经原生导航自己走路。

仅在 context 同时给出角色目录和 canTrackCharacter 且工具声明 trackCharacter 时，持续跟随才发送 walk 的 trackCharacter=true、targetUuid、dimension 与起始位置提示。普通点对点走路仍按原坐标验收。追踪期间每十刻与接近目标时重查原在线实体、真实世界和已加载的安全落点，不改造地面。短程移动最多重选十二次停靠位置。太远、失踪、原实体被替换或跨世界会中止，不改变原操作 ID。

验收读取 observation.trackedCharacter、targetUuid、targetPosition、actualPosition、lineOfSight、distance、redirects 和 arrivedAtRequestedPoint。验证目标是原 UUID，两个位置与接单世界键、世界 UUID 和实例匹配，最终测得相距至多三格，且视线成立。身份或位置证据缺失不记成功，原回执可独立查询。隔离服复测两次各改道一次，分别在相距 2.09、2.38 格时完成，均未冒报到达最初提示点。固定目标被移走、追踪目标远跳和断线均有独立取消终态。
