package city.qideng.wardrobe;

import io.netty.buffer.Unpooled;
import java.io.*;
import java.nio.file.*;
import java.util.*;
import rip.ysm.security.*;

public final class CodecTest {
    private static int checks;
    private static void check(boolean ok) {
        if(!ok) throw new AssertionError("check "+checks);
        checks++;
    }
    interface Test {void run() throws Exception;}
    private static void denied(Test f) throws Exception {
        try { f.run(); throw new AssertionError("unexpected acceptance "+checks); }
        catch(IOException expected) {checks++;}
    }
    private static Wire.Packet choice(String id,String texture) throws Exception {
        var bytes=new ByteArrayOutputStream();
        bytes.write(id.length());bytes.write(id.getBytes("US-ASCII"));
        bytes.write(texture.length());bytes.write(texture.getBytes("US-ASCII"));
        return new Wire.Packet(5,bytes.toByteArray());
    }
    private static Wire.Packet reply(byte[] key,int step,List<Rack.Ref> refs) throws Exception {
        try(var buf=new YSMByteBuf(Unpooled.buffer())) {
            buf.writeGarbageHeader(24,new byte[24]);
            buf.writeVarInt(step);
            if(step==2)buf.writeByte((byte)0);
            else {
                buf.writeVarInt(refs.size());
                for(var ref:refs){buf.writeVarLong(ref.a());buf.writeVarLong(ref.b());}
            }
            return new Wire.Packet(2,YsmCrypt.encrypt(buf.toArray(),key,step==2).data());
        }
    }
    private static byte[] key(Wire.Link link) throws Exception {
        var offer=Wire.read(link.begin());
        check(offer.id()==1);
        byte[] handshake=YsmCrypt.decrypt(offer.body(),YsmCrypt.publicKey);
        return Arrays.copyOfRange(handshake,handshake.length-56,handshake.length);
    }
    public static void main(String[] args) throws Exception {
        var root=Path.of(args[0]).resolve("private-test");
        var rack=new Rack(root);
        var again=new Rack(root);
        check(again.items.keySet().equals(rack.items.keySet()));
        check(rack.client.size()==22 && rack.mask()==(1<<22)-1);
        int slot=0;
        for(var item:rack.client.values()){
            int bit=1<<slot++;
            String name=rack.model(item.key());
            check(name.equals("closet/"+item.key()));
            denied(()->Wire.choose(choice(name,item.texture()),rack,0));
            denied(()->Wire.choose(choice("qideng_"+item.key(),item.texture()),rack,bit));
            denied(()->Wire.choose(choice(name,"bad"),rack,bit));
            for(String color:rack.textures.get(item.key())){
                var selected=Wire.choose(choice(name,color),rack,bit);
                check(selected.item()==item&&selected.texture().equals(color));
                check(Wire.read(Wire.wear(2,item,color,rack)).id()==4);
            }
        }
        check(again.directory==rack.directory && rack.items.size()==49 && rack.uniforms.size()==46);
        check(rack.items.values().stream().mapToInt(c->c.bytes().length).sum()<370_000L*rack.items.size()/43); // same byte budget per outfit as the original 43
        check(Wire.read(Wire.version()).id()==51);
        check(Wire.supported(new Wire.Packet(52,new byte[]{5,'2','.','6','.','0'})));
        check(!Wire.supported(new Wire.Packet(52,new byte[]{5,'2','.','5','.','0'})));
        for(int i=0;i<Wire.version().length;i++) {
            byte[] prefix=Arrays.copyOf(Wire.version(),i);
            denied(()->Wire.read(prefix));
        }
        denied(()->Wire.read(new byte[Wire.LIMIT+1]));
        denied(()->Wire.read(new byte[]{(byte)129,0,5}));
        denied(()->Wire.choose(choice("unknown","cloth")));
        denied(()->Wire.choose(choice("jade","cloth")));
        denied(()->Wire.choose(choice("qideng_jade","other")));
        check(Wire.choose(choice("default","default")).clear());
        for(var l:Rack.Look.values()) {
            check(Wire.choose(choice(l.model,"cloth")).look()==l);
            check(Wire.read(Wire.show(1025,l)).id()==4);
            denied(()->Wire.uniform(7,l.key,rack));
        }
        for(var id:rack.uniforms) {
            check(Wire.read(Wire.uniform(7,id,rack)).id()==4);
            denied(()->Wire.choose(choice("qideng_"+id,"cloth")));
            check(rack.model(id).equals("actors/qideng_"+id));
            denied(()->Wire.choose(choice(rack.model(id),"cloth"),rack,rack.mask()));
        }
        var link=new Wire.Link();
        byte[] first=key(link);
        denied(link::begin);
        Wire.Packet response=reply(first,2,List.of());
        denied(()->link.request(rack,response));
        var damaged=new Wire.Packet(2,response.body().clone());
        damaged.body()[damaged.body().length-1]^=1;
        denied(()->link.index(rack,damaged));
        check(link.index(rack,response).length>1024);
        denied(()->link.index(rack,response));
        var sample=rack.items.keySet().iterator().next();
        denied(()->link.request(rack,reply(first,4,List.of(sample,sample))));
        denied(()->link.request(rack,reply(first,4,List.of(new Rack.Ref(0,0)))));
        var request=reply(first,4,List.copyOf(rack.items.keySet()));
        check(request.body().length<Wire.LIMIT-3);
        var frames=link.request(rack,request);
        check(frames.size()==49 && frames.stream().allMatch(f->f.length<15000));
        denied(()->link.request(rack,request));
        var cached=new Wire.Link();
        var second=key(cached);
        cached.index(again,reply(second,2,List.of()));
        check(cached.request(again,reply(second,4,List.of())).isEmpty());
        if(args.length==2){
            // The provided fixtures are copied to this private temp folder before any mutation.
            Path source=Path.of(args[1]),added=Files.createDirectories(root.resolve("companions"));
            var rows=Files.readAllLines(source.resolve("manifest.tsv"));
            check(!rows.isEmpty()&&rows.size()<=24);
            for(var text:List.of("manifest.tsv","NOTICE.txt")) Files.copy(source.resolve(text),added.resolve(text));
            for(var row:rows){
                String digest=row.split("\t")[0];
                check(digest.matches("[a-f0-9]{64}"));
                var file=digest+(row.split("\t").length==6?".ysm":".bin");
                Files.copy(source.resolve(file),added.resolve(file));
                if(file.endsWith(".ysm"))
                    Files.copy(source.resolve(digest+".qdc"),added.resolve(digest+".qdc"));
            }
            var own=new Rack(root);
            check(own.skipped==null&&own.items.size()==49+rows.size()&&own.local.size()==rows.size());
            for(var item:own.local.values()){
                check(own.installed("local:"+item.digest())==item);
                check(own.installed(item.key())==null&&own.installed("local:"+item.key())==null);
                String old=item.digest().substring(0,63)+(item.digest().endsWith("f")?"0":"f");
                check(own.installed("local:"+old)==null);
                check(own.installed(null)==null&&own.installed("local:jade")==null);
                check(Wire.read(Wire.uniform(7,item.key(),own)).id()==4);
                denied(()->Wire.choose(choice("qideng_"+item.key(),"cloth")));
                check(Wire.choose(choice("qideng_"+item.key(),item.texture()),own,0).item()==item);
                denied(()->Wire.choose(choice("qideng_"+item.key(),"illegal"),own,own.mask()));
                denied(()->Wire.choose(choice("closet/"+item.key(),item.texture()),own,own.mask()));
            }
            var full=new Wire.Link();
            var secret=key(full);
            full.index(own,reply(secret,2,List.of()));
            var all=reply(secret,4,List.copyOf(own.items.keySet()));
            check(all.body().length<Wire.LIMIT-3);
            var sent=full.request(own,all);
            check(sent.size()>=own.items.size()&&sent.stream().allMatch(f->f.length<30100));
            int cursor=0;
            for(var cloth:own.items.values()){
                byte[] data=cloth.bytes();
                for(int start=0;start<data.length;start+=Wire.SLICE){
                    // Parse the actual wire envelopes including offsets, totals and last short slice.
                    var frame=sent.get(cursor++);
                    int at=0;
                    while((frame[at++]&128)!=0)check(at<=3);
                    check(frame[at++]==1);
                    var plain=YsmCrypt.decrypt(Arrays.copyOfRange(frame,at,frame.length),secret);
                    try(var segment=new YSMByteBuf(Unpooled.wrappedBuffer(plain))){
                        segment.skipGarbageHeader();
                        check(segment.readByte()==5);
                        check(segment.readVarLong()==cloth.ref().a()&&segment.readVarLong()==cloth.ref().b());
                        check(segment.readVarInt()==data.length&&segment.readVarInt()==start);
                        int len=segment.readVarInt();
                        check(len==Math.min(data.length-start,Wire.SLICE)&&len==segment.getRawBuf().readableBytes());
                        byte[] piece=new byte[len];
                        segment.getRawBuf().readBytes(piece);
                        check(Arrays.equals(piece,0,len,data,start,start+len));
                    }
                }
            }
            check(cursor==sent.size());
            // The server limits the encoded additions, not the source directory on disk.
            int optionalBytes=own.items.values().stream().filter(item->own.local.containsKey(item.key()))
                    .mapToInt(item->item.bytes().length).sum();
            System.out.println("PASS segmented wardrobe models="+own.items.size()+" frames="+cursor
                    +" optionalBytes="+optionalBytes+" remainingBytes="+(3*1024*1024-optionalBytes)
                    +" availableSlots="+(8-own.local.size()));
            Files.writeString(added.resolve("manifest.tsv"),rows.getFirst()+"\n",StandardOpenOption.APPEND);
            var duplicate=new Rack(root);
            check(duplicate.skipped!=null&&duplicate.local.isEmpty()&&duplicate.items.size()==49);
            Files.write(added.resolve("manifest.tsv"),rows);
            for(String row:rows){
                var cols=row.split("\t");
                if(cols.length!=6)continue;
                for(String ext:List.of(".qdc",".ysm")){
                    var fixture=added.resolve(cols[0]+ext);
                    byte[] intact=Files.readAllBytes(fixture);
                    byte[] changed=intact.clone();changed[changed.length/2]^=1;
                    Files.write(fixture,changed);
                    var corrupt=new Rack(root);
                    check(corrupt.skipped!=null&&corrupt.local.isEmpty()&&corrupt.items.size()==49);
                    Files.write(fixture,intact);
                }
            }
            var last=rows.getLast().split("\t");
            Files.write(added.resolve(last[0]+(last.length==6?".ysm":".bin")),new byte[2048]);
            var altered=new Rack(root);
            check(altered.skipped!=null&&altered.local.isEmpty()&&altered.items.size()==49);
            Files.writeString(added.resolve("manifest.tsv"),"../nope\tnope\t男\tnope\n");
            var invalid=new Rack(root);
            check(invalid.skipped!=null&&invalid.local.isEmpty()&&invalid.items.size()==49);
        }
        Files.write(root.resolve("catalog.bin"),new byte[10]);
        denied(()->new Rack(root));
        System.out.println("PASS wardrobe codec "+checks+" checks, bytes="+frames.stream().mapToInt(f->f.length).sum());
    }
}
