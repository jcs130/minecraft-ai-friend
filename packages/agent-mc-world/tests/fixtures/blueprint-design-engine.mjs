import { MinecraftWorld } from '../../core/world.ts';

// Keep the owned engine, blueprint ledger and IPC. Only the remote game connection is absent.
class DesignFixture extends MinecraftWorld {
  async start(host) { this.host = host; }
  async stop() { this.host = null; }
}

export function createEngine(options) {
  return new DesignFixture(options);
}
