import { blockPrintBlueprints, type CatalogBlueprintAsset } from './data/blueprint-catalog-blockprint.ts';
import { AXIS_ORDER, type SizeXYZ } from './blueprint.ts';

export interface BlueprintCatalogSummary {
  id: string;
  name: string;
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
const MAX_QUERY_CHARS = 160;

function summarize(asset: CatalogBlueprintAsset): BlueprintCatalogSummary {
  const sizeXYZ: SizeXYZ = [asset.layers[0][0].length, asset.layers.length, asset.layers[0].length];
  const materialBlocks = asset.palette.slice(1).map((block, index) => ({ block, count: asset.counts[index] }));
  return {
    id: asset.id,
    name: asset.name,
    description: asset.description,
    sizeXYZ,
    blockCount: asset.counts.reduce((total, count) => total + count, 0),
    materialBlocks,
    caveat: asset.caveat,
    provenance: {
      author: 'BlockPrint',
      license: 'CC0-1.0',
      sourceUrl: `${SOURCE}/${asset.id}.schem`,
      licenseUrl: `${SOURCE}/builds.json`,
      sourceSha256: asset.sourceSha256,
      sourceFormat: 'Sponge Schematic v2',
      sourceDataVersion: 3465,
    },
  };
}

/** Offline discovery. Only metadata is returned, so unselected geometry stays out of context. */
export function listBlueprintCatalog(options: { query?: string; limit?: number } = {}): BlueprintCatalogSummary[] {
  const terms = (options.query ?? '').slice(0, MAX_QUERY_CHARS).toLowerCase().trim().split(/\s+/u).filter(Boolean);
  const requestedLimit = options.limit ?? blockPrintBlueprints.length;
  const limit = Number.isFinite(requestedLimit) ? Math.max(0, Math.trunc(requestedLimit)) : blockPrintBlueprints.length;
  return blockPrintBlueprints.filter(asset => {
    const searchable = [asset.id, asset.name, asset.description, ...asset.keywords].join(' ').toLowerCase();
    return terms.every(term => searchable.includes(term));
  }).slice(0, limit).map(summarize);
}

/** Return an editable submission for one exact template id. Selection alone does not save a design. */
export function selectBlueprintCatalog(id: string): BlueprintCatalogSelection | null {
  const asset = blockPrintBlueprints.find(entry => entry.id === id);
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
      layers: asset.layers.map(layer => layer.map(row => Array.from(row, cell => Number(cell)))),
    },
  };
}
