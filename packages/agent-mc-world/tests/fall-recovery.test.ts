import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { describe, expect, it } from 'vitest';
import { readFallRecoverySurface } from '../core/fall-recovery.ts';

function fixture() {
  const position = new Vec3(0.5, 62.55, 0.5);
  const cells = new Map<string, string | null>();
  const set = (y: number, material: string | null, x = 0, z = 0) => {
    cells.set(`${x},${y},${z}`, material);
  };
  const state = {
    health: 20,
    entity: { position, eyeHeight: 1.62, onGround: false, metadata: [0] },
    blockAt(point: Vec3) {
      const key = `${Math.floor(point.x)},${Math.floor(point.y)},${Math.floor(point.z)}`;
      const name = cells.has(key) ? cells.get(key) : 'air';
      if (name === null) return null;
      return { name, boundingBox: name === 'stone' ? 'block' : 'empty', metadata: 0 };
    },
  };
  const read = () => readFallRecoverySurface(state as unknown as Bot);
  return { read, set, state };
}

describe('shared fall recovery observation', () => {
  it('recognizes dry footing and loaded breathing room in the water', () => {
    const { read, set, state } = fixture();
    expect(read()).toBeNull();
    state.entity.onGround = true;
    set(61, 'stone');
    expect(read()).toBe('dry');
    state.entity.onGround = false;
    set(62, 'water');
    expect(read()).toBe('water-surface');
  });

  it('requires positive evidence at the actual breathing point', () => {
    const { read, set } = fixture();
    set(62, 'water');
    set(64, null);
    expect(read()).toBeNull();
    set(64, 'water');
    expect(read()).toBeNull();
    set(64, 'air');
    expect(read()).toBe('water-surface');
  });

  it('declines water with blocked head clearance or a lava contact', () => {
    const { read, set, state } = fixture();
    set(62, 'water');
    set(63, 'stone');
    expect(read()).toBeNull();
    set(63, 'air');
    state.entity.position.x = 0.9;
    set(62, 'lava', 1);
    expect(read()).toBeNull();
  });

  it('declines a burning body and unavailable health', () => {
    const { read, set, state } = fixture();
    set(62, 'water');
    state.entity.metadata[0] = 1;
    expect(read()).toBeNull();
    state.entity.metadata[0] = 0;
    state.health = 0;
    expect(read()).toBeNull();
    state.health = Number.NaN;
    expect(read()).toBeNull();
  });
});
