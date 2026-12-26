import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { observedBlock } from './perception-sight.ts';
import { SIGN_RE } from './receipt.ts';
import { signTextSnapshot } from './sign-read.ts';

type Step = {
  do: string;
  judgment: string | null;
  state: string;
  verify?: readonly unknown[] | null;
};

const signWord = /告示牌|路牌|(?:^|[^a-z0-9_])(?:[a-z0-9_]+_)?sign\b/i;
const signWriting = /写(?:上|好|入|下|明|字|欢迎|内容|标语)|题字|\b(?:write|inscribe|label)\b/i;
const place = /(?:放(?:置|下|上|好)?|立(?:起|好)?|竖起|挂上?|插上?|贴上|安装|摆上?|装上|\b(?:place|install|erect)\b)\s*(?:(?:一|1)(?:张|块|面|座|个|根|支))?\s*(?:an?\s+|the\s+)?(?:minecraft:)?/ig;
const alternative = /或|任选|也可|替代|二选一|\bor\b/i;
const family = (id: string) => id.replace(/_wall_(?=(?:hanging_)?sign$)/, '_')
  .replace(/^(soul_|redstone_)?wall_torch$/, '$1torch');

/** Narrow free-form checkpoints to a single declared output. Do not interpret
 * a supply run, a site survey, optional material or a generic waypoint as a
 * placed block. Explicit mechanical probes already have their own evaluator. */
function placementIntent(step: Step, blocks: object | undefined) {
  if (step.state !== 'pending' || !step.judgment || step.verify?.length) return;
  const instruction = step.do.normalize('NFKC');
  const criterion = step.judgment.normalize('NFKC');
  if (alternative.test(instruction + ' ' + criterion) ||
      /拆除|回收|取回|移走|不要放|不放|未放|规划|可否|能否|是否|预演|选址|材料清单|\b(?:remove|plan|preview)\b/i.test(instruction)) return;
  const signs = signWord.test(criterion) && signWord.test(instruction);
  const written = signs && signWriting.test(instruction) && !/不写|留空|空白|稍后写/.test(instruction);
  const objects = [...instruction.matchAll(place)].map(m => instruction.slice(m.index! + m[0].length));
  if (!objects.length && !written) return;
  const ids = (s: string) => (s.toLowerCase().match(/[a-z][a-z0-9_]*/g) ?? [])
    .filter(id => (blocks && Object.hasOwn(blocks, id)) || SIGN_RE.test(id));
  const outputs = new Set(objects.flatMap(s => {
    const id = /^([a-z][a-z0-9_]*)\b/i.exec(s)?.[1];
    return id ? ids(id).map(family) : [];
  }));
  const names = [...new Set(ids(criterion).map(family).filter(id => outputs.has(id)))];
  if (signs && (written || objects.some(s => /^(?:(?:[\u4e00-\u9fff]{0,4})?(?:告示牌|路牌)|(?:[a-z0-9_]+_)?sign\b)(?!旁|边|下方|上方|附近)/i.test(s)))) {
    const signIds = [...new Set([...outputs, ...ids(criterion).map(family)])]
      .filter(id => id !== 'sign' && SIGN_RE.test(id));
    if (signIds.length > 1) return;
    return { name: signIds[0] ?? '告示牌', sign: true, written };
  }
  if (names.length !== 1 || !blocks || outputs.size !== 1) return;
  return { name: names[0], sign: false, written: false };
}

/** A necessary check, not a construction/ownership certificate. The host
 * still judges content and intent. Never persist a second copy of sign text,
 * read a concealed tile or demand re-observation on a replay after travel. */
export function placementJudgmentIssue(bot: Bot | null | undefined, step: Step, claim: string): string | undefined {
  const want = placementIntent(step, bot?.registry?.blocksByName);
  if (!want) return;
  const site = /[\[(]\s*(-?\d{1,8})\s*,\s*(-?\d{1,4})\s*,\s*(-?\d{1,8})\s*[\])]/g;
  const places = [...claim.normalize('NFKC').matchAll(site)];
  const fixed = [...step.judgment!.normalize('NFKC').matchAll(site)];
  const hint = (want.written ? '缺牌先备料放牌，写字用 use(at,text)。' : '')
    + '现场核对后，在 judgment 写成品方块坐标 [x,y,z]，不要写站位或支撑格。任务变更先修订计划。';
  if (!places.length || places.length > 4) return '需核实' + want.name + '。' + hint;
  const seen = new Set<string>();
  for (const [, sx, sy, sz] of places) {
    const at = new Vec3(+sx, +sy, +sz);
    if (fixed.length === 1 && !at.equals(new Vec3(+fixed[0][1], +fixed[0][2], +fixed[0][3]))) continue;
    if (!bot?.entity || typeof bot.blockAt !== 'function' || !observedBlock(bot, at)) continue;
    const block = bot.blockAt(at);
    if (!block) continue;
    seen.add(block.name);
    if (want.name === '告示牌' ? !SIGN_RE.test(block.name) : family(block.name) !== want.name) continue;
    if (!want.written) return;
    const text = signTextSnapshot(block);
    if (text?.front?.trim() || text?.back?.trim()) return;
    seen.add(text?.front != null && text.back != null ? '两面空白' : '未收到可核实的文字');
  }
  const found = seen.size ? '所报位置仅核到 ' + [...seen].join('、') : '所报位置当前不可见或未加载';
  return '要求' + (want.written ? '写过字的' : '') + want.name + '，' + found + '。' + hint;
}
