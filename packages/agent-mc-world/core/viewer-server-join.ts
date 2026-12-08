import { BlockList, isIP } from 'node:net';
import { parseMinecraftServerAddress } from './server-address.ts';

export interface ViewerServerJoin {
  address: string;
  port: number;
  title?: string;
}

// Public labels for players, not the resolved peer, handshake host or a local proxy.
// Conservatively exclude special-use ranges even when a local route can reach them.
const privateIPv4 = new BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3],
] as const) privateIPv4.addSubnet(address, prefix, 'ipv4');
const globalIPv6 = new BlockList();
globalIPv6.addSubnet('2000::', 3, 'ipv6');
const specialIPv6 = new BlockList();
for (const [address, prefix] of [
  ['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20],
] as const) specialIPv6.addSubnet(address, prefix, 'ipv6');

function publicHost(host: string): string | null {
  const normalized = host.toLowerCase().replace(/\.$/, '');
  const ip = isIP(normalized);
  if (ip === 4) return privateIPv4.check(normalized, 'ipv4') ? null : normalized;
  if (ip === 6) return !normalized.includes('%') && globalIPv6.check(normalized, 'ipv6')
    && !specialIPv6.check(normalized, 'ipv6') ? normalized : null;
  if (normalized.length > 253) return null;
  const labels = normalized.split('.');
  if (labels.length < 2 || !/^[a-z]/.test(labels.at(-1)!)
    || /(?:^|\.)(?:localhost|local|lan|internal|intranet|corp|home|test|invalid|example|onion|alt)$/.test(normalized)
    || normalized.endsWith('.home.arpa') || normalized === 'home.arpa'
    || labels.some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return null;
  return normalized;
}

/** Expose only a public server label and a whitelisted presentation title. */
export function viewerServerJoin(address: string, port: number, title?: string): ViewerServerJoin | null {
  if (typeof address !== 'string' || !Number.isInteger(port) || port < 1 || port > 65535) return null;
  const host = publicHost(address);
  if (!host) return null;
  const safeTitle = typeof title === 'string' ? title.trim() : '';
  return { address: host, port, ...(safeTitle && safeTitle.length <= 80
    && !/[\p{Cc}\p{Cf}]/u.test(safeTitle) ? { title: safeTitle } : {}) };
}

function explicitJoin(value: string, title?: string): ViewerServerJoin | null {
  try {
    const { host, port } = parseMinecraftServerAddress(value);
    return viewerServerJoin(host, port, title);
  } catch {
    return null;
  }
}

export function viewerServerAddressError(value: unknown): string | null {
  if (value === undefined || value === '' || value === 'off' || (typeof value === 'string' && explicitJoin(value))) return null;
  return 'viewerServerAddress must be a public Java server address, empty for automatic display, or off.';
}

export function configuredViewerServerJoin(config: {
  host: string;
  port: number;
  viewerServerAddress?: string;
  viewerServerTitle?: string;
}): ViewerServerJoin | null {
  if (config.viewerServerAddress === 'off') return null;
  if (config.viewerServerAddress) return explicitJoin(config.viewerServerAddress, config.viewerServerTitle);
  return viewerServerJoin(config.host, config.port, config.viewerServerTitle);
}

/** A private socket is useful to suppress an automatic label, never as the label itself. */
export function hasPrivateViewerServerPeer(address: string | undefined): boolean {
  if (!address) return false;
  const peer = address.replace(/^::ffff:(?=[0-9.]+$)/i, '');
  return isIP(peer) !== 0 && publicHost(peer) === null;
}

export function formatViewerServerJoinAddress(join: Pick<ViewerServerJoin, 'address' | 'port'>): string {
  const host = join.address.includes(':') ? `[${join.address}]` : join.address;
  return join.port === 25565 ? host : `${host}:${join.port}`;
}

export function resolvedPublicServerAddress(
  config: { host: string; port: number; viewerServerAddress?: string; viewerServerTitle?: string },
  peerAddress?: string,
): { join: ViewerServerJoin | null; address: string | null } {
  const join = configuredViewerServerJoin(config);
  if (!join) return { join: null, address: null };
  if (!config.viewerServerAddress && hasPrivateViewerServerPeer(peerAddress)) {
    return { join: null, address: null };
  }
  return { join, address: formatViewerServerJoinAddress(join) };
}
