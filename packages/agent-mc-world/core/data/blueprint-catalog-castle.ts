import {
  barrelState,
  blueprint,
  chestState,
  furnaceState,
  ladderState,
  setBed,
  setDoor,
  type OriginalBlueprintAsset,
} from './blueprint-catalog-builder.ts';

const SLAB_BOT = '[type=bottom,waterlogged=false]';
const LANTERN_HANG = 'lantern[hanging=true,waterlogged=false]';

export const castleBlueprints: readonly OriginalBlueprintAsset[] = [
  blueprint({
    id: 'stone-castle-keep',
    name: '石砌城堡主堡',
    category: '城堡防御',
    description: '经典中世纪圆石与石砖双层城堡主堡：四角加高角楼配雉堞女墙、内凹箭窗立面、带木门拱门门廊、室内贯通二层至屋顶双段木梯，以及配齐床、箱子、木桶、工作台、熔炉、书架与地毯的拎包入住室内硬装。',
    keywords: [
      '城堡', '堡垒', '主堡', '要塞', '石堡', '中世纪', '防御', '建筑群',
      'castle', 'keep', 'fortress', 'citadel', 'medieval', 'stronghold',
    ],
    caveat: '主入口朝局部低 Z（北侧），占地 13×13、高 13 格。主材为圆石/石砖/云杉木，可用 replace_material 一键切换木种或石材；支持与 castle-wall-segment、castle-gatehouse 拼成城堡群。',
    size: [13, 13, 13],
  }, ({ fill, set }) => {
    // Ground foundation & cobblestone/stone-brick floor
    fill('cobblestone', 1, 0, 1, 11, 0, 11);
    fill('stone_bricks', 2, 0, 2, 10, 0, 10);
    fill('spruce_planks', 3, 0, 3, 9, 0, 9);
    // Corner buttress bases (3x3 turrets extending to outer 0..12 corners)
    for (const [bx, bz] of [[0, 0], [10, 0], [0, 10], [10, 10]]) {
      fill('cobblestone', bx, 0, bz, bx + 2, 0, bz + 2);
    }
    // Front entrance stone apron
    fill('stone_bricks', 5, 0, 0, 7, 0, 1);

    // Main recessed curtain walls (y=1..8) between corner turrets
    for (let y = 1; y <= 8; y++) {
      const mat = y === 1 || y === 5 || y === 8 ? 'stone_bricks' : 'cobblestone';
      fill(mat, 3, y, 1, 9, y, 1);
      fill(mat, 3, y, 11, 9, y, 11);
      fill(mat, 1, y, 3, 1, y, 9);
      fill(mat, 11, y, 3, 11, y, 9);
    }
    // Timber belt courses & vertical pilasters for facade depth
    for (const x of [4, 8]) {
      fill('stripped_spruce_log', x, 1, 1, x, 8, 1);
      fill('stripped_spruce_log', x, 1, 11, x, 8, 11);
    }
    for (const z of [4, 8]) {
      fill('stripped_spruce_log', 1, 1, z, 1, 8, z);
      fill('stripped_spruce_log', 11, 1, z, 11, 8, z);
    }

    // Four 3x3 corner turrets (y=1..11) with crenellations at y=12
    for (const [bx, bz] of [[0, 0], [10, 0], [0, 10], [10, 10]]) {
      for (let y = 1; y <= 10; y++) {
        const outerMat = y % 3 === 1 ? 'stone_bricks' : 'cobblestone';
        fill(outerMat, bx, y, bz, bx + 2, y, bz + 2);
        if (y <= 9) set('structure_void', bx + 1, y, bz + 1);
      }
      // Flared turret crown & parapet
      fill('stone_bricks', bx, 11, bz, bx + 2, 11, bz + 2);
      set('spruce_planks', bx + 1, 10, bz + 1);
      set('structure_void', bx + 1, 11, bz + 1);
      // Corner merlons at y=12
      set('stone_bricks', bx, 12, bz);
      set('stone_bricks', bx + 2, 12, bz);
      set('stone_bricks', bx, 12, bz + 2);
      set('stone_bricks', bx + 2, 12, bz + 2);
      set('lantern', bx + 1, 11, bz + 1);
      // Narrow turret arrow-slit windows
      const outX = bx === 0 ? 0 : 12;
      const outZ = bz === 0 ? 0 : 12;
      fill('glass', outX, 3, bz + 1, outX, 4, bz + 1);
      fill('glass', outX, 7, bz + 1, outX, 8, bz + 1);
      fill('glass', bx + 1, 3, outZ, bx + 1, 4, outZ);
      fill('glass', bx + 1, 7, outZ, bx + 1, 8, outZ);
    }

    // Main wall windows (arrow-slit & hall glass bays)
    for (const y of [2, 3, 6, 7]) {
      set('glass', 6, y, 11);
      set('glass', 1, y, 6);
      set('glass', 11, y, 6);
    }
    fill('glass', 5, 6, 1, 7, 7, 1);
    set('stone_bricks', 6, 6, 1);

    // Grand arched front entrance (z=1, x=5..7) with fortified spruce door & stone jambs
    fill('structure_void', 5, 1, 1, 7, 3, 1);
    fill('stone_bricks', 5, 1, 1, 5, 2, 1);
    fill('stone_bricks', 7, 1, 1, 7, 2, 1);
    set('stone_bricks', 6, 3, 1);
    setDoor(set, 'spruce', 6, 1, 1, 'south');
    set('stone_brick_wall', 5, 3, 0);
    set('stone_brick_wall', 7, 3, 0);
    fill('stone_bricks', 4, 1, 0, 4, 4, 0);
    fill('stone_bricks', 8, 1, 0, 8, 4, 0);
    fill('stone_bricks', 4, 4, 0, 8, 4, 0);
    set('lantern', 4, 5, 0);
    set('lantern', 8, 5, 0);

    // Second-story interior floor (y=5) & roof deck (y=9)
    fill('spruce_planks', 2, 5, 2, 10, 5, 10);
    fill('stone_bricks', 2, 9, 2, 10, 9, 10);
    fill('spruce_planks', 3, 9, 3, 9, 9, 9);

    // Main wall battlements / crenellations (y=9..10)
    for (const x of [3, 5, 7, 9]) {
      set('stone_bricks', x, 9, 1);
      set('stone_bricks', x, 10, 1);
      set('stone_bricks', x, 9, 11);
      set('stone_bricks', x, 10, 11);
    }
    for (const x of [4, 6, 8]) {
      set(`stone_brick_slab${SLAB_BOT}`, x, 9, 1);
      set(`stone_brick_slab${SLAB_BOT}`, x, 9, 11);
    }
    for (const z of [3, 5, 7, 9]) {
      set('stone_bricks', 1, 9, z);
      set('stone_bricks', 1, 10, z);
      set('stone_bricks', 11, 9, z);
      set('stone_bricks', 11, 10, z);
    }
    for (const z of [4, 6, 8]) {
      set(`stone_brick_slab${SLAB_BOT}`, 1, 9, z);
      set(`stone_brick_slab${SLAB_BOT}`, 11, 9, z);
    }

    // Walkable interior wooden staircase (ground y=0 -> 2nd floor y=5 -> roof y=9) along west/south interior walls
    // Leave clean 3-block headroom stairwell cutouts at y=5 and y=9
    fill('structure_void', 2, 5, 3, 3, 5, 9);
    const stair1: Array<[number, number, number, boolean]> = [
      [2, 1, 4, true], [2, 1, 5, false],
      [2, 2, 6, true], [2, 2, 7, false],
      [2, 3, 8, true], [2, 3, 9, false],
      [3, 4, 9, true], [4, 4, 9, false],
      [5, 5, 9, true],
    ];
    for (const [x, y, z, slab] of stair1) {
      set(slab ? `spruce_slab${SLAB_BOT}` : 'spruce_planks', x, y, z);
    }
    // Second flight (2nd floor y=5 -> roof y=9) along east interior wall
    fill('structure_void', 9, 9, 3, 10, 9, 9);
    const stair2: Array<[number, number, number, boolean]> = [
      [10, 6, 8, true], [10, 6, 7, false],
      [10, 7, 6, true], [10, 7, 5, false],
      [10, 8, 4, true], [10, 8, 3, false],
      [9, 9, 3, true],
    ];
    for (const [x, y, z, slab] of stair2) {
      set(slab ? `spruce_slab${SLAB_BOT}` : 'spruce_planks', x, y, z);
    }

    // Interior warm lighting (hanging lanterns under ceilings + roof lanterns)
    set(LANTERN_HANG, 6, 4, 6);
    set(LANTERN_HANG, 6, 8, 6);
    set('lantern', 6, 10, 2);
    set('lantern', 6, 10, 10);

    // 1F Great Hall furnishings: east workstations/storage (separated chests so zero auto-merge), south study, red carpet runner
    set('crafting_table', 10, 1, 3);
    set(furnaceState('west'), 10, 1, 4);
    set(furnaceState('west'), 10, 1, 5);
    set(chestState('west'), 10, 1, 6);
    set(barrelState('west'), 10, 1, 7);
    set(chestState('west'), 10, 1, 8);
    set('bookshelf', 8, 1, 10);
    set('bookshelf', 9, 1, 10);
    set(barrelState('north'), 7, 1, 10);
    fill('red_carpet', 5, 1, 3, 7, 1, 8);

    // 2F Lord's Bedroom & Study (y=6 on floor y=5; clear of west landing z=9 and east stair x=10)
    setBed(set, 'red', 4, 6, 3, 'north');
    set(barrelState('south'), 3, 6, 2);
    set('lantern', 3, 7, 2);
    set(chestState('south'), 5, 6, 2);
    set('bookshelf', 7, 6, 2);
    set('bookshelf', 8, 6, 2);
    set('flower_pot', 7, 7, 2);
    fill('red_carpet', 4, 6, 4, 6, 6, 6);
  }),

  blueprint({
    id: 'castle-gatehouse',
    name: '城堡箭楼大门',
    category: '城堡防御',
    description: '双侧防卫箭楼夹峙中央 5 格宽、4 格高通畅拱门，门顶悬木栅吊闸、二层贯通卫兵廊道与雉堞女墙。',
    keywords: [
      '城堡', '城门', '箭楼', '大门', '关卡', '防御', '门楼',
      'castle', 'gatehouse', 'gate', 'archway', 'fortress', 'entrance',
    ],
    caveat: '门洞沿南北（Z 轴）贯通，宽 5 格高 4 格可骑马通过；东西两侧高 5 格处预留接口可直接衔接 castle-wall-segment。',
    size: [13, 11, 9],
  }, ({ fill, set }) => {
    // Stone road paving through central passage + twin tower footprints
    fill('stone_bricks', 0, 0, 1, 3, 0, 7);
    fill('stone_bricks', 9, 0, 1, 12, 0, 7);
    fill('cobblestone', 4, 0, 0, 8, 0, 8);
    fill('polished_andesite', 5, 0, 0, 7, 0, 8);

    // Twin flank guard towers (x=0..3 and x=9..12, z=1..7, y=1..9)
    for (const bx of [0, 9]) {
      for (let y = 1; y <= 8; y++) {
        const mat = y === 1 || y === 5 || y === 8 ? 'stone_bricks' : 'cobblestone';
        fill(mat, bx, y, 1, bx + 3, y, 7);
        fill('structure_void', bx + 1, y, 2, bx + 2, y, 6);
      }
      // Buttress corner logs/stone pillars
      for (const z of [1, 7]) {
        fill('stone_bricks', bx, 1, z, bx, 9, z);
        fill('stone_bricks', bx + 3, 1, z, bx + 3, 9, z);
      }
      // Interior floor & roof deck
      fill('spruce_planks', bx + 1, 5, 2, bx + 2, 5, 6);
      fill('stone_bricks', bx, 9, 1, bx + 3, 9, 7);
      fill('spruce_planks', bx + 1, 9, 2, bx + 2, 9, 6);
      // Crenellations y=10
      for (const x of [bx, bx + 3]) for (const z of [1, 4, 7]) set('stone_bricks', x, 10, z);
      set('stone_bricks', bx + 1, 10, 1);
      set('stone_bricks', bx + 2, 10, 7);
      // Tower arrow-slit windows
      for (const z of [1, 7]) fill('glass', bx + 1, 6, z, bx + 2, 7, z);
      const outerX = bx === 0 ? 0 : 12;
      fill('glass', outerX, 2, 4, outerX, 3, 4);
      fill('glass', outerX, 6, 4, outerX, 7, 4);
      // Tower inner doorways to central passage & upper guardroom
      const innerX = bx === 0 ? 3 : 9;
      fill('structure_void', innerX, 1, 4, innerX, 3, 4);
      fill('structure_void', innerX, 6, 4, innerX, 8, 4);
    }

    // Elevated central gatehouse bridge (y=5..8, x=4..8, z=2..6) leaving 5x4 clear archway below!
    fill('stone_bricks', 4, 5, 2, 8, 5, 6);
    fill('spruce_planks', 4, 5, 3, 8, 5, 5);
    // Arch spandrel corners at y=4
    for (const z of [2, 6]) {
      set('stone_bricks', 4, 4, z);
      set('stone_bricks', 8, 4, z);
      // Portcullis timber teeth hanging safely at y=4 (leaves full 3-block clearance below!)
      for (const x of [5, 6, 7]) set('oak_fence', x, 4, z);
    }
    // Guardroom walls over bridge (y=6..8)
    for (const z of [2, 6]) {
      fill('cobblestone', 4, 6, z, 8, 8, z);
      fill('stripped_spruce_log', 4, 6, z, 4, 8, z);
      fill('stripped_spruce_log', 8, 6, z, 8, 8, z);
      fill('glass', 5, 6, z, 7, 7, z);
      set('stone_bricks', 6, 6, z);
    }
    // Bridge roof parapet (y=8..9)
    fill('stone_bricks', 4, 8, 2, 8, 8, 6);
    fill('spruce_planks', 4, 8, 3, 8, 8, 5);
    for (const x of [4, 6, 8]) {
      set('stone_bricks', x, 9, 2);
      set('stone_bricks', x, 9, 6);
    }
    for (const x of [5, 7]) {
      set(`stone_brick_slab${SLAB_BOT}`, x, 9, 2);
      set(`stone_brick_slab${SLAB_BOT}`, x, 9, 6);
    }

    // Lighting: front gatehouse lanterns + passage hanging lantern + top beacon lanterns
    set('stone_brick_wall', 3, 3, 0);
    set('stone_brick_wall', 9, 3, 0);
    set('lantern', 3, 4, 0);
    set('lantern', 9, 4, 0);
    set(LANTERN_HANG, 6, 4, 4);
    set('lantern', 1, 10, 2);
    set('lantern', 11, 10, 2);
    set('lantern', 6, 9, 4);

    // Guardroom interior utility + ladder shaft up to 2nd floor gallery
    set('crafting_table', 1, 1, 2);
    set(chestState('north'), 1, 1, 6);
    set(barrelState('north'), 2, 1, 6);
    set(furnaceState('west'), 11, 1, 2);
    set(chestState('north'), 11, 1, 6);
    set('structure_void', 2, 5, 2);
    for (let y = 1; y <= 5; y++) set(ladderState('south'), 2, y, 2);
  }),

  blueprint({
    id: 'castle-wall-segment',
    name: '城堡连廊城墙',
    category: '城堡防御',
    description: '11 格模块化城堡围墙段：圆石石砖叠砌、外侧垛口女墙、内侧木栏杆巡逻马道、拱券扶壁与壁挂灯笼，可首尾无缝拼接。',
    keywords: [
      '城墙', '围墙', '城堡', '防御', '连廊', '模块化', '垛口',
      'castle', 'wall', 'rampart', 'curtain', 'battlement', 'modular',
    ],
    caveat: '沿 X 轴延展（长 11 格），局部低 Z 为外防御面、高 Z 为内侧马道。可沿 X 每 11 格重复拼接围出完整城堡庭院。',
    size: [11, 7, 5],
  }, ({ fill, set }) => {
    // Ground foundation & stone core (y=0..4)
    fill('cobblestone', 0, 0, 1, 10, 0, 3);
    fill('stone_bricks', 0, 0, 0, 10, 0, 0);
    fill('stone_bricks', 0, 0, 4, 10, 0, 4);
    for (let y = 1; y <= 3; y++) {
      const mat = y === 1 ? 'stone_bricks' : 'cobblestone';
      fill(mat, 0, y, 1, 10, y, 3);
    }
    // Recessed decorative buttress niches on outer/inner faces for relief
    for (const x of [0, 5, 10]) {
      fill('stone_bricks', x, 1, 0, x, 4, 0);
      fill('stone_bricks', x, 1, 4, x, 4, 4);
      set('lantern', x, 5, 4);
    }
    for (const x of [2, 3, 7, 8]) {
      set('structure_void', x, 1, 3);
      set('structure_void', x, 2, 3);
      set('glass', x, 2, 1);
    }

    // Walkable rampart parapet deck at y=4
    fill('stone_bricks', 0, 4, 1, 10, 4, 3);
    fill('spruce_planks', 0, 4, 2, 10, 4, 2);
    // Outer crenellations (z=0..1, y=5..6)
    for (let x = 0; x <= 10; x++) {
      set('stone_bricks', x, 5, 0);
      if (x % 2 === 0) set('stone_bricks', x, 6, 0);
      else set(`stone_brick_slab${SLAB_BOT}`, x, 6, 0);
    }
    // Inner timber railing along walkway (z=3, y=5)
    for (let x = 0; x <= 10; x++) {
      if (x === 0 || x === 5 || x === 10) set('stripped_spruce_log', x, 5, 3);
      else set('spruce_fence', x, 5, 3);
    }
    set('lantern', 5, 6, 3);
  }),

  blueprint({
    id: 'round-corner-turret',
    name: '八角石砌角楼',
    category: '城堡防御',
    description: '高耸八角形中世纪石砌角楼：圆石石砖塔身、外挑石质托檐、深色橡木尖顶、窄箭窗与室内可通行半砖旋梯。',
    keywords: [
      '角楼', '哨塔', '箭塔', '城堡', '圆塔', '尖顶塔', '塔楼',
      'turret', 'tower', 'castle', 'spire', 'octagonal', 'watchtower',
    ],
    caveat: '占地 9×9、高 15 格，正门朝局部低 Z，内部带半砖旋梯可直上观景层。适合作为城堡四角或营地制高点。',
    size: [9, 15, 9],
  }, ({ fill, set }) => {
    // Octagonal stone base & shaft (y=0..9)
    for (let z = 0; z < 9; z++) for (let x = 0; x < 9; x++) {
      const dx = Math.abs(x - 4);
      const dz = Math.abs(z - 4);
      const r = Math.max(dx, dz);
      const d = dx + dz;
      if (r <= 3 && d <= 5) set('stone_bricks', x, 0, z);
      if ((r === 3 && d <= 5) || (d === 5 && r <= 3)) {
        for (let y = 1; y <= 9; y++) {
          const mat = y === 1 || y === 5 || y === 9 ? 'stone_bricks' : 'cobblestone';
          set(mat, x, y, z);
        }
      }
      // Flared machicolation gallery deck at y=10
      if (r <= 4 && d <= 6) {
        if (r === 4 || d === 6) {
          set('stone_bricks', x, 10, z);
          set('stone_brick_wall', x, 11, z);
        } else {
          set('spruce_planks', x, 10, z);
        }
      }
    }

    // Timber corner posts supporting flared roof at y=11..12
    for (const [x, z] of [[1, 3], [1, 5], [7, 3], [7, 5], [3, 1], [5, 1], [3, 7], [5, 7]]) {
      set('stripped_spruce_log', x, 11, z);
      set('stripped_spruce_log', x, 12, z);
    }

    // Steep conical dark-oak & spruce spire roof (y=12..14)
    for (let z = 0; z < 9; z++) for (let x = 0; x < 9; x++) {
      const dx = Math.abs(x - 4);
      const dz = Math.abs(z - 4);
      const r = Math.max(dx, dz);
      const d = dx + dz;
      if (r === 4 && d <= 6) set(`dark_oak_slab${SLAB_BOT}`, x, 12, z);
      if (r === 3 && d <= 5) set('dark_oak_planks', x, 12, z);
      if (r <= 2 && d <= 3) set('dark_oak_planks', x, 13, z);
      if (r <= 1 && d <= 1) set('spruce_planks', x, 14, z);
    }
    set('lantern', 4, 14, 4);

    // Doorway at z=1 (north) + stone threshold + fortified door
    fill('stone_bricks', 3, 0, 0, 5, 0, 0);
    fill('structure_void', 4, 1, 1, 4, 3, 1);
    set('stone_bricks', 4, 3, 1);
    setDoor(set, 'spruce', 4, 1, 1, 'south');
    set('lantern', 3, 3, 0);
    set('lantern', 5, 3, 0);

    // Arrow-slit windows on 4 cardinal faces
    for (const y of [3, 4, 7, 8]) {
      set('glass', 4, y, 7);
      set('glass', 1, y, 4);
      set('glass', 7, y, 4);
    }
    set('glass', 4, 7, 1);
    set('glass', 4, 8, 1);

    // Inner walkable spiral slab staircase (y=1..10)
    const ring: Array<[number, number]> = [
      [5, 2], [6, 3], [6, 4], [6, 5], [5, 6], [4, 6], [3, 6], [2, 5], [2, 4], [2, 3], [3, 2], [4, 2],
    ];
    for (let step = 1; step <= 19; step++) {
      const [x, z] = ring[(step - 1) % ring.length];
      const y = Math.ceil(step / 2);
      set(step % 2 === 1 ? `spruce_slab${SLAB_BOT}` : 'spruce_planks', x, y, z);
    }
    // Stairwell opening at y=10
    set('structure_void', 2, 10, 4);
    set('structure_void', 2, 10, 3);
    set('structure_void', 3, 10, 2);
    // Gallery corner lanterns + ground-floor guardroom kit (clear of outer spiral stair ring)
    set('lantern', 4, 11, 0);
    set('lantern', 4, 11, 8);
    set('crafting_table', 4, 1, 5);
    set(chestState('north'), 3, 1, 4);
    set(barrelState('north'), 5, 1, 4);
  }),
];
