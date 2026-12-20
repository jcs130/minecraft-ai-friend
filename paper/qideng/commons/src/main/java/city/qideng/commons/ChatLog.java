package city.qideng.commons;

import city.qideng.ui.Desk;
import java.time.*;
import java.time.format.DateTimeFormatter;
import java.util.*;

/** Client-session inbox only. Neither message bodies nor screen drafts go to SQLite. */
final class ChatLog {
    private static final DateTimeFormatter CLOCK=DateTimeFormatter.ofPattern("HH:mm").withZone(ZoneId.of("Asia/Shanghai"));
    record Line(boolean mine,String time,String words) {}
    record Bubble(boolean mine,String time,List<String> rows) {}
    record History(List<Bubble> page,int offset,int last) {}
    private static final class ThreadLog {
        final Deque<Line> lines=new ArrayDeque<>();
        int unread;
        long last;
    }
    private final Map<UUID,LinkedHashMap<String,ThreadLog>> users=new HashMap<>();
    private long sequence;
    void append(UUID owner,String actor,boolean mine,String words) {
        var user=users.computeIfAbsent(owner,k->new LinkedHashMap<>());
        var chat=user.remove(actor);
        if(chat==null) chat=new ThreadLog();
        user.put(actor,chat);
        while(user.size()>144) user.pollFirstEntry();
        if(chat.lines.size()>=36) chat.lines.removeFirst();
        chat.lines.addLast(new Line(mine,CLOCK.format(Instant.now()),words));
        if(!mine) chat.unread=Math.min(36,chat.unread+1);
        chat.last=++sequence;
    }
    int unread(UUID owner) {
        var user=users.get(owner);
        return user==null?0:user.values().stream().mapToInt(c->c.unread).sum();
    }
    int unread(UUID owner,String key) {
        var chat=get(owner,key);
        return chat==null?0:chat.unread;
    }
    long order(UUID owner,String key) {
        var chat=get(owner,key);
        return chat==null?0:chat.last;
    }
    private ThreadLog get(UUID owner,String key) {
        var user=users.get(owner);
        return user==null?null:user.get(key);
    }
    void clear(UUID owner,String key) {
        var user=users.get(owner);
        if(user!=null) user.remove(key);
    }
    void leave(UUID owner) { users.remove(owner); }
    History page(UUID owner,String key,int offset,boolean read) {
        var chat=get(owner,key);
        if(chat==null) return new History(List.of(),0,0);
        if(read) chat.unread=0;
        var bubbles=new ArrayList<Bubble>();
        for(Line line:chat.lines) {
            var rows=Desk.split(line.words,146);
            for(int j=0;j<rows.size();j+=4)
                bubbles.add(new Bubble(line.mine,line.time,List.copyOf(rows.subList(j,Math.min(j+4,rows.size())))));
        }
        // Pack backwards so the newest message is always visible. Never clip long messages.
        List<List<Bubble>> pages=new ArrayList<>();
        List<Bubble> here=new ArrayList<>();
        int free=15;
        for(var bubble:bubbles.reversed()) {
            int used=bubble.rows.size()+2;
            if(free<used) { pages.add(here); here=new ArrayList<>(); free=15; }
            here.addFirst(bubble);
            free-=used;
        }
        pages.add(here);
        int which=Math.clamp(offset,0,pages.size()-1);
        return new History(pages.get(which),which,pages.size()-1);
    }
}
