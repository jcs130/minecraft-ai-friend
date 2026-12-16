package city.qideng.voice;

import city.qideng.session.Session;
import io.papermc.paper.dialog.Dialog;
import io.papermc.paper.registry.data.dialog.ActionButton;
import io.papermc.paper.registry.data.dialog.DialogBase;
import io.papermc.paper.registry.data.dialog.action.DialogAction;
import io.papermc.paper.registry.data.dialog.body.DialogBody;
import io.papermc.paper.registry.data.dialog.type.DialogType;
import java.time.Duration;
import java.util.*;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickCallback;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.format.TextColor;
import org.bukkit.Bukkit;
import org.bukkit.Material;
import org.bukkit.entity.Player;
import org.bukkit.inventory.ItemStack;

/** One-use, listener-bound native dialog. Opening a page never opts the player in. */
final class VoicePanel {
    static final TextColor GOLD=TextColor.color(0xFFDA85), TEAL=TextColor.color(0x82E8CE);
    static final TextColor TEXT=TextColor.color(0xF4EEE1), MUTED=TextColor.color(0xBFCCD6);
    private final Set<UUID> prompted=new HashSet<>();
    private final Map<UUID,UUID> windows=new HashMap<>();
    private final QidengVoice voice;

    VoicePanel(QidengVoice voice) { this.voice=voice; }
    void clear() { windows.clear(); prompted.clear(); }
    void invalidate(UUID id) { windows.remove(id); }
    void leave(UUID id) { invalidate(id); prompted.remove(id); }
    boolean prompted(Player p) { return prompted.contains(p.getUniqueId()); }

    static Component entry(String label) {
        return Component.text(label,TEAL).clickEvent(ClickEvent.runCommand("/qdvoice panel"));
    }

    static Component stop() {
        return Component.text(" 〔结束私聊〕",GOLD).clickEvent(ClickEvent.runCommand("/qdvoice pause"));
    }

    void prompt(Player p) {
        if(prompted.add(p.getUniqueId())) p.sendMessage(Component.text("SVC 已连接  ",TEXT)
                .append(Component.text("〔本次收听居民和伙伴〕",GOLD).clickEvent(ClickEvent.runCommand("/qdvoice on")))
                .append(entry(" 〔语音交谈〕")));
    }

    private ActionButton button(Player player,UUID ticket,String label,TextColor color,String op) {
        UUID id=player.getUniqueId();
        var action=DialogAction.customClick((view,audience)->{
            if(audience!=player || !voice.isEnabled()) return;
            Bukkit.getScheduler().runTask(voice,()->{
                if(!voice.isEnabled() || player!=Bukkit.getPlayer(id) || !windows.remove(id,ticket)
                        || !Session.ready(player) || op.equals("close")) return;
                voice.select(player,op);
            });
        },ClickCallback.Options.builder().uses(1).lifetime(Duration.ofSeconds(60)).build());
        return ActionButton.create(Component.text(label,color),null,146,action);
    }

    void welcome(Player p,boolean only) {
        if(prompted.add(p.getUniqueId())) p.sendMessage(Component.text(only?"已开启角色播报，不转写你的声音。":
                "靠近角色就能说话。人多时看向对方或先叫名字。普通语音会在本机转写，附近玩家也会看到字幕。",TEXT)
                .append(entry(" 〔语音设置〕")));
    }
    void show(Player p,String state,boolean active,boolean automatic,byte preference) {
        UUID id=p.getUniqueId(), ticket=UUID.randomUUID();
        prompted.add(id);
        windows.put(id,ticket);
        String mode=active?"居民私聊已开启":switch(state) {
            case "READY" -> automatic && preference==0?"附近语音与字幕已开启":"正在收听，未开启转写";
            case "MUTED" -> "当前已静音";
            case "GROUP" -> "请先退出语音小组";
            case "NO_VOICE","DISABLED" -> "请先连接 Simple Voice Chat";
            default -> "未开启居民语音";
        };
        var lead=DialogBody.plainMessage(Component.text(mode,TEAL)
                .append(Component.text("\n看着居民或伙伴说，或先叫名字。每句最多 6 秒。",TEXT)),256);
        var icon=DialogBody.item(ItemStack.of(Material.ECHO_SHARD),lead,false,false,32,32);
        var note=Component.text(automatic?"普通语音和字幕对附近玩家可见。只想听回答可关闭自己声音的转写。":
                "私聊时仅在身边有可见居民或伙伴时转写。",TEXT)
            .append(Component.text("\n\n私聊的声音和文字仅自己能收到。说“结束私聊”可退出。语音只在本机处理，不保存录音。",MUTED));
        var base=DialogBase.builder(Component.text("灯河 · 语音交谈",GOLD))
            .pause(false).canCloseWithEscape(true).body(List.of(icon,DialogBody.plainMessage(note,300))).build();
        var actions=new ArrayList<ActionButton>();
        if(active) actions.add(button(p,ticket,automatic?"结束私聊 · 回到附近":"结束私聊 · 保留收听",TEAL,"stop"));
        else if(state.equals("MUTED")) actions.add(button(p,ticket,"仅解除本插件静音",TEAL,"unmute"));
        else {
            actions.add(button(p,ticket,automatic?"单独私聊":"同意收听与本机转写",TEAL,"talk"));
            if(!automatic && !state.equals("READY")) actions.add(button(p,ticket,"只听回答",TEXT,"listen"));
        }
        if(automatic && preference!=1)actions.add(button(p,ticket,"只听回答",TEXT,"listen"));
        if(automatic && preference!=0)actions.add(button(p,ticket,"恢复附近语音",TEAL,"auto"));
        if(!state.equals("OPT_OUT")) actions.add(button(p,ticket,"全部关闭",TEXT,"off"));
        actions.add(button(p,ticket,NearbyCaptions.hidden(p)?"显示附近字幕":"隐藏附近字幕",TEXT,"captions"));
        actions.add(button(p,ticket,"保持现状",MUTED,"close"));
        p.showDialog(Dialog.create(factory->factory.empty().base(base)
                .type(DialogType.multiAction(actions,null,2))));
    }
}
