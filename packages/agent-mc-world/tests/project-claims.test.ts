import { describe, expect, it } from 'vitest';
import { projectSupplyClaim } from '../core/project-claims.ts';

const project = { key:'harbor-arch', name:'港口石拱门', title:'石拱门剩余 4 格补填（需核对入口）' };

describe('scoped construction speech', () => {
  it.each([
    ['朋友你回来啦！我在 forest-hut-v2 小屋这边，石拱门缺料卡住了，盘点完再想办法补上', 'short'],
    ['港口石拱门的材料还不够，我去取。','short'],
    ['harbor-arch：还缺材料。','short'],
    ['我这边石拱门现在材料都备齐了。','ready'],
    ['石拱门工地，用料已经足够。','ready'],
    ['harbor-arch 材料齐了，但路不通。','ready'],
    ['石拱门料够了。','ready'],
    ['港口石拱门的物资都准备好了。','ready'],
  ])('recognises %s', (text, expected) => {
    expect(projectSupplyClaim(text,project)).toBe(expected);
  });
  it.each([
    '石拱门缺料吗？','石拱门的材料够了吗','石拱门缺料的话我来帮你。','如果石拱门缺料，先取一些。',
    '石拱门好像缺料了','石拱门不是缺料，是被挡住了','石拱门缺料，我刚才说错了。','石拱门缺料？没有。',
    '他家的石拱门缺料了','你那边石拱门材料齐了','石拱门这边他缺材料','她说“石拱门缺料了”。',
    '他表示，石拱门缺料。','石拱门材料够了吧','石拱门缺料的是谁','石拱门缺料了，不对，卡的是门框。',
    '石拱门还差四格','石拱门还缺一格','石拱门的施工位不够','港口的材料已经足够','材料都齐了。',
    '北侧石拱门缺料','harbor-arch-v2缺料','小屋缺料了，石拱门还在建','石拱门，凉亭材料齐了',
  ])('does not infer an assertion from %s', text => {
    expect(projectSupplyClaim(text,project)).toBeUndefined();
  });
  it('does not infer a short label from an unrelated goal heading',()=>{
    expect(projectSupplyClaim('小屋缺料。',{...project,title:'小屋剩余三格'})).toBeUndefined();
  });
});
