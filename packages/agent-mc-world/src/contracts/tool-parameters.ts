import { Ajv, type ValidateFunction } from 'ajv';
import type { ToolSchema } from './host.ts';
import { invalidToolArguments, scalarPausePair } from './tool-diagnostics.ts';

type Parameters = ToolSchema['parameters'];
// The projection is local to the mounted catalogue. Never use its wire shape
// to decide whether an action is valid or can run outside the body queue.
export const fullParameterSchemas = new WeakMap<object, Parameters>();
const outlines = new WeakSet<object>();
const ajv = new Ajv({ strict: false, validateFormats: false, ownProperties: true, addUsedSchema: false });
const validators = new WeakMap<object, ValidateFunction>();

export function exactParameters(schema: Parameters) {
  return fullParameterSchemas.get(schema) ?? schema;
}

export function parameterValidator(schema: Parameters) {
  const exact = exactParameters(schema);
  let validate = validators.get(exact);
  if (!validate) {
    // Do not retain disconnected Worlds through an Ajv instance's schema cache.
    validate = ajv.compile(exact);
    ajv.removeSchema(exact);
    validators.set(exact, validate);
  }
  return validate;
}

export function registerOutline(outline: Parameters, original: Parameters) {
  fullParameterSchemas.set(outline, original);
  outlines.add(outline);
}

export function outlineError(tool: Pick<ToolSchema, 'name' | 'parameters'>, args: unknown) {
  if (!outlines.has(tool.parameters)) return;
  args=scalarPausePair(tool.name,args)??args;
  const validate = parameterValidator(tool.parameters);
  if (validate(args)) return;
  const data = invalidToolArguments(tool.name, validate.errors, exactParameters(tool.parameters), undefined, args);
  return { failed: true as const, text: JSON.stringify(data), data };
}
