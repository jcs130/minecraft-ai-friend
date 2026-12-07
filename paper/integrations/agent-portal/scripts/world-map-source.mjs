import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
const folkwaysDimension = 'qiandengji:folkways_settlement';
const publishedDimensions = new Set(['minecraft:overworld', 'minecraft:the_nether', 'minecraft:the_end',
  'minecraft:aincrad', folkwaysDimension]);
export const playerSelector = '@a[gamemode=!spectator,nbt=!{active_effects:[{id:"minecraft:invisibility"}]}]';
export const readCommands = Object.freeze(Object.fromEntries(['Pos', 'Dimension', 'Rotation'].map(field => [field,
  `minecraft:execute as ${playerSelector} run minecraft:data get entity @s ${field}`])));
const namePattern = '(\\.?[A-Za-z0-9_]{1,16})';
const numberPattern = '(-?(?:[0-9]+(?:\\.[0-9]*)?|\\.[0-9]+)(?:[eE][+-]?[0-9]+)?)[df]?';
const prefix = '^' + namePattern + '(?: has the following entity data: |拥有以下实体数据：[ ]*)';
const position = new RegExp(prefix + '\\[' + [numberPattern, numberPattern, numberPattern].join(',\\s*') + '\\]$');
const rotation = new RegExp(prefix + '\\[' + [numberPattern, numberPattern].join(',\\s*') + '\\]$');
const dimension = new RegExp(prefix + '"([a-z0-9_.-]+:[a-z0-9_./-]+)"$');
const excluded = /^(?:goddess|live|ag_photolens|cortieye|corticam)$/i;
export function parseMapObservation(results, usercache, { excludeNames = [] } = {}) {
  const all = {};
  for (const [field, pattern] of [['Pos', position], ['Dimension', dimension], ['Rotation', rotation]]) {
    if (typeof results[field] !== 'string') throw Error('MAP_READ_UNAVAILABLE');
    const rows = new Map();
    for (const line of results[field].trim().split(/\r?\n/).filter(Boolean)) {
      if (/^(?:No (?:entity|entities) (?:was |were )?found|找不到实体|未找到实体)/.test(line)) continue;
      const match = pattern.exec(line);
      if (!match || rows.has(match[1])) throw Error('MAP_READ_UNRECOGNIZED_' + field);
      rows.set(match[1], match.slice(2));
    }
    all[field] = rows;
  }
  const cache = new Map(usercache.map(row => [row.name?.toLowerCase(), row.uuid]));
  const blocked = new Set(excludeNames.map(name => name.toLowerCase()));
  const players = [];
  for (const [name, pos] of all.Pos) {
    // A player joining/leaving or switching world during the short sample is
    // omitted. Never fill gaps from the previous observation or another body.
    if (!all.Dimension.has(name) || !all.Rotation.has(name) || excluded.test(name) || blocked.has(name.toLowerCase())) continue;
    const uuid = cache.get(name.toLowerCase());
    if (!/^[a-f0-9-]{36}$/i.test(uuid || '')) continue;
    const [x, y, z] = pos.map(Number), [yaw, pitch] = all.Rotation.get(name).map(Number);
    if (![x, y, z, yaw, pitch].every(Number.isFinite)) throw Error('MAP_READ_NONFINITE');
    const world = all.Dimension.get(name)[0];
    if (publishedDimensions.has(world)) players.push({ name, uuid, x, y, z, yaw, pitch, dimension: world });
  }
  return players;
}
const rosterPrefix = 'QD_FOLKWAYS_SETTLEMENT ';
const residentRoles = /^(farmer-0[1-4]|forester-0[1-3]|smith-0[12]|porter-0[12]|quartermaster-01)$/;
export function parseFolkwaysObservation(output) {
  const line = output.split(/\r?\n/).find(value => value.startsWith(rosterPrefix));
  const roster = line && JSON.parse(line.slice(rosterPrefix.length));
  if (roster?.status !== 'ready' || roster.world !== folkwaysDimension || roster.residents?.length !== 12) return [];
  const names = new Set(), bodies = new Set(), roles = new Set();
  const rows = [];
  for (const { roleId, name, bodyUuid, x, y, z, yaw, pitch } of roster.residents) {
    if (!residentRoles.test(roleId) || roles.has(roleId)
        || typeof name !== 'string' || !name.trim() || [...name].length > 24 || /[\x00-\x1f\x7f]/.test(name) || names.has(name)
        || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(bodyUuid) || bodies.has(bodyUuid)
        || ![x, y, z, yaw, pitch].every(Number.isFinite)
        || Math.abs(x) > 30000000 || Math.abs(z) > 30000000 || Math.abs(y) > 100000) return [];
    roles.add(roleId); names.add(name); bodies.add(bodyUuid);
    rows.push({ kind: 'npc', uuid: bodyUuid, name, profession: roleId.split('-')[0],
      dimension: folkwaysDimension, x, y, z, yaw, pitch });
  }
  return rows;
}

export function fileDigest(bytes) { return createHash('sha256').update(bytes).digest('hex'); }

export async function activeMapLease(lease) {
  const startedAt = Date.parse(lease?.startedAt);
  if (!Number.isInteger(lease?.pid) || lease.pid < 1 || !Number.isFinite(startedAt)) {
    throw Error('Inspect world map lock');
  }
  try {
    process.kill(lease.pid, 0);
  } catch (error) {
    if (error.code === 'ESRCH') return false;
    throw error;
  }
  if (process.platform !== 'win32') return true;
  // Windows can reassign this PID while Task Scheduler is restarting the
  // worker. Reclaim the lease only when CIM proves that PID is a newer process.
  const powershell = path.join(process.env.SystemRoot ?? 'C:/Windows', 'System32',
    'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const code = "$ErrorActionPreference='Stop'; $p=Get-CimInstance Win32_Process -Filter 'ProcessId="
    + lease.pid + "'; if($p){([DateTimeOffset]$p.CreationDate).ToUnixTimeMilliseconds()}";
  const { stdout } = await promisify(execFile)(powershell, ['-NoProfile', '-NonInteractive', '-Command', code],
    { windowsHide: true, timeout: 5000 });
  const answer = stdout.trim();
  if (!answer) return false;
  if (!/^\d{13}$/.test(answer)) throw Error('Inspect world map lock process generation');
  return Number(answer) <= startedAt;
}
