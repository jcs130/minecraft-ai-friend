package org.qiandengji.hudpilot;

import city.qideng.session.Session;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.*;
import org.bukkit.*;
import org.bukkit.entity.Display;
import org.bukkit.entity.ItemDisplay;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.Listener;
import org.bukkit.event.player.*;
import org.bukkit.inventory.ItemStack;
import org.bukkit.scheduler.BukkitRunnable;
import org.bukkit.util.Transformation;
import org.joml.Quaternionf;
import org.joml.Vector3f;

/** A single optional pack. Keep every icon, banner and transient effect private to the accepting client. */
final class SkyPack implements Listener {
    static final String SHA1="5f0ce2527345d4f1c7fcc7e96c1a13ec8329543b";
    private static final byte[] SHA1_BYTES=HexFormat.of().parseHex(SHA1);
    private static final UUID ID=UUID.fromString("3e207cd3-d202-3a2b-af53-37b78112b8d2");
    // Update the commit hash to the release commit when publishing a rebuilt qideng-sky-26.3.zip.
    private static final String URL="https://raw.githubusercontent.com/jcs130/minecraft-ai-friend/7f1fd4227d9c389a01fced2f9059bbc888fd2b24/paper/qideng/cloud/release/qideng-sky-26.3.zip";
    private static final List<String> GALLERY=List.of(
            "gs_slash_f0","gs_slash_f1","gs_slash_f2","gs_slash_f3","gs_slash_f4","gs_slash_f5",
            "gs_shock_f0","gs_shock_f1","gs_shock_f2","sp_lance_f0","sp_lance_f1","sp_lance_f2",
            "sp_lance_f3","sp_lance_f4","st_pillar","st_nova_f0","st_nova_f1","st_nova_f2","st_nova_f3",
            "st_crystal","cb_muzzle","cb_bolt","fx_hit","fx_aegis","sr_slash_f0","sr_slash_f1","sr_slash_f2",
            "sr_seal","sr_halo","sr_bloom","sr_hit","sr_aegis","sr_ribbon","sr_dart");
    private static final Set<String> GEAR_MODELS=Set.of(
            "t1_greatsword","t2_greatsword","t3_greatsword","t4_greatsword",
            "t1_spear","t2_spear","t3_spear","t4_spear",
            "t1_staff","t2_staff","t3_staff","t4_staff",
            "t1_crossbow","t2_crossbow","t3_crossbow","t4_crossbow",
            "t1_bulwark","t2_bulwark","t3_bulwark","t4_bulwark",
            "t1_gale","t2_gale","t3_gale","t4_gale",
            "t1_starweave","t2_starweave","t3_starweave","t4_starweave",
            "rune_frost_edge","rune_bulwark_start","rune_ember_spark","rune_gale_step",
            "rune_vampiric_dew","rune_guard_revenge","rune_pierce_mark","rune_mana_surge",
            "tea_cloud_black","pastry_starberry","tea_moonlight_oolong","stew_creek_fish",
            "cake_starlight_honey","potion_vital_dew","potion_iron_bark","ammo_arcane_bolt");
    private static final Map<String,ItemStack> MODEL_CACHE=new HashMap<>();
    private static final int MAX_DISPLAYS = 3;
    private final SkyCity plugin;
    private final Set<UUID> requested=new HashSet<>(), loaded=new HashSet<>();
    private final Map<UUID,Long> next=new HashMap<>();
    private final Map<UUID,List<ItemDisplay>> displays=new HashMap<>();

    SkyPack(SkyCity plugin) { this.plugin=plugin; }
    boolean active(Player p) { return loaded.contains(p.getUniqueId()); }

    void applyGearModel(Player p, ItemStack stack, String itemId) {
        applyGearModel(active(p), stack, itemId);
    }

    static void applyGearModel(boolean packLoaded, ItemStack stack, String itemId) {
        if (!packLoaded || stack == null || stack.isEmpty() || itemId == null || !GEAR_MODELS.contains(itemId)) return;
        stack.editMeta(meta -> meta.setItemModel(new NamespacedKey("qideng_sky", "gear/" + itemId)));
    }

    void command(Player p,String op) {
        UUID id=p.getUniqueId();
        if(op.equalsIgnoreCase("off")) {
            reset(id);
            p.removeResourcePack(ID);
            plugin.refreshPackItems(p);
            p.sendMessage("已关闭浮岛资源包。下次打开罗盘或工坊使用原版图标。");
            return;
        }
        if(op.equalsIgnoreCase("preview")) {
            if(!active(p)) { p.sendMessage("请先用 /sky pack 加载浮岛资源包。"); return; }
            remove(id);
            var at=p.getLocation();
            playSequence(p,at.clone().add(at.getDirection().setY(0).multiply(2.6)).add(0,.85,0),0f,0f,1.5f,GALLERY,5);
            return;
        }
        if(!op.isEmpty()) { p.sendMessage("/sky pack  ·  /sky pack preview  ·  /sky pack off"); return; }
        if(active(p)) { p.sendMessage("浮岛资源包已加载。用 /sky pack preview 预览，/sky pack off 关闭。"); return; }
        long now=System.nanoTime();
        if(now<next.getOrDefault(id,Long.MIN_VALUE)) { p.sendMessage("请稍后再试。"); return; }
        next.put(id,now+1_000_000_000L);
        requested.add(id);
        String configuredUrl=plugin.getConfig().getString("pack-url","");
        String packUrl=(configuredUrl!=null && !configuredUrl.isBlank())?configuredUrl.trim():URL;
        p.addResourcePack(ID,packUrl,SHA1_BYTES,
                "栖灯浮岛 · 47 个云城图标、4 幅场景横幅与 34 个特效模型，约 1.36 MiB。拒绝后可照常游玩。",false);
    }

    @EventHandler public void status(PlayerResourcePackStatusEvent e) {
        if(!ID.equals(e.getID())) return;
        Player p=e.getPlayer();
        UUID id=p.getUniqueId();
        if(!requested.contains(id)) return;
        switch(e.getStatus()) {
            case ACCEPTED, DOWNLOADED -> {}
            case SUCCESSFULLY_LOADED -> {
                if(!Session.ready(p)) { reset(id); return; }
                if(loaded.add(id)) {
                    plugin.refreshPackItems(p);
                    p.sendMessage("浮岛图标已就绪（含 47 枚图标与 4 幅场景横幅），打开 /sky warp 或 /sky forge 查看。用 /sky pack preview 预览特效。");
                }
            }
            default -> {
                reset(id);
                if(Session.ready(p)) p.sendMessage("浮岛包未启用，沿用原版图标。可用 /sky pack 重试。");
            }
        }
    }

    void flash(Player p,Location at,String name) {
        if(active(p)) playSequence(p,at,0f,0f,1.5f,List.of(name),9);
    }

    void playSequence(Player p,Location at,float yawDeg,float pitchDeg,float scale,List<String> models,int frameTicks) {
        UUID id=p.getUniqueId();
        if(!active(p) || models.isEmpty() || !Session.ready(p) || p.getWorld()!=at.getWorld()
                || !SkyCity.KEY.equals(at.getWorld().getKey()) || !at.isChunkLoaded()) return;
        List<ItemDisplay> activeList=displays.computeIfAbsent(id,k->new ArrayList<>());
        while(activeList.size()>=MAX_DISPLAYS) {
            ItemDisplay oldest=activeList.removeFirst();
            if(oldest.isValid()) oldest.remove();
        }
        Quaternionf rot=new Quaternionf().rotateY((float)Math.toRadians(-yawDeg)).rotateX((float)Math.toRadians(pitchDeg));
        ItemDisplay body=at.getWorld().spawn(at,ItemDisplay.class,d->{
            d.setVisibleByDefault(false);
            d.setPersistent(false);
            d.setInvulnerable(true);
            d.setGravity(false);
            d.setItemDisplayTransform(ItemDisplay.ItemDisplayTransform.NONE);
            d.setBrightness(new Display.Brightness(15, 15));
            d.setTransformation(new Transformation(new Vector3f(),rot,new Vector3f(scale),new Quaternionf()));
            d.addScoreboardTag("qd_sky_effect");
            d.setItemStack(model(models.getFirst()));
        });
        activeList.add(body);
        p.showEntity(plugin,body);
        new BukkitRunnable(){
            int index=1;
            @Override public void run() {
                List<ItemDisplay> current=displays.get(id);
                if(current==null || !current.contains(body)) {
                    if(body.isValid()) body.remove();
                    cancel(); return;
                }
                if(index>=models.size() || !body.isValid() || !active(p) || !p.isOnline() || !Session.ready(p)
                        || p.getWorld()!=at.getWorld() || p.getLocation().distanceSquared(at)>144) {
                    current.remove(body);
                    if(current.isEmpty()) displays.remove(id);
                    if(body.isValid()) body.remove();
                    cancel(); return;
                }
                body.setItemStack(model(models.get(index++)));
            }
        }.runTaskTimer(plugin,frameTicks,frameTicks);
    }
    private static ItemStack model(String name) {
        return MODEL_CACHE.computeIfAbsent(name,SkyPack::createModel);
    }
    private static ItemStack createModel(String name) {
        var icon=ItemStack.of(Material.PAPER);
        icon.editMeta(meta->meta.setItemModel(new NamespacedKey("qiandeng","vfx/"+name)));
        return icon;
    }
    private void remove(UUID id) {
        var list=displays.remove(id);
        if(list!=null) for(ItemDisplay d:list) if(d!=null && d.isValid()) d.remove();
    }
    private void reset(UUID id) { requested.remove(id); loaded.remove(id); remove(id); }
    @EventHandler public void leave(PlayerChangedWorldEvent e) { remove(e.getPlayer().getUniqueId()); }
    @EventHandler public void quit(PlayerQuitEvent e) {
        UUID id=e.getPlayer().getUniqueId();
        reset(id); next.remove(id);
    }
    void close() { List.copyOf(displays.keySet()).forEach(this::remove); }

    public static void main(String[] args) {
        if (args.length < 1) {
            throw new IllegalArgumentException("Usage: SkyPack <content.yml>");
        }
        if (GEAR_MODELS.size() != 44) {
            throw new AssertionError("Expected 44 gear model IDs, got " + GEAR_MODELS.size());
        }
        if (SHA1.length() != 40) {
            throw new AssertionError("Expected 40-char SHA-1 hex string");
        }
        UUID expectedUid = UUID.nameUUIDFromBytes(("qideng-sky-" + SHA1).getBytes(StandardCharsets.US_ASCII));
        if (!expectedUid.equals(ID)) {
            throw new AssertionError("Pack UUID mismatch: expected " + expectedUid + " but got " + ID);
        }
        ContentRegistry registry = ContentRegistry.loadFromFile(Path.of(args[0]));
        Set<String> fromCatalog = new LinkedHashSet<>();
        fromCatalog.addAll(registry.weapons().keySet());
        fromCatalog.addAll(registry.armors().keySet());
        fromCatalog.addAll(registry.runes().keySet());
        fromCatalog.addAll(registry.consumables().keySet());
        if (!fromCatalog.equals(GEAR_MODELS)) {
            throw new AssertionError("SkyPack GEAR_MODELS drift vs content.yml: catalog="
                    + fromCatalog.size() + " pack=" + GEAR_MODELS.size());
        }
        System.out.println("SKY_PACK_TESTS_PASSED");
    }
}
