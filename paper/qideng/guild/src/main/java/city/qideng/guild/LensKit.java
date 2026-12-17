package city.qideng.guild;

import com.google.gson.*;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.security.*;
import java.util.*;
import java.util.zip.ZipFile;
import javax.imageio.ImageIO;
import static city.qideng.guild.Lens.*;

/** Used by the single darkroom thread. Reads the operator's installed game and the
 * server's own optional resident pack in place. Never downloads, copies or serves assets. */
final class LensKit implements AutoCloseable {
    private static final String GAME="4508d006323f24fa02876310c192d739af56516eb259000ac50f0909a68c9a2d";
    private static final String FOLK="9f77b9671f0855345c49bad42f798e57d54b9b90251b0a8de480d0de731545d4";
    private static final String FOLK_QD25="e8689f22ab5fb96e05028a5918f264809cd7e32a3a24251c1d41921d082cca03";
    private static final String FOLK_QD20="c2efd231d1cb64e13287b421d0bd38c0fea89efbdd32b9a32cadf472033692ea";
    private final ZipFile game,folk;
    private final Map<String,Image> images=new HashMap<>();
    private final Map<String,JsonObject> data=new HashMap<>();
    private final Map<String,Model> models=new LinkedHashMap<>();
    private final Map<String,Image> skins=new HashMap<>();
    private static final String[] PEOPLE={"alex","ari","efe","kai","makena","noor","steve","sunny","zuri"};
    private static final V ZERO=new V(0,0,0);
    private static ZipFile trusted(String path,String... editions) throws IOException {
        Path p=Path.of(path);
        if(!p.isAbsolute() || !Files.isRegularFile(p,LinkOption.NOFOLLOW_LINKS) || Files.size(p)>(100L<<20))
            throw new IOException("lens input unavailable");
        try {
            var sha=MessageDigest.getInstance("SHA-256");
            try(var in=new DigestInputStream(Files.newInputStream(p),sha)) { in.transferTo(OutputStream.nullOutputStream()); }
            if(!Set.of(editions).contains(HexFormat.of().formatHex(sha.digest()))) throw new IOException("incorrect lens edition");
        } catch(NoSuchAlgorithmException ex) { throw new AssertionError(ex); }
        return new ZipFile(p.toFile());
    }
    LensKit(Path config) throws IOException {
        if(!Files.exists(config)) {
            game=null;
            folk=null;
            return;
        }
        if(!Files.isRegularFile(config,LinkOption.NOFOLLOW_LINKS) || Files.size(config)>4096) throw new IOException("lens config");
        var paths=Files.readAllLines(config,StandardCharsets.UTF_8);
        if(paths.size()!=2) throw new IOException("lens inputs");
        game=trusted(paths.getFirst(),GAME);
        try { folk=trusted(paths.getLast(),FOLK,FOLK_QD25,FOLK_QD20); }
        catch(IOException|RuntimeException ex) { game.close();throw ex; }
    }
    boolean detailed() { return game!=null; }
    @Override public void close() throws IOException {
        if(game!=null) try { game.close(); } finally { folk.close(); }
        models.clear(); data.clear(); images.clear(); skins.clear();
    }
    private static String key(String name) { return name.startsWith("minecraft:")?name.substring(10):name; }
    private JsonObject json(String file) {
        if(game==null) return null;
        var known=data.get(file);
        if(known!=null) return known;
        var entry=game.getEntry("assets/minecraft/"+file+".json");
        if(entry==null || entry.getSize()>524288) return null;
        try (var in=new InputStreamReader(game.getInputStream(entry),StandardCharsets.UTF_8)) {
            JsonObject obj=JsonParser.parseReader(in).getAsJsonObject();
            data.put(file,obj);
            return obj;
        } catch(IOException ex) { throw new UncheckedIOException(ex); }
    }
    private Image png(ZipFile source,String path) {
        if(source==null) return null;
        var entry=source.getEntry(path);
        if(entry==null || entry.getSize()>1<<20) return null;
        try(var in=source.getInputStream(entry)) {
            var img=ImageIO.read(in);
            if(img==null || img.getWidth()>256 || img.getHeight()<img.getWidth()) return null;
            return Image.of(img);
        } catch(IOException ex) { throw new UncheckedIOException(ex); }
    }
    private static int pigment(String id) {
        if(id.contains("cherry")) return id.endsWith("log")?0x613b42:0xf1babc;
        if(id.contains("leaves") || id.contains("moss")) return 0x62843c;
        if(id.contains("grass")) return 0x91b45a;
        if(id.contains("stone") && !id.contains("sandstone")) return 0x8d8988;
        if(id.contains("lantern") || id.contains("light")) return 0xffca82;
        if(id.contains("glass")) return 0x9bcad6;
        if(id.contains("prismarine") || id.contains("oxidized")) return 0x3b8d8c;
        if(id.contains("dirt")) return 0x996544;
        if(id.contains("sand") || id.contains("birch")) return 0xe3d19a;
        if(id.contains("snow") || id.contains("white")) return 0xf3f0e8;
        if(id.contains("spruce") || id.contains("dark_oak")) return 0x70472d;
        if(id.equals("water")) return 0x4587bf;
        if(id.equals("lava")) return 0xff740d;
        return 0xb88d64;
    }
    private static Image swatch(int rgb,int alpha) {
        int[] pixels=new int[256];
        for(int i=0;i<256;i++) {
            double s=.933+.15*Math.floorMod((i*13093)^(i*489),113)/113d;
            pixels[i]=alpha<<24|rgb((rgb>>16&255)*s,(rgb>>8&255)*s,(rgb&255)*s);
        }
        return new Image(pixels,16);
    }
    private Image texture(String ref,int tint,String id) {
        String key=ref+"/"+tint+(ref.isEmpty()?id:"");
        Image cached=images.get(key);
        if(cached!=null) return cached;
        Image raw=ref.isEmpty()?null:png(game,"assets/minecraft/textures/"+ref+".png");
        if(raw==null) return images.computeIfAbsent(key,k->swatch(pigment(id),id.contains("glass")?65:id.equals("water")?172:255));
        if(tint!=0xffffff || id.equals("water") || id.contains("glass")) {
            int[] pixels=raw.rgba();
            for(int i=0;i<pixels.length;i++) {
                int c=pixels[i],alpha=c>>>24;
                if(id.equals("water")) alpha=164;
                if(id.contains("glass") && alpha==0) { c=0xd7f2fa;alpha=40; }
                pixels[i]=(alpha<<24)|rgb((c>>16&255)*(tint>>16&255)/255d,(c>>8&255)*(tint>>8&255)/255d,
                                           (c&255)*(tint&255)/255d);
            }
        }
        images.put(key,raw);
        return raw;
    }
    private static String str(JsonObject obj,String key,String other) {
        if(!obj.has(key)) return other;
        var value=obj.get(key);
        if(value.isJsonObject()) return str(value.getAsJsonObject(),"sprite",other);
        return value.isJsonPrimitive()?value.getAsString():other;
    }
    private static double num(JsonObject obj,String key) { return obj.has(key)?obj.get(key).getAsDouble():0; }
    private static V vec(JsonArray a) {
        return new V(a.get(0).getAsDouble()/16,a.get(1).getAsDouble()/16,a.get(2).getAsDouble()/16);
    }
    private static boolean contains(String filter,String value) {
        boolean inverse=filter.startsWith("!");
        if(inverse) filter=filter.substring(1);
        return Arrays.asList(filter.split("[|]")).contains(value)!=inverse;
    }
    private static boolean rule(JsonObject cond,Map<String,String> state) {
        if(cond==null) return true;
        for(String k:cond.keySet()) {
            if(k.equals("AND") || k.equals("OR")) {
                boolean any=false,all=true;
                for(JsonElement part:cond.getAsJsonArray(k)) {
                    boolean test=rule(part.getAsJsonObject(),state);
                    any|=test; all&=test;
                }
                if(k.equals("AND")?!all:!any) return false;
            } else if(!contains(str(cond,k,""),state.get(k))) return false;
        }
        return true;
    }
    private static boolean variant(String test,Map<String,String> state) {
        if(test.isEmpty()) return true;
        for(String pair:test.split(",")) {
            String[] s=pair.split("=",2);
            if(s.length!=2 || !contains(s[1],state.get(s[0]))) return false;
        }
        return true;
    }
    private static double[] uv(String side,V a,V b) {
        return switch(side) {
            case "north"->new double[]{1-b.x(),1-b.y(),1-a.x(),1-a.y()};
            case "south"->new double[]{a.x(),1-b.y(),b.x(),1-a.y()};
            case "west"->new double[]{a.z(),1-b.y(),b.z(),1-a.y()};
            case "east"->new double[]{1-b.z(),1-b.y(),1-a.z(),1-a.y()};
            case "up"->new double[]{a.x(),a.z(),b.x(),b.z()};
            default->new double[]{a.x(),1-b.z(),b.x(),1-a.z()};
        };
    }
    private void bake(List<Quad> out,JsonElement option,String id) {
        if(option.isJsonArray()) option=option.getAsJsonArray().get(0);
        var spec=option.getAsJsonObject();
        String node=str(spec,"model","");
        var slots=new HashMap<String,String>();
        JsonArray boxes=null;
        for(int i=0;i<16 && !node.isEmpty();i++) {
            var m=json("models/"+key(node));
            if(m==null) break;
            if(m.has("textures")) {
                var t=m.getAsJsonObject("textures");
                for(String k:t.keySet()) slots.putIfAbsent(k,str(t,k,""));
            }
            if(boxes==null && m.has("elements")) boxes=m.getAsJsonArray("elements");
            node=str(m,"parent","");
        }
        if(boxes==null) return;
        double yaw=-num(spec,"y"),pitch=-num(spec,"x");
        for(var element:boxes) {
            JsonObject box=element.getAsJsonObject();
            V from=vec(box.getAsJsonArray("from")),to=vec(box.getAsJsonArray("to"));
            JsonObject sides=box.getAsJsonObject("faces"),rotation=box.getAsJsonObject("rotation");
            if(sides==null) continue;
            for(String side:sides.keySet()) {
                JsonObject face=sides.getAsJsonObject(side);
                String ref=str(face,"texture","");
                for(int i=0;i<16 && ref.startsWith("#");i++) ref=slots.getOrDefault(ref.substring(1),"");
                if(ref.isEmpty() || ref.startsWith("#")) continue;
                int tint=0xffffff;
                if(face.has("tintindex") && num(face,"tintindex")>=0) {
                    if(id.contains("redstone")) tint=0xa91108;
                    else if(id.contains("spruce")) tint=0x639a76;
                    else if(id.contains("birch")) tint=0x97bc68;
                    else if(!id.contains("cherry")) tint=id.contains("leaves")?0x78ab43:0x93c658;
                }
                V[] p=corners(side,from,to);
                if(p[1].equals(p[0]) || p[2].equals(p[0])) continue;
                for(int i=0;i<3;i++) {
                    V point=p[i];
                    if(rotation!=null && rotation.has("axis")) {
                        point=point.rotate("xyz".indexOf(str(rotation,"axis","y")),num(rotation,"angle"),
                            vec(rotation.getAsJsonArray("origin")),Boolean.parseBoolean(str(rotation,"rescale","false")));
                    }
                    p[i]=point.rotate(0,pitch,CENTER,false).rotate(1,yaw,CENTER,false);
                }
                double[] coords=uv(side,from,to);
                if(face.has("uv")) for(int i=0;i<4;i++) coords[i]=face.getAsJsonArray("uv").get(i).getAsDouble()/16;
                out.add(new Quad(p[0],p[1],p[2],texture(key(ref),tint,id),
                    coords[0],coords[1],coords[2],coords[3],(int)num(face,"rotation")));
            }
        }
    }
    private void box(List<Quad> out,V lo,V hi,Image image) {
        for(String side:SIDES) {
            V[] p=corners(side,lo,hi);
            out.add(new Quad(p[0],p[1],p[2],image,0,0,1,1,0));
        }
    }
    private Model build(String text) {
        int pos=text.indexOf('[');
        String id=key(pos<0?text:text.substring(0,pos));
        if(id.equals("air") || id.endsWith("_air") || Set.of("barrier","light","structure_void").contains(id)) return AIR;
        var props=new HashMap<String,String>();
        if(pos>0) for(String field:text.substring(pos+1,text.length()-1).split(",")) {
            String[] pair=field.split("=",2);
            if(pair.length==2) props.put(pair[0],pair[1]);
        }
        boolean liquid=id.equals("water") || id.equals("lava");
        boolean glow=!Objects.equals(props.get("lit"),"false") &&
            (id.contains("lantern") || id.contains("torch") || id.contains("glow") || id.contains("fire")
             || id.contains("light") || id.equals("beacon") || id.contains("froglight") || id.equals("lava"));
        var faces=new ArrayList<Quad>();
        var rules=json("blockstates/"+id);
        if(liquid) {
            Image image=texture("block/"+id+"_still",id.equals("water")?0x539af5:0xffffff,id);
            int level=Integer.parseInt(props.getOrDefault("level","0"));
            double h=level==0?.88:level>=8?1:Math.max(.125,(8-level)/9d);
            box(faces,ZERO,new V(1,h,1),image);
        } else if(rules!=null) {
            if(rules.has("variants")) {
                var variants=rules.getAsJsonObject("variants");
                for(String k:variants.keySet()) if(variant(k,props)) {
                    bake(faces,variants.get(k),id);
                    break;
                }
            }
            if(rules.has("multipart")) for(var part:rules.getAsJsonArray("multipart")) {
                JsonObject row=part.getAsJsonObject();
                if(rule(row.getAsJsonObject("when"),props)) bake(faces,row.get("apply"),id);
            }
        }
        if(faces.isEmpty()) {
            String palette=id.contains("chest")?"spruce_planks":id.endsWith("_sign")?id.substring(0,id.length()-5)+"_planks":
                id.endsWith("_bed")?id.replace("_bed","_wool"):id.endsWith("_banner")?"white_wool":id;
            Image color=texture("block/"+palette,0xffffff,id);
            if(id.contains("chest")) box(faces,new V(.055,0,.055),new V(.945,.875,.945),color);
            else if(id.contains("wall_sign") || id.contains("wall_banner")) {
                boolean banner=id.contains("banner");
                for(String side:List.of(props.getOrDefault("facing","north"))) {
                    boolean x=side.equals("east") || side.equals("west");
                    boolean low=side.equals("east") || side.equals("south");
                    double u=low?0:.89,v=low?.11:1;
                    box(faces,new V(x?u:0,banner?0:.25,x?0:u),new V(x?v:1,banner?1:.75,x?1:v),color);
                }
            } else if(id.endsWith("_sign")) {
                box(faces,new V(.46,0,.46),new V(.54,.5,.54),color);
                box(faces,new V(0,.48,.44),new V(1,1,.56),color);
            } else if(id.endsWith("_slab")) {
                boolean top="top".equals(props.get("type"));
                box(faces,new V(0,top?.5:0,0),new V(1,top?1:.5,1),color);
            } else if(id.contains("grass") && !id.contains("block") || id.endsWith("_petals") || id.contains("flower") && !id.contains("pot"))
                box(faces,new V(.3,0,.3),new V(.7,.31,.7),color);
            else if(id.contains("torch") || id.contains("lantern") && !id.contains("sea"))
                box(faces,new V(.36,0,.36),new V(.64,.6,.64),color);
            else box(faces,ZERO,new V(1,id.endsWith("_bed")?.55:1,1),color);
        }
        return new Model(faces.toArray(Quad[]::new),glow,
            !liquid && faces.size()==6 && !id.contains("glass") && !id.contains("leaves") && !id.contains("sign"),liquid);
    }
    Model material(String id) {
        Model v=models.get(id);
        if(v!=null) return v;
        if(models.size()>=3072) models.remove(models.keySet().iterator().next());
        v=build(id);
        models.put(id,v);
        return v;
    }
    // The selected volunteer faces the lens for a still pose. The effective skin is frozen
    // for this exposure. No visible name, chat, inventory, profile URL or API token is included.
    Quad[] figure(Seat seat) {
        String name=seat.skin();
        int variant=Math.floorMod(seat.token().hashCode(),18);
        boolean local=!name.isEmpty();
        boolean slim=!local && variant<9;
        String address=local?"resident/"+name:(slim?"slim/":"wide/")+PEOPLE[variant%9];
        var skin=skins.get(address);
        if(skin==null) {
            if(local && name.matches("[a-z][a-z0-9_]{1,23}"))
                skin=png(folk,"assets/qideng/textures/entity/"+address+".png");
            if(!local) skin=png(game,"assets/minecraft/textures/entity/player/"+address+".png");
            if(skin==null || skin.side()!=64) skin=inkSkin(variant);
            skins.put(address,skin);
        }
        var parts=new ArrayList<Quad>();
        for(int layer=0;layer<2;layer++) {
            int y=16*layer;
            part(parts,seat,skin,-4,24,-4,8,8,8,32*layer,0,layer*.35);
            part(parts,seat,skin,-4,12,-2,8,12,4,16,16+y,layer*.2);
            part(parts,seat,skin,-4,0,-2,4,12,4,0,16+y,layer*.21);
            part(parts,seat,skin,0,0,-2,4,12,4,16-16*layer,48,layer*.21);
            int w=slim?3:4;
            part(parts,seat,skin,-4-w,12,-2,w,12,4,40,16+y,layer*.22);
            part(parts,seat,skin,4,12,-2,w,12,4,32+16*layer,48,layer*.22);
        }
        return parts.toArray(Quad[]::new);
    }
    private static Image inkSkin(int index) {
        int[] a=new int[64*64];
        int jacket=switch(index%3) {case 0->0xff396d72;case 1->0xffa45249;default->0xff624d83;};
        int hair=index%2==0?0xff4d3023:0xffb87545;
        for(int y=0;y<64;y++) for(int x=0;x<64;x++) {
            if(y<16 && x<32) {
                a[64*y+x]=y<10 || x<8 || x>15?hair:y==12 && (x==9 || x==14)?0xff19252e:0xffedb184;
            } else if(y>=16 && y<32 || y>=48 && x>=16 && x<48)
                a[64*y+x]=x<16 || y>=48 && x<32?0xff354262:jacket;
        }
        return new Image(a,64);
    }
    private static void part(List<Quad> parts,Seat s,Image skin,int x,int y,int z,int w,int h,int d,int u,int v,double outset) {
        V lo=new V(x-outset,y-outset,z-outset),hi=new V(x+w+outset,y+h+outset,z+d+outset);
        for(String face:SIDES) {
            var p=corners(face,lo,hi);
            for(int i=0;i<3;i++) p[i]=s.foot().add(p[i].mul(1.8/32).rotate(1,-s.yaw(),ZERO,false));
            int left=u+switch(face) {
                case "north" -> d+w+d;
                case "west" -> 0;
                case "east","down" -> d+w;
                default -> d;
            };
            boolean cap=face.equals("up") || face.equals("down");
            int top=v+(cap?0:d),width=face.equals("west") || face.equals("east")?d:w,height=cap?d:h;
            parts.add(new Quad(p[0],p[1],p[2],skin,left/64d,top/64d,(left+width)/64d,(top+height)/64d,0));
        }
    }
}
