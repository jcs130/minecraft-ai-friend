package city.qideng.guild;

import org.bukkit.FluidCollisionMode;
import org.bukkit.Material;
import org.bukkit.block.Block;
import org.bukkit.block.BlockFace;
import org.bukkit.block.data.FaceAttachable;
import org.bukkit.entity.Player;
import static city.qideng.guild.Desk.*;
import static net.kyori.adventure.text.Component.text;

/** The two original floor controls. Button presses never move or dismiss a player directly. */
final class TowerKeys {
    private TowerKeys() {}

    private record Key(int stage,boolean exit) {}

    private static Key identify(Expeditions.Site site,Block block) {
        if(site==null || !site.tower() || block==null) return null;
        boolean exit=block.getType()==Material.OAK_BUTTON;
        if(!exit && block.getType()!=Material.STONE_BUTTON) return null;
        for(int i=0;i<site.rooms().size();i++) {
            var room=site.rooms().get(i);
            int[] c=room.center();
            if(block.getX()==c[0]+(exit?5-room.radius():room.radius()-3)
                    && block.getY()==c[1] && block.getZ()==c[2]-room.radius()+3)
                return new Key(i,exit);
        }
        return null;
    }
    private static boolean here(Guild g,Player p,Runs.Run run,Key key,Block block) {
        if(run==null || g.runs.of(p)!=run || !run.live() || run.stage!=key.stage || !run.present(p)
                || block.getWorld()!=g.world || !g.world.isChunkLoaded(block.getX()>>4,block.getZ()>>4)
                || !run.site.id().equals(g.atlas.at(block.getLocation()))
                || run.phase!=Runs.Phase.FIGHT && run.phase!=Runs.Phase.PASSAGE && run.phase!=Runs.Phase.REST
                || !key.equals(identify(run.site,block))
                || !(block.getBlockData() instanceof FaceAttachable data)
                || data.getAttachedFace()!=FaceAttachable.AttachedFace.FLOOR
                || block.getRelative(BlockFace.DOWN).getType()!=(key.exit?Material.REDSTONE_BLOCK:Material.EMERALD_BLOCK))
            return false;
        var eye=p.getEyeLocation();
        var ray=block.getLocation().add(.5,.06,.5).toVector().subtract(eye.toVector());
        double distance=ray.length();
        if(distance<.01 || distance>4.5) return false;
        var hit=g.world.rayTraceBlocks(eye,ray.normalize(),distance,FluidCollisionMode.NEVER,true);
        return hit==null || block.equals(hit.getHitBlock());
    }
    private static boolean ready(Player p,Runs.Run run) {
        return p.getUniqueId().equals(run.lead()) && !run.last()
            && (run.phase==Runs.Phase.PASSAGE || run.phase==Runs.Phase.REST);
    }
    static void hint(Guild g,Player p) {
        var run=g.runs.of(p);
        if(run==null || !run.site.tower() || !run.present(p)) return;
        var block=p.getTargetBlockExact(4,FluidCollisionMode.NEVER);
        var key=identify(run.site,block);
        if(key==null || !here(g,p,run,key,block)) return;
        p.sendActionBar(text(key.exit?"红钮  ·  离队前需确认":ready(p,run)?"绿钮  ·  确认前往下一层":"绿钮  ·  查看本层进度",
            key.exit?ROSE:TEAL));
    }
    static boolean click(Guild g,Player p,Expeditions.Site site,Block block) {
        var key=identify(site,block);
        if(key==null) return false;
        var run=g.runs.of(p);
        if(run==null || run.site!=site || !here(g,p,run,key,block)) {
            p.sendActionBar(text("仅本层队员可用。报名请到塔前平台。",GOLDEN));
            return true;
        }
        g.desk.action(p,()->{
            var page=g.desk.new Panel(p);
            page.line(run.title()+"  ·  "+run.status(),GOLDEN);
            if(key.exit) {
                page.line("已结算的奖励保留。离队后不能中途归队。");
                page.key("留下",q->{}).key("确认离队",null,ROSE,q->{
                    if(here(g,q,run,key,block)) g.runs.leave(q);
                    else q.sendMessage("楼层、队伍或位置已变，没有离队。");
                }).open("红钮  /  离队确认");
            } else if(ready(p,run)) {
                page.line("下一层  ·  "+site.rooms().get(key.stage+1).name());
                page.key("继续前行",null,TEAL,q->{
                    if(here(g,q,run,key,block) && ready(q,run)) g.runs.advance(q,run);
                    else q.sendMessage("队伍已变动或你已离开绿钮，请查看本层进度。");
                }).key("留在这里",q->{}).open("绿钮  /  下一层");
            } else {
                page.line(run.phase==Runs.Phase.FIGHT?run.room().tip():"等队长确认后一起出发。");
                page.key("知道了",q->{}).open("绿钮  /  本层进度");
            }
        });
        return true;
    }
}
