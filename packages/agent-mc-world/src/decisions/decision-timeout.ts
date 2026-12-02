import type { DecisionPort, DecisionRequest } from '../contracts/decision.ts';

/** Bound a host-supplied promise even when it ignores AbortSignal. */
export async function awaitDecisionResult<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  let abort!: () => void;
  try {
    return await new Promise<T>((resolve, reject) => {
      abort = () => reject(signal.reason);
      work.then(resolve, reject);
      if (signal.aborted) abort();
      else signal.addEventListener('abort', abort, { once: true });
    });
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

export const MAX_DECISION_TIMEOUT_MS = 60_000;

export function decisionTimeout(value: number | undefined, fallback: number): number {
  const timeout = value ?? fallback;
  if (!Number.isInteger(timeout) || timeout < 1 || timeout > MAX_DECISION_TIMEOUT_MS) {
    throw new Error('Invalid decision timeout');
  }
  return timeout;
}

/** One bounded advisory request through the existing host port. */
export async function requestBoundedDecision(port: DecisionPort, input: DecisionRequest,
  request: NonNullable<Parameters<DecisionPort['request']>[1]>, fallback: number) {
  const timeoutMs = decisionTimeout(request.timeoutMs, fallback);
  const deadline = new AbortController();
  const signal = request.signal ? AbortSignal.any([request.signal, deadline.signal]) : deadline.signal;
  signal.throwIfAborted();
  const timer = setTimeout(() => deadline.abort(new DOMException('Decision deadline', 'TimeoutError')), timeoutMs);
  try {
    const result = await awaitDecisionResult(port.request(input, { ...request, timeoutMs, signal }), signal);
    signal.throwIfAborted();
    return result;
  } finally {
    clearTimeout(timer);
  }
}
