package city.qideng.wardrobe;

import java.awt.Color;
import java.awt.Graphics2D;
import java.awt.image.BufferedImage;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import javax.imageio.ImageIO;

/** Procedural 52 × 90 pixel covers for the two native YSM buttons. Keep the bottom free for labels. */
final class Covers {
    static final int W=52,H=90;
    private final BufferedImage canvas=new BufferedImage(W,H,BufferedImage.TYPE_INT_RGB);
    private final Graphics2D pen=canvas.createGraphics();
    private void rect(int color,int x,int y,int w,int h){
        pen.setColor(new Color(color));pen.fillRect(x,y,w,h);
    }
    private void poly(int color,int... xy){
        int n=xy.length/2;
        int[] xs=new int[n],ys=new int[n];
        for(int i=0;i<n;i++){xs[i]=xy[2*i];ys[i]=xy[2*i+1];}
        pen.setColor(new Color(color));pen.fillPolygon(xs,ys,n);
    }
    private void glint(int x,int y){
        rect(0xffedae,x-2,y,5,1);rect(0xffedae,x,y-2,1,5);
        rect(0xffffff,x,y,1,1);
    }
    private void town(){
        pen.setColor(new Color(0xffdb89));pen.fillOval(24,13,19,19);
        poly(0x367479,0,28,10,20,26,31,44,23,52,27,52,53,0,53);
        poly(0x225158,0,36,9,30,18,36,25,31,32,36,45,29,52,34,52,57,0,57);
        for(int i=0;i<3;i++){
            int x=4+15*i,y=i==1?32:40;
            rect(0x172c3b,x,y,14,13);
            rect(0xe28b54,x+2,y+1,10,7);rect(0xffe49e,x+2,y+2,10,4);
            for(int j=0;j<3;j++)rect(0x683e36,x+4+j*3,y+1,1,7);
            poly(0x34273b,x-4,y,x+5,y-8,x+9,y-8,x+18,y);
            poly(0xc4584a,x-4,y-1,x+5,y-10,x+9,y-10,x+17,y-1);
            rect(0xffbd69,x-3,y-2,20,1);rect(0xffce78,x+5,y-11,4,1);
        }
        rect(0x152a3b,0,51,W,3);rect(0x377e81,0,54,W,2);
        for(int i=0;i<5;i++){
            rect(0x5fb7ad,4+i*9,57+(i%3)*2,6,1);
            rect(0xd39d62,9+i*7,58+(i%2)*2,3,1);
        }
        glint(12,13);glint(20,18);
    }
    private void costume(){
        pen.setColor(new Color(0xb55159));pen.fillOval(7,15,38,38);
        rect(0xf6c482,24,12,4,2);rect(0xf6c482,28,14,2,4);rect(0xf6c482,25,18,4,2);
        rect(0xf6c482,25,20,2,3);
        poly(0xffcf82,9,29,26,20,43,29,42,31,26,23,10,31);
        poly(0xffe5bf,8,30,19,25,23,26,29,26,33,25,44,30,48,45,37,49,33,42,
                37,56,15,56,19,42,15,49,4,45);
        poly(0xc45450,8,30,15,27,19,42,15,46,6,43);
        poly(0xcf6456,44,30,37,27,33,42,37,46,46,43);
        poly(0x803351,18,25,25,32,34,25,28,40,23,40);
        poly(0xda574e,30,25,34,25,25,40,20,40);
        poly(0xb33845,20,43,32,43,36,56,16,56);
        rect(0x522c46,18,38,16,6);
        rect(0xecac64,18,39,16,3);rect(0xffdf8c,16,53,20,2);
        glint(25,40);glint(10,18);glint(41,13);glint(41,54);
    }
    byte[] draw(boolean local)throws IOException{
        rect(local?0x482339:0x132d3c,0,0,W,H);
        rect(local?0x7a374c:0x194254,2,2,W,59);
        if(local)costume();else town();
        rect(0x201e2b,0,64,W,26);
        int gold=local?0xf9ad79:0x65c4c2;
        rect(gold,0,0,W,1);rect(gold,0,0,1,H);rect(gold,W-1,0,1,H);rect(gold,0,H-1,W,1);
        for(int x:new int[]{2,43}){rect(gold,x,2,7,1);rect(gold,x,87,7,1);}
        rect(gold,6,63,16,1);rect(gold,30,63,16,1);glint(26,63);
        pen.dispose();
        var out=new ByteArrayOutputStream();
        if(!ImageIO.write(canvas,"png",out)||out.size()>4096)throw new IOException("invalid folder icon");
        return out.toByteArray();
    }
}
