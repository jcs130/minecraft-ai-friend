import { randomUUID } from 'node:crypto';

export type AgentViewDelivery = 'captured' | 'tool-result' | 'host-event' | 'failed' | 'discarded';
export type AgentViewReviewStatus = 'pending' | 'completed' | 'failed';
export interface AgentViewInput {
  png: Uint8Array;
  capturedAt: string;
  mode: string;
  width: number;
  height: number;
  dimension: string;
  position: { x: number; y: number; z: number };
  focus?: string;
  callId?: string;
  purpose?: string;
  layout?: string;
  target?: [number, number, number];
  cameraAt?: [number, number, number];
}
export interface AgentViewRecord extends Omit<AgentViewInput, 'png'> {
  id: string;
  url: string;
  delivery: AgentViewDelivery;
  /** Only a host request acknowledgement could establish this; capture is not delivery. */
  modelReceived: null;
  reviewStatus?: AgentViewReviewStatus;
  reviewText?: string;
}

const finite3 = (v?: readonly number[]): [number, number, number] | undefined =>
  Array.isArray(v) && v.length === 3 && v.every(n => typeof n === 'number' && Number.isFinite(n))
    ? [Math.round(v[0] * 10) / 10, Math.round(v[1] * 10) / 10, Math.round(v[2] * 10) / 10]
    : undefined;

/** Viewer-owned, bounded, ephemeral images & live VLM review summaries. */
export class AgentViewGallery {
  private readonly entries = new Map<string, { record: AgentViewRecord; png: Buffer }>();
  private bytes = 0;
  private onChangeCallback?: () => void;

  constructor(
    private readonly maxEntries = 8,
    private readonly maxBytes = 32 * 1024 * 1024,
    onChange?: () => void,
  ) {
    this.onChangeCallback = onChange;
  }

  setOnChange(cb: (() => void) | undefined): void {
    this.onChangeCallback = cb;
  }

  private notify(): void {
    try { this.onChangeCallback?.(); } catch {}
  }

  add(input: AgentViewInput): string | null {
    const png = Buffer.from(input.png);
    if (png.length > this.maxBytes || png.length < 8 || png.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a'
      || ![input.position.x, input.position.y, input.position.z, input.width, input.height].every(Number.isFinite)
      || !Number.isFinite(Date.parse(input.capturedAt))) return null;
    while (this.entries.size && (this.entries.size >= this.maxEntries || this.bytes + png.length > this.maxBytes)) {
      const id = this.entries.keys().next().value!;
      this.bytes -= this.entries.get(id)!.png.length;
      this.entries.delete(id);
    }
    const id = randomUUID();
    const target = finite3(input.target);
    const cameraAt = finite3(input.cameraAt);
    const record: AgentViewRecord = {
      id,
      url: `/agent-views/${id}.png`,
      capturedAt: input.capturedAt,
      mode: input.mode,
      width: input.width,
      height: input.height,
      dimension: input.dimension,
      position: { ...input.position },
      focus: input.focus?.slice(0, 200),
      callId: input.callId?.slice(0, 128),
      ...(input.purpose ? { purpose: input.purpose.slice(0, 32) } : {}),
      ...(input.layout ? { layout: input.layout.slice(0, 16) } : {}),
      ...(target ? { target } : {}),
      ...(cameraAt ? { cameraAt } : {}),
      delivery: 'captured',
      modelReceived: null,
    };
    this.entries.set(id, { record, png });
    this.bytes += png.length;
    this.notify();
    return id;
  }

  mark(id: string, delivery: AgentViewDelivery): void {
    const entry = this.entries.get(id);
    if (entry) {
      entry.record.delivery = delivery;
      this.notify();
    }
  }

  setReview(id: string, update: { status: AgentViewReviewStatus; text?: string }): void {
    const entry = this.entries.get(id);
    if (!entry) return;
    entry.record.reviewStatus = update.status;
    if (typeof update.text === 'string' && update.text.trim()) {
      entry.record.reviewText = update.text.trim().slice(0, 1600);
    }
    this.notify();
  }

  list(): AgentViewRecord[] {
    return [...this.entries.values()].reverse().map(({ record }) => ({
      ...record,
      position: { ...record.position },
      ...(record.target ? { target: [...record.target] as [number, number, number] } : {}),
      ...(record.cameraAt ? { cameraAt: [...record.cameraAt] as [number, number, number] } : {}),
    }));
  }

  image(id: string): Buffer | undefined { return this.entries.get(id)?.png; }

  clear(): void {
    this.entries.clear();
    this.bytes = 0;
    this.notify();
  }
}
