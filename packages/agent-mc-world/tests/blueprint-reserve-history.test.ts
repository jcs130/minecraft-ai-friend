import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { BlueprintBook } from '../core/blueprint-book.ts';
import { acceptBlueprint, billForSteps, diffBlueprint, remainingPlacementBillSteps } from '../core/blueprint-plan.ts';

const key = 'arch';
const realm = JSON.stringify(['server', ['vanilla-world', 'map:a']]);
const dimension = 'minecraft:overworld';
const now = 1_800_000_000_000;
const expected = [{ item: 'cobblestone', need: 77 }, { item: 'dirt', need: 3 }];
function fixture(file: string | null = null) {
  let owner: string | undefined = 'account-a';
  function open() {
    const book = new BlueprintBook(file, undefined, undefined, () => owner);
    book.useRealm(realm);
    return book;
  }
  const book = open();
  const accepted = acceptBlueprint({ key, site_mode: 'new', size_xyz: [16, 1, 28], axis_order: 'YZX',
    palette: ['minecraft:cobblestone', 'minecraft:dirt'],
    layers: [Array.from({length: 28}, (_, z) => Array(16).fill(z < 24 ? 0 : 1))] });
  expect(accepted.ok).toBe(true);
  const design = book.save({ key, name: null },
    { blueprint: accepted.blueprint!, plan: accepted.plan!, metrics: accepted.metrics! });
  book.bind(key, [0, 64, 0], now - 1);
  return { book, design, open, setOwner: (name?: string) => { owner = name; } };
}

it('persists one compact full reading after a sparse build and keeps it out of progress', ({ onTestFinished }) => {
  const dir = mkdtempSync(join(tmpdir(), 'reserve-history-'));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'blueprints.json');
  const { book, design, open, setOwner } = fixture(file);
  const diff = diffBlueprint(design.blueprint, design.plan, [0, 64, 0], (x, _y, z) =>
    z < 24 ? (z * 16 + x < 77 ? 'air' : 'cobblestone') : (z === 24 && x < 3 ? 'air' : 'dirt'));
  const lines = billForSteps(remainingPlacementBillSteps(diff.remaining, diff.placements)).lines;
  book.rememberReserveBill(key, lines, now);
  expect(book.binding(key)).toMatchObject({ at: now - 1, cursor: 0, survey: null });
  book.bind(key, [0, 64, 0], now + 1);
  book.progress(key, 0, { matchedCells: diff.matched });
  const bytes = readFileSync(file, 'utf8');
  const history = JSON.parse(bytes).sites[realm][dimension][key].reserveHistory;
  expect(history.rows).toEqual([['cobblestone', 77], ['dirt', 3]]);
  expect(bytes).not.toContain('account-a');
  const restored = open();
  const rows = restored.reserveBill(key, now + 2)!;
  expect(rows).toEqual(expected);
  rows[0].need = 1;
  setOwner('account-b');
  expect(restored.reserveBill(key, now + 3)).toBeUndefined();
  setOwner(undefined);
  expect(restored.reserveBill(key, now + 3)).toBeUndefined();
  setOwner('account-a');
  expect(restored.reserveBill(key, now + 3)).toEqual(expected);
  expect(restored.reserveBill(key, now - 1)).toBeUndefined();
  expect(restored.reserveBill(key, now + 86_400_000)).toBeUndefined();
  const unscoped = new BlueprintBook(file);
  unscoped.useRealm(realm);
  expect(unscoped.reserveBill(key, now)).toBeUndefined();
});

it('isolates sites, map identities, dimensions and revisions even with identical plans', () => {
  const { book, design } = fixture();
  book.rememberReserveBill(key, expected, now);
  for (const [map, dim] of [[realm, 'minecraft:the_nether'], ['map:b', dimension]]) {
    book.useRealm(map, dim);
    book.save({ key, name: null }, design, design);
    book.bind(key, [0, 64, 0], now - 1);
    expect(book.reserveBill(key, now)).toBeUndefined();
  }
  book.useRealm(realm);
  expect(book.reserveBill(key, now)).toEqual(expected);
  book.bind(key, [1, 64, 0], now);
  expect(book.reserveBill(key, now)).toBeUndefined();
  book.rememberReserveBill(key, expected, now);
  book.save({ key, name: null }, design, undefined, null, now, { preserveAnchors: true });
  book.rememberReserveBill(key, expected, now);
  expect(book.reserveBill(key, now)).toBeUndefined();
  book.bind(key, [1, 64, 0], now + 1);
  expect(book.reserveBill(key, now + 1)).toBeUndefined();
});

it('ignores invalid and oversized readings, coalesces repeat writes and clears an empty bill', () => {
  const { book } = fixture();
  const writes = vi.spyOn(book as unknown as { persist(): void }, 'persist');
  book.rememberReserveBill(key, expected, now);
  book.rememberReserveBill(key, expected, now + 15_000);
  for (const row of [{item: 'stone', need: 1}, {item: 'dirt', need: 65}, {item: 'dirt', need: 1.1}]) {
    book.rememberReserveBill(key, [expected[0], row], now + 15_001);
  }
  book.rememberReserveBill(key, [expected[1], expected[1]], now + 15_001);
  book.rememberReserveBill(key, Array(129).fill(expected[1]), now + 15_001);
  expect(writes).toHaveBeenCalledTimes(1);
  expect(book.reserveBill(key, now + 15_001)).toEqual(expected);
  book.rememberReserveBill(key, [expected[1]], now + 16_000);
  expect(book.reserveBill(key, now + 16_000)).toEqual([expected[1]]);
  book.rememberReserveBill(key, [], now + 17_000);
  expect(book.reserveBill(key, now + 17_000)).toBeUndefined();
});

it('discards corrupt history or changed binding identities without losing the project', ({ onTestFinished }) => {
  const dir = mkdtempSync(join(tmpdir(), 'reserve-invalid-'));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'blueprints.json');
  const { book, open } = fixture(file);
  book.rememberReserveBill(key, expected, now);
  const bytes = readFileSync(file, 'utf8');
  for (const mutation of ['anchor', 'version', 'start', 'malformed', 'duplicate', 'excess', 'empty']) {
    const cache = JSON.parse(bytes);
    const site = cache.sites[realm][dimension][key];
    if (mutation === 'anchor') site.anchor[0]++;
    if (mutation === 'version') cache.projects[JSON.stringify([realm, dimension])][0].version_id = 'other';
    if (mutation === 'start') site.startedAt--;
    if (mutation === 'malformed') site.reserveHistory.rows = [null];
    if (mutation === 'duplicate') site.reserveHistory.rows = [['dirt', 1], ['dirt', 2]];
    if (mutation === 'excess') site.reserveHistory.rows = [['dirt', 65]];
    if (mutation === 'empty') site.reserveHistory.rows = [];
    writeFileSync(file, JSON.stringify(cache));
    const restored = open();
    expect(restored.get(key)?.restored).toBe(true);
    expect(restored.reserveBill(key, now), mutation).toBeUndefined();
  }
});
