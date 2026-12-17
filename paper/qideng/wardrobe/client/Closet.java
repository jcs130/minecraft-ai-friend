package city.qideng.client;

import com.elfmcys.yesstevemodel.client.ClientModelInfo;
import com.elfmcys.yesstevemodel.client.gui.button.ModelButton;
import com.elfmcys.yesstevemodel.client.ClientModelManager;
import com.elfmcys.yesstevemodel.client.ClientOnlyMode;
import com.elfmcys.yesstevemodel.resource.YSMBinaryDeserializer;
import com.elfmcys.yesstevemodel.resource.YSMClientMapper;
import com.elfmcys.yesstevemodel.resource.YSMFolderDeserializer;
import com.elfmcys.yesstevemodel.resource.pojo.RawYsmModel;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.security.MessageDigest;
import java.util.*;
import java.util.concurrent.*;
import net.fabricmc.api.ClientModInitializer;
import net.fabricmc.fabric.api.client.event.lifecycle.v1.ClientTickEvents;
import net.fabricmc.fabric.api.client.networking.v1.ClientPlayConnectionEvents;
import net.fabricmc.fabric.api.client.networking.v1.ClientPlayNetworking;
import net.fabricmc.fabric.api.networking.v1.PayloadTypeRegistry;
import net.fabricmc.loader.api.FabricLoader;
import net.minecraft.client.Minecraft;
import net.minecraft.client.multiplayer.ClientPacketListener;
import net.minecraft.network.FriendlyByteBuf;
import net.minecraft.network.protocol.common.custom.CustomPacketPayload;
import net.minecraft.resources.Identifier;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import rip.ysm.security.YsmCrypt;

/**
 * Local additions to a synchronized ModernYSM catalog. Never switches the player's model,
 * scans user folders, changes player options, accepts file names or transfers model data.
 * One load at a time. A reconnect drops queued work from the old connection.
 */
public final class Closet implements ClientModInitializer {
    private static final Logger LOG=LoggerFactory.getLogger("QidengCloset");
    private static final Identifier CHANNEL=Identifier.fromNamespaceAndPath("qideng","closet");
    private static final ExecutorService READ=Executors.newSingleThreadExecutor(
        Thread.ofPlatform().daemon().name("Qideng clothing").factory());
    private static ClientPacketListener bound;
    /** Align the preview entity with this button. Authorization and switching stay with the mod.
     * This is active only in a recognized Qideng session on this exact client connection. */
    public static boolean checkPreview(ModelButton button,String key,boolean click){
        if(bound==null || bound!=Minecraft.getInstance().getConnection() || !button.active
            || button.isStarred || key==null || ClientOnlyMode.isForced())return true;
        if(!("default".equals(key) || key.startsWith("qideng_") || key.startsWith("closet/x")))return true;
        var holder=button.modelIdHolder;
        if(key.equals(holder.getModelId()))return true;
        try{
            var loaded=ClientModelManager.getModelAssemblyMap().get(key);
            if(loaded!=null && loaded==button.renderContext && !ClientModelManager.isModelPending(key)){
                var palette=loaded.getAnimationBundle().getDefaultTextureName();
                if(palette!=null && !palette.isBlank()) {
                    holder.initModelWithTexture(key,palette);
                    if(key.equals(holder.getModelId()) && palette.equals(holder.getCurrentTextureName()))return true;
                }
            }
        }catch(RuntimeException ex){
            if(click)LOG.warn("Could not refresh a pending model preview",ex);
        }
        if(click && Minecraft.getInstance().player!=null)Minecraft.getInstance().player.sendOverlayMessage(
            net.minecraft.network.chat.Component.literal("这套衣装还在加载，稍后再试或从 F 菜单选装。"));
        return false;
    }
    private record Request(byte version,long nonce) implements CustomPacketPayload {
        static final Type<Request> TYPE=new Type<>(CHANNEL);
        Request(FriendlyByteBuf b){this(b.readByte(),b.readLong());}
        void write(FriendlyByteBuf b){b.writeByte(version);b.writeLong(nonce);}
        public Type<Request> type(){return TYPE;}
    }
    private record Reply(byte version,long nonce,int bits) implements CustomPacketPayload {
        static final Type<Reply> TYPE=new Type<>(CHANNEL);
        Reply(FriendlyByteBuf b){this(b.readByte(),b.readLong(),b.readInt());}
        void write(FriendlyByteBuf b){b.writeByte(version);b.writeLong(nonce);b.writeInt(bits);}
        public Type<Reply> type(){return TYPE;}
    }
    private record Entry(String digest,String source) {
        String id(){return "closet/x"+digest.substring(0,15);}
        ClientModelInfo read(){
            try{
                RawYsmModel raw;
                if(source.equals("pack")){
                    Path file=FabricLoader.getInstance().getConfigDir().resolve("qideng-closet").resolve(digest+".ysm");
                    if(!Files.isRegularFile(file,LinkOption.NOFOLLOW_LINKS)||Files.size(file)>9*1024*1024)return null;
                    byte[] pack;
                    try(var input=Files.newInputStream(file,LinkOption.NOFOLLOW_LINKS)){pack=input.readNBytes(9*1024*1024+1);}
                    if(!HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(pack)).equals(digest))
                        throw new IllegalArgumentException("custom model digest");
                    byte[] content=YsmCrypt.decryptYsmFile(pack);
                    try(var reader=new YSMBinaryDeserializer(content)){
                        raw=reader.deserializeKeepOpen();
                        reader.parseYSMFooter(raw);
                        if(!raw.functionFiles.isEmpty()||!"CC 0".equals(raw.metadata.licenseType))
                            throw new IllegalArgumentException("unexpected pack");
                    }finally{Arrays.fill(content,(byte)0);}
                }else{
                    if(!source.matches("[a-z0-9_]+/[a-z0-9_]+"))throw new IllegalArgumentException("invalid entry");
                    var mod=FabricLoader.getInstance().getModContainer("yes_steve_model").orElseThrow();
                    var folder=mod.findPath("assets/yes_steve_model/builtin/"+source).orElseThrow();
                    try(var reader=new YSMFolderDeserializer(folder)){raw=reader.deserialize();}
                }
                if(!raw.properties.isFree)return null;
                return YSMClientMapper.buildParsedBundle(raw,id());
            }catch(Exception|LinkageError ex){
                LOG.warn("Unavailable local outfit {} ({})",id(),ex.getClass().getSimpleName());
                return null;
            }
        }
    }
    private List<Entry> index=List.of();
    private ClientPacketListener session;
    private long nonce;
    private int cursor,ticks;
    private CompletableFuture<ClientModelInfo> loading;
    @Override public void onInitializeClient(){
        try(var in=Closet.class.getResourceAsStream("/qideng-client.tsv")){
            index=new String(Objects.requireNonNull(in).readNBytes(8192),StandardCharsets.UTF_8).lines().map(line->{
                String[] row=line.split("\t",-1);
                if(row.length!=2||!row[0].matches("[0-9a-f]{64}"))throw new IllegalArgumentException();
                return new Entry(row[0],row[1]);
            }).toList();
            if(index.size()!=22)throw new IllegalArgumentException();
        }catch(Exception ex){LOG.warn("No matching client index");return;}
        PayloadTypeRegistry.clientboundPlay().register(Request.TYPE,CustomPacketPayload.codec(Request::write,Request::new));
        PayloadTypeRegistry.serverboundPlay().register(Reply.TYPE,CustomPacketPayload.codec(Reply::write,Reply::new));
        ClientPlayNetworking.registerGlobalReceiver(Request.TYPE,(r,ctx)->{
            if(r.version()!=1||r.nonce()==0||ctx.client().getConnection()==null)return;
            reset();
            session=ctx.client().getConnection();
            nonce=r.nonce();
        });
        ClientPlayConnectionEvents.DISCONNECT.register((handler,mc)->{bound=null;reset();});
        ClientTickEvents.END_CLIENT_TICK.register(this::tick);
    }
    private void reset(){
        if(loading!=null)loading.cancel(false);
        loading=null;session=null;nonce=0;cursor=0;ticks=0;
    }
    private void tick(Minecraft mc){
        if(session==null)return;
        if(mc.getConnection()!=session||++ticks>1800){reset();return;}
        if(mc.level==null||mc.player==null||!ClientPlayNetworking.canSend(Reply.TYPE))return;
        try{
            if(ClientOnlyMode.isForced()){reset();return;}
            if(ClientModelManager.getSyncStatus().getCurrentState()!=ClientModelManager.SyncState.IDLE)return;
            var models=ClientModelManager.getModelAssemblyMap();
            if(!models.containsKey("qideng_jade")||!models.containsKey("actors/qideng_r01"))return;
            bound=session;
            if(cursor==index.size()){
                int bits=0;
                for(int i=0;i<index.size();i++)if(models.containsKey(index.get(i).id()))bits|=1<<i;
                ClientPlayNetworking.send(new Reply((byte)1,nonce,bits));
                LOG.info("Local clothing ready {}/{}",Integer.bitCount(bits),index.size());
                reset();return;
            }
            var entry=index.get(cursor);
            if(loading==null){
                if(models.containsKey(entry.id())){cursor++;return;}
                loading=CompletableFuture.supplyAsync(entry::read,READ);
                return;
            }
            if(!loading.isDone())return;
            var result=loading.join();
            loading=null;cursor++;
            if(result!=null){
                ClientModelManager.processModelData(result,entry.id(),false,false);
                ClientModelManager.flushPendingModels();
            }
        }catch(Exception|LinkageError ex){
            LOG.warn("Keeping server clothing only ({})",ex.getClass().getSimpleName());
            reset();
        }
    }
}
