package city.qideng.guild;

import java.util.*;
import static city.qideng.guild.Ledger.*;
import city.qideng.guild.Expeditions.Site;
import static city.qideng.guild.TrialRewardPolicy.*;

final class Prizes {
    private Prizes() {}
    static String floor(Page u,Town town,int layer,int diff,int tier,int recommendation,Site site,
                        boolean team,boolean signal,UUID player,Random random) {
        String key=site.id()+"/"+layer;
        boolean first=u.marks.getOrDefault(key,0)==0;
        boolean end=layer==site.rooms().size();
        String text="已记入行程";
        int fame=0,coins=0;
        boolean goods=false;
        var room=site.rooms().get(layer-1);
        if(site.tower()) {
            boolean novice=introductory(u.bosses,u.summits);
            int gap=gap(recommendation,diff,novice);
            int base=(new int[]{1,2,5}[diff]+tier)*(layer>=11?2:1);
            var payout=payout(u.trial.getOrDefault(key,Daily.EMPTY),first,gap,base,novice && layer==10);
            u.trial.put(key,payout.next());
            coins=payout.coins();
            goods=payout.items();
            if(goods) {
                fame=first?3:1;
                if(layer==6 || layer==10 || layer==15) fame+=3;
                if(milestone(layer,diff,first)) u.certificates.add("tower:"+layer+":"+diff);
                String track="tier-"+diff;
                int misses=u.pity.getOrDefault(track,0);
                var gear=roll(layer,diff,misses,random);
                if(rates(layer,diff).rare()>0) u.pity.put(track,gear.ordinal()>=Tier.RARE.ordinal()?0:misses+1);
                if(gear!=Tier.NONE) u.give(Relics.gear(layer,diff,gear),1);
            }
            if(summitUpgrade(layer,diff,u.peaks.getOrDefault("summit",-1),true)) {
                u.peaks.put("summit",diff);
                u.certificates.add(summitAchievement(diff,layer));
                u.give(Relics.gear(layer,diff,new Tier[]{Tier.UNCOMMON,Tier.EXCELLENT,Tier.LEGENDARY}[diff]),1);
            }
            if(layer==10) ++u.bosses;
            if(end) ++u.summits;
            u.towerHigh=Math.max(layer,u.towerHigh);
            u.peaks.merge("trial:"+diff,layer,Math::max);
        } else if(end) {
            int count=u.daily.merge(site.id(),1,Integer::sum);
            int high=u.daily.getOrDefault("peak:"+site.id(),0);
            int fee=site.coins()*(diff+1);
            coins=Math.max(0,fee-high)+(count==2?fee/2:0);
            u.daily.put("peak:"+site.id(),Math.max(high,fee));
            goods=count==1;
            if(goods) fame=first?12:5;
            if(first && u.certificates.add("relic:"+site.id())) {
                u.give(Relics.drop(site,diff,player),1);
                text="首捷 · "+site.relic();
            }
        }
        if(goods) for(var prize:room.loot()) {
            u.give(prize.kind().name(),prize.count());
            if(site.tower()) change(u.towerSupplies,prize.kind().name(),prize.count());
        }
        if(end) ++u.clears;
        if(team) ++u.teams;
        u.worked(town.day);
        u.marks.merge(key,1,Integer::sum);
        u.earn(fame,coins);
        if(end && signal) {
            town.incidents.merge(site.id(),1,Integer::sum);
            ++town.cleared;
            town.news(site.shortName()+"送回了平安信。"+(team?"同行者一起签了名。":"巡路人已归队。"));
        }
        if(!goods && coins==0 && (end || site.tower())) text="今日已结算 · 本次留记录";
        if(first || goods || end || coins>0) u.log(site.shortName()+" · "+room.name()+"  "+Runs.MODES[diff]+"  +"+fame+" 声望");
        return text+(coins>0?" · 绿宝石 ×"+coins:"")+(goods?" · 物资已入个人箱":"");
    }
}
