package city.qideng.society;

import java.io.*;
import java.nio.file.*;
import java.sql.*;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.logging.Logger;

/** Bounded, structured memories. Never store a transcript, an account name or a model-written field. */
final class Diary implements AutoCloseable {
    record Key(String actor,String peer) {}
    record Bond(int visits,int favors,String topic,String interest,String event,String wish,long seen) {
        static final Bond FIRST=new Bond(0,0,"","","","",0);
        String describe() {
            if(visits==0) return "初次见面";
            return "见过"+visits+"回"+(favors>0?"，合作"+favors+"次":"")
                +(topic.isEmpty()?"":"，上回聊到"+topic)+(interest.isEmpty()?"":"，对方喜欢"+interest)
                +(event.isEmpty()?"":"，曾经"+event)+(wish.isEmpty()?"":"，约好再聊"+wish);
        }
        Bond note(String subject,String favorite,String outcome,boolean help,String next) {
            return new Bond(Math.min(visits+1,9999), Math.min(favors+(help?1:0),9999),
                subject.isEmpty()?topic:subject,favorite.isEmpty()?interest:favorite,outcome,next,System.currentTimeMillis());
        }
        Bond visit(String subject,String added,String removed,String outcome) {
            String liked=Taste.update(interest,added,removed);
            // Acknowledging a follow-up must not erase a walk or an introduction.
            String last=outcome.isEmpty() || outcome.equals("聊聊") || outcome.equals("招手")?event:outcome;
            return new Bond(Math.min(visits+1,9999),favors,subject.isEmpty()?topic:subject,liked,last,wish,
                System.currentTimeMillis());
        }
    }
    private static final int LIMIT=8192;
    private final LinkedHashMap<Key,Bond> rows=new LinkedHashMap<>();
    private final Logger log;
    private final Connection db;
    private final ExecutorService writer=Executors.newSingleThreadExecutor(Thread.ofPlatform().daemon().name("folk-diary").factory());
    private final AtomicBoolean failed=new AtomicBoolean();
    private final Map<Key,Bond> dirty=new HashMap<>();
    // A single current page per public resident. Never persist prose from the players or model.
    private final Map<String,Director.Page> pages=new HashMap<>(),pendingPages=new HashMap<>();
    private final Queue<CompletableFuture<Boolean>> barriers=new ArrayDeque<>();
    private boolean writing;
    private static final String INSERT="INSERT OR REPLACE INTO bonds VALUES(?,?,?,?,?,?,?,?,?)";
    Diary(Path path,Logger log) throws IOException,SQLException {
        this.log=log;
        Files.createDirectories(path);
        db=DriverManager.getConnection("jdbc:sqlite:"+path.resolve("diary.sqlite").toAbsolutePath());
        try(var st=db.createStatement()) {
            st.execute("PRAGMA synchronous=FULL");
            st.execute("PRAGMA secure_delete=ON");
            st.execute("CREATE TABLE IF NOT EXISTS bonds(actor TEXT, peer TEXT, visits INTEGER, favors INTEGER, "
                +"topic TEXT, interest TEXT, event TEXT, wish TEXT, seen INTEGER, PRIMARY KEY(actor,peer))");
            try(var r=st.executeQuery("SELECT * FROM bonds ORDER BY seen,actor,peer")) {
                while(r.next()) rows.put(new Key(r.getString(1),r.getString(2)),new Bond(
                    r.getInt(3),r.getInt(4),r.getString(5),r.getString(6),r.getString(7),r.getString(8),r.getLong(9)));
            }
            if(rows.size()>LIMIT) throw new SQLException("too many memories");
            st.execute("CREATE TABLE IF NOT EXISTS chapters(actor TEXT PRIMARY KEY, day INTEGER NOT NULL, "
                +"stage INTEGER NOT NULL, peer TEXT NOT NULL, topic TEXT NOT NULL, kind TEXT NOT NULL, "
                +"visits INTEGER NOT NULL, seen INTEGER NOT NULL)");
            try(var r=st.executeQuery("SELECT actor,day,stage,peer,topic,kind,visits,seen FROM chapters")) {
                while(r.next()) pages.put(r.getString(1),new Director.Page(r.getLong(2),r.getInt(3),r.getString(4),
                    r.getString(5),r.getString(6),r.getInt(7),r.getLong(8)));
            }
            db.setAutoCommit(false);
        } catch(SQLException error) { db.close(); throw error; }
    }

    String state() { return failed.get()?"failed":"ok"; }
    int size() { return rows.size(); }
    Bond get(String actor,String peer) { return rows.getOrDefault(new Key(actor,peer),Bond.FIRST); }
    Director.Page page(String actor) { return pages.get(actor); }
    /** Director sees reciprocal public records only. No per-player count, tag or observation is exported. */
    List<Dispatch> exchanges(Set<String> cast) {
        var result=new ArrayList<Dispatch>();
        for(var e:rows.entrySet()) {
            var k=e.getKey();
            if(!k.peer.startsWith("a:") || !cast.contains(k.actor)) continue;
            String b=k.peer.substring(2);
            if(k.actor.equals(b) || !cast.contains(b)) continue;
            Bond m=e.getValue(),other=get(b,"a:"+k.actor);
            if(m.visits<=0 || other.visits<=0) continue;
            String topic=Brain.TOPICS.contains(m.topic)?m.topic:"近况";
            String kind=switch(m.event) {
                case "捎了信","见了面" -> m.event.equals(other.event)?m.event:"";
                case "收到白羊毛六团","为锦书备了六团白羊毛" -> m.favors>0 && other.favors>0
                    && Set.of("收到白羊毛六团","为锦书备了六团白羊毛").contains(other.event)
                    && !m.event.equals(other.event)?"交接羊毛":"";
                default -> "";
            };
            if(!kind.isEmpty()) result.add(new Dispatch(k.actor,b,topic,m.visits,m.favors,kind,m.seen));
        }
        return result;
    }
    synchronized void publish(Map<String,Director.Page> changes) {
        if(changes.isEmpty()) return;
        pages.putAll(changes);
        pendingPages.putAll(changes);
        flush();
    }
    record Dispatch(String a,String b,String topic,int visits,int favors,String action,long seen) {
        String text(Cast cast) {
            String mode=switch(action) {
                case "收到白羊毛六团","为锦书备了六团白羊毛"->"交接了六团白羊毛";
                case "捎了信"->"互通书信，谈到"+topic;
                default->"碰面聊了"+topic;
            };
            return cast.directory.get(a).name()+"和"+cast.directory.get(b).name()+mode+"。往来 "+visits+" 回"
                +(favors>0?"，合作 "+favors+" 次":"");
        }
    }
    /** Strictly cast-to-cast. No player identifiers, preferences or free text can enter the gazette. */
    List<Dispatch> recent(Cast cast,String who,int limit) {
        var result=new ArrayList<Dispatch>();
        for(var e:rows.entrySet()) {
            String a=e.getKey().actor,peer=e.getKey().peer;
            if(!peer.startsWith("a:") || !cast.directory.containsKey(a)) continue;
            String b=peer.substring(2);
            if(a.compareTo(b)>=0 || !cast.directory.containsKey(b)
                    || who!=null && !who.equals(a) && !who.equals(b)) continue;
            var m=e.getValue();
            if(get(b,"a:"+a).visits()==0) continue;
            String subject=Brain.TOPICS.contains(m.topic)?m.topic:"近况";
            result.add(new Dispatch(a,b,subject,m.visits,m.favors,m.event,m.seen));
        }
        return result.stream().sorted(Comparator.comparingLong(Dispatch::seen).reversed()).limit(limit).toList();
    }
    /** Publish an exchange in one transaction, including the two distinct points of view. */
    synchronized void record(Map<Key,Bond> updates) {
        for(var e:updates.entrySet()) {
            rows.remove(e.getKey());
            rows.put(e.getKey(),e.getValue());
            dirty.put(e.getKey(),e.getValue());
        }
        while(rows.size()>LIMIT) {
            Key first=rows.keySet().iterator().next();
            rows.remove(first);
            dirty.put(first,null);
        }
        flush();
    }
    CompletableFuture<Boolean> forget(String peer) { return forget(peer,null); }
    synchronized CompletableFuture<Boolean> forget(String peer,String only) {
        rows.keySet().removeIf(k->{
            if(!k.peer.equals(peer) || only!=null && !only.equals(k.actor)) return false;
            dirty.put(k,null);
            return true;
        });
        var barrier=new CompletableFuture<Boolean>();
        barriers.add(barrier);
        flush();
        return barrier;
    }
    private void flush() {
        if(writing) return;
        writing=true;
        writer.execute(this::drain);
    }
    private void drain() {
        for(;;) {
            Map<Key,Bond> batch;
            Map<String,Director.Page> edition;
            List<CompletableFuture<Boolean>> confirmations;
            synchronized(this) {
                if(dirty.isEmpty() && barriers.isEmpty() && pendingPages.isEmpty()) { writing=false; return; }
                batch=new HashMap<>(dirty); dirty.clear();
                edition=new HashMap<>(pendingPages); pendingPages.clear();
                confirmations=List.copyOf(barriers); barriers.clear();
            }
            try(var add=db.prepareStatement(INSERT);
                var remove=db.prepareStatement("DELETE FROM bonds WHERE actor=? AND peer=?")) {
                for(var e:batch.entrySet()) {
                    var k=e.getKey();
                    var b=e.getValue();
                    var q=b==null?remove:add;
                    q.setString(1,k.actor); q.setString(2,k.peer);
                    if(b!=null) {
                        q.setInt(3,b.visits); q.setInt(4,b.favors); q.setString(5,b.topic);
                        q.setString(6,b.interest); q.setString(7,b.event); q.setString(8,b.wish); q.setLong(9,b.seen);
                    }
                    q.executeUpdate();
                }
                if(!edition.isEmpty()) try(var write=db.prepareStatement(
                        "INSERT OR REPLACE INTO chapters(actor,day,stage,peer,topic,kind,visits,seen) VALUES(?,?,?,?,?,?,?,?)")) {
                    for(var item:edition.entrySet()) {
                        var page=item.getValue();
                        write.setString(1,item.getKey()); write.setLong(2,page.day()); write.setInt(3,page.stage());
                        write.setString(4,page.peer()); write.setString(5,page.topic()); write.setString(6,page.kind());
                        write.setInt(7,page.visits()); write.setLong(8,page.seen());
                        write.addBatch();
                    }
                    write.executeBatch();
                }
                db.commit();
                failed.set(false);
                confirmations.forEach(f->f.complete(true));
            } catch(SQLException problem) {
                try { db.rollback(); } catch(SQLException ignored) {}
                if(!failed.getAndSet(true)) log.severe("FOLK diary write failed, retaining changes until retry");
                synchronized(this) {
                    batch.forEach((k,v)->{ if(!dirty.containsKey(k)) dirty.put(k,v); });
                    edition.forEach(pendingPages::putIfAbsent);
                    writing=false;
                    confirmations.forEach(f->f.complete(false));
                    while(!barriers.isEmpty()) barriers.remove().complete(false);
                }
                return;
            }
        }
    }
    synchronized void retry() { if((!dirty.isEmpty() || !pendingPages.isEmpty()) && !writing) flush(); }
    @Override public void close() {
        retry();
        writer.shutdown();
        try {
            if(!writer.awaitTermination(5,TimeUnit.SECONDS)) {
                log.severe("FOLK diary still flushing at shutdown");
                return;
            }
            db.close();
        } catch(InterruptedException e) { Thread.currentThread().interrupt(); }
        catch(SQLException e) { log.warning("FOLK diary close failed"); }
    }
}
