package city.qideng.guild;

import java.awt.image.BufferedImage;
import java.util.*;
import java.util.concurrent.CancellationException;

/** A square, perspective exposure. The worker knows nothing about Bukkit entities, inventories
 * or players. Scene access is confined to frozen, already-sent sections. All coordinates are
 * in world units. Planes use their actual UVs and a depth test, including for the sitters. */
final class Lens {
    record V(double x,double y,double z) {
        V add(V v) { return plus(v.x,v.y,v.z); }
        V plus(double a,double b,double c) { return new V(x+a,y+b,z+c); }
        V minus(V v) { return plus(-v.x,-v.y,-v.z); }
        V mul(double s) { return new V(x*s,y*s,z*s); }
        double dot(V v) { return x*v.x+y*v.y+z*v.z; }
        V cross(V v) { return new V(y*v.z-z*v.y,z*v.x-x*v.z,x*v.y-y*v.x); }
        V unit() { return mul(1/Math.sqrt(dot(this))); }
        V rotate(int axis,double angle,V center,boolean expand) {
            if(angle==0) return this;
            var p=minus(center);
            double c=Math.cos(Math.toRadians(angle)),s=Math.sin(Math.toRadians(angle));
            if(expand && c>.2) { s/=c; c=1; }
            return center.add(switch(axis) {
                case 0 -> new V(p.x,p.y*c-p.z*s,p.y*s+p.z*c);
                case 1 -> new V(p.x*c+p.z*s,p.y,p.z*c-p.x*s);
                default -> new V(p.x*c-p.y*s,p.x*s+p.y*c,p.z);
            });
        }
    }
    static final V CENTER=new V(.5,.5,.5);
    record Image(int[] rgba,int side) {
        int at(double x,double y) {
            return rgba[Math.clamp((int)(y*side),0,side-1)*side+Math.clamp((int)(x*side),0,side-1)];
        }
        static Image of(BufferedImage b) {
            int n=b.getWidth();
            return new Image(b.getRGB(0,0,n,n,null,0,n),n);
        }
    }
    static final class Hit {
        double at;
        int argb;
        V normal;
        void reset(double end) { at=end;argb=0;normal=null; }
    }
    static final class Quad {
        final V a,u,v,normal;
        final Image image;
        final double x,y,dx,dy;
        final int turn;
        Quad(V a,V b,V c,Image image,double x,double y,double right,double bottom,int degrees) {
            this.a=a;
            var h=b.minus(a);var j=c.minus(a);
            normal=j.cross(h).unit();
            u=h.mul(1/h.dot(h));v=j.mul(1/j.dot(j));
            this.image=image;
            this.x=x;this.y=y;dx=right-x;dy=bottom-y;
            turn=Math.floorMod(degrees/90,4);
        }
        void hit(double ox,double oy,double oz,V ray,double from,Hit sample) {
            double nd=normal.dot(ray);
            if(nd>=-1.e-8) return;
            double rx=ox-a.x,ry=oy-a.y,rz=oz-a.z;
            double t=-(normal.x*rx+normal.y*ry+normal.z*rz)/nd;
            if(t<from-1.e-6 || t>sample.at+1.e-7) return;
            rx+=t*ray.x; ry+=t*ray.y; rz+=t*ray.z;
            double i=u.x*rx+u.y*ry+u.z*rz;
            if(!(i>=-1.e-6 && i<=1.000001)) return;
            double j=v.x*rx+v.y*ry+v.z*rz;
            if(!(j>=-1.e-6 && j<=1.000001)) return;
            double s=switch(turn) { case 1->1-j; case 2->1-i; case 3->j; default->i; };
            double r=switch(turn) { case 1->i; case 2->1-j; case 3->1-i; default->j; };
            int color=image.at(x+dx*clampUV(s),y+dy*clampUV(r));
            if((color>>>24)<24) return;
            sample.at=t;sample.normal=normal;sample.argb=color;
        }
        private static double clampUV(double n) { return Math.min(.999999,Math.max(.000001,n)); }
    }
    static final String[] SIDES={"north","south","west","east","up","down"};
    // Top left, top right, bottom left in the local image plane.
    static V[] corners(String side,V lo,V hi) {
        double x=lo.x,y=lo.y,z=lo.z,u=hi.x,v=hi.y,w=hi.z;
        return switch(side) {
            case "north" -> new V[]{new V(u,v,z),new V(x,v,z),new V(u,y,z)};
            case "south" -> new V[]{new V(x,v,w),new V(u,v,w),new V(x,y,w)};
            case "west" -> new V[]{new V(x,v,z),new V(x,v,w),new V(x,y,z)};
            case "east" -> new V[]{new V(u,v,w),new V(u,v,z),new V(u,y,w)};
            case "up" -> new V[]{new V(x,v,z),new V(u,v,z),new V(x,v,w)};
            default -> new V[]{new V(x,y,w),new V(u,y,w),new V(x,y,z)};
        };
    }
    record Model(Quad[] faces,boolean glowing,boolean solid,boolean liquid) {}
    static final Model AIR=new Model(new Quad[0],false,false,false);
    record Seat(UUID token,String skin,V foot,double yaw) {}
    record View(V eye,V forward,double yaw,double fov,long time,boolean rain,List<Seat> sitters) {}
    /** null is unavailable space. Do not march through it and expose another chunk. */
    interface Field {
        Model at(int x,int y,int z);
        int light(int x,int y,int z);
    }
    private record Person(V middle,Quad[] faces,int light) {}
    private final Field field;
    private final View view;
    private final Person[] people;
    private final V sun;
    private final double day,evening,wet;
    private final int horizon,zenith;
    private final Hit skin=new Hit(),voxel=new Hit();
    private int seen;
    Lens(Field field,View view,LensKit kit) {
        this.field=field;
        this.view=view;
        double a=2*Math.PI*(view.time%24000L)/24000d;
        sun=new V(Math.cos(a),Math.sin(a),-.33).unit();
        wet=view.rain?1:0;
        day=clip((Math.sin(a)+.13)*3.6)*(1-.42*wet);
        evening=clip(1-3.5*Math.abs(Math.sin(a)))*(1-wet);
        int sky=mix(0x0e1631,0x639ad2,day);
        zenith=mix(sky,0x455672,wet*.65);
        horizon=mix(mix(mix(0x243355,0xe4f5ff,day),0xffaf82,evening),0x8e9eb2,wet*.67);
        people=new Person[view.sitters.size()];
        for(int i=0;i<people.length;i++) {
            Seat s=view.sitters.get(i);
            V p=s.foot.plus(0,1,0);
            people[i]=new Person(p,kit.figure(s),field.light(floor(p.x),floor(p.y),floor(p.z)));
        }
    }
    private static int floor(double v) { return (int)Math.floor(v); }
    static double clip(double a) { return Math.clamp(a,0,1); }
    static int rgb(double r,double g,double b) {
        return Math.clamp((int)(r+.5),0,255)<<16 | Math.clamp((int)(g+.5),0,255)<<8 | Math.clamp((int)(b+.5),0,255);
    }
    static int mix(int a,int b,double t) {
        t=clip(t); double p=1-t;
        return rgb((a>>16&255)*p+(b>>16&255)*t,(a>>8&255)*p+(b>>8&255)*t,(a&255)*p+(b&255)*t);
    }
    private int sky(V d) {
        int base=mix(horizon,zenith,Math.sqrt(clip(d.y*1.55)));
        double loc=d.dot(sun);
        if(wet==0 && d.y>0) {
            if(loc>.998) return 0xfff3cd;
            if(loc<-.9988) return 0xe2edfe;
            if(loc>.76) base=mix(base,0xffe4aa,.63*Math.pow(loc,21));
            if(day<.32 && d.y>.1) {
                long k=Math.round(193*d.x/d.y)*73931 ^ Math.round(193*d.z/d.y)*92837111;
                if((k^(k>>12)&1023)%379==0) base=mix(base,0xe4f6ff,.7-day);
            }
        }
        return base;
    }
    private boolean solid(int x,int y,int z) {
        Model m=field.at(x,y,z);
        return m!=null && m.solid;
    }
    private int shade(Hit hit,int light,boolean glow,boolean portrait,double occlusion) {
        int c=hit.argb;
        double skylight=(light>>4)/15d,lamp=(light&15)/15d;
        double exposure=.19+.88*day+.08*evening;
        double direct=clip(hit.normal.dot(sun));
        double diffuse=.83+.15*hit.normal.y+.17*direct*(1-wet)-.07*Math.abs(hit.normal.x);
        if(portrait) diffuse=.96+.09*hit.normal.y+.10*direct;
        double fill=portrait?.37:.115;
        double litSky=skylight*exposure*(1-occlusion);
        double litLamp=Math.pow(lamp,1.55);
        double base=Math.max(fill,litSky)*diffuse;
        if(glow) return mix(c,0xffe0ad,.08);
        double r=Math.max(base*(.85+.16*day),litLamp*1.05);
        double g=Math.max(base,litLamp*.87);
        double b=Math.max(base*(1.17-.18*day),litLamp*.68);
        int result=rgb((c>>16&255)*r+3,(c>>8&255)*g+4,(c&255)*b+7);
        if(lamp>.45 && day<.9) result=mix(result,0xff9849,Math.pow(lamp,4)*.20*(1-day));
        return result;
    }
    private int surface(int x,int y,int z,Model m,int light,Hit hit,V d) {
        int nx=(int)Math.rint(hit.normal.x),ny=(int)Math.rint(hit.normal.y),nz=(int)Math.rint(hit.normal.z);
        int adjacent=field.light(x+nx,y+ny,z+nz);
        light=Math.max(light&240,adjacent&240)|Math.max(light&15,adjacent&15);
        double ao=0;
        if(hit.at<35 && !m.liquid) {
            int a=x+nx,b=y+ny,c=z+nz;
            int count=0;
            if(nx==0) { if(solid(a+1,b,c)) count++; if(solid(a-1,b,c)) count++; }
            if(ny==0) { if(solid(a,b+1,c)) count++; if(solid(a,b-1,c)) count++; }
            if(nz==0) { if(solid(a,b,c+1)) count++; if(solid(a,b,c-1)) count++; }
            ao=.065*count;
        }
        int result=shade(hit,light,m.glowing,false,ao);
        if(m.liquid && !m.glowing) {
            double ripple=Math.sin(21*(view.eye.x+d.x*hit.at)+3*Math.sin(8*(view.eye.z+d.z*hit.at)));
            result=mix(result,sky(new V(d.x,Math.abs(d.y),d.z)),.15+.4*Math.pow(1-Math.abs(d.y),3)+ripple*.06);
        }
        return result;
    }
    private static double crossing(double p,double d,int cell) {
        return Math.abs(d)<1e-9?Double.POSITIVE_INFINITY:((d>0?cell+1:cell)-p)/d;
    }
    private int pixel(V d) {
        V o=view.eye;
        skin.reset(55);
        for(Person s:people) {
            V rel=s.middle.minus(o);
            double front=d.dot(rel);
            if(front<0 || rel.dot(rel)-front*front>1.85) continue;
            for(Quad q:s.faces) q.hit(o.x,o.y,o.z,d,.025,skin);
        }
        int actorLight=0;
        if(skin.normal!=null) {
            actorLight=field.light(floor(o.x+skin.at*d.x),floor(o.y+skin.at*d.y),floor(o.z+skin.at*d.z));
        }
        int x=floor(o.x),y=floor(o.y),z=floor(o.z);
        int sx=d.x>0?1:-1,sy=d.y>0?1:-1,sz=d.z>0?1:-1;
        double tx=crossing(o.x,d.x,x),ty=crossing(o.y,d.y,y),tz=crossing(o.z,d.z,z);
        double dx=Math.abs(1/d.x),dy=Math.abs(1/d.y),dz=Math.abs(1/d.z),from=.012;
        int result=0,film=0;
        double alpha=0,depth=55;
        boolean liquid=false,found=false,inBounds=true;
        for(int step=0;step<110 && from<skin.at;step++) {
            Model m=field.at(x,y,z);
            if(m==null) { inBounds=false;break; }
            double end=Math.min(tx,Math.min(ty,tz));
            if(m!=AIR && !(m.liquid && liquid)) {
                voxel.reset(Math.min(end,skin.at));
                for(Quad f:m.faces) f.hit(o.x-x,o.y-y,o.z-z,d,from,voxel);
                if(voxel.normal!=null) {
                    result=surface(x,y,z,m,field.light(x,y,z),voxel,d);
                    depth=voxel.at;
                    double opacity=(voxel.argb>>>24)/255d;
                    if(opacity>.94 || alpha>.87) { found=true; break; }
                    double next=(1-alpha)*opacity;
                    film=mix(film,result,next/(alpha+next)); alpha+=next;
                }
            }
            liquid=m.liquid;
            if(tx<=ty && tx<=tz) { from=tx;tx+=dx;x+=sx; }
            else if(ty<=tz) { from=ty;ty+=dy;y+=sy; }
            else { from=tz;tz+=dz;z+=sz; }
        }
        if(!found && inBounds && skin.normal!=null) {
            result=shade(skin,actorLight,false,true,0);
            depth=skin.at;
            found=true;
        }
        if(found) {
            seen++;
            result=mix(result,horizon,.79*Math.pow(clip((depth-8)/(wet>0?35:51)),1.75));
        } else result=sky(d);
        return alpha==0?result:mix(result,film,alpha);
    }
    BufferedImage expose(int n) {
        if(n<128 || n>1024 || n%128!=0) throw new IllegalArgumentException();
        V f=view.forward.unit();
        double yaw=Math.toRadians(view.yaw);
        V right=new V(-Math.cos(yaw),0,-Math.sin(yaw));
        V up=right.cross(f).unit();
        double slope=Math.tan(Math.toRadians(view.fov/2));
        int[] colors=new int[n*n];
        for(int j=0;j<n;j++) {
            if(Thread.currentThread().isInterrupted()) throw new CancellationException();
            double ry=(n-1-2*j)/(double)n;
            var base=f.add(up.mul(ry*slope));
            for(int i=0;i<n;i++) {
                double rx=(2*i+1-n)/(double)n;
                int rgb=pixel(base.add(right.mul(rx*slope)).unit());
                double vignette=1-.069*(rx*rx+ry*ry);
                colors[j*n+i]=rgb((rgb>>16&255)*vignette,(rgb>>8&255)*vignette,(rgb&255)*vignette);
            }
        }
        var out=new BufferedImage(n,n,BufferedImage.TYPE_INT_RGB);
        out.setRGB(0,0,n,n,colors,0,n);
        return out;
    }
    int visible() { return seen; }
}
