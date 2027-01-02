import type { ErrorObject } from 'ajv';
import { EQUIPMENT_SLOTS } from './observed-effect.ts';

// Only fold this unambiguous pair. Run normal slot and schema checks
// afterwards. Never rewrite a destructive operation or ignore extra keys.
export function scalarPausePair(name:string, value:unknown) {
  if ((name !== 'mc_goal' && name !== 'mymc_goal') || !value || typeof value !== 'object' || Array.isArray(value)) return;
  const v=value as Record<string,unknown>;
  if (Object.hasOwn(v,'pause') && Object.hasOwn(v,'reason') && Object.keys(v).length===2 &&
      typeof v.pause==='number' && Number.isInteger(v.pause) && typeof v.reason==='string') {
    return {pause:{slot:v.pause,reason:v.reason}};
  }
}
/** API errors only. World refusals belong in execution/business receipts. */
export function argumentDiagnostics(errors: readonly ErrorObject[] | null | undefined, problem: string, prefix = '') {
  const leaves = (errors ?? []).filter(e => !['anyOf','oneOf','if'].includes(e.keyword));
  return (leaves.length ? leaves : errors ?? []).slice(0,4).map(e => ({
    path: prefix + e.instancePath + (e.keyword === 'required' ? `/${e.params.missingProperty}`
      : e.keyword === 'additionalProperties' ? `/${e.params.additionalProperty}` : ''),
    expected: { rule: e.keyword, ...e.params }, problem: e.message ?? problem,
  }));
}
// Correct an unambiguous *shape*. In particular, never turn the attempted
// slot or a caller-controlled field into an executable state mutation.
function scalarGoalHint(attempt: unknown) {
  if (!attempt || typeof attempt !== 'object' || Array.isArray(attempt)) return;
  const row = attempt as Record<string, unknown>;
  const keys = Object.keys(row);
  const discriminator = keys.filter(k => k === 'action' || k === 'operation');
  const op = keys.length === 1 ? keys[0]
    : keys.length === 2 && Object.hasOwn(row, 'slot') && discriminator.length === 1
      ? row[discriminator[0]!] : undefined;
  if (op !== 'resume' && op !== 'done') return;
  return `顶层只写 ${op}，值为整数原槽位号。不要传 action、operation 或另列 slot。`
    + (op === 'resume' ? '核实原暂停条件已解除后才恢复。' : '先用实际验收结果确认达标。')
    + '不确定槽位时用 {} 只读核对。本次未写入。';
}

// Only a single unambiguous read may receive a read example. Never echo
// arbitrary caller values or convert a write into a different operation.
function inspectionHint(name: string, schema: Record<string, unknown>, attempt: unknown) {
  if (name !== 'mc_blueprint' && name !== 'mymc_blueprint') return;
  if (!attempt || typeof attempt !== 'object' || Array.isArray(attempt)) return;
  const row = attempt as Record<string,unknown>;
  if (Object.keys(row).some(k => !['inspect','key','cells','action'].includes(k))) return;
  if (Object.hasOwn(row, 'action') ? row.action !== 'inspect' : !Object.hasOwn(row, 'inspect')) return;
  const nested = row.inspect;
  if (nested && typeof nested === 'object'
      && Object.keys(nested).some(k => k !== 'key' && k !== 'cells')) return;
  const fields = schema.properties as {inspect?:{properties?:{key?:{type?:unknown},cells?:{maxItems?:unknown}}}} | undefined;
  const selector = fields?.inspect?.properties;
  if (selector?.key?.type !== 'string') return;
  const limit = selector.cells?.maxItems;
  const cells = typeof limit === 'number' && Number.isSafeInteger(limit) && limit > 0
    ? `inspect.cells 只填局部 [x,y,z]，每次最多 ${limit} 格，超出分批查看。` : '';
  return `只读查看用 inspect.key，换成原蓝图键。顶层只传 inspect，不另传 key 或 action。${cells}`;
}

// A union can fail at the parent first. Narrow only a specific schema
// error on the same step. Never echo proposed text, item or coordinates.
function goalCheckHint(errors: readonly ErrorObject[] | null | undefined, attempt: unknown,
  op:string, index:string): string | undefined {
  type Row = Record<string, unknown>;
  const plan=((attempt as Row | undefined)?.[op] as Row | undefined)?.plan;
  if (!Array.isArray(plan)) return;
  const verify=plan[Number(index)]?.verify;
  const path='/' + op + '/plan/' + index + '/verify';
  const checks=Array.isArray(verify) ? verify : [verify];
  if (checks.some((v,i)=>Array.isArray(v?.at) && Array.isArray(v.to)
      && typeof v.is === 'string' && typeof v.dimension === 'string' && !Object.hasOwn(v,'source')
      && errors?.some(e=>e.keyword==='required' && e.params.missingProperty==='source'
        && e.instancePath === path + (Array.isArray(verify) ? '/' + i : '')))) {
    return op + '.plan 第 ' + (Number(index)+1) + ' 步的路面核验缺 source:"path"。保留原两端、世界、铺材、最少格数和 walk。'
      + (op === 'revise' ? '保留原槽位和版本。仅库存变化无需改写计划。' : '');
  }
  if (!checks.some((v,i)=>v?.source==='equipment' && errors?.some(e=>
    (e.keyword==='enum' || e.keyword==='type') &&
    e.instancePath === path + (Array.isArray(verify) ? '/' + i : '') + '/slot'))) return;
  return `${op}.plan 第 ${Number(index)+1} 步 equipment.slot 只收 ${EQUIPMENT_SLOTS.join('/')}。背包数量不能证明主手持用，需判断持用时改用该步 judgment 核对实际持物回执。`
    + (op === 'revise' ? '保留原槽位和版本。' : '');
}

export function invalidToolArguments(name: string, errors: readonly ErrorObject[] | null | undefined,
  schema: Record<string,unknown>, problem = 'Invalid arguments', attempted?:unknown) {
  const details = argumentDiagnostics(errors, problem);
  const examples = Array.isArray(schema.examples) ? schema.examples : [];
  // A nested validation failure identifies an operation. Keep the correction
  // on that operation, never reflect a caller's data into executable examples.
  const board = name === 'mc_goal' || name === 'mymc_goal';
  // additionalProperties can fail first, before any nested field. Take only
  // one known operation key from the request. Never echo its proposed values.
  const keys = board && attempted && typeof attempted === 'object' ? Object.keys(attempted).filter(k =>
    ['revise','block','milestone','reopen','pause','resume','done','drop','anchorSign','add'].includes(k)
    && (k==='pause'||typeof (attempted as Record<string,unknown>)[k] === 'object' && (attempted as Record<string,unknown>)[k] !== null)) : [];
  const op = keys.length===1 ? keys[0] : details.map(e => /^\/([a-zA-Z_][\w-]*)\//u.exec(e.path)?.[1]).find(Boolean);
  const example = op && examples.find(v => v && typeof v === 'object' && Object.hasOwn(v, op));
  // A missing example must not turn an edit or a hold into a new project.
  // No guessed coordinates or slot numbers for destructive operations.
  const fallback = !board ? examples[0] ?? null
    : op === 'block' ? {block:{slot:1, reason:'Access denied at the work site'}}
    : op === 'reopen' ? {reopen:{slot:1,step:1,reason:'Conflicting evidence'}}
    : op === 'pause' ? {pause:{slot:1,reason:'Waiting for supplies'}}
    : {};
  // Nested source/field errors need a step-local correction. The path must
  // come from the schema walker, not an untrusted extra property name.
  const first = errors?.find(e => !['anyOf','oneOf','if'].includes(e.keyword));
  const probe = board && (op === 'revise' || op === 'add')
    ? /^\/(revise|add)\/plan\/(\d{1,2})\/verify(?:\/|$)/u.exec(first?.instancePath ?? '')
    : null;
  const slotHint = board ? scalarGoalHint(attempted) : undefined;
  const inspect = inspectionHint(name, schema, attempted);
  const correction = inspect ? inspect : !board ? problem
    : slotHint ? slotHint
    : probe && probe[1] === op
      ? goalCheckHint(errors, attempted, op, probe[2]) ?? `${op}.plan 第 ${Number(probe[2]) + 1} 步 verify.source 仅 block/path/inventory/equipment/blueprint/position/entity/item/status。`
        + 'status 只查自身 field:health/food/oxygen/burning 与 equals。外部任务或命令回执用同一步 judgment 写验收标准，二选一。'
        + (op === 'revise' ? '保留原槽位和版本。' : '')
    : op === 'revise' ? '修订原目标时把 slot、expectedRevision、text、plan 和可选的 reason 放在 revise 内。用原槽位和实读版本，勿照抄示例编号或改用 add。'
    : op === 'pause' ? '暂停用 pause:{slot,reason}，保留原槽号，不能混传其他操作。查参数用 mc_tool_help({name:"mc_goal",path:"/properties/pause"})。'
    : op && ['block','reopen','milestone'].includes(op)
      ? `把原目标的 slot 放在 ${op} 对象内，按报错字段改原请求。示例编号仅示意，不要另建目标。`
      : '核对操作和字段。{} 只读当前目标，保留原槽位，不要用新目标替代。';
  return { status: 'invalid_arguments', reason: 'schema_validation', message: `Invalid arguments: ${correction}`, completed: 0, remaining: null,
    retryable: false, retry_after: null, next_safe_read: null, executed: false,
    errors: details, tool: name,
    minimal_legal_example: inspect ? {inspect:{key:'<原蓝图键>'}} : slotHint ? {} : example ?? fallback };
}
