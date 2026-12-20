package city.qideng.voice;

import java.util.*;

/** Natural pauses for the local cast, with full coverage and bounded individual PCM buffers. */
final class Phrases {
    private static final int WIDTH=17;
    private static final String STOPS="。！？!?…";
    private static final String PAUSES="，、：；,; ";
    private Phrases() {}
    static List<String> split(String text) {
        if(text==null || text.isBlank() || text.length()>96) throw new IllegalArgumentException("length");
        List<String> result=new ArrayList<>();
        for(int start=0;start<text.length();) {
            int end=text.length();
            if(end-start>WIDTH) {
                int high=start+Math.min(WIDTH,end-start-4);
                end=high;
                for(String separators:List.of(STOPS,PAUSES)) {
                    int found=0;
                    for(int i=high;i>=start+7;i--)
                        if(separators.indexOf(text.charAt(i-1))>=0) { found=i; break; }
                    if(found!=0) { end=found; break; }
                }
                if(Character.isLowSurrogate(text.charAt(end))) end--;
                while(end>start+6 && (STOPS+PAUSES).indexOf(text.charAt(end))>=0) end--;
                if(Character.isLowSurrogate(text.charAt(end))) end--;
            }
            result.add(text.substring(start,end));
            start=end;
        }
        return List.copyOf(result);
    }
}
