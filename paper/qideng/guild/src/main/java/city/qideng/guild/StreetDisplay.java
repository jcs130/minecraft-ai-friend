package city.qideng.guild;

import java.util.*;
import org.bukkit.*;
import org.bukkit.entity.*;
import org.joml.Matrix4f;

/** Decorations only for a nearby audience. Never request a chunk or save a body. */
abstract class StreetDisplay {
    final Guild g;
    final List<Entity> pieces=new ArrayList<>();
    private final String tag;
    StreetDisplay(Guild g,String tag) {
        this.g=g;
        this.tag=tag;
    }
    final <T extends Entity> T add(T e) {
        e.setPersistent(false);
        e.setInvulnerable(true);
        e.addScoreboardTag(tag);
        if(e instanceof Display d) {
            d.setViewRange(.6f);
            d.setShadowRadius(0);
        }
        pieces.add(e);
        return e;
    }
    final BlockDisplay wood(double x,double y,double z,double w,double h,double length,Material m) {
        return add(g.world.spawn(new Location(g.world,x,y,z),BlockDisplay.class,d->{
            d.setBlock(m.createBlockData());
            d.setTransformationMatrix(new Matrix4f().scale((float)w,(float)h,(float)length));
        }));
    }
    final TextDisplay sign(double x,double y,double z,float yaw,float scale,int paper) {
        return add(g.world.spawn(new Location(g.world,x,y,z,yaw,0),TextDisplay.class,d->{
            d.setBillboard(Display.Billboard.FIXED);
            d.setSeeThrough(false);
            d.setDefaultBackground(false);
            d.setBackgroundColor(Color.fromARGB(paper));
            d.setShadowed(false);
            d.setLineWidth(190);
            d.setBrightness(new Display.Brightness(15,15));
            d.setTransformationMatrix(new Matrix4f().scale(scale));
        }));
    }
}
