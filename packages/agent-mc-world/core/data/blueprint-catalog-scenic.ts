import {
  barrelState,
  blueprint,
  chestState,
  furnaceState,
  setBed,
  setDoor,
  type OriginalBlueprintAsset,
} from './blueprint-catalog-builder.ts';

const SLAB_BOT = '[type=bottom,waterlogged=false]';
const LANTERN_HANG = 'lantern[hanging=true,waterlogged=false]';

export const scenicBlueprints: readonly OriginalBlueprintAsset[] = [
  blueprint({
    id: 'wizard-spire-tower',
    name: '法师尖顶高塔',
    category: '东方奇幻',
    description: '奇幻中世纪法师/附魔高塔：深板岩砖与石砖八角塔身、外挑木构观星书房层、紫色陶瓦深色橡木巫师尖顶与室内半砖旋梯。',
    keywords: [
      '法师塔', '附魔塔', '魔法塔', '尖顶塔', '奇幻', '图书馆', '高塔',
      'wizard', 'mage', 'enchanting', 'tower', 'spire', 'fantasy', 'library',
    ],
    caveat: '正门朝局部低 Z，二层书房（y=7）内部宽敞明亮非常适合摆附魔台与一圈书架；高 19 格建议随身带泥土脚手架施工。',
    size: [11, 19, 11],
  }, ({ fill, set }) => {
    // Octagonal deepslate & stone-brick base + shaft (y=0..6)
    for (let z = 1; z <= 9; z++) for (let x = 1; x <= 9; x++) {
      const dx = Math.abs(x - 5);
      const dz = Math.abs(z - 5);
      const r = Math.max(dx, dz);
      const d = dx + dz;
      if (r <= 3 && d <= 5) set('deepslate_bricks', x, 0, z);
      if ((r === 3 && d <= 5) || (d === 5 && r <= 3)) {
        for (let y = 1; y <= 6; y++) {
          set(y <= 2 || y === 6 ? 'deepslate_bricks' : 'stone_bricks', x, y, z);
        }
      }
    }

    // Cantilevered upper enchanting study (y=7..11, wider 9x9 octagon!)
    for (let z = 1; z <= 9; z++) for (let x = 1; x <= 9; x++) {
      const dx = Math.abs(x - 5);
      const dz = Math.abs(z - 5);
      const r = Math.max(dx, dz);
      const d = dx + dz;
      if (r <= 4 && d <= 6) {
        set('spruce_planks', x, 7, z);
        if (r === 4 || d === 6) {
          set('deepslate_bricks', x, 7, z);
          const isCorner = (dx === 4 && dz === 2) || (dz === 4 && dx === 2) || (dx === 3 && dz === 3);
          for (let y = 8; y <= 11; y++) {
            if (isCorner) set('stripped_dark_oak_log', x, y, z);
            else if (y === 11) set('stripped_dark_oak_log', x, y, z);
            else if ((dx === 0 || dz === 0) && (y === 9 || y === 10)) set('purple_stained_glass', x, y, z);
            else set('white_terracotta', x, y, z);
          }
        }
      }
    }
    // Ceiling under spire at y=12
    for (let z = 2; z <= 8; z++) for (let x = 2; x <= 8; x++) {
      if (Math.abs(x - 5) + Math.abs(z - 5) <= 5) set('dark_oak_planks', x, 12, z);
    }

    // Dramatic steep purple-terracotta & dark-oak wizard witch-hat spire (y=12..18)
    const spireLayers: Array<[number, number, number, string]> = [
      [12, 5, 7, 'dark_oak_planks'],
      [13, 4, 6, 'purple_terracotta'],
      [14, 3, 5, 'purple_terracotta'],
      [15, 3, 4, 'dark_oak_planks'],
      [16, 2, 3, 'purple_terracotta'],
      [17, 1, 2, 'purple_terracotta'],
      [18, 0, 0, 'lantern'],
    ];
    for (const [y, maxR, maxD, mat] of spireLayers) {
      for (let z = 0; z < 11; z++) for (let x = 0; x < 11; x++) {
        const dx = Math.abs(x - 5);
        const dz = Math.abs(z - 5);
        const r = Math.max(dx, dz);
        const d = dx + dz;
        if (y === 12) {
          if (r === 5 && d <= 7) set(`dark_oak_slab${SLAB_BOT}`, x, y, z);
          else if (r === 4 && d <= 6) set(mat, x, y, z);
        } else if (r <= maxR && d <= maxD) {
          if (y >= 17 || r === maxR || d === maxD) set(mat, x, y, z);
        }
      }
    }
    set('deepslate_brick_wall', 5, 17, 5);
    set('lantern', 5, 18, 5);

    // Doorway (z=2, x=5, y=1..3) + lower windows + dark oak door
    fill('deepslate_bricks', 4, 0, 1, 6, 0, 1);
    fill('structure_void', 5, 1, 2, 5, 3, 2);
    set('deepslate_bricks', 5, 3, 2);
    setDoor(set, 'dark_oak', 5, 1, 2, 'south');
    set('lantern', 4, 3, 1);
    set('lantern', 6, 3, 1);
    for (const y of [3, 4]) {
      set('glass', 5, y, 8);
      set('glass', 2, y, 5);
      set('glass', 8, y, 5);
    }

    // Inner spiral slab staircase from ground (y=1) to study (y=7)
    const ring: Array<[number, number]> = [
      [6, 3], [7, 4], [7, 5], [7, 6], [6, 7], [5, 7], [4, 7], [3, 6], [3, 5], [3, 4], [4, 3], [5, 3],
    ];
    for (let step = 1; step <= 13; step++) {
      const [x, z] = ring[(step - 1) % ring.length];
      const y = Math.ceil(step / 2);
      set(step % 2 === 1 ? `spruce_slab${SLAB_BOT}` : 'spruce_planks', x, y, z);
    }
    set('structure_void', 4, 7, 3);
    set('structure_void', 5, 7, 3);
    set('structure_void', 6, 7, 3);

    // Hanging lanterns inside ground hall & upper enchanting room
    set(LANTERN_HANG, 5, 6, 5);
    set(LANTERN_HANG, 5, 11, 5);

    // 1F Alchemy/Workbench center (clear of outer spiral stair) & 2F Mage Study bedroom + bookshelves
    set('crafting_table', 5, 1, 5);
    set(chestState('north'), 4, 1, 5);
    set(barrelState('north'), 6, 1, 5);
    set(furnaceState('north'), 5, 1, 6);
    set('bookshelf', 4, 8, 8);
    set('bookshelf', 5, 8, 8);
    set('bookshelf', 6, 8, 8);
    set('bookshelf', 4, 9, 8);
    set('bookshelf', 6, 9, 8);
    set('bookshelf', 3, 8, 7);
    set('bookshelf', 7, 8, 7);
    setBed(set, 'purple', 7, 8, 5, 'south');
    set(chestState('east'), 3, 8, 5);
    fill('purple_carpet', 4, 8, 4, 6, 8, 6);
  }),

  blueprint({
    id: 'oriental-pavilion',
    name: '中式飞檐八角亭',
    category: '东方奇幻',
    description: '古典中式园林飞檐八角凉亭：石砖台阶高台、朱红陶瓦与深色原木立柱、四向通透敞廊、双层翘角檐顶与挂灯宝顶。',
    keywords: [
      '中式', '凉亭', '八角亭', '飞檐', '园林', '亭子', '东方', '古风',
      'pavilion', 'gazebo', 'oriental', 'chinese', 'pagoda', 'garden',
    ],
    caveat: '四向对称通透，局部 Y=0..1 为抬升石台与四面石阶。适合建在湖边、山顶、花园中心或城堡庭院中。',
    size: [11, 10, 11],
  }, ({ fill, set }) => {
    // Raised octagonal stone dais (y=0..1) + 4 cardinal step approaches
    for (let z = 1; z <= 9; z++) for (let x = 1; x <= 9; x++) {
      const dx = Math.abs(x - 5);
      const dz = Math.abs(z - 5);
      const r = Math.max(dx, dz);
      const d = dx + dz;
      if (r <= 4 && d <= 6) set('stone_bricks', x, 0, z);
      if (r <= 3 && d <= 5) set('polished_andesite', x, 1, z);
    }
    // 4 cardinal stone slab steps leading onto dais
    for (const [x, z] of [[5, 0], [5, 10], [0, 5], [10, 5]]) {
      set('stone_bricks', x, 0, z);
    }
    for (const [x, z] of [[5, 1], [5, 9], [1, 5], [9, 5]]) {
      set(`stone_brick_slab${SLAB_BOT}`, x, 1, z);
    }

    // 4 cardinal red-terracotta/dark-oak corner columns + low balustrade railings
    for (const [x, z] of [[3, 2], [7, 2], [3, 8], [7, 8], [2, 3], [2, 7], [8, 3], [8, 7]]) {
      fill('red_terracotta', x, 2, z, x, 5, z);
    }
    // Railings on diagonals leaving all 4 cardinal entrances wide open
    for (const [x, z] of [[2, 2], [8, 2], [2, 8], [8, 8]]) {
      set('dark_oak_fence', x, 2, z);
    }
    for (const [x, z] of [[4, 2], [6, 2], [4, 8], [6, 8], [2, 4], [2, 6], [8, 4], [8, 6]]) {
      set('dark_oak_planks', x, 5, z);
    }

    // Lower upturned eaves tier (y=5..6)
    for (let z = 0; z < 11; z++) for (let x = 0; x < 11; x++) {
      const dx = Math.abs(x - 5);
      const dz = Math.abs(z - 5);
      const r = Math.max(dx, dz);
      const d = dx + dz;
      if (r === 5 && d <= 7) {
        // Upturned flying corners!
        const corner = dx >= 2 && dz >= 2;
        set(corner ? 'dark_oak_planks' : `dark_oak_slab${SLAB_BOT}`, x, corner ? 6 : 5, z);
      } else if (r === 4 && d <= 6) {
        set('dark_oak_planks', x, 6, z);
      } else if (r <= 3 && d <= 5) {
        set('spruce_planks', x, 6, z);
      }
    }

    // Upper clerestory drum & second upturned roof tier (y=7..9)
    for (let z = 2; z <= 8; z++) for (let x = 2; x <= 8; x++) {
      const dx = Math.abs(x - 5);
      const dz = Math.abs(z - 5);
      const r = Math.max(dx, dz);
      const d = dx + dz;
      if (r === 2 && d <= 3) set('red_terracotta', x, 7, z);
      if (r === 3 && d <= 4) set(`dark_oak_slab${SLAB_BOT}`, x, 8, z);
      if (r <= 2 && d <= 3) set('dark_oak_planks', x, 8, z);
      if (r <= 1 && d <= 1) set('dark_oak_planks', x, 9, z);
    }
    // Ridge finial lantern & hanging lanterns under eaves + center
    set('lantern', 5, 9, 5);
    set(LANTERN_HANG, 5, 5, 5);
    for (const [x, z] of [[2, 2], [8, 2], [2, 8], [8, 8]]) {
      set(LANTERN_HANG, x, 5, z);
    }
  }),

  blueprint({
    id: 'cherry-teahouse',
    name: '樱花庭院茶屋',
    category: '东方奇幻',
    description: '和风/东方庭院樱花茶屋：抬升深色木缘廊、白陶瓦格子障子墙、樱花木装饰梁、双坡微翘深色瓦顶与庭院灯笼。',
    keywords: [
      '茶屋', '樱花', '日式', '和风', '东方', '住宅', '庭院', '雅居',
      'teahouse', 'cherry', 'japanese', 'eastern', 'house', 'garden', 'zen',
    ],
    caveat: '正面缘廊朝局部低 Z（北侧），占地 13×11、高 10 格。若周边没有樱花木，可用 replace_material 把 cherry_planks 一键换为 birch_planks 或 oak_planks。',
    size: [13, 10, 11],
  }, ({ fill, set }) => {
    // Stone base + raised dark-oak engawa veranda (y=0..1)
    fill('stone_bricks', 1, 0, 1, 11, 0, 9);
    fill('dark_oak_planks', 1, 1, 1, 11, 1, 9);
    fill('cherry_planks', 3, 1, 3, 9, 1, 8);
    // Front veranda entry step
    fill(`stone_brick_slab${SLAB_BOT}`, 5, 0, 0, 7, 0, 0);
    fill(`dark_oak_slab${SLAB_BOT}`, 5, 1, 1, 7, 1, 1);

    // Veranda corner posts & open front railing
    for (const x of [1, 4, 8, 11]) {
      fill('stripped_dark_oak_log', x, 2, 1, x, 5, 1);
    }
    fill('dark_oak_fence', 2, 2, 1, 3, 2, 1);
    fill('dark_oak_fence', 9, 2, 1, 10, 2, 1);

    // Main shoji-style walls (x=2..10, z=3..9, y=2..5)
    for (const z of [3, 9]) {
      fill('white_terracotta', 2, 2, z, 10, 5, z);
      for (const x of [2, 5, 7, 10]) fill('stripped_dark_oak_log', x, 2, z, x, 5, z);
      fill('cherry_planks', 2, 5, z, 10, 5, z);
    }
    for (const x of [2, 10]) {
      fill('white_terracotta', x, 2, 4, x, 5, 8);
      fill('stripped_dark_oak_log', x, 2, 6, x, 5, 6);
      fill('cherry_planks', x, 5, 4, x, 5, 8);
      fill('white_stained_glass', x, 3, 4, x, 4, 5);
      fill('white_stained_glass', x, 3, 7, x, 4, 8);
    }

    // Wide sliding-door opening (z=3, x=5..7, y=2..4) with cherry door + front/rear shoji windows
    fill('structure_void', 5, 2, 3, 7, 4, 3);
    fill('stripped_dark_oak_log', 5, 2, 3, 5, 3, 3);
    fill('stripped_dark_oak_log', 7, 2, 3, 7, 3, 3);
    set('cherry_planks', 6, 4, 3);
    setDoor(set, 'cherry', 6, 2, 3, 'south');
    fill('white_stained_glass', 3, 3, 3, 4, 4, 3);
    fill('white_stained_glass', 8, 3, 3, 9, 4, 3);
    fill('white_stained_glass', 4, 3, 9, 8, 4, 9);

    // Sweeping wide-eave gable roof (along Z: 0..10) with cherry trim
    const profile = [5, 6, 6, 7, 8, 9, 8, 7, 6, 6, 5];
    for (let z = 0; z <= 10; z++) {
      const y = profile[z];
      fill('dark_oak_planks', 0, y, z, 12, y, z);
      if (z === 0 || z === 10) {
        // Gentle upturned corner eaves
        set('cherry_planks', 0, y + 1, z);
        set('cherry_planks', 12, y + 1, z);
      }
      set('cherry_planks', 0, y, z);
      set('cherry_planks', 12, y, z);
    }
    // Gable wall infill on x=2 and x=10
    for (const x of [2, 10]) {
      fill('white_terracotta', x, 6, 3, x, 6, 7);
      fill('white_terracotta', x, 7, 4, x, 7, 6);
      set('cherry_planks', x, 8, 5);
    }
    // Ceiling & lanterns
    fill('cherry_planks', 3, 6, 4, 9, 6, 8);
    set(LANTERN_HANG, 6, 5, 6);
    set(LANTERN_HANG, 4, 4, 1);
    set(LANTERN_HANG, 8, 4, 1);

    // Cozy tatami tea-room interior (y=2 on floor y=1): tea table, futon bed, storage & workstation
    fill('white_carpet', 5, 2, 5, 7, 2, 7);
    set(`dark_oak_slab${SLAB_BOT}`, 6, 2, 6);
    set('crafting_table', 3, 2, 4);
    set(furnaceState('east'), 3, 2, 5);
    set(barrelState('east'), 3, 2, 6);
    set(chestState('east'), 3, 2, 7);
    set('bookshelf', 3, 2, 8);
    setBed(set, 'white', 9, 2, 7, 'south');
    set(barrelState('west'), 9, 2, 6);
    set('flower_pot', 9, 3, 6);
  }),

  blueprint({
    id: 'courtyard-well-plaza',
    name: '石砌水井中心广场',
    category: '园林地标',
    description: '对称中世纪城镇/城堡中心广场：石砖与磨制安山岩放射状铺装、带瓦顶石砌许愿井、四角路灯柱、长椅与花坛。',
    keywords: [
      '广场', '水井', '喷泉', '庭院', '中心', '街心', '花园', '地标', '城堡',
      'plaza', 'square', 'well', 'fountain', 'courtyard', 'landmark', 'garden',
    ],
    caveat: '13×13 对称铺装，四向完全开放可衔接主堡、铁匠铺、旅舍与城门；水井内不预放液体避免外溢，完工后可自行倒一桶水。',
    size: [13, 7, 13],
  }, ({ fill, set }) => {
    // Patterned radial stone-brick & polished-andesite plaza paving (y=0)
    fill('stone_bricks', 0, 0, 0, 12, 0, 12);
    fill('cobblestone', 1, 0, 1, 11, 0, 11);
    fill('polished_andesite', 5, 0, 0, 7, 0, 12);
    fill('polished_andesite', 0, 0, 5, 12, 0, 7);
    fill('stone_bricks', 4, 0, 4, 8, 0, 8);

    // 4 corner planter beds & stone benches
    for (const [cx, cz] of [[1, 1], [10, 1], [1, 10], [10, 10]]) {
      fill('dirt', cx, 0, cz, cx + 1, 0, cz + 1);
      fill('stone_brick_wall', cx, 1, cz, cx, 1, cz);
    }
    // 4 corner lantern lampposts
    for (const [lx, lz] of [[2, 2], [10, 2], [2, 10], [10, 10]]) {
      set('stone_bricks', lx, 1, lz);
      fill('spruce_fence', lx, 2, lz, lx, 3, lz);
      set('lantern', lx, 4, lz);
    }
    // 4 low stone benches facing the central well
    for (const [bx, bz] of [[6, 2], [6, 10], [2, 6], [10, 6]]) {
      set(`spruce_slab${SLAB_BOT}`, bx, 1, bz);
    }

    // Central roofed cobblestone & stone-brick wishing well (x=5..7, z=5..7)
    fill('stone_bricks', 5, 1, 5, 7, 1, 7);
    set('structure_void', 6, 1, 6);
    for (const [px, pz] of [[5, 5], [7, 5], [5, 7], [7, 7]]) {
      fill('oak_fence', px, 2, pz, px, 3, pz);
    }
    // Pitched well canopy roof (y=4..6)
    fill('dark_oak_planks', 4, 4, 4, 8, 4, 8);
    fill('spruce_planks', 5, 5, 5, 7, 5, 7);
    set('dark_oak_planks', 6, 6, 6);
    set(LANTERN_HANG, 6, 3, 6);
  }),

  blueprint({
    id: 'nordic-longhouse',
    name: '北欧长屋大厅',
    category: '住宅大厅',
    description: '气势恢宏的北欧维京长屋大厅：石砌地基、高耸云杉与深色橡木人字大坡顶、交叉脊梁、采光高窗、中央火塘烟囱与庄重门廊。',
    keywords: [
      '长屋', '北欧', '维京', '大厅', '木屋', '议事厅', '住宅', '基地',
      'longhouse', 'nordic', 'viking', 'hall', 'lodge', 'house', 'great-hall',
    ],
    caveat: '主门廊朝局部低 X（西侧），东西向长 17 格、高 11 格。中央大厅完全通透，适合布置长桌、壁炉与储物墙。',
    size: [17, 11, 11],
  }, ({ fill, set }) => {
    // Raised stone foundation & spruce great-hall floor
    fill('cobblestone', 2, 0, 1, 15, 0, 9);
    fill('stone_bricks', 2, 0, 1, 15, 0, 1);
    fill('stone_bricks', 2, 0, 9, 15, 0, 9);
    fill('spruce_planks', 3, 0, 2, 14, 0, 8);
    fill('stone_bricks', 0, 0, 4, 1, 0, 6);

    // Side & end walls (x=2..15, z=2..8, y=1..4)
    for (const z of [2, 8]) {
      fill('stone_bricks', 2, 1, z, 15, 1, z);
      fill('spruce_planks', 2, 2, z, 15, 4, z);
      for (const x of [2, 6, 11, 15]) fill('stripped_spruce_log', x, 1, z, x, 5, z);
      for (const x of [4, 8, 9, 13]) fill('glass', x, 2, z, x, 3, z);
    }
    for (const x of [2, 15]) {
      fill('stone_bricks', x, 1, 2, x, 1, 8);
      fill('spruce_planks', x, 2, 2, x, 4, 8);
      fill('white_terracotta', x, 5, 3, x, 5, 7);
      fill('white_terracotta', x, 6, 3, x, 6, 7);
      fill('white_terracotta', x, 7, 4, x, 7, 6);
      fill('glass', x, 6, 5, x, 7, 5);
    }

    // Grand west front entrance (x=2, z=4..6, y=1..3) with spruce door + carved front porch (x=0..1)
    fill('structure_void', 2, 1, 4, 2, 3, 6);
    fill('stripped_spruce_log', 2, 1, 4, 2, 2, 4);
    fill('stripped_spruce_log', 2, 1, 6, 2, 2, 6);
    set('stripped_spruce_log', 2, 3, 5);
    setDoor(set, 'spruce', 2, 1, 5, 'east');
    for (const z of [3, 7]) {
      fill('stripped_spruce_log', 0, 1, z, 0, 4, z);
    }
    fill('dark_oak_planks', 0, 5, 3, 1, 5, 7);
    fill('spruce_planks', 0, 6, 4, 1, 6, 6);
    set('lantern', 0, 6, 3);
    set('lantern', 0, 6, 7);

    // Soaring A-frame steep timber roof (along Z: 0..10, sweeping y=4..9 + crossed gable finials at y=10)
    const roofY = [4, 5, 6, 7, 8, 9, 8, 7, 6, 5, 4];
    for (let z = 0; z <= 10; z++) {
      const y = roofY[z];
      const trim = z === 0 || z === 10 || z === 5;
      fill(trim ? 'dark_oak_planks' : 'spruce_planks', 1, y, z, 16, y, z);
      set('dark_oak_planks', 1, y, z);
      set('dark_oak_planks', 16, y, z);
    }
    // Viking crossed ridge beams on both gables (y=10)
    for (const x of [1, 16]) {
      set('stripped_dark_oak_log', x, 10, 4);
      set('stripped_dark_oak_log', x, 10, 6);
    }

    // Central stone hearth & smoke chimney rising cleanly at x=8..9, z=5
    fill('cobblestone', 8, 0, 4, 9, 0, 6);
    set('campfire', 8, 1, 5);
    fill('stone_bricks', 8, 7, 5, 9, 10, 5);
    // Interior timber rafters & hanging lanterns
    for (const x of [5, 12]) {
      fill('stripped_spruce_log', x, 5, 3, x, 5, 7);
      set(LANTERN_HANG, x, 4, 5);
    }

    // Great-Hall Viking furnishings: dining benches by hearth, workstations, storage & east sleeping quarters
    for (const x of [7, 8, 9]) {
      set(`spruce_slab${SLAB_BOT}`, x, 1, 3);
      set(`spruce_slab${SLAB_BOT}`, x, 1, 7);
    }
    set('crafting_table', 4, 1, 3);
    set(furnaceState('south'), 5, 1, 3);
    set(chestState('north'), 4, 1, 7);
    set(barrelState('north'), 5, 1, 7);
    setBed(set, 'red', 13, 1, 5, 'east');
    set(barrelState('west'), 14, 1, 4);
    set(chestState('west'), 14, 1, 6);
    set('bookshelf', 14, 1, 3);
    set('bookshelf', 14, 1, 7);
    fill('red_carpet', 11, 1, 4, 12, 1, 6);
  }),

  blueprint({
    id: 'terraced-rice-paddy',
    name: '双层梯田灌溉稻田',
    category: '园林地标',
    description: '两级阶梯式中式水田/小麦稻田：防漏石砌田埂、上下双渠灌溉（全覆盖不旱地）、中轴木板步道与台阶、围栏防踩与夜间照明，附堆肥桶与收储木桶。',
    keywords: [
      '稻田', '梯田', '农田', '麦田', '水田', '耕地', '灌溉', '田园', '农业',
      'paddy', 'rice', 'farm', 'wheat', 'terrace', 'agriculture', 'field',
    ],
    caveat: '入口栅栏门朝局部低 Z；施工需备圆石、泥土、锄头、水桶、小麦种子与橡木栅栏；若想自定义尺寸/作物也可用 mc_blueprint {"plan":{"kind":"paddy",...}} 现算。',
    size: [11, 5, 11],
  }, ({ fill, set }) => {
    const midX = 5;
    const splitZ = 5;
    for (let z = 0; z < 11; z++) {
      const upper = z > splitZ;
      const ty = upper ? 2 : 1;
      for (let x = 0; x < 11; x++) {
        const outer = x === 0 || x === 10 || z === 0 || z === 10;
        const corner = (x === 0 || x === 10) && (z === 0 || z === 10);
        const divider = z === splitZ;
        for (let by = 0; by < ty; by++) {
          set(outer || divider ? 'cobblestone' : 'dirt', x, by, z);
        }
        if (outer || divider) {
          set(corner ? 'oak_log[axis=y]' : 'cobblestone', x, ty, z);
          if (outer) {
            if (z === 0 && x === midX) {
              set('oak_fence_gate[facing=north,in_wall=false,open=false,powered=false]', x, ty + 1, z);
            } else {
              set('oak_fence', x, ty + 1, z);
            }
            if (corner || (z === 0 && (x === midX - 1 || x === midX + 1))) {
              set('torch', x, ty + 2, z);
            }
          } else {
            set(
              x === midX ? 'cobblestone_stairs[facing=south,half=bottom,shape=straight,waterlogged=false]' : 'cobblestone',
              x, 2, z,
            );
          }
          continue;
        }
        if (!upper && z === 1 && x === 1) {
          set('oak_planks', x, ty, z);
          set('composter[level=0]', x, ty + 1, z);
        } else if (!upper && z === 1 && x === 9) {
          set('oak_planks', x, ty, z);
          set(barrelState('up'), x, ty + 1, z);
        } else if (x === midX) {
          const isBridge = z === 1 || z === 4 || z === 6 || z === 8;
          set(isBridge ? 'oak_planks' : 'water[level=0]', x, ty, z);
        } else {
          set('farmland[moisture=0]', x, ty, z);
          set('wheat[age=0]', x, ty + 1, z);
        }
      }
    }
  }),

  blueprint({
    id: 'lantern-stone-road-segment',
    name: '石板灯廊道路标准段',
    category: '园林地标',
    description: '宽 5 格（净行道 3 格）中世纪石板路标准段：圆石与石砖混铺、原木灯柱与悬挂灯笼拱门，适合连接城堡、八角亭与农田区。',
    keywords: [
      '道路', '石板路', '大道', '路灯', '连廊', '基建', '街区', '连通',
      'road', 'street', 'avenue', 'path', 'lantern', 'walkway',
    ],
    caveat: '沿 X 轴延伸 11 格，可多段拼接；若需按真实坡度自动连接任意两点或两座既有蓝图，优先用 mc_blueprint {"plan":{"kind":"road","from":...,"to":...}}。',
    size: [11, 5, 5],
  }, ({ fill, set }) => {
    for (let x = 0; x < 11; x++) {
      set('stone_bricks', x, 0, 0);
      set('stone_bricks', x, 0, 4);
      for (let z = 1; z <= 3; z++) {
        set((x + z) % 2 === 0 ? 'cobblestone' : 'polished_andesite', x, 0, z);
      }
    }
    for (const x of [2, 8]) {
      for (const z of [0, 4]) {
        set('oak_log[axis=y]', x, 1, z);
        set('oak_fence', x, 2, z);
        set('oak_fence', x, 3, z);
      }
      fill('spruce_planks', x, 4, 0, x, 4, 4);
      set(LANTERN_HANG, x, 3, 2);
    }
    set('cobblestone_wall', 5, 1, 0);
    set('torch', 5, 2, 0);
    set('cobblestone_wall', 5, 1, 4);
    set('torch', 5, 2, 4);
  }),
];
