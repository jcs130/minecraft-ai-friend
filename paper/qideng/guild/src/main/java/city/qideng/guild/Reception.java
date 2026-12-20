package city.qideng.guild;

import city.qideng.society.GuildDoor;
import java.util.*;
import net.kyori.adventure.text.event.ClickEvent;
import org.bukkit.*;
import org.bukkit.block.Sign;
import org.bukkit.block.sign.Side;
import org.bukkit.entity.*;
import org.bukkit.event.*;
import org.bukkit.event.entity.EntityDamageEvent;
import org.bukkit.event.player.PlayerInteractAtEntityEvent;
import org.bukkit.event.player.PlayerInteractEntityEvent;
import org.bukkit.event.world.ChunkLoadEvent;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.plugin.ServicePriority;
import static city.qideng.guild.Ledger.*;
import static city.qideng.guild.Desk.*;
import static net.kyori.adventure.text.Component.text;
import static net.kyori.adventure.text.format.NamedTextColor.*;

/** Two ephemeral public staff. All other faces, speech, island casts and schedules stay with Society. */
final class Reception implements GuildDoor, Listener {
    final Guild g;
    static final Map<String,int[]> PLACES=Map.of("alia",new int[]{-44,75,-12},"qiyue",new int[]{-40,91,-68});
    private final Map<String,Villager> staff=new HashMap<>();
    private final Map<UUID,String> guides=new HashMap<>();
    private final Map<UUID,Long> recent=new HashMap<>();
    private final Map<UUID,Integer> taps=new HashMap<>();
    private int age;
    Reception(Guild guild) {
        g=guild;
        Bukkit.getServicesManager().register(GuildDoor.class,this,g,ServicePriority.Normal);
        Bukkit.getPluginManager().registerEvents(this,g);
        g.society.clerkDirectory(true);
        for(long key:g.atlas.plaques.keySet()) {
            int x=(int)(key>>32),z=(int)key;
            if(g.world.isChunkLoaded(x,z)) label(x,z);
        }
    }
    @Override public boolean assigned(String id,Villager body) {
        return staff.get(id)==body && body!=null && body.getWorld()==g.world;
    }
    @Override public void open(Player p,String id) {
        if(!g.allowed(p)) return;
        g.desk.action(p,()->{
            if(id.equals("alia")) { g.desk.home(p); return; }
            if(id.equals("qiyue")) { g.desk.trial(p); return; }
            var r=g.market.residents.get(id);
            check(r!=null,"这位居民今天没有挂牌。");
            g.market.tick();
            var u=g.db.page(p.getUniqueId());
            var c=g.db.town();
            var b=g.desk.new Panel(p);
            var craft=g.market.policy.crafts.get(id);
            var live=g.society.present(p,id);
            b.badge(Material.valueOf(craft.item()),r.name()+"  ·  "+r.job(),craft.title()+"  /  "+r.district());
            b.line(craft.line());
            if(id.equals(u.referral)) b.line("上次我收了你的回条。这趟捎货，替你多记 2 声望。",TEAL);
            if(u.memories.containsKey(id)) b.line("记得你  ·  "+u.memories.get(id),GOLDEN);
            if(live==null) b.line(g.market.where(id),MUTED);
            else b.line("在店 "+g.vault.label(craft.item())+" ×"+c.reserves.getOrDefault(id,0)+"    往来 "+u.esteem.getOrDefault(id,0),TEAL);
            g.lanterns.invite(b,u,id);
            if(u.chaptersRead.containsKey(id)) g.arcs.marks(b,u,id);
            g.arcs.buttons(b,p,id);
            for(var o:g.market.local(c,id)) g.market.orderButton(b,o,u,c);
            g.jobs.buttons(b,p,id);
            if(live==null) b.key("带我认路",q->guide(q,id));
            b.key("交易板",q->g.market.board(q,1,0)).back().open("街坊手帖  /  "+r.name());
        });
    }
    @Override public void answered(Player p,GuildDoor.Presence actor) {
        if(g.playing(p) && actor.equals(g.society.present(p,actor.id()))
                && Bukkit.getPluginManager().getPlugin("QidengCommons") instanceof city.qideng.commons.Commons commons)
            commons.residentAnswered(p);
    }
    @Override public boolean talk(Player p,String id,String words) {
        if(!g.allowed(p) || g.society.present(p,id)==null) return false;
        if(org.bukkit.Bukkit.getPluginManager().getPlugin("QidengCommons") instanceof city.qideng.commons.Commons commons
            && commons.askHousing(p,words.strip())) return true;
        boolean staffer=PLACES.containsKey(id);
        if(!staffer && !g.market.residents.containsKey(id)) return false;
        var page=!g.db.failed() && g.checked.contains(p.getUniqueId())?g.db.page(p.getUniqueId()):null;
        var request=GuildRequest.parse(id,words,
            page!=null && (id.equals(g.lanterns.target(page)) || g.arcs.at(page,id)),
            page!=null && !staffer && g.arcs.replies.mentions(page,id,words));
        if(request==GuildRequest.CHAT || request==GuildRequest.STUDIO && g.studio==null
            || request==GuildRequest.ALBUM && g.gallery==null) return false;
        if(request==GuildRequest.HARBOUR && (g.waterfront==null || !id.equals("alia")
            && (g.db.town().harbor.done() || !g.db.town().harbor.next().voice().equals(id)))) return false;
        long now=System.currentTimeMillis();
        if(recent.getOrDefault(p.getUniqueId(),0L)>now) {
            p.sendActionBar(text("稍等一下，上一页刚翻开。",AQUA));
            return true;
        }
        recent.put(p.getUniqueId(),now+1200);
        g.desk.action(p,()->{
            var u=g.db.page(p.getUniqueId());
            switch(request) {
                case HARBOUR -> { g.waterfront.conversation(p,id,words); return; }
                case STUDIO -> { g.studio.home(p); return; }
                case ALBUM -> {
                    if(words.contains("长廊") || words.contains("画廊")) g.gallery.wing(p,0);
                    else g.gallery.album(p);
                    return;
                }
                case MEMORY -> { g.arcs.book.remember(p,id); return; }
                case LANTERNS -> { g.lanterns.open(p); return; }
                case RETURN -> { resume(p,id); return; }
                case PARTNERS -> { g.arcs.book.partners(p,id); return; }
                case LEARN -> {
                    if(staffer) g.arcs.handbook(p,0);
                    else g.arcs.preview(p,id);
                    return;
                }
                case NEWS -> { g.bulletin.inquire(p,id); return; }
                case PARCEL -> { g.parcels.inquire(p,id); return; }
                case CHAT -> { return; }
                case COUNTER -> {}
            }
            String speech=switch(id) {
                case "alia" -> words.contains("声望") || words.contains("晋级") || words.contains("等级")?
                    "你现在是"+Charter.grade(u.grade)+"。"+g.charter.next(u):
                    words.contains("塔")?"从西边的花坛往北，沿铜灯台阶走。祁岳在平台上等你。":
                    words.contains("箱")?"个人箱只给自己看。廊下那四口双箱，才是给大家共用的。":
                    "好，咱们一件件来。今天公会在办"+Council.title(g.db.town().situation)+"。先看看哪张单合适？";
                case "qiyue" -> (u.towerHigh<6?"先走稳前六层，第七层再歇。":"你到过第"+u.towerHigh+"层了。可以从第七层驿站接着走。")+
                    (p.getInventory().getItemInMainHand().getType().isAir()?"你空着手。先看下补给够不够。":"出发前，等同伴站齐。");
                default -> g.arcs.line(u,id,g.market.policy.crafts.get(id).line());
            };
            g.society.guildLine(p,id,speech);
            if(words.matches(".*(轮值|轮到谁|今日轮班).*")) g.jobs.notices.daily(p);
            else if(u.field!=null && words.matches(".*(公会单|复命|交差|交任务).*") &&
                g.jobs.rules.patrons.get(u.field.job).actor().equals(id)) g.jobs.notices.show(p,g.charter.find(u.field.job));
            else if((id.equals("alia") || id.equals("qiyue")) && words.contains("研修")) g.jobs.skills.page(p);
            else if((words.contains("复命") || words.contains("公会单") || words.contains("公会委托")) &&
                (id.equals("alia") || g.jobs.rules.clients.containsKey(id))) {
                if(id.equals("alia")) {
                    if(u.field!=null) g.jobs.notices.show(p,g.charter.find(u.field.job));
                    else g.jobs.notices.index(p);
                } else g.jobs.notices.show(p,g.jobs.rules.clients.get(id));
            }
            else if(id.equals("alia") && words.matches(".*(缺货|收购|交货|清单|买卖).*")) g.market.board(p,0,0);
            else if(id.equals("alia") && words.contains("箱")) g.desk.pocket(p,0);
            else if(id.equals("alia") && words.contains("副本")) g.desk.index(p,0);
            else if(words.matches(".*(交货|交差).*") && g.arcs.at(u,id)) g.arcs.showNext(p,id);
            else open(p,id);
        });
        return true;
    }
    @Override public String nextResident(Player p) {
        if(!g.allowed(p) || g.db.failed() || !g.checked.contains(p.getUniqueId())) return null;
        var u=g.db.page(p.getUniqueId());
        var id=g.lanterns.target(u);
        return id==null?g.arcs.next(u):id;
    }
    @Override public void resume(Player p,String id) {
        if(g.allowed(p) && g.society.present(p,id)!=null) g.desk.action(p,()->{
            if(id.equals(g.lanterns.target(g.desk.data(p)))) g.lanterns.open(p);
            else g.arcs.showNext(p,id);
        });
    }
    @Override public List<String> newLetters(Player p) {
        if(!g.allowed(p) || g.db.failed() || !g.checked.contains(p.getUniqueId())) return List.of();
        var u=g.desk.data(p);
        var c=g.db.town();
        var theme=Council.current(c);
        var offers=new LinkedHashSet<String>();
        if(u.chapters==0) offers.add("alia");
        if(u.active.size()>=4) return List.of();
        if(!u.referral.isEmpty()) offers.add(u.referral);
        if(u.day==c.day) for(String id:u.slips.keySet())
            if(g.parcels.rules.pending(u,c,id)!=null) offers.add(id);
        var leads=new LinkedHashSet<String>();
        for(String k:c.dispatches) if(g.bulletin.rules.free(u,c,k)) leads.add(g.bulletin.rules.shop(k));
        offers.addAll(leads);
        offers.add(theme.lead()); offers.add(theme.second());
        if(!u.lastRoute.isEmpty()) offers.add(u.lastRoute);
        offers.addAll(g.market.spotlight);
        offers.removeIf(id->u.active.containsKey(id) ||
            !leads.contains(id) && g.arcs.later(u,id) && !id.equals(u.referral) && g.parcels.rules.pending(u,c,id)==null);
        return List.copyOf(offers);
    }
    @Override public String civicHint(String id) {
        if(!g.active || g.db.failed()) return "";
        var a=g.market.policy.crafts.get(id);
        if(a==null) return "";
        var c=g.db.town();
        return "。西街晨报："+Council.title(c.situation)+"。你手头的活是"+a.title()+"。有成交或委托进展须以公会回执为准。";
    }
    void guide(Player p,String id) {
        var r=g.market.residents.get(id);
        boolean same=id.equals(guides.get(p.getUniqueId()));
        if(same) { guides.remove(p.getUniqueId()); p.sendMessage("已收起路签。"); return; }
        if(r!=null && r.district().equals("浮空岛")) {
            guides.remove(p.getUniqueId());
            p.sendMessage(g.market.where(id)+"。先从手册前往浮空岛，在岛上选择任务指引。");
            if(p.getWorld()!=g.world) {
                String route=switch(id) {
                    case "linxi" -> "npc_linxi";
                    case "suli" -> "npc_suli";
                    case "barton" -> "npc_barton";
                    case "vera" -> "npc_vera";
                    case "allen" -> "npc_allen";
                    default -> "npc_mia";
                };
                p.performCommand("qidengcommons:menu journey "+route);
            }
            return;
        }
        guides.put(p.getUniqueId(),id);
        String place=id.equals("paper")?"西街报亭 · "+Guild.xyz(Lanterns.STAND):g.market.who(id)+" · "+g.market.where(id);
        p.sendMessage("路签 · "+place+"。再点一次收起。");
        if(g.playing(p) && g.runs.of(p)==null) signpost(p,id);
    }
    private static final Particle.DustOptions LIGHT=new Particle.DustOptions(Color.fromRGB(0x73E4D8),.98f);
    private static final Particle.DustOptions LAMP=new Particle.DustOptions(Color.fromRGB(0xFFD483),1.30f);
    private void signpost(Player p,String id) {
        Location here=p.getLocation();
        String name=id.equals("paper")?"西街报亭":g.market.who(id);
        var turn=g.atlas.eastReady?WestStreet.next(id,here.getX(),here.getY(),here.getZ()):null;
        if(turn==null) {
            g.bearing(p,name,id.equals("paper")?Lanterns.STAND:spot(id));
            return;
        }
        int[] at=turn.block();
        g.bearing(p,name+" · "+turn.name(),at);
        var v=g.location(at).subtract(here);
        double length=v.length();
        double lift=Math.abs(v.getY())>1?.85:.24;
        for(int i=1;i<=5 && i<=length;i++) {
            var pos=here.clone().add(v.clone().multiply(i/length)).add(0,lift,0);
            if(!pos.isChunkLoaded() || !pos.getBlock().isPassable()) break;
            p.spawnParticle(Particle.DUST,pos,1,0,0,0,0,i==5 || i+1>length?LAMP:LIGHT);
        }
    }
    private int[] spot(String id) {
        if(PLACES.containsKey(id)) return PLACES.get(id);
        if(id.matches("s[0-2][0-4]")) {
            int town=id.charAt(1)-48,index=id.charAt(2)-48;
            int x=town==1?-112:town==2?112:0;
            return new int[]{x+(index==3?0:index==0 || index==2?-16:16),town==0?71:town==1?85:78,index<2?18:46};
        }
        if(id.matches("r[0-9]{2}")) {
            int index=Integer.parseInt(id.substring(1))-1;
            return new int[]{(index<4?0:index<8?-112:112)+new int[]{4,-4,5,-5}[index%4],
                index<4?71:index<8?85:78,index%4<2?9:25};
        }
        return new int[]{38,72,18};
    }
    void leave(UUID id) { recent.remove(id); taps.remove(id); guides.remove(id); }
    void tick() {
        ++age;
        for(var entry:PLACES.entrySet()) {
            String id=entry.getKey();
            int[] pos=entry.getValue();
            var base=g.location(pos);
            var v=staff.get(id);
            var visitor=g.world.getPlayers().stream().filter(p->g.playing(p) && g.near(p,pos,44))
                .min(Comparator.comparingDouble(p->p.getLocation().distanceSquared(base))).orElse(null);
            if(visitor==null) {
                if(v!=null) { staff.remove(id); v.remove(); }
                continue;
            }
            if(v==null || !v.isValid() || v.isDead()) {
                if(!base.isChunkLoaded() || !g.safe(base,2)) continue;
                boolean desk=id.equals("alia");
                base.setYaw(desk?180:0);
                var newBody=g.world.spawn(base,Villager.class,false,m->{
                    m.setInvulnerable(true); m.setAI(false); m.setSilent(true); m.setCollidable(false);
                    m.setPersistent(false); m.setRemoveWhenFarAway(false);
                    m.setAdult(); m.setAgeLock(true); m.setCanPickupItems(false);
                    m.setProfession(desk?Villager.Profession.LIBRARIAN:Villager.Profession.ARMORER);
                    m.setRecipes(List.of());
                    m.customName(text(desk?"阿莉娅 · 公会文书":"祁岳 · 试炼管理员",GOLD));
                    m.setCustomNameVisible(true);
                    m.addScoreboardTag("qd_desk_"+id);
                    staff.put(id,m);
                    if(!g.society.registerClerk(m,id)) throw new IllegalStateException("clerk identity conflict");
                });
                if(!newBody.isValid()) staff.remove(id);
            } else {
                if(v.getWorld()!=g.world || v.getLocation().distanceSquared(base)>.25) v.teleport(base);
                if(g.near(visitor,pos,7) && visitor.hasLineOfSight(v)) {
                    var offset=visitor.getEyeLocation().subtract(v.getEyeLocation()).toVector();
                    if(offset.lengthSquared()>.09) {
                        var head=base.clone().setDirection(offset);
                        v.setRotation(head.getYaw(),head.getPitch());
                        v.setBodyYaw(head.getYaw());
                    }
                }
            }
        }
        for(var it=guides.entrySet().iterator();it.hasNext();) {
            var e=it.next();
            var p=Bukkit.getPlayer(e.getKey());
            String id=e.getValue();
            if(!g.playing(p)) { it.remove(); continue; }
            if(id.equals("paper")?g.near(p,Lanterns.STAND,3.6):g.society.present(p,id)!=null) {
                it.remove();
                continue;
            }
            if(g.runs.of(p)==null) signpost(p,id);
        }
    }
    @EventHandler(priority=EventPriority.HIGH,ignoreCancelled=true)
    public void visitAt(PlayerInteractAtEntityEvent e) { visit(e); }
    @EventHandler(priority=EventPriority.HIGH,ignoreCancelled=true)
    public void visit(PlayerInteractEntityEvent e) {
        if(!(e.getRightClicked() instanceof Villager v)) return;
        for(var pair:staff.entrySet()) if(v==pair.getValue()) {
            e.setCancelled(true);
            var p=e.getPlayer();
            String id=pair.getKey();
            if(e.getHand()!=EquipmentSlot.HAND || !g.playing(p) || p.getLocation().distanceSquared(v.getLocation())>16) return;
            var proof=g.society.present(p,id);
            if(proof==null || !proof.body().equals(v.getUniqueId())) return;
            int tick=Bukkit.getCurrentTick();
            var last=taps.get(p.getUniqueId());
            if(last!=null && tick-last<12) return;
            taps.put(p.getUniqueId(),tick);
            if(p.isSneaking()) { open(p,id); return; }
            boolean desk=id.equals("alia");
            String hello=desk?"窗边的椅子还空着。坐一会儿吧，今天过得怎么样？":"从台阶一路上来，累了吧？先在这儿歇口气。";
            var link=text(desk?"  〔公会柜台〕":"  〔试炼集合〕",AQUA)
                .clickEvent(ClickEvent.runCommand(desk?"/qidengguild:qdguild":"/qidengguild:qdguild trial"));
            g.society.guildGreeting(p,id,hello,link);
            return;
        }
    }
    void stop() {
        for(var v:staff.values()) v.remove();
        staff.clear();
        g.society.clerkDirectory(false);
        Bukkit.getServicesManager().unregisterAll(g);
    }

    @EventHandler public void chunk(ChunkLoadEvent e) {
        if(e.getWorld()!=g.world) return;
        int x=e.getChunk().getX(),z=e.getChunk().getZ();
        if(!g.atlas.signs(x,z).isEmpty()) Bukkit.getScheduler().runTask(g,()->label(x,z));
    }
    private void label(int x,int z) {
        if(!g.world.isChunkLoaded(x,z)) return;
        for(var p:g.atlas.signs(x,z)) {
            if(!(g.world.getBlockAt(p.x(),p.y(),p.z()).getState() instanceof Sign sign) || sign.isWaxed()) continue;
            String[] body=words(p);
            if(body==null) continue;
            for(var side:Side.values()) {
                var face=sign.getSide(side);
                face.setGlowingText(true);
                face.setColor(DyeColor.WHITE);
                for(int i=0;i<4;i++) face.line(i,text(body[i],i==0?GOLD:i==3?AQUA:WHITE));
            }
            sign.setWaxed(true);
            sign.update(false,false);
        }
    }
    private String[] words(Atlas.Plaque p) {
        if(p.id().equals("guild")) return switch(p.x()) {
            case -36 -> new String[]{"委托公示","收购 · 售卖","当面成交","点此看单"};
            case -41 -> new String[]{"会籍柜台","阿莉娅","个人箱 · 履历","点此办理"};
            case -37 -> new String[]{"西街路标","西侧循灯上塔","东侧物资廊","向南回城"};
            default -> new String[]{"千灯纪","冒险者公会","西街总会","请进"};
        };
        var s=g.routes.find(p.id());
        if(s==null) return null;
        if(s.tower() && p.y()>=90) {
            int d=p.z()+70;
            if(p.x()==-49 && d>=0 && d<=6 && d%3==0) return new String[]{"试炼塔",Runs.MODES[d/3]+"难度",
                new String[]{"初次登塔","精英增援","高难协作"}[d/3],"按下方按钮"};
            return p.x()==-35 || p.x()==-43?new String[]{"补给处","战利品入账","仅本人领取","点个人箱"}:
                new String[]{"千灯试炼","十五层 · 三档","驿站在七层","找祁岳集合"};
        }
        if(!s.tower() && Math.abs(p.x()-s.gate()[0])<=4 && Math.abs(p.y()-s.gate()[1])<=4 && Math.abs(p.z()-s.gate()[2])<=4)
            return new String[]{s.shortName(),"首捷秘宝",s.relic(),"点灯旁按钮"};
        for(int i=0;i<s.rooms().size();i++) {
            var r=s.rooms().get(i);
            if(r.near(g.location(new int[]{p.x(),p.y(),p.z()}),1)) return new String[]{s.shortName(),
                "第 "+(i+1)+(s.tower()?" 层":" 室"),r.name(),s.tower() && i==6?"点此整备":"手册看进度"};
        }
        return null;
    }
}
