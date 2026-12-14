package org.afuhome.agentfriend;

import java.awt.image.BufferedImage;
import java.io.ByteArrayInputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import javax.imageio.ImageIO;

public final class ShelterViewsTest {
    private static int checks;
    private static void check(boolean pass){ if (!pass) throw new AssertionError("check "+checks); checks++; }
    private static void reject(List<String> rows) {
        try { ShelterViews.png(rows); throw new AssertionError("accepted invalid sample"); }
        catch (IllegalArgumentException expected) { checks++; }
    }
    private static BufferedImage read(byte[] png)throws Exception{
        check(png.length>1000 && png.length<2_000_000);
        var image=ImageIO.read(new ByteArrayInputStream(png));
        check(image.getWidth()==1250 && image.getHeight()==990);
        return image;
    }
    private static int[] panel(BufferedImage img,int x,int y){
        return img.getRGB(14+x*618,14+y*488,604,474,null,0,604);
    }
    private static List<String> villageHouse(){
        var rows=new ArrayList<String>();
        for(int z=-6;z<=6;z++)for(int x=-6;x<=6;x++){
            rows.add(x+",-1,"+z+","+(Math.abs(x)<=4&&Math.abs(z)<=3?"OAK_PLANKS":"GRASS_BLOCK"));
            if(Math.abs(x)>5||Math.abs(z)>4)continue;
            for(int y=0;y<=2;y++){
                if(Math.abs(x)>4||Math.abs(z)>3||Math.abs(x)<4&&Math.abs(z)<3)continue;
                if(x==0&&z==3&&y<2)continue;
                String wall=Math.abs(x)==4&&Math.abs(z)==3?"OAK_LOG":y==1&&(Math.abs(z)==1||Math.abs(x)==2)?"GLASS":"OAK_PLANKS";
                rows.add(x+","+y+","+z+","+wall);
            }
            int high=7-Math.abs(z);
            if(Math.abs(x)==4&&Math.abs(z)<=3)for(int y=3;y<high;y++)rows.add(x+","+y+","+z+",OAK_PLANKS");
            rows.add(x+","+high+","+z+",SPRUCE_PLANKS");
        }
        rows.add("0,0,0,BED_FOOT");rows.add("1,0,0,BED_HEAD");
        rows.add("-3,0,2,CHEST");rows.add("3,0,2,FURNACE");
        return rows;
    }
    public static void main(String[] args)throws Exception{
        var complete=villageHouse();byte[] bytes=ShelterViews.png(complete);
        var full=read(bytes);
        var reverse=new ArrayList<>(complete);
        Collections.reverse(reverse);
        check(Arrays.equals(bytes,ShelterViews.png(reverse)));
        var room=read(ShelterViews.png(complete.stream().filter(v->Integer.parseInt(v.split(",")[1])<=1).toList()));
        check(Arrays.equals(panel(room,1,1),panel(full,1,1)));
        check(!Arrays.equals(panel(room,0,1),panel(full,0,1)));
        check(!Arrays.equals(panel(full,0,0),panel(full,1,0)));
        check(Arrays.stream(panel(full,1,1)).anyMatch(p->(p&0xffffff)==0xf05246));
        check(Arrays.stream(panel(full,0,1)).noneMatch(p->(p&0xffffff)==0xf05246));
        read(ShelterViews.png(List.of("-7,-1,-7,GRASS_BLOCK","7,10,7,QUARTZ_BLOCK")));
        reject(List.of());reject(null);reject(List.of("0,0,0,AIR"));
        reject(List.of("0,0,0,CHEST","0,0,0,BED_FOOT"));
        reject(List.of("0,-2,0,X"));reject(List.of("-8,0,0,X"));reject(List.of("1,11,0,X"));
        reject(List.of("0,1,8,X"));reject(List.of("0,0,0,CHEST,more"));reject(List.of("0,0,0,sign text"));
        reject(Collections.nCopies(2701,"0,0,0,X"));
        if(args.length>0){
            var dir=Path.of(args[0]);
            var snapshot=Files.readAllLines(dir.resolve("blocks.txt"));
            byte[] observed=ShelterViews.png(snapshot);
            read(observed);
            Files.write(dir.resolve("observed.png"),observed);
            Files.write(dir.resolve("sample-house.png"),bytes);
            Files.write(dir.resolve("sample-house.txt"),complete);
            System.out.println("observed="+observed.length+" bytes, sample="+bytes.length+" bytes");
        }
        System.out.println("ShelterViewsTest PASS "+checks);
    }
}
