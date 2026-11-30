import { blueprint, type OriginalBlueprintAsset } from './blueprint-catalog-builder.ts';

export const landmarkBlueprints: readonly OriginalBlueprintAsset[] = [
  blueprint({
    id: 'terraced-conservatory',
    name: '日光台地温室',
    description: '浅砂岩框架撑起三段玻璃屋顶。中央大道贯穿南北，两侧各设两畦加高种植床。',
    keywords: ['温室', '玻璃', '花园', '种植', '农场', 'greenhouse', 'garden', 'farm'],
    caveat: '选平整光照好的场地，两个山墙正中留入口。图内预留抬高种植床，耕作和灌溉可按场地另行布置。',
    size: [21, 11, 17],
  }, ({ fill, set }) => {
    fill('cut_sandstone', 2, 0, 1, 18, 0, 15);
    fill('smooth_sandstone', 7, 0, 0, 13, 0, 16);
    fill('polished_andesite', 9, 0, 0, 11, 0, 16);

    for (const x of [2, 18]) {
      fill('smooth_sandstone', x, 1, 1, x, 1, 15);
      fill('glass', x, 2, 1, x, 3, 15);
      for (const z of [1, 5, 8, 11, 15]) fill('cut_sandstone', x, 1, z, x, 3, z);
    }
    for (const x of [0, 20]) {
      fill('cut_sandstone_slab[type=bottom,waterlogged=false]', x, 4, 1, x, 4, 15);
    }

    const wingProfile = [4, 5, 5, 6, 6, 7];
    for (let offset = 0; offset < wingProfile.length; offset++) {
      const y = wingProfile[offset];
      for (const x of [1 + offset, 19 - offset]) {
        const edge = offset === 0 || offset === wingProfile.length - 1;
        fill(edge ? 'cut_sandstone' : 'glass', x, y, 0, x, y, 16);
        for (const z of [0, 4, 8, 12, 16]) set('smooth_sandstone', x, y, z);
        if (offset !== 0) for (const z of [1, 15]) {
          fill('glass', x, 2, z, x, y - 1, z);
          set('cut_sandstone', x, 1, z);
        }
      }
    }

    const naveProfile = [7, 8, 9, 10, 10, 10, 9, 8, 7];
    for (let offset = 0; offset < naveProfile.length; offset++) {
      const x = offset + 6;
      const y = naveProfile[offset];
      fill(x === 10 ? 'cut_sandstone' : 'glass', x, y, 0, x, y, 16);
      for (const z of [0, 4, 8, 12, 16]) set('smooth_sandstone', x, y, z);
      for (const z of [1, 15]) {
        fill(x === 7 || x === 13 ? 'cut_sandstone' : 'glass', x, 1, z, x, y - 1, z);
        set('smooth_sandstone', x, y - 1, z);
      }
    }

    for (const x of [7, 13]) {
      fill('glass', x, 6, 2, x, 7, 14);
      for (const z of [5, 11]) fill('cut_sandstone', x, 1, z, x, 7, z);
    }

    for (const z of [1, 15]) {
      fill('smooth_sandstone', 8, 1, z, 12, 4, z);
      fill('structure_void', 9, 1, z, 11, 3, z);
      fill('lime_stained_glass', 9, 5, z, 11, 6, z);
      set('lime_stained_glass', 10, 7, z);
    }

    for (const x of [3, 15]) for (const z of [3, 10]) {
      fill('spruce_planks', x, 1, z, x + 2, 1, z + 3);
      fill('dirt', x + 1, 1, z + 1, x + 1, 1, z + 2);
      set('lantern', x + 1, 2, z);
    }
  }),
  blueprint({
    id: 'striped-lighthouse',
    name: '红白潮汐灯塔',
    description: '八角石基上拔起砖红与暖白相间的塔身，内侧旋梯登上发光的全景灯室。',
    keywords: ['灯塔', '海岸', '地标', '塔', 'lighthouse', 'coast', 'landmark', 'tower'],
    caveat: '适合平整海岸或高地，正门在局部低 Z 一侧。沿半砖和整砖交错的内旋梯登顶，灯室要用到两块荧石。',
    size: [13, 23, 13],
  }, ({ fill, set }) => {
    for (let z = 0; z < 13; z++) for (let x = 0; x < 13; x++) {
      const dx = Math.abs(x - 6);
      const dz = Math.abs(z - 6);
      const radius = Math.max(dx, dz);
      const diagonal = dx + dz;
      if (radius <= 5 && diagonal <= 8) set('stone_bricks', x, 0, z);
      if ((radius === 5 && diagonal <= 8) || (diagonal === 8 && radius <= 5)) {
        set('polished_andesite', x, 1, z);
      }
      if (radius === 3 && diagonal <= 5) {
        fill('smooth_sandstone', x, 1, z, x, 16, z);
        fill('stone_bricks', x, 1, z, x, 2, z);
        fill('bricks', x, 5, z, x, 7, z);
        fill('bricks', x, 11, z, x, 13, z);
        set('polished_andesite', x, 16, z);
      }

      if (radius <= 5 && diagonal <= 7) {
        set('polished_andesite', x, 17, z);
        set('deepslate_bricks', x, 21, z);
        if (radius === 5 || diagonal === 7) fill('glass', x, 18, z, x, 20, z);
      }
      if (radius === 6 && diagonal <= 7) set('deepslate_brick_slab[type=bottom,waterlogged=false]', x, 21, z);
      if (radius <= 3 && diagonal <= 5) set('polished_deepslate', x, 22, z);
    }

    fill('stone_bricks', 5, 0, 0, 7, 0, 2);
    fill('structure_void', 5, 1, 1, 7, 1, 3);
    fill('structure_void', 5, 2, 3, 7, 2, 3);
    set('structure_void', 6, 3, 3);
    for (const z of [3, 9]) for (const y of [4, 9, 14]) set('glass', 6, y, z);
    for (const x of [3, 9]) for (const y of [5, 10, 15]) set('glass', x, y, 6);
    for (const [x, z] of [[1, 6], [6, 1], [11, 6], [6, 11], [3, 2], [2, 3], [10, 3], [9, 2], [2, 9], [3, 10], [9, 10], [10, 9]]) {
      fill('stripped_spruce_log', x, 18, z, x, 20, z);
    }

    // Each tread has a side wall to place against. A full lap gains eight blocks.
    const stairPath = [[6, 4], [7, 4], [8, 4], [8, 5], [8, 6], [8, 7], [8, 8], [7, 8],
      [6, 8], [5, 8], [4, 8], [4, 7], [4, 6], [4, 5], [4, 4], [5, 4]];
    for (let step = 29; step < 34; step++) {
      const [x, z] = stairPath[step % stairPath.length];
      set('structure_void', x, 17, z);
    }
    for (let step = 1; step <= 34; step++) {
      const [x, z] = stairPath[step % stairPath.length];
      const block = step % 2 === 0 ? 'polished_andesite' : 'polished_andesite_slab[type=bottom,waterlogged=false]';
      set(block, x, Math.ceil(step / 2), z);
    }

    fill('stone_brick_wall', 4, 18, 3, 7, 18, 3);
    fill('stone_brick_wall', 3, 18, 4, 3, 18, 5);
    set('stone_brick_wall', 4, 18, 6);
    fill('polished_andesite', 5, 18, 5, 7, 18, 7);
    fill('glowstone', 6, 19, 6, 6, 20, 6);
  }),
];
