import { describe, expect, it } from 'vitest';
import { EventEmitter } from 'node:events';
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { acceptBlueprint } from '../core/blueprint-plan.ts';
import { BlueprintBook } from '../core/blueprint-book.ts';
import { skillBuild } from '../core/skills-build.ts';
import type { SkillContext } from '../core/skill-context.ts';

describe('blueprint progress accuracy & wall_torch conflict clearing', () => {
  function siteFixtures() {
    const accepted=acceptBlueprint({site_mode:'new',size_xyz:[2,2,2],axis_order:'YZX',
      palette:['minecraft:cobblestone'],layers:[ [[0,0],[0,0]], [[0,0],[0,0]] ]});
    expect(accepted.ok).toBe(true);
    const book=new BlueprintBook(null);
    book.useRealm('one');
    const place=(key:string,x:number,at:number)=>{
      const d=book.save({key,name:key+' display'},{blueprint:accepted.blueprint!,plan:accepted.plan!,metrics:accepted.metrics!});
      book.bind(key,[x,64,0],at);
      return d;
    };
    return {book,place};
  }

  it('prefers an active work site over nearer historical records without implying ownership of the area', () => {
    const {book,place}=siteFixtures();
    for(let i=0;i<5;i++) {
      const d=place('old-'+i,i,10+i);
      book.progress(d.key,d.plan.steps.length);
    }
    const pos={x:0,y:64,z:0};
    const old=book.nearbyRecord(pos,null,new Set());
    expect(old).toContain('5处');
    expect(old).not.toMatch(/old-|已完工|自家|允许拆除/);
    place('active',21,55);
    book.progress('active',0,{matchedCells:7,totalCells:8,doneSteps:1});
    const brief=book.nearbyRecord(pos,null,new Set());
    expect(brief).toContain('active[21,64,0] 上次匹配7/8格');
    expect(brief!.length).toBeLessThan(80);
    expect(book.nearbyRecord({...pos,x:0.2},null,new Set())).toEqual(brief);
    place('next',9,60);
    book.progress('next',1,{matchedCells:4,totalCells:8,doneSteps:1});
    expect(book.nearbyRecord(pos,null,new Set(['active']))).toContain('active[');
    expect(book.nearbyRecord(pos,'next',new Set(['active']))).toContain('next[');
    expect(book.nearbyRecord({...pos,x:180},'active',new Set())).toBeNull();
    book.useRealm('other');
    expect(book.nearbyRecord(pos,'active',new Set())).toBeNull();
  });

  it('does not mistake a cursor or a rounded percentage for verified cells', () => {
    const {book,place}=siteFixtures();
    const design=place('tower',5,100);
    const total=design.plan.steps.length;
    book.progress('tower',total);
    expect(book.noteOf('tower')).toContain('待核');
    expect(book.statusNote('one')).not.toContain('已完工');
    book.progress('tower',total,{doneSteps:total,matchedCells:5,totalCells:8});
    expect(book.effectiveProgress(design,book.binding('tower'))).toMatchObject({pct:63,matchedCells:5});
    expect(book.noteOf('tower')).toContain('5/8格');
    expect(book.nearbyRecord({x:0,y:64,z:0},null,new Set())).toContain('上次匹配5/8格');
    book.progress('tower',total,{doneSteps:total,matchedCells:8,totalCells:8});
    expect(book.noteOf('tower')).toContain('上次匹配 8/8');
    expect(book.nearbyRecord({x:0,y:64,z:0},null,new Set())).not.toContain('已完工');
  });

  it('exposes real effectiveProgress in listBindings and caps incomplete progress at 99%', () => {
    // 9x4x9 open-courtyard cobblestone walls (>100 cells, valid air + cobblestone blueprint)
    const makeLayer = (y: number) =>
      Array.from({ length: 9 }, (_, z) =>
        Array.from({ length: 9 }, (_, x) => {
          if (y === 0) return 1;
          if (x === 0 || x === 8 || z === 0 || z === 8) {
            if (z === 0 && x === 4 && (y === 1 || y === 2)) return 0; // doorway
            return 1;
          }
          return 0;
        }),
      );
    const accepted = acceptBlueprint({
      size_xyz: [9, 4, 9],
      site_mode: 'new',
      axis_order: 'YZX',
      palette: ['minecraft:air', 'minecraft:cobblestone'],
      layers: [makeLayer(0), makeLayer(1), makeLayer(2), makeLayer(3)],
    });
    expect(accepted.ok, JSON.stringify(accepted.failures)).toBe(true);

    const book = new BlueprintBook(null);
    book.useRealm('test-realm', 'minecraft:overworld');
    const design = book.save(
      { key: 'castle-keep-v5', name: '石砌城堡主堡' },
      { blueprint: accepted.blueprint!, plan: accepted.plan!, metrics: accepted.metrics! },
    );
    book.bind('castle-keep-v5', [0, 64, 0], 1000);

    const totalSteps = design.plan.steps.length;
    const totalCells = design.plan.placeCells;
    expect(totalCells).toBeGreaterThan(150);

    // Cursor stuck at 0 while 199/200 cells are built (99.5% -> must NOT round to 100% and must NOT show 0%).
    book.progress('castle-keep-v5', 0, {
      doneSteps: Math.max(0, totalSteps - 1),
      matchedCells: totalCells - 1,
      totalCells,
    });

    const [entry] = book.listBindings();
    expect(entry.cursor).toBe(0);
    expect(entry.doneSteps).toBe(Math.max(0, totalSteps - 1));
    expect(entry.matchedCells).toBe(totalCells - 1);
    expect(entry.totalCells).toBe(totalCells);
    expect(entry.pct).toBe(99);

    // Only when all steps AND all cells match does pct reach 100%.
    book.progress('castle-keep-v5', totalSteps, {
      doneSteps: totalSteps,
      matchedCells: totalCells,
      totalCells,
    });
    const [doneEntry] = book.listBindings();
    expect(doneEntry.pct).toBe(100);
  });

  it('auto-clears non-solid wall_torch when cell is in confirmedClearCells', async () => {
    const blocks = new Map<string, ReturnType<Bot['blockAt']>>();
    const mk = (name: string, x: number, y: number, z: number) => ({
      name,
      type: name === 'cobblestone' ? 14 : name === 'wall_torch' ? 50 : 0,
      stateId: name === 'cobblestone' ? 14 : name === 'wall_torch' ? 50 : 0,
      position: new Vec3(x, y, z),
      boundingBox: name === 'cobblestone' ? 'block' : 'empty',
      diggable: name !== 'air',
      getProperties: () => ({}),
    }) as unknown as ReturnType<Bot['blockAt']>;

    // Floor support at (2, 63, 0) and wall_torch occupying target cell (2, 64, 0)
    blocks.set('2,63,0', mk('cobblestone', 2, 63, 0));
    blocks.set('2,64,0', mk('wall_torch', 2, 64, 0));

    const dug: string[] = [];
    const placed: string[] = [];
    const cobble = { name: 'cobblestone', count: 16, type: 14 };
    const events = new EventEmitter();
    const bot = Object.assign(events, {
      registry: {
        blocksByName: { cobblestone: { id: 14 }, wall_torch: { id: 50 } },
        itemsByName: { cobblestone: { id: 14 } },
      },
      game: { dimension: 'minecraft:overworld' },
      entity: { position: new Vec3(0.5, 64, 0.5), height: 1.8, eyeHeight: 1.62, width: 0.6, onGround: true, effects: {} },
      entities: {},
      inventory: { items: () => [cobble], slots: [] },
      heldItem: cobble,
      blockAt: (p: Vec3) => {
        const k = `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;
        return blocks.get(k) ?? mk('air', Math.floor(p.x), Math.floor(p.y), Math.floor(p.z));
      },
      canDigBlock: () => true,
      digTime: () => 20,
      canSeeBlock: () => true,
      world: { raycast: () => null },
      lookAt: async () => undefined,
      setControlState: () => undefined,
      clearControlStates: () => undefined,
      equip: async () => undefined,
      unequip: async () => undefined,
      dig: async (b: NonNullable<ReturnType<Bot['blockAt']>>) => {
        const k = `${b.position.x},${b.position.y},${b.position.z}`;
        dug.push(k);
        const air = mk('air', b.position.x, b.position.y, b.position.z);
        blocks.set(k, air);
        events.emit('blockUpdate', b, air);
      },
      placeBlock: async (ref: NonNullable<ReturnType<Bot['blockAt']>>, face: Vec3) => {
        const tx = ref.position.x + face.x;
        const ty = ref.position.y + face.y;
        const tz = ref.position.z + face.z;
        const k = `${tx},${ty},${tz}`;
        placed.push(k);
        const old = blocks.get(k) ?? mk('air', tx, ty, tz);
        const next = mk('cobblestone', tx, ty, tz);
        blocks.set(k, next);
        cobble.count--;
        events.emit('blockUpdate', old, next);
      },
      _client: { write: () => undefined },
    }) as unknown as Bot;

    const ctx = {
      aborted: () => false,
      signal: new AbortController().signal,
      log: { info() {}, warn() {}, error() {}, debug() {}, trace() {}, emit() {} },
    } as unknown as SkillContext;

    await skillBuild(
      bot,
      { skill: 'build', material: 'cobblestone', anchors: [[2, 64, 0]] },
      ctx,
      undefined,
      { inBlueprint: true, confirmedClearCells: new Set(['2,64,0']) },
    );

    expect(dug).toContain('2,64,0');
    expect(placed).toContain('2,64,0');
    expect(bot.blockAt(new Vec3(2, 64, 0))?.name).toBe('cobblestone');
  });
});
