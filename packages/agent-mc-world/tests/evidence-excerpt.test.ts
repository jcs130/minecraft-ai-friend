import {expect,it} from 'vitest';
import {capModelText,condenseText,evidenceExcerpt} from '../src/client/index.ts';
import {goalAttention, goalContinuityLine} from '../core/goal-attention.ts';
import type {MinecraftGoal} from '../core/goal-board.ts';

it.each(['(-312,70,-867)','[1024, -6258]','（-18， 66，-1190）','[-90.12,63.5,-333.88]',
  '280 64 -1442', '×240', '24/128', '#85639', 'job_75a61b2cf43a5e'])(
  'never offers a prefix of %s as a different fact, even with repeated clipping', atom=>{
    const prefix='在此处核对 ';
    const line=prefix+atom+' 还要清点其他物品';
    for(let n=1;n<=line.length;n++) {
      const out=evidenceExcerpt(line,n);
      expect(out.length).toBeLessThanOrEqual(n);
      for(const actual of [out,condenseText(line,n),capModelText(line,n),evidenceExcerpt(evidenceExcerpt(line,n+2),n)]) {
        const part=actual.split('…')[0];
        expect(part.length<=prefix.length || part.includes(atom)).toBe(true);
      }
    }
    expect(evidenceExcerpt(line,line.length)).toBe(line);
  });

it('preserves the text cap and UTC identifiers without exposing clipped surrogates',()=>{
  expect(evidenceExcerpt('🐱🐱🐱',4)).toBe('🐱…');
  expect(evidenceExcerpt('any',0)).toBe('');
  expect(capModelText('abcd',3)).toMatch(/^abc…\[truncated 1 chars/u);
  expect(capModelText('at (-312,70,-867)',14)).toMatch(/^at…\[truncated 15 chars/u);
});

it('omits the complete blocked coordinate and amounts when the 24/33 character summaries end inside them',()=>{
  const at=1234, blockerReason='受阻时：到原始委托点 (-312,70,-867) 交付', text='随身小麦×2、腐肉×4、绿宝石×4；登记时：收购委托：补腐肉到240后出发';
  const goal={at,slot:1,revision:10,status:'blocked',text,blockerReason,
    plan:{steps:[{do:'核对原地点',judgment:'核对实地',state:'pending'}]}} as MinecraftGoal;
  const output=goalContinuityLine(goalAttention([goal],at));
  expect(output).toContain('条件变化核实后 resume');
  expect(output).not.toContain('(-312');
  expect(output).not.toMatch(/补腐肉到\d+…/u);
  expect(goal.blockerReason).toBe(blockerReason);
  expect(goal.text).toBe(text);
});
