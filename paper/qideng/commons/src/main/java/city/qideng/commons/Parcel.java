package city.qideng.commons;

/**
 * Addresses are permanent. The square spiral fills nearby lots first. All terrain, title checks,
 * hints and boundary protections use these integer coordinates, including on negative chunks.
 */
record Parcel(int slot,int x,int z) {
    static final int PITCH=64, HALF=20, OFFSET=8, GROUND=64, MIN=48, DOOR=23, POST=20;
    static final int RADIUS=63, SIDE=RADIUS*2+1, LIMIT=SIDE*SIDE;
    static final int LOW=-HALF,HIGH=HALF-1;
    enum Style {
        SAKURA("樱瓦小筑","粉樱木、深瓦顶，窗前一树花。"),
        BAMBOO("竹影小院","浅竹墙、青石檐，篱边有翠竹。"),
        PINE("松风木舍","云杉梁、暖砖墙，火光映着松针。"),
        FIELD("留白空庭","不盖屋，留给你自己设计。");
        final String title,hint;
        Style(String title,String hint) { this.title=title; this.hint=hint; }
    }
    private static final Style[] STYLES=Style.values();
    static Style style(int slot) { return STYLES[Math.floorMod(slot,STYLES.length)]; }
    Style style() { return style(slot); }
    static boolean sample(int slot) { return slot>=7 && slot<=10; }
    static Parcel tour(Style style) { return fromSlot(style==Style.FIELD?7:8+style.ordinal()); }
    boolean sample() { return sample(slot); }
    String address() { return sample()?style().title+"样板院":"樱渡里 "+(slot+1)+" 号"; }
    static int center(int v) { return Math.floorDiv(v-OFFSET+PITCH/2,PITCH)*PITCH+OFFSET; }
    static int relative(int v) { return v-center(v); }
    static Parcel fromSlot(int n) {
        if(n<0 || n>=LIMIT) throw new IllegalArgumentException("address");
        if(n==0) return new Parcel(0,OFFSET,OFFSET);
        int r=((int)Math.sqrt(n)+1)/2;
        int i=n-(2*r-1)*(2*r-1),side=2*r;
        int a=i<side?r:i<2*side?r-(i-side)-1:i<3*side?-r:-r+(i-3*side)+1;
        int b=i<side?-r+i+1:i<2*side?r:i<3*side?r-(i-2*side)-1:-r;
        return new Parcel(n,OFFSET+PITCH*a,OFFSET+PITCH*b);
    }
    static int sector(int bx,int bz) {
        int a=(center(bx)-OFFSET)/PITCH,b=(center(bz)-OFFSET)/PITCH;
        int r=Math.max(Math.abs(a),Math.abs(b));
        if(r==0) return 0;
        if(r>RADIUS) return -1;
        int i=a==r && b>-r?b+r-1:b==r?2*r+r-a-1:a==-r?4*r+r-b-1:6*r+a+r-1;
        return (2*r-1)*(2*r-1)+i;
    }
    static int interior(int bx,int by,int bz) {
        if(by<MIN || relative(bx)<LOW || relative(bx)>HIGH || relative(bz)<LOW || relative(bz)>HIGH) return -1;
        return sector(bx,bz);
    }
    static boolean locker(int bx,int by,int bz) {
        return relative(bx)==-2 && by==GROUND+1 && relative(bz)==POST;
    }
    static boolean bench(int bx,int by,int bz) {
        return relative(bx)==2 && by==GROUND+1 && relative(bz)==POST;
    }
}
