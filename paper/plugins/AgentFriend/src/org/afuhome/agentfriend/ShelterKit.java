package org.afuhome.agentfriend;

import com.google.gson.JsonObject;
import java.util.*;
import org.bukkit.Bukkit;
import org.bukkit.GameMode;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.entity.Player;
import org.bukkit.inventory.ItemStack;
import org.bukkit.persistence.PersistentDataType;

/** The cursor and the delivered items live in the same player file. Never infer a
 * missing grant from items the player may already have moved, placed or lost. */
final class ShelterKit {
    private record Stack(Material material,int count) { }
    // This ordered prefix is the v1 receipt. A change needs an explicit migration.
    private static final List<Stack> KIT = List.of(
        new Stack(Material.WHITE_BED,1), new Stack(Material.CHEST,2), new Stack(Material.OAK_PLANKS,64),
        new Stack(Material.COBBLESTONE,64), new Stack(Material.COBBLESTONE,64), new Stack(Material.COBBLESTONE,64),
        new Stack(Material.SPRUCE_LOG,64), new Stack(Material.SPRUCE_PLANKS,64), new Stack(Material.DARK_OAK_PLANKS,64),
        new Stack(Material.GLASS,16), new Stack(Material.OAK_DOOR,1), new Stack(Material.TORCH,16),
        new Stack(Material.LANTERN,2), new Stack(Material.CRAFTING_TABLE,1));
    private static final Set<UUID> uncertain=new HashSet<>();
    private static final Set<UUID> writing=new HashSet<>();
    private record Receipt(UUID firstRun,int delivered) { }
    private static NamespacedKey key(AgentFriendPlugin plugin){return new NamespacedKey(plugin,"shelter_basic_kit");}
    private static Receipt read(AgentFriendPlugin plugin,Player p) {
        var bag=p.getPersistentDataContainer();
        var k=key(plugin);
        if(!bag.has(k))return new Receipt(null,0);
        if(!bag.has(k,PersistentDataType.STRING))return null;
        try {
            String[] parts=bag.get(k,PersistentDataType.STRING).split("/",-1);
            if(parts.length!=4||!parts[0].equals("v1")||!p.getUniqueId().toString().equals(parts[1]))return null;
            UUID run=UUID.fromString(parts[2]);
            int n=Integer.parseInt(parts[3]);
            return n>0 && n<=KIT.size() && run.toString().equals(parts[2]) ? new Receipt(run,n):null;
        }catch(RuntimeException bad){return null;}
    }
    private static boolean empty(ItemStack s){return s==null||s.getType().isAir();}
    private static String state(AgentFriendPlugin plugin,Player p,Receipt receipt) {
        UUID owner=p.getUniqueId();
        if(receipt==null||uncertain.contains(owner))return "unverified";
        if(receipt.delivered()==KIT.size())return "delivered";
        if(plugin.inventoryTidy().blocker(p)!=null || p.getGameMode()!=GameMode.SURVIVAL ||
                plugin.dungeonParticipant(p)||InventoryBatch.unresolved(plugin,owner)||plugin.inventoryTidy().stashWritesBlocked(owner))
            return "waiting_safe";
        return p.getInventory().firstEmpty()<0?"waiting_space":"pending";
    }
    static JsonObject describe(AgentFriendPlugin plugin,Player p) {
        Receipt receipt=read(plugin,p);
        JsonObject out=new JsonObject();
        String status=state(plugin,p,receipt);
        out.addProperty("state",status);
        out.addProperty("totalStacks",KIT.size());
        if(!status.equals("unverified")){
            out.addProperty("deliveredStacks",receipt.delivered());
            if(receipt.firstRun()!=null)out.addProperty("firstRunId",receipt.firstRun().toString());
        }
        out.addProperty("destination","inventory");
        out.addProperty("advice",switch(status) {
            case "unverified" -> "补给存档待核对，请联系服主。暂停补发。";
            case "waiting_space" -> "背包已满。腾出空格并关窗后自动续发，先放两个相邻箱子存建材。";
            case "waiting_safe" -> "结束交易或活动，关掉物品界面后自动续发。";
            case "delivered" -> "本角色的建房补给已发完。两个箱子并排放在自家地块边上，床头床尾上方留空再盖顶。";
            default -> "留出背包空格，关闭物品界面后自动发放。先领床、两个箱子和木板。";
        });
        return out;
    }
    /** Called only after durable enrolment or by the native sampler. No calls from queries. */
    static void deliver(AgentFriendPlugin plugin,Player p,UUID run) {
        UUID id=p.getUniqueId();
        if(!Bukkit.isPrimaryThread() || uncertain.contains(id)|| !writing.add(id))return;
        try {
            Receipt previous=read(plugin,p);
            if(!state(plugin,p,previous).equals("pending"))return;
            if(plugin.nativeRpgSelected() && (plugin.nativeRpg().blockPendingTrade(p)
                    || plugin.nativeRpg().recyclingState(p).get("pending").getAsBoolean()))return;
            var bag=p.getInventory();
            ItemStack[] slots=bag.getStorageContents();
            int done=previous.delivered();
            List<Integer> targets=new ArrayList<>();
            // Prefer the backpack, never replace a stack or change selected slot.
            for(int i=0;i<slots.length&&done<KIT.size();i++) {
                int slot=(i+9)%slots.length;
                if(!empty(slots[slot]))continue;
                Stack next=KIT.get(done++);
                slots[slot]=new ItemStack(next.material(),next.count());
                targets.add(slot);
            }
            if(targets.isEmpty())return;
            UUID first=previous.firstRun()==null?run:previous.firstRun();
            String stamp="v1/"+id+"/"+first+"/"+done;
            String request=UUID.randomUUID().toString();
            try {
                p.getPersistentDataContainer().set(key(plugin),PersistentDataType.STRING,stamp);
                for(int slot:targets)bag.setItem(slot,slots[slot]);
                for(int slot:targets)if(!slots[slot].equals(bag.getItem(slot)))throw new IllegalStateException("inventory readback");
                InventoryTidy.saveBag(plugin,p,request);
                if(!ResidentCli.isResident(id))
                    PvpEscrowFiles.confirmPlayerSave(Bukkit.getWorlds().getFirst().getWorldFolder().toPath()
                        .resolve("playerdata").resolve(id+".dat"),key(plugin).toString(),stamp);
            }catch(Exception failed) {
                uncertain.add(id);
                plugin.getLogger().severe("Shelter kit: verify player save "+id+" run="+first+" request="+request+" cursor="+done+" "+failed.getClass().getSimpleName());
                p.sendMessage("§e建房补给存档待核对，已暂停补发。请联系服主。");
                return;
            }
            if(done==KIT.size() || previous.delivered()==0)
                p.sendMessage("§a建房补给已发到背包 "+done+"/"+KIT.size()+" 堆。"+(done==KIT.size()?
                    "两个箱子并排放就能组成大箱，房型自选。":"腾出空格并关闭物品界面后自动续发。"));
        } finally {writing.remove(id);}
    }
}
