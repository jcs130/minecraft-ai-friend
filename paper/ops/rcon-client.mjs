import net from 'node:net';
import { readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const sessions = new Map();
const DEFAULT_IDLE_MS = 60000;
const DEFAULT_SETTLE_MS = 150;
const DEFAULT_PAUSE_FILE = fileURLToPath(new URL('./rcon-pollers.paused', import.meta.url));
export const DEFAULT_PAUSE_TTL_MS = 15 * 60 * 1000;
const MAX_FUTURE_SKEW_MS = 60 * 1000;
let lastInvalidPauseReason = '';

function warnInvalidPause(reason, onInvalid) {
  if (typeof onInvalid === 'function') {
    onInvalid(reason);
    return;
  }
  if (lastInvalidPauseReason === reason) return;
  lastInvalidPauseReason = reason;
  console.warn(`[rcon-client] Ignoring RCON maintenance pause marker (${reason}); resuming polling.`);
}

function parsePauseTimestampMs(raw) {
  const text = String(raw ?? '').replace(/^\uFEFF/, '').trim();
  if (!text) return { ok: false, reason: 'empty' };
  const candidate = text.startsWith('maintenance-') ? text.slice('maintenance-'.length).trim() : text;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(candidate)) {
    return { ok: false, reason: 'malformed_timestamp' };
  }
  const ms = Date.parse(candidate);
  if (!Number.isFinite(ms)) return { ok: false, reason: 'malformed_timestamp' };
  return { ok: true, ms };
}

export function isRconPaused(pauseFile = process.env.MC_RCON_PAUSE_FILE || DEFAULT_PAUSE_FILE, options = {}) {
  if (!pauseFile) return false;
  let raw;
  let stat;
  try {
    stat = statSync(pauseFile);
    raw = readFileSync(pauseFile, 'utf8');
  } catch (error) {
    if (error && error.code === 'ENOENT') lastInvalidPauseReason = '';
    return false;
  }
  const parsed = parsePauseTimestampMs(raw);
  if (!parsed.ok) {
    warnInvalidPause(parsed.reason, options.onInvalid);
    return false;
  }
  const ttlMs = Number.isFinite(options.ttlMs) && options.ttlMs > 0 ? options.ttlMs : DEFAULT_PAUSE_TTL_MS;
  const now = Number.isFinite(options.now) ? options.now : Date.now();
  const ageMs = now - parsed.ms;
  if (ageMs > ttlMs) {
    warnInvalidPause('expired', options.onInvalid);
    return false;
  }
  if (ageMs < -MAX_FUTURE_SKEW_MS) {
    warnInvalidPause('future_timestamp', options.onInvalid);
    return false;
  }
  if (Number.isFinite(stat?.mtimeMs) && (now - stat.mtimeMs) > ttlMs) {
    warnInvalidPause('stale_mtime', options.onInvalid);
    return false;
  }
  lastInvalidPauseReason = '';
  return true;
}

// Paper's spatial entity lookup scans the bounding-box sections, even when
// almost all of them are empty. Never turn a loaded-entity census into a
// world-sized spatial query (the 2026-10-26 diagnostic caused a watchdog stop).
export function assertSafeSelectorRanges(text) {
  for (const match of text.matchAll(/\b(distance|dx|dy|dz)\s*=\s*([^\s,\]]+)/g)) {
    const [_, key, value] = match;
    const upper = key === 'distance' ? value.split('..').at(-1) : value;
    if (!upper) continue; // An open upper bound does not construct a huge AABB.
    const size = Number(upper);
    if (Number.isFinite(size) && Math.abs(size) > 256) throw new Error('Unsafe spatial selector: use a radius/extent of at most 256 blocks or inspect saved entity data');
  }
}

function encodePacket(id, type, body) {
  const payload = Buffer.from(body, 'utf8');
  const out = Buffer.alloc(payload.length + 14);
  out.writeInt32LE(out.length - 4, 0);
  out.writeInt32LE(id, 4);
  out.writeInt32LE(type, 8);
  payload.copy(out, 12);
  return out;
}

function readPassword(propertiesPath) {
  const properties = readFileSync(propertiesPath, 'utf8');
  const password = properties.match(/^rcon\.password=(.*)$/m)?.[1].trim();
  if (!password) throw new Error('RCON password is not configured');
  return password;
}

function createSession(key, host, port, propertiesPath) {
  const session = {
    key,
    host,
    port,
    propertiesPath,
    socket: null,
    authed: false,
    buffer: Buffer.alloc(0),
    nextId: 2,
    pending: 0,
    queue: Promise.resolve(),
    active: null,
    idleTimer: null,
    closed: false,
  };

  const drop = (error) => {
    if (session.idleTimer) {
      clearTimeout(session.idleTimer);
      session.idleTimer = null;
    }
    session.closed = true;
    session.authed = false;
    if (sessions.get(key) === session) sessions.delete(key);
    const active = session.active;
    session.active = null;
    if (active) active.fail(error ?? new Error('RCON connection closed'));
    if (session.socket && !session.socket.destroyed) session.socket.destroy();
    session.socket = null;
  };

  const ensureSocket = (timeoutMs) => {
    if (session.socket && !session.socket.destroyed && session.authed) {
      return Promise.resolve();
    }
    if (session.socket && !session.socket.destroyed) {
      session.socket.destroy();
    }
    session.socket = null;
    session.authed = false;
    session.buffer = Buffer.alloc(0);

    let password;
    try {
      password = readPassword(session.propertiesPath);
    } catch (error) {
      return Promise.reject(error);
    }

    return new Promise((resolve, reject) => {
      const socket = net.connect(session.port, session.host);
      session.socket = socket;
      let settled = false;

      const finishAuth = (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(authTimer);
        if (error) {
          drop(error);
          reject(error);
        } else {
          resolve();
        }
      };

      const authTimer = setTimeout(() => finishAuth(new Error('RCON command timed out')), timeoutMs);

      socket.on('error', (error) => {
        if (!settled) finishAuth(error);
        else drop(error);
      });

      socket.on('close', () => {
        if (!settled) finishAuth(new Error('RCON connection closed'));
        else drop(new Error('RCON connection closed'));
      });

      socket.on('connect', () => {
        socket.write(encodePacket(1, 3, password));
      });

      socket.on('data', (chunk) => {
        session.buffer = Buffer.concat([session.buffer, chunk]);
        while (session.buffer.length >= 4) {
          const length = session.buffer.readInt32LE(0);
          if (length < 10 || length > 16777216) {
            const invalid = new Error('Invalid RCON frame');
            if (!settled) finishAuth(invalid);
            else drop(invalid);
            return;
          }
          if (session.buffer.length < length + 4) break;
          const id = session.buffer.readInt32LE(4);
          const type = session.buffer.readInt32LE(8);
          const body = session.buffer.subarray(12, length + 2).toString('utf8');
          session.buffer = session.buffer.subarray(length + 4);
          if (id === -1) {
            const authFailed = new Error('RCON authentication failed');
            if (!settled) finishAuth(authFailed);
            else drop(authFailed);
            return;
          }
          if (!session.authed && id === 1 && type === 2) {
            session.authed = true;
            finishAuth();
            continue;
          }
          const active = session.active;
          if (session.authed && active && id === active.id && type === 0) {
            active.onChunk(body);
          }
        }
      });
    });
  };

  session.run = (text, timeoutMs, settleMs, idleMs) => {
    session.pending += 1;
    if (session.idleTimer) {
      clearTimeout(session.idleTimer);
      session.idleTimer = null;
    }
    if (session.socket && !session.socket.destroyed) session.socket.ref();

    const execute = async () => {
      if (session.closed) {
        // Re-create via caller if evicted while queued.
        throw Object.assign(new Error('RCON session recycled'), { _retryFresh: true });
      }
      await ensureSocket(timeoutMs);
      return await new Promise((resolve, reject) => {
        const reqId = session.nextId;
        session.nextId = reqId >= 0x7ffffffe ? 2 : reqId + 1;
        let answer = '';
        let done = false;
        let settle;

        const cleanup = () => {
          clearTimeout(timer);
          clearTimeout(settle);
          if (session.active?.id === reqId) session.active = null;
        };

        const timer = setTimeout(() => {
          if (done) return;
          done = true;
          cleanup();
          const err = new Error('RCON command timed out');
          drop(err);
          reject(err);
        }, timeoutMs);

        session.active = {
          id: reqId,
          onChunk(body) {
            if (done) return;
            answer += body;
            clearTimeout(settle);
            settle = setTimeout(() => {
              if (done) return;
              done = true;
              cleanup();
              resolve(answer);
            }, settleMs);
          },
          fail(error) {
            if (done) return;
            done = true;
            cleanup();
            reject(error);
          },
        };

        session.socket.write(encodePacket(reqId, 2, text));
      });
    };

    const task = session.queue.then(execute, execute).finally(() => {
      session.pending -= 1;
      if (session.pending === 0 && !session.closed && session.socket && !session.socket.destroyed) {
        session.socket.unref();
        if (idleMs > 0) {
          session.idleTimer = setTimeout(() => drop(), idleMs);
          session.idleTimer.unref();
        }
      }
    });

    session.queue = task.catch(() => {});
    return task;
  };

  session.close = () => drop();
  return session;
}

export function closeAll() {
  for (const session of [...sessions.values()]) session.close();
  sessions.clear();
}

export function command(text, timeoutMs = 60000, connection = {}) {
  assertSafeSelectorRanges(text);
  const pauseFile = connection.pauseFile !== undefined ? connection.pauseFile : (process.env.MC_RCON_PAUSE_FILE || DEFAULT_PAUSE_FILE);
  const pauseOptions = connection.pauseTtlMs !== undefined ? { ttlMs: connection.pauseTtlMs } : undefined;
  if (connection.bypassPause !== true && isRconPaused(pauseFile, pauseOptions)) {
    closeAll();
    return Promise.reject(new Error('RCON paused for server maintenance'));
  }
  const host = connection.host ?? '127.0.0.1';
  const port = connection.port ?? 25575;
  const propertiesPath = connection.properties ?? 'E:/MC/server/server.properties';
  const settleMs = connection.settleMs ?? DEFAULT_SETTLE_MS;
  const keepAlive = connection.keepAlive !== false;
  const idleMs = connection.idleMs ?? DEFAULT_IDLE_MS;

  if (!keepAlive) {
    const temp = createSession(Symbol('oneshot'), host, port, propertiesPath);
    return temp.run(text, timeoutMs, settleMs, 0).finally(() => temp.close());
  }

  const key = `${host}:${port}:${propertiesPath}`;
  let session = sessions.get(key);
  if (!session || session.closed) {
    session = createSession(key, host, port, propertiesPath);
    sessions.set(key, session);
  }
  return session.run(text, timeoutMs, settleMs, idleMs).catch((error) => {
    if (error && error._retryFresh) {
      return command(text, timeoutMs, connection);
    }
    throw error;
  });
}
