import { isIP } from 'node:net';

/** Java server notation. Does not connect or resolve DNS. */
export function parseMinecraftServerAddress(value: string, defaultPort = 25565): { host: string; port: number } {
  if (typeof value !== 'string' || !Number.isInteger(defaultPort) || defaultPort < 1 || defaultPort > 65535)
    throw new Error('Invalid Minecraft server address or default port.');
  const address = value.trim();
  if (!address || /[\s/@?#\\]/.test(address) || address.includes('://'))
    throw new Error('Enter a Minecraft server host or host:port, without a URL, path or credentials.');
  let host = address, port = defaultPort;
  if (address.startsWith('[')) {
    const parts = /^\[([^\]]+)\](?::([0-9]+))?$/.exec(address);
    if (!parts || isIP(parts[1]) !== 6) throw new Error('Invalid bracketed IPv6 Minecraft server address.');
    host = parts[1];
    if (parts[2] !== undefined) port = Number(parts[2]);
  } else if (address.includes(':') && isIP(address) !== 6) {
    const parts = /^([^:]+):([0-9]+)$/.exec(address);
    if (!parts) throw new Error('Invalid Minecraft server port. Use [IPv6]:port for IPv6 with a port.');
    host = parts[1]; port = Number(parts[2]);
  }
  if (isIP(host) === 0 && (host.length > 253 || !/^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9.])?$/.test(host)))
    throw new Error('Invalid Minecraft server host.');
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error('Minecraft port must be an integer from 1 to 65535.');
  return { host, port };
}
