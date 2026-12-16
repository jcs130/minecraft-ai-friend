package city.qideng.guild;

import java.util.*;
import org.bukkit.Bukkit;

/** Closed projection of public facts, copied on the server thread. No player, entity, Page,
 * chat, live coordinate, personal story, raw bulletin or arbitrary text from a model crosses. */
record PublicSquare(int edition,long sampledAt,int online,int capacity,String weather,long ticks,
                    CouncilNews council,Waterfront waterfront,List<Resident> residents,List<Order> orders,List<Route> routes) {
    record Resident(String portrait,String name,String job,String district,String work,String raw,String product) {}
    record Order(String name,String side,String title,String item,int count,int price,int left) {}
    record Route(String title,boolean tower,List<String> rooms) {}
    record CouncilNews(int season,String title,String district,int progress,int target) {}
    record Item(String title,int per,int need,int delivered) {}
    record Lot(String title,String reason,String speaker,List<Item> materials) {}
    record Waterfront(int built,boolean underway,boolean paused,int red,int blue,List<Lot> lots,Hunt hunt) {}
    record Hunt(int round,String name,int lights,int rations,int need,int health,int max,boolean quiet) {}

    static PublicSquare sample(Guild g) {
        var town=g.db.town();
        var r=g.market.residents;
        List<Resident> people=new ArrayList<>();
        List<Order> orders=new ArrayList<>();
        for(var person:r.values()) {
            var craft=g.market.policy.crafts.get(person.id());
            if(craft!=null) people.add(new Resident(person.id(),person.name(),person.job(),person.district(),craft.title(),
                    g.vault.label(craft.raw()),g.vault.label(craft.item())));
        }
        for(var o:town.offers.values()) {
            var who=r.get(o.issuer());
            orders.add(new Order(who==null?"冒险者公会":who.name(),o.side(),o.title(),g.vault.label(o.kind()),
                    o.count(),o.coins(),Council.left(town,o)));
        }
        var charter=Council.current(town);
        CouncilNews news=new CouncilNews(town.season,Council.title(town.situation),
                charter==null?"西街":charter.district(),town.progress,town.need);
        List<Route> routes=g.routes.sites().stream().map(s->new Route(s.name(),s.tower(),
                s.rooms().stream().map(Expeditions.Room::name).toList())).toList();
        Waterfront shore=null;
        if(g.quay!=null) {
            var h=town.harbor;
            List<Lot> lots=new ArrayList<>();
            for(int i=0;i<Tide.PLANS.size();i++) {
                var project=Tide.PLANS.get(i);
                var who=r.get(project.voice());
                var items=new ArrayList<Item>();
                for(var need:project.needs()) {
                    items.add(new Item(g.vault.label(need.kind()),need.count(),need.cases(),
                            i<h.built?need.cases():i==h.built?h.stores.getOrDefault(need.kind(),0):0));
                }
                lots.add(new Lot(project.title(),project.reason(),who==null?"南岸工班":who.name(),List.copyOf(items)));
            }
            var hunt=new Hunt(h.round,h.foe(),Integer.bitCount(h.buoys),h.rations,h.rationNeed(),h.health,h.maximum,h.quiet());
            shore=new Waterfront(h.built,h.building>0,g.quay.held(),h.red,h.blue,List.copyOf(lots),hunt);
        }
        int online=(int)Bukkit.getOnlinePlayers().stream().filter(g::allowed).count();
        return new PublicSquare(1,System.currentTimeMillis(),online,Bukkit.getMaxPlayers(),
            g.world.isThundering()?"雷雨":g.world.hasStorm()?"雨":"晴",g.world.getTime(),
            news,shore,List.copyOf(people),List.copyOf(orders),routes);
    }
}
