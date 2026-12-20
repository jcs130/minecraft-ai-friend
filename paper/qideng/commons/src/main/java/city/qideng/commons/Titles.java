package city.qideng.commons;

import java.io.IOException;
import java.sql.*;
import java.util.*;

/** Authoritative UUID/plot bijection. Only the server thread can advance a record.
 *  Keep the durable write ahead of each permission change and each one-shot kit. */
final class Titles implements AutoCloseable {
    static final int OWNER=1, OPEN=2, LIGHT=4, PLANT=8, TOWN=16, HELLO=32, BOARD=64;
    static final int ARRIVED=128, STOCK=256, ALL=127;
    record Card(UUID owner,Parcel site,int marks,boolean quiet,long reminded) {
        boolean has(int bits) { return (marks&bits)==bits; }
        boolean finished() { return has(ALL); }
        boolean active() { return !quiet && !finished() && site!=null; }
        int count() { return Integer.bitCount(marks&ALL); }
        int next() { return Integer.lowestOneBit(ALL&~marks); }
        Card advance(int flags) { return new Card(owner,site,marks|flags,quiet,reminded); }
        Card reminded(long now) { return new Card(owner,site,marks,quiet,now); }
        Card pause(boolean value) { return new Card(owner,site,marks,value,reminded); }
    }
    private final Connection db;
    private final Map<UUID,Card> cards=new HashMap<>();
    private final Map<Integer,UUID> owners=new HashMap<>();
    private final Runnable alarm;
    private boolean failed;
    Titles(GardenWorld.Estate estate,Runnable alarm) throws SQLException, IOException {
        this.alarm=alarm;
        db=DriverManager.getConnection("jdbc:sqlite:"+estate.registry().toAbsolutePath());
        try(var s=db.createStatement()) {
            s.execute("PRAGMA journal_mode=WAL");
            s.execute("PRAGMA synchronous=FULL");
            s.execute("PRAGMA busy_timeout=100");
            if(estate.fresh()) {
                s.execute("CREATE TABLE identity (stamp TEXT PRIMARY KEY NOT NULL)");
                try(var p=db.prepareStatement("INSERT INTO identity VALUES (?)")) {
                    p.setString(1,estate.identity()); p.executeUpdate();
                }
                s.execute("CREATE TABLE deeds (owner TEXT PRIMARY KEY NOT NULL,slot INTEGER UNIQUE,"+
                    "marks INTEGER NOT NULL,quiet INTEGER NOT NULL,reminded INTEGER NOT NULL)");
            }
            try(var r=s.executeQuery("PRAGMA quick_check")) {
                if(!r.next() || !"ok".equals(r.getString(1))) throw new IOException("damaged homestead ledger");
            }
            try(var r=s.executeQuery("SELECT stamp FROM identity")) {
                if(!r.next() || !estate.identity().equals(r.getString(1)) || r.next()) throw new IOException("homestead identity");
            }
            try(var r=s.executeQuery("SELECT owner,slot,marks,quiet,reminded FROM deeds")) {
                while(r.next()) {
                    UUID id=UUID.fromString(r.getString(1));
                    int n=r.getInt(2);
                    var site=r.wasNull()?null:Parcel.fromSlot(n);
                    var c=new Card(id,site,r.getInt(3),r.getInt(4)!=0,r.getLong(5));
                    if(site!=null && site.sample() || !id.toString().equals(r.getString(1)) || c.has(OWNER)!=(site!=null)
                        || c.marks<0 || c.marks>511 || site==null && c.marks!=0 || cards.put(id,c)!=null
                        || site!=null && owners.put(n,id)!=null) throw new IOException("invalid deed");
                }
            }
        } catch(IOException | SQLException | RuntimeException e) { db.close();throw e; }
    }
    Card card(UUID id) {
        Card c=cards.get(id);
        return c!=null?c:new Card(id,null,0,false,0);
    }
    boolean ready() { return !failed; }
    boolean owns(UUID id,int slot) { return !failed && slot>=0 && id.equals(owners.get(slot)); }
    boolean occupied(int slot) { return !failed && slot>=0 && owners.containsKey(slot); }
    int count() { return owners.size(); }
    Parcel next(Parcel.Style style) {
        for(int i=style.ordinal();i<Parcel.LIMIT;i+=Parcel.Style.values().length)
            if(!Parcel.sample(i) && !owners.containsKey(i)) return Parcel.fromSlot(i);
        return null;
    }
    boolean issue(UUID id,Parcel site) {
        if(card(id).site!=null || site==null || site.sample() || owners.containsKey(site.slot())
                || !site.equals(Parcel.fromSlot(site.slot()))) return false;
        return update(new Card(id,site,OWNER,card(id).quiet,System.currentTimeMillis()));
    }
    boolean update(Card c) {
        if(failed) return false;
        var old=card(c.owner);
        if(c.site!=null && c.site.sample() || !c.has(old.marks) || old.site!=null && !old.site.equals(c.site)
                || c.site==null && c.marks!=0 || c.has(OWNER)!=(c.site!=null))
            throw new IllegalArgumentException("invalid title change");
        if(old.equals(c)) return true;
        try(var p=db.prepareStatement("INSERT INTO deeds(owner,slot,marks,quiet,reminded) VALUES(?,?,?,?,?) "+
                "ON CONFLICT(owner) DO UPDATE SET slot=excluded.slot,marks=excluded.marks,"+
                "quiet=excluded.quiet,reminded=excluded.reminded WHERE (deeds.slot IS NULL OR deeds.slot=excluded.slot) "+
                "AND (deeds.marks & excluded.marks)=deeds.marks")) {
            p.setString(1,c.owner.toString());
            if(c.site!=null) p.setInt(2,c.site.slot()); else p.setNull(2,Types.INTEGER);
            p.setInt(3,c.marks);p.setInt(4,c.quiet?1:0);p.setLong(5,c.reminded);
            if(p.executeUpdate()!=1) throw new SQLException("ledger change");
            cards.put(c.owner,c);
            if(c.site!=null) owners.put(c.site.slot(),c.owner);
            return true;
        } catch(SQLException e) { failed=true;alarm.run();return false; }
    }
    @Override public void close() throws SQLException { failed=true;db.close(); }
}
