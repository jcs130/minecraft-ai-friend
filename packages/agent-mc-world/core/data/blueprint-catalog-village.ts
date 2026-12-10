import {
  barrelState,
  blueprint,
  chestState,
  furnaceState,
  ladderState,
  setBed,
  setDoor,
  smokerState,
  type OriginalBlueprintAsset,
} from './blueprint-catalog-builder.ts';

const SLAB_BOT = '[type=bottom,waterlogged=false]';
const LANTERN_HANG = 'lantern[hanging=true,waterlogged=false]';

export const villageBlueprints: readonly OriginalBlueprintAsset[] = [
  blueprint({
    id: 'blacksmith-forge',
    name: '铁匠铺与熔炉工坊',
    category: '村落工坊',
    description: '经典中世纪铁匠铺：半露天石砌锻造炉廊、高耸红砖烟囱与篝火炉膛、石质打铁工作台，以及封闭石木工坊主室。',
    keywords: [
      '铁匠铺', '熔炉', '工坊', '打铁', '锻造', '村落', '实用',
      'blacksmith', 'forge', 'smithy', 'workshop', 'village', 'furnace',
    ],
    caveat: '正面朝局部低 Z，右侧为露天锻造台（含真实点燃篝火），左侧为封闭工坊，完工后可自行补放铁砧、高炉和箱子。',
    size: [13, 9, 11],
  }, ({ fill, set }) => {
    // Stone & cobblestone foundation platform
    fill('cobblestone', 1, 0, 1, 11, 0, 9);
    fill('stone_bricks', 1, 0, 1, 11, 0, 1);
    fill('stone_bricks', 1, 0, 9, 11, 0, 9);
    fill('spruce_planks', 2, 0, 2, 6, 0, 8);
    fill('polished_andesite', 7, 0, 2, 10, 0, 8);

    // Enclosed workshop room on west side (x=1..7, z=1..9, y=1..4)
    for (let y = 1; y <= 4; y++) {
      const mat = y === 1 ? 'stone_bricks' : 'cobblestone';
      fill(mat, 1, y, 1, 1, y, 9);
      fill(mat, 1, y, 9, 7, y, 9);
      fill(mat, 1, y, 1, 7, y, 1);
      fill(mat, 7, y, 1, 7, y, 9);
    }
    // Oak timber framing posts & roof beams
    for (const [x, z] of [[1, 1], [1, 5], [1, 9], [7, 1], [7, 5], [7, 9], [11, 1], [11, 5], [11, 9]]) {
      fill('stripped_oak_log', x, 1, z, x, 4, z);
    }
    // Workshop doorway (front z=1) with oak door + side doorway to forge porch (x=7)
    fill('structure_void', 4, 1, 1, 4, 3, 1);
    set('stone_bricks', 4, 3, 1);
    setDoor(set, 'oak', 4, 1, 1, 'south');
    fill('structure_void', 7, 1, 4, 7, 3, 5);
    // Glass windows
    fill('glass', 2, 2, 1, 2, 3, 1);
    fill('glass', 6, 2, 1, 6, 3, 1);
    fill('glass', 1, 2, 3, 1, 3, 4);
    fill('glass', 1, 2, 6, 1, 3, 7);
    fill('glass', 3, 2, 9, 5, 3, 9);

    // Open-air forge porch on east side (x=8..11, z=1..9)
    // Low stone parapet & oak fence railings
    fill('stone_bricks', 8, 1, 9, 11, 2, 9);
    fill('oak_fence', 11, 1, 2, 11, 1, 4);
    fill('oak_fence', 11, 1, 6, 11, 1, 8);
    // Stone forge hearth & tall brick chimney at back-east corner (x=9..10, z=7..8)
    fill('bricks', 9, 1, 7, 10, 8, 8);
    set('structure_void', 9, 1, 7);
    set('structure_void', 9, 2, 7);
    set('campfire', 9, 1, 7);
    set('stone_bricks', 8, 1, 7);
    set('stone_bricks', 8, 1, 8);
    set(`stone_brick_slab${SLAB_BOT}`, 9, 1, 4);
    set(`stone_brick_slab${SLAB_BOT}`, 9, 1, 5);

    // Pitched dark-oak & spruce gable roof spanning full building (y=5..8)
    for (let dz = 0; dz <= 10; dz++) {
      const dist = Math.min(dz, 10 - dz);
      const y = 4 + Math.min(dist, 4);
      const isEdge = dz === 0 || dz === 10;
      fill(isEdge ? 'dark_oak_planks' : 'spruce_planks', 0, y, dz, 12, y, dz);
      set('dark_oak_planks', 0, y, dz);
      set('dark_oak_planks', 12, y, dz);
    }
    // Gable wall infill on x=1 and x=7 under roof
    for (const x of [1, 7]) {
      fill('white_terracotta', x, 5, 2, x, 5, 8);
      fill('white_terracotta', x, 6, 3, x, 6, 7);
      fill('white_terracotta', x, 7, 4, x, 7, 6);
    }
    // Chimney rises cleanly through roof to y=8
    fill('bricks', 9, 5, 7, 10, 8, 8);
    set(`stone_brick_slab${SLAB_BOT}`, 9, 8, 7);

    // Warm lanterns
    set('lantern', 3, 3, 0);
    set('lantern', 5, 3, 0);
    set(LANTERN_HANG, 4, 4, 5);
    set(LANTERN_HANG, 9, 4, 3);

    // Blacksmith workshop interior: twin furnaces, workbench, storage & smithy bed
    set(furnaceState('east'), 2, 1, 7);
    set(furnaceState('east'), 2, 1, 8);
    set('crafting_table', 3, 1, 8);
    set(chestState('north'), 4, 1, 8);
    set(barrelState('north'), 5, 1, 8);
    set(chestState('north'), 6, 1, 8);
    setBed(set, 'red', 2, 1, 3, 'south');
  }),

  blueprint({
    id: 'timber-storage-barn',
    name: '双层木构储物仓',
    category: '村落工坊',
    description: '大容量生存储物仓库/谷仓：石砖底座、去皮橡木桁架、云杉板墙与折坡谷仓顶，正面双开宽大门，室内规整两侧墙位方便排大箱子。',
    keywords: [
      '仓库', '储物', '谷仓', '箱子房', '木屋', '农仓', '基地', '村落',
      'barn', 'warehouse', 'storage', 'granary', 'chest', 'village',
    ],
    caveat: '入口朝局部低 Z（宽 3 高 3 门洞），内部净宽 9 格、两侧墙面平整适合摆放双层大箱子与分类告示牌。',
    size: [13, 10, 11],
  }, ({ fill, set }) => {
    // Foundation & floor
    fill('stone_bricks', 1, 0, 1, 11, 0, 9);
    fill('spruce_planks', 2, 0, 2, 10, 0, 8);
    fill('polished_andesite', 5, 0, 0, 7, 0, 9);

    // Timber-framed walls (y=1..5)
    for (const z of [1, 9]) {
      fill('spruce_planks', 1, 1, z, 11, 5, z);
      fill('stone_bricks', 1, 1, z, 11, 1, z);
      for (const x of [1, 4, 8, 11]) fill('stripped_oak_log', x, 1, z, x, 6, z);
      fill('stripped_oak_log', 1, 5, z, 11, 5, z);
    }
    for (const x of [1, 11]) {
      fill('spruce_planks', x, 1, 2, x, 5, 8);
      fill('stone_bricks', x, 1, 2, x, 1, 8);
      for (const z of [3, 5, 7]) fill('stripped_oak_log', x, 1, z, x, 5, z);
      fill('stripped_oak_log', x, 5, 2, x, 5, 8);
      // High clerestory windows so lower wall stays solid for chest rows!
      for (const z of [2, 4, 6, 8]) set('glass', x, 4, z);
    }

    // Wide front double barn doorway (z=1, x=5..7, y=1..3) + loft hay-hoist window above
    fill('structure_void', 5, 1, 1, 7, 3, 1);
    fill('glass', 5, 6, 1, 7, 7, 1);
    fill('glass', 5, 6, 9, 7, 7, 9);
    fill('glass', 2, 3, 1, 3, 4, 1);
    fill('glass', 9, 3, 1, 10, 4, 1);
    fill('glass', 5, 2, 9, 7, 4, 9);

    // Gambrel barn roof profile along X (0..12)
    const roofY = [5, 6, 7, 8, 8, 9, 9, 9, 8, 8, 7, 6, 5];
    for (let x = 0; x <= 12; x++) {
      const y = roofY[x];
      fill('dark_oak_planks', x, y, 0, x, y, 10);
      if (x >= 2 && x <= 10) {
        fill('oak_planks', x, y, 1, x, y, 9);
      }
      // Gable infill on z=1 and z=9 up to roofY
      if (x >= 2 && x <= 10) {
        for (let gy = 6; gy < y; gy++) {
          for (const z of [1, 9]) {
            if (!(x >= 5 && x <= 7 && (gy === 6 || gy === 7))) {
              set('white_terracotta', x, gy, z);
            }
          }
        }
      }
    }
    // Roof ridge beam & overhang hay-hoist beam
    fill('stripped_oak_log', 6, 9, 0, 6, 9, 10);
    set(LANTERN_HANG, 6, 8, 0);
    set(LANTERN_HANG, 6, 8, 10);

    // Porch lights & interior loft beams with lanterns
    set('lantern', 4, 3, 0);
    set('lantern', 8, 3, 0);
    for (const z of [3, 7]) {
      fill('stripped_oak_log', 2, 6, z, 10, 6, z);
      set(LANTERN_HANG, 6, 5, z);
    }

    // Storage barn interior: alternating chests & barrels (no adjacent chest merge), workbench, furnace & loft ladder
    set('crafting_table', 3, 1, 2);
    set(furnaceState('south'), 9, 1, 2);
    for (const [z, isChest] of [[3, true], [4, false], [5, true], [6, false], [7, true]] as const) {
      set(isChest ? chestState('east') : barrelState('east'), 2, 1, z);
      set(isChest ? chestState('west') : barrelState('west'), 10, 1, z);
      set(barrelState('east'), 2, 2, z);
      set(barrelState('west'), 10, 2, z);
    }
    // Rear storage loft deck (y=6, z=7..8) + ladder access at (2, 1..6, 8)
    fill('spruce_planks', 3, 6, 7, 10, 6, 8);
    set('hay_block', 9, 7, 8);
    set('hay_block', 10, 7, 8);
    set(barrelState('north'), 4, 7, 8);
    for (let y = 1; y <= 6; y++) set(ladderState('north'), 2, y, 8);
  }),

  blueprint({
    id: 'hillside-windmill',
    name: '田园大风车磨坊',
    category: '村落工坊',
    description: '高耸田园磨坊风车：圆石塔基、白墙原木骨架塔身、云杉尖顶与正面 4 翼木格风车帆，配室内旋梯与观景窗。',
    keywords: [
      '风车', '磨坊', '农场', '田园', '麦田', '地标', '村落',
      'windmill', 'mill', 'farm', 'tower', 'rural', 'village',
    ],
    caveat: '风车帆面朝局部低 Z（北侧），占地 11×11、高 17 格，帆叶底部距地面 6 格以上不挡行走。适合立在麦田或山丘旁。',
    size: [11, 17, 11],
  }, ({ fill, set }) => {
    // Stone octagonal base (y=0..4) centered at (5, z=6) so front sails have space at z=1..2
    for (let z = 3; z <= 9; z++) for (let x = 2; x <= 8; x++) {
      const dx = Math.abs(x - 5);
      const dz = Math.abs(z - 6);
      const d = dx + dz;
      if (d <= 5) set('stone_bricks', x, 0, z);
      if (d === 5 || (Math.max(dx, dz) === 3 && d <= 5)) {
        fill('cobblestone', x, 1, z, x, 4, z);
        if (dx === 3 || dz === 3) set('stone_bricks', x, 1, z);
      }
    }
    // Tapered white-terracotta & oak timber mill tower (y=5..12, x=3..7, z=4..8)
    for (let y = 5; y <= 12; y++) {
      for (let z = 4; z <= 8; z++) for (let x = 3; x <= 7; x++) {
        const edgeX = x === 3 || x === 7;
        const edgeZ = z === 4 || z === 8;
        if (!edgeX && !edgeZ) continue;
        if (edgeX && edgeZ) set('stripped_oak_log', x, y, z);
        else if (y === 5 || y === 9 || y === 12) set('stripped_oak_log', x, y, z);
        else set('white_terracotta', x, y, z);
      }
    }
    // Conical spruce & dark-oak mill cap (y=13..16)
    fill('dark_oak_planks', 2, 13, 3, 8, 13, 9);
    fill('spruce_planks', 3, 14, 4, 7, 14, 8);
    fill('dark_oak_planks', 4, 15, 5, 6, 15, 7);
    set('spruce_planks', 5, 16, 6);
    set('lantern', 5, 16, 5);

    // Front doorway at z=3 (north) + oak door + threshold + lanterns
    fill('stone_bricks', 4, 0, 2, 6, 0, 2);
    fill('structure_void', 5, 1, 3, 5, 3, 3);
    set('cobblestone', 5, 3, 3);
    setDoor(set, 'oak', 5, 1, 3, 'south');
    set('lantern', 4, 3, 2);
    set('lantern', 6, 3, 2);

    // Tower windows
    for (const y of [6, 7, 10, 11]) {
      set('glass', 5, y, 8);
      set('glass', 3, y, 6);
      set('glass', 7, y, 6);
    }

    // Interior floors + compact spiral stair access
    fill('spruce_planks', 4, 5, 5, 6, 5, 7);
    fill('spruce_planks', 4, 9, 5, 6, 9, 7);
    set('structure_void', 4, 5, 5);
    set('structure_void', 6, 9, 7);
    const stairCells: Array<[number, number, number, boolean]> = [
      [4, 1, 5, true], [4, 1, 6, false], [4, 2, 7, true], [5, 2, 7, false],
      [6, 3, 7, true], [6, 3, 6, false], [6, 4, 5, true], [5, 4, 5, false],
      [4, 6, 6, true], [4, 6, 7, false], [5, 7, 7, true], [6, 7, 7, false],
      [6, 8, 6, true], [6, 8, 5, false],
    ];
    for (const [x, y, z, slab] of stairCells) {
      set(slab ? `spruce_slab${SLAB_BOT}` : 'spruce_planks', x, y, z);
    }
    set(LANTERN_HANG, 5, 4, 6);
    set(LANTERN_HANG, 5, 8, 6);
    // Mill interior crafting & grain barrel (clear of outer spiral stair ring)
    set('crafting_table', 5, 1, 6);
    set(barrelState('north'), 5, 6, 6);

    // Windmill axle projecting forward from (5, 11, 4) to (5, 11, 2) + 4 iconic timber-and-wool sails at z=2!
    fill('stripped_oak_log', 5, 11, 2, 5, 11, 4);
    set('dark_oak_planks', 5, 11, 1);
    // Up blade (y=12..16)
    fill('oak_fence', 5, 12, 2, 5, 16, 2);
    fill('white_wool', 6, 13, 2, 6, 16, 2);
    // Down blade (y=6..10)
    fill('oak_fence', 5, 6, 2, 5, 10, 2);
    fill('white_wool', 4, 6, 2, 4, 9, 2);
    // Left blade (x=0..4)
    fill('oak_fence', 0, 11, 2, 4, 11, 2);
    fill('white_wool', 0, 12, 2, 3, 12, 2);
    // Right blade (x=6..10)
    fill('oak_fence', 6, 11, 2, 10, 11, 2);
    fill('white_wool', 7, 10, 2, 10, 10, 2);
  }),

  blueprint({
    id: 'riverside-bakery',
    name: '红砖烘焙面包坊',
    category: '村落工坊',
    description: '温馨红砖木构村落商店/面包房：红白条纹遮阳篷、通透玻璃橱窗、高耸烤炉砖烟囱、陡坡云杉屋顶与门口灯笼。',
    keywords: [
      '面包房', '烘焙', '商店', '小店', '红砖', '住宅', '村落', '街道',
      'bakery', 'shop', 'store', 'brick', 'cottage', 'village', 'cafe',
    ],
    caveat: '橱窗和遮阳篷朝局部低 Z（北侧），占地 11×11、高 10 格。可用 replace_material 替换遮阳篷色系变成花店或杂货铺。',
    size: [11, 10, 11],
  }, ({ fill, set }) => {
    // Foundation & floor
    fill('stone_bricks', 1, 0, 2, 9, 0, 9);
    fill('oak_planks', 2, 0, 3, 8, 0, 8);
    fill('polished_andesite', 2, 0, 0, 8, 0, 1);

    // Ground story brick walls (y=1..3) + upper half-timber white terracotta (y=4..5)
    for (const z of [2, 9]) {
      fill('bricks', 1, 1, z, 9, 3, z);
      fill('white_terracotta', 1, 4, z, 9, 5, z);
      for (const x of [1, 5, 9]) fill('stripped_oak_log', x, 1, z, x, 5, z);
      fill('stripped_oak_log', 1, 4, z, 9, 4, z);
    }
    for (const x of [1, 9]) {
      fill('bricks', x, 1, 3, x, 3, 8);
      fill('white_terracotta', x, 4, 3, x, 5, 8);
      fill('stripped_oak_log', x, 1, 5, x, 5, 5);
      fill('stripped_oak_log', x, 4, 3, x, 4, 8);
    }

    // Shopfront doorway with oak door + wide display glass window
    fill('structure_void', 2, 1, 2, 3, 3, 2);
    set('bricks', 2, 3, 2);
    fill('bricks', 3, 1, 2, 3, 3, 2);
    setDoor(set, 'oak', 2, 1, 2, 'south');
    fill('glass', 6, 2, 2, 8, 3, 2);
    // Side & rear windows
    fill('glass', 1, 2, 6, 1, 3, 7);
    fill('glass', 9, 2, 6, 9, 3, 7);
    fill('glass', 4, 2, 9, 6, 3, 9);
    fill('glass', 4, 6, 2, 6, 7, 2);
    fill('glass', 4, 6, 9, 6, 7, 9);

    // Striped red & white front shop awning (z=0..1, y=4)
    for (let x = 1; x <= 9; x++) {
      const stripe = x % 2 === 1 ? 'red_terracotta' : 'white_terracotta';
      set(stripe, x, 4, 1);
      set(stripe, x, 3, 0);
    }
    // Corner shopfront posts & lanterns
    fill('oak_fence', 1, 1, 0, 1, 2, 0);
    fill('oak_fence', 9, 1, 0, 9, 2, 0);
    set(LANTERN_HANG, 3, 3, 1);
    set(LANTERN_HANG, 7, 3, 1);

    // Steep pitched spruce & dark-oak gable roof (y=5..9)
    for (let x = 0; x <= 10; x++) {
      const y = 5 + Math.min(x, 10 - x);
      const yCap = Math.min(y, 9);
      fill('spruce_planks', x, yCap, 1, x, yCap, 10);
      set('dark_oak_planks', x, yCap, 1);
      set('dark_oak_planks', x, yCap, 10);
      if (x >= 2 && x <= 8) {
        for (let gy = 6; gy < yCap; gy++) {
          for (const z of [2, 9]) {
            if (!(x >= 4 && x <= 6 && (gy === 6 || gy === 7))) set('white_terracotta', x, gy, z);
          }
        }
      }
    }

    // Tall brick baking-oven chimney rising through roof on back-right (x=8, z=8, y=1..9)
    fill('bricks', 8, 1, 8, 9, 9, 8);
    set('campfire', 8, 1, 7);
    set('stone_bricks', 7, 1, 7);
    set(LANTERN_HANG, 5, 4, 5);

    // 1F Bakery ovens, counter & storage + ladder (against solid brick/terracotta west wall x=1, z=8) up to 2F Baker's Loft
    set(furnaceState('north'), 7, 1, 8);
    set(smokerState('north'), 6, 1, 8);
    set('crafting_table', 5, 1, 8);
    set(barrelState('north'), 4, 1, 8);
    set(chestState('north'), 3, 1, 8);
    fill(`spruce_slab${SLAB_BOT}`, 5, 1, 4, 7, 1, 4);
    fill('oak_planks', 2, 5, 3, 7, 5, 8);
    set('structure_void', 2, 5, 8);
    for (let y = 1; y <= 5; y++) set(ladderState('east'), 2, y, 8);
    setBed(set, 'red', 5, 6, 4, 'south');
    set('bookshelf', 6, 6, 3);
    set(chestState('south'), 4, 6, 3);
    fill('red_carpet', 4, 6, 6, 6, 6, 7);
  }),

  blueprint({
    id: 'horse-stable',
    name: '木构马厩与畜棚',
    category: '村落工坊',
    description: '三隔间木构马厩与畜牧棚：圆石防滑地面、橡木立柱与木栅隔栏、干草块阁楼、云杉双坡出挑屋檐和悬挂灯笼。',
    keywords: [
      '马厩', '畜棚', '养马', '牧场', '干草', '棚子', '村落', '农场',
      'stable', 'barn', 'horse', 'pasture', 'ranch', 'village',
    ],
    caveat: '正面三间马槽敞开朝局部低 Z（北侧），宽敞无门槛可直接牵马或引导牲畜入栏；阁楼含干草块装饰。',
    size: [13, 8, 9],
  }, ({ fill, set }) => {
    // Cobblestone aisle & dirt/straw stall floors
    fill('cobblestone', 1, 0, 1, 11, 0, 7);
    for (const bx of [2, 5, 8]) {
      fill('coarse_dirt', bx, 0, 4, bx + 2, 0, 6);
    }
    fill('stone_bricks', 1, 0, 1, 11, 0, 1);

    // Timber posts along 3 stall bays (x=1,4,8,11 -> 3 roomy bays!)
    for (const x of [1, 5, 7, 11]) {
      fill('oak_log', x, 1, 1, x, 4, 1);
    }
    for (const x of [1, 4, 8, 11]) {
      fill('oak_log', x, 1, 4, x, 4, 4);
      fill('oak_log', x, 1, 7, x, 4, 7);
    }
    // Back & side lower stone/plank walls + open air vents above
    fill('stone_bricks', 1, 1, 7, 11, 1, 7);
    fill('spruce_planks', 2, 2, 7, 10, 3, 7);
    fill('oak_fence', 2, 3, 7, 10, 3, 7);
    for (const x of [1, 11]) {
      fill('stone_bricks', x, 1, 2, x, 1, 6);
      fill('spruce_planks', x, 2, 2, x, 2, 6);
      fill('oak_fence', x, 3, 2, x, 3, 6);
    }
    // Stall dividers
    for (const x of [4, 8]) {
      fill('spruce_planks', x, 1, 5, x, 2, 6);
      fill('oak_fence', x, 3, 5, x, 3, 6);
    }
    // Hay bale stacks in loft & rear corner
    fill('hay_block', 2, 5, 5, 4, 5, 6);
    set('hay_block', 3, 6, 5);
    fill('hay_block', 8, 5, 5, 10, 5, 6);
    set('hay_block', 9, 6, 5);

    // Overhead loft deck beams & cross-beams at y=4
    fill('stripped_oak_log', 1, 4, 1, 11, 4, 1);
    fill('stripped_oak_log', 1, 4, 4, 11, 4, 4);
    fill('stripped_oak_log', 1, 4, 7, 11, 4, 7);
    fill('spruce_planks', 2, 4, 5, 10, 4, 6);

    // Pitched spruce & dark-oak gable roof (y=4..7 along Z)
    for (let z = 0; z <= 8; z++) {
      const y = 4 + Math.min(z, 8 - z);
      const yCap = Math.min(y, 7);
      fill('spruce_planks', 0, yCap, z, 12, yCap, z);
      set('dark_oak_planks', 0, yCap, z);
      set('dark_oak_planks', 12, yCap, z);
      if (z >= 2 && z <= 6) {
        for (let gy = 5; gy < yCap; gy++) {
          set('oak_planks', 1, gy, z);
          set('oak_planks', 11, gy, z);
        }
      }
    }
    // Hanging lanterns in front aisle & under central ridge
    set(LANTERN_HANG, 3, 3, 1);
    set(LANTERN_HANG, 9, 3, 1);
    set(LANTERN_HANG, 6, 6, 4);
  }),
];
