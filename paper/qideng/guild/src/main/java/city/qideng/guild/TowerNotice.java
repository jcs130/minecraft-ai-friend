package city.qideng.guild;

import org.bukkit.Material;
import org.bukkit.entity.*;
import static net.kyori.adventure.text.Component.text;
import static net.kyori.adventure.text.format.NamedTextColor.*;

/** The workshop lintel shows the state of the trial, without participant names. */
final class TowerNotice extends StreetDisplay {
    private static final int[] HERE={-49,91,-51};
    private String last="";
    private TextDisplay notice;
    TowerNotice(Guild g) { super(g,"qd_tower_lintel"); }
    void tick() {
        if(!g.world.isChunkLoaded(-4,-4) || !g.world.isChunkLoaded(-3,-4) ||
           g.world.getPlayers().stream().noneMatch(p->g.playing(p) && g.near(p,HERE,30))) {
            if(!pieces.isEmpty()) close();
            return;
        }
        if(pieces.isEmpty() || pieces.stream().anyMatch(e->!e.isValid())) {
            close();
            if(g.world.getBlockAt(-49,93,-51).getType()!=Material.SPRUCE_WALL_SIGN) return;
            // Suspend the old sign under the copper roof, leaving the passage open.
            for(double x:new double[]{-48.85,-48.15})
                wood(x-.042,93.70,-50.15,.084,1.32,.19,Material.STRIPPED_DARK_OAK_WOOD);
            wood(-46.38,94.72,-50.15,.084,.30,.19,Material.STRIPPED_DARK_OAK_WOOD);
            wood(-49.05,94.10,-50.26,3.10,.65,.45,Material.WAXED_EXPOSED_CUT_COPPER);
            wood(-48.97,94.18,-49.83,2.94,.49,.06,Material.DARK_PRISMARINE);
            notice=sign(-47.50,94.23,-49.75,0,1.24f,0x00000000);
            notice.addScoreboardTag("qd_tower_board");
        }
        var run=g.runs.at(g.routes.find("trial"));
        String line=run==null?"可登塔 · 找祁岳":switch(run.phase) {
            case MUSTER -> run.members.size()>=4?"队伍已满":"组队中  "+run.members.size()+" / 4";
            case REST -> "七层驿站 · 休整";
            case DONE -> "本轮结束";
            default -> "登塔中 · "+(run.stage+1)+" 层";
        };
        if(line.equals(last)) return;
        last=line;
        notice.text(text(line,run==null?YELLOW:AQUA));
    }
    void close() {
        pieces.forEach(Entity::remove);
        pieces.clear();
        last="";
        notice=null;
    }
}
