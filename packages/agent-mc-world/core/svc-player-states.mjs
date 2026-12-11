// SVC protocol 20. PlayerStatesPacket replaces the registry; PlayerStatePacket
// updates a UUID and RemovePlayerStatePacket removes it. Keep display names off
// the status path: the Minecraft connection already owns player identity.
export const formatUuid = (buffer, at) => {
  const hex = buffer.toString('hex', at, at + 16);
  return [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join('-');
};

export class SvcPlayerStates {
  rows = new Map();

  update(channel, data) {
    const suffix = typeof channel === 'string'
      ? (channel.startsWith('voicechat:') ? channel.slice(10) : channel.startsWith('vc:') ? channel.slice(3) : '')
      : '';
    if (suffix === 'remove_state') {
      if (data.length === 16) this.rows.delete(formatUuid(data,0));
      return;
    }
    const batch = suffix === 'states';
    if (!batch && suffix !== 'state') return;
    let at = batch ? 4 : 0;
    if (data.length < at) return;
    const count = batch ? data.readInt32BE(0) : 1;
    if (count < 0 || count > Math.floor((data.length-at)/20)) return;
    const next = new Map(), observedAt = new Date().toISOString();
    for (let i=0;i<count;i++) {
      if (at + 19 > data.length) return;
      const disabled = data[at++] !== 0, disconnected = data[at++] !== 0;
      const id = formatUuid(data,at); at += 16;
      let nameBytes = 0, shift = 0;
      while (at < data.length && shift <= 14) {
        const b = data[at++];
        nameBytes += (b & 127) << shift;
        if (b < 128) break;
        shift += 7;
      }
      if (shift > 14 || nameBytes > 32767 * 3 || at + nameBytes >= data.length) return;
      at += nameBytes;
      let groupId = null;
      if (data[at++]) {
        if (at + 16 > data.length) return;
        groupId = formatUuid(data,at); at += 16;
      }
      next.set(id,{uuid:id,disabled,disconnected,groupId,observedAt});
    }
    if (at !== data.length) return;
    if (batch) this.rows = next;
    else for (const [id, state] of next) this.rows.set(id,state);
  }

  get(id) {
    const state = this.rows.get(id?.toLowerCase());
    return state ? {...state} : null;
  }
}
