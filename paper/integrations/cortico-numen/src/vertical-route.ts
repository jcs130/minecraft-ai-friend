import { evaluateVerticalRoute, type VerticalCell, type VerticalSegment } from 'agent-mc-world/autonomy';

type Row = Record<string, unknown>;

/** Annotate only a fresh, matched native survey. No cache, retries or extra tool calls. */
export class NumenVerticalRoute {
  receipt(input: Row, raw: unknown): unknown {
    const r = raw as Row | undefined;
    if (input.op !== 'act' || input.verb !== 'native' || input.name !== 'survey' ||
        (input.args as Row | undefined)?.ladders !== true || typeof input.request_id !== 'string' ||
        r?.request_id !== input.request_id || r.status !== 'completed' || r.terminal !== true || r.verb !== 'native')
      return raw;
    const survey = (r.data as Row | undefined)?.survey as Row | undefined;
    const ladders = survey?.ladders as Row | undefined;
    const segments = ladders?.segments;
    const dimension = survey?.dimension;
    if (!survey || ladders?.state !== 'found' || !Array.isArray(segments) || segments.length > 4 ||
        typeof dimension !== 'string' || !/^[a-z0-9_.-]+:[a-z0-9_./-]+$/.test(dimension)) return raw;
    const suggestions = segments.map((segment: VerticalSegment) => {
      const leg = evaluateVerticalRoute({ origin: survey.origin as VerticalCell, segment, maxSpan: 96 });
      if (leg.stage === 'stop') return leg;
      return { stage: leg.stage, step: {skill: 'goto', at: leg.at, walkOnly: true, dimension,
        ...(leg.stage === 'traverse' ? {viaLadder: leg.via} : {})} };
    });
    return {...r, verticalRoute: { suggestions, guidance:
      '仅作候选。不要以梯身为落点。approach 先到入口平台再重测梯子，traverse 单独执行一步并核实实际脚位，stop 换入口或路线。' }};
  }
}
