import { expect, it } from 'vitest';
import { bossBarChange, readBossBar } from '../core/boss-bar.ts';

it('suppresses distance jitter and keeps stage IDs, progress, arrival, leg changes and deadline crossings',()=>{
  const bar=(title:string,health=.33)=>readBossBar({entityUUID:'quest',title,health})!;
  const a = bar('Quest #12 (2426m)');
  expect(bossBarChange(a,bar('Quest #12 (2425m)'))).toBeNull();
  expect(bossBarChange(a,bar('Quest #12 (2425m)',.85))).toBe('progress');
  expect(bossBarChange(a,bar('Quest #13 (2425m)'))).toBe('stage');
  expect(bossBarChange(bar('去村庄（9格）'),bar('去村庄（8格）'))).toBe('stage');
  expect(bossBarChange(bar('点 (1,2,3)'),bar('点 (1,3,3)'))).toBe('stage');
  expect(bossBarChange(bar('剩余 0:11 (9m)'),bar('剩余 0:10 (10m)'))).toBe('deadline');
});
