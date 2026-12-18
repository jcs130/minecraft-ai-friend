package org.qiandengji.vortex;

import io.vortexcore.world.ExpeditionPartyManager;
import io.vortexcore.world.ExpeditionPartyManager.InviteSnapshot;
import io.vortexcore.world.ExpeditionPartyManager.PartySnapshot;
import java.nio.charset.StandardCharsets;
import java.util.*;

/** One synchronous call, before/after facts from the native manager; no second membership or invitation table. */
record PartyTransition(String action, UUID actor, UUID target, PartySnapshot before, InviteSnapshot pending) {
    static PartyTransition capture(ExpeditionPartyManager manager, String action, UUID actor, UUID target) {
        UUID recipient = "invite".equals(action) ? target : actor;
        return new PartyTransition(action, actor, target, manager.partyOf(actor).orElse(null),
                manager.pendingInviteOf(recipient).orElse(null));
    }

    static String key(InviteSnapshot i) {
        String source = i.partyId() + "/" + i.inviterId() + "/" + i.targetId() + "/" + i.expiresAtEpochMillis();
        return UUID.nameUUIDFromBytes(source.getBytes(StandardCharsets.UTF_8)).toString();
    }

    static Map<String, Object> invitation(InviteSnapshot i) {
        return Map.of("inviteId", key(i), "partyId", i.partyId().toString(),
                "inviterUuid", i.inviterId().toString(), "targetUuid", i.targetId().toString(),
                "expiresAt", i.expiresAtEpochMillis());
    }

    boolean duplicate() {
        return "invite".equals(action) && before != null && pending != null && actor.equals(pending.inviterId())
                && target.equals(pending.targetId()) && before.partyId().equals(pending.partyId());
    }

    boolean acceptsReference(String ref) {
        return pending != null && actor.equals(pending.targetId()) && key(pending).equals(ref);
    }

    Map<String, Object> confirm(ExpeditionPartyManager manager, boolean success, long now) {
        if (!success) return Map.of();
        PartySnapshot after = manager.partyOf(actor).orElse(null);
        InviteSnapshot invite = switch (action) {
            case "invite" -> manager.pendingInviteOf(target).orElse(null);
            case "accept", "decline" -> pending;
            default -> null;
        };
        boolean confirmed = switch (action) {
            case "invite" -> !duplicate() && before != null && after != null && invite != null
                    && after.partyId().equals(before.partyId()) && after.members().contains(actor)
                    && invite.inviterId().equals(actor) && invite.targetId().equals(target)
                    && invite.partyId().equals(after.partyId()) && invite.expiresAtEpochMillis() > now;
            case "accept" -> invite != null && before == null && after != null && invite.targetId().equals(actor)
                    && after.partyId().equals(invite.partyId()) && after.members().contains(actor)
                    && manager.pendingInviteOf(actor).isEmpty();
            case "decline" -> invite != null && actor.equals(invite.targetId()) && manager.pendingInviteOf(actor).isEmpty();
            case "create" -> before == null && after != null && after.leaderId().equals(actor);
            case "disband", "leave" -> before != null && after == null;
            case "kick" -> before != null && after != null && before.partyId().equals(after.partyId())
                    && before.members().contains(target) && !after.members().contains(target);
            default -> false;
        };
        if (!confirmed) return Map.of();
        var result = new LinkedHashMap<String, Object>();
        result.put("action", action);
        result.put("verified", true);
        result.put("actorUuid", actor.toString());
        result.put("eventId", UUID.randomUUID().toString());
        result.put("at", now);
        if (target != null) result.put("targetUuid", target.toString());
        if (invite != null) result.putAll(invitation(invite));
        else result.put("partyId", (after == null ? before : after).partyId().toString());
        return result;
    }
}
