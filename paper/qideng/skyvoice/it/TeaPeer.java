import de.maxhenkel.voicechat.BuildConstants;
import de.maxhenkel.voicechat.Voicechat;
import de.maxhenkel.voicechat.logging.VoicechatLogger;
import de.maxhenkel.voicechat.logging.LogLevel;
import de.maxhenkel.voicechat.util.FriendlyByteBuf;
import de.maxhenkel.voicechat.voice.common.*;
import de.maxhenkel.voicechat.plugins.impl.opus.JavaOpusDecoderImpl;
import de.maxhenkel.voicechat.plugins.impl.opus.JavaOpusEncoderImpl;
import de.maxhenkel.voicechat.concentus.OpusApplication;
import io.netty.buffer.Unpooled;
import java.io.*;
import java.net.*;
import java.nio.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.concurrent.locks.LockSupport;

/**
 * Headless client for the pinned SVC 2.6.25 test fixture, run by tea_voice.py only.
 * SVC's Bukkit jar contains the wire packets, framing and Opus codecs used here.
 * Microphone input and decoded output go solely through anonymous pipes to the test.
 */
public final class TeaPeer {
    static final UUID SELF = UUID.nameUUIDFromBytes("OfflinePlayer:QdCity".getBytes(StandardCharsets.UTF_8));
    static final InetAddress LOCAL = InetAddress.ofLiteral("127.0.0.1");
    final DatagramSocket socket;
    final Secret session;
    final UUID speaker;
    final JavaOpusDecoderImpl decoder = new JavaOpusDecoderImpl(48000,960);
    final JavaOpusEncoderImpl encoder = new JavaOpusEncoderImpl(48000,960,1275,OpusApplication.OPUS_APPLICATION_VOIP);
    int frames, peak;
    long lastTime, lastSeq;
    boolean complete;
    UUID channel;
    ByteArrayOutputStream feedback = new ByteArrayOutputStream();

    TeaPeer(DatagramSocket socket, int udp, UUID npc, byte[] welcome) throws Exception {
        if (BuildConstants.COMPATIBILITY_VERSION!=20 || udp<1024 || udp>65535) throw new IllegalArgumentException();
        this.socket=socket;
        this.speaker=npc;
        var buf=new FriendlyByteBuf(Unpooled.wrappedBuffer(welcome));
        try {
            session=Secret.fromBytes(buf);
            if (buf.readInt()!=udp || !SELF.equals(buf.readUUID())) throw new IOException("SVC did not match disposable player");
        } finally { buf.release(); Arrays.fill(welcome,(byte)0); }
        socket.connect(LOCAL,udp);
        socket.setSoTimeout(120);
    }
    void send(Packet<?> value) throws Exception {
        byte[] data=new NetworkMessage(value).write(session);
        var b=new FriendlyByteBuf();
        try {
            b.writeByte(NetworkMessage.MAGIC_BYTE);
            b.writeUUID(SELF);
            b.writeByteArray(data);
            socket.send(new DatagramPacket(b.array(),b.writerIndex()));
        } finally { b.release(); }
    }
    int poll() throws Exception {
        var packet=new DatagramPacket(new byte[4096],4096);
        try {socket.receive(packet);} catch (SocketTimeoutException e) {return 0;}
        if (!packet.getAddress().equals(LOCAL)) throw new IOException("peer not local");
        var envelope=new FriendlyByteBuf(Unpooled.wrappedBuffer(packet.getData(),0,packet.getLength()));
        byte[] frame;
        try {
            if(envelope.readByte()!=NetworkMessage.MAGIC_BYTE) throw new IOException("unexpected datagram");
            frame=session.decrypt(envelope.readByteArray(4096));
        } finally { envelope.release(); }
        var data=new FriendlyByteBuf(Unpooled.wrappedBuffer(frame));
        try {
            int id=data.readUnsignedByte();
            switch(id) {
                case 2 -> sound(new PlayerSoundPacket().fromBytes(data));
                case 6 -> send(new ConnectionCheckPacket());
                case 7 -> send(new PingPacket().fromBytes(data));
                case 8 -> send(new KeepAlivePacket());
                case 9 -> send(new ConnectionCheckAckPacket());
            }
            return id;
        } finally {data.release();}
    }
    void sound(PlayerSoundPacket pkt) throws Exception {
        if(!speaker.equals(pkt.getSender())) throw new IOException("unexpected entity sound");
        if(channel==null) channel=pkt.getChannelId();
        if(!channel.equals(pkt.getChannelId())) throw new IOException("mixed channels");
        if(pkt.getData().length==0) {complete=frames>0;return;}
        if(frames>0 && pkt.getSequenceNumber()!=lastSeq+1) throw new IOException("non-contiguous response");
        lastSeq=pkt.getSequenceNumber();
        var pcm=decoder.decode(pkt.getData());
        if(pcm.length!=960 || ++frames>1600) throw new IOException("bad frame count");
        for(short sample:pcm){
            peak=Math.max(peak,Math.abs((int)sample));
            feedback.write(sample&255);
            feedback.write((sample>>>8)&255);
        }
        lastTime=System.nanoTime();
    }
    private int micSequence;
    private void speak(String fixture) throws Exception {
        if (!"listen".equals(fixture)) {
            byte[] audio=Base64.getDecoder().decode(fixture);
            if(audio.length<19200||audio.length>576000||audio.length%2!=0)throw new IOException("bad fixture");
            var source=ByteBuffer.wrap(audio).order(ByteOrder.LITTLE_ENDIAN).asShortBuffer();
            int n=0;
            long start=System.nanoTime();
            while(source.hasRemaining()){
                short[] pcm=new short[960];
                source.get(pcm,0,Math.min(source.remaining(),960));
                send(new MicPacket(encoder.encode(pcm),false,micSequence++));
                ++n;
                LockSupport.parkNanos(Math.max(0,start+n*20_000_000L-System.nanoTime()));
            }
            Arrays.fill(audio,(byte)0);
            send(new MicPacket(new byte[0],false,micSequence++));
            System.out.println("SENT frames="+n);
            System.out.flush();
        }
    }
    void play(BufferedReader input) throws Exception {
        send(new AuthenticatePacket(SELF,session));
        long timeout=System.nanoTime()+10_000_000_000L;
        boolean ack=false;
        while(System.nanoTime()<timeout && !ack) ack=poll()==10;
        if(!ack)throw new IOException("missing connection ack");
        System.out.println("CONNECTED");
        System.out.flush();
        timeout=System.nanoTime()+25_000_000_000L;
        while(System.nanoTime()<timeout && !input.ready())poll();
        if(!input.ready())throw new IOException("no microphone input");
        String fixture=input.readLine();
        if("interrupt".equals(fixture)) {
            timeout=System.nanoTime()+28_000_000_000L;
            while(frames<10 && System.nanoTime()<timeout) poll();
            if(frames<10 || complete) throw new IOException("no long utterance to interrupt");
            System.out.println("PLAYING");
            System.out.flush();
            timeout=System.nanoTime()+5_000_000_000L;
            while(!input.ready() && System.nanoTime()<timeout) poll();
            if(!input.ready() || !"revoked".equals(input.readLine())) throw new IOException("no revocation");
            // Allow delivery of already queued packets, then observe for a whole second phrase.
            timeout=System.nanoTime()+250_000_000L;
            while(System.nanoTime()<timeout) poll();
            int before=frames;
            timeout=System.nanoTime()+5_000_000_000L;
            while(System.nanoTime()<timeout) poll();
            if(before!=frames || frames>=100) throw new IOException("audio after revocation");
            System.out.println("QUIET frames="+frames);
            System.out.flush();
            return;
        }
        if(fixture.startsWith("guide ")) {
            speak(fixture.substring(6));
            timeout=System.nanoTime()+35_000_000_000L;
            while(!input.ready() && System.nanoTime()<timeout)poll();
            if(!input.ready() || !"stop".equals(input.readLine()) || frames!=0)
                throw new IOException("guide did not stay visual");
            return;
        }
        speak(fixture);
        for (int part=0;part<2;part++) {
            timeout=System.nanoTime()+35_000_000_000L;
            while(!complete && System.nanoTime()<timeout){
                poll();
                if(frames>0 && System.nanoTime()-lastTime>5_000_000_000L)break;
            }
            if(!complete || frames<10 || peak<64) throw new IOException("missing or incomplete audible feedback");
            System.out.println("RECEIVED entity=true frames="+frames+" peak="+peak+" flushed="+complete);
            System.out.println(Base64.getEncoder().encodeToString(feedback.toByteArray()));
            System.out.flush();
            timeout=System.nanoTime()+35_000_000_000L;
            while(!input.ready() && System.nanoTime()<timeout) poll();
            if(!input.ready()) throw new IOException("missing client control");
            String next=input.readLine();
            if("stop".equals(next)) return;
            if(part!=0 || next==null || !(next.startsWith("second ") || ("listen".equals(fixture) && "again".equals(next))))
                throw new IOException("unexpected client control");
            frames=peak=0;
            lastTime=lastSeq=0;
            channel=null;
            complete=false;
            feedback.reset();
            if(next.startsWith("second ")) speak(next.substring(7));
        }
        throw new IOException("no test completion signal");
    }
    public static void main(String[] args) throws Exception {
        // In the separate client JVM there is no Bukkit plugin to initialize codec logging.
        Voicechat.LOGGER=new VoicechatLogger() {
            public void log(LogLevel level,String template,Object... fields) {}
            public boolean isEnabled(LogLevel level){return false;}
        };
        if(args.length==0) {
            var op=new JavaOpusEncoderImpl(48000,960,1275,OpusApplication.OPUS_APPLICATION_VOIP);
            var dec=new JavaOpusDecoderImpl(48000,960);
            byte[] compressed=op.encode(new short[960]);
            if(dec.decode(compressed).length!=960) throw new IOException("codec test");
            var key=Secret.generateNewRandomSecret();
            for(Packet<?> pkt:List.of(new AuthenticatePacket(SELF,key),new ConnectionCheckPacket(),
                    new MicPacket(compressed,false,0),new PlayerSoundPacket(SELF,SELF,compressed,1,false,12,null))){
                byte[] raw=key.decrypt(new NetworkMessage(pkt).write(key));
                if(raw[0]==2) {
                    var data=new FriendlyByteBuf(Unpooled.wrappedBuffer(raw,1,raw.length-1));
                    if(!Arrays.equals(compressed,new PlayerSoundPacket().fromBytes(data).getData()))throw new IOException();
                    data.release();
                }
            }
            op.close();dec.close();
            System.out.println("PASS standalone codec and SVC packets");
            return;
        }
        try(var in=new BufferedReader(new InputStreamReader(System.in,StandardCharsets.US_ASCII));
            var socket=new DatagramSocket(new InetSocketAddress(LOCAL,0))) {
            TeaPeer peer=new TeaPeer(socket,Integer.parseInt(args[0]),UUID.fromString(args[1]),Base64.getDecoder().decode(in.readLine()));
            try {peer.play(in);}finally{peer.encoder.close();peer.decoder.close();}
        }
    }
}
