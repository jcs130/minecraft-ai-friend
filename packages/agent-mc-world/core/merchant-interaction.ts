/** An offer index belongs to the native trade protocol. A player-shaped
 * merchant can open the same window without supporting indexed trade. */
export function nativeMerchant(target: unknown): target is 'villager' | 'wandering_trader' {
  return target === 'villager' || target === 'wandering_trader';
}

export const OFFER_TARGET_ERROR = 'use 的 index 只适用于 villager 或 wandering_trader 的原版报价。其他实体不支持按序号成交，勿换号重试或改填实体类型。先查服务器交易入口。';

export function merchantInspection(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const row = value as Record<string, unknown>;
  return row.kind === 'merchant-window' && row.action === 'inspect' && row.tradeSubmitted === false;
}

// No display names, chat, window titles or inventory contents in this projection.
export const INSPECTION_NOTE = '只查看并关闭交易窗口，未提交交易。请查服务器交易入口，勿把报价序号当菜单槽位。';

export function inspectionDetail(skill: string, outcome: string, observation: unknown) {
  if (skill === 'use' && outcome === 'ok' && merchantInspection(observation)) return INSPECTION_NOTE;
}
