package city.qideng.agents;

import java.io.*;
import java.nio.charset.StandardCharsets;
import java.sql.SQLException;
import java.util.*;
import org.bukkit.*;
import org.bukkit.inventory.ItemStack;
import static city.qideng.agents.Partners.Seat;
import static city.qideng.agents.CompanionDuty.message;

/** The reviewed survival book is shared with host/recipes.py. Paper still decides the actual result. */
final class Cookbook {
    record Plan(Material product,int amount,Material[] cells,boolean table,Map<Material,Integer> needs) {
        String label(){return cn(product)+" ×"+amount;}
        String summary(){
            var labels=new StringJoiner("、");
            needs.forEach((m,n)->labels.add(cn(m)+" ×"+n));return labels.toString();
        }
        boolean has(Satchel bag){return needs.entrySet().stream().allMatch(e->bag.count(e.getKey())>=e.getValue());}
        ItemStack[] matrix(){
            var matrix=new ItemStack[9];
            for(int i=0;i<9;i++)if(cells[i]!=null)matrix[i]=ItemStack.of(cells[i]);
            return matrix;
        }
    }
    final Map<String,Plan> catalog=new LinkedHashMap<>();
    final Partners team;
    Cookbook(Partners team) {
        this.team=team;
        try(var in=new BufferedReader(new InputStreamReader(Objects.requireNonNull(
                team.plugin.getResource("companions.recipes")),StandardCharsets.US_ASCII))){
            for(String row;(row=in.readLine())!=null;){
                String[] cols=row.split(" ");
                if(cols.length!=11)throw new IOException("matrix");
                var cells=new Material[9];
                var needs=new LinkedHashMap<Material,Integer>();
                boolean table=false;
                for(int i=0;i<9;i++)if(!cols[2+i].equals("-")){
                    cells[i]=Material.valueOf(cols[i+2].toUpperCase(Locale.ROOT));
                    needs.merge(cells[i],1,Integer::sum);
                    if(i%3==2 || i/3==2)table=true;
                }
                var result=Material.valueOf(cols[0].toUpperCase(Locale.ROOT));
                var plan=new Plan(result,Integer.parseInt(cols[1]),cells,table,needs);
                if(needs.isEmpty()||plan.amount<1||plan.amount>result.getMaxStackSize()||
                        catalog.put(cols[0],plan)!=null)throw new IOException("invalid recipe");
            }
            if(catalog.size()!=40)throw new IOException("incomplete survival cookbook");
        }catch(IOException e){throw new UncheckedIOException(e);}
    }
    static String cn(Material type){
        String key=type.name().toLowerCase(Locale.ROOT);
        String[] logs={"oak","birch","spruce","jungle","acacia","dark_oak","mangrove","cherry","pale_oak"};
        String[] titles={"橡木","白桦","云杉","丛林","金合欢","深色橡木","红树","樱花","苍白橡木"};
        for(int i=0;i<logs.length;i++){
            if(key.equals(logs[i]+"_log"))return titles[i]+"原木";
            if(key.equals(logs[i]+"_planks"))return titles[i]+(titles[i].endsWith("木")?"板":"木板");
        }
        if(key.matches("(wooden|stone|iron)_(axe|pickaxe|hoe|shovel)")){
            var parts=key.split("_");
            return switch(parts[0]){case "wooden"->"木";case "stone"->"石";default->"铁";}+
                   switch(parts[1]){case "axe"->"斧";case "hoe"->"锄";case "shovel"->"锹";default->"镐";};
        }
        return switch(type){
            case STICK -> "木棍";case CHEST -> "箱子";case CRAFTING_TABLE -> "工作台";case FURNACE -> "熔炉";
            case TORCH -> "火把";case BREAD -> "面包";case HAY_BLOCK -> "干草捆";case WHITE_BED -> "白床";
            case BOWL -> "碗";case LADDER -> "梯子";case BARREL -> "木桶";case OAK_SLAB -> "橡木台阶";
            case OAK_DOOR -> "橡木门";case COBBLESTONE_SLAB -> "圆石台阶";case STONE_BRICKS -> "石砖";
            case PAPER -> "纸";case FLOWER_POT -> "花盆";case GLASS_PANE -> "玻璃板";case COMPOSTER -> "堆肥桶";
            case WHEAT -> "小麦";case COBBLESTONE -> "圆石";case BRICK -> "红砖";case SUGAR_CANE -> "甘蔗";
            case COAL -> "煤炭";case WHITE_WOOL -> "白色羊毛";case STONE -> "石头";case GLASS -> "玻璃";
            case IRON_INGOT -> "铁锭";case CARROT -> "胡萝卜";case BEETROOT -> "甜菜";case POTATO -> "马铃薯";
            case WHEAT_SEEDS -> "小麦种子";case BEETROOT_SEEDS -> "甜菜种子";
            default -> key;
        };
    }
    private static String key(Plan plan){return plan.product.getKey().getKey();}
    /** No player is passed to the crafting call. No recipe with a container return is accepted here. */
    private ItemStack actual(Plan plan,World world){
        var match=Bukkit.getServer().getCraftingRecipe(plan.matrix(),world);
        if(!(match instanceof Keyed k)||!"minecraft".equals(k.getKey().getNamespace()))return null;
        var result=Bukkit.getServer().craftItemResult(plan.matrix(),world);
        var out=result.getResult();
        if(!result.getOverflowItems().isEmpty() || Arrays.stream(result.getResultingMatrix()).anyMatch(i->!Satchel.empty(i))
            || !Satchel.ordinary(out) || out.getType()!=plan.product || out.getAmount()!=plan.amount)return null;
        return out;
    }
    void check(World world){
        var missing=new ArrayList<String>();
        for(var row:catalog.values())if(actual(row,world)==null)missing.add(key(row));
        team.plugin.getLogger().info("COMPANION recipes="+(catalog.size()-missing.size())+"/"+catalog.size()+" blocked="+missing);
    }
    boolean table(Seat s){
        if(!team.duty.atHome(s)||s.body==null)return false;
        var at=s.body.getLocation();
        var w=at.getWorld();
        for(int x=at.getBlockX()-3;x<=at.getBlockX()+3;x++)for(int z=at.getBlockZ()-3;z<=at.getBlockZ()+3;z++){
            if(!Scene.loaded(w,x,z))continue;
            for(int y=Math.max(w.getMinHeight(),at.getBlockY()-1);y<=Math.min(w.getMaxHeight()-1,at.getBlockY()+2);y++){
                var b=w.getBlockAt(x,y,z);
                if(b.getType()!=Material.CRAFTING_TABLE||!team.duty.field.table(s,b))continue;
                var middle=b.getLocation().add(.5,.94,.5);
                var eye=s.body.getEyeLocation();
                if(at.distanceSquared(middle)>16||s.owner.getLocation().distanceSquared(middle)>36||
                        !Scene.withinLoaded(eye,middle)||!Scene.withinLoaded(s.owner.getLocation(),middle))continue;
                if(sees(eye,middle,b)&&sees(s.owner.getEyeLocation(),middle,b))return true;
            }
        }
        return false;
    }
    static boolean sees(Location eye,Location middle,org.bukkit.block.Block target){
        var delta=middle.toVector().subtract(eye.toVector());
        if(delta.lengthSquared()<.0001)return false;
        var hit=eye.getWorld().rayTraceBlocks(eye,delta,delta.length()+.03,FluidCollisionMode.NEVER,true);
        return hit==null||target.equals(hit.getHitBlock());
    }
    String suggest(Seat s,boolean table){
        var preferred=switch(s.profile.persona()){
            case BAKER -> "bread bowl hay_block";
            case TRAIL -> "torch ladder white_bed";
            case SCOUT -> "ladder torch bread";
            case HERBALIST -> "flower_pot composter bowl";
            case CLERK -> "paper chest barrel";
            case SMITH -> "stone_bricks chest crafting_table";
        };
        if(s.owner.getFoodLevel()<14)preferred="bread "+preferred;
        for(String id:(preferred+" bread torch crafting_table oak_planks stick paper").split(" ")){
            var r=catalog.get(id);
            if((table||!r.table)&&r.has(s.stock.bag))return id;
        }
        return null;
    }
    boolean make(Seat s,String id) throws SQLException {
        var plan=catalog.get(id);
        if(!team.luggage.canTrade(s)||team.luggage.opened(s)||plan==null){message(s,"先站到我身边，合上行囊。");return false;}
        long now=System.currentTimeMillis();
        if(now<s.nextCraft){message(s,"上一件才做好，等一下。");return false;}
        if(plan.table&&!table(s)){message(s,"要用三格配方，和我一起靠近自家工作台。门廊右手边有一张。");return false;}
        var after=s.stock.bag.copy();
        if(!plan.has(after)){message(s,"我自己还缺材料。需要 "+plan.summary()+"，没有动你的物品。");return false;}
        long version=s.stock.rev;
        var output=actual(plan,s.owner.getWorld());
        if(output==null){message(s,"今天的配方核对不上，材料没有动。");return false;}
        for(var input:plan.needs.entrySet())if(!after.take(input.getKey(),input.getValue()))return false;
        if(!after.put(output)){message(s,"我的行囊装不下成品，先留着原料。");return false;}
        if(!team.luggage.canTrade(s)||version!=s.stock.rev||plan.table&&!table(s))return false;
        team.stores.exchange(s.owner,s.stock,after,SatchelLedger.Reason.CRAFT,null);
        s.nextCraft=now+1200;
        s.body.swingMainHand();
        message(s,"做好了 "+plan.label()+"，在我的行囊里。");
        return true;
    }
}
