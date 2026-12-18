package org.qiandengji.vortex;

import io.vortexcore.world.ExpeditionPartyManager;
import java.time.Duration;
import java.util.UUID;

public final class PartyTransitionTest {
    static int checks;
    static void check(boolean ok){ if (!ok) throw new AssertionError("transition "+checks); checks++; }
    public static void main(String[] args) throws Exception {
        UUID a=UUID.randomUUID(), b=UUID.randomUUID(), c=UUID.randomUUID();
        var m=new ExpeditionPartyManager(Duration.ofMinutes(30));
        var rejected=PartyTransition.capture(m,"invite",a,b);
        check(rejected.confirm(m,m.invite(a,b).success(),System.currentTimeMillis()).isEmpty());
        check(m.createParty(a).success());
        var invite=PartyTransition.capture(m,"invite",a,b);
        check(invite.confirm(m,true,System.currentTimeMillis()).isEmpty());
        check(m.invite(a,b).success());
        var r=invite.confirm(m,true,System.currentTimeMillis());
        var i=m.pendingInviteOf(b).orElseThrow();
        check(r.get("targetUuid").equals(b.toString())&&r.get("partyId").equals(i.partyId().toString()));
        check(r.get("inviteId").equals(PartyTransition.key(i))&&r.get("expiresAt").equals(i.expiresAtEpochMillis()));
        check(invite.confirm(m,true,i.expiresAtEpochMillis()).isEmpty());
        check(invite.confirm(m,false,System.currentTimeMillis()).isEmpty());
        check(PartyTransition.capture(m,"invite",a,b).duplicate());
        var decline=PartyTransition.capture(m,"decline",b,null);
        check(decline.acceptsReference(PartyTransition.key(i)));
        check(decline.confirm(m,m.declineInvite(b).success(),System.currentTimeMillis()).get("inviteId").equals(r.get("inviteId")));
        check(!PartyTransition.capture(m,"accept",b,null).acceptsReference(PartyTransition.key(i)));
        check(m.createParty(c).success() && m.invite(c,b).success());
        var accept=PartyTransition.capture(m,"accept",b,null);
        check(!accept.acceptsReference(PartyTransition.key(i)));
        check(accept.confirm(m,true,System.currentTimeMillis()).isEmpty());
        var joined=accept.confirm(m,m.acceptInvite(b).success(),System.currentTimeMillis());
        check(joined.get("partyId").equals(m.partyOf(c).orElseThrow().partyId().toString()));
        check(!joined.get("eventId").equals(r.get("eventId")));
        var again=PartyTransition.capture(m,"accept",b,null);
        check(again.confirm(m,m.acceptInvite(b).success(),System.currentTimeMillis()).isEmpty());
        check(again.confirm(m,true,System.currentTimeMillis()).isEmpty());
        var kick=PartyTransition.capture(m,"kick",c,b);
        check(!kick.confirm(m,m.kick(c,b).success(),System.currentTimeMillis()).isEmpty());
        check(m.invite(a,b).success());
        var stale=PartyTransition.capture(m,"accept",b,null);
        check(m.disband(a).success() && m.pendingInviteOf(b).isEmpty());
        check(stale.confirm(m,m.acceptInvite(b).success(),System.currentTimeMillis()).isEmpty());
        var ttl=new ExpeditionPartyManager(Duration.ofMillis(100));
        check(ttl.createParty(c).success() && ttl.invite(c,b).success());
        var before=PartyTransition.capture(ttl,"accept",b,null);
        check(before.pending()!=null);
        Thread.sleep(160);
        check(ttl.pendingInviteOf(b).isEmpty());
        check(before.confirm(ttl,ttl.acceptInvite(b).success(),System.currentTimeMillis()).isEmpty());
        check(ttl.partyOf(b).isEmpty());
        System.out.println("PASS native party transitions "+checks);
    }
}
