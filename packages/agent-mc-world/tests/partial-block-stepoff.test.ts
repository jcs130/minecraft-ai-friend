import { describe, expect, it, vi } from 'vitest';
import { Vec3 } from 'vec3';
import { stepOffPartialBlock } from '../core/travel.ts';

function block(name: string, boundingBox: 'block' | 'empty') {
  return { name, boundingBox };
}

describe('stepOffPartialBlock', () => {
  it('steps off a chest (y=63.875) onto an adjacent solid block', async () => {
    const pos = new Vec3(-681.5, 63.875, 430.5);
    const bot = {
      entity: { position: pos, onGround: true },
      lookAt: vi.fn(async () => {}),
      setControlState: vi.fn((key: string, val: boolean) => {
        if (key === 'forward' && val) {
          pos.x = -680.5;
          pos.y = 63.0;
        }
      }),
      blockAt: (at: Vec3) => {
        const x = Math.floor(at.x), y = Math.floor(at.y), z = Math.floor(at.z);
        if (x === -682 && y === 63 && z === 430) return block('chest', 'block');
        if (x === -681 && y === 62 && z === 430) return block('cobblestone', 'block');
        if (x === -681 && (y === 63 || y === 64) && z === 430) return block('air', 'empty');
        return block('stone', 'block');
      },
    };
    const moved = await stepOffPartialBlock(bot as never, { aborted: () => false } as never);
    expect(moved).toBeGreaterThanOrEqual(0.5);
    expect(bot.setControlState).toHaveBeenCalledWith('forward', true);
    expect(bot.setControlState).toHaveBeenCalledWith('forward', false);
  });

  it('does not trigger on normal full blocks or when adjacent air has lava below', async () => {
    const fullBlockBot = {
      entity: { position: new Vec3(0.5, 64.0, 0.5), onGround: true },
      lookAt: vi.fn(async () => {}),
      setControlState: vi.fn(),
      blockAt: () => block('stone', 'block'),
    };
    expect(await stepOffPartialBlock(fullBlockBot as never, { aborted: () => false } as never)).toBe(0);
    expect(fullBlockBot.setControlState).not.toHaveBeenCalled();

    const hazardBot = {
      entity: { position: new Vec3(0.5, 63.875, 0.5), onGround: true },
      lookAt: vi.fn(async () => {}),
      setControlState: vi.fn(),
      blockAt: (at: Vec3) => {
        const x = Math.floor(at.x), y = Math.floor(at.y), z = Math.floor(at.z);
        if (x === 0 && y === 63 && z === 0) return block('chest', 'block');
        if (y === 62) return block('lava', 'block');
        return block('air', 'empty');
      },
    };
    expect(await stepOffPartialBlock(hazardBot as never, { aborted: () => false } as never)).toBe(0);
    expect(hazardBot.setControlState).not.toHaveBeenCalled();
  });
});
