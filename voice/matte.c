// Matte 480px RGB frames using the gadget converter's border-connected
// white mask. Keep highlights inside dark outlines, feather the silhouette.
#include <stdio.h>
#include <stdint.h>
#include <string.h>
enum { W=480, N=W*W };
static uint8_t rgb[N*3], mask[N], contrast[N];
static int queue[N], end, row[N], sums[N];

static int clamp(int p) { return p<0 ? 0 : p<W ? p : W-1; }
static void box(const uint8_t *src, int r) {
    for(int y=0; y<W; y++) for(int x=0; x<W; x++) {
        int s=0;
        for(int k=-r;k<=r;k++) s+=src[y*W+clamp(x+k)];
        row[y*W+x]=s;
    }
    for(int y=0; y<W; y++) for(int x=0; x<W; x++) {
        int s=0;
        for(int k=-r;k<=r;k++) s+=row[clamp(y+k)*W+x];
        sums[y*W+x]=s;
    }
}
static void visit(int i) {
    if(mask[i] || sums[i]>175) return;
    mask[i]=1;
    queue[end++]=i;
}
// Keep the hem fixed. The shoulders expand slightly, carrying the head
// upwards without stretching the face. Sample the same original every time.
static int breathe(void) {
    static const double phase[]={0,.067,.25,.5,.75,.933,1,.933,.75,.5,.25,.067};
    static uint8_t frame[N*3];
    for(int f=0;f<12;f++) {
        for(int y=0;y<W;y++) {
            double t=(W-1-y)/240.0;
            if(t>1) t=1;
            double lift=phase[f]*t*t*(3-2*t);
            double sy=y+6*lift;
            int y0=clamp((int)sy), y1=clamp(y0+1);
            double fy=sy-y0;
            double chest=1-(y-320.0)*(y-320.0)/(150.0*150.0);
            double gain=1-.01*phase[f]*(chest>0 ? chest*chest : 0);
            for(int x=0;x<W;x++) {
                double sx=239.5+(x-239.5)*gain;
                int x0=clamp((int)sx),x1=clamp(x0+1);
                double fx=sx-x0;
                for(int k=0;k<3;k++) {
                    double a=rgb[3*(y0*W+x0)+k]*(1-fx)+rgb[3*(y0*W+x1)+k]*fx;
                    double b=rgb[3*(y1*W+x0)+k]*(1-fx)+rgb[3*(y1*W+x1)+k]*fx;
                    frame[3*(y*W+x)+k]=(uint8_t)(a*(1-fy)+b*fy+.5);
                }
            }
        }
        if(fwrite(frame,1,sizeof frame,stdout)!=sizeof frame) return 4;
    }
    return 0;
}
int main(int argc,char **argv) {
    int still=argc==2 && !strcmp(argv[1],"breath");
    for(int f=0; f<12; f++) {
        if(still) {
            static uint8_t rgba[N*4];
            if(fread(rgba,1,sizeof rgba,stdin)!=sizeof rgba) return 1;
            int clear=0,visible=0;
            for(int i=0;i<N;i++) {
                int a=rgba[i*4+3];
                if(a<16) clear++;
                if(a>128) visible++;
                for(int k=0;k<3;k++) rgb[i*3+k]=(rgba[i*4+k]*a+127)/255;
            }
            if(visible<N/100) return 3;
            if(clear>N/50) return breathe();
        } else if(fread(rgb,1,sizeof rgb,stdin)!=sizeof rgb) return 1;
        end=0;
        for(int i=0;i<N;i++) {
            int m=255;
            for(int k=0;k<3;k++) if(rgb[i*3+k]<m) m=rgb[i*3+k];
            contrast[i]=m<231 ? 24 : 255-m;
            mask[i]=0;
        }
        box(contrast,2);
        for(int i=0;i<W;i++) {
            visit(i); visit(N-W+i); visit(i*W); visit(i*W+W-1);
        }
        if(end<2*(W-1) || mask[0]+mask[W-1]+mask[N-W]+mask[N-1]<2) return still ? breathe() : 2;
        for(int j=0;j<end;j++) {
            int i=queue[j];
            if(i%W) visit(i-1);
            if(i%W!=W-1) visit(i+1);
            if(i>=W) visit(i-W);
            if(i<N-W) visit(i+W);
        }
        if(end==N) return 3;
        box(mask,3);
        for(int i=0;i<N;i++) {
            double t=(sums[i]-5.0)/28;
            t=t<0 ? 0 : t>1 ? 1 : t;
            double a=1-t*t*(3-2*t);
            for(int k=0;k<3;k++) rgb[i*3+k]=(uint8_t)(rgb[i*3+k]*a+0.5);
        }
        if(still) return breathe();
        if(fwrite(rgb,1,sizeof rgb,stdout)!=sizeof rgb) return 4;
    }
    return 0;
}
