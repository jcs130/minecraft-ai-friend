import {VOXEL_BOUNDS_SCHEMA,VOXEL_CURSOR_SCHEMA,VOXEL_QUERY_DOC,SPATIAL_QUERY_LIMITS} from './voxel-query-contract.ts';
export const SPATIAL_QUERY_EXAMPLE = { mode: 'voxels', bounds: [0,0,0,0,0,0] };
export const SPATIAL_RAY_BOUNDS_DOC = `rays 1..${SPATIAL_QUERY_LIMITS.rays} [相对pitch -90..90°,yaw -180..180°,range>0,<=${SPATIAL_QUERY_LIMITS.range}格]`;
const rayTuple = { type: 'array', minItems: 3, maxItems: 3 };
// Ajv's Draft-07 validator can locate the rejected component of each ray.
// Providers receive the homogeneous array schema below.
export const SPATIAL_RAY_MCP_RULE = { properties: {
  rays: { items: { ...rayTuple, items: [
    { type: 'number', minimum: -90, maximum: 90 },
    { type: 'number', minimum: -180, maximum: 180 },
    { type: 'number', exclusiveMinimum: 0, maximum: SPATIAL_QUERY_LIMITS.range },
  ] } },
} };
/** Internal Ajv rules for pre-dispatch MCP validation (kept off advertised LLM wire schemas). */
export const SPATIAL_QUERY_MUTUAL_EXCLUSION_RULES = [
  { if: { required: ['mode'], properties: { mode: { const: 'summary' } } }, then: { properties: { bounds: false, rays: false, sites: false, cursor: false, format: false } } },
  { if: { required: ['mode'], properties: { mode: { const: 'sites' } } }, then: { required: ['sites'], properties: { bounds: false, rays: false, cursor: false, format: false } } },
  { if: { required: ['mode'], properties: { mode: { const: 'rays' } } }, then: { properties: { bounds: false, sites: false, cursor: false, format: false } } },
  { if: { required: ['mode'], properties: { mode: { const: 'voxels' } } }, then: { properties: { rays: false, sites: false } } },
  { if: { required: ['cursor'] }, then: { properties: { bounds: false } } },
] as const;
export const SPATIAL_QUERY_SCHEMA = { type: 'object', required: ['mode'], additionalProperties: false,
  examples: [SPATIAL_QUERY_EXAMPLE],
  properties: {
  mode: { type: 'string', enum: ['summary','voxels','sites','rays'] },
  detail: { type: 'string', enum: ['summary', 'full'], default: 'summary',
    description: 'summary returns a compact digest and change delta; full returns raw bounded page arrays even when unchanged.' },
  bounds: { ...VOXEL_BOUNDS_SCHEMA, description: VOXEL_QUERY_DOC },
  format: {type:'string',enum:['visible','dense'],default:'dense',description:'voxels only: dense (mc_observe default) or visible surfaces (queued observe default); continuation retains its format.'},
  cursor: { ...VOXEL_CURSOR_SCHEMA, description: 'Exact next_cursor from the prior page; mutually exclusive with bounds; absolute, dimension pinned. No automatic continuation.' },
  sites: { type: 'array', minItems: 1, maxItems: SPATIAL_QUERY_LIMITS.sites, uniqueItems: true,
    items: { type: 'array', minItems: 3, maxItems: 3, items: { type: 'integer', minimum: -30_000_000, maximum: 30_000_000 } },
    description: 'sites only: 1..4 absolute integer block cells [x,y,z], no default. For a slab or stair, landing.next gives the measured feet cell as an exact goto or walk-only probe. body.clear tests 0.6×1.8 clearance; it does not prove a route or placement permission.' },
  rays: { type: 'array', minItems: 1, maxItems: SPATIAL_QUERY_LIMITS.rays,
    items: { ...rayTuple,
      items: { type: 'number', minimum: -180, maximum: 180 } },
    description: `${SPATIAL_RAY_BOUNDS_DOC}. Angles are relative and range is in blocks. [0,0,24] looks ahead. Each result includes its worldBearing. Default 3×5 fan at 24 blocks. Collision rays stop at glass even though vision can pass through it.` },
} };

export function spatialLegalExampleForMode(mode: unknown): Record<string, unknown> {
  if (mode === 'rays') return { mode: 'rays', rays: [[0, 0, 16]] };
  if (mode === 'sites') return { mode: 'sites', sites: [[0, 64, 0]] };
  if (mode === 'summary') return { mode: 'summary' };
  return SPATIAL_QUERY_EXAMPLE;
}

export function spatialArgumentDiagnostic(args: Record<string,unknown>, problem: string) {
  const fields = ['cursor','bounds','format','rays','sites','mode'];
  const field = Object.keys(args).find(k => !(k in SPATIAL_QUERY_SCHEMA.properties))
    ?? fields.find(f => problem.includes(f)) ?? 'mode';
  return { status: 'invalid_arguments', reason: 'invalid_spatial_query', completed: 0, remaining: null,
    retryable: false, retry_after: null, next_safe_read: null,
    errors: [{ path: `/${field}`, expected: SPATIAL_QUERY_SCHEMA.properties[field as keyof typeof SPATIAL_QUERY_SCHEMA.properties]
      ?? { allowed_fields: Object.keys(SPATIAL_QUERY_SCHEMA.properties), additionalProperties: false },
      problem, actual: args[field] ?? null }],
    minimal_legal_example: spatialLegalExampleForMode(args.mode), executed: false };
}
