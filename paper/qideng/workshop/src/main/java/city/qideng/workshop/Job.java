package city.qideng.workshop;

import java.util.Locale;
import org.bukkit.Material;
import org.bukkit.entity.Villager.Profession;
import static org.bukkit.Material.*;

/** Local coordinates measured east and south from the bell, in blocks. */
record Spot(int x, int z) {
    Spot by(int dx, int dz) { return new Spot(x + dx, z + dz); }
}

enum Job {
    SMITH("武器匠","砺川", Profession.WEAPONSMITH, GRINDSTONE, -5,-7, -8, "给空手的守渡队员配装，再修理旧装备。"),
    ARMOR("盔甲匠","砧秋", Profession.ARMORER, BLAST_FURNACE, -5,-4, -3, "先靴后盔，再做护腿、胸甲。"),
    CLERIC("牧师","兰芷", Profession.CLERIC, BREWING_STAND, 5,-7, -8, "按方添料，装瓶或留在锅里给制箭师。"),
    FLETCH("制箭师","青羽", Profession.FLETCHER, FLETCHING_TABLE, 5,-5, -4, "用一份锅里的药液浸八支箭，再送到弓手身边。"),
    SHEEP("牧羊人","白绒", Profession.SHEPHERD, LOOM, -5,2, 3, "只剪长好毛的成年羊。把羊毛和剪刀送回木桶。"),
    FLAG("制图师","锦书", Profession.CARTOGRAPHER, CARTOGRAPHY_TABLE, 5,2, 1, "取羊毛织旗，每两分钟染一层，最多六层。"),
    WARD("图书管理员","知微", Profession.LIBRARIAN, LECTERN, -5,-1, 0, "带绿宝石到讲台续灯，一颗守护渡口一小时。");

    static final Spot VAT = new Spot(5,-6);
    static final Spot BELL = new Spot(0,0);
    static final Spot POLE = new Spot(5,4);
    final String id, title, name, description;
    final Profession profession;
    final Material block;
    final Spot desk, barrel, work, stock;

    Job(String title,String name,Profession profession,Material block,int x,int z,int bz,String description) {
        this.id=name().toLowerCase(Locale.ROOT);
        this.title=title;
        this.name=name;
        this.description=description;
        this.profession=profession;
        this.block=block;
        desk=new Spot(x,z);
        barrel=new Spot(x,bz);
        work=desk.by(-Integer.signum(x),0);
        stock=barrel.by(-Integer.signum(x),0);
    }

    static Job find(String key) {
        for (Job job:values()) if (job.id.equalsIgnoreCase(key) || job.title.equals(key) || job.name.equals(key)) return job;
        return null;
    }
}
