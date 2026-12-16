package city.qideng.agents;

import java.nio.charset.StandardCharsets;
import java.security.*;
import java.sql.*;
import java.util.*;
import org.bukkit.NamespacedKey;
import org.bukkit.entity.Player;
import org.bukkit.persistence.PersistentDataType;

/**
 * One authoritative bag per actor in the same SQLite file as the ownership record.
 * For external moves first fence the slot image in SQLite, then change the external inventory,
 * then publish the new image. An uncertain move stays frozen for inspection, never automatic replay.
 */
final class SatchelLedger {
    static final class Account {
        final UUID owner;
        final String actor;
        long rev;
        int made,shipped,taken;
        String last,stamp;
        boolean frozen;
        Satchel bag;
        Account(UUID owner,String actor){this.owner=owner;this.actor=actor;}
    }
    enum Reason { DEPOSIT, RECEIVE, WEAR, STOW, HARVEST, CRAFT, SHIP, FETCH, SORT }
    interface Move { void apply() throws SQLException; }
    private final Connection db;
    private final NamespacedKey exchange;
    SatchelLedger(Connection db,Agents plugin) throws SQLException {
        this.db=db;
        exchange=new NamespacedKey(plugin,"partner-transfer");
        try(var s=db.createStatement()){
            s.execute("""
                CREATE TABLE IF NOT EXISTS companion_bins(
                 marker TEXT PRIMARY KEY, actor TEXT NOT NULL REFERENCES partners(actor), token TEXT NOT NULL)
                """);
            s.execute("""
                CREATE TABLE IF NOT EXISTS companion_bags(
                 actor TEXT PRIMARY KEY REFERENCES partners(actor), owner TEXT UNIQUE NOT NULL REFERENCES partners(owner),
                 rev INTEGER NOT NULL, items BLOB NOT NULL, sha TEXT NOT NULL, stamp TEXT NOT NULL DEFAULT '',
                 made INTEGER NOT NULL DEFAULT 0,shipped INTEGER NOT NULL DEFAULT 0,taken INTEGER NOT NULL DEFAULT 0,
                 last TEXT NOT NULL DEFAULT '',pending TEXT, proposed BLOB)
                """);
        }
    }
    void registerBin(String marker,String actor,String token) throws SQLException {
        edit("INSERT INTO companion_bins(marker,actor,token) VALUES(?,?,?)",marker,actor,token);
    }
    boolean checkBin(String marker,String actor,String token) throws SQLException {
        try(var q=db.prepareStatement("SELECT 1 FROM companion_bins WHERE marker=? AND actor=? AND token=?")){
            q.setString(1,marker);q.setString(2,actor);q.setString(3,token);
            try(var rs=q.executeQuery()){return rs.next();}
        }
    }
    void changeBin(String marker,String actor,String old,String current) throws SQLException {
        edit("UPDATE companion_bins SET token=? WHERE marker=? AND actor=? AND token=?",current,marker,actor,old);
    }
    private static String checksum(String actor,UUID owner,long rev,byte[] data){
        try{
            var hash=MessageDigest.getInstance("SHA-256");
            hash.update((actor+"/"+owner+"/"+rev+"/").getBytes(StandardCharsets.US_ASCII));
            return HexFormat.of().formatHex(hash.digest(data));
        }catch(NoSuchAlgorithmException e){throw new AssertionError(e);}
    }
    private String receipt(Player p){
        return p.getPersistentDataContainer().getOrDefault(exchange,PersistentDataType.STRING,"");
    }
    Account load(Player player,CompanionBook.Profile profile) throws SQLException {
        UUID owner=player.getUniqueId();
        if(!owner.equals(profile.owner()))throw new SQLException("mismatched owner");
        var a=new Account(owner,profile.actor());
        String token=receipt(player);
        try(var s=db.prepareStatement("SELECT * FROM companion_bags WHERE actor=? AND owner=?")){
            s.setString(1,a.actor);s.setString(2,owner.toString());
            try(var r=s.executeQuery()){
                if(r.next()){
                    a.rev=r.getLong("rev");a.made=r.getInt("made");a.shipped=r.getInt("shipped");
                    a.taken=r.getInt("taken");a.last=r.getString("last");a.stamp=r.getString("stamp");
                    var bytes=r.getBytes("items");
                    if(r.getString("pending")!=null||r.getBytes("proposed")!=null||a.rev<0||
                            !token.equals(a.stamp)||!checksum(a.actor,owner,a.rev,bytes).equals(r.getString("sha")))
                        throw new SQLException("unresolved companion storage, retain player and SQLite snapshots");
                    a.bag=Satchel.unpack(bytes);
                    return a;
                }
            }
        }
        if(!token.isEmpty())throw new SQLException("missing matching compartment");
        a.stamp=a.last="";
        a.bag=Satchel.blank();
        var bytes=a.bag.pack();
        edit("INSERT INTO companion_bags(actor,owner,rev,items,sha) VALUES(?,?,0,?,?)",
            a.actor,owner.toString(),bytes,checksum(a.actor,owner,0,bytes));
        return a;
    }
    private void edit(String sql,Object... args) throws SQLException {
        try(var stmt=db.prepareStatement(sql)){
            for(int i=0;i<args.length;i++)stmt.setObject(i+1,args[i]);
            if(stmt.executeUpdate()!=1)throw new SQLException("outdated companion inventory");
        }
    }
    /** A no-op external validation must leave both stores untouched. */
    boolean exchange(Player p,Account a,Satchel after,Reason reason,Move external) throws SQLException {
        boolean withOwner=reason==Reason.DEPOSIT||reason==Reason.RECEIVE;
        if(a==null||a.frozen||a.bag==after||!a.owner.equals(p.getUniqueId())||
                !a.stamp.equals(receipt(p))||withOwner&&external==null)throw new SQLException("companion stock unavailable");
        var packed=after.pack();
        long next=Math.addExact(a.rev,1L);
        String digest=checksum(a.actor,a.owner,next,packed);
        String ticket=reason.name()+"-"+UUID.randomUUID();
        String stamp=withOwner?ticket:a.stamp;
        int craft=reason==Reason.CRAFT?1:0,out=reason==Reason.SHIP?1:0,in=reason==Reason.FETCH?1:0;
        a.frozen=true;
        try{
            if(external!=null){
                edit("UPDATE companion_bags SET pending=?,proposed=? WHERE actor=? AND owner=? AND rev=? AND pending IS NULL",
                    ticket,packed,a.actor,a.owner.toString(),a.rev);
                external.apply();
                if(withOwner)p.getPersistentDataContainer().set(exchange,PersistentDataType.STRING,stamp);
            }
            edit("""
                UPDATE companion_bags SET items=?,sha=?,stamp=?,rev=?,made=made+?,shipped=shipped+?,taken=taken+?,
                    last=?,pending=NULL,proposed=NULL WHERE actor=? AND owner=? AND rev=? AND pending IS ?
                """,packed,digest,stamp,next,craft,out,in,reason.name(),a.actor,a.owner.toString(),a.rev,external==null?null:ticket);
            a.rev=next;a.bag=after;a.made+=craft;a.shipped+=out;a.taken+=in;a.stamp=stamp;a.last=reason.name();
            a.frozen=false;
            return true;
        }catch(SQLException|RuntimeException fault){
            // Keep the fence closed. A crash can never re-run a withdrawal by opening the menu again.
            throw fault;
        }
    }
}
