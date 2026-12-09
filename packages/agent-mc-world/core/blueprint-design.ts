import { blockIdOf, isAirState, isStructureVoidState, type NormalizedBlueprint } from './blueprint.ts';
import { blueprintCollisionShapes } from './blueprint-registry.ts';
import { type BBox3D, type Cardinal, bboxCenter } from './spatial-contracts.ts';

const LIGHT_BLOCK_RE = /(?:^|_)(?:torch|lantern|campfire|glowstone|sea_lantern|shroomlight|redstone_lamp|jack_o_lantern|froglight|end_rod)$/;
const OPENING_BLOCK_RE = /(?:^|_)(?:door|fence_gate|glass|glass_pane)$/;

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
  const faces = [[1,0,0],[-1,0,0],[0,1,0],[0,-1,0],[0,0,1],[0,0,-1]];
  for (let z = 0; z < sz; z++) for (let x = 0; x < sx; x++) {
    let top: number | null = null;
    for (let y = 0; y < sy; y++) {
      const state = at(x, y, z)!;
      if (isStructureVoidState(state)) { unknown++; continue; }
      if (solid(state)) {
        placed++; top = y;
        layerSolid[y]++;
        const blockName = blockIdOf(state).replace(/^minecraft:/, '');
        if (LIGHT_BLOCK_RE.test(blockName)) lightBlocks++;
        if (OPENING_BLOCK_RE.test(blockName)) openings++;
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
      if (main && main[1] / total > 0.82) {
        const share = Math.round(main[1] / total * 100);
        out.push({ path: 'palette', state: main[0], cells: 1,
          reason: `材质分层提示：外壳仅 ${colors.length} 种材料且主材占比 ${share}%。如果想让轮廓和材质更容易分辨，可以用生存里易得的对比骨架（如原木柱梁）、混合石材肌理（圆石+石砖+安山岩）和屋檐/窗饰收边。` });
      }
      if (sx >= 5 && sz >= 5 && sy >= 4 && (tops.size === 1 || !hasInsetWallRelief)) {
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
        if (openings === 0) {
          out.push({ path: 'openings', state: '', cells: 1,
            reason: '门窗提示：图内未检测到门、栅栏门或玻璃窗；若为封闭房屋建议用 door / window / archway 开出明确入口与采光。' });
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

/** Concise post-build finish, foundation, and multi-angle aesthetic review prompt emitted when a blueprint reaches 100%. */
export function formatPostBuildReviewHint(key: string, bbox: BBox3D, options?: { facing?: Cardinal }): string {
  const views = planStructureReviewViewpoints(bbox, options);
  const spots = views.map((v) => `${v.label}:(${v.standAt.join(',')})`).join(' / ');
  return `[外观与收尾验收 — 尚未正式结案] 蓝图「${key}」主体方块已落位，请完成收尾验收再宣布完工：①若有残留临时脚手架、地基悬空或外圈坑洼/贴墙杂块，先执行 cleanup 清脚手架、补齐悬空地基并平整外圈 1–2 格地坪与入口；②优先调用 mc_review_view {mode:"godview", purpose:"build_critique", focus:"${key}"} 纯客户端四向立体上帝视角一键检视整栋屋顶轮廓、四角立面、地基贴地与外圈杂物（无需跑图也不怕树遮挡；若需近看门廊/室内再补站位 ${spots} 的 third 实拍）；③修完发现的瑕疵与杂乱方块（mc_blueprint {patch} / build / excavate）后再正式结案。`;
}
