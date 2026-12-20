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

it('keeps a changing helper and a reset, not each paired percent/countdown packet', () => {
  const bar=(p:number,s:number,helper='Peer',health=.3)=>readBossBar({ entityUUID:'action',
    title:'协作 Player · '+p+'% · 剩余 '+s.toFixed(1)+'秒 · '+helper,health })!;
  const a=bar(30,7);
  expect(bossBarChange(a,bar(33,6.7))).toBeNull();
  expect(bossBarChange(a,bar(33,6.7),10,false)).toBe('stage');
  expect(bossBarChange(a,bar(33,6.7,'Other'))).toBe('stage');
  expect(bossBarChange(a,bar(0,10))).toBe('timer-restarted');
  expect(bossBarChange(a,bar(51,4.9,'Peer',.51))).toBe('progress');
  expect(bossBarChange(a,bar(100,0))).toBe('stage');
});
