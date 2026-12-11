/**
 * Zero-bloat "activity gacha / inspiration draw" engine (`mc_options { intent: "inspire" }`).
 *
 * Dynamically draws 3 distinct-category suggestions on demand from live in-memory facts:
 * 1. Server-specific features (read dynamically from activeGuide().entries — never hardcoded).
 * 2. Social & companion interactions (online players + SocialRosterBook acquaintances).
 * 3. Free exploration, vanilla sandbox lifestyle cards, 48h death story challenges & stream breathers.
 * 4. Light camp craft / aesthetic checkups (downweighted when a build goal has been running >= 30 min).
 *
 * Strictly advisory: zero baseline prompt tokens when unused, no mandatory tasks,
 * and an anti-repeat ring buffer (recent 6 drawn IDs downweighted 0.15x) so consecutive draws stay fresh.
 */
import type { ExplorationPulse } from './exploration-pulse.ts';
import type { MinecraftServerGuide } from './server-guide.ts';
import type { SocialPlayerProfile } from './social-roster.ts';
import { VANILLA_ACTIVITY_REFERENCES, hasVanillaActivityReferences } from './vanilla-activities.ts';
import type { MinecraftOption } from '../src/contracts/options.ts';

export type ActivityGachaCategory = 'server_feature' | 'social' | 'explore_sandbox' | 'camp_craft';

const CATEGORY_LABELS: Record<ActivityGachaCategory, string> = {
  server_feature: '🌟 本服特色玩法',
  social: '💬 社交与伙伴互动',
  explore_sandbox: '🧭 自由探索与日常',
  camp_craft: '🏗️ 营地微调与整备',
};

export interface ActivityGachaCard {
  id: string;
  category: ActivityGachaCategory;
  categoryLabel: string;
  title: string;
  idea: string;
  firstStep: string;
  read?: { tool: string; args: Record<string, unknown> };
}

export interface ActivityGachaInput {
  version?: string;
  serverGuideEntries?: readonly MinecraftServerGuide['entries'][number][];
  serverOptions?: readonly MinecraftOption[];
  onlinePlayers?: readonly string[];
  socialProfiles?: readonly SocialPlayerProfile[];
  frontier?: Pick<ExplorationPulse, 'shallowDirections' | 'maxDistance' | 'pacingLoop'> | null;
  deathChallenge?: MinecraftOption | null;
  activeBuildGoal?: { slot: number; text: string; ageMinutes: number; blueprint?: string | null } | null;
  carriedAnimalsOrPets?: readonly string[];
}

export interface ActivityGachaResult {
  schema: 'minecraft-activity-gacha/v1';
  intent: 'inspire';
  moodHint?: string;
  cards: ActivityGachaCard[];
  note: string;
  poolCounts: Record<ActivityGachaCategory, number>;
}

interface WeightedCard {
  card: ActivityGachaCard;
  weight: number;
}

const SLASH_COMMAND_RE = /\/([a-z][a-z0-9_-]{1,24})/i;

function clip(text: string, max: number): string {
  const clean = text.replace(/\s+/gu, ' ').trim();
  const chars = Array.from(clean);
  return chars.length > max ? chars.slice(0, max - 1).join('') + '…' : chars.join('');
}

function makeCard(
  id: string,
  category: ActivityGachaCategory,
  title: string,
  idea: string,
  firstStep: string,
  read?: { tool: string; args: Record<string, unknown> },
): ActivityGachaCard {
  return {
    id,
    category,
    categoryLabel: CATEGORY_LABELS[category],
    title: clip(title, 48),
    idea: clip(idea, 120),
    firstStep: clip(firstStep, 120),
    ...(read ? { read } : {}),
  };
}

function buildServerFeaturePool(input: ActivityGachaInput): WeightedCard[] {
  const pool: WeightedCard[] = [];
  const entries = (input.serverGuideEntries ?? []).filter(e => e.id !== 'connection_address');
  for (const entry of entries) {
    const cmdMatch = `${entry.title} ${entry.summary} ${entry.text}`.match(SLASH_COMMAND_RE);
    const cmdHint = cmdMatch ? `可用 mc_command {"run":"${cmdMatch[1]}"} 实测入口，或先读手册` : '先用 mc_knowledge 查阅细则再体验';
    pool.push({
      weight: 1.4,
      card: makeCard(
        `server:${entry.id}`,
        'server_feature',
        entry.title.split('/')[0].trim() || entry.title,
        entry.summary || clip(entry.text, 90),
        `${cmdHint}（mc_knowledge {"source":"server","id":"${entry.id}"}）`,
        { tool: 'mc_knowledge', args: { source: 'server', id: entry.id } },
      ),
    });
  }
  if (pool.length === 0) {
    for (const opt of (input.serverOptions ?? []).filter(o => o.id.startsWith('server.'))) {
      pool.push({
        weight: 1.2,
        card: makeCard(
          `server_opt:${opt.id}`,
          'server_feature',
          opt.title,
          opt.purpose,
          opt.read?.[0] ? `可先调 ${opt.read[0].tool} 查看实时条件` : '先核对现场条件再尝试',
          opt.read?.[0] ? { tool: opt.read[0].tool, args: { ...opt.read[0].args } } : undefined,
        ),
      });
    }
  }
  return pool;
}

function buildSocialPool(input: ActivityGachaInput): WeightedCard[] {
  const pool: WeightedCard[] = [];
  const online = [...new Set((input.onlinePlayers ?? []).map(p => p.trim()).filter(Boolean))];
  const profiles = input.socialProfiles ?? [];
  const byAccount = new Map(profiles.map(p => [p.account.toLowerCase(), p]));

  if (online.length > 0) {
    for (const player of online.slice(0, 6)) {
      const profile = byAccount.get(player.toLowerCase());
      const alias = profile?.aliases?.[0];
      const display = alias ? `${alias}（${player}）` : player;
      const relationNote = profile?.relation ? `（${profile.relation}）` : '';
      const detail = profile?.notes ? `记忆备注：${clip(profile.notes, 45)}。` : '';
      pool.push({
        weight: profile && profile.familiarity >= 30 ? 2.0 : 1.4,
        card: makeCard(
          `social:online:${player.toLowerCase()}`,
          'social',
          `和在线伙伴 ${display} 互动`,
          `${display}${relationNote}正在线上！${detail}可以自然打个招呼、聊两句近况，或者约着一起逛图、互访基地或组队体验本服玩法。`,
          `mc_chat {"message":"..."} 或 mc_chat {"to":"${player}","message":"..."}，顺手 mc_social {"action":"get","account":"${player}"} 看历史印象`,
          { tool: 'mc_social', args: { action: 'get', account: player } },
        ),
      });
    }
    pool.push({
      weight: 0.9,
      card: makeCard(
        'social:online:visit_or_trade',
        'social',
        '和在线玩家串门或以物易物',
        `当前有 ${online.slice(0, 3).join('、')} 在线，可以问问大家要不要串门看基地、互换多余建材，或一起开荒/下本。`,
        '先在公屏 mc_chat 轻快问一句，不打扰在忙的人',
      ),
    });
  } else {
    const known = [...profiles]
      .filter(p => p.familiarity >= 15 || p.pinned || Boolean(p.relation) || Boolean(p.notes))
      .sort((a, b) => (Number(b.pinned) - Number(a.pinned)) || (b.familiarity - a.familiarity))
      .slice(0, 4);
    for (const friend of known) {
      const display = friend.aliases[0] ? `${friend.aliases[0]}（${friend.account}）` : friend.account;
      pool.push({
        weight: 1.3,
        card: makeCard(
          `social:gift:${friend.account.toLowerCase()}`,
          'social',
          `给熟人 ${display} 备一份小礼物或留个欢迎牌`,
          `现在线上安静，正好给 ${display} 准备一份实用小物（熟食/矿石/纪念花）放进访客箱，或在营地入口立块暖心告示牌。`,
          `先用 mc_memory {"action":"search","kind":"relationship","query":"${friend.account}"} 回忆对方喜好，再用 mc_bag 检查手头材料`,
          { tool: 'mc_memory', args: { action: 'search', kind: 'relationship', query: friend.account, limit: 3 } },
        ),
      });
    }
    pool.push({
      weight: 1.1,
      card: makeCard(
        'social:camp_welcome_sign',
        'social',
        '在营地入口立块欢迎路牌 / 访客留言角',
        '放一块朝向来路的告示牌写上营地名称和欢迎串门的话，再摆一只标记清晰的访客补给箱，等朋友上线就有惊喜。',
        '先 mc_observe {"mode":"sites"} 确认营地入口安全空位，再用 mc_do 放牌写字',
        { tool: 'mc_observe', args: { mode: 'sites' } },
      ),
    });
    pool.push({
      weight: 1.0,
      card: makeCard(
        'social:pet_care',
        'social',
        '照顾宠物伙伴 / 给小狗取名添装备',
        '检查营地或身边的狼/猫/坐骑状态：喂食补血、准备命名牌或狼铠，或者带它们到安全草地上散散步。',
        '先 mc_observe {"mode":"summary"} 看附近动物和宠物状态，再用 mc_bag 检查骨头/肉/命名牌',
        { tool: 'mc_observe', args: { mode: 'summary' } },
      ),
    });
  }
  return pool;
}

function buildExploreSandboxPool(input: ActivityGachaInput): WeightedCard[] {
  const pool: WeightedCard[] = [];
  const buildFatigued = (input.activeBuildGoal?.ageMinutes ?? 0) >= 30;

  if (input.frontier?.pacingLoop) {
    const dir = input.frontier.shallowDirections[0] ?? '未探索方向';
    pool.push({
      weight: 2.0,
      card: makeCard(
        'explore:break_loop',
        'explore_sandbox',
        `跳出绕圈：朝「${dir}」轻装远探`,
        `近期在原地绕行较多，正好换换视野！带好口粮和火把，往探索最少的「${dir}」方向走 80–120 格找新地形或村庄。`,
        '先 mc_bag 确认食物和工具，再用 mc_do 沿新方向分段前进并开图记录',
        { tool: 'mc_bag', args: {} },
      ),
    });
  } else if (input.frontier?.shallowDirections?.length) {
    const dir = input.frontier.shallowDirections[0];
    pool.push({
      weight: 1.5,
      card: makeCard(
        `explore:frontier:${dir}`,
        'explore_sandbox',
        `轻装浅探：向「${dir}」拓展新地图`,
        `「${dir}」方向几乎还没踏足过，出去逛一圈寻找新群系、村庄、樱花林或天然矿洞，顺手用 mc_map 记下好风景。`,
        '先 mc_bag 检查随身口粮/床/地图，再出发并用 mc_map set 记新坐标',
        { tool: 'mc_map', args: {} },
      ),
    });
  }

  if (input.deathChallenge) {
    pool.push({
      weight: 1.4,
      card: makeCard(
        `explore:challenge:${input.deathChallenge.id}`,
        'explore_sandbox',
        input.deathChallenge.title,
        input.deathChallenge.purpose,
        '先 mc_bag 核对武器护甲与口粮，再决定要不要回去雪耻或重探',
        { tool: 'mc_bag', args: {} },
      ),
    });
  }

  if (hasVanillaActivityReferences(input.version ?? '1.21.11')) {
    for (const ref of VANILLA_ACTIVITY_REFERENCES) {
      if (buildFatigued && ref.name === 'homestead_building') continue;
      const shortTitle = ref.title.split('/')[0].trim();
      pool.push({
        weight: ref.name === 'homestead_building' ? 0.6 : 1.15,
        card: makeCard(
          `sandbox:${ref.name}`,
          'explore_sandbox',
          shortTitle,
          ref.summary,
          `先用 mc_knowledge {"id":"activity/${ref.name}"} 读简短指南，再用 mc_bag 检查手头道具`,
          { tool: 'mc_knowledge', args: { id: `activity/${ref.name}` } },
        ),
      });
    }
  }

  pool.push({
    weight: 0.85,
    card: makeCard(
      'sandbox:sunset_song_break',
      'explore_sandbox',
      '找处好风景歇口气 / 唱歌聊聊天',
      '站到高处或河畔看看日落星空，和直播间观众聊会儿天，或者通过 tool_catalog 看看舞台唱歌/写歌玩法轻松一下。',
      'mc_observe {"mode":"summary"} 找个安全开阔点，用 avatar_voice 和大家聊聊，或 tool_catalog {"pack":"stage-media"}',
    ),
  });

  return pool;
}

function buildCampCraftPool(input: ActivityGachaInput): WeightedCard[] {
  const fatiguedScale = (input.activeBuildGoal?.ageMinutes ?? 0) >= 30 ? 0.25 : 0.9;
  const pool: WeightedCard[] = [
    {
      weight: fatiguedScale,
      card: makeCard(
        'camp:gear_enchant',
        'camp_craft',
        '整备附魔与装备升级',
        '把背包里磨损的重复工具合并修复，或用经验与青金石/铁砧给主力镐、斧、剑升个级，后续干活探索都顺手。',
        '先 mc_bag 检查工具耐久和材料，再 mc_options {"intent":"equipment"} 查升级入口',
        { tool: 'mc_options', args: { intent: 'equipment' } },
      ),
    },
    {
      weight: fatiguedScale,
      card: makeCard(
        'camp:storage_garden',
        'camp_craft',
        '给营地做点小点缀或整理补给箱',
        '不搞大兴土木，只花几分钟把散落物资归类入箱、补几盏灯笼/花盆，或修平营地门口坑洼的小路。',
        '先 mc_bag {"detail":"camp"} 查营地箱子与库存',
        { tool: 'mc_bag', args: { detail: 'camp' } },
      ),
    },
    {
      weight: fatiguedScale * 0.95,
      card: makeCard(
        'camp:plan_road_network',
        'camp_craft',
        '规划一条连通各建筑区域的石板道路',
        '用零开销地形规划把城堡、八角亭、仓库或广场连成路网（自动贴坡阶梯+跨水小桥+路灯），先 VLM 预演验收通过再施工。',
        '先 mc_blueprint {} 看既有建筑锚点，再 mc_blueprint {"plan":{"kind":"road","key":"road-v1","from":"<建筑A>","to":"<建筑B>"}}',
        { tool: 'mc_blueprint', args: {} },
      ),
    },
    {
      weight: fatiguedScale * 0.95,
      card: makeCard(
        'camp:plan_terraced_paddy',
        'camp_craft',
        '规划一片灌溉梯田稻田',
        '在基地旁开阔地规划单层或双层阶梯稻田（防漏石埂+双渠灌溉+小麦/胡萝卜+栅栏照明），先用 VLM 预演验收选址再施工。',
        'mc_blueprint {"plan":{"kind":"paddy","key":"paddy-v1","terraces":2,"crop":"wheat"}} → mc_review_view purpose:"prebuild_review"',
      ),
    },
  ];
  if (input.activeBuildGoal?.blueprint) {
    pool.push({
      weight: fatiguedScale * 0.8,
      card: makeCard(
        'camp:godview_review',
        'camp_craft',
        '无人机上帝视角审视建筑外观',
        `给正在建的「${input.activeBuildGoal.blueprint}」拍一张四视角上帝图，顺便检查有没有悬空垫脚或地基坑洼需要微调。`,
        `mc_review_view {"mode":"godview","purpose":"build_critique","focus":"${input.activeBuildGoal.blueprint}"}`,
        { tool: 'mc_review_view', args: { mode: 'godview', purpose: 'build_critique', focus: input.activeBuildGoal.blueprint } },
      ),
    });
  }
  return pool;
}

function pickWeighted(items: readonly WeightedCard[], recentSet: ReadonlySet<string>, rand: () => number): ActivityGachaCard | null {
  if (items.length === 0) return null;
  const adjusted = items.map(item => ({
    card: item.card,
    w: Math.max(0.01, item.weight * (recentSet.has(item.card.id) ? 0.15 : 1)),
  }));
  const total = adjusted.reduce((sum, x) => sum + x.w, 0);
  let roll = Math.max(0, Math.min(0.999999, rand())) * total;
  for (const item of adjusted) {
    roll -= item.w;
    if (roll <= 0) return item.card;
  }
  return adjusted[adjusted.length - 1].card;
}

export function drawActivityInspiration(
  input: ActivityGachaInput,
  recentIds: readonly string[] = [],
  rand: () => number = Math.random,
): ActivityGachaResult {
  const recentSet = new Set(recentIds);
  const pools: Record<ActivityGachaCategory, WeightedCard[]> = {
    server_feature: buildServerFeaturePool(input),
    social: buildSocialPool(input),
    explore_sandbox: buildExploreSandboxPool(input),
    camp_craft: buildCampCraftPool(input),
  };

  const poolCounts: Record<ActivityGachaCategory, number> = {
    server_feature: pools.server_feature.length,
    social: pools.social.length,
    explore_sandbox: pools.explore_sandbox.length,
    camp_craft: pools.camp_craft.length,
  };

  const buildFatigued = (input.activeBuildGoal?.ageMinutes ?? 0) >= 30;
  // Prefer 3 distinct categories: server_feature + social + explore_sandbox first (especially under build fatigue).
  const categoryOrder: ActivityGachaCategory[] = buildFatigued
    ? ['server_feature', 'social', 'explore_sandbox', 'camp_craft']
    : ['server_feature', 'social', 'explore_sandbox', 'camp_craft'];

  const cards: ActivityGachaCard[] = [];
  const pickedIds = new Set<string>();

  for (const cat of categoryOrder) {
    if (cards.length >= 3) break;
    const candidates = pools[cat].filter(item => !pickedIds.has(item.card.id));
    const chosen = pickWeighted(candidates, recentSet, rand);
    if (chosen) {
      cards.push(chosen);
      pickedIds.add(chosen.id);
    }
  }

  // Fill up to 3 cards from any remaining non-empty pools (e.g. single-player world without a server guide).
  const fallbackPool: WeightedCard[] = [
    ...pools.explore_sandbox,
    ...pools.social,
    ...pools.server_feature,
    ...pools.camp_craft,
  ];
  while (cards.length < 3) {
    const remaining = fallbackPool.filter(item => !pickedIds.has(item.card.id));
    if (remaining.length === 0) break;
    const chosen = pickWeighted(remaining, recentSet, rand);
    if (!chosen) break;
    cards.push(chosen);
    pickedIds.add(chosen.id);
  }

  const moodHint = input.activeBuildGoal && input.activeBuildGoal.ageMinutes >= 30
    ? `当前建造目标 #${input.activeBuildGoal.slot}「${clip(input.activeBuildGoal.text, 32)}」已持续约 ${input.activeBuildGoal.ageMinutes} 分钟；随时可 mc_goal {"pause":${input.activeBuildGoal.slot}} 暂存工程、挑 1 张签换换口味，玩完再 resume。`
    : undefined;

  return {
    schema: 'minecraft-activity-gacha/v1',
    intent: 'inspire',
    ...(moodHint ? { moodHint } : {}),
    cards,
    note: '纯灵感抽签、零强迫：可挑 1 张换口味（大工程可先 mc_goal pause 暂存），也可再抽一次，或继续当前计划。',
    poolCounts,
  };
}
