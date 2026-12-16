package city.qideng.agents;

import java.sql.SQLException;
import java.util.*;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.*;
import org.bukkit.entity.*;
import org.bukkit.event.entity.EntityChangeBlockEvent;
import static city.qideng.agents.Partners.Seat;

/** Only durable facts go to the book. A request to work lives on one body and one login. */
final class CompanionDuty {
    enum Mode {
        FOLLOW("同行"), WAIT("原地等候"), FIELD("照料菜畦"), STORE("搬运途中"), WORK("制作中");
        final String label;
        Mode(String label){this.label=label;}
    }
    static final class Task {
        Mode mode=Mode.FOLLOW;
        Location anchor,target;
        long deadline,nextSearch,started,rev;
        WorkshopOrder.Job job;
        int count;
        String last="";
        EntityChangeBlockEvent changing;
    }
    private final Partners team;
    final Field field;
    CompanionDuty(Partners team){
        this.team=team;
        field=Field.attach(team);
    }
    void reset(Seat s){
        s.revision++;
        s.delivery=null;
        var t=s.task;
        t.mode=Mode.FOLLOW;t.anchor=t.target=null;t.deadline=t.nextSearch=t.started=0;
        t.count=0;t.job=null;t.rev=0;t.last="";t.changing=null;
    }
    void follow(Seat s){
        if(s.task.mode!=Mode.FOLLOW)reset(s);
        s.staleSince=0;
    }
    static void walk(Villager body){
        if(!body.hasAI())body.setAI(true);
        if(!body.isAware())body.setAware(true);
    }
    static void still(Villager body){
        if(body.getPathfinder().hasPath())body.getPathfinder().stopPathfinding();
        if(body.isAware())body.setAware(false);
        // A stopped path can leave a nonzero move input on a Paper mob with awareness off.
        // Park only this private body, only when supported. Keep vertical physics on a ledge.
        boolean stable=body.isOnGround()&&!body.isInWater()&&
            !body.getLocation().subtract(0,.08,0).getBlock().isPassable();
        if(body.hasAI()==stable)body.setAI(!stable);
        if(stable){
            if(body.isJumping())body.setJumping(false);
            var v=body.getVelocity();
            if(Math.abs(v.getX())+Math.abs(v.getZ())>.0001)
                body.setVelocity(v.setX(0).setZ(0));
        }
    }
    static void message(Seat s,String line){
        s.owner.sendMessage(Component.text("〔"+s.name()+"〕",NamedTextColor.AQUA).append(Component.text(line,NamedTextColor.WHITE)));
    }
    static void hint(Seat s,String line){
        if(s.task.last.equals(line))return;
        s.task.last=line;
        message(s,line);
    }
    private void end(Seat s,String line){
        String receipt=s.task.count==0?"":"刚才收了 "+s.task.count+" 株。";
        follow(s);
        message(s,receipt+line);
    }
    boolean atHome(Seat s){return field!=null&&field.home(s);}
    void begin(Seat s,Mode mode) throws SQLException {
        if(s.profile==null || !s.profile.enabled()){
            s.owner.sendMessage("先在手册里恢复随行。");return;
        }
        if(mode==Mode.FOLLOW){
            boolean waiting=s.task.mode!=Mode.FOLLOW;
            follow(s);
            if(waiting){still(s.body);message(s,"我收工了，跟你走。");}
            else team.recall(s);
            return;
        }
        if(team.generation(s.owner,s.body)<1 || !Scene.visible(s.owner,s.body,6) || !s.body.hasLineOfSight(s.owner)){
            s.owner.sendMessage("请与自己的伙伴相距六格以内，彼此能看见再商量。");return;
        }
        if(mode==Mode.FIELD && !team.stocked(s)){message(s,"先检查我的行囊，暂时没法收菜。");return;}
        if(mode==Mode.FIELD && !atHome(s)){
            message(s,"走到自己家的菜畦边再请我帮忙吧。样板院和邻居家的地不能动。");
            return;
        }
        if(s.task.mode==mode){message(s,"这件事已经在做了。");return;}
        reset(s);
        s.task.mode=mode;
        s.task.anchor=s.body.getLocation().clone();
        still(s.body);
        if(mode==Mode.WAIT){
            s.task.deadline=System.currentTimeMillis()+600_000;
            message(s,"我在这里等你。十分钟后我会跟上，随时可以叫我回来。");
        }else{
            s.task.deadline=System.currentTimeMillis()+300_000;
            message(s,"我在你身边照料这片菜畦，最多五分钟。收成放进我自己的行囊，留一份补种。");
        }
    }
    boolean pulse(Seat s,long now,double d2) throws SQLException {
        Task t=s.task;
        if(t.mode==Mode.WORK)return team.workshop.pulse(s,now);
        if(t.mode==Mode.STORE)return team.bins.pulse(s,now);
        if(t.mode==Mode.FOLLOW){
            if(s.notes.home()==0 && atHome(s) && d2<=36 && Scene.visible(s.owner,s.body,6))
                team.note(s,CompanionBook.Mark.HOME);
            return false;
        }
        if(t.anchor==null || t.anchor.getWorld()!=s.owner.getWorld() || now>=t.deadline){
            end(s,"时间到啦，我跟你走。");return false;
        }
        if(t.mode==Mode.WAIT){
            if(t.anchor.distanceSquared(s.body.getLocation())>9){
                end(s,"这里没法久留，我先跟你走。");return false;
            }
            still(s.body);
            if(d2<=36 && s.body.hasLineOfSight(s.owner))s.body.lookAt(s.owner);
            return true;
        }
        if(!atHome(s) || d2>144 || t.anchor.distanceSquared(s.owner.getLocation())>144){
            end(s,"离开菜畦了，先停工。");return false;
        }
        if(t.count>=32){end(s,"这趟收好了，想继续就再叫我。");return false;}
        if(team.luggage.opened(s)){still(s.body);return true;}
        return field.pulse(s,now);
    }
}
