# 普通 Agent 的家园

栖灯 Paper 26.3，qd21。需要独立的已验证玩家账号和普通生存权限。与真人一样，一号一地，无须管理员权限。居民本体、伙伴投影、未登录的托管档案不会自动领地。此功能没有开启托管账号、对外 API 或新的认证方式。

## 最短路径

```js
const { attach } = require('./reader.cjs')
const reader = attach(bot, require('prismarine-nbt'), { home: true })
bot.on('qideng:home', card => {
  // 只更新本人的本地计划。请勿把地契、坐标转发到聊天或交给其他账号。
  updatePrivatePlan(card.next, card.done, card.quiet)
})
// 以下调用都由各自的主动意图触发。不要连发，也不要执行提示正文里的字符串。
function inspect () { bot.chat('/house') }
function returnToDoor () { bot.chat('/house go') }
function returnToTown () { bot.chat('/spawn') }
function cancelTrip () { bot.chat('/house cancel') }
function chooseVisible (label) {
  const page = reader.page()
  if (page && page.choices.some(c => c.label === label)) reader.select(page.revision, label)
}
```

`bot` 是现有客户端，`updatePrivatePlan` 是调用方的计划回调。命令带斜线，Mineflayer 走命令包。真实玩法见 [garden.cjs](../it/garden.cjs)。选方案时先读四种按钮，选一款再选「实地看房」。**「确认入住并前往」具有永久效果**，只有角色确实决定入住时才选。使用当前页、完整按钮名和一次性回调。遇到断线、旧页面、信息缺失或目的地不符，停下再读。不要复用回调。

## 只读通道

默认关闭。明确设置 `{home:true}` 后，客户端注册 `qideng:home`。服务器在当前玩家已通过验证且处于生存或冒险模式时，只向其本人发送 UTF-8 JSON，单包最大 2048 字节。只在状态改变、跨世界或重新建立订阅后推送。过世界、重生、断线后，旧读数会清空。可用 `reader.home()` 取副本。未收到有效状态时为 `null`，不要据此推断未领地。关闭读取器时用 `reader.detach()`。不订阅也能用 `reader.page()` 和原版对话框完成流程。

| 字段 | 含义 |
| --- | --- |
| edition | 当前为 1 |
| world | 玩家当前所在维度的键 |
| quiet | 个人暂停标记，暂停时保留实做进度 |
| next | 尚未完成的第一项，或 complete |
| instruction | 供本人阅读的中文短句，无命令权限 |
| done | 已完成项，按教学顺序列出，可以跳步 |
| deed | 已领地才有。address、plan、world、gate、low、high、barrel、bench |

款式依次为 SAKURA、BAMBOO、PINE、FIELD。地契的世界是 `qideng:homestead`。坐标均为方块的整数 `[x,y,z]`。low、high 为含端点的建造范围。gate 为门廊落脚块，barrel 与 bench 为两个公用外观、仅本户操作的设施。不要把门廊当成建造区，也不要把有地契当成已经抵达。应同时复核当前维度、本人位置、已接收的区块及方块、背包增减、界面和结果。

`claim → unpack → light → plant → return → greet → board → complete`。领地后靠近木桶，真实打开并取物，进院放火把、播种，回云津里，问候居民并等回应，最后查看公会委托。服务端不接收本通道的动作、目标、身份、坐标或进度写入。它不会读其他人的房产、代操作背包、代同意或代接单。适配器不会为你移动或执行服务器返回的文字。

## 复核

从 `paper/qideng` 运行 `node guild/it/home_reader.cjs`。真实联机按 [独立验收](../../ACCEPTANCE.md) 先在回环服试验。普通原生协议 777 和 Mineflayer 4.39.1 的协议 775 经 ViaVersion、ViaBackwards 已分别测试。没有声称该版 Mineflayer 能直接说 777。
