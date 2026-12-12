import { gameLibrary } from './mindcraft/catalog.mjs';

/** Common call mistakes caught before admission. The sandbox still parses and enforces arbitrary code. */
export function preflightMethodCode(code: string, options: { waitForTicks: boolean; gameLibrary: boolean }): void {
  const source = code.replace(
    /\/\*[\s\S]*?\*\/|\/\/[^\r\n]*|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|\x60(?:\\[\s\S]|[^\x60\\])*\x60/g,
    match => match.startsWith('/') ? match.replace(/[^\r\n]/g, ' ') : '""',
  );
  const stateAccess = /^\s*(?:\?\s*\.)?\s*\[|^\s*(?:\?\.|\.)\s*(?!(?:then|catch|finally)\b)[$\w]/;
  const missingAwait = 'mc.state() 返回 Promise；用 const state = await mc.state(); return state.snapshot;';
  for (const call of source.matchAll(/(?<![\w$.])mc\s*\.\s*state\s*\(\s*\)/g)) {
    if (stateAccess.test(source.slice(call.index! + call[0].length))) throw new Error(missingAwait);
  }
  for (const declaration of source.matchAll(/\b(?:const|let)\s+([a-zA-Z_$][\w$]*)\s*=\s*mc\s*\.\s*state\s*\(\s*\)[ \t]*(?:;|\r?\n)/g)) {
    const name = declaration[1].replaceAll('$', '\\$');
    const next = source.slice(declaration.index! + declaration[0].length);
    // Only inspect the immediately following statement, where this binding is unambiguous.
    const use = next.match(new RegExp('^\\s*(?:(?:const|let)\\s+[$\\w]+\\s*=\\s*|return\\s+|if\\s*\\(\\s*!?\\s*)?' + name + '(?![$\\w])'));
    if (use && stateAccess.test(next.slice(use[0].length))) throw new Error(missingAwait);
  }
  if (/(?<![\w$.])setTimeout\s*\(/.test(source) && !/\b(?:const|let|var|function)\s+setTimeout\b/.test(source)) {
    throw new Error(options.waitForTicks
      ? '没有全局 setTimeout；用 await bot.waitForTicks(20);'
      : '这个执行环境没有全局 setTimeout；依照宿主提供的方法等待。');
  }
  const botEmitter = source.match(/(?<![\w$.])bot\s*\.\s*(on|once|off|addListener|removeListener)\s*\(/);
  if (botEmitter) {
    throw new Error(options.waitForTicks
      ? `沙箱 bot 代理不开放 EventEmitter（没有 bot.${botEmitter[1]}）；不要注册事件监听。读取状态用 const state = await mc.state(); 等待用 await bot.waitForTicks(20); 查服务器状态用 mc_query。`
      : `沙箱 bot 代理不开放 EventEmitter（没有 bot.${botEmitter[1]}）；不要注册事件监听。读取状态用 const state = await mc.state();`);
  }
  for (const call of source.matchAll(/(?<![\w$.])world\s*\.\s*(getPosition|getSurroundingBlocks|getBlockAtPosition|getNearestFreeSpace)\s*\(([^()]*)\)/g)) {
    const [, name, args] = call;
    if (!options.gameLibrary) throw new Error('这个执行环境未提供 world.' + name + '；用 const state = await mc.state();');
    const signature = gameLibrary.world[name as keyof typeof gameLibrary.world];
    const count = args.trim().replace(/,\s*$/, '').split(',').length;
    if (!args.trim() || (!args.includes('...') && count > signature.split(',').length)) {
      throw new Error('world.' + name + ' 参数不匹配；用 world.' + name + '(' + signature.replace(/=[^,]+/g, '') + ');');
    }
  }
}
