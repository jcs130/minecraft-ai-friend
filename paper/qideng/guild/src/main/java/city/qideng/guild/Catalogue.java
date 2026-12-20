package city.qideng.guild;

import java.io.*;
import javax.imageio.ImageIO;
import javax.imageio.stream.MemoryCacheImageInputStream;
import javax.imageio.stream.MemoryCacheImageOutputStream;
import java.nio.file.Path;
import java.sql.*;
import java.util.*;
import java.util.regex.Pattern;

import static city.qideng.guild.Ledger.JSON;

/**
 * Public reading room. Never accepts an actor, account, raw work id, filename, or SQL from a client.
 * Every request uses a fresh short read transaction. Only the writer in AlbumStore can grant rights.
 */
final class Catalogue {
    private static final String EDITION="w.shown>0 AND w.offered=0 AND w.site=1 AND w.share IS NOT NULL";
    private static final String PHOTO="w.kind IN ('PHOTO','ART')";
    private static final String BOOK="w.kind IN ('BOOK','NOTE')";
    private static final String PUBLIC="w.share,w.kind,w.title,w.byline,w.shown";
    private static final String KEY="[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";
    private static final Pattern INDEX=Pattern.compile("(gallery|library)/([1-9][0-9]{0,3})");
    private static final Pattern READ=Pattern.compile("(image|thumb|work)/("+KEY+")");
    private static final int SIZE=12;

    record Entry(String key,String kind,String title,String by,long published) {}
    record Page(String text,String image) {}
    record Volume(Entry work,List<Page> pages) {}
    record Shelf(List<Entry> items,int total,int page,int pages) {}
    private final String database;
    Catalogue(Path db) { database="jdbc:sqlite:"+db.toAbsolutePath().toUri().toASCIIString()+"?mode=ro"; }

    private static PreparedStatement query(Connection db,String sql,Object... args) throws SQLException {
        var st=db.prepareStatement(sql);
        try {
            for(int i=0;i<args.length;i++) st.setObject(i+1,args[i]);
            return st;
        } catch(SQLException e) { st.close();throw e; }
    }
    private static Entry entry(ResultSet r) throws SQLException {
        return new Entry(r.getString("share"),r.getString("kind"),r.getString("title"),r.getString("byline"),r.getLong("shown"));
    }
    private static byte[] list(Connection db,String type,int page) throws SQLException {
        String from=" FROM works w WHERE "+EDITION+" AND "+(type.equals("gallery")?PHOTO:BOOK);
        int total;
        try(var q=query(db,"SELECT count(*)"+from);var r=q.executeQuery()) { total=r.next()?r.getInt(1):0; }
        var list=new ArrayList<Entry>();
        try(var q=query(db,"SELECT "+PUBLIC+from+" ORDER BY w.shown DESC,w.share LIMIT ? OFFSET ?",SIZE,(page-1)*SIZE);
            var r=q.executeQuery()) {
            while(r.next()) list.add(entry(r));
        }
        return json(new Shelf(List.copyOf(list),total,page,(total+SIZE-1)/SIZE));
    }
    private static byte[] json(Object value) { return JSON.toJson(value).getBytes(java.nio.charset.StandardCharsets.UTF_8); }
    private static byte[] volume(Connection db,String key) throws SQLException {
        try(var q=query(db,"SELECT "+PUBLIC+",w.pages FROM works w WHERE "+EDITION+" AND w.share=?",key);
            var r=q.executeQuery()) {
            if(!r.next()) return null;
            Entry work=entry(r);
            List<Page> pages=new ArrayList<>();
            for(var leaf:JSON.fromJson(r.getString("pages"),AlbumStore.Leaf[].class)) {
                String ref=null;
                if(leaf.image()>0) {
                    try(var st=query(db,"SELECT w.share FROM bindings b JOIN works w ON w.id=b.photo "+
                            "JOIN works v ON b.volume=v.id WHERE "+EDITION+" AND "+PHOTO+
                            " AND v.share=? AND w.id=? AND w.author=v.author AND w.guest IS NULL",key,leaf.image());
                        var match=st.executeQuery()) {
                        if(!match.next()) return null;
                        ref=match.getString(1);
                    }
                }
                pages.add(new Page(leaf.body(),ref));
            }
            return json(new Volume(work,List.copyOf(pages)));
        }
    }
    private static byte[] image(Connection db,String key) throws SQLException {
        try(var st=query(db,"SELECT p.png FROM works w JOIN plates p ON p.id=w.id WHERE "+EDITION+
                " AND "+PHOTO+" AND w.share=? AND length(p.png) BETWEEN 45 AND 2300000",key);
            var r=st.executeQuery()) {
            return r.next()?r.getBytes(1):null;
        }
    }
    // Thumbnails are computed for a single approved request, with no disk cache. Only
    // the server's normalized, metadata-free 768px plate ever reaches the PNG codec.
    private static byte[] preview(byte[] image) throws SQLException {
        if(image==null) return null;
        var reader=ImageIO.getImageReadersByFormatName("png").next();
        var writer=ImageIO.getImageWritersByFormatName("png").next();
        try(var input=new MemoryCacheImageInputStream(new ByteArrayInputStream(image));
                var bytes=new ByteArrayOutputStream();
                var output=new MemoryCacheImageOutputStream(bytes)) {
            reader.setInput(input,true,true);
            if(reader.getWidth(0)!=768 || reader.getHeight(0)!=768) return null;
            var params=reader.getDefaultReadParam();
            params.setSourceSubsampling(3,3,0,0);
            writer.setOutput(output);
            writer.write(reader.read(0,params));
            output.flush();
            return bytes.toByteArray();
        } catch(IOException e) { throw new SQLException("public preview unavailable"); }
        finally { reader.dispose();writer.dispose(); }
    }
    byte[] read(String request) throws SQLException {
        var index=INDEX.matcher(request);
        var one=READ.matcher(request);
        boolean entries=index.matches();
        if(!entries && !one.matches()) return null;
        try(var db=DriverManager.getConnection(database); var statement=db.createStatement()) {
            statement.execute("PRAGMA query_only=ON");
            statement.execute("PRAGMA busy_timeout=300");
            db.setAutoCommit(false);
            try {
                if(entries) return list(db,index.group(1),Integer.parseInt(index.group(2)));
                return switch(one.group(1)) {
                    case "image" -> image(db,one.group(2));
                    case "thumb" -> preview(image(db,one.group(2)));
                    default -> volume(db,one.group(2));
                };
            } finally { db.rollback(); }
        }
    }
}
