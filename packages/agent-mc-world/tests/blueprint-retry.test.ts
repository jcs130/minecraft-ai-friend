import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { describe, expect, it } from 'vitest';
import { BlueprintRetryBook, type BlueprintRetryScene } from '../core/blueprint-retry.ts';

function fixture() {
  const blocks = new Map<string, number | null>();
  const body = new Vec3(1, 63, 2);
  const bot = {
    entity: { position: body },
    game: { dimension: 'overworld' },
    blockAt: (pos: Vec3) => {
      const stateId = blocks.get(`${pos.x},${pos.y},${pos.z}`);
      return stateId === null ? null : { stateId: stateId ?? 0 };
    },
  } as unknown as Bot;
  const scene: BlueprintRetryScene = {
    scope: 'realm-a', key: 'house', versionId: 'v1', anchor: [0, 64, 0], limit: 1,
    mode: 'normal', steps: [{ index: 0, from: [0, 0, 0], to: [1, 0, 0] }], stock: { glass: 64 },
  };
  const book = new BlueprintRetryBook();
  const capture = (patch: Partial<BlueprintRetryScene> = {}) => book.capture(bot, { ...scene, ...patch });
  return { blocks, body, bot, book, capture };
}

describe('blueprint retries', () => {
  it('reuses a failure briefly only for the same scope, version, stage and observed conditions', () => {
    const { bot, blocks, body, book, capture } = fixture();
    const before = capture();
    expect(before).not.toBeNull();
    book.remember(bot, before, capture(), '没有可贴的支撑面', 100);
    expect(book.previous(bot, capture(), 101)).toBe('没有可贴的支撑面');
    expect(book.previous(bot, capture({ scope: 'realm-b' }), 101)).toBeNull();
    expect(book.previous(bot, capture({ versionId: 'v2' }), 101)).toBeNull();
    expect(book.previous(bot, capture({ limit: 2 }), 101)).toBeNull();
    expect(book.previous(bot, capture({ mode: 'reservation-updated' }), 101)).toBeNull();
    expect(book.previous(bot, capture({ stock: { glass: 64, dirt: 1 } }), 101)).toBeNull();
    blocks.set('0,63,0', 2);
    expect(book.previous(bot, capture(), 101)).toBeNull();
    blocks.clear();
    body.x += 1;
    expect(book.previous(bot, capture(), 101)).toBeNull();
    body.x -= 1;
    expect(book.previous(bot, capture(), 130_000)).toBeNull();
  });

  it('does not remember partial success or unreadable terrain', () => {
    const { bot, blocks, book, capture } = fixture();
    const before = capture();
    blocks.set('1,64,0', 3);
    book.remember(bot, before, capture(), '这步还差一块', 100);
    expect(book.previous(bot, capture(), 101)).toBeNull();
    blocks.set('0,63,0', null);
    expect(capture()).toBeNull();
    book.remember(bot, before, capture(), '等区块加载', 100);
    blocks.clear();
    expect(book.previous(bot, capture(), 101)).toBeNull();
  });
});
