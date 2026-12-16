package city.qideng.guild;

import com.google.gson.Gson;
import java.nio.file.Path;
import java.sql.*;
import java.time.*;
import java.util.*;
import java.util.function.BiConsumer;

/** Single main-thread writer. Readers see a committed snapshot. No raw messages or names. Site and survey evidence is private to the contract. */
final class Ledger implements AutoCloseable {
    static final Gson JSON=new Gson();
    static final ZoneId CALENDAR=ZoneId.of("Asia/Shanghai");
    static long today() { return LocalDateTime.now(CALENDAR).minusHours(5).toLocalDate().toEpochDay(); }
    static final class Town {
        Tide.Harbor harbor=new Tide.Harbor();
        long day,serial;
        int season=1,progress,cleared,deliveries,work,journeys,sales;
        long opening;
        String mandate="",choice="",focus="",legacy="",benefit="";
        Map<String,Integer> works=new TreeMap<>();
        Map<String,Integer> built=new TreeMap<>();
        int contracts,turns;
        Set<String> pendingPartners=new LinkedHashSet<>(),partners=new LinkedHashSet<>();
        Set<String> handoffs=new LinkedHashSet<>(),routes=new LinkedHashSet<>();
        // Only a store key becomes public. No author, exact sale, individual route or personal choices.
        Set<String> newLeads=new TreeSet<>(),dispatches=new LinkedHashSet<>(),filed=new TreeSet<>();
        Map<String,Integer> lamps=new TreeMap<>();
        Map<String,Integer> reserves=new TreeMap<>(),activity=new TreeMap<>();
        List<String> worklog=new ArrayList<>();
        String situation="",pressure="",headline="",lastResult="";
        int need;
        boolean wet;
        Map<String,Integer> stocks=new TreeMap<>();
        Map<String,Integer> incidents=new TreeMap<>();
        Map<String,Integer> votes=new TreeMap<>();
        Map<String,Integer> exchanged=new TreeMap<>();
        Map<String,Integer> clients=new TreeMap<>();
        Map<String,Integer> publicGoods=new TreeMap<>();
        Map<String,Integer> made=new TreeMap<>();
        List<String> news=new ArrayList<>();
        Map<String,Order> offers=new LinkedHashMap<>();
        List<String> history=new ArrayList<>();
        List<Replies.Issue> issues=new ArrayList<>();
        int stock(String kind) { return stocks.getOrDefault(kind,0); }
        int supply(String kind) { return stock(kind)+publicGoods.getOrDefault(kind,0); }
        void put(String kind,int n) { change(stocks,kind,n); }
        void news(String event) { push(news,event,10); }
    }
    record Order(String key,String issuer,String side,String title,String kind,int count,int coins,int fame,
                 int limit,String reason) {}
    record Step(String type,String target,int amount,String name,String line) {}
    static final class Arc {
        Relay.Terms relay;
        Cooperation.Invitation joint;
        Ripples.Ticket dispatch;
        String id="",title="",origin="",chapter="",cause="",choice="",verdict="",situation="";
        String thread="";
        int season,phase,position,branch,practice;
        List<Step> steps=new ArrayList<>();
        Step target() { return position>=0 && position<steps.size()?steps.get(position):null; }
    }
    static final class Field {
        String job="",ticket="",realm="",survey="",route="";
        int stage,points,seconds,low=999,high=-999,metres,anchorX,anchorY,anchorZ,returnX,returnZ,mapId=-1;
        double stride,millis;
        boolean mapped,anchored,opened,broken,crossed,turn;
        Set<String> cells=new LinkedHashSet<>(),biomes=new HashSet<>(),sections=new HashSet<>(),path=new HashSet<>();
        Map<String,String> placed=new LinkedHashMap<>();
        Set<String> pulsed=new HashSet<>();
        String key() { return ticket+"/"+stage; }
        Field copy() { return JSON.fromJson(JSON.toJson(this),Field.class); }
    }
    static final class Page {
        Tide.Member harbor=new Tide.Member();
        Field field;
        Map<String,Relay.Receipt> slips=new LinkedHashMap<>();
        Map<String,Integer> relayPaths=new LinkedHashMap<>();
        String referral="";
        int relays,dispatchCount;
        Map<String,String> recentSites=new TreeMap<>();
        Map<String,Integer> apprentice=new TreeMap<>(),lastPractice=new TreeMap<>();
        Serial.Record serialStory=new Serial.Record();
        String school="",lastJob="";
        Map<String,String> patronNotes=new LinkedHashMap<>();
        int mana=20;
        boolean gestures;
        double aided;
        long recovery;
        Set<String> lessons=new LinkedHashSet<>(),destinations=new LinkedHashSet<>();
        Map<String,Integer> towerSupplies=new LinkedHashMap<>();
        int grade,fame,deliveries,spending,daysServed,visits,chapters,hunts,clears,teams,towerHigh,bosses,summits;
        long lastDay,serial;
        String tracking="",lastRoute="",lastVerdict="",lastTrade="",guide="",focus="";
        int cycle,mutuals;
        Map<String,String> memories=new TreeMap<>();
        Map<String,Integer> pocket=new LinkedHashMap<>();
        Map<String,Integer> marks=new TreeMap<>();
        Map<String,Integer> esteem=new TreeMap<>();
        Map<String,Integer> peaks=new TreeMap<>();
        Map<String,Integer> pity=new TreeMap<>();
        Map<String,Integer> activity=new TreeMap<>();
        Map<String,Integer> memoirs=new TreeMap<>();
        Map<String,Integer> repeat=new TreeMap<>(),lastFame=new TreeMap<>();
        Map<String,Cooperation.Circuit> circuits=new TreeMap<>();
        Map<String,List<Replies.Leaf>> letters=new TreeMap<>();
        Map<String,Integer> chaptersRead=new TreeMap<>();
        Map<String,Integer> originChoices=new TreeMap<>(),latestChoices=new TreeMap<>();
        Map<String,Long> cooldown=new HashMap<>();
        Set<String> certificates=new LinkedHashSet<>();
        Map<String,Arc> active=new LinkedHashMap<>();
        List<String> diary=new ArrayList<>();
        List<String> completed=new ArrayList<>();
        long day;
        Map<String,TrialRewardPolicy.Daily> trial=new HashMap<>();
        Map<String,Integer> daily=new TreeMap<>();
        void date(long now) {
            if(day!=now) {
                day=now; trial.clear(); daily.clear(); slips.clear();
                cooldown.values().removeIf(end->end<=System.currentTimeMillis());
            }
        }
        void log(String msg) { push(diary,msg,15); }
        void worked(long now) {
            if(lastDay!=now) { lastDay=now; ++daysServed; }
        }
        int count(String kind) { return pocket.getOrDefault(kind,0); }
        void give(String kind,int qty) { if(qty!=0) change(pocket,kind,qty); }
        void take(String kind,int n) {
            check(n>0 && count(kind)>=n,"这份物资还没备齐。");
            give(kind,-n);
            used(kind,n,false);
        }
        void used(String kind,int count,boolean withdrawn) {
            int remaining=towerSupplies.getOrDefault(kind,0);
            if(remaining<1) return;
            change(towerSupplies,kind,-Math.min(count,remaining));
            if(withdrawn && field!=null && field.job.equals("treasure_keeper") && field.stage==0 && ++field.points==3) {
                ++field.stage;
                field.points=0;
                log("宝箱整理师 · 已领取三份试炼物资，可回公会复命");
            }
            if(withdrawn && field!=null && field.job.equals("companion_trial") && field.stage==1) {
                ++field.stage;
                log("携手同行 · 已领取塔内物资，可回公会复命");
            }
        }
        void earn(int stars,int coins) {
            fame=Math.addExact(fame,stars);
            if(coins>0) give("EMERALD",coins);
        }
    }
    static void change(Map<String,Integer> map,String key,int delta) {
        int n=Math.addExact(map.getOrDefault(key,0),delta);
        check(n>=0,"这批货刚被领走了，重新看一眼货单吧。");
        if(n==0) map.remove(key);
        else map.put(key,n);
    }
    static void push(List<String> entries,String line,int max) {
        entries.addFirst(line);
        if(entries.size()>max) entries.removeLast();
    }
    static final class Refused extends RuntimeException { Refused(String why){super(why);} }
    static void check(boolean ok,String why) { if(!ok) throw new Refused(why); }

    private final Connection db;
    private final Map<UUID,Page> loaded=new HashMap<>();
    private Town town;
    private boolean writing,failed;
    Ledger(Path file) throws SQLException {
        db=DriverManager.getConnection("jdbc:sqlite:"+file.toAbsolutePath());
        try(var s=db.createStatement()) {
            s.execute("PRAGMA journal_mode=WAL");
            s.execute("PRAGMA synchronous=FULL");
            s.execute("PRAGMA busy_timeout=500");
            s.execute("CREATE TABLE IF NOT EXISTS guild_v1(actor TEXT PRIMARY KEY, data TEXT NOT NULL)");
            s.execute("CREATE TABLE IF NOT EXISTS receipt_v1(key TEXT PRIMARY KEY, actor TEXT, reason TEXT, at INTEGER NOT NULL)");
            s.execute("CREATE TABLE IF NOT EXISTS transfer_v1(actor TEXT PRIMARY KEY, stamp TEXT NOT NULL, kind TEXT NOT NULL, amount INTEGER NOT NULL)");
        }
        town=load("town",Town.class,new Town());
    }
    private <T> T load(String key,Class<T> type,T empty) throws SQLException {
        try(var s=db.prepareStatement("SELECT data FROM guild_v1 WHERE actor=?")) {
            s.setString(1,key);
            try(var row=s.executeQuery()) {
                return row.next()?Objects.requireNonNull(JSON.fromJson(row.getString(1),type)):empty;
            }
        }
    }
    private void save(String actor,Object state) throws SQLException {
        try(var s=db.prepareStatement("INSERT OR REPLACE INTO guild_v1 VALUES(?,?)")) {
            s.setString(1,actor); s.setString(2,JSON.toJson(state)); s.executeUpdate();
        }
    }
    private IllegalStateException stop(Exception ex) {
        failed=true;
        return new IllegalStateException("Guild ledger offline",ex);
    }
    private void available() { check(!failed,"公会正在核账，暂不受理交付。"); }
    boolean failed() { return failed; }
    void forget(UUID id) { loaded.remove(id); }
    Town town() { available(); return town; }
    Page page(UUID id) {
        available();
        return loaded.computeIfAbsent(id,k->{
            try { return load(k.toString(),Page.class,new Page()); }
            catch(SQLException ex) { throw stop(ex); }
        });
    }
    record Transfer(String stamp,String kind,int amount) {}
    Transfer pending(UUID id) {
        available();
        try(var s=db.prepareStatement("SELECT stamp,kind,amount FROM transfer_v1 WHERE actor=?")) {
            s.setString(1,id.toString());
            try(var r=s.executeQuery()) {
                return r.next()?new Transfer(r.getString(1),r.getString(2),r.getInt(3)):null;
            }
        } catch(SQLException ex) { throw stop(ex); }
    }
    /** Persist intent only. A player save containing *both* inventory and stamp is the commit point. */
    Transfer prepare(UUID id,String kind,int amount) {
        available();
        if(amount==0 || (amount<0 && page(id).count(kind)<-amount)) throw new IllegalArgumentException("amount");
        String stamp=UUID.randomUUID().toString();
        try(var s=db.prepareStatement("INSERT INTO transfer_v1 VALUES(?,?,?,?)")) {
            s.setString(1,id.toString()); s.setString(2,stamp); s.setString(3,kind); s.setInt(4,amount);
            s.executeUpdate();
            return new Transfer(stamp,kind,amount);
        } catch(SQLException ex) { throw stop(ex); }
    }
    void reconcile(UUID id,String lastSaved) {
        var transfer=pending(id);
        if(transfer==null) return;
        boolean applied=transfer.stamp().equals(lastSaved);
        transact(id,"inventory:"+transfer.stamp(),applied?"transfer":"not_saved",transfer,
            (u,c)->{
                if(!applied) return;
                u.give(transfer.kind(),transfer.amount());
                if(transfer.amount()<0) u.used(transfer.kind(),-transfer.amount(),true);
            });
    }

    // Only unsubmitted fieldwork. Never touch rewards, issue numbers or the receipt stream here.
    void checkpoint(UUID id,Field field) {
        available();
        if(writing) throw new IllegalStateException("nested checkpoint");
        Page before=page(id);
        if(before.field==null || !before.field.key().equals(field.key())) return;
        Page copy=JSON.fromJson(JSON.toJson(before),Page.class);
        copy.field=field.copy();
        try { save(id.toString(),copy); loaded.put(id,copy); }
        catch(SQLException ex) { throw stop(ex); }
    }

    boolean update(UUID id,String reason,BiConsumer<Page,Town> operation) {
        return apply(id,UUID.randomUUID().toString(),reason,operation);
    }
    boolean apply(UUID id,String key,String reason,BiConsumer<Page,Town> operation) {
        return transact(id,key,reason,null,operation);
    }
    private boolean transact(UUID id,String key,String reason,Transfer transfer,BiConsumer<Page,Town> operation) {
        available();
        if(writing) throw new IllegalStateException("nested transaction");
        if(id!=null && transfer==null) check(pending(id)==null,"请重新进入游戏，核对上一笔物资。");
        writing=true;
        try {
            db.setAutoCommit(false);
            try {
                try(var s=db.prepareStatement("INSERT OR IGNORE INTO receipt_v1 VALUES(?,?,?,?)")) {
                    s.setString(1,key); s.setString(2,id==null?"town":id.toString()); s.setString(3,reason);
                    s.setLong(4,System.currentTimeMillis());
                    if(s.executeUpdate()==0) { db.rollback(); return false; }
                }
                Town c=transfer==null?JSON.fromJson(JSON.toJson(town),Town.class):town;
                Page u=id==null?null:JSON.fromJson(JSON.toJson(page(id)),Page.class);
                if(u!=null) { u.date(today()); ++u.serial; }
                operation.accept(u,c);
                if(u!=null) save(id.toString(),u);
                if(transfer!=null) {
                    try(var s=db.prepareStatement("DELETE FROM transfer_v1 WHERE actor=? AND stamp=?")) {
                        s.setString(1,id.toString()); s.setString(2,transfer.stamp());
                        if(s.executeUpdate()!=1) throw new SQLException("lost recovery receipt");
                    }
                } else { ++c.serial; save("town",c); }
                db.commit();
                if(id!=null) loaded.put(id,u);
                town=c;
                return true;
            } catch(RuntimeException|Error|SQLException ex) {
                db.rollback();
                throw ex;
            } finally { db.setAutoCommit(true); }
        } catch(SQLException ex) { throw stop(ex); }
        finally { writing=false; }
    }
    @Override public void close() throws SQLException { db.close(); }
}
