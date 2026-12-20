package city.qideng.workshop;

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
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.Bukkit;
import org.bukkit.Material;
import org.bukkit.entity.Player;
import org.bukkit.inventory.ItemStack;

/** Native Paper dialogs. A reply is usable once, by the opening player and only on the latest page. */
final class Slate {
    final Workshop plugin;
    private final Map<UUID,UUID> pages=new HashMap<>();
    record Choice(String title, NamedTextColor color, String hint, Runnable accept) {
        Choice(String title,Runnable accept) { this(title,NamedTextColor.WHITE,null,accept); }
        Choice(String title,NamedTextColor color,Runnable accept) { this(title,color,null,accept); }
    }
    Slate(Workshop plugin) { this.plugin=plugin; }
    void forget(Player p) { pages.remove(p.getUniqueId()); }
    void clear() { pages.clear(); }
    void show(Player p,Material icon,String title,String hint,String body,int columns,List<Choice> options) {
        var session=UUID.randomUUID();
        var owner=p.getUniqueId();
        pages.put(owner,session);
        List<ActionButton> buttons=new ArrayList<>();
        for(Choice c:options) {
            DialogAction action=DialogAction.customClick((view,audience)->{
                if(audience!=p || !plugin.isEnabled()) return;
                Bukkit.getScheduler().runTask(plugin,()->{
                    if(!pages.remove(owner,session) || !Workshop.visitor(p) || Bukkit.getPlayer(owner)!=p) return;
                    try { c.accept.run(); } catch(RuntimeException ex) { plugin.halt(ex); }
                });
            },ClickCallback.Options.builder().uses(1).lifetime(Duration.ofSeconds(60)).build());
            buttons.add(ActionButton.create(Component.text(c.title,c.color),c.hint==null?null:Component.text(c.hint),
                    columns==3?94:141,action));
        }
        var lines=List.of(DialogBody.item(ItemStack.of(icon),null,false,false,24,24),
                DialogBody.plainMessage(Component.text(hint,NamedTextColor.AQUA),300),
                DialogBody.plainMessage(Component.text(body),300));
        p.showDialog(Dialog.create(factory->factory.empty()
                .base(DialogBase.builder(Component.text(title,NamedTextColor.GOLD))
                        .canCloseWithEscape(true).pause(false).body(lines).build())
                .type(DialogType.multiAction(buttons,null,columns))));
    }
}
