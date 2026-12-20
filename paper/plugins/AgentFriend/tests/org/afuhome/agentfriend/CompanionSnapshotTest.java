package org.afuhome.agentfriend;

import com.google.gson.JsonObject;
import java.util.*;
import org.bukkit.Bukkit;
import org.bukkit.GameMode;
import org.bukkit.World;
import org.bukkit.entity.Player;
import static org.mockito.Mockito.*;

/** Isolated state producer, with the same Mockito dependencies as PhotoJourneyManagerTest. */
public final class CompanionSnapshotTest {
    private static void inject(TrialRescueManager manager, String name, Object value) throws Exception {
        var field = TrialRescueManager.class.getDeclaredField(name);
        field.setAccessible(true);
        field.set(manager, value);
    }

    private static void check(JsonObject state, UUID expected) {
        var list = state.getAsJsonArray("downedCompanions");
        if (list == null || list.size() != (expected == null ? 0 : 1)) throw new AssertionError("membership");
        if (expected != null && !list.get(0).getAsJsonObject().get("uuid").getAsString().equals(expected.toString()))
            throw new AssertionError("body UUID");
    }

    public static void main(String[] args) throws Exception {
        var plugin = mock(AgentFriendPlugin.class);
        var site = mock(SiteDungeonManager.class);
        when(plugin.siteDungeons()).thenReturn(site);
        var player = mock(Player.class);
        var eye = mock(Player.class);
        UUID member = new UUID(0,1), partner = new UUID(0,2), body = new UUID(0,3);
        when(player.getUniqueId()).thenReturn(member);
        when(player.getWorld()).thenReturn(mock(World.class));
        when(player.getGameMode()).thenReturn(GameMode.SURVIVAL);
        when(player.isOnline()).thenReturn(true);
        when(eye.getUniqueId()).thenReturn(new UUID(0,4));
        var manager = mock(TrialRescueManager.class, CALLS_REAL_METHODS);
        var trial = new CompanionTrial();
        var team = new TrialRescueManager.Team("tower:fixture",Set.of(member,partner),p -> true,false,() -> false,() -> {},null);
        inject(manager,"partnership",trial);
        inject(manager,"plugin",plugin);
        inject(manager,"downs",new HashMap<>());
        inject(manager,"companions",new HashMap<>());
        doReturn(team).when(manager).team(member);
        doReturn(false).when(manager).witnessed(player);
        try (var bukkit = mockStatic(Bukkit.class)) {
            bukkit.when(Bukkit::isPrimaryThread).thenReturn(true);
            trial.attach(team.id(),partner,body);
            check(manager.state(player,player),null);
            trial.hit(team.id(),body,8,8,2);
            JsonObject now = manager.state(player,player);
            check(now,body);
            if (!now.get("companionDefeated").getAsBoolean() || !now.getAsJsonArray("downedTeammates").isEmpty())
                throw new AssertionError("wrong player or summary state");
            if (manager.state(player).has("downedCompanions")) throw new AssertionError("unexpected CLI field");
            check(manager.state(player,eye),null);
            when(plugin.observedPlayer(eye)).thenReturn(player);
            check(manager.state(player,eye),body);
            trial.checkpoint(team.id());
            check(manager.state(player,eye),null);
            doReturn(null).when(manager).team(member);
            check(manager.state(player,player),null);
            System.out.println("CompanionSnapshotTest: actual TrialRescueManager.state passed in isolation");
        }
    }
}
