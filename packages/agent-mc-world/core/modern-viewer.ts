import { onConnectionEnd } from './connection-end.ts';
import { viewerServerJoin, type ViewerServerJoin } from './viewer-server-join.ts';
import { declareDecodedChannels } from './decoded-channels.ts';
import { createViewerHeadTextures } from './viewer-head-textures.mjs';
import { viewerVersionRegistry, viewerVersionCss, selectViewerAssets, viewerVersionTexture, type ViewerAssetSelection } from './viewer-version.mjs';
import {viewerRuntimeRegistry,viewerRuntimeScript} from './viewer-runtime-registry.mjs';
import { onViewerPeersChanged, viewerBodyState, viewerPeerBodyState, viewerPeerDowned } from './viewer-body-state.ts';
import { viewerSleepState } from './viewer-sleep.ts';
/** Read-only modern Minecraft picture served from the current Mineflayer bot. */
import { createRequire } from 'node:module';
import { createHash, randomUUID } from 'node:crypto';

// One stable capture URL. Only the selected camera owns a renderer and audio.
export const liveViewerPage = `<!doctype html><html lang="zh"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Minecraft 画面</title>
<style>body{margin:0;background:#111820;color:white;font:16px system-ui}iframe{position:fixed;inset:0;width:100%;height:100%;border:0}output{position:fixed;top:1rem;left:1rem;background:#141920dd;padding:.5rem 1rem;border-radius:.4rem;pointer-events:none}output:empty{display:none}</style>
<script defer src="/live/shell.js"></script></head><body><iframe title="Minecraft" allow="autoplay; fullscreen" allowfullscreen></iframe><output>正在连接观战…</output></body></html>`;

export const liveViewerScript = `(() => {
  const frame = document.querySelector('iframe'), status = document.querySelector('output');
  const views = ['/', '/third/', '/3dview/', '/godview/'];
  let camera = '/third/', session = '', failed = false, misses = 0, loadNonce = 0;
  try {
    const saved = localStorage.getItem('mc.live.camera');
    if (views.includes(saved)) camera = saved;
  } catch {}
  function mountCamera(target) {
    const nonce = ++loadNonce;
    const current = frame.getAttribute?.('src') || '';
    if (current && current !== 'about:blank') {
      frame.src = 'about:blank';
      setTimeout(() => { if (nonce === loadNonce) frame.src = target; }, 120);
      return;
    }
    frame.src = target;
  }
  frame.addEventListener('load', () => {
    try {
      const page = frame.contentWindow.location.pathname;
      if (page === 'blank' || frame.contentWindow.location.href === 'about:blank') return;
      if (!views.includes(page)) { failed = true; return; }
      camera = page;
      failed = false;
      status.textContent = '';
      try { localStorage.setItem('mc.live.camera', camera); } catch {}
    } catch { failed = true; }
  });
  async function check() {
    try {
      const res = await fetch('/live/session', {cache:'no-store', signal:AbortSignal.timeout(5000)});
      if (!res.ok) throw Error();
      const id = await res.text();
      if (!id) throw Error();
      if (session !== id || failed) {
        mountCamera(camera + location.search);
        session = id;
        failed = false;
      }
      misses = 0;
      status.textContent = '';
    } catch {
      if (++misses >= 2) status.textContent = '观战连接暂断，正在自动重连…';
    } finally { setTimeout(check, 2500); }
  }
  check();
})();`;
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import { Server as SocketServer, type Socket } from 'socket.io';
import type mineflayer from 'mineflayer';
import { Vec3 } from 'vec3';
import { footingFromBot } from './footing.ts';
import { readWorldIdentity } from './world-scope.ts';
import { biomeIdMap, remapViewerChunkBiomes } from './viewer-biome.ts';
import { viewerLight } from './viewer-light.ts';
import { minimapSnapshot } from './viewer-minimap.ts';
import { viewerBossBars, viewerItem, viewerPlayerAbsorption, viewerTradeList, windowSnapshot, type ViewerSkills, type ViewerTrades } from './viewer-state.ts';
import { readServerDisplay, viewerScoreboardState } from './server-display.ts';
import { observeViewerArmAnimation, observeViewerAttack, observeViewerRangedUse, observeViewerShieldUse, viewerMovementState, viewerSheepAppearance } from './viewer-entity-state.ts';
import { viewerGoal, viewerRoute, type ViewerRoute } from './viewer-tactics.ts';
import { observeViewerCastCommands } from './command-events.ts';
type ViewerCastCommand = { id: string; name: string };
import { parseViewerCombatHit } from './viewer-combat.ts';
import { viewerBlockEntities, viewerChunkBlockEntities } from './viewer-block-entities.ts';
import {
  CHUNK_REPAIR_INTERVAL_MS, CLIENT_CHUNK_REQUEST_INTERVAL_MS, MAX_CHUNKS_PER_REPAIR,
  MAX_CLIENT_MISSING_CHUNK_REQUEST, expectedStreamedChunkCount, isChunkInView,
  nearestMissingChunkCoords, parseMissingChunkRequest, type ChunkOrigin,
} from './viewer-chunk-repair.ts';
import { observeViewerBossBars } from './viewer-boss-bars.ts';
import { observeViewerContainer } from './viewer-container-observation.ts';
import { viewerBiomeClimate, viewerExplosion, viewerPacketLane, viewerParticle, viewerPlacement, viewerWorldEvent } from './viewer-presentation.ts';
import { ViewerAdvancementTracker } from './viewer-advancements.ts';
import { observeViewerVehicles, viewerDrivenBoat, viewerMount, viewerRiderLook, viewerVehicleState } from './viewer-vehicle-state.ts';
import { viewerRenderableMetadata } from './viewer-render-metadata.ts';
import { ViewerSessionSlots } from './viewer-session-slots.ts';
import { ViewerCaptureLease } from './viewer-capture-lease.ts';
import { AgentViewGallery } from './viewer-agent-views.ts';
import { observeViewerSounds, viewerSoundName } from './viewer-sound-packets.ts';
import { loadViewerSoundRegistry } from './viewer-sound-registry.ts';
import { observeViewerFishingCatch, viewerDroppedItem } from './viewer-fishing.ts';
import { viewerPageCss, viewerPageHtml } from './viewer-page-assets.ts';
import { createViewerScript, MAX_ASSET_BYTES, serveViewerAsset } from './viewer-asset-server.ts';
import {createSharedViewerAssets} from './viewer-shared-assets.mjs';
import { createViewerAgentBridge, observeSentPackets } from './viewer-agent.mjs';
import { createViewerMining } from './viewer-mining.mjs';
import { flightState } from './flight.ts';
import { createViewerContentBridge, supportsViewerContentVersion } from './viewer-content.mjs';
import { viewerPhotoPage } from './viewer-photo-page.mjs';
import { minecraftTextComponent } from './text-component.ts';
import { incomingPrivateParts, outgoingPrivateParts, MinecraftChatProvenance } from '../src/chat-provenance.ts';
import { isPrivateEcho } from './private-echo.ts';
import type { EventEmitter } from 'node:events';
import { isRaining } from './terrain.ts';
import { observeStatusEffects, remainingEffectTicks } from './status-effects.ts';
import { viewerPlayerSkin } from './viewer-player-skin.ts';
import { configuredPlayerSkin, type LocalPlayerSkin } from './viewer-local-skin.ts';
import type { ViewerRelay } from './relay-port.ts';
import { viewerServerScreen, SERVER_SCREEN_SCRIPT } from './viewer-server-screen.ts';
import { onViewerInteraction, viewerInteraction } from './viewer-interaction.ts';
import { observedEntityIdentity } from './entity-identity.ts';
import { entityCustomName } from './animal-state.ts';
import { isNativeAggressor, noteNativeAggressor } from './entity-threat.ts';
import type { GodViewBuildingEntry, GodViewShowcaseEvent } from './visual-godview.ts';
export { viewerItem } from './viewer-state.ts';

export function viewerChatPacket(message: { translate?: string; toString(): string }, position: string, registry?: unknown,
  identity?: {
    players: mineflayer.Bot['players']; self: string; uuid?: string; sender?: string | null;
    connection?:object;
    classifySystem?: (rawText: string) => { kind: 'chat'; sender: string; body: string; text: string; senderKind: 'companion' } | 'suppress' | null;
  }) {
  if (position !== 'chat' && position !== 'system') return null;
  if (message.translate === 'commands.message.display.outgoing' || outgoingPrivateParts(message, registry)) return null;
  if (identity) {
    if(isPrivateEcho(identity.connection,message,position,identity.sender,identity.uuid))return null;
    const provenance = new MinecraftChatProvenance();provenance.observe(message, position, identity.sender);
    if (provenance.outgoingWhisper(message, identity.players, identity.self, identity.uuid, registry)) return null;
    if (provenance.incomingWhisper(message, identity.players, registry)) return {kind:'whisper', text:message.toString()};
    const chat = provenance.publicChat(message, identity.players, registry);
    if (chat) {
      const prefix = '<' + chat.username + '> ';
      const body = chat.message.startsWith(prefix) ? chat.message.slice(prefix.length) : chat.message;
      return {kind:'chat', sender:chat.username, body, text:prefix+body};
    }
  }
  const rawText = message.toString();
  if (position === 'system') {
    const trimmed = rawText.trimStart();
    if (/^(?:MC_[A-Z0-9_]+(?:\s|$)|\{\s*"(?:schemaVersion|action|type)"\s*:)/.test(trimmed)) return null;
    const classified = identity?.classifySystem?.(trimmed);
    if (classified === 'suppress') return null;
    if (classified) return classified;
  }
  const kind = message.translate === 'commands.message.display.incoming' || incomingPrivateParts(message, registry) ? 'whisper'
    : message.translate === 'chat.type.advancement' ? 'advancement' : position;
  return { kind, text: rawText };
}

export function viewerMessageKind(...args: Parameters<typeof viewerChatPacket>): string | null {
  return viewerChatPacket(...args)?.kind ?? null;
}

const require = createRequire(import.meta.url);
const { WorldView } = require('prismarine-viewer/viewer/lib/worldView.js') as {
  WorldView: new (world: unknown, distance: number, position: unknown, socket: Socket) => WorldView;
};

const VIEW_DISTANCE = 5;
// Close-up God-View architectural capture softens distant terrain with focusFade (~20–48 blocks),
// so 3 rings (7×7 = 49 chunks instead of 9×9 = 81 chunks) renders ~1.7× faster without cutting architecture.
const GODVIEW_VIEW_DISTANCE = 4;
// The read-only capture lane needs nearby terrain, independent of the
// audience's streaming radius. WorldView includes the center plus two rings.
const CAPTURE_VIEW_DISTANCE = 3;
const MANA_CSS = `[data-corti-mana-vital]:not([data-ready="1"]),#corti-skills:not([data-ready="1"]){display:none!important}.corti-mana-bar{height:5px;margin-top:7px;background:#294852;border-radius:5px;overflow:hidden}.corti-mana-bar span{display:block;height:100%;width:0;background:linear-gradient(90deg,#447acb,#8de9ff);box-shadow:0 0 9px #87dafa;transition:width .3s ease}`;

export const MANA_READY_CSS = '#corti-server-stats{position:fixed;right:14px;top:80px;z-index:8;background:#11242cee;color:#eff;padding:10px;border:1px solid #aec;border-radius:7px;font:13px system-ui;max-width:260px;box-sizing:border-box}#corti-right-column{position:fixed;top:64px;right:14px;z-index:35;display:flex;flex-direction:column;align-items:stretch;gap:8px;width:min(360px,calc(100vw - 28px));max-height:calc(100vh - 200px);overflow-y:auto;overscroll-behavior:contain;pointer-events:none}#corti-right-column>*{pointer-events:auto;position:static!important;top:auto!important;right:auto!important;width:100%!important;max-width:none!important;margin:0!important;flex:0 0 auto}#corti-right-column>[hidden]{display:none!important}#corti-right-column .agent-activity-list{max-height:min(38vh,300px);overflow-y:auto}#corti-server-stats strong,#corti-server-stats small{display:block}#corti-server-stats small{font-size:10px;opacity:.7}[data-corti-mana-vital]:not([data-ready="1"]),#corti-skills:not([data-ready="1"]){display:none!important}';
export const MANA_READY_SCRIPT = `(() => {
  // Dock right-side HUD cards into one column so the thinking panel cannot cover readouts.
  const dock = () => {
    const stats = document.getElementById('corti-server-stats'), agent = document.getElementById('agent-activity');
    if (!stats && !agent) return;
    // The docked viewer layout owns a right rail that adopts both cards in order; never pull them out of it.
    if (document.body && document.body.hasAttribute('data-viewer-layout')) return;
    let column = document.getElementById('corti-right-column');
    if (!column) { column = document.createElement('div'); column.id = 'corti-right-column'; document.body.append(column); }
    if (stats && column.firstElementChild !== stats) column.prepend(stats);
    if (agent && agent.parentElement !== column) column.append(agent);
  };
  const sync = () => {
    dock();
    const label = document.querySelector('[data-corti-mana-label], [data-mana]');
    const text = label && label.textContent ? label.textContent : '';
    const known = /[0-9]/.test(text) && !text.includes('--/--');
    for (const node of document.querySelectorAll('[data-corti-mana-vital]')) node.setAttribute('data-ready', known ? '1' : '0');
    const skills = document.getElementById('corti-skills');
    if (!skills) return;
    const filled = skills.querySelector('[data-skill-list] .corti-skill, [data-ability-list] .corti-ability');
    skills.setAttribute('data-ready', (known || filled) ? '1' : '0');
  };
  let lastStatsSig = '';
  const stats = async () => {
    if (document.hidden) return;
    try {
      const response = await fetch('/server-display', {cache:'no-store'});
      if (!response.ok) return;
      const data = await response.json();
      const rows = (data.stats && data.stats.length) ? data.stats.slice(0,16) : [];
      const now = Date.now();
      const sig = rows.map(s => s.label + '=' + s.value + ':' + (now - s.at > 300000 ? 1 : 0)).join('|');
      let root = document.getElementById('corti-server-stats');
      if (!rows.length) {
        if (root && !root.hidden) { root.replaceChildren(); root.hidden = true; }
        lastStatsSig = '';
        return;
      }
      if (root && sig === lastStatsSig && !root.hidden) { dock(); return; }
      lastStatsSig = sig;
      if (!root) { root = document.createElement('aside'); root.id='corti-server-stats'; document.body.append(root); }
      dock();
      root.replaceChildren(); root.hidden = false;
      const title=document.createElement('strong'); title.textContent='服务器读数'; root.append(title);
      for (const stat of rows) {
        const row=document.createElement('div'); row.textContent=stat.label+' '+stat.value;
        row.title=stat.source+' · '+new Date(stat.at).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'})+' Asia/Shanghai · '+stat.text;
        if (now-stat.at>300000) row.textContent+='（历史）';
        root.append(row);
      }
      const footer=document.createElement('small'); footer.textContent='悬停查看来源与收包时间'; root.append(footer);
    } catch {}
  };
  const start = () => {
    stats(); setInterval(stats,5000);
    sync();
    // Observe only direct children of body (re-docking #agent-activity on reconnect)
    // instead of a full-document subtree/characterData observer.
    if (document.body) new MutationObserver(sync).observe(document.body, { childList: true });
    const skills = document.getElementById('corti-skills');
    if (skills) new MutationObserver(sync).observe(skills, { subtree: true, childList: true, characterData: true });
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})();`;
const COMBAT_CSS = `.corti-combat-floats{position:fixed;inset:0;z-index:10;pointer-events:none;overflow:hidden}.corti-combat-float{position:absolute;color:#fff7ee;font:800 23px/1.1 system-ui;text-shadow:0 2px 2px #18111b,0 0 8px #161322;white-space:nowrap;transform:translate(-50%,-50%);animation:corti-damage-number 1.15s ease-out both}.corti-combat-float.is-critical{color:#ffdf46;font-size:30px;font-weight:1000;text-shadow:0 2px 2px #422600,0 0 13px #ffb328}@keyframes corti-damage-number{0%{opacity:0;transform:translate(-50%,-50%) scale(.75)}16%{opacity:1;transform:translate(-50%,-67%) scale(1.12)}72%{opacity:1}100%{opacity:0;transform:translate(-50%,-320%) scale(.96)}}@media(prefers-reduced-motion:reduce){.corti-combat-float{animation-duration:.7s}}`;
const TACTICS_CSS = `.corti-tactical-canvas{position:fixed;inset:0;z-index:5;width:100%;height:100%;pointer-events:none}.corti-tactical-legend{position:fixed;z-index:8;top:55px;left:50%;transform:translateX(-50%);display:flex;gap:8px;max-width:calc(100vw - 28px);pointer-events:none}.corti-tactical-legend[hidden]{display:none}.corti-tactical-legend span{padding:5px 10px;border:1px solid currentColor;border-radius:5px;background:#10242be6;box-shadow:0 2px 12px #000a;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font:700 12px/1.2 system-ui;text-shadow:1px 1px #000}.corti-tactical-move{color:#8affb7}.corti-tactical-attack{color:#ff8888}@media(max-width:700px){.corti-tactical-legend{top:49px;flex-direction:column;gap:3px;max-width:52vw}.corti-tactical-legend span{font-size:10px;padding:3px 6px}}`;
const STATUS_VIGNETTE_CSS = `.corti-status-vignette{position:fixed;inset:0;z-index:2;pointer-events:none;opacity:0;transition:opacity .35s ease;background:radial-gradient(ellipse at center,transparent 40%,#407b2466 77%,#245810aa 100%),radial-gradient(circle at 11% 83%,#98db5b66 0 1.2%,transparent 2.5%),radial-gradient(circle at 85% 19%,#97d85980 0 .8%,transparent 2%);box-shadow:inset 0 0 34px #416b30;mix-blend-mode:screen}.corti-status-vignette.is-poisoned{opacity:1;animation:corti-poison-breathe 2.4s ease-in-out infinite}@keyframes corti-poison-breathe{0%,100%{filter:saturate(.8)}50%{filter:saturate(1.5) brightness(1.12)}}@media(prefers-reduced-motion:reduce){.corti-status-vignette.is-poisoned{animation:none}}`;
const PRESENTATION_CSS = `:root{--mc-viewer-vfx-fire:#ffa05b;--mc-viewer-vfx-arcane:#c5a5ff;--mc-viewer-vfx-life:#a9eeb8;--mc-viewer-vfx-water:#a6e5ff;--mc-viewer-vfx-combat:#fff4af;--mc-viewer-vfx-neutral:#d9e0d7;--mc-viewer-ui-bg:#11242cde;--mc-viewer-ui-border:#b0ccb5a8;--mc-viewer-ui-text:#f3f5f6}body[data-viewer-theme="corti-arcane"]{--mc-viewer-vfx-arcane:#e6a3ff;--mc-viewer-vfx-combat:#ffd580;--mc-viewer-ui-bg:#201a36e8;--mc-viewer-ui-border:#d2a8f0b0;--mc-viewer-ui-text:#fbf1ff}.corti-presentation-toasts{position:fixed;z-index:9;top:14px;left:250px;display:grid;gap:7px;width:min(300px,25vw);pointer-events:none}.corti-presentation-toast{display:grid;gap:2px;padding:9px 12px;border:1px solid var(--mc-viewer-ui-border);border-left:4px solid #b5d8ea;border-radius:7px;background:var(--mc-viewer-ui-bg);box-shadow:0 4px 18px #0008;color:var(--mc-viewer-ui-text);animation:corti-toast-enter .25s ease-out}.corti-presentation-toast strong{font:800 15px/1.3 system-ui}.corti-presentation-toast span{font:12px/1.35 system-ui;overflow-wrap:anywhere}.corti-presentation-toast[data-tone="arcane"]{border-left-color:#d5a6ff}.corti-presentation-toast[data-tone="positive"]{border-left-color:#9be0ac}.corti-presentation-toast[data-tone="warning"]{border-left-color:#f0ce75}.corti-presentation-toast[data-tone="danger"]{border-left-color:#f49a9a}@keyframes corti-toast-enter{from{opacity:0;transform:translateX(-12px)}to{opacity:1;transform:translateX(0)}}.corti-effects{position:fixed;z-index:7;right:14px;bottom:66px;display:grid;gap:4px;max-width:220px;max-height:25vh;overflow:hidden;pointer-events:none}.corti-effect{display:flex;align-items:center;gap:5px;min-width:125px;padding:3px 6px;border:1px solid var(--mc-viewer-ui-border);border-radius:5px;background:var(--mc-viewer-ui-bg);color:var(--mc-viewer-ui-text);font:12px/1.2 system-ui}.corti-effect[data-type="bad"]{border-color:#e09c9caf}.corti-effect img{position:static;width:19px;height:19px;image-rendering:pixelated}.corti-effect span{flex:1}.corti-effect small{font:11px monospace}.corti-scoreboard{position:fixed;z-index:7;top:252px;left:14px;width:220px;max-height:min(34vh,300px);overflow:hidden;box-sizing:border-box;padding:8px;border:1px solid var(--mc-viewer-ui-border);border-radius:7px;background:var(--mc-viewer-ui-bg);color:var(--mc-viewer-ui-text);pointer-events:none}.corti-scoreboard>strong{display:block;margin-bottom:5px;font:700 13px system-ui}.corti-scoreboard>div{display:flex;justify-content:space-between;gap:8px;font:11px/1.4 system-ui}.corti-scoreboard b{color:#d6efac}.corti-cooldown{position:absolute;z-index:4;left:4px;right:4px;bottom:2px;background:#1119;pointer-events:none}@media(max-width:900px){.corti-presentation-toasts{left:50%;top:72px;transform:translateX(-50%);width:min(280px,42vw)}.corti-scoreboard{top:180px;width:150px;max-height:26vh}}@media(max-width:420px){.corti-minimap{width:116px}.corti-minimap canvas{width:104px;height:104px}.corti-skills{width:116px}.corti-scoreboard{top:155px;width:116px}.corti-presentation-toasts{top:146px;width:min(210px,70vw)}}@media(prefers-reduced-motion:reduce){.corti-presentation-toast{animation:none}}`;
const THEME_SURFACE_CSS = `.corti-minimap,.corti-skills,.corti-menu{background:var(--mc-viewer-ui-bg);border-color:var(--mc-viewer-ui-border);color:var(--mc-viewer-ui-text)}.corti-night-vision-toggle,.corti-sound-toggle,.corti-inventory-toggle{border-color:var(--mc-viewer-ui-border);color:var(--mc-viewer-ui-text)}`;
const SKILL_TONE_CSS = `.corti-cast[data-phase="succeeded"][data-tone="healing"]{border-color:#91efae;background:linear-gradient(125deg,#102a24f0,#24503bee 65%,#142a37ee)}.corti-cast[data-phase="succeeded"][data-tone="healing"] .corti-cast-line{background:#91efae}.corti-cast[data-phase="succeeded"][data-tone="frost"]{border-color:#88e5ff;background:linear-gradient(125deg,#102b3af0,#265068ee 65%,#142a37ee)}.corti-cast[data-phase="succeeded"][data-tone="frost"] .corti-cast-line{background:#88e5ff}.corti-cast[data-phase="succeeded"][data-tone="fire"]{border-color:#ffad6e;background:linear-gradient(125deg,#351b1cf0,#63352aee 65%,#142a37ee)}.corti-cast[data-phase="succeeded"][data-tone="fire"] .corti-cast-line{background:#ffad6e}.corti-cast[data-phase="succeeded"][data-tone="movement"]{border-color:#96e1df;background:linear-gradient(125deg,#102b30f0,#275256ee 65%,#142a37ee)}.corti-cast[data-phase="succeeded"][data-tone="movement"] .corti-cast-line{background:#96e1df}`;
const MAX_CAPTURE_SESSIONS = 1;
const CAPTURE_SESSION_MS = 60_000;
const VIEWER_DRAIN_GRACE_MS = 500;
type ViewerEntity = mineflayer.Bot['entity'];

interface WorldView {
  lastPos: Vec3;
  init(position: unknown): Promise<void>;
  loadChunk(position: unknown): Promise<void>;
  updatePosition(position: unknown): Promise<void>;
  unloadChunk(position: unknown): void;
  listenToBot(bot: mineflayer.Bot): void;
  removeListenersFromBot(bot: mineflayer.Bot): void;
}

export interface ModernViewerHandle {
  url: string;
  resources: Omit<ViewerAssetSelection,'directory'>;
  agentViews: AgentViewGallery;
  publishBuildings(buildings?: readonly GodViewBuildingEntry[]): void;
  showcaseBuilding(event: GodViewShowcaseEvent): void;
  close(): Promise<void>;
}

export interface ModernViewerOptions {
  port: number;
  /** 0 or omitted: no audience connection cap. Captures use their own lane. */
  maxSessions?: number;
  assetsDir: string;
  /** Defaults to this package's bundled materials, so an old configured cache cannot disable a supported picture. */
  fallbackAssetsDir?: string;
  speakerName?: string;
  speechSourceId?: string;
  svcViewerAudio?: import('./svc-viewer-audio.ts').SvcViewerAudio;
  /** Current connection's explicitly shareable join information. */
  serverJoin?: () => ViewerServerJoin | null;
  relay?: ViewerRelay;
  remoteTextures?: boolean;
  localPlayerSkin?: LocalPlayerSkin | null;
    serverProtocol?: import('./viewer-extension.ts').ViewerServerProtocol;
  agentMana?: () => ViewerSkills['mana'] | undefined;
  buildingDiff?: () => Promise<Awaited<ReturnType<typeof import('./viewer-blueprint-diff.ts').liveBlueprintDiff>>>;
  buildingCatalog?: () => readonly GodViewBuildingEntry[];
}

const PAGE = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>联机版我的世界</title><link rel="stylesheet" href="/viewer.css"></head><body data-view-mode="__VIEW_MODE__">
<div class="boot" aria-live="polite">正在载入世界画面…</div>
<nav class="corti-view-switch" aria-label="切换观察视角"><a href="/" data-view="first">第一人称</a><a href="/third/" data-view="third">第三人称</a><a href="/3dview/" data-view="3dview">3D观战</a><a href="/godview/" data-view="godview">上帝视角</a></nav>
<div class="viewer-hud"><div class="viewer-help"></div><div class="viewer-motion"></div><div class="viewer-held"></div><div class="viewer-hotbar"></div></div>
<div class="corti-crosshair" aria-hidden="true"></div>
<div class="corti-status-vignette" id="corti-status-vignette" aria-hidden="true"></div>
<div class="corti-survival" id="corti-survival" aria-label="Minecraft 生存状态">
  <div class="corti-armor" data-corti-armor></div>
  <div class="corti-vitals"><div data-corti-hearts></div><div class="corti-mana-vital" data-corti-mana-vital><span data-corti-mana-label>✦ 魔力 --/--</span><span class="corti-mana-vital-track"><span data-corti-mana-fill></span></span></div><div class="corti-air" data-corti-air></div><div data-corti-food></div></div>
  <div class="corti-level" data-corti-level></div>
  <div class="corti-xp"><div class="corti-xp-fill" data-corti-xp></div></div>
  <div class="corti-hotbar"><div class="corti-offhand corti-slot" data-corti-offhand title="副手"></div><div class="corti-hotbar-selection" data-corti-selection></div><div class="corti-hotbar-slots" data-corti-slots></div></div>
</div>
<div class="camera-follow-status" id="camera-follow-status" hidden><span>镜头跟随 <strong id="camera-follow-name"></strong></span><button type="button" id="camera-follow-return">返回</button></div>
<div class="ground-click-ping" id="ground-click-ping" hidden></div>
<section class="corti-cast" id="corti-cast" aria-label="施法提示" aria-live="polite" hidden><div class="corti-cast-sigil" aria-hidden="true">✦</div><div class="corti-cast-copy"><small data-cast-phase></small><strong data-cast-name></strong><span data-cast-detail></span></div><div class="corti-cast-line" aria-hidden="true"></div></section>
<div class="skill-cue" id="skill-cue" hidden><small data-skill-cue-source></small><strong data-skill-cue-title></strong><span data-skill-cue-evidence></span></div>
<div class="corti-event-feed" id="corti-event-feed" aria-label="游戏消息" aria-live="polite"></div>
<div class="corti-combat-floats" id="corti-combat-floats" aria-hidden="true"></div>
<canvas class="corti-tactical-canvas" id="corti-tactical-canvas" aria-hidden="true"></canvas><div class="corti-tactical-legend" id="corti-tactical-legend" aria-label="当前行动" hidden></div>
<div class="corti-presentation-toasts" id="corti-presentation-toasts" aria-live="polite"></div>
<aside class="corti-effects" id="corti-effects" aria-label="状态效果"></aside>
<aside class="corti-scoreboard" id="corti-scoreboard" aria-label="计分板" hidden></aside>
<div class="corti-boss-bars" id="corti-boss-bars" aria-label="Boss 血条"></div>
<div class="corti-game-title" id="corti-game-title" aria-live="assertive" hidden><strong data-game-title></strong><span data-game-subtitle></span></div>
<div class="corti-actionbar" id="corti-actionbar" aria-live="polite" hidden></div>
<iframe class="corti-speech-bubble" id="corti-speech-bubble" title="主播语音气泡" aria-label="主播语音气泡" hidden></iframe>
<aside class="corti-minimap" id="corti-minimap" aria-label="附近地形"><canvas width="200" height="200"></canvas><div class="corti-map-caption" data-map-caption></div></aside>
<aside class="corti-skills" id="corti-skills" aria-label="技能状态"><header><strong>技能</strong><span data-mana></span></header><div class="corti-mana-bar"><span data-mana-fill></span></div><div data-skill-list></div><div data-ability-list></div><small data-skill-status></small></aside>
<button type="button" class="corti-sound-toggle" id="corti-sound-toggle" aria-label="切换游戏音效">音效 待激活</button>
<button type="button" class="corti-night-vision-toggle" id="corti-night-vision-toggle" aria-label="切换夜视模式">夜视 自动</button>
<button type="button" class="corti-inventory-toggle" id="corti-inventory-toggle" aria-label="打开背包">背包 <kbd>E</kbd></button>
<section class="corti-menu" id="corti-menu" aria-label="物品界面" hidden><header><strong data-menu-title></strong><span data-menu-source></span><button type="button" data-menu-close aria-label="关闭物品界面">×</button></header><div data-menu-body></div></section>
<div class="dungeon-hover-card" id="dungeon-hover-card" hidden><span id="dungeon-hover-icon"></span><strong id="dungeon-hover-title"></strong><small id="dungeon-hover-subtitle"></small><em id="dungeon-hover-action"></em></div>
<div class="entity-context-menu" id="entity-context-menu" hidden><header><strong data-context-title></strong><small data-context-subtitle></small></header><div data-context-summary></div><div data-context-actions></div></div>
<aside class="entity-detail-card" id="entity-detail-card" hidden><button type="button" data-detail-close>关闭</button><h2 id="entity-detail-title" data-detail-title></h2><p data-detail-subtitle></p><div data-detail-rows></div></aside>
<script type="module" src="/index.js"></script><script src="/speech-bubble.js" defer></script><script src="/server-screen.js" defer></script></body></html>`;

const CSS = `html,body{width:100%;height:100%;margin:0;overflow:hidden;background:#080d12;color:#f3f5f6;font:14px/1.4 system-ui,sans-serif}
canvas{position:absolute;inset:0;width:100%;height:100%;display:block}.boot{position:fixed;inset:0;z-index:5;display:grid;place-items:center;text-align:center;background:#080d12;color:#e6eeee;pointer-events:none}.boot.is-compact{inset:auto 12px 12px auto;display:block;padding:6px 9px;border-radius:6px;background:#101923dd}.boot.is-error{pointer-events:auto;color:#ffbdad}.viewer-hud{display:none}.corti-crosshair{position:fixed;z-index:3;top:50%;left:50%;width:30px;height:30px;transform:translate(-50%,-50%);background:url('/textures/gui/sprites/hud/crosshair.png') center/30px 30px no-repeat;image-rendering:pixelated;pointer-events:none}.corti-survival{position:fixed;z-index:3;bottom:8px;left:50%;width:364px;transform:translateX(-50%);pointer-events:none;image-rendering:pixelated;filter:drop-shadow(0 2px 2px #0009)}.corti-armor,.corti-air{height:18px;display:flex;gap:0}.corti-armor:empty,.corti-air:empty{display:none}.corti-vitals{height:20px;display:flex;justify-content:space-between}.corti-vitals>div{display:flex;flex-direction:row}.corti-vitals>div:last-child{flex-direction:row-reverse}.corti-icon{width:16px;height:18px;flex:none;background-position:left top;background-repeat:no-repeat;background-size:18px 18px}.corti-xp{position:relative;width:364px;height:10px;margin:2px 0 5px;background:url('/textures/gui/sprites/hud/experience_bar_background.png') left top/364px 10px no-repeat}.corti-xp-fill{height:10px;background:url('/textures/gui/sprites/hud/experience_bar_progress.png') left top/364px 10px no-repeat}.corti-level{position:absolute;bottom:59px;left:50%;transform:translateX(-50%);font:bold 20px/20px monospace;color:#80ff20;text-shadow:2px 2px #163500,-2px 2px #163500,2px -2px #163500,-2px -2px #163500;white-space:nowrap}.corti-level:empty{display:none}.corti-hotbar{position:relative;width:364px;height:44px;background:url('/textures/gui/sprites/hud/hotbar.png') center/364px 44px no-repeat}.corti-hotbar-selection{position:absolute;top:-2px;left:4px;width:48px;height:46px;background:url('/textures/gui/sprites/hud/hotbar_selection.png') center/48px 46px no-repeat}.corti-hotbar-slots{position:absolute;top:5px;left:8px;display:flex}.corti-slot{position:relative;width:40px;height:36px}.corti-slot img{position:absolute;top:2px;left:4px;width:32px;height:32px;object-fit:contain;image-rendering:pixelated}.corti-slot-count{position:absolute;right:0;bottom:-2px;color:#fff;font:bold 17px/18px monospace;text-shadow:2px 2px #222,-1px -1px #222}.corti-slot[title]{cursor:default}body>[hidden]{display:none!important}`;

const HUD_CSS = `.corti-item-fallback{position:absolute;inset:5px 2px 2px;display:grid;place-items:center;color:#eee;font:bold 11px/1 sans-serif;text-shadow:1px 1px #111}`;

const DURABILITY_CSS = `.corti-durability{position:absolute;z-index:2;left:5px;bottom:0;width:30px;height:4px;box-sizing:border-box;border:1px solid #111;background:#111;pointer-events:none}.corti-durability>span{display:block;height:2px}.corti-menu-slot .corti-durability{left:4px;bottom:1px;width:28px}`;

const ENCHANT_CSS = `.corti-enchant-glint{position:absolute;top:2px;z-index:1;width:32px;height:32px;pointer-events:none;image-rendering:pixelated;mask-position:center;mask-size:contain;mask-repeat:no-repeat;background:linear-gradient(110deg,#8a63ca66 0%,#8a63ca66 34%,#e2c0ffb8 46%,#a9daffcc 52%,#8254bf70 62%,#8a63ca66 100%);background-size:230% 100%;mix-blend-mode:screen;animation:corti-enchant-shine 2.4s linear infinite}.corti-enchanted-outline{box-shadow:inset 0 0 6px #ad7cffb0}@keyframes corti-enchant-shine{from{background-position:100% 0}to{background-position:-120% 0}}@media(prefers-reduced-motion:reduce){.corti-enchant-glint{animation:none;background-position:50% 0}}`;

const PANELS_CSS = `.corti-minimap,.corti-skills,.corti-inventory-toggle,.corti-menu{position:fixed;z-index:8;box-sizing:border-box}.corti-minimap{top:14px;left:14px;width:220px;padding:9px;background:#11242cdb;border:1px solid #b0ccb5a8;border-radius:9px;box-shadow:0 4px 20px #0007;pointer-events:none}.corti-minimap canvas{position:static;width:200px;height:200px;image-rendering:pixelated;border:1px solid #9eb9ad7a;background:#334746}.corti-map-caption{margin-top:4px;text-align:center;color:#f1f4de;font:12px/1.3 monospace;text-shadow:1px 1px #000}.corti-skills{top:14px;right:14px;width:220px;max-height:min(280px,40vh);overflow:auto;padding:10px;background:#11242cdb;border:1px solid #b0ccb5a8;border-radius:9px;box-shadow:0 4px 20px #0007;pointer-events:none}.corti-skills header{display:flex;justify-content:space-between;gap:8px;font-weight:700}.corti-skills [data-mana]{color:#a8e1ff}.corti-skills [data-skill-list]{display:grid;grid-template-columns:1fr 1fr;gap:4px 8px;margin-top:7px}.corti-skill{font-size:12px}.corti-skill strong{font:700 12px/1.3 monospace;color:#e6f7d4}.corti-skill-bar{height:3px;margin-top:2px;background:#44545d}.corti-skill-bar span{display:block;height:100%;background:#9bd47d}.corti-skills [data-skill-status]{display:block;margin-top:7px;color:#aebfc1;font-size:11px}.corti-inventory-toggle{right:14px;bottom:14px;padding:6px 10px;background:#1a2f36dd;color:#f0f5ed;border:1px solid #aec3b4;border-radius:7px;font:13px system-ui;cursor:pointer}.corti-inventory-toggle kbd{font:11px monospace;opacity:.8}.corti-menu{top:50%;left:50%;max-width:calc(100vw - 16px);max-height:calc(100vh - 16px);transform:translate(-50%,-50%);overflow:auto;padding:8px;background:#14242cec;border:1px solid #b8c8bb;border-radius:8px;box-shadow:0 10px 45px #000b;pointer-events:auto}.corti-menu[hidden]{display:none}.corti-menu header{display:flex;align-items:center;gap:10px;min-height:25px;margin-bottom:5px;color:#f8f8ed}.corti-menu header strong{flex:1}.corti-menu header span{font:11px/1.2 sans-serif;color:#a9bfc1}.corti-menu header button{padding:0 5px;background:none;color:#fff;border:0;font:22px/1 sans-serif;cursor:pointer}.corti-menu-body{position:relative;image-rendering:pixelated}.corti-menu-vanilla{width:352px;height:332px;background-position:left top;background-size:512px 512px;background-repeat:no-repeat}.corti-menu-slot{position:absolute;width:36px;height:36px;box-sizing:border-box}.corti-menu-slot img{position:absolute;top:2px;left:2px;width:32px;height:32px;image-rendering:pixelated}.corti-menu-slot small{position:absolute;right:0;bottom:0;color:#fff;font:700 15px/1 monospace;text-shadow:1px 1px #111,-1px -1px #111}.corti-menu-slot .corti-item-fallback{inset:3px;font-size:11px}.corti-menu-progress{position:absolute;overflow:hidden;background-repeat:no-repeat;background-position:left top;image-rendering:pixelated}.corti-menu-progress span{display:block;height:100%;background-repeat:no-repeat;background-position:left top;background-size:100% 100%}.corti-menu-generic{min-width:352px;padding:8px 8px 14px;background:#c6c6c6;color:#333}.corti-menu-generic h3{margin:0 0 6px;font-size:12px}.corti-menu-grid{display:grid;grid-template-columns:repeat(9,36px);gap:0}.corti-menu-grid .corti-menu-slot{position:relative;background:#8b8b8b;box-shadow:inset 2px 2px #383838,inset -2px -2px #eee}.corti-menu-generic .corti-menu-section{margin-top:13px}.corti-menu-note{padding:9px;color:#293835;font-size:12px}@media(max-width:720px){.corti-minimap{width:150px;padding:5px}.corti-minimap canvas{width:138px;height:138px}.corti-skills{width:155px;padding:6px}.corti-skills [data-skill-list]{grid-template-columns:1fr}.corti-menu{zoom:.8}}`;

const ABILITY_CSS = `.corti-skills{max-height:min(600px,75vh);pointer-events:auto}.corti-skills [data-ability-list]{display:grid;gap:3px;margin-top:8px;padding-top:7px;border-top:1px solid #849e9866}.corti-ability{display:flex;justify-content:space-between;gap:6px;color:#e3e8d9;font:11px/1.3 sans-serif}.corti-ability small{color:#b9d5e2;font:11px/1.3 monospace;white-space:nowrap}.corti-night-vision-toggle,.corti-sound-toggle{position:fixed;z-index:8;left:14px;padding:6px 10px;background:#1a2f36dd;color:#f0f5ed;border:1px solid #aec3b4;border-radius:7px;font:13px system-ui;cursor:pointer}.corti-night-vision-toggle{bottom:14px}.corti-night-vision-toggle[data-active="true"],.corti-sound-toggle[data-active="true"]{border-color:#c6e7a9;color:#eaffd6;background:#2a493bdd}.corti-sound-toggle{bottom:55px}`;
const ABILITY_ICON_CSS = `.corti-vitals{position:relative;height:34px}.corti-mana-vital{position:absolute;left:0;top:18px;width:174px;height:16px;display:flex;align-items:center;gap:5px;color:#d3efff;font:700 10px/1 monospace;text-shadow:1px 1px #081824;white-space:nowrap}.corti-mana-vital-track{flex:1;height:7px;border:1px solid #89c5ec;border-radius:4px;background:#102d4b;overflow:hidden}.corti-mana-vital-track>span{display:block;width:0;height:100%;background:linear-gradient(90deg,#3371d2,#91e7ff);box-shadow:0 0 7px #87dafa;transition:width .35s ease}.corti-skills [data-ability-list]{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:6px;margin-top:8px;padding-top:8px}.corti-ability{position:relative;display:grid;place-items:center;aspect-ratio:1;min-width:0;overflow:hidden;border:2px solid #6185a3;border-radius:7px;background:linear-gradient(150deg,#365069,#162932);box-shadow:inset 0 0 9px #7ec8fd44,0 2px 5px #0009}.corti-ability img{width:80%;height:80%;object-fit:contain;image-rendering:pixelated;filter:drop-shadow(0 1px 2px #000)}.corti-ability[data-state="ready"]{border-color:#b8eaff;box-shadow:0 0 12px #6dd9ff99,inset 0 0 10px #aaeaff55}.corti-ability[data-state="cooldown"] img,.corti-ability[data-state="mana"] img,.corti-ability[data-state="unknown"] img{filter:grayscale(.85) brightness(.65)}.corti-ability[data-state="cooldown"] .corti-ability-mask{position:absolute;inset:0;background:conic-gradient(#07131ed9 var(--corti-cooldown-angle),transparent 0);pointer-events:none}.corti-ability-overlay{position:absolute;inset:0;display:grid;place-items:center;color:#fff;font:900 15px/1 monospace;text-shadow:0 1px 3px #000,0 0 7px #000;pointer-events:none}.corti-ability[data-state="mana"] .corti-ability-overlay{color:#ffb0ad;font-size:25px}.corti-ability-name{position:absolute;left:0;right:0;bottom:0;overflow:hidden;padding:1px 1px;background:#07151bbb;color:#eef8ff;text-align:center;text-overflow:ellipsis;white-space:nowrap;font:700 9px/1.2 system-ui;text-shadow:1px 1px #000}.corti-ability-glyph{color:#d4eaff;font:800 20px/1 system-ui;text-shadow:0 0 8px #91bff7}@media(max-width:720px){.corti-skills [data-ability-list]{grid-template-columns:repeat(3,minmax(0,1fr));gap:4px}.corti-ability-name{font-size:8px}}@media(max-width:420px){.corti-skills [data-ability-list]{grid-template-columns:repeat(2,minmax(0,1fr))}}`;
const ABILITY_LAYOUT_CSS = `
.corti-vitals{display:grid;grid-template-columns:160px 44px 160px;grid-template-rows:minmax(18px,1fr) 18px;min-height:36px}
.corti-vitals.corti-has-air{grid-template-rows:minmax(18px,1fr) 18px 18px}
.corti-vitals>[data-corti-hearts]{grid-column:1;grid-row:1/-1;align-self:end}
.corti-vitals>div.corti-mana-vital{position:static;grid-column:3;grid-row:1;width:160px;height:18px;justify-self:end;align-self:end;flex-direction:row}
.corti-vitals>[data-corti-air],.corti-vitals>[data-corti-food]{grid-column:3;justify-self:end;align-self:end;flex-direction:row-reverse}
.corti-vitals>[data-corti-food]{grid-row:2}
.corti-vitals.corti-has-air>[data-corti-air]{grid-row:2}
.corti-vitals.corti-has-air>[data-corti-food]{grid-row:3}
.corti-level{bottom:61px;z-index:1}
.corti-skills{top:auto;right:14px;bottom:72px;max-height:min(600px,calc(80vh - 144px))}
.corti-effects{top:56px;bottom:auto;max-height:20vh}
.corti-skills header{align-items:center}.corti-skills header strong{flex:none;white-space:nowrap}
@media(max-width:800px){.corti-effects{top:100px}.corti-skills{max-height:min(600px,calc(80vh - 188px))}}
@media(max-width:720px){.corti-skills header{gap:3px;font-size:11px}.corti-skills [data-mana]{font-size:11px}}
`;

const CAST_CSS = `.corti-cast{position:fixed;z-index:9;top:16%;left:50%;width:min(440px,calc(100vw - 28px));min-height:112px;box-sizing:border-box;transform:translateX(-50%);display:flex;align-items:center;gap:18px;padding:16px 22px;color:#f9f5ff;background:linear-gradient(125deg,#14132bf0,#30264aee 65%,#142a37ee);border:2px solid #d3b2ef;border-radius:15px;box-shadow:0 9px 35px #000d,inset 0 0 25px #b69afa26;pointer-events:none;overflow:hidden;animation:corti-cast-enter .32s ease-out}.corti-cast[hidden]{display:none}.corti-cast[data-phase="succeeded"]{border-color:#c8e7bb}.corti-cast[data-phase="failed"]{border-color:#edaaaf}.corti-cast-sigil{display:grid;place-items:center;flex:none;width:66px;height:66px;border:2px solid #d7b9f0;border-radius:50%;box-shadow:0 0 17px #bf8ff688,inset 0 0 15px #bf8ff644;color:#f4d9ff;font-size:29px;text-shadow:0 0 11px #cba6fa;animation:corti-cast-orbit 8s linear infinite}.corti-cast[data-phase="succeeded"] .corti-cast-sigil{border-color:#c4ebc5;box-shadow:0 0 23px #8fe9ad99}.corti-cast[data-phase="failed"] .corti-cast-sigil{border-color:#e5adb1;box-shadow:0 0 17px #f0879088}.corti-cast-copy{display:flex;flex-direction:column;min-width:0;gap:2px}.corti-cast-copy small{font:700 14px/1.3 system-ui;letter-spacing:.14em;color:#e8d2ff}.corti-cast-copy strong{font:800 32px/1.2 system-ui;letter-spacing:.1em;text-shadow:0 0 13px #c9a8e299}.corti-cast-copy span{font:13px/1.4 system-ui;color:#e6e1f0}.corti-cast-line{position:absolute;bottom:0;left:0;width:100%;height:4px;background:linear-gradient(90deg,#b998ed,#f5d4ff,#a5d8ed);transform-origin:left;animation:corti-cast-line 5s linear both}.corti-cast[data-phase="succeeded"] .corti-cast-line{background:#b9ecc0;animation-duration:4s}.corti-cast[data-phase="failed"] .corti-cast-line{background:#e7afb4;animation-duration:4s}@keyframes corti-cast-enter{from{opacity:0;transform:translate(-50%,-12px) scale(.96)}to{opacity:1;transform:translate(-50%,0) scale(1)}}@keyframes corti-cast-orbit{to{transform:rotate(360deg)}}@keyframes corti-cast-line{from{transform:scaleX(1)}to{transform:scaleX(0)}}@media(max-width:720px){.corti-cast{top:12%;width:min(310px,calc(100vw - 20px));min-height:82px;padding:10px 14px;gap:11px}.corti-cast-sigil{width:48px;height:48px;font-size:22px}.corti-cast-copy strong{font-size:24px}}@media(prefers-reduced-motion:reduce){.corti-cast,.corti-cast-sigil,.corti-cast-line{animation:none}}`;

const NOTICE_CSS = `.corti-event-feed{position:fixed;z-index:7;left:14px;bottom:56px;width:min(385px,40vw);display:flex;flex-direction:column;align-items:flex-start;gap:5px;pointer-events:none}.corti-event{max-width:100%;box-sizing:border-box;padding:6px 10px;border-left:3px solid #a5d4e0;border-radius:4px;background:#10242bdc;box-shadow:0 2px 10px #0008;color:#f4f6f3;font:13px/1.45 system-ui;overflow-wrap:anywhere;text-shadow:1px 1px #000b}.corti-event small{margin-right:7px;color:#a9dce7;font-weight:700}.corti-event[data-kind="whisper"]{border-color:#b9a1e8}.corti-event[data-kind="whisper"] small{color:#dcc8ff}.corti-event[data-kind="advancement"]{border-color:#eacb79}.corti-event[data-kind="advancement"] small{color:#f9dfa0}.corti-event[data-kind="death"]{border-color:#e59191}.corti-game-title{position:fixed;z-index:8;top:33%;left:50%;width:min(700px,90vw);transform:translateX(-50%);text-align:center;color:#fff5e9;font:800 clamp(28px,5vw,53px)/1.25 system-ui;text-shadow:0 3px 12px #000,0 0 22px #b8a2ed;pointer-events:none;animation:corti-title-in var(--corti-title-fade-in,.28s) ease-out}.corti-game-title[hidden]{display:none}.corti-game-title[data-kind="death"]{color:#f4a9a9;text-shadow:0 3px 12px #000,0 0 24px #eb6464}body.corti-took-damage:after{content:"";position:fixed;inset:0;z-index:6;pointer-events:none;background:radial-gradient(ellipse at center,transparent 35%,#a92121a0 100%);animation:corti-damage .65s ease-out both}@keyframes corti-title-in{from{opacity:0;transform:translate(-50%,-8px)}to{opacity:1;transform:translate(-50%,0)}}@keyframes corti-damage{from{opacity:.8}to{opacity:0}}@media(max-width:720px){.corti-event-feed{width:min(260px,60vw);bottom:54px}.corti-event{font-size:11px;padding:4px 7px}}@media(prefers-reduced-motion:reduce){.corti-game-title,body.corti-took-damage:after{animation:none}}`;

const EXTRA_FEEDBACK_CSS = `.corti-boss-bars{position:fixed;z-index:7;top:12px;left:50%;transform:translateX(-50%);width:min(360px,36vw);min-width:200px;display:grid;gap:5px;pointer-events:none}.corti-boss-bar{padding:2px 5px 4px;border:1px solid #30243fbd;border-radius:5px;background:#100f22bd;box-shadow:0 2px 8px #0008}.corti-boss-title{display:block;margin-bottom:2px;color:#fff7fa;text-align:center;font:700 12px/1.2 system-ui;text-shadow:1px 1px #000}.corti-boss-track{height:10px;border:1px solid #15101e;border-radius:2px;background:#271e2d;overflow:hidden}.corti-boss-fill{height:100%;background:linear-gradient(#cf8adf,#8d4aa0)}.corti-boss-bar[data-color="pink"] .corti-boss-fill{background:linear-gradient(#f5a5ce,#d76da8)}.corti-boss-bar[data-color="blue"] .corti-boss-fill{background:linear-gradient(#89b7ef,#4e81cb)}.corti-boss-bar[data-color="red"] .corti-boss-fill{background:linear-gradient(#e99496,#b44750)}.corti-boss-bar[data-color="green"] .corti-boss-fill{background:linear-gradient(#a5d893,#5fa45c)}.corti-boss-bar[data-color="yellow"] .corti-boss-fill{background:linear-gradient(#f5df8c,#d6ae47)}.corti-boss-bar[data-color="white"] .corti-boss-fill{background:linear-gradient(#f7f7f5,#bfc8cf)}.corti-game-title strong{display:block;font:inherit}.corti-game-title span{display:block;margin-top:8px;font:600 clamp(16px,2vw,23px)/1.3 system-ui}.corti-actionbar{position:fixed;z-index:7;left:50%;bottom:106px;max-width:min(680px,90vw);transform:translateX(-50%);padding:5px 12px;border-radius:5px;background:#101923ca;color:#fff7dc;text-align:center;font:700 17px/1.3 system-ui;text-shadow:1px 1px #000;pointer-events:none}.corti-actionbar[hidden]{display:none}@media(max-width:720px){.corti-boss-bars{top:8px;min-width:150px}.corti-boss-title{font-size:10px}.corti-actionbar{bottom:101px;font-size:13px}}`;
const ENCHANT_GLOW_CSS = `
.corti-enchanted img{filter:drop-shadow(0 0 2px #b17bff) drop-shadow(0 0 5px #a263e099)}
.corti-enchant-glint{opacity:.85;background-image:url('/textures/1.20.6/misc/enchanted_glint_item.png'),linear-gradient(110deg,#7442bd88 15%,#e4c7ffdd 48%,#8e56d4a8 72%);background-size:64px 64px,230% 100%;background-blend-mode:screen;animation:corti-enchant-pattern 2.8s linear infinite}
@keyframes corti-enchant-pattern{from{background-position:0 0,100% 0}to{background-position:128px -128px,-120% 0}}
@media(prefers-reduced-motion:reduce){.corti-enchant-glint{animation:none}}
`;
const VIEWER_LAYOUT_CSS = `
.corti-view-switch{position:fixed;z-index:9;top:14px;right:14px;display:flex;gap:2px;padding:3px;border:1px solid #b0ccb5a8;border-radius:8px;background:#11242cde;box-shadow:0 4px 20px #0007;opacity:.72;transition:opacity .2s ease}.corti-view-switch:hover,.corti-view-switch:focus-within{opacity:1}.corti-view-switch a{padding:4px 7px;border-radius:5px;color:#dce8e5;font:12px/1.2 system-ui;text-decoration:none;white-space:nowrap}.corti-view-switch a:hover,.corti-view-switch a:focus-visible{background:#ffffff25;outline:none}body[data-view-mode="first"] .corti-view-switch a[data-view="first"],body[data-view-mode="third"] .corti-view-switch a[data-view="third"],body[data-view-mode="3dview"] .corti-view-switch a[data-view="3dview"]{background:#8acbb34d;color:#f5fff6;font-weight:700}body[data-view-mode="third"] .corti-crosshair,body[data-view-mode="3dview"] .corti-crosshair{display:none}.corti-skills{top:56px}
.boot.is-compact:not(.is-error){display:none}
.corti-event-feed{bottom:112px;max-height:min(26vh,170px);overflow:hidden;justify-content:flex-end}
.corti-event{flex:none;max-height:4.4em;overflow:hidden;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:3}
.corti-boss-bars{max-height:min(18vh,110px);overflow:hidden}
.corti-game-title{top:35%;max-height:31vh;overflow:hidden;overflow-wrap:anywhere}
.corti-game-title strong,.corti-game-title span{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden}
.corti-cast:not([hidden]) ~ .corti-game-title,.skill-cue:not([hidden]) ~ .corti-game-title{top:calc(16% + 130px)}
.skill-cue{position:fixed;z-index:8;top:21%;left:50%;width:min(360px,calc(100vw - 32px));box-sizing:border-box;transform:translateX(-50%);display:grid;gap:3px;padding:10px 16px;text-align:center;color:#f8eeff;background:#1b1535ed;border:1px solid #c2a0f1;border-radius:10px;box-shadow:0 8px 28px #000b,0 0 18px #a273df66;pointer-events:none}
.skill-cue[hidden],.corti-cast:not([hidden]) + .skill-cue{display:none}
.skill-cue small{color:#d7bbf5;font:700 12px/1.2 system-ui;letter-spacing:.08em}
.skill-cue strong{font:800 22px/1.2 system-ui;overflow-wrap:anywhere}
.skill-cue span{font:12px/1.35 system-ui;overflow-wrap:anywhere}
.corti-actionbar{bottom:112px;box-sizing:border-box;max-width:min(640px,calc(100vw - 32px));max-height:4.4em;overflow:hidden;overflow-wrap:anywhere}
@media(max-width:720px){.corti-event-feed{width:min(260px,42vw);bottom:120px}.corti-game-title{top:34%;font-size:clamp(25px,6vw,40px)}.corti-cast:not([hidden]) ~ .corti-game-title,.skill-cue:not([hidden]) ~ .corti-game-title{top:calc(12% + 95px)}.corti-actionbar{bottom:108px;width:max-content;max-width:calc(100vw - 24px)}.skill-cue{top:20%}}
@media(max-width:800px){.corti-view-switch{top:58px;right:8px}.corti-skills{top:100px}}
@media(max-height:560px){.corti-event-feed{max-height:22vh}.corti-cast{top:10%;min-height:82px;padding:10px 16px}.corti-cast:not([hidden]) ~ .corti-game-title,.skill-cue:not([hidden]) ~ .corti-game-title{top:calc(10% + 100px)}.corti-game-title{font-size:clamp(26px,4vw,42px)}.corti-game-title span{font-size:16px}.corti-actionbar{font-size:14px}}
`;
const SPEECH_BUBBLE_CSS = `.corti-speech-bubble{position:fixed;z-index:7;left:50%;bottom:150px;width:min(720px,72vw);height:178px;transform:translateX(-50%);border:0;background:transparent;pointer-events:none}@media(max-width:720px){.corti-speech-bubble{bottom:140px;width:calc(100vw - 20px);height:152px}}`;
async function verifiedViewerBundle(root: string, version: string): Promise<Buffer | null> {
  const source = JSON.parse(await readFile(path.join(root, 'public', 'asset-source.json'), 'utf8')) as { minecraftVersion?: string; clientJarSha256?: string };
  const client = JSON.parse(await readFile(path.join(root, 'viewer-client.json'), 'utf8')) as { minecraftVersion?: string; clientJarSha256?: string; browserBundleSha256?: string; mesherSha256?: string };
  if (source.minecraftVersion !== version || client.minecraftVersion !== version ||
      !source.clientJarSha256 || client.clientJarSha256 !== source.clientJarSha256) return null;
  const bundlePath = path.join(root, 'dist', 'modern-viewer.js');
  const bundleInfo = await stat(bundlePath).catch(() => null);
  if (!bundleInfo?.isFile() || bundleInfo.size > MAX_ASSET_BYTES) return null;
  for (const relative of ['public/mesher.js', 'public/mesherWasm.js',
    'public/threeWorker.js', `public/blocksStates/${version}.json`, `public/textures/${version}.png`,
    'render-assets/blockStatesModels.json', 'render-assets/blocksAtlases.json',
    'render-assets/itemsAtlases.json']) {
    if (!(await stat(path.join(root, relative)).catch(() => null))?.isFile()) return null;
  }
  const bundle = await readFile(bundlePath);
  if (bundle.length > MAX_ASSET_BYTES || createHash('sha256').update(bundle).digest('hex') !== client.browserBundleSha256) return null;
  if (client.mesherSha256 && createHash('sha256').update(await readFile(path.join(root, 'public', 'mesher.js'))).digest('hex') !== client.mesherSha256) return null;
  return bundle;
}

type CachedViewerItemEntry = {
  name: unknown;
  type: unknown;
  count: unknown;
  metadata: unknown;
  damage: unknown;
  encoded: ReturnType<typeof viewerItem>;
  encodedAtMs: number;
};
const viewerItemCache = new WeakMap<object, CachedViewerItemEntry>();
const viewerObjectIds = new WeakMap<object, number>();
let nextViewerObjectId = 1;

function viewerObjectTag(value: unknown): string {
  if (!value || typeof value !== 'object') return '';
  let id = viewerObjectIds.get(value);
  if (id === undefined) {
    id = nextViewerObjectId++;
    viewerObjectIds.set(value, id);
  }
  const item = value as { name?: unknown; type?: unknown; count?: unknown; metadata?: unknown; componentMap?: unknown };
  const damage = item.componentMap instanceof Map ? (item.componentMap as Map<string, { data?: unknown }>).get('damage')?.data : undefined;
  return `${id}:${String(item.name ?? '')}:${String(item.type ?? '')}:${String(item.count ?? '')}:${String(item.metadata ?? '')}:${String(damage ?? '')}`;
}

function cachedViewerItem(value: unknown) {
  if (!value || typeof value !== 'object') return null;
  const item = value as Record<string, unknown>;
  const now = Date.now();
  const componentMap = item.componentMap instanceof Map ? item.componentMap as Map<string, { data?: unknown }> : null;
  const damage = componentMap?.get('damage')?.data ?? item.metadata;
  const cached = viewerItemCache.get(item);
  if (cached && now - cached.encodedAtMs < 1_500 &&
    cached.name === item.name && cached.type === item.type &&
    cached.count === item.count && cached.metadata === item.metadata &&
    cached.damage === damage) {
    return cached.encoded;
  }
  const encoded = viewerItem(value, { compact: true });
  if (encoded) {
    viewerItemCache.set(item, {
      name: item.name, type: item.type, count: item.count,
      metadata: item.metadata, damage, encoded, encodedAtMs: now,
    });
  }
  return encoded;
}

export function ownEntity(bot: mineflayer.Bot, remoteTextures = false, localSkin?: Pick<ReturnType<typeof configuredPlayerSkin>,'skinUrl'|'skinModel'|'skinSource'> | null): Record<string, unknown> {
  const entity = bot.entity;
  const uuid = bot._client?.uuid ?? bot.player?.uuid ?? entity.uuid;
  const inventory = bot.inventory as unknown as { slots?: unknown[]; hotbarStart?: number };
  const slots = inventory?.slots ?? [];
  const selected = Math.max(0, Math.min(8, Number(bot.quickBarSlot) || 0));
  const hotbarStart = Number.isInteger(inventory?.hotbarStart) ? inventory.hotbarStart! : 36;
  const equipped = (entity as unknown as { equipment?: unknown[] }).equipment ?? [];
  const equipment = [slots[hotbarStart + selected], slots[45],
    equipped[2], equipped[3], equipped[4], equipped[5]].map(cachedViewerItem);
  return { id: entity.id, name: 'player', type: 'player', pos: entity.position,
    width: entity.width, height: entity.height, ...viewerVehicleState(bot, entity),
    username: bot.username, uuid, isSelf: true, equipment, skinUrl: null, skinModel: null,
    bodyState: viewerBodyState(bot), sleepState: viewerSleepState(bot),
    ...viewerPlayerSkin(bot, bot.username, uuid, remoteTextures),
    ...(localSkin ?? {}),
    burning: Boolean((entity as unknown as { isOnFire?: boolean }).isOnFire) ||
      (Number((entity as unknown as { metadata?: unknown[] }).metadata?.[0]) & 1) !== 0 };
}

const VILLAGER_TYPES = ['desert', 'jungle', 'plains', 'savanna', 'snow', 'swamp', 'taiga'];
const VILLAGER_PROFESSIONS = ['none', 'armorer', 'butcher', 'cartographer', 'cleric', 'farmer', 'fisherman', 'fletcher', 'leatherworker', 'librarian', 'mason', 'nitwit', 'shepherd', 'toolsmith', 'weaponsmith'];
const VILLAGER_LEVELS = ['none', 'stone', 'iron', 'gold', 'emerald', 'diamond'];

function villagerAppearance(value: unknown): Record<string, unknown> | null {
  const visited = new WeakSet<object>();
  const find = (entry: unknown, depth: number): Record<string, unknown> | null => {
    if (!entry || typeof entry !== 'object' || depth > 5 || ArrayBuffer.isView(entry) || visited.has(entry)) return null;
    visited.add(entry);
    if (Array.isArray(entry)) {
      for (const child of entry.slice(0, 64)) { const found = find(child, depth + 1); if (found) return found; }
      return null;
    }
    const data = entry as Record<string, unknown>;
    const keys = Object.fromEntries(Object.entries(data).map(([key, item]) => [key.replaceAll('_', '').toLowerCase(), item]));
    if ('villagertype' in keys && 'villagerprofession' in keys && 'level' in keys) return keys;
    for (const child of Object.values(data).slice(0, 48)) { const found = find(child, depth + 1); if (found) return found; }
    return null;
  };
  const data = find(value, 0);
  if (!data) return null;
  const bounded = (item: unknown, min: number, max: number, fallback: number) => {
    const n = Number(item);
    return Number.isInteger(n) && n >= min && n <= max ? n : fallback;
  };
  const typeId = bounded(data.villagertype, 0, 6, 2);
  const professionId = bounded(data.villagerprofession, 0, 14, 0);
  const levelId = bounded(data.level, 1, 5, 1);
  return { typeId, typeKey: VILLAGER_TYPES[typeId], professionId,
    professionKey: VILLAGER_PROFESSIONS[professionId], levelId, levelKey: VILLAGER_LEVELS[levelId] };
}

export function recordFishingBobberOwner(owners: Map<number, number>,
  packet: { entityId?: unknown; type?: unknown; objectData?: unknown }, bobberTypeId: number | undefined): void {
  const id = packet.entityId;
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0) return;
  // A reused entity ID must not inherit an earlier bobber's line owner.
  owners.delete(id);
  // In Java 1.20.6 spawn_entity, a fishing bobber's objectData is its owner entity ID.
  const owner = packet.objectData;
  if (typeof bobberTypeId === 'number' && Number.isSafeInteger(bobberTypeId) &&
      packet.type === bobberTypeId && typeof owner === 'number' &&
      Number.isSafeInteger(owner) && owner > 0 && owner !== id) owners.set(id, owner);
}

function effectiveEntityPosition(entity: ViewerEntity): ViewerEntity['position'] {
  const mounted = entity as ViewerEntity & {
    vehicle?: (ViewerEntity & { passengers?: ViewerEntity[] }) | null;
  };
  const vehicle = mounted.vehicle;
  if (vehicle && vehicle.isValid !== false && vehicle.position
    && Array.isArray(vehicle.passengers) && vehicle.passengers.some(p => p?.id === entity.id)) {
    return vehicle.position;
  }
  return entity.position;
}

export function viewerEntity(bot: mineflayer.Bot, entity: ViewerEntity,
  fishingBobberOwners?: ReadonlyMap<number, number>, remoteTextures = false, previouslyDowned = false): Record<string, unknown> {
  const record = entity as unknown as Record<string, unknown>;
  const registry = bot.registry?.entitiesByName as Record<string,
    { name?: string; width?: number; height?: number; metadataKeys?: string[] }> | undefined;
  const appearance = villagerAppearance(record.metadata);
  const rawName = typeof record.name === 'string' ? record.name.replace(/^minecraft:/, '').toLowerCase() : '';
  const baseName = rawName && rawName !== 'unknown' ? rawName : appearance ? 'villager' :
    typeof record.type === 'string' && record.type !== 'mob' ? record.type.toLowerCase() : 'unknown';
  // Only verified live damage aggressors with missing/unknown protocol species get
  // a viewer-side visible fallback; ordinary unspawned ghost shells stay 'unknown' and dropped.
  const activeUnknownAggressor = baseName === 'unknown' && isNativeAggressor(bot, entity);
  const name = activeUnknownAggressor ? 'armor_stand' : baseName;
  const dimensions = registry?.[name];
  const ownerEntityId = name === 'fishing_bobber' ? fishingBobberOwners?.get(entity.id) : undefined;
  const identity = observedEntityIdentity(bot, entity);
  const pos = effectiveEntityPosition(entity);
  const username = activeUnknownAggressor
    ? (entity.username || entityCustomName(bot as never, entity as never) || '未知攻击者')
    : entity.username;
  return { id: entity.id, name, type: record.type ?? (activeUnknownAggressor ? 'hostile' : undefined), pos, position: pos,
    width: entity.width || dimensions?.width || 0.6, height: entity.height || dimensions?.height || 1.8,
    headYaw: record.headYaw, ...viewerVehicleState(bot, entity),
    velocity: entity.velocity ? { x: entity.velocity.x, y: entity.velocity.y, z: entity.velocity.z } : undefined,
    username, uuid: entity.uuid, age: record.age,
    bodyState: viewerPeerBodyState(bot, entity.uuid, previouslyDowned, entity.id),
    ...(identity ? { companionKind: identity.kind, companionName: identity.name } : {}),
    ...(name === 'player' ? { skinUrl: null, skinModel: null, ...viewerPlayerSkin(bot, entity.username, entity.uuid, remoteTextures) } : {}),
    metadata: activeUnknownAggressor ? undefined : viewerRenderableMetadata(record.metadata),
    burning: record.isOnFire === true || (Number((record.metadata as unknown[] | undefined)?.[0]) & 1) !== 0,
    equipment: Array.isArray(record.equipment) ? record.equipment.slice(0, 6).map(cachedViewerItem) : undefined,
    ...(ownerEntityId !== undefined ? { ownerEntityId } : {}),
    ...(name === 'villager' && appearance ? { villagerAppearance: appearance } : {}),
    ...(name === 'sheep' ? { sheepAppearance: viewerSheepAppearance(record.metadata,
      registry?.sheep?.metadataKeys) } : {}) };
}

function chunkWorldConfig(bot: mineflayer.Bot, x: number, z: number): { minY: number; worldHeight: number } {
  const world = bot.world as typeof bot.world & { getColumn?: (x: number, z: number) => unknown };
  let column: { minY?: number; worldHeight?: number } | undefined;
  try { column = world.getColumn?.(x / 16, z / 16) as typeof column; } catch { /* use dimension bounds */ }
  const game = bot.game as { minY?: number; height?: number; dimension?: string };
  const overworld = !game?.dimension || game.dimension === 'minecraft:overworld' || game.dimension === 'overworld';
  const minY = Number.isInteger(column?.minY) ? column!.minY! :
    Number.isInteger(game?.minY) ? game.minY! : overworld ? -64 : 0;
  const worldHeight = Number.isInteger(column?.worldHeight) && column!.worldHeight! > 0 ? column!.worldHeight! :
    Number.isInteger(game?.height) && game.height! > 0 ? game.height! : overworld ? 384 : 256;
  return { minY, worldHeight };
}

function diggingShape(block: { shapes?: number[][] }): { position: { x: number; y: number; z: number }; width: number; height: number; depth: number } {
  const shapes = Array.isArray(block.shapes) ? block.shapes.filter((shape) =>
    Array.isArray(shape) && shape.length === 6 && shape.every(Number.isFinite)) : [];
  if (!shapes.length) return { position: { x: 0.5, y: 0.5, z: 0.5 }, width: 1, height: 1, depth: 1 };
  const min = [0, 1, 2].map((axis) => Math.min(...shapes.map((shape) => shape[axis])));
  const max = [3, 4, 5].map((axis) => Math.max(...shapes.map((shape) => shape[axis])));
  return { position: { x: (min[0] + max[0]) / 2, y: (min[1] + max[1]) / 2,
    z: (min[2] + max[2]) / 2 }, width: max[0] - min[0], height: max[1] - min[1], depth: max[2] - min[2] };
}

function entityAttribute(entity: Record<string, unknown>, suffix: string): number | null {
  const attrs = entity.attributes as Record<string, { value?: number; modifiers?: Array<{ amount?: number; operation?: number }> }> | undefined;
  const match = Object.entries(attrs ?? {}).find(([name]) => name === suffix || name.endsWith(`.${suffix}`) || name.endsWith(`:${suffix}`));
  if (!match || !Number.isFinite(match[1].value)) return null;
  const base = match[1].value!;
  const modifiers = match[1].modifiers ?? [];
  let value = base;
  for (const modifier of modifiers) if (modifier.operation === 0) value += Number(modifier.amount) || 0;
  for (const modifier of modifiers) if (modifier.operation === 1) value += base * (Number(modifier.amount) || 0);
  for (const modifier of modifiers) if (modifier.operation === 2) value *= 1 + (Number(modifier.amount) || 0);
  return value;
}

function equipmentArmor(equipment: unknown[]): number {
  const points: Record<string, [number, number, number, number]> = {
    leather: [1, 2, 3, 1], golden: [1, 3, 5, 2], chainmail: [1, 4, 5, 2],
    iron: [2, 5, 6, 2], diamond: [3, 6, 8, 3], netherite: [3, 6, 8, 3],
  };
  return equipment.slice(2, 6).reduce<number>((total, item, slot) => {
    const name = (item as { name?: string } | null)?.name ?? '';
    if (name === 'turtle_helmet') return total + 2;
    const material = Object.keys(points).find((prefix) => name.startsWith(`${prefix}_`));
    return total + (material ? points[material][slot] : 0);
  }, 0);
}

function avatarState(bot: mineflayer.Bot, sequence: number, shieldRaised = false, remoteTextures = false, localSkin?: Pick<ReturnType<typeof configuredPlayerSkin>,'skinUrl'|'skinModel'|'skinSource'> | null, shieldHand: 'mainhand' | 'offhand' = 'offhand'): Record<string, unknown> {
  const entity = bot.entity as unknown as Record<string, unknown>;
  const velocity = entity.velocity as { x?: number; y?: number; z?: number } | undefined;
  const speed = Math.hypot(Number(velocity?.x) || 0, Number(velocity?.z) || 0);
  const inventory = (bot.inventory ?? {}) as unknown as { slots?: unknown[]; hotbarStart?: number };
  const slots = inventory.slots ?? [];
  const start = Number.isInteger(inventory.hotbarStart) ? inventory.hotbarStart! : 36;
  const selected = Math.max(0, Math.min(8, Number(bot.quickBarSlot) || 0));
  const equipment = Array.isArray(entity.equipment) ? entity.equipment : [];
  const experience = bot.experience as { level?: number | null; progress?: number | null } | undefined;
  const playerMetadataKeys = (bot.registry?.entitiesByName as Record<string,
    { metadataKeys?: string[] }> | undefined)?.player?.metadataKeys;
  const rawHealth = Number(bot.health);
  const rawFood = Number(bot.food);
  const oxygen = Number((bot as mineflayer.Bot & { oxygenLevel?: number }).oxygenLevel);
  const sprinting = bot.controlState?.sprint === true;
  const sneaking = bot.controlState?.sneak === true;
  const footing = footingFromBot(bot);
  const surface = footing.kind === 'support' && footing.at
    ? bot.blockAt(new Vec3(footing.at.x, footing.at.y, footing.at.z))
    : footing.kind === 'fluid' ? bot.blockAt(bot.entity.position) : null;
  const foodRegistry = (bot.registry as unknown as { foodsByName?: Record<string, unknown> }).foodsByName;
  const held = bot.heldItem as unknown as { name?: string; components?: Array<{ type?: string }> } | null;
  const usingItem = bot.usingHeldItem === true || (Number((entity.metadata as unknown[] | undefined)?.[8]) & 1) !== 0;
  const shieldItem = shieldHand === 'offhand' ? bot.inventory?.slots?.[45] : bot.heldItem;
  const blocking = shieldRaised && usingItem && rawHealth > 0 && shieldItem?.name === 'shield';
  return {
    seq: sequence, sequence, capturedAt: Date.now(), entity: ownEntity(bot, remoteTextures, localSkin),
    movementState: viewerMovementState(speed, sprinting, sneaking),
    horizontalSpeed: speed,
    verticalSpeed: Number(velocity?.y) || 0,
    velocity: { x: Number(velocity?.x) || 0, y: Number(velocity?.y) || 0, z: Number(velocity?.z) || 0 },
    onGround: entity.onGround === true, inWater: entity.isInWater === true, shieldRaised: blocking,
    shieldHand: blocking ? shieldHand : null,
    burning: entity.isOnFire === true || (Number((entity.metadata as unknown[] | undefined)?.[0]) & 1) !== 0,
    usingHeldItem: bot.usingHeldItem === true || (Number((entity.metadata as unknown[] | undefined)?.[8]) & 1) !== 0,
    usingOffhand: blocking ? shieldHand === 'offhand' : (Number((entity.metadata as unknown[] | undefined)?.[8]) & 2) !== 0,
    heldItemEdible: !!(held?.name && foodRegistry?.[held.name.replace(/^minecraft:/, '')]) ||
      (held?.components?.some(component => component.type?.replace(/^minecraft:/, '') === 'food') ?? false),
    surfaceBlock: surface ? { name: surface.name, stateId: surface.stateId } : null,
    inLava: entity.isInLava === true, sprinting,
    sneaking, quickBarSlot: selected,
    health: Number.isFinite(rawHealth) ? rawHealth : null,
    maxHealth: Math.max(1, entityAttribute(entity, 'max_health') ?? 20, Number.isFinite(rawHealth) ? rawHealth : 0),
    absorption: viewerPlayerAbsorption(entity.metadata, playerMetadataKeys),
    food: Number.isFinite(rawFood) ? rawFood : null,
    armor: Math.max(0, Math.min(20, entityAttribute(entity, 'armor') ?? equipmentArmor(equipment))),
    oxygen: Number.isFinite(oxygen) ? Math.max(0, Math.min(20, oxygen)) : null,
    experienceLevel: Number.isFinite(experience?.level) ? experience!.level : null,
    experienceProgress: Number.isFinite(experience?.progress) ? experience!.progress : null,
    offhand: cachedViewerItem(slots[45]),
    equipment: equipment.slice(0, 6).map(cachedViewerItem),
    hotbar: Array.from({ length: 9 }, (_, index) => ({
      index, slot: start + index, selected: index === selected, item: cachedViewerItem(slots[start + index]),
    })),
    inventory: slots.slice(0, 64).map(cachedViewerItem),
  };
}

/** Local read-only preview cues never open a game container. */
export function observeViewerInventoryPreview(
  bot: EventEmitter & { currentWindow?: unknown },
  publish: (event: { open: boolean; ttlMs: number; source: 'idle' }) => void,
): () => void {
  let open = false;
  const release = () => {
    if (!open) return;
    open = false;
    publish({ open: false, ttlMs: 2_400, source: 'idle' });
  };
  const preview = (event: unknown) => {
    if (!event || typeof event !== 'object' || !('open' in event) || typeof event.open !== 'boolean') return;
    if (!event.open || bot.currentWindow) { release(); return; }
    open = true;
    publish({ open: true, ttlMs: 2_400, source: 'idle' });
  };
  bot.on('viewer_inventory_preview', preview);
  for (const event of ['windowOpen', 'end', 'death', 'respawn']) bot.on(event, release);
  return () => {
    release();
    bot.off('viewer_inventory_preview', preview);
    for (const event of ['windowOpen', 'end', 'death', 'respawn']) bot.off(event, release);
  };
}

export async function startModernViewer(bot: mineflayer.Bot, options: ModernViewerOptions): Promise<ModernViewerHandle> {
  options={...options,remoteTextures:options.remoteTextures!==false};
  const localSkin = options.localPlayerSkin ? configuredPlayerSkin(options.localPlayerSkin) : null;
  const ownSkin = localSkin ? { skinUrl: localSkin.skinUrl, skinModel: localSkin.skinModel, skinSource: localSkin.skinSource } : null;
  observeStatusEffects(bot);
  let assetsRoot=path.resolve(options.assetsDir);
  let selected:ViewerAssetSelection;
  try{selected=await selectViewerAssets(assetsRoot,bot.version);}
  catch(error){
    const bundled=path.resolve(options.fallbackAssetsDir??fileURLToPath(new URL('../dist/viewer/',import.meta.url)));
    if(!(error instanceof Error)||error.message!=='VIEWER_ASSETS_MISSING'||bundled===assetsRoot)throw error;
    selected=await selectViewerAssets(bundled,bot.version);assetsRoot=bundled;
  }
  const root=selected.directory,assetVersion=selected.assetVersion;
  const resources={mode:selected.mode,requestedVersion:selected.requestedVersion,assetVersion};
  const sharedAssets=createSharedViewerAssets(assetsRoot);
  const viewerInstance = randomUUID();
  const mesherSessionQuery = encodeURIComponent(viewerInstance);
  const browserBundle = await verifiedViewerBundle(root, assetVersion);
  if (!browserBundle) throw new Error(`modern viewer: ${assetVersion} 资源不完整 ${root}`);
  const browserSource = browserBundle.toString('utf8');
  const sessionBrowserBundle = browserSource.includes('"mesher.js"')
    ? Buffer.from(browserSource.replaceAll('"mesher.js"', JSON.stringify(`mesher.js?s=${mesherSessionQuery}`)), 'utf8')
    : browserBundle;
  const serveBrowserBundle = createViewerScript(sessionBrowserBundle);
  const serveRegistryScript = createViewerScript(viewerRuntimeScript(await viewerRuntimeRegistry(bot.version,require),selected));
  const joinBadge = options.serverJoin ? {
    script: createViewerScript(await readFile(new URL('./viewer-server-join-client/index.js', import.meta.url))),
    style: await readFile(new URL('./viewer-server-join-client/style.css', import.meta.url)),
  } : null;
  // Always bootstrap /viewer-runtime.js inside mesher.js and serve it with Cache-Control: no-store
  // (both exact and compatible modes) so switching servers across Minecraft versions never reuses
  // a cached worker with a mismatched block-state registry.
  const serveMesherBundle = createViewerScript(
    'importScripts("/viewer-runtime.js");\n' + await readFile(path.join(root, 'public', 'mesher.js'), 'utf8'),
  );
  const { TradeItem, biomes: vanillaBiomes, plainsBiomeId } = viewerVersionRegistry(bot.version,
    require('minecraft-data'), createRequire(require.resolve('mineflayer'))('prismarine-item'));
  const soundRegistry = await loadViewerSoundRegistry(root, bot.version,
    bot.registry as unknown as Parameters<typeof observeViewerSounds>[1]);
  if (soundRegistry.diagnostic) console.warn(`modern viewer: ${soundRegistry.diagnostic}`);
  const speechBubbleScript = await readFile(new URL('./speech-bubble-client.js', import.meta.url), 'utf8');
  const speakerScript = speechBubbleScript.replace("'__VIEWER_SPEAKER_NAME__'",
    JSON.stringify(options.speakerName || bot.username));
  const serverProtocol = options.serverProtocol;
  const viewerCastCommand = (text: unknown) => serverProtocol?.castCommand(text) ?? null;
  const viewerCastResult = (text: unknown, id: string) => serverProtocol?.castResult(text,id) ?? null;
  const VIEWER_STATE_CHANNEL = serverProtocol?.stateChannel;
  const decodedChannels = [
    VIEWER_STATE_CHANNEL,
    ...(serverProtocol?.appearanceChannels ?? (serverProtocol?.createAppearance ? ['mcagent:appearance', 'mcagent:ysm_asset'] : [])),
  ];
  const registerViewerState = () => { declareDecodedChannels(bot._client, decodedChannels); };
  bot.on('spawn',registerViewerState);registerViewerState();
  const parseSkillsPayload = (channel: unknown, data: unknown) => serverProtocol?.parseSkillsPayload(channel,data) ?? null;
  const manaSnapshotFromText = (text: unknown) => serverProtocol?.manaSnapshotFromText(text) ?? null;
  const spellCatalogueFromText = (text: unknown) => serverProtocol?.spellCatalogueFromText(text) ?? null;
  const mergeViewerSkillState = (previous: ViewerSkills | null, next: ViewerSkills, channel: string, seen: boolean) => serverProtocol?.mergeViewerSkillState(previous,next,channel,seen) ?? next;
  const mergeViewerSpellCatalogue = (previous: ViewerSkills | null, abilities: NonNullable<ViewerSkills['abilities']>, seen: boolean) => serverProtocol?.mergeViewerSpellCatalogue(previous,abilities,seen) ?? previous!;
  const parseViewerCustomEvent = (channel: unknown, data: unknown) => serverProtocol?.parseViewerCustomEvent(channel,data) ?? null;
  const speechRelay = options.relay;
  const content = supportsViewerContentVersion(bot.version) ? createViewerContentBridge(bot) : null;
  const appearance = serverProtocol?.createAppearance?.(bot) ?? null;
  const agentVisuals = createViewerAgentBridge(bot, { getFlightState: () => flightState(bot) });
  // Container serialization is already supplied by this host; preserve its richer trade/property state.
  const observer = serverProtocol?.createObserver?.(bot) ?? null;
  let companions: import('./viewer-extension.ts').ViewerCompanionBridge | null = null;

  const origin = `http://127.0.0.1:${options.port}`;
  const sessions = new Set<() => void>();
  const sessionSlots = new ViewerSessionSlots(options.maxSessions ?? 0, MAX_CAPTURE_SESSIONS);
  const viewerSockets = new Set<Socket>();
  let latestRoute: ViewerRoute = { points: [], goal: viewerGoal(bot.pathfinder?.goal), status: 'pending' };
  let lastRouteSig = '';
  let lastRouteSentAt = 0;
  let routeTimer: ReturnType<typeof setTimeout> | undefined;
  const emitRouteNow = (route: ViewerRoute) => {
    const sig = JSON.stringify(route);
    if (sig === lastRouteSig) return;
    lastRouteSig = sig;
    lastRouteSentAt = Date.now();
    for (const socket of viewerSockets) if (socket.connected) socket.emit('tacticalRoute', route);
  };
  const publishRoute = (route: ViewerRoute) => {
    latestRoute = route;
    const now = Date.now();
    if (route.status === 'done' || now - lastRouteSentAt >= 250) {
      clearTimeout(routeTimer);
      routeTimer = undefined;
      emitRouteNow(route);
      return;
    }
    if (!routeTimer) {
      routeTimer = setTimeout(() => {
        routeTimer = undefined;
        if (!closed) emitRouteNow(latestRoute);
      }, Math.max(25, 250 - (now - lastRouteSentAt)));
    }
  };
  const onPathUpdate = (result: unknown) =>
    publishRoute(viewerRoute(result, bot.entity?.position, bot.pathfinder?.goal));
  const onGoalUpdated = (goal: unknown) =>
    publishRoute({ points: [], goal: viewerGoal(goal), status: 'pending' });
  const onGoalReached = () => publishRoute({ points: [], goal: null, status: 'done' });
  let latestSkills: ViewerSkills | null = null;
  let lastSkillsSig = '';
  const emitSkillsIfChanged = (skills: ViewerSkills) => {
    const sig = JSON.stringify({ ...skills, observedAt: 0 });
    if (sig === lastSkillsSig) return;
    lastSkillsSig = sig;
    for (const socket of viewerSockets) if (socket.connected) socket.emit('skillsState', skills);
  };
  let agentManaSeen = false;
  let agentStateSeen = false;
  let castSequence = 0;
  let pendingCasts: { seq: number; spell: ViewerCastCommand; sentAtMs: number }[] = [];
  let recentChatSuccess: { seq: number; id: string; atMs: number } | null = null;
  let recentCastCue: { cue: Record<string, unknown>; atMs: number } | null = null;
  const publishCast = (cue: Record<string, unknown>) => {
    recentCastCue = { cue, atMs: Date.now() };
    for (const socket of viewerSockets) if (socket.connected) socket.emit('castCue', cue);
  };
  const onCastCommand = (text: string) => {
    const spell = viewerCastCommand(text);
    if (!spell) return;
    const cast = { seq: ++castSequence, spell, sentAtMs: Date.now() };
    pendingCasts = pendingCasts.filter((entry) => cast.sentAtMs - entry.sentAtMs <= 7_000).slice(-7);
    pendingCasts.push(cast);
    publishCast({ seq: cast.seq, phase: 'sent', spellId: spell.id, spellName: spell.name });
  };
  const onCastMessage = (message: { toString(): string }, position: string) => {
    if (position !== 'chat' && position !== 'system') return;
    const now = Date.now();
    pendingCasts = pendingCasts.filter((entry) => now - entry.sentAtMs <= 7_000);
    const text = message.toString();
    const candidates = pendingCasts.filter((entry) => text.includes(entry.spell.name) || text.includes(entry.spell.id));
    const match = [...candidates, ...pendingCasts.filter((entry) => !candidates.includes(entry))]
      .map((cast) => ({ cast, result: viewerCastResult(text, cast.spell.id) }))
      .find((entry) => entry.result);
    if (!match?.result) return;
    const { cast, result } = match;
    publishCast({ seq: cast.seq, spellId: cast.spell.id, spellName: cast.spell.name, ...result });
    if (result.phase === 'succeeded') recentChatSuccess = { seq: cast.seq, id: cast.spell.id, atMs: now };
    pendingCasts = pendingCasts.filter((entry) => entry !== cast);
  };
  const publishGameMessage = (kind: string, value: unknown, identity?: {sender:string; body:string; senderKind?:string}) => {
    const maxLen = kind === 'chat' || kind === 'whisper' ? 400 : 160;
    const text = minecraftTextComponent(value).slice(0, maxLen);
    if (!text) return;
    for (const socket of viewerSockets) if (socket.connected) socket.emit('gameMessage', {
      kind, text,
      ...(identity && { sender: identity.sender, body: identity.body.slice(0, maxLen), ...(identity.senderKind ? { senderKind: identity.senderKind } : {}) }),
    });
  };
  const createCompanions = serverProtocol?.createCompanions ?? serverProtocol?.createMaids;
  companions = createCompanions?.call(serverProtocol, bot, {
    assetsDir: root,
    onChat: msg => publishGameMessage(msg.kind, msg.text,
      msg.sender && msg.body !== undefined ? { sender: msg.sender, body: msg.body, senderKind: msg.senderKind } : undefined),
  }) ?? null;
  const recordManaText = (text: string) => {
    // A structured state snapshot wins over incidental spell feedback in chat.
    if (agentManaSeen || (latestSkills?.source === 'plugin' && latestSkills.mana !== null
      && Date.now() - (latestSkills.observedAt ?? 0) < 300_000)) return;
    const mana = manaSnapshotFromText(text);
    if (!mana) return;
    latestSkills = { ...(latestSkills ?? { schemaVersion: 1, skills: [], abilities: [] }),
      mana, source: latestSkills?.source ?? 'chat', observedAt: Date.now() };
    emitSkillsIfChanged(latestSkills);
  };
  const recordSpellCatalogueText = (text: string) => {
    const abilities = spellCatalogueFromText(text);
    if (!abilities) return;
    latestSkills = mergeViewerSpellCatalogue(latestSkills, abilities, agentStateSeen);
    emitSkillsIfChanged(latestSkills);
  };
  const onViewerMessage = (message: { translate?: string; toString(): string }, position: string, sender?: string | null) => {
    const packet = viewerChatPacket(message, position, bot.registry, {
      connection: bot, players: bot.players, self: bot.username, uuid: bot.player?.uuid, sender,
      classifySystem: companions?.classifySystemChat ? (text) => companions.classifySystemChat!(text) : undefined,
    });
    if (packet) publishGameMessage(packet.kind, packet.text, packet.sender && packet.body !== undefined ? {sender:packet.sender,body:packet.body,senderKind:(packet as {senderKind?:string}).senderKind} : undefined);
    // An explicitly configured extension may extract state from its system replies.
    if (position === 'chat' || position === 'system') {
      const text = message.toString();
      recordManaText(text);
      recordSpellCatalogueText(text);
    }
  };
  const onViewerTitle = (value: unknown, type: 'subtitle' | 'title') =>
    publishGameMessage(type === 'subtitle' ? 'subtitle' : 'title', value);
  const onViewerTitleTimes = (fadeIn: number, stay: number, fadeOut: number) => {
    const ticks = [fadeIn, stay, fadeOut];
    if (!ticks.every((value) => Number.isInteger(value) && value >= 0 && value <= 1_200)) return;
    for (const socket of viewerSockets) if (socket.connected) socket.emit('gameTitleTiming', { fadeIn, stay, fadeOut });
  };
  const onViewerTitleClear = () => {
    for (const socket of viewerSockets) if (socket.connected) socket.emit('gameTitleClear');
  };
  const onViewerActionBar = (value: unknown) => {
    publishGameMessage('actionbar', value);
    recordManaText(minecraftTextComponent(value));
  };
  const onViewerDeath = () => {
    publishGameMessage('death', '角色阵亡');
    if (latestSkills) {
      latestSkills = { ...latestSkills, mana: null, abilities: [], observedAt: Date.now() };
      emitSkillsIfChanged(latestSkills);
    }
  };
  let cachedMinimap: ReturnType<typeof minimapSnapshot> | null = null;
  let cachedMinimapAtMs = 0;
  let cachedMinimapEpoch = -1;
  let minimapWorldEpoch = 0;
  const bumpMinimapEpoch = () => { minimapWorldEpoch++; };
  bot.on('chunkColumnLoad', bumpMinimapEpoch);
  bot.on('chunkColumnUnload', bumpMinimapEpoch);
  const protocol = bot._client as unknown as {
    on(event: string, listener: (...args: any[]) => void): void;
    off(event: string, listener: (...args: any[]) => void): void;
    write(name: string, params?: Record<string, unknown>): void;
  };
  const fishingBobberOwners = new Map<number, number>();
  const onSpawnEntity = (packet: { entityId?: unknown; type?: unknown; objectData?: unknown }) => {
    const bobberTypeId = (bot.registry?.entitiesByName as Record<string,
      { internalId?: number }> | undefined)?.fishing_bobber?.internalId;
    recordFishingBobberOwner(fishingBobberOwners, packet, bobberTypeId);
  };
  const forgetFishingBobberOwner = (entity: ViewerEntity) => {
    if (Number.isSafeInteger(entity?.id)) fishingBobberOwners.delete(entity.id);
  };
  const advancements = new ViewerAdvancementTracker();
  const observedPackets = new Map<string, number>();
  const observedChannels = new Map<string, number>();
  const onPacketObserved = (_packet: unknown, meta: { name?: unknown }) => {
    if (typeof meta?.name !== 'string' || !/^[a-z_]{1,64}$/.test(meta.name)) return;
    observedPackets.set(meta.name, (observedPackets.get(meta.name) ?? 0) + 1);
  };
  const publishPresentation = (event: unknown) => {
    for (const socket of viewerSockets) if (socket.connected) socket.emit('presentationEvent', event);
  };
  const mining = createViewerMining({
    blockAt: position => bot.blockAt(new Vec3(position.x, position.y, position.z)),
    blockNameForState: id => bot.registry.blocksByStateId[id]?.name,
    showDig: (position, block) => {
      const progress = position && block ? { ...position, stage: 0,
        blockName: block.name, mergedShape: diggingShape(block) } : { stage: null };
      for (const socket of viewerSockets) if (socket.connected) socket.emit('digProgress', progress);
    },
    showBreak: publishPresentation,
  });
  let particleWindowAt = 0;
  let particleCount = 0;
  const onParticle = (packet: unknown) => {
    if (content || closed || !viewerSockets.size) return;
    const now = Date.now();
    if (now - particleWindowAt >= 1_000) { particleWindowAt = now; particleCount = 0; }
    if (++particleCount > 24) return;
    const event = viewerParticle(packet);
    if (event) publishPresentation(event);
  };
  const onExplosion = (packet: unknown) => {
    const event = viewerExplosion(packet, viewerSoundName(packet, soundRegistry.registry));
    if (event) publishPresentation(event);
  };
  const onBlockPlaced = (_before: unknown, placed: unknown) => {
    const event = viewerPlacement(placed);
    if (event) publishPresentation(event);
  };
  const onWorldEvent = (packet: unknown) => {
    const event = viewerWorldEvent(packet, bot.registry as unknown as Parameters<typeof viewerWorldEvent>[1]);
    if (event && mining.acceptWorldEvent(event)) publishPresentation(event);
  };
  const onCollect = (packet: { collectedEntityId?: number; collectorEntityId?: number; pickupItemCount?: number }) => {
    if (!Number.isInteger(packet.collectedEntityId) || !Number.isInteger(packet.collectorEntityId)) return;
    const from = Object.values(bot.entities).find(entity => entity.id === packet.collectedEntityId);
    const to = packet.collectorEntityId === bot.entity?.id ? bot.entity
      : Object.values(bot.entities).find(entity => entity.id === packet.collectorEntityId);
    if (!from?.position || !to?.position) return;
    const item = viewerDroppedItem(from, viewerItem);
    publishPresentation({ kind: 'pickup', position: { x: from.position.x, y: from.position.y, z: from.position.z },
      to: { x: to.position.x, y: to.position.y + 1, z: to.position.z },
      self: packet.collectorEntityId === bot.entity?.id,
      collectedEntityId: packet.collectedEntityId, collectorEntityId: packet.collectorEntityId,
      entityName: from.name, ...(item ? { item } : {}),
      count: Math.max(1, Math.min(64, packet.pickupItemCount || 1)) });
  };
  const effectDetails = (id: number) => {
    const registry = bot.registry as unknown as { effects?: Record<number, { name?: string; displayName?: string; type?: string }> };
    const effect = registry.effects?.[id];
    const name = String(effect?.name || `effect_${id}`).replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase();
    return { name: /^[a-z0-9_]+$/.test(name) ? name : `effect_${id}`,
      title: String(effect?.displayName || effect?.name || `效果 ${id}`).slice(0, 60),
      type: effect?.type === 'bad' ? 'bad' : 'good' };
  };
  const recentEntityEffects = new Map<string, { amp: number; dur: number; at: number }>();
  const onEntityEffect = (packet: { entityId?: number; effectId?: number; amplifier?: number; duration?: number }) => {
    if (!Number.isInteger(packet.entityId) || !Number.isInteger(packet.effectId)) return;
    const self = packet.entityId === bot.entity?.id;
    const target = self ? bot.entity : Object.values(bot.entities).find(entity => entity.id === packet.entityId);
    if (!self && !target?.position) return;
    const amp = Math.max(0, Math.min(255, packet.amplifier || 0));
    const dur = Math.max(0, Math.min(72_000, packet.duration || 0));
    const now = Date.now();
    const effKey = `${packet.entityId}:${packet.effectId}`;
    const prev = recentEntityEffects.get(effKey);
    if (prev && prev.amp === amp && now - prev.at < 1_000 && Math.abs(dur - prev.dur) <= 40) return;
    if (recentEntityEffects.size > 256) recentEntityEffects.clear();
    recentEntityEffects.set(effKey, { amp, dur, at: now });
    publishPresentation({ kind: 'effect', id: packet.effectId, self, active: true,
      ...effectDetails(packet.effectId!), amplifier: amp,
      durationTicks: dur,
      position: target?.position ? { x: target.position.x, y: target.position.y + 1,
        z: target.position.z } : undefined });
  };
  const onRemoveEntityEffect = (packet: { entityId?: number; effectId?: number }) => {
    if (Number.isInteger(packet.entityId) && Number.isInteger(packet.effectId)) {
      recentEntityEffects.delete(`${packet.entityId}:${packet.effectId}`);
    }
    if (packet.entityId === bot.entity?.id && Number.isInteger(packet.effectId))
      publishPresentation({ kind: 'effect', id: packet.effectId, active: false,
        ...effectDetails(packet.effectId!) });
  };
  const onCooldown = (packet: { itemID?: number; cooldownTicks?: number }) => {
    if (!Number.isInteger(packet.itemID) || !Number.isInteger(packet.cooldownTicks)) return;
    publishPresentation({ kind: 'cooldown', itemId: packet.itemID,
      durationTicks: Math.max(0, Math.min(1_200, packet.cooldownTicks!)) });
  };
  const onAdvancements = (packet: unknown) => {
    for (const notice of advancements.ingest(packet, minecraftTextComponent))
      publishPresentation({ kind: 'achievement', id: notice.key, title: notice.title,
        body: notice.description, tone: notice.frame === 'challenge' ? 'arcane' : 'positive' });
  };
  const onSkillPacket = (packet: { channel?: unknown; data?: unknown }) => {
    if (typeof packet.channel === 'string' && /^[a-z0-9_.-]+:[a-z0-9_.-]+$/.test(packet.channel))
      observedChannels.set(packet.channel, (observedChannels.get(packet.channel) ?? 0) + 1);
    const custom = parseViewerCustomEvent(packet.channel, packet.data);
    if (custom) {
      const dimension = String(bot.game.dimension || 'minecraft:overworld');
      if (custom.kind === 'skill') {
        const now = Date.now();
        pendingCasts = pendingCasts.filter((entry) => now - entry.sentAtMs <= 7_000);
        const id = custom.id.split(':').at(-1)!;
        const pending = [...pendingCasts].reverse().find((entry) => entry.spell.id === id);
        const seq = pending?.seq ?? (recentChatSuccess?.id === id && now - recentChatSuccess.atMs < 2_000
          ? recentChatSuccess.seq : ++castSequence);
        if (pending) pendingCasts = pendingCasts.filter((entry) => entry !== pending);
        publishCast({ seq, phase: 'succeeded', spellId: custom.id, spellName: custom.title,
          detail: custom.body, tone: custom.tone, position: custom.position, dimension, source: 'server' });
      }
      publishPresentation({ ...custom, dimension });
      return;
    }
    const next = parseSkillsPayload(packet.channel, packet.data);
    if (next) {
      latestSkills = mergeViewerSkillState(latestSkills, next, String(packet.channel), agentStateSeen);
      if (packet.channel === VIEWER_STATE_CHANNEL) {
        agentManaSeen = true;
        agentStateSeen = true;
      }
      emitSkillsIfChanged(latestSkills);
      return;
    }
    const hit = bot.entity && parseViewerCombatHit(packet.channel, packet.data, bot.entity.id);
    if (hit) for (const socket of viewerSockets) if (socket.connected) socket.emit('combatFeedback', hit);
  };
  const currentMinimap = () => {
    if (!bot.entity) return null;
    const now = Date.now();
    const x = Math.floor(bot.entity.position.x);
    const y = Math.floor(bot.entity.position.y);
    const z = Math.floor(bot.entity.position.z);
    const dimension = String(bot.game.dimension || 'minecraft:overworld');
    if (!cachedMinimap || now - cachedMinimapAtMs > 5_000 ||
      cachedMinimapEpoch !== minimapWorldEpoch ||
      cachedMinimap.centerX !== x || cachedMinimap.sampleY !== y ||
      cachedMinimap.centerZ !== z || cachedMinimap.dimension !== dimension) {
      cachedMinimap = minimapSnapshot(bot as unknown as Parameters<typeof minimapSnapshot>[0]);
      cachedMinimapAtMs = now;
      cachedMinimapEpoch = minimapWorldEpoch;
    }
    return cachedMinimap;
  };
  let closed = false;
  const headTextures = createViewerHeadTextures();
  const captureLeases = new Map<string, ViewerCaptureLease>();
  const agentViews = new AgentViewGallery();
  const broadcastAgentViewsUpdated = () => {
    if (closed) return;
    const count = agentViews.list().length;
    for (const socket of viewerSockets) if (socket.connected) socket.emit('agentViewsUpdated', { count });
  };
  agentViews.setOnChange(broadcastAgentViewsUpdated);
  const server = createServer((req, res) => { void handleRequest(req, res); });
  // Keep ownership through WebSocket upgrade. HTTP closeAllConnections() skips upgraded peers.
  const transports = new Set<import('node:net').Socket>();
  server.on('connection', socket => {
    if (closed) { socket.destroy(); return; }
    transports.add(socket);
    socket.once('close', () => transports.delete(socket));
  });
  async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      const requestUrl = new URL(req.url ?? '/', origin);
      const pathname = requestUrl.pathname;
      if ((req.method !== 'GET' && !(req.method === 'DELETE' && pathname === '/capture-lease'))
          || req.headers.host !== `127.0.0.1:${options.port}`) { res.writeHead(403); res.end(); return; }
      if (localSkin && pathname === localSkin.skinUrl) {
        res.writeHead(200, { 'content-type':'image/png', 'content-length':localSkin.bytes.length,
          'x-content-type-options':'nosniff', 'cache-control':'private, max-age=31536000, immutable' });
        res.end(localSkin.bytes); return;
      }
      if (pathname === '/dungeon' || pathname.startsWith('/dungeon/')) {
        res.writeHead(308, { location: '/3dview' + (pathname.slice(8) || '/') + new URL(req.url ?? '/', origin).search }); res.end(); return;
      }
      if (pathname === '/godview') {
        res.writeHead(308, { location: '/godview/' + new URL(req.url ?? '/', origin).search }); res.end(); return;
      }
      if (pathname === '/live/' || pathname === '/live' || pathname === '/live/session' || pathname === '/live/shell.js') {
        const session = pathname === '/live/session', script = pathname === '/live/shell.js';
        res.writeHead(200, {
          'content-type': (session ? 'text/plain' : script ? 'text/javascript' : 'text/html') + '; charset=utf-8',
          'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
          'content-security-policy': "default-src 'none'; frame-src 'self'; script-src 'self'; connect-src 'self'; style-src 'unsafe-inline'; base-uri 'none'",
        });
        res.end(session ? viewerInstance : script ? liveViewerScript : liveViewerPage);
        return;
      }
      if (pathname === '/' || pathname === '/third/' || pathname === '/3dview/' || pathname === '/godview/' || pathname === '/photo/') {
        const viewMode = pathname === '/third/' ? 'third' : pathname === '/3dview/' ? '3dview' : pathname === '/godview/' ? 'godview' : 'first';
        const query = new URL(req.url ?? '/', origin).searchParams;
        const photo = pathname === '/photo/' || query.get('photo') === '1' && query.get('clean') === '1';
        const document = photo ? await viewerPhotoPage(root, viewMode) : await viewerPageHtml(root, viewMode, PAGE,
          '<iframe class="corti-speech-bubble" id="corti-speech-bubble" title="主播语音气泡" aria-label="主播语音气泡" hidden></iframe>',
          '<script src="/speech-bubble.js" defer></script><script src="/viewer-hud-compat.js" defer></script><script src="/server-screen.js" defer></script>');
        const joinAssets = joinBadge && !photo && query.get('clean') !== '1' && query.get('photo') !== '1'
          ? '<link rel="stylesheet" href="/viewer-server-join.css"><script src="/viewer-server-join.js" defer></script>' : '';
        const page=document.replace(/<head\b[^>]*>/i,`$&<script src="/viewer-runtime.js?s=${mesherSessionQuery}"></script>`+joinAssets);
        const readyScript = photo ? page.match(/<script>([\s\S]*?)<\/script>/)?.[1] : undefined;
        const scriptPolicy = "'self' 'unsafe-eval'" + (readyScript
          ? ` 'sha256-${createHash('sha256').update(readyScript).digest('base64')}'` : '');
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store',
          'content-security-policy': "default-src 'self' data: blob:; connect-src 'self' data: blob: ws://127.0.0.1:* http://127.0.0.1:*; frame-src 'self' http://127.0.0.1:*; img-src 'self' data: blob:; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; script-src " + scriptPolicy });
        res.end(page); return;
      }
      if (pathname === '/viewer.css') {
        const legacyCss = CSS + HUD_CSS + '.corti-offhand{position:absolute;left:-45px;top:4px;width:40px;height:36px;background:#505050bb;border:2px solid #a8a8a8;box-sizing:border-box;box-shadow:inset 2px 2px #272727,inset -2px -2px #ddd}' + DURABILITY_CSS + ENCHANT_CSS + ENCHANT_GLOW_CSS + PANELS_CSS + MANA_CSS + ABILITY_CSS + ABILITY_ICON_CSS + CAST_CSS + SKILL_TONE_CSS + NOTICE_CSS + COMBAT_CSS + TACTICS_CSS + EXTRA_FEEDBACK_CSS + VIEWER_LAYOUT_CSS + SPEECH_BUBBLE_CSS + PRESENTATION_CSS + STATUS_VIGNETTE_CSS + THEME_SURFACE_CSS + ABILITY_LAYOUT_CSS;
        const style = viewerVersionCss(await viewerPageCss(root, legacyCss, SPEECH_BUBBLE_CSS + MANA_READY_CSS), assetVersion);
        res.writeHead(200, { 'content-type': 'text/css; charset=utf-8', 'cache-control': 'no-store' });
        res.end(style); return;
      }
      if (pathname === '/speech-bubble.js') {
        res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' }); res.end(speakerScript); return;
      }
      if (pathname === '/server-screen.js') {
        res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
        res.end(SERVER_SCREEN_SCRIPT); return;
      }
      if (pathname === '/server-screen') {
        let body: unknown = { kind: 'none' };
        try { body = viewerServerScreen(bot, Number(requestUrl.searchParams.get('page') ?? 1),
          requestUrl.searchParams.has('openedAt') ? Number(requestUrl.searchParams.get('openedAt')) : null); } catch { body = { kind: 'none' }; }
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
        res.end(JSON.stringify(body)); return;
      }
      if (pathname === '/viewer-hud-compat.js') {
        res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
        res.end(MANA_READY_SCRIPT); return;
      }
      if (pathname === '/viewer-runtime.js') {
        await serveRegistryScript(res, req.headers['accept-encoding']); return;
      }
      if (joinBadge && pathname === '/viewer-server-join.js') {
        await joinBadge.script(res, req.headers['accept-encoding']); return;
      }
      if (joinBadge && pathname === '/viewer-server-join.css') {
        res.writeHead(200, { 'content-type': 'text/css; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
        res.end(joinBadge.style); return;
      }
      if (await speechRelay?.handle(req, res, pathname)) return;
      if (pathname === '/speech-source') {
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
        res.end('{"available":false,"reason":"performance_bridge_not_configured"}'); return;
      }
      if (pathname === '/server-display') {
        res.writeHead(200, { 'content-type':'application/json', 'cache-control':'no-store' });
        res.end(JSON.stringify(readServerDisplay(bot))); return;
      }
      if (pathname === '/buildings/diff') {
        const site = await options.buildingDiff?.() ?? null;
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
        res.end(JSON.stringify({ site })); return;
      }
      if (pathname === '/buildings') {
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
        res.end(JSON.stringify({ buildings: options.buildingCatalog?.() ?? [] })); return;
      }
      if (pathname === '/healthz') {
        const join = closed ? null : options.serverJoin?.();
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
        res.end(JSON.stringify({ ok: !closed, version: bot.version, resources, ...sessionSlots.status(), content: content?.stats() ?? null,
          svcAudio: options.svcViewerAudio?.stats() ?? null,
          svcClipSubscribers: options.svcViewerAudio?.clipSubscribers ?? 0,
          svcPlaybackDrainSubscribers: options.svcViewerAudio?.drainSubscribers ?? 0,
          serverJoin: join ? viewerServerJoin(join.address, join.port, join.title) : null,
          appearance: appearance ? { states: appearance.snapshot().length } : null,
          companions: companions?.snapshot ? { states: companions.snapshot().length } : null })); return;
      }
      const companionAssetHash = /^\/api\/server-appearance\/assets\/([a-f0-9]{64})\.json$/.exec(pathname)?.[1];
      if (companionAssetHash && companions?.resolveAsset) {
        const bytes = await companions.resolveAsset(companionAssetHash);
        if (!bytes) { res.writeHead(404); res.end(); return; }
        res.writeHead(200, {
          'content-type': 'application/json; charset=utf-8',
          'content-length': bytes.length,
          'cache-control': 'private, max-age=31536000, immutable',
          'x-content-type-options': 'nosniff',
        });
        res.end(bytes); return;
      }
      if (pathname === '/capture-lease') {
        const key = req.headers['x-mc-viewer-capture-key'];
        const lease = req.headers['x-mc-viewer-capture'] === '1' && typeof key === 'string' ? captureLeases.get(key) : undefined;
        if (!lease) { res.writeHead(404); res.end(); return; }
        if (req.method === 'DELETE') lease.release();
        else lease.renew();
        res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
        res.end('{"ok":true}'); return;
      }
      if (pathname === '/agent-views' || pathname.startsWith('/agent-views/')) {
        if ((req.headers.origin && req.headers.origin !== origin) || req.headers['sec-fetch-site'] === 'cross-site') {
          res.writeHead(403).end(); return;
        }
        if (pathname === '/agent-views') {
          res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
          res.end(JSON.stringify({ schema: 'mc-agent-views/v1', images: agentViews.list() })); return;
        }
        const id = /^\/agent-views\/([a-f0-9-]{36})\.png$/.exec(pathname)?.[1];
        const png = id ? agentViews.image(id) : undefined;
        if (!png) { res.writeHead(404).end(); return; }
        res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
        res.end(png); return;
      }
      if (pathname === '/viewer-coverage') {
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
        res.end(JSON.stringify({ version: bot.version,
          remoteTextures: { enabled: options.remoteTextures === true },
          audio: { registrySource: soundRegistry.source,
            registryEntries: Object.keys(soundRegistry.registry.sounds ?? {}).length, diagnostic: soundRegistry.diagnostic },
          channels: [...observedChannels].map(([name, count]) => ({ name, count })),
          skills: latestSkills ? { source: latestSkills.source, observedAt: latestSkills.observedAt,
            hasMana: latestSkills.mana !== null, skillCount: latestSkills.skills.length,
            abilityCount: latestSkills.abilities.length } : null,
          packets: [...observedPackets].map(([name, count]) => ({ name, count,
            renderLane: viewerPacketLane(name) })).sort((a, b) => b.count - a.count) }));
        return;
      }
      if (pathname.startsWith('/head-texture/')) {
        if (options.remoteTextures !== true) {
          res.writeHead(503, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' })
            .end('{"available":false,"reason":"remote_textures_disabled"}'); return;
        }
        await headTextures.serve(req, res, pathname, bot);
        return;
      }
      if (pathname === '/favicon.ico') {
        // Official pack item icon; no blank or fabricated bytes.
        const icon = await readFile(path.join(root, 'public', 'icons', 'grass_block.png')).catch(() => null);
        if (!icon) { res.writeHead(204, { 'cache-control': 'no-store' }).end(); return; }
        res.writeHead(200, { 'content-type': 'image/png', 'content-length': icon.length, 'cache-control': 'public, max-age=86400',
          'x-content-type-options': 'nosniff' }).end(icon); return;
      }
      const relative = pathname.replace(/^\/(third|3dview)\//, '/').slice(1);
      if (relative === 'player-appearances/config.json') {
        const installed = await readFile(path.join(root, 'public', 'player-appearances', 'config.json')).catch(() => null);
        if (!installed) {
          // Optional bundled appearance catalogue is not installed for this deployment: 204 = absent.
          res.writeHead(204, { 'cache-control': 'no-store', 'x-mc-appearance-catalog': 'not-installed' }).end(); return;
        }
      }
      const range = typeof req.headers.range === 'string' ? req.headers.range : undefined;
      if (relative === 'mesher.js') {
        await serveMesherBundle(res, req.headers['accept-encoding']); return;
      }
      if (relative === 'index.js') {
        await serveBrowserBundle(res, req.headers['accept-encoding']); return;
      }
      if (relative === 'text-display-font.json' && await serveViewerAsset(res, path.join(root, 'public'), relative, 'no-store', range)) return;
      const staticCacheControl = /\.(?:js|json|wasm)$/i.test(relative) ? 'no-store' : undefined;
      if (await serveViewerAsset(res, path.join(root, 'public'), relative, staticCacheControl, range, sharedAssets)) return;
      if(selected.mode==='compatible'){
        const material=relative===`blocksStates/${bot.version}.json`?`blocksStates/${assetVersion}.json`
          :relative===`textures/${bot.version}.png`?`textures/${assetVersion}.png`:null;
        if(material&&await serveViewerAsset(res,path.join(root,'public'),material,undefined,range,sharedAssets))return;
      }
      const versionTexture = viewerVersionTexture(relative, assetVersion);
      if (versionTexture && await serveViewerAsset(res, path.join(root, 'public'), versionTexture, undefined, range,sharedAssets)) return;
      res.writeHead(404); res.end();
    } catch {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    }
  }

  const allowRequest = (req: IncomingMessage, done: (error: string | null, success: boolean) => void) => {
    const allowed = req.headers.host === `127.0.0.1:${options.port}`
      && (req.headers.origin === undefined || req.headers.origin === origin);
    done(allowed ? null : 'forbidden', allowed);
  };
  const first = new SocketServer(server, { path: '/socket.io', serveClient: false, allowRequest });
  const third = new SocketServer(server, { path: '/third/socket.io', serveClient: false, allowRequest });
  let shieldRaised = false;
  let shieldHand: 'mainhand' | 'offhand' = 'offhand';
  let tradeState: ViewerTrades | null = null;
  const decodeTradeItem = (raw: unknown) => {
    if (!raw || typeof raw !== 'object') return null;
    try {
      const item = raw as Record<string, unknown>;
      return viewerItem(typeof item.name === 'string' ? raw : TradeItem.fromNotch(raw));
    } catch { return null; }
  };
  const onWindowOpened = () => { tradeState = null; };
  const onTradeList = (packet: unknown) => { tradeState = viewerTradeList(packet, decodeTradeItem); };

  function accept(socket: Socket, view: 'first' | 'third'): void {
    const capture = socket.handshake.headers['x-mc-viewer-capture'] === '1';
    const svcViewerAudio = capture ? undefined : options.svcViewerAudio;
    let stopSvcAudio: (() => void) | undefined;
    const toggleSvcAudio = (enabled: unknown, drainVersion: unknown, clipVersion?: unknown) => {
      if (!svcViewerAudio) return;
      if (enabled === true && !stopSvcAudio) {
        stopSvcAudio = svcViewerAudio.subscribe(frame => {
          if (!socket.connected) return;
          // A volatile emit silently loses Opus during ordinary chunk writes.
          // Limit the backlog for slow viewers, not the game's UDP sender.
          if (frame) {
            const conn = socket.conn as unknown as { writeBuffer?: unknown[] };
            if ((conn?.writeBuffer?.length ?? 0) < 32 || frame.ended) socket.emit('svcVoice', frame);
          }
          else socket.emit('svcVoiceReset');
        }, drainVersion === 1 ? (stream: number) => new Promise<void>((resolve, reject) => {
          if (!socket.connected) { reject(Error('SVC viewer disconnected during playback')); return; }
          socket.timeout(8000).emit('svcVoiceDrain', stream, (error: Error | null, receipt?: { stream?: unknown }) => {
            if (error || receipt?.stream !== stream) reject(Error('SVC viewer did not confirm audio drain'));
            else resolve();
          });
        }) : undefined, drainVersion === 1 && clipVersion === 1 ? (stream, bytes, frames, signal) =>
          new Promise<boolean>(resolve => {
            if (!socket.connected || signal.aborted) { resolve(false); return; }
            const cancel = () => {
              if (socket.connected) socket.emit('svcClipStop', stream);
              resolve(false);
            };
            signal.addEventListener('abort', cancel, { once: true });
            socket.timeout(frames * 20 + 8000).emit('svcVoiceClip', { stream, frames, bytes },
              (error: Error | null, answer?: { stream?: unknown; played?: unknown }) => {
                signal.removeEventListener('abort', cancel);
                if (error) cancel();
                else resolve(answer?.stream === stream && answer.played === true);
              });
          }) : undefined);
      } else if (enabled === false) {
        stopSvcAudio?.();
        stopSvcAudio = undefined;
      }
    };
    const submapCapture = capture && socket.handshake.headers['x-mc-viewer-submap'] === '1';
    const godviewCapture = capture && socket.handshake.headers['x-mc-viewer-godview'] === '1';
    // WorldView's distance is exclusive. Submap keeps 4 rings (9×9) for full surrounding horizon;
    // God-View uses 3 rings (7×7) for fast close-up orbit; ordinary photos use 2 rings (5×5).
    const viewDistance = !capture || submapCapture
      ? VIEW_DISTANCE
      : godviewCapture
        ? GODVIEW_VIEW_DISTANCE
        : CAPTURE_VIEW_DISTANCE;
    const biomeScope = () => {
      const { key, revision } = readWorldIdentity(bot);
      return { worldKey: key, worldRevision: revision };
    };
    const overlay = socket.handshake.query.overlay === '1';
    const releaseSlot = !closed && bot.entity ? sessionSlots.reserve(capture) : null;
    if (!releaseSlot) {
      socket.emit('viewerBusy', { maximum: capture ? MAX_CAPTURE_SESSIONS : sessionSlots.maxViewers });
      socket.disconnect(true); return;
    }
    const stopContent = content?.subscribeSocket(socket);
    const stopAgentVisuals = agentVisuals.subscribeSocket(socket);
    const stopAppearance = appearance?.subscribeSocket(socket);
    const stopCompanions = companions?.subscribeSocket(socket);
    const stopObserver = observer?.subscribeSocket(socket);
    // WorldView owns chunks and block updates. Its stock entity packets omit villager
    // metadata, so the bounded stream below publishes entities separately.
    const biomeIds = biomeIdMap(bot.registry, vanillaBiomes);
    const chunkEntities = new Map<string, Record<string, unknown>>();
    const streamedChunks = new Set<string>();
    let active = true;
    let initialized = false;
    let resetting = false;
    let awaitingRepairChunk: string | undefined;
    let repairChunkEmitted = false;
    let lastBlockEntities = '';
    let blockEntityTimer: ReturnType<typeof setTimeout> | undefined;
    const publishBlockEntities = () => {
      clearTimeout(blockEntityTimer);
      blockEntityTimer = undefined;
      const snapshot = viewerBlockEntities(chunkEntities.values());
      const signature = JSON.stringify(snapshot);
      if (signature === lastBlockEntities) return false;
      lastBlockEntities = signature;
      headTextures.observeValue(snapshot);
      socket.emit('blockEntities', snapshot);
      return true;
    };
    const schedulePublishBlockEntities = () => {
      if (!initialized || blockEntityTimer !== undefined) return;
      blockEntityTimer = setTimeout(() => {
        blockEntityTimer = undefined;
        if (active && !resetting && socket.connected) publishBlockEntities();
      }, 50);
    };
    const refreshChunkEntities = (x: number, z: number, immediate = true) => {
      const origin = { x: Math.floor(x / 16) * 16, z: Math.floor(z / 16) * 16 };
      const key = `${origin.x},${origin.z}`;
      if (!chunkEntities.has(key)) return false;
      const column = bot.world.getColumn(origin.x / 16, origin.z / 16) as unknown as {
        blockEntities?: Record<string, unknown>;
      } | null;
      chunkEntities.set(key, viewerChunkBlockEntities(origin, column?.blockEntities));
      if (!immediate || !initialized) {
        schedulePublishBlockEntities();
        return true;
      }
      return publishBlockEntities();
    };
    const worldSocket = { on: socket.on.bind(socket), emit: (event: string, payload: unknown) => {
      if (!active || resetting || !socket.connected) return false;
      if (event === 'loadChunk') {
        const chunk = payload as { x: number; z: number; chunk: string };
        const key = `${chunk.x},${chunk.z}`;
        chunkEntities.set(key, {});
        refreshChunkEntities(chunk.x, chunk.z, false);
        socket.emit(event, { ...chunk,
          chunk: remapViewerChunkBiomes(chunk.chunk, biomeIds, plainsBiomeId),
          worldConfig: chunkWorldConfig(bot, chunk.x, chunk.z) });
        streamedChunks.add(key);
        if (key === awaitingRepairChunk) repairChunkEmitted = true;
      } else if (event === 'unloadChunk') {
        const chunk = payload as { x: number; z: number };
        streamedChunks.delete(`${chunk.x},${chunk.z}`);
        chunkEntities.delete(`${chunk.x},${chunk.z}`);
        schedulePublishBlockEntities();
        socket.emit(event, payload);
      } else if (event === 'blockUpdate') {
        const update = payload as { pos: { x: number; y?: number; z: number } };
        const origin = { x: Math.floor(update.pos.x / 16) * 16, z: Math.floor(update.pos.z / 16) * 16 };
        const chunkKey = `${origin.x},${origin.z}`;
        const existing = chunkEntities.get(chunkKey);
        const col = bot.world.getColumn(origin.x / 16, origin.z / 16) as unknown as {
          blockEntities?: Record<string, unknown>;
        } | null;
        const blockKey = Number.isInteger(update.pos.y)
          ? `${update.pos.x},${update.pos.y},${update.pos.z}`
          : null;
        const hadEntity = existing ? (blockKey ? blockKey in existing : Object.keys(existing).length > 0) : false;
        const colEntities = col?.blockEntities;
        const relKey = blockKey && Number.isInteger(update.pos.y)
          ? `${update.pos.x - origin.x},${update.pos.y},${update.pos.z - origin.z}`
          : null;
        const hasBlockEntity = Boolean(
          colEntities && (blockKey ? (blockKey in colEntities || (relKey !== null && relKey in colEntities)) : Object.keys(colEntities).length > 0),
        );
        if (hadEntity || hasBlockEntity) {
          refreshChunkEntities(update.pos.x, update.pos.z, false);
        }
        socket.emit(event, payload);
      } else if (event !== 'entity') socket.emit(event, payload);
      return true;
    } } as unknown as Socket;
    const worldView = new WorldView(bot.world, viewDistance, bot.entity.position, worldSocket);
    socket.removeAllListeners('mouseClick');
    let captureLease: ViewerCaptureLease | undefined;
    const rawCaptureKey = socket.handshake.headers['x-mc-viewer-capture-key'];
    const captureKey = capture && typeof rawCaptureKey === 'string' && /^[a-f0-9-]{36}$/i.test(rawCaptureKey) ? rawCaptureKey : undefined;
    let sequence = 0;
    let digKey = '';
    let digStartedAt = 0;
    let digDuration = 1000;
    let digStage = -1;
    let trackedWindowId: number | null = null;
    let containerSignature = '';
    const windowProperties = new Map<number, number>();
    const onWindowProperty = (packet: { windowId?: number; property?: number; value?: number }) => {
      if (packet.windowId !== bot.currentWindow?.id || !Number.isInteger(packet.property) ||
          !Number.isFinite(packet.value)) return;
      if (trackedWindowId !== packet.windowId) {
        trackedWindowId = packet.windowId!;
        windowProperties.clear();
      }
      windowProperties.set(packet.property!, packet.value!);
    };
    protocol.on('craft_progress_bar', onWindowProperty);
    const onBlockEntityData = (packet: { location?: { x: number; y: number; z: number } }) => {
      if (!active || !packet.location) return;
      const position = packet.location;
      if (!refreshChunkEntities(position.x, position.z)) return;
      const stateId = bot.blockAt(new Vec3(position.x, position.y, position.z))?.stateId;
      if (stateId !== undefined) socket.emit('blockUpdate', { pos: position, stateId });
    };
    protocol.on('tile_entity_data', onBlockEntityData);
    const publishContainer = (window = bot.currentWindow) => {
      if (!active || !socket.connected) return;
      if (window?.id !== trackedWindowId) {
        trackedWindowId = window?.id ?? null;
        windowProperties.clear();
      }
      const windowTrades = (window as unknown as { trades?: unknown[] } | null)?.trades;
      const trades = tradeState?.windowId === window?.id ? tradeState
        : Array.isArray(windowTrades) ? viewerTradeList({
          windowId: window!.id, trades: windowTrades,
        }, decodeTradeItem) : null;
      const state = windowSnapshot(window as Parameters<typeof windowSnapshot>[0],
        windowProperties, viewerItem, trades);
      const signature = JSON.stringify(state);
      if (signature === containerSignature) return;
      containerSignature = signature;
      socket.emit('containerState', state);
    };
    const stopContainerObservation = observeViewerContainer(bot, publishContainer);
    let lastInteraction: string | null | undefined;
    const publishInteraction = () => {
      if (!active || !socket.connected || capture || overlay) return;
      const frame = viewerInteraction(bot);
      const stamp = frame ? `${frame.id}:${frame.phase}` : null;
      if (stamp === lastInteraction) return;
      lastInteraction = stamp;
      socket.emit('viewerInteraction', frame);
    };
    const stopInteractions = capture || overlay ? () => {} : onViewerInteraction(bot, publishInteraction);
    const containerTimer = setInterval(() => { publishContainer(); publishInteraction(); }, 150);
    let serverDisplaySignature = '';
    let scoreboardSignature = '';
    const publishScoreboard = () => {
      if (!active || !socket.connected) return;
      const display = readServerDisplay(bot);
      const compactDisplay = {
        scoreboards: display.scoreboards,
        tabHeader: display.tabHeader,
        tabFooter: display.tabFooter,
      };
      const displaySignature = JSON.stringify(compactDisplay);
      if (displaySignature !== serverDisplaySignature) {
        serverDisplaySignature = displaySignature;
        socket.emit('serverDisplayState', compactDisplay);
      }
      const state = viewerScoreboardState(display);
      const signature = JSON.stringify(state);
      if (signature === scoreboardSignature) return;
      scoreboardSignature = signature;
      socket.emit('scoreboardState', state);
    };
    const scoreboardTimer = setInterval(publishScoreboard, 500);
    let lastMinimapSignature = '';
    const publishMinimap = () => {
      if (!active || !socket.connected) return;
      const snapshot = currentMinimap();
      if (!snapshot) return;
      const signature = `${snapshot.dimension}:${snapshot.centerX}:${snapshot.sampleY}:${snapshot.centerZ}:${snapshot.cells}`;
      if (signature === lastMinimapSignature) return;
      lastMinimapSignature = signature;
      socket.emit('minimap', snapshot);
    };
    const minimapTimer = setInterval(publishMinimap, 500);
    let lastLight = '';
    const publishLight = () => {
      if (!active || !socket.connected) return;
      const state = viewerLight(bot);
      const signature = JSON.stringify(state);
      if (signature === lastLight) return;
      lastLight = signature;
      socket.emit('lightingState', state);
    };
    const lightTimer = setInterval(publishLight, 500);
    const pendingEntities = new Map<string, { entity: ViewerEntity; full: boolean; due?: number }>();
    const knownEntities = new Set<string>();
    const sentDowned = new Set<string>();
    const retired = new WeakSet<ViewerEntity>();
    const outside = new Set<number>();
    let scan: Iterator<number> | undefined;
    let scanX = NaN, scanZ = NaN;
    let lastOutsideScan = 0;
    const replaceable: ViewerEntity[] = [];
    const riders = new Set<number>();
    let seatsChanged = false;
    const eligible = (entity: ViewerEntity & { dead?: boolean; health?: number }) =>
      entity !== bot.entity && entity.name !== 'text_display' && entity.isValid !== false &&
      !entity.dead && entity.health !== 0 && !retired.has(entity);
    const nearby = (entity: ViewerEntity) => {
      if (!eligible(entity) || !bot.entity?.position) return false;
      const pos = effectiveEntityPosition(entity);
      // Keep an already streamed actor through small steps across the viewer edge.
      const radius = viewDistance * 16 + (!capture && knownEntities.has(String(entity.id)) ? 2 : 0);
      return Boolean(pos && Math.hypot(pos.x - bot.entity.position.x, pos.z - bot.entity.position.z) <= radius);
    };
    const lastSentEntityMotion = new Map<string, { x: number; y: number; z: number; yaw: number; veh: string; at: number }>();
    const lastSentEntityFullSig = new Map<string, string>();
    const removeEntity = (entity: ViewerEntity) => {
      const id = String(entity.id);
      outside.delete(entity.id);
      pendingEntities.delete(id);
      lastSentEntityMotion.delete(id);
      lastSentEntityFullSig.delete(id);
      sentDowned.delete(id);
      if (riders.delete(entity.id)) seatsChanged = true;
      if (knownEntities.delete(id)) {
        scanX = NaN; // A stationary actor may be waiting for this slot.
        if (socket.connected) socket.emit('entity', { id: entity.id, delete: true });
      }
    };
    const retireEntity = (entity: ViewerEntity) => {
      retired.add(entity);
      if (!bot.entities[entity.id] || bot.entities[entity.id] === entity) removeEntity(entity);
    };
    // Keep the shared viewer's short-lived projectile policy: real samples are
    // sent immediately, never extended or replayed after the server removes them.
    const transientEntity = (entity: ViewerEntity) => entity.type === 'projectile' || ['arrow', 'spectral_arrow', 'trident', 'eye_of_ender']
      .includes(String(entity.name ?? '').replace(/^minecraft:/, ''));
    const leaveRange = (entity: ViewerEntity) => {
      if (outside.has(entity.id) && eligible(entity)) return;
      removeEntity(entity);
      if (eligible(entity) && !transientEntity(entity) && bot.entities[entity.id] === entity) {
        if (!outside.size) scanX = NaN;
        outside.add(entity.id);
      }
    };
    const streamDistance = (entity: ViewerEntity) => {
      const p = effectiveEntityPosition(entity), eye = bot.entity?.position;
      return p && eye ? Math.hypot(p.x - eye.x, p.y - eye.y, p.z - eye.z) : Infinity;
    };
    // Visibility is still owned by the renderer. Never grant a hidden actor,
    // an unspawned shell, a drop or a projectile a priority slot, except a
    // verified active damage aggressor so attacks never look invisible.
    const priorityActor = (entity: ViewerEntity & { invisible?: boolean }) =>
      (isNativeAggressor(bot, entity) && streamDistance(entity) <= 24)
      || (!!entity.name && entity.name !== 'unknown' && !entity.invisible
        && !(Number(entity.metadata?.[0]) & 32)
        && ['player', 'mob', 'hostile', 'monster', 'animal', 'passive', 'water_creature'].includes(entity.type)
        && streamDistance(entity) <= 12);
    const entityTransportWritable = () => {
      const connection = socket.conn as unknown as { transport?: { writable?: boolean }; writeBuffer?: unknown[] } | undefined;
      return active && socket.connected && connection?.transport?.writable !== false && (connection?.writeBuffer?.length ?? 0) <= 4;
    };
    const sendEntity = (entity: ViewerEntity, full: boolean, trailing = false) => {
      if (retired.has(entity) || (bot.entities[entity.id] !== entity && !transientEntity(entity))) return;
      if (!nearby(entity)) { leaveRange(entity); return; }
      const id = String(entity.id);
      if (!knownEntities.has(id) && knownEntities.size >= 128) {
        // Build the victim list once per flush. The 12/22 gap avoids oscillation.
        const victim = replaceable.length && priorityActor(entity) ? replaceable.pop() : undefined;
        if (!victim) {
          if (!transientEntity(entity)) outside.add(entity.id);
          return;
        }
        leaveRange(victim);
      }
      const pos = effectiveEntityPosition(entity);
      let complete = full || !knownEntities.has(id);
      let fullEntity: Record<string, unknown> | null = null;
      if (complete) {
        fullEntity = viewerEntity(bot, entity, fishingBobberOwners, options.remoteTextures, sentDowned.has(id));
        // Avoid streaming unspawned ghost shells (equipment/metadata received before spawn_entity).
        if (!knownEntities.has(id) && fullEntity.name === 'unknown') return;
        const fullSig = JSON.stringify({
          name: fullEntity.name,
          type: fullEntity.type,
          width: fullEntity.width,
          height: fullEntity.height,
          username: fullEntity.username,
          uuid: fullEntity.uuid,
          downed: viewerPeerDowned(bot, entity.uuid, entity.id),
          companionKind: fullEntity.companionKind,
          companionName: fullEntity.companionName,
          skinUrl: fullEntity.skinUrl,
          skinModel: fullEntity.skinModel,
          metadata: fullEntity.metadata,
          burning: fullEntity.burning,
          equipment: fullEntity.equipment,
          ownerEntityId: fullEntity.ownerEntityId,
          villagerAppearance: fullEntity.villagerAppearance,
          sheepAppearance: fullEntity.sheepAppearance,
        });
        if (knownEntities.has(id) && lastSentEntityFullSig.get(id) === fullSig) {
          complete = false;
          fullEntity = null;
        } else {
          lastSentEntityFullSig.set(id, fullSig);
        }
      }
      const velocity = entity.velocity;
      const headYaw = Number((entity as unknown as { headYaw?: number }).headYaw ?? 0);
      const vehState = viewerVehicleState(bot, entity);
      // Include passengerIds/yaw/paddles unconditionally so stationary boats emit set_passengers updates!
      const vehKey = `${vehState.vehicleId ?? ''}:${vehState.seatIndex ?? ''}:${vehState.passengerIds.join(',')}:${vehState.yaw ?? ''}:${vehState.paddleLeft ?? ''}:${vehState.paddleRight ?? ''}:${vehState.boatWaterPatchVisible ? 1 : 0}`;
      const now = Date.now();
      if (!complete && !transientEntity(entity)) {
        const prev = lastSentEntityMotion.get(id);
        if (prev && prev.veh === vehKey) {
          const selfPos = bot.entity?.position;
          const horiz = selfPos ? Math.hypot(pos.x - selfPos.x, pos.z - selfPos.z) : 0;
          const dy = selfPos ? Math.abs(pos.y - selfPos.y) : 0;
          const far = horiz > 42 || dy > 24;
          const mid = !far && (horiz > 22 || dy > 16);
          const minIntervalMs = far ? 500 : mid ? 220 : 0;
          const posEps = far ? 0.18 : mid ? 0.08 : 0.03;
          const yawEps = far ? 0.30 : mid ? 0.15 : 0.06;
          if (pos.x === prev.x && pos.y === prev.y && pos.z === prev.z && headYaw === prev.yaw) return;
          const small = Math.abs(pos.x - prev.x) < posEps
            && Math.abs(pos.y - prev.y) < posEps
            && Math.abs(pos.z - prev.z) < posEps
            && Math.abs(headYaw - prev.yaw) < yawEps;
          if (now - prev.at < minIntervalMs || (small && !trailing)) {
            // Retain one live reference, not a position history. A final sub-epsilon
            // stop must settle too, without scheduling per-entity timers.
            const due = Math.max(prev.at + minIntervalMs, small ? now + 150 : now);
            pendingEntities.set(id, { entity, full: false, due });
            return;
          }
        }
      }
      lastSentEntityMotion.set(id, { x: pos.x, y: pos.y, z: pos.z, yaw: headYaw, veh: vehKey, at: now });
      if (fullEntity) {
        if (viewerPeerDowned(bot, entity.uuid, entity.id)) sentDowned.add(id);
        else sentDowned.delete(id);
        headTextures.observeValue(fullEntity);
      }
      socket.emit(complete ? 'entity' : 'entityMoved', fullEntity ??
        { id: entity.id, pos: { x: pos.x, y: pos.y, z: pos.z }, position: { x: pos.x, y: pos.y, z: pos.z },
          headYaw: (entity as unknown as { headYaw?: number }).headYaw, ...vehState,
          ...(transientEntity(entity) && velocity && [velocity.x, velocity.y, velocity.z].every(Number.isFinite)
            ? { velocity: { x: velocity.x, y: velocity.y, z: velocity.z } } : {}) });
      if (entity.vehicle || entity.passengers?.length) riders.add(entity.id);
      else riders.delete(entity.id);
      knownEntities.add(id);
    };
    const queueEntity = (entity: ViewerEntity, full = false) => {
      if (!active || resetting || !entity || entity.id === undefined || retired.has(entity)) return;
      if (!nearby(entity)) { leaveRange(entity); return; }
      const id = String(entity.id);
      if (pendingEntities.size >= 256 && !pendingEntities.has(id)) {
        if (!transientEntity(entity) && !knownEntities.has(id)) outside.add(entity.id);
        return;
      }
      outside.delete(entity.id);
      pendingEntities.set(id, { entity, full: full || pendingEntities.get(id)?.full === true });
      if (transientEntity(entity) && entityTransportWritable()) {
        const pending = pendingEntities.get(id);
        if (pending) { pendingEntities.delete(id); sendEntity(pending.entity, pending.full); }
      }
    };
    const entitySpawn = (entity: ViewerEntity) => queueEntity(entity, true);
    const entityMoved = (entity: ViewerEntity) => queueEntity(entity);
    const entityUpdate = (entity: ViewerEntity) => queueEntity(entity, true);
    // Revisit in slices even at rest: queue pressure or a full stream may have
    // deferred a stationary spawn. Never requeue a distant actor into a full stream.
    const revisitOutside = () => {
      const eye = bot.entity?.position;
      const full = knownEntities.size >= 128;
      if (!eye || !outside.size || (full && !replaceable.length)) return;
      if (!scan) {
        const now = Date.now();
        if (scanX === eye.x && scanZ === eye.z && now - lastOutsideScan < 500) return;
        lastOutsideScan = now;
        scanX = eye.x; scanZ = eye.z;
        scan = outside.values();
      }
      for (let i = 0; i < 48 && pendingEntities.size < 256; i++) {
        const next = scan.next();
        if (next.done) { scan = undefined; break; }
        const entity = bot.entities[next.value];
        if (!entity || !eligible(entity)) outside.delete(next.value);
        else if (nearby(entity) && (!full || priorityActor(entity))) queueEntity(entity, true);
      }
    };
    const playerUpdated = (player: mineflayer.Player) => {
      const entity=player.entity??(player.uuid?Object.values(bot.entities??{}).find(candidate=>candidate.name==='player'&&candidate.uuid===player.uuid):undefined);
      if(entity)queueEntity(entity,true);
    };
    // set_passengers does not guarantee entityMoved or metadata events. Refresh
    // both ends, including detached riders, on the next bounded transport tick.
    const seats = () => { seatsChanged = true; };
    protocol.on('set_passengers', seats);
    let lastHull: ViewerEntity | null = null;
    let lastPose = '';
    // Local driving advances every 50 ms. Keep the general entity scan at
    // 100 ms, sampling only the driver's changed pose on intervening ticks.
    let driverOnly = false;
    const flushEntities = () => {
      if (resetting || !active) return;
      driverOnly = !driverOnly;
      const hull = viewerMount(bot);
      if ((driverOnly && (seatsChanged || !viewerDrivenBoat(bot))) || !entityTransportWritable()) return;
      // Local vehicle_move advances the simulated hull without emitting entityMoved.
      // Sample that pose for connected viewers, including the final paddle stop.
      const pose = hull ? JSON.stringify([hull.position, viewerVehicleState(bot, hull), bot.entity?.position, viewerRiderLook(bot)]) : '';
      if (seatsChanged || hull !== lastHull || pose !== lastPose) {
        if (lastHull && lastHull !== hull && bot.entities[lastHull.id] === lastHull) queueEntity(lastHull);
        if (hull) {
          // Emit hull, camera and rider from one synchronous sample. A pending
          // full refresh carries metadata and must not be lost on a fast tick.
          const id = String(hull.id);
          const pending = pendingEntities.get(id);
          pendingEntities.delete(id);
          sendEntity(hull, pending?.full === true);
        }
        position();
        lastHull = hull;
        lastPose = pose;
      }
      if (driverOnly) return;
      replaceable.length = 0;
      for (const id of knownEntities) {
        const entity = bot.entities[id];
        if (seatsChanged && entity && entity !== hull && (riders.has(entity.id) || entity.vehicle || entity.passengers?.length)) queueEntity(entity);
        if (!entity) removeEntity({ id: Number(id) } as ViewerEntity);
        else if (!nearby(entity)) leaveRange(entity);
        // Rescue receipts may arrive with no movement or metadata. Compare with
        // the last emitted pose, so a full pending queue retries on the next flush.
        else if (viewerPeerDowned(bot, entity.uuid, entity.id) !== sentDowned.has(id)) queueEntity(entity, true);
        else if (knownEntities.size + pendingEntities.size >= 128 && entity !== hull
          && entity.type !== 'player' && entity.name !== 'player' && !riders.has(entity.id)
          && !entity.vehicle && !entity.passengers?.length && !transientEntity(entity)
          && streamDistance(entity) > 22) replaceable.push(entity);
      }
      revisitOutside();
      if (hull?.passengers?.length) {
        for (const passenger of hull.passengers) {
          if (passenger && passenger !== bot.entity && passenger.isValid !== false) queueEntity(passenger);
        }
      }
      seatsChanged = false;
      const now = Date.now();
      for (const [id, { entity, full, due }] of pendingEntities) {
        if (due !== undefined && due > now) continue;
        pendingEntities.delete(id);
        if (bot.entities[id] !== entity) continue;
        sendEntity(entity, full, due !== undefined);
        if (entity.passengers?.length) {
          for (const passenger of entity.passengers) {
            if (passenger && passenger !== bot.entity && passenger.isValid !== false) sendEntity(passenger, false);
          }
        }
      }
    };
    // Down and recovery can both arrive between two motion ticks. Update only
    // already streamed actors, under the normal backpressure and range checks.
    // A congested socket catches up from the authoritative state on its next tick.
    const stopPeerPoses = onViewerPeersChanged(bot, () => {
      if (resetting || !entityTransportWritable()) return;
      for (const id of knownEntities) {
        const entity = bot.entities[id];
        if (!entity || viewerPeerDowned(bot, entity.uuid, entity.id) === sentDowned.has(id)) continue;
        if (!entityTransportWritable()) break;
        sendEntity(entity, true);
      }
    });
    const entityTimer = setInterval(flushEntities, 50);
    const publishDigging = () => {
      const block = bot.targetDigBlock;
      const pos = block?.position;
      const next = pos && [pos.x, pos.y, pos.z].every(Number.isInteger) ? `${pos.x},${pos.y},${pos.z}` : '';
      if (!next) {
        if (digKey) socket.emit('digProgress', { stage: null });
        digKey = ''; digStage = -1;
        return;
      }
      if (next !== digKey) {
        digKey = next; digStartedAt = Date.now(); digStage = -1;
        try { digDuration = Math.max(50, Math.min(30000, Number(bot.digTime(block)) || 1000)); }
        catch { digDuration = 1000; }
      }
      const stage = Math.max(0, Math.min(9, Math.floor((Date.now() - digStartedAt) / digDuration * 10)));
      if (stage !== digStage) {
        digStage = stage;
        socket.emit('digProgress', { x: pos!.x, y: pos!.y, z: pos!.z,
          stage, blockName: block!.name, mergedShape: diggingShape(block!) });
      }
    };
    let lastAvatarSig = '';
    let lastAvatarSentAt = 0;
    const quant = (n: unknown, step = 0.05) => typeof n === 'number' && Number.isFinite(n) ? Math.round(n / step) * step : 0;
    const publishAvatar = (force = false) => {
      if (active && bot.entity && (force || entityTransportWritable())) {
        const state = avatarState(bot, sequence + 1, shieldRaised, options.remoteTextures, ownSkin, shieldHand);
        const now = Date.now();
        const ent = state.entity as Record<string, unknown> | undefined;
        const pos = ent?.pos as { x?: number; y?: number; z?: number } | undefined;
        const vel = state.velocity as { x?: number; y?: number; z?: number } | undefined;
        const sig = JSON.stringify({
          ...state,
          seq: 0,
          sequence: 0,
          capturedAt: 0,
          horizontalSpeed: quant(state.horizontalSpeed, 0.05),
          verticalSpeed: quant(state.verticalSpeed, 0.05),
          velocity: vel ? { x: quant(vel.x, 0.05), y: quant(vel.y, 0.05), z: quant(vel.z, 0.05) } : null,
          entity: ent ? {
            ...ent,
            pos: pos ? { x: quant(pos.x, 0.1), y: quant(pos.y, 0.1), z: quant(pos.z, 0.1) } : null,
            yaw: quant(ent.yaw, 0.15),
            pitch: quant(ent.pitch, 0.15),
            headYaw: quant(ent.headYaw, 0.15),
          } : null,
        });
        if (sig !== lastAvatarSig || now - lastAvatarSentAt >= 4_000) {
          sequence++;
          state.seq = sequence;
          state.sequence = sequence;
          lastAvatarSig = sig;
          lastAvatarSentAt = now;
          socket.emit('avatarState', state);
        }
        publishDigging();
      }
    };
    const avatarTimer = setInterval(publishAvatar, 150);
    let pendingPosition: Vec3 | null = null;
    const requestedChunks = new Map<string, ChunkOrigin>();
    let chunkWork: Promise<void> | null = null;
    let repairPending = false;
    let chunkRepairTimer: ReturnType<typeof setTimeout> | undefined;
    let lastClientChunkRequestAtMs = -Infinity;
    const canStreamChunks = () => !overlay && active && initialized && !resetting && bot.entity && socket.connected;
    const repairMissingChunks = async () => {
      clearTimeout(chunkRepairTimer);
      try {
        const cx = Math.floor(worldView.lastPos.x / 16);
        const cz = Math.floor(worldView.lastPos.z / 16);
        for (const key of Array.from(streamedChunks)) {
          const [x, z] = key.split(',').map(Number);
          if (!isChunkInView({ x, z }, cx, cz, viewDistance)) {
            worldView.unloadChunk(new Vec3(x, 0, z));
          }
        }
        const hasColumn = (x: number, z: number) => Boolean(bot.world.getColumn(x, z));
        const coords: ChunkOrigin[] = [];
        const selectedKeys = new Set(streamedChunks);
        for (const [key, origin] of requestedChunks) {
          if (coords.length >= MAX_CHUNKS_PER_REPAIR) break;
          requestedChunks.delete(key);
          if (!isChunkInView(origin, cx, cz, viewDistance) || !hasColumn(origin.x / 16, origin.z / 16)) continue;
          coords.push(origin);
          selectedKeys.add(key);
        }
        const remaining = MAX_CHUNKS_PER_REPAIR - coords.length;
        if (remaining > 0) {
          coords.push(...nearestMissingChunkCoords(cx, cz, viewDistance, selectedKeys, hasColumn, remaining).coords);
        }
        let retried = 0;
        for (const { x, z } of coords) {
          if (!canStreamChunks()) return;
          awaitingRepairChunk = `${x},${z}`;
          repairChunkEmitted = false;
          await worldView.loadChunk(new Vec3(x, 0, z));
          if (repairChunkEmitted) retried++;
        }
        if (canStreamChunks()) {
          socket.emit('chunkStreamState', { streamed: streamedChunks.size, expected: expectedStreamedChunkCount(viewDistance), retried });
        }
      } finally {
        awaitingRepairChunk = undefined;
        if (canStreamChunks()) chunkRepairTimer = setTimeout(scheduleChunkRepair, CHUNK_REPAIR_INTERVAL_MS);
      }
    };
    const queueChunkWork = () => {
      if (!canStreamChunks() || chunkWork || (!pendingPosition && !repairPending)) return;
      chunkWork = (async () => {
        while (canStreamChunks() && (pendingPosition || repairPending)) {
          if (pendingPosition) {
            const next = pendingPosition;
            pendingPosition = null;
            const prevCx = Math.floor(worldView.lastPos.x / 16);
            const prevCz = Math.floor(worldView.lastPos.z / 16);
            await worldView.updatePosition(next);
            const nextCx = Math.floor(worldView.lastPos.x / 16);
            const nextCz = Math.floor(worldView.lastPos.z / 16);
            repairPending ||= nextCx !== prevCx || nextCz !== prevCz;
          }
          if (repairPending && canStreamChunks()) {
            repairPending = false;
            await repairMissingChunks().catch(() => {});
          }
        }
      })().catch(() => { socket.disconnect(true); }).finally(() => {
        chunkWork = null;
        queueChunkWork();
      });
    };
    const scheduleChunkRepair = () => {
      if (!canStreamChunks()) return;
      repairPending = true;
      queueChunkWork();
    };
    const updateChunkPosition = () => {
      if (!canStreamChunks()) return;
      pendingPosition = bot.entity.position.clone();
      queueChunkWork();
    };
    const onRequestMissingChunks = (payload: unknown) => {
      if (!canStreamChunks()) return;
      const now = performance.now();
      if (now - lastClientChunkRequestAtMs < CLIENT_CHUNK_REQUEST_INTERVAL_MS) return;
      const cx = Math.floor(bot.entity.position.x / 16);
      const cz = Math.floor(bot.entity.position.z / 16);
      const requested = parseMissingChunkRequest(payload, cx, cz, viewDistance);
      if (requested.length === 0) return;
      lastClientChunkRequestAtMs = now;
      for (const origin of requested) {
        if (requestedChunks.size >= MAX_CLIENT_MISSING_CHUNK_REQUEST) break;
        requestedChunks.set(`${origin.x},${origin.z}`, origin);
      }
      if (requestedChunks.size > 0) scheduleChunkRepair();
    };
    let ownEntitySent = false;
    let lastOwnAppearanceKey = '';
    let lastStreamedChunkCenter: { cx: number; cz: number } | null = null;
    let chunkShiftTimer: ReturnType<typeof setTimeout> | undefined;
    const ownAppearanceKey = () => {
      const entity = bot.entity as unknown as Record<string, unknown>;
      const inventory = (bot.inventory ?? {}) as unknown as { slots?: unknown[]; hotbarStart?: number };
      const slots = inventory?.slots ?? [];
      const selected = Math.max(0, Math.min(8, Number(bot.quickBarSlot) || 0));
      const hotbarStart = Number.isInteger(inventory?.hotbarStart) ? inventory.hotbarStart! : 36;
      const equipped = (entity.equipment as unknown[] | undefined) ?? [];
      const uuid = bot._client?.uuid ?? bot.player?.uuid ?? bot.entity.uuid;
      const skin = viewerPlayerSkin(bot, bot.username, uuid, options.remoteTextures);
      const burning = Boolean((entity as { isOnFire?: boolean }).isOnFire) ||
        (Number((entity.metadata as unknown[] | undefined)?.[0]) & 1) !== 0;
      const veh = viewerVehicleState(bot, bot.entity);
      return JSON.stringify([
        bot.entity.id, bot.entity.width, bot.entity.height, bot.username, uuid,
        selected,
        viewerObjectTag(slots[hotbarStart + selected]),
        viewerObjectTag(slots[45]),
        viewerObjectTag(equipped[2]),
        viewerObjectTag(equipped[3]),
        viewerObjectTag(equipped[4]),
        viewerObjectTag(equipped[5]),
        viewerBodyState(bot),
        viewerSleepState(bot),
        // Exclude continuously changing yaw/pitch/headYaw from appearance key so head turns
        // use lightweight position/entityMoved updates instead of full 4-5KB playerEntity packets.
        veh.riding, veh.vehicleId, veh.vehicleType, veh.seatIndex, veh.passengerIds,
        veh.paddleLeft, veh.paddleRight, veh.boatWaterPatchVisible,
        skin,
        ownSkin,
        burning,
      ]);
    };
    let lastPosEmitAt = 0;
    let lastPosX = NaN, lastPosY = NaN, lastPosZ = NaN, lastPosYaw = NaN, lastPosPitch = NaN;
    const position = (_position?: unknown, teleport = false) => {
      if (!active || !bot.entity) return;
      const pos = bot.entity.position;
      const look = viewerRiderLook(bot);
      const now = Date.now();
      const appKey = ownAppearanceKey();
      const appearanceChanged = !ownEntitySent || appKey !== lastOwnAppearanceKey;
      if (!teleport && !appearanceChanged && now - lastPosEmitAt < 40
        && Math.abs(pos.x - lastPosX) < 0.04 && Math.abs(pos.y - lastPosY) < 0.04 && Math.abs(pos.z - lastPosZ) < 0.04
        && Math.abs(look.yaw - lastPosYaw) < 0.04 && Math.abs(look.pitch - lastPosPitch) < 0.04) {
        return;
      }
      lastPosEmitAt = now;
      lastPosX = pos.x; lastPosY = pos.y; lastPosZ = pos.z; lastPosYaw = look.yaw; lastPosPitch = look.pitch;
      socket.emit('position', { pos, ...look,
        addMesh: view === 'third', teleport: teleport === true });
      if (appearanceChanged) {
        lastOwnAppearanceKey = appKey;
        ownEntitySent = true;
        socket.emit(view === 'third' ? 'entity' : 'playerEntity', ownEntity(bot, options.remoteTextures, ownSkin));
      } else if (view === 'third') {
        socket.emit('entityMoved', {
          id: bot.entity.id,
          pos,
          position: pos,
          headYaw: (bot.entity as unknown as { headYaw?: number }).headYaw ?? look.yaw,
          ...viewerVehicleState(bot, bot.entity),
        });
      }
      const cx = Math.floor(pos.x / 16);
      const cz = Math.floor(pos.z / 16);
      if (teleport === true || lastStreamedChunkCenter === null) {
        clearTimeout(chunkShiftTimer);
        chunkShiftTimer = undefined;
        lastStreamedChunkCenter = { cx, cz };
        updateChunkPosition();
      } else {
        // Require moving >= 4 blocks past the chunk boundary (12 blocks from streamed chunk center)
        // plus a short debounce so building/fighting along a chunk edge doesn't thrash loadChunk/unloadChunk.
        const centerX = (lastStreamedChunkCenter.cx + 0.5) * 16;
        const centerZ = (lastStreamedChunkCenter.cz + 0.5) * 16;
        if (Math.abs(pos.x - centerX) >= 12 || Math.abs(pos.z - centerZ) >= 12) {
          if (chunkShiftTimer === undefined) {
            chunkShiftTimer = setTimeout(() => {
              chunkShiftTimer = undefined;
              if (!canStreamChunks() || !bot.entity) return;
              const cur = bot.entity.position;
              const nextCx = Math.floor(cur.x / 16);
              const nextCz = Math.floor(cur.z / 16);
              if (lastStreamedChunkCenter && (Math.abs(cur.x - (lastStreamedChunkCenter.cx + 0.5) * 16) >= 12
                || Math.abs(cur.z - (lastStreamedChunkCenter.cz + 0.5) * 16) >= 12)) {
                lastStreamedChunkCenter = { cx: nextCx, cz: nextCz };
                updateChunkPosition();
              }
            }, 350);
          }
        }
      }
    };
    const moved = () => { if (!viewerDrivenBoat(bot)) position(); };
    const forcedPosition = () => position(undefined, true);
    const time = () => { socket.emit('time', bot.time.timeOfDay); };
    let climate: ReturnType<typeof viewerBiomeClimate> = {};
    const weather = () => {
      const raining = isRaining(bot);
      socket.emit('weather', { raining, thunder: raining ? bot.thunderState : 0, ...climate });
    };
    let lastBossBarSnapshot: string | null = null;
    const publishBossBars = () => {
      if (!active || !socket.connected) return;
      const bars = viewerBossBars((bot as typeof bot & { bossBars?: unknown }).bossBars);
      const snapshot = JSON.stringify(bars);
      if (snapshot === lastBossBarSnapshot) return;
      lastBossBarSnapshot = snapshot;
      socket.emit('bossBars', bars);
    };
    const stopBossBars = observeViewerBossBars(bot, publishBossBars);
    // Reconcile missed Mineflayer deletion events without reviving temporary XP bars.
    const bossBarTimer = setInterval(publishBossBars, 5_000);
    let lastBiome = '';
    const biome = () => {
      if (!active || !bot.entity || !socket.connected) return;
      const position = bot.entity.position.floored();
      let name = '';
      let id: number | undefined;
      try {
        const blockBiome = bot.blockAt(position)?.biome as { name?: string; id?: number } | undefined;
        name = blockBiome?.name || '';
        id = blockBiome?.id;
        if (!name) {
          const chunkX = Math.floor(position.x / 16), chunkZ = Math.floor(position.z / 16);
          const column = bot.world.getColumn(chunkX, chunkZ) as unknown as {
            getBiome?: (point: unknown) => number | { id?: number; name?: string };
          } | null;
          const value = column?.getBiome?.(position.offset(-chunkX * 16, 0, -chunkZ * 16));
          if (typeof value === 'number') id ??= value;
          else if (value) { id ??= value.id; name ||= value.name || ''; }
        }
      } catch { /* chunk may still be arriving */ }
      const biomes = bot.registry as typeof bot.registry & {
        biomes?: Record<number, { name?: string }>;
        biomesArray?: Array<{ id: number; name: string }>;
      };
      if (!name && Number.isInteger(id)) name = biomes.biomes?.[id!]?.name || biomes.biomesArray?.find(entry => entry.id === id)?.name || '';
      const originalBiome = Number.isInteger(id) ? biomes.biomes?.[id!] : undefined;
      climate = viewerBiomeClimate(originalBiome ?? biomes.biomesArray?.find(entry =>
        Number.isInteger(id) ? entry.id === id : entry.name === name));
      if (!name) name = 'unknown';
      const dimension = String(bot.game.dimension || 'minecraft:overworld');
      const scope = biomeScope();
      const key = JSON.stringify([dimension, name, id, scope]);
      if (key === lastBiome) return;
      lastBiome = key;
      socket.emit('biome', { ...scope, name, dimension, id: Number.isInteger(id) ? id : null, ...climate });
      weather();
    };
    const biomeTimer = setInterval(biome, 1200);
    const chunkUnload = (position: unknown) => {
      if (!overlay && active && position && typeof position === 'object') worldView.unloadChunk(position);
    };
    const otherSwing = (entity: ViewerEntity) => {
      if (active && entity && entity !== bot.entity && nearby(entity)) {
        socket.emit('entityAnimation', { id: entity.id, animation: 'oneSwing' });
      }
    };
    const onViewerDamageEvent = (packet: {
      entityId?: number; sourceCauseId?: number; sourceDirectId?: number; nativeDecodedIds?: boolean;
    }) => {
      if (!active || packet?.entityId !== bot.entity?.id) return;
      const decode = (id: unknown): number | null => {
        if (!Number.isSafeInteger(id)) return null;
        const n = id as number;
        return packet.nativeDecodedIds ? (n >= 0 ? n : null) : (n > 0 ? n - 1 : null);
      };
      const causeId = decode(packet.sourceCauseId);
      const directId = decode(packet.sourceDirectId);
      const targetId = causeId !== null && causeId !== bot.entity?.id ? causeId
        : (directId !== null && directId !== bot.entity?.id ? directId : null);
      if (targetId === null) return;
      const attacker = bot.entities[targetId];
      if (!attacker?.position || attacker.isValid === false) return;
      noteNativeAggressor(bot, attacker);
      queueEntity(attacker, true);
    };
    const entityHurt = (entity: ViewerEntity) => {
      if (active && entity && (entity === bot.entity || nearby(entity))) {
        socket.emit('entityDamage', { id: entity.id, isSelf: entity === bot.entity });
      }
    };
    const resetWorld = () => {
      if (!active || resetting) return;
      resetting = true;
      socket.emit('viewerReset');
      setTimeout(stop, 50);
    };
    const stop = () => {
      if (!active) return;
      active = false;
      stopContent?.();
      stopAgentVisuals();
      stopAppearance?.();
      stopCompanions?.();
      stopObserver?.();
      captureLease?.stop();
      if (captureKey && captureLeases.get(captureKey) === captureLease) captureLeases.delete(captureKey);
      releaseSlot();
      viewerSockets.delete(socket);
      stopSvcAudio?.();
      socket.off('svcVoiceSubscribe', toggleSvcAudio);
      bot.off('move', moved); bot.off('forcedMove', forcedPosition);
      bot.off('time', time);
      protocol.off('game_state_change', weather);
      bot.off('respawn', resetWorld);
      bot.off('chunkColumnUnload', chunkUnload);
      bot.off('entitySpawn', entitySpawn); bot.off('entityMoved', entityMoved);
      bot.off('entityUpdate', entityUpdate); bot.off('entityEquip', entityUpdate);
      bot.off('playerUpdated', playerUpdated); bot.off('playerJoined', playerUpdated);
      bot.off('entityGone', retireEntity);
      bot.off('entityDead', retireEntity);
      bot.off('entitySwingArm', otherSwing);
      bot.off('entityHurt', entityHurt);
      protocol.off('damage_event', onViewerDamageEvent);
      stopBossBars();
      clearInterval(bossBarTimer);
      protocol.off('craft_progress_bar', onWindowProperty);
      protocol.off('tile_entity_data', onBlockEntityData);
      clearInterval(avatarTimer);
      clearTimeout(chunkRepairTimer);
      clearTimeout(chunkShiftTimer);
      clearTimeout(blockEntityTimer);
      requestedChunks.clear();
      socket.off('requestMissingChunks', onRequestMissingChunks);
      stopPeerPoses();
      clearInterval(entityTimer);
      clearInterval(biomeTimer);
      clearInterval(containerTimer);
      stopContainerObservation();
      stopInteractions();
      clearInterval(scoreboardTimer);
      clearInterval(minimapTimer);
      clearInterval(lightTimer);
      protocol.off('set_passengers', seats);
      pendingEntities.clear(); knownEntities.clear(); sentDowned.clear(); riders.clear(); lastSentEntityFullSig.clear();
      lastSentEntityMotion.clear(); outside.clear(); scan = undefined;
      if (!overlay) worldView.removeListenersFromBot(bot);
      sessions.delete(stop);
      socket.disconnect(true);
    };
    sessions.add(stop);
    if (capture) {
      captureLease = new ViewerCaptureLease(stop, CAPTURE_SESSION_MS);
      if (captureKey) captureLeases.set(captureKey, captureLease);
    }
    viewerSockets.add(socket);
    socket.on('requestMissingChunks', onRequestMissingChunks);
    if (svcViewerAudio) socket.on('svcVoiceSubscribe', toggleSvcAudio);
    socket.once('disconnect', stop);
    socket.emit('version', bot.version);
    socket.emit('svcVoiceAvailable', !!svcViewerAudio);
    const initialBuildings = options.buildingCatalog?.() ?? [];
    if (initialBuildings.length > 0) socket.emit('buildingCatalog', initialBuildings);
    publishInteraction();
    socket.emit('tacticalRoute', latestRoute);
    if (latestSkills) socket.emit('skillsState', latestSkills);
    if (recentCastCue && Date.now() - recentCastCue.atMs < 4_000)
      socket.emit('castCue', recentCastCue.cue);
    for (const effect of Object.values((bot.entity as unknown as { effects?: Record<number, { id: number; amplifier: number; duration: number }> }).effects ?? {})) {
      socket.emit('presentationEvent', { kind: 'effect', self: true, active: true, id: effect.id,
        ...effectDetails(effect.id), amplifier: effect.amplifier, durationTicks: remainingEffectTicks(effect) });
    }
    socket.emit('biome', { ...biomeScope(), name: 'unknown', dimension: String(bot.game.dimension || 'minecraft:overworld'), id: null });
    bot.on('move', moved); bot.on('forcedMove', forcedPosition);
    bot.on('time', time);
    protocol.on('game_state_change', weather);
    bot.on('respawn', resetWorld);
    bot.on('chunkColumnUnload', chunkUnload);
    bot.on('entitySpawn', entitySpawn); bot.on('entityMoved', entityMoved);
    bot.on('entityUpdate', entityUpdate); bot.on('entityEquip', entityUpdate);
    bot.on('playerUpdated', playerUpdated); bot.on('playerJoined', playerUpdated);
    bot.on('entityGone', retireEntity);
    bot.on('entityDead', retireEntity);
    bot.on('entitySwingArm', otherSwing);
    bot.on('entityHurt', entityHurt);
    protocol.on('damage_event', onViewerDamageEvent);
    if (!overlay) worldView.listenToBot(bot);
    for (const entity of Object.values(bot.entities)) entitySpawn(entity);
    flushEntities();
    time(); weather(); publishBossBars(); position(); biome(); publishAvatar(true); publishContainer(); publishScoreboard(); publishMinimap(); publishLight();
    // A transparent OBS session consumes HUD and subject updates, not world columns.
    if (overlay) return;
    void worldView.init(bot.entity.position).then(() => {
      if (!active || resetting) return;
      initialized = true;
      // WorldView yields between its initial batches, so a timer alone can
      // publish only part of the initial entity state on slower hosts.
      if (chunkEntities.size > 0) publishBlockEntities();
      lastStreamedChunkCenter = {
        cx: Math.floor(bot.entity.position.x / 16),
        cz: Math.floor(bot.entity.position.z / 16),
      };
      updateChunkPosition();
      scheduleChunkRepair();
    }).catch(() => socket.disconnect(true));
  }
  first.on('connection', (socket) => accept(socket, 'first'));
  third.on('connection', (socket) => accept(socket, 'third'));

  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(options.port, '127.0.0.1', () => { server.off('error', reject); resolve(); });
    });
  } catch (error) {
    content?.dispose();
    bot.off('spawn',registerViewerState);
    agentVisuals.dispose();
    appearance?.dispose();
    companions?.dispose();
    observer?.dispose();
    first.close(); third.close();
    throw error;
  }
  protocol.on('custom_payload', onSkillPacket);
  (bot as unknown as EventEmitter).on('path_update', onPathUpdate);
  (bot as unknown as EventEmitter).on('goal_updated', onGoalUpdated);
  (bot as unknown as EventEmitter).on('goal_reached', onGoalReached);
  protocol.on('open_window', onWindowOpened);
  protocol.on('trade_list', onTradeList);
  const initialMana = options.agentMana?.();
  if (initialMana !== undefined) {
    agentManaSeen = true;
    latestSkills = { ...(latestSkills ?? { schemaVersion: 1, skills: [], abilities: [] }),
      mana: initialMana, source: 'plugin', observedAt: Date.now() };
  }
  protocol.on('packet', onPacketObserved);
  protocol.on('spawn_entity', onSpawnEntity);
  bot.on('entityGone', forgetFishingBobberOwner);
  protocol.on('world_particles', onParticle);
  protocol.on('explosion', onExplosion);
  (bot as unknown as EventEmitter).on('blockPlaced', onBlockPlaced);
  protocol.on('world_event', onWorldEvent);
  const onMinimapBlockChange = () => { minimapWorldEpoch++; };
  protocol.on('block_change', mining.blockChange);
  protocol.on('block_change', onMinimapBlockChange);
  const sectionUpdates = bot.registry.supportFeature?.('usesMultiblockSingleLong')
    && bot.registry.supportFeature?.('usesMultiblock3DChunkCoords');
  if (sectionUpdates) {
    protocol.on('multi_block_change', mining.sectionChange);
    protocol.on('multi_block_change', onMinimapBlockChange);
  }
  protocol.on('collect', onCollect);
  protocol.on('entity_effect', onEntityEffect);
  protocol.on('remove_entity_effect', onRemoveEntityEffect);
  protocol.on('set_cooldown', onCooldown);
  protocol.on('advancements', onAdvancements);
  const stopCastCommands = observeViewerCastCommands(bot, onCastCommand);
  bot.on('message', onCastMessage);
  bot.on('message', onViewerMessage);
  bot.on('title', onViewerTitle);
  (bot as unknown as EventEmitter).on('title_times', onViewerTitleTimes);
  (bot as unknown as EventEmitter).on('title_clear', onViewerTitleClear);
  bot.on('actionBar', onViewerActionBar);
  bot.on('death', onViewerDeath);
  const publishSoundStop = (event: unknown) => {
    for (const socket of viewerSockets) if (socket.connected) socket.emit('worldSoundStop', event);
  };
  const resetSound = () => { mining.reset(); fishingBobberOwners.clear(); publishSoundStop({}); };
  const focusEvent=(event:{mode?:string})=>{
    if(!closed && ['peaceful','explore','combat'].includes(event?.mode??''))
      for(const socket of viewerSockets)if(socket.connected)socket.emit('perceptionFocus',{mode:event.mode});
  };
  (bot as unknown as EventEmitter).on('perceptionFocus',focusEvent);
  const stopSounds = observeViewerSounds(protocol as unknown as EventEmitter,
    soundRegistry.registry,
    id => id === bot.entity?.id ? bot.entity.position : bot.entities[id]?.position,
    event => {
      if (!closed) for (const socket of viewerSockets) if (socket.connected) socket.emit('worldSound', event);
    }, publishSoundStop);
  bot.on('respawn', resetSound);
  const detachEnd = onConnectionEnd(bot, resetSound);
  const stopMiningPackets = observeSentPackets(protocol, mining.outgoing);
  const stopVehicles = observeViewerVehicles(bot);

  const stopArmAnimation = observeViewerArmAnimation(protocol, (hand) => {
    if (closed || !bot.entity) return;
    const event = { id: bot.entity.id, isSelf: true, animation: 'oneSwing', hand };
    for (const socket of viewerSockets) if (socket.connected) socket.emit('entityAnimation', event);
  });
  const stopAttack = observeViewerAttack(protocol, (targetId) => {
    if (closed) return;
    const target = bot.entities[targetId];
    if (!target?.position) return;
    const cue = { id: targetId, name: target.displayName || target.name || '目标',
      position: { x: target.position.x, y: target.position.y, z: target.position.z } };
    for (const socket of viewerSockets) if (socket.connected) socket.emit('tacticalAttack', cue);
  });
  const stopRangedUse = observeViewerRangedUse(protocol, () => bot.heldItem?.name, (event) => {
    if (closed) return;
    for (const socket of viewerSockets) if (socket.connected) socket.emit('rangedUse', event);
  });
  const stopShieldUse = observeViewerShieldUse(protocol, () => bot.inventory?.slots?.[45]?.name,
    (raised, hand) => { shieldRaised = raised; shieldHand = hand ?? 'offhand'; }, () => bot.heldItem?.name);
  const stopFishing = observeViewerFishingCatch(bot, event => {
    if (!closed) for (const socket of viewerSockets) if (socket.connected) socket.emit('fishingCatch', event);
  }, viewerItem);
  const stopInventoryPreview = observeViewerInventoryPreview(bot as unknown as EventEmitter &
    { currentWindow?: unknown }, event => {
    for (const socket of viewerSockets) if (socket.connected) socket.emit('inventoryPreview', event);
  });

  return {
    url: origin,
    agentViews,
    resources,
    publishBuildings(buildings?: readonly GodViewBuildingEntry[]) {
      if (closed) return;
      const list = buildings ?? options.buildingCatalog?.() ?? [];
      for (const socket of viewerSockets) if (socket.connected) socket.emit('buildingCatalog', list);
    },
    showcaseBuilding(event: GodViewShowcaseEvent) {
      if (closed) return;
      const list = options.buildingCatalog?.() ?? [];
      for (const socket of viewerSockets) {
        if (!socket.connected) continue;
        if (list.length > 0) socket.emit('buildingCatalog', list);
        socket.emit('godViewShowcase', event);
      }
    },
    async close() {
      if (closed) return;
      closed = true;
      agentViews.clear();
      content?.dispose();
      bot.off('spawn',registerViewerState);
      agentVisuals.dispose();
      appearance?.dispose();
      companions?.dispose();
      observer?.dispose();
      speechRelay?.close();
      stopInventoryPreview();
      (bot as unknown as EventEmitter).off('path_update', onPathUpdate);
      (bot as unknown as EventEmitter).off('goal_updated', onGoalUpdated);
      (bot as unknown as EventEmitter).off('goal_reached', onGoalReached);
      protocol.off('custom_payload', onSkillPacket);
      protocol.off('open_window', onWindowOpened);
      protocol.off('trade_list', onTradeList);
      protocol.off('packet', onPacketObserved);
      protocol.off('spawn_entity', onSpawnEntity);
      bot.off('entityGone', forgetFishingBobberOwner);
      clearTimeout(routeTimer);
      routeTimer = undefined;
      protocol.off('world_particles', onParticle);
      protocol.off('explosion', onExplosion);
      (bot as unknown as EventEmitter).off('blockPlaced', onBlockPlaced);
      protocol.off('world_event', onWorldEvent);
      protocol.off('block_change', mining.blockChange);
      protocol.off('block_change', onMinimapBlockChange);
      if (sectionUpdates) {
        protocol.off('multi_block_change', mining.sectionChange);
        protocol.off('multi_block_change', onMinimapBlockChange);
      }
      bot.off('chunkColumnLoad', bumpMinimapEpoch);
      bot.off('chunkColumnUnload', bumpMinimapEpoch);
      mining.reset();
      protocol.off('collect', onCollect);
      protocol.off('entity_effect', onEntityEffect);
      protocol.off('remove_entity_effect', onRemoveEntityEffect);
      protocol.off('set_cooldown', onCooldown);
      protocol.off('advancements', onAdvancements);
      stopCastCommands();
      bot.off('message', onCastMessage);
      bot.off('message', onViewerMessage);
      bot.off('title', onViewerTitle);
      (bot as unknown as EventEmitter).off('title_times', onViewerTitleTimes);
      (bot as unknown as EventEmitter).off('title_clear', onViewerTitleClear);
      bot.off('actionBar', onViewerActionBar);
      bot.off('death', onViewerDeath);
      bot.off('respawn', resetSound);
      detachEnd();
      publishSoundStop({});
      stopSounds();
      (bot as unknown as EventEmitter).off('perceptionFocus',focusEvent);
      stopFishing();
      stopShieldUse();
      stopRangedUse();
      stopAttack();
      stopArmAnimation();
      stopVehicles();
      stopMiningPackets();
      for (const stop of [...sessions]) stop();
      // Both views share this HTTP server. A stalled stream or unacknowledged WS close
      // would otherwise hold up generation disposal and prevent the next viewer from binding.
      const drain = setTimeout(() => {
        for (const socket of transports) socket.destroy();
      }, VIEWER_DRAIN_GRACE_MS);
      try {
        await Promise.all([first.close(), third.close()]);
      } finally {
        clearTimeout(drain);
      }
    },
  };
}
