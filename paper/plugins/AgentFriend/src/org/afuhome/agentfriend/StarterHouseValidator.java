package org.afuhome.agentfriend;

import java.util.*;

/** Bounded, world-independent inspection of one connected, furnished room. */
final class StarterHouseValidator {
    enum Kind { AIR, SOLID, GLASS, PANE, ROOF, DOOR, DOOR_TOP, BED, BED_HEAD, FURNITURE,
                LIQUID, OBSTACLE, INCOMPLETE_BED, INCOMPLETE_DOOR, UNLOADED }
    record Pos(int x, int y, int z) { Pos at(int dx,int dy,int dz) { return new Pos(x+dx,y+dy,z+dz); } }
    interface Grid {
        Kind kind(Pos p);
        boolean placed(Pos p);
        default int maxHeight() {return 320;}
        default Pos bedHead(Pos foot) {
            for(int[] d:SIDES) {
                Pos p=foot.at(d[0],0,d[1]);
                if(kind(p)==Kind.BED_HEAD)return p;
            }
            return null;
        }
        default Pos unreadPosition(Pos p) { return p; }
    }
    record Issue(String check, Pos position, Kind observed) {}
    record Shelter(Pos foot,Pos head,Pos footCover,Pos headCover,boolean ownBed,boolean ownRoof) {}
    record Credit(Pos bedFoot,boolean bed,boolean window,boolean door,int required,Pos windowSite,Pos doorSite) {}
    record Result(boolean floor, boolean walls, boolean roof, boolean window, boolean door, boolean bed,
                  boolean construction, int interior, int newBlocks, int structuralBlocks, String reason, Issue issue, Credit credit, Shelter shelter) {
        Result(boolean floor, boolean walls, boolean roof, boolean window, boolean door, boolean bed,
               boolean construction, int interior, int newBlocks, int structuralBlocks, String reason, Issue issue, Credit credit) {
            this(floor,walls,roof,window,door,bed,construction,interior,newBlocks,structuralBlocks,reason,issue,credit,null);
        }
        Result(boolean floor, boolean walls, boolean roof, boolean window, boolean door, boolean bed,
               boolean construction, int interior, int newBlocks, int structuralBlocks, String reason, Issue issue) {
            this(floor,walls,roof,window,door,bed,construction,interior,newBlocks,structuralBlocks,reason,issue,null);
        }
        Result(boolean floor, boolean walls, boolean roof, boolean window, boolean door, boolean bed,
               boolean construction, int interior, int newBlocks, int structuralBlocks, String reason) {
            this(floor,walls,roof,window,door,bed,construction,interior,newBlocks,structuralBlocks,reason,null);
        }
        boolean ready() {
            if(shelter!=null)return reason.equals("ready") && bed && roof && construction;
            return reason.equals("ready") && floor && walls && roof && window && door && bed && construction; }
        int progress() {
            if(shelter!=null)return (bed?1:0)+(roof?1:0);
            return (floor?1:0)+(walls?1:0)+(roof?1:0)+(window?1:0)+(door?1:0)+(bed?1:0)+(construction?1:0); }
    }
    private static final int[][] SIDES={{1,0},{-1,0},{0,1},{0,-1}};
    private static boolean inside(Kind k) { return k==Kind.AIR || k==Kind.BED || k==Kind.BED_HEAD || k==Kind.FURNITURE; }
    private static boolean wall(Kind k) { return k==Kind.SOLID || k==Kind.GLASS || k==Kind.PANE; }
    private static boolean roof(Kind k) { return k==Kind.SOLID || k==Kind.GLASS || k==Kind.ROOF; }
    static Result incomplete(boolean bed, int size, String reason, Issue issue) {
        return new Result(false,false,false,false,false,bed,false,size,0,0,reason,issue);
    }
    private static Issue at(Grid grid, String check, Pos position) {
        Kind kind=grid.kind(position);
        return new Issue(check,kind==Kind.UNLOADED?grid.unreadPosition(position):position,kind);
    }
    // Basic shelter is deliberately independent of the furnished-house contract.
    // Check just the actual paired bed and its two vertical columns. No blueprint IDs.
    static Result directFailure(String reason,Issue issue) {
        return new Result(false,false,false,false,false,false,false,0,0,0,reason,issue,null,
                new Shelter(null,null,null,null,false,false));
    }
    static Result shelter(Grid grid, Pos foot) {
        if(foot==null)return directFailure("place_complete_bed",null);
        Kind kind=grid.kind(foot);
        if(kind==Kind.UNLOADED)return directFailure("nearby_chunk_not_loaded",at(grid,"bed",foot));
        Pos head=grid.bedHead(foot);
        if(kind!=Kind.BED || head==null || grid.kind(head)!=Kind.BED_HEAD)
            return directFailure("complete_bed",at(grid,"bed",foot));
        Pos[] covers=new Pos[2];
        Issue clearance=null, gap=null;
        for(int i=0;i<2;i++) {
            Pos half=i==0?foot:head;
            Pos above=half.at(0,1,0);
            if(grid.kind(above)==Kind.UNLOADED)return directFailure("nearby_chunk_not_loaded",at(grid,"bed_clearance",above));
            if(grid.kind(above)!=Kind.AIR && clearance==null)clearance=at(grid,"bed_clearance",above);
            for(int y=half.y()+2;y<grid.maxHeight();y++){
                Pos top=new Pos(half.x(),y,half.z());
                Kind cover=grid.kind(top);
                if(cover==Kind.UNLOADED)return directFailure("nearby_chunk_not_loaded",at(grid,"roof",top));
                if(roof(cover)){covers[i]=top;break;}
            }
            if(covers[i]==null && gap==null)gap=at(grid,i==0?"foot_roof":"head_roof",half.at(0,2,0));
        }
        boolean ownBed=grid.placed(foot), ownRoof=gap==null && grid.placed(covers[0]) && grid.placed(covers[1]);
        String reason=clearance!=null?"bed_clearance":gap!=null?"cover_bed":
                !ownBed?"bed_placement_unverified":!ownRoof?"roof_placement_unverified":"ready";
        Issue issue=clearance!=null?clearance:gap!=null?gap:!ownBed?at(grid,"bed",foot):
                !ownRoof?at(grid,"roof",grid.placed(covers[0])?covers[1]:covers[0]):null;
        return new Result(false,false,gap==null,false,false,clearance==null,ownBed&&ownRoof,
                0,0,0,reason,issue,null,new Shelter(foot,head,covers[0],covers[1],ownBed,ownRoof));
    }

    static Result inspect(Grid grid, Pos seed) {
        if(seed==null) return incomplete(false,0,"place_complete_bed",null);
        if(grid.kind(seed)==Kind.UNLOADED) return incomplete(false,0,"nearby_chunk_not_loaded",at(grid,"bed",seed));
        if(grid.kind(seed)!=Kind.BED) return incomplete(false,0,"complete_bed",at(grid,"bed",seed));
        Pos pairedHead=grid.bedHead(seed);
        if(pairedHead==null)return incomplete(false,0,"complete_bed",at(grid,"bed",seed));
        Issue clearance=null;
        for(Pos half:List.of(seed,pairedHead)) {
            Pos above=half.at(0,1,0);
            if(grid.kind(above)==Kind.UNLOADED)
                return incomplete(false,0,"nearby_chunk_not_loaded",at(grid,"bed_clearance",above));
            if(clearance==null&&grid.kind(above)!=Kind.AIR)clearance=at(grid,"bed_clearance",above);
        }
        Set<Pos> room=new LinkedHashSet<>(), structure=new HashSet<>();ArrayDeque<Pos> queue=new ArrayDeque<>();
        queue.add(seed);room.add(seed);
        while(!queue.isEmpty()) {
            Pos p=queue.remove();
            if(Math.abs(p.x-seed.x)>15 || Math.abs(p.z-seed.z)>15 || room.size()>225)
                return incomplete(true,room.size(),"room_open_or_over_225_cells",at(grid,"scan_boundary",p));
            for(int[] d:SIDES) {
                Pos next=p.at(d[0],0,d[1]), top=next.at(0,1,0);Kind foot=grid.kind(next), head=grid.kind(top);
                if(foot==Kind.UNLOADED || head==Kind.UNLOADED)
                    return incomplete(true,room.size(),"nearby_chunk_not_loaded",at(grid,"interior",foot==Kind.UNLOADED?next:top));
                if(inside(foot) && (head==Kind.AIR || next.equals(pairedHead)) && room.add(next)) queue.add(next);
            }
        }
        Set<Pos> walk=new HashSet<>();queue.add(seed);walk.add(seed);
        while(!queue.isEmpty()) {Pos p=queue.remove();for(int[] d:SIDES) {
            Pos n=p.at(d[0],0,d[1]);if(room.contains(n) && grid.kind(n)!=Kind.FURNITURE && walk.add(n))queue.add(n);
        }}
        int minX=seed.x,maxX=seed.x,minZ=seed.z,maxZ=seed.z,solidColumns=0;
        boolean floor=true,walls=true,covered=true,window=false,door=false,bedHead=false;
        Issue unloaded=null, floorIssue=null, wallIssue=null, roofIssue=null, doorIssue=null;
        Set<Pos> perimeter=new LinkedHashSet<>();
        for(Pos p:room) {
            minX=Math.min(minX,p.x);maxX=Math.max(maxX,p.x);minZ=Math.min(minZ,p.z);maxZ=Math.max(maxZ,p.z);
            bedHead |= p.equals(pairedHead) && clearance==null;
            Pos base=p.at(0,-1,0);Kind below=grid.kind(base);
            boolean supported=below==Kind.SOLID || below==Kind.GLASS;
            floor &= supported;
            if(below==Kind.UNLOADED && unloaded==null)unloaded=at(grid,"floor",base);
            if(!supported && floorIssue==null)floorIssue=at(grid,"floor",base);
            structure.add(base);
            boolean hasRoof=false;
            Pos roofCheck=p.at(0,2,0);
            for(int y=2;y<=8;y++) { Pos top=p.at(0,y,0);Kind k=grid.kind(top);
                if(k==Kind.UNLOADED && unloaded==null)unloaded=at(grid,"roof",top);
                if(k==Kind.LIQUID || k==Kind.OBSTACLE || k==Kind.INCOMPLETE_BED || k==Kind.INCOMPLETE_DOOR){
                    roofCheck=top;break;
                }
                if(roof(k)){hasRoof=true;structure.add(top);break;} }
            covered &= hasRoof;
            if(!hasRoof && roofIssue==null)roofIssue=at(grid,"roof",roofCheck);
            for(int[] d:SIDES) if(!room.contains(p.at(d[0],0,d[1]))) perimeter.add(p.at(d[0],0,d[1]));
        }
        Set<Pos> outside=new HashSet<>(),windows=new HashSet<>();
        for(int x=minX-2;x<=maxX+2;x++)for(int z=minZ-2;z<=maxZ+2;z++) {
            Pos p=new Pos(x,seed.y,z);
            if((x==minX-2 || x==maxX+2 || z==minZ-2 || z==maxZ+2) && grid.kind(p)==Kind.AIR && grid.kind(p.at(0,1,0))==Kind.AIR && outside.add(p))queue.add(p);
        }
        while(!queue.isEmpty()) {Pos p=queue.remove();for(int[] d:SIDES) {
            Pos n=p.at(d[0],0,d[1]);
            if(n.x<minX-2 || n.x>maxX+2 || n.z<minZ-2 || n.z>maxZ+2 || room.contains(n) || perimeter.contains(n))continue;
            if(grid.kind(n)==Kind.AIR && grid.kind(n.at(0,1,0))==Kind.AIR && outside.add(n))queue.add(n);
        }}
        boolean creditedDoor=false;
        Pos doorSite=null, windowSite=null, alternateWindow=null;
        for(Pos p:perimeter) {
            Pos top=p.at(0,1,0);Kind a=grid.kind(p),b=grid.kind(top);
            if(unloaded==null && (a==Kind.UNLOADED || b==Kind.UNLOADED))
                unloaded=at(grid,"walls",a==Kind.UNLOADED?p:top);
            boolean portal=a==Kind.DOOR && b==Kind.DOOR_TOP;
            boolean enclosed=portal || wall(a) && wall(b);
            walls &= enclosed;
            if(!enclosed && wallIssue==null)wallIssue=at(grid,"walls",wall(a)||a==Kind.DOOR?top:p);
            if(a==Kind.SOLID && b==Kind.SOLID) solidColumns++;
            boolean exterior=false;for(int[] d:SIDES)exterior|=outside.contains(p.at(d[0],0,d[1]));
            if(exterior){
                if(a==Kind.GLASS || a==Kind.PANE)windows.add(p);
                if(b==Kind.GLASS || b==Kind.PANE)windows.add(p.at(0,1,0));
            }
            window |= !windows.isEmpty();
            structure.add(p);structure.add(p.at(0,1,0));
            // Guidance may suggest only a visible, personally built exterior wall.
            if(exterior && a==Kind.SOLID && b==Kind.SOLID && grid.placed(top)) {
                if(windowSite==null)windowSite=top;
                else if(alternateWindow==null)alternateWindow=top;
                if(doorSite==null && grid.placed(p) && grid.kind(p.at(0,-1,0))==Kind.SOLID) {
                    for(int[] d:SIDES) {
                        Pos in=p.at(d[0],0,d[1]),out=p.at(-d[0],0,-d[1]);
                        if(walk.contains(in)&&grid.kind(in)==Kind.AIR&&outside.contains(out)
                                &&grid.kind(out.at(0,-1,0))==Kind.SOLID) {doorSite=p;break;}
                    }
                }
            }
            if(portal) for(int[] d:SIDES) {
                Pos in=p.at(d[0],0,d[1]),out=p.at(-d[0],0,-d[1]);
                if(!room.contains(in))continue;
                Pos head=out.at(0,1,0), support=out.at(0,-1,0);
                if(walk.contains(in) && outside.contains(out) && grid.kind(out)==Kind.AIR
                        && grid.kind(head)==Kind.AIR && grid.kind(support)==Kind.SOLID) {
                    door=true;
                    creditedDoor|=grid.placed(p);
                }
                else if(doorIssue==null) {
                    Pos obstruction=!walk.contains(in)?in:grid.kind(out)!=Kind.AIR?out:
                            grid.kind(head)!=Kind.AIR?head:grid.kind(support)!=Kind.SOLID?support:out;
                    doorIssue=at(grid,"door",obstruction);
                }
            }
        }
        floor &= room.size()>=9 && maxX-minX>=2 && maxZ-minZ>=2;
        walls &= solidColumns>=4;
        int newBlocks=(int)structure.stream().filter(grid::placed).count();
        boolean newWindow=windows.stream().anyMatch(grid::placed);
        if(!door && doorSite!=null && doorSite.at(0,1,0).equals(windowSite))windowSite=alternateWindow;
        int required=Math.max(12,(structure.size()+1)/2);
        Credit credit=new Credit(seed,grid.placed(seed),newWindow,creditedDoor,required,
                window||solidColumns<=4?null:windowSite,door||solidColumns<=4||doorIssue!=null?null:doorSite);
        boolean construction=newBlocks>=required && credit.bed() && credit.window() && credit.door();
        String reason=unloaded!=null?"nearby_chunk_not_loaded":clearance!=null?"complete_bed":!floor?"need_3x3_supported_room":
                !walls?"close_two_block_high_walls":!covered?"cover_every_room_column":!window?"add_glass_window":
                !door?"add_complete_accessible_door":!bedHead?"complete_bed":!construction?"build_your_own_structure":"ready";
        if(reason.equals("add_complete_accessible_door") && doorIssue!=null && doorIssue.observed()==Kind.UNLOADED)
            reason="nearby_chunk_not_loaded";
        Issue issue=switch(reason) {
            case "nearby_chunk_not_loaded" -> unloaded!=null?unloaded:doorIssue;
            case "need_3x3_supported_room" -> floorIssue!=null?floorIssue:wallIssue!=null?wallIssue:at(grid,"interior",seed);
            case "close_two_block_high_walls" -> wallIssue;
            case "cover_every_room_column" -> roofIssue;
            case "add_complete_accessible_door" -> doorIssue;
            case "complete_bed" -> clearance!=null?clearance:at(grid,"bed",seed);
            default -> null;
        };
        return new Result(floor,walls,covered,window,door,bedHead,construction,room.size(),newBlocks,structure.size(),reason,issue,credit);
    }
}
