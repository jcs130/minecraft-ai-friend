package city.qideng.guild;

import java.util.*;
import java.nio.file.*;
import java.nio.charset.StandardCharsets;
import static city.qideng.guild.Ledger.*;
import static city.qideng.guild.Council.*;
import static city.qideng.guild.TrialRewardPolicy.*;

/** Test both sides of the player-save boundary with three distinct SQLite opens. */
public final class PolicyCheck {
    public static void main(String[] args) throws Exception {
        westStreet();
        var year=new StringBuilder("# calendar|day|wet|season|issue|progress|goal|finished|pressure|first|second\n");
        council(year);
        if(args.length>2 && !args[2].equals("-")) Files.writeString(Path.of(args[2]),year,StandardCharsets.UTF_8);
        assert outcomes.size()==168;
        if(args.length>3) {
            var rows=new StringBuilder("# project|author or *|last choice|state|near|material|speech|far|speech\n");
            outcomes.forEach((k,v)->rows.append(k).append('|').append(v).append('\n'));
            Files.writeString(Path.of(args[3]),rows,StandardCharsets.UTF_8);
            System.out.println("PASS 168 distinct role, vote and project cases for 2240 letter situations");
        }
        witnesses();
        if(args.length>=2 && !args[1].equals("-")) samples(Path.of(args[1]));
        var coverage=new SurveyMovement();
        assert coverage.sample("A",true,1.25,1200).distance()==1.25;
        assert coverage.sample("A",false,1.25,1200).distance()==.75;
        assert coverage.sample("A",false,2,3000).milliseconds()==0;
        coverage.sample("B",true,1,500);
        assert coverage.sample("A",false,1,900).distance()==0;
        assert new SurveyMovement().sample("B",false,1,700).distance()==0;
        System.out.println("PASS fresh coverage, per-block time and distance caps, no renewed credit on revisit or restart");
        Path file=Path.of(args[0]).resolve("test.sqlite");
        UUID first=UUID.randomUUID(),second=UUID.randomUUID();
        String stamp;
        try(var db=new Ledger(file)) {
            assert db.apply(first,"event-1","test",(p,c)->{p.give("BREAD",6);c.put("TORCH",4);});
            assert !db.apply(first,"event-1","test",(p,c)->{throw new AssertionError();});
            try {
                db.update(first,"overdraw",(p,c)->{c.put("TORCH",6);p.take("BREAD",7);});
                throw new AssertionError();
            } catch(Ledger.Refused expected) {}
            assert db.town().stock("TORCH")==4 && db.page(first).count("BREAD")==6;
            stamp=db.prepare(first,"BREAD",-3).stamp();
            db.prepare(second,"BREAD",5);
        }
        try(var db=new Ledger(file)) {
            db.reconcile(first,stamp);
            db.reconcile(first,stamp);
            assert db.page(first).count("BREAD")==3;
            db.reconcile(second,null);
            assert db.page(second).count("BREAD")==0;
            stamp=db.prepare(second,"TORCH",4).stamp();
        }
        try(var db=new Ledger(file)) {
            db.reconcile(second,stamp);
            assert db.page(second).count("TORCH")==4;
            assert db.pending(first)==null && db.pending(second)==null;
            assert db.page(first).count("BREAD")==3;
            db.update(first,"cooperation",(p,c)->{
                p.field=new Field(); p.field.job="companion_trial"; p.field.ticket="test1"; p.field.stage=1;
                p.give("COPPER_INGOT",4); p.towerSupplies.put("COPPER_INGOT",4);
            });
            Field stale=db.page(first).field.copy();
            Field changed=stale.copy(); changed.placed.put("0,80,0","TORCH"); db.checkpoint(first,changed);
            assert db.page(first).field.placed.size()==1;
            db.reconcile(first,db.prepare(first,"BREAD",-1).stamp());
            assert db.page(first).field.stage==1;
            db.prepare(first,"COPPER_INGOT",-2);
            db.reconcile(first,"unsaved");
            assert db.page(first).field.stage==1 && db.page(first).towerSupplies.get("COPPER_INGOT")==4;
            String done=db.prepare(first,"COPPER_INGOT",-2).stamp();
            db.reconcile(first,done); db.reconcile(first,done);
            db.checkpoint(first,stale);
            assert db.page(first).field.stage==2 && db.page(first).towerSupplies.get("COPPER_INGOT")==2;
            assert db.page(first).count("COPPER_INGOT")==2;
        }
        var one=payout(Daily.EMPTY,true,0,2);
        assert one.items() && one.coins()==2;
        var two=payout(one.next(),false,0,2);
        assert !two.items() && two.coins()==1;
        assert payout(two.next(),false,0,2).coins()==0;
        assert payout(two.next(),false,0,5).coins()==3;
        assert payout(Daily.EMPTY,false,2,5).coins()==0;
        for(int d=0;d<3;d++) for(int i=1;i<=15;i++) {
            var r=rates(i,d);
            assert r.gear()+r.common()<=100;
            assert (i==7)==(r.gear()+r.common()==0);
        }
        assert TrialChallenge.recommended(4,1)==2 && TrialChallenge.recommended(1,6)==1;
        assert TrialChallenge.tier(2,9)==0 && TrialChallenge.tier(2,15)==2;
        var groups=List.of(List.of("a","b"),List.of("a"));
        assert !Charter.qualifies(groups,0,Set.of("a"),new HashSet<>());
        assert Charter.qualifies(groups,0,Set.of("b","a"),new HashSet<>());
        System.out.println("PASS atomic stock and pocket, duplicate receipt, interrupted transfer with/without stamp, daily caps, rank evidence");
    }

    static String read(String file) throws Exception {
        try(var input=PolicyCheck.class.getResourceAsStream("/"+file)) {
            return new String(Objects.requireNonNull(input).readAllBytes(),StandardCharsets.UTF_8);
        }
    }
    static void westStreet() {
        int[][] turns={{-40,75,-7},{-28,75,-7},{-23,71,-7},{-20,71,-7},{-20,71,0},{0,71,0},
                {-40,75,-15},{-44,75,-15},{-52,75,-7},{-52,75,-12},{-52,75,-26},{-49,75,-26},
                {-49,82,-35},{-49,91,-45},{-49,91,-60},{-42,91,-60},{-42,91,-66}};
        for(var destination:Map.of("alia",7,"paper",9,"qiyue",16).entrySet()) {
            for(var start:turns) {
                var seen=new HashSet<WestStreet.Stop>();
                int[] p=start;
                while(!Arrays.equals(p,turns[destination.getValue()])) {
                    var n=WestStreet.next(destination.getKey(),p[0]+.5,p[1],p[2]+.5);
                    assert n!=null && seen.add(n) && seen.size()<turns.length : Arrays.toString(start);
                    assert n.x()==p[0] || n.z()==p[2] : "diagonal";
                    p=n.block();
                }
            }
        }
        assert WestStreet.next("alia",5,95,5)==null;
        assert WestStreet.next("r01",.5,71,.5)==null;
        assert WestStreet.next("alia",-12.5,71,-3.5).name().equals("回到街沿");
        System.out.println("PASS 51 signpost paths, no diagonal detours, no circuit and no distant overlays");
    }

    static void refused(Runnable r) {
        try { r.run(); throw new AssertionError("invalid handover accepted"); }
        catch(Refused expected) { /* personal or global limit */ }
    }
    static List<Serial.Echo> locations() throws Exception {
        var locations=new ArrayList<Serial.Echo>();
        for(String line:read("echoes.tsv").split("\\R")) if(!line.startsWith("#") && !line.isBlank()) {
            var f=line.split("\\|");
            locations.add(new Serial.Echo(f[0],f[1],f[2],f[3],f[4],f[5]));
        }
        // The order of sites is used to break pressure ties in the live market.
        var raw=com.google.gson.JsonParser.parseString(read("expeditions.json")).getAsJsonObject();
        var sites=raw.getAsJsonArray("sites");
        assert sites.size()==locations.size()+1;
        for(int i=0;i<locations.size();i++)
            assert sites.get(i+1).getAsJsonObject().get("id").getAsString().equals(locations.get(i).id());
        return locations;
    }
    /** Offline guide. No player rows are read, and route choices come directly from the server policy. */
    static void samples(Path path) throws Exception {
        var locations=locations();
        var craft=new ArrayList<String>();
        for(String line:read("trades.tsv").split("\\R")) if(!line.startsWith("#") && !line.isBlank())
            craft.add(line.split("\\|")[0]);
        var out=new StringBuilder("# civic|weather|first|cup|busy|shop|gate1|gate2|cause1|cause2\n");
        var reasons=new LinkedHashMap<String,Integer>();
        int size=0;
        for(String project:PATH) for(int wet=0;wet<=1;wet++) for(int first=1;first<=2;first++)
            for(int cup=1;cup<=2;cup++) for(String shop:craft) for(int busy=0;busy<=1;busy++) {
                Page u=new Page(); Town c=new Town();
                c.situation=project; c.season=11; c.wet=wet==1; c.pressure="void_citadel";
                u.serialStory.first=first; u.serialStory.merchant=shop; u.lastTrade=shop;
                if(busy==1) {
                    var baseline=Serial.assign(u,c,locations);
                    c.incidents.put(baseline.site(),7);
                    u.activity.put(baseline.site(),2);
                }
                var a=Serial.assign(u,c,locations);
                u.serialStory.visits.add(a);
                u.serialStory.cup=cup;
                var b=Serial.assign(u,c,locations);
                assert !a.site().equals(b.site());
                int x=reasons.computeIfAbsent(a.reason(),k->reasons.size());
                int y=reasons.computeIfAbsent(b.reason(),k->reasons.size());
                out.append(project+"|"+wet+"|"+first+"|"+cup+"|"+busy+"|"+shop+"|"+a.site()+"|"+b.site()+"|"+x+"|"+y+"\n");
                size++;
            }
        for(var entry:reasons.entrySet()) out.append("@"+entry.getValue()+"|"+entry.getKey()+"\n");
        assert size==4480;
        Files.writeString(path,out,StandardCharsets.UTF_8);
        System.out.println("PASS "+size+" pairs from Serial.assign, on a synthetic city ledger");
    }
    /** Hold the calendar, seed and visitors' story choices fixed. Only civic activity differs. */
    // All forty authors are checked. Share identical samples only after comparing both signed paths.
    static final Map<String,String> outcomes=new TreeMap<>();
    static void sample(Project project,String who,int previous,Replies.Footnote note) {
        String role=who.equals(project.lead()) || who.equals(project.second())?who:"*";
        String key=String.join("|",project.id(),role,""+previous,note.state().name());
        var a=note.near();
        var b=note.far();
        assert (a.type().equals("talk") || a.type().equals("give") && a.amount()==1) && b.type().equals("talk");
        String value=String.join("|",a.target(),a.name(),a.line(),b.target(),b.line());
        String known=outcomes.putIfAbsent(key,value);
        assert known==null || value.equals(known);
    }
    static void replies(Council policy) throws Exception {
        var replies=new Replies(PolicyCheck.class.getResourceAsStream("/replies.tsv"),policy.crafts.keySet());
        assert replies.stories.size()==40;
        // Tiny ledgers in the old wire shape stay readable without manufactured signatures.
        Page untouched=JSON.fromJson("{\"chaptersRead\":{\"r03\":3}}",Page.class);
        Town old=JSON.fromJson("{\"season\":11}",Town.class);
        assert untouched.letters.isEmpty() && old.issues.isEmpty();
        assert Replies.revisit(old,null,"r03","s01").state()==Replies.State.UNKNOWN;
        var charged=new HashSet<String>();
        int branches=0;
        for(var shop:policy.crafts.values()) for(int seed:new int[]{1,2}) {
            var script=replies.thread(shop.id(),seed);
            var album=new Page();
            for(int chapter=1;chapter<=12;chapter++) {
                var a=new Arc();
                a.origin=shop.id();a.title=shop.title();a.branch=chapter%2+1;a.situation="watch";
                a.season=chapter;a.thread=chapter==1?"":script.title();
                a.steps.add(Replies.talk(shop.id(),chapter%2==1?script.nearEnding():script.farEnding()));
                a.position=1;
                album.chaptersRead.put(shop.id(),chapter);
                Replies.file(album,a);
                assert Replies.latest(album,shop.id()).number()==chapter;
                try { Replies.file(album,a);throw new AssertionError("duplicate leaf"); }
                catch(IllegalStateException expected) { }
            }
            album.originChoices.put(shop.id(),seed);
            assert replies.mentions(album,shop.id(),"「"+script.title()+"」后来呢？");
            assert !replies.mentions(album,shop.id(),replies.thread(shop.id(),3-seed).title());
            assert !replies.mentions(untouched,shop.id(),script.title());
            var pages=JSON.fromJson(JSON.toJson(album),Page.class).letters.get(shop.id());
            assert pages.stream().map(Replies.Leaf::number).toList().equals(List.of(12,11,10,3,2,1));
            assert pages.get(3).closing().equals(script.nearEnding()) && pages.get(5).thread().isEmpty();
            for(int previous:new int[]{1,2}) for(var proj:PROJECTS.values()) {
                var c=new Town();
                c.day=c.opening=20;c.season=1;c.situation=proj.id();c.need=12;
                var leaf=new Replies.Leaf(2,shop.title(),script.title(),previous,"choice","ending",1,proj.id());
                var open=Replies.revisit(c,leaf,shop.id(),shop.friend());
                assert open.state()==Replies.State.OPEN && open.near().type().equals("talk");
                var late=JSON.fromJson(JSON.toJson(c),Town.class);
                policy.dawn(late,24,false,Map.of());
                var follow=Replies.revisit(late,leaf,shop.id(),shop.friend());
                assert follow.state()==Replies.State.DEFERRED && follow.near().type().equals("give");
                assert follow.near().amount()==1 && follow.near().name().equals(proj.need()) && follow.far().type().equals("talk");
                assert !follow.near().target().equals(shop.id()) && !follow.far().target().equals(shop.id());
                assert !follow.near().target().equals(follow.far().target());
                charged.add(follow.near().name());
                c.progress=c.need;
                var ready=Replies.revisit(c,leaf,shop.id(),shop.friend());
                assert ready.state()==Replies.State.ENOUGH && ready.near().target().equals("alia");
                policy.dawn(c,21,false,Map.of());
                var finished=Replies.revisit(c,leaf,shop.id(),shop.friend());
                assert finished.state()==Replies.State.FINISHED && finished.far().line().equals(proj.payoff());
                assert !finished.near().target().equals(shop.id());
                for(var note:List.of(open,ready,finished,follow)) sample(proj,shop.id(),previous,note);
                assert !open.equals(ready) && !finished.equals(follow) && c.issues.size()==1;
                assert c.issues.getFirst().done() && !late.issues.getFirst().done();
                policy.dawn(c,21,true,Map.of());
                assert c.issues.size()==1;
                var missing=new Replies.Leaf(2,shop.title(),script.title(),previous,"choice","ending",1,c.situation);
                assert Replies.outcome(c,missing)==Replies.State.UNKNOWN;
                branches++;
            }
        }
        var town=new Town();
        policy.dawn(town,1,true,Map.of());
        var early=new Replies.Leaf(3,"","",1,"","",1,town.situation);
        for(int day=2;day<=40;day++) { town.progress=town.need; policy.dawn(town,day,false,Map.of()); }
        assert town.issues.size()==24 && town.issues.getFirst().number()==39;
        assert Replies.outcome(town,early)==Replies.State.UNKNOWN;
        assert charged.size()==7 && branches==1120;
        System.out.println("PASS 80 personal follow-ups, "+branches+" project and branch combinations, stale, duplicate and bounded notebooks");
    }
    static void calendars(List<Craft> stores,List<Council.Short> board,StringBuilder year) throws Exception {
        var echoes=locations();
        var council=new Council(stores,board,echoes.stream().map(Serial.Echo::id).toList());
        var tapes=new HashSet<List<String>>();
        var journeys=new LinkedHashMap<String,List<String>>();
        for(String mode:List.of("quiet","market","expeditions","mixed")) {
            var c=new Town();
            var people=List.of(new Page(),new Page(),new Page(),new Page());
            var ledger=new TreeMap<String,Integer>();
            var shelf=new TreeMap<String,Integer>();
            for(var shop:stores) shelf.put(shop.id(),shop.out());
            var calendar=new ArrayList<String>();
            var route=new ArrayList<String>();
            journeys.put(mode,route);
            var pairs=new TreeSet<String>();
            var works=new TreeSet<String>();
            int bought=0,delivered=0;
            for(int i=0;i<365;i++) {
                long day=22000L+i;
                boolean wet=i%17<5;
                int season=c.season;
                String last=c.situation;
                boolean complete=i>0 && c.progress>=c.need;
                boolean turn=complete || i>0 && day-c.opening>=4;
                if(complete) {
                    String material=current(c).need();
                    int used=Math.min(8,ledger.getOrDefault(material,0));
                    if(used>0) change(ledger,material,-used);
                }
                council.dawn(c,day,wet,Map.of());
                assert c.season==season+(turn?1:0) && (!turn || !c.situation.equals(last));
                assert c.day==day && c.wet==wet && c.offers.size()>=48 && c.offers.size()<=88;
                assert c.history.size()<=8 && c.news.size()<=10 && c.exchanged.isEmpty();
                if(turn) assert c.legacy.equals(last) && c.benefit.equals(complete?last:"");
                calendar.add(c.situation);
                works.add(c.situation);
                // A fresh, read-only query, always with identical decisions. Do not book actual clears here.
                var visitor=new Page();
                var story=visitor.serialStory;
                visitor.lastTrade=story.merchant="r10";
                story.first=1;
                var a=Serial.assign(visitor,c,echoes);
                story.visits.add(a);
                story.cup=1;
                var b=Serial.assign(visitor,c,echoes);
                assert !a.site().equals(b.site());
                pairs.add(a.site()+" + "+b.site());
                route.add(c.situation+" "+a.site()+"/"+b.site());
                year.append(mode+"|"+(i+1)+"|"+(wet?1:0)+"|"+c.season+"|"+c.situation+"|"+c.progress+"|"+
                    c.need+"|"+c.contracts+"|"+c.pressure+"|"+a.site()+"|"+b.site()+"\n");
                if(mode.equals("market") || mode.equals("mixed") && i%7<5) {
                    for(int j=0;j<people.size();j++) {
                        var p=people.get(j);
                        var shop=stores.get((3*i+j*9)%stores.size());
                        var give=c.offers.get("take:"+shop.id());
                        if(give!=null && room(c,p,give)>0) {
                            p.give(give.kind(),give.count());
                            council.exchange(p,c,give,day);
                            change(ledger,give.kind(),give.count());
                            delivered++;
                        }
                        var get=c.offers.get("sale:"+shop.id());
                        if(room(c,p,get)>0) {
                            p.give("EMERALD",get.coins());
                            council.exchange(p,c,get,day);
                            bought++;
                        }
                    }
                }
                if(mode.equals("expeditions") || mode.equals("mixed") && i%7>=3) {
                    for(int j=0;j<people.size();j++) {
                        // Synthetic site-clear facts. No Paper combat or completion rewards are simulated here.
                        String site=council.sites.get((i+3*j)%council.sites.size());
                        c.incidents.merge(site,1,Integer::sum);
                        c.cleared++;
                        contribute(people.get(j),c,"ruin",2,site.equals(c.pressure)?"watch":"survey");
                    }
                }
                for(var item:c.made.entrySet()) {
                    var shop=council.crafts.get(item.getKey());
                    assert item.getValue()<=6;
                    change(ledger,shop.raw(),-item.getValue()*shop.in());
                    change(shelf,shop.id(),item.getValue()*shop.out());
                }
                for(var shop:stores) {
                    int sold=c.exchanged.getOrDefault("sale:"+shop.id(),0);
                    if(sold>0) change(shelf,shop.id(),-sold*shop.out());
                }
                var offers=Map.copyOf(c.offers);
                var sales=Map.copyOf(c.exchanged);
                council.dawn(c,day,!wet,Map.of()); // duplicate scheduler call
                assert c.wet==wet && c.offers.equals(offers) && c.exchanged.equals(sales);
                assert c.stocks.equals(ledger) && c.reserves.equals(shelf):mode+" day "+i;
                for(var shop:stores) {
                    int remaining=c.reserves.getOrDefault(shop.id(),0);
                    assert remaining>=0 && remaining<=4*shop.out() && remaining%shop.out()==0;
                }
            }
            assert tapes.add(calendar) && pairs.size()>1;
            assert mode.equals("quiet") ? c.contracts==0 && c.season==92 : c.contracts>0;
            System.out.printf("PASS year %s seasons=%d completed=%d deliveries=%d sales=%d pairs=%d themes=%s%n",
                mode,c.season,c.contracts,delivered,bought,pairs.size(),works);
        }
        // Report an actual counterexample with identical choices and weather, on the same morning.
        for(int index=0;index<365;index++) {
            var snapshot=new LinkedHashMap<String,String>();
            for(var entry:journeys.entrySet()) snapshot.put(entry.getKey(),entry.getValue().get(index));
            long different=snapshot.values().stream().map(v->v.substring(v.indexOf(' ')+1)).distinct().count();
            if(index==0) assert different==1;
            if(different==journeys.size()) {
                System.out.println("PASS matching weather and visitor, day "+(index+1)+" "+snapshot);
                return;
            }
        }
        throw new AssertionError("all four activity patterns never yielded distinct itineraries");
    }
    static void witnesses() throws Exception {
        var locations=locations();
        assert locations.size()==15 && Arrays.stream(Serial.LENGTH).sum()==35;
        Set<String> sites=new HashSet<>(),dry=new HashSet<>(),rain=new HashSet<>();
        for(var project:PATH) for(int first:new int[]{1,2}) for(int cup:new int[]{1,2}) for(boolean wet:new boolean[]{false,true}) {
            var u=new Page(); var c=new Town();
            c.situation=project; c.wet=wet; c.season=11; c.pressure="void_citadel";
            u.serialStory.first=first;
            var a=Serial.assign(u,c,locations);
            assert Serial.assign(u,c,locations).equals(a);
            (wet?rain:dry).add(a.site());
            u.serialStory.visits.add(a);
            u.serialStory.cup=cup;
            var b=Serial.assign(u,c,locations);
            assert !a.site().equals(b.site()) && b.issue()==11 && b.cause().equals(project);
            c.season++; c.situation="lantern"; c.incidents.put(a.site(),400);
            assert u.serialStory.visit().equals(a);
        }
        assert dry.size()>=5 && !dry.equals(rain):"dry="+dry+" rainy="+rain;
        for(var target:locations) {
            var c=new Town();
            var u=new Page(); c.situation="lantern"; u.serialStory.first=1;
            for(var item:locations) if(!item.id().equals(target.id())) c.incidents.put(item.id(),20);
            sites.add(Serial.assign(u,c,locations).site());
        }
        assert sites.size()==15;
        System.out.println("PASS 56 civic/weather/fork pairs, distinct destinations, stable pinned map, 15 reachable witnesses, 35 beats. Dry="+dry.size()+" wet="+rain.size());
    }
    static void relays(Council policy) throws Exception {
        var routes=new Relay(policy,PolicyCheck.class.getResourceAsStream("/relays.tsv"));
        int count=0;
        for(var craft:policy.crafts.values()) for(boolean buy:new boolean[]{false,true}) for(int path:new int[]{1,2}) {
            var c=new Town(); var u=new Page();
            policy.dawn(c,300,false,Map.of());
            var o=c.offers.get((buy?"sale:":"take:")+craft.id());
            int countBefore=c.reserves.get(craft.id());
            u.give(buy?"EMERALD":o.kind(),buy?o.coins():o.count());
            ++u.serial;
            policy.exchange(u,c,o,300);
            routes.offered(u,c,o);
            var stub=routes.pending(u,c,craft.id());
            assert stub.number()==1 && buy==stub.bought() && u.active.isEmpty();
            if(buy) assert u.count(o.kind())==o.count();
            else assert u.count(o.kind())==0 && c.reserves.get(craft.id())==countBefore+craft.out();
            var old=routes.terms(u,c,stub,path);
            u.referral=craft.id();
            refused(()->routes.sign(u,c,old,"orig","","","","x"));
            var terms=routes.terms(u,c,stub,path);
            assert terms.referred() && terms.fame()==old.fame()+2;
            var arc=routes.sign(u,c,terms,"orig","got","sign","home","test");
            assert arc.steps.size()==4 && arc.target().target().equals(craft.friend());
            assert !u.slips.containsKey(craft.id()) && u.referral.isEmpty();
            refused(()->routes.sign(u,c,terms,"bad","","","",""));
            refused(()->routes.close(u,c,arc,"from","to"));
            if(buy) {
                assert arc.target().type().equals("give") && arc.target().amount()==o.count();
                u.take(o.kind(),o.count());
            } else assert arc.target().type().equals("talk");
            // Simulate an overnight break after pickup. Event identity, counts and final payment
            // are exercised separately on the Paper server by parcels.py.
            u.date(301);
            policy.dawn(c,301,false,Map.of());
            assert u.active.get(craft.id()).relay.equals(terms);
            assert routes.pending(u,c,craft.id())==null;
            arc.position=4;
            int fame=u.fame, coins=u.count("EMERALD");
            routes.close(u,c,arc,"from","to");
            assert u.fame-fame==terms.fame() && u.count("EMERALD")-coins==(buy?o.coins()+1:2);
            assert u.referral.equals(craft.friend()) && u.relays==1 && u.chaptersRead.isEmpty();
            assert u.active.isEmpty() && c.handoffs.equals(Set.of(craft.friend()));
            var next=policy.crafts.get(craft.friend());
            c.reserves.remove(next.id()); c.put(next.raw(),next.in()*2+8);
            policy.dawn(c,302,false,Map.of());
            assert c.newLeads.isEmpty() && c.dispatches.equals(Set.of(craft.id()));
            assert c.handoffs.isEmpty() && c.routes.equals(Set.of(next.id())) && c.made.get(next.id())==2;
            assert c.offers.get("sale:"+next.id()).coins()==next.cost()-1;
            policy.dawn(c,303,false,Map.of());
            assert c.routes.isEmpty() && c.dispatches.isEmpty();
            ++count;
        }
        var u=new Page(); var c=new Town();
        policy.dawn(c,260,false,Map.of()); u.date(c.day);
        var order=c.offers.get("sale:r10");
        routes.offered(u,c,order);
        var stub=routes.pending(u,c,"r10");
        ++u.serial;
        routes.offered(u,c,order);
        refused(()->routes.terms(u,c,stub,1));
        u.date(261);
        assert u.slips.isEmpty();
        System.out.println("PASS "+count+" professional return plans, two receipt types, handoff, overnight, replays, one-issue discounts");
    }
    static void news(Council policy) throws Exception {
        var r=new Ripples(policy,PolicyCheck.class.getResourceAsStream("/ripples.tsv"));
        int count=0;
        for(String k:r.columns.keySet()) for(int n:new int[]{1,2}) for(boolean wet:new boolean[]{false,true}) {
            var c=new Town(); var a=new Page(); var b=new Page(); var late=new Page();
            a.date(401); b.date(401); late.date(401);
            policy.dawn(c,400,false,Map.of());
            assert !r.free(a,c,k);
            c.newLeads.add(k);
            policy.dawn(c,401,wet,Map.of());
            String shop=r.shop(k);
            var craft=policy.crafts.get(shop);
            var original=r.terms(c,k,n);
            assert original.scarce();
            var steps=Collections.nCopies(5,new Step("talk",shop,1,"","test"));
            c.put(craft.raw(),craft.in());
            refused(()->r.sign(a,c,original,"","","",steps));
            var x=r.terms(c,k,n); var y=r.terms(c,k,3-n);
            assert !x.scarce() && x.site().equals(c.pressure);
            assert x.vote().equals(n==1?c.situation:wet?"bridge":"survey");
            var aa=r.sign(a,c,x,"","","",steps);
            var bb=r.sign(b,c,y,"","","",steps);
            var cc=r.sign(late,c,y,"","","",steps);
            assert !r.free(a,c,k);
            refused(()->r.sign(a,c,y,"","","",steps));
            refused(()->r.close(a,c,aa,"name"));
            aa.position=bb.position=cc.position=5;
            r.close(a,c,aa,"name");
            int progress=c.progress;
            assert progress==2 && c.filed.equals(Set.of(k)) && c.newLeads.isEmpty();
            assert c.handoffs.equals(Set.of(x.tomorrow()));
            refused(()->r.close(a,c,aa,"name"));
            r.close(b,c,bb,"name");
            assert c.progress==progress && c.handoffs.equals(Set.of(x.tomorrow()));
            assert b.fame==y.fame() && b.count("EMERALD")==y.coins() && b.dispatchCount==1;
            assert a.fame==x.fame() && a.count("EMERALD")==x.coins() && a.dispatchCount==1;
            assert b.chaptersRead.isEmpty() && a.chaptersRead.isEmpty() && !r.free(a,c,k);
            policy.dawn(c,402,false,Map.of());
            assert c.routes.equals(Set.of(x.tomorrow())) && c.dispatches.isEmpty() && c.filed.isEmpty();
            late.date(402);
            r.close(late,c,cc,"name");
            assert late.fame==y.fame() && c.filed.isEmpty() && c.handoffs.isEmpty();
            policy.dawn(c,403,false,Map.of());
            assert c.routes.isEmpty() && c.dispatches.isEmpty();
            ++count;
        }
        System.out.println("PASS "+count+" public continuations, stock-stale, simultaneous stories, first reply, late answer, no self renewal");
    }
    static void school(Council policy) throws Exception {
        var school=new Apprentices(policy,PolicyCheck.class.getResourceAsStream("/practices.tsv"));
        int count=0;
        for(var work:policy.crafts.values()) for(boolean rain:new boolean[]{false,true}) {
            var u=new Page(); var t=new Town(); policy.dawn(t,330,rain,Map.of());
            String id=work.id();
            var a=new Arc(); a.origin=id;
            int first=school.next(u,t,id);
            a.practice=first;
            Apprentices.finish(u,a);
            Apprentices.finish(u,a);
            t.wet=!t.wet;
            assert school.next(u,t,id)==3-first;
            assert Apprentices.marks(u,id)==first;
            a.practice=Apprentices.ROAD;
            a.steps.add(new Step("gate",t.pressure,1,"","gate"));
            Apprentices.finish(u,a);
            assert u.recentSites.get(id).equals(t.pressure) && school.next(u,t,id)==3-first;
            Order buy=t.offers.get("sale:"+id), delivery=t.offers.get("take:"+id);
            t.reserves.put(id,4*work.out());
            assert room(t,u,buy)==3 && room(t,u,delivery)==1;
            a.practice=school.next(u,t,id); Apprentices.finish(u,a);
            assert Apprentices.master(u,id) && school.next(u,t,id)==first;
            assert !Apprentices.master(u,work.friend()) && room(t,u,buy)==4 && room(t,u,delivery)==2;
            // The membership does not replenish a sold-out store or exempt somebody from the daily cap.
            u.give("EMERALD",100);
            for(int i=0;i<4;i++) policy.exchange(u,t,buy,330);
            assert room(t,u,buy)==0 && room(t,new Page(),buy)==0;
            u.give(work.raw(),3*work.in());
            policy.exchange(u,t,delivery,330);
            policy.exchange(u,t,delivery,330);
            refused(()->policy.exchange(u,t,delivery,330));
            refused(()->policy.exchange(u,t,buy,330));
            assert room(t,new Page(),buy)==2 && u.count(work.raw())==work.in();
            ++count;
        }
        System.out.println("PASS "+count+" profession tracks, unique marks, last gate, per-store privileges and global shortages");
    }
    static void colleagues(Council policy) throws Exception {
        var pairs=new Cooperation(policy,PolicyCheck.class.getResourceAsStream("/cooperation.tsv"));
        assert pairs.size()==39 && pairs.stories.size()==40;
        var city=new Town();
        policy.dawn(city,100,false,Map.of());
        int count=0;
        for(String origin:policy.crafts.keySet()) {
            Page reader=JSON.fromJson("{\"chaptersRead\":{}}",Page.class);
            for(int i=0;i<7;i++) {
                reader.apprentice.put(origin,i);
                assert pairs.invite(reader,city,origin)==null;
            }
            reader.apprentice.put(origin,7);
            String previous="";
            for(int turn=1;turn<=2;turn++) {
                Set<String> visited=new HashSet<>();
                for(int n=1;n<=39;n++) {
                    var plan=pairs.invite(reader,city,origin);
                    assert plan.equals(pairs.invite(reader,city,origin));
                    String other=plan.guest();
                    assert !origin.equals(other) && !other.equals(previous) && visited.add(other);
                    assert plan.lesson()==turn && plan.ordinal()==n && plan.round()==turn;
                    Arc job=new Arc();
                    job.origin=origin;job.branch=1+n%2;job.joint=plan;
                    job.steps.add(Replies.talk(origin,"done"));
                    try { pairs.finish(reader,city,job);throw new AssertionError("unfinished joint"); }
                    catch(Refused expected) { }
                    assert city.pendingPartners.isEmpty();
                    job.position=1;
                    job=JSON.fromJson(JSON.toJson(job),Arc.class);
                    pairs.finish(reader,city,job);
                    assert reader.circuits.get(origin).stamps.size()==n && reader.circuits.get(origin).round==turn;
                    assert city.pendingPartners.equals(Set.of(other));
                    assert reader.apprentice.size()==1;
                    city.pendingPartners.clear();
                    try { pairs.finish(reader,city,job);throw new AssertionError("duplicate joint"); }
                    catch(Refused expected) { }
                    assert city.pendingPartners.isEmpty();
                    previous=other;
                    count++;
                    if(n%11==0) reader=JSON.fromJson(JSON.toJson(reader),Page.class);
                }
                assert visited.size()==39;
            }
        }
        assert count==3120;
        Page reader=new Page();
        reader.apprentice.put("r03",7);
        var base=pairs.invite(reader,city,"r03");
        assert !base.guest().equals("r10");
        city.reserves.remove("r10");
        var bakery=pairs.invite(reader,city,"r03");
        assert bakery.guest().equals("r10") && bakery.reason().contains("柜上");
        city.dispatches.add("s10");
        assert pairs.invite(reader,city,"r03").guest().equals("s10");
        assert !JSON.toJson(city).contains("r03的") && reader.circuits.isEmpty();
        // No extra input can be minted. Sharing a benefit site with a delivery never triples production or cuts twice.
        for(boolean same:new boolean[]{false,true}) for(int stock:new int[]{0,12,36}) {
            Town work=new Town();
            policy.dawn(work,100,false,Map.of());
            work.reserves.remove("r10");
            work.put("WHEAT",stock);
            work.pendingPartners.add("r10");
            if(same) work.handoffs.add("r10");
            policy.dawn(work,101,false,Map.of());
            assert work.partners.equals(Set.of("r10")) && work.pendingPartners.isEmpty();
            int batches=Math.min(2,stock/12);
            assert work.reserves.getOrDefault("r10",0)==4*batches && work.made.getOrDefault("r10",0)==batches;
            var bill=work.offers.get("sale:r10");
            assert bill.coins()==(stock==0?3:2) && bill.coins()>=policy.crafts.get("r10").pay();
            policy.dawn(work,101,true,Map.of());
            assert work.partners.contains("r10");
            policy.dawn(work,102,false,Map.of());
            assert work.partners.isEmpty();
        }
        System.out.println("PASS 3120 finished collaborations, two tours per shop, sold-out, priority, no stale seals, bounded quotes");
    }

    static void council(StringBuilder year) throws Exception {
        var raw=new ArrayList<Craft>();
        for(String line:read("trades.tsv").split("\\R")) if(!line.startsWith("#") && !line.isBlank()) {
            var f=line.split("\\|");
            raw.add(new Craft(f[0],f[1],f[2],Integer.parseInt(f[3]),f[4],Integer.parseInt(f[5]),
                Integer.parseInt(f[6]),Integer.parseInt(f[7]),f[8],f[9]));
        }
        var data=com.google.gson.JsonParser.parseString(read("expeditions.json")).getAsJsonObject();
        var board=new ArrayList<Council.Short>();
        for(var e:data.getAsJsonArray("board")) {
            var p=e.getAsJsonObject();
            board.add(new Council.Short(p.get("id").getAsString(),p.get("title").getAsString(),p.get("kind").getAsString(),
                p.get("threshold").getAsInt(),p.get("count").getAsInt(),p.get("fame").getAsInt(),p.get("coins").getAsInt()));
        }
        var policy=new Council(raw,board,List.of("mine","camp","hill"));
        assert policy.crafts.size()==40;
        replies(policy);
        colleagues(policy);
        calendars(raw,board,year);
        relays(policy);
        news(policy);
        school(policy);
        for(Craft a:raw) {
            var c=new Town();
            var p=new Page();
            policy.dawn(c,100,true,Map.of());
            assert c.situation.equals("bridge") && c.offers.size()==88;
            Order order=c.offers.get("take:"+a.id()),sale=c.offers.get("sale:"+a.id());
            p.give(a.raw(),a.in());
            policy.exchange(p,c,order,100);
            assert c.reserves.get(a.id())==2*a.out() && c.stock(a.raw())==0 && p.count(a.raw())==0;
            assert p.fame==order.fame() && p.count("EMERALD")==order.coins();
            refused(()->policy.exchange(p,c,order,100));
            p.give("EMERALD",100);
            policy.exchange(p,c,sale,100);
            policy.exchange(p,c,sale,100);
            assert p.count(a.item())==2*a.out() && !c.reserves.containsKey(a.id());
            refused(()->policy.exchange(p,c,sale,100));
            var other=new Page(); other.give("EMERALD",99);
            refused(()->policy.exchange(other,c,sale,100));
            policy.dawn(c,101,false,Map.of());
            refused(()->policy.exchange(p,c,order,100));
            assert c.offers.get("sale:"+a.id()).coins()>sale.coins();
            int price=c.offers.get("sale:"+a.id()).coins();
            policy.dawn(c,101,true,Map.of());
            assert c.offers.get("sale:"+a.id()).coins()==price && !c.wet;
        }
        for(var wanted:PATH) {
            var c=new Town();
            var p=new Page();
            policy.dawn(c,55,false,Map.of());
            c.situation=wanted.equals("bridge")?"relief":"bridge";
            var old=current(c);
            c.publicGoods.put("TORCH",48);
            c.put(old.need(),8);
            refused(()->policy.validate(c,p,c.offers.get("supply_torches"),55));
            for(int i=0;i<8;i++) contribute(p,c,"story",3,wanted);
            assert c.progress==9 && c.choice.isEmpty();
            contribute(p,c,"ruin",3,wanted);
            assert c.progress==c.need && c.choice.equals(wanted);
            String last=c.pressure;
            c.incidents.put(last,5);
            policy.dawn(c,56,false,Map.of());
            assert c.contracts==1 && c.benefit.equals(old.id()) && c.situation.equals(wanted);
            assert c.stock(old.need())==0 && c.publicGoods.get("TORCH")==48;
            assert c.offers.get("sale:"+old.lead()).coins()==policy.crafts.get(old.lead()).cost()-1;
            assert c.progress==0 && c.history.size()==1 && c.season==2 && !last.equals(c.pressure);
            policy.dawn(c,2500,false,Map.of());
            assert c.season==3 && c.contracts==1 && c.benefit.isEmpty();
        }
        var normal=new Town(); policy.dawn(normal,88,false,Map.of());
        var inundated=new Town(); policy.dawn(inundated,88,true,Map.of());
        assert inundated.situation.equals("bridge");
        var routed=new Town(); routed.cleared=6; policy.dawn(routed,88,false,Map.of());
        assert routed.situation.equals("convoy") && !routed.situation.equals(normal.situation);
        System.out.println("PASS 40 producer pairs, shortages, sold-out and stale quotes, three civic causes, seven project outcomes, carry and caps");
    }
}
