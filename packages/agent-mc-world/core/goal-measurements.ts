// A visit at a stated height is sampled on the body, never inferred from
// coordinates in a note. Other parts of a judgment remain self-reported.
export type HeightSample = {dimension: string; y: number; observedAt: number};
type Step = {judgment: string | null};
const survey = /是否|能否|有没有|可否|能不能|[?？]|\b(?:whether|check if)\b/iu;

export function arrivalHeight(step: Step) {
  const criterion = step.judgment?.normalize('NFKC').replace(/−/gu, '-');
  if (!criterion || survey.test(criterion) || /或|否则|无需|不必|不要求|不需要|除非|\bor\b/iu.test(criterion)) return;
  // Only a single unambiguous bound on the player's arrival, not a vein,
  // a structure seen in the distance or a range to be surveyed.
  const match = /(?:(?:到达|抵达)(?:高度)?|站在|走到|\b(?:reach|stand at|arrive at)\s+)\s*Y\s*(>=|<=|≥|≤)\s*(-?\d{1,6})(?![\d.])/iu.exec(criterion);
  if (!match || /[≥≤]|[<>]=/u.test(criterion.slice(match.index + match[0].length))) return;
  return {atLeast: match[1] === '>=' || match[1] === '≥', y: Number(match[2])};
}

export function heightIssue(step: Step, sample: HeightSample | undefined, at: number): string | undefined {
  const bound = arrivalHeight(step);
  if (!bound) return;
  const threshold = 'Y' + (bound.atLeast ? '≥' : '≤') + bound.y;
  if (typeof sample?.dimension !== 'string' || !sample.dimension.trim() || !Number.isFinite(at) || !Number.isSafeInteger(sample.y) || sample.observedAt !== at) {
    return '需要同世界到达 ' + threshold + ' 时的脚下读数。站稳后核验，暂时无法到达用 block 记录';
  }
  if (bound.atLeast ? sample.y < bound.y : sample.y > bound.y) {
    return '脚下实测 Y=' + sample.y + '，未到 ' + threshold + '。保留本步，换路线或用 block 记录阻碍';
  }
}

// A binding identifies the attempt. It does not mean the counter moved.
// Only interpret a progress delta for an explicit progress requirement.
// This never upgrades the note to mechanical verification.
export function progressIssue(step: Step, note: string, verifiedAttempt?: string): string | undefined {
  const criterion = step.judgment;
  if (!criterion || survey.test(criterion)
      || !/(?:进度(?:有|已)?(?:增加|提升|增长|上涨)|\bprogress (?:increases?|increased)\b)/iu.test(criterion)) return;
  if (/(?:\bstatus\b|服务器|服务端)/iu.test(criterion) && !verifiedAttempt) {
    return '本步需要绑定原任务的状态回执。先核对原目标，未绑定的草稿不能凭文字确认进度';
  }
  const text = note.normalize('NFKC');
  // A failure may precede a correction. Inspect only the latest progress
  // statement, not unrelated changes in distance, supplies or elevation.
  const label = /进度|\bprogress\b/giu;
  let last = -1;
  for (const m of text.matchAll(label)) last = m.index + m[0].length;
  if (last >= 0) {
    const tail = text.slice(last);
    const change = /^\s*[:=]?\s*(?:从|由|from)?\s*(\d{1,9})(?:\s*\/\s*(\d{1,9}))?\s*(?:→|->|到|至|升至|增至|变为|增加到|to)\s*(\d{1,9})(?:\s*\/\s*(\d{1,9}))?(?![\d./]|\s*\/)/iu.exec(tail);
    const before = text.slice(Math.max(0,last-24),last);
    if (change && !/(?:预期|预计|计划|假设|如果|假如|应当|希望|expected)\s*(?:进度|progress)$/iu.test(before)
        && !/^[^。;\n]{0,24}(?:未变|没变|未确认|未生效|待核验|假设|预计|unconfirmed)/iu.test(tail)
        && change[2] === change[4] && Number(change[3]) > Number(change[1])
        && (!change[4] || Number(change[3]) <= Number(change[4]))) return;
  }
  return '本步要求进度实际增加。按同一目标的两次实测回执写“进度 前值→后值”，受阻、未变或无读数用 block，勿猜数';
}
