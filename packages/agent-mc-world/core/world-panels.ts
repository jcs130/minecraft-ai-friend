import type { WorldPanelDecl, StoragePart } from './support/host-contract.ts';

/**
 * 控制台面板的声明:**局部 id + 真标题**,渲染在 `src/worlds/minecraft/console/` 的
 * 自有浏览器插件里(键就是这里的 id),中央前端不认识这几个名字。
 *
 * 代理与真 World 共用这一份。控制台隔着子进程代理看到的表面必须与直连时一模一样
 * ——面板 id 两边一旦不同,浏览器插件那几个键就只在其中一条路上对得上。
 */
export const MINECRAFT_PANEL_DECLS: readonly WorldPanelDecl[] = [
  { id: 'connection', title: '连接与账号', getMethods: ['state'] },
  { id: 'mount', title: '挂载', description: '游戏服务器 / 观察者客户端 / 玩家客户端的启停。' },
  { id: 'skin', title: '皮肤', description: '她和玩家各穿哪一张皮肤:选一张 PNG,由客户端读(离线服自己没有材质)。' },
  { id: 'world', title: '存档与玩法', description: '换存档、开新世界、调难度与游戏模式。' },
  { id: 'access', title: '权限与作弊', description: '谁有作弊权限(ops.json),以及命令方块、正版验证这类服务器项。' },
  { id: 'log', title: 'World 日志', description: '一场试玩的现场:下过的令、投递、每一步的结局。' },
];

/**
 * 代理与进程内 World 共用的静态存储元数据，不含 stat/clear。
 * 装配期即可列出全部存储项，不依赖 start() 后才启动的子进程。
 */
export const MINECRAFT_STORAGE_DECLS: ReadonlyArray<Omit<StoragePart, 'stat' | 'clear'>> = [
  {
    key: 'minecraft-chests',
    label: '容器账本',
    kind: 'disk',
    location: 'data/minecraft-chests.json',
    note: 'stow/take/use 开过的箱子、炉子的槽位与到期估计、自备的工作站;清了下次当没开过。不是地标',
  },
  {
    key: 'minecraft-deaths',
    label: '死亡账本',
    kind: 'disk',
    location: 'data/minecraft-deaths.json',
    note: '这个世界今天死了几次、累计几次;死亡回执报序号,她写记忆提到死亡时回执带上这个读数。清了当没死过',
  },
  {
    key: 'minecraft-explored',
    label: '探索覆盖账本',
    kind: 'disk',
    location: 'data/minecraft-explored.json',
    note: 'find 边走边找收工时按方向记历史最远与末端群系,摘要进环境提示词;清了当哪儿都没去过。不是地标',
  },
  {
    key: 'minecraft-works',
    label: '成果登记',
    kind: 'disk',
    location: 'data/minecraft-works.json',
    note: '她亲手做成的格:建成的蓝图、锄成的耕地、种下的作物。寻路不往登记格头顶垫,'
      + 'excavate 与放置只把它摆进回执不拦人;清了当这些地方她没建过。不是地标',
  },
  {
    key: 'minecraft-policy',
    label: '常驻规矩(mc_policy)',
    kind: 'disk',
    location: 'data/minecraft-policy.json',
    note: '垫脚/照明名单与场合、赶路取向、收着不用的家伙什、主动交战条件;清了六格全回默认',
  },
  {
    key: 'minecraft-blueprints',
    label: '蓝图表',
    kind: 'disk',
    location: 'data/minecraft-blueprints.json',
    note: '装载过的蓝图设计(palette + 矩阵),外加每个世界里那几张图的施工锚点与进度。'
      + '设计没有世界性、跨世界留着;清了等于她画的图全没了,要重新出图或重新 save',
  },
  {
    key: 'minecraft-pwsr',
    label: '目标恢复与暂态表',
    kind: 'disk',
    location: 'data/minecraft-goals/',
    note: '目标意图在配置 dataDir 时按世界/账号/Agent 保存；重启只恢复计划与历史判断，现场条件重新核验。'
      + '同域近期路标可在登记后24小时内恢复。清除同时移除目标、路标恢复记录与暂态表，不执行旧动作。',
  },
  {
    key: 'minecraft-social',
    label: '社交名录(mc_social)',
    kind: 'disk',
    location: 'data/minecraft-social/',
    note: '按服务器+账号+Agent 跨世界保存玩家账号、唯一昵称、关系、熟悉度与好感度；清除后会重置对熟人的称呼绑定与熟悉度。',
  },
];
