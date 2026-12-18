import { blockPrintBlueprints, type CatalogBlueprintAsset } from './data/blueprint-catalog-blockprint.ts';
import type { BlueprintCategory, OriginalBlueprintAsset } from './data/blueprint-catalog-builder.ts';
import { castleBlueprints } from './data/blueprint-catalog-castle.ts';
import { hallBlueprints } from './data/blueprint-catalog-halls.ts';
import { landmarkBlueprints } from './data/blueprint-catalog-landmarks.ts';
import { scenicBlueprints } from './data/blueprint-catalog-scenic.ts';
import { villageBlueprints } from './data/blueprint-catalog-village.ts';
import { AXIS_ORDER, type SizeXYZ } from './blueprint.ts';

export type { BlueprintCategory };

type CatalogAsset = CatalogBlueprintAsset | OriginalBlueprintAsset;

const DEFAULT_CATEGORY_BY_ID: Readonly<Record<string, BlueprintCategory>> = {
  'cozy-cabin': '住宅大厅',
  'starter-house': '住宅大厅',
  'woodland-inn': '住宅大厅',
  'stone-bridge': '园林地标',
  'watchtower': '城堡防御',
  'harbor-boathouse': '园林地标',
  'terraced-conservatory': '园林地标',
  'striped-lighthouse': '园林地标',
};

export interface BlueprintCatalogSummary {
  id: string;
  name: string;
  category: BlueprintCategory;
  description: string;
  sizeXYZ: SizeXYZ;
  blockCount: number;
  /** Number of source block positions, before the live build's material resolution. */
  materialBlocks: { block: string; count: number }[];
  caveat: string;
  provenance: {
    author: string;
    license: 'CC0-1.0';
    sourceUrl: string;
    licenseUrl: string;
    sourceSha256: string;
    sourceFormat: 'Sponge Schematic v2';
    sourceDataVersion: number;
  } | {
    author: string;
    license: 'MIT';
    sourceUrl: string;
    licenseUrl: string;
    sourceFormat: 'Procedural blueprint';
  };
}

export interface BlueprintCatalogPlan {
  key: string;
  name: string;
  site_mode: 'new' | 'retrofit';
  size_xyz: SizeXYZ;
  axis_order: typeof AXIS_ORDER;
  palette: string[];
  layers: number[][][];
}

export interface BlueprintCatalogSelection {
  summary: BlueprintCatalogSummary;
  plan: BlueprintCatalogPlan;
}

const SOURCE = 'https://github.com/Bearcraft02/Minecraft-Building-App/blob/e2633335817eb137b6ec243b5cf37fa83d7e3a6b/library-src';
const CORE_SOURCE = 'https://github.com/jcs130/minecraft-ai-friend';
const MAX_QUERY_CHARS = 160;
const catalog: readonly CatalogAsset[] = [
  ...blockPrintBlueprints,
  ...hallBlueprints,
  ...landmarkBlueprints,
  ...castleBlueprints,
  ...villageBlueprints,
  ...scenicBlueprints,
];

function categoryOf(asset: CatalogAsset): BlueprintCategory {
  if ('category' in asset && asset.category) return asset.category;
  return DEFAULT_CATEGORY_BY_ID[asset.id] ?? '园林地标';
}

function summarize(asset: CatalogAsset): BlueprintCatalogSummary {
  const sizeXYZ: SizeXYZ = 'size' in asset ? [...asset.size] : [asset.layers[0][0].length, asset.layers.length, asset.layers[0].length];
  const materialBlocks = asset.palette.slice(1).map((block, index) => ({ block, count: asset.counts[index] }))
    .filter(entry => entry.count > 0);
  return {
    id: asset.id,
    name: asset.name,
    category: categoryOf(asset),
    description: asset.description,
    sizeXYZ,
    blockCount: asset.counts.reduce((total, count) => total + count, 0),
    materialBlocks,
    caveat: asset.caveat,
    provenance: 'sourceSha256' in asset ? {
      author: 'BlockPrint',
      license: 'CC0-1.0',
      sourceUrl: `${SOURCE}/${asset.id}.schem`,
      licenseUrl: `${SOURCE}/builds.json`,
      sourceSha256: asset.sourceSha256,
      sourceFormat: 'Sponge Schematic v2',
      sourceDataVersion: 3465,
    } : {
      author: 'Agent MC World contributors',
      license: 'MIT',
      sourceUrl: `${CORE_SOURCE}/tree/main/packages/agent-mc-world/core/data`,
      licenseUrl: `${CORE_SOURCE}/blob/main/packages/agent-mc-world/LICENSE`,
      sourceFormat: 'Procedural blueprint',
    },
  };
}

/** Offline discovery. Only metadata is returned, so unselected geometry stays out of context. */
export function listBlueprintCatalog(options: { query?: string; limit?: number } = {}): BlueprintCatalogSummary[] {
  const terms = (options.query ?? '').slice(0, MAX_QUERY_CHARS).toLowerCase().trim().split(/\s+/u).filter(Boolean);
  const requestedLimit = options.limit ?? catalog.length;
  const limit = Number.isFinite(requestedLimit) ? Math.max(0, Math.trunc(requestedLimit)) : catalog.length;
  return catalog.filter(asset => {
    const searchable = [asset.id, asset.name, categoryOf(asset), asset.description, ...asset.keywords].join(' ').toLowerCase();
    return terms.every(term => /^[a-z0-9]+$/.test(term)
      ? searchable.split(/[^a-z0-9]+/).includes(term) : searchable.includes(term));
  }).slice(0, limit).map(summarize);
}

/** Return an editable submission for one exact template id. Selection alone does not save a design. */
export function selectBlueprintCatalog(id: string): BlueprintCatalogSelection | null {
  const asset = catalog.find(entry => entry.id === id);
  if (!asset) return null;
  const summary = summarize(asset);
  return {
    summary,
    plan: {
      key: asset.id,
      name: asset.name,
      site_mode: 'new',
      size_xyz: [...summary.sizeXYZ],
      axis_order: AXIS_ORDER,
      palette: [...asset.palette],
      layers: asset.layers.map(layer => layer.map(row => [...row].map(Number))),
    },
  };
}
