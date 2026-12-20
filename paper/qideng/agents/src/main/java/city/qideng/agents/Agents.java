package city.qideng.agents;

import city.qideng.residents.Residents;
import city.qideng.growth.GrowthService;
import java.util.Objects;
import org.bukkit.Bukkit;
import org.bukkit.plugin.java.JavaPlugin;

/** The server owns the roster, world and permissions. No fake Player and no console-command dispatcher. */
public final class Agents extends JavaPlugin {
    private Seats seats;
    private Partners partners;

    @Override public void onEnable() {
        saveDefaultConfig();
        try {
            var residents = (Residents)Objects.requireNonNull(Bukkit.getPluginManager().getPlugin("QidengResidents"));
            var growth = Objects.requireNonNull(Bukkit.getServicesManager().load(GrowthService.class));
            seats = new Seats(this);
            var channel=new AgentChannel(this, seats, residents);
            partners=new Partners(this,residents,growth,channel);
            channel.partners=partners;
            new PartnerMenu(partners);
            if(Bukkit.getPluginManager().isPluginEnabled("QidengCommons")) {
                try { PartnerPost.start(partners); }
                catch(LinkageError old) { getLogger().warning("Partner letters need QidengCommons 0.3"); }
            }
            Bukkit.getScheduler().runTaskTimer(this, seats::sweep, 100, 100);
            getLogger().info("Agent services ready, schema=1");
        } catch(Exception failure) {
            getLogger().log(java.util.logging.Level.SEVERE, "Cannot open agent services", failure);
            Bukkit.getPluginManager().disablePlugin(this);
        }
    }
    @Override public void onDisable(){
        Bukkit.getScheduler().cancelTasks(this);
        Bukkit.getServicesManager().unregisterAll(this);
        if(partners!=null)try{partners.close();}catch(Exception e){getLogger().warning("Could not close partner data cleanly");}
        if(seats!=null)seats.close();
    }
}
