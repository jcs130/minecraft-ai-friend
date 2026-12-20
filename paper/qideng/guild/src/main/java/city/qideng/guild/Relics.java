package city.qideng.guild;

import static net.kyori.adventure.text.Component.text;
import static net.kyori.adventure.text.format.NamedTextColor.*;
import java.util.*;
import java.util.function.Predicate;
import net.kyori.adventure.text.Component;
import org.bukkit.*;
import org.bukkit.attribute.Attribute;
import org.bukkit.enchantments.Enchantment;
import org.bukkit.entity.*;
import org.bukkit.event.*;
import org.bukkit.event.entity.*;
import org.bukkit.event.player.*;
import org.bukkit.inventory.*;
import org.bukkit.persistence.PersistentDataType;
import org.bukkit.potion.*;

/** A fixed first-clear relic, owned by the contributor. No Forge hooks or new client channels. */
final class Relics implements Listener {
    private final Guild g;
    private final NamespacedKey origin,owner;
    private final Map<UUID,Long> ready=new HashMap<>(),blockReady=new HashMap<>(),hitReady=new HashMap<>();
    private final Set<UUID> casting=new HashSet<>();
    private static final String[] GRADES={"","行旅","精制","珍稀","卓越","传说"};
    private static final Material[] GEAR={Material.IRON_BOOTS,Material.IRON_HELMET,Material.IRON_LEGGINGS,
                                        Material.IRON_CHESTPLATE};
    private static final String[] GEAR_NAME={"短靴","风帽","护腿","胸甲"};
    private static final String[] SPELL_NAMES={"霜环","回春","星辉","轻羽","夜视","流风"};
    private static final Map<String,int[]> SPELLS=Map.ofEntries(
        Map.entry("undead_crypt",new int[]{0,1}),Map.entry("creeping_crypt",new int[]{0,5}),
        Map.entry("bunker",new int[]{2,0}),Map.entry("illager_camp",new int[]{0}),
        Map.entry("aincrad_01",new int[]{2,5}),Map.entry("corsair_cove",new int[]{2,3}),
        Map.entry("deep_mineworks",new int[]{0}),Map.entry("ember_foundry",new int[]{0}),
        Map.entry("frost_keep",new int[]{0,2}),Map.entry("jungle_covenant",new int[]{1,0}),
        Map.entry("sky_watch",new int[]{3}),Map.entry("sunken_dynasty",new int[]{4,2}),
        Map.entry("tide_sanctum",new int[]{1}),Map.entry("void_citadel",new int[]{5,2}),
        Map.entry("winter_manor",new int[]{4,1}));
    Relics(Guild g) {
        this.g=g;
        origin=new NamespacedKey(g,"relic");
        owner=new NamespacedKey(g,"contributor");
    }
    static String drop(Expeditions.Site s,int difficulty,UUID player) {
        int[] list=SPELLS.get(s.id());
        return "relic:"+s.id()+":"+difficulty+":"+list[Math.floorMod(Objects.hash(player,s.id()),list.length)]+":"+player;
    }
    static String gear(int floor,int diff,TrialRewardPolicy.Tier tier) {
        return "star:"+floor+":"+diff+":"+tier.ordinal();
    }
    private static int index(String[] fields) { return (Integer.parseInt(fields[1])+Integer.parseInt(fields[2]))%4; }
    String label(String key) {
        var f=key.split(":");
        return switch(f[0]) {
            case "relic" -> g.routes.find(f[1]).relic();
            case "star" -> GRADES[Integer.parseInt(f[3])]+" · 星灯"+GEAR_NAME[index(f)];
            default -> throw new IllegalArgumentException("unknown prize");
        };
    }
    ItemStack item(String key) {
        var f=key.split(":");
        int diff=Integer.parseInt(f[2]);
        if(f[0].equals("star")) {
            int n=Integer.parseInt(f[1]),tier=Integer.parseInt(f[3]);
            Material m=GEAR[index(f)];
            if(tier>=3) m=Material.valueOf(m.name().replace("IRON_","DIAMOND_"));
            if(tier==5) m=Material.valueOf(m.name().replace("DIAMOND_","NETHERITE_"));
            var stack=new ItemStack(m);
            int traits=TrialRewardPolicy.affixCount(n,diff,TrialRewardPolicy.Tier.values()[tier].id);
            int level=TrialRewardPolicy.affixLevel(n,diff,TrialRewardPolicy.Tier.values()[tier].id);
            var meta=stack.getItemMeta();
            meta.displayName(text(label(key),tier>=4?GOLD:AQUA));
            meta.lore(List.of(text("试炼塔 · 第 "+n+" 层 · "+Runs.MODES[diff],GRAY)));
            var available=new ArrayList<>(List.of(Enchantment.PROTECTION,Enchantment.UNBREAKING,Enchantment.MENDING,
                Enchantment.THORNS,Enchantment.FEATHER_FALLING));
            for(Enchantment e:available) if(traits>0 && e.canEnchantItem(stack)) {
                meta.addEnchant(e,Math.min(level,e.getMaxLevel()),false);
                --traits;
            }
            stack.setItemMeta(meta);
            return stack;
        }
        var s=Objects.requireNonNull(g.routes.find(f[1]));
        var stack=new ItemStack(s.material());
        var meta=stack.getItemMeta();
        meta.displayName(text(s.relic(),LIGHT_PURPLE));
        var lore=new ArrayList<Component>();
        lore.add(text(s.shortName()+" · "+Runs.MODES[diff]+"首捷",GRAY));
        lore.add(text("主手潜行使用 · "+SPELL_NAMES[Integer.parseInt(f[3])]+" · 12 秒",AQUA));
        if(s.material()==Material.SHIELD) lore.add(text("格挡敌怪时触发护印",GREEN));
        if(melee(s.material())) lore.add(text("近战命中敌怪时恢复一点体力",GREEN));
        lore.add(text("公会认主 · 首次通关者可激活",DARK_GRAY));
        meta.lore(lore);
        meta.getPersistentDataContainer().set(origin,PersistentDataType.STRING,key);
        meta.getPersistentDataContainer().set(owner,PersistentDataType.STRING,f[4]);
        meta.addEnchant(Enchantment.UNBREAKING,diff+1,false);
        switch(s.material()) {
            case BOW -> meta.addEnchant(Enchantment.POWER,diff+1,false);
            case CROSSBOW -> meta.addEnchant(Enchantment.QUICK_CHARGE,diff+1,false);
            case SHIELD -> { if(diff>0) meta.addEnchant(Enchantment.MENDING,1,false); }
            default -> meta.addEnchant(Enchantment.SHARPNESS,diff+1,false);
        }
        stack.setItemMeta(meta);
        return stack;
    }
    private static boolean melee(Material m) { return m.name().endsWith("_SWORD") || m.name().endsWith("_AXE"); }
    private String[] owned(Player p,ItemStack item) {
        if(Vault.empty(item) || !item.hasItemMeta() || !g.playing(p)) return null;
        var pdc=item.getItemMeta().getPersistentDataContainer();
        var key=pdc.get(origin,PersistentDataType.STRING);
        if(key==null || !p.getUniqueId().toString().equals(pdc.get(owner,PersistentDataType.STRING))) return null;
        var fields=key.split(":");
        if(fields.length!=5) return null;
        var site=g.routes.find(fields[1]);
        if(site==null || item.getType()!=site.material() ||
            !g.db.page(p.getUniqueId()).certificates.contains("relic:"+site.id())) return null;
        return fields;
    }
    private boolean usable(Player p,LivingEntity mob) {
        return mob instanceof Enemy && mob.isValid() && mob.getWorld()==p.getWorld() && !mob.isDead() &&
            g.runs.canHit(p,mob) && p.hasLineOfSight(mob);
    }
    private static void effect(LivingEntity entity,PotionEffectType type,int ticks) {
        entity.addPotionEffect(new PotionEffect(type,ticks,0));
    }
    @EventHandler(priority=EventPriority.HIGH)
    public void use(PlayerInteractEvent e) {
        Player p=e.getPlayer();
        if(!p.isSneaking() || !e.getAction().isRightClick() || e.getHand()!=EquipmentSlot.HAND
            || (e.getClickedBlock()!=null && (e.getClickedBlock().getType().isInteractable()
                || e.useInteractedBlock()==Event.Result.DENY))) return;
        var key=owned(p,e.getItem());
        if(key==null) return;
        e.setCancelled(true);
        long now=System.currentTimeMillis();
        UUID id=p.getUniqueId();
        long wait=ready.getOrDefault(id,0L)-now;
        if(wait>0) { p.sendActionBar(text("星辉回转 · "+((wait+999)/1000)+" 秒",GRAY)); return; }
        int spell=Integer.parseInt(key[3]);
        ready.put(id,now+12000);
        casting.add(id);
        try {
            switch(spell) {
                case 0 -> {
                    for(LivingEntity m:p.getNearbyEntities(5,4,5).stream().filter(LivingEntity.class::isInstance)
                        .map(LivingEntity.class::cast).filter(m->usable(p,m)).limit(12).toList()) {
                        effect(m,PotionEffectType.SLOWNESS,55);
                        m.damage(3,p);
                    }
                    p.getWorld().spawnParticle(Particle.SNOWFLAKE,p.getLocation().add(0,1,0),70,1.6,.3,1.6,.03);
                }
                case 1 -> effect(p,PotionEffectType.REGENERATION,95);
                case 2 -> {
                    var result=p.getWorld().rayTraceEntities(p.getEyeLocation(),p.getEyeLocation().getDirection(),12,.35,
                        mob->mob instanceof LivingEntity v && usable(p,v));
                    if(result==null || !(result.getHitEntity() instanceof LivingEntity v)) {
                        ready.remove(id);
                        p.sendActionBar(text("看向十二格内的敌怪",GRAY));
                        return;
                    }
                    v.damage(7,p);
                    v.getWorld().spawnParticle(Particle.END_ROD,v.getLocation().add(0,1,0),14,.25,.35,.25,.02);
                }
                case 3 -> effect(p,PotionEffectType.SLOW_FALLING,135);
                case 4 -> effect(p,PotionEffectType.NIGHT_VISION,500);
                case 5 -> effect(p,PotionEffectType.SPEED,100);
            }
            p.playSound(p.getLocation(),Sound.BLOCK_AMETHYST_BLOCK_CHIME,.7f,1.35f);
            p.sendActionBar(text("刻印 · "+SPELL_NAMES[spell],AQUA));
        } finally { casting.remove(id); }
    }

    @EventHandler(priority=EventPriority.MONITOR,ignoreCancelled=true)
    @SuppressWarnings("removal")
    public void hit(EntityDamageByEntityEvent e) {
        long now=System.currentTimeMillis();
        if(e.getEntity() instanceof Player p && p.isBlocking() && e.isApplicable(EntityDamageEvent.DamageModifier.BLOCKING)
                && e.getDamage(EntityDamageEvent.DamageModifier.BLOCKING)<0 && e.getDamageSource().getCausingEntity() instanceof Enemy
                && blockReady.getOrDefault(p.getUniqueId(),0L)<=now) {
            var key=owned(p,p.getActiveItem());
            if(key==null) return;
            blockReady.put(p.getUniqueId(),now+12000);
            switch(key[1]) {
                case "tide_sanctum" -> effect(p,PotionEffectType.REGENERATION,60);
                case "sky_watch" -> effect(p,PotionEffectType.SPEED,70);
                case "ember_foundry" -> effect(p,PotionEffectType.FIRE_RESISTANCE,80);
                default -> effect(p,PotionEffectType.RESISTANCE,50);
            }
        } else if(e.getDamager() instanceof Player p && e.getEntity() instanceof Enemy && e.getFinalDamage()>0
                && !casting.contains(p.getUniqueId()) && hitReady.getOrDefault(p.getUniqueId(),0L)<=now
                && melee(p.getInventory().getItemInMainHand().getType()) && owned(p,p.getInventory().getItemInMainHand())!=null) {
            hitReady.put(p.getUniqueId(),now+12000);
            p.setFoodLevel(Math.min(20,p.getFoodLevel()+1));
        }
    }
    void prune() {
        long now=System.currentTimeMillis();
        for(var c:List.of(ready,blockReady,hitReady)) c.values().removeIf(t->t<=now);
    }
}
