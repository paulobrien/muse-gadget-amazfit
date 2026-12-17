// Matte 480px RGB frames using the gadget converter's border-connected
// white mask. Keep highlights inside dark outlines, feather the silhouette.
#include <stdio.h>
#include <stdint.h>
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
int main(void) {
    for(int f=0; f<12; f++) {
        if(fread(rgb,1,sizeof rgb,stdin)!=sizeof rgb) return 1;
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
        if(end<2*(W-1) || mask[0]+mask[W-1]+mask[N-W]+mask[N-1]<2) return 2;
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
        if(fwrite(rgb,1,sizeof rgb,stdout)!=sizeof rgb) return 4;
    }
    return 0;
}
