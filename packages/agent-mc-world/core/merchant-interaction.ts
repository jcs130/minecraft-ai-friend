import type { SkillCall } from './skills.ts';
import { consumesOpenWindow } from './window-semantics.ts';

/** An offer index belongs to the native trade protocol. A player-shaped
 * merchant can open the same window without supporting indexed trade. */
export function nativeMerchant(target: unknown): target is 'villager' | 'wandering_trader' {
  return target === 'villager' || target === 'wandering_trader';
}

export const OFFER_TARGET_ERROR = 'use 的 index 只适用于 villager 或 wandering_trader 的原版报价。其他实体不支持按序号成交，勿换号重试或改填实体类型。先查服务器交易入口。';

export function merchantInspection(value: unknown): value is {
  kind:'merchant-window'; action:'inspect'; tradeSubmitted:false; nativeOffers?:boolean;
} {
  if (!value || typeof value !== 'object') return false;
  const row = value as Record<string, unknown>;
  return row.kind === 'merchant-window' && row.action === 'inspect' && row.tradeSubmitted === false;
}

/** An indexed trade consumes its own merchant window. Reject an incompatible
 * batch before it can dispatch payment, including direct Executor callers.
 * An unindexed interaction may instead open an ordinary plugin menu. */
export function indexedTradeWindowIssue(steps: readonly SkillCall[]): string | undefined {
  for (let i = 0; i + 1 < steps.length; i++) {
    const call = steps[i];
    if (call.skill === 'use' && call.index !== undefined && consumesOpenWindow(steps[i+1])) {
      return '第 ' + (i+1) + ' 步 use.index 交易后会自动关窗，不能接依赖该窗口的 ' + steps[i+1].skill
        + '。本批未发送。先核对报价和交易授权，再单独提交一次，核实库存。';
    }
  }
}

export function closedMerchantHint(value:unknown): string | undefined {
  if (!merchantInspection(value)) return;
  return '交易窗口已关闭，本次只查看，未提交交易。不要重试同一菜单链。'
    + (value.nativeOffers === true
      ? '核对报价与授权后，用原实体的 use.index（从 1 起），勿用菜单槽号。'
      : '查服务器交易入口，勿猜槽号、报价序号或更换实体类型。');
}

// The generic inspection projection must not copy player or plugin window text.
export const INSPECTION_NOTE = '只查看并关闭交易窗口，未提交交易。请查服务器交易入口，勿把报价序号当菜单槽位。';

export function inspectionDetail(skill: string, outcome: string, observation: unknown, result?: string) {
  if (skill === 'use' && outcome === 'ok' && merchantInspection(observation))
    return observation.nativeOffers === true ? result : INSPECTION_NOTE;
}
