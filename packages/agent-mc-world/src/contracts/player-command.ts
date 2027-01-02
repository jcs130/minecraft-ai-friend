/** Shared syntax only. A valid line still needs the live server's admission checks. */
export const COMMAND_ROOT = /^[a-z0-9_-]+(?::[a-z0-9_-]+)?$/i;

export function playerCommandLine(command: unknown): command is string {
  return typeof command === 'string' && command.startsWith('/') && command.length <= 256
    && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(command);
}
