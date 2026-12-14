import { blockIdOf, isAirState, isStructureVoidState, type NormalizedBlueprint } from './blueprint.ts';
import { blueprintCollisionShapes } from './blueprint-registry.ts';
import { enclosedFarm } from './farm-entry.ts';
import { type BBox3D, type Cardinal, bboxCenter } from './spatial-contracts.ts';

const LIGHT_BLOCK_RE = /(?:^|_)(?:torch|lantern|campfire|glowstone|sea_lantern|shroomlight|redstone_lamp|jack_o_lantern|froglight|end_rod)$/;
const OPENING_BLOCK_RE = /(?:^|_)(?:door|fence_gate|glass|glass_pane)$/;
const VERTICAL_ACCESS_RE = /(?:^|_)(?:stairs|ladder|scaffolding|slab)$/;
const INTERIOR_FURNITURE_RE = /(?:^|_)(?:bed|chest|barrel|crafting_table|furnace|smoker|blast_furnace|bookshelf|lectern|anvil|enchanting_table|cauldron|campfire|hay_block)$/;

/** Design-only measurements; neither beauty scores nor evidence of the current world. */
export function reviewBlueprintDesign(blueprint: NormalizedBlueprint): Array<{ path: string; state: string; reason: string; cells: number }> {
  const [sx, sy, sz] = blueprint.size_xyz;
  if (sx * sy * sz > 32768) return [{ path: 'layers', state: '', cells: 1,
    reason: '空间与外观复核超过 32768 格预算，本次未验证；按局部区域读取，不能把格式受理当成通行或美观验收。' }];
  const at = (x: number, y: number, z: number): string | null => blueprint.layers[y]?.[z]?.[x] ?? null;
  const solid = (s: string | null): s is string => !!s && !isAirState(s) && !isStructureVoidState(s);
  const noSupport = (s: string | null): boolean => s === null ? blueprint.site_mode === 'new' : isAirState(s) && !isStructureVoidState(s);
  const palette = new Map<string, number>();
  const tops = new Set<number>();
  const layerSolid = new Array<number>(sy).fill(0);
  const layerUnanchored = new Array<number>(sy).fill(0);
  let placed = 0, unknown = 0, low = 0, lowExample = '';
  let isolatedFloating = 0, firstFloating = '';
  let hasInsetWallRelief = false;
  let lightBlocks = 0;
  let openings = 0;
  let interiorVerticalAccess = 0;
  let interiorFurniture = 0;
  let landscapeBlocks = 0;
  const interiorLayerSolid = new Array<number>(sy).fill(0);
  const perimeterLayerSolid = new Array<number>(sy).fill(0);
  const faces = [[1,0,0],[-1,0,0],[0,1,0],[0,-1,0],[0,0,1],[0,0,-1]];
  for (let z = 0; z < sz; z++) for (let x = 0; x < sx; x++) {
    let top: number | null = null;
    for (let y = 0; y < sy; y++) {
      const state = at(x, y, z)!;
      if (isStructureVoidState(state)) { unknown++; continue; }
      if (solid(state)) {
        placed++; top = y;
        layerSolid[y]++;
        const isPerim = x === 0 || x === sx - 1 || z === 0 || z === sz - 1;
        if (isPerim) perimeterLayerSolid[y]++;
        else interiorLayerSolid[y]++;
        const blockName = blockIdOf(state).replace(/^minecraft:/, '');
        if (LIGHT_BLOCK_RE.test(blockName)) lightBlocks++;
        if (OPENING_BLOCK_RE.test(blockName)) openings++;
        if (!isPerim && y >= 1 && y < sy - 1 && VERTICAL_ACCESS_RE.test(blockName)) interiorVerticalAccess++;
        if (INTERIOR_FURNITURE_RE.test(blockName)) interiorFurniture++;
        if (blockName === 'farmland' || blockName === 'dirt_path' || blockName === 'wheat'
          || blockName === 'carrots' || blockName === 'potatoes' || blockName === 'beetroots') landscapeBlocks++;
        if (y > 0) {
          const below = at(x, y - 1, z);
          const above = at(x, y + 1, z);
          if (noSupport(below) && noSupport(above)) layerUnanchored[y]++;
          if (faces.every(([dx, dy, dz]) => noSupport(at(x + dx, y + dy, z + dz)))) {
            isolatedFloating++;
            firstFloating ||= `局部(${x},${y},${z})`;
          }
        }
        const exposed = faces.some(([dx, dy, dz]) => {
          const next = at(x + dx, y + dy, z + dz);
          return next === null || isAirState(next);
        });
        if (exposed) {
          const id = blockIdOf(state);
          palette.set(id, (palette.get(id) ?? 0) + 1);
          if (y > 0 && y < sy - 1 && x > 0 && x < sx - 1 && z > 0 && z < sz - 1
            && (x === 1 || x === sx - 2 || z === 1 || z === sz - 2)) {
            hasInsetWallRelief = true;
          }
        }
      }
      if (!isAirState(state)) continue;
      const floor = at(x, y-1, z), head = at(x, y+1, z);
      if (!solid(floor) || !solid(head)) continue;
      // Only a known full supporting cube; partial floors and unknown retrofit cells need live sites/rays.
      if (!blueprintCollisionShapes(floor)?.some(s => s[0] === 0 && s[1] === 0 && s[2] === 0 && s[3] === 1 && s[4] === 1 && s[5] === 1)) continue;
      const blocked = blueprintCollisionShapes(head)?.some(s => s[0] < .8 && s[3] > .2 && s[2] < .8 && s[5] > .2 && 1 + s[1] < 1.8 && s[4] > 0);
      if (blocked) { low++; lowExample ||= `局部(${x},${y},${z})`; }
    }
    if (top !== null) tops.add(top);
  }
  const out: ReturnType<typeof reviewBlueprintDesign> = [];
  const plot = enclosedFarm(blueprint);
  if (plot) {
    const p = plot.candidates[0];
    const suggestion = p ? `可先核对局部 [${p.x},${plot.y},${p.z}]，内侧为耕地。` : '先在内侧预留干燥通道。';
    out.push({ path: `layers[${plot.y}]`, state: '', cells: 1,
      reason: '农田四边都是围挡，未留步行入口。' + suggestion + '核对现场内外落脚、头顶净空和水渠，再留栅栏门并实走验收；不要用围栏替代入口。' });
  }
  if (low) out.push({ path: lowExample, state: '', cells: 1,
    reason: `图内 ${low} 个有完整地板的空气格，头顶碰撞净空不足 1.8 格，首处 ${lowExample}；若作为门口、房间或通道应修改，若是装饰孔洞可保留。这里只检查图内几何，未验证现场路线。` });
  if (placed >= 16) {
    const colors = [...palette].sort((a,b) => b[1]-a[1] || a[0].localeCompare(b[0]));
    const total = colors.reduce((n,[,count]) => n+count,0);
    const main = colors[0];
    out.push({ path: 'size_xyz', state: '', cells: 1,
      reason: `设计复核（不是当前世界读数）：长宽高 X/Z/Y=${sx}/${sz}/${sy}；图内外壳 ${colors.length} 种材料`
        + (main ? `，${main[0]} 约 ${Math.round(main[1]/total*100)}%` : '')
        + `；各列顶面共有 ${tops.size} 个高度。${unknown ? `${unknown} 格 structure_void 为现场未知。` : ''}`
        + '结合用途核对比例、主辅材、立面层次与屋顶轮廓；单色、对称或平顶均不自动判差。开工前测入口/净空，完成后从常用视角看实景、核对通行并清理临时垫脚。' });

    if (placed >= 48) {
      const isOpenLandscape = landscapeBlocks >= 4
        || (sy <= 5 && Math.max(sx, sz) >= 9 && (layerSolid[sy - 1] ?? 0) <= Math.ceil(sx * sz * 0.25));
      if (main && main[1] / total > 0.82 && !isOpenLandscape) {
        const share = Math.round(main[1] / total * 100);
        out.push({ path: 'palette', state: main[0], cells: 1,
          reason: `材质分层提示：外壳仅 ${colors.length} 种材料且主材占比 ${share}%。如果想让轮廓和材质更容易分辨，可以用生存里易得的对比骨架（如原木柱梁）、混合石材肌理（圆石+石砖+安山岩）和屋檐/窗饰收边。` });
      }
      if (!isOpenLandscape && sx >= 5 && sz >= 5 && sy >= 4 && (tops.size === 1 || !hasInsetWallRelief)) {
        const issues: string[] = [];
        if (tops.size === 1) issues.push('屋顶完全平齐（建议用 gable_roof / hip_roof 坡屋顶或女儿墙收出轮廓与挑檐）');
        if (!hasInsetWallRelief) issues.push('立面缺乏凹凸进深（建议用外凸木骨 frame、内凹玻璃板窗、窗台与门廊打破平面墙）');
        out.push({ path: 'facade', state: '', cells: 1,
          reason: `造型层次提示：${issues.join('；')}。` });
      }
      if (sx >= 5 && sz >= 5 && sy >= 4) {
        if (lightBlocks === 0) {
          out.push({ path: 'lighting', state: '', cells: 1,
            reason: '照明提示：图内未检测到灯笼/火把等光源方块；居住或营地建筑建议补充门廊灯笼（porch.lantern / lantern_post）或室内照明，防止夜间刷怪并提升夜景层次。' });
        }
        if (!isOpenLandscape && openings === 0) {
          out.push({ path: 'openings', state: '', cells: 1,
            reason: '门窗提示：图内未检测到门、栅栏门或玻璃窗；若为封闭房屋建议用 door / window / archway 开出明确入口与采光。' });
        }
      }
      // Roof/floor perimeter seam check: catch floating interior roof/floor decks disconnected from vertical outer walls (e.g. hollow ring gap)
      if (sx >= 6 && sz >= 6 && sy >= 5) {
        const perimTotal = 2 * (sx + sz) - 4;
        for (let y = 3; y <= sy - 2; y++) {
          if (interiorLayerSolid[y] < 6 || perimeterLayerSolid[y] < Math.ceil(perimTotal * 0.5)) continue;
          // Require the outer perimeter at y to be a true vertical wall (also solid at y-1), not overhanging roof eaves.
          let wallBacked = 0;
          for (let x = 0; x < sx; x++) {
            if (solid(at(x, y, 0)) && solid(at(x, y - 1, 0))) wallBacked++;
            if (solid(at(x, y, sz - 1)) && solid(at(x, y - 1, sz - 1))) wallBacked++;
          }
          for (let z = 1; z < sz - 1; z++) {
            if (solid(at(0, y, z)) && solid(at(0, y - 1, z))) wallBacked++;
            if (solid(at(sx - 1, y, z)) && solid(at(sx - 1, y - 1, z))) wallBacked++;
          }
          if (wallBacked < Math.ceil(perimTotal * 0.5)) continue;
          let touchesOuterWall = false;
          let hasInteriorDeck2x2 = false;
          for (let z = 1; z < sz - 1 && !touchesOuterWall; z++) {
            for (let x = 1; x < sx - 1 && !touchesOuterWall; x++) {
              if (!solid(at(x, y, z))) continue;
              if ((x === 1 && solid(at(0, y, z)))
                || (x === sx - 2 && solid(at(sx - 1, y, z)))
                || (z === 1 && solid(at(x, y, 0)))
                || (z === sz - 2 && solid(at(x, y, sz - 1)))) {
                touchesOuterWall = true;
              }
              if (!hasInteriorDeck2x2 && x >= 2 && x + 1 <= sx - 3 && z >= 2 && z + 1 <= sz - 3
                && solid(at(x + 1, y, z)) && solid(at(x, y, z + 1)) && solid(at(x + 1, y, z + 1))) {
                hasInteriorDeck2x2 = true;
              }
            }
          }
          if (!touchesOuterWall && hasInteriorDeck2x2) {
            out.push({
              path: 'roof_seam',
              state: '',
              cells: interiorLayerSolid[y],
              reason: `顶板封边提示：第 ${y} 层室内楼板/屋顶平台（${interiorLayerSolid[y]} 格）与四周外墙之间留有一圈空缝未相接，从上方俯瞰会形成镂空暗缝；请补齐外沿封边，除非刻意设计为中庭挑空。`,
            });
            break;
          }
        }
      }
      // Multi-story vertical access check: walkable floors (with >=2-block headroom & >=2x2 span) separated by >= 3 blocks need stairs / ladder / interior slab steps
      if (sx >= 6 && sz >= 6 && sy >= 7 && interiorVerticalAccess === 0) {
        const isWalkableFloorCell = (x: number, y: number, z: number): boolean => {
          const st = at(x, y, z);
          if (!solid(st)) return false;
          const bare = blockIdOf(st).replace(/^minecraft:/, '');
          if (bare.endsWith('_fence') || bare.endsWith('_wall') || bare.endsWith('_carpet') || bare.endsWith('_bed') || bare.endsWith('_door')) return false;
          return !solid(at(x, y + 1, z)) && !solid(at(x, y + 2, z));
        };
        const floorLevels: number[] = [];
        for (let y = 0; y <= sy - 3; y++) {
          let walkable = 0;
          let has2x2Patch = false;
          for (let z = 1; z < sz - 1; z++) {
            for (let x = 1; x < sx - 1; x++) {
              if (!isWalkableFloorCell(x, y, z)) continue;
              walkable++;
              if (!has2x2Patch && x + 1 < sx - 1 && z + 1 < sz - 1
                && isWalkableFloorCell(x + 1, y, z)
                && isWalkableFloorCell(x, y, z + 1)
                && isWalkableFloorCell(x + 1, y, z + 1)) {
                has2x2Patch = true;
              }
            }
          }
          if (walkable < 9 || !has2x2Patch) continue;
          if (floorLevels.length === 0 || y - floorLevels[floorLevels.length - 1] >= 3) {
            floorLevels.push(y);
          }
        }
        if (floorLevels.length >= 2) {
          out.push({
            path: 'vertical_access',
            state: '',
            cells: floorLevels.length,
            reason: `层间通路提示：图内检测到多层楼板（第 ${floorLevels.join('、')} 层），但未发现室内楼梯（*_stairs）、半砖阶梯或贴墙梯子（ladder），请补齐上下通路以免二楼/楼顶无法到达。`,
          });
        }
      }
      // Enclosed habitable shell check: remind to include basic interior furnishings (bed, chest/barrel, workbench, furnace)
      if (placed >= 64 && sx >= 6 && sz >= 6 && sy >= 5 && interiorFurniture === 0) {
        const wallY = sy >= 4 ? 2 : 1;
        const sideCoverage = [
          Array.from({ length: sx }, (_, x) => solid(at(x, wallY, 0))).filter(Boolean).length / sx,
          Array.from({ length: sx }, (_, x) => solid(at(x, wallY, sz - 1))).filter(Boolean).length / sx,
          Array.from({ length: sz }, (_, z) => solid(at(0, wallY, z))).filter(Boolean).length / sz,
          Array.from({ length: sz }, (_, z) => solid(at(sx - 1, wallY, z))).filter(Boolean).length / sz,
        ];
        if (sideCoverage.every(cov => cov >= 0.45)) {
          out.push({
            path: 'interior',
            state: '',
            cells: 1,
            reason: '室内设施提示：图内目前只有建筑外壳，尚未包含床、箱子/木桶、工作台或熔炉等生活设施；若为住宅、城堡或基地建筑，建议直接配齐门、上下楼梯与基础家具，或在主体完工后补做室内精装。',
          });
        }
      }
      const floatingBands = layerSolid
        .map((count, y) => ({ y, count }))
        .filter(({ y, count }) => count >= 8 && layerUnanchored[y] === count);
      if (floatingBands.length > 0 || isolatedFloating > 0) {
        const firstBand = floatingBands[0];
        out.push({ path: firstBand ? `layers[${firstBand.y}]` : firstFloating, state: '', cells: firstBand?.count ?? isolatedFloating,
          reason: firstBand
            ? `图内支撑风险：第 ${firstBand.y} 层有 ${firstBand.count} 格方块的图内正下方全部悬空，正上方也没有已知贴面。请核对现场贴面与施工顺序，再决定是否加入临时支撑。`
            : `图内支撑风险：存在 ${isolatedFloating} 格完全孤立的悬空方块（首处 ${firstFloating}），施工可能缺少贴面支撑。` });
      }
    }
  }
  return out;
}

export interface StructureReviewViewpoint {
  label: 'front_three_quarter' | 'rear_opposite_diagonal' | 'elevated_overview';
  standAt: [number, number, number];
  lookAt: [number, number, number];
  reviewArgs: { mode: 'third'; purpose: 'build_critique' };
}

/** Compute 3 clean exterior stand-off camera viewpoints around a structure's bounding box. */
export function planStructureReviewViewpoints(
  bbox: BBox3D,
  options?: { facing?: Cardinal },
): StructureReviewViewpoint[] {
  const width = Math.max(1, bbox.max[0] - bbox.min[0] + 1);
  const height = Math.max(1, bbox.max[1] - bbox.min[1] + 1);
  const depth = Math.max(1, bbox.max[2] - bbox.min[2] + 1);
  const center = bboxCenter(bbox);
  const standOff = Math.max(5, Math.min(18, Math.ceil(Math.max(width, depth) * 0.85) + 2));
  const facing = options?.facing ?? 'south';
  const signZ = facing === 'north' ? -1 : 1;
  const signX = facing === 'west' ? -1 : 1;
  const eyeY = bbox.min[1] + 1;
  const elevatedY = bbox.min[1] + Math.max(2, Math.floor(height * 0.6));

  const frontCornerX = signX > 0 ? bbox.max[0] : bbox.min[0];
  const frontCornerZ = signZ > 0 ? bbox.max[2] : bbox.min[2];
  const rearCornerX = signX > 0 ? bbox.min[0] : bbox.max[0];
  const rearCornerZ = signZ > 0 ? bbox.min[2] : bbox.max[2];

  return [
    {
      label: 'front_three_quarter',
      standAt: [frontCornerX + signX * standOff, eyeY, frontCornerZ + signZ * standOff],
      lookAt: center,
      reviewArgs: { mode: 'third', purpose: 'build_critique' },
    },
    {
      label: 'rear_opposite_diagonal',
      standAt: [rearCornerX - signX * standOff, eyeY, rearCornerZ - signZ * standOff],
      lookAt: center,
      reviewArgs: { mode: 'third', purpose: 'build_critique' },
    },
    {
      label: 'elevated_overview',
      standAt: [frontCornerX + signX * Math.max(4, standOff - 1), elevatedY, center[2]],
      lookAt: center,
      reviewArgs: { mode: 'third', purpose: 'build_critique' },
    },
  ];
}

/** Concise post-build finish, interior furnishing, and side-by-side Design vs Actual review prompt emitted when a blueprint reaches 100%. */
export function formatPostBuildReviewHint(key: string, bbox: BBox3D, options?: { facing?: Cardinal }): string {
  const views = planStructureReviewViewpoints(bbox, options);
  const spots = views.map((v) => `${v.label}:(${v.standAt.join(',')})`).join(' / ');
  return `[外观与收尾验收 — 尚未正式结案] 蓝图「${key}」主体方块已落位，请完成收尾验收再宣布完工：①若有残留临时脚手架、地基悬空或外圈坑洼/贴墙杂块，先执行 cleanup 清脚手架、补齐悬空地基并平整外圈 1–2 格地坪与入口；②优先调用 mc_review_view {mode:"godview", purpose:"build_critique", focus:"${key}"} 纯客户端上帝视角【左=蓝图3D设计图 | 右=同机位现场实景】一键左右对比屋顶轮廓、四面立面、地基贴地与周边遮挡（若需近看门廊/室内再补站位 ${spots} 的 third/first 实拍）；③若为住宅/城堡/基地且室内仍是空壳，别忘了补齐门、多层上下楼梯/梯子与基础生活家具（床、箱子/木桶、工作台、熔炉、照明）后再正式结案。`;
}
