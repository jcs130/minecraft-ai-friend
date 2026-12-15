import { createHash } from 'node:crypto';

import type { EventEmitter } from 'node:events';

type ChatBot = EventEmitter & {
  _client:EventEmitter;
  registry?:{ chatFormattingById?: Record<number,{name?:string}> };
};
const watched=new WeakSet<object>();
const outgoing=new WeakSet<object>();

/** The format for /msg can be a bare %s, and chat type IDs depend on
 * registry order and game version. Bind the live registry's type only to
 * the exact synchronous message produced by Mineflayer on this bot. */
export function trackWhisperEchoes(bot: ChatBot) {
  const client=bot._client;
  if(watched.has(bot)||!client?.prependListener||!bot.prependListener||!bot.once)return;
  watched.add(bot);
  let sending:object|undefined;
  const packet=(p:{type?:number|{chatType?:number}})=>{
    sending=undefined;
    const type=typeof p?.type==='number'?p.type:p?.type?.chatType;
    if(typeof type!=='number'||!Number.isSafeInteger(type)||type<0||
       bot.registry?.chatFormattingById?.[type]?.name!=='minecraft:msg_command_outgoing')return;
    sending=p;
    queueMicrotask(()=>{if(sending===p)sending=undefined;});
  };
  const message=(msg:unknown,position:string)=>{
    if(!sending||position!=='chat')return;
    sending=undefined;
    if(msg&&typeof msg==='object')outgoing.add(msg);
  };
  client.prependListener('playerChat',packet);
  bot.prependListener('message',message);
  bot.once('end',()=>{
    client.off('playerChat',packet);
    bot.off('message',message);
    watched.delete(bot);
    sending=undefined;
  });
}

// Some relays repeat the bare body of a sent /msg in chat position. A
// separate viewer listener may run before or after the conversation handler.
// This guard can suppress a duplicate, never establish a sender or open a DM.
const recent = new WeakMap<object, Map<string,number>>();
const digest = (body:string) => createHash('sha256').update(body.trim()).digest('hex');
const ttl = 2500;

export function notePlayerLine(connection:object, channel:'private'|'public', body:string, now=Date.now()){
  let rows=recent.get(connection);
  if(channel==='public'){
    if(rows?.size)rows.delete(digest(body));
    return;
  }
  if(!rows)recent.set(connection,rows=new Map());
  for(const [key,t] of rows)if(now-t>ttl||t>now)rows.delete(key);
  const key=digest(body);
  rows.delete(key);
  if(rows.size>=16)rows.delete(rows.keys().next().value!);
  rows.set(key,now);
}

export function isPrivateEcho(connection:object|undefined,
  msg:{translate?:string;with?:unknown[];toString():string},position:string,
  sender?:string|null,self?:string,now=Date.now()){
  if(position==='chat'&&outgoing.has(msg))return true;
  const rows=connection&&recent.get(connection);
  if(!rows?.size||position!=='chat'||
    sender&&sender!==self&&!/^0{8}-0{4}-0{4}-0{4}-0{12}$/u.test(sender))return false;
  // Prismarine-chat wraps minecraft:raw as one undecorated content argument.
  if((msg.translate||msg.with?.length)&&!(msg.translate==='%s'&&msg.with?.length===1))return false;
  const text=msg.toString();
  if(!text||text.length>1024)return false;
  const t=rows.get(digest(text));
  return t!==undefined&&now>=t&&now-t<=ttl;
}
