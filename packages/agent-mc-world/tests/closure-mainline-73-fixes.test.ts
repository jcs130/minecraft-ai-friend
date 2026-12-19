import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import type { Bot } from 'mineflayer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { installInventoryClickSync, inventoryClickState } from '../core/inventory-click-sync.ts';
import { installInventoryWindowSyncGuard } from '../core/inventory-window-sync.ts';
import { METHOD_LIMITS } from '../core/method-runner.ts';
import type { SkillContext } from '../core/skill-context.ts';
import { skillToss } from '../core/skills-container.ts';
import { installWorldIdentity } from '../core/world-scope.ts';
import { methodEnded, methodHarness } from './method-harness.ts';

const require = createRequire(import.meta.url);
const mf = createRequire(require.resolve('mineflayer'));

const rigs: ReturnType<typeof methodHarness>[] = [];
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  rigs.splice(0).forEach(r => r.close());
});

describe('closure-mainline-73 intelligence & protocol fixes', () => {
  it('blocks premature mc_goal milestone check-off while mutating actions are running/queued and allows it once settled', async () => {
    const r = methodHarness('1.21.1');
    rigs.push(r);
    const mcGoal = r.world.tools().find(t => t.name === 'mc_goal')!;
    const ctx = { role: 'main', log: r.host.log };

    await mcGoal.handler({
      add: {
        text: '清理城堡东南侧悬空残留木板',
        plan: [
          { do: '拆除东南侧悬空木板', judgment: '确认东南侧已无残留木板' },
          { do: '外观复核', judgment: '复拍确认整洁' },
        ],
      },
    }, ctx);

    let finishTask!: () => void;
    const running = new Promise<void>(resolve => { finishTask = resolve; });
    r.exec.enqueueProgram({ name: 'excavate-roof', run: () => running, cancel: finishTask });

    const premature = await mcGoal.handler({
      milestone: { slot: 1, step: 1, judgment: '已拆完悬空木板' },
    }, ctx);
    expect(premature).toMatchObject({
      failed: true, feedback: { outcomeKind: 'fail_precondition', code: 'goal.milestone' },
      text: expect.stringContaining('暂不能登记完成判断'),
    });
    expect((premature as { text: string }).text).toContain('禁止在行动未落地前提前勾选完成');

    // Step 1 must still be pending
    const queryBefore = String(await mcGoal.handler({}, ctx));
    expect(queryBefore).toContain('0/2');

    // Finish the mutating task and wait for queue to drain
    finishTask();
    await vi.waitFor(() => expect(r.exec.status().running).toBeNull());

    const valid = await mcGoal.handler({
      milestone: { slot: 1, step: 1, judgment: '核验东南侧已无悬空木板' },
    }, ctx);
    expect(String(valid)).toContain('这次登记 #1 第 1/2 项现场判断');
  });

  it('deduplicates repeated/near-duplicate outbound mc_chat within 180s and appends player promise reminder', async () => {
    const r = methodHarness('1.21.1');
    rigs.push(r);
    const world = r.world as any;
    world.bridge.connectionState = { ready: true, phase: 'ready', protocolState: 'play' };
    const mcChat = r.world.tools().find(t => t.name === 'mc_chat')!;
    const ctx = { role: 'main', log: r.host.log };

    const baseNow = Date.now();
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(baseNow);

    const openHouse = 'DemoRiver 等我把石屋屋顶修好就带你来参观哦！';
    const first = await mcChat.handler({ text: openHouse }, { ...ctx, callId: 'p1' });
    expect(first.failed).not.toBe(true);
    expect(first.text).toContain('[玩家承诺提醒]');
    expect(r.said).toHaveLength(1);

    // Duplicate suppression is an informational receipt, with no second send.
    nowSpy.mockReturnValue(baseNow + 100_000);
    const exactDup = await mcChat.handler({ text: openHouse }, { ...ctx, callId: 'p2' });
    expect(exactDup.failed).toBeUndefined();
    expect(exactDup.text).toContain('勿重试 mc_chat');
    expect(r.said).toHaveLength(1);

    // 120s later: a near-duplicate also stays off the wire.
    nowSpy.mockReturnValue(baseNow + 120_000);
    const nearDup = await mcChat.handler({
      text: 'DemoRiver 等我把石屋屋顶修好就带你来参观呀～',
    }, { ...ctx, callId: 'p3' });
    expect(nearDup.failed).toBeUndefined();
    expect(nearDup.text).toContain('勿重试 mc_chat');
    expect(r.said).toHaveLength(1);

    // Genuinely distinct message succeeds
    const distinct = await mcChat.handler({
      text: '我先去把东南角的残余脚手架拆干净。',
    }, { ...ctx, callId: 'p4' });
    expect(distinct.failed).not.toBe(true);
    expect(r.said).toHaveLength(2);

    // After 185s window expires, repeating is permitted again
    nowSpy.mockReturnValue(baseNow + 185_000);
    const expired = await mcChat.handler({ text: openHouse }, { ...ctx, callId: 'p5' });
    expect(expired.failed).not.toBe(true);
    expect(r.said).toHaveLength(3);

    // Private DM dedup unlocks if the target player sends a fresh whisper
    nowSpy.mockReturnValue(baseNow + 200_000);
    const whisper = { to: 'DemoPine', text: '我一会儿补给你四根线，先记在目标里啦！' };
    const dm1 = await mcChat.handler(whisper, { ...ctx, callId: 'd1' });
    expect(dm1.failed).not.toBe(true);
    const sentBeforeDuplicate = r.said.length;
    nowSpy.mockReturnValue(baseNow + 220_000);
    const dmDup = await mcChat.handler(whisper, { ...ctx, callId: 'd2' });
    expect(dmDup.failed).toBeUndefined();
    expect(dmDup.data).toMatchObject({code:'CHAT_DUPLICATE',terminal:true,retryable:false,sent:false});
    expect(dmDup.meta).toMatchObject({chatDelivery:{status:'rejected',dispatchStarted:false}});
    expect(dmDup.text).toContain('勿重试 mc_chat');
    expect(r.said).toHaveLength(sentBeforeDuplicate);
    // Target whispers again at +230s -> unlocks reply
    world.lastWhisperFrom.set('demopine', baseNow + 230_000);
    nowSpy.mockReturnValue(baseNow + 240_000);
    const dmAfterIncoming = await mcChat.handler(whisper, { ...ctx, callId: 'd3' });
    expect(dmAfterIncoming.failed).not.toBe(true);
    expect(r.said).toHaveLength(sentBeforeDuplicate + 1);
  });

  it('separates local read-only mc_script queries (2048 budget) from 32-call action budget and provides vec3/bot.vec3/log', async () => {
    const r = methodHarness('1.21.1');
    rigs.push(r);
    r.set(2, 65, 2, 'oak_planks');
    r.set(3, 66, 3, 'spruce_log');

    const run = r.runner.start({
      name: 'scan-roof-grid',
      code: `
        const found = [];
        let scanned = 0;
        for (let x = 0; x < 5; x++) {
          for (let y = 64; y < 69; y++) {
            for (let z = 0; z < 5; z++) {
              const p = (scanned % 2 === 0) ? vec3(x, y, z) : bot.vec3(x, y, z);
              const b = await bot.blockAt(p);
              scanned++;
              if (b && b.name !== 'air' && b.name !== 'stone') found.push([x, y, z, b.name]);
            }
          }
        }
        log('scanned', scanned, 'hits', found.length);
        console.log('console-ok', found.length);
        const enumHasVec3 = Object.keys(bot).includes('vec3');
        const act = await mc.do([{ skill: 'chat', text: 'scan ok ' + found.length }]);
        return { scanned, found, enumHasVec3, done: act.done };
      `,
    });
    const end = await methodEnded(r, run.id);
    expect(end.status).toBe('completed');
    expect(end.readCalls).toBe(125);
    expect(end.trace.length).toBeLessThanOrEqual(METHOD_LIMITS.calls);
    expect(end.logs).toEqual(['scanned 125 hits 2', 'console-ok 2']);
    expect(end.result).toEqual({
      scanned: 125,
      found: [[2, 65, 2, 'oak_planks'], [3, 66, 3, 'spruce_log']],
      enumHasVec3: false,
      done: true,
    });
    expect(r.said).toEqual(['scan ok 2']);

    // Mutating action budget still strictly enforces METHOD_LIMITS.actions (16)
    const tooManyActions = r.runner.start({
      name: 'exceed-action-cap',
      code: `
        for (let i = 0; i < 17; i++) {
          await mc.do([{ skill: 'chat', text: 'step ' + i }]);
        }
        return 'should-not-reach';
      `,
    });
    const capped = await methodEnded(r, tooManyActions.id);
    expect(capped.status).toBe('failed');
    expect(capped.error).toContain('调用上限');
  });

  it('keeps authoritative slots synced on 1.21.11 set_player_inventory so full-bag cursor toss confirms immediately', async () => {
    vi.useFakeTimers();
    const registry = require('minecraft-data')('1.21.11');
    const Item = mf('prismarine-item')(registry);
    const write = vi.fn();
    const client = Object.assign(new EventEmitter(), { write });
    const bot = Object.assign(new EventEmitter(), {
      registry,
      version: '1.21.11',
      _client: client,
      QUICK_BAR_START: 36,
      supportFeature: (f: string) => registry.supportFeature(f),
    }) as unknown as Bot;
    mf('mineflayer/lib/plugins/inventory.js')(bot, { hideErrors: true });
    installInventoryWindowSyncGuard(bot);
    installInventoryClickSync(bot);

    let stateId = 0;
    const raw = (name: string, count = 1) => Item.toNotch(new Item(registry.itemsByName[name].id, count));
    const full = (slots: Record<number, unknown>, cursor = Item.toNotch(null)) => {
      const items = Array.from({ length: 46 }, (_, i) => slots[i] ?? Item.toNotch(null));
      client.emit('window_items', { windowId: 0, stateId: ++stateId, items, carriedItem: cursor });
    };

    // Start with a 36/36 full bag and gravelx4 held on server cursor
    const bag: Record<number, unknown> = Object.fromEntries(
      Array.from({ length: 36 }, (_, i) => [i + 9, i === 0 ? raw('oak_log', 64) : raw('cobblestone', 64)]),
    );
    bag[36] = raw('iron_pickaxe', 1);
    full(bag, raw('gravel', 4));

    // Paper 1.21.11 updates player inventory slots via set_player_inventory (NOT set_slot / window_items)
    const nextSlot9 = raw('spruce_planks', 7);
    const nextHotbar0 = raw('stone_pickaxe', 1);
    const nextHelmet = raw('iron_helmet', 1);
    const nextOffhand = raw('shield', 1);
    client.emit('set_player_inventory', { slotId: 9, contents: nextSlot9 });    // main slot 9 -> window 9
    client.emit('set_player_inventory', { slotId: 0, contents: nextHotbar0 });  // hotbar 0 -> window 36
    client.emit('set_player_inventory', { slotId: 39, contents: nextHelmet });  // head armor -> window 5
    client.emit('set_player_inventory', { slotId: 40, contents: nextOffhand }); // offhand -> window 45

    // Now drop the held cursor gravel outside (-999, mode 0)
    const ctx = { aborted: () => false } as SkillContext;
    const dropTask = skillToss(bot, { skill: 'toss', item: 'gravel', count: 4, cursor: true }, ctx);
    expect(inventoryClickState(bot).phase).toBe('pending');

    // Server confirms drop by sending full window_items reflecting the updated slots + empty cursor
    full({ ...bag, 9: nextSlot9, 36: nextHotbar0, 5: nextHelmet, 45: nextOffhand }, Item.toNotch(null));

    // Must resolve immediately without 4.5s rollback mismatch
    const receipt = await dropTask;
    expect(receipt).toContain('光标已空');
    expect(inventoryClickState(bot).phase).toBe('ready');
    expect(bot.inventory.selectedItem).toBeNull();
    expect(bot.inventory.slots[9]?.name).toBe('spruce_planks');
    expect(bot.inventory.slots[36]?.name).toBe('stone_pickaxe');
    expect(bot.inventory.slots[5]?.name).toBe('iron_helmet');
    expect(bot.inventory.slots[45]?.name).toBe('shield');
  });

  it('reuses cached godview VLM summary on unchanged scene within 90s and invalidates on force_image or terrain edit', async () => {
    const r = methodHarness('1.21.1');
    rigs.push(r);
    const world = r.world as any;
    const detachWorld = installWorldIdentity(r.bot as unknown as Bot);
    try {
      (r.bot._client as unknown as EventEmitter).emit('login', { worldState: { name: 'minecraft:overworld' } });
      (r.bot._client as unknown as { state: string }).state = 'play';
      world.bridge.connected = true;
      world.bridge.connectionState = { ready: true, phase: 'ready', protocolState: 'play' };
      world.bridge.viewerUrl = 'http://127.0.0.1:7793';
      r.bot.entity.position.set(-680, 64, 430);

      const fakePng = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4]);
      let captureCount = 0;
      let reviewCount = 0;
      world.captureSceneReview = vi.fn(async () => {
        captureCount++;
        return {
          outcome: {
            text: `[无人机视角直拍 hero] #${captureCount}`,
            blobs: [{ bytes: fakePng, mime: 'image/png', name: 'gv.png', fallbackText: 'gv' }],
          },
          structureEvidence: [],
        };
      });
      r.host.reviewMinecraftScene = vi.fn(async () => {
        reviewCount++;
        return `VLM 结论 #${reviewCount}：东南侧屋顶上方有 3 块残留木板。`;
      });

      const mcReviewView = r.world.tools().find(t => t.name === 'mc_review_view')!;
      const ctx = { role: 'main', log: r.host.log };
      const drone = { target: [-683, 67, 430], camera_at: [-669, 80, 444], layout: 'hero' };

      // 1st call: runs capture + VLM
      const first = await mcReviewView.handler({ mode: 'godview', purpose: 'build_critique', focus: '屋顶检查', godview: drone }, ctx);
      expect(first.failed, String(first.text)).not.toBe(true);
      await vi.waitFor(() => expect(reviewCount).toBe(1));
      await vi.waitFor(() => expect(world.analysisJobs.hasActive('view')).toBe(false));

      // 2nd call on same drone target/camera with 0 terrain edits: reused immediately!
      const second = await mcReviewView.handler({ mode: 'godview', purpose: 'build_critique', focus: '再看一次屋顶', godview: drone }, ctx);
      expect(second.failed).not.toBe(true);
      expect(second.text).toContain('[上帝视角复用 · 未改动任何方块]');
      expect(second.text).toContain('VLM 结论 #1');
      expect(second.meta?.godviewReused).toBeDefined();
      expect(captureCount).toBe(1);
      expect(reviewCount).toBe(1);

      // 3rd call with force_image: true bypasses cache
      const forced = await mcReviewView.handler({ mode: 'godview', purpose: 'build_critique', focus: '强拍', godview: drone, force_image: true }, ctx);
      expect(forced.failed).not.toBe(true);
      await vi.waitFor(() => expect(reviewCount).toBe(2));
      await vi.waitFor(() => expect(world.analysisJobs.hasActive('view')).toBe(false));
      expect(captureCount).toBe(2);

      // 4th call after a real terrain edit invalidates cache automatically
      world.onTaskReport({
        kind: 'done',
        taskId: 99,
        text: '已拆除木板',
        steps: [{ step: 1, skill: 'excavate', outcome: 'ok', why: null }],
      });
      const afterEdit = await mcReviewView.handler({ mode: 'godview', purpose: 'build_critique', focus: '复验屋顶', godview: drone }, ctx);
      expect(afterEdit.failed).not.toBe(true);
      expect(afterEdit.meta?.godviewReused).toBeUndefined();
      await vi.waitFor(() => expect(reviewCount).toBe(3));
      expect(captureCount).toBe(3);
    } finally {
      detachWorld();
    }
  });
});
