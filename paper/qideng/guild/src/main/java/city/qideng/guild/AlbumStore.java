package city.qideng.guild;

import java.nio.file.Path;
import java.sql.*;
import java.text.Normalizer;
import java.util.*;
import java.util.regex.Pattern;
import static city.qideng.guild.Ledger.*;

/** One main-thread writer for personal works, approvals and the exhibition.
 * Every operation re-fetches its subject. An id or an old dialog grants no rights. */
final class AlbumStore implements AutoCloseable {
    enum Kind {
        PHOTO("留影"), ART("图画"), NOTE("日记"), BOOK("书");
        final String label;
        Kind(String label) { this.label=label; }
        boolean picture() { return this==PHOTO || this==ART; }
    }
    record Leaf(String body,long image) {}
    record Work(long id,long revision,UUID author,String by,UUID guest,Kind kind,String title,
                List<Leaf> pages,long created,long offered,long shown,boolean site,String publicKey) {
        boolean personal(UUID player) { return author.equals(player) || player.equals(guest); }
        boolean published() { return shown>0; }
        boolean pending() { return offered>System.currentTimeMillis(); }
        boolean editable(UUID player) { return author.equals(player) && !pending() && !published(); }
        long cover() {
            if(kind.picture()) return id;
            for(var page:pages) if(page.image>0) return page.image;
            return 0;
        }
        boolean has(long picture) { return kind.picture() && id==picture || pages.stream().anyMatch(p->p.image==picture); }
    }
    private static final Pattern UNSAFE=Pattern.compile("(?i)(?:^|[\\s/])(?:/|／)?(?:register|login|changepassword|reg|l|authme)(?:\\s|$)|(?:token|password|口令|密码)\\s*[:：=]");
    private static final String CLOSED="这件作品已经变更，重新打开相册看看。";
    private final Connection db;
    private boolean failed;
    private long changes=1;
    long changes() { return changes; }

    AlbumStore(Path path) throws SQLException {
        db=DriverManager.getConnection("jdbc:sqlite:"+path.toAbsolutePath());
        try(var st=db.createStatement()) {
            st.execute("PRAGMA journal_mode=WAL");
            st.execute("PRAGMA synchronous=FULL");
            st.execute("PRAGMA foreign_keys=ON");
            st.execute("PRAGMA busy_timeout=500");
            st.execute("PRAGMA secure_delete=ON");
            st.execute("CREATE TABLE IF NOT EXISTS works(id INTEGER PRIMARY KEY AUTOINCREMENT, rev INTEGER NOT NULL DEFAULT 1,"+
                "author TEXT NOT NULL, byline TEXT NOT NULL, guest TEXT, kind TEXT NOT NULL, title TEXT NOT NULL, pages TEXT NOT NULL,"+
                "created INTEGER NOT NULL, offered INTEGER NOT NULL DEFAULT 0,shown INTEGER NOT NULL DEFAULT 0,site INTEGER NOT NULL DEFAULT 0,share TEXT UNIQUE)");
            if(number("SELECT count(*) FROM pragma_table_info('works') WHERE name='site'")==0)
                st.execute("ALTER TABLE works ADD COLUMN site INTEGER NOT NULL DEFAULT 0");
            st.execute("CREATE INDEX IF NOT EXISTS mine ON works(author,id)");
            st.execute("CREATE INDEX IF NOT EXISTS together ON works(guest,id)");
            st.execute("CREATE INDEX IF NOT EXISTS public_order ON works(shown,id)");
            st.execute("CREATE TABLE IF NOT EXISTS plates(id INTEGER PRIMARY KEY REFERENCES works(id) ON DELETE CASCADE,"+
                "png BLOB NOT NULL, tiles BLOB NOT NULL CHECK(length(tiles)=65536))");
            st.execute("CREATE TABLE IF NOT EXISTS bindings(volume INTEGER NOT NULL REFERENCES works(id) ON DELETE CASCADE,"+
                "photo INTEGER NOT NULL REFERENCES plates(id),PRIMARY KEY(volume,photo))");
            st.execute("CREATE TABLE IF NOT EXISTS wall(viewer TEXT PRIMARY KEY,photo INTEGER NOT NULL REFERENCES plates(id) ON DELETE CASCADE)");
            st.execute("CREATE TABLE IF NOT EXISTS collected(viewer TEXT NOT NULL,receipt TEXT NOT NULL,PRIMARY KEY(viewer,receipt))");
            st.execute("CREATE TABLE IF NOT EXISTS quota(actor TEXT PRIMARY KEY,day INTEGER NOT NULL,count INTEGER NOT NULL)");
            try(var rs=st.executeQuery("PRAGMA quick_check")) {
                if(!rs.next() || !rs.getString(1).equals("ok")) throw new SQLException("album integrity");
            }
        } catch(SQLException ex) { db.close();throw ex; }
    }
    @FunctionalInterface interface Sql<T> { T run() throws SQLException; }
    private <T> T read(Sql<T> task) {
        check(!failed,"相册在检修，请稍后再试。");
        try { return task.run(); }
        catch(SQLException ex) {
            failed=true;
            throw new IllegalStateException("album unavailable, SQL code "+ex.getErrorCode());
        }
    }
    private <T> T write(Sql<T> task) {
        return read(()->{
            db.setAutoCommit(false);
            try {
                T value=task.run();
                db.commit(); changes++;
                return value;
            } catch(Exception ex) {
                db.rollback();
                throw ex;
            } finally { db.setAutoCommit(true); }
        });
    }
    private PreparedStatement query(String sql,Object... values) throws SQLException {
        var ps=db.prepareStatement(sql);
        try {
            for(int i=0;i<values.length;i++) ps.setObject(i+1,values[i] instanceof UUID u?u.toString():values[i]);
            return ps;
        } catch(SQLException ex) { ps.close();throw ex; }
    }
    private int exec(String sql,Object... parameters) throws SQLException {
        try(var st=query(sql,parameters)) { return st.executeUpdate(); }
    }
    private long number(String sql,Object... parameters) throws SQLException {
        try(var st=query(sql,parameters);var rs=st.executeQuery()) { return rs.next()?rs.getLong(1):0L; }
    }
    private Work work(ResultSet r) throws SQLException {
        var guest=r.getString("guest");
        return new Work(r.getLong("id"),r.getLong("rev"),UUID.fromString(r.getString("author")),r.getString("byline"),
            guest==null?null:UUID.fromString(guest),Kind.valueOf(r.getString("kind")),r.getString("title"),
            List.of(JSON.fromJson(r.getString("pages"),Leaf[].class)),r.getLong("created"),r.getLong("offered"),
            r.getLong("shown"),r.getInt("site")==1,r.getString("share"));
    }
    private Work one(long id) throws SQLException {
        try(var st=query("SELECT * FROM works WHERE id=?",id);var rs=st.executeQuery()) { return rs.next()?work(rs):null; }
    }
    private Work checked(UUID who,long id,boolean publicToo) throws SQLException {
        Work w=one(id);
        check(w!=null && (w.personal(who) || publicToo && w.published()),CLOSED);
        return w;
    }
    private Work current(UUID who,Work receipt) throws SQLException {
        Work w=checked(who,receipt.id,false);
        check(w.revision==receipt.revision,CLOSED);
        return w;
    }
    private List<Work> collect(String sql,Object... values) throws SQLException {
        List<Work> items=new ArrayList<>();
        try(var st=query(sql,values);var rs=st.executeQuery()) { while(rs.next()) items.add(work(rs)); }
        return List.copyOf(items);
    }
    static String text(String value,int max,boolean multiline) {
        if(value==null) throw new Refused("先写几个字吧。");
        String s=Normalizer.normalize(value.replace("\r\n","\n"),Normalizer.Form.NFC).strip();
        check(!s.isBlank() && s.length()<=max,"字数请控制在 1 到 "+max+" 字。");
        check(s.codePoints().noneMatch(c->c=='§' || c==0xfffd || (Character.isISOControl(c) && !(multiline && c=='\n')) ||
            switch(Character.getType(c)) {
                case Character.PRIVATE_USE,Character.SURROGATE,Character.FORMAT,
                     Character.LINE_SEPARATOR,Character.PARAGRAPH_SEPARATOR -> true;
                default -> false;
            }),"请去掉控制字符和特殊排版符。");
        check(!UNSAFE.matcher(Normalizer.normalize(s,Normalizer.Form.NFKC)).find(),"请不要把账号口令写进手账。");
        return s;
    }
    Work get(UUID who,long id) { return read(()->checked(who,id,true)); }
    List<Work> mine(UUID who,boolean pictures,int page) {
        return read(()->collect("SELECT * FROM works WHERE (author=? OR guest=?) "+
            (pictures?"AND kind IN ('PHOTO','ART') ":"")+
            "ORDER BY CASE WHEN guest=? AND offered>? THEN 0 ELSE 1 END,id DESC LIMIT 7 OFFSET ?",
            who,who,who,System.currentTimeMillis(),6*Math.clamp(page,0,63)));
    }
    List<Work> papers(int page) {
        return read(()->collect("SELECT * FROM works WHERE shown>0 ORDER BY shown DESC,id DESC LIMIT 7 OFFSET ?",6*Math.clamp(page,0,2048)));
    }
    List<Work> exhibits() {
        return read(()->collect("SELECT * FROM works WHERE shown>0 AND kind IN ('PHOTO','ART') ORDER BY shown DESC,id DESC LIMIT 120"));
    }
    int approvals(UUID who) {
        return read(()->(int)number("SELECT count(*) FROM works WHERE guest=? AND offered>?",who,System.currentTimeMillis()));
    }
    private void room(UUID who,boolean picture) throws SQLException {
        check(number("SELECT count(*) FROM works WHERE author=? OR guest=?",who,who)<120,"手账已满 120 件，先整理一下。");
        if(picture) {
            check(number("SELECT count(*) FROM works WHERE (author=? OR guest=?) AND kind IN ('PHOTO','ART')",who,who)<64,
                "相册已满 64 张，先整理一下。");
            check(number("SELECT count(*) FROM plates")<8000,"暗房相纸不足，请联系服主。");
        }
        check(number("SELECT count FROM quota WHERE actor=? AND day=?",who,today())<36,"今天的 36 次创作已用完，清晨五点后再来。");
    }
    void preflight(UUID who) { read(()->{ room(who,true);return null; }); }
    private static byte[] pack(byte[][] data) {
        if(data.length!=4) throw new IllegalArgumentException("parts");
        byte[] raw=new byte[65536];
        for(int i=0;i<4;i++) {
            if(data[i].length!=16384) throw new IllegalArgumentException("part length");
            System.arraycopy(data[i],0,raw,i*16384,16384);
        }
        return raw;
    }
    private byte[][] tiles(long id) throws SQLException {
        try(var st=query("SELECT tiles FROM plates WHERE id=?",id);var r=st.executeQuery()) {
            check(r.next(),"照片已取下。");
            byte[] data=r.getBytes(1);
            if(data.length!=65536) throw new SQLException("bad plate");
            byte[][] result=new byte[4][16384];
            for(int i=0;i<4;i++) System.arraycopy(data,i*16384,result[i],0,16384);
            return result;
        }
    }
    byte[][] picture(UUID viewer,long id) {
        return read(()->{ checked(viewer,id,true);return tiles(id); });
    }
    byte[][] exhibit(long id) {
        return read(()->{
            var w=one(id);
            check(w!=null && w.published(),CLOSED);
            return tiles(id);
        });
    }
    Work selected(UUID who) {
        return read(()->{
            long id=number("SELECT photo FROM wall WHERE viewer=?",who);
            return id<1?null:checked(who,id,false);
        });
    }
    private void choose(UUID who,long id) throws SQLException {
        exec("INSERT INTO wall(viewer,photo) VALUES(?,?) ON CONFLICT(viewer) DO UPDATE SET photo=excluded.photo",who,id);
    }
    void display(UUID viewer,long id) {
        write(()->{
            if(id==0) exec("DELETE FROM wall WHERE viewer=?",viewer);
            else { check(checked(viewer,id,false).kind.picture(),CLOSED); choose(viewer,id); }
            return null;
        });
    }
    Work create(UUID who,String by,UUID partner,Kind kind,String name,String first,Darkroom.Roll roll) {
        return create(who,by,partner,kind,name,first,roll,null);
    }
    Work imported(UUID who,String by,String token,Darkroom.Roll roll) {
        return create(who,by,null,Kind.ART,"带来的画",null,roll,Objects.requireNonNull(token));
    }
    private Work create(UUID who,String by,UUID partner,Kind kind,String name,String first,Darkroom.Roll roll,String token) {
        String title=text(name,28,false);
        check(kind.picture()==(roll!=null) && (partner==null || kind==Kind.PHOTO && !partner.equals(who)),CLOSED);
        var pages=first==null?List.<Leaf>of():List.of(new Leaf(text(first,360,true),0));
        check(kind.picture() || !pages.isEmpty(),"请先写正文。");
        return write(()->{
            room(who,kind.picture());
            if(token!=null) check(exec("INSERT OR IGNORE INTO collected VALUES(?,?)",who,token)==1,"这幅画已经收取过了。");
            if(partner!=null) room(partner,true);
            exec("INSERT INTO works(author,byline,guest,kind,title,pages,created) VALUES(?,?,?,?,?,?,?)",who,
                text(by,32,false),partner,kind.name(),title,JSON.toJson(pages),System.currentTimeMillis());
            long id=number("SELECT last_insert_rowid()");
            if(roll!=null) {
                exec("INSERT INTO plates(id,png,tiles) VALUES(?,?,?)",id,roll.original(),pack(roll.prints()));
                choose(who,id);
                if(partner!=null) choose(partner,id);
            }
            exec("INSERT INTO quota(actor,day,count) VALUES(?,?,1) ON CONFLICT(actor) DO UPDATE SET day=excluded.day,"+
                "count=CASE WHEN day=excluded.day THEN count+1 ELSE 1 END",who,today());
            return one(id);
        });
    }
    private Work save(UUID who,Work w,String name,List<Leaf> pages) throws SQLException {
        check(w.editable(who),"请先撤下展览或取消邀请。");
        check(pages.size()<=32,"这一册最多 32 节，另起一卷吧。");
        exec("DELETE FROM bindings WHERE volume=?",w.id);
        for(Leaf leaf:pages) if(leaf.image>0) {
            var image=checked(who,leaf.image,false);
            check(!w.kind.picture() && image.kind.picture() && image.guest==null && image.author.equals(who),
                "只能插入自己的单人作品，合影请直接在原图下写文字。");
            exec("INSERT OR IGNORE INTO bindings(volume,photo) VALUES(?,?)",w.id,leaf.image);
        }
        exec("UPDATE works SET rev=rev+1,title=?,pages=?,offered=0,site=0 WHERE id=?",name,JSON.toJson(pages),w.id);
        return one(w.id);
    }
    Work rename(UUID who,Work item,String title) {
        return write(()->{
            var w=current(who,item);
            return save(who,w,text(title,28,false),w.pages);
        });
    }
    Work edit(UUID who,Work item,int index,String paragraph,Long photo) {
        return write(()->{
            var w=current(who,item);
            check(index>=0 && index<=w.pages.size(),CLOSED);
            var pages=new ArrayList<>(w.pages);
            if(index==pages.size()) pages.add(new Leaf("",0));
            Leaf old=pages.get(index);
            pages.set(index,new Leaf(text(paragraph==null?old.body:paragraph,360,true),photo==null?old.image:photo));
            return save(who,w,w.title,pages);
        });
    }
    private void verifyPages(Work w) throws SQLException {
        check(number("SELECT count(*) FROM bindings b JOIN works p ON p.id=b.photo WHERE b.volume=? AND p.shown=0",
            w.id)==0,"书中还有私人插图。先单独同意展出这些照片，或把图片取下。");
    }
    private Work hang(Work w,boolean site) throws SQLException {
        verifyPages(w);
        if(site) check(number("SELECT count(*) FROM bindings b JOIN works p ON p.id=b.photo WHERE b.volume=? AND p.site=0",w.id)==0,
            "配图尚未同意官网展出。请仅在游戏内展出，或先取下配图。");
        exec("UPDATE works SET rev=rev+1,shown=?,offered=0,site=?,share=? WHERE id=?",System.currentTimeMillis(),site?1:0,
            site?UUID.randomUUID():null,w.id);
        return one(w.id);
    }
    Work publish(UUID who,Work receipt,boolean site) {
        return write(()->{
            var w=current(who,receipt);
            check(w.editable(who),CLOSED);
            if(w.guest==null) return hang(w,site);
            exec("UPDATE works SET rev=rev+1,offered=?,site=? WHERE id=?",System.currentTimeMillis()+86_400_000L,site?1:0,w.id);
            return one(w.id);
        });
    }
    Work approve(UUID who,Work receipt) {
        return write(()->{
            var w=current(who,receipt);
            check(who.equals(w.guest) && w.pending() && !w.published(),"邀请已过期或已取消。");
            return hang(w,w.site);
        });
    }
    Work withdraw(UUID who,Work receipt) {
        return write(()->{
            var w=current(who,receipt);
            check(w.pending() || w.published(),CLOSED);
            String remove="UPDATE works SET rev=rev+1,shown=0,offered=0,site=0,share=NULL WHERE ";
            exec(remove+"id=?",w.id);
            if(w.kind.picture()) exec(remove+"shown>0 AND id IN (SELECT volume FROM bindings WHERE photo=?)",w.id);
            return one(w.id);
        });
    }
    void delete(UUID who,Work receipt) {
        write(()->{
            var w=current(who,receipt);
            check(!w.pending() && !w.published(),"先取消邀约或撤下展览。");
            check(number("SELECT count(*) FROM bindings WHERE photo=?",w.id)==0,"这张相片仍是插图。请先在相应章节中点「取下配图」。");
            exec("DELETE FROM works WHERE id=?",w.id);
            return null;
        });
    }
    @Override public void close() throws SQLException { db.close(); }
}
