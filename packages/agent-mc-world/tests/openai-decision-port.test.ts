import { createServer } from 'node:http';
import { once } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import type { DecisionPort, DecisionRequest, DecisionResponse } from '../src/contracts/decision.ts';
import type { GameMemoryContext } from '../core/game-memory.ts';
import type { MethodLibrary } from '../core/method-library.ts';
import type { RsiDistiller } from '../core/rsi-loop.ts';
import { parseTypedChoice } from '../core/support/typed-decision.ts';
import { assessCombatChoice, createDecisionPort, createOpenAiDecisionPort, System1Router,
  type HttpDecisionObservation, type UnifiedDecisionSettings } from '../src/decisions/index.ts';

const input = { state: { health: 8 }, questions: {
  select: { type: 'choice', instructions: 'keep safe', criteria: { flee: 'retreat', keep: 'continue' } },
} } as const satisfies DecisionRequest;
const compact = { answers: { select: { choice: 'flee', confidence: 0.8 } } };
const params = { endpoint: 'http://127.0.0.1:4000/v1/chat/completions', model: 'fixture', protocol: 'openai-chat' } as const;
const chat = (value: unknown, finishReason = 'stop') => Response.json({ choices: [{ finish_reason: finishReason,
  message: { content: JSON.stringify(value) } }] });
const nativeChoice = (choice: string, alternatives: string[]): DecisionResponse => ({ answers: { select: {
  choice, confidence: 0.8, probabilities: Object.fromEntries([choice, ...alternatives]
    .map(key => [key, key === choice ? 0.8 : 0.2 / alternatives.length])),
} } });
const scope: GameMemoryContext = { scope: { realm: 'fixture', account: 'fixture', agent: 'fixture' }, dimension: 'overworld' };
const flee = { id: 'flee', label: 'Retreat', kind: 'tactic' } as const;
const wait = { id: 'keep', label: 'Continue', kind: 'tactic' } as const;

describe('OpenAI decisions', () => {
  it('uses standard Chat and native payloads while respecting the explicit protocol', async () => {
    let cfg: UnifiedDecisionSettings = { ...params, reasoningEffort: 'none', apiKeyEnv: 'FIXTURE_KEY' };
    const requests: { url: string; init: RequestInit | undefined }[] = [];
    const trace: HttpDecisionObservation[] = [];
    const fake: typeof fetch = async (url, init) => {
      requests.push({ url: new URL(url as URL).pathname, init });
      return cfg.protocol === 'native' ? Response.json(nativeChoice('flee', ['keep'])) : chat(compact);
    };
    const port = createDecisionPort(() => cfg, { fetch: fake, secret: () => 'fixture-key', observe: x => trace.push(x) });
    const standard = await port.request(input);
    expect(standard.answers.select).toMatchObject({ choice: 'flee', confidence: 0.8, probabilities: { flee: 0.8, keep: expect.closeTo(0.2) } });
    expect(requests[0]?.url).toBe('/v1/chat/completions');
    expect(requests[0]?.init).toMatchObject({ redirect: 'error', headers: { authorization: 'Bearer fixture-key' } });
    expect(JSON.parse(String(requests[0]?.init?.body))).toMatchObject({ model: 'fixture', max_completion_tokens: 220,
      reasoning_effort: 'none', response_format: { type: 'json_object' } });
    cfg = { ...cfg, protocol: 'native', endpoint: 'http://127.0.0.1:4000/decision' };
    await expect(port.request(input)).resolves.toMatchObject({ answers: { select: { choice: 'flee' } } });
    expect(requests[1]?.url).toBe('/decision');
    expect(JSON.parse(String(requests[1]?.init?.body))).toEqual({ ...input, model: 'fixture' });
    expect(JSON.stringify(trace)).not.toContain('fixture-key');
    cfg = { ...cfg, protocol: 'typo' as UnifiedDecisionSettings['protocol'] };
    await expect(port.request(input)).rejects.toThrow('Invalid decision protocol');
    expect(requests).toHaveLength(2);
  });

  it('parses completed Responses assistant output, keeps usage honest and sends explicit stateless JSON mode', async () => {
    const expected = JSON.stringify(compact);
    const fake: typeof fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      expect(body).toMatchObject({ store: false, max_output_tokens: 220, text: { format: { type: 'json_object' } }, reasoning: { effort: 'none' } });
      return Response.json({ status: 'completed', output: [{ type: 'reasoning', summary: [{ text: 'hidden fixture' }] }, {
        type: 'message', role: 'assistant', status: 'completed',
        content: [{ type: 'output_text', text: expected.slice(0, 20) }, { type: 'output_text', text: expected.slice(20) }],
      }], usage: { input_tokens: 112, input_tokens_details: { cached_tokens: 56 }, output_tokens: 22 } });
    };
    const port = createOpenAiDecisionPort(() => ({ ...params, protocol: 'openai-responses', endpoint: 'http://127.0.0.1:4000/v1/responses', reasoningEffort: 'none' }), { fetch: fake });
    await expect(port.request(input)).resolves.toMatchObject({ answers: { select: { choice: 'flee' } }, usage: {
      input_tokens: 112, output_tokens: 22, cached_input_tokens: 56,
    } });
  });

  it.each([
    { answers: { select: { choice: 'invented', confidence: 0.99 } } },
    { answers: { select: { choice: 'flee', confidence: 0.9, probabilities: { flee: 0.1, keep: 0.9 } } } },
    { answers: { select: { choice: 'flee', confidence: 0.9 }, unrequested: { choice: 'flee', confidence: 1 } } },
    { answers: { select: { choice: 'flee', confidence: 0.4 } } },
    { answers: { select: { type: 'choice', choice: 'flee', confidence: 0.9 } } },
  ])('rejects invalid answers instead of manufacturing confidence', async value => {
    const port = createOpenAiDecisionPort(() => params, { fetch: async () => chat(value) });
    await expect(port.request(input)).rejects.toThrow('Invalid decision choice');
  });

  it('does not invent a wide combat margin from a single score across many choices', async () => {
    const criteria = { flee: 'retreat', keep: 'continue', shield: 'block', scout: 'look' };
    const port = createOpenAiDecisionPort(() => params, { fetch: async () => chat({ answers: { select: {
      choice: 'flee', confidence: 0.61,
    } } }) });
    const response = await port.request({ ...input, questions: { select: { ...input.questions.select, criteria } } });
    const answer = parseTypedChoice(response.answers.select, Object.keys(criteria));
    expect(answer?.probabilitySource).toBe('compact-confidence');
    expect(assessCombatChoice(answer!, { minConfidence: 0.6, minMargin: 0.3 })).toMatchObject({ accepted: false,
      runnerUp: 0.39, reason: 'ambiguous-ranking' });
  });

  it('rejects partial responses and refusals even when a response copies a valid choice', async () => {
    const partial = createOpenAiDecisionPort(() => params, { fetch: async () => chat(compact, 'length') });
    const refusal = createOpenAiDecisionPort(() => ({ ...params, protocol: 'openai-responses' }), { fetch: async () => Response.json({
      status: 'completed', output_text: JSON.stringify(compact), output: [{ type: 'message', role: 'assistant',
        status: 'completed', content: [{ type: 'refusal', refusal: 'fixture refusal' }] }],
    }) });
    await expect(partial.request(input)).rejects.toThrow('Invalid decision choice');
    await expect(refusal.request(input)).rejects.toThrow('Invalid decision choice');
  });

  it('rejects invalid timeouts or embedded credentials before any fetch and redacts failure details', async () => {
    const fetchFixture = vi.fn<typeof fetch>();
    const credential = createOpenAiDecisionPort(() => ({ ...params,
      endpoint: 'http://operator:sensitive@127.0.0.1/decision' }), { fetch: fetchFixture });
    const time = createOpenAiDecisionPort(() => ({ ...params, timeoutMs: 60_001 }), { fetch: fetchFixture });
    await expect(credential.request(input)).rejects.toThrow('Invalid explicit decision endpoint');
    await expect(time.request(input, { timeoutMs: 30 })).rejects.toThrow('Invalid decision timeout');
    expect(fetchFixture).not.toHaveBeenCalled();
    const rows: HttpDecisionObservation[] = [];
    const hidden = createOpenAiDecisionPort(() => params, { fetch: async () => { throw Error('private-error fixture'); },
      observe: row => rows.push(row) });
    await expect(hidden.request(input)).rejects.toThrow(/^Invalid decision choice or decision request failed$/u);
    expect(JSON.stringify(rows)).not.toContain('private-error');
  });

  it('terminates a malformed stream under the caller budget and preserves the HTTP trace', async () => {
    let report!: (row: { trace: unknown; clean: boolean }) => void;
    const closed = new Promise<{ trace: unknown; clean: boolean }>(resolve => { report = resolve; });
    const server = createServer((req, res) => {
      req.resume();
      res.once('close', () => report({ trace: req.headers['x-litellm-trace-id'], clean: res.writableEnded }));
      res.writeHead(200, { 'content-type': 'application/json' }).write('{"choices":');
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const { port: serverPort } = server.address() as { port: number };
    const rows: HttpDecisionObservation[] = [];
    try {
      const port = createOpenAiDecisionPort(() => ({ ...params, timeoutMs: 1000,
        endpoint: `http://127.0.0.1:${serverPort}/v1/chat/completions` }), { observe: row => rows.push(row) });
      await expect(port.request(input, { timeoutMs: 180, correlationId: 'fixture:decision' })).rejects.toThrow('timed out');
      expect(await closed).toEqual({ trace: rows[0]?.id, clean: false });
      expect(rows.at(-1)).toMatchObject({ id: rows[0]?.id, state: 'failed', timeoutMs: 180, failureKind: 'timeout', status: 200 });
    } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
  });

  it('enforces the deadline with a non-cooperative fetch and rejects a late choice after reconfiguration', async () => {
    let reconfigure = false;
    const pending = createOpenAiDecisionPort(() => ({ ...params, timeoutMs: 30 }), { fetch: async () => new Promise(() => {}) });
    await expect(pending.request(input)).rejects.toThrow('timed out');
    const rows: HttpDecisionObservation[] = [];
    const changing = createDecisionPort(() => reconfigure
      ? { ...params, protocol: 'openai-responses', endpoint: 'http://127.0.0.1:4000/v1/responses' } : params,
    { fetch: async () => { reconfigure = true; return chat(compact); }, observe: row => rows.push(row) });
    await expect(changing.request(input)).rejects.toThrow('request failed');
    expect(rows.at(-1)?.failureKind).toBe('configuration-changed');
  });
});

describe('bounded System 1 advisory routing', () => {
  it('does not accept duplicate IDs or invalid confidence floors and bounds custom ports', async () => {
    const request = vi.fn<DecisionPort['request']>(async () => new Promise(() => {}));
    const router = new System1Router({ decisions: { request } });
    const duplicates = await router.selectTacticOrMethod({ scene: {}, query: 'q', baseCandidates: [flee, flee] });
    expect(duplicates.reason).toBe('invalid-choice');
    expect(request).not.toHaveBeenCalled();
    const timeout = await router.selectTacticOrMethod({ scene: {}, query: 'q', baseCandidates: [flee, wait], timeoutMs: 25 });
    expect(timeout.reason).toBe('error');
    expect(request.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    const uncertain = new System1Router({ decisions: { request: async () => ({ answers: { select: {
      choice: 'flee', confidence: 0.61, probabilities: { flee: 0.61, keep: 0.39 },
    } } }) } });
    const result = await uncertain.selectTacticOrMethod({ scene: {}, query: 'q', baseCandidates: [flee, wait], minConfidence: NaN });
    expect(result.reason).toBe('low-confidence');
  });

  it('returns only current promoted method revisions and excludes private descriptions by default', async () => {
    const lib = { system1Candidates: vi.fn().mockReturnValueOnce([{ id: 'method-id', description: 'private fixture note',
      reference: { handle: 'method-id', revision: 'r1' } }]).mockReturnValueOnce([]) } as unknown as MethodLibrary;
    const router = new System1Router({ methodLibrary: lib, decisions: { request: async request => {
      expect(JSON.stringify(request)).not.toContain('private fixture note');
      return nativeChoice('method:method-id', ['flee']);
    } } });
    const result = await router.selectTacticOrMethod({ scene: {}, query: 'q', baseCandidates: [flee] });
    expect(result.reason).toBe('stale-choice');
    expect(result.selected).toBeNull();
  });

  it('allows only one recovery per caller-reported blocked episode and keeps local hints out of requests', async () => {
    const distiller = { blockedHints: () => ({ lesson: { summary: 'private fixture lesson' }, method: null }) } as unknown as RsiDistiller;
    const request = vi.fn<DecisionPort['request']>(async input => {
      expect(JSON.stringify(input)).not.toContain('private fixture lesson');
      return { answers: { recover: { choice: 'exit', confidence: 0.9, probabilities: { exit: 0.9, defer_to_system2: 0.1 } } } };
    });
    const router = new System1Router({ distiller, decisions: { request } });
    const args = { scene: {}, memoryContext: scope, query: 'q',
      recoveryCandidates: [{ id: 'exit', label: 'leave', kind: 'recovery' }] as const };
    await expect(router.selectBlockedRecovery({ ...args, attemptCount: 1, maxAutoRecoveries: 3 })).resolves.toMatchObject({ action: 'defer_to_system2', reason: 'attempt-cap-reached' });
    expect(request).not.toHaveBeenCalled();
    await expect(router.selectBlockedRecovery({ ...args, attemptCount: 0 })).resolves.toMatchObject({ action: 'recover',
      hints: { lesson: { summary: 'private fixture lesson' } } });
  });
});
