import type { ChatDeliveryReceipt } from '../src/contracts/chat-delivery.ts';
import { chatInputError } from './skills.ts';

export function playerChatLine(args: Record<string, unknown>): { line: string } | { error: string } {
  const text = typeof args.text === 'string' ? args.text.trim() : '';
  const to = args.to;
  const reply = args.reply;
  if (!text || Object.keys(args).some(key => key !== 'text' && key !== 'to' && key !== 'reply')
    || (reply !== undefined && typeof reply !== 'boolean')
    || (to === undefined
      ? (reply === true || text.startsWith('/'))
      : typeof to !== 'string' || !/^[\p{L}\p{N}_.-]{1,16}$/u.test(to))) {
    return {
      error: reply === true && to === undefined
        ? '[mc_chat] 没有可原路回复的最近私聊对象，请提供准确的游戏账号或昵称 to。'
        : '[mc_chat] 仅发送一条普通游戏消息；私聊请提供准确的游戏账号 to（或 reply:true 原路回复）。',
    };
  }
  const line = to === undefined ? text : `/msg ${to} ${text}`;
  const problem = chatInputError(line);
  return problem ? { error: problem } : { line };
}

/** Commands/authentication are not player conversation and are never journaled here. */
export function chatDeliveryMessage(value: string): Pick<ChatDeliveryReceipt, 'channel' | 'to' | 'text'> | null {
  const text = value.trim();
  if (!text) return null;
  if (!text.startsWith('/')) return { channel: 'public', text };
  const whisper = /^\/(?:minecraft:)?(?:msg|tell|w)[ \t]+([\p{L}\p{N}_.-]{1,16})[ \t]+([^\r\n]+)$/iu.exec(text);
  return whisper ? { channel: 'private', to: whisper[1], text: whisper[2] } : null;
}
