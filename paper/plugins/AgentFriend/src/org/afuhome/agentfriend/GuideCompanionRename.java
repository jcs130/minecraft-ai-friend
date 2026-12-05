package org.afuhome.agentfriend;

import java.util.HashMap;
import java.util.IdentityHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.function.BiConsumer;
import org.bukkit.Bukkit;
import org.bukkit.Material;
import org.bukkit.entity.Player;
import org.bukkit.event.*;
import org.bukkit.event.inventory.*;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.inventory.Inventory;
import org.bukkit.inventory.ItemStack;
import org.bukkit.inventory.MenuType;
import org.bukkit.inventory.view.AnvilView;

/** One-use text input through the vanilla anvil screen or a native Bedrock form. */
final class GuideCompanionRename implements Listener {
    private final AgentFriendPlugin plugin;
    private final BedrockMenuForms forms;
    private final Map<UUID,Entry> open = new HashMap<>();
    private final Map<Inventory,Entry> anvils = new IdentityHashMap<>();

    private static final class Entry {
        final Player player;
        final BiConsumer<Player,String> saved;
        final long expires = System.nanoTime() + 90_000_000_000L;
        Inventory inventory;

        Entry(Player player,BiConsumer<Player,String> saved) {
            this.player=player;
            this.saved=saved;
        }
    }

    GuideCompanionRename(AgentFriendPlugin plugin,BedrockMenuForms forms){
        this.plugin=plugin;this.forms=forms;
        Bukkit.getPluginManager().registerEvents(this,plugin);
    }

    void open(Player player,String current,BiConsumer<Player,String> saved){
        player.closeInventory();
        var id=player.getUniqueId();
        var entry=new Entry(player,saved);
        open.put(id,entry);
        if(forms!=null&&forms.isPlayer(id)){
            if(forms.rename(id,current,value->onMain(()->finish(entry,value)),()->onMain(()->open.remove(id,entry))))return;
            open.remove(id,entry);
            player.sendMessage("§e名称表单暂不可用，可用 /qdmaid guide rename <新名字>。");
            return;
        }
        try {
            AnvilView view=MenuType.ANVIL.create(player,"给伙伴改名 · 免费");
            entry.inventory=view.getTopInventory();
            anvils.put(entry.inventory,entry);
            player.openInventory(view);
            if(player.getOpenInventory().getTopInventory()==entry.inventory){
                entry.inventory.setItem(0,icon(Material.NAME_TAG,current));
                return;
            }
        }catch(UnsupportedOperationException unavailable){
            // The owner may still use the name command on a build without a native view.
        }
        anvils.remove(entry.inventory);
        open.remove(id,entry);
        player.sendMessage("§e名称编辑器暂不可用，可用 /qdmaid guide rename <新名字>。");
    }

    private void onMain(Runnable job){
        if(plugin.isEnabled())Bukkit.getScheduler().runTask(plugin,job);
    }

    private void finish(Entry entry,String text){
        Player player=entry.player;
        UUID id=player.getUniqueId();
        if(Bukkit.getPlayer(id)!=player||!open.remove(id,entry))return;
        if(entry.inventory!=null&&player.getOpenInventory().getTopInventory()==entry.inventory)player.closeInventory();
        if(System.nanoTime()>=entry.expires){
            player.sendMessage("§e改名窗口已过期，请重新打开伙伴菜单。");
            return;
        }
        entry.saved.accept(player,text==null?"":text);
    }

    void cancelForm(Player player) {
        var entry=open.get(player.getUniqueId());
        if(entry!=null&&entry.inventory==null)open.remove(player.getUniqueId(),entry);
    }

    void shutdown(){
        for(var entry:List.copyOf(anvils.values())){
            entry.inventory.clear();
            if(entry.player.getOpenInventory().getTopInventory()==entry.inventory)entry.player.closeInventory();
        }
        open.clear();
        anvils.clear();
        HandlerList.unregisterAll(this);
    }

    private static ItemStack icon(Material material,String title){
        var item=new ItemStack(material);
        var meta=item.getItemMeta();
        meta.setDisplayName(title);
        item.setItemMeta(meta);
        return item;
    }

    @EventHandler(priority=EventPriority.HIGHEST)
    public void prepare(PrepareAnvilEvent event){
        if(!anvils.containsKey(event.getInventory()))return;
        String value=event.getView().getRenameText();
        event.getView().setRepairCost(0);
        event.setResult(value==null||value.isBlank()?null:icon(Material.PAPER,"确认新名字"));
    }

    @EventHandler(priority=EventPriority.HIGHEST)
    public void click(InventoryClickEvent event){
        var entry=anvils.get(event.getView().getTopInventory());
        if(entry==null)return;
        event.setCancelled(true);
        if(event.getWhoClicked()!=entry.player||event.getRawSlot()!=2||!(event.getView() instanceof AnvilView view)
            ||event.getClick()!=ClickType.LEFT&&event.getClick()!=ClickType.RIGHT
            ||event.getCursor()!=null&&!event.getCursor().getType().isAir())return;
        String value=view.getRenameText();
        onMain(()->{
            if(entry.player.getOpenInventory().getTopInventory()==entry.inventory)finish(entry,value);
        });
    }

    @EventHandler(priority=EventPriority.HIGHEST)
    public void drag(InventoryDragEvent event){
        if(anvils.containsKey(event.getView().getTopInventory()))event.setCancelled(true);
    }

    @EventHandler
    public void close(InventoryCloseEvent event){
        var entry=anvils.remove(event.getInventory());
        if(entry==null)return;
        event.getInventory().clear();
        open.remove(entry.player.getUniqueId(),entry);
    }

    @EventHandler(priority=EventPriority.MONITOR,ignoreCancelled=true)
    public void otherScreen(InventoryOpenEvent event){
        if(event.getPlayer() instanceof Player player)cancelForm(player);
    }

    @EventHandler
    public void quit(PlayerQuitEvent event){
        open.remove(event.getPlayer().getUniqueId());
    }
}
