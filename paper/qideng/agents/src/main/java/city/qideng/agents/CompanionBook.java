package city.qideng.agents;

import java.nio.file.Path;
import java.sql.*;
import java.util.*;

/** Personal settings and bounded milestones only. No chat, GPS history or private audio. */
final class CompanionBook implements AutoCloseable {
    record Profile(UUID owner, String actor, int role, String alias, boolean enabled, int days, int lessons, int care) {
        String display(String account) { return alias.isEmpty() ? account+"的伙伴" : alias; }
        Persona persona() { return Persona.values()[role]; }
    }

    record Welcome(Profile profile, boolean gift) {}
    /** Confirmed effects, never intentions, coordinates or chat. All counters belong to the stable actor. */
    record Journal(int answer, int home, int wheat, int carrots, int potatoes, int beets, int wards) {
        static final Journal EMPTY=new Journal(0,0,0,0,0,0,0);
        int harvests(){return wheat+carrots+potatoes+beets;}
        int stamps(Profile q){
            return (answer>0?1:0)+(home>0?1:0)+(harvests()>0?1:0)+(q.lessons()>0?1:0)
                +(q.care()>0?1:0)+(wards>0?1:0)+(q.days()>1?1:0);
        }
        String bond(Profile q){
            int n=stamps(q);
            return n<2?"初遇":n<4?"相识":n<6?"默契":"知己";
        }
    }
    enum Mark { ANSWER, HOME, WHEAT, CARROTS, POTATOES, BEETS, WARDS }

    private final Connection db;
    SatchelLedger storage(Agents plugin) throws SQLException {return new SatchelLedger(db,plugin);}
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
            s.execute("PRAGMA foreign_keys=ON");
            s.execute("""
                CREATE TABLE IF NOT EXISTS companion_outfits(
                 actor TEXT NOT NULL REFERENCES partners(actor),role INTEGER NOT NULL,outfit INTEGER NOT NULL,
                 voice TEXT NOT NULL, model TEXT NOT NULL DEFAULT '', PRIMARY KEY(actor,role))
                """);
            boolean models=false;
            try(var r=s.executeQuery("PRAGMA table_info(companion_outfits)")){
                while(r.next())if("model".equals(r.getString("name")))models=true;
            }
            if(!models)s.execute("ALTER TABLE companion_outfits ADD COLUMN model TEXT NOT NULL DEFAULT ''");
            s.execute("""
                CREATE TABLE IF NOT EXISTS companion_identity(
                    actor TEXT PRIMARY KEY REFERENCES partners(actor), temper TEXT NOT NULL, origin TEXT NOT NULL,
                    wish TEXT NOT NULL)
                """);
            // A link is a small pointer. The base name, story, role, wardrobe and stock remain untouched.
            s.execute("""
                CREATE TABLE IF NOT EXISTS companion_link(
                    actor TEXT PRIMARY KEY REFERENCES partners(actor), slot TEXT NOT NULL)
                """);
            s.execute("""
                CREATE TABLE IF NOT EXISTS companion_edits(
                    actor TEXT NOT NULL REFERENCES partners(actor), slot TEXT NOT NULL, alias TEXT NOT NULL,
                    temper TEXT NOT NULL, origin TEXT NOT NULL, wish TEXT NOT NULL, voice TEXT NOT NULL,
                    PRIMARY KEY(actor,slot))
                """);
            s.execute("""
                CREATE TABLE IF NOT EXISTS companion_lines(
                    actor TEXT NOT NULL REFERENCES partners(actor), slot TEXT NOT NULL,
                    greeting TEXT NOT NULL, manner TEXT NOT NULL, PRIMARY KEY(actor,slot))
                """);
            s.execute("""
                CREATE TABLE IF NOT EXISTS companion_likes(
                    actor TEXT PRIMARY KEY REFERENCES partners(actor), topics TEXT NOT NULL)
                """);
            s.execute("""
                CREATE TABLE IF NOT EXISTS companion_journal(
                    actor TEXT PRIMARY KEY REFERENCES partners(actor),answer INTEGER NOT NULL DEFAULT 0,
                    home INTEGER NOT NULL DEFAULT 0,wheat INTEGER NOT NULL DEFAULT 0,carrots INTEGER NOT NULL DEFAULT 0,
                    potatoes INTEGER NOT NULL DEFAULT 0,beets INTEGER NOT NULL DEFAULT 0,wards INTEGER NOT NULL DEFAULT 0)
                """);
        }
    }
    synchronized CompanionStyles.Style appearance(Profile profile) throws SQLException {
        try(var s=db.prepareStatement("SELECT outfit,voice,model FROM companion_outfits WHERE actor=? AND role=?")){
            s.setString(1,profile.actor());s.setInt(2,profile.role());
            try(var r=s.executeQuery()){
                return r.next()?new CompanionStyles.Style(r.getInt(1),r.getString(2),r.getString(3)):null;
            }
        }
    }
    synchronized void appearance(Profile p,CompanionStyles.Style style) throws SQLException {
        update("INSERT INTO companion_outfits(actor,role,outfit,voice,model) VALUES(?,?,?,?,?) "
            +"ON CONFLICT(actor,role) DO UPDATE SET outfit=excluded.outfit, voice=excluded.voice, model=excluded.model",
            p.actor(),p.role(),style.outfit(),style.voice(),style.model());
    }
    synchronized CharacterSheet persona(String actor)throws SQLException {
        try(var s=db.prepareStatement("SELECT temper,origin,wish FROM companion_identity WHERE actor=?")){
            s.setString(1,actor);
            try(var r=s.executeQuery()){
                return r.next()?new CharacterSheet(CharacterSheet.Temper.valueOf(r.getString(1)),r.getString(2),r.getString(3))
                    :CharacterSheet.DEFAULT;
            }
        }
    }
    synchronized void persona(String actor,CharacterSheet value)throws SQLException {
        update("INSERT INTO companion_identity(actor,temper,origin,wish) VALUES(?,?,?,?) "
            +"ON CONFLICT(actor) DO UPDATE SET temper=excluded.temper,origin=excluded.origin,wish=excluded.wish",
            actor,value.temper().name(),value.origin(),value.wish());
    }
    synchronized String link(String actor)throws SQLException {
        try(var s=db.prepareStatement("SELECT slot FROM companion_link WHERE actor=?")){
            s.setString(1,actor);
            try(var r=s.executeQuery()){return r.next()?r.getString(1):"";}
        }
    }
    synchronized void link(String actor,String slot)throws SQLException {
        if(slot.isEmpty()){
            try(var s=db.prepareStatement("DELETE FROM companion_link WHERE actor=?")){
                s.setString(1,actor);s.executeUpdate();
            }
        }else update("INSERT INTO companion_link(actor,slot) VALUES(?,?) ON CONFLICT(actor) DO UPDATE SET slot=excluded.slot",
            actor,slot);
    }
    synchronized ModelRoles.Setting edited(String actor,ModelRoles.Setting original)throws SQLException {
        try(var s=db.prepareStatement("SELECT alias,temper,origin,wish,voice FROM companion_edits WHERE actor=? AND slot=?")){
            s.setString(1,actor);s.setString(2,original.slot());
            try(var r=s.executeQuery()){
                if(!r.next())return original;
                return original.edit(r.getString(1),new CharacterSheet(CharacterSheet.Temper.valueOf(r.getString(2)),
                    r.getString(3),r.getString(4)),r.getString(5));
            }
        }
    }
    synchronized void edit(String actor,ModelRoles.Setting value)throws SQLException {
        var sheet=value.sheet();
        update("INSERT INTO companion_edits(actor,slot,alias,temper,origin,wish,voice) VALUES(?,?,?,?,?,?,?) "
            +"ON CONFLICT(actor,slot) DO UPDATE SET alias=excluded.alias, temper=excluded.temper, origin=excluded.origin, "
            +"wish=excluded.wish, voice=excluded.voice",
            actor,value.slot(),value.alias(),sheet.temper().name(),sheet.origin(),sheet.wish(),value.voice());
    }
    synchronized ModelRoles.Lines lines(String actor,String slot)throws SQLException {
        try(var s=db.prepareStatement("SELECT greeting,manner FROM companion_lines WHERE actor=? AND slot=?")){
            s.setString(1,actor);s.setString(2,slot);
            try(var r=s.executeQuery()){
                return r.next()?new ModelRoles.Lines(r.getString(1),r.getString(2)):ModelRoles.Lines.EMPTY;
            }
        }
    }
    synchronized void lines(String actor,String slot,ModelRoles.Lines next)throws SQLException {
        update("INSERT INTO companion_lines(actor,slot,greeting,manner) VALUES(?,?,?,?) "
            +"ON CONFLICT(actor,slot) DO UPDATE SET greeting=excluded.greeting,manner=excluded.manner",
            actor,slot,next.greeting(),next.manner());
    }
    synchronized String interests(String actor)throws SQLException {
        try(var s=db.prepareStatement("SELECT topics FROM companion_likes WHERE actor=?")){
            s.setString(1,actor);
            try(var r=s.executeQuery()){
                return r.next()?r.getString(1):"";
            }
        }
    }
    synchronized void interests(String actor,String topics)throws SQLException {
        if(topics.isEmpty()){
            try(var s=db.prepareStatement("DELETE FROM companion_likes WHERE actor=?")){
                s.setString(1,actor);s.executeUpdate();
            }
            return;
        }
        if(!topics.matches("[一-鿿、]{1,128}"))throw new IllegalArgumentException("invalid preference");
        update("INSERT INTO companion_likes(actor,topics) VALUES(?,?) "
            +"ON CONFLICT(actor) DO UPDATE SET topics=excluded.topics",actor,topics);
    }
    synchronized Journal journal(String actor) throws SQLException {
        try(var s=db.prepareStatement("SELECT answer,home,wheat,carrots,potatoes,beets,wards FROM companion_journal WHERE actor=?")){
            s.setString(1,actor);
            try(var r=s.executeQuery()){
                if(!r.next())return Journal.EMPTY;
                return new Journal(r.getInt(1),r.getInt(2),r.getInt(3),r.getInt(4),r.getInt(5),r.getInt(6),r.getInt(7));
            }
        }
    }
    synchronized Journal mark(String actor,Mark event) throws SQLException {
        String key=event.name().toLowerCase(Locale.ROOT);
        int limit=(event==Mark.HOME||event==Mark.ANSWER)?1:999999;
        update("INSERT INTO companion_journal(actor,"+key+") VALUES(?,1) ON CONFLICT(actor) DO UPDATE SET "
                +key+"=MIN("+limit+","+key+"+1)",actor);
        return journal(actor);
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
    synchronized Welcome meet(UUID owner,boolean gift) throws SQLException {
        long day=System.currentTimeMillis()/86400000L;
        var p=get(owner);
        if(p==null && gift)return new Welcome(setActive(owner,true),true);
        // No backfill over an existing decision. In particular, paused is not unclaimed.
        if(p==null || !p.enabled() || p.days()>=99999)return new Welcome(p,false);
        update("UPDATE partners SET days=MIN(99999,days+CASE WHEN last_day<? THEN 1 ELSE 0 END),last_day=MAX(last_day,?) WHERE owner=?",
               day,day,owner.toString());
        return new Welcome(get(owner),false);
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
