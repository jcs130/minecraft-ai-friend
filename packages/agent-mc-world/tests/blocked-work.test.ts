import { describe, expect, it } from 'vitest';
import { BlockedWorkFeedback } from '../src/client/index.ts';

function setup() {
  const book = new BlockedWorkFeedback();
  let id = 0;
  const step = {skill:'collect', outcome:'fail', decision:{reason:'target-not-visible'}};
  return { book, step, send: (n: number, steps: unknown[] = [step], scope: string | null = 'level1:goal1',
    token = String(++id), now = n, completed = false) => book.sample(scope, {
      kind:'task', id:token, terminal:true, phase:completed?'completed':'blocked', goalCompleted:false, evidence:{steps}
    }, n, now) };
}
describe('evidence of recurrent obstacles during autonomous play', () => {
  it('deduplicates receipts, survives unrelated reads and dry runs and stops escalating after three cues', () => {
    const {send,step}=setup();
    const cues=[];
    for (let i=1;i<=12;i++) {
      const cue = send(i, [step,step], undefined, 'a'+i);
      if(cue) cues.push([cue.attempts,cue.stage]);
      expect(send(i,[step],undefined,'a'+i)).toBeUndefined();
      expect(send(i,[{skill:'observe',outcome:'ok'},{skill:'collect',outcome:'ok'}],undefined,undefined,i,true)).toBeUndefined();
    }
    expect(cues).toEqual([[3,'inspect'],[6,'replan'],[9,'wait']]);
  });
  it('uses confirmed effects for the right activity, and accepts no message as progress or failure', () => {
    const {send}=setup();
    const effect = {outcome:'ok',observedEffect:{schema:'agent-mc-observed-effect/v1',changed:{inventory:true}}};
    send(1);send(2);
    send(3,[{skill:'collect',...effect}],undefined,undefined,3,true);
    expect(send(4)).toBeUndefined();
    expect(send(5,[{skill:'collect',outcome:'fail',detail:{text:'target-not-visible'}}])).toBeUndefined();
    send(6,[{skill:'eat',...effect}],undefined,undefined,6,true);
    expect(send(7)).toBeUndefined();
    expect(send(8)).toEqual({skill:'collect',reason:'target-not-visible',attempts:3,stage:'inspect'});
  });
  it('drops uncertain, stale and out-of-order events and starts over at a goal, level, lease or time boundary', () => {
    const {book,send,step}=setup();
    send(1);send(2);
    for(const n of [0,3,4]) expect(send(n,undefined,undefined,undefined,n===0?3:n===3?2:40000)).toBeUndefined();
    expect(send(5,[{...step,decision:{reason:'unknown'}}])).toBeUndefined();
    expect(send(6,undefined,'level2:goal1')).toBeUndefined();
    expect(send(7,undefined,'level2:goal2')).toBeUndefined();
    send(8,[],null);send(9);send(10);book.reset();
    expect(send(11)).toBeUndefined();
    send(12);
    expect(send(190000)).toBeUndefined();
    expect(send(190001)).toBeUndefined();
    expect(send(190002)?.attempts).toBe(3);
  });
});
