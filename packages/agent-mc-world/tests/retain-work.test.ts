import { describe, expect, it } from 'vitest';
import { EventEmitter } from 'node:events';
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { WorksBook } from '../core/works.ts';
import { installWorldIdentity } from '../core/world-scope.ts';
import { protectedCollectWork, isBlueprintYardApronGround } from '../core/skills-gather.ts';
import type { SkillContext } from '../core/skill-context.ts';
import { ToolHelpWindow } from '../src/client/tool-help.ts';

describe('retaining work while resupplying', () => {
  it('preserves verified builds across collection passes without leaking into other worlds', () => {
    const client=new EventEmitter();
    const bot=Object.assign(new EventEmitter(),{_client:client,game:{dimension:'overworld'}}) as unknown as Bot;
    const stop=installWorldIdentity(bot);
    const works = new WorksBook(null),ctx={works} as SkillContext, p=new Vec3(11,68,11);
    client.emit('login',{worldName:'minecraft:overworld'});
    const check=()=>protectedCollectWork(bot,p,'cobblestone',ctx);
    expect(check()).toBeNull();
    works.note('overworld',11,68,11,{kind:'built', site:null,block:'cobblestone',world:'minecraft:overworld'});
    expect(check()).toContain('自建');
    expect(protectedCollectWork(bot,p,'stone',ctx)).toBeNull();
    client.emit('respawn',{worldName:'minecraft:other'});
    expect(check()).toBeNull();
    stop();
  });
  it('distinguishes a revised worksite from a new survey',()=>{
    const bot={blockAt:()=>({name:'cobblestone'})} as unknown as Bot;
    const site={anchor:[0,64,0],startedAt:null,protectExisting:false,blueprint:{size_xyz:[5,5,5]}};
    const ctx={blueprints:()=>({keys:()=>['sample'],get:()=>site})} as unknown as SkillContext;
    const p=new Vec3(1,64,1);
    expect(isBlueprintYardApronGround(bot,p,ctx)).toBe(false);
    site.protectExisting=true;
    expect(isBlueprintYardApronGround(bot,p,ctx)).toBe(true);
  });
  it('compacts only identical help within one scope, without extending the expiry',()=>{
    const w=new ToolHelpWindow(),a={name:'mc_blueprint'},r={text:'summary'};
    expect(w.present('a',a,r,0)).toBe(r);
    expect(w.present('a',a,r,29000).text).toContain('unchanged');
    expect(w.present('a',{...a,full:true},r,29000)).toBe(r);
    expect(w.present('a',{...a,path:'/properties'},r,29000)).toBe(r);
    expect(w.present('a',a,r,30000)).toBe(r);
    expect(w.present('a',a,{text:'changed'},30001).text).toBe('changed');
    expect(w.present('b',a,{text:'changed'},30002).text).toBe('changed');
  });
});
