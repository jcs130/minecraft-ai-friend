package city.companions;

import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.bukkit.Bukkit;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Mob;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.inventory.ItemStack;
import com.elmakers.mine.bukkit.magic.MagicPlugin;
import com.ssomar.score.api.executableitems.ExecutableItemsAPI;
import io.lumine.mythic.bukkit.MythicBukkit;
import io.lumine.mythic.bukkit.events.MythicHealMechanicEvent;

// 仅做接口验证。生产环境由角色服务检查授权、技能、物品归属和控制代次。
// 只在已安装对应插件时加载相应适配器。下面没有命令入口或模型网络调用。
public final class CompanionAdapters {
    private CompanionAdapters() {}

    private static void mainThread() {
        if (!Bukkit.isPrimaryThread()) throw new IllegalStateException("Paper main thread required");
    }

    public static final class Equipment {
        // 示例只读出模板生成物，不把它放进经济系统。模板 ID 取自服务端白名单。
        public static Optional<ItemStack> preview(String approvedTemplate) {
            mainThread();
            var manager = ExecutableItemsAPI.getExecutableItemsManager();
            if (manager == null) return Optional.empty();
            return manager.getExecutableItem(approvedTemplate).map(t -> t.buildItem(1, Optional.empty()));
        }

        // 仅用于隔离样机的空槽。真实装备先走唯一实例的转移事务。
        public static boolean tryChestOnTestMob(Mob body, ItemStack sampleChestplate) {
            mainThread();
            var slots = body.getEquipment();
            if (!body.isValid() || body.isDead() || slots == null || sampleChestplate.getAmount() != 1
                    || sampleChestplate.getType().isAir() || !slots.getItem(EquipmentSlot.CHEST).getType().isAir())
                return false;
            slots.setItem(EquipmentSlot.CHEST, sampleChestplate.clone(), true);
            return slots.getItem(EquipmentSlot.CHEST).equals(sampleChestplate);
        }
    }

    public static final class Mythic {
        private static final String KEY = "qideng.request";
        // 仅在核心已预留一次施法、且该目标同意接受帮助时调用。true 也可能没有效果。
        public static boolean requestCare(Mob body, LivingEntity ally, UUID request) {
            mainThread();
            if (request == null || !body.isValid() || body.isDead() || !ally.isValid() || ally.isDead()
                    || body.equals(ally) || !body.getWorld().equals(ally.getWorld())
                    || body.getLocation().distanceSquared(ally.getLocation()) > 36
                    || !body.hasLineOfSight(ally)) return false;
            return MythicBukkit.inst().getAPIHelper().castSkill(body, "QDCompanionCare",
                    ally, body.getLocation(), List.of(ally), List.of(), 1.0f,
                    meta -> meta.setMetadata(KEY, request.toString()));
        }

        // 可供 MONITOR 监听器提取证据。只读取，不改动事件。仍须在主线程检查实际生命值。
        public static boolean sameAttempt(MythicHealMechanicEvent event, UUID request, UUID actor, UUID target) {
            var meta = event.getMetadata();
            return !event.isCancelled() && event.getHealAmount() > 0 && meta != null
                    && request.toString().equals(meta.getMetadata(KEY).orElse(null))
                    && meta.getCaster() != null && meta.getCaster().getEntity() != null
                    && actor.equals(meta.getCaster().getEntity().getUniqueId())
                    && event.getTarget() != null && target.equals(event.getTarget().getUniqueId());
        }
    }

    public static final class Magic {
        private static final String KEY = "qd_rest";
        // 学习事务由云城完成。这里只尝试把档案里的已学技能同步到当前身体。
        public static boolean mirrorApprovedLesson(Mob body) {
            mainThread();
            if (!body.isValid() || body.isDead()) return false;
            var controller = MagicPlugin.getAPI().getController();
            if (controller.getSpellTemplate(KEY) == null) return false;
            var mage = controller.getMage((org.bukkit.entity.Entity) body);
            if (mage == null || mage.isLoading()) return false;
            var learned = mage.getProperties();
            if (learned == null) return false;
            if (!learned.hasSpell(KEY)) learned.addSpell(KEY);
            return learned.hasSpell(KEY);
        }

        // 只有当前绑定且已学、法力已预留的角色可调用。此模板固定对自己施放。
        public static boolean requestRest(Mob body) {
            mainThread();
            if (!body.isValid() || body.isDead()) return false;
            var mage = MagicPlugin.getAPI().getController().getRegisteredMage(body);
            if (mage == null || mage.isLoading() || mage.getProperties() == null
                    || !mage.getProperties().hasSpell(KEY)) return false;
            var spell = mage.getSpell(KEY);
            return spell != null && spell.isEnabled() && spell.getRemainingCooldown() <= 0
                    && spell.canCast(body.getLocation()) && spell.cast();
        }
    }
}
