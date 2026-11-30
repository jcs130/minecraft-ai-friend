import type { ViewerWorldEvent } from './viewer-presentation.ts';

type Position = { x: number; y: number; z: number };
interface BlockProjection {
  stateId: number;
  name: string;
  shapes?: number[][];
  getProperties?: () => { waterlogged?: unknown };
}

export function createViewerMining(options: {
  blockAt(position: Position): BlockProjection | null;
  blockNameForState(stateId: number): string | undefined;
  showDig(position: Position | null, block?: BlockProjection): void;
  showBreak(event: ViewerWorldEvent): void;
  now?: () => number;
}): {
  outgoing(name: string, packet: unknown): void;
  blockChange(packet: unknown): void;
  sectionChange(packet: unknown): void;
  acceptWorldEvent(event: ViewerWorldEvent): boolean;
  reset(): void;
};
