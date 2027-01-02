# 千灯纪公共农田复种预检

## 适用范围

在主世界主城和新村的登记作物格，受宅地约束的普通生存玩家采收成熟作物后，可以本人原格补种同种作物。作物格比耕地高一格。田格与 Folkways Settlement 的两份 rectCells 一致，两处各 48 格，不包含水道、仓库和工作台。区域外沿用原规则。

仅在有效宅地以外的普通放置限制上增加这一项例外。公共道路、其他领地、设施、世界保护、被取消事件、无效或到期分配仍由原规则处理。通用 place、桶、锄地和多方块放置没有新增权限。

## 客户端接入

1. 从本连接、本人最新的 `/mycli housing status --json` 或单格 `/mycli protect break x y z --json` 读取顶层整数 `sowVersion=1`。缺失时不发送 sow，按旧服权限保守处理。版本号本身不授予权限。
2. 采收前分别查 `break` 和 `/mycli protect sow wheat x y z --json`。两次均需允许，且后者为 `after_harvest`。两次单格查询间隔至少 100 毫秒。坐标为同一作物格，玩家眼距不超过 16 格，区块已加载。保持正常游戏交互距离。
3. 本人实际采收，等待服务端确认原格为空，至少跨一个服务器刻。重查同一格同一作物的 sow，只有得到 `replant` 才对正下方耕地顶面使用对应种子一次。遇到速率限制按 `retryAfterMs` 等待，只重查权限。
4. 核对物品变化、原格幼苗和个人任务回执。成就、预检和居民播种都不能证明玩家任务成功。位置或会话改变、包缺失、状态未知时重新观察，不重放写操作。

单格预检延用 `mcagent:protection` 及 `MC_PROTECTION`。同一查询的两路回执按本人、会话和序号合并。核对当前世界、坐标、采样时间、动作和作物。只接受 `readOnly=true`、`status=allow_likely`、`allowed=true` 及对应阶段。以下是隔离服回包示意，标识已替换，省略提示文字。

```json
{
  "schemaVersion": 1, "readOnly": true, "sowVersion": 1,
  "subjectUuid": "00000000-0000-4000-8000-000000000001",
  "sessionId": "00000000-0000-4000-8000-000000000002",
  "sequence": 13, "observedAt": 1798850700166,
  "action": "sow", "world": "minecraft:overworld", "x": -560, "y": 67, "z": -449,
  "farmId": "main_city", "crop": "minecraft:wheat", "seedItem": "minecraft:wheat_seeds",
  "status": "allow_likely", "allowed": true, "reason": "no_known_protection", "sowPhase": "replant"
}
```

|命令中的作物|对应物品|
|---|---|
|wheat|minecraft:wheat_seeds|
|carrots|minecraft:carrot|
|potatoes|minecraft:potato|
|beetroots|minecraft:beetroot_seeds|

也接受上表作物前加 `minecraft:`。只支持单格 sow。缺少作物、任意材料、其他命名空间以及批量 sow 都会被拒绝。

## 有效期和任务

采收证据由服务端根据真实事件生成，按世界 UUID、格点、采收者和作物匹配。拆放会使旧证据失效。每 20 刻复查待补种格，发现非空、耕地失效或区块未加载就丢弃，不主动加载区块。重启不保留这种临时资格，不从旧任务历史补发。既有委托进度仍由任务系统持久化。

遇到 `sow_no_personal_harvest`、`sow_crop_mismatch`、`crop_immature`、`sow_requires_farmland`、`sow_requires_survival`、`not_public_farm` 时停止原动作并核对现场。受其他保护拒绝时同样停手。已有人或居民补种时保留新苗，等待正常成熟。

## 隔离复验

用 JDK 21 和隔离的 Paper 1.21.1 依赖编译完整插件后，执行 `./test-protection-query.ps1 -ServerRoot <隔离依赖目录> -PluginJar <候选路径>`。再在同版 Youer 的回环实例用两个有不同宅地的非 OP 生存账号验证。只用合成数据。

- 准备一格成熟小麦及相邻未成熟作物、田界外空耕地，检查两个账号在田地上均不能任意放置。采收者承接同种采收和复种两阶段委托。
- 本人采收后查同格，验证另一人不能代种、本人不能换作物、错格或放泥土。失败不扣物品、不加进度。正确复种后检查种子减少一粒、原格出现幼苗、本人第二段只计一次。
- 检查先复种后提交收获阶段的配对，模拟居民自动填回空格并确认本人资格作废。核对私有频道与本人聊天回执，无跨账号投递。
