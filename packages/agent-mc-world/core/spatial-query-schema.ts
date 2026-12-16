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
  { if: { required: ['radius'] }, then: { required: ['mode'], properties: { mode: { const: 'scene_graph' } } } },
  { if: { required: ['mode'], properties: { mode: { enum: ['camp','scene_graph'] } } }, then: { properties: { bounds: false, rays: false, sites: false, cursor: false, format: false } } },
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

// The immediate tool also exposes camp and scene graph. Queued skill inputs
// keep their narrower contract; both still share the ray and bounds checks.
export const IMMEDIATE_SPATIAL_SCHEMA = { ...SPATIAL_QUERY_SCHEMA, properties: {
  ...SPATIAL_QUERY_SCHEMA.properties,
  mode: { type: 'string', enum: ['summary', 'voxels', 'rays', 'sites', 'camp', 'scene_graph'],
    description: 'summary gives a compact nearby digest + change delta; camp surveys immediate camp footing/hazards; scene_graph builds a 3D topology of structures, deduplicated storage, lighting, facilities and open buildable pads.' },
  radius: { type: 'integer', minimum: 8, maximum: 28,
    description: 'scene_graph only: horizontal scan radius in blocks (default 16).' },
} };

export function spatialLegalExampleForMode(mode: unknown): Record<string, unknown> {
  if (mode === 'scene_graph' || mode === 'camp') return { mode };
  if (mode === 'full') return { mode: 'summary', detail:'full' };
  if (mode === 'rays') return { mode: 'rays', rays: [[0, 0, 16]] };
  if (mode === 'sites') return { mode: 'sites', sites: [[0, 64, 0]] };
  if (mode === 'summary') return { mode: 'summary' };
  return SPATIAL_QUERY_EXAMPLE;
}

// An out-of-bounds vertical angle with *all* yaws zero can be an
// attempted pan. Offer one legal example conditionally. Never mutate,
// submit, infer a heading for valid rays or revive malformed input.
function panExample(rows: unknown): [number,number,number] | undefined {
  if (!Array.isArray(rows) || rows.length>SPATIAL_QUERY_LIMITS.rays) return;
  let sample:[number,number,number] | undefined;
  for (const row of rows) {
    if (!Array.isArray(row) || row.length!==3) return;
    const [pitch,yaw,range]=row;
    if (!Number.isFinite(pitch) || Math.abs(pitch)>180 || yaw!==0 ||
        !Number.isFinite(range) || range<=0 || range>SPATIAL_QUERY_LIMITS.range) return;
    if (!sample && Math.abs(pitch)>90) sample=[0,pitch,range];
  }
  return sample;
}

// Match the component ranges used by MCP. Keep the public field pointer
// and the rejected input intact. A negative range is not a facing angle.
function tupleRepair(field: string, args: Record<string, unknown>): string | undefined {
  const rows = args[field];
  if ((field !== 'rays' && field !== 'sites') || !Array.isArray(rows) || rows.length > SPATIAL_QUERY_LIMITS[field]) return;
  const ray = field === 'rays';
  const errors: string[] = [];
  for (let i=0; i<rows.length && errors.length<3; i++) {
    const row = rows[i];
    const path = '/' + field + '/' + i;
    if (!Array.isArray(row) || row.length !== 3) {
      errors.push(path + (ray ? ' 只收 [pitch,yaw,距离]' : ' 只收绝对格 [x,y,z]，不带半径'));
      continue;
    }
    if (!ray) continue;
    const axes = SPATIAL_RAY_MCP_RULE.properties.rays.items.items;
    for (const [j, spec] of axes.entries()) {
      const value: unknown = row[j];
      const axis = ['pitch','yaw','距离'][j];
      const key = path + '/' + j + ' ' + axis;
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        errors.push(key + ' 需要数值');
      } else if (spec.minimum != null && Math.abs(value) > spec.maximum) {
        const equivalent = j === 1 && Math.abs(value) <= 360 && Number.isSafeInteger(value)
          ? '，与 ' + (value - Math.sign(value)*360) + '° 同向' : '';
        errors.push(key + '=' + value + '° 超出 ±' + spec.maximum + '°' + equivalent);
      } else if (spec.exclusiveMinimum != null && (value <= spec.exclusiveMinimum || value > spec.maximum)) {
        errors.push(key + '=' + value + '，应 >0 且 ≤' + spec.maximum + '，朝后用 yaw=180');
      }
      if (errors.length>=3) break;
    }
  }
  if (errors.length) return errors.join('；') + '。未代改参数。';
}

export function spatialArgumentDiagnostic(args: Record<string,unknown>, problem: string) {
  const schema = IMMEDIATE_SPATIAL_SCHEMA.properties;
  const byMode:Record<string,string[]> = {
    summary:[], camp:[], scene_graph:['radius'], voxels:['cursor','format','bounds'], sites:['sites'], rays:['rays'],
  };
  const mode=typeof args.mode === 'string' ? args.mode : '';
  const valid=Object.hasOwn(byMode,mode);
  const allowed=['mode','detail', ...(valid?byMode[mode]!:[])];
  // Never infer the offending field from a list of allowed alternatives in
  // the message ("mode … rays" used to send a bogus /rays repair).
  const field = !valid ? 'mode'
    : Object.keys(args).find(k=>!allowed.includes(k))
      ?? (args.detail!==undefined && args.detail!=='full' && args.detail!=='summary' ? 'detail' : undefined)
      ?? (args.cursor!==undefined && args.bounds!==undefined ? 'bounds' : undefined)
      ?? allowed.find(k=>problem.startsWith(k)||problem.startsWith('observe.'+k))
      ?? (mode==='scene_graph'?'radius':'mode');
  const expected = Object.hasOwn(schema,field) && allowed.includes(field)
    ? schema[field as keyof typeof schema]
    : { allowed_fields:allowed, additionalProperties:false };
  const offset = SPATIAL_QUERY_LIMITS.offset;
  const outside = field === 'bounds' && args.cursor === undefined && Array.isArray(args.bounds)
      && args.bounds.length === 6 && args.bounds.every(Number.isSafeInteger)
    ? args.bounds.flatMap((n, i) => Math.abs(n) > offset ? [['xmin','ymin','zmin','xmax','ymax','zmax'][i] + '=' + n] : [])
    : [];
  const tuple = valid && allowed.includes(field) ? tupleRepair(field,args) : undefined;
  const pan=mode==='rays' && field==='rays' && tuple ? panExample(args.rays) : undefined;
  const hint = !valid ? 'mode 取 summary/voxels/rays/sites/camp/scene_graph，full 是 detail 的值。'
    : field === 'radius' && mode !== 'scene_graph' ? 'radius 仅限 mode:"scene_graph"，8..28 整数。保留当前模式就删除 radius。'
      + (Number.isSafeInteger(args.radius) && Number(args.radius) >= schema.radius.minimum && Number(args.radius) <= schema.radius.maximum
        ? '若要周边结构，单独查 {"mode":"scene_graph","radius":' + args.radius + '}。' : '')
    : pan ? tuple+' 若想环视，左右转只改第2项 yaw，第1项 pitch 保持 0。例 '+JSON.stringify(pan)+'，整组逐条核对。'
    : tuple ? tuple
    : field === 'sites' && mode === 'sites' && Array.isArray(args.sites) && args.sites.length > SPATIAL_QUERY_LIMITS.sites
      ? problem + '。本次给了 ' + args.sites.length + ' 格。仅选关键格，范围观察用 voxels 相对偏移。'
    : outside.length ? outside.join(',') + ' 超界。bounds 是脚下相对偏移，每项 -' + offset + '..' + offset
      + '，含高度。脚层为 0，向上一格为 1，例 [-2,-1,-2,2,2,2]。远处地形可用 rays，已知绝对落脚格用 sites。本次未读取。'
    : field === 'bounds' && args.cursor!==undefined ? '续页仅提交 mode:"voxels" 和原 cursor，不带 bounds。' : problem;
  return { status: 'invalid_arguments', reason: 'invalid_spatial_query', completed: 0, remaining: null,
    retryable: false, retry_after: null, next_safe_read: null,
    errors: [{ path: `/${field}`, problem:hint, expected, actual: field==='cursor' && typeof args.cursor==='string' ? '(cursor)' : args[field] ?? null }],
    minimal_legal_example: pan ? {mode:'rays',rays:[pan]} : spatialLegalExampleForMode(args.mode), executed: false };
}
