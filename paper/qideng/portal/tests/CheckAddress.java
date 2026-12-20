import java.nio.file.Path;
import net.minecraft.client.multiplayer.ServerData;
import net.minecraft.nbt.NbtIo;
public class CheckAddress {
 public static void main(String[] args) throws Exception {
   net.minecraft.SharedConstants.tryDetectVersion();
   var root=NbtIo.read(Path.of(args[0]));
   var servers=root.getListOrEmpty("servers");
   if(servers.size()!=1) throw new AssertionError(servers.size());
   var entry=servers.getCompoundOrEmpty(0);
   ServerData data=ServerData.read(entry);
   if (!data.name.equals("千灯纪 · 栖灯云城") || !data.ip.equals("micro.kangqiang.site:25633")
       || entry.getBooleanOr("hidden",false) || data.getResourcePackStatus()!=ServerData.ServerPackStatus.PROMPT)
       throw new AssertionError(data.name);
   System.out.println("PASS "+data.name+" "+data.ip+" "+data.getResourcePackStatus());
 }
}