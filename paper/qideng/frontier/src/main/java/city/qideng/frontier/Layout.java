package city.qideng.frontier;

import java.util.*;

enum Kind { INN, VAULT, MARKET, HOME, TOWER, HALL }

record Site(String id, Kind kind, int style, int x, int y, int z, int job) {
    boolean mirrored() { return kind == Kind.HOME && job >= 2; }
    int wx(int dx) { return x + dx; }
    int wz(int dz) { return z + (mirrored() ? -dz : dz); }
    int[] at(int... relative) { return new int[]{wx(relative[0]), y+relative[1], wz(relative[2])}; }
    int radius() {
        return switch (kind) {
            case VAULT -> 23;
            case HALL -> 15;
            case INN -> 12;
            case MARKET -> 8;
            default -> 7;
        };
    }
    String title() {
        return switch (kind) {
            case INN -> List.of("归帆居","松烟客栈","铜壶酒馆").get(style);
            case VAULT -> List.of("潮汐水宫","琥珀熔坊","紫曜星库").get(style);
            case HALL -> List.of("听潮书院","山灯神社","暮钟堂").get(style);
            case MARKET -> List.of("云津里","杉岚宿","白石镇").get(style);
            case TOWER -> "断烽台";
            case HOME -> "工坊 " + (job + 1);
        };
    }
}

/** Analytic grades and deterministic placements, independent of chunk order. */
final class Layout {
    static final int CELL = 1152;
    static final int[] SITES = {0, -112, 112};
    final int ox, oz;
    final long salt;
    final List<Site> sites;
    private record Cell(long seed,int x,int z) {}
    private static final Map<Cell,Layout> CACHE = new LinkedHashMap<>(64, .75f, true) {
        protected boolean removeEldestEntry(Map.Entry<Cell, Layout> entry) { return size()>64; }
    };

    static long hash(long seed, int x, int z) {
        long h = seed ^ (341873128712L * x + 132897987541L * z);
        h ^= h >>> 30;
        h *= 0xbf58476d1ce4e5b9L;
        h ^= h >>> 27;
        h *= 0x94d049bb133111ebL;
        return h ^ (h >>> 31);
    }

    static Layout of(long seed, int x, int z) {
        int i = Math.floorDiv(x+CELL/2,CELL), j = Math.floorDiv(z+CELL/2,CELL);
        long salt = hash(seed, i, j);
        int ox = i*CELL, oz = j*CELL;
        if (i != 0 || j != 0) {
            ox += (int)(salt & 255) - 128;
            oz += (int)((salt >>> 8) & 255) - 128;
        }
        Cell cell = new Cell(seed,ox,oz);
        synchronized (CACHE) {
            return CACHE.computeIfAbsent(cell,k -> new Layout(k.x(),k.z(),salt));
        }
    }

    private Layout(int ox, int oz, long salt) {
        this.ox=ox;
        this.oz=oz;
        this.salt=salt;
        List<Site> plan = new ArrayList<>();
        for (int i=0; i<3; i++) {
            int x=SITES[i];
            int style = ox==0 && oz==0 ? i : (int)((i+((salt>>>19)&255)) % 3);
            add(plan,Kind.INN,style,x,-16,-1);
            add(plan,Kind.VAULT,style,x,-134,-1);
            add(plan,Kind.HALL,style,x,-55,-1);
            add(plan,Kind.MARKET,style,x,18,-1);
            for (int j=0; j<5; j++) {
                int dx = (j==0 || j==2) ? -16 : (j==1 || j==4) ? 16 : 0;
                add(plan,Kind.HOME,style,x+dx,j<2?18:46,j);
            }
        }
        for (int side : new int[]{-1,1}) add(plan,Kind.TOWER, side<0?1:2, side*75,-77,-1);
        sites = List.copyOf(plan);
    }

    private void add(List<Site> plan, Kind kind, int style, int x, int z, int job) {
        String id = (ox+x)+"_"+(oz+z)+"_"+kind.name().toLowerCase(Locale.ROOT);
        plan.add(new Site(id,kind,style,ox+x,grade(x,z),oz+z,job));
    }

    static List<Site> near(long seed, int x, int z) { return of(seed,x,z).sites; }
    static int[] worker(Site s) { return s.at(-2,1,-2); }
    static int[] station(Site s) { return s.at(-3,1,-2); }

    static List<int[]> spawns(Site site) {
        if (site.kind()==Kind.TOWER) return List.of(site.at(-5,1,3),site.at(5,1,3));
        return Arrays.stream(Vaults.points(site.style())).map(site::at).toList();
    }

    static double smooth(double t) {
        t=Math.clamp(t,0,1);
        return t*t*(3-2*t);
    }

    static int grade(int x, int z) {
        double base = 70 + (x<0?14:7)*smooth((Math.abs(x)-24)/64.0);
        return (int)Math.round(base + 9*smooth((-z-26)/16.0) + 10*smooth((-z-70)/30.0));
    }

    static int bend(int x) {
        int t=Math.min(Math.abs(x),112-Math.abs(x));
        return (int)Math.round(6*smooth((t-24)/32.0));
    }

    static int river(int z) { return 35 + (int)Math.round(3*Math.sin((z+20)/21.0)); }

    // Width is expressed as distance to the nearest carriageway centre.
    static int road(int x, int z) {
        int d = Math.max(Math.max(0,Math.abs(x)-112), Math.min(Math.abs(z-bend(x)),Math.abs(z+112+bend(x))));
        int linkX = 56 + (int)Math.round(4*Math.sin(z*.065));
        d = Math.min(d, Math.max(Math.abs(Math.abs(x)-linkX), Math.max(-117-z,z-5)));
        if (Math.abs(x)>=52 && Math.abs(x)<=71) d=Math.min(d,Math.abs(z+77));
        for (int town : SITES) {
            int u=Math.abs(x-town);
            if (u>25) continue;
            if (z>=-120 && z<=-112 || z>=-6 && z<=10 || z>=-42 && z<=-33)
                d=Math.min(d,u);
            if (z>=-33 && z<=32) d=Math.min(d, Math.abs(u-23));
            if (z>=25 && z<=40) d=Math.min(d,Math.abs(u-16));
            if (z>=25 && z<=40) d=Math.min(d,u);
            if (u<=23) d=Math.min(d,Math.min(Math.abs(z-32),Math.abs(z+33)));
        }
        return d;
    }
}
