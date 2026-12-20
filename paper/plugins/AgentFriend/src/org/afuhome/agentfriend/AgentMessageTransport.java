package org.afuhome.agentfriend;

import com.comphenix.protocol.*;
import com.comphenix.protocol.events.*;
import com.comphenix.protocol.wrappers.WrappedChatComponent;
import com.google.gson.JsonObject;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.concurrent.ConcurrentHashMap;
import io.papermc.paper.adventure.AdventureComponent;
import net.kyori.adventure.key.Key;
import net.kyori.adventure.nbt.api.BinaryTagHolder;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.TranslatableComponent;
import net.kyori.adventure.text.TranslationArgument;
import net.kyori.adventure.text.event.DataComponentValueConverterRegistry;
import net.kyori.adventure.text.event.HoverEvent;
import net.minecraft.network.protocol.game.ClientboundSystemChatPacket;
import org.bukkit.Bukkit;
import org.bukkit.NamespacedKey;
import org.bukkit.entity.Player;
import org.bukkit.event.*;
import org.bukkit.event.player.*;
import org.bukkit.event.server.PluginDisableEvent;
import org.bukkit.persistence.PersistentDataType;
import org.bukkit.plugin.messaging.PluginMessageListener;

/** Recipient-local opt-in transport. Client payloads can select presentation
 * only: they never authenticate, invoke commands, or read another player's data.
 * Unmodified Mineflayer retains private MC_* chat receipts. Native whispers and
 * combat/death/join messages are never intercepted. */
final class AgentMessageTransport implements Listener, PluginMessageListener {
    private final AgentFriendPlugin plugin;
    private final Set<UUID> payload = ConcurrentHashMap.newKeySet();
    private final Map<UUID, Long> joined = new ConcurrentHashMap<>(), manual = new ConcurrentHashMap<>();
    private final NamespacedKey summarySeen, agentSession, reconnectReady, cliHint;
    private final Map<UUID,long[]> cliWindows = new HashMap<>();
    private final ActivityBarLimiter activityBars=new ActivityBarLimiter();
    private final PacketAdapter packets;
    AgentMessageTransport(AgentFriendPlugin plugin) {
        this.plugin = plugin; summarySeen = new NamespacedKey(plugin, "entry_summary_seen_v1");
        agentSession = new NamespacedKey(plugin, "automation_session");
        reconnectReady = new NamespacedKey(plugin, "automation_reconnect");
        cliHint = new NamespacedKey(plugin, "cli_activity_hint");
        var messenger = Bukkit.getMessenger();
        messenger.registerOutgoingPluginChannel(plugin, AgentMessagePolicy.CHANNEL);
        messenger.registerIncomingPluginChannel(plugin, AgentMessagePolicy.CHANNEL, this);
        Bukkit.getPluginManager().registerEvents(this, plugin);
        packets = new PacketAdapter(plugin, ListenerPriority.HIGH, PacketType.Play.Server.SYSTEM_CHAT, PacketType.Play.Server.BOSS) {
            @Override public void onPacketSending(PacketEvent event) {
                if (event.isCancelled() || event.isPlayerTemporary() || event.getPlayer() == null) return;
                if(event.getPacketType()==PacketType.Play.Server.BOSS){activityBars.filter(event);return;}
                // Action bars and native player chat remain untouched.
                if (!(event.getPacket().getHandle() instanceof ClientboundSystemChatPacket packet) || packet.overlay()) return;
                var component = packet.content();
                if (component == null) return;
                // A broken item hover also fails in the network encoder for ordinary players,
                // even when this listener never asks for a JSON view of the message.
                if (component instanceof AdventureComponent wrapper) {
                    try {
                        Component original = wrapper.adventure$component();
                        Component repaired = ItemHovers.forTransport(original);
                        if (original != repaired) {
                            component = new AdventureComponent(repaired);
                            event.setPacket(new PacketContainer(event.getPacketType(), new ClientboundSystemChatPacket(component, false)));
                        }
                    } catch (RuntimeException | LinkageError undecodable) {
                        return; // Leave unrelated/unsupported component implementations intact.
                    }
                }
                Player p = event.getPlayer(); UUID id = p.getUniqueId(); long now = System.currentTimeMillis();
                boolean agent = AgentMessagePolicy.agent(p.getName());
                boolean joining = now - joined.getOrDefault(id, 0L) < 10_000 && now > manual.getOrDefault(id, 0L);
                if (!agent && !joining) return;
                // The native plain-text view never serializes item hover data. Registry-only mod
                // components cannot round-trip through ProtocolLib's JSON serializer.
                String text;
                try {
                    text=component.getString();
                    if (agent && launcherNotice(component)) { event.setCancelled(true); return; }
                } catch (RuntimeException | LinkageError undecodable) {
                    return; // Preserve the untouched packet for this recipient.
                }
                if (joining && AgentMessagePolicy.joinTip(text)) { event.setCancelled(true); return; }
                if (!agent || !(text.startsWith("MC_") || text.startsWith("{"))) return;
                JsonObject frame = AgentMessagePolicy.receipt(text);
                if (frame == null) return;
                byte[] bytes = frame.toString().getBytes(StandardCharsets.UTF_8);
                if (payload.contains(id) && bytes.length <= AgentMessagePolicy.MAX_BYTES) {
                    event.setCancelled(true);
                    // ProtocolLib may call on a Netty thread. Bukkit sends only on the main thread.
                    Runnable send = () -> { if (p.isOnline() && payload.contains(id)) p.sendPluginMessage(plugin, AgentMessagePolicy.CHANNEL, bytes); };
                    if (Bukkit.isPrimaryThread()) send.run(); else Bukkit.getScheduler().runTask(plugin, send);
                } else if (now > manual.getOrDefault(id, 0L)) {
                    String compact = AgentMessagePolicy.compact(text);
                    if (!compact.equals(text)) {
                        PacketContainer copy = event.getPacket().shallowClone();
                        copy.getChatComponents().write(0, WrappedChatComponent.fromText(compact)); event.setPacket(copy);
                    }
                }
            }
        };
        ProtocolLibrary.getProtocolManager().addPacketListener(packets);
    }
    // EvenMoreFish serializes SHOW_ITEM values as bare NBT tags. Youer 1.21.1 cannot
    // convert these to Paper data components. Keep native values, item/count, legacy
    // item NBT, formatting and click actions. Never mutate a shared component.
    static final class ItemHovers {
        private static final boolean HAS_PAPER_CONVERTER = DataComponentValueConverterRegistry.knownProviders()
                .contains(Key.key("adventure", "platform/paper"));
        static Component forTransport(Component original) {
            // Native Paper registers this converter. The Youer module path may not expose it.
            return HAS_PAPER_CONVERTER ? original : new ItemHovers().repair(original, 0);
        }
        private int remaining = 256;
        Component repair(Component node, int depth) {
            if (remaining <= 0 || depth > 32) return node;
            remaining--;
            var hover = node.hoverEvent();
            if (hover != null && hover.value() instanceof HoverEvent.ShowItem item) {
                if (item.dataComponents().values().stream().anyMatch(BinaryTagHolder.class::isInstance)) {
                    var kept = new LinkedHashMap<>(item.dataComponents());
                    kept.values().removeIf(BinaryTagHolder.class::isInstance);
                    node = node.hoverEvent(HoverEvent.showItem(item.dataComponents(kept)));
                }
            } else if (hover != null) {
                var repaired = hover.withRenderedValue(this::repair, depth + 1);
                if (repaired != hover) node = node.hoverEvent(repaired);
            }
            if (node instanceof TranslatableComponent translated) {
                var args = translated.arguments();
                List<TranslationArgument> changed = null;
                for (int i = 0; i < args.size() && remaining > 0; i++) {
                    if (!(args.get(i).value() instanceof Component arg)) continue;
                    Component repaired = repair(arg, depth + 1);
                    if (repaired != arg) {
                        if (changed == null) changed = new ArrayList<>(args);
                        changed.set(i, TranslationArgument.component(repaired));
                    }
                }
                if (changed != null) node = translated.arguments(changed);
            }
            var children = node.children();
            List<Component> changed = null;
            for (int i = 0; i < children.size() && remaining > 0; i++) {
                Component child = children.get(i), repaired = repair(child, depth + 1);
                if (repaired != child) {
                    if (changed == null) changed = new ArrayList<>(children);
                    changed.set(i, repaired);
                }
            }
            return changed == null ? node : node.children(changed);
        }
    }
    // Match only the two actual link actions of this opt-out prompt. Do not inspect
    // hover items, arbitrary text, private body content or a serialized copy of the packet.
    static boolean launcherNotice(net.minecraft.network.chat.Component root) {
        var pending = new ArrayDeque<Object>();
        pending.add(root);
        String command=null, url=null;
        for (int left=256; left>0 && !pending.isEmpty(); left--) {
            Object node=pending.removeLast();
            if (node instanceof AdventureComponent wrapper) node=wrapper.adventure$component();
            String value=null;
            List<?> children;
            if (node instanceof Component part) {
                if (part.clickEvent()!=null) value=part.clickEvent().value();
                children=part.children();
            } else if (node instanceof net.minecraft.network.chat.Component part) {
                var click=part.getStyle().getClickEvent();
                if (click!=null) value=click.getValue();
                children=part.getSiblings();
            } else return false;
            if (AgentMessagePolicy.IGNORE_CRACKED.equals(value)) command=value;
            if (AgentMessagePolicy.LAUNCHER_HELP.equals(value)) url=value;
            if (AgentMessagePolicy.launcherWarning(command,url)) return true;
            if (children.size()+pending.size()>=left) return false;
            pending.addAll(children);
        }
        return false;
    }
    void joined(Player p) {
        clearIdentity(p); // Saved evidence from an old connection is never reused.
        joined.put(p.getUniqueId(), System.currentTimeMillis());
        Bukkit.getScheduler().runTaskLater(plugin, () -> {
            if (!p.isOnline() || plugin.isObserver(p) || plugin.communication().compact(p)
                    || p.getPersistentDataContainer().has(summarySeen, PersistentDataType.BYTE)) return;
            p.sendMessage("§b[提示] 新手说明与玩法按需查看。命令：/mycli --help");
            p.getPersistentDataContainer().set(summarySeen, PersistentDataType.BYTE, (byte) 1);
        }, 50L);
    }
    private void clearIdentity(Player p) {
        var data=p.getPersistentDataContainer();data.remove(agentSession);data.remove(reconnectReady);data.remove(cliHint);
        cliWindows.remove(p.getUniqueId());
    }
    void forget(Player p) { UUID id = p.getUniqueId(); payload.remove(id); joined.remove(id); manual.remove(id); activityBars.forget(id);clearIdentity(p); }
    @Override public void onPluginMessageReceived(String channel, Player p, byte[] data) {
        if (!channel.equals(AgentMessagePolicy.CHANNEL) || !p.getListeningPluginChannels().contains(channel)) return;
        Boolean reconnect=AgentMessagePolicy.identity(data);
        if(reconnect!=null){
            p.getPersistentDataContainer().set(agentSession,PersistentDataType.INTEGER,p.getEntityId());
            p.getPersistentDataContainer().set(reconnectReady,PersistentDataType.BYTE,(byte)(reconnect?1:0));
            p.sendPluginMessage(plugin,channel,("{\"protocol\":1,\"type\":\"identity_ack\",\"reconnect\":"+reconnect+"}").getBytes(StandardCharsets.UTF_8));
            return; // Identity does not silently switch chat receipts to custom payloads.
        }
        if(!AgentMessagePolicy.hello(data))return;
        payload.add(p.getUniqueId());
        p.sendPluginMessage(plugin, channel, "{\"protocol\":1,\"type\":\"hello_ack\",\"transport\":\"payload\"}".getBytes(StandardCharsets.UTF_8));
    }
    @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
    public void command(PlayerCommandPreprocessEvent e) {
        String command = e.getMessage().toLowerCase(Locale.ROOT);
        if (command.matches("^/(?:agentfriend:)?mycli(?: .*)?$") || command.startsWith("/photohelp")) {
            long now=System.currentTimeMillis();
            long[] window=cliWindows.computeIfAbsent(e.getPlayer().getUniqueId(),id->new long[]{now,0});
            if(now-window[0]>60000){window[0]=now;window[1]=0;}
            if(++window[1]>=8)e.getPlayer().getPersistentDataContainer().set(cliHint,PersistentDataType.STRING,"frequent_cli");
            // The hint is advisory only, never authentication or restart permission.
            // Preserve full metadata only when the user explicitly asks for JSON.
            if (command.matches(".*(?:^| )--json(?: |$).*")) manual.put(e.getPlayer().getUniqueId(), System.currentTimeMillis() + 3000);
        }
    }
    @EventHandler public void disabled(PluginDisableEvent e) {
        if (e.getPlugin() != plugin) return;
        ProtocolLibrary.getProtocolManager().removePacketListener(packets);
        Bukkit.getMessenger().unregisterIncomingPluginChannel(plugin, AgentMessagePolicy.CHANNEL, this);
        Bukkit.getMessenger().unregisterOutgoingPluginChannel(plugin, AgentMessagePolicy.CHANNEL);
        Bukkit.getOnlinePlayers().forEach(this::clearIdentity);
        HandlerList.unregisterAll(this); payload.clear(); joined.clear(); manual.clear(); activityBars.clear();
    }
}
