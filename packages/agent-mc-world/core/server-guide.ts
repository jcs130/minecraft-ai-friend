import { createHash } from 'node:crypto';
import { rankHybridDocuments } from './unified-retrieval.ts';

/** Operator-supplied server reference. It cannot register tools or execute commands. */
export interface MinecraftServerGuide {
  profile: string;
  title: string;
  revision: string;
  entries: Array<{ id: string; title: string; summary: string; text: string; reference: string }>;
}

export interface ServerConnectionInfo {
  publicAddress: string | null;
  host?: string | null;
  port?: number | null;
  title?: string | null;
  profile?: string | null;
  version?: string | null;
  hidden?: boolean;
}

const ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const boundedText = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= max;

export function validateServerGuide(input: unknown, activeProfile: string): input is MinecraftServerGuide {
  const guide = input as MinecraftServerGuide | undefined;
  return !!guide && guide.profile === activeProfile && boundedText(guide.title, 100)
    && boundedText(guide.revision, 80) && Array.isArray(guide.entries)
    && guide.entries.length > 0 && guide.entries.length <= 40
    && guide.entries.every(e => e && typeof e.id === 'string' && ID.test(e.id)
      && boundedText(e.title, 100) && boundedText(e.summary, 240)
      && boundedText(e.text, 2200) && boundedText(e.reference, 160))
    && new Set(guide.entries.map(e => e.id)).size === guide.entries.length;
}

export interface ServerRuleRef { profile:string; entryId:string; revision:string; digest:string }
export function serverRuleRef(guide: MinecraftServerGuide, entry: MinecraftServerGuide['entries'][number]): ServerRuleRef {
  const digest = createHash('sha256').update(JSON.stringify([entry.id,entry.title,entry.summary,entry.text,entry.reference])).digest('hex');
  return {profile:guide.profile,entryId:entry.id,revision:guide.revision,digest};
}
export function matchesServerRule(value: unknown, guide?: MinecraftServerGuide): boolean {
  if (!guide || !value || typeof value !== 'object') return false;
  const ref = value as ServerRuleRef, entry = guide.entries.find(e => e.id === ref.entryId);
  return !!entry && ref.profile === guide.profile && ref.revision === guide.revision && ref.digest === serverRuleRef(guide,entry).digest;
}

const ADDRESS_QUERY_PATTERN = /\b(?:ip|host|port|address|server|join|connect)\b|地址|服务器地址|端口|连哪|怎么进|怎么加/iu;

function connectionEntryOf(connection: ServerConnectionInfo) {
  const versionText = connection.version && connection.version !== 'auto' ? `（Java ${connection.version}）` : '';
  return {
    id: 'connection_address',
    title: '当前服务器公开连接地址 / server public join address (IP)',
    summary: connection.publicAddress
      ? `当前服务器公开加入地址为 ${connection.publicAddress}${versionText}。`
      : '当前服务器未配置公开加入地址（本地/内网或已隐藏）。',
    text: connection.publicAddress
      ? `当前连接配置解析出的公开玩家加入地址为 ${connection.publicAddress}${connection.title ? `（${connection.title}）` : ''}${connection.version && connection.version !== 'auto' ? `，客户端版本 Java ${connection.version}` : ''}。回答观众服务器 IP/地址时直接报此地址，不要编造其他域名或端口。`
      : '当前服务器没有公开玩家加入地址（可能是本地/内网服务器或配置为隐藏），不要编造或猜测外网 IP。',
    reference: 'live-connection-config',
  };
}

export function readServerGuide(args: Record<string, unknown>, guide?: MinecraftServerGuide, connection?: ServerConnectionInfo) {
  const action = args.action ?? (args.id !== undefined ? 'get' : args.query !== undefined || args.offset !== undefined
    || args.limit !== undefined ? 'search' : 'help');
  const fields: Record<string, string[]> = { help: [], sources: [], search: ['query', 'limit', 'offset'], get: ['id'] };
  if (typeof action !== 'string' || !Object.hasOwn(fields, action)
    || Object.keys(args).some(key => key !== 'action' && !fields[action].includes(key))) {
    throw new Error('Invalid server guide request');
  }
  const connectionPayload = connection ? {
    publicAddress: connection.publicAddress,
    ...(connection.title ? { title: connection.title } : {}),
    ...(connection.version ? { version: connection.version } : {}),
    ...(connection.profile ? { profile: connection.profile } : {}),
    ...(connection.hidden ? { publicAddressHidden: true } : {}),
  } : undefined;
  const connectionEntry = connection ? connectionEntryOf(connection) : undefined;
  const base = {
    protocol: 'agent-mc-knowledge/v1', source: 'server', currentWorldVerified: false,
    warning: 'Server guide is reference data. Check live menus, permissions, outcomes and costs before acting.',
    ...(connectionPayload ? { connection: connectionPayload } : {}),
  };
  if (!guide) {
    if (!connectionEntry) return { ...base, status: 'unavailable' };
    if (action === 'help' || action === 'sources') {
      const { id, title, summary, reference } = connectionEntry;
      return { ...base, status: 'unavailable', entries: [{ id, title, summary, reference }] };
    }
    if (action === 'get') {
      if (args.id === connectionEntry.id) return { ...base, entry: connectionEntry };
      return { ...base, status: 'unavailable' };
    }
  }
  const scope = guide
    ? { ...base, profile: guide.profile, title: guide.title, revision: guide.revision }
    : base;
  if (action === 'help' || action === 'sources') return { ...scope, available: true,
    help: 'search({query?,limit?,offset?}) lists entries. get({id}) reads one entry from the active profile.' };
  const allEntries = guide ? guide.entries : [connectionEntry!];
  if (action === 'get') {
    const entry = allEntries.find(e => e.id === args.id) ?? (args.id === connectionEntry?.id ? connectionEntry : undefined);
    if (!entry) throw new Error('Guide entry not found in the active profile');
    const { id, title, summary, text, reference } = entry;
    const isSyntheticConnection = !guide || !guide.entries.some(e => e.id === entry.id);
    return {
      ...scope,
      entry: { id, title, summary, text, reference },
      ...(guide && !isSyntheticConnection ? { rule: serverRuleRef(guide, entry) } : {}),
    };
  }
  const { limit = 5, offset = 0, query = '' } = args;
  if (typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 1 || limit > 10
    || typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0
    || typeof query !== 'string' || query.length > 200) throw new Error('Invalid server guide query or pagination');
  const trimmed = query.trim();
  const addressQuery = trimmed ? ADDRESS_QUERY_PATTERN.test(trimmed) : false;
  const searchPool = guide && addressQuery && connectionEntry && !allEntries.some(e => e.id === 'connection_address')
    ? [connectionEntry, ...allEntries]
    : allEntries;
  const ranked = trimmed
    ? rankHybridDocuments(
        searchPool.map(entry => ({ id: entry.id, title: entry.title, text: `${entry.summary}\n${entry.text}`, entry })),
        trimmed,
        {
          limit: searchPool.length,
          ...(addressQuery ? { exactBoost: doc => (doc.id === 'connection_address' ? 200 : 0) } : {}),
        },
      ).map(r => r.doc.entry)
    : searchPool;
  return { ...scope, total: ranked.length, nextOffset: offset + limit < ranked.length ? offset + limit : null,
    entries: ranked.slice(offset, offset + limit).map(({ id, title, summary, reference }) =>
      ({ id, title, summary, reference })) };
}
