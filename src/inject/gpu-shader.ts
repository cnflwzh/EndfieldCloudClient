import { spatial } from './spatial-shader'

// Full-screen triangle. DOM video textures are uploaded top-row first.
export const vertex = `#version 300 es
out vec2 uv;
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
  uv = vec2(p.x, 1.0 - p.y);
}`

export const fragment = `#version 300 es
precision highp float;
uniform sampler2D image;
uniform vec2 pixel;
uniform vec4 crop;
uniform vec4 basic; // sharpen, contrast, saturation, brightness
uniform vec4 tone;  // inverse gamma, temperature, shadows, highlights
uniform int kernel;
uniform int stage;
in vec2 uv;
out vec4 outputColor;

// Catmull-Rom or a two-lobe windowed sinc. Combine the two positive
// center taps via hardware linear interpolation, leaving 3 reads per axis.
vec4 weights(float t) {
  if (kernel == 3) {
    vec4 x = vec4(t+1., t, 1.-t, 2.-t) * 3.14159265;
    vec4 safe = max(x, vec4(.0001));
    vec4 w = (sin(safe) / safe) * (sin(safe * .5) / (safe * .5));
    return w / dot(w, vec4(1.));
  }
  float s = t*t;
  return vec4(-.5*t+s-.5*s*t, 1.-2.5*s+1.5*s*t, .5*t+2.*s-1.5*s*t, -.5*s+.5*s*t);
}

vec3 sampleVideo(vec2 pos) {
  if (kernel < 2 || kernel == 4) return texture(image, pos).rgb;
  vec2 coord = pos / pixel - .5;
  vec2 base = floor(coord) + .5;
  vec4 wx = weights(fract(coord.x)), wy = weights(fract(coord.y));
  vec3 x = (base.x + vec3(-1., wx.z/(wx.y+wx.z), 2.)) * pixel.x;
  vec3 y = (base.y + vec3(-1., wy.z/(wy.y+wy.z), 2.)) * pixel.y;
  vec3 sum = vec3(0.);
  vec3 rows = vec3(wy.x, wy.y+wy.z, wy.w);
  for (int i=0; i<3; i++) {
    sum += rows[i] * (texture(image, vec2(x.x,y[i])).rgb * wx.x
      + texture(image, vec2(x.y,y[i])).rgb * (wx.y+wx.z)
      + texture(image, vec2(x.z,y[i])).rgb * wx.w);
  }
  return clamp(sum,0.,1.);
}

float luma(vec3 c) { return dot(c,vec3(.2126,.7152,.0722)); }
${spatial}
void main() {
  vec2 pos = uv * crop.xy + crop.zw;
  if (any(lessThan(pos,vec2(0.))) || any(greaterThan(pos,vec2(1.)))) {
    outputColor = vec4(0.,0.,0.,1.);
    return;
  }
  if ((kernel==6 || kernel==7) && stage == -1) {
    outputColor = vec4(repair(pos),1.);
    return;
  }
  vec3 c = texture(image,pos).rgb;
  if (kernel==2 || kernel==3) c=sampleVideo(pos);
  if ((kernel==5 || kernel==7 || kernel==11 || kernel==12) && max(magnification.x,magnification.y)>1.001)
    c=edgeScale(pos);
  if(kernel>=8 && kernel<=10) c=stylize(pos,c);
  if(kernel==11) c=temporal(pos,c);
  if (basic.x > 0.) {
    vec3 n=texture(image,pos-pixel.y*vec2(0.,1.)).rgb;
    vec3 s=texture(image,pos+pixel.y*vec2(0.,1.)).rgb;
    vec3 w=texture(image,pos-pixel.x*vec2(1.,0.)).rgb;
    vec3 e=texture(image,pos+pixel.x*vec2(1.,0.)).rgb;
    float low = min(luma(c),min(min(luma(n),luma(s)),min(luma(w),luma(e))));
    float high = max(luma(c),max(max(luma(n),luma(s)),max(luma(w),luma(e))));
    // Limit sharpening at strong edges and near clipping. Suppress tiny
    // deviations in smooth areas to avoid amplifying compression noise.
    float headroom = sqrt(max(0.,min(low,1.-high))/max(.001,high));
    float strength = basic.x * headroom * smoothstep(.003,.035,high-low);
    vec3 nearMean = .25*(n+s+w+e);
    if (kernel == 4) {
      // Two spatial bands: retain fine strokes and restore contrast across
      // softened edges. Limit luma excursions and leave chroma unchanged.
      vec2 d = 1.8*pixel;
      vec3 farMean = .25*(texture(image,pos+d).rgb + texture(image,pos-d).rgb
        + texture(image,pos+vec2(d.x,-d.y)).rgb + texture(image,pos+vec2(-d.x,d.y)).rgb);
      float fine = luma(c-nearMean);
      float broad = luma(nearMean-farMean);
      float detail = fine*1.65 + broad*.52;
      float gate = smoothstep(.004,.028,abs(fine)+abs(broad));
      float limit = .020 + .075*smoothstep(.015,.32,high-low);
      float delta = clamp(detail*basic.x*gate,-limit,limit);
      c += clamp(delta,-min(c.r,min(c.g,c.b)),1.-max(c.r,max(c.g,c.b)));
    } else {
      c += (c-nearMean) * strength * 2.;
    }
  }
  c = mix(vec3(luma(c)),c,basic.z);
  c = ((c-.5)*basic.y+.5)*basic.w;
  float l = clamp(luma(c),0.,1.);
  c += l*(1.-l)*mix(tone.z,tone.w,smoothstep(.2,.8,l));
  c *= vec3(1.+tone.y,1.,1.-tone.y);
  outputColor = vec4(pow(clamp(c,0.,1.),vec3(tone.x)),1.);
}`
