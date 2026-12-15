package city.qideng.agents;

import java.nio.file.Path;
import java.sql.*;
import java.util.*;

/** Personal settings and bounded milestones only. No chat, GPS history or private audio. */
final class CompanionBook implements AutoCloseable {
    record Profile(UUID owner, String actor, int role, String alias, boolean enabled, int days, int lessons, int care) {
        String name() { return alias.isEmpty() ? Persona.values()[role].name : alias; }
        Persona persona() { return Persona.values()[role]; }
    }

    private final Connection db;
    CompanionBook(Path file) throws SQLException {
        db=DriverManager.getConnection("jdbc:sqlite:"+file.toAbsolutePath());
        try (Statement s=db.createStatement()) {
            s.execute("PRAGMA busy_timeout=100");
            s.execute("PRAGMA journal_mode=WAL");
            s.execute("""
                CREATE TABLE IF NOT EXISTS partners(
                    owner TEXT PRIMARY KEY, actor TEXT NOT NULL UNIQUE,
                    role INTEGER NOT NULL CHECK(role BETWEEN 0 AND 5),
                    alias TEXT NOT NULL DEFAULT '', active INTEGER NOT NULL CHECK(active IN (0,1)),
                    last_day INTEGER NOT NULL, days INTEGER NOT NULL DEFAULT 1,
                    lessons INTEGER NOT NULL DEFAULT 0, care INTEGER NOT NULL DEFAULT 0)
                """);
        }
    }
    synchronized Profile get(UUID owner) throws SQLException {
        try (var s=db.prepareStatement("SELECT * FROM partners WHERE owner=?")) {
            s.setString(1,owner.toString());
            try(var rs=s.executeQuery()){
                if(!rs.next())return null;
                return new Profile(owner,rs.getString("actor"),rs.getInt("role"),rs.getString("alias"),
                    rs.getBoolean("active"),rs.getInt("days"),rs.getInt("lessons"),rs.getInt("care"));
            }
        }
    }
    private void update(String sql,Object... args) throws SQLException {
        try(var statement=db.prepareStatement(sql)){
            for(int i=0;i<args.length;i++)statement.setObject(i+1,args[i]);
            if(statement.executeUpdate()!=1)throw new SQLException("unexpected partner change");
        }
    }
    synchronized Profile setActive(UUID owner,boolean active) throws SQLException {
        long day=System.currentTimeMillis()/86400000L;
        if(get(owner)==null) {
            if(!active)return null;
            update("INSERT INTO partners(owner,actor,role,active,last_day) VALUES(?,?,?,1,?)",
                owner.toString(),"buddy_"+UUID.randomUUID().toString().replace("-",""),
                Math.floorMod(owner.hashCode(),Persona.values().length),day);
        } else {
            update("UPDATE partners SET active=? WHERE owner=?",active?1:0,owner.toString());
        }
        return get(owner);
    }
    synchronized Profile meet(UUID owner) throws SQLException {
        long day=System.currentTimeMillis()/86400000L;
        var p=get(owner);
        if(p==null || !p.enabled())return p;
        update("UPDATE partners SET days=MIN(99999,days+CASE WHEN last_day<? THEN 1 ELSE 0 END),last_day=MAX(last_day,?) WHERE owner=?",
               day,day,owner.toString());
        return get(owner);
    }
    synchronized Profile identity(UUID owner, int role, String alias) throws SQLException {
        if(role<0||role>=Persona.values().length||(!alias.isEmpty()&&!PartnerPolicy.validName(alias)))throw new IllegalArgumentException();
        update("UPDATE partners SET role=?,alias=? WHERE owner=?",role,alias,owner.toString());
        return get(owner);
    }
    synchronized Profile remember(UUID owner,boolean learned) throws SQLException {
        update(learned?"UPDATE partners SET lessons=1 WHERE owner=?":
                "UPDATE partners SET care=MIN(99999,care+1) WHERE owner=?",owner.toString());
        return get(owner);
    }
    @Override public void close() throws SQLException { db.close(); }
}
