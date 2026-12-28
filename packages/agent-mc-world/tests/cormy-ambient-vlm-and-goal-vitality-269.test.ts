import { afterEach, describe, expect, it, vi } from 'vitest';
import { Vec3 } from 'vec3';
import { daytimeNocturnalGoalCue, goalAttention, goalContinuityLine } from '../core/goal-attention.ts';
import type { MinecraftGoal } from '../core/goal-board.ts';
import { AgentViewGallery } from '../core/viewer-agent-views.ts';
import { installWorldIdentity } from '../core/world-scope.ts';
import { methodHarness } from './method-harness.ts';

const rigs: ReturnType<typeof methodHarness>[] = [];
afterEach(() => {
  for (const h of rigs.splice(0)) h.close();
  vi.useRealTimers();
});

const TINY_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489'
  + '0000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex',
);

describe('269 closure regressions: ambient VLM sight, daytime nocturnal-mob cue & stalled-board guidance', () => {
  it('runs rate-limited background ambient VLM review, updates viewer gallery PiP, and projects compact visualSight into requestFacts', async () => {
    const h = methodHarness('1.21.11');
    rigs.push(h);
    const w = h.world as any;
    const bot = h.bot as any;
    const detach = installWorldIdentity(bot);
    try {
      const gallery = new AgentViewGallery(8);
      w.bridge.connected = true;
      w.bridge.viewerUrl = 'http://127.0.0.1:7793';
      w.bridge.viewerKind = 'modern';
      w.bridge.agentViews = gallery;
      bot._client.emit('respawn', { worldName: 'minecraft:world_new' });

      const reviewCalls: Array<{ kind: string; mode?: string; focus?: string }> = [];
      h.host.reviewMinecraftScene = vi.fn(async (req: any) => {
        reviewCalls.push({ kind: req.kind, mode: req.mode, focus: req.focus });
        return '**雪原视野**：前方是一片覆雪松林与缓坡，东北侧可见一座带火把的木屋轮廓，地面暂无可见敌对生物。';
      });

      const captureSpy = vi.fn(async (args: Record<string, unknown>, ctx: any) => {
        const outcome: any = {
          text: '[mc_visual] third-person capture',
          blobs: [{ bytes: TINY_PNG, mime: 'image/png', name: 'ambient.png', fallbackText: 'ambient' }],
        };
        const id = gallery.add({
          png: TINY_PNG,
          capturedAt: new Date().toISOString(),
          mode: String(args.mode ?? 'third'),
          width: 960,
          height: 540,
          dimension: 'minecraft:world_new',
          position: { x: bot.entity.position.x, y: bot.entity.position.y, z: bot.entity.position.z },
          focus: typeof args.focus === 'string' ? args.focus : undefined,
          callId: ctx.callId,
        });
        if (id) w.visualFrames.set(outcome, { id, gallery });
        return outcome;
      });
      w.visualObservation = captureSpy;

      // Too soon after spawn (<35s): does not run yet
      const baseNow = Date.now();
      w.connectedAtMs = baseNow - 15_000;
      w.maybeRunAmbientVisualReview(baseNow);
      await Promise.resolve();
      expect(captureSpy).toHaveBeenCalledTimes(0);

      // In combat: skipped even after 40s
      w.connectedAtMs = baseNow - 40_000;
      w.combat = { active: true };
      w.maybeRunAmbientVisualReview(baseNow);
      await Promise.resolve();
      expect(captureSpy).toHaveBeenCalledTimes(0);
      w.combat = { active: false };

      // Normal conditions after >=35s: triggers ambient third-person VLM sight
      w.maybeRunAmbientVisualReview(baseNow);
      await vi.waitFor(() => expect(reviewCalls.length).toBe(1));
      await vi.waitFor(() => expect(w.ambientVisualInFlight).toBe(false));

      expect(captureSpy).toHaveBeenCalledTimes(1);
      expect(reviewCalls[0]?.mode).toBe('third');
      const records = gallery.list();
      expect(records).toHaveLength(1);
      expect(records[0]?.reviewStatus).toBe('completed');
      expect(records[0]?.reviewText).toContain('雪原视野');
      expect(records[0]?.callId).toContain('ambient-sight-');

      // requestFacts now carries real compact [实景视野] within World's 220-char visualSight budget
      const visualSight = w.requestFacts().parts.find((p: any) => p.key === 'visualSight')?.text ?? '';
      expect(visualSight).toContain('[实景视野');
      expect(visualSight).toContain('雪原视野');
      expect(visualSight).not.toContain('**');
      expect(visualSight).toContain('mc_review_view');
      expect(visualSight.length).toBeLessThanOrEqual(218);
      const sample = w.lastVisualSummary;
      expect(sample.dimension).toBe('minecraft:world_new');
      const near = (dx: number, dy: number, dt: number) => w.visualSightCue({
        position: { x: sample.pos.x + dx, y: sample.pos.y + dy, z: sample.pos.z },
        dimension: bot.game.dimension,
      },sample.at+dt,false);
      expect(near(0,0,30_000)).toBe(visualSight);
      expect(near(12,0,3_000)).toBeNull();
      expect(near(0,5,3_000)).toBeNull();
      expect(near(0,0,65_000)).toBeNull();
      expect(gallery.list()[0]?.reviewText).toContain('雪原视野');

      // Within cooldown / minimal movement: does NOT fire again
      w.maybeRunAmbientVisualReview(baseNow + 30_000);
      await Promise.resolve();
      expect(captureSpy).toHaveBeenCalledTimes(1);

      // Moved >= 56 blocks after >= 90s: triggers fresh ambient review
      bot.entity.position = new Vec3(bot.entity.position.x + 70, bot.entity.position.y, bot.entity.position.z);
      w.maybeRunAmbientVisualReview(baseNow + 100_000);
      await vi.waitFor(() => expect(reviewCalls.length).toBe(2));
      await vi.waitFor(() => expect(w.ambientVisualInFlight).toBe(false));
      expect(gallery.list()).toHaveLength(2);
    } finally {
      detach();
    }
  });

  it('emits factual daytime survival cue for nocturnal-mob goals outdoors on overworld-type dimensions (including custom Paper worlds) and suppresses at night/underground/nether', () => {
    const skeletonGoal = {
      slot: 4,
      revision: 5,
      status: 'blocked',
      recheckHold: true,
      text: '交付 500 只骷髅掉落的骨头给 klp_MC（已收集 96/500）',
      plan: { steps: [{ do: '寻找骷髅并收集骨头至 500 根', state: 'pending' }] },
    } as unknown as MinecraftGoal;
    const buildGoal = {
      slot: 1,
      revision: 8,
      status: 'blocked',
      recheckHold: true,
      text: '补齐小木屋必备实用设施',
      plan: { steps: [{ do: '修整门朝向', state: 'pending' }] },
    } as unknown as MinecraftGoal;
    const witherGoal = {
      slot: 2,
      revision: 1,
      status: 'active',
      text: '下界堡垒打凋灵骷髅拿头颅',
      plan: { steps: [{ do: '刷凋灵骷髅', state: 'pending' }] },
    } as unknown as MinecraftGoal;

    // Daytime sunlit outdoors on custom Paper overworld (`minecraft:world_new`) with another non-nocturnal goal
    const dayOutdoors = daytimeNocturnalGoalCue([buildGoal, skeletonGoal], {
      dimension: 'minecraft:world_new',
      world: { key: 'minecraft:world_new', dimensionType: 'minecraft:overworld', revision: 1 } as any,
      timeOfDay: 3200,
      light: 15,
      position: { x: -680, y: 65, z: 550 },
    });
    expect(dayOutdoors).toContain('[昼夜参考]');
    expect(dayOutdoors).toContain('地下矿洞/刷怪笼');
    expect(dayOutdoors).toContain('推进其他建筑/采集目标');

    // Nighttime: suppressed
    expect(daytimeNocturnalGoalCue([skeletonGoal], {
      dimension: 'minecraft:world_new',
      timeOfDay: 15000,
      light: 4,
      position: { x: -680, y: 65, z: 550 },
    })).toBeNull();

    // Daytime underground cave (low light < 12): suppressed
    expect(daytimeNocturnalGoalCue([skeletonGoal], {
      dimension: 'minecraft:overworld',
      timeOfDay: 4000,
      light: 5,
      position: { x: -680, y: 20, z: 550 },
    })).toBeNull();

    // Nether: suppressed
    expect(daytimeNocturnalGoalCue([skeletonGoal], {
      dimension: 'minecraft:the_nether',
      timeOfDay: 4000,
      light: 15,
      position: { x: 0, y: 65, z: 0 },
    })).toBeNull();

    // Wither skeleton only goal: suppressed
    expect(daytimeNocturnalGoalCue([witherGoal], {
      dimension: 'minecraft:overworld',
      timeOfDay: 4000,
      light: 15,
      position: { x: 0, y: 65, z: 0 },
    })).toBeNull();
  });

  it('highlights multiple pending recheckHold goals and surfaces read-only heldGoalCheck readiness + daytime cue in requestFacts without weakening recheckHold', () => {
    const h = methodHarness('1.21.11');
    rigs.push(h);
    const w = h.world as any;
    const bot = h.bot as any;
    const detach = installWorldIdentity(bot);
    try {
      bot._client.emit('respawn', { worldName: 'minecraft:world_new' });
      bot.game.dimension = 'minecraft:world_new';
      bot.time = { timeOfDay: 2400, day: 10 };
      bot.entity.position = new Vec3(0, 70, 0);
      bot.health = 10;

      w.setGoal({ add: { text: '补齐小木屋必备实用设施', plan: [{ do: '检查门口', judgment: '确认' }] } });
      w.setGoal({ block: { slot: 1, reason: '门朝向冲突' } });
      w.setGoal({ revise: { slot: 1, expectedRevision: 1, text: '补齐小木屋实用设施', plan: [{ do: '核对门口', judgment: '确认' }], reason: '更新方案' } });

      w.setGoal({ add: { text: '收集骷髅骨头交付 500 根', plan: [{ do: '带够状态出发', verify: { source: 'status', field: 'health', equals: '>=15' } }] } });
      w.setGoal({ block: { slot: 2, reason: '等待状态恢复' } });
      w.setGoal({ revise: { slot: 2, expectedRevision: 1, text: '收集骷髅骨头交付 500 根（已备料）', plan: [{ do: '带够状态出发', verify: { source: 'status', field: 'health', equals: '>=15' } }], reason: '更新进度' } });

      // Both slots have recheckHold preserved
      const list = w.goalTable().list as MinecraftGoal[];
      expect(list.every(g => g.status === 'blocked' && g.recheckHold === true)).toBe(true);

      // goalContinuityLine preserves slot 1 hold AND explicitly mentions slot 2 pending resume
      const line = goalContinuityLine(goalAttention(list, Date.now()));
      expect(line).toContain('旧阻塞待核实');
      expect(line).toContain('#2 v2');
      expect(line).toContain('待核实 resume');

      // Now satisfy slot 2's mechanical verify condition -> requestFacts surfaces [待恢复核实] AND [昼夜参考] without auto-resuming
      bot.health = 20;
      const goalsPart = w.requestFacts().parts.find((p: any) => p.key === 'goals')?.text ?? '';
      expect(goalsPart).toContain('[待恢复核实]');
      expect(goalsPart).toContain('#2第1步');
      expect(goalsPart).toContain('mc_goal {"resume":槽位}');
      expect(goalsPart).toContain('[昼夜参考]');
      expect(goalsPart.length).toBeLessThanOrEqual(490);
      // Board remains untouched (strictly read-only, no silent resume)
      expect(w.goalTable().list[1].status).toBe('blocked');
      expect(w.goalTable().list[1].recheckHold).toBe(true);
    } finally {
      detach();
    }
  });
});
