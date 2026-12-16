package city.qideng.guild;

import java.io.*;
import java.net.URI;
import java.net.http.*;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.security.*;
import java.security.spec.PKCS8EncodedKeySpec;
import java.time.Duration;
import java.util.Arrays;
import java.util.Base64;
import java.util.concurrent.*;
import java.util.logging.Logger;
import java.util.regex.Pattern;
import org.bukkit.Bukkit;

/** Outbound only. The website can ask for five types of already-public reading-room resources.
 * It cannot send actions, change settings, name a player or supply a destination. */
final class CityLink implements AutoCloseable {
    private static final String HOST="wss://mc.kangqiang.site";
    private static final String ENDPOINT="/api/v1/internal/qideng/live";
    private static final String CONTEXT="qiandengji/qideng-portal/v1/";
    private static final Pattern LOOKUP=Pattern.compile("get ([a-f0-9]{24}) ((?:gallery|library)/[1-9][0-9]{0,3}|(?:work|image|thumb)/[0-9a-f-]{36})");
    private final URI target;
    private final PrivateKey key;
    private final Catalogue books;
    private final Logger log;
    private final Thread worker;
    private volatile boolean closed;
    private volatile PublicSquare snapshot;
    private volatile WebSocket socket;
    private volatile HttpClient transport;
    private long nextWarning;

    static CityLink start(Guild g) {
        Path home=g.getDataFolder().toPath(),file=home.resolve("portal.pk8");
        if(!Files.exists(file,LinkOption.NOFOLLOW_LINKS)) return null;
        try {
            if(g.studio==null || !Files.isRegularFile(file,LinkOption.NOFOLLOW_LINKS) || Files.size(file)!=48)
                throw new IOException("missing handbooks or dedicated key");
            String server=HOST;
            if(g.lab) {
                String port=Files.readString(home.resolve("lab-portal.port")).trim();
                if(!port.matches("[1-9][0-9]{3,4}") || Integer.parseInt(port)>65535) throw new IOException();
                server="ws://127.0.0.1:"+port;
            } else if(Boolean.getBoolean("qideng.lab") || Files.exists(home.resolve("lab-portal.port"))) {
                throw new IOException("wrong environment");
            }
            byte[] seed=Files.readAllBytes(file);
            PrivateKey pk;
            try {
                pk=KeyFactory.getInstance("Ed25519").generatePrivate(new PKCS8EncodedKeySpec(seed));
            } finally { Arrays.fill(seed,(byte)0); }
            var link=new CityLink(URI.create(server+ENDPOINT),pk,new Catalogue(home.resolve("albums.sqlite")),g.getLogger());
            Runnable sample=()->{
                if(!g.active || g.db.failed()) { link.snapshot=null;return; }
                try { link.snapshot=PublicSquare.sample(g); }
                catch(RuntimeException e) {
                    if(link.snapshot!=null) link.log.warning("PORTAL public board unavailable");
                    link.snapshot=null;
                }
            };
            sample.run();
            Bukkit.getScheduler().runTaskTimer(g,sample,80,80);
            link.worker.start();
            return link;
        } catch(Exception | LinkageError e) {
            g.getLogger().warning("PORTAL disabled, check dedicated key and environment ("+e.getClass().getSimpleName()+")");
            return null;
        }
    }

    private CityLink(URI uri,PrivateKey pk,Catalogue db,Logger logger) {
        target=uri;key=pk;books=db;log=logger;
        worker=Thread.ofPlatform().name("Qideng-public-reading-room").daemon().unstarted(this::run);
    }

    private void run() {
        try(var client=HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(9))
                .followRedirects(HttpClient.Redirect.NEVER).proxy(HttpClient.Builder.NO_PROXY).build()) {
            transport=client;
            int pause=1;
            while(!closed && !Thread.currentThread().isInterrupted()) {
                try {
                    var receiver=new Mail();
                    socket=client.newWebSocketBuilder().connectTimeout(Duration.ofSeconds(10))
                            .buildAsync(target,receiver).get(14,TimeUnit.SECONDS);
                    if(closed) break;
                    String challenge=receiver.take(8);
                    if(challenge==null || !challenge.matches("nonce [a-f0-9]{64}")) throw new IOException();
                    Signature signer=Signature.getInstance("Ed25519");
                    signer.initSign(key);
                    signer.update((CONTEXT+challenge.substring(6)).getBytes(StandardCharsets.US_ASCII));
                    socket.sendText("proof "+Base64.getEncoder().encodeToString(signer.sign()),true).get(5,TimeUnit.SECONDS);
                    socket.request(1);
                    if(!"ready".equals(receiver.take(8))) throw new IOException();
                    log.info("PORTAL linked outbound=true scope=public");
                    pause=1;
                    stream(receiver);
                } catch(InterruptedException e) { Thread.currentThread().interrupt();break; }
                catch(Exception e) {
                    if(!closed && System.currentTimeMillis()>nextWarning) {
                        nextWarning=System.currentTimeMillis()+120_000;
                        log.warning("PORTAL reconnecting ("+e.getClass().getSimpleName()+")");
                    }
                } finally { if(socket!=null) socket.abort();socket=null; }
                if(closed) break;
                try { Thread.sleep(1000L*pause); } catch(InterruptedException e) { Thread.currentThread().interrupt();break; }
                pause=Math.min(40,pause*2);
            }
        } finally { transport=null; }
    }

    private void stream(Mail receiver) throws Exception {
        socket.request(1);
        long next=0;
        while(!closed && !Thread.currentThread().isInterrupted()) {
            long now=System.currentTimeMillis();
            var current=snapshot;
            if(current==null || Math.abs(now-current.sampledAt())>25_000) throw new IOException("board paused");
            if(now>=next) {
                byte[] bytes=Ledger.JSON.toJson(current).getBytes(StandardCharsets.UTF_8);
                if(bytes.length>180_000) throw new IOException();
                send("world",bytes);
                next=now+9000;
            }
            String line=receiver.take(1);
            if(line==null) continue;
            var m=LOOKUP.matcher(line);
            if(!m.matches()) throw new IOException("unsupported message");
            byte[] body=null;
            int code;
            try {
                body=books.read(m.group(2));
                code=body==null?404:200;
            } catch(java.sql.SQLException | RuntimeException e) { code=503; }
            send("reply "+m.group(1)+" "+code,code==200?body:new byte[0]);
            socket.request(1);
        }
    }

    private void send(String heading,byte[] data) throws Exception {
        byte[] key=(heading+"\n").getBytes(StandardCharsets.US_ASCII);
        var payload=ByteBuffer.allocate(key.length+data.length);
        payload.put(key).put(data).flip();
        socket.sendBinary(payload,true).get(10,TimeUnit.SECONDS);
    }

    private static final class Mail implements WebSocket.Listener {
        private final ArrayBlockingQueue<String> queue=new ArrayBlockingQueue<>(2);
        private final StringBuilder pending=new StringBuilder();
        private volatile boolean gone;
        public void onOpen(WebSocket s) { s.request(1); }
        public CompletionStage<?> onText(WebSocket s,CharSequence part,boolean last) {
            if(pending.length()+part.length()>112) { disconnect(s);return null; }
            pending.append(part);
            if(last) {
                if(!queue.offer(pending.toString())) disconnect(s);
                pending.setLength(0);
            } else s.request(1);
            return null;
        }
        public CompletionStage<?> onBinary(WebSocket s,ByteBuffer b,boolean last) { disconnect(s);return null; }
        public CompletionStage<?> onClose(WebSocket s,int code,String why) { gone=true;return null; }
        public void onError(WebSocket s,Throwable e) { gone=true; }
        private void disconnect(WebSocket s) { gone=true;s.abort(); }
        String take(int seconds) throws Exception {
            var result=queue.poll(seconds,TimeUnit.SECONDS);
            if(gone) throw new EOFException();
            return result;
        }
    }
    @Override public void close() {
        closed=true;worker.interrupt();
        var ws=socket;
        if(ws!=null) ws.abort();
        var client=transport;
        if(client!=null) client.shutdownNow();
    }
}
