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

/** A player’s dressing room. A private timed fitting never changes the saved outfit. */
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
        var trial=plugin.mirror(p);
        if(sample==null&&trial!=null){fitting(p,trial);return;}
        var own=plugin.choice(p);
        var local=plugin.special(p);
        var look=sample!=null?sample:own!=null?own:Look.JADE;
        var c=new Card(p);
        String place=switch(look){case JADE->"云津里   ·   竹叶披肩";case DUSK->"白石镇   ·   深蓝水手领";case MAPLE->"杉岚宿   ·   朱红衣襟";};
        String detail=switch(look){case JADE->"发带随着脚步轻轻摆动";case DUSK->"藏青的衣摆像河上的夜色";case MAPLE->"衣襟缀着一枚金色小扣";};
        String current=local!=null?local.title():own==null?"普通皮肤":own.name;
        String hint=!plugin.builtins(p).isEmpty()?"本机衣橱可选酒狐等衣装":plugin.ready(p)?"YSM 选装键可直接换装":Wardrobe.present(p)?
            (plugin.opted(p)?"等待立体衣装同步":"显示设置里可开启同步"):"开启同步的朋友能看见";
        for(var l:Look.values()){
            c.button((look==l?"◇ ":"")+l.name+(own==l?"  · 已穿":""),l==look?2:0,7,x->show(x,l));
        }
        if(own==look)c.button("收起衣装",4,14,x->{plugin.change(x,null);show(x,look);});
        else c.button("穿上"+look.name,1,15,x->{plugin.change(x,look);show(x,look);});
        if(!plugin.collection().isEmpty())c.button("特别衣装",3,7,this::collection);
        if(!plugin.builtins(p).isEmpty())c.button("本机衣橱",2,7,this::local);
        c.button("显示设置",5,3,this::settings);
        if(local!=null||own!=null&&own!=look)c.button("恢复普通皮肤",0,13,x->{plugin.change(x,null);show(x,look);});
        else c.button("我的伙伴",3,8,x->x.performCommand("qidengagents:partner"));
        if(!c.rich)c.button("查看资源包",2,7,x->x.performCommand("qidengsociety:folk pack"));
        c.button("合上衣橱",0,14,x->{});
        var preview=Traveller.tryOn(6+look.ordinal(),look.name+(own==look?"   ·   已穿戴":"   ·   试穿预览"),
            place,detail,"正在穿   "+current,hint);
        c.display("我的衣橱",preview,"我的衣装   "+current,"预览   "+look.name+"   ·   "+place,detail,
            "先点衣装看搭配，再确认穿戴。伙伴的外观单独保存。",hint);
    }
    private static final int PAGE=6;
    private List<Rack.Fitting> items(Player p,boolean local){
        return local?plugin.builtins(p):plugin.collection();
    }
    void local(Player p){shelf(p,true,0);}
    private void collection(Player p){shelf(p,false,0);}
    private void back(Player p,Rack.Fitting f){
        boolean local=plugin.builtin(f);
        shelf(p,local,Math.max(0,items(p,local).indexOf(f))/PAGE);
    }
    private void shelf(Player p,boolean local,int page){
        var saved=plugin.special(p);
        var contents=items(p,local);
        if(contents.isEmpty()){
            p.sendMessage("本机衣橱需官网新版整合包和开启衣装同步。等待加载时也能选服内衣装。");
            show(p,null);return;
        }
        int pages=(contents.size()+PAGE-1)/PAGE;
        if(page<0||page>=pages)return;
        var c=new Card(p);
        for(var item:contents.subList(page*PAGE,Math.min(contents.size(),page*PAGE+PAGE))){
            boolean selected=item.equals(saved);
            c.button(item.title()+(selected?"  · 已穿":""),selected?2:3,7,x->fitting(x,item));
        }
        if(page>0)c.button("上一页",0,13,x->shelf(x,local,page-1));
        if(page+1<pages)c.button("下一页",1,15,x->shelf(x,local,page+1));
        if(saved!=null)c.button("恢复普通皮肤",4,14,x->{plugin.change(x,null);shelf(x,local,page);});
        c.button("返回衣橱",0,13,x->show(x,null));
        c.button("合上衣橱",0,14,x->{});
        String state=saved==null?"点一套看详情":"正在穿   "+saved.title();
        c.display((local?"本机衣橱":"特别衣装")+(pages>1?"   "+(page+1)+" / "+pages:""),null,
            state+"   ·   共 "+contents.size()+" 套",
            local?"来自本机 ModernYSM。也装了兼容组件的朋友可以看到。":
                plugin.ready(p)?"可以先试穿，切到第三人称看正面与背面。":"开启衣装同步后，就可以立体试穿。",
            "穿戴只换你自己的外观，伙伴的行装单独保存。");
    }
    private void fitting(Player p,Rack.Fitting item){
        boolean active=plugin.ready(p),local=plugin.builtin(item);
        if(!items(p,local).contains(item)){show(p,null);return;}
        boolean trying=item.equals(plugin.mirror(p)),saved=item.equals(plugin.special(p));
        var c=new Card(p);
        if(trying)c.button("结束试穿",0,13,x->{plugin.cancelTrial(x);back(x,item);});
        else if(active&&!saved)c.button("试穿 12 秒",2,7,x->plugin.tryOn(x,item));
        else if(!active)c.button("显示设置",5,3,this::settings);
        if(saved)c.button("恢复普通皮肤",4,14,x->{plugin.change(x,null);back(x,item);});
        else c.button("穿上这套",1,15,x->{plugin.wearSpecial(x,item);back(x,item);});
        var colors=plugin.variants(item);
        if(colors.size()>1)for(int n=0;n<colors.size();n++){
            String color=colors.get(n);
            boolean current=saved&&plugin.texture(p,item).equals(color);
            c.button((current?"◇ ":"")+"穿上配色 "+(n+1),current?2:3,7,x->{plugin.wearSpecial(x,item,color);fitting(x,item);});
        }
        c.button(local?"返回本机衣橱":"返回特别衣装",0,13,x->{plugin.cancelTrial(x);back(x,item);});
        c.button("合上衣橱",0,14,x->{});
        String how=trying?"正在试穿，再打开衣橱即可确认。时间到了会自动恢复。":
            saved?"这是你现在的打扮。收起后回到普通皮肤。":
            active?"试穿只有自己看得见。切换视角，12 秒内重开衣橱可确认。":
            "已开启立体衣装的朋友可以看到你确认后的外观。";
        c.display("我的试衣间",null,item.title()+"   ·   "+item.sex(),item.credit(),how,
            local?"本机衣装需要朋友也装有官网衣橱组件。":"确认穿戴后，同步衣装的朋友也能看见。");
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
            "本服衣装会在游戏里缓存。官网新版整合包还可选本机内置衣装。",
            "居民开关也影响伙伴外观。关闭同步会收起个人衣装，重连可回到客户端独立目录。");
    }
}
