package city.qideng.wardrobe;

import city.qideng.ui.Glaze;
import city.qideng.ui.Traveller;
import io.papermc.paper.dialog.Dialog;
import io.papermc.paper.registry.data.dialog.*;
import io.papermc.paper.registry.data.dialog.action.DialogAction;
import io.papermc.paper.registry.data.dialog.body.DialogBody;
import io.papermc.paper.registry.data.dialog.type.DialogType;
import java.time.Duration;
import java.util.*;
import java.util.function.Consumer;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickCallback;
import org.bukkit.Bukkit;
import org.bukkit.entity.Player;
import static city.qideng.ui.Painted.*;
import static city.qideng.wardrobe.Rack.Look;

/** A player's own dressing room. Browsing and trying the sample views never change a live model. */
final class OutfitRoom {
    private final Wardrobe plugin;
    private final Map<UUID,UUID> open=new HashMap<>();
    OutfitRoom(Wardrobe plugin){this.plugin=plugin;}
    void close(UUID uid){open.remove(uid);}
    private final class Card {
        final UUID nonce=UUID.randomUUID();
        final Player player;
        final boolean rich;
        final List<ActionButton> list=new ArrayList<>();
        Card(Player p){player=p;rich=Traveller.loaded(p);open.put(p.getUniqueId(),nonce);}
        void button(String label,int shade,int symbol,Consumer<Player> action){
            UUID id=player.getUniqueId();
            var click=DialogAction.customClick((result,who)->{
                if(who!=player||!plugin.isEnabled())return;
                Bukkit.getScheduler().runTask(plugin,()->{
                    if(open.remove(id,nonce)&&Wardrobe.valid(player)&&Bukkit.getPlayer(id)==player)action.accept(player);
                });
            },ClickCallback.Options.builder().uses(1).lifetime(Duration.ofSeconds(60)).build());
            var body=rich?Traveller.button(label,shade,symbol):Component.text(label,shade==1?JADE:shade==2?AMBER:CREAM);
            list.add(ActionButton.create(body,null,rich?148:139,click));
        }
        void display(String title,Component preview,String... detail){
            var rows=Arrays.stream(detail).map(t->(Component)Component.text(t,CREAM)).toList();
            var body=!rich?null:preview==null?Glaze.body(2,title,rows):preview;
            if(body==null)body=Component.text(String.join("\n\n",detail),CREAM);
            var base=DialogBase.builder(Component.text(title,AMBER)).canCloseWithEscape(true).pause(false)
                .body(List.of(DialogBody.plainMessage(body,320))).build();
            player.showDialog(Dialog.create(d->d.empty().base(base).type(DialogType.multiAction(list,null,2))));
        }
    }
    private void command(Player p,String action){p.performCommand("qidengwardrobe:ysm "+action);}
    void show(Player p,Look sample){
        if(!Wardrobe.valid(p))return;
        var own=plugin.choice(p);
        var look=sample!=null?sample:own!=null?own:Look.JADE;
        var c=new Card(p);
        String place=switch(look){case JADE->"云津里   ·   竹叶披肩";case DUSK->"白石镇   ·   深蓝水手领";case MAPLE->"杉岚宿   ·   朱红衣襟";};
        String detail=switch(look){case JADE->"发带随着脚步轻轻摆动";case DUSK->"藏青的衣摆像河上的夜色";case MAPLE->"衣襟缀着一枚金色小扣";};
        String current=own==null?"普通皮肤":own.name;
        boolean ready=Wardrobe.present(p),sync=plugin.opted(p);
        for(var l:Look.values()){
            c.button((look==l?"◇ ":"")+l.name+(own==l?"  · 已穿":""),l==look?2:0,7,x->show(x,l));
        }
        if(own==look)c.button("收起衣装",4,14,x->{plugin.change(x,null);show(x,look);});
        else c.button("穿上"+look.name,1,15,x->{plugin.change(x,look);show(x,look);});
        c.button("显示设置",5,3,this::settings);
        if(own!=null&&own!=look)c.button("恢复普通皮肤",0,13,x->{plugin.change(x,null);show(x,look);});
        else c.button("我的伙伴",3,8,x->x.performCommand("qidengagents:partner"));
        if(!c.rich)c.button("查看资源包",2,7,x->x.performCommand("qidengsociety:folk pack"));
        c.button("合上衣橱",0,14,x->{});
        var preview=Traveller.tryOn(6+look.ordinal(),look.name+(own==look?"   ·   已穿戴":"   ·   试穿预览"),
            place,detail,"正在穿   "+current,ready?sync?"已开启立体衣装同步":"显示设置里可开启同步":"仅开启同步的朋友看见");
        c.display("我的衣橱",preview,"我的衣装   "+current,"预览   "+look.name+"   ·   "+place,detail,
            "先点衣装看搭配，再确认穿戴。伙伴的外观单独保存。",ready?sync?"立体衣装同步已开启。":"可在显示设置里自愿开启同步。":
                "当前没有连接适配的 ModernYSM，开启同步的朋友仍能看到你的选择。");
    }
    private void settings(Player p){
        var c=new Card(p);
        boolean present=Wardrobe.present(p),active=plugin.opted(p),people=plugin.residents(p);
        if(present&&active){
            c.button(people?"切回普通居民":"显示立体居民",1,8,x->command(x,"residents "+(people?"off":"on")));
            c.button("关闭并收起衣装",4,14,x->command(x,"off"));
        }else if(present)c.button("同意开启同步",1,15,x->command(x,"on"));
        c.button("返回衣橱",0,13,x->show(x,null));
        c.button("合上衣橱",0,14,x->{});
        c.display("立体衣装设置",null,present?"已连接 ModernYSM   ·   "+(active?"已开启同步":"尚未开启同步"):
            "当前没有连接适配的 ModernYSM。",
            "开启后会切换到本服目录，通过游戏连接接收并缓存玩家、居民和伙伴的衣装。",
            "居民开关也影响伙伴外观。关闭同步会收起个人衣装，重连可回到客户端独立目录。");
    }
}
