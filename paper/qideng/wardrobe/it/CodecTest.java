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
        Files.write(root.resolve("catalog.bin"),new byte[10]);
        denied(()->new Rack(root));
        System.out.println("PASS wardrobe codec "+checks+" checks, bytes="+frames.stream().mapToInt(f->f.length).sum());
    }
}
