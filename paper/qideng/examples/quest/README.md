# 第七盏灯不亮

栖灯云城原创短篇｜BetonQuest 3.3.0 隔离测试样包｜目标环境为 Paper 26.3 #277、JDK 25

桥头悬赏修好一盏灯，雾里却有人反复敲六声。你会先去茶摊问夜宵，还是去渡口查断线的铃铛？

## 在独立测试世界验证

1. 准备 [BetonQuest 3.3.0](https://modrinth.com/plugin/betonquest/version/GevYWxIb) 测试环境。本目录仅含原创配置与本说明，未打包插件、地图或第三方资产。
2. 将 `QuestPackages/qidenglamp` 文件夹放在测试服的 `plugins/BetonQuest/QuestPackages/` 下。最终应有 `plugins/BetonQuest/QuestPackages/qidenglamp/package.yml` 和同目录的 `lamp.yml`。避免多嵌套一层 QuestPackages。选用没有同名包或 `/qdlamp` 命令的全新环境。
3. 在测试环境由管理员执行 `/bq reload`，核对控制台没有包、物品、对话、菜单或命令错误。玩家输入 `/qdlamp`，左键点击中间的书，以数字选项或可点击文字作答。如需定位菜单问题，管理员可以用 `/bq action 玩家名 qidenglamp>startlamp` 单独测试对话。不要给普通玩家管理权限。
4. 茶摊线准备一份普通面包，码头线准备一根普通线。想看全部选项可再带一张普通纸。物品只查验，不扣除。缺材料时选“合上夜航簿”，收集后重开。终章按个人标签保存，再次进入可重读。
5. 六种组合分别用新的测试档案验证。不要对现有角色执行清档操作。没有原版 NPC、真实走位或 Qwen4 也能测试文本逻辑。物理任务和居民记忆桥接属于下一阶段。

## 测试清单（含剧透）

- 空包进入后，两条路线都应能说明所需物品并退出。补齐物品后从已选路线继续。
- 点亮全部的尝试会得到提醒。核对航图或选择六灯后可进入公会议事。
- 每条起点路线都能选择立航牌或个人签名。两种选择均有确认页，允许反悔。
- 隐藏结局需要听过两位证人的证词并带一张纸。已经收集两种物品但只听了一人时，不应直接出现轮值选项。
- 终章各自独立。换玩家不串进度，退出不会凭空产生奖励。回看个人结局不会再次设置其他结局。

使用 YAML 严格键名检查和离线状态遍历验证了 21 个叙述节点、19 个玩家选项、8 种静态物品组合与 6 条起点到结局的组合。通过的是文本逻辑检查，尚未用 BetonQuest 实际加载。离线模拟不覆盖运行时事件顺序、界面、物品匹配、重载与断线保存。

参考 [任务包目录](https://betonquest.org/3.3/Tutorials/Syntax/Quest-Packages/)、[对话格式](https://betonquest.org/3.3/Documentation/Advanced/Conversations/)、[菜单示例](https://betonquest.org/3.3/Documentation/Advanced/Menus/Example/)、[动作](https://betonquest.org/3.3/Documentation/Reference/Actions-List/)、[条件](https://betonquest.org/3.3/Documentation/Reference/Conditions-List/)、[管理命令](https://betonquest.org/3.3/Documentation/Reference/Commands-and-Permissions/)。
