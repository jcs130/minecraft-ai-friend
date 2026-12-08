import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { CampStockBook, campScopeKey } from '../core/camp-stock.ts';
import { ChestBook, deduplicateDoubleChests } from '../core/chests.ts';
import { WorksBook } from '../core/works.ts';

const dirs: string[] = [];
const directory = () => {
  const dir = mkdtempSync(join(tmpdir(), 'mc-p0-storage-'));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

it('deduplicates paired 54-slot double chests in uniqueChestsIn, tally, and itemSources', () => {
  const dir = directory();
  const file = join(dir, 'chests.json');
  const book = new ChestBook(file).forRealm('["fish.xyz.ci",["vanilla-world","overworld"]]');
  const sharedItems = [{ name: 'oak_planks', count: 64 }, { name: 'iron_ingot', count: 16 }];
  book.remember('minecraft:overworld', { x: 10, y: 64, z: 20 }, sharedItems, 2, 54, 'chest');
  book.remember('minecraft:overworld', { x: 11, y: 64, z: 20 }, sharedItems, 2, 54, 'chest');

  expect(book.chestsIn('minecraft:overworld')).toHaveLength(2);
  expect(book.uniqueChestsIn('minecraft:overworld')).toHaveLength(1);
  expect(book.tally('minecraft:overworld')).toEqual({ oak_planks: 64, iron_ingot: 16 });
  expect(book.itemSources('minecraft:overworld', 'iron_ingot')).toHaveLength(1);

  const reloaded = new ChestBook(file).forRealm('["fish.xyz.ci",["vanilla-world","overworld"]]');
  expect(reloaded.tally('minecraft:overworld')).toEqual({ oak_planks: 64, iron_ingot: 16 });
  expect(deduplicateDoubleChests(reloaded.chestsIn('minecraft:overworld'))).toHaveLength(1);
});

it('supports CampStockBook siteId, archiveCamp, mergeCamps, removeCamp, and openedStorageSites', () => {
  const dir = directory();
  const stock = new CampStockBook(join(dir, 'camp.sqlite'));
  const scope = campScopeKey({
    realm: '["fish.xyz.ci",["vanilla-world","overworld"]]',
    dimension: 'minecraft:overworld',
    account: 'offline:Cormy',
    agent: 'Cormy',
  });
  try {
    stock.register(scope, '主营地', { x: 0, y: 64, z: 0 }, 24, 1000);
    stock.register(scope, '临时营地', { x: 20, y: 64, z: 20 }, 16, 1001);
    const active = stock.camps(scope);
    expect(active).toHaveLength(2);
    expect(active[0]!.siteId).toMatch(/^site_/);

    stock.observe(scope, { x: 2, y: 64, z: 2 }, 'chest', 'container-window', 2000, [{ name: 'cobblestone', count: 32 }]);
    expect(stock.openedStorageSites(scope)).toHaveLength(1);

    const merged = stock.mergeCamps(scope, '临时营地', '主营地', 3000);
    expect(merged.archivedFrom).toBe('临时营地');
    expect(merged.kept).toBe('主营地');
    expect(stock.camps(scope).map(c => c.name)).toEqual(['主营地']);
    expect(stock.camps(scope, true)).toHaveLength(2);

    const archived = stock.archiveCamp(scope, '主营地', 4000);
    expect(archived.archived).toBe(true);
    expect(stock.camps(scope)).toHaveLength(0);

    const removed = stock.removeCamp(scope, '临时营地');
    expect(removed.removed).toBe(true);
    expect(stock.camps(scope, true).map(c => c.name)).toEqual(['主营地']);
  } finally {
    stock.close();
  }
});

it('explicitly claims legacy null-world WorksBook records without relaxing isVerifiedOwn', () => {
  const dir = directory();
  const works = new WorksBook(join(dir, 'works.json'));
  works.note('minecraft:overworld', 1, 64, 1, { kind: 'build', block: 'oak_planks', site: 'cabin', world: null });
  works.note('minecraft:overworld', 2, 64, 1, { kind: 'farm', block: 'wheat', site: 'field', world: null });

  const worldKey = '["fish.xyz.ci",["vanilla-world","overworld"]]';
  expect(works.isVerifiedOwn('minecraft:overworld', 1, 64, 1, 'oak_planks', worldKey)).toBe(false);

  const claimed = works.claimLegacyWorld('minecraft:overworld', worldKey, new Set(['cabin']));
  expect(claimed).toBe(1);
  expect(works.isVerifiedOwn('minecraft:overworld', 1, 64, 1, 'oak_planks', worldKey)).toBe(true);
  expect(works.isVerifiedOwn('minecraft:overworld', 2, 64, 1, 'wheat', worldKey)).toBe(false);
});
