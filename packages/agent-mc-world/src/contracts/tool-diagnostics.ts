import type { ErrorObject } from 'ajv';
/** API errors only. World refusals belong in execution/business receipts. */
export function argumentDiagnostics(errors: readonly ErrorObject[] | null | undefined, problem: string, prefix = '') {
  const leaves = (errors ?? []).filter(e => !['anyOf','oneOf','if'].includes(e.keyword));
  return (leaves.length ? leaves : errors ?? []).slice(0,4).map(e => ({
    path: prefix + e.instancePath + (e.keyword === 'required' ? `/${e.params.missingProperty}`
      : e.keyword === 'additionalProperties' ? `/${e.params.additionalProperty}` : ''),
    expected: { rule: e.keyword, ...e.params }, problem: e.message ?? problem,
  }));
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
    && typeof (attempted as Record<string,unknown>)[k] === 'object' && (attempted as Record<string,unknown>)[k] !== null) : [];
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
  const correction = !board ? problem
    : probe && probe[1] === op
      ? `${op}.plan 第 ${Number(probe[2]) + 1} 步 verify.source 仅 block/inventory/equipment/blueprint/position/entity/item/status。`
        + 'status 只查自身 field:health/food/oxygen/burning 与 equals。外部任务或命令回执用同一步 judgment 写验收标准，二选一。'
        + (op === 'revise' ? '保留原槽位和版本。' : '')
    : op === 'revise' ? '修订原目标时把 slot、expectedRevision、text、plan 和可选的 reason 放在 revise 内。用原槽位和实读版本，勿照抄示例编号或改用 add。'
    : op && ['block','reopen','pause','milestone'].includes(op)
      ? `把原目标的 slot 放在 ${op} 对象内，按报错字段改原请求。示例编号仅示意，不要另建目标。`
      : '核对操作和字段。{} 只读当前目标，保留原槽位，不要用新目标替代。';
  return { status: 'invalid_arguments', reason: 'schema_validation', message: `Invalid arguments: ${correction}`, completed: 0, remaining: null,
    retryable: false, retry_after: null, next_safe_read: null, executed: false,
    errors: details, tool: name,
    minimal_legal_example: example ?? fallback };
}
