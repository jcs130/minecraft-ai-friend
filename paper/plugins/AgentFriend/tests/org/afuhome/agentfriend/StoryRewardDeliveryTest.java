package org.afuhome.agentfriend;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;
import org.bukkit.configuration.file.YamlConfiguration;

public final class StoryRewardDeliveryTest {
    private static final String QUEUE = "items.player";
    private static final String RECEIPT = "receipts.player.act_test";
    private static final List<String> INTENT = List.of("BREAD=2", "ARROW=6");
    private static final List<String> ITEMS = List.of("bread x2","arrow x6");

    private static void check(boolean condition, String message) {
        if(!condition) throw new AssertionError(message);
    }

    private static StoryRewardDelivery.Receipt append(YamlConfiguration config, boolean unknown, int limit,
                                                       StoryRewardDelivery.Commit commit) {
        return StoryRewardDelivery.append(config,QUEUE,RECEIPT,INTENT,ITEMS,limit,123L,()->unknown,commit);
    }

    private static boolean queued(StoryRewardDelivery.Receipt receipt) {
        return receipt.state().equals("queued")&&receipt.queuedAt()==123L;
    }

    public static void main(String[] args) throws Exception {
        Path record = Path.of(args[0], "reward-transaction.yml");
        Files.createDirectories(record.getParent());
        YamlConfiguration first = new YamlConfiguration();
        first.set(QUEUE,List.of("unrelated"));
        check(queued(append(first,false,10,()->first.save(record.toFile()))),"first durable queue");
        YamlConfiguration restarted = YamlConfiguration.loadConfiguration(record.toFile());
        check(queued(StoryRewardDelivery.observe(restarted,RECEIPT,INTENT,false)),"receipt missing after restart");
        check(restarted.getList(QUEUE).equals(List.of("unrelated","bread x2","arrow x6")),"bundle or old item lost");
        check(queued(append(restarted,false,10,()->{throw new AssertionError("original receipt should return without write");})),"duplicate result");
        restarted.set(QUEUE,List.of());
        check(queued(append(restarted,false,10,()->{throw new AssertionError("collection should not renew eligibility");})),"collection replay");
        check(restarted.getList(QUEUE).isEmpty(),"reward issued twice after collection");
        check(StoryRewardDelivery.observe(restarted,RECEIPT,List.of("BREAD=1"),false).state().equals("receipt_conflict"),"same ID changed payload");
        check(StoryRewardDelivery.observe(new YamlConfiguration(),RECEIPT,List.of(),false).state().equals("not_configured"),"empty chapters outcome");

        YamlConfiguration full = new YamlConfiguration();
        full.set(QUEUE,List.of("old"));
        check(append(full,false,2,()->{throw new AssertionError("partial batch");}).state().equals("pending"),"full queue outcome");
        check(full.getList(QUEUE).equals(List.of("old"))&&!full.contains(RECEIPT),"overflow removed the intent or changed inventory");

        YamlConfiguration failure = new YamlConfiguration();
        failure.set(QUEUE,List.of("old"));
        AtomicInteger attempts = new AtomicInteger();
        check(append(failure,false,10,()->{attempts.incrementAndGet();throw new IOException("before commit");}).state().equals("pending"),"known failure outcome");
        check(failure.getList(QUEUE).equals(List.of("old"))&&!failure.contains(RECEIPT),"write failure left half-config");
        check(queued(append(failure,false,10,()->{attempts.incrementAndGet();failure.save(record.toFile());}))&&attempts.get()==2,"known failure did not recover");
        check(failure.getList(QUEUE).equals(List.of("old","bread x2","arrow x6")),"retry changed original inventory");

        YamlConfiguration uncertain = new YamlConfiguration();
        boolean[] unknown = {false};
        var outcome=StoryRewardDelivery.append(uncertain,QUEUE,RECEIPT,INTENT,ITEMS,10,123L,()->unknown[0],()->{
            uncertain.save(record.toFile());
            unknown[0]=true;
            throw new IOException("commit acknowledgement lost");
        });
        check(outcome.state().equals("commit_unknown")&&!uncertain.contains(RECEIPT)&&!uncertain.contains(QUEUE),"uncertain result claimed success");
        check(append(uncertain,true,10,()->{throw new AssertionError("uncertain write must not retry");}).state().equals("commit_unknown"),"unknown condition write admitted");
        var recovered=YamlConfiguration.loadConfiguration(record.toFile());
        check(queued(append(recovered,false,10,()->{throw new AssertionError("same receipt must be found after restart");})),"restart failed receipt recovery");
        check(recovered.getList(QUEUE).equals(ITEMS),"recovering unknown duplicated item batch");
        System.out.println("PASS completion receipt and bundle, reload, duplicate/claimed, conflicts, full, failure/retry, unknown/recovery");
    }
}
