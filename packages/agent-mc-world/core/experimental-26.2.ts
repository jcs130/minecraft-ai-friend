/**
 * Optional Java 26.2 (protocol 776) stack.
 *
 * Official packed dependencies (minecraft-data 3.119.0 / mineflayer 4.39.0 /
 * minecraft-protocol 1.68.0) list 26.2 in protocolVersions but ship no data
 * and no protocol adapters. This module loads a locally locked, unpublished
 * vendor tree and must not replace the default official stack used by 1.21.1,
 * 1.21.11, 26.1 and other supported versions.
 *
 * Support is experimental. See vendor/experimental-26.2/SOURCE-LOCK.json.
 */
import { createRequire } from 'node:module';
import Module from 'node:module';

type ResolveFilename = (this: unknown, request: string, parent: NodeModule | undefined, ...rest: unknown[]) => string;
type ModuleWithHooks = typeof Module & { _resolveFilename: ResolveFilename };
const ModuleHooks = Module as ModuleWithHooks;
import net from 'node:net';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Bot, BotOptions } from 'mineflayer';
import officialMineflayer from 'mineflayer';
import { isUnusableResolvedAddress, resolveMinecraftConnectEndpoint, type ConnectEndpoint } from './connect-endpoint.ts';

const requireFromHere = createRequire(import.meta.url);
const requireFromMineflayer = createRequire(requireFromHere.resolve('mineflayer'));
const requireFromCodec = createRequire(requireFromMineflayer.resolve('minecraft-protocol'));
const requireFromRegistry = createRequire(requireFromMineflayer.resolve('prismarine-registry'));
const codecData: typeof import('minecraft-data') = requireFromCodec('minecraft-data');
const bodyData: typeof import('minecraft-data') = requireFromRegistry('minecraft-data');

function resolveExperimentalVendorRoot(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 8; i++) {
    const candidate = join(dir, 'vendor/experimental-26.2');
    if (existsSync(join(candidate, 'SOURCE-LOCK.json'))) return candidate;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return join(dirname(fileURLToPath(import.meta.url)), '../vendor/experimental-26.2');
}

const VENDOR_ROOT = resolveExperimentalVendorRoot();
const VENDOR_DATA = join(VENDOR_ROOT, 'minecraft-data');
const VENDOR_MINEFLAYER = join(VENDOR_ROOT, 'mineflayer');

export const JAVA_26_2_VERSION = '26.2';
export const JAVA_26_2_PROTOCOL = 776;
export const EXPERIMENTAL_26_2_STACK = 'experimental-26.2' as const;

export type ProtocolStackKind = 'official' | typeof EXPERIMENTAL_26_2_STACK;

export interface JavaProtocolStack {
  kind: ProtocolStackKind;
  minecraftVersion: string;
  protocol?: number;
  mineflayer: { createBot: (options: BotOptions) => Bot };
  experimental: boolean;
  /** The exact address measured by a status probe, retaining its handshake name. */
  endpoint?: ConnectEndpoint;
}

type JavaStatus = { name?: string; protocol?: number };
type JavaStatusTarget = { host: string; port: number; handshakeHost: string; timeoutMs?: number; signal?: AbortSignal };

export interface StackResolutionOptions {
  requestedVersion: string;
  host: string;
  port: number;
  handshakeHost?: string;
  publicDnsFallback?: boolean;
  pinnedAddresses?: readonly string[];
  dohResolvers?: readonly string[];
  connectTimeoutMs?: number;
  signal?: AbortSignal;
  /** Test seam: skip network and return this ping result. */
  ping?: () => Promise<JavaStatus | null>;
  /** Test seam: replace only the TCP status ping inside the default auto probe (retries still apply). */
  statusPing?: (options: JavaStatusTarget) => Promise<JavaStatus>;
  lookup?: import('./connect-endpoint.ts').EndpointLookup;
  fallbackLookups?: import('./connect-endpoint.ts').EndpointFallback[];
}

export class UnsupportedJavaProtocolError extends Error {
  readonly code = 'MINECRAFT_JAVA_PROTOCOL_UNSUPPORTED';
  readonly protocol: number | null;
  constructor(protocol: number | null) {
    super(protocol === null
      ? 'Minecraft 状态响应没有可用的 Java 协议号，请检查服务器版本或设定明确的版本'
      : `当前 Minecraft 客户端未验证 Java 协议 ${protocol}，请配置受支持的明确版本或更新核心`);
    this.name = 'UnsupportedJavaProtocolError';
    this.protocol = protocol;
  }
}

let dataHookInstalled = false;
let originalResolveFilename: ResolveFilename | undefined;

export function experimental26_2VendorRoot(): string {
  return VENDOR_ROOT;
}

export function isJava26_2Version(version: string | number | undefined | null): boolean {
  if (version == null) return false;
  if (typeof version === 'number') return version === JAVA_26_2_PROTOCOL;
  const text = String(version);
  if (text === JAVA_26_2_VERSION || text === String(JAVA_26_2_PROTOCOL)) return true;
  return /(?:^|[^\d])26\.2(?:[^\d]|$)/.test(text) && !/1\.26\.2/.test(text);
}

/** Synthetic fixture and unspecified addresses keep the native auto fallback. */
export function skipsAutoProtocolProbe(host: string): boolean {
  const h = host.trim().toLowerCase().replace(/\.$/, '');
  if (!h || h === '0.0.0.0' || h === '::') return true;
  if (h === 'test' || h === 'example' || h === 'invalid') return true;
  if (h.endsWith('.test') || h.endsWith('.example') || h.endsWith('.invalid')) return true;
  if (h === 'example.com' || h === 'example.net' || h === 'example.org') return true;
  if (h.endsWith('.example.com') || h.endsWith('.example.net') || h.endsWith('.example.org')) return true;
  return false;
}

export function installExperimentalMinecraftDataResolution(): void {
  if (dataHookInstalled) return;
  originalResolveFilename = ModuleHooks._resolveFilename;
  ModuleHooks._resolveFilename = function (this: unknown, request: string, parent: NodeModule | undefined, ...rest: unknown[]) {
    const parentFile = parent?.filename ? parent.filename.replaceAll('\\', '/') : '';
    const fromOverlay = parentFile.includes('/vendor/experimental-26.2/minecraft-data/');
    const fromVendor = parentFile.includes('/vendor/experimental-26.2/');
    if (!fromOverlay && (request === 'minecraft-data' || request.startsWith('minecraft-data/'))) {
      const target = request === 'minecraft-data' ? join(VENDOR_DATA, 'index.js') : join(VENDOR_DATA, request.slice('minecraft-data/'.length));
      return originalResolveFilename!.call(this, target, parent, ...rest as []);
    }
    if (fromVendor && (request === 'minecraft-protocol' || request.startsWith('minecraft-protocol/'))) {
      const target = request === 'minecraft-protocol'
        ? join(VENDOR_ROOT, 'minecraft-protocol/src/index.js')
        : join(VENDOR_ROOT, 'minecraft-protocol', request.slice('minecraft-protocol/'.length));
      return originalResolveFilename!.call(this, target, parent, ...rest as []);
    }
    return originalResolveFilename!.call(this, request, parent, ...rest as []);
  };
  dataHookInstalled = true;
}

/** For tests only: remove the process-wide minecraft-data hook. */
export function uninstallExperimentalMinecraftDataResolution(): void {
  if (!dataHookInstalled || !originalResolveFilename) return;
  ModuleHooks._resolveFilename = originalResolveFilename;
  dataHookInstalled = false;
  originalResolveFilename = undefined;
}

export function loadExperimentalMineflayer(): { createBot: (options: BotOptions) => Bot } {
  installExperimentalMinecraftDataResolution();
  return requireFromHere(VENDOR_MINEFLAYER) as { createBot: (options: BotOptions) => Bot };
}

function writeVarInt(n: number): Buffer {
  const out: number[] = [];
  let v = n >>> 0;
  while (true) {
    if ((v & ~0x7f) === 0) { out.push(v); break; }
    out.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  return Buffer.from(out);
}

function writeString(s: string): Buffer {
  const b = Buffer.from(s, 'utf8');
  return Buffer.concat([writeVarInt(b.length), b]);
}

function writeUShort(n: number): Buffer {
  const b = Buffer.alloc(2);
  b.writeUInt16BE(n, 0);
  return b;
}

function frame(...parts: Buffer[]): Buffer {
  const body = Buffer.concat(parts);
  return Buffer.concat([writeVarInt(body.length), body]);
}

function readVarInt(buf: Buffer, offset: number): { value: number; offset: number } | null {
  let n = 0, shift = 0, i = offset;
  while (i < buf.length) {
    const b = buf[i++];
    if (shift === 28 && (b & 0xf0) !== 0) throw new Error('varint too long');
    n |= (b & 0x7f) << shift;
    if ((b & 0x80) === 0) return { value: n, offset: i };
    shift += 7;
    if (shift > 35) throw new Error('varint too long');
  }
  return null;
}

/** Status ping that keeps handshake host separate from the TCP address. */
export function pingJavaStatus(options: JavaStatusTarget): Promise<JavaStatus> {
  const { host, port, handshakeHost, timeoutMs = 10_000, signal } = options;
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const sock = net.connect({ host, port });
    let buf = Buffer.alloc(0);
    let settled = false;
    const done = (err: unknown, value?: JavaStatus) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      try { sock.destroy(); } catch { /* already closed */ }
      if (err) reject(err);
      else resolve(value!);
    };
    const abort = () => done(signal?.reason ?? new Error('status ping cancelled'));
    const timer = setTimeout(() => done(new Error('status ping timeout')), timeoutMs);
    signal?.addEventListener('abort', abort, { once: true });
    sock.on('error', (err) => done(err instanceof Error ? err : new Error(String(err))));
    sock.on('connect', () => {
      const handshake = frame(
        writeVarInt(0x00),
        writeVarInt(-1),
        writeString(handshakeHost),
        writeUShort(port),
        writeVarInt(1),
      );
      sock.write(Buffer.concat([handshake, frame(writeVarInt(0x00))]));
    });
    sock.on('data', (chunk) => {
      try {
        if (buf.length + chunk.length > 65_536) throw new Error('status response too large');
        buf = Buffer.concat([buf, chunk]);
        if (buf.length >= 5 && buf.subarray(0, 5).toString('ascii') === 'HTTP/')
          throw new Error('status ping received an HTTP response');
        const len = readVarInt(buf, 0);
        if (!len) return;
        if (len.value <= 0 || len.value > 65_531) throw new Error('invalid status frame length');
        const frameEnd = len.offset + len.value;
        if (buf.length < frameEnd) return;
        const payload = buf.subarray(len.offset, frameEnd);
        const id = readVarInt(payload, 0);
        const strLen = id && readVarInt(payload, id.offset);
        if (id?.value !== 0 || !strLen || strLen.value < 0 || strLen.offset + strLen.value !== payload.length)
          throw new Error('invalid status packet');
        const parsed = JSON.parse(payload.subarray(strLen.offset).toString('utf8')) as { version?: JavaStatus } | null;
        done(null, { name: parsed?.version?.name, protocol: parsed?.version?.protocol });
      } catch (err) {
        done(err instanceof Error ? err : new Error(String(err)));
      }
    });
    sock.on('close', () => {
      if (!settled) done(new Error('status ping closed before a response'));
    });
  });
}

function officialStack(minecraftVersion: string, protocol?: number): JavaProtocolStack {
  return {
    kind: 'official',
    minecraftVersion,
    protocol,
    mineflayer: officialMineflayer as unknown as JavaProtocolStack['mineflayer'],
    experimental: false,
  };
}

function experimentalStack(): JavaProtocolStack {
  return {
    kind: EXPERIMENTAL_26_2_STACK,
    minecraftVersion: JAVA_26_2_VERSION,
    protocol: JAVA_26_2_PROTOCOL,
    mineflayer: loadExperimentalMineflayer(),
    experimental: true,
  };
}

export function pinnedJavaProtocolStack(requestedVersion: string): JavaProtocolStack {
  if (requestedVersion === JAVA_26_2_VERSION || requestedVersion === String(JAVA_26_2_PROTOCOL)) return experimentalStack();
  return officialStack(requestedVersion, codecData(requestedVersion)?.version.version);
}

function supportedOfficialRelease(release: string, protocol: number): boolean {
  if (!/^\d+\.\d+(?:\.\d+)?$/.test(release)) return false;
  const codec = codecData(release);
  const body = bodyData(release);
  if (codec?.version.minecraftVersion !== release || codec.version.version !== protocol || !codec.protocol
    || body?.version.minecraftVersion !== release || body.version.version !== protocol) return false;
  const latest = officialMineflayer.latestSupportedVersion;
  const latestProtocol = bodyData.versionsByMinecraftVersion.pc[latest]?.version;
  return !body.version['<'](officialMineflayer.oldestSupportedVersion)
    && (!body.version['>'](latest) || protocol === latestProtocol);
}

function stackFromStatus(status: JavaStatus | null): JavaProtocolStack {
  const protocol = status?.protocol;
  if (typeof protocol !== 'number' || !Number.isSafeInteger(protocol) || protocol <= 0)
    throw new UnsupportedJavaProtocolError(null);
  if (protocol === JAVA_26_2_PROTOCOL) return experimentalStack();
  const advertised = typeof status?.name === 'string'
    ? status.name.match(/(?<![\d.])\d+\.\d+(?:\.\d+)?(?![\d.])/g) : null;
  if (advertised?.length === 1 && supportedOfficialRelease(advertised[0], protocol)) {
    return officialStack(advertised[0], protocol);
  }
  // The library orders protocol aliases with its canonical release first.
  const rows = codecData.postNettyVersionsByProtocolVersion.pc[protocol];
  const release = (Array.isArray(rows) ? rows : []).map(row => row.minecraftVersion)
    .find(version => supportedOfficialRelease(version, protocol));
  if (!release) throw new UnsupportedJavaProtocolError(protocol);
  return officialStack(release, protocol);
}

/** Select a supported Java wire implementation using an explicit pin or the configured host's status. */
export async function resolveJavaProtocolStack(options: StackResolutionOptions): Promise<JavaProtocolStack> {
  options.signal?.throwIfAborted();
  const requested = options.requestedVersion.trim() || 'auto';
  if (requested !== 'auto' && requested !== 'false') return pinnedJavaProtocolStack(requested);

  if (options.ping) {
    const status = await options.ping();
    options.signal?.throwIfAborted();
    return stackFromStatus(status);
  }
  if (!options.statusPing && skipsAutoProtocolProbe(options.host)) {
    return officialStack('auto');
  }

  const pinned = [...new Set(options.pinnedAddresses?.map(address => address.trim())
    .filter(address => !isUnusableResolvedAddress(address)))];
  const handshakeHost = options.handshakeHost ?? options.host;
  let dnsEndpoint: ConnectEndpoint | undefined;
  let endpoint: ConnectEndpoint | undefined;
  const attempts = Math.max(2, pinned.length + 1);
  const timeoutMs = Math.min(Math.max(options.connectTimeoutMs ?? 15_000, 1_000), 60_000);
  let lastError: unknown;
  for (let i = 0; i < attempts; i++) {
    options.signal?.throwIfAborted();
    const address = pinned[i];
    endpoint = address ? { host: address, port: options.port, source: 'pinned', fakeHost: handshakeHost }
      : (dnsEndpoint ??= await resolveMinecraftConnectEndpoint(options));
    options.signal?.throwIfAborted();
    let status: JavaStatus;
    try {
      status = await (options.statusPing ?? pingJavaStatus)({
        host: endpoint.host, port: endpoint.port, handshakeHost: endpoint.fakeHost ?? handshakeHost,
        timeoutMs, signal: options.signal,
      });
    } catch (error) {
      options.signal?.throwIfAborted();
      lastError = error;
      continue;
    }
    options.signal?.throwIfAborted();
    return { ...stackFromStatus(status), endpoint };
  }
  const reason = lastError instanceof Error ? lastError.message : String(lastError);
  throw new Error(`status ping failed after ${attempts} attempts via ${endpoint?.source ?? 'unknown'} ${endpoint?.host ?? options.host}:${endpoint?.port ?? options.port}: ${reason}`);
}

export const experimental26_2Info = {
  experimental: true,
  officialSupport: false,
  version: JAVA_26_2_VERSION,
  protocol: JAVA_26_2_PROTOCOL,
  vendorRoot: VENDOR_ROOT,
};
