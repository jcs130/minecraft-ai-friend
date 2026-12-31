import { minecraftTextComponent } from './text-component.ts';
import type { SkillCall } from './skills.ts';
import { isChestBoatEntityName } from './boat-entities.ts';

/** Steps that transfer/organize items inside an already-open storage container window. */
export function consumesStorageWindow(call: SkillCall | undefined): boolean {
  return call?.skill === 'compact'
    || (call?.skill === 'organize' && (call.target === 'open' || call.into === 'open'))
    || (call?.skill === 'stow' && call.into === 'open')
    || (call?.skill === 'take' && call.from === 'open');
}

/** Steps that consume the same open window (including nested GUI menu clicks or explicit menu_close). */
export function consumesOpenWindow(call: SkillCall | undefined): boolean {
  return consumesStorageWindow(call)
    || call?.skill === 'menu_click'
    || call?.skill === 'menu_close';
}

// A plugin may use an ordinary chest wire type and an arbitrary title for
// buttons. Bind only the window object we actually saw, never its reusable ID.
const entityMenus = new WeakSet<object>();
export function markEntityMenu(window: object): void { entityMenus.add(window); }
export function isEntityMenu(window?: object | null): boolean {
  return !!window && entityMenus.has(window);
}

/** A container needs both container slots and player slots; selection menus are excluded. */
export function storageWindow(window: {
  inventoryStart: number; inventoryEnd: number; title?: unknown;
} | null | undefined): boolean {
  return !!window && window.inventoryStart > 0 && window.inventoryEnd > window.inventoryStart
    && selectionMenuTitle(window.title, window) === null;
}

export function entityStorageKind(name?: string): 'chest' | 'hopper' | undefined {
  if (name === 'hopper_minecart') return 'hopper';
  if (name === 'chest_minecart' || isChestBoatEntityName(name)) return 'chest';
}

export function entityStorageWindow(name: string | undefined, window: {
  type?: string | number; inventoryStart: number; inventoryEnd: number; title?: unknown;
} | null | undefined): boolean {
  if (!window || !storageWindow(window)) return false;
  const kind = entityStorageKind(name);
  if (kind === 'hopper') return window.type === 'minecraft:hopper' && window.inventoryStart === 5;
  return kind === 'chest' && /^(?:minecraft:)?(?:generic_9x3|chest|container)$/.test(String(window.type))
    && window.inventoryStart === 27;
}

/** Only a standalone access label is negative evidence. A missing label
 * never implies permission, ownership or successful inventory transfer. */
export function viewOnlyWindow(title: unknown): boolean {
  if (!title) return false;
  const text = minecraftTextComponent(title).replace(/§[0-9a-fk-orx]/giu, '').trim();
  return /(?:^|[·•|｜:：/【[(（「 -]\s*)(?:只读|只讀|(?:仅|僅)(?:供)?查看|(?:read|view)[ _-]?only)\s*[】\])）」]?$/iu.test(text)
    && !/\bnot\s+(?:read|view)[ _-]?only\b/iu.test(text);
}

export const VIEW_ONLY_NOTE = '窗口标明仅查看，展示物品不计可用库存，未取放。请换可存取的容器或其他来源。';

/** Explicit menu titles identify button GUIs; a chest name alone does not decide writability. */
export function selectionMenuTitle(title: unknown, window?: object): string | null {
  const text = minecraftTextComponent(title).trim();
  if (isEntityMenu(window)) return text || '交互菜单';
  return /技能罗盘|(?:^|\s)(?:skill|spell|ability)\s*(?:menu|compass)(?:\s|$)|菜单|選單|menu/i.test(text)
    ? text : null;
}
