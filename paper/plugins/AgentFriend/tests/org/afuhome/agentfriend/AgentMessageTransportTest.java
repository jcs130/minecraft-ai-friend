package org.afuhome.agentfriend;

import com.mojang.serialization.Codec;
import io.papermc.paper.adventure.PaperAdventure;
import java.util.Map;
import net.kyori.adventure.key.Key;
import net.kyori.adventure.nbt.api.BinaryTagHolder;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.TranslatableComponent;
import net.kyori.adventure.text.TranslationArgument;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.event.DataComponentValueConverterRegistry;
import net.kyori.adventure.text.event.HoverEvent;
import net.kyori.adventure.text.format.NamedTextColor;

/** Run with the target server's Adventure 4.17 and Paper/Youer classes, no game or network. */
public final class AgentMessageTransportTest {
    private static int checks;
    private static void check(boolean value, String label) {
        checks++;
        if (!value) throw new AssertionError(label);
    }
    private static Component repair(Component node) {
        return new AgentMessageTransport.ItemHovers().repair(node, 0);
    }
    private static HoverEvent.ShowItem item(Component node) {
        return (HoverEvent.ShowItem) node.hoverEvent().value();
    }
    public static void main(String[] args) {
        Key fish = Key.key("minecraft:cod"), glint = Key.key("minecraft:enchantment_glint_override");
        Key model = Key.key("minecraft:custom_model_data");
        var nativeValue = new PaperAdventure.DataComponentValueImpl<>(Codec.INT, 17);
        var tag = BinaryTagHolder.binaryTagHolder("1b");
        var catchLine = Component.text("钓到鳕鱼", NamedTextColor.AQUA)
                .clickEvent(ClickEvent.suggestCommand("/fish"))
                .hoverEvent(HoverEvent.showItem(fish, 2, Map.of(glint, tag, model, nativeValue)));
        var original = Component.text("!").append(catchLine);
        var fixed = repair(original);
        var transported = AgentMessageTransport.ItemHovers.forTransport(original);
        if (DataComponentValueConverterRegistry.knownProviders().contains(Key.key("adventure", "platform/paper"))) {
            check(transported == original, "supported native Paper conversion stays untouched");
        } else {
            try {
                item(catchLine).dataComponentsAs(PaperAdventure.DataComponentValueImpl.class);
                throw new AssertionError("expected the live tag-holder conversion failure");
            } catch (IllegalArgumentException expected) {
                check(expected.getMessage().contains("BinaryTagHolder"), "reproduce incompatible map");
            }
            check(transported.equals(fixed), "repair only where the provider is missing");
        }
        var restored = fixed.children().getFirst();
        check(item(restored).dataComponentsAs(PaperAdventure.DataComponentValueImpl.class).equals(Map.of(model, nativeValue)), "native component remains encodable");
        check(item(restored).item().equals(fish) && item(restored).count() == 2, "same fish and count");
        check(restored.equals(catchLine.hoverEvent(HoverEvent.showItem(fish, 2, Map.of(model, nativeValue)))), "text, click and style retained");
        check(item(original.children().getFirst()).dataComponents().get(glint) == tag, "input shared with other recipients unmodified");
        check(repair(fixed) == fixed, "valid native packet unchanged");
        var plain = Component.text("MC_STATUS {}");
        check(repair(plain) == plain, "no change to receipt");
        var legacy = plain.hoverEvent(HoverEvent.showItem(fish, 1, tag));
        check(repair(legacy) == legacy, "legacy item NBT is distinct from a component map");
        var nested = Component.translatable("chat.type.text", TranslationArgument.numeric(3), catchLine);
        var argsAfter = ((TranslatableComponent) repair(nested)).arguments();
        check(argsAfter.get(0).value().equals(3) && restored.equals(argsAfter.get(1).value()), "typed translation arguments");
        check(restored.equals(repair(plain.hoverEvent(HoverEvent.showText(catchLine))).hoverEvent().value()), "nested hover text");
        var rawOnly = plain.hoverEvent(HoverEvent.showItem(fish, 1, Map.of(glint, tag)));
        check(item(repair(rawOnly)).dataComponents().isEmpty(), "item remains when all map values were unsupported");
        System.out.println("AgentMessageTransportTest: " + checks + " checks passed");
    }
}
