package city.qideng.commons;

import java.io.IOException;
import java.nio.file.Files;
import java.sql.*;
import java.util.*;
import java.util.concurrent.*;
import java.util.function.Consumer;
import org.bukkit.Bukkit;

/** Metadata only. The SQL writer never takes chat text, drafts, model output or a player object. */
final class Penbook {
    enum Step { NONE, INVITED, JOURNEY, MEET }
    static final String QUIET="@quiet";
    static final long HOUR=3_600_000L;
    record Link(boolean silent,long next,long last,int trips,String route,Step step,long until) {
        static Link start(long now) { return new Link(false,now+45_000,0,0,"",Step.NONE,0); }
        boolean active() { return step==Step.JOURNEY || step==Step.MEET; }
        boolean expired(long now) { return step!=Step.NONE && now>=until; }
        Link quiet(boolean yes) { return new Link(yes,next,last,trips,route,step,until); }
        Link offer(String way,long now) {
            return new Link(silent,now+24*HOUR,now,trips,way,Step.INVITED,now+2*HOUR);
        }
        Link accept(long now) { return new Link(silent,next,last,trips,route,Step.JOURNEY,now+24*HOUR); }
        Link meet() { return new Link(silent,next,last,trips,route,Step.MEET,until); }
        Link clear(boolean done) { return new Link(silent,next,last,trips+(done?1:0),"",Step.NONE,0); }
    }
    private final Commons plugin;
    private final Map<UUID,Map<String,Link>> data=new HashMap<>();
    private final Set<UUID> writing=new HashSet<>();
    private final Queue<Runnable> replies=new ConcurrentLinkedQueue<>();
    private final ExecutorService worker=Executors.newSingleThreadExecutor(
        Thread.ofPlatform().daemon().name("qideng-penbook").factory());
    private Connection db;
    private boolean failed,closed;

    Penbook(Commons plugin) {
        this.plugin=plugin;
        try {
            var file=Files.createDirectories(plugin.getDataFolder().toPath()).resolve("penbook.sqlite");
            db=DriverManager.getConnection("jdbc:sqlite:"+file.toAbsolutePath());
            try(var sql=db.createStatement()) {
                sql.execute("PRAGMA busy_timeout=500");
                sql.execute("PRAGMA synchronous=FULL");
                sql.execute("PRAGMA secure_delete=ON");
                sql.execute("CREATE TABLE IF NOT EXISTS links(owner TEXT,actor TEXT,silent INTEGER,next INTEGER,last INTEGER,"
                    +"trips INTEGER,route TEXT,step TEXT,until INTEGER,PRIMARY KEY(owner,actor))");
                try(var r=sql.executeQuery("SELECT * FROM links")) {
                    while(r.next()) {
                        UUID owner=UUID.fromString(r.getString(1));
                        Link state=new Link(r.getBoolean(3),r.getLong(4),r.getLong(5),r.getInt(6),
                            r.getString(7),Step.valueOf(r.getString(8)),r.getLong(9));
                        data.computeIfAbsent(owner,k->new HashMap<>()).put(r.getString(2),state);
                    }
                }
            }
        } catch(IOException|SQLException|IllegalArgumentException ex) { fail(); }
        Bukkit.getScheduler().runTaskTimer(plugin,()->{ for(Runnable r;(r=replies.poll())!=null;) r.run(); },1,1);
    }
    private void fail() {
        failed=true;
        plugin.getLogger().severe("Penbook unavailable. Check penbook.sqlite before restarting.");
    }
    boolean available() { return !failed && !closed; }
    boolean busy(UUID owner) { return writing.contains(owner); }
    Map<String,Link> all(UUID owner) { return available()?Collections.unmodifiableMap(data.getOrDefault(owner,Map.of())):Map.of(); }
    Link get(UUID owner,String actor) { return all(owner).get(actor); }
    boolean quiet(UUID owner) { return get(owner,QUIET)!=null; }

    // Only one uncommitted change per owner. Reject callbacks for a removed and re-added friendship.
    boolean change(UUID owner,String actor,Link before,Link after,Consumer<Boolean> ack) {
        if(!available() || get(owner,actor)!=before || !writing.add(owner)) return false;
        worker.execute(()->{
            boolean ok;
            try(var st=db.prepareStatement(after==null?"DELETE FROM links WHERE owner=? AND actor=?":
                    "INSERT OR REPLACE INTO links(owner,actor,silent,next,last,trips,route,step,until) VALUES(?,?,?,?,?,?,?,?,?)")) {
                st.setString(1,owner.toString()); st.setString(2,actor);
                if(after!=null) {
                    st.setBoolean(3,after.silent); st.setLong(4,after.next); st.setLong(5,after.last);
                    st.setInt(6,after.trips); st.setString(7,after.route); st.setString(8,after.step.name()); st.setLong(9,after.until);
                }
                ok=st.executeUpdate()==1;
            } catch(SQLException e) { ok=false; }
            boolean committed=ok;
            replies.add(()->{
                writing.remove(owner);
                if(!committed) fail();
                else {
                    var book=data.computeIfAbsent(owner,k->new HashMap<>());
                    if(after==null) book.remove(actor); else book.put(actor,after);
                    if(book.isEmpty()) data.remove(owner);
                }
                if(!closed) ack.accept(committed && !failed);
            });
        });
        return true;
    }
    void close() {
        closed=true;
        worker.execute(()->{ if(db!=null) try { db.close(); } catch(SQLException ignored) {} });
        worker.shutdown();
        try {
            if(!worker.awaitTermination(6,TimeUnit.SECONDS)) plugin.getLogger().warning("Penbook writer is still closing");
        } catch(InterruptedException e) { Thread.currentThread().interrupt(); }
        replies.clear(); data.clear();
    }
}
