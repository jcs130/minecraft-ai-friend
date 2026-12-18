import type { Bot } from 'mineflayer';
import { EventEmitter } from 'node:events';
import { Vec3 } from 'vec3';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { approachContainer, wetContainerApproach } from '../core/container-water-footing.ts';
import { openNearbyContainer } from '../core/containers.ts';
import { CRAFTING_STATION, ensureStation } from '../core/placement.ts';
import { Aborted, SkillBlocked, type SkillContext } from '../core/skill-context.ts';
import { skillStow, skillTake } from '../core/skills-container.ts';
import { reachCell } from '../core/travel.ts';

vi.mock('../core/travel.ts', async original => ({
  ...await original<typeof import('../core/travel.ts')>(),
  reachCell: vi.fn(),
}));

const reachable = vi.mocked(reachCell);
const routeFailure = () => new SkillBlocked('measured ten seconds without progress');
const targets = [5, 6, 7].map(x => new Vec3(x, 64, 0));
const ctx = { aborted: () => false } as SkillContext;

function fixture(name = 'chest', containers = targets) {
  const entity = { position: new Vec3(0.25, 64.25, 0.5), onGround: false };
  const blockAt = vi.fn((p: Vec3) => {
    const loc = p.floored();
    if (containers.some(target => target.equals(loc))) return { name, position: loc };
    if (loc.y === 64 && loc.x < 4 && loc.z === 0) return { name: 'water', getProperties: () => ({ level: 0 }) };
    return { name: 'air' };
  });
  const openContainer = vi.fn();
  const bot = Object.assign(new EventEmitter(), { entity, blockAt, openContainer, currentWindow: null, game: { dimension: 'overworld' }, entities: {},
    findBlocks: () => containers, registry: { blocksByName: { [name]: { id: 12 } }, itemsByName: {} },
    inventory: { items: () => [{ name: 'cobblestone', count: 1 }] } }) as unknown as Bot;
  return { bot, entity, blockAt, openContainer };
}

beforeEach(() => { reachable.mockReset(); });

describe('containers approached from water', () => {
  it.each(['stow', 'take'] as const)('stops cycling candidates after one stalled wet %s approach', async skill => {
    const { bot, openContainer } = fixture();
    reachable.mockRejectedValue(routeFailure());
    const call = { item: 'cobblestone', count: 1 };
    const action = skill === 'stow' ? skillStow(bot, { skill, ...call }, ctx) : skillTake(bot, { skill, ...call }, ctx);
    await expect(action).rejects.toMatchObject({
      message: expect.stringContaining('surface'), decision: { reason: 'container-wet-approach', retryable: false },
    });
    expect(reachable).toHaveBeenCalledTimes(1);
    expect(openContainer).not.toHaveBeenCalled();
  });

  it('reports the wet footing once before cycling crafting stations', async () => {
    const { bot } = fixture('crafting_table');
    reachable.mockRejectedValue(routeFailure());
    await expect(ensureStation(bot, CRAFTING_STATION, ctx)).rejects.toMatchObject({
      message: expect.stringContaining('接近工作台时仍在同一处水中'),
      decision: { reason: 'container-wet-approach', retryable: false },
    });
    expect(reachable).toHaveBeenCalledTimes(1);
  });

  it('passes through a reachable container in water and resumes the same target after moving to firm ground', async () => {
    const { bot, entity, openContainer } = fixture();
    const target = { x: 5, y: 64, z: 0, name: 'chest' };
    const opened = { id: 1 };
    openContainer.mockResolvedValue(opened);
    reachable.mockResolvedValueOnce(undefined).mockRejectedValueOnce(routeFailure()).mockResolvedValueOnce(undefined);
    expect(wetContainerApproach(bot)).not.toBeNull();
    await expect(openNearbyContainer(bot, target, ctx)).resolves.toBe(opened);
    await expect(openNearbyContainer(bot, target, ctx)).rejects.toThrow('surface');
    entity.position = new Vec3(4.25, 64, 0.5);
    entity.onGround = true;
    expect(wetContainerApproach(bot)).toBeNull();
    await expect(openNearbyContainer(bot, target, ctx)).resolves.toBe(opened);
    expect(openContainer).toHaveBeenCalledTimes(2);
  });

  it('keeps trying valid candidates after an unrelated server window refusal in water', async () => {
    const independentlyVisible = [-3, 0, 3].map(z => new Vec3(5, 64, z));
    const { bot, openContainer } = fixture('chest', independentlyVisible);
    reachable.mockResolvedValue(undefined);
    openContainer.mockRejectedValue(new SkillBlocked('server window refused', [], 'server', 'protection-denied'));
    const failure = skillStow(bot, { skill: 'stow', item: 'cobblestone', count: 1 }, ctx);
    await expect(failure).rejects.toThrow('server window refused');
    await expect(failure).rejects.not.toThrow('surface');
    expect(openContainer).toHaveBeenCalledTimes(3);
  });

  it('retains the real approach failure when wet but there was meaningful movement', async () => {
    const { bot, entity } = fixture();
    const cause = routeFailure();
    await expect(approachContainer(bot, async () => {
      entity.position = entity.position.offset(1.25, 0, 0);
      throw cause;
    })).rejects.toBe(cause);
    expect(wetContainerApproach(bot)).not.toBeNull();
  });

  it('keeps cancellation, server relocations and unknown water samples distinct', async () => {
    const { bot, blockAt } = fixture();
    const cancellation = new Aborted(null);
    const relocation = new SkillBlocked('native relocation', [], 'local', 'navigation-location-changed');
    for (const cause of [cancellation, relocation]) {
      await expect(approachContainer(bot, async () => { throw cause; })).rejects.toBe(cause);
    }
    blockAt.mockReturnValue(null as never);
    const failure = routeFailure();
    await expect(approachContainer(bot, async () => { throw failure; })).rejects.toBe(failure);
  });
});

describe('dry storage access evidence', () => {
  function onboard() {
    const f = fixture();
    f.entity.position = new Vec3(0, 65, 1);
    f.entity.onGround = true;
    expect(wetContainerApproach(f.bot)).toBeNull();
    return f;
  }

  it.each(['stow','take'] as const)('preserves a common route code when no %s target could be opened', async skill => {
    const { bot, openContainer } = onboard();
    reachable.mockRejectedValue(new SkillBlocked('fixture route', [], 'local', 'pathfinder-no-path'));
    const call = { item: 'cobblestone', count: 1 };
    await expect(skill === 'stow' ? skillStow(bot, {skill, ...call}, ctx) : skillTake(bot, {skill, ...call}, ctx))
      .rejects.toMatchObject({code:'pathfinder-no-path', message:expect.stringContaining('fixture route')});
    expect(reachable).toHaveBeenCalledTimes(skill==='stow'?2:3);
    expect(openContainer).not.toHaveBeenCalled();
  });

  it('stops at the first no-progress stow without trying another candidate', async () => {
    const { bot } = onboard();
    reachable.mockRejectedValue(new SkillBlocked('no progress', [], 'local', 'control-no-progress'));
    await expect(skillStow(bot, { skill:'stow', item:'cobblestone', count:1 }, ctx)).rejects.toMatchObject({code:'control-no-progress'});
    expect(reachable).toHaveBeenCalledTimes(1);
  });

  it.each(['stow','take'] as const)('never infers a %s route cause for mixed evidence', async skill => {
    const { bot } = onboard();
    reachable.mockRejectedValueOnce(new SkillBlocked('fixture route', [], 'local', 'pathfinder-no-path'))
      .mockRejectedValue(new SkillBlocked('no permission', [], 'server'));
    const call = { item:'cobblestone', count:1 };
    await expect(skill === 'stow' ? skillStow(bot,{skill,...call},ctx) : skillTake(bot,{skill,...call},ctx))
      .rejects.toMatchObject({code:undefined, message:expect.stringContaining('no permission')});
    expect(reachable).toHaveBeenCalledTimes(3);
  });
});
