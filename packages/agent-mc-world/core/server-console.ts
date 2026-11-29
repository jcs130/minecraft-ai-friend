import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { MinecraftServerManager } from './server.ts';
import { accessFrom, applyAccess, applySettings, FLAT_PRESETS, grantOp, isOp,
  LEVEL_TYPE_LABELS, levelTypeLabel, listWorlds, loadProperties, readOps, revokeOp,
  saveProperties, settingsFrom, validGeneratorSettings, validWorldName, writeOps,
  type AccessSettings, type GameSettings, type LevelType, type WorldInfo } from './server-config.ts';

type LocalServer = Pick<MinecraftServerManager, 'directory' | 'state' | 'command'>;

/**
 * 开新存档时的世界生成选择。这几项只在世界**第一次生成**时被服务器读到,
 * 之后再改 server.properties 也不会重塑已有的世界——所以它们是"开新存档"
 * 这个动作的参数,而不是可随时应用的设置。
 */
interface WorldGenChoice {
  /** 空 = 随机 */
  seed?: string;
  levelType?: LevelType;
  /** 生成器细则 JSON(超平坦层配方 / 单群系名);空 = 该类型默认 */
  generatorSettings?: string;
  generateStructures?: boolean;
}

/** 「存档与玩法」面板的一份状态 */
export interface MinecraftWorldState {
  /** 服务器目录配好了没 */
  configured: boolean;
  serverDir: string;
  /** 服务器正跑着(含外部起的):只有难度与默认游戏模式能热改 */
  live: boolean;
  /** 是否由 World 托管；仅托管进程提供控制台 stdin。 */
  hosted: boolean;
  worlds: WorldInfo[];
  settings: GameSettings;
  /** 超平坦层配方的常用预设;面板照它铺选项,措辞与配方只此一份 */
  flatPresets: typeof FLAT_PRESETS;
  /** 世界类型的中文词表,同上 */
  levelTypes: typeof LEVEL_TYPE_LABELS;
  detail: string | null;
}

/** 管理员名单里的一位;role 是这个名字在本部署里的身份 */
export interface MinecraftAccessMember {
  name: string;
  /** bot=她自己 / camera=观察者摄像机 / player=人的客户端 / other=名单里别的名字 */
  role: 'bot' | 'camera' | 'player' | 'other';
  /** 在 ops.json 里 */
  op: boolean;
  /** 名单里那条的权限等级;不在名单里为 0 */
  level: number;
}

/** 「权限与作弊」面板的一份状态 */
export interface MinecraftAccessState {
  configured: boolean;
  serverDir: string;
  /** 服务器正跑着(含外部起的) */
  live: boolean;
  /** 由 World 托管:跑着的时候也能经控制台 op/deop */
  hosted: boolean;
  /** worlds.minecraft.local.cheats:启动前自动补名单 */
  autoOp: boolean;
  members: MinecraftAccessMember[];
  settings: AccessSettings;
  detail: string | null;
}

/**
 * 控制台「存档与玩法」面板。
 *
 * server.properties 改动按服务器状态分两种时机:
 * 停着的时候写文件(什么都能改,下次启动生效);跑着的时候只有难度和默认游戏
 * 模式能经控制台指令当场改,且不落盘——那会儿写文件既不生效,还可能被服务端
 * 自己的存盘盖掉。
 */
export function createWorldConsole(server: LocalServer): {
  state(): Promise<MinecraftWorldState>;
  select(name: string): Promise<MinecraftWorldState>;
  create(name: string, gen: WorldGenChoice): Promise<MinecraftWorldState>;
  apply(patch: Partial<GameSettings>): Promise<MinecraftWorldState>;
} {
  const dir = (): string => server.directory();
  const load = (): { lines: ReturnType<typeof loadProperties>; settings: GameSettings } => {
    const lines = loadProperties(dir());
    return { lines, settings: settingsFrom(lines) };
  };
  const state = async (note?: string): Promise<MinecraftWorldState> => {
    const serverDir = dir();
    const srv = await server.state();
    const configured = serverDir !== '' && existsSync(serverDir);
    const { settings } = load();
    return {
      configured,
      serverDir,
      // 跑着(含外部起的)就只让改能热改的那两项
      live: srv.reachable || srv.phase === 'running' || srv.phase === 'starting',
      hosted: srv.pid !== null,
      worlds: configured ? listWorlds(serverDir, settings.levelName) : [],
      settings,
      flatPresets: FLAT_PRESETS,
      levelTypes: LEVEL_TYPE_LABELS,
      detail: note ?? (configured ? null : '先在本 World 配置里填 worlds.minecraft.local.serverDir'),
    };
  };
  const requireStopped = async (what: string): Promise<MinecraftWorldState | null> => {
    const st = await state();
    if (!st.configured) return { ...st, detail: '没配服务器目录,改不了' };
    if (st.live) return { ...st, detail: `${what}要先把服务器停下来` };
    return null;
  };
  return {
    state: () => state(),
    select: async (name) => {
      const blocked = await requireStopped('换存档');
      if (blocked) return blocked;
      const bad = validWorldName(name);
      if (bad) return state(bad);
      const { lines } = load();
      saveProperties(dir(), applySettings(lines, { levelName: name.trim() }));
      return state(`下次启动进「${name.trim()}」`);
    },
    create: async (name, gen) => {
      const blocked = await requireStopped('开新存档');
      if (blocked) return blocked;
      const bad = validWorldName(name);
      if (bad) return state(bad);
      const world = name.trim();
      if (existsSync(join(dir(), world))) return state(`「${world}」已经存在,直接选它就行`);
      const generatorSettings = (gen.generatorSettings ?? '').trim();
      const brokenGen = validGeneratorSettings(generatorSettings);
      if (brokenGen) return state(brokenGen);
      const seed = (gen.seed ?? '').trim();
      const { lines } = load();
      saveProperties(dir(), applySettings(lines, {
        levelName: world,
        levelSeed: seed,
        levelType: gen.levelType,
        generatorSettings,
        generateStructures: gen.generateStructures,
      }));
      const how = [
        levelTypeLabel(gen.levelType ?? 'minecraft:normal'),
        seed ? `种子 ${seed}` : null,
        gen.generateStructures === false ? '不生成结构' : null,
      ].filter(Boolean).join(' · ');
      return state(`下次启动会生成新世界「${world}」(${how})`);
    },
    apply: async (patch) => {
      const st = await state();
      if (!st.configured) return { ...st, detail: '没配服务器目录,改不了' };
      if (!st.live) {
        const { lines } = load();
        saveProperties(dir(), applySettings(lines, patch));
        return state('已写入 server.properties,下次启动生效');
      }
      // 跑着的时候:只有这两项能热改,而且只对本轮有效
      const sent: string[] = [];
      if (patch.difficulty && server.command(`difficulty ${patch.difficulty}`)) sent.push('难度');
      if (patch.gamemode && server.command(`defaultgamemode ${patch.gamemode}`)) sent.push('默认游戏模式');
      if (sent.length === 0) {
        return state(st.hosted
          ? '服务器跑着,只有难度和默认游戏模式能当场改;别的要先停机'
          : '服务器是外部起的,没有控制台可用;要改就先停机改文件');
      }
      return state(`${sent.join('、')}已当场生效(只对本轮有效,没写进 server.properties)`);
    },
  };
}

/**
 * 控制台「权限与作弊」面板。
 *
 * 专用服没有单人存档那个「开作弊」开关:能不能下 /tp、/gamemode、/spectate,
 * 全看名字在不在 ops.json 里(以及 op 拿到第几级)。 World 经托管服务器的 stdin
 * 下的令永远是 4 级,吃这份名单的是 **bot 与人在游戏里打的命令**——mc_escape
 * 的 /tp、把玩家传送到她旁边、摄像机附身,在外部起的服务器上全走那条退路。
 *
 * 时机与「存档与玩法」同一条规则,只是这里有两份文件:
 *  - **停着**:直接改 ops.json 与 server.properties,下次启动生效。
 *  - **跑着且是托管的**:名单走控制台 op/deop 当场生效(服务端自己写回文件);
 *    properties 那几项一概要停机。
 *  - **跑着但是外部起的**:没有 stdin,什么都改不了——这会儿写 ops.json 只会
 *    被服务端退出时的整份写回盖掉,所以宁可拒绝也不假装成功。
 */
export function createAccessConsole(server: LocalServer, identities: () => Pick<MinecraftAccessMember, 'name' | 'role'>[],
  autoOp: () => boolean): {
  state(): Promise<MinecraftAccessState>;
  setOp(name: string, on: boolean): Promise<MinecraftAccessState>;
  apply(patch: Partial<AccessSettings>): Promise<MinecraftAccessState>;
} {
  const dir = (): string => server.directory();
  const state = async (note?: string): Promise<MinecraftAccessState> => {
    const serverDir = dir();
    const srv = await server.state();
    const configured = serverDir !== '' && existsSync(serverDir);
    const ops = configured ? readOps(serverDir) : [];
    const known = identities();
    const members: MinecraftAccessMember[] = known.map(({ name, role }) => {
      const hit = configured ? isOp(ops, serverDir, name) : undefined;
      return { name, role, op: hit !== undefined, level: hit?.level ?? 0 };
    });
    // 名单里别人的名字(自己开的服上还有朋友)照样摆出来,否则收回权限得去翻文件
    for (const entry of ops) {
      if (known.some((k) => k.name === entry.name)) continue;
      members.push({ name: entry.name, role: 'other', op: true, level: entry.level });
    }
    return {
      configured,
      serverDir,
      live: srv.reachable || srv.phase === 'running' || srv.phase === 'starting',
      hosted: srv.pid !== null,
      autoOp: autoOp(),
      members,
      settings: accessFrom(configured ? loadProperties(serverDir) : []),
      detail: note ?? (configured ? null : '先在本 World 配置里填 worlds.minecraft.local.serverDir'),
    };
  };
  return {
    state: () => state(),
    setOp: async (name, on) => {
      const st = await state();
      if (!st.configured) return { ...st, detail: '没配服务器目录,改不了' };
      const who = name.trim();
      if (!who) return state('要先写个名字');
      if (/[\s"]/.test(who)) return state('游戏名里不会有空格或引号,确认一下');
      if (st.live) {
        if (!st.hosted) {
          return state('服务器是外部起的,没有控制台可用;要改名单就先停机');
        }
        // 跑着的时候服务端手里有自己的一份名单,退出时整份写回——只能请它改
        const ok = server.command(`${on ? 'op' : 'deop'} ${who}`);
        return state(ok
          ? `已让服务器${on ? '授权' : '收回'} ${who} 的作弊权限(当场生效)`
          : '控制台写不进去,试试重启服务器');
      }
      const before = readOps(dir());
      const next = on ? grantOp(before, dir(), who) : revokeOp(before, dir(), who);
      if (!next.changed) return state(`${who} 本来就${on ? '有' : '没有'}作弊权限`);
      writeOps(dir(), next.ops);
      return state(`${on ? '已授权' : '已收回'} ${who} 的作弊权限,下次启动生效`);
    },
    apply: async (patch) => {
      const st = await state();
      if (!st.configured) return { ...st, detail: '没配服务器目录,改不了' };
      if (st.live) return { ...st, detail: '这几项服务器只在启动时读,要先把它停下来' };
      saveProperties(dir(), applyAccess(loadProperties(dir()), patch));
      return state('已写入 server.properties,下次启动生效');
    },
  };
}
