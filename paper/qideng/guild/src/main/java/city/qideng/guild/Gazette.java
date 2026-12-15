package city.qideng.guild;

import static net.kyori.adventure.text.Component.text;
import static net.kyori.adventure.text.format.NamedTextColor.*;

import java.util.*;
import org.bukkit.*;
import org.bukkit.entity.*;
import org.bukkit.event.*;
import org.bukkit.event.player.*;
import org.bukkit.inventory.*;
import org.joml.Matrix4f;

/** The daily issue is a reversible display on the protected west pavement.
 * No chunk tickets, terrain changes, trading inventories or persistent entities. */
final class Gazette implements Listener {
    private final Guild g;
    private final List<Entity> pieces=new ArrayList<>();
    private final Set<UUID> targets=new HashSet<>();
    private long pending=-1;
    private String state="";
    private TextDisplay page;
    private TextDisplay route;
    private ItemDisplay sample;
    private final List<BlockDisplay> lamps=new ArrayList<>();
    private final List<BlockDisplay> lanterns=new ArrayList<>();
    private static final int[] KIOSK={-54,75,-12};
    Gazette(Guild g) {
        this.g=g;
        Bukkit.getPluginManager().registerEvents(this,g);
    }
    private <T extends Entity> T add(T e) {
        e.setPersistent(false);
        e.setInvulnerable(true);
        e.addScoreboardTag("qd_west_issue");
        if(e instanceof Display d) {
            d.setViewRange(.6f);
            d.setShadowRadius(0);
        }
        pieces.add(e);
        return e;
    }
    private BlockDisplay wood(double x,double y,double z,double w,double h,double length,Material m) {
        return add(g.world.spawn(new Location(g.world,x,y,z),BlockDisplay.class,d->{
            d.setBlock(m.createBlockData());
            d.setTransformationMatrix(new Matrix4f().scale((float)w,(float)h,(float)length));
        }));
    }
    private TextDisplay sign(double x,double y,double z,float yaw,float scale,int paper) {
        return add(g.world.spawn(new Location(g.world,x,y,z,yaw,0),TextDisplay.class,d->{
            d.setBillboard(Display.Billboard.FIXED);
            d.setSeeThrough(false);
            d.setDefaultBackground(false);
            d.setBackgroundColor(Color.fromARGB(paper));
            d.setShadowed(false);
            d.setLineWidth(190);
            d.setBrightness(new Display.Brightness(15,15));
            d.setTransformationMatrix(new Matrix4f().scale(scale));
        }));
    }
    void tick() {
        boolean audience=g.world.getPlayers().stream().anyMatch(p->g.playing(p) && g.near(p,KIOSK,38));
        if(!audience || !g.world.isChunkLoaded(-4,-1) || !g.world.isChunkLoaded(-3,-1) ||
            !g.world.isChunkLoaded(-3,-2)) {
            if(!pieces.isEmpty()) close();
            return;
        }
        if(pieces.isEmpty() || pieces.stream().anyMatch(e->!e.isValid())) {
            close();
            build();
        }
        var c=g.db.town();
        var project=Council.current(c);
        int lit=0;
        while(lit<7 && c.lamps.containsKey("chapter"+(lit+1))) ++lit;
        String key=c.day+"/"+c.situation+"/"+c.progress+"/"+lit;
        if(key.equals(state)) return;
        state=key;
        route.text(text("北行 · 试炼塔",YELLOW).appendNewline()
            .append(text("归灯   "+lit+" / 7",lit>0?GOLD:AQUA)));
        for(int i=0;i<lanterns.size();i++) {
            boolean on=i<lit;
            var d=lanterns.get(i);
            var state=(org.bukkit.block.data.type.Lantern)(on?Material.LANTERN:Material.SOUL_LANTERN).createBlockData();
            state.setHanging(true);
            d.setBlock(state);
            d.setBrightness(new Display.Brightness(on?15:3,on?15:5));
        }
        sample.setItemStack(new ItemStack(Material.valueOf(project.need())));
        page.text(text("灯河晨报   第 "+c.season+" 期",GOLD).appendNewline()
            .append(text(project.title(),WHITE)).appendNewline()
            .append(text("城议   "+c.progress+" / "+c.need,AQUA)).appendNewline()
            .append(text("轻触读报",YELLOW)));
        for(int i=0;i<lamps.size();i++) {
            var d=lamps.get(i);
            boolean on=(i+1)*c.need<=c.progress*lamps.size();
            d.setBlock((on?Material.OCHRE_FROGLIGHT:Material.CYAN_STAINED_GLASS).createBlockData());
            d.setBrightness(new Display.Brightness(on?15:5,14));
        }
    }
    private void build() {
        route=sign(-47.5,79.02,-25.94,0,1.96f,0xed0b252c);
        for(int i=0;i<7;i++) {
            var d=wood(-49.30+i*.5,78.40,-26.8,.6,.6,.6,Material.SOUL_LANTERN);
            d.addScoreboardTag("qd_serial_light");
            lanterns.add(d);
        }
        sign(-39.5,78.10,-7.91,0,1.83f,0xee38201a).text(text("✦  冒 险 者 公 会  ✦",YELLOW));
        // Keep the whole walking lane between the lanterns and the hall clear.
        wood(-54.99,75,-13.95,1.05,.81,3.9,Material.STRIPPED_DARK_OAK_WOOD);
        wood(-55.02,75.81,-14.01,1.21,.14,4.02,Material.SPRUCE_PLANKS);
        for(double z:new double[]{-13.8,-10.4}) wood(-54.96,75.9,z,.18,1.86,.18,Material.STRIPPED_SPRUCE_WOOD);
        wood(-55.03,77.71,-14.1,1.66,.13,4.21,Material.DARK_PRISMARINE);
        wood(-55,77.84,-13.94,1.25,.15,3.89,Material.WAXED_WEATHERED_CUT_COPPER);
        for(int i=0;i<7;i++) {
            double z=-13.91+i*.55;
            wood(-53.52,77.40,z,.16,.37,.55,i%2==0?Material.CYAN_WOOL:Material.WHITE_WOOL);
            lamps.add(wood(-53.91,75.39,z+.08,.08,.21,.35,Material.CYAN_STAINED_GLASS));
        }
        var loc=new Location(g.world,-54.31,76.5,-13.24,-90,0);
        sample=add(g.world.spawn(loc,ItemDisplay.class,d->{
            d.setBillboard(Display.Billboard.VERTICAL);
            d.setItemDisplayTransform(ItemDisplay.ItemDisplayTransform.FIXED);
            d.setBrightness(new Display.Brightness(15,15));
            d.setTransformationMatrix(new Matrix4f().scale(.87f));
        }));
        page=sign(-54.21,76.04,-11.60,-90,1.13f,0xef112736);
        for(double z:new double[]{-13.25,-12,-10.75}) {
            var e=add(g.world.spawn(new Location(g.world,-54.41,75,z),Interaction.class,m->{
                m.setInteractionHeight(2.36f);
                m.setInteractionWidth(1.20f);
                m.setResponsive(true);
            }));
            if(z==-12) e.addScoreboardTag("qd_issue_read");
            targets.add(e.getUniqueId());
        }
        pending=Bukkit.getCurrentTick();
    }
    @EventHandler(priority=EventPriority.HIGH)
    public void read(PlayerInteractEntityEvent event) {
        var e=event.getRightClicked();
        if(!targets.contains(e.getUniqueId())) return;
        event.setCancelled(true);
        Player p=event.getPlayer();
        if(event.getHand()!=EquipmentSlot.HAND || !g.playing(p) || p.getLocation().distanceSquared(e.getLocation())>25
                || !p.hasLineOfSight(e) || pending==Bukkit.getCurrentTick()) return;
        g.desk.action(p,()->{ if(!g.lanterns.paper(p)) g.market.paper(p); });
    }
    void close() {
        pieces.forEach(Entity::remove);
        pieces.clear(); targets.clear(); lamps.clear(); lanterns.clear();
        state=""; page=null; route=null; sample=null;
    }
}
