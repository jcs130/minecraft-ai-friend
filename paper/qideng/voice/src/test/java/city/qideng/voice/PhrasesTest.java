package city.qideng.voice;

import java.util.List;

public final class PhrasesTest {
    private static void check(String line) {
        var parts=Phrases.split(line);
        if(!String.join("",parts).equals(line)) throw new AssertionError("lost text");
        if(line.length()<=17 && parts.size()!=1) throw new AssertionError("short reply");
        for(String piece:parts) {
            if(piece.length()>17 || piece.isBlank() || Character.isLowSurrogate(piece.charAt(0))
                    || Character.isHighSurrogate(piece.charAt(piece.length()-1))) throw new AssertionError("bad boundary");
        }
    }

    public static void main(String[] args) {
        for(int i=1;i<=96;i++) check("灯".repeat(i));
        for(int i=0;i<45;i++) check("桥".repeat(i)+"𠮷"+"灯".repeat(49));
        for(String text:List.of("蓝色，我记得。","我沿着桥头的灯走，差点迷了路。闻到一阵薄荷香，才认出船娘打的结。",
                "从前那场大雪遮住了桥头左侧的指路牌，镇上的手艺人便用纸灯做了第三盏路标。")) check(text);
        System.out.println("PASS bounded Mandarin phrases, exact text reconstruction and code point boundaries");
    }
}
