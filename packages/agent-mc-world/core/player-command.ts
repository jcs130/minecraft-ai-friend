import type { Bot } from 'mineflayer';
import { createHash } from 'node:crypto';
import type { ToolDef, ToolOutcome } from './support/host-contract.ts';
import { readOpenWindow, renderWindowReadout } from './window-readout.ts';
import { installServerChatPolicy, needsCommandPacingWait, withCommandPacing, type ServerSafetyRules } from './server-profiles.ts';
import type { InventoryCommandDispatch } from './command-inventory-arrival.ts';
import { SkillBlocked } from './skill-context.ts';
import { armSingleSale, quoteSingleSale } from './single-sale.ts';
import { COMMAND_ROOT, playerCommandLine } from '../src/contracts/player-command.ts';

const AUTH_COMMANDS = new Set(['login', 'l', 'register', 'reg']);
const inFlight = new WeakSet<Bot>();
const commandSenders = new WeakMap<Bot, { rules: ServerSafetyRules; sender: { chat: (value: string) => unknown }; send: (command: string) => unknown }>();

export const PLAYER_COMMAND_TOOL = {
  name: 'mc_command',
  tags: ['act'],
  description: 'Use mc_query for registered reads even during work. run sends one configured player command. Changes need an idle body and closed window. suggest reads completions, window reads the open menu. Exact matches use its receipt, never a second send. Read mc_knowledge source:server for this profile’s commands. Transmission does not prove the effect.',
  parameters: {
    type: 'object', additionalProperties: false, required: ['action'],
    properties: {
      action: { type: 'string', enum: ['suggest', 'run', 'window'] },
      command: { type: 'string', maxLength: 256, description: 'Slash command or completion prefix, e.g. /help. Omit for window.' },
    },
  },
} satisfies Omit<ToolDef, 'handler'>;

export function playerCommandTool(options: {
  activeProfile?(): string | undefined;
  currentBot(): Bot | null;
  rules(): ServerSafetyRules | undefined;
  busy(bot: Bot): boolean | string;
  /** Standalone Minecraft world has already applied the active profile on bot.chat. */
  policyInstalled?: boolean;
  commandAdmission?(command:string):string|null;
  inventoryCommand?: InventoryCommandDispatch;
  inventoryDuplicate?(bot:Bot,command:string):string|undefined;
  suggestReads?(command: string): string[];
  routeRead?(command: string, signal?: AbortSignal): Promise<ToolOutcome> | null;
}): ToolDef {
  return {
    ...PLAYER_COMMAND_TOOL,
    handler: async (args, ctx) => {
      const fail = (text: string) => ({ text, failed: true as const });
      if (ctx?.signal?.aborted) return fail('命令请求已取消。');
      const schema = (text:string) => ({...fail(text), data:{status:'invalid_arguments',sent:false}});
      const { action, command } = args;
      if (Object.keys(args).some(key => key !== 'action' && key !== 'command')) return schema('请只提供 action 和 command。');
      const bot = options.currentBot();
      if (!bot || bot._client?.state !== 'play') return { ...fail('游戏账号尚未完成登录。'), data:{code:'login_required',sent:false} };
      if (action === 'window') {
        if (command !== undefined) return schema('读取窗口只需 action:window。');
        const window = readOpenWindow(bot, { loreLines: 5 });
        const next = window.windowId === null ? '' : `\n已读窗口 #${window.windowId}。通过 mc_do 点选时带上 windowId:${window.windowId} 和 slot；关闭时带当前 windowId。`;
        const sale = quoteSingleSale(bot);
        return { text: (sale ? sale + '\n' : '') + renderWindowReadout(window, 2500) + (sale ? '' : next), data: { ...window, slots: window.slots.slice(0, 54) } };
      }
      if ((action !== 'suggest' && action !== 'run') || !playerCommandLine(command)) return schema('请提供一条以 / 开头的单行命令。');
      const root = command.slice(1).split(' ', 1)[0];
      if ((root || action === 'run') && !COMMAND_ROOT.test(root)) return schema('命令名格式无效。');
      if (inFlight.has(bot)) return { ...fail('正在等待同一连接的命令补全。'), data:{code:'busy_completion',sent:false} };
      if (action === 'suggest') {
        inFlight.add(bot);
        try {
          const rows: unknown = await bot.tabComplete(command, false, false, 1800);
          if (options.currentBot() !== bot || bot._client.state !== 'play' || ctx?.signal?.aborted) {
            return fail('查询期间连接或请求已变更。');
          }
          const suggestions = Array.isArray(rows) ? rows.map(item => typeof item === 'string' ? item : item?.match)
            .filter((item): item is string => typeof item === 'string').slice(0, 32) : [];
          const text = JSON.stringify({ command, suggestions, source: 'server-completion', executes: false });
          if (AUTH_COMMANDS.has(root.split(':').at(-1)!.toLowerCase())) return {text};
          // The poll guard needs to compare the exact input and completion,
          // not keep command arguments or infer anything about execution.
          return {text, data:{protocol:'agent-mc-command-suggestion/v1',executes:false,
            revision:createHash('sha256').update(text).digest('hex')} };
        } catch {
          if (options.currentBot() !== bot || bot._client.state !== 'play' || ctx?.signal?.aborted) {
            return fail('查询期间连接或请求已变更。');
          }
          const reads = AUTH_COMMANDS.has(root.split(':').at(-1)!.toLowerCase()) ? [] : options.suggestReads?.(command) ?? [];
          const hint = reads.length ? '本服只读目录 mc_query 的 query 可核对 ' + reads.join('、') + '，未执行。'
            : '补全超时不代表指令不存在，查本服资料，勿重复请求。';
          return { ...fail('当前服务器未返回命令补全。' + hint), data:{status:'unconfirmed',code:'completion_unconfirmed',
            executed:false, ...(reads.length ? {source:'registered-read-index',queryIds:reads} : {})} };
        } finally {
          inFlight.delete(bot);
        }
      }
      if (AUTH_COMMANDS.has(root.split(':').at(-1)!.toLowerCase())) return { ...fail('账号登录由连接层处理。'), data:{code:'AUTH_MANAGED',sent:false} };
      const rules = options.rules();
      if (!rules?.commands) return { ...fail('当前连接没有配置原生命令规则。可以查询补全和当前服资料。'), data:{sent:false} };
      const read = options.routeRead?.(command, ctx?.signal);
      if (read) {
        const result = await read;
        return { ...result, meta: { ...result.meta, serverCommandRead: true } };
      }
      const checkBusy = () => {
        const state = options.busy(bot);
        if (state) return {
          ...fail('身体或窗口正在忙，命令没有发送。' + (typeof state === 'string' ? state + '。' : '') + '只读查询请改用 mc_query，状态变化前勿重发。'),
          data: { status:'not_dispatched', reason:'body_busy', terminal:true, retryable:false, sent:false },
        };
      };
      const blocked = checkBusy();
      if (blocked) return blocked;
      let entry = options.policyInstalled ? undefined : commandSenders.get(bot);
      if (!options.policyInstalled && entry?.rules !== rules) {
        const sender = { chat: (value: string) => bot.chat(value) };
        installServerChatPolicy(sender, rules);
        entry = { rules, sender, send: sender.chat };
        commandSenders.set(bot, entry);
      }
      const pacingTarget: object = options.policyInstalled ? bot : entry!.sender;
      const submitCommand = ():ToolOutcome|Promise<ToolOutcome> => {
        if (options.currentBot() !== bot || bot._client?.state !== 'play' || ctx?.signal?.aborted) {
          return { ...fail('等待命令间隔期间连接或请求已变更，命令未发送。'), data:{sent:false} };
        }
        const changed = checkBusy(); if (changed) return changed;
        const repeated=options.inventoryDuplicate?.(bot,command);
        if(repeated)return {...fail(repeated), data:{status:'blocked',code:'inventory.duplicate',sent:false}};
        const denied = options.commandAdmission?.(command);
        if (denied) return { ...fail(denied), data:{status:'blocked',reason:'command_admission',sent:false} };
        const disarm = armSingleSale(bot, command, options);
        try {
          let sent=false;
          const send=()=>{
            if (options.policyInstalled) bot.chat(command);
            else entry!.send(command);
            sent=true;
          };
          // Only the dispatch is serialized. The receipt and inventory may
          // arrive in either order while unrelated server reads continue.
          const pending=options.inventoryCommand?.(bot,command,send,ctx?.signal);
          if (pending) return pending.then(text=>({
            text, data:{command:'/'+root,status:'inventory_confirmed',effect:'verified',sent:true}
          }), (error:unknown)=>{
            if(!sent)disarm?.();
            const local=error instanceof Error&&/^LOCAL_(COMMAND|PRIVATE_MESSAGE)_/.test(error.message);
            const message=error instanceof SkillBlocked || (error instanceof Error && local)
              ? error.message : '本次物资转移未核实。先查本人背包与相关库存，不自动重发。';
            return {...fail(message),data:{status:'blocked',code:'inventory.unconfirmed',sent:sent?true:local?false:undefined}};
          });
          send();
        } catch (error) {
          disarm?.();
          if (error instanceof Error && /^LOCAL_(COMMAND|PRIVATE_MESSAGE)_/.test(error.message))
            return { ...fail(error.message), data:{status:'blocked',code:error.message.match(/^LOCAL_[A-Z_]+/)?.[0],sent:false} };
          return fail('客户端调用出错，发送结果未知。先核对原请求的窗口、位置或服务端消息。');
        }
        return { text: `已提交 /${root} 到客户端。请依据服务端消息、窗口或位置核实实际效果。`,
          data: { command: `/${root}`, status: 'client_submitted', effect: 'unverified' } };
      };
      if (needsCommandPacingWait(pacingTarget)) {
        try {
          return await withCommandPacing(pacingTarget, ctx?.signal, submitCommand);
        } catch (error) {
          if (error instanceof Error && error.message.startsWith('LOCAL_COMMAND_TIMEOUT:'))
            return { ...fail(error.message), data:{reason:'LOCAL_COMMAND_TIMEOUT',sent:false} };
          if (!ctx?.signal?.aborted) throw error;
          return fail('命令请求已取消。');
        }
      }
      return submitCommand();
    },
  };
}
