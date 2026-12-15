package org.afuhome.agentfriend;

import com.google.gson.JsonObject;

public final class StoryContactTest {
    private static int count;
    private static void check(boolean pass) {
        if (!pass) throw new AssertionError("contact "+count);
        count++;
    }
    private static StoryContact.Step plan(boolean close,boolean active,boolean known,boolean world,double d,boolean allow) {
        return StoryContact.plan("dengya","灯芽",null,close,active,known,world,d,allow);
    }
    public static void main(String[] args) {
        check(StoryContact.surveyed("world",-1112.5,64,-600.5));
        check(!StoryContact.surveyed("aincrad",-1112.5,64,-600.5));
        check(!StoryContact.surveyed("world",-1112.5,64,-600.49));
        check(plan(false,true,true,true,591,true).command().equals("/mycli goto wayfarer"));
        check(plan(false,true,true,true,48,true).state().equals("approach"));
        check(plan(false,true,true,true,200,false).state().equals("approach"));
        check(plan(false,true,true,true,8.0001,true).state().equals("approach"));
        check(plan(false,true,true,true,Double.NaN,true).state().equals("target_unavailable"));
        check(plan(false,true,true,false,Double.NaN,true).state().equals("travel"));
        check(plan(false,true,true,false,0,false).state().equals("other_world"));
        check(plan(true,false,true,true,0,true).state().equals("target_unavailable"));
        check(plan(false,true,false,false,0,true).followUp().isEmpty());
        check(!plan(false,true,true,true,8,true).command().contains(" talk "));
        var s=plan(true,true,true,true,8,true);
        check(s.state().equals("in_range")&&s.command().equals("/mycli world story talk dengya"));
        JsonObject j=new JsonObject();
        s.describe(j,new JsonObject());
        check(!j.has("travelCommand")&&j.getAsJsonObject("target").get("nearby").getAsBoolean());
        String base="/mycli world story talk gufeng";
        check(StoryContact.talk("gufeng",base+" interlude").equals(base+" interlude"));
        check(StoryContact.talk("gufeng",base+" unrelated command").equals(base));
        check(StoryContact.talk("gufeng","/mycli world story talk dengya").equals(base));
        var city=RpgStoryRules.parseArea("world:-543:67:-439:45");
        check(city.contains("world",-543.5,67,-439.5));
        check(city.contains("world",-543,67,-394));
        check(!city.contains("world",-543,67,-393.9));
        check(!city.contains("world",-1112.5,64,-600.5));
        check(!city.contains("aincrad",-543.5,67,-439.5));
        System.out.println("PASS "+count+" story contact checks");
    }
}
