package city.qideng.guild;

import static net.kyori.adventure.text.Component.text;
import static net.kyori.adventure.text.format.NamedTextColor.*;

import java.util.*;
import org.bukkit.*;
import org.bukkit.entity.*;
import org.bukkit.event.*;
import org.bukkit.event.player.PlayerInteractEntityEvent;
import org.bukkit.inventory.EquipmentSlot;

/** The two existing lamp posts carry the morning notice and the guild banner.
 * Inspect nearby loaded chunks only. This is a doorway, not a quest checkpoint. */
final class Gate extends StreetDisplay implements Listener {
    private static final int[] CROSSING={-16,71,0};
    private static final double X=-15.5, Z=.5;
    private static final Material JADE=Material.DARK_PRISMARINE;
    private static final Material TILE=Material.WAXED_WEATHERED_CUT_COPPER;
    private static final Material WOOD=Material.STRIPPED_DARK_OAK_WOOD;
    private static final Material GOLD_TRIM=Material.WAXED_EXPOSED_CUT_COPPER;
    private final Map<UUID,Boolean> signs=new HashMap<>();
    private TextDisplay issue;
    private String current="";
    private int born;
    Gate(Guild g) {
        super(g,"qd_cloud_gate");
        Bukkit.getPluginManager().registerEvents(this,g);
    }
    private boolean visible() {
        for(int cx=-2;cx<=-1;cx++) for(int cz=-1;cz<=0;cz++)
            if(!g.world.isChunkLoaded(cx,cz)) return false;
        for(int z:new int[]{-3,3})
            if(g.world.getBlockAt(-16,71,z).getType()!=Material.COBBLESTONE_WALL ||
               g.world.getBlockAt(-16,72,z).getType()!=Material.SPRUCE_FENCE ||
               g.world.getBlockAt(-16,73,z).getType()!=Material.LANTERN) return false;
        return g.world.getPlayers().stream().anyMatch(p->g.playing(p) && g.near(p,CROSSING,34));
    }
    void tick() {
        if(!visible()) { if(!pieces.isEmpty()) close(); return; }
        if(pieces.isEmpty() || pieces.stream().anyMatch(e->!e.isValid())) {
            close();
            build();
        }
        var c=g.db.town();
        String headline=Council.current(c).title()+"   "+c.progress+" / "+c.need;
        if(!headline.equals(current)) {
            current=headline;
            issue.text(text("今朝  ·  ",GOLD).append(text(headline,WHITE)));
        }
    }
    private void beam(double y,double depth,double h,double width,Material material) {
        wood(X-depth/2,y,Z-width/2,depth,h,width,material);
    }
    private void build() {
        beam(74.80,.64,.52,7.74,WOOD);
        beam(75.31,.87,.14,8,GOLD_TRIM);
        beam(75.42,1.86,.30,8.56,JADE);
        beam(75.71,1.24,.24,7.84,TILE);
        beam(75.94,.57,.22,7.40,JADE);
        beam(74.56,.88,1.18,4.50,GOLD_TRIM);
        beam(74.63,.95,1.03,4.33,WOOD);
        sign(X+.49,74.76,Z,-90,2.74f,0x00000000).text(text("云  津  里",YELLOW));
        sign(X-.49,74.76,Z,90,2.12f,0x00000000).text(text("灯 河 三 镇",YELLOW));
        issue=sign(X+.39,74.04,Z,-90,1.25f,0xef0c3031);
        for(int side:new int[]{1,-1}) {
            boolean paper=side==1;
            double z=Z+side*3;
            // The centre line is clear for over three blocks vertically.
            wood(X-.39,71,z-.39,.78,.94,.78,Material.POLISHED_TUFF);
            wood(X-.34,71.87,z-.34,.68,3.37,.68,Material.STRIPPED_MANGROVE_WOOD);
            wood(X-.42,71.93,z-.42,.84,.15,.84,GOLD_TRIM);
            wood(X-.46,74.54,z-.46,.92,.28,.92,GOLD_TRIM);
            wood(X-.67,74.94,z-.64,1.34,.35,1.28,WOOD);
            wood(X-.97,75.63,Z+side*4.22-.38,1.94,.19,.76,JADE);
            wood(X-.64,75.81,Z+side*4.43-.18,1.28,.27,.36,TILE);
            wood(X+.35,72.06,z-.37,.07,2.34,.74,paper?Material.CYAN_WOOL:Material.RED_WOOL);
            wood(X+.34,74.38,z-.51,.14,.10,1.02,GOLD_TRIM);
            sign(X+.44,72.35,z,-90,1.50f,0x00000000).text(text(paper?"灯\n河\n晨\n报":"冒\n险\n公\n会",YELLOW));
            var lamp=wood(X-.43,74.01,Z+side*3.75-.43,.86,.96,.86,Material.LANTERN);
            var data=(org.bukkit.block.data.type.Lantern)lamp.getBlock();
            data.setHanging(true); lamp.setBlock(data);
            lamp.setBrightness(new Display.Brightness(15,15));
            var hit=add(g.world.spawn(new Location(g.world,X+.39,71.90,z),Interaction.class,e->{
                e.setInteractionHeight(2.57f);
                e.setInteractionWidth(.90f);
                e.setResponsive(true);
            }));
            hit.addScoreboardTag(paper?"qd_gate_paper":"qd_gate_guild");
            signs.put(hit.getUniqueId(),paper);
        }
        born=Bukkit.getCurrentTick();
    }
    @EventHandler(priority=EventPriority.HIGH,ignoreCancelled=true)
    public void use(PlayerInteractEntityEvent e) {
        Entity target=e.getRightClicked();
        Boolean paper=signs.get(target.getUniqueId());
        if(paper==null) return;
        e.setCancelled(true);
        var p=e.getPlayer();
        if(e.getHand()!=EquipmentSlot.HAND || !g.playing(p) || !target.isValid() || !target.isTrackedBy(p)
            || born==Bukkit.getCurrentTick() || target.getWorld()!=g.world
            || p.getLocation().distanceSquared(target.getLocation())>20 || !p.hasLineOfSight(target)) return;
        g.desk.action(p,()->{ if(paper) g.market.paper(p); else g.desk.home(p); });
    }
    void close() {
        pieces.forEach(Entity::remove);
        pieces.clear();
        signs.clear();
        issue=null;
        current="";
    }
}
