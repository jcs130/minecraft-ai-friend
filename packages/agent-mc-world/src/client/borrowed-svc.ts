import type { Bot } from 'mineflayer';
import { SimpleVoiceChatLane, type SimpleVoiceChatConfig, type VoiceBlob, type NearbyVoiceReply } from '../../core/simple-voice-chat-lane.ts';
import type { VoiceTranscript } from '../../core/svc-hearing.ts';
import { canSeeEntity } from '../../core/terrain.ts';
import { readWorldIdentity } from '../../core/world-scope.ts';
import type { ChatDeliveryReceipt } from '../contracts/chat-delivery.ts';
import type { WorldIdentityObservation } from '../contracts/world-scope.ts';

type Receipt = Readonly<Record<string, unknown>>;

export interface BorrowedSimpleVoiceChatOptions {
  config(): SimpleVoiceChatConfig;
  /** The existing authenticated body. Return null while the connection is being replaced. */
  currentBot(): Bot | null;
  serverHost?(): string;
  blob(handle: string): VoiceBlob | null | Promise<VoiceBlob | null>;
  deliver?(row: VoiceTranscript, world: WorldIdentityObservation): void;
  publicSpeechReceipt?(receipt: Receipt): void;
  performanceReceipt?(receipt: Receipt): void;
}

/** Attach SVC to an existing game connection. Install the native world tracker at bot creation. */
export function createBorrowedSimpleVoiceChat(options: BorrowedSimpleVoiceChatOptions) {
  const lane = new SimpleVoiceChatLane(options);
  let closed = false;
  const playingBot = () => {
    if (closed) return null;
    const bot = options.currentBot();
    return bot?._client?.state === 'play' ? bot : null;
  };
  const sync = () => {
    const bot = playingBot();
    if (!bot) return lane.sync();
    const world = readWorldIdentity(bot);
    const findSpeaker = (uuid: string) => Object.values(bot.players ?? {})
      .find(row => row.uuid?.toLowerCase() === uuid && row.username !== bot.username);
    lane.sync({
      bot,
      stillCurrent: () => {
        if (playingBot() !== bot) return false;
        const current = readWorldIdentity(bot);
        return current.key === world.key && current.revision === world.revision;
      },
      speaker: uuid => {
        const player = findSpeaker(uuid);
        return player ? { name: player.username, uuid } : undefined;
      },
      nearbySpeaker: (uuid, distance) => {
        const entity = findSpeaker(uuid)?.entity;
        return world.key !== null && !!entity?.isValid && bot.entities?.[entity.id] === entity
          && !!bot.entity?.position && !!entity.position && typeof bot.world?.raycast === 'function'
          && bot.entity.position.distanceTo(entity.position) <= distance && canSeeEntity(bot, entity);
      },
      deliver: options.deliver ? row => options.deliver?.(row, world) : undefined,
    });
  };

  return {
    sync,
    publicChat: (delivery: ChatDeliveryReceipt) => lane.publicChat(delivery),
    /** Native proximity rather than a whisper. The named speaker's presence is an admission check. */
    nearbyReply(reply: NearbyVoiceReply): string | undefined {
      sync();
      return lane.nearbyReply(reply);
    },
    call(args: Record<string, unknown>, signal?: AbortSignal) {
      signal?.throwIfAborted();
      sync();
      return lane.call(args, signal);
    },
    status: () => lane.status(),
    stop() {
      closed = true;
      return lane.stop();
    },
  };
}
