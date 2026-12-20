package city.qideng.growth;

import city.qideng.growth.GrowthService.Lease;
import city.qideng.growth.GrowthService.Permit;
import io.papermc.paper.event.entity.EntityEquipmentChangedEvent;
import io.papermc.paper.event.player.PlayerTradeEvent;
import java.util.*;
import java.util.logging.Level;
import org.bukkit.*;
import org.bukkit.entity.*;
import org.bukkit.event.*;
import org.bukkit.event.entity.EntityRegainHealthEvent;
import org.bukkit.inventory.*;

/** Created only on an explicitly enabled, isolated loopback server. */
final class Probe implements Listener {
    private static final String[] NAMES = {"LabApothecary", "LabHorse"};
    private static final EquipmentSlot[] SLOTS = {EquipmentSlot.CHEST, EquipmentSlot.BODY};
    private static final Material[] GEAR = {Material.LEATHER_CHESTPLATE, Material.LEATHER_HORSE_ARMOR};
    private final Growth owner;
    private final GrowthService service;
    private final List<Mob> fixtures = new ArrayList<>();
    private final Lease[] leases = new Lease[2];
    private final Permit[] permits = new Permit[2];
    private final Mob[] original = new Mob[2];
    private final Cow[] patients = new Cow[2];
    private final int[] changes = new int[2];
    private Player trader;
    private Location center;
    private int trades;
    private int events;
    private int cancelled;
    private String nested;
    private int veto = -1;

    Probe(Growth owner, GrowthService service) {
        this.owner = owner;
        this.service = service;
    }

    private void log(String text) { owner.getLogger().info("P4 " + text); }
    private static void expect(Object actual, Object wanted) {
        if (!Objects.equals(actual, wanted)) throw new IllegalStateException("expected " + wanted + " got " + actual);
    }

    private interface Step { void run() throws Exception; }

    private void run(Step step) {
        try {
            step.run();
        } catch (Exception error) {
            owner.getLogger().log(Level.SEVERE, "P4 FAIL", error);
            cleanup();
        }
    }

    private <T extends Mob> T spawn(Class<T> type, double x, double z) {
        Location at = center.clone().add(x, 0, z);
        if (!at.isChunkLoaded()) throw new IllegalStateException("fixture chunk unavailable");
        T mob = at.getWorld().spawn(at, type, e -> {
            e.setPersistent(false);
            e.setAware(false);
            e.setCollidable(false);
            if (e instanceof Ageable age) age.setAdult();
            if (e instanceof Villager villager) villager.setProfession(Villager.Profession.CLERIC);
        });
        fixtures.add(mob);
        return mob;
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void trade(PlayerTradeEvent event) {
        if (event.getPlayer() == trader && event.getVillager() == original[0]) trades++;
    }

    @EventHandler(priority = EventPriority.MONITOR)
    public void armor(EntityEquipmentChangedEvent event) {
        for (int i = 0; i < 2; i++) {
            if (event.getEntity() == original[i] && event.getEquipmentChanges().containsKey(SLOTS[i])) changes[i]++;
        }
    }

    @EventHandler public void veto(EntityRegainHealthEvent event) throws Exception {
        if (veto < 0 || event.getEntity() != patients[veto]) return;
        nested = service.care(permits[veto], "reentry");
        event.setCancelled(true);
    }

    @EventHandler(priority = EventPriority.MONITOR)
    public void count(EntityRegainHealthEvent event) {
        if (event.getRegainReason() != EntityRegainHealthEvent.RegainReason.CUSTOM
                || !fixtures.contains(event.getEntity())) return;
        events++;
        if (event.isCancelled()) cancelled++;
    }

    void start() {
        if (trader != null) {
            log("probe already started");
            return;
        }
        run(this::setup);
    }

    @SuppressWarnings("deprecation") // Open the real villager merchant rather than a detached menu.
    private void setup() throws Exception {
        trader = Objects.requireNonNull(Bukkit.getPlayerExact("QdGrowth"), "join QdGrowth before probe");
        var bag = trader.getInventory();
        expect(bag.isEmpty(), true);
        center = trader.getLocation();
        Villager merchant = spawn(Villager.class, 1.5, 0);
        original[0] = merchant;
        original[1] = spawn(Horse.class, -1.5, 0);
        Villager teacher = spawn(Villager.class, 0, 1.5);
        merchant.getInventory().setItem(0, new ItemStack(Material.WHEAT, 3));
        for (int i = 0; i < 2; i++) {
            String id = NAMES[i];
            expect(service.profile(id), null);
            var lease = leases[i] = service.bind(id, original[i]);
            var patient = patients[i] = spawn(Cow.class, i == 0 ? 1.5 : -1.5, -2);
            patient.setHealth(2);
            permits[i] = Objects.requireNonNull(service.consent(lease, patient));
            expect(service.care(permits[i], "before"), "UNLEARNED");
            bag.setItem(i, new ItemStack(GEAR[i]));
            UUID item = Objects.requireNonNull(service.registerGarment(lease, bag, i));
            expect(service.registerGarment(lease, bag, i), null);
            expect(service.equip(lease, "other", bag, i, UUID.randomUUID()), "UNAVAILABLE");
            expect(service.equip(lease, "coat", bag, i, item), "EQUIPPED");
            expect(service.equip(lease, "coat", bag, i, item), "EQUIPPED");
            expect(bag.getItem(i), null);
            expect(service.study(lease, "clinic", teacher), "LEARNED");
            expect(service.study(lease, "clinic", teacher), "LEARNED");
            expect(service.profile(id).learned(), true);
        }
        var offer = new MerchantRecipe(new ItemStack(Material.PAPER), 1);
        offer.addIngredient(new ItemStack(Material.EMERALD));
        merchant.setRecipes(List.of(offer));
        bag.setItem(0, new ItemStack(Material.EMERALD));
        Objects.requireNonNull(trader.openMerchant((Merchant) merchant, false));
        expect(merchant.isTrading(), true);
        expect(service.care(permits[0], "trading"), "DENIED");
        log("merchant open");
        Bukkit.getScheduler().runTaskLater(owner, () -> run(this::afterTrade), 60);
    }

    private void afterTrade() throws Exception {
        var merchant = (Villager) original[0];
        trader.closeInventory();
        expect(trades, 1);
        expect(merchant.getRecipe(0).getUses(), 1);
        expect(trader.getInventory().contains(Material.PAPER, 1), true);
        expect(trader.getInventory().contains(Material.EMERALD), false);
        expect(merchant.getInventory().getItem(0), new ItemStack(Material.WHEAT, 3));
        for (int i = 0; i < 2; i++) {
            expect(original[i].getEquipment().getItem(SLOTS[i]).getType(), GEAR[i]);
            expect(changes[i] > 0, true);
        }
        log("trade=1 uses=1 emerald=0 paper=1 wheat=3 equipmentEvents=" + Arrays.toString(changes));
        for (int i = 0; i < 2; i++) {
            String id = NAMES[i];
            var target = patients[i];
            service.revoke(id, target.getUniqueId());
            expect(service.care(permits[i], "revoked"), "DENIED");
            var revoked = permits[i];
            permits[i] = Objects.requireNonNull(service.consent(leases[i], target));
            expect(service.care(revoked, "retired-permit"), "DENIED");
            var next = i == 0 ? spawn(Villager.class, 1.5, -1) : spawn(Horse.class, -1.5, -1);
            leases[i] = service.bind(id, next);
            expect(service.care(permits[i], "prior"), "STALE");
            expect(service.authorization(id, target.getUniqueId()), null);
            expect(service.profile(id).learned(), true);
            expect(next.getEquipment().getItem(SLOTS[i]).getType().isAir(), true);
            expect(original[i].getEquipment().getItem(SLOTS[i]).getType(), GEAR[i]);
            permits[i] = Objects.requireNonNull(service.consent(leases[i], target));
            veto = i;
            expect(service.care(permits[i], "cancel"), "CANCELLED");
            expect(nested, "BUSY");
            expect(target.getHealth(), 2.0);
            expect(service.profile(id).mana(), 20);
            veto = -1;
        }
        expect(cancelled, 2);
        log("actors=2 unlearned=2 learned=2 revoked=2 stale=2 veto=2 nestedBusy=2 gain=0");
        // runTask called during a scheduler heartbeat may still run within that tick.
        Bukkit.getScheduler().runTaskLater(owner, () -> run(() -> cast(0)), 2);
    }

    private void cast(int winner) throws Exception {
        int other = 1 - winner;
        String request = "cast" + winner;
        for (int i = 0; i < 2; i++) patients[i].setHealth(2);
        Permit sameTarget = Objects.requireNonNull(service.consent(leases[other], patients[winner]));
        expect(service.care(permits[winner], request), "APPLIED");
        expect(service.care(sameTarget, "race" + winner), "COMPETING");
        expect(service.care(permits[winner], request), "APPLIED");
        expect(service.care(sameTarget, request), "COMPETING");
        if (winner == 0) expect(service.care(permits[winner], "early"), "COOLDOWN");
        expect(service.care(permits[other], request), "APPLIED");
        expect(service.care(sameTarget, request), "CONFLICT");
        for (int i = 0; i < 2; i++) {
            expect(patients[i].getHealth(), 6.0);
            var profile = service.profile(NAMES[i]);
            expect(profile.xp(), winner + 1);
            expect(profile.mana(), 12 - winner * 8);
            if (winner == 1) expect(service.care(permits[i], "empty"), "MANA");
        }
        expect(events, 4 + winner * 2);
        log("round=" + winner + " api=void first=" + NAMES[winner] + " second=COMPETING"
            + " events=" + events + " cancelled=" + cancelled + " hp=2,2->6,6 mana=" + (12 - winner * 8));
        if (winner == 0) {
            Bukkit.getScheduler().runTaskLater(owner, () -> run(() -> cast(1)), 52);
        } else {
            log("PASS xp=2 mana=4 actors=2 fixtures=" + remaining());
        }
    }

    void replay() {
        run(() -> {
            for (String actor : NAMES) {
                var p = service.profile(actor);
                expect(p.learned(), true);
                expect(p.mana(), 4);
                expect(p.xp(), 2);
                expect(p.lease().generation(), 2L);
                expect(Bukkit.getEntity(p.lease().body()), null);
            }
            log("REPLAY actors=2 learned=2 xp=2 mana=4 generation=2");
        });
    }

    void cleanup() {
        if (trader != null && trader.isOnline() && trader.getOpenInventory().getTopInventory()
                instanceof MerchantInventory open && open.getMerchant() == original[0]) trader.closeInventory();
        for (var mob : fixtures) mob.remove();
    }

    long remaining() { return fixtures.stream().filter(Entity::isValid).count(); }
}
