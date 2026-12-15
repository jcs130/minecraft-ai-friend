package city.qideng.skyvoice;

import java.io.*;
import java.nio.file.*;
import java.util.*;
import java.util.concurrent.*;
import static java.nio.charset.StandardCharsets.US_ASCII;

/** One isolated local CPU worker. Serial I/O off the tick thread, no network socket. */
final class LocalPipe implements AutoCloseable {
    private final ProcessBuilder builder;
    private final ScheduledExecutorService timer;
    private volatile Process process;
    private volatile boolean closed;
    private BufferedInputStream reader;
    private final int limit;

    LocalPipe(Path dir, Properties paths, String mode, ScheduledExecutorService timer) throws IOException {
        Path python=Path.of(paths.getProperty(mode+".python",""));
        Path model=Path.of(paths.getProperty(mode+".home",""));
        if (!python.isAbsolute() || !model.isAbsolute() || !Files.isRegularFile(python) || !Files.isDirectory(model))
            throw new IOException("missing runtime");
        this.timer=timer;
        limit=mode.equals("asr") ? 4096 : 768000;
        String worker=mode;
        if (mode.equals("tts")) {
            String cast=paths.getProperty("tts.cast","builtin").trim();
            if (cast.equals("qiandeng")) {
                if (!Files.isRegularFile(model.resolve("qiandeng.local.json"), LinkOption.NOFOLLOW_LINKS))
                    throw new IOException("missing local cast");
                worker="tts-qiandeng";
            } else if (!cast.equals("builtin")) throw new IOException("unknown cast");
        }
        builder=new ProcessBuilder(python.toString(),"-I","-B","server.py",worker,model.toString())
                .directory(dir.toFile()).redirectError(ProcessBuilder.Redirect.DISCARD);
        var allowed=Set.of("SYSTEMROOT","WINDIR","PATH","TEMP","TMP","LANG","LC_ALL");
        builder.environment().keySet().removeIf(k->!allowed.contains(k.toUpperCase(Locale.ROOT)));
    }

    private static void kill(Process child) {
        if (child==null || !child.isAlive()) return;
        // On Windows python.exe can be a venv launcher with a separate interpreter.
        try (var children=child.descendants()) {
            children.forEach(ProcessHandle::destroyForcibly);
        } finally { child.destroyForcibly(); }
    }

    synchronized void startWorker() throws IOException {
        if (closed || Thread.currentThread().isInterrupted()) throw new InterruptedIOException();
        if (!running()) {
            process=builder.start();
            if (closed) { kill(process); throw new InterruptedIOException(); }
            reader=new BufferedInputStream(process.getInputStream());
        }
    }
    synchronized byte[] exchange(String prefix, byte[] payload) throws IOException {
        startWorker();
        Process child=process;
        var timeout=timer.schedule(()->kill(child),12,TimeUnit.SECONDS);
        byte[] request=Base64.getEncoder().encode(payload);
        byte[] line=new byte[limit];
        try {
            var stream=child.getOutputStream();
            stream.write(prefix.getBytes(US_ASCII));
            stream.write(request);
            stream.write('\n');
            stream.flush();
            int n=0;
            while (true) {
                int b=reader.read();
                if (b=='\n') break;
                if (b<0 || n==limit) throw new IOException("worker framing");
                line[n++]=(byte)b;
            }
            if (n==1 && line[0]=='-') return new byte[0];
            var decoded=Base64.getDecoder().decode(java.nio.ByteBuffer.wrap(line,0,n));
            return Arrays.copyOf(decoded.array(),decoded.remaining());
        } catch (IOException | RuntimeException ex) {
            kill(child);
            throw ex;
        } finally {
            timeout.cancel(false);
            Arrays.fill(request,(byte)0);
            Arrays.fill(line,(byte)0);
        }
    }
    boolean running() { return process!=null && process.isAlive(); }
    String cast() { return builder.command().contains("tts-qiandeng") ? "qiandeng" : "builtin"; }
    public void close() { closed=true; kill(process); }
}
