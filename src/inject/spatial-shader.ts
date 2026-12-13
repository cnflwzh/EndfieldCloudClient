// Shared source-space operators. "pos" is in UV coordinates, offsets in texels.
export const spatial = `
uniform sampler2D history;
uniform bool hasHistory;
uniform vec2 magnification;
vec3 readAt(vec2 pos, vec2 offset) { return texture(image, pos+offset*pixel).rgb; }
float lumAt(vec2 pos, vec2 offset) { return luma(readAt(pos,offset)); }

// A block seam is a small step between two relatively flat regions. Reject
// stronger edges and high-frequency texture before blending across 4/8/16 grids.
vec3 seam(vec2 p, vec3 center, vec2 axis, float coord) {
  float k=mod(floor(coord),4.);
  if(k>0. && k<3.) return vec3(0.);
  vec2 dir = k==0. ? -axis : axis;
  vec3 across=readAt(p,dir), a=readAt(p,-dir), b=readAt(p,dir*2.);
  vec3 gap=across-center;
  float stepSize=length(gap)*.57735;
  float slope=length(center-a)+length(across-b);
  float flatness=1.-smoothstep(.012,.075,slope);
  float block=1.-smoothstep(.032,.094,stepSize);
  return (.42*flatness*block)*(gap+.2*((a-center)+(b-across)));
}
vec3 repair(vec2 p) {
  vec2 xy=floor(p/pixel);
  vec3 c=texture(image,p).rgb;
  vec3 correction=seam(p,c,vec2(1,0),xy.x)+seam(p,c,vec2(0,1),xy.y);
  // Edge-preserving smoothing of low-amplitude ringing between block seams.
  vec3 sum=vec3(0.);
  for(int i=0;i<4;i++){
    vec2 delta=i==0?vec2(0,1):i==1?vec2(0,-1):i==2?vec2(1,0):vec2(-1,0);
    vec3 diff=readAt(p,delta)-c;
    sum+=diff*(1.-smoothstep(.017,.069,length(diff)));
  }
  return c+correction+.105*sum;
}

// Start with cubic reconstruction. Estimate the local gradient, restore
// contrast across it and preserve the tangent of oblique strokes. The four
// closest texels bound ringing on high-contrast UI and thin lettering.
vec3 edgeScale(vec2 p) {
  vec2 base=(floor(p/pixel-.5)+.5)*pixel;
  vec3 a=texture(image,base).rgb, b=readAt(base,vec2(1,0));
  vec3 c=readAt(base,vec2(0,1)), d=readAt(base,vec2(1));
  vec2 g=.5*vec2(luma(b+d-a-c),luma(c+d-a-b));
  float power=dot(g,g);
  g*=inversesqrt(max(power,1e-6));
  float strength=smoothstep(.0005,.045,power);
  vec3 cubic=sampleVideo(p);
  vec3 linearColor=texture(image,p).rgb;
  float normal=.5*(lumAt(p,g*.86)+lumAt(p,-g*.86));
  float delta=(luma(linearColor)-normal)*.34*strength;
  vec3 value=cubic+.25*(cubic-linearColor)+clamp(delta,-.065,.065);
  vec3 lo=min(min(a,b),min(c,d)), hi=max(max(a,b),max(c,d));
  vec3 margin=.012+.08*(hi-lo);
  return clamp(value,lo-margin,hi+margin);
}

vec3 stylize(vec2 p, vec3 center) {
  vec2 x=vec2(1,0),y=vec2(0,1);
  float a=lumAt(p,-x-y),b=lumAt(p,-y),c=lumAt(p,x-y);
  float d=lumAt(p,-x),e=luma(center),f=lumAt(p,x);
  float h=lumAt(p,y-x),i=lumAt(p,y),j=lumAt(p,x+y);
  vec2 g=.25*vec2(c+2.*f+j-a-2.*d-h,h+2.*i+j-a-2.*b-c);
  float energy=length(g);
  vec2 tangent=vec2(-g.y,g.x)/max(.0001,energy);
  float gate=smoothstep(.025,.18,energy);
  if(kernel==8) {
    float farY=0.;
    for(int k=0;k<4;k++) {
      vec2 dir=k==0?x:k==1?-x:k==2?y:-y;
      farY+=lumAt(p,dir*3.)+lumAt(p,dir*7.);
    }
    float diff=e-farY*.125;
    return center+clamp(diff*.35,-.055,.055)*(1.-.72*gate);
  }
  if(kernel==9) {
    vec3 along=.5*(readAt(p,tangent*.72)+readAt(p,-tangent*.72));
    float diagonal=abs(tangent.x*tangent.y)*2.;
    return mix(center,along,gate*(.11+.65*diagonal));
  }
  // Line-art filter bank: two oriented second derivatives, a Laplacian
  // response and tangent smoothing. Protect untextured fills.
  float lap=e-(4.*(b+d+f+i)+a+c+h+j)/20.;
  float ridge=min(2.*e-b-i,2.*e-d-f);
  float ink=min(0.,ridge)*.16;
  float along=.5*(lumAt(p,tangent*.65)+lumAt(p,-tangent*.65));
  return center+clamp(.97*lap+ink+.35*gate*(along-e),-.102,.087)
    *smoothstep(.003,.03,abs(lap)+energy);
}

float prevY(vec2 p,vec2 shift){return luma(texture(history,p+pixel*shift).rgb);}
// Match a cross-shaped patch within a one-pixel motion radius. Limit history
// to the current neighborhood on cuts, disocclusions and moving UI edges.
vec3 temporal(vec2 p, vec3 now) {
  if(!hasHistory)return now;
  vec2 x=vec2(1,0),y=vec2(0,1);
  vec4 neighbors=vec4(lumAt(p,x),lumAt(p,-x),lumAt(p,y),lumAt(p,-y));
  float best=1e3;
  vec2 motion=vec2(0.);
  for(int i=0;i<9;i++){
    vec2 v=vec2(i%3-1,i/3-1);
    vec4 delta=neighbors-vec4(prevY(p,v+x),prevY(p,v-x),prevY(p,v+y),prevY(p,v-y));
    float error=dot(abs(delta),vec4(.2))+.2*abs(lumAt(p,vec2(0))-prevY(p,v))+.003*length(v);
    if(error<best){best=error;motion=v;}
  }
  float weight=.42*(1.-smoothstep(.009,.055,best));
  vec2 off=p+motion*pixel;
  vec3 prior=texture(history,off).rgb;
  // Recover the preceding frame's high-frequency residual at output resolution.
  vec3 mean=.25*(texture(history,off+x*pixel).rgb+texture(history,off-x*pixel).rgb+
                 texture(history,off+y*pixel).rgb+texture(history,off-y*pixel).rgb);
  prior+=clamp((prior-mean)*.42,vec3(-.06),vec3(.06));
  return now+weight*clamp(prior-now,vec3(-.09),vec3(.09));
}
`
