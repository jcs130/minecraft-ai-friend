import { MinecraftWorld } from '../../core/world.ts';
import { methodHarness } from '../method-harness.ts';

// Replace only the game socket. Exercise the same chat hook, SDK host and child IPC as a real connection.
class ChatFixture extends MinecraftWorld {
  async start(host) {
    this.fixture = methodHarness('1.21.1', () => this);
    this.host = host;
    const { bot } = this.fixture;
    bot.username = 'Fixture';
    bot.players = { Friend: { username: 'Friend', uuid: 'friend-id' }, Fixture: { username: 'Fixture', uuid: 'self-id' } };
    this.policy.set({ chatListen: 'mentioned' });
    this.hookMessageEvents(bot);
    if (host.decisions) throw Error('Generic provider bridge exposed to the child');
    const messages = host.classifyMinecraftChat ? ['hello', 'timeout', 'switch', 'again'] : ['offline'];
    for (const message of messages) {
      const text = '@Fixture ' + message;
      bot.emit('chat', 'Friend', text, '', { toString: () => '<Friend> ' + text });
      const pending = this.chatClassifierQueue;
      if (message === 'switch') {
        await new Promise(resolve => setTimeout(resolve, 150));
        this.resetPublicChatContext();
      }
      await pending;
    }
  }
  async stop() { this.resetPublicChatContext(); this.fixture?.close(); this.host = null; }
}
export function createEngine(options) { return new ChatFixture(options); }
