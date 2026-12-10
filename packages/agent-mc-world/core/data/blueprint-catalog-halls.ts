import {
  barrelState,
  blueprint,
  chestState,
  furnaceState,
  setBed,
  setDoor,
  smokerState,
} from './blueprint-catalog-builder.ts';

const SLAB_BOT = '[type=bottom,waterlogged=false]';
const LANTERN_HANG = 'lantern[hanging=true,waterlogged=false]';

export const hallBlueprints = [
  blueprint({
    id: 'woodland-inn',
    name: '林间双坡旅舍',
    description: '石砌底座、白墙木梁、云杉双坡屋顶和两侧长窗。含正门木门、一楼酒馆餐桌与厨灶储物区、室内木梯与二楼双床客房阁楼，完工即可拎包入住。',
    keywords: ['森林 营地 木屋 旅舍 酒馆', 'forest woodland inn lodge cabin'],
    caveat: '优先找平地，门廊对着道路。室内和门口的空格沿用现场，开工前检查树根和土坡。',
    size: [17, 14, 17],
  }, ({ fill, set }) => {
    fill('stone_bricks', 1, 0, 2, 15, 0, 15);
    fill('spruce_planks', 2, 0, 3, 14, 0, 14);
    fill('stone_bricks', 6, 0, 0, 10, 0, 1);
    for (const x of [1, 15]) {
      fill('white_terracotta', x, 1, 2, x, 6, 15);
      for (const z of [2, 6, 11, 15]) fill('stripped_spruce_wood', x, 1, z, x, 6, z);
      for (const z of [3, 7, 12]) fill('glass', x, 2, z, x, 4, z + 1);
    }
    for (const z of [2, 15]) {
      fill('white_terracotta', 2, 1, z, 14, 6, z);
      for (let rise = 1; rise <= 6; rise++) fill('white_terracotta', rise + 1, rise + 6, z, 15 - rise, rise + 6, z);
      for (const x of [4, 8, 12]) fill('stripped_spruce_wood', x, 1, z, x, 7, z);
      for (const x of [3, 11]) fill('glass', x, 2, z, x + 2, 4, z);
      fill('glass', 7, 8, z, 9, 10, z);
      fill('stripped_spruce_wood', 2, 5, z, 14, 5, z);
    }
    for (let x = 0; x <= 16; x++) {
      const y = 5 + Math.min(x, 16 - x);
      fill('spruce_planks', x, y, 1, x, y, 16);
      set('dark_oak_planks', x, y, 1);
      set('dark_oak_planks', x, y, 16);
    }
    // The gable on each end follows the slope, one block in from the leading edge.
    for (const z of [2, 15]) for (let x = 1; x < 16; x++) {
      const roof = 5 + Math.min(x, 16 - x);
      for (let y = roof + 1; y < 14; y++) set('structure_void', x, y, z);
    }
    fill('structure_void', 7, 1, 2, 9, 3, 2);
    fill('stripped_spruce_wood', 7, 1, 2, 7, 2, 2);
    fill('stripped_spruce_wood', 9, 1, 2, 9, 2, 2);
    set('stripped_spruce_wood', 8, 3, 2);
    setDoor(set, 'spruce', 8, 1, 2, 'south');
    for (const x of [6, 10]) {
      fill('stripped_spruce_wood', x, 1, 0, x, 3, 0);
      set('shroomlight', x, 4, 0);
    }
    fill('dark_oak_planks', 5, 5, 0, 11, 5, 2);
    fill('spruce_planks', 6, 6, 0, 10, 6, 1);

    // 1F Tavern kitchen, storage & dining area (y=1 on floor y=0)
    set('crafting_table', 14, 1, 4);
    set(furnaceState('west'), 14, 1, 5);
    set(furnaceState('west'), 14, 1, 6);
    set(smokerState('west'), 14, 1, 7);
    set(chestState('west'), 14, 1, 8);
    set(barrelState('west'), 14, 1, 9);
    set(chestState('west'), 14, 1, 10);
    set(barrelState('west'), 14, 1, 11);
    fill('red_carpet', 7, 1, 4, 9, 1, 11);
    // Warm dining tables & benches
    set('oak_planks', 11, 1, 6);
    set(`spruce_slab${SLAB_BOT}`, 11, 1, 5);
    set(`spruce_slab${SLAB_BOT}`, 11, 1, 7);
    set('oak_planks', 5, 1, 6);
    set(`spruce_slab${SLAB_BOT}`, 5, 1, 5);
    set(`spruce_slab${SLAB_BOT}`, 5, 1, 7);
    set(LANTERN_HANG, 8, 5, 6);
    set(LANTERN_HANG, 8, 5, 12);

    // 2F Timber Guest Loft (rear half z=10..14, y=6) + balcony railing + roomy slab staircase (roof y>=8..11)
    fill('spruce_planks', 2, 6, 10, 14, 6, 14);
    fill('spruce_fence', 7, 7, 10, 14, 7, 10);
    const innStairs: Array<[number, number, number, boolean]> = [
      [3, 1, 5, true], [3, 1, 6, false],
      [3, 2, 7, true], [3, 2, 8, false],
      [3, 3, 9, true], [3, 3, 10, false],
      [4, 4, 10, true], [5, 4, 10, false],
      [6, 5, 10, true], [6, 5, 11, false],
      [6, 6, 12, true],
    ];
    fill('structure_void', 3, 6, 10, 6, 6, 11);
    for (const [sx, sy, sz, slab] of innStairs) {
      set(slab ? `spruce_slab${SLAB_BOT}` : 'spruce_planks', sx, sy, sz);
    }
    // 2F Guest Bedrooms: twin beds, storage chests, bookshelves, flower pot & carpet
    setBed(set, 'red', 5, 7, 13, 'south');
    setBed(set, 'white', 12, 7, 13, 'south');
    set(chestState('north'), 6, 7, 14);
    set('bookshelf', 7, 7, 14);
    set('bookshelf', 8, 7, 14);
    set('bookshelf', 9, 7, 14);
    set('flower_pot', 8, 8, 14);
    set(barrelState('north'), 10, 7, 14);
    set(chestState('north'), 11, 7, 14);
    fill('white_carpet', 7, 7, 11, 11, 7, 12);
    set('lantern', 4, 8, 10);
    set('lantern', 14, 8, 10);
  }),
  blueprint({
    id: 'harbor-boathouse',
    name: '湖畔船坞会馆',
    description: '云杉桩架托起三跨泊位，赤陶斜檐与背后连廊通向岸边。中间敞开留给船，两侧步道可以钓鱼和卸货。',
    keywords: ['码头 船坞 湖畔 海港 临水 钓鱼', 'dock pier harbor boathouse lake'],
    caveat: '局部 Y=2 是步道标高，前方留船道，背面接岸。模板没有放水或清空水道，先核对水线、桥墩基础和船的净宽。',
    size: [21, 11, 17],
  }, ({ fill, set }) => {
    for (const x of [1, 7, 13, 19]) {
      fill('spruce_planks', x, 2, 0, x + 1, 2, 15);
      for (const z of [2, 7, 12]) {
        fill('stone_bricks', x, 0, z, x, 1, z);
        fill('stripped_spruce_wood', x, 2, z, x, 7, z);
        set('shroomlight', x, 6, z - 1);
      }
    }
    fill('spruce_planks', 1, 2, 13, 20, 2, 16);
    for (const x of [0, 20]) {
      fill('stone_bricks', x, 2, 3, x, 3, 15);
      for (const z of [4, 9, 14]) set('shroomlight', x, 4, z);
    }
    for (const left of [1, 7, 13]) {
      for (let offset = 0; offset <= 6; offset++) {
        const y = 7 + Math.min(offset, 6 - offset);
        fill('terracotta', left + offset, y, 1, left + offset, y, 15);
        set('red_terracotta', left + offset, y, 1);
        set('red_terracotta', left + offset, y, 15);
      }
      fill('spruce_planks', left + 1, 7, 15, left + 5, 7, 15);
      fill('glass', left + 2, 8, 15, left + 4, 8, 15);
      set('glass', left + 3, 9, 15);
    }
    for (const x of [2, 8, 14, 20]) {
      set('stone_bricks', x, 3, 0);
      set('shroomlight', x, 4, 0);
    }
  }),
];
