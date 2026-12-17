package city.qideng.wardrobe;

import io.netty.buffer.Unpooled;
import java.io.*;
import java.nio.*;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.*;
import rip.ysm.algorithms.CityHash;
import rip.ysm.security.*;

/** ModernYSM 2.6.0, Fabric 26.3. Small client requests. Bounded outbound model segments. */
final class Wire {
    static final String CHANNEL="yes_steve_model:2_6_0";
    private static final String VERSION="2.6.0";
    // Up to 73 pairs of 10-byte varlongs plus the bounded handshake envelope.
    static final int LIMIT=2048;
    private static final SecureRandom random=new SecureRandom();
    record Packet(int id,byte[] body) {}
    record Selection(boolean clear,Rack.Look look,Rack.Fitting item,String texture) {}

    static void require(boolean ok) throws IOException {
        if(!ok) throw new IOException("unexpected wardrobe payload");
    }
    private static void integer(OutputStream out,int n) throws IOException {
        do {
            int low=n&127;
            n>>>=7;
            out.write(n==0?low:low|128);
        } while(n!=0);
    }
    private static int length(InputStream in) throws IOException {
        int n=in.read(); require(n>=0);
        if(n<128)return n;
        int more=in.read(); require(more>0&&more<128);
        return (n&127)|(more<<7);
    }
    private static void text(OutputStream out,String s) throws IOException {
        byte[] bytes=s.getBytes(StandardCharsets.UTF_8);
        integer(out,bytes.length);
        out.write(bytes);
    }
    private static String text(ByteArrayInputStream in) throws IOException {
        int n=length(in);require(n<=64&&n<=in.available());
        String s=new String(in.readNBytes(n),StandardCharsets.US_ASCII);
        require(s.matches("[a-zA-Z0-9_./:-]*"));
        return s;
    }
    static Packet read(byte[] raw) throws IOException {
        require(raw.length>=2 && raw.length<=LIMIT);
        var in=new ByteArrayInputStream(raw);
        int n=length(in);
        require(n==in.available()&&n>0);
        return new Packet(in.read(),in.readAllBytes());
    }
    private static byte[] wrap(int id,byte[] data) throws IOException {
        require(data.length<30000);
        var out=new ByteArrayOutputStream();
        integer(out,data.length+1);out.write(id);out.write(data);
        return out.toByteArray();
    }
    static byte[] version() throws IOException {
        var out=new ByteArrayOutputStream();
        text(out,VERSION);
        text(out,"open_ysm:v1");out.write(0); // uploads unavailable
        return wrap(51,out.toByteArray());
    }
    static boolean supported(Packet p) throws IOException {
        if(p.id()!=52) return false;
        var in=new ByteArrayInputStream(p.body());
        if(!VERSION.equals(text(in))) return false;
        return (in.available()==0 || "open_ysm:model_sync_fragments_v1".equals(text(in)))&&in.available()==0;
    }
    static byte[] show(int entity,Rack.Look selected) throws IOException {
        return appearance(entity,selected==null?null:selected.model,"cloth");
    }
    static byte[] uniform(int entity,String key,Rack rack) throws IOException {
        var item=rack.fitting(key);
        require(rack.uniforms.contains(key)||item!=null);
        return appearance(entity,rack.model(key),item==null?"cloth":item.texture());
    }
    static byte[] wear(int entity,Rack.Fitting item,String texture,Rack rack)throws IOException{
        require(rack.fitting(item.key())==item&&rack.allows(item,texture));
        return appearance(entity,rack.model(item.key()),texture);
    }
    private static byte[] appearance(int entity,String selected,String texture) throws IOException {
        var out=new ByteArrayOutputStream();
        integer(out,entity);
        text(out,selected==null?"default":selected);
        text(out,selected==null?"default":texture);
        out.write(selected==null?1:0);
        integer(out,entity);
        out.write(0);out.write(0); // no replacement of any game state
        return wrap(4,out.toByteArray());
    }
    static Selection choose(Packet packet) throws IOException {
        return choose(packet,null,0);
    }
    static Selection choose(Packet packet,Rack rack,int bits) throws IOException {
        require(packet.id()==5);
        var in=new ByteArrayInputStream(packet.body());
        String name=text(in),texture=text(in);
        require(in.available()==0);
        if("default".equals(name)||name.isEmpty())return new Selection(true,null,null,"default");
        if(rack!=null&&name.matches("(?:qideng_|closet/)x[0-9a-f]{15}")){
            String key=name.substring(7);
            var item=rack.fitting(key);
            require(item!=null&&rack.available(key,bits)&&name.equals(rack.model(key))&&rack.allows(item,texture));
            return new Selection(false,null,item,texture);
        }
        var l=Rack.Look.find(name);
        require(l!=null && l.model.equals(name) && "cloth".equals(texture));
        return new Selection(false,l,null,texture);
    }
    private static YSMByteBuf frame(int kind) {
        var out=new YSMByteBuf(Unpooled.buffer(256,30720));
        byte[] pad=new byte[24];random.nextBytes(pad);
        out.writeGarbageHeader(pad.length,pad);
        out.writeByte((byte)kind);
        return out;
    }
    private static byte[] open(Packet p,byte[] k) throws Exception {
        require(p.id()==2 && k!=null && p.body().length>=12 && p.body().length<=LIMIT);
        var b=p.body();
        int len=b.length-8;
        // Check the protocol checksum before entering the library. The upstream decoder
        // otherwise prints the raw packet on a mismatch.
        long actual=new CityHash().hash64WithSeed(b,0,len,YsmCrypt.SEED_PACKET_VERIFICATION);
        require(actual==ByteBuffer.wrap(b).order(ByteOrder.LITTLE_ENDIAN).getLong(len));
        return YsmCrypt.decrypt(b,k);
    }
    private static byte[] sync(YSMByteBuf out,byte[] key) throws Exception {
        return wrap(1,YsmCrypt.encrypt(out.toArray(),key,false).data());
    }
    static final int SLICE=24576;
    static final class Link {
        private byte[] exchange;
        private boolean indexed, transferred;
        byte[] begin() throws Exception {
            require(exchange==null&&!indexed&&!transferred);
            try(var out=frame(1)) {
                var p=YsmCrypt.encrypt(out.toArray(),YsmCrypt.publicKey,true);
                exchange=p.nextKey();
                return wrap(1,p.data());
            }
        }
        byte[] index(Rack rack,Packet response) throws Exception {
            return index(rack,response,false);
        }
        private static void folder(YSMByteBuf out,String id,String title,String detail,byte[] icon){
            out.writeString(id+"/");out.writeVarInt(1);out.writeByteArray(icon);
            // This release feeds these fields to YSMClientMapper.toTexture(format,width,height).
            out.writeVarInt(2);out.writeVarInt(Covers.W);out.writeVarInt(Covers.H);out.writeVarInt(1);
            out.writeVarInt(1);out.writeString(title);out.writeString(detail);out.writeVarInt(0);
        }
        byte[] index(Rack rack,Packet response,boolean local) throws Exception {
            require(exchange!=null&&!indexed&&!transferred);
            byte[] data=open(response,exchange);
            byte[] next=new byte[56];
            try(var in=new YSMByteBuf(Unpooled.wrappedBuffer(data))) {
                in.skipGarbageHeader();
                require(in.readByte()==2&&in.readByte()==0&&in.getRawBuf().readableBytes()==56);
                in.getRawBuf().readBytes(next);
            }
            try(var out=frame(3)) {
                out.writeVarLong(rack.directory);
                out.getRawBuf().writeBytes(rack.index).writeBytes(rack.cache);
                out.writeVarInt(rack.items.size());
                for(var item:rack.items.values()){
                    out.writeVarLong(item.ref().a());out.writeVarLong(item.ref().b());
                    out.writeString(rack.model(item.key()));
                    out.writeVarInt(rack.uniforms.contains(item.key())&&!rack.local.containsKey(item.key())?1:0);
                    out.writeVarInt(0);out.writeVarInt(32);
                }
                // The native grid is only ten cells wide. Group locked actor models in one folder.
                out.writeVarInt(local?2:1);
                folder(out,"actors","街坊图鉴","角色专用 · 仅供浏览",rack.peopleIcon);
                if(local)folder(out,"closet","本机衣橱","本机的免费内置衣装与服装包",rack.personalIcon);
                out.writeVarInt(0);
                indexed=true;
                return sync(out,next);
            }
        }
        List<byte[]> request(Rack rack,Packet response) throws Exception {
            require(exchange!=null&&indexed&&!transferred);
            var requested=new LinkedHashSet<Rack.Ref>();
            try(var in=new YSMByteBuf(Unpooled.wrappedBuffer(open(response,exchange)))) {
                in.skipGarbageHeader();require(in.readByte()==4);
                int count=in.readVarInt();require(count>=0 && count<=rack.items.size());
                for(int i=0;i<count;i++) {
                    var ref=new Rack.Ref(in.readVarLong(),in.readVarLong());
                    require(rack.items.containsKey(ref)&&requested.add(ref));
                }
                require(!in.getRawBuf().isReadable());
            }
            var frames=new ArrayList<byte[]>();
            for(var ref:requested){
                byte[] data=rack.items.get(ref).bytes();
                // ModernYSM model_sync_fragments_v1. Each chunk has its own bounded envelope.
                for(int offset=0;offset<data.length;offset+=SLICE)try(var out=frame(5)){
                    int size=Math.min(data.length-offset,SLICE);
                    out.writeVarLong(ref.a());out.writeVarLong(ref.b());
                    out.writeVarInt(data.length);out.writeVarInt(offset);out.writeVarInt(size);
                    out.getRawBuf().writeBytes(data,offset,size);
                    frames.add(sync(out,exchange));
                }
            }
            transferred=true;
            Arrays.fill(exchange,(byte)0);
            exchange=null;
            return frames;
        }
    }
}
