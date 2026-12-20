package org.afuhome.agentfriend;

import com.google.gson.Gson;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.sk89q.worldedit.bukkit.BukkitAdapter;
import com.sk89q.worldguard.WorldGuard;
import com.sk89q.worldguard.bukkit.WorldGuardPlugin;
import com.sk89q.worldguard.protection.flags.Flags;
import com.sk89q.worldguard.protection.flags.StateFlag;
import java.io.File;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.time.*;
import java.util.*;
import org.bukkit.*;
import org.bukkit.boss.BarColor;
import org.bukkit.boss.BarStyle;
import org.bukkit.boss.BossBar;
import org.bukkit.block.Block;
import org.bukkit.block.data.type.Slab;
import org.bukkit.command.CommandSender;
import org.bukkit.configuration.ConfigurationSection;
import org.bukkit.configuration.file.YamlConfiguration;
import org.bukkit.entity.*;
import org.bukkit.event.*;
import org.bukkit.event.block.*;
import org.bukkit.event.entity.*;
import org.bukkit.event.inventory.*;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.event.player.PlayerInteractEvent;
import org.bukkit.event.player.PlayerInteractEntityEvent;
import org.bukkit.event.player.PlayerMoveEvent;
import org.bukkit.event.player.PlayerTeleportEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.event.player.PlayerRespawnEvent;
import org.bukkit.event.world.EntitiesLoadEvent;
import org.bukkit.inventory.*;
import org.bukkit.projectiles.ProjectileSource;

/** Encounters inside existing buildings. Entering an active site enrolls an
 * eligible visitor in that encounter, independently of their persistent RPG party. */
final class SiteDungeonManager implements Listener {
    private static final String ROOT="site-dungeons",TAG="afu_site_dungeon",SHOT_TAG="afu_site_projectile";
    private static final String ESCORT_TAG = "qd_lost_beacon_escort";
    private static final double SHOCK_RADIUS = 4.0, SHOCK_DAMAGE = 7.0;
    private static final int GLOBAL_MOBS=48,PARTY_LIMIT=40,HISTORY_LIMIT=256,MAX_FAILURES=3;
    private static final long REJOIN_MS=300_000,TIMEOUT_MS=1_800_000;
    private static final long RETURN_DELAY_MS=SharedEncounter.RETURN_MS;
    private static final Gson JSON=new Gson();
    private record BossSkill(EntityType type,String name,DungeonEnemyMoves.Move move) { }
    private static final Map<String,BossSkill> BOSS_SKILLS=Map.ofEntries(
        Map.entry("undead_crypt",new BossSkill(EntityType.WITHER_SKELETON,"亡骸守墓者",DungeonEnemyMoves.Move.BELL)),
        Map.entry("creeping_crypt",new BossSkill(EntityType.WITCH,"蔓生大巫师",DungeonEnemyMoves.Move.CRYPT_MIASMA)),
        Map.entry("bunker",new BossSkill(EntityType.PILLAGER,"战团重弩长",DungeonEnemyMoves.Move.BREACH)),
        Map.entry("illager_camp",new BossSkill(EntityType.VINDICATOR,"黑旗执斧头目",DungeonEnemyMoves.Move.GRAVE_CLEAVE)),
        Map.entry("aincrad_01",new BossSkill(EntityType.VINDICATOR,"狗头人领主·伊尔芬格",DungeonEnemyMoves.Move.DUEL)),
        Map.entry("corsair_cove",new BossSkill(EntityType.VINDICATOR,"黑帆船长",DungeonEnemyMoves.Move.BROADSIDE)),
        Map.entry("deep_mineworks",new BossSkill(EntityType.VINDICATOR,"矿脉暴君",DungeonEnemyMoves.Move.QUAKE)),
        Map.entry("ember_foundry",new BossSkill(EntityType.WITHER_SKELETON,"熔火监工",DungeonEnemyMoves.Move.FORGE_SWEEP)),
        Map.entry("frost_keep",new BossSkill(EntityType.STRAY,"寒霜守望者",DungeonEnemyMoves.Move.FROST_LINE)),
        Map.entry("jungle_covenant",new BossSkill(EntityType.WITCH,"毒藤祭仪师",DungeonEnemyMoves.Move.ROOTS)),
        Map.entry("sky_watch",new BossSkill(EntityType.PILLAGER,"逐风守卫",DungeonEnemyMoves.Move.GALE)),
        Map.entry("sunken_dynasty",new BossSkill(EntityType.HUSK,"沙冕守陵人",DungeonEnemyMoves.Move.SUNDIAL)),
        Map.entry("tide_sanctum",new BossSkill(EntityType.DROWNED,"深海祭司",DungeonEnemyMoves.Move.SURGE)),
        Map.entry("winter_manor",new BossSkill(EntityType.WITCH,"诅咒庄园主",DungeonEnemyMoves.Move.WALTZ)));
    private static final Set<Material> HAZARDS=Set.of(Material.LAVA,Material.WATER,Material.FIRE,Material.SOUL_FIRE,
            Material.MAGMA_BLOCK,Material.CACTUS,Material.SWEET_BERRY_BUSH,Material.CAMPFIRE,Material.SOUL_CAMPFIRE,Material.POWDER_SNOW);
    private record Room(String name,int x,int y,int z,int radius,List<DungeonWaveCatalog.Enemy> enemies,List<List<Integer>> spawnPoints,String hint,String formation) {
        Room(String name,int x,int y,int z,int radius,List<DungeonWaveCatalog.Enemy> enemies,List<List<Integer>> spawnPoints,String hint){
            this(name,x,y,z,radius,enemies,spawnPoints,hint,"");
        }
        Location center(World w){return new Location(w,x+.5,y,z+.5);}
        boolean contains(Location l){return Math.abs(l.getX()-(x+.5))<=radius+2&&Math.abs(l.getZ()-(z+.5))<=radius+2&&Math.abs(l.getY()-y)<=3;}
    }
    private record Installation(int revision,Room sealRoom,RuinExitPath exitPath) { }
    private record Site(String id,String name,String expedition,String hint,Material icon,String world,
                        List<Room> rooms,int emeralds,Material bonus,int bonusCount,List<Integer> entry,boolean outdoor,int conquestFloor,int minimumLevel,Installation installation) {
        Site(String id,String name,String expedition,String hint,Material icon,String world,List<Room> rooms,
             int emeralds,Material bonus,int bonusCount,List<Integer> entry,boolean outdoor,int conquestFloor,int minimumLevel){
            this(id,name,expedition,hint,icon,world,rooms,emeralds,bonus,bonusCount,entry,outdoor,conquestFloor,minimumLevel,null);
        }
        RuinAdventure adventure(){
            var game=RuinAdventure.create(id);
            return game==null?null:game.installed(installation!=null);
        }
        boolean contains(Location l){
            if(l.getWorld()==null||!l.getWorld().getName().equals(world))return false;
            int minX=rooms.stream().mapToInt(Room::x).min().orElseThrow()-24,maxX=rooms.stream().mapToInt(Room::x).max().orElseThrow()+24;
            int minZ=rooms.stream().mapToInt(Room::z).min().orElseThrow()-24,maxZ=rooms.stream().mapToInt(Room::z).max().orElseThrow()+24;
            int minY=rooms.stream().mapToInt(Room::y).min().orElseThrow()-8,maxY=rooms.stream().mapToInt(Room::y).max().orElseThrow()+12;
            return l.getX()>=minX&&l.getX()<=maxX&&l.getZ()>=minZ&&l.getZ()<=maxZ&&l.getY()>=minY&&l.getY()<=maxY;
        }
    }
    private enum Mode {
        NORMAL("normal","普通",1,1,1),ADVENTURE("adventure","冒险",1.5,1.25,2),APOCALYPSE("apocalypse","末日",2.1,1.6,3);
        final String id,label;final double health,damage;final int reward;
        Mode(String id,String label,double health,double damage,int reward){this.id=id;this.label=label;this.health=health;this.damage=damage;this.reward=reward;}
        static Mode parse(String id){for(var m:values())if(m.id.equals(id))return m;throw new IllegalArgumentException("unknown_difficulty");}
    }
    private static final class Run {
        RuinAdventure adventure;
        boolean sharedEncounter;
        long minePadReady;
        final Site site;String id=UUID.randomUUID().toString();final Mode mode;
        final BeaconLayout layout;
        BeaconExpedition.Progress beacon;
        UUID escort, boss;
        long escortDeadline, nextShock;
        int beaconPromptStage = -1, shockCount;
        Shock shock;
        final Set<UUID> party=new LinkedHashSet<>();final Map<UUID,Integer> attendance=new HashMap<>();
        final Set<UUID> declined=new LinkedHashSet<>();
        final Set<UUID> absent=new LinkedHashSet<>();
        RejoinWindow rejoin;
        final Set<UUID> roomParticipants=new LinkedHashSet<>();
        final Map<Integer,Set<UUID>> roomAttendance=new LinkedHashMap<>();
        int attempt,resets,failures;String pauseReason="",lastResetReason="";long lastResetAt,retryReadyAt;
        Location checkpoint;int checkpointRoom=1;boolean retryLoading,storageFault;
        boolean altarTactics, enemyMoves;
        EchoCitadel.Progress echo;
        AltarPoison poison;
        final Map<UUID,DungeonWaveCatalog.Enemy> mobs=new LinkedHashMap<>();final Set<Chunk> held=new HashSet<>();
        final Map<UUID,Long> hits=new HashMap<>();
        int stage;String phase="muster",fault="";long started=System.currentTimeMillis(),readyAt=started+10_000,pausedAt,faultPausedMillis,storageRetryAt;int storageRetryAttempts;boolean invalid;
        Run(Site site, Mode mode) { this(site, mode, null); }
        Run(Site site, Mode mode, BeaconLayout layout) {
            this.site = site;
            this.mode = mode;
            this.layout = layout;
            if (layout != null) beacon = BeaconExpedition.Progress.fresh();
        }
        int stages() { return beacon == null ? site.rooms.size() : BeaconExpedition.STAGES; }
        Room roomAt(int index) {
            if(beacon==null && index==1 && site.installation!=null && site.installation.sealRoom!=null
                    && adventure!=null && "seal".equals(adventure.route()))return site.installation.sealRoom;
            return site.rooms.get(beacon == null ? index : beacon.stop(index).ordinal());
        }
        Room room() { return roomAt(Math.min(stage, stages() - 1)); }
    }
    private record RejoinWindow(DungeonReturnWindow permits,Location checkpoint) { }
    private record PendingRejoin(Run run, RejoinWindow window) { }
    private final Map<UUID,PendingRejoin> pendingRejoins=new HashMap<>();
    private record EntryMember(UUID id,String name,String blocker,List<String> missing){}
    private record EntryOffer(UUID token,long expires,String site,String action,String difficulty,List<EntryMember> roster){}
    private record EntryPermit(String site,long expires){}
    private record Menu(String site,boolean pendingReward,EntryOffer offer,Map<Integer,String> choices){
        Menu(String site,boolean pendingReward){this(site,pendingReward,null,Map.of());}
        Menu(String site,boolean pendingReward,EntryOffer offer){this(site,pendingReward,offer,Map.of());}
    }
    private final Set<UUID> campVisits=new HashSet<>();
    private final Map<String,Set<UUID>> waveVisits=new HashMap<>();
    private final Map<String,BossBar> campBars=new HashMap<>();
    private final Map<UUID,Integer> designedPhases=new HashMap<>();
    private final Map<UUID,EntryOffer> entryOffers=new HashMap<>();
    private final Map<UUID,EntryPermit> entryPermits=new HashMap<>();
    private record BeaconLeg(BeaconExpedition.Stop from, BeaconExpedition.Stop to) {}
    private record BeaconLayout(Site site, Map<String, BeaconExpedition.Point> markers, BeaconExpedition.Point refuge,
                                Map<BeaconLeg, BeaconRoute> routes) {}
    private record Shock(Location center, long resolvesAt) {}
    private record Shot(Run run,long expires){}
    private static final class StorageUnavailable extends IllegalArgumentException {
        StorageUnavailable(Exception cause){super("data_unavailable",cause);}
    }
    private final AgentFriendPlugin plugin;
    private final RuinLiftCart liftCart;
    private final CampOutpost campOutpost;
    private Map<String,Site> sites=Map.of();
    private BeaconLayout beaconLayout;
    Set<String> configuredSiteIds(){return Set.copyOf(sites.keySet());}
    private record BuildingAreas(ProtectionArea envelope,List<ProtectionArea> pieces) {}
    private Map<String,BuildingAreas> protectionAreas=Map.of();
    private Map<String,DungeonEntrance> approaches=Map.of();
    private record GroundMuster(DungeonEntrance entrance, ProtectionArea platform) {}
    private Map<String,GroundMuster> groundMusters=Map.of();
    private boolean groupStation(Site site) {
        return site!=null && (groundMusters.containsKey(site.id) || (station(site)!=null && (authored(site)||mineLayout(site))));
    }

    // Authored routes declare every spawn pad. Legacy map-only crypts keep their checkpoint layout.
    private static String priority(Site site){
        if(!authored(site))return "";
        return switch(site.id){
            case "bunker" -> "重甲先锋";
            case "illager_camp" -> "黑旗近卫";
            case "aincrad_01" -> "领主卫兵";
            case "corsair_cove" -> "舵楼水鬼";
            case "ember_foundry" -> "铸模火灵";
            case "frost_keep" -> "寒霜弓手";
            case "sunken_dynasty" -> "掌灯弓手";
            case "winter_manor" -> "报丧弓手";
            default -> "";
        };
    }
    private static boolean guarded(Run r){
        if(r.stage!=r.stages()-1 || !r.phase.equals("fighting"))return false;
        String role=priority(r.site);
        return !role.isBlank() && r.mobs.values().stream().anyMatch(e->role.equals(e.name()));
    }
    private static boolean authored(Site site){
        return site != null && !site.rooms.isEmpty() && site.rooms.stream().allMatch(r -> !r.formation.isBlank());
    }
    private boolean mineLayout(Site site) {
        if(!site.id.equals("deep_mineworks") || !site.world.equals("aincrad")
                || site.rooms.size()!=3 || station(site)==null) return false;
        return combatEntry(site).equals(List.of(-148,-13,989))
                && station(site).button().equals(List.of(-148,68,974))
                && site.rooms.get(1).x==-120 && site.rooms.get(1).z==989 && site.rooms.get(1).y==-20 && site.rooms.get(2).x==-120 && site.rooms.get(2).z==959
                && site.rooms.get(2).y==-27;
    }

    // One team cooldown per active room. Only this run's mobs and present fighters can be affected.
    private void minePads(Run r, List<Player> present, long now) {
        if (r.stage<1 || r.minePadReady>now || !mineLayout(r.site) || r.mobs.isEmpty()) return;
        Room room=r.room();
        for(Player p:present){
            Location at=p.getLocation();
            if(plugin.isDowned(p)||!room.contains(at)||at.getBlockY()!=room.y
                    ||Math.abs(at.getBlockZ()-room.z-(r.stage==1?3:0))>1||Math.abs(Math.abs(at.getBlockX()-room.x)-6)>1)continue;
            World world=at.getWorld();
            Location pad=new Location(world,room.x+(at.getBlockX()<room.x?-6:6)+.5,room.y,room.z+(r.stage==1?3:0)+.5);
            if(!world.isChunkLoaded(pad.getBlockX()>>4,pad.getBlockZ()>>4)
                    ||pad.getBlock().getRelative(org.bukkit.block.BlockFace.DOWN).getType()!=Material.SEA_LANTERN)continue;
            boolean brake=r.stage==1;
            var effect=new org.bukkit.potion.PotionEffect(brake?org.bukkit.potion.PotionEffectType.SLOWNESS:
                    org.bukkit.potion.PotionEffectType.RESISTANCE,brake?60:80,brake?2:0,false,true);
            List<LivingEntity> targets=new ArrayList<>();
            if(brake){
                for(UUID id:r.mobs.keySet())if(Bukkit.getEntity(id) instanceof Mob mob)targets.add(mob);
            }else{
                for(Player ally:present)if(!plugin.isDowned(ally))targets.add(ResidentCli.living(ally));
            }
            int total=0;
            for(LivingEntity who:targets){
                if(who==null||!who.isValid()||who.isDead()||who.getWorld()!=world||!room.contains(who.getLocation())
                        ||who.getLocation().distanceSquared(pad)>(brake?81:25)||who.hasPotionEffect(effect.getType()))continue;
                if(who.addPotionEffect(effect))total++;
            }
            if(total==0)continue;
            r.minePadReady=now+12000;
            world.spawnParticle(Particle.END_ROD,pad,20,1,.4,1,.035);
            world.playSound(pad,Sound.BLOCK_AMETHYST_BLOCK_CHIME,.8f,brake?.75f:1.3f);
            notice(r,"§b【蓝灯】"+(brake?"制动生效，附近 "+total+" 名敌人减速 3 秒":"矿心共鸣，附近 "+total+" 名队员抗伤 4 秒")+"。12 秒后再用。");
            return;
        }
    }
    private DungeonEntrance approach(Site site){var ground=groundMusters.get(site.id);return ground==null?approaches.get(site.id):ground.entrance();}
    private List<Integer> entry(Site site){var approach=approach(site);return approach==null?site.entry:approach.entry();}
    private String routeHint(Site site){if(shared(site))return fieldHint(site);var approach=approach(site);return approach==null?site.hint:approach.hint();}
    private World entryWorld(Site site){var ground=groundMusters.get(site.id);return ground==null?Bukkit.getWorld(site.world):ground.platform().world();}
    private List<Integer> combatEntry(Site site){var first=site.rooms.getFirst();return site.entry.isEmpty()||!first.contains(point(Bukkit.getWorld(site.world),site.entry))
            ?List.of(first.x,first.y,first.z):site.entry;}
    private DungeonEntrance.Station station(Site site){
        var approach=approach(site);
        return approach==null?null:approach.station();
    }
    private boolean atStation(Site site,Location at){
        var station=station(site);
        return station!=null&&at.getWorld()==entryWorld(site)
                &&station.contains(at.getBlockX(),at.getBlockY(),at.getBlockZ());
    }
    private boolean atFirstRoom(Site site,Location at){
        Room first=site.rooms.getFirst();
        return site.contains(at)&&first.contains(at)&&(station(site)==null
                || !atStation(site,at)&&at.getY()>=first.y-.6);
    }
    private boolean atReturnPoint(Site site,Location at){
        if(shared(site))return inField(site,at);
        if(station(site)==null||!site.contains(at)||atStation(site,at)||belowEncounter(site,at))return false;
        if(groundMusters.containsKey(site.id)||site.rooms.stream().anyMatch(room->room.contains(at)&&at.getY()>=room.y-.6))return true;
        Installation layout=site.installation;
        if(layout==null)return false;
        if(layout.sealRoom!=null && layout.sealRoom.contains(at) && at.getY()>=layout.sealRoom.y-.6)return true;
        return layout.exitPath.contains(at.getBlockX(),at.getY(),at.getBlockZ());
    }
    private boolean canReturn(Site site,Player p){
        return playing(p)&&!plugin.isDowned(p)&&!p.isInsideVehicle()&&own(p)==null
                &&!plugin.dungeonParticipant(p)&&!plugin.pvpParticipant(p)&&atReturnPoint(site,p.getLocation());
    }
    private record ScheduledReturn(String site,String run,long dueAt) {}
    private final Map<UUID,ScheduledReturn> scheduledReturns=new HashMap<>();
    private record LandingWait(ScheduledReturn ticket,int attempts,long nextAt) {}
    private final Map<UUID,LandingWait> waitingLandings=new HashMap<>();
    private final Set<UUID> passages=new HashSet<>();
    private String returnPath(UUID id){return ROOT+".ground-returns."+id;}

    private void restoreReturn(Player p){
        var row=plugin.getConfig().getConfigurationSection(returnPath(p.getUniqueId()));
        if(row==null)return;
        String site=row.getString("site",""),run=row.getString("run","");long due=row.getLong("dueAt");
        if(autoExit(sites.get(site))&&!run.isEmpty()&&due>0)scheduledReturns.put(p.getUniqueId(),new ScheduledReturn(site,run,due));
    }
    private void clearReturn(UUID id,ScheduledReturn scheduled){
        String path=returnPath(id);
        if(scheduled.run().equals(plugin.getConfig().getString(path+".run")))atomic(()->plugin.getConfig().set(path,null));
        scheduledReturns.remove(id,scheduled);
        waitingLandings.remove(id);
    }
    private void updateReturns(long now){
        for(var entry:new ArrayList<>(scheduledReturns.entrySet())){
            UUID id=entry.getKey();var scheduled=entry.getValue();var site=sites.get(scheduled.site());var p=ResidentCli.find(id);
            if(p==null||!p.isOnline()){scheduledReturns.remove(id,scheduled);waitingLandings.remove(id);continue;}
            if(site==null||!autoExit(site)||!atReturnPoint(site,p.getLocation())||own(p)!=null
                    ||runs.containsKey(site.id)||!scheduled.run().equals(plugin.getConfig().getString(ROOT+".last-outcomes."+site.id+".run"))){
                clearReturn(id,scheduled);continue;
            }
            long left=scheduled.dueAt()-now;
            if(left>0){
                p.sendActionBar(net.kyori.adventure.text.Component.text("已通关 · "+((left+999)/1000)+" 秒后离场 · 奖励按实际参战结算"));
                continue;
            }
            if(!canReturn(site,p)||passages.contains(id))continue;
            var wait=waitingLandings.get(id);
            if(wait!=null&&wait.ticket().equals(scheduled)&&wait.nextAt()>now)continue;
            try{stationPassage(p,site,true,true);}
            catch(IllegalArgumentException failure){
                clearReturn(id,scheduled);result(p,"exit",site.id,failure.getMessage());offerReturn(site,p);
            }
        }
    }
    private void returnBlocked(Player p,Site site,ScheduledReturn ticket,String reason){
        UUID id=p.getUniqueId();
        if(ticket!=null){
            if(!ticket.equals(scheduledReturns.get(id)))return;
            var wait=waitingLandings.get(id);
            int attempts=wait!=null&&ticket.equals(wait.ticket())?wait.attempts()+1:1;
            if(attempts<=2){
                waitingLandings.put(id,new LandingWait(ticket,attempts,System.currentTimeMillis()+3000L*attempts));
                p.sendActionBar(net.kyori.adventure.text.Component.text("离场点暂不可用，正在寻找安全位置"));
                return;
            }
            clearReturn(id,ticket);
        }
        result(p,"exit",site.id,reason);
        p.sendMessage("§e【离场】出口暂不可用，你的奖励记录已保留。出口畅通后可免费离场。");
        offerReturn(site,p);
    }
    private void returnGuidance(Map<String,Object> fields,Site site,Player p){
        if(site==null||!canReturn(site,p))return;
        var scheduled=scheduledReturns.get(p.getUniqueId());
        var guide=new LinkedHashMap<String,Object>(Map.of("command","/mycli dungeon exit "+site.id,
                "destination",exitName(site),"position",exitPosition(site),"world",entryWorld(site).getName(),"manaCost",0));
        if(scheduled!=null&&scheduled.site().equals(site.id))guide.put("autoReturnAt",scheduled.dueAt());
        fields.put("returnToGround",guide);
    }
    private void offerReturn(Site site,Player p){
        if(!canReturn(site,p))return;
        p.sendMessage(net.kyori.adventure.text.Component.text("[免费离场] "+exitName(site),
                net.kyori.adventure.text.format.NamedTextColor.AQUA)
                .clickEvent(net.kyori.adventure.text.event.ClickEvent.runCommand("/mycli dungeon exit "+site.id)));
    }
    private boolean belowEncounter(Site site,Location at){
        return station(site)!=null&&at.getY()<site.rooms.stream().mapToInt(Room::y).min().orElseThrow()-.6;
    }
    private static Location point(World world,List<Integer> xyz){
        return new Location(world,xyz.get(0)+.5,xyz.get(1),xyz.get(2)+.5);
    }
    private Map<String,Object> stationGuide(Site site){
        var station=station(site);
        if(station==null)return Map.of();
        var first=site.rooms.getFirst();var relic=DungeonRelics.at(site.id);
        var guide=new LinkedHashMap<String,Object>(Map.of("world",entryWorld(site).getName(),"name",station.name(),"landing",entry(site),"board",station.board(),
                "button",station.button(),"upperLanding",combatEntry(site),"firstRoom",List.of(first.x,first.y,first.z),
                "challengeButton",relic==null?List.of():List.of(relic.x(),relic.y(),relic.z()),
                "enterCommand","/mycli dungeon enter "+site.id,"returnCommand","/mycli dungeon exit "+site.id));
        if(authored(site)){
            guide.put("direction",site.rooms.getFirst().y < entry(site).get(1) ? "down" : "up");
            guide.put("combatLanding",combatEntry(site));
            guide.put("roomCenters",site.rooms.stream().map(room->List.of(room.x,room.y,room.z)).toList());
        }
        if(mineLayout(site)){
            guide.put("direction","down");
            guide.put("combatLanding",combatEntry(site));
            guide.put("roomCenters",site.rooms.stream().map(room->List.of(room.x,room.y,room.z)).toList());
            guide.put("pads",List.of(
                Map.of("room",2,"feet",List.of(List.of(-126,-20,992),List.of(-114,-20,992)),"effect","slow_run_mobs","range",9,"seconds",3,"teamCooldownSeconds",12),
                Map.of("room",3,"feet",List.of(List.of(-126,-27,959),List.of(-114,-27,959)),"effect","resist_party","range",5,"seconds",4,"teamCooldownSeconds",12)));
        }
        if(!station.facilities().isEmpty())guide.put("facilities",station.facilities());
        return guide;
    }
    private boolean protectedApproachLanding(Site site,Location at){
        var muster=groundMusters.get(site.id);
        if(muster!=null)return muster.platform().contains(at.clone().add(0,-1,0))&&muster.platform().contains(at.clone().add(0,1,0));
        if(!approaches.containsKey(site.id))return true;
        var building=protectionAreas.get(site.id);if(building==null)return false;
        for(int dy=-1;dy<=1;dy++){Location part=at.clone().add(0,dy,0);if(building.pieces.stream().noneMatch(area->area.contains(part)))return false;}
        return true;
    }
    private final Map<String,Run> runs=new LinkedHashMap<>();
    private final Map<Inventory,Menu> menus=new IdentityHashMap<>();
    private final Map<UUID,Inventory> difficultyOffers=new HashMap<>();
    private final Map<UUID,Shot> shots=new HashMap<>();
    private final Set<String> blockedCheckpoints=new HashSet<>();
    private final Map<UUID,Long> lockHints=new HashMap<>();
    private boolean ready;
    private final ThreadLocal<Boolean> jsonOutput=ThreadLocal.withInitial(()->false);
    private final ThreadLocal<Boolean> verboseOutput=ThreadLocal.withInitial(()->false);

    // The whole protected envelope is larger than the playable space. A road,
    // station or unrelated tunnel in that buffer is never an entrance.
    private final Map<String,SharedEncounter> encounters=new LinkedHashMap<>();
    private Map<String,List<Integer>> fieldExits=Map.of();
    private boolean shared(Site s){
        if(s==null||!encounters.containsKey(s.id))return false;
        Run r=runs.get(s.id);
        return r==null||r.sharedEncounter;
    }
    private boolean autoExit(Site s){return shared(s)||groupStation(s);}
    private List<Integer> exitPosition(Site s){return fieldExits.getOrDefault(s.id,entry(s));}
    private String exitName(Site s){return station(s)!=null?station(s).name():s.name+" · 安全区";}
    private String exitPolicy(Site s){return station(s)!=null?"victory_return_to_station":"victory_return_to_field_exit";}
    private boolean atExit(Site s,Location at){
        if(station(s)!=null)return atStation(s,at);
        var dest=fieldExits.get(s.id);
        return dest!=null&&at.getWorld()==entryWorld(s)&&Math.abs(at.getBlockX()-dest.get(0))<=2
                &&Math.abs(at.getBlockZ()-dest.get(2))<=2&&at.getBlockY()==dest.get(1);
    }
    private boolean inField(Site s,Location at){
        if(!s.contains(at)||atExit(s,at))return false;
        if(s.rooms.stream().anyMatch(room->room.contains(at)))return true;
        // Include surveyed tunnels between rooms, but not the surface plaza.
        var b=protectionAreas.get(s.id);
        return b!=null&&b.pieces.stream().skip(1).anyMatch(piece->piece.contains(at)
                &&s.rooms.stream().anyMatch(room->piece.minY()<=room.y+2&&piece.maxY()>=room.y-2));
    }
    private boolean grounded(Player p){
        var foot=p.getLocation();
        return !p.isInsideVehicle()&&!p.isFlying()&&!p.isGliding()&&!p.isSwimming()
                &&!p.isInWater()&&p.isOnGround()&&!foot.getBlock().isLiquid()
                &&!foot.clone().subtract(0,.15,0).getBlock().isPassable();
    }
    private boolean atFieldDoor(Site s,Location at){
        return atFirstRoom(s,at)&&Math.abs(at.getY()-s.rooms.getFirst().y)<=2;
    }
    private boolean openRoom(Run r,Location at){
        if(!r.site.contains(at)||atStation(r.site,at))return false;
        for(int i=0;i<r.stages()&&i<=r.stage;i++)if(r.roomAt(i).contains(at))return true;
        return false;
    }
    private long cooldownStart(Site s){return plugin.getConfig().getLong(ROOT+".cooldowns."+s.id,0);}
    private long cooldown(Site s,long now){return SharedEncounter.remainingCooldown(cooldownStart(s),now);}
    private String gate(Site s,long now){
        if(!ready||blockedCheckpoints.contains(s.id))return "configuration_unavailable";
        Run r=runs.get(s.id);
        if(r!=null){
            if(!r.fault.isEmpty()||r.invalid||r.phase.equals("returning"))return "challenge_not_accepting";
            if(r.party.size()>=PARTY_LIMIT)return "party_full";
            return "";
        }
        if(plugin.dungeonEdits().failed("site-"+s.id))return "site_reset_fault";
        if(cooldown(s,now)>0)return "site_cooldown";
        if(plugin.dungeonEdits().dirty("site-"+s.id))return "site_reset_pending";
        return "";
    }
    private void checkEntrance(Site site){
        if(!shared(site))return;
        var problem=gate(site,System.currentTimeMillis());
        require(problem.isEmpty(),problem);
    }
    private String fieldHint(Site s){
        return (station(s)!=null?"集结处按石钮进入首室。":"走进首室。")
                +"无需任务，警戒6秒后自动开普通场，可提前选难度。已有战斗可直接增援。通关30秒后送出，场地休整2分钟。";
    }
    private void fieldAdvice(Player p,Site s,Map<String,Object> out,long now){
        if(!shared(s))return;
        var clock=encounters.get(s.id);
        Run r=runs.get(s.id);
        String state=Objects.toString(out.get("state"),"");
        long left=cooldown(s,now),evacuating=Math.max(0,cooldownStart(s)-now);
        boolean fighting=r!=null&&!r.phase.equals("returning")&&r.fault.isEmpty()&&!r.invalid;
        var facts=new LinkedHashMap<String,Object>();
        facts.put("startPolicy","walk_in");facts.put("requiresQuest",false);
        facts.put("warningMs",SharedEncounter.WARNING_MS);facts.put("startsInMs",r==null?clock.remaining(now):0L);
        facts.put("joinable",fighting&&r.party.size()<PARTY_LIMIT&&own(p)==null
                &&!roomVisitor(p)&&!ResidentCli.isResident(p.getUniqueId())&&musterAdmission(s,p).isEmpty());
        facts.put("autoReturnSeconds",RETURN_DELAY_MS/1000);facts.put("returnPosition",exitPosition(s));
        facts.put("returnWorld",entryWorld(s).getName());facts.put("returnInMs",evacuating);
        facts.put("cooldownMs",Math.max(0,left-evacuating));facts.put("reopensInMs",left);
        facts.put("resetPending",r==null&&plugin.dungeonEdits().dirty("site-"+s.id));
        facts.put("resetFailed",plugin.dungeonEdits().failed("site-"+s.id));
        out.put("encounter",facts);
        if(!ready||Set.of("blocked","fault_paused","requirements","unavailable").contains(state)
                ||Boolean.TRUE.equals(facts.get("resetFailed"))||receipt(p.getUniqueId(),s.id)!=null)return;
        String status="/mycli dungeon status "+s.id;
        if(r==null&&left>0){
            out.put("state","cooldown");out.put("reason",evacuating>0?"ENCOUNTER_RETURNING":"DUNGEON_COOLDOWN");
            out.put("retryAfterMs",left);out.put("nextCommand","/mycli dungeon list");
            out.put("nextAction",(evacuating>0?"通关撤离中。":"场地恢复中。")+"约 "+((left+999)/1000)+" 秒后再来，暂选其他遗迹。");
        }else if(r==null&&state.equals("ready")&&clock.blocked()){
            out.put("state","fault_paused");out.put("reason","ENCOUNTER_OPEN_FAILED");
            out.put("nextAction","本次警戒未能开战，请先离开战区，改选其他遗迹。");
            out.put("nextCommand","/mycli dungeon list");
        }else if(r==null&&state.equals("ready")&&atFieldDoor(s,p.getLocation())){
            out.put("reason","WALK_IN_COUNTDOWN");out.put("nextCommand",status);
            out.put("retryAfterMs",clock.remaining(now)>0?clock.remaining(now):SharedEncounter.WARNING_MS);
            out.put("nextAction","留在首室，听到警戒后自动刷怪。离开首室可取消，不用接任务或反复开场。");
        }else if(r==null&&Set.of("travel","approach").contains(state)){
            out.put("nextAction",fieldHint(s)+(station(s)==null?" 首室 "+combatEntry(s):" 入口石钮 "+station(s).button()));
        }else if(Boolean.TRUE.equals(facts.get("joinable"))&&!isPausedMember(p,r,now)){
            out.put("state","joinable");out.put("reason","SHARED_ENCOUNTER_ACTIVE");out.put("retryAfterMs",0L);
            out.put("nextAction","已有同场挑战，进入已开放房间可增援。只记录本人实际参战的房间。");
            out.put("nextCommand",atStation(s,p.getLocation())?"/mycli dungeon enter "+s.id:"/mycli dungeon join "+s.id);
        }
    }

    private void tickFields(long now){
        if(!ready||encounters.isEmpty())return;
        var people=Bukkit.getOnlinePlayers().stream().filter(this::playing)
                .filter(p->!roomVisitor(p)&&!ResidentCli.isResident(p.getUniqueId())).toList();
        for(var item:encounters.entrySet()){
            Site s=sites.get(item.getKey());SharedEncounter clock=item.getValue();
            try {
                var inside=new LinkedHashMap<UUID,Player>();
                for(Player p:people)if(atFieldDoor(s,p.getLocation()))inside.put(p.getUniqueId(),p);
                clock.retain(inside.keySet());
                if(runs.containsKey(s.id)){clock.reset();continue;}
                if(inside.isEmpty())continue;
                var eligible=new ArrayList<UUID>();
                String block=gate(s,now);
                for(Player p:inside.values()){
                    UUID id=p.getUniqueId();
                    if(!block.isEmpty()){
                        if(clock.announce(id,block))p.sendMessage("§e【"+s.name+"】"+(block.equals("site_cooldown")
                                ?"正在休整，约 "+((cooldown(s,now)+999)/1000)+" 秒后开放。可先去别处。"
                                :"正在检查场地，请先离开战区，待恢复完成再来。"));
                        continue;
                    }
                    if(receipt(id,s.id)!=null){
                        if(clock.announce(id,"reward"))p.sendMessage("§6【"+s.name+"】有上次的奖励，请先在遗迹菜单领取。");
                        continue;
                    }
                    if(!scheduledReturns.containsKey(id)&&musterAdmission(s,p).isEmpty()&&grounded(p))eligible.add(id);
                }
                var alert=clock.observe(eligible,now);
                if(alert==null)continue;
                for(UUID id:eligible){
                    Player p=inside.get(id);
                    if(clock.announce(id,"arming")||alert.firstNotice()){
                        p.sendMessage("§6【"+s.name+" · 敌群警戒】无需任务，倒计时结束自动开战。可先选难度或走出首室，战斗中可随时增援。");
                        p.playSound(p.getLocation(),Sound.BLOCK_NOTE_BLOCK_BELL,.65f,1.2f);
                    }
                    if(alert.remainingMs()>0)p.sendActionBar(net.kyori.adventure.text.Component.text(
                            s.name+" · "+((alert.remainingMs()+999)/1000)+" 秒后刷怪 · 默认普通 · 走出首室取消"));
                }
                if(alert.remainingMs()==0){
                    clock.reset();
                    start(inside.get(alert.starter()),s,Mode.NORMAL,null);
                }
            }catch(RuntimeException failure){
                clock.failed();
                for(Player p:people)if(atFieldDoor(s,p.getLocation())&&clock.announce(p.getUniqueId(),"blocked"))
                    p.sendMessage("§e【"+s.name+"】无法开战，请先离开，查看遗迹状态。");
                plugin.getLogger().warning("Field opening blocked: "+s.id+" "+failure.getClass().getSimpleName());
            }
        }
    }

    /** Read only current runtime facts. Does not load chunks, enroll, resume,
     * clear an expired task, save a checkpoint or grant completion evidence. */
    Map<String,Object> advice(Player p,String id){
        Site s=siteView(id);if(s==null)return DungeonAdvice.evaluate(id,id,Map.of("configured",false));
        Run run=runs.get(id),mine=own(p);Room first=s.rooms.getFirst();long now=System.currentTimeMillis();
        Map<String,Object> facts=new LinkedHashMap<>();
        var loadout=DungeonLoadout.missing(p);facts.put("loadoutReady",loadout.isEmpty());facts.put("missingLoadout",String.join("、",loadout));
        facts.put("configured",ready&&!blockedCheckpoints.contains(id)&&Bukkit.getWorld(s.world)!=null);
        facts.put("pendingReward",receipt(p.getUniqueId(),id)!=null);
        boolean pausedMember = isPausedMember(p, run, now);
        facts.put("participant",(run!=null&&run.party.contains(p.getUniqueId()))||pausedMember);
        if (run == null) {
            facts.put("resetFailed", plugin.dungeonEdits().failed("site-" + id));
            facts.put("resetPending", plugin.dungeonEdits().dirty("site-" + id));
        }
        facts.put("otherActivity",mine!=null&&mine!=run||plugin.dungeonParticipant(p)&&mine==null||plugin.pvpParticipant(p));
        facts.put("occupied",run!=null);facts.put("joinable",run!=null&&run.pausedAt==0&&run.fault.isEmpty()&&(run.phase.equals("muster")||(!run.party.isEmpty()&&!run.phase.equals("returning")))&&run.party.size()<PARTY_LIMIT);
        facts.put("atFirstRoom",atFirstRoom(s,p.getLocation()));facts.put("atSite",s.contains(p.getLocation()));
        var station=station(s);
        if(station!=null){
            facts.put("stationName",station.name());facts.put("atStation",atStation(s,p.getLocation()));
            facts.put("stationButton",station.button().toString());
            if(p.getWorld()==entryWorld(s)){
                var pad=point(p.getWorld(),entry(s));
                facts.put("nearStation",Math.abs(p.getLocation().getY()-pad.getY())<=4
                        &&p.getLocation().distanceSquared(pad)<=4096);
                facts.put("stationLanding",entry(s).toString());
            }
        }
        var expedition=DungeonExpeditions.site(s.expedition);
        if(entry(s).isEmpty()&&expedition!=null)facts.put("nearApproach",DungeonArrival.nearApproach(
                p.getWorld().getName(),p.getLocation().getX(),p.getLocation().getZ(),s.world,
                expedition.x(),expedition.z(),expedition.approachX(),expedition.approachZ()));
        facts.put("firstRoom",s.world+" "+first.x+","+first.y+","+first.z);
        facts.put("cooldownMs",cooldown(s,now));
        if(run!=null){
            facts.put("phase",run.phase);facts.put("paused",run.pausedAt>0||pausedMember);facts.put("faulted",!run.fault.isEmpty());facts.put("remainingMobs",run.mobs.size());Room target=run.room();facts.put("target",s.world+" "+target.x+","+target.y+","+target.z);
            if(!Boolean.TRUE.equals(facts.get("participant")))facts.putAll(occupancyInfo(run,now));
        }
        var combat=plugin.combatRpg();String role=combat==null?"":combat.profession(p);int level=combat==null?1:combat.level(p);
        if(s.conquestFloor>0){
            String reason="",hint="",command="";
            if(!plugin.conquestWorldReady()){reason="CONQUEST_MAP_UNAVAILABLE";hint="攻略地图暂不可用，改选其他地点；不要反复传送或开场。";command="/mycli dungeon list";}
            else if(role.isEmpty()){reason="PROFESSION_REQUIRED";hint="正式攻略需先选择职业；原委托保留。";command="/mycli profession status";}
            else if(level<s.minimumLevel){reason="COMBAT_LEVEL_REQUIRED";hint="本层最低战斗Lv."+s.minimumLevel+"，你为Lv."+level+"；先练级整备。";command="/mycli rpg status";}
            else if(combat.floor(p)<s.conquestFloor-1){reason="PREVIOUS_FLOOR_REQUIRED";hint="须先实际通关前一层，旧练习塔成绩不能代替正式攻略。";command="/mycli rpg status";}
            facts.put("admissionReason",reason);facts.put("admissionHint",hint);facts.put("admissionCommand",command);
        }
        Map<String,Object> out=DungeonAdvice.evaluate(id,s.name,facts);var prep=DungeonAdvice.preparation(id,s.minimumLevel);
        returnGuidance(out,s,p);
        out.put("recommendedLevel",prep.recommendedLevel());out.put("minimumLevel",s.conquestFloor>0?s.minimumLevel:1);
        out.put("playerCombatLevel",level);out.put("recommendedEquipment",prep.equipment());out.put("recommendedParty",prep.party());
        out.put("requiredEquipment",DungeonLoadoutRules.REQUIREMENTS);out.put("missingEquipment",loadout);
        long armor=Arrays.stream(p.getInventory().getArmorContents()).filter(i->i!=null&&!i.getType().isAir()).count();
        out.put("currentEquipment","战斗Lv."+level+"、护甲"+armor+"/4、"+(p.getInventory().getItemInOffHand().getType()==Material.SHIELD?"已副手持盾":"副手未持盾")+(ResidentCli.isResident(p.getUniqueId())?"、原生伙伴饥饿系统":"、饱食"+p.getFoodLevel()+"/20"));
        out.put("skillHint",DungeonAdvice.skill(role));out.put("firstRoom",facts.get("firstRoom"));
        if(ResidentCli.isResident(p.getUniqueId())){
            out.put("actorType","native_resident");out.put("skillHint","用 status 查看本人 rpg.abilities；按 effect、manaCost 和 cooldownRemainingMs 选择原生 cast 动作。实际背包和装备仍须检查。");
            if(Objects.toString(out.get("nextCommand"),"").startsWith("/mycli trade shop"))out.put("nextCommand","/mycli arena shop list");
            else if(Set.of("/mycli profession status","/mycli rpg status").contains(out.get("nextCommand")))out.put("nextCommand","/mycli status");
        }
        List<String> nativeEnemies=s.rooms.stream().flatMap(room->room.enemies.stream()).map(DungeonWaveCatalog.Enemy::mythic).filter(mob->mob!=null&&!mob.isEmpty()).distinct().toList();
        if(!nativeEnemies.isEmpty()){out.put("nativeEnemies",nativeEnemies);out.put("nativeContent",s.conquestFloor>0?"普通难度也启用Mythic首领机制":"冒险与末日启用Mythic精英；普通保留原版战斗");}
        String hint=routeHint(s);if(out.get("state").equals("approach")&&!hint.isBlank())out.put("nextAction",out.get("nextAction")+" 路线："+(hint.length()>180?hint.substring(0,180)+"…":hint));
        if(station!=null)out.put("station",stationGuide(s));
        if(run!=null&&run.party.contains(p.getUniqueId())&&Set.of("moving","fighting").contains(out.get("state"))&&!run.room().hint.isBlank()){
            out.put("routeHint",run.room().hint);
            out.put("nextAction",out.get("nextAction")+" 路线："+run.room().hint);
        }
        if (run != null && run.beacon != null && run.party.contains(p.getUniqueId())
                && run.fault.isEmpty() && run.pausedAt == 0 && run.phase.equals("moving") && run.room().enemies.isEmpty()) {
            out.put("state", "objective");
            out.put("reason", "BEACON_OBJECTIVE");
            out.put("nextAction", beaconObjective(run));
            out.put("nextCommand", BeaconExpedition.STATUS + " --json");
        }
        if (beaconLayout != null && id.equals(BeaconExpedition.SITE) && run != null && run.beacon == null && !run.fault.isEmpty()) {
            if (canRejoinStorageFault(p, run)) {
                out.put("nextAction", "你是旧场次参战者。回到原遗迹范围内，用 resume 核对并续接已保存进度。");
                out.put("nextCommand", run.site.contains(p.getLocation()) ? "/mycli dungeon resume" : "/mycli dungeon travel " + id);
            } else {
                out.put("nextAction", "第一层有原队伍的旧攻略存档，等原参战者续接。可以先改选其他遗迹。");
                out.put("nextCommand", "/mycli dungeon list");
            }
        }
        if(wildCamp(s))campAdvice(p,s,run,out);
        else if(sameArena(s)&&!(run!=null&&!run.fault.isEmpty())&&!(mine!=null&&mine!=run)&&!plugin.isDowned(p)&&!roomVisitor(p)){
            out.put("encounterType","same_arena_waves");out.put("startPolicy","enter_choose_difficulty_once");out.put("requiresConfirmation",false);
            out.put("wave",run==null?0:Math.min(run.stage+1,run.stages()));out.put("totalWaves",s.rooms.size());
            out.put("remainingMobs",run==null?0:run.mobs.size());
            out.put("nextAction",run==null?"进入首个战区，一次选择普通、冒险或末日开场；同一场地连续刷"+s.rooms.size()+"波，清完最后一波通关并掉落奖励。"
                :run.phase.equals("returning")?"全部波次已清，正在生成通关掉落。"
                :"留在同一战场，第"+(run.stage+1)+"/"+run.stages()+"波；"+(run.phase.equals("moving")?"下一波准备中，自动刷新。":"剩余 "+run.mobs.size()+"只，清完自动下一波。"));
            out.put("nextCommand","/mycli dungeon status "+s.id);out.put("nextCommands",List.of("/mycli dungeon status "+s.id));
            if(run!=null&&!run.room().contains(p.getLocation())){
                Room area=run.room();out.put("state","outside_combat_area");out.put("reason","COMBAT_AREA_RETURN_REQUIRED");
                out.put("nextAction","当前波尚未清完。已离开战区，走回 "+area.x+","+area.y+","+area.z+" 继续，不用重开或确认。");
                out.put("target",List.of(area.x,area.y,area.z));
            }
        }
        out.put("difficulty",List.of(Map.of("id","normal","label","普通","stars",prep.stars(),"healthMultiplier",1.0,"damageMultiplier",1.0),Map.of("id","adventure","label","冒险","stars",Math.min(5,prep.stars()+1),"healthMultiplier",1.5,"damageMultiplier",1.25),Map.of("id","apocalypse","label","末日","stars",5,"healthMultiplier",2.1,"damageMultiplier",1.6)));
        if(run!=null)appendRunStep(out,p,run);
        fieldAdvice(p,s,out,now);
        return out;
    }

    SiteDungeonManager(AgentFriendPlugin plugin){
        this.plugin=plugin;this.liftCart=new RuinLiftCart(plugin);this.campOutpost=new CampOutpost(plugin);
        if(!new File(plugin.getDataFolder(),"dungeons.yml").exists())plugin.saveResource("dungeons.yml",false);
        reload();plugin.getServer().getPluginManager().registerEvents(this,plugin);
        for(World world:Bukkit.getWorlds())for(Entity e:world.getEntities())if(owned(e)||e.getScoreboardTags().contains(SHOT_TAG)||isEscort(e))e.remove();
        restore();
        // A restart loses the in-memory restore request, never the journal.
        // Resume only interrupted post-clear work from the matching cycle.
        for(String id:encounters.keySet()){
            Site site=sites.get(id);
            String outcome=ROOT+".last-outcomes."+id;
            long ended=plugin.getConfig().getLong(outcome+".endedAt",0);
            if(ready&&!runs.containsKey(id)&&ended>0&&"completed".equals(plugin.getConfig().getString(outcome+".reason"))
                    &&cooldownStart(site)==ended+RETURN_DELAY_MS&&plugin.dungeonEdits().dirty("site-"+id))
                plugin.dungeonEdits().restore("site-"+id,()->emptyForRestore(id));
        }
        new DungeonIntegrity(plugin);Bukkit.getScheduler().runTaskTimer(plugin,this::tick,20,20);
        if(surveyedCamp()!=null)campOutpost.prepare();
    }
    private static void require(boolean yes,String reason){if(!yes)throw new IllegalArgumentException(reason);}
    private String day(){return LocalDate.now(ZoneId.of("Asia/Shanghai")).toString();}
    private Run own(Entity p){return runs.values().stream().filter(r->r.party.contains(p.getUniqueId())).findFirst().orElse(null);}
    boolean isParticipant(Player p){return own(p)!=null;}
    /** Read-only own run, paused checkpoint and original pending reward slots for the task centre. */
    List<JsonObject> journalRows(Player p) {
        List<JsonObject> rows=new ArrayList<>();Run mine=own(p);
        if(mine!=null) {
            JsonObject row=JSON.toJsonTree(advice(p,mine.site.id)).getAsJsonObject();
            row.addProperty("id",mine.site.id);row.addProperty("title",mine.site.name);row.addProperty("kind","run");
            row.addProperty("runId",mine.id);row.addProperty("startedAt",mine.started);
            row.addProperty("state","active");row.addProperty("phase",mine.pausedAt>0||!mine.fault.isEmpty()?"paused":mine.phase);
            row.addProperty("stage",Math.min(mine.stage+1,mine.stages()));row.addProperty("stages",mine.stages());
            rows.add(row);
        }
        for(String id:pendingSites(p.getUniqueId())) {
            JsonObject row=JSON.toJsonTree(pendingReward(p.getUniqueId(),id)).getAsJsonObject();
            row.addProperty("id",id);row.addProperty("title",sites.containsKey(id)?sites.get(id).name+" · 待领奖":"原遗迹奖励 "+id);
            row.addProperty("kind","reward");row.addProperty("state","ready");row.addProperty("nextAction","原待领回执仍在，直接领取；不用重新开场或重打");
            row.addProperty("nextCommand","/mycli dungeon claim "+id);rows.add(row);
        }
        return rows;
    }
    List<JsonObject> journalHistory(Player player) {
        var archived = plugin.getConfig().getConfigurationSection(ROOT + ".outcomes." + player.getUniqueId());
        if (archived == null) return List.of();
        List<JsonObject> rows = new ArrayList<>();
        for (String id : archived.getKeys(false)) {
            var saved = archived.getConfigurationSection(id);
            if (saved == null || !id.matches("[a-z0-9_]{1,60}")) continue;
            String run = saved.getString("run", "");
            if (!run.matches("[A-Za-z0-9_:.\\-]{1,96}") || saved.getLong("endedAt") <= 0) continue;
            String reason = saved.getString("reason", "");
            String state = switch (reason) {
                case "completed" -> "completed";
                case "time_limit", "return_grace_expired", "fault_expired" -> "expired";
                case "attempts_exhausted" -> "failed";
                default -> "";
            };
            if (state.isEmpty()) continue;
            JsonObject row = new JsonObject();
            row.addProperty("id", id);
            row.addProperty("title", saved.getString("name", id));
            row.addProperty("runId", run);
            row.addProperty("state", state);
            row.addProperty("reason", reason);
            row.addProperty("endedAt", saved.getLong("endedAt"));
            row.addProperty("rewardStatus", saved.getString("rewardStatus", "unknown"));
            rows.add(row);
        }
        rows.sort(Comparator.comparingLong((JsonObject row) -> row.get("endedAt").getAsLong()).reversed());
        return List.copyOf(rows);
    }
    String reinforcementProblem(Player actor,LivingEntity target,Location landing){
        Run targetRun=own(target),actorRun=own(actor);
        if(actorRun!=null&&actorRun!=targetRun)return "[team_leave_dungeon] 你仍在另一处遗迹；先 /mycli dungeon leave 正常离场，再支援。";
        if(targetRun==null){
            for(Run r:runs.values())if(r.site.contains(landing))return "[team_target_not_participating] 目标尚未加入这场挑战，请选择本场参战队友；/mycli dungeon status 查询。";
            return "";
        }
        String problem=entryProblem(actor,targetRun,landing);
        if(problem.isEmpty())return "";
        if(problem.equals("equipment_required"))return "[equipment_required] 增援需补齐："+String.join("、",DungeonLoadout.missing(actor))+"；/mycli shop menu 购买或 /mycli stash 取用装备。";
        String advice=switch(problem){
            case "walk_to_site" -> "队友已经离开遗迹，重新查询位置";
            case "already_in_activity_or_not_survival" -> "先正常离开当前其他活动，再来增援";
            case "challenge_not_accepting" -> "本场正在恢复或结算，先查询本场状态";
            case "left_this_visit" -> "你刚主动离开本场，请先走出遗迹区域，再传回增援";
            case "party_full" -> "本场队伍已满，选择其他队伍";
            case "claim_previous_reward_first" -> "先领取这处遗迹上一场的奖励";
            case "conquest_profession_required" -> "先选择职业";
            case "conquest_level_required" -> "先达到本层要求的职业等级";
            case "previous_floor_required" -> "先完成前置正式楼层";
            default -> "查看这处遗迹的实际准入条件";
        };
        return "["+problem+"] "+advice+"；/mycli dungeon info "+targetRun.site.id;
    }
    boolean enrollReinforcement(Player actor,LivingEntity target){
        Run r=own(target);
        return r==null?own(actor)==null:reinforcementProblem(actor,target,actor.getLocation()).isEmpty()&&enroll(actor,r);
    }
    boolean hasOpenSite() {
        return ready && sites.values().stream().anyMatch(site -> !runs.containsKey(site.id));
    }
    /** One optional outing from the installed sites. Use only loaded configuration and the caller's history. */
    Map<String,Object> lobbyOuting(Player player) {
        if(!ready || own(player)!=null)return Map.of();
        UUID id=player.getUniqueId();
        long now=System.currentTimeMillis();
        var config=plugin.getConfig();
        int level=plugin.combatRpg()==null?1:plugin.combatRpg().level(player);
        String today=day();
        var site=sites.values().stream()
            .filter(s->s.conquestFloor==0 && Bukkit.getWorld(s.world)!=null && !blockedCheckpoints.contains(s.id)
                && !runs.containsKey(s.id) && receipt(id,s.id)==null
                && !plugin.dungeonEdits().dirty("site-"+s.id) && !plugin.dungeonEdits().failed("site-"+s.id)
                && !today.equals(config.getString(ROOT+".claimed."+id+"."+s.id))
                && now-config.getLong(ROOT+".cooldowns."+s.id,0)>=120_000)
            .map(s->new DungeonAdvice.Outing(s.id,DungeonAdvice.preparation(s.id,s.minimumLevel).recommendedLevel(),
                config.contains(ROOT+".claimed."+id+"."+s.id),config.getLong(ROOT+".outcomes."+id+"."+s.id+".endedAt",0)))
            .min(DungeonAdvice.Outing.orderFor(level));
        if(site.isEmpty())return Map.of();
        Site s=sites.get(site.get().id());
        var guide=advice(player,s.id);
        return Map.of("id",s.id,"name",s.name,"state",guide.get("state"),"infoCommand","/mycli dungeon info "+s.id,
            "nextCommand",guide.get("nextCommand"),"missingEquipment",guide.get("missingEquipment"),
            "recommendedLevel",guide.get("recommendedLevel"),"approachMana",8,"firstRoom",s.rooms.getFirst().name,
            "tactic",DungeonAdvice.preparation(s.id,s.minimumLevel).party());
    }
    boolean hasActiveRuns(){return !runs.isEmpty()||!blockedCheckpoints.isEmpty();}
    boolean emptyForRestore(String id) {
        BuildingAreas building = protectionAreas.get(id);
        if (!ready || building == null || runs.containsKey(id) || blockedCheckpoints.contains(id)) return false;
        // Piece 0 also covers the search/approach buffer. For a surveyed site it is
        // enough to wait for everyone to leave the authored space that may be reset.
        List<ProtectionArea> occupiedAreas = building.pieces.size() > 1
                ? building.pieces.subList(1, building.pieces.size()) : building.pieces;
        Site site=sites.get(id);
        if(!shared(site))return WildRuinResets.empty(occupiedAreas);
        if(cooldownStart(site)>System.currentTimeMillis())return false;
        // Standing back at an immutable station cannot keep a cleared dungeon
        // forever dirty. Individual cell occupancy is still checked by the journal.
        return WildRuinResets.empty(occupiedAreas, entity -> atExit(site,entity.getLocation()));
    }
    boolean overlapsResetSite(ProtectionArea area) {
        return !ready || protectionAreas.values().stream()
                .anyMatch(site -> site.pieces.stream().anyMatch(piece -> WildRuinResets.overlaps(piece, area)));
    }
    List<String> ids(){return new ArrayList<>(sites.keySet());}
    JsonObject gatheringRoute(Player player, String id) {
        Site target = sites.get(id);
        if (target == null) return null;
        Room first = target.rooms.getFirst();
        String hint = routeHint(target);
        JsonObject route = WorldActivityGuide.siteRoute(id, first.name + "（" + target.world + " "
                + first.x + "," + first.y + "," + first.z + "）",
                hint.length() > 180 ? hint.substring(0, 180) + "…" : hint, advice(player, id));
        route.add("firstRoomPosition", JSON.toJsonTree(Map.of(
                "world", target.world, "x", first.x, "y", first.y, "z", first.z)));
        List<Integer> approach = entry(target);
        if (!approach.isEmpty()) route.add("configuredApproach", JSON.toJsonTree(Map.of(
                "world", entryWorld(target).getName(), "x", approach.get(0), "y", approach.get(1), "z", approach.get(2))));
        return route;
    }
    boolean activityArea(Location at){return protectionArea(at)!=null;}
    boolean publicMusterStorage(Block block) {
        boolean furnace=block.getType()==Material.FURNACE;
        if(!furnace&&block.getType()!=Material.CHEST)return false;
        Location at=block.getLocation();
        for(var muster:groundMusters.values()) {
            if(muster.platform().contains(at))
                return muster.entrance().station().isPublicStorage(
                        List.of(at.getBlockX(),at.getBlockY(),at.getBlockZ()),furnace);
        }
        return false;
    }
    String editDomain(Location at) {
        for (var station : groundMusters.entrySet())if(station.getValue().platform().contains(at))return "site-"+station.getKey();
        for (var item : protectionAreas.entrySet()) {
            BuildingAreas building = item.getValue();
            if (building.envelope.contains(at) && building.pieces.stream().anyMatch(piece -> piece.contains(at)))
                return "site-" + item.getKey();
        }
        return null;
    }

    boolean editableInterior(String id, Player player, Location at) {
        Site site = sites.get(id);
        BuildingAreas building = protectionAreas.get(id);
        if (!ready || site == null || building == null || blockedCheckpoints.contains(id) || campRescueLatch(at.getBlock())) return false;
        if (atStation(site,at)) return false;
        if (!canUseSite(id, player)) return false;
        // Used ONLY as an additional bound for specifically reserved temporary placements.
        // Interior geometry alone never authorizes breaking a structure.
        if (building.pieces.size() > 1)
            return DungeonBuildPolicy.insidePieces(building.pieces.subList(1, building.pieces.size()), at);
        return site.rooms.stream().anyMatch(room -> Math.abs(at.getBlockX() - room.x) < room.radius
                && Math.abs(at.getBlockZ() - room.z) < room.radius && at.getBlockY() >= room.y && at.getBlockY() < room.y + 4);
    }
    boolean canUseSite(String id, Player player) {
        if (!ready || !sites.containsKey(id) || blockedCheckpoints.contains(id)) return false;
        Run run = runs.get(id);
        return run == null || !run.invalid && run.pausedAt == 0 && run.fault.isEmpty() && !run.retryLoading
                && !run.phase.equals("returning") && !run.phase.equals("retrying") && run.party.contains(player.getUniqueId());
    }
    boolean activeBuilder(String id, Player player) {
        Run run = runs.get(id);
        return run != null && player.getGameMode() == GameMode.SURVIVAL && run.site.contains(player.getLocation())
                && canUseSite(id, player);
    }
    ProtectionArea protectionArea(Location at) {
        for (var station : groundMusters.values())if(station.platform().contains(at))return station.platform();
        for(BuildingAreas building:protectionAreas.values()){
            if(!building.envelope.contains(at))continue;
            for(ProtectionArea area:building.pieces)if(area.contains(at))return area;
        }
        return null;
    }
    private String rescueKey(Run r){return "site:"+r.id;}
    String challengeContext(UUID id){Run r=runs.values().stream().filter(run->run.party.contains(id)).findFirst().orElse(null);return r==null?"":rescueKey(r)+":"+r.stage+":"+r.attempt;}
    String circleScene(Player p,Location ground){
        for(Run r:runs.values())if(companionCombatPosition(r,p,ground))return rescueKey(r)+":"+r.stage+":"+r.attempt;
        return null;
    }
    boolean activeCircleSite(Location ground){return runs.values().stream().anyMatch(r->r.site.contains(ground));}
    private static String circleProof(UUID id){return ROOT+".healing-circle-proofs."+id;}
    boolean circleReward(UUID id){return plugin.getConfig().isString(circleProof(id));}
    TrialRescueManager.Team rescueTeam(UUID id){
        Run r=runs.values().stream().filter(run->run.party.contains(id)).findFirst().orElse(null);if(r==null)return null;
        return new TrialRescueManager.Team(rescueKey(r),plugin.trialRescue()==null?Set.copyOf(r.party):plugin.trialRescue().seats(rescueKey(r),r.party),r.site::contains,r.pausedAt>0||!r.fault.isEmpty(),
                ()->r.phase.equals("fighting")&&r.mobs.isEmpty()&&!r.invalid&&(r.echo==null||!r.echo.hasNext(r.stage)),
                ()->defeated(r),checkpoint(r));
    }
    private Location checkpoint(Run r){return r.checkpoint==null?r.site.rooms.getFirst().center(Bukkit.getWorld(r.site.world)):r.checkpoint.clone();}
    private Map<String,Object> checkpointState(Run r){
        Location point=checkpoint(r);
        return Map.of("maxFailures",MAX_FAILURES,"failures",r.failures,"attemptsRemaining",Math.max(0,MAX_FAILURES-r.failures),
                "checkpointRoom",r.checkpointRoom,"checkpoint",List.of(point.getBlockX(),point.getBlockY(),point.getBlockZ()),
                "retrying",r.phase.equals("retrying"),"retryReadyAt",r.retryReadyAt);
    }
    private Map<String,Object> combatBounds(Site site,Room target){
        return Map.of("world",site.world,"min",List.of(target.x+.5-target.radius-2,target.y-3,target.z+.5-target.radius-2),
                "max",List.of(target.x+.5+target.radius+2,target.y+3,target.z+.5+target.radius+2));
    }
    private void appendRunStep(Map<String,Object> out,Player p,Run run){
        long now=System.currentTimeMillis();
        boolean returnAllowed=run.rejoin!=null && rejoinProblem(p,run,now).isEmpty();
        if(!run.party.contains(p.getUniqueId())&&!returnAllowed)return;
        Site site=run.site;
        Room target=run.stage>=run.stages()?site.rooms.getFirst():run.room();
        Location at=p.getLocation(),saved=returnAllowed?run.rejoin.checkpoint():checkpoint(run);
        boolean sameWorld=site.world.equals(at.getWorld().getName());
        Map<String,Object> facts=new LinkedHashMap<>();
        facts.put("participant",true);facts.put("phase",run.phase);facts.put("pauseReason",run.pauseReason);
        facts.put("faulted",!run.fault.isEmpty());facts.put("paused",run.pausedAt>0);
        facts.put("playable",playing(p));facts.put("downed",plugin.isDowned(p));
        facts.put("world",site.world);facts.put("sameWorld",sameWorld);facts.put("atSite",site.contains(at));
        facts.put("insideCombatArea",sameWorld&&target.contains(at));facts.put("combatBounds",combatBounds(site,target));
        facts.put("checkpoint",List.of(saved.getBlockX(),saved.getBlockY(),saved.getBlockZ()));
        facts.put("returnBy",returnAllowed?run.rejoin.permits().deadline():DungeonReturnWindow.deadline(
                run.pausedAt,run.started,run.faultPausedMillis,REJOIN_MS,TIMEOUT_MS));
        facts.put("runId",run.id);facts.put("returnAllowed",returnAllowed);
        facts.put("checkAfter",run.phase.equals("muster")?run.readyAt:run.retryReadyAt);
        facts.put("routeHint",target.hint);
        if (run.beacon != null && run.stage > 0 && run.stage < run.stages() && site.contains(at) && !target.contains(at)) {
            var leg = new BeaconLeg(run.beacon.stop(run.stage - 1), run.beacon.stop(run.stage));
            BeaconRoute route = run.layout.routes.get(leg);
            if (route != null) route.next(at.getX(), at.getY(), at.getZ())
                    .filter(point -> beaconWaypointAvailable(point, at.getWorld()))
                    .ifPresent(point -> facts.put("waypoint", point.coordinates()));
        }
        if(run.beacon!=null&&run.phase.equals("moving")&&target.enemies.isEmpty())facts.put("objective",beaconObjective(run));
        DungeonAdvice.runStep(out,site.id,facts);
    }
    Map<String,Object> checkpointState(UUID id){Run r=runs.values().stream().filter(run->run.party.contains(id)).findFirst().orElse(null);return r==null?Map.of():checkpointState(r);}
    private boolean isPausedMember(Player p, Run run, long now) {
        if (run == null) return false;
        UUID id = p.getUniqueId();
        if (run.absent != null && run.absent.contains(id)) return true;
        if (run.rejoin != null && rejoinProblem(p, run, now).isEmpty()) return true;
        return run.pausedAt > 0 && run.fault != null && run.fault.isEmpty()
                && run.party != null && run.party.isEmpty()
                && run.attendance != null && run.attendance.containsKey(id);
    }
    private void lifecycle(Map<String,Object> fields,Run run,Player p,Map<String,Object> outcome){
        boolean participant=run!=null&&run.party.contains(p.getUniqueId());
        boolean pausedMember=run!=null&&!participant&&isPausedMember(p,run,System.currentTimeMillis());
        fields.put("lifecycle",pausedMember?"paused":participant?"active":outcome.isEmpty()?"none":"ended");
        fields.put("participantRun",(participant||pausedMember)?run.id:"");
        fields.put("rescueActive",participant&&plugin.trialRescue()!=null&&plugin.trialRescue().rescueActive(p));
        fields.put("timeLimitSeconds",TIMEOUT_MS/1000);
        if(participant){
            long now=!run.fault.isEmpty()&&run.pausedAt>0?run.pausedAt:System.currentTimeMillis();
            fields.put("remainingSeconds",Math.max(0,(TIMEOUT_MS-activeMillis(run.started,run.faultPausedMillis,now)+999)/1000));
        }else if(!outcome.isEmpty()){
            fields.put("endReason",outcome.get("reason"));fields.put("endedAt",outcome.get("endedAt"));
            fields.put("exitPolicy",outcome.getOrDefault("exitPolicy","standing_stay_downed_recover"));
        }
    }
    private void defeated(Run r){
        if(runs.get(r.site.id)!=r||r.phase.equals("retrying")||!r.fault.isEmpty())return;
        int before=r.failures;String phase=r.phase;
        try{
            if(r.stage<r.stages())r.failures++;
            if(r.failures>=MAX_FAILURES){end(r,"attempts_exhausted");return;}
            clean(r);r.phase="retrying";r.retryReadyAt=System.currentTimeMillis()+10_000;r.pausedAt=0;r.pauseReason="";persist();
            returnToCheckpoint(r);
        }catch(RuntimeException failure){
            r.failures=before;r.phase=phase;r.fault="data_unavailable";r.pauseReason="runtime_error";r.pausedAt=System.currentTimeMillis();
            plugin.getLogger().log(java.util.logging.Level.WARNING,"Dungeon checkpoint retry paused: "+r.site.id,failure);
            notice(r,"§c存档点恢复暂不可用，场次保留，不重复扣次数；请联系服主，恢复后 /mycli dungeon resume。");
        }
    }
    private void returnToCheckpoint(Run r){
        if(r.retryLoading||runs.get(r.site.id)!=r||!r.phase.equals("retrying"))return;
        Location stored=checkpoint(r);World world=stored.getWorld();if(world==null)throw new IllegalArgumentException("checkpoint_unavailable");
        Location point=sameArena(r.site)||wildCamp(r.site)?r.room().center(world):stored;
        r.retryLoading=true;
        ExistingChunkAccess.load(plugin,world,point.getBlockX()>>4,point.getBlockZ()>>4).whenComplete((chunk,error)->{if(!plugin.isEnabled())return;Bukkit.getScheduler().runTask(plugin,()->{
            r.retryLoading=false;if(runs.get(r.site.id)!=r||!r.phase.equals("retrying"))return;
            try{
            Location safe=null;
            if(error==null)for(int dy:new int[]{0,1,-1})for(int dx:new int[]{0,-1,1,-2,2})for(int dz:new int[]{0,-1,1,-2,2}){if(safe!=null)break;
                Location candidate=point.clone().add(dx,dy,dz);
                if(world.isChunkLoaded(candidate.getBlockX()>>4,candidate.getBlockZ()>>4)&&AgentFriendPlugin.safeLanding(candidate.getBlock())
                    &&(!(sameArena(r.site)||wildCamp(r.site))||r.room().contains(candidate))){safe=candidate;break;}
            }
            if(safe==null){r.fault="checkpoint_unavailable";r.pausedAt=System.currentTimeMillis();r.pauseReason="runtime_error";persist();notice(r,"§c存档点暂不安全，场次已暂停、次数不再减少；不要拆建筑，联系服主检查后 /mycli dungeon resume。");return;}
            if(sameArena(r.site)||wildCamp(r.site))r.checkpoint=safe.clone();
            r.retryReadyAt=System.currentTimeMillis()+10_000;persist();
            if(plugin.trialRescue()!=null)plugin.trialRescue().returnToCheckpoint(rescueKey(r),safe);
            String noticeText=r.stage>=r.stages()?"§a战斗已全部完成，已在最后存档点恢复；未扣机会，系统会按真实参战记录结算，无需返回首室。":"§e【存档点续关】本场第"+r.failures+"次战败，剩余"+(MAX_FAILURES-r.failures)+"次机会；已回第"+r.checkpointRoom+"室存档点，10秒后可继续当前段。已清房间保留，不必跑回主城；背包装备保留。";
            notice(r,noticeText);
            if(r.absent!=null)for(UUID absentId:r.absent){Player absentPlayer=ResidentCli.find(absentId);if(absentPlayer!=null&&!r.party.contains(absentId))absentPlayer.sendMessage("§6【"+label(r.site)+"·"+r.site.name+"】§r "+noticeText);}
            }catch(RuntimeException failure){r.fault="data_unavailable";r.pauseReason="runtime_error";r.pausedAt=System.currentTimeMillis();plugin.getLogger().log(java.util.logging.Level.WARNING,"Checkpoint return paused: "+r.site.id,failure);notice(r,"§c续关结果暂不可确认，场次保留，先查询 dungeon status；不要重复开场，请联系服主。");}
        });});
    }
    private boolean echoAvailable(Site site){
        return site.id.equals(EchoCitadel.SITE)&&site.world.equals("aincrad")
            &&plugin.getConfig().getBoolean("dungeon-encounters.void-citadel",false)
            &&plugin.dungeonEnemyMoves().enabled()&&echoGeometry(site);
    }
    private static boolean echoGeometry(Site site){
        return site.rooms.stream().map(room->List.of(room.x,room.y,room.z)).toList().equals(EchoCitadel.CENTERS);
    }
    private EchoCitadel.Wave echoWave(Run r,int wave){
        return EchoCitadel.wave(r.stage,wave,r.mode.id,r.room().enemies);
    }
    private boolean canSpawn(int count){
        return runs.values().stream().mapToInt(run->run.mobs.size()).sum()+count<=GLOBAL_MOBS;
    }
    private boolean bossLocked(Run r){return !wildCamp(r.site)&&!sameArena(r.site)&&r.stage==r.stages()-1&&Set.of("moving","fighting","retrying").contains(r.phase);}
    private boolean bossRoom(Run r,Location at){return at.getWorld()!=null&&at.getWorld().getName().equals(r.site.world)&&r.roomAt(r.stages()-1).contains(at);}
    private boolean roomVisitor(Player p){return plugin.isObserver(p)||p.getGameMode()==GameMode.SPECTATOR||p.getGameMode()==GameMode.CREATIVE&&plugin.trustedBlockEditor(p);}
    private java.util.stream.Stream<Player> bossIntruders(Run r){return ResidentCli.online().stream().filter(p->p.getWorld()==Bukkit.getWorld(r.site.world)).filter(p->!roomVisitor(p)&&!r.party.contains(p.getUniqueId())&&(plugin.trialRescue()==null||!plugin.trialRescue().accompanying(p,r.party))&&bossRoom(r,p.getLocation()));}
    private void lockHint(Player p,String text){long now=System.currentTimeMillis();if(now-lockHints.getOrDefault(p.getUniqueId(),0L)<5000)return;lockHints.put(p.getUniqueId(),now);p.sendMessage("§e[boss_room_locked] "+text+" 可改选其他地点：/mycli dungeon list");}
    private void guardBoss(PlayerMoveEvent e){
        Player p=e.getPlayer();Location to=e.getTo();if(to==null||roomVisitor(p))return;
        for(Run r:runs.values())if(bossLocked(r)&&!r.party.contains(p.getUniqueId())&&bossRoom(r,to)&&!bossRoom(r,e.getFrom())){
            if(entryProblem(p,r,to).isEmpty())return;
            e.setCancelled(true);lockHint(p,"Boss房间正在由另一支参战队伍攻略，入口已锁；不要反复进入或传送。");return;
        }
    }
    @EventHandler(priority=EventPriority.HIGHEST,ignoreCancelled=true)public void enterBoss(PlayerMoveEvent e){
        if(e instanceof PlayerTeleportEvent||e.getTo()==null)return;
        if(e.getFrom().getBlockX()==e.getTo().getBlockX()&&e.getFrom().getBlockY()==e.getTo().getBlockY()&&e.getFrom().getBlockZ()==e.getTo().getBlockZ())return;
        guardBoss(e);
    }
    @EventHandler(priority=EventPriority.HIGHEST,ignoreCancelled=true)public void teleportBoss(PlayerTeleportEvent e){guardBoss(e);}
    private void clearLoginIntruder(Player p){
        if(!p.isOnline()||roomVisitor(p))return;
        for(Run r:runs.values())if(bossLocked(r)&&!r.party.contains(p.getUniqueId())&&(plugin.trialRescue()==null||!plugin.trialRescue().accompanying(p,r.party))&&bossRoom(r,p.getLocation())){
            if(enroll(p,r))return;
            Location exit=r.site.rooms.getFirst().center(Bukkit.getWorld(r.site.world));
            if(bossRoom(r,exit))exit=p.getWorld().getSpawnLocation();
            Location target=exit;
            ExistingChunkAccess.load(plugin,target.getWorld(),target.getBlockX()>>4,target.getBlockZ()>>4).thenRun(()->{if(plugin.isEnabled())Bukkit.getScheduler().runTask(plugin,()->{
                if(!p.isOnline()||runs.get(r.site.id)!=r||!bossLocked(r)||r.party.contains(p.getUniqueId())||!bossRoom(r,p.getLocation()))return;
                for(int y=0;y<=3;y++)for(int x=-2;x<=2;x++)for(int z=-2;z<=2;z++){
                    Location at=target.clone().add(x,y,z);if(!at.getWorld().isChunkLoaded(at.getBlockX()>>4,at.getBlockZ()>>4)||bossRoom(r,at)||!AgentFriendPlugin.safeLanding(at.getBlock()))continue;
                    if(p.teleport(at))lockHint(p,"登录位置属于其他队伍占用的Boss房间，已移至入口安全处。");return;
                }
                lockHint(p,"当前位置属于另一队Boss房间，请先退出门外；不能参与本场攻击。");
            });});return;
        }
    }
    @EventHandler public void forgetRoomHint(PlayerQuitEvent e){
        UUID id=e.getPlayer().getUniqueId();lockHints.remove(id);entryOffers.remove(id);entryPermits.remove(id);
    }
    private boolean playing(Player p){return p!=null&&p.isOnline()&&!p.isDead()&&p.getGameMode()==GameMode.SURVIVAL;}
    private String entryProblem(Player p,Run r,Location at){
        if(!r.party.contains(p.getUniqueId())&&plugin.trialRescue()!=null&&plugin.trialRescue().accompanying(p,r.party))
            return "companion_already_present";
        if(!playing(p)||roomVisitor(p)||plugin.isDowned(p)||(wildCamp(r.site)||sameArena(r.site))&&ResidentCli.isResident(p.getUniqueId()))return "not_survival_or_observer";
        if(!r.site.contains(at)||atStation(r.site,at))return "walk_to_site";
        if(shared(r.site)&&(!openRoom(r,at)||p.isInsideVehicle()))return "walk_to_site";
        if(!r.attendance.containsKey(p.getUniqueId())&&belowEncounter(r.site,at))return "walk_to_station";
        Run other=own(p);DungeonManager trial=plugin.dungeon();
        if((other!=null&&other!=r)||(trial!=null&&trial.isParticipant(p))||plugin.pvpParticipant(p))return "already_in_activity_or_not_survival";
        if(!r.fault.isEmpty()||r.invalid||r.phase.equals("returning"))return "challenge_not_accepting";
        if(r.declined.contains(p.getUniqueId()))return "left_this_visit";
        if(r.beacon!=null&&bossLocked(r)&&!r.attendance.containsKey(p.getUniqueId()))return "boss_room_locked";
        if(!r.party.contains(p.getUniqueId())&&r.party.size()>=PARTY_LIMIT)return "party_full";
        if(!r.attendance.containsKey(p.getUniqueId())&&r.attendance.size()>=HISTORY_LIMIT)return "party_full";
        if(receipt(p.getUniqueId(),r.site.id)!=null)return "claim_previous_reward_first";
        try{conquestAdmission(p,r.site);}catch(IllegalArgumentException problem){return problem.getMessage();}
        return shared(r.site)||wildCamp(r.site)||sameArena(r.site)||r.attendance.containsKey(p.getUniqueId())||hasEntryPermit(p,r.site)||DungeonLoadout.missing(p).isEmpty()?"":"equipment_required";
    }
    /** The attendance map is the existing durable contribution history; party
     * contains only this encounter's current members. Leaving never erases work. */
    private boolean enroll(Player p,Run r){
        if(r.party.contains(p.getUniqueId()))return true;
        String problem=entryProblem(p,r,p.getLocation());
        if(!problem.isEmpty()){
            if(!roomVisitor(p)&&r.site.contains(p.getLocation())&&!atStation(r.site,p.getLocation())
                    &&!Set.of("left_this_visit","walk_to_station","companion_already_present").contains(problem)){
                long now=System.currentTimeMillis();if(now-lockHints.getOrDefault(p.getUniqueId(),0L)>=10_000){
                    lockHints.put(p.getUniqueId(),now);
                    if(problem.equals("equipment_required"))p.sendMessage("§e[战备不足] 尚未自动参战："+String.join("、",DungeonLoadout.missing(p))+"。可先补给，或用 /mycli dungeon join "+r.site.id+" 核对并确认入场。");
                    else p.sendMessage("§e[尚未参战] "+problem+"；/mycli dungeon info "+r.site.id+" 查询具体条件。");
                }
            }
            return false;
        }
        UUID id=p.getUniqueId();boolean known=r.attendance.containsKey(id);r.party.add(id);r.attendance.putIfAbsent(id,0);
        boolean wasAbsent=r.absent.remove(id);RejoinWindow before=r.rejoin;
        removeRejoinPermit(r,id);
        try{persist();}catch(RuntimeException failure){
            r.party.remove(id);if(!known)r.attendance.remove(id);if(wasAbsent)r.absent.add(id);r.rejoin=before;throw failure;
        }
        entryPermits.remove(id);
        p.sendMessage("§a【自动参战】已加入 "+r.site.name+" 当前挑战；无需组队或加入指令。随时可离开，已经完成的参战记录保留；回来自动续接。全队最多3次战败机会，靠近倒地队友可救援。");
        return true;
    }
    // A real death followed by respawn in the broad protection buffer is not
    // a living rescuer. Keep contribution records and allow normal re-entry.
    @EventHandler(priority=EventPriority.MONITOR)
    public void respawnInField(PlayerRespawnEvent e){
        if(e.getRespawnReason()!=PlayerRespawnEvent.RespawnReason.DEATH)return;
        Player p=e.getPlayer();
        Run r=own(p);
        if(r==null||!r.sharedEncounter||plugin.isDowned(p)||openRoom(r,e.getRespawnLocation()))return;
        UUID id=p.getUniqueId();
        if(!r.party.remove(id))return;
        boolean added=r.absent.add(id);
        try{persist();}
        catch(RuntimeException failure){r.party.add(id);if(added)r.absent.remove(id);throw failure;}
    }
    private void reconcile(Run r){
        Set<UUID> before=new LinkedHashSet<>(r.party),declinedBefore=new LinkedHashSet<>(r.declined);
        r.declined.removeIf(id->{Player p=ResidentCli.find(id);return p==null||!r.site.contains(p.getLocation());});
        Set<UUID> absentBefore=new LinkedHashSet<>(r.absent);
        r.party.removeIf(id->{
            Player p=ResidentCli.find(id);
            if(p!=null&&(!r.sharedEncounter||!p.isDead())&&r.site.contains(p.getLocation())&&!atStation(r.site,p.getLocation()))return false;
            r.absent.add(id);
            return true;
        });
        if(!before.equals(r.party)||!declinedBefore.equals(r.declined)){
            try{persist();}catch(RuntimeException failure){
                r.party.clear();r.party.addAll(before);r.declined.clear();r.declined.addAll(declinedBefore);
                r.absent.clear();r.absent.addAll(absentBefore);throw failure;
            }
        }
        World world=Bukkit.getWorld(r.site.world);if(world==null)return;
        for(Player p:ResidentCli.online())if(r.site.contains(p.getLocation())&&!r.party.contains(p.getUniqueId())
                &&(!shared(r.site)||!ResidentCli.isResident(p.getUniqueId())&&grounded(p)&&openRoom(r,p.getLocation())))enroll(p,r);
    }
    private List<Player> present(Run r){return r.party.stream().map(ResidentCli::find).filter(this::playing).filter(p->r.site.contains(p.getLocation())).toList();}
    private String label(Site site){return site.conquestFloor>0?"正式楼层攻略":site.outdoor?"野外据点讨伐":"遗迹地下城";}
    private void send(Player p,String prefix,Map<String,?> fields){
        Map<String,Object> data=new LinkedHashMap<>();data.put("schemaVersion",1);data.put("activityType","site_dungeon");
        Site site=siteView(Objects.toString(fields.get("id"),""));data.put("activityLabel",site==null?"遗迹远征":label(site));
        if(site!=null)data.put("setting",site.outdoor?"outdoor":"interior");data.put("commandRoot","/mycli dungeon");data.put("language","zh-CN");data.putAll(fields);data.put("recipient",p.getName());
        Map<String,Object> guide=site==null?Map.of():advice(p,site.id);
        if(!guide.isEmpty())data.put("guidance",guide);
        if(guide.containsKey("encounter")){
            var compactGuide=new LinkedHashMap<>(guide);
            data.put("encounter",SharedEncounter.details(fields.get("encounter") instanceof Map<?,?> existing?existing:null,
                    (Map<?,?>)compactGuide.remove("encounter")));
            data.put("guidance",compactGuide);
        }
        String nextCommand=Objects.toString(guide.get("nextCommand"),""),nextAction="下一步："+guide.get("nextAction")+(nextCommand.isEmpty()?"":" 命令："+nextCommand);
        if(!guide.isEmpty()&&prefix.equals("MC_SITE_DUNGEON_RESULT")&&!Boolean.TRUE.equals(fields.get("success"))&&Set.of("walk_to_first_room","site_busy","site_cooldown","muster_closed","claim_previous_reward_first","conquest_profession_required","conquest_level_required","previous_floor_required").contains(fields.get("reason"))){
            data.put("primaryBlocker",guide.get("reason"));data.put("nextAction",guide.get("nextAction"));data.put("nextCommand",nextCommand);data.put("nextCommands",nextCommand.isEmpty()?List.of():List.of(nextCommand));
        }
        if(jsonOutput.get()){
            String line=prefix+" "+JSON.toJson(data);
            if(line.length()>4000&&!guide.isEmpty()){
                // Mineflayer's plain-text accessor clips a chat line at 4096 characters.
                // Keep the receipt and next action together, trimming repeated reference data first.
                var compact=new LinkedHashMap<String,Object>();
                for(String key:List.of("state","reason","nextAction","nextCommand","nextStep","statusCommand","retryAfterMs","missingEquipment","station","returnToGround"))
                    if(guide.containsKey(key)&&!fields.containsKey(key)&&!(key.equals("station")&&fields.containsKey("arrival")))
                        compact.put(key,guide.get(key));
                data.put("guidance",compact);
                line=prefix+" "+JSON.toJson(data);
            }
            if(line.length()>4000 && data.get("adventure") instanceof Map<?,?> story){
                // Keep the actionable id, route command, current objective and all receipt fields.
                var compact=new LinkedHashMap<>(story);
                for(String repeated:List.of("contractInfo","eliteHint","benefit")){
                    compact.remove(repeated);
                    data.put("adventure",compact);line=prefix+" "+JSON.toJson(data);
                    if(line.length()<=4000)break;
                }
            }
            p.sendMessage(line);return;
        }
        if(fields.get("adventure") instanceof Map<?,?> story&&!prefix.equals("MC_SITE_DUNGEON_RESULT"))
            p.sendMessage("§6【选做 · "+story.get("title")+"】"+story.get("objective")+"。"+story.get("benefit"));
        if(prefix.equals("MC_SITE_DUNGEON_ITEM")){
            var prep=DungeonAdvice.preparation(site.id,site.minimumLevel);
            p.sendMessage("[地下城] "+site.name+" ("+site.id+") · "+DungeonAdvice.label(guide.get("state").toString())+" · 普通"+prep.stars()+"/5星，建议战斗Lv."+prep.recommendedLevel()+"；详情：/mycli dungeon info "+site.id);return;
        }
        if(prefix.equals("MC_SITE_DUNGEON_LIST")){p.sendMessage("[提示] 普通野外遗迹到首室警戒后自动开场，可中途加入。正式楼层按准入要求攻略。详情用 info <ID>，状态用 status <ID>。" );return;}
        if(prefix.equals("MC_SITE_DUNGEON_RESULT")){
            boolean success=Boolean.TRUE.equals(fields.get("success"));String action=Objects.toString(fields.get("action"),"");
            String done=switch(action){case "start"->"已开启本次集结";case "join"->"已加入本次队伍";case "claim"->"奖励结算已保存";case "travel"->DungeonArrival.travelSuccess(site!=null&&!entry(site).isEmpty());case "resume"->"已处理恢复请求";case "rejoin"->"已返回原场次";case "leave"->"已退出本次场次";case "choose"->Objects.toString(fields.get("message"),"已保存本次选择");default->"操作已完成";};
            p.sendMessage("[地下城] "+(success?done:Objects.toString(fields.get("message"),Objects.toString(fields.get("errorMessage"),"操作未完成")))+"（"+fields.get("reason")+"）。");
            if(!success&&!guide.isEmpty()&&Set.of("walk_to_first_room","site_busy","site_cooldown","muster_closed","claim_previous_reward_first","conquest_profession_required","conquest_level_required","previous_floor_required").contains(fields.get("reason")))p.sendMessage(nextAction);
            return;
        }
        if(prefix.equals("MC_SITE_DUNGEON_STATE")&&!Boolean.TRUE.equals(fields.get("participant"))){
            if("ended".equals(fields.get("lifecycle")))p.sendMessage("[地下城] 本人上场已结束（"+endLabel(Objects.toString(fields.get("endReason")))+"）；存档点救援已失效。"
                    +(fields.containsKey("returnToGround")?"可以免费回地面。":"查询：/mycli dungeon status"+(site==null?"":" "+site.id)));
            else if(guide.get("nextStep") instanceof Map<?,?> step&&"return_to_run".equals(step.get("kind")))
                p.sendMessage("[地下城] 原场次已暂停，进度保留。可在回场截止前回到入口或安全存档点继续。");
            else if("paused".equals(fields.get("lifecycle")))
                p.sendMessage("[地下城] 原场次已暂停，进度保留。回到遗迹入口即可续接原场次（无须重开）。");
            else p.sendMessage("[地下城] 当前未参加该场次，存档点救援未生效。选择地点：/mycli dungeon list");
            if(!guide.isEmpty())p.sendMessage(nextAction);
            else if(fields.get("pendingRewardDetails") instanceof List<?> pending&&!pending.isEmpty()&&pending.getFirst() instanceof Map<?,?> reward)
                p.sendMessage("[奖励] 已保存待领奖凭据；无需重打。命令："+reward.get("claimCommand"));
            if(!verboseOutput.get())return;
        }
        if(!guide.isEmpty()){
            p.sendMessage("[地下城] "+site.name+" · "+DungeonAdvice.label(guide.get("state").toString()));
            if(prefix.equals("MC_SITE_DUNGEON_STATE")&&Boolean.TRUE.equals(fields.get("participant"))&&fields.containsKey("attemptsRemaining"))
                p.sendMessage("[存档点] 第"+fields.get("checkpointRoom")+"室 "+fields.get("checkpoint")+"；剩余机会 "+fields.get("attemptsRemaining")+"/3，时限剩"+fields.get("remainingSeconds")+"秒。"+(!Boolean.TRUE.equals(fields.get("rescueActive"))?"此处救援未生效，先核对本场维度与范围。":Boolean.TRUE.equals(fields.get("retrying"))?"正在自动续关，不必跑回主城。":"仅本场范围内战败自动返回；结束后失效。"));
            if(prefix.equals("MC_SITE_DUNGEON_INFO")){
                var prep=DungeonAdvice.preparation(site.id,site.minimumLevel);
                p.sendMessage("普通"+prep.stars()+"/5星；"+(site.conquestFloor>0?"本层最低Lv."+site.minimumLevel+"；":"")+"建议战斗Lv."+prep.recommendedLevel()+"（装备和组队建议不设新门槛）。装备："+prep.equipment()+"。当前："+guide.get("currentEquipment"));
                p.sendMessage("队伍："+prep.party()+"；"+guide.get("skillHint")+"。技能用 /mycli skills status 按需查。" );
                if(guide.containsKey("nativeContent"))p.sendMessage("[机制] "+guide.get("nativeContent"));
                p.sendMessage("[规则] 本场时限30分钟；有效场次范围内战败回存档点，整场3次战败后结束。超时、结束或退出后救援失效；存活者原地保留，请及时沿原路撤离。队友救援、掉线和故障不扣次数；Boss房间由当前队伍独占。");
            }
            p.sendMessage(nextAction);
            if(verboseOutput.get())p.sendMessage(prefix+" "+JSON.toJson(data));
        }else p.sendMessage("[地下城] 当前没有已开启的本人场次；查询不会开场。选择地点：/mycli dungeon list");
    }
    private void result(Player p,String action,String site,String reason){
        result(p,action,site,reason,Map.of());
    }
    private static boolean pendingDifficultyChoice(String action,String reason,Map<String,?> detail){
        return action.equals("start")&&reason.equals("choose_difficulty")
            &&Boolean.TRUE.equals(detail.get("requiresChoice"))&&Boolean.FALSE.equals(detail.get("changed"));
    }
    private void result(Player p,String action,String site,String reason,Map<String,?> detail){
        Map<String,Object> data=new LinkedHashMap<>();data.put("action",action);data.put("id",site);
        data.put("success",reason.equals("success"));data.put("reason",reason);
        // Selecting a difficulty is a pending choice, not a failed prerequisite or an opened run.
        ActionFeedback.Advice advice=reason.equals("success")||pendingDifficultyChoice(action,reason,detail)?null:ActionFeedback.advice("dungeon",reason,site);
        if(advice!=null){
            data.put("errorMessage",advice.message());data.put("nextAction",advice.next());data.put("nextCommands",advice.commands());
            if(reason.equals("unknown_dungeon"))data.put("nextCommand",advice.commands().getFirst());
        }
        if(reason.equals("claim_previous_reward_first"))data.put("pendingReward",pendingReward(p.getUniqueId(),site));
        if(reason.equals("site_cooldown")&&shared(sites.get(site))){
            long left=cooldown(sites.get(site),System.currentTimeMillis());
            data.put("retryAfterMs",left);data.put("errorMessage","场地正在撤离或恢复，约 "+((left+999)/1000)+" 秒后再来。");
        }
        data.putAll(detail);send(p,"MC_SITE_DUNGEON_RESULT",data);
        if(advice!=null&&!jsonOutput.get()&&!Set.of("walk_to_first_room","site_busy","site_cooldown","muster_closed","claim_previous_reward_first","conquest_profession_required","conquest_level_required","previous_floor_required").contains(reason))advice.send(p);
        if(reason.equals("claim_previous_reward_first"))explainPending(p,List.of(site));
        else if(reason.equals("specify_dungeon_id"))explainPending(p,pendingSites(p.getUniqueId()));
    }
    private void runResult(Player p,String action,String site,String run){
        result(p,action,site,"success",run==null||run.isBlank()?Map.of():Map.of("run",run));
    }
    private boolean hasEntryPermit(Player p,Site site){
        var permit=entryPermits.get(p.getUniqueId());
        return permit!=null&&permit.site().equals(site.id)&&permit.expires()>System.currentTimeMillis();
    }
    private void permit(Site site,EntryMember member){
        if(member.blocker().isEmpty()&&!member.missing().isEmpty())entryPermits.put(member.id(),new EntryPermit(site.id,System.currentTimeMillis()+180_000));
    }
    private EntryMember entryMember(Site site,Player p){
        String blocker=musterAdmission(site,p);
        return new EntryMember(p.getUniqueId(),p.getName(),blocker,blocker.isEmpty()&&!hasEntryPermit(p,site)?List.copyOf(DungeonLoadout.missing(p)):List.of());
    }
    private boolean reviewEntry(Player p,Site site,String action,String difficulty,List<EntryMember> roster,String confirmation){
        long now=System.currentTimeMillis();
        entryOffers.values().removeIf(offer->offer.expires()<=now);
        entryPermits.values().removeIf(permit->permit.expires()<=now);
        UUID actor=p.getUniqueId();
        var offer=entryOffers.get(actor);
        boolean same=offer!=null&&offer.site().equals(site.id)&&offer.action().equals(action)
                &&offer.difficulty().equals(difficulty)&&offer.roster().equals(roster);
        if(confirmation!=null&&same&&offer.token().toString().equals(confirmation)
                ||confirmation==null&&roster.stream().allMatch(member->member.blocker().isEmpty()&&member.missing().isEmpty())){
            entryOffers.remove(actor);return true;
        }
        if(!same){offer=new EntryOffer(UUID.randomUUID(),now+45_000,site.id,action,difficulty,List.copyOf(roster));entryOffers.put(actor,offer);}
        String command=entryConfirmation(offer);
        p.sendMessage("§e[遗迹集结] 尚未传送或开场。请核对战备，45 秒内可选择「确认入场」。");
        for(EntryMember member:roster){
            String message=entryDescription(member);
            p.sendMessage("§e"+message);
            Player affected=ResidentCli.find(member.id());
            if(affected!=null&&!member.id().equals(actor)&&(!member.blocker().isEmpty()||!member.missing().isEmpty()))affected.sendMessage("§e[遗迹集结] "+message);
        }
        result(p,action,site.id,"confirmation_required",Map.of("requiresConfirmation",true,"confirmationId",offer.token().toString(),
                "expiresAt",offer.expires(),"errorMessage","集结名单需要确认。只缺装备的队员可确认入场。","nextCommand",command,"nextCommands",List.of(command),
                "equipmentWarnings",roster.stream().filter(member->!member.missing().isEmpty()).limit(8)
                        .map(member->Map.of("name",member.name(),"missing",member.missing())).toList()));
        if(!jsonOutput.get())openEntryReview(p,offer);
        return false;
    }
    private String entryConfirmation(EntryOffer offer){
        return "/mycli dungeon "+offer.action()+" "+offer.site()+(offer.difficulty().isEmpty()?"":" "+offer.difficulty())+" --confirm "+offer.token();
    }
    private String entryDescription(EntryMember member){
        if(!member.blocker().isEmpty())return member.name()+"："+member.blocker()+"；仍留在原地";
        return member.name()+"："+(member.missing().isEmpty()?"战备就绪":"缺少 "+String.join("、",member.missing())+"；确认后仍可入场");
    }
    private void tell(Run r,String message){for(UUID id:r.party){Player p=ResidentCli.find(id);if(p!=null)p.sendMessage("§6【"+label(r.site)+"·"+r.site.name+"】§r "+message);}}
    private void notice(Run r,String message){
        tell(r,message);
        for(UUID id:r.party){Player p=ResidentCli.find(id);if(p!=null)p.sendActionBar(net.kyori.adventure.text.Component.text(ChatColor.stripColor(message)));}
    }
    private void observeRoom(Run r){
        // Death removes the final mob immediately. A join on the settlement
        // tick or between waves cannot retroactively earn room credit.
        if(r.sharedEncounter&&r.mobs.isEmpty())return;
        for(Player p:present(r))if(!plugin.isDowned(p)&&r.room().contains(p.getLocation()))r.roomParticipants.add(p.getUniqueId());
    }
    void support(Player caster,Player beneficiary){
        if(caster==null||beneficiary==null||caster.getUniqueId().equals(beneficiary.getUniqueId()))return;
        Run r=own(caster);
        if(r!=null&&r.phase.equals("fighting")&&(!r.sharedEncounter||!r.mobs.isEmpty())&&r.fault.isEmpty()&&r.pausedAt==0&&playing(caster)
                &&!plugin.isDowned(caster)&&r.party.contains(beneficiary.getUniqueId())&&r.site.contains(caster.getLocation())
                &&playing(beneficiary)&&r.site.contains(beneficiary.getLocation())&&r.room().contains(beneficiary.getLocation()))r.roomParticipants.add(caster.getUniqueId());
    }
    private List<String> missingRooms(Run r,UUID id){
        List<String> missing=new ArrayList<>();
        for(int i=0;i<r.stage;i++)if(r.roomAttendance.containsKey(i)&&!r.roomAttendance.get(i).contains(id))missing.add((i+1)+"·"+r.roomAt(i).name);
        return missing;
    }
    private List<String> unverifiedRooms(Run r){
        List<String> unknown=new ArrayList<>();
        for(int i=0;i<r.stage;i++)if(!r.roomAttendance.containsKey(i))unknown.add((i+1)+"·"+r.roomAt(i).name);
        return unknown;
    }
    private Map<String,Object> attendanceState(Run r,UUID id){
        Map<String,Object> data=new LinkedHashMap<>();
        data.put("attendance",r.attendance.getOrDefault(id,0));data.put("requiredRooms",r.stages());
        data.put("currentRoomParticipated",r.roomParticipants.contains(id));data.put("missingRooms",missingRooms(r,id));
        data.put("unverifiedRooms",unverifiedRooms(r));return data;
    }
    private static String pauseLabel(String reason){return switch(reason){
        case "all_offline"->"全队离线";case "all_outside_site"->"全队离开挑战区";
        case "no_available_participants"->"在线队员暂无法以生存模式参战";
        case "waiting_for_teammate"->"等待离线队友回场救援";case "server_restart"->"服务器重启，未清房间重新开始";
        case "runtime_error"->"发生故障，等待处理后 resume";case "recovery_return"->"故障已恢复，等待队员回场";default->"暂无活跃队员";
    };}
    private static String endLabel(String reason){return switch(reason){
        case "completed"->"全部房间已清理并完成结算，无需返回首室";case "party_defeated"->"全队倒地，挑战失败";case "attempts_exhausted"->"本场已战败3次，机会用尽，挑战结束";
        case "party_left"->"最后一名队员主动退出";case "member_left"->"本人主动退出队伍";
        case "time_limit"->"超过30分钟时限";case "return_grace_expired"->"全队离场或离线超过5分钟";
        case "missing_or_unloaded_enemy_retry_required"->"标记敌人异常消失，本室不能当作击杀通关";
        default->reason;
    };}
    private String siteRewardSlot(Run r,UUID id,String day){
        var pending=receipt(id,r.site.id);
        return SiteRewardPolicy.status(r.id,day,pending==null?null:pending.getString("run",""),
                plugin.getConfig().getString(ROOT+".claimed-runs."+id+"."+r.site.id),
                plugin.getConfig().getString(ROOT+".claimed."+id+"."+r.site.id));
    }
    private String rewardStatus(Run r,UUID id,String reason){
        if(plugin.getConfig().getBoolean(ROOT+".on-site-issued."+r.id+"."+id,false))return "issued_on_site";
        String slot=siteRewardSlot(r,id,day());
        if(slot.equals("ready")||slot.equals("claimed"))return slot;
        if(!reason.equals("completed"))return "run_incomplete";
        if(!rewardEligible(r,id))return "missing_participation";
        return slot.equals("eligible")?"not_returned":slot;
    }
    private Map<String,Object> outcome(Run r,UUID id,String reason){
        Map<String,Object> data=new LinkedHashMap<>(attendanceState(r,id));String reward=rewardStatus(r,id,reason);
        data.put("id",r.site.id);data.put("name",r.site.name);data.put("run",r.id);data.put("reason",reason);data.put("endedAt",System.currentTimeMillis());
        data.put("startedAt",r.started);data.put("clearedRooms",r.stage);data.put("difficulty",r.mode.id);data.put("rewardStatus",reward);
        if(reward.equals("previous_reward_pending")) data.put("earlierRewardRun",receipt(id,r.site.id).getString("run",""));
        data.putAll(checkpointState(r));
        data.put("lifecycle","ended");data.put("active",false);data.put("participant",false);data.put("rescueActive",false);data.put("exitPolicy","standing_stay_downed_recover");
        data.put("resets",r.resets);data.put("lastResetReason",r.lastResetReason);
        if(r.adventure!=null){
            data.put("adventureTitle",r.adventure.trial.title);
            if(reason.equals("completed"))data.put("adventureEnding",r.adventure.ending());
            if(r.adventure.voting()){
                data.put("adventureRoute",r.adventure.route());data.put("bridgeComplete",r.adventure.bridge());
            }
            data.put("adventureResult",r.adventure.voting()?(r.stage>0?r.adventure.step():"未结票"):r.adventure.won()?"选做达成":"选做未完成");
        }
        if(r.echo!=null)data.put("encounterTiming",r.echo.timing());
        if(sameArena(r.site)){
            data.put("combatDesignVersion",1);data.put("combatElapsedMs",activeMillis(r.started,r.faultPausedMillis,System.currentTimeMillis()));
            data.put("waveEnemyCounts",r.site.rooms.stream().map(room->EncounterDesign.pressure(r.mode.id,0,room.enemies).size()).toList());
            data.put("rewardDelivery","on_site_drop");
        } else if (wildCamp(r.site) && r.site.rooms.size()==1) {
            data.put("rewardDelivery","on_site_chest");
        }
        if (reason.equals("completed") && autoExit(r.site)) {
            data.put("exitPolicy",exitPolicy(r.site));
            data.put("returnDelaySeconds",RETURN_DELAY_MS/1000);
        }
        if (r.beacon != null) {
            data.put("chapter", r.beacon.summary());
            data.put("exitPolicy", reason.equals("completed") ? "victory_return_to_briefing" : "standing_stay_downed_recover");
        }
        outcomeGuidance(data);return data;
    }
    private static void outcomeGuidance(Map<String,Object> data){
        String id=Objects.toString(data.get("id"),"");
        String info=id.matches("[a-z0-9_]{1,32}")?"/mycli dungeon info "+id:"/mycli dungeon list";
        String reward=Objects.toString(data.get("rewardStatus"),"");
        String next="本次记录已结束；查询 "+info+" 查看当前场次与下一步，不要根据旧记录重复开团或领奖。";
        List<String> commands=List.of(info);
        if(reward.equals("ready")&&id.matches("[a-z0-9_]{1,32}")){
            next="罗盘 → 遗迹地下城 → 本副本 → 领取奖励。用 /mycli dungeon claim "+id+" 也可领取，开个人箱时装入。";commands=List.of("/mycli dungeon claim "+id);
        }else if(reward.equals("previous_reward_pending")&&id.matches("[a-z0-9_]{1,32}")){
            if(Boolean.FALSE.equals(data.get("earlierRewardStillPending"))){
                next="上次的待领奖已处理，本场没有另发奖励。下次挑战前可在遗迹列表查看可领地点。";
                commands=List.of("/mycli dungeon list");
            }else{
                next="上次的奖励占用本地点的待领栏，本场没有另发。用 /mycli dungeon claim "+id+" 领取上次奖励。";
                commands=List.of("/mycli dungeon claim "+id);
            }
        }else if(reward.equals("claimed")){
            next="已领取，开个人箱时装入，箱满会保留。用 /mycli arena rewards 查奖励，/mycli arena stash 开箱。";commands=List.of("/mycli arena rewards","/mycli arena stash");
        }else if(reward.equals("daily_limit")&&"completed".equals(data.get("reason"))){
            next="本场已通关；今日奖励已领取，不会重复发奖，也无需返回首室。若正在考试，/mycli guild exam status 核对实操证明；仅 ready 时用 /mycli guild exam submit。";
            commands=List.of("/mycli guild exam status",info);
        }
        // A historical site can have both field-loot and personal receipts. Only an actual
        // on-site issue permits the corresponding pickup instruction, never the site name alone.
        if ("issued_on_site".equals(reward) && "completed".equals(data.get("reason"))) {
            String delivery=Objects.toString(data.get("rewardDelivery"),"");
            if (delivery.isEmpty() && BlackBannerCamp.SITE.equals(id)) delivery="on_site_chest";
            if ("on_site_chest".equals(delivery)) {
                next="战利品已放入外哨实体宝箱。到现场开箱，原物品保留。";
            } else if ("on_site_drop".equals(delivery)) {
                next="战利品已在本场战区掉落。到现场查看掉落物。";
            } else {
                next="本场已有现场发放记录。先核实发放地点，无须再领取。";
            }
            commands=List.of(info);
        } else if ("ready".equals(reward) || "claimed".equals(reward)) {
            data.put("rewardDelivery","personal_stash");
        }
        data.put("nextAction",next);data.put("nextCommands",commands);
    }
    private void saveOutcome(UUID id,String site,Map<String,Object> data){
        String path=ROOT+".outcomes."+id+"."+site;plugin.getConfig().set(path,null);plugin.getConfig().createSection(path,data);
    }
    private Map<String,Object> lastOutcome(UUID id,String site){
        var root=plugin.getConfig().getConfigurationSection(ROOT+".outcomes."+id);if(root==null)return Map.of();
        ConfigurationSection chosen=site.isEmpty()?root.getKeys(false).stream().map(root::getConfigurationSection).filter(Objects::nonNull).max(Comparator.comparingLong(c->c.getLong("endedAt"))).orElse(null):root.getConfigurationSection(site);
        if(chosen==null)return Map.of();
        Map<String,Object> data=new LinkedHashMap<>(chosen.getValues(false));
        var timing=chosen.getConfigurationSection("encounterTiming");
        if(timing!=null)data.put("encounterTiming",timing.getValues(false));
        var chapter = chosen.getConfigurationSection("chapter");
        if (chapter != null) data.put("chapter", new LinkedHashMap<>(chapter.getValues(false)));
        data.put("lifecycle","ended");data.put("active",false);data.put("participant",false);data.put("rescueActive",false);
        data.putIfAbsent("exitPolicy","standing_stay_downed_recover");
        // Project current guidance without rewriting historical facts or granting proof.
        if("previous_reward_pending".equals(data.get("rewardStatus"))){
            var pending=receipt(id,Objects.toString(data.get("id"),""));
            data.put("earlierRewardStillPending",pending!=null&&Objects.equals(data.get("earlierRewardRun"),pending.getString("run","")));
        }
        outcomeGuidance(data);return data;
    }
    private void explainOutcome(Player p,Map<String,Object> data){
        String reward=Objects.toString(data.get("rewardStatus"),"run_incomplete");
        String detail=switch(reward){case "ready"->"已生成待领奖凭据";case "claimed"->"本轮奖励已领取，打开个人箱可核对";case "issued_on_site"->"本场已发放现场战利品";case "daily_limit"->"今日该处已经领奖，重复挑战不再发奖";case "missing_participation"->"参战登记不足，未生成凭据";case "previous_reward_pending"->"通关时仍有上一场的待领奖，本轮未另发";case "not_returned"->"历史记录没有本场待领奖凭据，请查询当前状态，不要按旧提示返程";default->"本轮未完成，未生成新凭据";};
        Site site=sites.get(Objects.toString(data.get("id"),""));p.sendMessage("§e【"+(site==null?"遗迹远征":label(site))+"·结算】"+Objects.toString(data.get("name"),data.get("id").toString())+"："+endLabel(Objects.toString(data.get("reason")))+"；"+detail+"（参战 "+data.get("attendance")+"/"+data.get("requiredRooms")+"）。");
        if(data.get("missingRooms") instanceof List<?> missing&&!missing.isEmpty())p.sendMessage("§e缺席房间："+String.join("、",missing.stream().map(Object::toString).toList())+"。");
        p.sendMessage("§a下一步："+data.get("nextAction"));
    }
    private Map<String,Object> occupancyInfo(Run run,long now){
        long remainingSec=Math.max(0L,(TIMEOUT_MS-activeMillis(run.started,run.faultPausedMillis,now)+999)/1000);
        boolean paused=run.pausedAt>0||!run.fault.isEmpty();
        long estFreeSec;
        if(paused&&run.pausedAt>0){
            long graceLeft=Math.max(0L,(REJOIN_MS-Math.max(0L,now-run.pausedAt)+999)/1000);
            estFreeSec=Math.min(remainingSec,graceLeft);
        }else{
            estFreeSec=remainingSec;
        }
        Map<String,Object> info=new LinkedHashMap<>();
        info.put("occupiedRunId",run.id);
        info.put("occupiedPhase",!run.fault.isEmpty()?"fault_paused":run.pausedAt>0?"paused":run.phase);
        info.put("occupiedPaused",paused);
        info.put("occupiedParticipants",run.party.size());
        info.put("occupiedRemainingSeconds",remainingSec);
        info.put("estimatedFreeSeconds",estFreeSec);
        info.put("estimatedFreeAt",now+estFreeSec*1000L);
        return info;
    }
    private boolean isZombieFaultedRun(Run r,long now){
        if(r.fault.isEmpty())return false;
        boolean noRejoinMembers=r.rejoin==null||r.rejoin.permits().members().isEmpty()||now>=r.rejoin.permits().deadline();
        if(r.party.isEmpty()&&r.absent.isEmpty()&&noRejoinMembers)return true;
        if(!r.storageFault){
            if(r.pausedAt>0&&now-r.pausedAt>REJOIN_MS)return true;
            if(now-r.started>TIMEOUT_MS)return true;
        }
        return false;
    }
    Location fallbackLanding(String siteId){
        Site s=sites.get(siteId);if(s==null)return null;
        World w=entryWorld(s);if(w==null)return null;
        List<Integer> dest=entry(s);if(dest.size()!=3)return null;
        int x=dest.get(0),y=dest.get(1),z=dest.get(2);
        if(!w.isChunkGenerated(x>>4,z>>4))return null;
        w.getChunkAt(x>>4,z>>4);
        for(int rad=0;rad<=4;rad++)for(int dy:new int[]{0,1,-1,2,-2})for(int dx=-rad;dx<=rad;dx++)for(int dz=-rad;dz<=rad;dz++){
            if(Math.max(Math.abs(dx),Math.abs(dz))!=rad)continue;
            int px=x+dx,py=y+dy,pz=z+dz;
            if(!w.isChunkLoaded(px>>4,pz>>4))continue;
            if(AgentFriendPlugin.safeLanding(w.getBlockAt(px,py,pz)))return new Location(w,px+.5,py,pz+.5);
        }
        return null;
    }
    private Site site(String id){Site s=sites.get(id);require(s!=null,"unknown_dungeon");return s;}
    private static boolean isLegacySurveyedCamp(Site site){
        if(site==null||!site.outdoor||!BlackBannerCamp.SITE.equals(site.id)||!site.world.equals("world"))return false;
        if(site.rooms.size()==1){Room only=site.rooms.getFirst();return only.x==-1072&&only.y==67&&only.z==-1116;}
        if(site.rooms.size()!=2)return false;
        Room first=site.rooms.getFirst(),second=site.rooms.getLast();
        return first.x==-1077&&first.y==67&&first.z==-1117&&second.x==-1069&&second.y==67&&second.z==-1116;
    }
    private static boolean wildCamp(Site site){return isLegacySurveyedCamp(site);}
    /** Presentation/combat overlay only: keep the surveyed structure and protection definitions intact.
     * Old two-room checkpoints restore unchanged; new encounters explicitly persist campEncounter=1. */
    private static Site campArena(Site site){
        if(!wildCamp(site)||site.rooms.size()!=2)return site;
        Room first=site.rooms.getFirst(),last=site.rooms.getLast();
        if(first.x!=-1077||first.y!=67||first.z!=-1117||last.x!=-1069||last.y!=67||last.z!=-1116)return site;
        var enemies=new ArrayList<DungeonWaveCatalog.Enemy>();
        for(int i=0;i<8;i++)enemies.add(new DungeonWaveCatalog.Enemy(EntityType.PILLAGER,28,"黑旗弩哨"));
        for(int i=0;i<3;i++)enemies.add(new DungeonWaveCatalog.Enemy(EntityType.VINDICATOR,44,"黑旗突击兵"));
        enemies.add(new DungeonWaveCatalog.Enemy(EntityType.VINDICATOR,120,"黑旗执斧头目","QD_Blackbanner_Warlord"));
        Room arena=new Room("黑旗营地 · 敌群与首领",-1072,67,-1116,14,List.copyOf(enemies),List.of(),
            "借营地建筑挡弩箭，清突击兵和头目；头目蓄力时绕侧后。清完标记敌人后，打开外哨战利品宝箱拿奖励，再继续探索。无须救村民。");
        return new Site(site.id,site.name,site.expedition,arena.hint,site.icon,site.world,List.of(arena),
            site.emeralds,site.bonus,site.bonusCount,site.entry,site.outdoor,site.conquestFloor,site.minimumLevel);
    }
    private static boolean cryptSite(Site site){return site!=null&&!authored(site)&&Set.of("undead_crypt","creeping_crypt").contains(site.id);}
    private static boolean sameArena(Site site){
        if(!cryptSite(site)||site.rooms.isEmpty())return false;
        Room first=site.rooms.getFirst();
        return site.rooms.stream().allMatch(room->room.x==first.x&&room.y==first.y&&room.z==first.z);
    }
    private static Site encounterArena(Site site){
        if(!cryptSite(site))return campArena(site);
        if(sameArena(site))return site;
        Room first=site.rooms.getFirst();var waves=new ArrayList<Room>();
        for(int i=0;i<site.rooms.size();i++){
            Room original=site.rooms.get(i);
            waves.add(new Room("第"+(i+1)+"波 · "+EncounterDesign.NAMES.get(Math.min(i,2)),first.x,first.y,first.z,first.radius,
                EncounterDesign.enemies(site.id,i,original.enemies),List.of(),EncounterDesign.TACTICS.get(Math.min(i,2))));
        }
        return new Site(site.id,site.name,site.expedition,"进入首个战区选择一次难度，同场连续刷"+waves.size()+"波；清完全部波次通关并掉落奖励。",site.icon,
            site.world,List.copyOf(waves),site.emeralds,site.bonus,site.bonusCount,site.entry,site.outdoor,site.conquestFloor,site.minimumLevel);
    }
    private Site siteView(String id) {
        if (id == null || id.isEmpty()) return null;
        Run current = runs.get(id);
        if (current != null) return current.site;
        if (beaconLayout != null && id.equals(BeaconExpedition.SITE)) return beaconLayout.site;
        return encounterArena(sites.get(id));
    }
    static <T> T requireKnownSite(T site) {
        require(site != null, "unknown_dungeon");
        return site;
    }
    private Site requiredSiteView(String id) {
        return requireKnownSite(siteView(id));
    }

    private BeaconLayout readBeacon(Map<String, Site> definitions) throws Exception {
        File file = new File(plugin.getDataFolder(), "aincrad-beacon.yml");
        if (!file.isFile()) return null;
        var yaml = new YamlConfiguration();
        yaml.load(file);
        if (!yaml.getBoolean("enabled")) return null;
        require(BeaconExpedition.VERSION.equals(yaml.getString("chapter")), "invalid_beacon_version");
        Site legacy = definitions.get(BeaconExpedition.SITE);
        require(legacy != null && legacy.conquestFloor == 1 && legacy.world.equals(ConquestWorld.WORLD), "beacon_first_floor_required");
        require(legacy.bonus == Material.IRON_INGOT && legacy.bonusCount >= 3, "beacon_reward_baseline_mismatch");
        List<Room> rooms = readRooms(yaml, true);
        require(rooms.size() == BeaconExpedition.Stop.values().length, "incomplete_beacon_rooms");
        require(rooms.getLast().enemies.getFirst().type() == EntityType.VINDICATOR, "beacon_boss_required");
        for (Room room : rooms) {
            Room entry = rooms.getFirst();
            require(Math.abs(room.x - entry.x) <= 128 && Math.abs(room.y - entry.y) <= 128
                && Math.abs(room.z - entry.z) <= 128, "beacon_site_bounds");
        }
        World world = Bukkit.getWorld(legacy.world);
        var entry = rooms.getFirst();
        Site site = new Site(legacy.id, "第一层·失联信标", legacy.expedition,
                "东侧前哨集结。查北廊暗道或从东门突破，接应队员，经过南廊营地再选看台封印或宝库。",
                Material.LANTERN, legacy.world, rooms, legacy.emeralds, legacy.bonus, legacy.bonusCount - 2,
                List.of(entry.x, entry.y, entry.z), false, legacy.conquestFloor, legacy.minimumLevel);
        for (Site other : definitions.values()) {
            if (other == legacy || !other.world.equals(site.world)) continue;
            require(!other.contains(entry.center(world)) && !site.contains(other.rooms.getFirst().center(world)), "overlapping_beacon_site");
        }
        var marks = yaml.getConfigurationSection("markers");
        Map<String, BeaconExpedition.Point> markers = new TreeMap<>();
        for (var choice : BeaconExpedition.Choice.values()) {
            if (!choice.marked() || choice == BeaconExpedition.Choice.SALVAGE) continue;
            var stop = switch (choice) {
                case SURVEY_WEST, SURVEY_EAST -> BeaconExpedition.Stop.SCOUT;
                case RELEASE -> BeaconExpedition.Stop.RESCUE;
                case SEAL_NORTH, SEAL_SOUTH -> BeaconExpedition.Stop.ALTAR;
                default -> throw new IllegalStateException("invalid_beacon_marker");
            };
            require(marks != null, "beacon_markers_missing");
            markers.put(choice.id, beaconPoint(marks.getList(choice.id), rooms.get(stop.ordinal()), world));
        }
        require(new HashSet<>(markers.values()).size() == markers.size(), "beacon_duplicate_marker");
        var refuge = beaconPoint(yaml.getList("refuge"), rooms.get(BeaconExpedition.Stop.RESCUE.ordinal()), world);
        require(!markers.containsValue(refuge), "beacon_refuge_conflict");
        return new BeaconLayout(site, Collections.unmodifiableMap(markers), refuge, readBeaconRoutes(yaml, site, world));
    }

    private Map<BeaconLeg, BeaconRoute> readBeaconRoutes(YamlConfiguration yaml, Site site, World world) {
        var section = yaml.getConfigurationSection("waypoints");
        if (section == null || world == null) return Map.of();
        var routes = new HashMap<BeaconLeg, BeaconRoute>();
        for (String key : section.getKeys(false)) {
            try {
                String[] stops = key.toUpperCase(Locale.ROOT).split("_", -1);
                require(stops.length == 2, "invalid_beacon_route_leg");
                var leg = new BeaconLeg(BeaconExpedition.Stop.valueOf(stops[0]), BeaconExpedition.Stop.valueOf(stops[1]));
                var entries = section.getList(key);
                require(entries != null && entries.size() >= 2 && entries.size() <= 64, "invalid_beacon_route_length");
                var points = new ArrayList<BeaconExpedition.Point>();
                for (Object entry : entries) {
                    require(entry instanceof List<?>, "invalid_beacon_point");
                    var point = readBeaconPoint((List<?>) entry);
                    require(site.contains(pointLocation(point, world)), "beacon_waypoint_outside_site");
                    points.add(point);
                }
                require(leg.from != leg.to
                        && site.rooms.get(leg.from.ordinal()).contains(pointLocation(points.getFirst(), world))
                        && site.rooms.get(leg.to.ordinal()).contains(pointLocation(points.getLast(), world)),
                        "beacon_waypoint_outside_leg");
                routes.put(leg, new BeaconRoute(points));
            } catch (IllegalArgumentException invalid) {
                plugin.getLogger().warning("Ignored invalid Lost Beacon waypoints for " + key);
            }
        }
        return Map.copyOf(routes);
    }

    private static boolean beaconWaypointAvailable(BeaconExpedition.Point point, World world) {
        int x = point.x(), y = point.y(), z = point.z();
        if (!world.isChunkLoaded(x >> 4, z >> 4)) return false;
        var feet = world.getBlockAt(x, y, z);
        var head = world.getBlockAt(x, y + 1, z);
        var floor = world.getBlockAt(x, y - 1, z).getType();
        return feet.isPassable() && head.isPassable() && floor.isSolid()
                && !HAZARDS.contains(feet.getType()) && !HAZARDS.contains(head.getType()) && !HAZARDS.contains(floor);
    }

    private static BeaconExpedition.Point readBeaconPoint(List<?> values) {
        require(values != null && values.size() == 3
            && values.stream().allMatch(v -> v instanceof Number n && n.doubleValue() == n.intValue()), "invalid_beacon_point");
        var point = new BeaconExpedition.Point(((Number) values.get(0)).intValue(),
            ((Number) values.get(1)).intValue(), ((Number) values.get(2)).intValue());
        return point;
    }

    private static BeaconExpedition.Point beaconPoint(List<?> values, Room room, World world) {
        var point = readBeaconPoint(values);
        require(room.contains(pointLocation(point, world)), "beacon_point_outside_room");
        return point;
    }

    private static Location pointLocation(BeaconExpedition.Point point, World world) {
        return new Location(world, point.x() + .5, point.y(), point.z() + .5);
    }

    private static List<Room> readRooms(ConfigurationSection c, boolean chapter) {
        return readRooms(c,chapter,"rooms");
    }
    private static List<Room> readRooms(ConfigurationSection c, boolean chapter, String key) {
        List<Room> rooms=new ArrayList<>();
        for (Map<?,?> row : c.getMapList(key)) {
            if (chapter) {
                require(rooms.size() < BeaconExpedition.Stop.values().length, "beacon_rooms_limit");
                var stop = BeaconExpedition.Stop.values()[rooms.size()];
                require(stop.name().toLowerCase(Locale.ROOT).equals(row.get("id")), "beacon_room_order");
            }
            Object point=row.get("center");require(point instanceof List<?> && ((List<?>)point).size()==3,"invalid_room_center");List<?> v=(List<?>)point;
            int x=Integer.parseInt(v.get(0).toString()),y=Integer.parseInt(v.get(1).toString()),z=Integer.parseInt(v.get(2).toString()),radius=Integer.parseInt(Objects.toString(row.get("radius"),"5"));
            require(radius>=3&&radius<=8&&Math.abs((long)x)<29_000_000&&Math.abs((long)z)<29_000_000&&y>=-60&&y<310,"room_bounds");
            var rawEnemies = (List<?>) row.get("mobs");
            boolean objective = chapter && switch (BeaconExpedition.Stop.values()[rooms.size()]) {
                case BRIEFING, SCOUT, RESCUE, CAMP, ALTAR -> true;
                default -> false;
            };
            if (objective) require(rawEnemies != null && rawEnemies.isEmpty(), "beacon_objective_has_enemies");
            var enemies = objective ? List.<DungeonWaveCatalog.Enemy>of() : DungeonWaveCatalog.parse(rawEnemies);
            require(enemies.stream().noneMatch(e->e.type()==EntityType.RAVAGER),"large_enemy_requires_tower");
            List<List<Integer>> spawnPoints=new ArrayList<>();
            if(row.containsKey("spawn-points")){
                require(row.get("spawn-points") instanceof List<?>,"invalid_spawn_points");
                for(Object raw:(List<?>)row.get("spawn-points")){
                    require(raw instanceof List<?> p&&p.size()==3,"invalid_spawn_point");List<?> p=(List<?>)raw;List<Integer> spawnPoint=new ArrayList<>();
                    for(Object coordinate:p){require(coordinate instanceof Number n&&n.doubleValue()==n.intValue(),"integer_spawn_point_required");spawnPoint.add(((Number)coordinate).intValue());}
                    require(Math.abs((long)spawnPoint.get(0)-x)<=radius&&Math.abs((long)spawnPoint.get(2)-z)<=radius&&Math.abs((long)spawnPoint.get(1)-y)<=3,"spawn_point_outside_room");
                    require(!spawnPoints.contains(spawnPoint),"duplicate_spawn_point");spawnPoints.add(List.copyOf(spawnPoint));
                }
                require(spawnPoints.size()>=enemies.size()&&spawnPoints.size()<=24,"spawn_points_limit_24");
            }
            String roomHint=Objects.toString(row.get("hint"),"").strip();require(roomHint.length()<=220,"room_hint_limit_220");
            rooms.add(new Room(Objects.toString(row.get("name"),"战斗室"),x,y,z,radius,enemies,List.copyOf(spawnPoints),roomHint,Objects.toString(row.get("formation"),"")));
        }
        return List.copyOf(rooms);
    }

    private String reload(){
        if(hasActiveRuns())return "active_runs";
        if(sites.keySet().stream().anyMatch(id -> plugin.dungeonEdits().dirty("site-" + id))) return "pending_terrain_reset";
        try{
            var yaml=new YamlConfiguration();yaml.load(new File(plugin.getDataFolder(),"dungeons.yml"));
            require(yaml.getInt("schema-version")==1,"schema_version");var defs=yaml.getConfigurationSection("sites");require(defs!=null&&defs.getKeys(false).size()<=16,"sites_limit_16");
            Map<String,Site> next=new LinkedHashMap<>();
            for(String id:defs.getKeys(false)){
                require(id.matches("[a-z0-9_]{1,32}"),"invalid_id");var c=defs.getConfigurationSection(id);require(c!=null,"invalid_site");
                String world=c.getString("world","world"),name=c.getString("name",id),expedition=c.getString("expedition","");
                List<Integer> entry=c.getIntegerList("entry");
                require(entry.isEmpty()||entry.size()==3&&Math.abs((long)entry.get(0))<29_000_000&&Math.abs((long)entry.get(2))<29_000_000&&entry.get(1)>=-60&&entry.get(1)<310,"invalid_entry");
                require(Bukkit.getWorld(world)!=null&&name.length()<=32&&(!entry.isEmpty()||DungeonExpeditions.site(expedition)!=null),"invalid_world_or_approach");
                List<Room> rooms=readRooms(c, false);
                require(!rooms.isEmpty()&&rooms.size()<=6,"rooms_limit_6");Room first=rooms.getFirst();
                for(Room r:rooms)require(Math.abs(r.x-first.x)<=128&&Math.abs(r.z-first.z)<=128&&Math.abs(r.y-first.y)<=128,"site_bounds");
                int emeralds=c.getInt("reward.emeralds",8),count=c.getInt("reward.count",4);Material bonus=Material.matchMaterial(c.getString("reward.item","LAPIS_LAZULI"));
                require(emeralds>=1&&emeralds<=64&&count>=1&&count<=21&&bonus!=null&&bonus.isItem(),"reward_bounds");
                int floor=c.getInt("conquest-floor",0),minimum=c.getInt("minimum-combat-level",1);
                require(floor>=0&&floor<=100&&minimum>=1&&minimum<=100,"conquest_bounds");
                require(floor==0||id.equals("aincrad_"+String.format(Locale.ROOT,"%02d",floor))&&ConquestWorld.WORLD.equals(world),"conquest_identity");
                Installation installation=null;
                if(c.contains("architecture-revision")){
                    require(c.getInt("architecture-revision")==1 && RuinAdventure.create(id)!=null,
                            "unknown_architecture");
                    Room seal=null;
                    if(id.equals(RuinAdventure.VOTE_SITE)){
                        var extra=readRooms(c,false,"seal-room");
                        require(extra.size()==1 && rooms.size()==3 && rooms.get(1).enemies.size()==extra.getFirst().enemies.size(),
                                "invalid_dynasty_route");
                        seal=extra.getFirst();
                        Room normal=rooms.get(1),last=rooms.get(2);
                        require(seal.x==first.x && seal.y==normal.y && seal.z==last.z
                                && normal.z==first.z && normal.x==last.x && Math.abs(first.x-last.x)>=24
                                && Math.abs(first.z-last.z)>=24 && seal.radius==normal.radius && seal.spawnPoints.size()>=8
                                && seal.enemies.stream().anyMatch(mob->mob.type()==EntityType.SKELETON),
                                "invalid_seal_room");
                    }else require(!c.contains("seal-room"),"unexpected_seal_room");
                    var xs=rooms.stream().mapToInt(Room::x).summaryStatistics();
                    var ys=rooms.stream().mapToInt(Room::y).summaryStatistics();
                    var zs=rooms.stream().mapToInt(Room::z).summaryStatistics();
                    var path=RuinExitPath.read(c.get("exit-path",List.of()), xs.getMin()-24,ys.getMin(),zs.getMin()-24,
                            xs.getMax()+24,ys.getMax()+12,zs.getMax()+24);
                    installation=new Installation(1,seal,path);
                }else require(!c.contains("seal-room")&&!c.contains("exit-path"),"missing_architecture");
                Site s=new Site(id,name,expedition,c.getString("hint",""),Material.matchMaterial(c.getString("icon","STONE_BRICKS")),world,List.copyOf(rooms),emeralds,bonus,count,List.copyOf(entry),c.getBoolean("outdoor",false),floor,minimum,installation);
                if(!entry.isEmpty())require(s.contains(new Location(Bukkit.getWorld(world),entry.get(0),entry.get(1),entry.get(2))),"entry_outside_site");
                require(s.icon!=null&&s.icon.isItem(),"invalid_icon");
                for(Site prior:next.values())require(!prior.contains(first.center(Bukkit.getWorld(world)))&&!s.contains(prior.rooms.getFirst().center(Bukkit.getWorld(prior.world))),"overlapping_sites");
                next.put(id,s);
            }
            BeaconLayout newBeacon = null;
            try { newBeacon = readBeacon(next); }
            catch (Exception failure) { plugin.getLogger().warning("Lost Beacon chapter disabled: " + failure.getMessage()); }
            Map<String,BuildingAreas> areas=new LinkedHashMap<>();Map<String,DungeonEntrance> entrances=new LinkedHashMap<>();
            for(Site s:next.values()){
                World world=Bukkit.getWorld(s.world);List<ProtectionArea> pieces=new ArrayList<>();
                pieces.add(ProtectionArea.box("site_dungeon_"+s.id,"副本建筑·"+s.name,world,
                    s.rooms.stream().mapToInt(Room::x).min().orElseThrow()-24,s.rooms.stream().mapToInt(Room::y).min().orElseThrow()-8,s.rooms.stream().mapToInt(Room::z).min().orElseThrow()-24,
                    s.rooms.stream().mapToInt(Room::x).max().orElseThrow()+24,s.rooms.stream().mapToInt(Room::y).max().orElseThrow()+12,s.rooms.stream().mapToInt(Room::z).max().orElseThrow()+24));
                if (newBeacon != null && s.id.equals(BeaconExpedition.SITE)) {
                    List<Room> chapterRooms = newBeacon.site.rooms;
                    pieces.add(ProtectionArea.box("aincrad_lost_beacon", "失联信标·原图攻略", world,
                        chapterRooms.stream().mapToInt(Room::x).min().orElseThrow() - 24,
                        chapterRooms.stream().mapToInt(Room::y).min().orElseThrow() - 8,
                        chapterRooms.stream().mapToInt(Room::z).min().orElseThrow() - 24,
                        chapterRooms.stream().mapToInt(Room::x).max().orElseThrow() + 24,
                        chapterRooms.stream().mapToInt(Room::y).max().orElseThrow() + 12,
                        chapterRooms.stream().mapToInt(Room::z).max().orElseThrow() + 24));
                }
                var declared=defs.getConfigurationSection(s.id).getList("protection-boxes",List.of());require(declared.size()<=256,"protection_boxes_limit_256");
                List<int[]> declaredBounds=new ArrayList<>();for(Object raw:declared){
                    require(raw instanceof List<?> b&&b.size()==6,"invalid_protection_box");List<?> b=(List<?>)raw;int[] v=new int[6];
                    for(int i=0;i<6;i++){require(b.get(i) instanceof Number n&&n.doubleValue()==n.intValue(),"integer_protection_box_required");v[i]=((Number)b.get(i)).intValue();}
                    require(v[0]<=v[3]&&v[1]<=v[4]&&v[2]<=v[5]&&v[1]>=world.getMinHeight()&&v[4]<world.getMaxHeight(),"protection_box_bounds");
                    Room first=s.rooms.getFirst();require(Math.abs((long)v[0]-first.x)<=256&&Math.abs((long)v[3]-first.x)<=256&&Math.abs((long)v[2]-first.z)<=256&&Math.abs((long)v[5]-first.z)<=256,"protection_box_distance");
                    pieces.add(ProtectionArea.box("site_dungeon_"+s.id+"_building_"+pieces.size(),"副本建筑·"+s.name,world,v[0],v[1],v[2],v[3],v[4],v[5]));
                    declaredBounds.add(v);
                }
                var approach=defs.getConfigurationSection(s.id).getConfigurationSection("approach");
                if(approach!=null){
                    require(Set.of("entry","hint","station").containsAll(approach.getKeys(false)),"unknown_approach_field");Room first=s.rooms.getFirst();
                    var terminal=approach.getConfigurationSection("station");
                    require(terminal!=null||!approach.contains("station"),"invalid_station");
                    var entrance=DungeonEntrance.parse(approach.get("entry"),approach.getString("hint"),
                            terminal==null?null:terminal.getValues(false),world.getMinHeight(),world.getMaxHeight(),first.x,first.y,first.z);
                    require(entrance.protectedBy(declaredBounds),"approach_entry_unprotected");
                    if(entrance.station()!=null){
                        require(!s.entry.isEmpty()&&first.contains(point(world,s.entry))
                                &&!entrance.station().covers(s.entry),"station_missing_separate_upper_landing");
                        require(entrance.station().protectedBy(declaredBounds),"station_unprotected");
                    }
                    Location at=new Location(world,entrance.entry().get(0),entrance.entry().get(1),entrance.entry().get(2));
                    for(Site other:next.values())if(other!=s)require(!other.contains(at),"approach_inside_other_site");
                    entrances.put(s.id,entrance);
                }else require(!defs.getConfigurationSection(s.id).contains("approach"),"invalid_approach");
                var envelope=ProtectionArea.box("site_dungeon_"+s.id+"_envelope","副本建筑·"+s.name,world,
                    pieces.stream().mapToInt(ProtectionArea::minX).min().orElseThrow(),pieces.stream().mapToInt(ProtectionArea::minY).min().orElseThrow(),pieces.stream().mapToInt(ProtectionArea::minZ).min().orElseThrow(),
                    pieces.stream().mapToInt(ProtectionArea::maxX).max().orElseThrow(),pieces.stream().mapToInt(ProtectionArea::maxY).max().orElseThrow(),pieces.stream().mapToInt(ProtectionArea::maxZ).max().orElseThrow());
                areas.put(s.id,new BuildingAreas(envelope,List.copyOf(pieces)));
            }
            var musters=loadGroundMusters(next,areas);
            var exits=new LinkedHashMap<String,List<Integer>>();
            var clocks=new LinkedHashMap<String,SharedEncounter>();
            for(Site s:next.values()){
                boolean station=musters.containsKey(s.id)||entrances.containsKey(s.id)&&entrances.get(s.id).station()!=null;
                var section=defs.getConfigurationSection(s.id);
                var outside=section.contains("encounter-exit") ? section.getIntegerList("encounter-exit")
                        : station ? List.<Integer>of() : SharedEncounter.surveyedExit(s.id,s.world,s.entry);
                if(section.contains("encounter-exit"))require(!station&&outside.size()==3
                        &&section.getList("encounter-exit",List.of()).equals(outside),"invalid_encounter_exit:"+s.id);
                if(!outside.isEmpty()){
                    World w=Bukkit.getWorld(s.world);Room first=s.rooms.getFirst();
                    require(outside.get(1)>w.getMinHeight()&&outside.get(1)+1<w.getMaxHeight()
                            &&Math.abs((long)outside.get(0)-first.x)<=128&&Math.abs((long)outside.get(2)-first.z)<=128
                            &&s.rooms.stream().allMatch(room->Math.max(Math.abs(room.x-outside.get(0)),
                                Math.abs(room.z-outside.get(2)))>=room.radius+8),"unsafe_encounter_exit:"+s.id);
                    require(next.values().stream().noneMatch(other->other!=s&&other.contains(point(w,outside))),
                            "exit_inside_other_site:"+s.id);
                    exits.put(s.id,List.copyOf(outside));
                }
                if(SharedEncounter.open(authored(s),s.conquestFloor,newBeacon!=null&&s.id.equals(BeaconExpedition.SITE),
                        station||exits.containsKey(s.id)))clocks.put(s.id,new SharedEncounter());
            }
            sites=Collections.unmodifiableMap(next);protectionAreas=Collections.unmodifiableMap(areas);approaches=Collections.unmodifiableMap(entrances);
            groundMusters=Map.copyOf(musters);beaconLayout=newBeacon;fieldExits=Map.copyOf(exits);encounters.clear();encounters.putAll(clocks);ready=true;return "success";
        }catch(Exception e){plugin.getLogger().warning("Dungeon sites configuration retained: "+e.getMessage());return "invalid_configuration";}
    }
    private Map<String,GroundMuster> loadGroundMusters(Map<String,Site> definitions,Map<String,BuildingAreas> buildings) throws Exception {
        var file=new File(plugin.getDataFolder(),"dungeon-muster.yml");
        if(!file.isFile())return Map.of();
        var yaml=new YamlConfiguration();yaml.load(file);
        require(yaml.getKeys(false).equals(Set.of("schema-version","world","platforms"))&&yaml.getInt("schema-version")==1,"muster_schema");
        World world=Bukkit.getWorlds().getFirst();
        require(world.getEnvironment()==World.Environment.NORMAL&&world.getName().equals(yaml.getString("world")),"muster_requires_overworld");
        var platforms=yaml.getConfigurationSection("platforms");
        require(platforms!=null&&platforms.getKeys(false).equals(definitions.keySet()),"muster_requires_all_sites");
        Map<String,GroundMuster> result=new LinkedHashMap<>();
        for(Site site:definitions.values()){
            var row=platforms.getConfigurationSection(site.id);
            require(row!=null&&row.getKeys(false).equals(Set.of("entry","hint","station")),"muster_fields:"+site.id);
            var station=row.getConfigurationSection("station");require(station!=null,"muster_station:"+site.id);
            var stationValues=station.getValues(false);
            var facilities=station.getConfigurationSection("facilities");
            if(facilities!=null)stationValues.put("facilities",facilities.getValues(false));
            var route=DungeonEntrance.groundStation(row.get("entry"),row.getString("hint"),stationValues,world.getMinHeight(),world.getMaxHeight());
            var bounds=route.station().bounds();
            var area=ProtectionArea.box("site_muster_"+site.id,"地面集结·"+site.name,world,bounds.get(0),bounds.get(1),bounds.get(2),bounds.get(3),bounds.get(4),bounds.get(5));
            require(result.values().stream().noneMatch(other->WildRuinResets.overlaps(area,other.platform()))
                    &&buildings.values().stream().noneMatch(building->building.pieces.stream().anyMatch(piece->WildRuinResets.overlaps(area,piece))),"muster_overlaps:"+site.id);
            result.put(site.id,new GroundMuster(route,area));
        }
        return result;
    }
    void admin(CommandSender sender,String action){
        if(action.equals("reload"))sender.sendMessage("MC_SITE_DUNGEON_ADMIN status="+reload());
        audit(sender);
    }
    void audit(CommandSender sender){
        sender.sendMessage("MC_AGENT_STATE_STORAGE "+JSON.toJson(DurableConfigStore.audit(plugin)));
        sender.sendMessage("MC_SITE_DUNGEON_AUDIT ready="+ready+" sites="+sites.size()+" activeRuns="+runs.size()+" trackedMobs="+runs.values().stream().mapToInt(r->r.mobs.size()).sum()+" globalMobLimit="+GLOBAL_MOBS+" trackedProjectiles="+shots.size()+" projectileLimit=128");
        sender.sendMessage("MC_OUTDOOR_CAMP buildings="+campOutpost.buildings()+" chest="+campOutpost.chestPoint()+" freshEnemies=12 rescueRequired=false");
        for(Site s:sites.values()){Run r=runs.get(s.id);sender.sendMessage("MC_SITE_DUNGEON_SITE id="+s.id+" rooms="+(r==null?campArena(s):r.site).rooms.size()+" active="+(r!=null)+" stage="+(r==null?0:r.stage+1)+" phase="+(r==null?"idle":r.phase)+" party="+(r==null?0:r.party.size()));}
        for(Run r:runs.values())for(UUID id:r.mobs.keySet()){Entity e=Bukkit.getEntity(id);if(e instanceof Mob m)sender.sendMessage("MC_SITE_DUNGEON_MOB site="+r.site.id+" id="+id+" type="+m.getType()+" health="+m.getHealth()+" target="+(m.getTarget()==null?"none":m.getTarget().getUniqueId())+" x="+m.getLocation().getBlockX()+" y="+m.getLocation().getBlockY()+" z="+m.getLocation().getBlockZ());}
    }
    private String[] localCampCommand(Player p,String[] raw){
        if(raw.length<2||!Set.of("start","join","claim","info","menu").contains(raw[1]))return raw;
        boolean difficulty=raw[1].equals("start")&&raw.length>2&&Set.of("normal","adventure","apocalypse").contains(raw[2]);
        if(raw.length>2&&!raw[2].startsWith("--")&&!difficulty)return raw;
        var local=sites.values().stream().map(SiteDungeonManager::encounterArena)
            .filter(site->(wildCamp(site)||sameArena(site))&&site.contains(p.getLocation())&&site.rooms.getFirst().contains(p.getLocation())).toList();
        if(local.size()!=1)return raw;
        String[] resolved=new String[raw.length+1];System.arraycopy(raw,0,resolved,0,2);
        resolved[2]=local.getFirst().id;System.arraycopy(raw,2,resolved,3,raw.length-2);return resolved;
    }
    void command(Player p,String[] raw){
        if(Arrays.stream(raw).anyMatch(word->word.equals("--help")||word.equals("-h"))){AgentCliCatalog.commandHelp(p,raw);return;}
        raw=localCampCommand(p,raw);
        DungeonAdvice.Request request;
        try{request=DungeonAdvice.parse(raw);}catch(IllegalArgumentException e){
            String next=e instanceof DungeonAdvice.Usage usage?usage.nextCommand:"/mycli dungeon --help";
            JsonObject out=JsonParser.parseString(JSON.toJson(Map.of("schemaVersion",1,"success",false,"changed",false,"reason","INVALID_ARGUMENT","errorMessage",e.getMessage(),"retryable",false,"nextCommand",next))).getAsJsonObject();
            plugin.cliRecovery().enrich(p,raw,out);
            if(Arrays.asList(raw).contains("--json"))p.sendMessage("MC_SITE_DUNGEON_RESULT "+out);
            else {p.sendMessage("[地下城] 未执行（INVALID_ARGUMENT）："+e.getMessage());plugin.cliRecovery().plain(out,p);}return;
        }
        format(request.json(),request.verbose(),()->execute(p,request.args(),request.page(),request.confirmation()));
    }
    private void format(boolean json,boolean verbose,Runnable work){
        boolean beforeJson=jsonOutput.get(),beforeVerbose=verboseOutput.get();jsonOutput.set(json);verboseOutput.set(verbose);
        try{work.run();}finally{jsonOutput.set(beforeJson);verboseOutput.set(beforeVerbose);}
    }
    private void execute(Player p,String[] args,int page,String confirmation){
        String action=args.length>1?args[1].toLowerCase(Locale.ROOT):"list",id=args.length>2?args[2]:"";
        if(verboseOutput.get()&&!jsonOutput.get()&&Set.of("list","info","status").contains(action))p.sendMessage("[提示] dungeon为真实遗迹；arena为练习塔。逐室清怪后就地登记奖励，可领取到个人箱。");
        try{
            require(ready,"configuration_unavailable");
            switch(action){
                case "list"->listing(p,page);
                case "menu"->open(p,id);
                case "info"->info(p,requiredSiteView(id));
                case "travel"->travel(p,site(id));
                case "start"->{Site scene=requiredSiteView(id);if(args.length<=3&&(wildCamp(scene)||sameArena(scene)))openDifficulty(p,scene);else start(p,scene,Mode.parse(args.length>3?args[3]:"normal"),confirmation);}
                case "enter"->stationPassage(p,site(id),false,false,confirmation);
                case "exit"->stationPassage(p,site(id),true);
                case "join"->{
                    if(args.length==5)joinCompanion(p,site(id),args[3],UUID.fromString(args[4]));
                    else join(p,site(id),confirmation);
                }
                case "status"->status(p,id);
                case "choose"->{if(args.length==4)chooseRoute(p,args[2],args[3]);else chooseBeacon(p,args[2]);}
                case "resume"->resumePlayer(p);
                case "rejoin"->rejoin(p,id,args[3]);
                case "leave"->leave(p);
                case "claim"->claim(p,id);
                default->throw new IllegalArgumentException("use_list_info_travel_enter_exit_start_join_status_resume_leave_claim_menu");
            }
        }catch(IllegalArgumentException e){
            if (action.equals("choose")) beaconResult(p, id, false, false, e.getMessage());
            else if(action.equals("rejoin"))rejoinResult(p,id,args[3],e.getMessage(),null);
            else if(action.equals("join")&&args.length==5){
                Map<String,Object> detail=new LinkedHashMap<>(Map.of("run",args[3],"actorUuid",p.getUniqueId().toString(),
                        "partnerUuid",args[4],"changed",false));
                if("equipment_required".equals(e.getMessage()))detail.put("missingEquipment",DungeonLoadout.missing(p));
                result(p,action,id,e.getMessage(),detail);
            }
            else if("site_busy".equals(e.getMessage())){
                Run busy=runs.get(id);
                Map<String,Object> detail=busy==null?Map.of():occupancyInfo(busy,System.currentTimeMillis());
                result(p,action,id,e.getMessage(),detail);
            }
            else result(p,action,id,e.getMessage());
        }
    }
    private void listing(Player p,int page){
        int first=(page-1)*7;var rows=new ArrayList<>(sites.values());require(first<rows.size()||first==0,"page_out_of_range");
        List<Map<String,Object>> items=new ArrayList<>();
        for(Site defined:rows.subList(Math.min(first,rows.size()),Math.min(first+7,rows.size()))){
            Site s = siteView(defined.id);
            var prep=DungeonAdvice.preparation(s.id,s.minimumLevel);
            if(jsonOutput.get())items.add(Map.of("id",s.id,"name",s.name,"active",runs.containsKey(s.id),"startPolicy",shared(s)?"walk_in":wildCamp(s)||sameArena(s)?"enter_choose_difficulty_once":"manual","reopensInMs",cooldown(s,System.currentTimeMillis()),"state",advice(p,s.id).get("state"),"recommendedLevel",prep.recommendedLevel(),"normalStars",prep.stars(),"nextCommand","/mycli dungeon info "+s.id));
            else send(p,"MC_SITE_DUNGEON_ITEM",Map.of("id",s.id,"name",s.name,"rooms",s.rooms.size(),"active",runs.containsKey(s.id),"expedition",s.expedition));
        }
        Map<String,Object> summary=new LinkedHashMap<>();summary.put("total",sites.size());summary.put("page",page);summary.put("pages",Math.max(1,(sites.size()+6)/7));summary.put("partyLimit",PARTY_LIMIT);summary.put("parallelSites",true);
        summary.put("startPolicy", "per_site");
        if(!jsonOutput.get())p.sendMessage("§7开放遗迹到首室可主动开场，无需等随机集结。先查 /mycli dungeon info 地点ID 核对路线与准入。");
        if(jsonOutput.get())summary.put("items",items);
        if(first+7<rows.size())summary.put("nextCommand","/mycli dungeon list --page "+(page+1));
        send(p,"MC_SITE_DUNGEON_LIST",summary);
    }
    // Discover the authoritative SITE_CLEAR step, including an accepted frozen version.
    // An offered template never overrides a player's current contract or its exam gate.
    private TaskMarketManager.Task commission(Player p,String site) {
        var market=plugin.taskMarket();
        if(market==null||plugin.guild()==null)return null;
        var active=market.frozen(p);
        if(matchesCommission(active,site))return active;
        for(var task:market.offers())if(matchesCommission(task,site)){
            var visible=market.find(p,task.id());
            if(matchesCommission(visible,site))return visible;
        }
        return null;
    }
    private static boolean matchesCommission(TaskMarketManager.Task task,String site) {
        return task!=null && !task.project() && task.steps().stream().anyMatch(step ->
                step.goal()==GuildManager.Goal.SITE_CLEAR&&site.equals(step.site()));
    }
    private String commissionState(Player p,TaskMarketManager.Task task) {
        var active=plugin.taskMarket().frozen(p);
        if(active!=null&&active.id().equals(task.id()))return "in_progress";
        return plugin.guild().acceptanceReason(p,task.id());
    }
    private void addCommission(Player p,Site s,Map<String,Object> view) {
        var task=commission(p,s.id);
        if(task==null)return;
        view.put("contractId",task.id());
        view.put("contractState",commissionState(p,task));
        view.put("contractInfo","/mycli tasks info "+task.id()+" --json");
    }
    private void commissionMenu(Player p,Inventory inv,Map<Integer,String> choices,String id) {
        var task=commission(p,id);
        if(task==null)return;
        String state=commissionState(p,task);
        inv.setItem(36,icon(Material.PAPER,"§6公会 · "+task.title(),
            state.equals("exam_contract_incompatible")?"考试进行中，当前不能兼接":TaskRouteCatalog.stateText(state),
            "点击查看本人条件与交付步骤。","需要另行接单，清场不会替你提交。"));
        choices.put(36,"commission:"+task.id());
    }
    private void finishStory(Run r,Player player) {
        var a=r.adventure;
        if(a==null||!rewardEligible(r,player.getUniqueId()))return;
        player.sendMessage("§e【遗迹手记】"+a.ending());
        var task=commission(player,r.site.id);
        if(task!=null&&commissionState(player,task).equals("in_progress")){
            var current=plugin.taskMarket().active(player);
            if(current!=null)player.sendMessage("§6【本人委托】"+current.title()+"。从任务中心核对清场、提交和剩余条件。");
        }
        if(!a.voting()||!RuinAdventure.ROUTES.contains(a.route())
                ||!r.roomAttendance.getOrDefault(r.stages()-1,Set.of()).contains(player.getUniqueId())
                ||ResidentCli.isResident(player.getUniqueId()))return;
        try {
            RuinStory.remember(player,a.route());
        } catch (ReflectiveOperationException|RuntimeException|LinkageError e) {
            plugin.getLogger().log(java.util.logging.Level.WARNING,"Optional ruin dialogue unavailable; original result retained",e);
        }
    }


    private boolean routeOpen(Player p, Run r) {
        return r!=null && r.adventure!=null && r.adventure.voting() && r.stage==0
                && r.party.contains(p.getUniqueId()) && !r.absent.contains(p.getUniqueId())
                && playing(p) && !roomVisitor(p) && !plugin.isDowned(p)
                && !r.storageFault && r.fault.isEmpty() && r.pausedAt==0
                && (r.phase.equals("muster") || r.phase.equals("moving") || r.phase.equals("fighting")&&!r.mobs.isEmpty())
                && p.getWorld()==Bukkit.getWorld(r.site.world) && r.room().contains(p.getLocation());
    }
    private void chooseRoute(Player p, String option, String run) {
        Run r=own(p);
        String site=RuinAdventure.VOTE_SITE;
        if(r==null||!r.id.equals(run)||!routeOpen(p,r)){
            result(p,"choose",site,"route_closed",Map.of("message","仅本场成员可在首室清场前投票，请在镜湖码头查看当前场次。"));
            return;
        }
        UUID actor=p.getUniqueId();
        String answer=r.adventure.vote(actor,option);
        if(answer.equals("recorded")){
            try { persist(); }
            catch(RuntimeException failure){
                r.adventure.undoVote(actor);
                plugin.getLogger().log(java.util.logging.Level.WARNING,"Could not save route ballot",failure);
                result(p,"choose",site,"data_unavailable",Map.of("message","保存未确认，请先查询本场进度。"));
                return;
            }
        }
        boolean ok=answer.equals("recorded")||answer.equals("unchanged");
        result(p,"choose",site,ok?"success":answer,Map.of("run",r.id,"ballot",answer,
                "message",(ok?"已记录，清场时结票。":"每人一票，已保留原选择。")+RuinAdventure.routeLabel(r.adventure.voteOf(actor)),
                "adventure",r.adventure.view(r.stage,r.id,actor,r.party,false)));
    }
    private void adventureMenu(Player p, Inventory inv, Map<Integer,String> choices, String id, Run r) {
        boolean mine=r!=null&&r.party.contains(p.getUniqueId());
        var a=mine?r.adventure:site(id).adventure();
        if(a==null)return;
        boolean active=mine&&r.stage==0;
        String hint=mine&&r.stage>0&&!a.voting()&&!a.won()?"选做已结束，继续清场":a.step();
        inv.setItem(40,icon(Material.WRITABLE_BOOK,"§6首室选做 · "+a.trial.title,
                hint,a.benefit(),"没有完成也可正常通关。","精英提示 · "+a.trial.tactic));
        if(mine&&a.atBridge(r.stage))inv.setItem(40,icon(Material.FILLED_MAP,"§6黄金甬桥 · 选做",a.bridgeStep(),"双闸或验印完成后，末室敌人额外迟缓 3 秒。"));
        if(a.voting()&&!mine){
            inv.setItem(44,icon(Material.WRITTEN_BOOK,"§b小满 · 镜湖的两份路书","听行前介绍、查交纸步骤或重读结语。","不接单，不交卷。"));
            choices.put(44,"story:mentor");
        }
        if(!a.voting()||!active)return;
        boolean can=routeOpen(p,r)&&a.voteOf(p.getUniqueId()).isEmpty();
        for(String choice:RuinAdventure.ROUTES){
            int slot=choice.equals("escort")?38:42;
            inv.setItem(slot,icon(slot==38?Material.OAK_BOAT:Material.CLOCK,"§e"+RuinAdventure.routeLabel(choice),
                    can?"点击投票，首室清场时结票":a.voteOf(p.getUniqueId()).isEmpty()?"请在首室清场前到场投票":"已投 · "+RuinAdventure.routeLabel(a.voteOf(p.getUniqueId())),
                    a.benefit()));
            if(can)choices.put(slot,"ballot:"+choice+":"+r.id);
        }
    }
    private void adventureTick(Run r, List<Player> players){
        var a=r.adventure;
        if(a==null||r.mobs.isEmpty())return;
        if(r.stage==0 && a.needsCart() && mineLayout(r.site)){
            long now=System.currentTimeMillis();
            Room room=r.room();
            for(Player p:players){
                if(!liftCart.available(r.id,now))break;
                var at=p.getLocation();
                if(!r.party.contains(p.getUniqueId())||r.absent.contains(p.getUniqueId())||roomVisitor(p)
                        ||plugin.isDowned(p)||!p.isOnGround()||!room.contains(at)||!r.site.contains(at))continue;
                int dir=RuinLiftCart.switchAt(at.getBlockX()-room.x,at.getBlockY()-room.y,at.getBlockZ()-room.z);
                if(dir==0)continue;
                liftCart.depart(r.id,p.getWorld(),room.x,room.y,room.z,dir,now,
                        ()->runs.get(r.site.id)==r && r.stage==0 && r.phase.equals("fighting") && !r.storageFault
                                && !r.mobs.isEmpty() && r.pausedAt==0 && !r.invalid && r.fault.isEmpty(),
                        status->{
                    if(status.equals("moving"))tell(r,"§6【试车】矿车已从"+(dir>0?"西闸向东":"东闸向西")+"发出，等对侧亮灯。");
                    else if(status.equals("arrived")){
                        boolean completed=a.arrived();
                        tell(r,"§a【试车】矿车已到对侧。"+a.step());
                        if(completed)applyAdventure(r);
                    }else tell(r,"§e【试车】轨道暂不可用，五秒后可重试，也可直接沿东阶清场。");
                });
                break;
            }
        }
        boolean crossing=a.atBridge(r.stage);
        if(crossing?a.bridge():a.voting()||a.won()||r.stage!=0)return;
        Room center=r.room();
        List<RuinAdventure.Step> steps=new ArrayList<>();
        for(Player p:players){
            Location at=p.getLocation();
            if(!center.contains(at)||plugin.isDowned(p)||roomVisitor(p)||r.absent.contains(p.getUniqueId()))continue;
            boolean close=false;
            if(a.trial==RuinAdventure.Trial.DUEL)for(var e:r.mobs.entrySet()){
                if(e.getValue().type()==EntityType.HUSK && Bukkit.getEntity(e.getKey()) instanceof Mob mob
                        && mob.getWorld()==p.getWorld() && !mob.isDead() && at.distanceSquared(mob.getLocation())<=4){close=true;break;}
            }
            steps.add(new RuinAdventure.Step(at.getBlockX()-center.x,at.getBlockZ()-center.z,p.isSneaking(),close));
            if(!ResidentCli.isResident(p.getUniqueId()))
                p.spawnParticle(Particle.END_ROD,center.center(p.getWorld()).add(0,.5,0),3,.15,.15,.15,.005);
        }
        if(crossing){
            String before=a.bridgeStep();
            a.bridgeTick(steps);
            if(!before.equals(a.bridgeStep()))tell(r,"§e【黄金甬桥】"+a.bridgeStep());
            return;
        }
        String before=a.step();
        if(a.tick(steps))applyAdventure(r);
        else if(!a.step().equals(before))tell(r,"§e【"+a.trial.title+"】"+a.step());
    }
    private void adventureDeath(Run r,DungeonWaveCatalog.Enemy defeated){
        var a=r.adventure;
        if(a==null||defeated==null||!r.phase.equals("fighting")
                ||!r.fault.isEmpty()||r.pausedAt>0||r.invalid)return;
        if(a.atBridge(r.stage)){
            String before=a.bridgeStep();
            a.bridgeDefeat(defeated.type().name());
            if(!before.equals(a.bridgeStep()))tell(r,"§e【黄金甬桥】"+a.bridgeStep());
            return;
        }
        if(a.voting()||r.stage!=0)return;
        String before=a.step();
        if(a.defeat(defeated.type().name(),r.mobs.values().stream().anyMatch(e->e.type()==EntityType.MAGMA_CUBE)))
            applyAdventure(r);
        else if(!before.equals(a.step()))tell(r,"§e【"+a.trial.title+"】"+a.step());
    }
    private void adventureSpawn(Run r){
        var a=r.adventure;
        if(a==null)return;
        if(r.stage==0){
            a.beginAttempt();
            tell(r,"§e【首室选做 · "+a.trial.title+"】"+a.step()+"。"+a.benefit()+"。"
                +(a.voting()?"打开本处地下城菜单投票。":"光点标出厅心。")+"不影响通关。");
        }else if(r.echo==null||r.echo.wave==0){
            applyAdventure(r,a.boon(r.stage));
            if(a.atBridge(r.stage)){
                a.startBridge();
                tell(r,"§e【黄金甬桥 · 选做】"+a.bridgeStep()+"。达成后末室敌人额外迟缓 3 秒。");
            }else if(r.stage==2&&a.bridge())applyAdventure(r,RuinAdventure.Boon.STAGGER);
        }
        if(r.stage==r.stages()-1&&r.mode!=Mode.NORMAL)tell(r,"§6【精英提示】"+a.trial.tactic);
    }
    private void applyAdventure(Run r){applyAdventure(r,r.adventure.boon(r.stage));}
    private void applyAdventure(Run r,RuinAdventure.Boon boon){
        if(boon==RuinAdventure.Boon.NONE)return;
        int affected=0;
        for(UUID id:r.mobs.keySet()){
            if(!(Bukkit.getEntity(id) instanceof Mob mob)||!mob.isValid()||mob.isDead()
                    ||mob.getWorld()!=Bukkit.getWorld(r.site.world)||!r.room().contains(mob.getLocation()))continue;
            boolean applied=switch(boon){
                case REVEAL -> debuff(mob,org.bukkit.potion.PotionEffectType.GLOWING,200,0);
                case BRAKE -> debuff(mob,org.bukkit.potion.PotionEffectType.SLOWNESS,100,1);
                case STAGGER -> debuff(mob,org.bukkit.potion.PotionEffectType.SLOWNESS,60,3);
                case DISARM -> debuff(mob,org.bukkit.potion.PotionEffectType.WEAKNESS,160,0);
                case BLIGHT -> debuff(mob,org.bukkit.potion.PotionEffectType.WEAKNESS,120,0)
                        | debuff(mob,org.bukkit.potion.PotionEffectType.GLOWING,120,0);
                default -> false;
            };
            if(applied)affected++;
        }
        tell(r,"§a【"+r.adventure.trial.title+"】"+(affected==0?"已达成，本次未影响敌人。":affected+" 名标记敌人"+boon.description+"。"));
    }
    private static boolean debuff(Mob mob, org.bukkit.potion.PotionEffectType type,int ticks,int level){
        return !mob.hasPotionEffect(type)&&mob.addPotionEffect(new org.bukkit.potion.PotionEffect(type,ticks,level,false,true));
    }


    private void info(Player p,Site s){
        Room first=s.rooms.getFirst();
        Map<String,Object> detail=new LinkedHashMap<>(Map.of("id",s.id,"name",s.name,"world",s.world,"start",List.of(first.x,first.y,first.z),"rooms",s.rooms.stream().map(r->Map.of("name",r.name,"center",List.of(r.x,r.y,r.z),"radius",r.radius,"enemies",r.enemies.size())).toList(),"hint",s.hint,"dailyRewardPerSite",1,"approachMana",8,"lifecycleRules",Map.of("timeLimitSeconds",TIMEOUT_MS/1000,"rescueScope","current_run_and_site","exitPolicy",autoExit(s)?exitPolicy(s):"standing_stay_downed_recover","instruction",autoExit(s)
                ?"仅本场参战者在有效场内可获救援。通关后在房间内等待 30 秒可自动回集结地，也能立即免费回程。"
                :"仅本场参战者在有效场内可获救援。超时、结束或退出后失效，请及时撤离。")));
        var expedition=DungeonExpeditions.site(s.expedition);
        var preview=s.adventure();
        if(s.installation!=null){
            detail.put("architectureRevision",s.installation.revision);
            var seal=s.installation.sealRoom;
            if(seal!=null)detail.put("alternateRoom",Map.of("route","seal","stage",2,"name",seal.name,
                "center",List.of(seal.x,seal.y,seal.z),"hint",seal.hint,"enemies",seal.enemies.size()));
            if(mineLayout(s))detail.put("oreShuttle",RuinLiftCart.switches(first.x,first.y,first.z));
        }
        if(preview!=null){
            var summary=preview.view(0,null,p.getUniqueId(),Set.of(),false);
            addCommission(p,s,summary);detail.put("adventure",summary);
        }
        detail.put("hint",routeHint(s));
        detail.put("roomHints",s.rooms.stream().map(Room::hint).toList());
        var arrival=DungeonArrival.describe(entryWorld(s).getName(),entry(s),expedition==null?null:expedition.approachX(),expedition==null?null:expedition.approachZ());
        if(expedition!=null){
            arrival.put("expeditionApproach",Map.of("world",s.world,"x",expedition.approachX(),"z",expedition.approachZ(),"command","/mycli guild travel "+s.expedition));
        }
        if(approach(s)!=null){arrival.put("entranceScope","navigation_only");arrival.put("buildingProtected",true);arrival.put("startRequiresFirstRoom",!wildCamp(s));}
        if(wildCamp(s)){arrival.put("instruction","进入营地一次选择普通、冒险或末日开打；清完12名敌人后打开外哨战利品宝箱拿奖励。不用报名或救人。");detail.put("rewardChest",campOutpost.chestPoint());}
        if(station(s)!=null){
            arrival.put("station",stationGuide(s));
            arrival.put("instruction",routeHint(s));
            returnGuidance(arrival,s,p);
            if(groupStation(s)){
                arrival.put("platformGroup",true);
                arrival.put("autoReturnSeconds",RETURN_DELAY_MS/1000);
            }
        }
        if(authored(s))detail.put("formation",first.formation);
        if(!priority(s).isBlank())detail.put("guard",Map.of("target",priority(s),"bossDamageReduction",0.25));
        if(BOSS_SKILLS.containsKey(s.id)&&plugin.dungeonEnemyMoves().enabled()){
            var boss=BOSS_SKILLS.get(s.id);
            detail.put("bossTactic",Map.of("name",boss.name(),"move",boss.move().id,"counter",boss.move().response));
        }
        if(sameArena(s)){arrival.put("instruction",s.hint);detail.put("hint",s.hint);detail.put("encounterType","same_arena_waves");}
        if(shared(s)){
            arrival.put("instruction",fieldHint(s));arrival.put("autoReturnSeconds",RETURN_DELAY_MS/1000);
            arrival.put("returnPosition",exitPosition(s));arrival.put("returnWorld",entryWorld(s).getName());
        }
        detail.put("arrival",arrival);
        var relic=DungeonRelics.at(s.id);
        if(relic!=null){
            detail.put("relic",relic.preview(s.world,relicClaimed(p.getUniqueId(),s.id),pendingRelic(p.getUniqueId(),s.id)!=null));
            detail.put("collection",relicCollection(p.getUniqueId()));
        }
        if(echoAvailable(s)){
            var modes=Arrays.stream(Mode.values()).map(mode->Map.of("mode",mode.id,
                "emeralds",s.emeralds*mode.reward,"item",s.bonus.name(),"count",s.bonusCount*mode.reward,
                "bossMove",EchoCitadel.wave(2,1,mode.id,List.of()).move().name)).toList();
            detail.put("encounter",Map.of("wavesByRoom",List.of(1,2,2),"rewards",modes,
                "claim","/mycli dungeon claim "+s.id,"stash","/mycli arena stash",
                "instruction","前庭热身 → 卫所侧翼援军 → 投影与执政官两阶段。按房间结算参战，通关原地领取。"));
        }
        send(p,"MC_SITE_DUNGEON_INFO",detail);
        if(!jsonOutput.get())p.sendMessage("[抵达] "+arrival.get("instruction"));
        if(echoAvailable(s)&&!jsonOutput.get())p.sendMessage("§d【回响城】前庭一波、卫所两波、末室投影和本体。普通躲紫色圆圈，冒险横移出光带；掉落一次/日，通关原地领到个人箱。");
        if(!jsonOutput.get()&&relic!=null&&!wildCamp(s)&&!sameArena(s))
            p.sendMessage("§6【入口】"+relic.x()+", "+relic.y()+", "+relic.z()+" 石钮 · "+relic.tactic()
                    +" §d秘宝："+relic.name()+"，首次登记终室参战并通关后可领。");
        if(verboseOutput.get()&&!jsonOutput.get())p.sendMessage("[路线] "+routeHint(s)+"；逐室清怪，通关后直接领取个人奖励。普通/冒险/末日的生命倍率为1/1.5/2.1，伤害倍率为1/1.25/1.6；进入遗迹自动同队，可中途加入和离开。");
    }
    private void travel(Player p,Site s){
        checkEntrance(s);
        require(own(p)==null,"already_in_site_dungeon");
        require(playing(p)&&!plugin.dungeonParticipant(p)&&!plugin.pvpParticipant(p),"already_in_activity_or_not_survival");
        List<Integer> destination=entry(s);if(destination.isEmpty()){
            boolean requestedJson=jsonOutput.get(),requestedVerbose=verboseOutput.get();
            new DungeonExpeditions(plugin).travel(p,s.expedition,outcome->format(requestedJson,requestedVerbose,()->{
                if(outcome.reason().equals("loading"))return;
                String reason=outcome.success()?"success":switch(outcome.reason()){
                    case "chunk_unavailable","world_unavailable","timeout"->"entry_unavailable";
                    case "unsafe_landing","unsafe_height","world_border"->"entry_blocked";
                    case "moved","in_activity","spectator","dead","spectator_or_dead","point_changed"->"player_state_changed";
                    case "teleport_rejected","protected_entry","protected_exit","protection_unavailable"->"travel_denied";
                    default->outcome.reason();
                };
                result(p,"travel",s.id,reason);
            }));return;
        }
        World w=entryWorld(s);int x=destination.get(0),y=destination.get(1),z=destination.get(2);
        require(w.isChunkGenerated(x>>4,z>>4),"entry_not_generated");Location origin=p.getLocation().clone();
        boolean requestedJson=jsonOutput.get(),requestedVerbose=verboseOutput.get();
        ExistingChunkAccess.load(plugin,w,x>>4,z>>4).whenComplete((chunk,error)->Bukkit.getScheduler().runTask(plugin,()->format(requestedJson,requestedVerbose,()->{
            if(!p.isOnline())return;
            if(error!=null||chunk==null){result(p,"travel",s.id,"entry_unavailable");return;}
            if(!playing(p)||own(p)!=null||plugin.dungeonParticipant(p)||plugin.pvpParticipant(p)||p.getWorld()!=origin.getWorld()||p.getLocation().distanceSquared(origin)>4){result(p,"travel",s.id,"player_state_changed");return;}
            Location landing=null;
            for(int dx=-2;dx<=2&&landing==null;dx++)for(int dz=-2;dz<=2;dz++){
                int px=x+dx,pz=z+dz;if(!w.isChunkLoaded(px>>4,pz>>4))continue;
                Location at=new Location(w,px+.5,y,pz+.5);
                if(protectedApproachLanding(s,at)&&AgentFriendPlugin.safeLanding(w.getBlockAt(px,y,pz))&&w.getNearbyEntities(at,.7,1,.7).isEmpty()){landing=at;break;}
            }
            if(landing==null){result(p,"travel",s.id,"entry_blocked");return;}
            if(shared(s)){
                String block=gate(s,System.currentTimeMillis());
                if(!block.isEmpty()){result(p,"travel",s.id,block);return;}
            }
            if(plugin.travelMagic().teleport(p,landing,"dungeon:"+s.id,"遗迹入口传送术",TravelMagic.DISTANT_MANA)){
                if(station(s)!=null){
                    Location actual=p.getLocation();
                    result(p,"travel",s.id,"success",Map.of("position",List.of(actual.getBlockX(),actual.getBlockY(),actual.getBlockZ()),"station",stationGuide(s)));
                    p.sendMessage("§6"+routeHint(s));
                    highlight(p,point(w,station(s).button()).add(0,.5,0));
                    return;
                }
                result(p,"travel",s.id,"success");
                if(shared(s)){highlightEntrance(p,s);p.sendMessage("§6"+fieldHint(s));return;}
                if (s.id.equals(BlackBannerCamp.SITE) && surveyedCamp() != null) {
                    p.sendMessage("§6已到黑旗林营外哨。用「使用」打开入口路牌，选择开始清剿，守卫在集结倒计时后出现。");
                } else {
                    highlightEntrance(p,s);
                    var relic=DungeonRelics.at(s.id);
                    if (s.id.equals("sunken_dynasty") && s.rooms.getFirst().x == -259 && s.rooms.getFirst().z == 386) {
                        p.sendMessage("§6已到镜湖码头。在海晶灯上的石钮（-263,63,384）选挑战。"
                                + (s.installation==null ? "清敌后沿金色标线过桥。" : "首室清场前投票。护送走东门蓝灯，封印走北门金灯。"));
                    } else p.sendMessage(relic==null ? "§6已到"+label(s)+"入口，站到首室后选择难度。"
                            : "§6已到"+s.name+"。找发光路牌和石钮，按使用键打开挑战菜单。");
                }
            }
            else result(p,"travel",s.id,"travel_denied");
        })));
    }

    private void openRejoinWindow(Run r,long now){
        if(r.rejoin!=null&&r.rejoin.permits().deadline()>now)return;
        if(!r.fault.isEmpty()||r.phase.equals("returning")||r.phase.equals("retrying"))return;
        Set<UUID> members=new LinkedHashSet<>(r.absent);
        members.addAll(r.party);
        members.removeAll(r.declined);
        long deadline=DungeonReturnWindow.deadline(r.pausedAt,r.started,r.faultPausedMillis,REJOIN_MS,TIMEOUT_MS);
        Location point=checkpoint(r);
        if(!rejoinArea(r,point))point=r.site.rooms.getFirst().center(Bukkit.getWorld(r.site.world));
        if(deadline>now&&!members.isEmpty()&&rejoinArea(r,point))
            r.rejoin=new RejoinWindow(new DungeonReturnWindow(deadline,members),point);
    }

    private void removeRejoinPermit(Run r,UUID id){
        if(r.rejoin!=null&&r.rejoin.permits().members().contains(id))
            r.rejoin=new RejoinWindow(r.rejoin.permits().without(id),r.rejoin.checkpoint());
    }

    private String rejoinProblem(Player p,Run r,long now){
        UUID id=p.getUniqueId();
        if(r.rejoin==null||!r.rejoin.permits().members().contains(id)||r.declined.contains(id))return "rejoin_unavailable";
        if(!r.rejoin.permits().allows(id,now))return "rejoin_expired";
        if(r.invalid||!r.fault.isEmpty()||r.phase.equals("returning")||r.phase.equals("retrying"))return "rejoin_unavailable";
        if(!playing(p)||roomVisitor(p)||plugin.isDowned(p)||p.isInsideVehicle()||p.isFlying()||p.isGliding())
            return "rejoin_actor_unavailable";
        Run other=own(p);
        DungeonManager trial=plugin.dungeon();
        if((other!=null&&other!=r)||(trial!=null&&trial.isParticipant(p))||plugin.pvpParticipant(p))
            return "already_in_activity_or_not_survival";
        if(r.site.contains(p.getLocation())&&!atStation(r.site,p.getLocation()))return "already_at_site";
        if(!r.party.contains(id)&&r.party.size()>=PARTY_LIMIT)return "party_full";
        return "";
    }

    private boolean rejoinArea(Run r,Location at){
        return r.site.contains(at)&&!atStation(r.site,at)&&!belowEncounter(r.site,at)
                &&(sameArena(r.site)||wildCamp(r.site)||r.stages()==1||!bossRoom(r,at));
    }

    private Run returnRun(Player p){
        Run result=null;
        for(Run r:runs.values())if(rejoinProblem(p,r,System.currentTimeMillis()).isEmpty()){
            if(result!=null)return null;
            result=r;
        }
        return result;
    }

    private boolean regionTravelAllowed(Player p,Location at,StateFlag flag){
        try{
            var query=WorldGuard.getInstance().getPlatform().getRegionContainer().createQuery();
            return query.testState(BukkitAdapter.adapt(at),WorldGuardPlugin.inst().wrapPlayer(p),flag);
        }catch(RuntimeException|LinkageError unavailable){return false;}
    }

    private boolean passageAllowed(Player p,Location to){
        if(ResidentCli.isResident(p.getUniqueId()))return ResidentTravelAccess.allowed(p.getUniqueId(),
                to.getWorld().getUID(),to.getX(),to.getY(),to.getZ());
        return regionTravelAllowed(p,p.getLocation(),Flags.EXIT)&&regionTravelAllowed(p,to,Flags.ENTRY);
    }

    private void rejoin(Player p,String siteId,String runId){
        Run run=runs.get(siteId);UUID id=p.getUniqueId();
        require(run!=null&&run.id.equals(runId),"rejoin_unavailable");
        require(!Boolean.TRUE.equals(DurableConfigStore.audit(plugin).get("commitUnknown")),"data_unavailable");
        String problem=rejoinProblem(p,run,System.currentTimeMillis());require(problem.isEmpty(),problem);
        PendingRejoin outstanding=pendingRejoins.get(id);
        if(outstanding!=null&&outstanding.run()==run){
            rejoinResult(p,siteId,runId,"loading",null);
            return;
        }
        Location origin=p.getLocation(),anchor=run.rejoin.checkpoint();
        require(regionTravelAllowed(p,origin,Flags.EXIT),"protected_exit");
        World world=anchor.getWorld();
        require(world!=null&&world.isChunkGenerated(anchor.getBlockX()>>4,anchor.getBlockZ()>>4),"checkpoint_unavailable");
        require(passages.add(id),"station_passage_pending");
        PendingRejoin request=new PendingRejoin(run,run.rejoin);
        pendingRejoins.put(id,request);
        boolean json=jsonOutput.get(),verbose=verboseOutput.get();
        rejoinResult(p,siteId,runId,"loading",null);
        Bukkit.getScheduler().runTaskLater(plugin,()->finishRejoin(p,origin,request,null,"timeout",json,verbose),200L);
        try{
            ExistingChunkAccess.load(plugin,world,anchor.getBlockX()>>4,anchor.getBlockZ()>>4)
                    .whenComplete((chunk,error)->{
                        if(plugin.isEnabled())Bukkit.getScheduler().runTask(plugin,()->finishRejoin(p,origin,request,
                                chunk,error==null&&chunk!=null?"":"checkpoint_unavailable",json,verbose));
                    });
        }catch(RuntimeException failure){
            finishRejoin(p,origin,request,null,"checkpoint_unavailable",json,verbose);
        }
    }

    private void finishRejoin(Player p,Location origin,PendingRejoin request,Chunk chunk,String reason,boolean json,boolean verbose){
        UUID id=p.getUniqueId();
        if(!pendingRejoins.remove(id,request))return;
        Run run=request.run();
        boolean ticket=false;
        try{
            if(ResidentCli.find(id)!=p||!p.isOnline())return;
            if(reason.isEmpty()){
                Location now=p.getLocation();
                if(now.getWorld()!=origin.getWorld()||now.distanceSquared(origin)>4)reason="player_state_changed";
                else if(runs.get(run.site.id)!=run||run.rejoin==null
                        ||run.rejoin.permits().deadline()!=request.window().permits().deadline())reason="rejoin_unavailable";
                else reason=rejoinProblem(p,run,System.currentTimeMillis());
            }
            Location arrived=null;
            if(reason.isEmpty()){
                ticket=chunk.addPluginChunkTicket(plugin);
                if(!regionTravelAllowed(p,p.getLocation(),Flags.EXIT))reason="protected_exit";
                else{
                    Location anchor=request.window().checkpoint();
                    Location landing=new HomeLanding(p,anchor).select(at->rejoinArea(run,at)
                            &&regionTravelAllowed(p,at,Flags.ENTRY)
                            &&at.getWorld().getNearbyEntities(at,.6,1,.6,e->e instanceof LivingEntity&&e!=p).isEmpty()).destination();
                    if(landing==null)reason="rejoin_landing_unavailable";
                    else{
                        // Reserve this member's return before teleport. Lost acknowledgements leave the
                        // original checkpoint and a consumed permit, never a second unexplained teleport.
                        RejoinWindow before=run.rejoin;removeRejoinPermit(run,id);
                        try{persist();}catch(RuntimeException failure){run.rejoin=before;throw failure;}
                        if(!p.teleport(landing,PlayerTeleportEvent.TeleportCause.PLUGIN)){
                            Location actual=p.getLocation();
                            if(actual.getWorld()==origin.getWorld()&&actual.distanceSquared(origin)<.01){
                                RejoinWindow used=run.rejoin;run.rejoin=before;
                                try{persist();}catch(RuntimeException failure){run.rejoin=used;throw failure;}
                                reason="travel_denied";
                            }else reason="rejoin_landing_unconfirmed";
                        }else{
                            Location actual=p.getLocation();
                            if(actual.getWorld()!=landing.getWorld()||actual.distanceSquared(landing)>.01
                                    ||!rejoinArea(run,actual)||!regionTravelAllowed(p,actual,Flags.ENTRY)
                                    ||HomeLanding.exactIssue(p,actual)!=null||!enroll(p,run)){
                                p.teleport(origin,PlayerTeleportEvent.TeleportCause.PLUGIN);
                                reason="rejoin_landing_unconfirmed";
                            }else arrived=actual;
                        }
                    }
                }
            }
            Location verified=arrived;String outcome=verified!=null?"success":reason;
            format(json,verbose,()->rejoinResult(p,run.site.id,run.id,outcome,verified));
        }catch(RuntimeException|LinkageError failure){
            plugin.getLogger().log(java.util.logging.Level.WARNING,"Dungeon rejoin outcome unconfirmed: "+run.site.id,failure);
            format(json,verbose,()->rejoinResult(p,run.site.id,run.id,"rejoin_outcome_unknown",null));
        }finally{
            if(ticket)chunk.removePluginChunkTicket(plugin);
            passages.remove(id);
        }
    }

    private void rejoinResult(Player p,String site,String run,String reason,Location arrived){
        Map<String,Object> detail=new LinkedHashMap<>();detail.put("run",run);detail.put("runId",run);
        boolean unclear=Set.of("rejoin_landing_unconfirmed","rejoin_outcome_unknown").contains(reason);
        detail.put("status",reason.equals("loading")?"pending":unclear?"unknown":arrived!=null?"arrived":"denied");
        detail.put("nextCommand","/mycli dungeon status "+site+" --json");
        if(!unclear)detail.put("changed",arrived!=null);
        if(arrived!=null){
            detail.put("world",arrived.getWorld().getName());
            detail.put("position",List.of(arrived.getX(),arrived.getY(),arrived.getZ()));
        }else detail.put("errorMessage",switch(reason){
            case "loading"->"正在检查原存档点，先留在原地，勿重复发起";
            case "rejoin_unavailable"->"此回场许可已结束，或你不属于这个原场次；请查本人场次状态";
            case "rejoin_expired"->"已经超过原场次回场期限；请查场次结果";
            case "rejoin_actor_unavailable"->"请先恢复到可行动的生存状态，再核对原场次";
            case "already_at_site"->"你已在原遗迹内；沿当前房间路线继续";
            case "checkpoint_unavailable","rejoin_landing_unavailable","protected_exit","travel_denied"->"找不到允许传送的安全存档点；请沿已有入口回场";
            case "rejoin_outcome_unknown","rejoin_landing_unconfirmed"->"回场结果待核对；先查原场次状态和当前位置";
            default->"本次无法返回原场次，请重新查看本人状态和回场期限";
        });
        result(p,"rejoin",site,reason,detail);
    }

    private void stationPassage(Player p,Site s,boolean exit){
        stationPassage(p,s,exit,false,null);
    }
    private void stationPassage(Player p,Site s,boolean exit,boolean automatic){
        stationPassage(p,s,exit,automatic,null);
    }
    private void stationPassage(Player p,Site s,boolean exit,boolean automatic,String confirmation){
        String action=exit?"exit":"enter";
        ScheduledReturn ticket=automatic?scheduledReturns.get(p.getUniqueId()):null;
        require(!automatic||ticket!=null&&ticket.site().equals(s.id),"return_from_encounter_room");
        var station=station(s);require(station!=null||exit&&fieldExits.containsKey(s.id),"station_unavailable");
        require(playing(p)&&!plugin.isDowned(p)&&!p.isInsideVehicle()&&own(p)==null
                &&!plugin.dungeonParticipant(p)&&!plugin.pvpParticipant(p),"already_in_activity_or_not_survival");
        var origin=p.getLocation().clone();var w=exit?entryWorld(s):Bukkit.getWorld(s.world);
        require(exit?origin.getWorld().getName().equals(s.world):origin.getWorld()==entryWorld(s),exit?"return_from_encounter_room":"walk_to_station");
        var button=exit?null:point(entryWorld(s),station.button());
        if(exit)require(atReturnPoint(s,origin),"return_from_encounter_room");
        else require(atStation(s,origin)&&origin.distanceSquared(button)<=36
                &&button.getBlock().getType()==Material.STONE_BUTTON,"walk_to_station");
        var target=exit?exitPosition(s):combatEntry(s);
        var roster=exit?List.<EntryMember>of():entryRoster(p,s,true);
        if(!exit){
            checkEntrance(s);
            String blocked=roster.getFirst().blocker();
            require(!blocked.equals("请先领取这处遗迹的旧奖励"),"claim_previous_reward_first");
            require(blocked.isEmpty(),"already_in_activity_or_not_survival");
            if(!shared(s)&&!wildCamp(s)&&!cryptSite(s)&&!reviewEntry(p,s,"enter","",roster,confirmation))return;
        }
        int cx=target.get(0)>>4,cz=target.get(2)>>4;
        require(w.isChunkGenerated(cx,cz),"entry_not_generated");
        require(passages.add(p.getUniqueId()),"station_passage_pending");
        boolean json=jsonOutput.get(),verbose=verboseOutput.get();
        ExistingChunkAccess.load(plugin,w,cx,cz).whenComplete((chunk,error)->Bukkit.getScheduler().runTask(plugin,()->format(json,verbose,()->{
            passages.remove(p.getUniqueId());
            if(!p.isOnline())return;
            if(automatic&&(!ticket.equals(scheduledReturns.get(p.getUniqueId()))||runs.containsKey(s.id)
                    ||!ticket.run().equals(plugin.getConfig().getString(ROOT+".last-outcomes."+s.id+".run"))))return;
            if(error!=null||chunk==null){
                if(exit)returnBlocked(p,s,ticket,"entry_unavailable");else result(p,action,s.id,"entry_unavailable");
                return;
            }
            if(!playing(p)||plugin.isDowned(p)||p.isInsideVehicle()||own(p)!=null||plugin.dungeonParticipant(p)
                    ||plugin.pvpParticipant(p)||p.getWorld()!=origin.getWorld()
                    ||(automatic?!atReturnPoint(s,p.getLocation()):p.getLocation().distanceSquared(origin)>2)){
                result(p,action,s.id,"player_state_changed");return;
            }
            if(!exit&&shared(s)){
                String denial=gate(s,System.currentTimeMillis());
                if(!denial.isEmpty()){result(p,action,s.id,denial);return;}
            }
            if(!exit&&!roster.equals(entryRoster(p,s,true))){result(p,action,s.id,"assembly_changed");return;}
            Location center=point(w,target),landing=passageLanding(s,center,exit);
            if(landing==null){
                if(exit)returnBlocked(p,s,ticket,"entry_blocked");else result(p,action,s.id,"entry_blocked");
                return;
            }
            if(!exit&&shared(s)&&runs.containsKey(s.id)){
                String denial=entryProblem(p,runs.get(s.id),landing);
                if(!denial.isEmpty()){result(p,action,s.id,denial);return;}
            }
            // Retry only before dispatch. Never replay a refused or ambiguous teleport.
            if(automatic)clearReturn(p.getUniqueId(),ticket);
            if(shared(s)&&!passageAllowed(p,landing)){
                result(p,action,s.id,"travel_denied");if(exit)offerReturn(s,p);return;
            }
            if(!p.teleport(landing,PlayerTeleportEvent.TeleportCause.PLUGIN)){
                result(p,action,s.id,"travel_denied");if(exit)offerReturn(s,p);return;
            }
            Location arrived=p.getLocation();
            if(arrived.getWorld()!=w||arrived.distanceSquared(landing)>1||shared(s)&&!(exit?atExit(s,arrived):atFirstRoom(s,arrived))){
                boolean returned=(!shared(s)||passageAllowed(p,origin))&&p.teleport(origin,PlayerTeleportEvent.TeleportCause.PLUGIN);
                result(p,action,s.id,"station_landing_unconfirmed",Map.of("returnedToOrigin",returned));
                return;
            }
            List<String> entered=new ArrayList<>();Map<String,String> stayed=new LinkedHashMap<>();
            if(!exit)permit(s,roster.getFirst());
            for(EntryMember checked:exit?roster:roster.subList(1,roster.size())){
                Player member=ResidentCli.find(checked.id());
                if(member==null||!atStation(s,member.getLocation()))continue;
                String reason=checked.blocker();
                if(reason.isEmpty()){
                    Location candidate=passageLanding(s,center,false);
                    if(candidate==null)reason="入口没有空余安全落点";
                    else if(!member.teleport(candidate,PlayerTeleportEvent.TeleportCause.PLUGIN)
                            ||member.getWorld()!=w||member.getLocation().distanceSquared(candidate)>1)reason="入口传送被拒绝";
                    else {entered.add(member.getName());permit(s,checked);}
                }
                if(!reason.isEmpty()){
                    stayed.put(member.getName(),reason.startsWith("缺少 ")?"缺少入场装备，已通知本人具体项":reason);
                    member.sendMessage("§e【集结】暂留地面。"+reason+"。准备好后可再次使用石钮。");
                }
            }
            result(p,action,s.id,"success",Map.of("position",List.of(arrived.getBlockX(),arrived.getBlockY(),arrived.getBlockZ()),
                    "world",w.getName(),"station",stationGuide(s),"companionsEntered",entered,"companionsStayed",stayed));
            if(!stayed.isEmpty())p.sendMessage("§e【集结】以下队友仍在地面 "+stayed);
            if(exit){
                var scheduled=scheduledReturns.get(p.getUniqueId());
                if(scheduled!=null&&scheduled.site().equals(s.id))clearReturn(p.getUniqueId(),scheduled);
            }
            if(!exit){
                highlightEntrance(p,s);
                if(!json&&!shared(s))open(p,s.id);
            }
        })));
    }

    private List<EntryMember> entryRoster(Player starter,Site site,boolean stationEntry){
        var roster=new ArrayList<EntryMember>();roster.add(entryMember(site,starter));
        if(!shared(site)&&(!stationEntry||groupStation(site))){
            var located=ResidentCli.online().stream()
                    .filter(member->stationEntry?atStation(site,member.getLocation()):atFirstRoom(site,member.getLocation()))
                    .toList();
            for(Player member:selectMusterBystanders(located,starter.getUniqueId(),m->musterAdmission(site,m),PARTY_LIMIT-1L))
                roster.add(entryMember(site,member));
        }
        return List.copyOf(roster);
    }

    // A co-located bystander who cannot muster (spectator/observer, already in an activity, downed,
    // mounted, in a passage, or holding an unclaimed reward) must not block a ready starter with
    // confirmation_required. Only eligible bystanders join the roster; an eligible-but-underequipped
    // bystander still triggers the normal equipment confirmation. The party limit is applied AFTER
    // eligibility filtering so ineligible bystanders never consume a slot an eligible one could use.
    static List<Player> selectMusterBystanders(List<Player> located,UUID starter,
            java.util.function.Function<Player,String> admission,long limit){
        return located.stream().filter(member->!member.getUniqueId().equals(starter))
                .filter(member->admission.apply(member).isEmpty())
                .sorted(Comparator.comparing(Player::getUniqueId)).limit(limit)
                .toList();
    }

    // Spectators and native maid residents are never auto-mustered. Eligible nearby players/agents are
    // invited to join voluntarily with one command that teleports them into the muster area; no confirmation
    // token is required, so a ready starter is never blocked by a co-located bystander.
    private void inviteMuster(Site site,Player starter){
        String command="/mycli dungeon join "+site.id;
        for(Player member:selectMusterInvitees(ResidentCli.online(),starter.getUniqueId(),
                plugin::isObserver,m->ResidentCli.isResident(m.getUniqueId()),
                m->musterAdmission(site,m),m->atFirstRoom(site,m.getLocation()))){
            member.sendMessage("§a[遗迹集结] "+site.name+" 已开启。想参加输入 "+command+" 加入并传送到集结区；观战与伙伴不计入集结。");
        }
    }
    // Pure invite filter: exclude the starter, observers (spectators) and native maid residents, keep only
    // eligible players standing in the first room. Sorted for deterministic order. No confirmation gate.
    static List<Player> selectMusterInvitees(List<Player> online,UUID starter,
            java.util.function.Predicate<Player> observer,java.util.function.Predicate<Player> resident,
            java.util.function.Function<Player,String> admission,java.util.function.Predicate<Player> atFirst){
        return online.stream().filter(member->!member.getUniqueId().equals(starter))
                .filter(member->!observer.test(member)).filter(member->!resident.test(member))
                .filter(atFirst).filter(member->admission.apply(member).isEmpty())
                .sorted(Comparator.comparing(Player::getUniqueId)).toList();
    }
    // Voluntary join from outside the site: teleport to the first-room muster area using the same
    // chunk-load / safe-landing / state-recheck guards as the station passage, then enroll. Equipment is
    // notify-only; no confirmation token is required.
    private void musterTravel(Player p,Site s,Run r){
        checkEntrance(s);
        require(!shared(s)||!ResidentCli.isResident(p.getUniqueId()),"not_survival_or_observer");
        require(own(p)==null,"already_in_site_dungeon");
        require(playing(p)&&!plugin.dungeonParticipant(p)&&!plugin.pvpParticipant(p),"already_in_activity_or_not_survival");
        List<Integer> destination=combatEntry(s);
        World w=Bukkit.getWorld(s.world);require(w!=null,"entry_unavailable");
        int x=destination.get(0),z=destination.get(2);
        require(w.isChunkGenerated(x>>4,z>>4),"entry_not_generated");
        Location origin=p.getLocation().clone();
        require(passages.add(p.getUniqueId()),"station_passage_pending");
        boolean json=jsonOutput.get(),verbose=verboseOutput.get();
        ExistingChunkAccess.load(plugin,w,x>>4,z>>4).whenComplete((chunk,error)->Bukkit.getScheduler().runTask(plugin,()->format(json,verbose,()->{
            passages.remove(p.getUniqueId());
            if(!p.isOnline())return;
            if(error!=null||chunk==null){result(p,"join",s.id,"entry_unavailable");return;}
            if(runs.get(s.id)!=r||!r.fault.isEmpty()||r.phase.equals("returning")){result(p,"join",s.id,"not_participating");return;}
            if(!playing(p)||plugin.isDowned(p)||p.isInsideVehicle()||own(p)!=null||plugin.dungeonParticipant(p)
                    ||plugin.pvpParticipant(p)||p.getWorld()!=origin.getWorld()||p.getLocation().distanceSquared(origin)>2){
                result(p,"join",s.id,"player_state_changed");return;}
            Location center=point(w,destination),landing=passageLanding(s,center,false);
            if(landing==null){result(p,"join",s.id,"entry_blocked");return;}
            if(shared(s)){
                String denial=entryProblem(p,r,landing);
                if(!denial.isEmpty()){result(p,"join",s.id,denial);return;}
                if(!passageAllowed(p,landing)){result(p,"join",s.id,"travel_denied");return;}
            }
            if(!p.teleport(landing,PlayerTeleportEvent.TeleportCause.PLUGIN)){result(p,"join",s.id,"travel_denied");return;}
            Location arrived=p.getLocation();
            if(arrived.getWorld()!=w||arrived.distanceSquared(landing)>1
                    ||shared(s)&&(runs.get(s.id)!=r||!entryProblem(p,r,arrived).isEmpty()||!passageAllowed(p,arrived))){
                boolean returned=(!shared(s)||passageAllowed(p,origin))&&p.teleport(origin,PlayerTeleportEvent.TeleportCause.PLUGIN);
                result(p,"join",s.id,"station_landing_unconfirmed",Map.of("returnedToOrigin",returned));return;}
            Run current=runs.get(s.id);
            if(current==null){result(p,"join",s.id,"not_participating");return;}
            String problem=entryProblem(p,current,p.getLocation());
            if(problem.equals("equipment_required")){permit(s,entryMember(s,p));problem="";}
            if(!problem.isEmpty()){result(p,"join",s.id,problem);return;}
            if(!enroll(p,current)){result(p,"join",s.id,"not_participating");return;}
            runResult(p,"join",s.id,current.id);
        })));
    }

    private Location passageLanding(Site site,Location center,boolean exit){
        World world=center.getWorld();
        int limit=exit&&station(site)!=null?5:2;
        for(int radius=0;radius<=limit;radius++)for(int dx=-radius;dx<=radius;dx++)for(int dz=-radius;dz<=radius;dz++){
            if(Math.max(Math.abs(dx),Math.abs(dz))!=radius)continue;
            var at=center.clone().add(dx,0,dz);
            if(world.isChunkLoaded(at.getBlockX()>>4,at.getBlockZ()>>4)
                    &&(exit?atExit(site,at)&&protectedApproachLanding(site,at):atFirstRoom(site,at))
                    &&world.getWorldBorder().isInside(at)
                    &&AgentFriendPlugin.safeLanding(at.getBlock())&&world.getNearbyEntities(at,.6,1,.6,e->e instanceof LivingEntity).isEmpty())return at;
        }
        return null;
    }

    private String musterAdmission(Site site,Player member){
        if(!playing(member)||plugin.isDowned(member)||member.isInsideVehicle()||plugin.isObserver(member)||own(member)!=null
                ||plugin.dungeonParticipant(member)||plugin.pvpParticipant(member)||passages.contains(member.getUniqueId()))return "当前状态不允许进入";
        if(receipt(member.getUniqueId(),site.id)!=null)return "请先领取这处遗迹的旧奖励";
        return "";
    }

    private void highlight(Player player,Location mark){
        if(player.getWorld()==mark.getWorld()&&player.getLocation().distanceSquared(mark)<400)
            player.spawnParticle(Particle.HAPPY_VILLAGER,mark,12,.25,.4,.25,.002);
    }

    private void highlightEntrance(Player player,Site site){
        var relic=DungeonRelics.at(site.id);
        if(relic==null)return;
        World world=player.getWorld();
        Location button=new Location(world,relic.x()+.5,relic.y()+.5,relic.z()+.5);
        if(!site.world.equals(world.getName())||!site.rooms.getFirst().contains(button)
                ||player.getLocation().distanceSquared(button)>144
                ||!world.isChunkLoaded(relic.x()>>4,relic.z()>>4)
                ||button.getBlock().getType()!=Material.STONE_BUTTON)return;
        player.spawnParticle(Particle.HAPPY_VILLAGER,button,12,.25,.4,.25,.002);
    }
    private void start(Player p,Site s,Mode mode,String confirmation){
        s=encounterArena(s);
        if(shared(s)||wildCamp(s)||sameArena(s))require(!ResidentCli.isResident(p.getUniqueId()),"not_survival_or_observer");
        conquestAdmission(p,s);
        require(own(p)==null,"already_in_site_dungeon");
        require(playing(p)&&!plugin.dungeonParticipant(p)&&!plugin.pvpParticipant(p),"already_in_activity_or_not_survival");
        require(atFirstRoom(s,p.getLocation()),"walk_to_first_room");
        require(!runs.containsKey(s.id),"site_busy");require(receipt(p.getUniqueId(),s.id)==null,"claim_previous_reward_first");
        require(!plugin.dungeonEdits().failed("site-" + s.id), "site_reset_fault");
        require(!plugin.dungeonEdits().dirty("site-" + s.id), "site_reset_pending");
        require(System.currentTimeMillis()-plugin.getConfig().getLong(ROOT+".cooldowns."+s.id,0)>=120_000,"site_cooldown");
        require(receiptCount()<1024,"pending_receipt_capacity");
        // Simplified muster: the starter opens directly once their own admission passes. Bystanders are
        // never auto-pulled into a blocking confirmation; spectators and native maid residents are ignored,
        // and eligible nearby players/agents are invited to join voluntarily with one command. Equipment is
        // notify-only, so an Agent starter is never stuck replaying a --confirm token.
        EntryMember starter=entryMember(s,p);
        require(starter.blocker().isEmpty(),"already_in_activity_or_not_survival");
        var roster=List.of(starter);
        if(!starter.missing().isEmpty())p.sendMessage("§e[战备提示] 缺少 "+String.join("、",starter.missing())+"；仍可开场，注意补给。");
        Run r=new Run(s,mode,beaconLayout!=null&&s==beaconLayout.site?beaconLayout:null);r.altarTactics=s.id.equals(AltarPoison.SITE)&&plugin.nativeRpg().healingCircleEnabled();
        if(r.beacon==null)r.adventure=s.adventure();
        if(wildCamp(s)||sameArena(s)){r.phase="moving";r.readyAt=r.started+4000;}
        if(shared(s)){r.sharedEncounter=true;r.phase="moving";r.readyAt=r.started;}
        r.enemyMoves=r.beacon==null&&BOSS_SKILLS.containsKey(s.id)&&plugin.dungeonEnemyMoves().enabled();
        if(echoAvailable(s))r.echo=new EchoCitadel.Progress();
        r.checkpoint=p.getLocation().clone();r.party.add(p.getUniqueId());r.attendance.put(p.getUniqueId(),0);runs.put(s.id,r);
        try{persist();}catch(RuntimeException failure){runs.remove(s.id);throw failure;}
        for(EntryMember member:roster)permit(s,member);entryPermits.remove(p.getUniqueId());
        reconcile(r);
        for(Player member:present(r)){
            if(ResidentCli.isResident(member.getUniqueId()))continue;
            Menu pending=menus.get(member.getOpenInventory().getTopInventory());
            if(pending!=null&&pending.site.equals(s.id)&&(shared(s)||pending.choices.values().stream().anyMatch(choice->choice.startsWith("difficulty:"))))
                member.closeInventory();
        }
        if(wildCamp(s)){
            runResult(p,"start",s.id,r.id);
            notice(r,"§c【野外敌群】黑旗营地12名敌人进入警戒！借建筑挡箭，清掉弩哨、突击兵和头目。清完直接打开战利品宝箱拿奖励，不用救人、报名或交任务。");
            return;
        }
        if(sameArena(s)){
            runResult(p,"start",s.id,r.id);notice(r,"§c【挑战开始】"+s.name+" · 第1/"+r.stages()+"波即将出现。留在同一战场，清完自动刷下一波；最后一波清完即通关，奖励直接掉落。");return;
        }
        if(shared(s)){
            encounters.get(s.id).reset();
            runResult(p,"start",s.id,r.id);
            notice(r,"§c【遭遇战开始】"+s.name+" · "+mode.label+" · "+r.room().name+"。靠近战区刷怪，后来者可直接增援。清场30秒后自动离场。");
            return;
        }
        inviteMuster(s,p);
        runResult(p,"start",s.id,r.id);tell(r,"§6"+s.name+"〔"+mode.label+"〕10秒后开始；遗迹内达标的玩家与Agent自动同队，目前"+r.party.size()+"人。中途可加入、离开，已参战的房间保留，通关奖励会给每位真实参战者生成凭据。致命伤害先倒地，队友靠近4格停留10秒救援，清室也可复活。单人或全队战败返回存档点，第三次战败才结束；时限30分钟，全员离场宽限5分钟，故障和断线不扣次数。无需建立或修改日常队伍。");
        if (r.beacon != null) tell(r, "集结后在当前房间选择祝福和路线。真人打开地下城菜单，Agent 查询 " + BeaconExpedition.STATUS + " --json。");
    }
    private void join(Player p,Site s,String confirmation){
        require(!shared(s)||!ResidentCli.isResident(p.getUniqueId()),"not_survival_or_observer");
        Run r=runs.get(s.id);require(r!=null,"not_participating");
        require(!plugin.isObserver(p),"already_in_activity_or_not_survival");
        // Voluntary join, no confirmation token. Already inside the muster area: enroll directly with
        // equipment notify-only. Outside the site: teleport to the first-room muster area, then enroll.
        if(r.site.contains(p.getLocation())&&!atStation(s,p.getLocation())&&(!shared(s)||openRoom(r,p.getLocation()))){
            boolean declined=r.declined.remove(p.getUniqueId());
            try{
                String problem=entryProblem(p,r,p.getLocation());
                if(problem.equals("equipment_required")){permit(s,entryMember(s,p));problem="";}
                require(problem.isEmpty(),problem);
                require(enroll(p,r),"not_participating");
            }
            catch(RuntimeException failure){if(declined)r.declined.add(p.getUniqueId());throw failure;}
            runResult(p,"join",s.id,r.id);return;
        }
        musterTravel(p,s,r);
    }
    private void joinCompanion(Player p,Site s,String originalRun,UUID partnerId){
        UUID actor=p.getUniqueId();
        require(ResidentCli.isResident(actor)&&!actor.equals(partnerId),"native_resident_required");
        require(ResidentCli.sameParty(actor,partnerId),"untrusted_expedition_partner");
        Run run=runs.get(s.id);
        require(run!=null&&run.id.equals(originalRun),"original_run_unavailable");
        Player partner=ResidentCli.find(partnerId);
        require(playing(partner)&&!roomVisitor(partner)&&run.party.contains(partnerId)&&run.site.contains(partner.getLocation())
                &&!atStation(s,partner.getLocation())&&!plugin.isDowned(partner),"partner_not_present_in_original_run");
        require(run.pausedAt==0&&!run.invalid&&!run.phase.equals("retrying"),"challenge_not_accepting");
        String problem=entryProblem(p,run,p.getLocation());
        require(problem.isEmpty(),problem);
        boolean changed=!run.party.contains(actor);
        require(enroll(p,run),"not_participating");
        result(p,"join",s.id,"success",Map.of("run",run.id,"actorUuid",actor.toString(),
                "partnerUuid",partnerId.toString(),"participant",true,"partnerPresent",true,"changed",changed));
    }
    private void conquestAdmission(Player p,Site s){
        if(s.conquestFloor==0)return;
        require(plugin.conquestWorldReady(),"conquest_map_unavailable");
        var combat=plugin.combatRpg();require(combat!=null,"combat_progress_unavailable");
        require(!combat.profession(p).isEmpty(),"conquest_profession_required");
        require(combat.level(p)>=s.minimumLevel,"conquest_level_required");
        require(combat.floor(p)>=s.conquestFloor-1,"previous_floor_required");
    }
    private void status(Player p,String id){
        if(plugin.trialRescue()!=null&&(jsonOutput.get()||verboseOutput.get()))plugin.trialRescue().report(p);
        Run r=id.isEmpty()?own(p):runs.get(site(id).id);
        if(r==null&&id.isEmpty())r=returnRun(p);
        if(r==null){
            List<String> pending=pendingSites(p.getUniqueId());
            Map<String,Object> fields=new LinkedHashMap<>();if(!id.isEmpty())fields.put("id",id);fields.put("active",false);fields.put("participant",false);fields.put("pendingRewards",pending);
            fields.put("pendingRewardDetails",pending.stream().map(s->pendingReward(p.getUniqueId(),s)).toList());
            Map<String,Object> outcome=lastOutcome(p.getUniqueId(),id);fields.put("lastOutcome",outcome);fields.put("outcomeKnown",!outcome.isEmpty());
            fields.put("phase",outcome.isEmpty()?"idle":"ended");lifecycle(fields,null,p,outcome);
            returnGuidance(fields,sites.get(id.isEmpty()?Objects.toString(outcome.get("id"),""):id),p);
            send(p,"MC_SITE_DUNGEON_STATE",fields);
            if(!verboseOutput.get())return;
            explainPending(p,pending);
            if(!outcome.isEmpty())explainOutcome(p,outcome);
            else if(!pending.isEmpty())p.sendMessage("§e【遗迹远征】当前没有正在参与的挑战；以上是已保存的待领奖凭据，可直接领取，无需重打或返回首处集结点。");
            else p.sendMessage("§e【遗迹远征】当前没有你的活动记录，也没有待领奖凭据；旧版未保存结束原因，不能据此确认通关或补发。用 /mycli dungeon list 选地点，info 查看规则。");
            return;
        }
        Room target=r.stage>=r.stages()?r.site.rooms.getFirst():r.room();
        Map<String,Object> fields=new LinkedHashMap<>();fields.put("id",r.site.id);fields.put("run",r.id);fields.put("active",true);fields.put("participant",r.party.contains(p.getUniqueId()));fields.put("phase",r.phase);fields.put("stage",Math.min(r.stage+1,r.stages()));fields.put("stages",r.stages());fields.put("remainingMobs",r.mobs.size());fields.put("target",List.of(target.x,target.y,target.z));fields.put("difficulty",r.mode.id);fields.put("paused",r.pausedAt>0||!r.fault.isEmpty());fields.put("fault",r.fault);
        if(r.party.contains(p.getUniqueId())){
            if(r.adventure!=null){
                var view=r.adventure.view(r.stage,r.id,p.getUniqueId(),r.party,routeOpen(p,r));
                if(r.site.installation!=null){
                    fields.put("architectureRevision",r.site.installation.revision);
                    if(r.stage==0 && mineLayout(r.site))view.put("shuttle",liftCart.evidence(r.id,target.x,target.y,target.z));
                    if(r.site.installation.sealRoom!=null&&r.stage>0){
                        view.put("routeRoom",r.roomAt(1).name);
                        view.put("routeCenter",List.of(r.roomAt(1).x,r.roomAt(1).y,r.roomAt(1).z));
                    }
                }
                addCommission(p,r.site,view);fields.put("adventure",view);
            }
            var present=present(r).stream().filter(member->target.contains(member.getLocation()))
                .map(Player::getUniqueId).collect(java.util.stream.Collectors.toSet());
            var count=CompanionTravelAccess.countPresent(target.center(Bukkit.getWorld(r.site.world)),
                target.radius+2,3,r.party,present,target::contains);
            fields.put("presentCount",count.total());fields.put("presentPlayers",count.players());
            CompanionFields.present(fields,count.maids());
        }
        fields.putAll(attendanceState(r,p.getUniqueId()));fields.put("attempt",r.attempt);fields.put("resets",r.resets);fields.put("pauseReason",r.pauseReason);fields.put("lastResetReason",r.lastResetReason);fields.put("lastResetAt",r.lastResetAt);
        fields.putAll(checkpointState(r));fields.put("bossRoomLocked",bossLocked(r));
        if(sameArena(r.site)){fields.put("encounterType","same_arena_waves");fields.put("wave",Math.min(r.stage+1,r.stages()));fields.put("totalWaves",r.stages());}
        if(wildCamp(r.site)){fields.put("encounterType","outdoor_boss");fields.put("rewardChest",campOutpost.chestPoint());fields.put("rescueRequired",false);}
        fields.put("faultPausedMillis",r.faultPausedMillis);fields.put("resumable",r.party.contains(p.getUniqueId())&&!r.fault.isEmpty());
        fields.put("storageRecovery",r.storageFault?"return_with_original_party":"none");
        fields.put("nextCommand",r.party.contains(p.getUniqueId())&&!r.fault.isEmpty()?"/mycli dungeon resume":"/mycli dungeon status "+r.site.id);
        List<String> pending=pendingSites(p.getUniqueId());fields.put("pendingRewards",pending);
        fields.put("pendingRewardDetails",pending.stream().map(s->pendingReward(p.getUniqueId(),s)).toList());
        fields.put("insideCombatArea",r.site.world.equals(p.getWorld().getName())&&target.contains(p.getLocation()));fields.put("downed",plugin.isDowned(p));
        fields.put("combatBounds",combatBounds(r.site,target));
        if(r.poison!=null&&companionCombatPosition(r,p,p.getLocation())){
            var hazard=r.poison.observation(System.currentTimeMillis());if(!hazard.isEmpty())fields.put("hazard",hazard);
        }
        if((r.enemyMoves||r.echo!=null||sameArena(r.site)||wildCamp(r.site))&&companionCombatPosition(r,p,p.getLocation())){
            var moves=plugin.dungeonEnemyMoves().hazards(p);if(!moves.isEmpty())fields.put("enemyMoves",moves);
        }
        if(r.party.contains(p.getUniqueId())&&!priority(r.site).isBlank()){
            fields.put("guard",Map.of("target",priority(r.site),"active",guarded(r),"bossDamageReduction",guarded(r)?.25:0));
        }
        if(r.echo!=null&&r.party.contains(p.getUniqueId())){
            fields.put("encounterTiming",r.echo.timing());
            if(r.phase.equals("moving"))fields.put("route",EchoCitadel.route(r.stage));
            if(r.phase.equals("fighting")){
                var wave=echoWave(r,r.echo.waiting()?r.echo.wave+1:r.echo.wave);
                fields.put("encounter",Map.of("wave",r.echo.wave+(r.echo.waiting()?2:1),"waves",EchoCitadel.waves(r.stage),
                    "name",wave.name(),"tactic",wave.tactic(),"waiting",r.echo.waiting(),
                    "nextWaveInMs",r.echo.waiting()?Math.max(0,r.echo.nextAt-System.currentTimeMillis()):0));
            }
        }
        boolean returningRun=isPausedMember(p,r,System.currentTimeMillis());
        Map<String,Object> previousOutcome=(r.party.contains(p.getUniqueId())||returningRun)?Map.of():lastOutcome(p.getUniqueId(),r.site.id);
        lifecycle(fields,r,p,previousOutcome);
        if (r.beacon != null && r.party.contains(p.getUniqueId())) fields.put("chapter", beaconStatus(p, r));
        appendRunStep(fields,p,r);
        if(!r.party.contains(p.getUniqueId())&&!returningRun){
            fields.put("lastOutcome",previousOutcome);fields.put("outcomeKnown",!previousOutcome.isEmpty());
            fields.putAll(occupancyInfo(r,System.currentTimeMillis()));
        }
        returnGuidance(fields,r.site,p);
        send(p,"MC_SITE_DUNGEON_STATE",fields);
        if(!verboseOutput.get())return;
        explainPending(p,pending);
        if(r.party.contains(p.getUniqueId())){
            p.sendMessage("§b【"+label(r.site)+"】"+r.site.name+" · "+target.name+"；参战登记 "+r.attendance.getOrDefault(p.getUniqueId(),0)+"/"+r.stages()+"，"+(r.phase.equals("returning")?"正在登记通关奖励，无须返回首室":"本段"+(r.roomParticipants.contains(p.getUniqueId())?"已记录":"尚未记录"))+"。"+(!r.fault.isEmpty()?(r.storageFault?"存储故障暂停，等待不计挑战时限；原队伍回到遗迹后自动核对恢复，也可本人用 /mycli dungeon resume。":"故障暂停，等待不计挑战时限；准备好后本人用 /mycli dungeon resume，恢复后5分钟内回场。"):r.pausedAt>0?"暂停："+pauseLabel(r.pauseReason)+"；5分钟内回场，未清段落重刷。":""));
            p.sendMessage("§7本室在场 "+fields.get("presentCount")+" 位，其中伙伴 "+fields.get("presentCompanions")+" 位。");
            if (fields.get("nextStep") instanceof Map<?,?> step && step.containsKey("waypoint"))
                p.sendMessage("§7" + fields.get("nextAction"));
            if(!missingRooms(r,p.getUniqueId()).isEmpty())p.sendMessage("§e缺席房间："+String.join("、",missingRooms(r,p.getUniqueId()))+"；已有参战记录保留，实际参战者在全场通关后均可领奖。");
            if(!unverifiedRooms(r).isEmpty())p.sendMessage("§7旧版房间明细未保存，保留原登记数量，不推断缺席房间。本人当前总数以回执 attendance 为准。");
        }else if(!previousOutcome.isEmpty()){p.sendMessage("§7该地点有其他队伍正在挑战；以下是你本人最近一次结果。");explainOutcome(p,previousOutcome);}
    }
    private void leave(Player p){
        Run r=own(p);if(r==null)r=returnRun(p);require(r!=null,"not_participating");
        UUID id=p.getUniqueId();int count=r.attendance.getOrDefault(id,0);
        require(!plugin.isDowned(p),"downed_wait_for_rescue");
        boolean member=r.party.remove(id),wasAbsent=r.absent.remove(id);
        RejoinWindow before=r.rejoin;removeRejoinPermit(r,id);r.declined.add(id);
        try{persist();}catch(RuntimeException e){
            if(member)r.party.add(id);if(wasAbsent)r.absent.add(id);r.rejoin=before;r.declined.remove(id);throw e;
        }
        runResult(p,"leave",r.site.id,r.id);p.sendMessage("§e已退出本次在场参战，已完成"+count+"室的记录保留；同伴通关后仍可领取奖励。请沿原路撤离；离开遗迹后再回来会自动续接。当前停留期间不会自动重新加入。");
    }

    private static String beaconObjective(Run r) {
        if (r.stage >= r.stages()) return "正在保存第一层攻略结果和个人奖励。";
        Room room = r.room();
        String instruction = switch (r.beacon.stop(r.stage)) {
            case BRIEFING -> "在东侧前哨可选一个个人祝福，再由在场队员确认第一条路线。";
            case SCOUT -> "靠近北廊两处金色标记，调查西侧与东侧印记。";
            case RESCUE -> switch (r.beacon.rescue()) {
                case ESCORTING -> "陪失联队员走向安全标记 " + r.layout.refuge.coordinates() + "，他抵达后才算救援完成。";
                case STRANDED -> "接应未完成，回金色标记处取回遗留信标。";
                default -> "在西侧柱廊的接应标记处接出失联队员。";
            };
            case CAMP -> "在南廊可改选一次个人祝福，再确认看台封印或宝库。";
            case ALTAR -> "从东南石梯上到看台，关闭两处金色标记的封印。";
            default -> "走到目标房间后迎战守卫。";
        };
        return room.name + " · " + r.site.world + " (" + room.x + "," + room.y + "," + room.z + ")。" + instruction;
    }

    private static BeaconExpedition.Point beaconMarker(Run r, BeaconExpedition.Choice choice) {
        return r.layout.markers.get(choice == BeaconExpedition.Choice.SALVAGE ? "release" : choice.id);
    }

    private List<BeaconExpedition.Choice> beaconOptions(Run r, Player p) {
        if (r.beacon == null || r.stage >= r.stages() || !r.phase.equals("moving") || !r.fault.isEmpty()
                || !r.party.contains(p.getUniqueId()) || !playing(p) || roomVisitor(p) || plugin.isDowned(p)) return List.of();
        return r.beacon.choices(r.stage, p.getUniqueId());
    }

    private String beaconChoiceProblem(Run r, Player p, BeaconExpedition.Choice choice) {
        Location at = p.getLocation();
        if (!r.fault.isEmpty() || r.pausedAt > 0 || !r.phase.equals("moving")) return "choice_not_ready";
        if (!r.site.contains(at) || !r.room().contains(at)) return "go_to_beacon_room";
        var point = beaconMarker(r, choice);
        if (point == null) return "";
        Location marker = pointLocation(point, p.getWorld());
        if (marker.distanceSquared(at) > 12.25 || !safeBeaconLanding(marker)) return "go_to_beacon_marker";
        // A nearby coordinate behind a wall or on another floor cannot activate this mark.
        Location eye = p.getEyeLocation();
        Location surface = marker.clone().subtract(0, .05, 0);
        var offset = surface.toVector().subtract(eye.toVector());
        var hit = p.getWorld().rayTraceBlocks(eye, offset, offset.length() + .02, FluidCollisionMode.NEVER, true);
        return hit == null || surface.getBlock().equals(hit.getHitBlock()) ? "" : "go_to_beacon_marker";
    }

    private static boolean safeBeaconLanding(Location at) {
        World world = at.getWorld();
        return world != null && world.isChunkLoaded(at.getBlockX() >> 4, at.getBlockZ() >> 4)
            && AgentFriendPlugin.safeLanding(at.getBlock()) && TeamTravelSafety.insideBorder(at);
    }

    private Map<String,Object> beaconStatus(Player p, Run r) {
        Map<String,Object> data = new LinkedHashMap<>(r.beacon.summary());
        data.put("node", r.stage == r.stages() ? "settlement" : r.beacon.stop(r.stage).name().toLowerCase(Locale.ROOT));
        data.put("nodes", r.stages() + 1);
        data.put("nodeIndex", r.stage + 1);
        data.put("objective", beaconObjective(r));
        var boon = r.beacon.boon(p.getUniqueId());
        if (boon != null) data.put("boon", Map.of("id", boon.id, "name", boon.label, "strength", r.beacon.strength(p.getUniqueId()), "scope", "current_room"));
        List<Map<String,Object>> options = new ArrayList<>();
        for (var choice : beaconOptions(r, p)) {
            String token = new BeaconExpedition.Token(r.id, r.stage, choice.id).value();
            String problem = beaconChoiceProblem(r, p, choice);
            var option = new LinkedHashMap<String,Object>();
            option.put("id", choice.id);
            option.put("kind", choice.boon == null ? choice.marked() ? "objective" : "route" : "blessing");
            option.put("name", choice.label);
            option.put("effect", boonDetail(r, choice));
            option.put("available", problem.isEmpty());
            option.put("reason", problem);
            option.put("token", token);
            option.put("command", "/mycli dungeon choose " + token + " --json");
            var marker = beaconMarker(r, choice);
            Room room = r.room();
            option.put("target", marker == null ? List.of(room.x, room.y, room.z) : marker.coordinates());
            options.add(option);
        }
        data.put("options", List.copyOf(options));
        data.put("world", r.site.world);
        if (r.shock != null) {
            Location at = r.shock.center;
            data.put("intent", Map.of("id", "shockwave", "center", List.of(at.getX(), at.getY(), at.getZ()),
                "radius", SHOCK_RADIUS, "heightTolerance", 2, "resolvesAt", r.shock.resolvesAt));
        }
        return data;
    }

    private static String boonDetail(Run r, BeaconExpedition.Choice choice) {
        return choice.boon != null && r.stage == BeaconExpedition.CAMP && r.beacon.safeRescue()
            ? choice.detail.replace("2点", "3点") : choice.detail;
    }

    private void chooseBeacon(Player p, String value) {
        var token = BeaconExpedition.Token.parse(value);
        Run r = own(p);
        require(r != null && r.beacon != null && r.id.equals(token.run()), "beacon_run_not_current");
        if (r.beacon.committed(p.getUniqueId(), token.stage(), token.action())) {
            beaconResult(p, value, true, false, "already_applied");
            return;
        }
        require(token.stage() == r.stage, "stale_beacon_choice");
        var choice = beaconOptions(r, p).stream().filter(option -> option.id.equals(token.action())).findFirst()
            .orElseThrow(() -> new IllegalArgumentException("stale_beacon_choice"));
        String problem = beaconChoiceProblem(r, p, choice);
        require(problem.isEmpty(), problem);
        var decision = r.beacon.choose(r.stage, p.getUniqueId(), choice);
        if (decision.advance()) advanceBeacon(r, decision.progress());
        else saveBeaconProgress(r, decision.progress());
        beaconResult(p, value, true, true, "success");
        if (choice == BeaconExpedition.Choice.RELEASE) notice(r, "接应已确认。等失联队员出现后，沿西廊陪他走到金色安全标记。");
    }

    private void beaconResult(Player p, String value, boolean success, boolean changed, String reason) {
        String message = switch (reason) {
            case "success" -> "已保存选择";
            case "already_applied" -> "此选择已记录";
            case "go_to_beacon_room" -> "先沿通道到当前房间";
            case "go_to_beacon_marker" -> "到同一层金色标记旁，确认中间没有墙";
            case "choice_not_ready" -> "场次尚未就绪，先查看集结或暂停状态";
            case "data_unavailable" -> "暂时无法确认本次存档，先查原场次选择";
            default -> "选择已过期或不属于当前场次，请从最新状态读取可用选项";
        };
        Run r = own(p);
        Map<String,Object> result = new LinkedHashMap<>();
        result.put("id", BeaconExpedition.SITE);
        result.put("action", "choose");
        result.put("choiceToken", value);
        result.put("success", success);
        result.put("changed", changed);
        result.put("reason", reason);
        result.put("message", message);
        result.put("errorMessage", success ? "" : message);
        result.put("nextCommand", BeaconExpedition.STATUS + " --json");
        if (r != null && r.beacon != null) result.put("chapter", beaconStatus(p, r));
        send(p, "MC_SITE_DUNGEON_RESULT", result);
        if (!jsonOutput.get() && !success) p.sendMessage("§e可从地下城菜单刷新选项，或查 " + BeaconExpedition.STATUS);
    }

    private void saveBeaconProgress(Run r, BeaconExpedition.Progress progress) {
        var before = r.beacon;
        r.beacon = progress;
        try { persist(); }
        catch (RuntimeException failure) { r.beacon = before; throw failure; }
    }

    private void advanceBeacon(Run r, BeaconExpedition.Progress progress) {
        int stage = r.stage;
        List<Player> present = present(r).stream()
            .filter(p -> !plugin.isDowned(p) && !roomVisitor(p) && r.room().contains(p.getLocation())).toList();
        require(!present.isEmpty(), "go_to_beacon_room");
        Set<UUID> credited = new LinkedHashSet<>();
        present.forEach(p -> credited.add(p.getUniqueId()));
        Location previousCheckpoint = r.checkpoint;
        int previousCheckpointRoom = r.checkpointRoom;
        Map<UUID,Integer> before = new HashMap<>(r.attendance);
        r.roomAttendance.put(stage, Set.copyOf(credited));
        for (UUID id : credited) r.attendance.merge(id, 1, Integer::sum);
        present.stream().map(Player::getLocation).filter(SiteDungeonManager::safeBeaconLanding).findFirst().ifPresent(point -> {
            r.checkpoint = point;
            r.checkpointRoom = stage + 1;
        });
        r.stage++;
        try { saveBeaconProgress(r, progress); }
        catch (RuntimeException failure) {
            r.stage = stage;
            r.attendance.clear();
            r.attendance.putAll(before);
            r.roomAttendance.remove(stage);
            r.checkpoint = previousCheckpoint;
            r.checkpointRoom = previousCheckpointRoom;
            throw failure;
        }
        clearEscort(r);
        try {
            if (stage != BeaconExpedition.BRIEFING && stage != BeaconExpedition.CAMP)
                DungeonRecovery.apply(plugin, present, r.site.id, r.stage);
            notice(r, "§a本段已保存。下一站：" + beaconObjective(r) + " " + r.room().hint);
        } catch (RuntimeException error) {
            plugin.getLogger().log(java.util.logging.Level.WARNING, "Beacon progress saved; recovery message failed", error);
        }
    }

    private void tickBeaconObjective(Run r, List<Player> present, long now) {
        List<Player> nearby = present.stream().filter(p -> !plugin.isDowned(p) && !roomVisitor(p)
            && r.room().contains(p.getLocation())).toList();
        if (nearby.isEmpty()) {
            Entity escort = r.escort == null ? null : Bukkit.getEntity(r.escort);
            if (escort instanceof Mob mob && mob.isValid()) steerEscort(mob, null);
            return;
        }
        if (r.beaconPromptStage != r.stage) {
            r.beaconPromptStage = r.stage;
            var card = net.kyori.adventure.text.Component.text(beaconObjective(r) + " [打开本段菜单]")
                .clickEvent(net.kyori.adventure.text.event.ClickEvent.runCommand(BeaconExpedition.MENU));
            nearby.forEach(p -> p.sendMessage(card));
        }
        World world = Bukkit.getWorld(r.site.world);
        var choices = r.beacon.choices(r.stage, nearby.getFirst().getUniqueId());
        for (var choice : choices) {
            var marker = beaconMarker(r, choice);
            if (marker != null) showBeacon(world, marker);
        }
        if (r.stage == BeaconExpedition.RESCUE && r.beacon.rescue() == BeaconExpedition.Rescue.ESCORTING) {
            showBeacon(world, r.layout.refuge);
            tickEscort(r, nearby, world, now);
        }
    }

    private static void showBeacon(World world, BeaconExpedition.Point point) {
        Location spot = pointLocation(point, world);
        if (world.isChunkLoaded(spot.getBlockX() >> 4, spot.getBlockZ() >> 4)) {
            world.spawnParticle(Particle.DUST, spot.clone().add(0, .2, 0), 4, .22, .14, .22, 0,
                new Particle.DustOptions(Color.fromRGB(0xffcd53), 1.25f));
        }
    }

    private void tickEscort(Run r, List<Player> nearby, World world, long now) {
        Location cell = pointLocation(r.layout.markers.get("release"), world);
        Location refuge = pointLocation(r.layout.refuge, world);
        if (r.escort == null) {
            require(safeBeaconLanding(cell) && safeBeaconLanding(refuge), "beacon_rescue_landing_blocked");
            Villager escort = world.spawn(cell, Villager.class, villager -> {
                villager.addScoreboardTag(ESCORT_TAG);
                villager.setPersistent(false);
                villager.setSilent(true);
                villager.setCollidable(false);
                villager.setCanPickupItems(false);
                villager.setCustomName("§e失联队员");
                villager.setCustomNameVisible(true);
            });
            r.escort = escort.getUniqueId();
            r.escortDeadline = now + 45_000;
        }
        Entity entity = Bukkit.getEntity(r.escort);
        if (!(entity instanceof Villager escort) || !escort.isValid() || escort.isDead()
                || !escort.getWorld().equals(world) || !r.site.contains(escort.getLocation()) || now >= r.escortDeadline) {
            saveBeaconProgress(r, r.beacon.withRescue(BeaconExpedition.Rescue.STRANDED));
            clearEscort(r);
            notice(r, "§e队员未能安全撤离。回接应标记取回信标，可继续攻略。");
            return;
        }
        if (nearby.stream().noneMatch(p -> p.getLocation().distanceSquared(escort.getLocation()) <= 49)) {
            steerEscort(escort, null);
            return;
        }
        if (refuge.distanceSquared(escort.getLocation()) <= 2.25) {
            advanceBeacon(r, r.beacon.withRescue(BeaconExpedition.Rescue.SAFE));
            return;
        }
        steerEscort(escort, refuge);
    }

    private static void steerEscort(Mob mob, Location destination) {
        // Youer exposes vanilla Mojang navigation but lacks the Paper Mob#getPathfinder API.
        try {
            Object handle = mob.getClass().getMethod("getHandle").invoke(mob);
            Object navigation = handle.getClass().getMethod("getNavigation").invoke(handle);
            if (destination == null) navigation.getClass().getMethod("stop").invoke(navigation);
            else navigation.getClass().getMethod("moveTo", double.class, double.class, double.class, double.class)
                .invoke(navigation, destination.getX(), destination.getY(), destination.getZ(), .85);
        } catch (ReflectiveOperationException failure) {
            throw new IllegalStateException("beacon_escort_navigation_unavailable", failure);
        }
    }

    private static boolean isEscort(Entity entity) { return entity.getScoreboardTags().contains(ESCORT_TAG); }

    private void clearEscort(Run r) {
        Entity escort = r.escort == null ? null : Bukkit.getEntity(r.escort);
        if (escort != null && isEscort(escort)) escort.remove();
        r.escort = null;
        r.escortDeadline = 0;
    }

    @EventHandler(priority = EventPriority.HIGHEST)
    public void beaconBlock(PlayerInteractEvent event) {
        if (event.getHand() != EquipmentSlot.HAND || event.getAction() != Action.RIGHT_CLICK_BLOCK || event.getClickedBlock() == null) return;
        Player p = event.getPlayer();
        Run r = own(p);
        if (r == null || r.beacon == null || !r.site.contains(p.getLocation())) return;
        for (var choice : beaconOptions(r, p)) {
            var marker = beaconMarker(r, choice);
            Block block = event.getClickedBlock();
            if (marker == null || block.getX() != marker.x() || block.getY() != marker.y() - 1 || block.getZ() != marker.z()) continue;
            event.setCancelled(true);
            command(p, new String[]{"dungeon", "choose", new BeaconExpedition.Token(r.id, r.stage, choice.id).value()});
            return;
        }
    }

    @EventHandler(ignoreCancelled = true)
    public void escortInteraction(PlayerInteractEntityEvent event) {
        if (isEscort(event.getRightClicked())) event.setCancelled(true);
    }

    @EventHandler
    public void escortPickup(EntityPickupItemEvent event) {
        if (isEscort(event.getEntity())) event.setCancelled(true);
    }

    private int receiptCount(){var c=plugin.getConfig().getConfigurationSection(ROOT+".receipts");if(c==null)return 0;int total=0;for(String owner:c.getKeys(false)){var section=c.getConfigurationSection(owner);if(section!=null)total+=section.getKeys(false).size();}return total;}
    private ConfigurationSection receipt(UUID id,String site){return plugin.getConfig().getConfigurationSection(ROOT+".receipts."+id+"."+site);}
    private String relicPath(UUID id,String site){return ROOT+".relics."+id+"."+site;}
    private boolean relicClaimed(UUID id,String site){return plugin.getConfig().isString(relicPath(id,site));}
    private ItemStack pendingRelic(UUID id,String site){
        var saved=receipt(id,site);
        return saved==null?null:saved.getItemStack("relic");
    }
    private Map<String,Object> relicCollection(UUID id){
        long completed=sites.keySet().stream().filter(site->relicClaimed(id,site)).count();
        String title=completed>=15?"群境开拓者":completed>=10?"十境寻迹者":completed>=5?"遗迹巡行者":completed>=1?"遗迹先行者":"";
        return Map.of("found",completed,"total",sites.keySet().stream().filter(site->DungeonRelics.at(site)!=null).count(),"title",title);
    }
    private List<String> pendingSites(UUID id){var c=plugin.getConfig().getConfigurationSection(ROOT+".receipts."+id);return c==null?List.of():new ArrayList<>(c.getKeys(false));}
    private Map<String,Object> pendingReward(UUID owner,String id){
        var saved=receipt(owner,id);if(saved==null)return Map.of();Site s=sites.get(id);
        Map<String,Object> data=new LinkedHashMap<>();data.put("id",id);data.put("name",s==null?id:s.name);if(s!=null){data.put("activityLabel",label(s));data.put("setting",s.outdoor?"outdoor":"interior");}
        data.put("status","ready");data.put("run",saved.getString("run",""));data.put("day",saved.getString("day",""));
        data.put("emeralds",saved.getInt("emeralds"));data.put("item",saved.getString("item",""));data.put("count",saved.getInt("count"));
        var relic=DungeonRelics.at(id);
        if(relic!=null&&relic.recognizes(saved.getItemStack("relic")))data.put("relic",relic.name());
        data.put("claimCommand","/mycli dungeon claim "+id);return data;
    }
    private void explainPending(Player p,List<String> pending){
        for(String id:pending){
            var saved=receipt(p.getUniqueId(),id);if(saved==null)continue;Site s=sites.get(id);
            p.sendMessage("§6【"+(s==null?"遗迹远征":label(s))+"·待领奖】"+(s==null?id:s.name)+"（"+saved.getString("day","日期未记录")+"）已完成，奖励尚未领取。");
            p.sendMessage(net.kyori.adventure.text.Component.text("[点击领取到个人奖励箱] /mycli dungeon claim "+id,net.kyori.adventure.text.format.NamedTextColor.GREEN)
                    .clickEvent(net.kyori.adventure.text.event.ClickEvent.runCommand("/mycli dungeon claim "+id)));
        }
    }
    private void claim(Player p,String id){
        if(id.isEmpty()){var pending=pendingSites(p.getUniqueId());require(!pending.isEmpty(),"no_pending_reward");require(pending.size()==1,"specify_dungeon_id");id=pending.getFirst();}
        String chosen=id;var receipt=receipt(p.getUniqueId(),chosen);
        if(receipt==null){Map<String,Object> outcome=lastOutcome(p.getUniqueId(),chosen);if(!outcome.isEmpty())explainOutcome(p,outcome);require(false,"no_pending_reward");}
        String claimedRun=receipt.getString("run");
        ItemStack gear=receipt.getItemStack("relic");
        var relic=DungeonRelics.at(chosen);
        if(receipt.contains("relic"))
            require(relic!=null&&relic.recognizes(gear)&&!relicClaimed(p.getUniqueId(),chosen),"data_unavailable");
        applyCompletion(p,chosen,receipt);
        atomic(()->{
            if(!receipt.getBoolean("relic-only"))
                require(plugin.dungeon().queueGuildRewards(p.getUniqueId(),receipt.getInt("emeralds"),Material.valueOf(receipt.getString("item")),receipt.getInt("count")),"personal_reward_queue_full");
            if(gear!=null){
                require(plugin.dungeon().queuePurchased(p.getUniqueId(),gear),"personal_reward_queue_full");
                plugin.getConfig().set(relicPath(p.getUniqueId(),chosen),claimedRun);
            }
            // Proof and consumed receipt commit together; a crash cannot lose or duplicate the hand-in.
            plugin.taskMarket().worldAction(p,GuildManager.Goal.SITE_CLEAR,chosen,"site:"+receipt.getString("run"),receipt.getLong("started-at",0),false);
            plugin.getConfig().set(ROOT+".claimed."+p.getUniqueId()+"."+chosen,receipt.getString("day"));plugin.getConfig().set(ROOT+".receipts."+p.getUniqueId()+"."+chosen,null);
            plugin.getConfig().set(ROOT+".claimed-runs."+p.getUniqueId()+"."+chosen,receipt.getString("run"));
            String history=ROOT+".outcomes."+p.getUniqueId()+"."+chosen;
            if(receipt.getString("run").equals(plugin.getConfig().getString(history+".run"))){
                plugin.getConfig().set(history+".rewardStatus","claimed");plugin.getConfig().set(history+".nextAction","用 /mycli arena rewards 查看奖励，/mycli arena stash 打开个人箱");
                plugin.getConfig().set(history+".nextCommands",List.of("/mycli arena rewards","/mycli arena stash"));
            }
        });
        runResult(p,"claim",chosen,claimedRun);p.sendMessage("§a"+(sites.containsKey(chosen)?label(sites.get(chosen)):"遗迹远征")+"奖励已保存到待入箱队列；打开个人箱时装入，箱满会保留。开箱 /mycli arena stash；免费查库存和待入箱数量 "+PersonalStashOverview.COMMAND+"。重复领取不会再次发奖。");
        if(gear!=null)p.sendMessage("§d已收录秘宝「"+relic.name()+"」。查看装备说明了解触发方式；遗迹菜单可查收藏与称号。");
        plugin.agentCoach().rememberAdventure(p, "遗迹攻略奖励已经领取");
    }
    private void arenaBoundary(Run r,List<Player> players,long now){
        if(!(sameArena(r.site)||wildCamp(r.site)))return;
        Room room=r.room();World world=Bukkit.getWorld(r.site.world);if(world==null)return;
        double edge=room.radius+2;var dust=new Particle.DustOptions(Color.fromRGB(160,200,255),.8f);
        for(double d=-edge;d<=edge;d+=2)for(int side:new int[]{-1,1}){
            world.spawnParticle(Particle.DUST,room.x+.5+d,room.y+.12,room.z+.5+side*edge,1,0,0,0,0,dust);
            world.spawnParticle(Particle.DUST,room.x+.5+side*edge,room.y+.12,room.z+.5+d,1,0,0,0,0,dust);
        }
        for(Player p:players)if(!plugin.isDowned(p)&&!room.contains(p.getLocation())&&now-lockHints.getOrDefault(p.getUniqueId(),0L)>=5000){
            lockHints.put(p.getUniqueId(),now);
            p.sendMessage("§e【回到战区】本波未清。你已离开蓝白边界，走回 "+room.x+","+room.y+","+room.z+" 继续；不会替你清怪或跳波。");
        }
    }
    private void tick(){
        tickOutdoorCamp();tickCryptWaves();
        long timestamp=System.currentTimeMillis();
        if(!scheduledReturns.isEmpty())try{updateReturns(timestamp);}
        catch(RuntimeException failure){plugin.getLogger().log(java.util.logging.Level.WARNING,"Ground return pending: storage unavailable",failure);}
        tickFields(timestamp);
        for(var entry:new ArrayList<>(shots.entrySet())){Entity e=Bukkit.getEntity(entry.getKey());if(e==null||!e.isValid()||timestamp>=entry.getValue().expires){if(e!=null)e.remove();shots.remove(entry.getKey());}}
        for(Run r:new ArrayList<>(runs.values())){
        if(!r.fault.isEmpty()){
            if(r.echo!=null)r.echo.sample(timestamp,r.phase,false);
            if(isZombieFaultedRun(r,timestamp)){
                plugin.getLogger().info("Auto-releasing stale faulted site dungeon run: "+r.site.id+" run="+r.id+" fault="+r.fault);
                end(r,"fault_expired");
                continue;
            }
            // Only a proven storage fault may recover itself. Return to the
            // saved phase; never rerun a failed game callback or infer a reward.
            if(r.storageFault&&r.storageRetryAt==0&&r.storageRetryAttempts==0)r.storageRetryAt=timestamp+1000;
            boolean recoveryPresent=r.phase.equals("muster")||r.party.stream().map(ResidentCli::find).anyMatch(p->playing(p)&&r.site.contains(p.getLocation()));
            if(r.storageRetryAt>0&&timestamp>=r.storageRetryAt&&recoveryPresent){
                r.storageRetryAt=0;r.storageRetryAttempts++;
                try{resume(r);notice(r,"§a【"+label(r.site)+"】存档已恢复，继续原场次；未新增奖励或重开场次。");}
                catch(RuntimeException failure){
                    if(failure instanceof StorageUnavailable&&r.storageRetryAttempts<(r.storageFault?5:2))r.storageRetryAt=timestamp+Math.min(5000,1000L*r.storageRetryAttempts);
                    else notice(r,"§c【"+label(r.site)+"】存档仍不可用，原场次保留。请联系服主；恢复后本人用 /mycli dungeon resume。");
                }
            }
            continue;
        }
        int previousStage=r.stage,previousCheckpointRoom=r.checkpointRoom;Location previousCheckpoint=r.checkpoint;String previousPhase=r.phase;Map<UUID,Integer> previousAttendance=new HashMap<>(r.attendance);
        Map<Integer,Set<UUID>> previousRoomAttendance=new LinkedHashMap<>(r.roomAttendance);
        boolean roomCheckpointCommitted=r.phase.equals("returning");
        try{
            if(plugin.trialRescue()!=null && plugin.trialRescue().fallen(rescueKey(r)) && !r.phase.equals("retrying")){
                defeated(r);continue;
            }
            reconcile(r);
            previousAttendance.clear();previousAttendance.putAll(r.attendance);
            if(r.phase.equals("returning")){complete(r);continue;}
            long now=System.currentTimeMillis();if(activeMillis(r.started,r.faultPausedMillis,now)>TIMEOUT_MS){end(r,"time_limit");continue;}
            List<Player> present=present(r);
            arenaBoundary(r,present,now);
            if(r.echo!=null)r.echo.sample(timestamp,r.phase,r.pausedAt==0&&!present.isEmpty());
            if(present.isEmpty() || present.stream().allMatch(plugin::isDowned)
                    && r.party.stream().anyMatch(id->ResidentCli.find(id)==null&&plugin.trialRescue()!=null&&!plugin.trialRescue().downed(id))){
                if(r.pausedAt==0){
                    r.pausedAt=now;
                    var members=java.util.stream.Stream.concat(r.party.stream(),r.absent.stream()).distinct()
                            .map(ResidentCli::find).filter(Objects::nonNull).toList();
                    r.pauseReason=present.isEmpty()?DungeonAdvice.absenceReason(members.stream().anyMatch(Player::isOnline),members.stream().anyMatch(this::playing)):"waiting_for_teammate";
                    if(r.phase.equals("fighting")){r.resets++;r.lastResetReason=r.pauseReason;r.lastResetAt=now;r.phase="moving";}
                    openRejoinWindow(r,now);
                    clean(r);persist();notice(r,"§e【"+label(r.site)+"·暂停】"+pauseLabel(r.pauseReason)+"；5分钟内回场。已清段落保留，未清段落重刷，本次未完成的参战记录不计入结算。");
                    if(r.rejoin!=null)for(Player member:members)if(!r.party.contains(member.getUniqueId())&&rejoinProblem(member,r,now).isEmpty())
                        member.sendMessage("§e【遗迹回场】原场次已保留。回场：/mycli dungeon rejoin "+r.site.id+" "+r.id);
                }
                else if(now-r.pausedAt>REJOIN_MS)end(r,"return_grace_expired");
                continue;
            }
            if(r.pausedAt>0){r.pausedAt=0;String reason=r.pauseReason;r.pauseReason="";persist();notice(r,"§e【"+label(r.site)+"·续接】此前"+pauseLabel(reason)+"；未通关段落重新出怪，已通关进度保留。");}
            if(r.phase.equals("muster")){if(now<r.readyAt)continue;r.phase="moving";persist();}
            if(r.phase.equals("retrying")){
                if(plugin.trialRescue()!=null&&plugin.trialRescue().hasDowned(rescueKey(r))){returnToCheckpoint(r);continue;}
                if(now<r.retryReadyAt)continue;r.phase=r.stage>=r.stages()?"returning":"moving";persist();
            }
            if(r.phase.equals("moving")){
                if((sameArena(r.site)||wildCamp(r.site))&&now<r.readyAt){updateCampBattle(r);continue;}
                if (r.beacon != null && r.room().enemies.isEmpty()) {
                    tickBeaconObjective(r, present, now);
                    continue;
                }
                if(present.stream().noneMatch(p->r.room().contains(p.getLocation()))){
                    if(r.echo!=null)markEchoRoute(r,present);
                    continue;
                }
                if(bossLocked(r)&&bossIntruders(r).findAny().isPresent()){for(Player member:present)lockHint(member,"Boss房间还有非本场队员，请其退出门外；未开始本段战斗、未扣次数。");continue;}
                if(!canSpawn(r.echo==null?waveEnemies(r).size():echoWave(r,0).enemies().size()))continue;
                spawn(r);continue;
            }
            if(!r.phase.equals("fighting"))continue;
            observeRoom(r);
            updateCampBattle(r);
            if(r.invalid){end(r,"missing_or_unloaded_enemy_retry_required");continue;}
            for(UUID id:new ArrayList<>(r.mobs.keySet())){
                Entity e=Bukkit.getEntity(id);if(!(e instanceof Mob mob)||!e.isValid()||mob.isDead()){r.invalid=true;continue;}
                Player nearest=present.stream().filter(p->!plugin.isDowned(p)&&r.room().contains(p.getLocation())).min(Comparator.comparingDouble(p->p.getLocation().distanceSquared(mob.getLocation()))).orElse(null);
                if(nearest!=null){mob.setTarget(ResidentCli.living(nearest));if(!r.room().contains(mob.getLocation())){Location safe=safeSpots(r).stream().filter(l->l.distanceSquared(nearest.getLocation())>=9).findFirst().orElse(null);if(safe!=null)mob.teleport(safe);}}
            }
            if(r.invalid)continue;
            adventureTick(r,present);
            minePads(r,present,now);
            tickAltar(r,present,timestamp);
            if(runs.get(r.site.id)!=r)continue;
            if (r.beacon != null && r.stage == BeaconExpedition.BOSS && !r.beacon.altarDisabled()) {
                tickShock(r, present, now);
                if (!r.phase.equals("fighting") || runs.get(r.site.id) != r) continue;
            }
            if(r.mobs.isEmpty()){
                if(r.echo!=null&&r.echo.hasNext(r.stage)){
                    var next=echoWave(r,r.echo.wave+1);
                    if(!r.echo.waiting()){
                        clearShots(r);
                        r.echo.schedule(timestamp);
                        notice(r,"§d"+next.name()+"即将出现。"+next.tactic());
                    }
                    if(timestamp<r.echo.nextAt||!canSpawn(next.enemies().size())
                            ||present.stream().noneMatch(p->!plugin.isDowned(p)&&r.room().contains(p.getLocation())))continue;
                    r.echo.advance();
                    spawn(r);
                    continue;
                }
                Set<UUID> credited=new LinkedHashSet<>(r.roomParticipants);credited.retainAll(r.attendance.keySet());
                r.roomAttendance.put(r.stage,Set.copyOf(credited));
                for(UUID id:credited)r.attendance.merge(id,1,Integer::sum);
                String challengeContext=rescueKey(r)+":"+r.stage+":"+r.attempt;
                Set<UUID> challengePresent=present(r).stream().filter(p->r.room().contains(p.getLocation())&&credited.contains(p.getUniqueId())).map(Player::getUniqueId).collect(java.util.stream.Collectors.toSet());
                Player anchor=present.stream().filter(p->r.room().contains(p.getLocation())&&AgentFriendPlugin.safeLanding(p.getLocation().getBlock())).findFirst().orElse(null);
                if(anchor!=null){r.checkpoint=anchor.getLocation().clone();r.checkpointRoom=r.stage+1;}
                var clearedRoom = r.room();
                if(r.stage==0&&r.adventure!=null)r.adventure.lock(r.party);
                String roomName=clearedRoom.name;clean(r);r.stage++;r.attempt=0;r.phase=r.stage==r.stages()?"returning":"moving";
                if(sameArena(r.site))r.readyAt=now+6000;
                persist();
                roomCheckpointCommitted=true;
                // Eligibility comes from this room, before the next room is entered.
                for(UUID id:challengePresent){
                    Player member=ResidentCli.find(id);
                    if(member!=null&&plugin.skillAssessments()!=null){
                        if(challengePresent.size()>=2)plugin.skillAssessments().teamRoomClear(member,challengeContext,r.started);
                        else if(plugin.trialRescue()!=null)plugin.trialRescue().companionClear(member,challengeContext,clearedRoom::contains);
                    }
                }
                if(r.stage==1&&r.adventure!=null&&r.adventure.voting())tell(r,"§6【日晷的抉择】"+r.adventure.step());
                if(plugin.trialRescue()!=null)plugin.trialRescue().reviveTeam(rescueKey(r),"room_cleared");
                DungeonRecovery.apply(plugin, present(r).stream()
                    .filter(p -> credited.contains(p.getUniqueId()) && clearedRoom.contains(p.getLocation())).toList(), r.site.id, r.stage);
                if(plugin.lifeChallenges()!=null)plugin.lifeChallenges().roomCleared(challengeContext,challengePresent);
                for(UUID id:r.party){Player p=ResidentCli.find(id);if(p!=null)p.sendMessage((credited.contains(id)?"§a":"§e")+"【"+label(r.site)+"·参战登记】"+roomName+"："+(credited.contains(id)?"已记录本段参战":"本段尚无参战记录")+"；累计 "+r.attendance.getOrDefault(id,0)+"/"+r.stages()+"。中途离开仍保留已经完成的登记。");}
                if(wildCamp(r.site))notice(r,"§a营地标记敌人已清掉！正在把战利品放进外哨宝箱 "+campOutpost.chestPoint()+"，无须救人或交任务。");
                else if(sameArena(r.site))notice(r,r.phase.equals("returning")?"§6【全部波次已清】正在生成本场战利品掉落。":"§a【第"+r.stage+"波已清】留在当前战场，第"+(r.stage+1)+"/"+r.stages()+"波将在6秒后出现。");
                else notice(r,"§a战斗室已清理；"+(r.phase.equals("returning")?"全场通关，正在为所有真实参战者登记奖励，无须返回首室。":"步行前往下一室："+r.room().name+" "+r.room().x+","+r.room().y+","+r.room().z));
                if(!r.phase.equals("returning")){
                    Room next=r.room();
                    for(Player player:present)if(player.isOnline()){
                        player.sendTitle("§a"+roomName+" · 已攻克","§e下一步：前往"+next.name,5,38,10);
                        if(r.echo!=null)player.sendMessage("§e【行进指引】沿紫色粒子和柱廊前进："+EchoCitadel.route(r.stage)
                            +"。进到目标房间即开战。");
                        else if(!next.hint.isBlank())player.sendMessage("§e【行进指引】"+next.hint);
                    }
                }
                if(r.phase.equals("returning"))complete(r);
            }
        }catch(RuntimeException e){
            plugin.getLogger().log(java.util.logging.Level.WARNING,"Site dungeon paused for explicit retry: "+r.site.id+" run="+r.id+" phase="+previousPhase,e);
            clean(r);
            if(!roomCheckpointCommitted){
                if(previousStage==0&&r.adventure!=null)r.adventure.unlock();
                r.stage=previousStage;r.attendance.clear();r.attendance.putAll(previousAttendance);r.roomAttendance.clear();r.roomAttendance.putAll(previousRoomAttendance);
                r.checkpoint=previousCheckpoint;r.checkpointRoom=previousCheckpointRoom;
                r.phase=previousPhase.equals("fighting")?"moving":previousPhase;
            }
            r.pausedAt=System.currentTimeMillis();r.pauseReason="runtime_error";
            if(!roomCheckpointCommitted&&previousPhase.equals("fighting")){r.resets++;r.lastResetReason="runtime_error";r.lastResetAt=r.pausedAt;}
            r.fault=Objects.toString(e.getMessage(),"runtime_error");
            r.storageFault=e instanceof StorageUnavailable&&!Boolean.TRUE.equals(DurableConfigStore.audit(plugin).get("commitUnknown"));
            if(r.storageFault&&r.storageRetryAttempts<5)r.storageRetryAt=r.pausedAt+1000;
            try{persist();}catch(RuntimeException save){plugin.getLogger().log(java.util.logging.Level.WARNING,"Site dungeon fault checkpoint not saved: "+r.site.id,save);}
            String progress=roomCheckpointCommitted?"已保存本段通关与参战进度，后续登记尚未完成，不重刷已保存的房间":"本段未结算";
            notice(r,"§c"+label(r.site)+"已暂停："+faultHint(r)+"。"+progress+"，故障等待不计挑战时限；解决后 /mycli dungeon resume 重试，或 /mycli dungeon leave 退出。resume 是副本操作，不要加 cast 或副本ID。");
        }
        }
    }
    static long activeMillis(long started,long faultPausedMillis,long now){return Math.max(0,now-started-faultPausedMillis);}
    private void resume(Run r){
        String fault=r.fault,reason=r.pauseReason;long paused=r.pausedAt,excluded=r.faultPausedMillis;boolean storageFault=r.storageFault;
        RejoinWindow before=r.rejoin;long now=System.currentTimeMillis();
        r.faultPausedMillis+=Math.max(0,now-Math.max(r.started,paused));
        r.fault="";r.storageFault=false;r.pausedAt=now;r.pauseReason="recovery_return";r.rejoin=null;
        openRejoinWindow(r,now);
        try{persist();}catch(RuntimeException failure){
            r.fault=fault;r.storageFault=storageFault;r.pausedAt=paused;r.pauseReason=reason;r.faultPausedMillis=excluded;r.rejoin=before;throw failure;
        }
        r.storageRetryAt=0;
    }

    private boolean canRejoinStorageFault(Player p, Run r) {
        return r.party.isEmpty() && r.storageFault && r.fault.equals("data_unavailable")
            && r.attendance.getOrDefault(p.getUniqueId(), 0) > 0 && !r.declined.contains(p.getUniqueId())
            && own(p) == null && playing(p) && !roomVisitor(p) && !plugin.isDowned(p)
            && !plugin.dungeonParticipant(p) && !plugin.pvpParticipant(p);
    }

    private void resumePlayer(Player p) {
        Run run = own(p);
        boolean returningMember = run == null;
        if (returningMember) {
            List<Run> paused = runs.values().stream().filter(r -> canRejoinStorageFault(p, r)).toList();
            if (paused.size() == 1) {
                Run recorded = paused.getFirst();
                if (!recorded.site.contains(p.getLocation())) {
                    result(p, "resume", recorded.site.id, "walk_to_site", Map.of(
                        "errorMessage", "回到原遗迹范围才可续接这份旧存档",
                        "nextCommand", "/mycli dungeon travel " + recorded.site.id));
                    return;
                }
                conquestAdmission(p, recorded.site);
                require(DungeonLoadout.missing(p).isEmpty(),"equipment_required");
                run = recorded;
            }
        }
        require(run != null && !run.fault.isEmpty(), "not_fault_paused");
        require(!Boolean.TRUE.equals(DurableConfigStore.audit(plugin).get("commitUnknown")), "data_unavailable");
        if (returningMember) run.party.add(p.getUniqueId());
        try { resume(run); }
        catch (RuntimeException failure) {
            if (returningMember) run.party.remove(p.getUniqueId());
            throw failure;
        }
        runResult(p, "resume", run.site.id, run.id);
        p.sendMessage("§a原地下城场次已恢复，已清进度保留。请在5分钟内到目标房间。查询 /mycli dungeon status " + run.site.id);
    }
    private String faultHint(Run r){
        if(r.fault.equals("data_unavailable")&&Boolean.TRUE.equals(DurableConfigStore.audit(plugin).get("commitUnknown")))return "存储提交结果未知，原始提交文件已保留；请运营核对真实状态，勿重复开场、领奖或清空任务";
        if(r.storageFault)return "已确认存储故障，原存档与计时保留；原队伍回到遗迹后自动核对恢复，勿重开或重复领奖";
        if(r.fault.equals("camp_spawn_points_obstructed"))return "已勘察的出怪点被占用或现场发生变化。队员先让出周围空地，不拆原建筑；仍不成功请服主核查标记位置";
        var advice=ActionFeedback.advice("dungeon",r.fault,r.site.id);return advice==null?"现场暂不可确认，请先查当前活动并联系服主":advice.message();
    }
    private List<Location> safeSpots(Run r){
        World w=Bukkit.getWorld(r.site.world);Room room=r.room();List<Location> spots=new ArrayList<>();List<Player> present=present(r);
        Set<String> seen=new HashSet<>();
        double clearance=room.radius<=3?4:9;
        // 1. Try configured spawn points first (with +-2 vertical tolerance for uneven natural terrain).
        for(List<Integer> point:room.spawnPoints){
            int x=point.get(0),y0=point.get(1),z=point.get(2);if(!w.isChunkLoaded(x>>4,z>>4))continue;
            for(int dy:new int[]{0,1,-1,2,-2}){
                Location at=validSpawnAt(w,x,y0+dy,z,present,clearance,true);
                if(at!=null&&seen.add(x+","+((int)at.getY())+","+z)){spots.add(at);break;}
            }
        }
        // 2. Fallback to scanning the room radius on solid ground if fixed points are obstructed/mid-air.
        int wanted=Math.max(4,waveEnemies(r).size());
        if(spots.size()<wanted){
            for(boolean strictFlat:new boolean[]{true,false}){
                double distSq=strictFlat?clearance:2.25;
                for(int dx=-room.radius;dx<=room.radius;dx++)for(int dz=-room.radius;dz<=room.radius;dz++){
                    int x=room.x+dx,z=room.z+dz;if(!w.isChunkLoaded(x>>4,z>>4))continue;
                    for(int dy:new int[]{0,1,-1,2,-2,3,-3}){
                        int y=room.y+dy;
                        Location at=validSpawnAt(w,x,y,z,present,distSq,strictFlat);
                        if(at!=null&&seen.add(x+","+y+","+z)){spots.add(at);break;}
                    }
                }
                if(spots.size()>=wanted)break;
            }
        }
        return spots;
    }
    private static Location validSpawnAt(World w,int x,int y,int z,List<Player> present,double clearanceSq,boolean strictFlat){
        if(y<=w.getMinHeight()+1||y>=w.getMaxHeight()-2)return null;
        Block feet=w.getBlockAt(x,y,z),head=feet.getRelative(0,1,0),floor=feet.getRelative(0,-1,0);
        if(!feet.isPassable()||!head.isPassable()||!floor.getType().isSolid()
            ||HAZARDS.contains(feet.getType())||HAZARDS.contains(head.getType())||HAZARDS.contains(floor.getType()))return null;
        if(feet.isLiquid()||head.isLiquid())return null;
        if(strictFlat?!flatSpawnSupport(floor):floor.getType().name().endsWith("_LEAVES"))return null;
        Location at=new Location(w,x+.5,y,z+.5);
        return present.stream().noneMatch(p->p.getLocation().distanceSquared(at)<clearanceSq)?at:null;
    }
    static boolean flatSpawnSupport(Block floor){
        String name=floor.getType().name();
        // Double slabs have a complete top surface. Half slabs and stairs still
        // need another surveyed point; legacy map IDs alone do not prove shape.
        return floor.getType().isSolid()&&!name.endsWith("_LEAVES")&&!name.endsWith("_STAIRS")
                &&(!name.endsWith("_SLAB")||floor.getBlockData() instanceof Slab slab&&slab.getType()==Slab.Type.DOUBLE);
    }
    private void markEchoRoute(Run r,List<Player> present){
        for(Player p:present)for(var point:EchoCitadel.route(r.stage)){
            Location mark=new Location(p.getWorld(),point.get(0)+.5,point.get(1)+.1,point.get(2)+.5);
            if(p.getLocation().distanceSquared(mark)<196)
                p.spawnParticle(Particle.DUST,mark,4,.25,.07,.25,0,new Particle.DustOptions(org.bukkit.Color.FUCHSIA,1.2f));
        }
    }
    private List<DungeonWaveCatalog.Enemy> waveEnemies(Run r){return sameArena(r.site)?EncounterDesign.pressure(r.mode.id,r.stage,r.room().enemies):r.room().enemies;}
    private void spawn(Run r){
        Room room=r.room();
        var wave=r.echo==null?null:echoWave(r,r.echo.wave);
        var enemies=wave==null?waveEnemies(r):wave.enemies();
        List<Location> spots=safeSpots(r);
        require(spots.size()>=enemies.size(),room.spawnPoints.isEmpty()?"room_blocked_clear_floor_and_retry":"camp_spawn_points_obstructed");
        Collections.shuffle(spots);
        if(sameArena(r.site)||wildCamp(r.site)||authored(r.site))spots=new ArrayList<>(EncounterDesign.spread(spots,enemies.size()));
        if(wave!=null&&wave.sideFlank()){
            var order=new ArrayList<Location>();
            spots.stream().min(Comparator.comparingDouble(Location::getX)).ifPresent(order::add);
            if(r.mode!=Mode.NORMAL){
                spots.stream().filter(at->!order.contains(at)).max(Comparator.comparingDouble(Location::getX)).ifPresent(order::add);
            }
            spots.removeAll(order);spots.addAll(0,order);
        }
        try{
            for(int i=0;i<enemies.size();i++){
                var spec=enemies.get(i);Location at=spots.get(i);Chunk chunk=at.getChunk();if(r.held.add(chunk))chunk.addPluginChunkTicket(plugin);
                Mob mob=spec.spawn(at,r.mode!=Mode.NORMAL||r.site.conquestFloor>0);
                r.mobs.put(mob.getUniqueId(),spec);
                mob.addScoreboardTag(TAG);mob.addScoreboardTag("afu_site_"+r.site.id);spec.equip(mob,r.mode.health*(1+(sameArena(r.site)||wildCamp(r.site)?Math.min(4,Math.max(0,r.party.size()-1)):Math.max(0,r.party.size()-1))*.2));
                String enemyName=spec.name().isEmpty()?(mob.getCustomName()==null?mob.getType().name():ChatColor.stripColor(mob.getCustomName())):spec.name();
                mob.setCustomName("§c"+r.site.name+" · "+enemyName);mob.setCustomNameVisible(true);
                r.mobs.put(mob.getUniqueId(),spec);
                if(wave!=null&&wave.move()!=null)registerBossMove(r,room,mob,wave.move());
                if(sameArena(r.site)){
                    mob.getWorld().spawnParticle(Particle.SOUL_FIRE_FLAME,at.clone().add(0,.6,0),18,.2,.6,.2,.03);
                    if(spec.name().equals("寒骨射手"))registerBossMove(r,room,mob,DungeonEnemyMoves.Move.CRYPT_BARRAGE);
                    if(spec.name().equals("毒雾祭司"))registerBossMove(r,room,mob,DungeonEnemyMoves.Move.CRYPT_MIASMA);
                    if(r.stage==r.stages()-1&&spec.health()>=100){
                        designedPhases.put(mob.getUniqueId(),0);
                        registerBossMove(r,room,mob,mob.getType()==EntityType.WITCH?DungeonEnemyMoves.Move.CRYPT_MIASMA:DungeonEnemyMoves.Move.GRAVE_CLEAVE);
                    }
                }
                if(r.enemyMoves && authored(r.site) && r.stage==1 && r.stage<r.stages()-1 && i==0) {
                    DungeonEnemyMoves.Move elite=switch(r.site.id){
                        case "undead_crypt" -> DungeonEnemyMoves.Move.CRYPT_BARRAGE;
                        case "creeping_crypt" -> DungeonEnemyMoves.Move.CRYPT_MIASMA;
                        case "corsair_cove" -> DungeonEnemyMoves.Move.BROADSIDE;
                        case "ember_foundry" -> DungeonEnemyMoves.Move.QUAKE;
                        case "frost_keep" -> DungeonEnemyMoves.Move.FROST_LINE;
                        case "sky_watch" -> DungeonEnemyMoves.Move.GALE;
                        case "winter_manor" -> DungeonEnemyMoves.Move.BELL;
                        default -> null;
                    };
                    if((r.mode!=Mode.NORMAL || r.site.id.equals("undead_crypt")) && elite!=null)registerBossMove(r,room,mob,elite);
                }
                if(r.enemyMoves&&r.stage==r.stages()-1){
                    var boss=BOSS_SKILLS.get(r.site.id);
                    if(boss!=null&&boss.type()==spec.type()&&boss.name().equals(spec.name()))
                        registerBossMove(r,room,mob,boss.move());
                }
                if (r.beacon != null && r.stage == BeaconExpedition.BOSS && i == 0) {
                    r.boss = mob.getUniqueId();
                    r.nextShock = System.currentTimeMillis() + 6000;
                }
            }
            if(!r.phase.equals("fighting"))r.attempt++;
            r.phase="fighting";r.invalid=false;
            adventureSpawn(r);
            if(guarded(r))notice(r,"§e【破阵】先击败"+priority(r.site)+"，解除首领的25%减伤。");
            if(authored(r.site)&&!mineLayout(r.site))notice(r,"§6【"+room.name+"】"+room.hint);
            if(mineLayout(r.site)){
                r.minePadReady=0;
                notice(r,"§6【矿城】"+room.hint);
            }
            if(r.echo!=null)r.echo.spawn(r.stage);
            observeRoom(r);persist();updateCampBattle(r);
            if(sameArena(r.site))Bukkit.getWorld(r.site.world).playSound(room.center(Bukkit.getWorld(r.site.world)),Sound.ENTITY_EVOKER_PREPARE_SUMMON,.8f,.8f);
            if(sameArena(r.site))notice(r,"§c【第"+(r.stage+1)+"/"+r.stages()+"波开战】"+enemies.size()+"只标记敌人。清完本波自动进入下一波，不用换房间；最后一波清完即通关掉落奖励。");
            else if(wave==null)notice(r,"§c"+room.name+"："+enemies.size()+"个标记敌人（本室第"+r.attempt+"次出怪）。在室内参战、实际命中或援助队友会记录；不要求最后一刻留在室内。");
            else notice(r,"§d【"+room.name+" "+(r.echo.wave+1)+"/"+EchoCitadel.waves(r.stage)+"】"+wave.name()+" · "+enemies.size()+"名敌人。"+wave.tactic());
        }catch(RuntimeException e){clean(r);r.phase="moving";throw e;}
    }
    private void registerBossMove(Run r,Room room,Mob mob,DungeonEnemyMoves.Move move){
        var scope=new DungeonEnemyMoves.Scope(
            ()->runs.get(r.site.id)==r&&r.room()==room&&r.phase.equals("fighting")&&r.pausedAt==0&&r.fault.isEmpty()
                &&!r.invalid&&r.mobs.containsKey(mob.getUniqueId()),
            ()->present(r).stream().filter(p->room.contains(p.getLocation())).toList(),room::contains);
        plugin.dungeonEnemyMoves().register(mob,move,scope);
    }
    private void tickAltar(Run r,List<Player> present,long now){
        if(!r.altarTactics||r.stage!=r.stages()-1||!plugin.nativeRpg().healingCircleEnabled())return;
        Mob boss=altarBoss(r);
        if(boss==null){r.poison=null;return;}
        if(r.poison==null)r.poison=new AltarPoison();
        r.poison.tick(boss,present.stream().filter(p->r.room().contains(p.getLocation())&&plugin.nativeRpgMayAct(p)).toList(),now);
    }
    private Mob altarBoss(Run r){
        for(var enemy:r.mobs.entrySet()){
            if(!AltarPoison.BOSS.equals(enemy.getValue().mythic()))continue;
            if(Bukkit.getEntity(enemy.getKey()) instanceof Mob living&&living.isValid()&&!living.isDead())return living;
        }
        return null;
    }
    boolean interruptAltar(Player caster,boolean apply){
        Run r=runs.get(AltarPoison.SITE);
        if(r==null||r.poison==null||!companionCombatPosition(r,caster,caster.getLocation()))return false;
        Mob boss=altarBoss(r);
        if(boss==null||caster.getLocation().distanceSquared(boss.getLocation())>100||!caster.hasLineOfSight(boss)
                ||!r.poison.interrupt(System.currentTimeMillis(),apply))return false;
        if(apply){
            boss.getWorld().spawnParticle(Particle.ENCHANT,boss.getLocation().add(0,1,0),16,.2,.35,.2,.07);
            notice(r,"§b祭仪师的毒藤读条已被打断。");
        }
        return true;
    }

    private void tickShock(Run r, List<Player> present, long now) {
        if (r.boss == null || !(Bukkit.getEntity(r.boss) instanceof Mob boss) || boss.isDead()) {
            r.shock = null;
            return;
        }
        Shock shock = r.shock;
        if (shock == null && now >= r.nextShock) {
            int seconds = r.shockCount++ == 0 && r.beacon.opening() == BeaconExpedition.Opening.SCOUT ? 4 : 2;
            r.shock = new Shock(boss.getLocation(), now + seconds * 1000L);
            notice(r, "§c守关者蓄力震地！" + seconds + "秒后命中红圈。离开标记中心4格，或撤回廊道。");
            shock = r.shock;
            // Scout intelligence extends the first tell of this fight only.
            r.nextShock = Long.MAX_VALUE;
        }
        if (shock == null) return;
        Location center = shock.center;
        if (now >= shock.resolvesAt) {
            r.shock = null;
            r.nextShock = now + 12_000;
            for (Player p : present) {
                Location at = p.getLocation();
                if (r.phase.equals("fighting") && r.room().contains(at) && !plugin.isDowned(p)
                        && Math.abs(at.getY() - center.getY()) <= 2
                        && Math.hypot(at.getX() - center.getX(), at.getZ() - center.getZ()) <= SHOCK_RADIUS) {
                    p.damage(SHOCK_DAMAGE, boss);
                }
            }
            center.getWorld().playSound(center, Sound.ENTITY_IRON_GOLEM_HURT, .9f, .65f);
            return;
        }
        var dust = new Particle.DustOptions(Color.RED, 1.4f);
        for (int i = 0; i < 24; i++) {
            double angle = i * Math.PI / 12;
            Location at = center.clone().add(Math.cos(angle) * SHOCK_RADIUS, .23, Math.sin(angle) * SHOCK_RADIUS);
            center.getWorld().spawnParticle(Particle.DUST, at, 1, 0, 0, 0, 0, dust);
        }
    }

    private boolean rewardEligible(Run r, UUID id) {
        if (r.beacon == null) return r.attendance.getOrDefault(id, 0) > 0;
        return r.roomAttendance.entrySet().stream().anyMatch(room -> room.getKey() != BeaconExpedition.BRIEFING
            && room.getKey() != BeaconExpedition.CAMP && room.getValue().contains(id));
    }

    private void completeCamp(Run r){
        // New outdoor encounters use one real shared chest batch per original run. Old receipts and
        // old two-room checkpoints still use the original settlement path below.
        String plan=ROOT+".on-site-plans."+r.id;
        if(!plugin.getConfig().contains(plan)){
            var recipients=r.attendance.keySet().stream().filter(id->rewardEligible(r,id)&&siteRewardSlot(r,id,day()).equals("eligible")).map(UUID::toString).toList();
            var relic=DungeonRelics.at(r.site.id);
            var rare=r.attendance.keySet().stream().filter(id->rewardEligible(r,id)&&r.roomAttendance.getOrDefault(r.stages()-1,Set.of()).contains(id)
                &&relic!=null&&!relicClaimed(id,r.site.id)&&receipt(id,r.site.id)==null).map(UUID::toString).toList();
            atomic(()->plugin.getConfig().createSection(plan,Map.of("day",day(),"recipients",recipients,"relicRecipients",rare)));
        }
        String rewardDay=plugin.getConfig().getString(plan+".day");
        var recipients=plugin.getConfig().getStringList(plan+".recipients").stream().map(UUID::fromString).toList();
        var relicRecipients=plugin.getConfig().getStringList(plan+".relicRecipients").stream().map(UUID::fromString).toList();
        require(rewardDay!=null&&rewardDay.matches("[0-9]{4}-[0-9]{2}-[0-9]{2}"),"data_unavailable");
        require(recipients.stream().allMatch(r.attendance::containsKey)&&relicRecipients.stream().allMatch(r.attendance::containsKey),"reward_plan_invalid");
        var loot=new ArrayList<ItemStack>();
        for(UUID id:recipients){
            loot.add(new ItemStack(Material.EMERALD,r.site.emeralds*r.mode.reward));
            if(wildCamp(r.site)){
                loot.add(new ItemStack(Material.ARROW,32*r.mode.reward));loot.add(new ItemStack(Material.COOKED_BEEF,8));loot.add(new ItemStack(Material.IRON_INGOT,4));
            }else{
                loot.add(new ItemStack(r.site.bonus,r.site.bonusCount*r.mode.reward));loot.add(new ItemStack(Material.BREAD,4));
            }
        }
        var relic=DungeonRelics.at(r.site.id);
        for(UUID id:relicRecipients)if(relic!=null)loot.add(DungeonRelics.create(relic,r.mode.ordinal(),java.util.concurrent.ThreadLocalRandom.current()));
        Location dropAt=r.room().center(Bukkit.getWorld(r.site.world));
        if(sameArena(r.site)){
            if(!AgentFriendPlugin.safeLanding(dropAt.getBlock())){
                var spots=safeSpots(r);require(!spots.isEmpty(),"arena_reward_drop_unavailable");dropAt=spots.getFirst();
            }
            campOutpost.drop(r.id,dropAt.clone().add(0,.5,0),loot);
        }else campOutpost.publish(r.id,loot);
        atomic(()->{
            for(UUID id:recipients){
                plugin.getConfig().set(ROOT+".claimed."+id+"."+r.site.id,rewardDay);
                plugin.getConfig().set(ROOT+".on-site-issued."+r.id+"."+id,true);
            }
            for(UUID id:relicRecipients){plugin.getConfig().set(relicPath(id,r.site.id),r.id);plugin.getConfig().set(ROOT+".on-site-issued."+r.id+"."+id,true);}
            for(UUID id:r.attendance.keySet())if(rewardEligible(r,id)){
                Player p=ResidentCli.find(id);if(p!=null)plugin.taskMarket().worldAction(p,GuildManager.Goal.SITE_CLEAR,r.site.id,"site:"+r.id,r.started,false);
            }
        });
        for(UUID id:r.attendance.keySet())if(rewardEligible(r,id)){
            Player p=ResidentCli.find(id);if(p==null)continue;
            plugin.nativeSiteCompleted(p,r.site.id,r.id);
            if(plugin.nativeRpgSelected()&&plugin.skillAssessments()!=null&&missingRooms(r,id).isEmpty()&&unverifiedRooms(r).isEmpty())
                plugin.skillAssessments().siteCompleted(p,r.site.id,r.id,r.started);
            if(loot.isEmpty()){
                p.sendTitle("§6通关","§f全部敌人已清，今日奖励不重复发放",5,80,20);
                p.sendMessage("§6【通关】全部敌人已清。今日奖励已领取，本场不再重复生成物品；现场剩余战利品保持原样，可继续探索。");
            }else if(sameArena(r.site)){
                p.sendTitle("§6通关","§f"+r.stages()+"波敌人已全部清掉，战利品已掉落",5,80,20);
                p.sendMessage("§6【通关】"+r.site.name+"全部"+r.stages()+"波已清。战利品掉落在 "+dropAt.getBlockX()+","+dropAt.getBlockY()+","+dropAt.getBlockZ()+"，直接捡取；原路离开后可继续探索。无须交任务或找下一间房。");
            }else p.sendMessage("§6营地12名敌人已清，战利品已放入外哨宝箱 "+campOutpost.chestPoint()+"。直接开箱拿走；无须救人或交任务，接着继续探索。");
        }
        for(Player viewer:ResidentCli.online())if(!r.party.contains(viewer.getUniqueId())&&!ResidentCli.isResident(viewer.getUniqueId())
                &&viewer.getWorld().getName().equals(r.site.world)&&r.room().contains(viewer.getLocation()))
            viewer.sendTitle("§6战区通关","§f全部敌人已清，参战者可收取本场战利品",5,80,20);
        end(r,"completed");
    }
    private void complete(Run r){
        if(wildCamp(r.site)&&r.site.rooms.size()==1||sameArena(r.site)){completeCamp(r);return;}
        // A contribution belongs to its real UUID, even after departure or
        // disconnect. Snapshot once; receipt creation remains atomic/idempotent.
        var newlyEligible=new ArrayList<Player>();
        for(UUID id:new LinkedHashSet<>(r.attendance.keySet())){
            if(!rewardEligible(r,id))continue;
            Player participant=ResidentCli.find(id);
            if(participant!=null&&plugin.nativeRpgSelected()&&plugin.skillAssessments()!=null
                    &&missingRooms(r,id).isEmpty()&&unverifiedRooms(r).isEmpty())
                plugin.skillAssessments().siteCompleted(participant,r.site.id,r.id,r.started);
            String rewardDay=day();
            boolean bossParticipant=r.roomAttendance.getOrDefault(r.stages()-1,Set.of()).contains(id);
            int bonusCount=r.beacon==null?r.site.bonusCount:r.beacon.rewardCount(r.site.bonusCount);
            boolean grantLoot=siteRewardSlot(r,id,rewardDay).equals("eligible");
            var relic=DungeonRelics.at(r.site.id);
            boolean grantRelic=SiteRewardPolicy.relicEligible(relic!=null&&bossParticipant,relicClaimed(id,r.site.id),
                    receipt(id,r.site.id)!=null,r.id.equals(plugin.getConfig().getString(ROOT+".claimed-runs."+id+"."+r.site.id)));
            boolean grantCircle=r.altarTactics&&bossParticipant&&!circleReward(id)&&plugin.nativeRpg().healingCircleEnabled();
            if(!grantLoot&&!grantRelic&&!grantCircle)continue;
            atomic(()->{
                if(grantLoot||grantRelic){
                    String path=ROOT+".receipts."+id+"."+r.site.id;
                    var saved=plugin.getConfig().createSection(path,Map.of("day",rewardDay,"run",r.id,"started-at",r.started,
                            "emeralds",grantLoot?r.site.emeralds*r.mode.reward:0,"item",r.site.bonus.name(),
                            "count",grantLoot?bonusCount*r.mode.reward:0,"bossParticipant",bossParticipant));
                    if(grantRelic){
                        saved.set("relic",DungeonRelics.create(relic,r.mode.ordinal(),java.util.concurrent.ThreadLocalRandom.current()));
                        saved.set("relic-only",!grantLoot);
                    }
                    if(r.site.conquestFloor>0&&bossParticipant)plugin.getConfig().set(ROOT+".conquest-proofs."+id+"."+r.site.conquestFloor,r.id);
                }
                if(grantCircle)plugin.getConfig().set(circleProof(id),r.id);
            });
            if(participant!=null&&grantCircle)newlyEligible.add(participant);
            Player p=participant;if(p!=null&&(grantLoot||grantRelic)){
                applyCompletion(p,r.site.id,receipt(id,r.site.id));
                p.sendMessage(wildCamp(r.site)
                    ?"§6这份旧版营地场次已结算，原奖励凭据保留。可用 /mycli dungeon claim 领取。新的野外敌群战利品会直接放进现场宝箱。"
                    :"§6"+r.site.name+"已通关。罗盘 → 遗迹地下城 → "+r.site.name+" → 领取奖励。"
                        +(grantRelic?" §d本次发现秘宝「"+relic.name()+"」。":""));
            }
        }
        end(r,"completed");
        for(Player p:newlyEligible)announceCircleReward(p,r);
    }
    private void announceCircleReward(Player p,Run r){
        var circle=plugin.nativeRpg().state(p).getAsJsonObject("healingCircle");
        if(circle==null||circle.get("learned").getAsBoolean())return;
        p.sendMessage("§a【翠藤古神祭坛】已取得治愈之环学习资格。打开本处结算菜单可免费学习并装入轮盘。");
        if(!ResidentCli.isResident(p.getUniqueId())&&p.isOnline()&&r.party.contains(p.getUniqueId())
                &&p.getOpenInventory().getTopInventory().getType()==org.bukkit.event.inventory.InventoryType.CRAFTING)open(p,r.site.id);
    }
    private void applyCompletion(Player p,String id,ConfigurationSection saved){
        Site s=sites.get(id);if(saved==null||s==null)return;String run=saved.getString("run");
        // Old full-exploration receipts predate this field and remain valid.
        boolean boss=saved.getBoolean("bossParticipant",true);
        if(s.conquestFloor>0&&boss&&plugin.combatRpg()!=null)plugin.combatRpg().formalClear(run,p,s.conquestFloor);
        if(s.conquestFloor==0||boss)plugin.nativeSiteCompleted(p,id,run);
    }
    private void clearShots(Run r){for(var entry:new ArrayList<>(shots.entrySet()))if(entry.getValue().run==r){Entity e=Bukkit.getEntity(entry.getKey());if(e!=null)e.remove();shots.remove(entry.getKey());}}
    private void clean(Run r) {
        liftCart.stop(r.id);
        BossBar campBar=campBars.remove(r.id);if(campBar!=null)campBar.removeAll();
        r.poison=null;
        if(r.echo!=null)r.echo.resetRoom();
        for (var entry : new ArrayList<>(shots.entrySet())) if (entry.getValue().run == r) {
            Entity entity = Bukkit.getEntity(entry.getKey());
            if (entity != null) entity.remove();
            shots.remove(entry.getKey());
        }
        for (UUID id : r.mobs.keySet()) {
            designedPhases.remove(id);
            Entity entity = Bukkit.getEntity(id);
            if (entity != null) entity.remove();
        }
        r.mobs.clear();
        r.hits.clear();
        r.roomParticipants.clear();
        for (Chunk chunk : r.held) chunk.removePluginChunkTicket(plugin);
        r.held.clear();
        clearEscort(r);
        r.boss = null;
        r.shock = null;
        r.nextShock = 0;
        r.shockCount = 0;
        r.beaconPromptStage = -1;
    }
    private void end(Run r,String reason){
        Map<UUID,Map<String,Object>> outcomes=new LinkedHashMap<>();for(UUID id:r.attendance.keySet())outcomes.put(id,outcome(r,id,reason));
        Map<UUID,ScheduledReturn> returns=new LinkedHashMap<>();
        long endedAt=System.currentTimeMillis();
        boolean evacuate=reason.equals("completed")&&shared(r.site);
        if(reason.equals("completed")&&autoExit(r.site)){
            long due=endedAt+RETURN_DELAY_MS;
            var audience=new LinkedHashSet<>(r.party);
            if(evacuate){
                audience.addAll(r.absent);
                for(Player visitor:ResidentCli.online())if(playing(visitor)&&!roomVisitor(visitor)
                        &&r.site.contains(visitor.getLocation())&&r.site.rooms.stream().anyMatch(room->room.contains(visitor.getLocation())))audience.add(visitor.getUniqueId());
            }
            for(UUID id:audience){
                var p=ResidentCli.find(id);
                if(evacuate&&ResidentCli.isResident(id)&&!r.party.contains(id))continue;
                boolean here=p!=null&&p.isOnline();
                if(here&&(!atReturnPoint(r.site,p.getLocation())||roomVisitor(p)||own(p)!=null&&own(p)!=r))continue;
                if(!here&&(!evacuate||ResidentCli.isResident(id)||!r.attendance.containsKey(id)))continue;
                returns.put(id,new ScheduledReturn(r.site.id,r.id,due));
            }
        }
        runs.remove(r.site.id);
        try{persist(()->{
            plugin.getConfig().set(ROOT+".cooldowns."+r.site.id,endedAt+(evacuate?RETURN_DELAY_MS:0));
            plugin.getConfig().set(ROOT+".last-outcomes."+r.site.id,null);
            plugin.getConfig().createSection(ROOT+".last-outcomes."+r.site.id,Map.of("run",r.id,"reason",reason,"endedAt",endedAt,"clearedRooms",r.stage,"requiredRooms",r.stages(),"resets",r.resets,"lastResetReason",r.lastResetReason));
            outcomes.forEach((id,data)->saveOutcome(id,r.site.id,data));
            returns.forEach((id,scheduled)->{
                String path=returnPath(id);plugin.getConfig().set(path,null);
                plugin.getConfig().createSection(path,Map.of("site",scheduled.site(),"run",scheduled.run(),"dueAt",scheduled.dueAt()));
            });
        });}catch(RuntimeException e){runs.put(r.site.id,r);throw e;}
        scheduledReturns.putAll(returns);
        if(evacuate)for(UUID id:returns.keySet()){
            var viewer=ResidentCli.find(id);
            if(viewer!=null&&viewer.isOnline()){
                viewer.sendTitle("§6"+r.site.name+" · 已通关","§f30秒后离场 · 场地随后恢复2分钟",5,75,10);
                viewer.playSound(viewer.getLocation(),Sound.UI_TOAST_CHALLENGE_COMPLETE,.4f,1f);
            }
        }
        plugin.dungeonEdits().restore("site-" + r.site.id, () -> emptyForRestore(r.site.id));
        if(plugin.trialRescue()!=null)plugin.trialRescue().releaseTeam(rescueKey(r),r.site.rooms.getFirst().center(Bukkit.getWorld(r.site.world)));
        clean(r);
        if(r.beacon!=null&&reason.equals("completed")&&station(r.site)==null){
            notice(r,"§a「失联信标」攻略完成。前哨返程准备中，可以查看结算记录。");
            returnToBriefing(r);
        }else notice(r,"§e【地下城结束】"+endLabel(reason)+"。本场参战与存档点救援已失效。"
                +(!returns.isEmpty()?"30 秒后自动离场，也可立即免费回程。":station(r.site)==null?"存活者留在原地，请沿原路及时撤离。":"可在任一战斗房间免费返回地面入口。")
                +"已保存结果；查询：/mycli dungeon status "+r.site.id);
        outcomes.forEach((id,data)->{Player p=ResidentCli.find(id);if(p!=null){explainOutcome(p,data);offerReturn(r.site,p);}});
        if(reason.equals("completed")&&r.adventure!=null){
            for(UUID id:r.attendance.keySet()){
                Player participant=ResidentCli.find(id);
                if(participant!=null&&participant.isOnline())try{finishStory(r,participant);}
                catch(RuntimeException failure){plugin.getLogger().log(java.util.logging.Level.WARNING,"Story summary unavailable; result saved",failure);}
            }
        }
        plugin.getLogger().info("MC_SITE_DUNGEON_END "+JSON.toJson(Map.of("site",r.site.id,"run",r.id,"reason",reason,"clearedRooms",r.stage,"endedAt",System.currentTimeMillis(),"active",false,"rescueActive",false,"exitPolicy",reason.equals("completed")&&autoExit(r.site)?exitPolicy(r.site):reason.equals("completed")&&r.beacon!=null?"victory_return_to_briefing":"standing_stay_downed_recover","participants",r.party.stream().map(UUID::toString).toList())));
    }
    private void returnToBriefing(Run r) {
        World world = Bukkit.getWorld(r.site.world);
        if (world == null) return;
        Location point = r.site.rooms.getFirst().center(world);
        Map<UUID,Location> departures = new LinkedHashMap<>();
        for (Player p : present(r)) if (!roomVisitor(p) && rewardEligible(r, p.getUniqueId()))
            departures.put(p.getUniqueId(), p.getLocation().clone());
        if (departures.isEmpty()) return;
        ExistingChunkAccess.load(plugin, world, point.getBlockX() >> 4, point.getBlockZ() >> 4)
            .whenComplete((chunk, error) -> {
                if (!plugin.isEnabled()) return;
                Bukkit.getScheduler().runTask(plugin, () -> departures.forEach((id, origin) -> {
                    Player p = Bukkit.getPlayer(id);
                    if (!playing(p) || p.getWorld() != world || p.getLocation().distanceSquared(origin) > 16
                            || plugin.dungeonParticipant(p) || plugin.pvpParticipant(p) || plugin.isDowned(p)) return;
                    if (error != null || !safeBeaconLanding(point) || !p.teleport(point)
                            || p.getWorld() != world || p.getLocation().distanceSquared(point) > 4) {
                        p.sendMessage("§e前哨落点暂不可用。结算已保存，请沿原路撤离，或用 /mycli cast home 回村。");
                        return;
                    }
                    p.sendMessage("§a已回东侧前哨。可领取已登记奖励，也可 /mycli photo 拍照留念。");
                }));
            });
    }
    private void atomic(Runnable change){
        String before=plugin.getConfig().saveToString();
        String step="change";
        try{
            change.run();step="durable_commit";
            DurableConfigStore.persist(plugin);
        }catch(Exception e){
            try{plugin.getConfig().loadFromString(before);}catch(Exception restore){restore.addSuppressed(e);throw new IllegalStateException("state_restore_failed",restore);}
            if(e instanceof IllegalArgumentException argument)throw argument;
            plugin.getLogger().log(java.util.logging.Level.WARNING,"MC_SITE_DUNGEON_SAVE_FAILURE step="+step,e);
            if(e instanceof java.io.IOException)throw new StorageUnavailable(e);
            throw new IllegalArgumentException("data_unavailable",e);
        }
    }
    private void persist(){persist(()->{});}
    private void persist(Runnable extra){
        require(blockedCheckpoints.isEmpty(),"checkpoint_conflict_requires_operator");
        atomic(()->{
            extra.run();
            plugin.getConfig().set(ROOT+".runs",null);
            for(Run r:runs.values()){
                String path=ROOT+".runs."+r.site.id;Map<String,Object> saved=new LinkedHashMap<>();
                saved.put("id",r.id);saved.put("mode",r.mode.id);saved.put("definition",definition(r.site));saved.put("stage",r.stage);saved.put("phase",r.phase);saved.put("fault",r.fault);saved.put("started",r.started);saved.put("pausedAt",r.pausedAt);saved.put("faultPausedMillis",r.faultPausedMillis);saved.put("party",r.party.stream().map(UUID::toString).toList());
                saved.put("declined",r.declined.stream().map(UUID::toString).toList());
                saved.put("absent",r.absent.stream().map(UUID::toString).toList());
                if(r.rejoin!=null)saved.put("rejoin",Map.of("deadline",r.rejoin.permits().deadline(),
                        "members",r.rejoin.permits().members().stream().map(UUID::toString).toList(),"checkpoint",r.rejoin.checkpoint()));
                if(r.adventure!=null)saved.put("adventure",r.adventure.save());
                if(r.altarTactics)saved.put("altarTactics",true);
                if(r.enemyMoves)saved.put("enemyMoves",true);
                if(r.sharedEncounter)saved.put("sharedEncounter",1);
                if(wildCamp(r.site)&&r.site.rooms.size()==1)saved.put("campEncounter",1);
                if(sameArena(r.site))saved.put("arenaWaves",1);
                if(r.echo!=null){saved.put("echoEncounter",EchoCitadel.VERSION);saved.put("echoTiming",r.echo.timing());}
                if (r.beacon != null) {
                    saved.put("chapterVersion", BeaconExpedition.VERSION);
                    saved.put("chapterLayout", beaconLayoutSignature(r.layout));
                    saved.put("chapterProgress", r.beacon.save());
                }
                Map<String,Integer> attendance=new LinkedHashMap<>();r.attendance.forEach((id,count)->attendance.put(id.toString(),count));saved.put("attendance",attendance);plugin.getConfig().createSection(path,saved);
                Map<String,List<String>> roomAttendance=new LinkedHashMap<>();r.roomAttendance.forEach((stage,ids)->roomAttendance.put(stage.toString(),ids.stream().map(UUID::toString).toList()));
                plugin.getConfig().set(path+".roomAttendance",roomAttendance);plugin.getConfig().set(path+".attempt",r.attempt);plugin.getConfig().set(path+".resets",r.resets);
                plugin.getConfig().set(path+".pauseReason",r.pauseReason);plugin.getConfig().set(path+".lastResetReason",r.lastResetReason);plugin.getConfig().set(path+".lastResetAt",r.lastResetAt);
                if(r.storageFault)plugin.getConfig().set(path+".storageFault",true);
                plugin.getConfig().set(path+".failures",r.failures);plugin.getConfig().set(path+".checkpoint",r.checkpoint);plugin.getConfig().set(path+".checkpointRoom",r.checkpointRoom);plugin.getConfig().set(path+".retryReadyAt",r.retryReadyAt);
            }
        });
    }
    private String definition(Site site){
        // Keep old interior checkpoints byte compatible. Optional presentation
        // and spawn fields are serialized only when they actually alter rules.
        var value=JSON.toJsonTree(site).getAsJsonObject();if(!site.outdoor)value.remove("outdoor");
        if(site.installation==null)value.remove("installation");
        for(var room:value.getAsJsonArray("rooms")){var object=room.getAsJsonObject();if(object.getAsJsonArray("spawnPoints").isEmpty())object.remove("spawnPoints");object.remove("hint");if(object.get("formation").getAsString().isBlank())object.remove("formation");}
        return JSON.toJson(value);
    }
    private static String beaconLayoutSignature(BeaconLayout layout) {
        Map<String,Object> signature = new LinkedHashMap<>();
        signature.put("markers", layout.markers);
        signature.put("refuge", layout.refuge);
        return JSON.toJson(signature);
    }
    private void restore(){
        var saved=plugin.getConfig().getConfigurationSection(ROOT+".runs");if(saved==null)return;
        List<Run> expired=new ArrayList<>();
        for(String id:saved.getKeys(false))try{
            var c=saved.getConfigurationSection(id);
            if(c!=null){
                String savedFault=c.getString("fault","");
                boolean savedStorageFault=c.getBoolean("storageFault",false)&&savedFault.equals("data_unavailable");
                long savedStarted=c.getLong("started",0L);
                long savedPausedAt=c.getLong("pausedAt",savedStarted);
                long nowRestore=System.currentTimeMillis();
                List<String> savedParty=c.getStringList("party");
                List<String> savedAbsent=c.getStringList("absent");
                var savedRejoinSec=c.getConfigurationSection("rejoin");
                boolean noRejoin=savedRejoinSec==null||savedRejoinSec.getStringList("members").isEmpty()||nowRestore>=savedRejoinSec.getLong("deadline",0L);
                boolean zombieFault=!savedFault.isEmpty()&&((savedParty.isEmpty()&&savedAbsent.isEmpty()&&noRejoin)
                    ||(!savedStorageFault&&(nowRestore-savedPausedAt>REJOIN_MS||nowRestore-savedStarted>TIMEOUT_MS)));
                if(zombieFault){
                    plugin.getLogger().info("Clearing stale faulted site dungeon checkpoint on restore: "+id+" fault="+savedFault);
                    plugin.getConfig().set(ROOT+".runs."+id,null);
                    plugin.saveConfig();
                    continue;
                }
            }
            Site site=site(id);
            if(c.contains("campEncounter")){
                require(wildCamp(site)&&c.getInt("campEncounter")==1,"camp_checkpoint_incompatible");
                site=campArena(site);require(site.rooms.size()==1,"camp_checkpoint_geometry_changed");
            }
            if(c.contains("arenaWaves")){
                require(cryptSite(site)&&c.getInt("arenaWaves")==1,"arena_checkpoint_incompatible");
                site=encounterArena(site);require(sameArena(site),"arena_checkpoint_geometry_changed");
            }
            BeaconLayout layout = null;
            if (c.contains("chapterVersion") || c.contains("chapterProgress") || c.contains("chapterLayout")) {
                require(id.equals(BeaconExpedition.SITE) && beaconLayout != null
                    && BeaconExpedition.VERSION.equals(c.getString("chapterVersion")), "beacon_checkpoint_layout_required");
                require(beaconLayoutSignature(beaconLayout).equals(c.getString("chapterLayout")), "beacon_checkpoint_layout_changed");
                layout = beaconLayout;
                site = layout.site;
            }
            Run r=new Run(site,Mode.parse(c.getString("mode","normal")), layout);
            if(c.contains("sharedEncounter")){
                require(c.getInt("sharedEncounter")==1&&encounters.containsKey(site.id),"shared_encounter_layout_changed");
                r.sharedEncounter=true;
            }
            r.altarTactics=id.equals(AltarPoison.SITE)&&c.getBoolean("altarTactics",false);
            r.enemyMoves=layout==null&&BOSS_SKILLS.containsKey(id)&&c.getBoolean("enemyMoves",false);
            if(c.contains("echoEncounter")){
                require(id.equals(EchoCitadel.SITE)&&c.getInt("echoEncounter")==EchoCitadel.VERSION
                    &&site.world.equals("aincrad")&&echoGeometry(site),"echo_checkpoint_incompatible");
                r.echo=new EchoCitadel.Progress();
                var timing=c.getConfigurationSection("echoTiming");
                if(timing!=null)r.echo.restore(timing.getLong("battleMs"),timing.getLong("travelMs"),
                    timing.getLong("waveTransitionMs"),timing.getIntegerList("observedWaves"));
            }
            r.id=c.getString("id",r.id);UUID.fromString(r.id);
            require(definition(site).equals(c.getString("definition")),"definition_changed_checkpoint_preserved");
            r.stage=c.getInt("stage");require(r.stage>=0&&r.stage<=r.stages(),"invalid_checkpoint");r.started=c.getLong("started");
            if(c.contains("adventure")){
                var a=c.getConfigurationSection("adventure");
                require(a!=null&&layout==null,"invalid_adventure_checkpoint");
                var votes=a.getConfigurationSection("votes");
                r.adventure=RuinAdventure.restore(id,r.stage,a.getInt("v"),a.getString("site",""),a.getBoolean("won"),
                        a.getString("route",""),a.getBoolean("bridge"),votes==null?Map.of():votes.getValues(false)).installed(site.installation!=null);
            }
            r.phase=r.stage==r.stages()?"returning":"moving";r.fault=c.getString("fault","");r.pausedAt=c.getLong("pausedAt",System.currentTimeMillis());if(r.pausedAt==0)r.pausedAt=System.currentTimeMillis();
            r.faultPausedMillis=c.getLong("faultPausedMillis",0);require(r.faultPausedMillis>=0&&r.faultPausedMillis<=Math.max(0,System.currentTimeMillis()-r.started),"invalid_fault_pause");
            if(!r.fault.isEmpty()&&c.getString("phase","").equals("muster"))r.phase="muster";
            for(String raw:c.getStringList("party")){UUID uuid=UUID.fromString(raw);require(r.party.size()<PARTY_LIMIT,"party_limit");require(runs.values().stream().noneMatch(old->old.party.contains(uuid)),"duplicate_participant");r.party.add(uuid);r.attendance.put(uuid,c.getInt("attendance."+raw));}
            var history=c.getConfigurationSection("attendance");if(history!=null){require(history.getKeys(false).size()<=HISTORY_LIMIT,"history_limit");for(String raw:history.getKeys(false))r.attendance.put(UUID.fromString(raw),history.getInt(raw));}
            require(c.getStringList("declined").size()<=HISTORY_LIMIT,"history_limit");for(String raw:c.getStringList("declined"))r.declined.add(UUID.fromString(raw));
            r.attempt=c.getInt("attempt");r.resets=c.getInt("resets");r.pauseReason=c.getString("pauseReason","server_restart");r.lastResetReason=c.getString("lastResetReason","");r.lastResetAt=c.getLong("lastResetAt");
            r.storageFault=c.getBoolean("storageFault",false)&&r.fault.equals("data_unavailable");
            r.failures=c.getInt("failures",0);require(r.failures>=0&&r.failures<MAX_FAILURES,"invalid_retry_checkpoint");
            r.checkpoint=c.getLocation("checkpoint");r.checkpointRoom=c.getInt("checkpointRoom",1);
            require(r.checkpointRoom>=1&&r.checkpointRoom<=Math.max(1,r.stage),"invalid_retry_checkpoint");
            if(r.checkpoint!=null)require(r.site.contains(r.checkpoint),"invalid_retry_checkpoint");
            if(c.getString("phase","").equals("retrying")){r.phase="retrying";r.retryReadyAt=System.currentTimeMillis()+10_000;}
            require(c.getStringList("absent").size()<=HISTORY_LIMIT,"invalid_rejoin_roster");
            for(String raw:c.getStringList("absent")){
                UUID uuid=UUID.fromString(raw);require(r.attendance.containsKey(uuid)&&!r.party.contains(uuid),"invalid_rejoin_roster");
                r.absent.add(uuid);
            }
            var savedRejoin=c.getConfigurationSection("rejoin");
            if(savedRejoin!=null){
                Location point=savedRejoin.getLocation("checkpoint");long deadline=savedRejoin.getLong("deadline");
                List<String> members=savedRejoin.getStringList("members");
                require(point!=null&&r.site.contains(point)&&deadline>0&&members.size()<=HISTORY_LIMIT,"invalid_rejoin_window");
                Set<UUID> ids=new LinkedHashSet<>();
                for(String raw:members){
                    UUID uuid=UUID.fromString(raw);require(r.attendance.containsKey(uuid),"invalid_rejoin_roster");ids.add(uuid);
                }
                r.rejoin=new RejoinWindow(new DungeonReturnWindow(deadline,ids),point);
            }else openRejoinWindow(r,System.currentTimeMillis());
            var roomAttendance=c.getConfigurationSection("roomAttendance");
            if(roomAttendance!=null)for(String key:roomAttendance.getKeys(false)){
                int room=Integer.parseInt(key);require(room>=0&&room<r.stage,"invalid_room_attendance");
                List<String> players=roomAttendance.getStringList(key);require(players.size()<=HISTORY_LIMIT,"invalid_room_attendance");
                Set<UUID> ids=new LinkedHashSet<>();players.forEach(raw->ids.add(UUID.fromString(raw)));r.roomAttendance.put(room,Set.copyOf(ids));
            }
            if(c.getString("phase","").equals("fighting")){r.resets++;r.pauseReason="server_restart";r.lastResetReason="server_restart";r.lastResetAt=System.currentTimeMillis();}
            for(UUID uuid:r.attendance.keySet())require(r.attendance.getOrDefault(uuid,0)>=0&&r.attendance.getOrDefault(uuid,0)<=r.stage,"invalid_attendance_count");
            if (layout != null) r.beacon = BeaconExpedition.Progress.restore(c.getString("chapterProgress"), r.stage, r.attendance.keySet());
            require(!r.attendance.isEmpty(),"empty_party");runs.put(id,r);
            long nowRestore=System.currentTimeMillis();
            if(isZombieFaultedRun(r,nowRestore)||(r.fault.isEmpty()&&activeMillis(r.started,r.faultPausedMillis,nowRestore)>TIMEOUT_MS))expired.add(r);
        }catch(RuntimeException e){blockedCheckpoints.add(id);ready=false;plugin.getLogger().warning("Site dungeon checkpoint preserved for operator: "+id+" "+e.getMessage());}
        if(blockedCheckpoints.isEmpty())for(Run r:expired)try{end(r,"time_limit");}catch(RuntimeException e){r.fault="data_unavailable";plugin.getLogger().warning("Expired dungeon outcome not saved: "+r.site.id);}
    }
    void shutdown(){try{if(blockedCheckpoints.isEmpty())persist();}finally{for(Run r:runs.values())clean(r);}}
    private boolean owned(Entity e){return e!=null&&e.getScoreboardTags().contains(TAG);}
    private Run owner(Entity e){if(e==null)return null;Shot shot=shots.get(e.getUniqueId());if(shot!=null)return shot.run;if(!owned(e))return null;return runs.values().stream().filter(r->r.mobs.containsKey(e.getUniqueId())).findFirst().orElse(null);}
    private Entity actor(Entity e){if(e instanceof Projectile p){ProjectileSource source=p.getShooter();return source instanceof Entity a?a:null;}return e;}
    boolean activeFieldEnemy(Player player, Mob enemy){
        Run r=owner(enemy);
        return r!=null&&r.sharedEncounter&&enemy.getWorld()==player.getWorld()
                &&companionCombatPosition(r,player,player.getLocation());
    }
    private boolean companionCombatPosition(Run run, Player player, Location position) {
        return ready && run != null
            && run.phase.equals("fighting") && run.fault.isEmpty() && run.pausedAt == 0 && !run.invalid
            && run.party.contains(player.getUniqueId())
            && position.getWorld().equals(player.getWorld()) && player.getWorld().getName().equals(run.site.world())
            && run.room().contains(player.getLocation()) && run.room().contains(position);
    }
    boolean companionCombatPosition(Player player, Location position) {
        return companionCombatPosition(own(player), player, position);
    }
    boolean companionCombatTarget(Player player, Entity companion, Entity target) {
        if (!owned(target)) return false;
        Run run = owner(target);
        return companionCombatPosition(run, player, companion.getLocation())
            && run.mobs.containsKey(target.getUniqueId()) && target.getWorld().equals(player.getWorld())
            && run.room().contains(target.getLocation());
    }
    private boolean validParticipant(Run run,Entity entity) {
        Player p=ResidentCli.fromEntity(entity);return p!=null&&playing(p)&&!plugin.isDowned(p)&&run.party.contains(p.getUniqueId())&&run.room().contains(p.getLocation());
    }
    @EventHandler(priority=EventPriority.HIGHEST,ignoreCancelled=true)public void target(EntityTargetLivingEntityEvent e){Run r=owner(e.getEntity());if(r!=null&&e.getTarget()!=null&&!validParticipant(r,e.getTarget())
            && !(plugin.trialRescue()!=null&&plugin.trialRescue().mayTakeHit(e.getTarget(),e.getEntity())))e.setCancelled(true);}
    @EventHandler(priority=EventPriority.HIGHEST,ignoreCancelled=true)public void damage(EntityDamageByEntityEvent e){
        Run from=owner(e.getDamager());if(from==null)from=owner(actor(e.getDamager()));Run to=owner(e.getEntity());
        Player victim=ResidentCli.fromEntity(e.getEntity()),attacker=ResidentCli.fromEntity(actor(e.getDamager()));
        if(isEscort(e.getEntity())&&attacker!=null){e.setCancelled(true);return;}
        var rescue=plugin.trialRescue();
        boolean protectedAlly=from!=null&&rescue!=null&&rescue.mayTakeHit(e.getEntity(),actor(e.getDamager()));
        boolean helper=to!=null&&rescue!=null&&rescue.mayDefend(actor(e.getDamager()),e.getEntity());
        if(from!=null&&!protectedAlly&&victim!=null&&from.site.contains(victim.getLocation()))enroll(victim,from);
        if(to!=null&&!helper&&attacker!=null&&to.site.contains(attacker.getLocation()))enroll(attacker,to);
        if(from!=null){if(!protectedAlly&&!validParticipant(from,e.getEntity()))e.setCancelled(true);else{e.setDamage(e.getDamage()*from.mode.damage);from.hits.put(actor(e.getDamager()).getUniqueId(),System.currentTimeMillis());}}
        if(to!=null&&!helper&&attacker!=null&&!to.party.contains(attacker.getUniqueId()))e.setCancelled(true);
        if (e.isCancelled() || e.getDamage() <= 0) return;
        if(to!=null && attacker!=null && guarded(to)){
            var spec=to.mobs.get(e.getEntity().getUniqueId());
            var lead=BOSS_SKILLS.get(to.site.id);
            if(spec!=null && lead!=null && lead.name().equals(spec.name()))e.setDamage(e.getDamage()*.75);
        }
        if (from != null && victim != null && activeBeaconBoon(from, victim, BeaconExpedition.Boon.WARD))
            e.setDamage(Math.max(Math.min(1, e.getDamage()), e.getDamage() - from.beacon.strength(victim.getUniqueId())));
        if (to != null && attacker != null && to.beacon != null) {
            Player p = attacker;
            boolean melee = e.getDamager() == p && e.getCause() == EntityDamageEvent.DamageCause.ENTITY_ATTACK
                && org.bukkit.damage.DamageType.PLAYER_ATTACK.equals(e.getDamageSource().getDamageType())
                && DungeonLoadoutRules.melee(p.getInventory().getItemInMainHand().getType().name());
            if (melee && activeBeaconBoon(to, p, BeaconExpedition.Boon.EDGE)
                    || e.getDamager() instanceof AbstractArrow && activeBeaconBoon(to, p, BeaconExpedition.Boon.AIM))
                e.setDamage(e.getDamage() + to.beacon.strength(p.getUniqueId()));
        }
    }
    private boolean activeBeaconBoon(Run r, Player p, BeaconExpedition.Boon boon) {
        return r.beacon != null && r.phase.equals("fighting") && r.fault.isEmpty()
            && r.party.contains(p.getUniqueId()) && playing(p) && !roomVisitor(p) && !plugin.isDowned(p)
            && r.site.contains(p.getLocation()) && r.room().contains(p.getLocation()) && r.beacon.boon(p.getUniqueId()) == boon;
    }
    @EventHandler(priority=EventPriority.MONITOR,ignoreCancelled=true)public void participation(EntityDamageByEntityEvent e){
        if(e.getFinalDamage()<=0)return;
        Run r=owner(e.getEntity());Player attacker=ResidentCli.fromEntity(actor(e.getDamager()));
        if(r!=null&&r.phase.equals("fighting")&&attacker!=null&&playing(attacker)&&!plugin.isDowned(attacker)
                &&r.party.contains(attacker.getUniqueId())&&r.site.contains(attacker.getLocation()))r.roomParticipants.add(attacker.getUniqueId());
    }
    @EventHandler(priority=EventPriority.HIGHEST,ignoreCancelled=true)public void launch(ProjectileLaunchEvent e){Run r=owner(actor(e.getEntity()));if(r==null)return;if(shots.size()>=128){e.setCancelled(true);return;}e.getEntity().addScoreboardTag(SHOT_TAG);shots.put(e.getEntity().getUniqueId(),new Shot(r,System.currentTimeMillis()+15_000));}
    @EventHandler(priority=EventPriority.HIGHEST,ignoreCancelled=true)public void splash(PotionSplashEvent e){Run r=owner(e.getPotion());if(r==null)r=owner(actor(e.getPotion()));if(r!=null)for(LivingEntity l:e.getAffectedEntities())if(!validParticipant(r,l))e.setIntensity(l,0);}
    @EventHandler public void death(EntityDeathEvent e){Run r=owner(e.getEntity());if(r!=null||isEscort(e.getEntity())){if(r!=null){boolean hadGuard=guarded(r);adventureDeath(r,r.mobs.remove(e.getEntity().getUniqueId()));if(hadGuard&&!guarded(r))notice(r,"§a【破阵】护卫已倒，首领减伤解除。");designedPhases.remove(e.getEntity().getUniqueId());}e.getDrops().clear();e.setDroppedExp(0);}}
    @EventHandler public void load(EntitiesLoadEvent e){
        for(Entity entity:e.getEntities()){
            boolean untrackedEscort = isEscort(entity) && runs.values().stream().noneMatch(r -> entity.getUniqueId().equals(r.escort));
            if(untrackedEscort||(owned(entity)||entity.getScoreboardTags().contains(SHOT_TAG))&&owner(entity)==null)entity.remove();
        }
    }
    @EventHandler public void rejoin(PlayerJoinEvent e){Run r=own(e.getPlayer());if(r!=null)e.getPlayer().sendMessage("§e地下城进度保留，剩余机会 "+(MAX_FAILURES-r.failures)+"/3；dungeon status 查本场。断线不扣次数，倒地续关会自动回存档点；主动离场仍须5分钟内回场。");Bukkit.getScheduler().runTaskLater(plugin,()->{Player p=e.getPlayer();if(!p.isOnline()||p.isDead()||plugin.isObserver(p)||p.getGameMode()==GameMode.SPECTATOR)return;clearLoginIntruder(p);restoreReturn(p);Run activeRun=own(p);if(activeRun!=null&&!DungeonManager.isSafeStandSpot(p.getLocation())){Location safe=safeRejoinSpot(activeRun,p.getLocation());if(safe!=null&&p.teleport(safe)){p.setNoDamageTicks(60);p.sendMessage("§e检测到重连落点受阻，已为你调整到安全地面。");}}},5L);}
    private Location safeRejoinSpot(Run r,Location current){World w=Bukkit.getWorld(r.site.world);if(w==null)return null;Location origin=current!=null&&w.equals(current.getWorld())?current:r.room().center(w);for(int dy:new int[]{0,1,2,-1,3})for(int rad=0;rad<=4;rad++)for(int dx=-rad;dx<=rad;dx++)for(int dz=-rad;dz<=rad;dz++){if(Math.max(Math.abs(dx),Math.abs(dz))!=rad)continue;Location cand=new Location(w,origin.getBlockX()+dx+0.5,origin.getBlockY()+dy,origin.getBlockZ()+dz+0.5,origin.getYaw(),origin.getPitch());if(DungeonManager.isSafeStandSpot(cand))return cand;}Location roomCenter=r.room().center(w);return DungeonManager.isSafeStandSpot(roomCenter)?roomCenter:null;}
    @EventHandler(priority=EventPriority.HIGHEST,ignoreCancelled=true)public void spawnNatural(SpawnerSpawnEvent e){if(runs.values().stream().anyMatch(r->r.site.contains(e.getLocation())))e.setCancelled(true);}
    @EventHandler(priority=EventPriority.HIGHEST,ignoreCancelled=true)public void spawnWild(CreatureSpawnEvent e){if(e.getSpawnReason()==CreatureSpawnEvent.SpawnReason.NATURAL&&runs.values().stream().anyMatch(r->r.site.contains(e.getLocation())))e.setCancelled(true);}
    private boolean campVictory(Site camp){
        if(camp==null)return false;
        Run current=runs.get(camp.id);
        boolean cleared=current!=null?current.stage>=current.stages()&&current.fault.isEmpty()&&!current.invalid
            :"completed".equals(plugin.getConfig().getString(ROOT+".last-outcomes."+camp.id+".reason"))
                &&plugin.getConfig().getInt(ROOT+".last-outcomes."+camp.id+".clearedRooms")>0;
        if(!cleared)return false;
        World world=Bukkit.getWorld(camp.world);if(world==null)return false;
        Room arena=campArena(camp).rooms.getFirst();
        return world.getNearbyEntities(arena.center(world),12,4,12).stream()
            .noneMatch(entity->entity instanceof Raider&&entity.isValid()&&!entity.isDead());
    }
    private void campAdvice(Player p,Site camp,Run run,Map<String,Object> out){
        out.put("encounterType","outdoor_boss");out.put("startPolicy","enter_choose_difficulty_once");
        out.put("equipmentPolicy","warning_only");out.put("requiresConfirmation",false);
        out.put("rewardChest",campOutpost.chestPoint());out.put("rescueRequired",false);
        if(run!=null&&!run.fault.isEmpty()||own(p)!=null&&own(p)!=run||plugin.isDowned(p)||roomVisitor(p))return;
        String state=run!=null?"fighting":campVictory(camp)?"loot":"approach";
        String next=run!=null?"清掉黑旗头目、突击兵与弩哨，利用营地建筑挡箭。剩余 "+run.mobs.size()+" 名标记敌人。清完直接开战利品宝箱，不用救人或交任务。"
            :state.equals("loot")?"营地已清。直接打开外哨战利品宝箱拿奖励；原路出营，继续探索其他野外据点。"
            :"进入营地选一次难度开打：8名弩哨、3名突击兵和1名头目。清完怪物 → 打开战利品宝箱 → 继续探索。不用报名、确认令牌或救村民。";
        out.put("state",state);out.put("reason","OUTDOOR_CAMP_"+state.toUpperCase(Locale.ROOT));out.put("nextAction",next);
        out.put("target",state.equals("loot")?campOutpost.chestPoint():List.of(-1069,67,-1116));
        out.put("nextCommand","/mycli dungeon status illager_camp");out.put("nextCommands",List.of("/mycli dungeon status illager_camp"));
    }
    private void campInteraction(Player p,Site camp){
        if(!playing(p)||roomVisitor(p)||ResidentCli.isResident(p.getUniqueId())||plugin.isDowned(p))return;
        if(receipt(p.getUniqueId(),camp.id)!=null){command(p,new String[]{"dungeon","claim",camp.id});return;}
        if(campVictory(camp)&&System.currentTimeMillis()-plugin.getConfig().getLong(ROOT+".last-outcomes."+camp.id+".endedAt",0)<120_000){
            p.sendMessage("§a营地敌群已清。直接打开外哨战利品宝箱 "+campOutpost.chestPoint()+" 拿奖励，再继续探索。");status(p,camp.id);return;
        }
        Run current=runs.get(camp.id);
        if(current!=null){
            if(!current.party.contains(p.getUniqueId()))command(p,new String[]{"dungeon","join",camp.id});
            else status(p,camp.id);
            return;
        }
        command(p,new String[]{"dungeon","start",camp.id});
    }
    /** One new automatic encounter per physical visit, not a periodic replay while standing at camp. */
    private void tickOutdoorCamp(){
        Site camp=campArena(surveyedCamp());if(!ready||camp==null)return;
        campVisits.removeIf(id->{Player p=ResidentCli.find(id);return !playing(p)||roomVisitor(p)
            ||ResidentCli.isResident(id)||!camp.rooms.getFirst().contains(p.getLocation())||!camp.contains(p.getLocation());});
        for(Player p:ResidentCli.online()){
            if(!playing(p)||roomVisitor(p)||ResidentCli.isResident(p.getUniqueId())||plugin.isDowned(p)
                ||!atFirstRoom(camp,p.getLocation())||campVisits.contains(p.getUniqueId()))continue;
            campOutpost.ensure();
            if(runs.containsKey(camp.id)){campVisits.add(p.getUniqueId());continue;}
            if(!musterAdmission(camp,p).isEmpty()||plugin.dungeonEdits().failed("site-"+camp.id)
                ||plugin.dungeonEdits().dirty("site-"+camp.id)
                ||System.currentTimeMillis()-plugin.getConfig().getLong(ROOT+".cooldowns."+camp.id,0)<120_000)continue;
            campVisits.add(p.getUniqueId());
            campInteraction(p,camp);
        }
    }
    private void tickCryptWaves(){
        if(!ready)return;
        for(Site definition:sites.values()){
            if(!cryptSite(definition))continue;
            Site arena=encounterArena(definition);Set<UUID> visited=waveVisits.computeIfAbsent(arena.id,id->new HashSet<>());
            visited.removeIf(id->{Player p=ResidentCli.find(id);return !playing(p)||roomVisitor(p)
                ||ResidentCli.isResident(id)||!atFirstRoom(arena,p.getLocation());});
            for(Player p:ResidentCli.online()){
                if(!playing(p)||roomVisitor(p)||ResidentCli.isResident(p.getUniqueId())||plugin.isDowned(p)
                    ||visited.contains(p.getUniqueId())||!atFirstRoom(arena,p.getLocation()))continue;
                if(runs.containsKey(arena.id)){visited.add(p.getUniqueId());continue;}
                if(!musterAdmission(arena,p).isEmpty()||plugin.dungeonEdits().dirty("site-"+arena.id)
                    ||System.currentTimeMillis()-plugin.getConfig().getLong(ROOT+".cooldowns."+arena.id,0)<120_000)continue;
                visited.add(p.getUniqueId());openDifficulty(p,arena);
            }
        }
    }
    private void updateDesignedBosses(Run run){
        if(!(sameArena(run.site)||wildCamp(run.site))||!run.phase.equals("fighting")||!plugin.dungeonEnemyMoves().enabled())return;
        for(var entry:run.mobs.entrySet()){
            if(entry.getValue().health()<100||run.stage!=run.stages()-1||!(Bukkit.getEntity(entry.getKey()) instanceof Mob boss))continue;
            var max=boss.getAttribute(org.bukkit.attribute.Attribute.GENERIC_MAX_HEALTH);if(max==null||boss.isDead())continue;
            int phase=EncounterDesign.phase(run.mode.id,boss.getHealth()/Math.max(1,max.getValue()));
            if(phase<=designedPhases.getOrDefault(boss.getUniqueId(),0))continue;
            designedPhases.put(boss.getUniqueId(),phase);
            var move=phase==2?DungeonEnemyMoves.Move.ECHO_NOVA:boss.getType()==EntityType.WITCH?DungeonEnemyMoves.Move.ECHO_BEAM
                :run.mode==Mode.NORMAL?DungeonEnemyMoves.Move.FORGE_SWEEP:DungeonEnemyMoves.Move.FROST_LINE;
            Room room=run.room();var scope=new DungeonEnemyMoves.Scope(
                ()->runs.get(run.site.id)==run&&run.phase.equals("fighting")&&run.fault.isEmpty()&&run.pausedAt==0&&run.mobs.containsKey(boss.getUniqueId()),
                ()->present(run).stream().filter(p->room.contains(p.getLocation())).toList(),room::contains);
            plugin.dungeonEnemyMoves().changeMove(boss,move,scope);
            notice(run,"§d【首领破封 · "+(phase+1)+"阶段】"+move.name+"："+move.response+"。别站桩，预警结束后抓反击窗口。");
        }
    }
    private void updateCampBattle(Run run){
        updateDesignedBosses(run);
        if(sameArena(run.site)){
            BossBar bar=campBars.computeIfAbsent(run.id,id->Bukkit.createBossBar(run.site.name,BarColor.PURPLE,BarStyle.SEGMENTED_6));
            String title=run.site.name+"〔"+run.mode.label+"〕 · 第"+(Math.min(run.stage,run.stages()-1)+1)+"/"+run.stages()+"波 · ";
            String suffix=run.phase.equals("fighting")?"剩余 "+run.mobs.size()+" 只":"下一波准备中";
            double progress=run.phase.equals("fighting")?Math.max(0,Math.min(1,run.mobs.size()/(double)Math.max(1,waveEnemies(run).size()))):1;
            if(run.stage==run.stages()-1&&run.phase.equals("fighting"))for(var entry:run.mobs.entrySet()){
                if(entry.getValue().health()<100||!(Bukkit.getEntity(entry.getKey()) instanceof Mob boss)||boss.isDead())continue;
                var max=boss.getAttribute(org.bukkit.attribute.Attribute.GENERIC_MAX_HEALTH);if(max==null)continue;
                suffix+=" · 首领 "+(int)Math.ceil(boss.getHealth())+"/"+(int)Math.ceil(max.getValue())+" · "+(designedPhases.getOrDefault(boss.getUniqueId(),0)+1)+"阶段";
                progress=Math.max(0,Math.min(1,boss.getHealth()/Math.max(1,max.getValue())));break;
            }
            bar.setTitle(title+suffix);bar.setProgress(progress);
            List<Player> here=ResidentCli.online().stream().filter(p->p.isOnline()&&!ResidentCli.isResident(p.getUniqueId())
                &&p.getWorld().getName().equals(run.site.world)&&run.room().contains(p.getLocation())).toList();
            for(Player viewer:new ArrayList<>(bar.getPlayers()))if(!here.contains(viewer))bar.removePlayer(viewer);
            for(Player p:here)if(!bar.getPlayers().contains(p))bar.addPlayer(p);
            return;
        }
        if(!wildCamp(run.site))return;
        Mob boss=null;
        for(var entry:run.mobs.entrySet())if("黑旗执斧头目".equals(entry.getValue().name())&&Bukkit.getEntity(entry.getKey()) instanceof Mob mob){boss=mob;break;}
        if(boss==null||boss.isDead()){
            BossBar old=campBars.remove(run.id);if(old!=null)old.removeAll();return;
        }
        var max=boss.getAttribute(org.bukkit.attribute.Attribute.GENERIC_MAX_HEALTH);
        double hp=boss.getHealth(),total=max==null?120:max.getValue();
        BossBar bar=campBars.computeIfAbsent(run.id,id->Bukkit.createBossBar("黑旗执斧头目",BarColor.RED,BarStyle.SOLID));
        bar.setTitle("黑旗执斧头目〔"+run.mode.label+"〕 · "+(int)Math.ceil(hp)+"/"+(int)Math.ceil(total)+" · 营地敌人 "+run.mobs.size());
        bar.setProgress(Math.max(0,Math.min(1,hp/Math.max(1,total))));
        List<Player> here=ResidentCli.online().stream().filter(p->p.isOnline()&&!ResidentCli.isResident(p.getUniqueId())
                &&p.getWorld().getName().equals(run.site.world)&&run.room().contains(p.getLocation())).toList();
        for(Player viewer:new ArrayList<>(bar.getPlayers()))if(!here.contains(viewer))bar.removePlayer(viewer);
        for(Player p:here)if(!bar.getPlayers().contains(p))bar.addPlayer(p);
    }
    private Site surveyedCamp() {
        Site camp = sites.get(BlackBannerCamp.SITE);
        if (camp == null || !camp.outdoor || !camp.world.equals("world") || camp.rooms.size() != 2) return null;
        Room first = camp.rooms.getFirst(), second = camp.rooms.getLast();
        return first.x == -1077 && first.y == 67 && first.z == -1117
                && second.x == -1069 && second.y == 67 && second.z == -1116 ? camp : null;
    }

    boolean openCampMarker(Player player, String target) {
        Site camp = surveyedCamp();
        if (camp == null || !BlackBannerCamp.MARKER.equals(target) || !camp.contains(player.getLocation())) return false;
        campInteraction(player,campArena(camp));
        return true;
    }

    boolean campRescueLatch(Block block) {
        Site camp = surveyedCamp();
        return camp != null && camp.contains(block.getLocation()) && BlackBannerCamp.isLatch(block);
    }

    boolean handleCampRescue(PlayerInteractEvent event) {
        Block clicked = event.getClickedBlock();
        if (event.getAction() != Action.RIGHT_CLICK_BLOCK || clicked == null || !campRescueLatch(clicked)) return false;
        event.setCancelled(true);
        Player player = event.getPlayer();
        if (playing(player) && !plugin.isDowned(player)
                && player.getLocation().distanceSquared(clicked.getLocation().add(.5, .5, .5)) <= 25) {
            BlackBannerCamp.interact(plugin, player, clicked, room -> campGuardCleared(player, room));
        }
        return true;
    }

    @EventHandler(priority=EventPriority.HIGH,ignoreCancelled=true)
    public void approachButton(PlayerInteractEvent event){
        Block block=event.getClickedBlock();
        if(event.getHand()!=EquipmentSlot.HAND||event.getAction()!=Action.RIGHT_CLICK_BLOCK
                ||block==null||block.getType()!=Material.STONE_BUTTON)return;
        var player=event.getPlayer();
        for(Site s:sites.values()){
            var station=station(s);
            if(station!=null&&block.getWorld()==entryWorld(s)&&station.button().equals(List.of(block.getX(),block.getY(),block.getZ()))){
                event.setCancelled(true);
                command(player,new String[]{"dungeon","enter",s.id});
                return;
            }
            var relic=DungeonRelics.at(s.id);
            if(relic!=null&&block.getWorld().getName().equals(s.world)&&relic.x()==block.getX()&&relic.y()==block.getY()&&relic.z()==block.getZ()
                    &&playing(player)&&atFirstRoom(campArena(s),player.getLocation())){
                event.setCancelled(true);
                if(wildCamp(s))campInteraction(player,campArena(s));
                else if(cryptSite(s))command(player,new String[]{"dungeon","start",s.id});
                else open(player,s.id);
                return;
            }
        }
    }

    private boolean campGuardCleared(Player player, int room) {
        // Rescue is shared by the actual cleared camp, not locked to the killer's personal attendance.
        return campVictory(surveyedCamp());
    }

    private static boolean difficultyPoseStable(Location before,Location after){
        double dx=after.getX()-before.getX(),dy=after.getY()-before.getY(),dz=after.getZ()-before.getZ();
        return before.getWorld()==after.getWorld()&&dx*dx+dy*dy+dz*dz<=.01;
    }
    /** Wait before the single initial popup; never reopen a menu closed by movement.
     * Physical-container movement/range rules are deliberately left unchanged. */
    private final class DifficultyPopup extends org.bukkit.scheduler.BukkitRunnable {
        final Player player;final Site site;final Inventory inventory,initialTop;final World world;
        final boolean startedInside;final long expires=System.currentTimeMillis()+30_000;
        Location previous;
        DifficultyPopup(Player player,Site site,Inventory inventory){
            this.player=player;this.site=site;this.inventory=inventory;
            previous=player.getLocation().clone();world=player.getWorld();startedInside=atFirstRoom(site,previous);
            initialTop=player.getOpenInventory().getTopInventory();
        }
        @Override public void run(){
            Inventory top=player.getOpenInventory().getTopInventory();
            if(!plugin.isEnabled()||!playing(player)||roomVisitor(player)||plugin.isDowned(player)
                ||ResidentCli.isResident(player.getUniqueId())||player.getWorld()!=world
                ||own(player)!=null||plugin.dungeonParticipant(player)||plugin.pvpParticipant(player)
                ||runs.containsKey(site.id)||System.currentTimeMillis()>expires
                ||difficultyOffers.get(player.getUniqueId())!=inventory||!menus.containsKey(inventory)
                ||startedInside&&!atFirstRoom(site,player.getLocation())
                ||top.getType()!=InventoryType.CRAFTING&&top!=initialTop){
                difficultyOffers.remove(player.getUniqueId(),inventory);menus.remove(inventory);cancel();return;
            }
            Location current=player.getLocation();boolean settled=difficultyPoseStable(previous,current);
            previous=current.clone();if(!settled)return;
            cancel();player.openInventory(inventory);
        }
    }
    private void openDifficulty(Player p,Site site){
        require(playing(p)&&!roomVisitor(p)&&!plugin.isDowned(p)&&!ResidentCli.isResident(p.getUniqueId()),"not_survival_or_observer");
        require(own(p)==null&&!plugin.dungeonParticipant(p)&&!plugin.pvpParticipant(p),"already_in_activity_or_not_survival");
        require(!runs.containsKey(site.id),"site_busy");
        Inventory inv=Bukkit.createInventory(null,27,"选择难度 · "+site.name);
        var choices=new LinkedHashMap<Integer,String>();
        var options=new ArrayList<Map<String,Object>>();
        for(Mode mode:Mode.values()){
            int slot=mode==Mode.NORMAL?11:mode==Mode.ADVENTURE?13:15;
            Material icon=mode==Mode.NORMAL?Material.IRON_SWORD:mode==Mode.ADVENTURE?Material.DIAMOND_SWORD:Material.NETHERITE_SWORD;
            List<Integer> waves=site.rooms.stream().map(room->sameArena(site)?EncounterDesign.pressure(mode.id,0,room.enemies).size():room.enemies.size()).toList();
            String tactic=mode==Mode.NORMAL?"推荐铁装、盾和补给。读预警，利用读条后的反击窗口。"
                :mode==Mode.ADVENTURE?"额外侧翼精英，首领半血换招。推荐钻石装和远程武器。"
                :"双侧翼压力，首领残血震荡。推荐高阶装备、药水和同伴。";
            inv.setItem(slot,icon(icon,"§6"+mode.label+" · 一键开场","波次敌数 "+waves,
                "血量 ×"+mode.health+"；伤害 ×"+mode.damage+"；奖励 ×"+mode.reward,tactic));
            choices.put(slot,"difficulty:"+mode.id);
            options.add(Map.of("id",mode.id,"label",mode.label,"waveEnemies",waves,"healthMultiplier",mode.health,
                "damageMultiplier",mode.damage,"rewardMultiplier",mode.reward,"tactic",tactic,
                "command","/mycli dungeon start "+site.id+" "+mode.id));
        }
        inv.setItem(4,icon(Material.BOOK,"§e先选难度，再开始战斗","只选一次，无须报名或确认令牌。","同场刷波，HUD显示波次和剩余敌人，全部清完才算通关。"));
        Inventory previous=difficultyOffers.get(p.getUniqueId());Menu pending=previous==null?null:menus.get(previous);
        if(pending==null||!pending.site.equals(site.id)){
            menus.put(inv,new Menu(site.id,receipt(p.getUniqueId(),site.id)!=null,null,Map.copyOf(choices)));
            difficultyOffers.put(p.getUniqueId(),inv);
            new DifficultyPopup(p,site,inv).runTaskTimer(plugin,2L,2L);
        }
        result(p,"start",site.id,"choose_difficulty",Map.of("changed",false,"requiresChoice",true,"requiresConfirmation",false,
            "errorMessage","尚未开场。点击普通、冒险或末日，一次选择直接开始。","difficultyOptions",options,
            "lifecycle","awaiting_difficulty","nextAction","停步后会弹出难度选择；点击一次普通、冒险或末日。选定前本场尚未开启。",
            "nextCommands",options.stream().map(option->option.get("command")).toList()));
    }
    private void openEntryReview(Player p,EntryOffer offer){
        Inventory inv=Bukkit.createInventory(null,54,"遗迹集结 · 确认入场");
        inv.setItem(4,icon(Material.BOOK,"§e确认前核对名单","缺装备可确认后入场；其他入场限制继续生效。"));
        int slot=9;
        for(EntryMember member:offer.roster()){
            inv.setItem(slot++,icon(member.missing().isEmpty()&&member.blocker().isEmpty()?Material.LIME_DYE:Material.ORANGE_DYE,
                    "§f"+member.name(),entryDescription(member)));
            if(slot==45)break;
        }
        inv.setItem(49,icon(Material.LIME_CONCRETE,"§a确认入场","保留当前队伍和装备，继续挑战"));
        inv.setItem(45,icon(Material.ARROW,"§7返回补给","本次不入场"));
        menus.put(inv,new Menu(offer.site(),false,offer));p.openInventory(inv);
    }
    private ItemStack icon(Material material,String name,String... lore){ItemStack item=new ItemStack(material);var meta=item.getItemMeta();meta.setDisplayName(name);meta.setLore(List.of(lore));item.setItemMeta(meta);return item;}
    private void open(Player p,String id){
        if (!id.isEmpty()) site(id);
        Site visible = siteView(id);
        Inventory inv=Bukkit.createInventory(null,54,id.isEmpty()?"遗迹地下城":"地下城 · "+visible.name);
        Map<Integer,String> choices = new LinkedHashMap<>();
        if(id.isEmpty()){int slot=10;for(String siteId:sites.keySet()){Site s=siteView(siteId);inv.setItem(slot++,icon(s.icon,"§6"+s.name,routeHint(s),"点击查看入口、组队、挑战与奖励"));}}
        else{Site s=visible;inv.setItem(10,icon(Material.ENDER_PEARL,entry(s).isEmpty()?"§b前往遗迹外围":"§b前往挑战入口","8魔力；到达后可在入口开始挑战"));inv.setItem(12,icon(Material.IRON_SWORD,"§a开始普通挑战","须亲自站在首室；10秒组队集结"));inv.setItem(13,icon(Material.DIAMOND_SWORD,"§6开始冒险挑战","更强怪物；每日奖励二倍"));inv.setItem(14,icon(Material.NETHERITE_SWORD,"§5开始末日挑战","更强怪物；每日奖励三倍"));inv.setItem(16,icon(Material.SUNFLOWER,"§a确认当前参战","遗迹内达标者自动同队，Boss战开始后限制新加入"));inv.setItem(22,icon(Material.BARRIER,"§c退出自己的挑战","留在原地；自行步行或使用传送技能"));inv.setItem(30,icon(Material.CHEST,"§6领取已完成奖励","存入个人箱；满队列时保留凭据"));inv.setItem(31,icon(Material.WRITTEN_BOOK,"§e路线与当前进度","查看本段目标和通关奖励"));inv.setItem(49,icon(Material.ARROW,"§7返回地下城列表"));}
        if(id.isEmpty()){
            int slot=10;for(Site s:sites.values()){
                var relic=DungeonRelics.at(s.id);
                if(receipt(p.getUniqueId(),s.id)!=null)inv.setItem(slot,icon(s.icon,"§e"+s.name+" · 有奖励待领取",routeHint(s),"点击打开，再点奖励箱领取上次奖励","领取后才可开始或加入这处的新挑战"));
                else if(relic!=null)inv.setItem(slot,icon(s.icon,"§6"+s.name,
                        "秘宝："+relic.name()+(relicClaimed(p.getUniqueId(),s.id)?"（已收录）":"（待发现）"),
                        "点击查看秘宝、入口路线和难度"));
                slot++;
            }
            var collection=relicCollection(p.getUniqueId());
            String title=collection.get("title").toString();
            inv.setItem(45,icon(Material.NAME_TAG,"§d遗迹秘宝收藏 "+collection.get("found")+"/"+collection.get("total"),
                    title.isEmpty()?"首件秘宝解锁「遗迹先行者」":"当前称号："+title,
                    "不同遗迹累计收录 1、5、10、15 件时提升称号"));
        }else if(receipt(p.getUniqueId(),id)!=null){
            var saved=receipt(p.getUniqueId(),id);
            for(int slot:new int[]{12,13,14,16})inv.setItem(slot,icon(Material.GRAY_DYE,"§e先领取上次奖励","上次已完成，奖励保留中","请点下方「领取上次奖励」箱子","不会自动领取或替你开启新挑战"));
            inv.setItem(30,icon(Material.ENDER_CHEST,"§a领取上次奖励",saved.getString("day","日期未记录")+"完成的挑战","点击领取到个人奖励箱，随后重新开场","满队列时保留凭据；无需重打旧场次"));
        }
        if(!id.isEmpty()){
            var relic=DungeonRelics.at(id);
            if(relic!=null){
                var lore=new ArrayList<String>();
                lore.add(relicClaimed(p.getUniqueId(),id)?"已收录 · 秘宝每个角色限领一次"
                        :pendingRelic(p.getUniqueId(),id)!=null?"本次秘宝待领 · 点击右侧奖励箱"
                        :"首次在终室登记参战并通关，保证取得");
                lore.addAll(relic.instructions());
                inv.setItem(27,icon(relic.material(),"§d秘宝 · "+relic.name(),lore.toArray(String[]::new)));
                inv.setItem(28,icon(Material.COMPASS,"§6从哪里进",
                        "传送后沿实体路标到石钮，按使用键",
                        "入口："+relic.x()+", "+relic.y()+", "+relic.z(),relic.tactic()));
            }
            Site selected=site(id);
            var station=station(selected);
            var rooms=selected.rooms.stream().map(room->room.name+" · "+room.x+", "+room.y+", "+room.z).toList();
            inv.setItem(29,icon(Material.MAP,"§e行进路线",rooms.toArray(String[]::new)));
            if(echoAvailable(selected))inv.setItem(29,icon(Material.MAP,"§e回响城路线与打法",
                "前庭一波热身。卫所清完哨队后，有侧翼援军。",
                "末室先清投影，再战执政官本体。",
                "普通／末日撤出紫圈。冒险横移离开光带。",
                "战后沿紫色粒子转场，通关原地领取到个人箱。"));
            inv.setItem(32,icon(Material.ENDER_CHEST,"§b打开个人箱","领取后的装备会在个人箱中装入"));
            if(station!=null){
                inv.setItem(10,icon(Material.ENDER_PEARL,"§b前往"+station.name(),"8魔力；落地沿铺装和地灯走到入口牌"));
                inv.setItem(28,icon(Material.COMPASS,"§6入口 · "+station.name(),
                        "落脚点 "+entry(selected),"入口牌 "+station.board(),"地面石钮 "+station.button(),
                        groupStation(selected)?"站到集结区按石钮入场，通关 30 秒后返回":"到石钮按使用键进入首室，再选难度"));
                if(atStation(selected,p.getLocation()))inv.setItem(11,icon(Material.STONE_BUTTON,"§a使用入口","走到入口牌旁后点击，免费到首室"));
                if(canReturn(selected,p))inv.setItem(23,icon(Material.OAK_DOOR,"§b返回"+station.name(),"免费返回地面入口，可先在原地领奖"));
            }
        }
        if(shared(visible)){
            if(receipt(p.getUniqueId(),id)==null){
                long wait=cooldown(visible,System.currentTimeMillis());
                inv.setItem(12,icon(Material.IRON_SWORD,"§a普通 · 进入首室自动警戒","警戒6秒后开战，也可提前选难度。","无须接任务，可中途加入同场战斗。"));
                inv.setItem(16,icon(Material.SHIELD,"§a增援当前战斗","进入已开放房间自动参战，以本人实际参战记录结算。"));
                if(wait>0||plugin.dungeonEdits().dirty("site-"+id)&&!runs.containsKey(id))
                    for(int slot:new int[]{10,11,12,13,14,16})inv.setItem(slot,icon(Material.CLOCK,"§e场地休整中",
                            wait>0?"约 "+((wait+999)/1000)+" 秒后再来":"等待场内无人后修复，请先离场。"));
            }
            if(canReturn(visible,p))inv.setItem(23,icon(Material.OAK_DOOR,"§b免费离场",exitName(visible)));
        }
        if (!id.isEmpty() && id.equals(BlackBannerCamp.SITE) && surveyedCamp() != null) {
            inv.setItem(12,icon(Material.CROSSBOW,"§c野外营地 · 直接接战","走入营地自动警戒，不用报名、倒数或分室。","一片战场内击败头目与弩哨，随后救人领奖。"));
            inv.setItem(13,icon(Material.DIAMOND_SWORD,"§6冒险 · 精英营地","更强敌人、原生精英技能；奖励二倍。"));
            inv.setItem(14,icon(Material.NETHERITE_SWORD,"§5末日 · 重装营地","更高血量与伤害，首领残血换招；奖励三倍。"));
            inv.setItem(24, icon(Material.CHEST,"§6现场战利品宝箱","清完12名敌人后，直接打开外哨宝箱拿奖励。","不需要救人、交任务或反复确认。"));
        }
        if(id.equals(AltarPoison.SITE)&&plugin.nativeRpg().healingCircleEnabled()){
            var circle=plugin.nativeRpg().state(p).getAsJsonObject("healingCircle");
            inv.setItem(33,circle==null
                ?icon(Material.BOOK,"§b治愈之环","牧师职业技能。毒藤黄圈预警后及时散开。","终室参战通关可取得一次免费学习资格。")
                :circle.get("learned").getAsBoolean()
                    ?icon(Material.GLISTERING_MELON_SLICE,"§b装入治愈之环","已学会。放到空槽，或自行选择替换。")
                    :circle.get("rewardEligible").getAsBoolean()
                        ?icon(Material.GLISTERING_MELON_SLICE,"§a学会并装入轮盘","免费学习治愈之环。空槽自动装入，满槽可自己选择。")
                        :icon(Material.BOOK,"§b治愈之环","参与终室并通关后可免费学习。也可在牧师Lv.3用1个学习点学习。"));
        }
        Run r = runs.get(id);
        if(!id.isEmpty()){
            adventureMenu(p,inv,choices,id,r);
            if(r==null||r.beacon==null)commissionMenu(p,inv,choices,id);
        }
        if (r != null && r.beacon != null && r.party.contains(p.getUniqueId())) {
            inv.setItem(31, icon(Material.WRITTEN_BOOK, "§6当前目标", beaconObjective(r), "点击输出文字和坐标"));
            int slot = 36;
            for (var option : beaconOptions(r, p)) {
                String problem = beaconChoiceProblem(r, p, option);
                var point = beaconMarker(r, option);
                String action = problem.isEmpty() ? "点击确认" : point == null ? "先到当前房间，重新打开菜单" : "先到标记 " + point.coordinates();
                inv.setItem(slot, icon(option.boon != null ? Material.AMETHYST_SHARD : option.marked() ? Material.GOLD_NUGGET : Material.MAP,
                    "§e" + option.label, boonDetail(r, option), action));
                choices.put(slot++, new BeaconExpedition.Token(r.id, r.stage, option.id).value());
            }
        }
        menus.put(inv,new Menu(id,receipt(p.getUniqueId(),id)!=null,null,Map.copyOf(choices)));
        p.openInventory(inv);
    }
    private void learnCircle(Player p){
        var circle=plugin.nativeRpg().state(p).getAsJsonObject("healingCircle");
        if(circle==null){p.sendMessage("§e治愈之环由牧师学习。终室参战通关可取得免费学习资格。");return;}
        if(!circle.get("rewardEligible").getAsBoolean()){
            if(circle.get("learned").getAsBoolean()){p.closeInventory();plugin.equipHealingCircle(p);}
            else p.sendMessage("§e参与本遗迹终室并通关，可免费学；也可在职业技能书中用1学习点学习（Lv.3）。");
            return;
        }
        p.closeInventory();
        plugin.nativeRpg().learnHealingCircle(p).whenComplete((learned,error)->{
            if(!plugin.isEnabled())return;
            Bukkit.getScheduler().runTask(plugin,()->{
                if(!p.isOnline())return;
                if(error!=null||!Boolean.TRUE.equals(learned)){
                    p.sendMessage("§e学习保存待确认，资格会保留。稍后打开本处结算重新核对。");
                }else if(p.getOpenInventory().getTopInventory().getType()==org.bukkit.event.inventory.InventoryType.CRAFTING){
                    plugin.equipHealingCircle(p);
                }else p.sendMessage("§a已学会治愈之环，可从本处结算或现有轮盘装入。");
            });
        });
    }
    @EventHandler public void click(InventoryClickEvent e){
        Menu menu=menus.get(e.getView().getTopInventory());if(menu==null)return;e.setCancelled(true);if(!(e.getWhoClicked() instanceof Player p))return;int slot=e.getRawSlot();if(slot<0||slot>=54)return;
        if(e.getClick()!=ClickType.LEFT&&e.getClick()!=ClickType.RIGHT)return;
        Bukkit.getScheduler().runTask(plugin,()->{
            if(!p.isOnline() || p.getOpenInventory().getTopInventory() != e.getView().getTopInventory())return;
            if(menu.offer!=null){
                if(slot==45){entryOffers.remove(p.getUniqueId(),menu.offer);open(p,menu.site);}
                else if(slot==49){p.closeInventory();command(p,entryConfirmation(menu.offer).substring("/mycli ".length()).split(" "));}
                return;
            }
            if(menu.choices.containsKey(slot)) {
                String choice=menu.choices.get(slot);
                if(choice.startsWith("difficulty:")){
                    p.closeInventory();command(p,new String[]{"dungeon","start",menu.site,choice.substring("difficulty:".length())});return;
                }
                if(choice.equals("story:mentor")){
                    if(own(p)!=null){p.sendMessage("§e先完成本场战斗，再回看路书。");return;}
                    p.closeInventory();
                    try{if(RuinStory.visit(p))return;}
                    catch(ReflectiveOperationException|RuntimeException|LinkageError unavailable){
                        plugin.getLogger().warning("Optional mentor unavailable: "+unavailable.getClass().getSimpleName());
                    }
                    p.sendMessage("§e小满当前无法开始新对话。首室投票，甬桥选做。书衡的个人委托需要单独接取，清场提交后备四张普通纸在主背包，从公会提交。");
                    return;
                }
                if(choice.startsWith("commission:")){
                    var task=commission(p,menu.site);
                    if(task!=null&&choice.equals("commission:"+task.id()))plugin.taskMarket().routes().detailMenu(p,task.id(),"all",1);
                    else p.sendMessage("§e委托已变更，请重新打开任务中心。");
                    return;
                }
                if(choice.startsWith("ballot:")){
                    String[] token=choice.split(":");
                    command(p,new String[]{"dungeon","choose",token[1],token[2]});
                }else command(p,new String[]{"dungeon","choose",choice});
                open(p,menu.site);
                return;
            }
            if(slot==31 && runs.containsKey(menu.site)){
                Run current=runs.get(menu.site);
                if(current.beacon!=null){status(p,menu.site);return;}
            }
            if(menu.site.isEmpty()){List<Site> list=new ArrayList<>(sites.values());if(slot>=10&&slot<10+list.size())open(p,list.get(slot-10).id);return;}
            if(slot==32){p.closeInventory();plugin.dungeon().openStash(p);return;}
            if(slot==33&&menu.site.equals(AltarPoison.SITE)&&plugin.nativeRpg().healingCircleEnabled()){learnCircle(p);return;}
            Site selected=sites.get(menu.site);
            if(selected==null)return;
            if(shared(selected)&&Set.of(10,11,12,13,14,16).contains(slot)&&!gate(selected,System.currentTimeMillis()).isEmpty()){
                p.closeInventory();status(p,selected.id);return;
            }
            String action=switch(slot){
                case 10->"travel";
                case 11->atStation(selected,p.getLocation())?"enter":"";
                case 12,13,14->"start";case 16->"join";case 22->"leave";
                case 23->canReturn(selected,p)?"exit":"";
                case 30->"claim";case 31->"info";default->"";
            };
            if(slot==49){open(p,"");return;}if(action.isEmpty())return;
            if((action.equals("start")||action.equals("join"))&&(menu.pendingReward||receipt(p.getUniqueId(),menu.site)!=null)){
                // Inspecting the blocker never implicitly claims or starts a challenge.
                explainPending(p,List.of(menu.site));open(p,menu.site);return;
            }
            p.closeInventory();command(p,DungeonAdvice.menuArgs(action,menu.site,slot==13?"adventure":slot==14?"apocalypse":"normal"));
            if(slot==31)command(p,new String[]{"dungeon","status",menu.site});
        });
    }
    @EventHandler public void drag(InventoryDragEvent e){if(menus.containsKey(e.getView().getTopInventory()))e.setCancelled(true);}
    @EventHandler public void close(InventoryCloseEvent e){
        menus.remove(e.getInventory());difficultyOffers.remove(e.getPlayer().getUniqueId(),e.getInventory());
    }
}
