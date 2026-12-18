import { describe, it, expect } from 'vitest';
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { installWorldIdentity } from '../core/world-scope.ts';
import { methodHarness } from './method-harness.ts';

describe.each(['1.21.1','1.21.11'])('idle near a separated hostile (%s)', version => {
  it('retains the observed risk but lets the idle host reconsider its project', () => {
    const h = methodHarness(version);
    const bot = h.bot as unknown as Bot;
    const detach = installWorldIdentity(bot);
    try {
      (h.bot._client as any).emit('login',{ worldState:{ name:'minecraft:custom' } });
      const sample = () => h.world.requestFacts();
      expect(sample().performanceActivity?.mode).toBe('idle');
      const mob = {id:2,type:'hostile',name:'skeleton',width:0.6,height:1.99,position:new Vec3(0.5,59.5,6.5)};
      Object.assign(bot.entities,{2:mob});
      const covered = sample();
      expect(covered.decisionStability?.route?.risks).toContain('nearby-occluded-hostile-species-not-attack-intent');
      expect(covered.performanceActivity?.mode).toBe('idle');
      mob.position = new Vec3(0.5,64,8);
      expect(sample().performanceActivity?.mode).toBe('busy');
      mob.position = new Vec3(0.5,60,3.5);
      expect(sample().performanceActivity?.mode).toBe('busy');
      mob.position = new Vec3(0.5,59.5,6.5);
      expect(sample().performanceActivity?.mode).toBe('idle');
      (h.world as any).lastDamageNoticeAt = Date.now();
      expect(sample().performanceActivity?.mode).toBe('busy');
      expect(h.exec.status().running).toBeNull();
    } finally { detach(); h.close(); }
  });
});
