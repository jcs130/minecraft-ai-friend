package city.qideng.guild;

import java.util.*;
import java.nio.file.*;
import java.sql.*;
import static city.qideng.guild.AlbumStore.*;

public final class AlbumPrivacy {
    static int checks;
    static void must(boolean test) { if(!test) throw new AssertionError(checks+1); checks++; }
    static void denied(Runnable op) {
        try { op.run(); throw new AssertionError("unexpected access "+(checks+1)); }
        catch(Ledger.Refused ok) { checks++; }
    }
    static final UUID a=UUID.randomUUID(), b=UUID.randomUUID(), c=UUID.randomUUID();
    public static void main(String[] args) throws Exception {
        Path base=Path.of(args[0]);
        if(Files.exists(base)) throw new IllegalArgumentException("new file only");
        var roll=new Darkroom.Roll(new byte[]{11},new byte[4][16384],0,0);
        Work stamp;
        try(var db=new AlbumStore(base)) {
            var original=db.create(a,"Sample",null,Kind.PHOTO,"private",null,roll);
            must(db.mine(b,false,0).isEmpty() && db.selected(b)==null && db.exhibits().isEmpty());
            denied(()->db.picture(c,original.id()));
            denied(()->db.display(b,original.id()));
            denied(()->db.edit(c,original,0,"x",null));
            var titled=db.rename(a,original,"one");
            denied(()->db.rename(a,original,"replay"));
            denied(()->db.edit(a,titled,0,"/login abc",null));
            denied(()->db.edit(a,titled,0,"\ue001",null));
            denied(()->db.edit(a,titled,0,"X\u202eY",null));
            denied(()->db.edit(a,titled,0,"z".repeat(361),null));
            var diary=db.create(a,"Sample",null,Kind.NOTE,"note","hello",null);
            var illustrated=db.edit(a,diary,0,null,titled.id());
            denied(()->db.publish(a,illustrated,false));
            denied(()->db.delete(a,titled));
            var wall=db.publish(a,titled,false);
            must(wall.published() && !wall.site() && wall.publicKey()==null);
            denied(()->db.publish(a,illustrated,true));
            denied(()->db.display(c,wall.id()));
            var exhibit=db.publish(a,illustrated,false);
            must(db.get(b,exhibit.id()).published() && !exhibit.site());
            var privateImage=db.withdraw(a,wall);
            denied(()->db.get(c,exhibit.id()));
            denied(()->db.get(c,wall.id()));
            denied(()->db.publish(a,illustrated,false));
            var publicImage=db.publish(a,privateImage,true);
            var publicJournal=db.publish(a,db.get(a,exhibit.id()),true);
            must(publicJournal.site() && publicJournal.publicKey()!=null && publicImage.site());
            var again=db.withdraw(a,publicImage);
            must(db.papers(0).isEmpty() && db.get(a,publicJournal.id()).publicKey()==null);
            must(!db.publish(a,again,true).publicKey().equals(publicImage.publicKey()));
            var pair=db.create(a,"Sample",b,Kind.PHOTO,"walk",null,roll);
            must(db.selected(a).id()==pair.id() && db.selected(b).id()==pair.id());
            var mine=db.create(b,"Other",null,Kind.BOOK,"two","book",null);
            denied(()->db.edit(b,mine,0,null,pair.id()));
            denied(()->db.edit(a,db.get(a,diary.id()),0,null,pair.id()));
            denied(()->db.rename(b,pair,"not mine"));
            denied(()->db.publish(b,pair,false));
            var req=db.publish(a,pair,true);
            must(req.pending() && !req.published() && req.site() && req.publicKey()==null);
            denied(()->db.approve(a,req));
            denied(()->db.approve(c,req));
            denied(()->db.picture(c,req.id()));
            denied(()->db.rename(a,req,"changed"));
            var declined=db.withdraw(b,req);
            denied(()->db.approve(b,req));
            var request=db.publish(a,declined,false);
            var duo=db.approve(b,request);
            must(duo.published() && !duo.site() && duo.publicKey()==null);
            denied(()->db.approve(b,request));
            denied(()->db.delete(a,duo));
            denied(()->db.withdraw(c,duo));
            var gone=db.withdraw(b,duo);
            denied(()->db.get(c,duo.id()));
            db.delete(b,gone);
            denied(()->db.get(a,gone.id()));
            must(db.selected(a)==null && db.selected(b)==null);
            var painting=db.imported(b,"Other","stamp",roll);
            denied(()->db.imported(b,"Other","stamp",roll));
            db.delete(b,painting);
            denied(()->db.imported(b,"Other","stamp",roll));
            var another=db.create(a,"Sample",b,Kind.PHOTO,"expires",null,roll);
            stamp=db.publish(a,another,true);
        }
        try(var sql=DriverManager.getConnection("jdbc:sqlite:"+base);var q=sql.prepareStatement("UPDATE works SET offered=1 WHERE id=?")) {
            q.setLong(1,stamp.id()); must(q.executeUpdate()==1);
        }
        try(var db=new AlbumStore(base)) {
            denied(()->db.approve(b,stamp));
            must(db.selected(b).id()==stamp.id() && db.approvals(b)==0);
            must(db.get(a,stamp.id()).editable(a));
            var book=db.create(c,"Writer",null,Kind.BOOK,"volume","one",null);
            for(int i=1;i<32;i++) book=db.edit(c,book,i,"test "+i,null);
            var full=book;
            denied(()->db.edit(c,full,32,"overflow",null));
            must(db.get(c,book.id()).pages().size()==32);
            for(int i=1;i<36;i++) db.create(c,"Writer",null,Kind.NOTE,"test","paragraph",null);
            denied(()->db.create(c,"Writer",null,Kind.NOTE,"test","paragraph",null));
        }
        System.out.println("PASS "+checks+" checks: identity, privacy, two-party and separate web consent, revocation, persistence, expiry and quotas");
    }
}
