package org.afuhome.agentfriend;

import org.bukkit.Bukkit;
import org.bukkit.configuration.ConfigurationSection;
import org.bukkit.entity.Player;
import org.bukkit.plugin.Plugin;

/** Optional dialogue mirror. Never run a quest action before the original result is durable. */
final class RuinStory {
    private RuinStory() {}
    static boolean installed(Plugin plugin, String route) throws ReflectiveOperationException {
        if(plugin==null||!plugin.isEnabled()||!("visit".equals(route)||RuinAdventure.ROUTES.contains(route)))return false;
        ClassLoader loader=plugin.getClass().getClassLoader();
        Object api=plugin.getClass().getMethod("getBetonQuestApi").invoke(plugin);
        Object manager=loader.loadClass("org.betonquest.betonquest.api.BetonQuestApi")
                .getMethod("packages").invoke(api);
        Object pack=loader.loadClass("org.betonquest.betonquest.api.config.quest.QuestPackageManager")
                .getMethod("getPackage",String.class).invoke(manager,"qd_life");
        if(pack==null)return false;
        Object raw=loader.loadClass("org.betonquest.betonquest.api.config.quest.QuestPackage")
                .getMethod("getConfig").invoke(pack);
        return raw instanceof ConfigurationSection config &&
                ("visit".equals(route)?"conversation mentor option:ruin_intro":"tag add ruin_"+route).equals(config.getString("actions.ruin_"+route));
    }
    static boolean remember(Player player,String route) throws ReflectiveOperationException {
        return RuinAdventure.ROUTES.contains(route)&&dispatch(player,route);
    }
    static boolean visit(Player player) throws ReflectiveOperationException {
        return dispatch(player,"visit");
    }
    private static boolean dispatch(Player player,String route) throws ReflectiveOperationException {
        if(!player.isOnline()||!player.getName().matches("[.A-Za-z_0-9]{1,17}")
                ||Bukkit.getPlayerExact(player.getName())!=player)return false;
        Plugin bq=Bukkit.getPluginManager().getPlugin("BetonQuest");
        if(!installed(bq,route))return false;
        if(route.equals("visit")){
            ClassLoader cl=bq.getClass().getClassLoader();
            Object api=bq.getClass().getMethod("getBetonQuestApi").invoke(bq);
            var type=cl.loadClass("org.betonquest.betonquest.api.BetonQuestApi");
            Object profiles=type.getMethod("profiles").invoke(api);
            Object session=type.getMethod("conversations").invoke(api);
            Object actor=cl.loadClass("org.betonquest.betonquest.api.profile.ProfileProvider")
                    .getMethod("getProfile",Player.class).invoke(profiles,player);
            if(Boolean.TRUE.equals(cl.loadClass("org.betonquest.betonquest.api.service.conversation.Conversations")
                    .getMethod("hasActive",cl.loadClass("org.betonquest.betonquest.api.profile.Profile"))
                    .invoke(session,actor)))return false;
        }
        return Bukkit.dispatchCommand(Bukkit.getConsoleSender(),
            "betonquest:betonquest action "+player.getName()+" qd_life>ruin_"+route);
    }
}
