/**
 * Optional vanilla Minecraft sandbox & lifestyle gameplay reference cards.
 *
 * Strictly read-only reference data: never prescribes mandatory tasks, never asserts
 * current inventory, recipes, permissions or server rules. Live availability and exact
 * contracts must always be verified via mc_bag, mc_help, mc_knowledge (recipe_book/server)
 * and real in-world observation.
 */

export interface ActivityReferenceSource {
  url: string;
  evidence: string;
}

export interface ActivityReferenceCard {
  name: string;
  title: string;
  summary: string;
  content: string;
  relatedSkills: readonly string[];
  relatedReads: readonly string[];
  sources: readonly ActivityReferenceSource[];
}

const OFFICIAL_NOTE = 'Conceptual vanilla Minecraft gameplay reference; exact recipes, drops, permissions and server customizations must be checked on the live connection.';

const mcNet = (slug: string, evidence: string): ActivityReferenceSource => ({
  url: `https://www.minecraft.net/${slug}`,
  evidence: `${evidence}; ${OFFICIAL_NOTE}`,
});

export function hasVanillaActivityReferences(version: string | undefined): boolean {
  return version === '1.21.1' || version === '1.21.11' || /^26\.\d+/.test(version ?? '');
}

export const VANILLA_ACTIVITY_REFERENCES: readonly ActivityReferenceCard[] = [
  {
    name: 'fishing',
    title: '钓鱼、水岸栈桥与渔获日常 / fishing dock bobber rod cod salmon treasure',
    summary: '在河湖海边搭一座简易木栈桥或钓鱼台，用钓竿垂钓收集生鱼、驯猫食材与附魔书/马鞍/命名牌等意外战利品。',
    content: [
      '可选玩法方向：选一处视野开阔、水深安全且便于上岸的河岸、湖畔或海岸，搭一段带栏杆和灯笼的小木栈桥，作为日常休闲或补给据点。',
      '原版垂钓要点：钓竿基础合成通常为 3 根木棍 + 2 根线（以当前服配方书为准）。开阔水域影响能否钓到宝藏；雨天和饵钓缩短等待时间，海之幸运提高宝藏概率；宝藏池常见附魔书、命名牌、马鞍、弓等，生鳕鱼/生鲑鱼可烹饪或用于驯猫。',
      '现场核验与操作：先用 mc_bag 核对钓竿与耐久、背包空位，再查 mc_help {"skill":"fish"} 与 recipe/fishing_rod；站在干燥安全岸点或栈桥上甩竿，注意夜间照明与身后威胁，不把未确认的浮标状态当已上钩。',
    ].join('\n'),
    relatedSkills: ['fish', 'craft', 'build', 'smelt', 'use'],
    relatedReads: ['recipe/fishing_rod', 'guide/cooking', 'activity/cooking_hearth', 'activity/pets_companions'],
    sources: [
      mcNet('en-us/article/fishing-rod', 'Fishing rod crafting, casting and open-water treasure concepts'),
    ],
  },
  {
    name: 'cooking_hearth',
    title: '烹饪、烘焙与烟火厨房 / cooking kitchen bakery smoker campfire stew pie cake',
    summary: '布置带熔炉/烟熏炉/营火和收纳桶的小厨房，把农田与渔获加工成熟肉、熟鱼、烤马铃薯、面包、南瓜派、蛋糕或炖菜。',
    content: [
      '可选玩法方向：在基地留出一角做烟火厨房——摆放烟熏炉（烧食物更快）、普通熔炉、点燃的营火（不耗燃料但耗时更长）、木桶/箱子与活板门台面，把日常口粮从零散生食升级为稳定熟食与点心。',
      '常见原版餐食组合（具体配方以当前服 recipe_book 为准）：生牛/猪/羊/鸡/兔肉、鳕鱼/鲑鱼、普通马铃薯可在熔炉/烟熏炉/营火加工；小麦可做面包，鸡蛋+糖+南瓜可做南瓜派，牛奶+糖+鸡蛋+小麦可做蛋糕（需放置后交互食用），熟兔肉+胡萝卜+烤马铃薯+蘑菇+碗可做兔肉煲。',
      '现场核验与操作：先用 mc_bag 查食材与燃料（煤炭/木炭/木板），按需读 mc_help {"skills":["craft","smelt","take","stow"]}、mc_knowledge {"kind":"food"} 及 recipe/<成品ID>；取出成品后核对背包实际数量再算备餐完成。',
    ].join('\n'),
    relatedSkills: ['craft', 'smelt', 'take', 'stow', 'build', 'use'],
    relatedReads: ['guide/cooking', 'guide/food', 'recipe/smoker', 'activity/farming_ranch', 'activity/fishing'],
    sources: [
      mcNet('en-us/article/taking-inventory--campfire', 'Campfire and hearth food cooking concepts'),
      mcNet('en-us/article/block-week--smoker', 'Smoker food processing and village kitchen workspace'),
    ],
  },
  {
    name: 'village_life',
    title: '寻访村庄、村民交易与社区修缮 / village villager trading paths lights defense',
    summary: '寻找自然村庄，与村民以物易物换取实用物资或附魔书；在遵守本服领地规则的前提下，补亮路灯、修通路并照护村庄安全。',
    content: [
      '可选玩法方向：沿平原、热带草原、沙漠、针叶林或雪原寻访村庄；若发现村庄，可先记下坐标与世界键，观察钟、农田、铁傀儡及各类职业村民（农民、图书管理员、制箭师、牧羊人、渔夫等）。',
      '原版互动与照护要点：村民职业常与对应工作站点（堆肥桶、讲台、制箭台、木桶、织布机等）相关；用农作物、木棍、线或绿宝石可逐步交易。为村庄补齐火把/灯笼照明、简易围栏与平整石径能显著降低夜间僵尸袭击风险。',
      '礼仪与核验：多人服中务必先确认是否属于其他玩家改造或领地保护区，绝不擅拿他人箱子或破坏他人建筑；查看村民交易界面可结合 mc_help {"skills":["use","menu_click","menu_close","build"]}，并先用 mc_knowledge {"source":"server"} 核对本服社区规则。',
    ].join('\n'),
    relatedSkills: ['use', 'menu_click', 'menu_close', 'build', 'goto'],
    relatedReads: ['guide/base', 'guide/storage', 'activity/farming_ranch', 'activity/homestead_building'],
    sources: [
      mcNet('en-us/article/village---pillage-out-java-', 'Villager professions, workstations and village trading overview'),
    ],
  },
  {
    name: 'homestead_building',
    title: '选址建家、温馨小筑与庭院装潢 / house cottage homestead build blueprint garden',
    summary: '挑选风景与资源兼顾的干燥平地建造有生活气息的小屋与庭院，分区规划卧室、工坊、分类箱库与花坛照明，分阶段落地。',
    content: [
      '可选玩法方向：告别零散临时坑洞，挑一处依山傍水、樱花林/森林/海湾/平缓草坡等视野舒心的干燥地块安家；规划清晰的功能分区——主屋卧室（床+窗户+屋顶）、厨房工坊（工作台+炉具+附魔区）、带木牌分类的储物间，以及院子里的碎石小径、花盆、树篱和灯笼。',
      '分阶段施工节奏：大建筑不要一口气堆在一条无终点目标里，可按「选址平地 → 备料（原木/石砖/玻璃/火把） → 搭地基与墙体 → 封顶装门窗 → 内饰收纳与庭院」拆成可核验的里程碑写入 mc_goal，并善用 mc_blueprint 存图分步建造。',
      '现场核验与操作：先确认无他人领地冲突，再读 mc_help {"skills":["build","excavate","collect","organize"]} 与 mc_blueprint {} / {"catalog":{}}；每次施工前后用 mc_bag 核对材料、用 mc_review_view 检查外观轮廓和出入口通畅。',
    ].join('\n'),
    relatedSkills: ['build', 'excavate', 'collect', 'craft', 'organize', 'use'],
    relatedReads: ['guide/base', 'guide/camp_repair', 'guide/storage', 'guide/bed', 'recipe/barrel'],
    sources: [
      mcNet('en-us/article/how-survive-your-first-night-minecraft', 'Shelter to permanent home building foundations'),
    ],
  },
  {
    name: 'farming_ranch',
    title: '农田耕种、果园养蜂与畜牧 / farming crops garden orchard bees ranch livestock',
    summary: '打造水边菜园、果树林与宽敞栅栏牧场，种植小麦/胡萝卜/马铃薯/甘蔗并喂养繁殖牛羊鸡猪或照料蜜蜂，形成稳定自给循环。',
    content: [
      '可选玩法方向：在基地旁辟出整洁的小块梯田或河岸菜园（小麦、胡萝卜、马铃薯、甜菜、南瓜、西瓜、甘蔗/竹子），旁边留一圈宽敞带草地与灯笼的栅栏牧场和种满花朵的蜂箱角，既有生活氛围又能持续提供食物、羊毛、皮革、纸张与蜂蜜。',
      '原版农牧要点：耕地水平 4 格内有水源即可保湿，保证亮度 ≥9 促进生长，收获成熟作物后留种补种；繁殖需用对应饲料（牛羊用小麦、猪用胡萝卜/马铃薯/甜菜、鸡用种子）依次喂两只不同实体编号的成年动物；剪刀可无伤剪羊毛或采集蜂巢（蜂箱下方放营火可减少激怒蜜蜂）。',
      '现场核验与操作：查 mc_help {"skills":["harvest","use","lead","collect"]} 与 mc_script {"routine":{"op":"read","id":"breed_pair"}}；注意核实背包种子/剪刀/拴绳数量与方块交互回执。',
    ].join('\n'),
    relatedSkills: ['harvest', 'use', 'lead', 'collect', 'build'],
    relatedReads: ['guide/farming', 'activity/cooking_hearth', 'activity/pets_companions'],
    sources: [
      mcNet('en-us/article/block-week-farmland', 'Farmland irrigation, lighting and crop care'),
      mcNet('en-us/article/bee', 'Beekeeping, flowers and campfire harvesting concepts'),
    ],
  },
  {
    name: 'pets_companions',
    title: '宠物相伴、驯养照看与坐骑出行 / pets wolf cat parrot horse donkey camel companion',
    summary: '驯服狼、猫、鹦鹉陪伴生活，或驯服马匹、带箱驴骡与骆驼一起远游；养成记位置与防走失习惯，避免把宠物遗落在船里或深水区。',
    content: [
      '可选玩法方向：给家添几个活蹦乱跳的伙伴——用骨头驯狼看家护行（可穿狼铠）、用生鳕鱼/生鲑鱼在村庄驯猫（驱赶苦力怕与幻翼）、在丛林用种子驯鹦鹉；远行前还可驯服并装鞍骑马、给骆驼装鞍载两人，或给驴/骡装鞍挂箱当移动行囊。',
      '安全照看要点：带宠物过海、乘船或进入危险洞穴前，先决定让它们留在安全基地坐下看家还是随行；若宠物上过船或停留在某处，离开前一定核实宠物已下船并跟上，并及时在 mc_memory 记录真实观察到的坐标与世界键。',
      '现场核验与操作：先查 mc_options {"intent":"explore"}、mc_help {"skills":["use","ride","lead"]} 以及 mc_script {"routine":{"op":"list","category":"animals"}} / {"op":"list","category":"mounts"}。',
    ].join('\n'),
    relatedSkills: ['use', 'ride', 'lead', 'fish'],
    relatedReads: ['activity/fishing', 'activity/farming_ranch', 'activity/cartography_travel'],
    sources: [
      mcNet('en-us/article/meet-cat', 'Taming cats with raw fish and village companions'),
      mcNet('en-us/article/meet-wolf', 'Taming wolves and companion care'),
      mcNet('en-us/article/camel', 'Camel riding and companion care'),
    ],
  },
  {
    name: 'cartography_travel',
    title: '制图、慢旅行与风景打卡 / cartography map wall travel journal scenic outpost boat',
    summary: '用原版地图与制图台绘制周边山河，结合划船、骑马、书与笔游记和沿途观景小营地，把探索变成有记录、有终点的慢旅行。',
    content: [
      '可选玩法方向：不要漫无目的地反复绕圈跑图，而是带齐空白地图、随身床（若维度安全）、干粮与一条船，给自己定一趟有清晰起止点的短途旅行——比如「绘满周边一张 2 级地图」「沿河出海寻找新群系与村庄」「在雪山/海湾绝景处搭一座带营火和路标的观景凉亭」，完成后返回基地把地图挂上展示框地图墙，并用书与笔写几句游记。',
      '制图与导航要点：空白地图（8 纸 + 1 指南针，以本服配方为准）到目标区用 use {item:"map"} 开成 filled_map，放副手即可边走边绘；用 mc_view_map 读取空白未绘方向，用制图台加纸扩图。长段水面先在干岸备船再航行，到干岸再下船收船。',
      '现场核验与操作：查 mc_view_map {"list":true}、guide/map_exploration、mc_help {"skills":["use","equip","ride","book"]} 与 mc_goal（抵达并记录成果后及时结案或换下一段目标）。',
    ].join('\n'),
    relatedSkills: ['use', 'equip', 'ride', 'goto', 'book', 'build'],
    relatedReads: ['guide/map_exploration', 'activity/homestead_building', 'activity/village_life'],
    sources: [
      mcNet('en-us/article/exploring-minecraft', 'Map-guided exploration and landmarks'),
      mcNet('en-us/article/block-week--cartography-table', 'Cartography table map scaling and cloning'),
    ],
  },
  {
    name: 'mining_enchanting',
    title: '探矿、附魔强化与轻度探险 / mining enchanting cave ruin shipwreck nether adventure',
    summary: '备齐照明、梯井/脚手架、口粮与护具后有序探矿或造访沉船/遗迹/下界；收集青金石与书架搭建附魔台，用铁砧强化日常工具与钓竿。',
    content: [
      '可选玩法方向：当生活据点初具规模，可按兴趣安排目标明确的物资收集与冒险回合——如规范挖矿获取铁/铜/红石/青金石/钻石、搭建带书架的附魔小书房强化镐/斧/钓竿、打捞浅海沉船与地表遗迹，或在穿好防具并带足补给后小心探访下界收集萤石/石英/下界疣用于装饰与酿造。',
      '安全与效率要点：下矿优先用梯子竖井或竹脚手架保持退路畅通，备齐火把、水桶、盾牌与熟食；探索沉船/水下遗迹前先看氧气与退路；附魔台配合最多 15 个书架可提升可选附魔等级，具体附魔报价需现场开台查看，切勿盲目重复付费。',
      '现场核验与操作：查 mc_help {"skills":["tunnel","enchant","anvil","grindstone"]}、mc_options {"intent":"equipment"} 与 mc_script {"routine":{"op":"read","id":"install_ladder_shaft"}}。',
    ].join('\n'),
    relatedSkills: ['tunnel', 'collect', 'enchant', 'anvil', 'grindstone', 'brew', 'swim'],
    relatedReads: ['guide/equipment', 'guide/storage', 'activity/fishing', 'activity/homestead_building'],
    sources: [
      mcNet('en-us/article/block-week-bookshelf', 'Bookshelves enhance nearby enchanting tables'),
    ],
  },
];
