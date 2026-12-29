/**
 * Custom GLSL family shaders for the Phase A kernel runtime.
 *
 * Every family is one fragment program; `uMode` selects the catalogue variant
 * inside the family (no runtime substring tests, no hash bias — the mode is
 * stored per effect in `registry.generated.ts`). All uniforms are declared in
 * the prelude and driven by `render.ts`.
 */
export const FILTER_VERT = `in vec2 aPosition;
out vec2 vTextureCoord;
uniform vec4 uInputSize;
uniform vec4 uOutputFrame;
uniform vec4 uOutputTexture;
vec4 filterVertexPosition( void ) {
    vec2 position = aPosition * uOutputFrame.zw + uOutputFrame.xy;
    position.x = position.x * (2.0 / uOutputTexture.x) - 1.0;
    position.y = position.y * (2.0 * uOutputTexture.z / uOutputTexture.y) - uOutputTexture.z;
    return vec4(position, 0.0, 1.0);
}
vec2 filterTextureCoord( void ) { return aPosition * (uOutputFrame.zw * uInputSize.zw); }
void main(void) { gl_Position = filterVertexPosition(); vTextureCoord = filterTextureCoord(); }`;

const PRELUDE = `in vec2 vTextureCoord;
out vec4 finalColor;
uniform sampler2D uTexture;
uniform float uT;
uniform float uU;
uniform float uMode;
uniform vec4 uLook;
uniform vec3 uColA;
uniform vec3 uColB;
uniform vec2 uTexel;
uniform float uTime;
uniform float uBgMode;
float h21(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float vnoise(vec2 p){ vec2 i = floor(p); vec2 f = fract(p); f = f*f*(3.0-2.0*f);
  float a = h21(i); float b = h21(i+vec2(1.0,0.0)); float c = h21(i+vec2(0.0,1.0)); float d = h21(i+vec2(1.0,1.0));
  return mix(mix(a,b,f.x), mix(c,d,f.x), f.y); }
float fbm(vec2 p){ float v = 0.0; float a = 0.5; for(int i=0;i<4;i++){ v += a*vnoise(p); p *= 2.03; a *= 0.5; } return v; }
float luma(vec3 c){ return dot(c, vec3(0.2126,0.7152,0.0722)); }
vec3 rotHue(vec3 c, float a){ const vec3 k = vec3(0.57735); float ca = cos(a); return c*ca + cross(k,c)*sin(a) + k*dot(k,c)*(1.0-ca); }
vec3 clip3(vec3 c){ return clamp(c, 0.0, 1.0); }
vec4 sampleSrc(vec2 uv){
  vec4 t = texture(uTexture, clamp(uv, 0.0, 1.0));
  vec3 rgb = t.a > 0.001 ? clamp(t.rgb / t.a, 0.0, 1.0) : vec3(0.0);
  return vec4(rgb, t.a);
}
vec4 emitColor(vec3 straightRgb, float alpha){
  float a = clamp(alpha, 0.0, 1.0);
  vec3 c = clip3(straightRgb);
  if (uBgMode < 0.5) {
    return vec4(c * a, a);
  }
  if (uBgMode < 1.5) {
    return vec4(c * a, 1.0);
  }
  return vec4(c, 1.0);
}
`;

const FILM_GRAIN = `
void main(){
  vec2 uv = vTextureCoord;
  vec4 s0 = sampleSrc(uv);
  vec3 col = s0.rgb;
  float srcA = s0.a;
  float amt = 0.14 + uT * 0.72;
  float g = 0.0;
  if (uMode < 0.5) {
    g = h21(uv * vec2(520.0, 300.0) + uU * 13.0) - 0.5;
  } else if (uMode < 1.5) {
    vec2 p = uv * 180.0 + uU * 7.0;
    g = (vnoise(p) + vnoise(p * 2.0) - 1.0) * 0.85;
  } else if (uMode < 2.5) {
    g = (fbm(uv * vec2(90.0, 52.0) + uU * 3.0) - 0.5) * 1.7;
    col = rotHue(col, 0.08 * sin(uU + uv.x * 4.0));
  } else if (uMode < 3.5) {
    vec2 q = floor(uv * vec2(80.0, 45.0) + uU * 5.0);
    float nr = (h21(q) - 0.5) * 0.9;
    float ng = (h21(q + 7.0) - 0.5) * 0.9;
    float nb = (h21(q + 19.0) - 0.5) * 0.9;
    col.r += amt * nr;
    col.g += amt * ng;
    col.b += amt * nb;
    g = (nr + ng + nb) * 0.33;
  } else if (uMode < 4.5) {
    float row = h21(vec2(floor(uv.y * 90.0), floor(uU * 8.0)));
    g = (h21(uv * 300.0 + row * 9.0) - 0.5) * 1.6;
    col *= 0.88 + 0.24 * sin(uU * 40.0 + uv.y * 30.0);
  } else {
    float band = floor(uv.y * 20.0);
    float r = h21(vec2(band, floor(uU * 12.0)));
    vec2 duv = uv + vec2((r - 0.5) * 0.16 * uT, 0.0);
    vec4 sd = sampleSrc(duv);
    col = sd.rgb;
    srcA = sd.a;
    col.r = sampleSrc(duv + vec2(0.025 * uT, 0.0)).r;
    g = (h21(uv * vec2(600.0, 40.0) + uU) - 0.5) * 1.3;
  }
  col += g * amt * vec3(1.05, 1.0, 0.92);
  col = mix(col, col * 0.55 + vec3(0.45) * luma(col), 0.16);
  if (uBgMode >= 1.5) {
    finalColor = vec4(clip3(col), 1.0);
  } else {
    float grainA = clamp(abs(g) * amt * 0.75, 0.0, 1.0);
    float outA = max(srcA, grainA);
    vec3 straight = srcA > 0.01 ? col : vec3(0.5 + g * 0.5);
    finalColor = emitColor(straight, outA);
  }
}`;

const HALATION = `
void main(){
  vec2 uv = vTextureCoord;
  vec4 s0 = sampleSrc(uv);
  vec3 base = s0.rgb;
  float srcA = s0.a;
  vec2 dir = vec2(cos(uLook.x * 6.283 + uMode * 2.1), sin(uLook.x * 6.283 + uMode * 2.1));
  float tight = 0.0;
  float wide = 0.0;
  for (int i = 1; i <= 10; i++) {
    float fi = float(i);
    vec2 o = dir * fi * 0.0065 * (0.35 + uT);
    if (uMode > 0.5) { o += vec2(sin(fi * 1.7 + uLook.y * 9.0), cos(fi * 2.3)) * 0.006 * uT; }
    vec4 s = sampleSrc(uv + o);
    float b = max(0.0, luma(s.rgb) - 0.5) * s.a;
    tight += b * exp(-fi * 0.26);
    wide += b * exp(-fi * 0.11);
  }
  vec3 glowContrib;
  if (uMode < 0.5) {
    glowContrib = (uColA * tight * 1.7 + uColB * wide * 0.9) * (0.35 + uT * 1.4);
  } else {
    float r = max(0.0, base.r - 0.32) * srcA;
    glowContrib = uColA * (wide + r * 0.6) * 1.25 * (0.3 + uT) + uColB * tight * 0.6;
    if (uBgMode >= 1.5) {
      glowContrib += 0.10 * uColB * uT;
    } else {
      glowContrib += 0.10 * uColB * uT * clamp(srcA + wide * 2.0, 0.0, 1.0);
    }
  }
  if (uBgMode >= 1.5) {
    finalColor = vec4(clip3(base + glowContrib), 1.0);
  } else {
    float glowA = clamp(max(glowContrib.r, max(glowContrib.g, glowContrib.b)), 0.0, 1.0);
    float outA = clamp(max(srcA, glowA), 0.0, 1.0);
    vec3 pureGlow = glowA > 0.001 ? clamp(glowContrib / glowA, 0.0, 1.0) : vec3(0.0);
    vec3 straight = srcA > 0.01 ? mix(pureGlow, base + glowContrib, srcA) : pureGlow;
    finalColor = emitColor(straight, outA);
  }
}`;

const HALFTONE = `
vec3 tap(vec2 o){ return sampleSrc(vTextureCoord + o * uTexel * 1.6).rgb; }
void main(){
  vec2 uv = vTextureCoord;
  vec4 s0 = sampleSrc(uv);
  vec3 src = s0.rgb;
  float lum = luma(src);
  if (uMode < 0.5) {
    float scale = 28.0 + uT * 88.0;
    vec2 g = uv * vec2(1.0, 0.5625);
    float ang = 0.35 + uLook.x * 0.9;
    mat2 R = mat2(cos(ang), -sin(ang), sin(ang), cos(ang));
    vec2 f = fract(R * g * scale) - 0.5;
    float d = length(f);
    float r = sqrt(clamp(lum, 0.0, 1.0)) * 0.64 + 0.04;
    float dotm = smoothstep(r, r - 0.09, d);
    vec3 col = mix(uColA * 0.25, uColB, dotm * 0.9 + 0.1 * lum);
    col = mix(src * 0.35 + col * 0.65, col, 0.55 + 0.35 * uT);
    finalColor = emitColor(col, s0.a);
  } else {
    float levels = 3.0 + floor(uLook.y * 4.0);
    vec3 q = floor(src * levels + 0.5) / levels;
    float edge = length(tap(vec2(1.0, 0.0)) - tap(vec2(-1.0, 0.0))) + length(tap(vec2(0.0, 1.0)) - tap(vec2(0.0, -1.0)));
    float ink = smoothstep(0.22 - 0.1 * uT, 0.42, edge);
    float scale2 = 40.0 + uT * 60.0;
    vec2 f2 = fract(uv * vec2(1.777, 1.0) * scale2) - 0.5;
    float dotm2 = smoothstep(0.36, 0.28, length(f2));
    vec3 col = mix(q * 0.85 + 0.1, mix(uColA, uColB, dotm2), 0.45 * dotm2);
    col = mix(col, vec3(0.03), ink * 0.9);
    col = mix(src, col, 0.6 + 0.3 * uT);
    finalColor = emitColor(col, s0.a);
  }
}`;

const PAPER_TEXTURE = `
void main(){
  vec2 uv = vTextureCoord;
  vec4 s0 = sampleSrc(uv);
  vec3 src = s0.rgb;
  float amt = 0.2 + uT * 0.75;
  float pat = 0.0;
  if (uMode < 0.5) {
    vec2 p = uv * vec2(620.0, 350.0);
    float fib = vnoise(p) + vnoise(p * 0.35 + 11.0);
    pat = (fib - 1.0) * 0.55 + 0.12 * sin(p.x * 0.6 + fib * 9.0);
  } else if (uMode < 1.5) {
    vec2 p = uv * vec2(120.0, 68.0);
    float w = sin(p.x * 3.14159) * sin(p.y * 3.14159);
    pat = w * 0.35 + (vnoise(p * 0.7) - 0.5) * 0.75;
    src = mix(src, src * uColA * 1.5, 0.25);
  } else {
    pat = (fbm(uv * vec2(7.0, 4.0) + uU * 0.25) - 0.5) * 1.6;
    pat += (vnoise(uv * vec2(64.0, 36.0)) - 0.5) * 0.55;
    src = mix(src, 1.0 - (1.0 - src) * (1.0 - uColB * 0.25), 0.25);
  }
  vec3 paper = mix(uColA, uColB, 0.5 + 0.35 * pat);
  vec3 col = src + pat * amt * vec3(0.55, 0.5, 0.42);
  float paperL = max(luma(paper), 0.22);
  col = mix(col, col * paper / paperL * 0.72 + paper * 0.28, 0.25 + 0.35 * amt);
  float outA = uBgMode >= 1.5 ? 1.0 : clamp(max(s0.a, abs(pat) * amt * 0.55), 0.0, 1.0);
  vec3 straight = s0.a > 0.01 ? col : paper;
  finalColor = emitColor(uBgMode >= 1.5 ? col : straight, outA);
}`;

const VIGNETTE = `
void main(){
  vec2 uv = vTextureCoord;
  vec4 s0 = sampleSrc(uv);
  vec3 col = s0.rgb;
  vec2 p = (uv - 0.5) * vec2(1.0, 0.9);
  float d = length(p) * 1.92;
  float amt = 0.25 + uT * 1.15;
  float v = smoothstep(0.34, 1.12, d);
  col *= clamp(1.0 - v * amt, 0.0, 1.0);
  col += uColA * v * 0.1 * uT;
  float edge = smoothstep(0.9, 1.0, max(abs(uv.x - 0.5), abs(uv.y - 0.5)) * 2.0);
  col = mix(col, uColB * 0.4, edge * 0.3 * uT);
  if (uBgMode >= 1.5) {
    finalColor = vec4(clip3(col), 1.0);
  } else {
    float vigA = clamp(v * clamp(amt, 0.0, 1.0) * 0.75, 0.0, 1.0);
    float outA = max(s0.a, vigA);
    vec3 vigCol = uColA * 0.25 + uColB * 0.1;
    vec3 straight = s0.a > 0.01 ? mix(vigCol, col, s0.a) : vigCol;
    finalColor = emitColor(straight, outA);
  }
}`;

const DUOTONE = `
void main(){
  vec4 s0 = sampleSrc(vTextureCoord);
  vec3 src = s0.rgb;
  float l = luma(src);
  vec3 col;
  if (uMode < 0.5) {
    float ll = clamp(l * (0.8 + 0.6 * uT), 0.0, 1.0);
    col = mix(uColA * 0.12, uColB * 1.15, smoothstep(0.0, 1.0, ll));
    col = mix(src, col, 0.72 + 0.24 * uT);
  } else if (uMode < 1.5) {
    vec3 mid = vec3(0.95, 0.93, 0.88);
    float ll = clamp(l * (0.8 + 0.5 * uT), 0.0, 1.0);
    col = ll < 0.5 ? mix(uColA * 0.2, mid, ll * 2.0) : mix(mid, uColB * 1.15, (ll - 0.5) * 2.0);
    col = mix(src, col, 0.8 + 0.18 * uT);
  } else {
    vec3 inv = 1.0 - src;
    float li = luma(inv);
    col = mix(uColB * 0.15, uColA * 1.15, li);
    col = mix(inv, col, 0.65 + 0.25 * uT);
    col = 1.0 - col * 0.92;
  }
  finalColor = emitColor(col, s0.a);
}`;

const GRADE_GLSL = `
vec3 tapG(vec2 o){ return sampleSrc(vTextureCoord + o * uTexel * 1.4).rgb; }
void main(){
  vec4 s0 = sampleSrc(vTextureCoord);
  vec3 src = s0.rgb;
  vec3 col = src;
  if (uMode < 0.5) {
    col = vec3(pow(max(src.r, 0.0001), 0.55 + uLook.x * 0.7),
               pow(max(src.g, 0.0001), 0.65 + uLook.y * 0.7),
               pow(max(src.b, 0.0001), 0.75 + uLook.z * 0.7));
    col = mix(src, col * 1.12, 0.45 + 0.55 * uT);
  } else if (uMode < 1.5) {
    float l = luma(src);
    vec3 tone = vec3(l) * vec3(1.02, 1.0, 0.93) + (src - vec3(l)) * 0.05;
    col = mix(src, tone, 0.4 + 0.6 * uT);
  } else if (uMode < 2.5) {
    col = mix(src, 1.0 - src, 0.25 + 0.75 * uT);
    col *= vec3(1.0 + 0.1 * uT, 1.0, 1.0 + 0.08 * uLook.y);
  } else if (uMode < 3.5) {
    col = abs(src * 2.0 - 1.0);
    col = mix(src, col, 0.2 + 0.8 * uT);
    col = mix(col, rotHue(col, 0.3 * uLook.x), 0.35);
  } else if (uMode < 4.5) {
    float m = 1.0 - smoothstep(0.18, 0.18 + 0.4 * uT, abs(luma(src) - (0.25 + uLook.x * 0.5)));
    col = mix(src, uColB * (0.35 + luma(src)), m * 0.85);
  } else if (uMode < 5.5) {
    float k = 0.3 + 0.5 * uT;
    col = vec3(src.r * (0.65 + k) + src.g * (0.45 - k * 0.5) + src.b * 0.1 * uLook.x,
               src.g * (1.0 - 0.15 * k) + src.b * 0.35 * k + src.r * 0.1 * k,
               src.b * (0.55 + k * 0.4) + src.r * 0.35 * k + uLook.y * 0.05);
    col = clamp((col - 0.5) * (1.15 + 0.4 * uT) + 0.5, 0.0, 1.0);
  } else {
    float levels = 2.0 + floor(uT * 9.0);
    col = floor(src * levels + 0.5) / levels;
    col = mix(col, rotHue(col, uLook.x * 2.0), 0.25);
  }
  finalColor = emitColor(col, s0.a);
}`;

const STYLIZE_GLSL = `
vec3 tapS(vec2 o){ return sampleSrc(vTextureCoord + o * uTexel * 1.6).rgb; }
void main(){
  vec2 uv = vTextureCoord;
  vec4 s0 = sampleSrc(uv);
  vec3 src = s0.rgb;
  vec3 col = src;
  float edge = length(tapS(vec2(1.0, 0.0)) - tapS(vec2(-1.0, 0.0))) + length(tapS(vec2(0.0, 1.0)) - tapS(vec2(0.0, -1.0)));
  if (uMode < 0.5) {
    float levels = 3.0 + floor(uT * 7.0);
    vec3 q = floor(src * levels + 0.5) / levels;
    col = mix(src, q * vec3(1.02, 1.0, 0.96), 0.35 + 0.65 * uT);
  } else if (uMode < 1.5) {
    float levels = 4.0;
    vec3 q = floor(src * levels + 0.5) / levels;
    float ink = smoothstep(0.2 - 0.08 * uT, 0.4, edge);
    col = mix(mix(q, src, 0.2), vec3(0.02), ink * (0.55 + 0.4 * uT));
    col = mix(src, col * 1.1, 0.35 + 0.6 * uT);
  } else if (uMode < 2.5) {
    float l = luma(src);
    float hatch = 0.5 + 0.5 * sin((uv.x + uv.y) * 180.0 + uU * 2.0);
    float pencil = (1.0 - edge * 2.8) * (0.82 + 0.18 * hatch) * (0.72 + 0.28 * l);
    col = mix(vec3(0.97, 0.95, 0.9), vec3(0.08, 0.08, 0.1), clamp(1.0 - pencil, 0.0, 1.0) * (0.55 + 0.45 * uT));
  } else if (uMode < 3.5) {
    vec3 b = (tapS(vec2(1.6, 0.4)) + tapS(vec2(-1.2, 0.9)) + tapS(vec2(0.3, -1.5)) + src) * 0.25;
    float lv = 5.0;
    b = floor(b * lv + 0.5) / lv;
    b = mix(b, uColA * 0.4 + b * 0.7, 0.18 + 0.2 * uT);
    b += (vnoise(uv * vec2(220.0, 120.0)) - 0.5) * 0.08;
    col = mix(src, b, 0.5 + 0.45 * uT);
  } else if (uMode < 4.5) {
    float l = floor(luma(src) * 6.0 + 0.5) / 6.0;
    vec3 swirl = sampleSrc(uv + vec2(sin(uv.y * 40.0 + uU), cos(uv.x * 36.0)) * 0.012).rgb;
    col = mix(src, floor(swirl * 5.0 + 0.5) / 5.0 + vec3(l - luma(swirl)) * 0.35, 0.55 + 0.4 * uT);
  } else if (uMode < 5.5) {
    float d = luma(tapS(vec2(1.0, 1.0))) - luma(tapS(vec2(-1.0, -1.0)));
    col = vec3(0.5 + d * (1.5 + 2.5 * uT)) + vec3(0.06, 0.05, 0.03);
  } else if (uMode < 6.5) {
    col = vec3(clamp(edge * (6.0 + 10.0 * uT), 0.0, 1.0));
    col = mix(col * uColA + vec3(0.02), col, 0.45);
  } else if (uMode < 7.5) {
    col = mix(src * 0.4, uColB * (0.3 + edge * 2.0), clamp(edge * (4.0 + 6.0 * uT), 0.0, 1.0));
    col += vec3(0.04);
  } else if (uMode < 8.5) {
    float ang = uLook.x * 6.283 + 0.4;
    vec2 dir = vec2(cos(ang), sin(ang));
    vec3 acc = vec3(0.0);
    for (int i = -4; i <= 4; i++) { acc += sampleSrc(uv + dir * float(i) * 0.012 * (0.4 + uT)).rgb; }
    acc /= 9.0;
    acc = floor(acc * 8.0 + 0.5) / 8.0;
    col = mix(src, acc * 1.05, 0.45 + 0.5 * uT);
  } else {
    vec2 disp = (vec2(vnoise(uv * 60.0), vnoise(uv * 60.0 + 17.0)) - 0.5) * 0.05 * uT;
    vec3 rough = sampleSrc(uv + disp * (0.4 + edge * 5.0)).rgb;
    col = mix(src, rough, 0.4 + 0.55 * uT);
  }
  finalColor = emitColor(col, s0.a);
}`;

const WARP_GLSL = `
void main(){
  vec2 uv = vTextureCoord;
  vec2 p = uv - 0.5;
  float k = uT;
  vec2 q = uv;
  bool tiled = false;
  if (uMode < 0.5) {
    q += (vec2(fbm(uv * 5.0 + uU), fbm(uv * 5.0 + 7.0 + uU)) - 0.5) * 0.42 * k;
  } else if (uMode < 1.5) {
    float ang = (1.0 - dot(p, p) * 3.6) * (0.8 + uLook.x) * 3.0 * k * (uLook.y > 0.5 ? 1.0 : -1.0);
    float ca = cos(ang); float sa = sin(ang);
    q = mat2(ca, -sa, sa, ca) * p * (1.0 - 0.08 * k) + 0.5;
  } else if (uMode < 2.5) {
    q.x += (vnoise(vec2(uv.y * 6.0, uU)) - 0.5) * 0.45 * k + sin(uv.y * 30.0 + uU * 4.0) * 0.04 * k;
  } else if (uMode < 3.5) {
    vec2 cell = floor(uv * vec2(6.0, 4.0) + uU * 0.2);
    q += (vec2(h21(cell), h21(cell + 3.0)) - 0.5) * 0.28 * k;
  } else if (uMode < 4.5) {
    q.x += sin(uv.y * (6.0 + uLook.x * 10.0) + uU * 2.0) * 0.16 * k;
    q.y += cos(uv.x * (5.0 + uLook.y * 8.0) - uU * 2.0) * 0.1 * k;
  } else if (uMode < 5.5) {
    float r2 = dot(p, p);
    q = 0.5 + p * (1.0 + k * (0.25 + uLook.x) * r2 * 4.2);
  } else if (uMode < 6.5) {
    q.x = (uv.x - 0.5) / (1.0 + (0.5 - uv.y) * k * 1.25) + 0.5;
    q.y = (uv.y - 0.5) / (1.0 + (uv.x - 0.5) * k * 0.8) + 0.5;
  } else if (uMode < 7.5) {
    q.x = (uv.x - 0.5) * (1.0 - uv.y * k * 1.3) / (1.0 - k * 0.45) + 0.5;
    q.y = uv.y * (1.0 - k * 0.22) + k * 0.11;
  } else if (uMode < 8.5) {
    q.x += (uv.y - 0.5) * k * 0.48;
  } else if (uMode < 9.5) {
    float l = luma(texture(uTexture, uv).rgb);
    float row = floor(uv.y * 90.0);
    if (l < 0.48 + 0.2 * uT) {
      q.x += (h21(vec2(row, floor(uU * 5.0))) - 0.35) * 0.7 * k;
    }
  } else {
    q += (vec2(fbm(uv * 12.0 + uU), fbm(uv * 12.0 + 5.0 + uU)) - 0.5) * 0.16 * k;
  }
  vec3 col;
  float outA = 1.0;
  if (tiled) {
    vec4 w = sampleSrc(fract(q));
    col = w.rgb;
    outA = w.a;
  } else {
    vec2 lo = step(vec2(0.0), q);
    vec2 hi = step(q, vec2(1.0));
    float inside = lo.x * lo.y * hi.x * hi.y;
    vec4 w = sampleSrc(clamp(q, 0.0, 1.0));
    col = uBgMode >= 1.5 ? mix(uColA * 0.18, w.rgb, inside) : w.rgb;
    outA = w.a * inside;
  }
  if (uMode > 8.5 && uMode < 9.5) {
    vec4 wr = sampleSrc(clamp(q + vec2(0.006 * k, 0.0), 0.0, 1.0));
    col.r = wr.r;
    outA = max(outA, wr.a);
  }
  finalColor = emitColor(col, outA);
}`;

const KEY_GLSL = `
void main(){
  vec2 uv = vTextureCoord;
  vec4 s0 = sampleSrc(uv);
  vec3 src = s0.rgb;
  vec2 cq = floor(uv * vec2(20.0, 11.25));
  vec3 checker = mix(vec3(0.1), vec3(0.22), mod(cq.x + cq.y, 2.0));
  float key = 0.0;
  if (uMode < 0.5) {
    float d = distance(src, vec3(0.05, 0.58, 0.22));
    key = 1.0 - smoothstep(0.12, 0.18 + uT * 0.45, d);
  } else if (uMode < 1.5) {
    float gd = src.g - max(src.r, src.b);
    key = smoothstep(0.04 + uT * 0.14, 0.28 + uT * 0.28, gd);
    float spill = smoothstep(0.0, 0.2, gd);
    src = mix(src, vec3(max(src.r, src.b), src.g * 0.6, max(src.r, src.b)), spill * 0.5);
  } else if (uMode < 2.5) {
    float l = luma(src);
    key = 1.0 - smoothstep(0.06 + uLook.y * 0.2, 0.16 + uLook.y * 0.2 + uT * 0.55, l);
  } else if (uMode < 3.5) {
    float d = distance(src, uColB * 0.75);
    key = 1.0 - smoothstep(0.1, 0.16 + uT * 0.5, d);
  } else {
    vec3 mirror = sampleSrc(vec2(1.0 - uv.x, uv.y)).rgb;
    float d = distance(src, mirror);
    key = 1.0 - smoothstep(0.01, 0.04 + uT * 0.4, d);
    checker = mix(uColA * 0.25, uColB * 0.25, mod(cq.x + cq.y, 2.0));
  }
  if (uBgMode >= 1.5) {
    vec3 col = mix(src, checker, clamp(key, 0.0, 1.0));
    col += vec3(0.02, 0.08, 0.03) * (1.0 - key) * step(uMode, 1.5);
    finalColor = vec4(clip3(col), 1.0);
  } else {
    float outA = s0.a * (1.0 - clamp(key, 0.0, 1.0));
    finalColor = emitColor(src, outA);
  }
}`;

const MASK_GLSL = `
void main(){
  vec2 uv = vTextureCoord;
  vec4 s0 = sampleSrc(uv);
  vec3 src = s0.rgb;
  vec2 p = uv - 0.5;
  float r = length(p * vec2(1.0, 1.15));
  vec3 bg = mix(uColA * 0.12, uColB * 0.28, smoothstep(0.0, 1.0, uv.x + uv.y));
  float soft = 0.03 + 0.1 * uT;
  float m = 1.0;
  float border = 0.0;
  if (uMode < 0.5) {
    float rad = 0.3 + 0.08 * uLook.x;
    m = 1.0 - smoothstep(rad, rad + soft + 0.12 * uT, r);
    border = smoothstep(rad + 0.012, rad, r) * smoothstep(rad - 0.02, rad, r);
  } else if (uMode < 1.5) {
    vec2 rx = vec2(0.18 + uT * 0.32, 0.24 + uT * 0.26);
    vec2 d = abs(p) * vec2(1.0, 0.5625) / rx;
    m = 1.0 - smoothstep(0.92, 1.08, max(d.x, d.y));
  } else if (uMode < 2.5) {
    vec2 c = vec2(0.34 + uLook.x * 0.32, 0.46 + (uLook.y - 0.5) * 0.2);
    float d = length((uv - c) * vec2(1.0, 0.5625) * 2.0);
    m = 1.0 - smoothstep(0.28, 0.28 + soft + 0.1 * uT, d);
  } else if (uMode < 3.5) {
    float d = length((uv - vec2(0.5, 0.4)) * vec2(1.35, 1.0));
    float rad = 0.16 + 0.12 * uT;
    m = 1.0 - smoothstep(rad, rad + soft, d);
    border = smoothstep(rad + 0.008, rad, d) * smoothstep(rad - 0.012, rad, d);
  } else if (uMode < 4.5) {
    m = 1.0 - smoothstep(0.08, 0.55 + 0.2 * uT, r * 1.35);
  } else if (uMode < 5.5) {
    float rad = 0.26 + uT * 0.2;
    m = smoothstep(rad, rad + soft + 0.08, r);
    border = smoothstep(rad + 0.02, rad, r) * smoothstep(rad - 0.02, rad, r);
  } else if (uMode < 6.5) {
    vec2 q = p * vec2(1.0, 1.15);
    float h = max(abs(q.x) * 0.866 + abs(q.y) * 0.5, -q.y);
    float rad = 0.24 + 0.1 * uT;
    m = 1.0 - smoothstep(rad, rad + soft, h);
  } else if (uMode < 7.5) {
    float mx = 0.06 + 0.12 * uT;
    float my = 0.06 + 0.1 * uT;
    float inX = smoothstep(mx - 0.01, mx + 0.01, uv.x) * smoothstep(1.0 - mx + 0.01, 1.0 - mx - 0.01, uv.x);
    float inY = smoothstep(my - 0.01, my + 0.01, uv.y) * smoothstep(1.0 - my + 0.01, 1.0 - my - 0.01, uv.y);
    m = inX * inY;
    border = (inX - smoothstep(mx + 0.015, mx + 0.03, uv.x) * smoothstep(1.0 - mx - 0.03, 1.0 - mx - 0.015, uv.x) * inY);
  } else {
    float split = 0.5 - uT * 0.35;
    m = smoothstep(split - 0.012, split + 0.012, uv.x + (uv.y - 0.5) * 0.25);
    border = smoothstep(0.03, 0.0, abs(uv.x + (uv.y - 0.5) * 0.25 - split));
  }
  if (uBgMode >= 1.5) {
    vec3 col = mix(bg, src, clamp(m, 0.0, 1.0));
    col = mix(col, uColB * 1.2, clamp(border, 0.0, 1.0) * (0.4 + 0.4 * uT));
    col = mix(col, src, 0.12);
    finalColor = vec4(clip3(col), 1.0);
  } else {
    float borderA = clamp(border, 0.0, 1.0) * (0.4 + 0.4 * uT);
    float outA = clamp(max(s0.a * clamp(m, 0.0, 1.0), borderA), 0.0, 1.0);
    vec3 col = mix(src, uColB * 1.2, borderA);
    finalColor = emitColor(col, outA);
  }
}`;

const SHADOW_GLSL = `
vec4 sh(vec2 o){ return sampleSrc(vTextureCoord + o); }
float inside(vec2 uv, float z){
  vec2 q = (uv - 0.5) / z + 0.5;
  return step(0.0, q.x) * step(q.x, 1.0) * step(0.0, q.y) * step(q.y, 1.0);
}
vec4 cardSample(vec2 uv, float z){ return sampleSrc((uv - 0.5) / z + 0.5); }
vec3 card(vec2 uv, float z){ return cardSample(uv, z).rgb; }
void main(){
  vec2 uv = vTextureCoord;
  float k = 0.25 + 0.75 * uT;
  vec4 s0 = sampleSrc(uv);
  vec3 src = s0.rgb;
  float srcA = s0.a;
  vec3 back = mix(uColA * 0.1, uColB * 0.14, uv.y);
  vec3 col = src;
  float outA = srcA;
  if (uMode < 0.5) {
    vec2 shUv = uv - vec2(0.055, 0.075) * k;
    float shA = inside(shUv, 0.7) * cardSample(shUv, 0.7).a * 0.75;
    vec4 cs = cardSample(uv, 0.7);
    float fgA = inside(uv, 0.7) * cs.a;
    if (uBgMode >= 1.5) {
      col = mix(back, vec3(0.0), inside(shUv, 0.7) * 0.75);
      col = mix(col, cs.rgb, inside(uv, 0.7));
      outA = 1.0;
    } else {
      outA = clamp(fgA + shA * (1.0 - fgA), 0.0, 1.0);
      col = fgA > 0.01 ? cs.rgb : vec3(0.0);
    }
  } else if (uMode < 1.5) {
    col = back;
    float shAcc = 0.0;
    for (int i = 1; i <= 12; i++) {
      vec2 o = vec2(-float(i), float(i) * 0.6) * 0.032 * k;
      float m = inside(uv + o, 0.62) * (1.0 - float(i) / 14.0);
      col = mix(col, vec3(0.0), m * 0.55);
      shAcc = max(shAcc, m * cardSample(uv + o, 0.62).a * 0.55);
    }
    vec4 cs = cardSample(uv, 0.62);
    float fgA = inside(uv, 0.62) * cs.a;
    if (uBgMode >= 1.5) {
      col = mix(col, cs.rgb, inside(uv, 0.62));
      outA = 1.0;
    } else {
      outA = clamp(fgA + shAcc * (1.0 - fgA), 0.0, 1.0);
      col = fgA > 0.01 ? cs.rgb : vec3(0.0);
    }
  } else if (uMode < 2.5) {
    float ex = min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y) * 1.777);
    float sh2 = 1.0 - smoothstep(0.0, 0.16 + 0.18 * k, ex + (uv.y - 0.5) * 0.04 + (uv.x - 0.5) * 0.03);
    col = src * (1.0 - sh2 * 0.78);
    outA = srcA;
  } else if (uMode < 3.5) {
    col = back;
    vec3 halo = vec3(0.0);
    float haloA = 0.0;
    for (int j = -2; j <= 2; j++) for (int i = -2; i <= 2; i++) {
      vec2 o = vec2(float(i), float(j)) * 0.022 * k;
      vec4 hs = cardSample(uv + o, 0.72);
      halo += hs.rgb * hs.a * 0.075;
      haloA += hs.a * 0.075;
    }
    float m = inside(uv, 0.72);
    vec4 cs = cardSample(uv, 0.72);
    if (uBgMode >= 1.5) {
      col = mix(col + halo * uColB * 1.5, cs.rgb, m);
      outA = 1.0;
    } else {
      float fgA = m * cs.a;
      float gA = clamp(haloA * 1.4, 0.0, 1.0);
      outA = clamp(max(fgA, gA), 0.0, 1.0);
      vec3 gCol = gA > 0.001 ? clamp((halo * uColB * 1.5) / gA, 0.0, 1.0) : vec3(0.0);
      col = fgA > 0.01 ? mix(gCol, cs.rgb, fgA) : gCol;
    }
  } else if (uMode < 4.5) {
    float e = length(sh(vec2(0.004 * k, 0.0)).rgb - sh(vec2(-0.004 * k, 0.0)).rgb) + length(sh(vec2(0.0, 0.004 * k)).rgb - sh(vec2(0.0, -0.004 * k)).rgb);
    float ea = smoothstep(0.16, 0.34, e);
    col = mix(src, uColB * 1.25, ea);
    outA = clamp(max(srcA, ea * (srcA + 0.35)), 0.0, 1.0);
  } else if (uMode < 5.5) {
    float e = abs(luma(sh(vec2(0.006 * k, 0.0)).rgb) - luma(sh(vec2(-0.006 * k, 0.0)).rgb)) + abs(luma(sh(vec2(0.0, 0.006 * k)).rgb) - luma(sh(vec2(0.0, -0.006 * k)).rgb));
    float ea = smoothstep(0.08, 0.3, e);
    col = src * 0.55 + uColA * ea * 1.3;
    outA = clamp(max(srcA, ea), 0.0, 1.0);
  } else if (uMode < 6.5) {
    vec2 p = (uv - 0.5) * vec2(2.0, 1.3);
    float d = max(abs(p.x), abs(p.y));
    float f = 1.0 - smoothstep(0.55 - 0.26 * k, 0.98, d);
    col = uBgMode >= 1.5 ? mix(back, src, f) : src;
    outA = uBgMode >= 1.5 ? 1.0 : srcA * f;
  } else if (uMode < 7.5) {
    vec3 a = sh(vec2(-0.006, -0.006) * (0.5 + k)).rgb;
    vec3 b = sh(vec2(0.006, 0.006) * (0.5 + k)).rgb;
    col = clip3(src + (luma(a) - luma(b)) * 2.4 + (a - b) * 0.6);
    outA = srcA;
  } else if (uMode < 8.5) {
    col = back;
    float shAcc = 0.0;
    for (int i = 8; i >= 1; i--) {
      vec2 o = vec2(-float(i), float(i)) * 0.018 * k;
      float m = inside(uv + o, 0.6) * 0.85;
      col = mix(col, mix(vec3(0.02), uColA * 0.35, float(i) / 9.0), m);
      shAcc = max(shAcc, m * cardSample(uv + o, 0.6).a);
    }
    vec4 cs = cardSample(uv, 0.6);
    if (uBgMode >= 1.5) {
      col = mix(col, cs.rgb, inside(uv, 0.6));
      outA = 1.0;
    } else {
      float fgA = inside(uv, 0.6) * cs.a;
      outA = clamp(max(fgA, shAcc), 0.0, 1.0);
      col = fgA > 0.01 ? cs.rgb : mix(vec3(0.02), uColA * 0.35, 0.5);
    }
  } else if (uMode < 9.5) {
    col = back;
    float shAcc = 0.0;
    for (int i = 6; i >= 1; i--) {
      vec2 o = vec2(float(i), float(i) * 0.5) * 0.022 * k;
      vec3 tint = (mod(float(i), 2.0) < 0.5) ? uColA : uColB;
      float m = inside(uv - o, 0.56) * 0.8;
      col = mix(col, tint * 0.55, m);
      shAcc = max(shAcc, m * cardSample(uv - o, 0.56).a);
    }
    vec4 cs = cardSample(uv, 0.56);
    if (uBgMode >= 1.5) {
      col = mix(col, cs.rgb * (0.85 + 0.15 * sin(uv.x * 20.0)), inside(uv, 0.56));
      outA = 1.0;
    } else {
      float fgA = inside(uv, 0.56) * cs.a;
      outA = clamp(max(fgA, shAcc), 0.0, 1.0);
      col = fgA > 0.01 ? cs.rgb * (0.85 + 0.15 * sin(uv.x * 20.0)) : uColA * 0.55;
    }
  } else if (uMode < 10.5) {
    vec2 mu = vec2(uv.x, min(uv.y, 1.0 - uv.y) * 2.0 + 0.02);
    float ripple = 0.008 * sin(uv.y * 90.0 + uU * 5.0) * (0.4 + uT);
    vec4 rs = sampleSrc(vec2(mu.x + ripple, mu.y));
    float m = inside(vec2(mu.x, mu.y), 0.9);
    col = uBgMode >= 1.5 ? mix(back, rs.rgb * (0.55 + 0.4 * (1.0 - uv.y)), m) : rs.rgb * (0.55 + 0.4 * (1.0 - uv.y));
    outA = uBgMode >= 1.5 ? 1.0 : rs.a * m;
  } else if (uMode < 11.5) {
    vec2 q = abs(uv * 2.0 - 1.0);
    q = min(q, 1.0 - q);
    vec4 ms = sampleSrc(vec2(q.x, 1.0 - q.y) + vec2(0.0, 0.25 * k));
    col = mix(ms.rgb, rotHue(ms.rgb, 0.2), 0.3);
    outA = ms.a;
  } else {
    vec3 glow = vec3(0.0);
    float glowA = 0.0;
    for (int j = -2; j <= 2; j++) for (int i = -2; i <= 2; i++) {
      vec4 s = sh(vec2(float(i), float(j)) * 0.028 * k);
      float w = 1.0 - 0.1 * length(vec2(float(i), float(j)));
      vec3 g = max(vec3(0.0), s.rgb - 0.5) * s.a * w;
      glow += g;
      glowA += max(g.r, max(g.g, g.b));
    }
    vec3 contrib = glow * mix(uColA, uColB, 0.5) * 1.3 * k;
    float ga = clamp(glowA * 1.3 * k, 0.0, 1.0);
    outA = clamp(max(srcA, ga), 0.0, 1.0);
    col = srcA > 0.01 ? (src + contrib) : (ga > 0.001 ? clamp(contrib / ga, 0.0, 1.0) : vec3(0.0));
  }
  finalColor = emitColor(col, outA);
}`;

const TRANSFORM_GLSL = `
vec2 rot2(vec2 p, float a){ float c = cos(a); float s = sin(a); return mat2(c, -s, s, c) * p; }
void main(){
  vec2 uv = vTextureCoord;
  vec2 p = uv - 0.5;
  float k = uT;
  float t = uU;
  vec2 q = uv;
  bool tiled = false;
  float shade = 1.0;
  if (uMode < 0.5) {
    q = p / (1.0 + 0.35 * k) + 0.5 + vec2((uLook.x - 0.5) * 0.24 * k, 0.0);
  } else if (uMode < 1.5) {
    float ang = k * (0.8 + uLook.x * 0.8);
    q = vec2(p.x / (0.22 + abs(cos(ang))), p.y / (1.0 + 0.2 * sin(ang))) + 0.5;
    shade = 0.62 + 0.38 * abs(cos(ang));
  } else if (uMode < 2.5) {
    q = rot2(p, k * 3.0 + t * 1.2) / (1.0 + 0.1 * k) + 0.5;
  } else if (uMode < 3.5) {
    q = p / (1.0 + k * 0.8) + 0.5;
  } else if (uMode < 4.5) {
    q = p / (1.0 - k * 0.55) + 0.5;
  } else if (uMode < 5.5) {
    q = uv - vec2((k - 0.5) * 0.55, (k - 0.5) * 0.16);
  } else if (uMode < 6.5) {
    q = uv + vec2(sin(uv.y * 9.0 + t * 4.0), cos(uv.x * 7.0 + t * 3.0)) * (0.02 + 0.06 * k);
  } else if (uMode < 7.5) {
    q = uv + vec2(sin(t * 37.0), cos(t * 29.0)) * (0.02 + 0.055 * k);
  } else if (uMode < 8.5) {
    q = rot2(p, 0.25 * k) / (1.0 + k * 1.25) + 0.5;
  } else if (uMode < 9.5) {
    q = p / (1.18 - k * 0.85) + 0.5;
  } else if (uMode < 10.5) {
    float f = clamp(k * 1.12, 0.0, 1.0);
    float sx = abs(1.0 - 2.0 * f) * 0.92 + 0.08;
    q.x = (mix(uv.x, 1.0 - uv.x, f) - 0.5) / sx + 0.5;
  } else if (uMode < 11.5) {
    float f = clamp(k * 1.12, 0.0, 1.0);
    float sy = abs(1.0 - 2.0 * f) * 0.92 + 0.08;
    q.y = (mix(uv.y, 1.0 - uv.y, f) - 0.5) / sy + 0.5;
  } else if (uMode < 12.5) {
    q = p / (1.25 + 0.3 * k) + vec2(0.5, 0.46 + 0.06 * k);
    shade = 1.05;
  } else if (uMode < 13.5) {
    q = fract(uv + vec2(0.5 * k, 0.25 * k));
    tiled = true;
  } else if (uMode < 14.5) {
    q = uv - vec2((k - 0.5) * 0.5, (uLook.x - 0.5) * 0.35);
    shade = 1.06;
  } else if (uMode < 15.5) {
    q = (uv - 0.5) / 1.06 + 0.5 + vec2(sin(t * 8.0), cos(t * 6.0)) * 0.025 + vec2((1.0 - k) * 0.05, 0.0);
  } else if (uMode < 16.5) {
    q = fract(p * (2.0 + floor(k * 2.0)) + 0.5);
    tiled = true;
  } else if (uMode < 17.5) {
    q = 1.0 - abs(fract(uv * vec2(2.0, 3.0)) - 0.5) * 2.0;
    tiled = true;
  } else {
    vec4 bs = sampleSrc(uv);
    vec3 acc = bs.rgb * 0.5;
    float accA = bs.a * 0.5;
    for (int i = 1; i <= 4; i++) {
      vec2 o = vec2(float(i), float(i) * 0.5) * 0.035 * (0.4 + k) * vec2(cos(uLook.x * 6.28), sin(uLook.x * 6.28));
      float insideE = step(0.0, uv.x + o.x) * step(uv.x + o.x, 1.0) * step(0.0, uv.y + o.y) * step(uv.y + o.y, 1.0);
      vec4 es = sampleSrc(uv + o);
      acc += es.rgb * 0.125 * insideE;
      accA += es.a * 0.125 * insideE;
    }
    finalColor = emitColor(acc * (0.8 + 0.2 * k), accA);
    return;
  }
  vec3 col;
  float outA = 1.0;
  if (tiled) {
    vec4 ts = sampleSrc(fract(q));
    col = ts.rgb;
    outA = ts.a;
  } else {
    float inX = step(0.0, q.x) * step(q.x, 1.0);
    float inY = step(0.0, q.y) * step(q.y, 1.0);
    vec4 ts = sampleSrc(q);
    vec3 insideCol = ts.rgb * shade;
    vec3 bg = mix(uColA * 0.12, uColB * 0.22, uv.y);
    col = uBgMode >= 1.5 ? mix(bg, insideCol, inX * inY) : insideCol;
    outA = ts.a * inX * inY;
  }
  finalColor = emitColor(col, outA);
}`;

const PROCEDURAL_GLSL = `
float segBox(vec2 uv, vec2 origin, vec2 size){
  return step(origin.x, uv.x) * step(uv.x, origin.x + size.x) * step(origin.y, uv.y) * step(uv.y, origin.y + size.y);
}
vec3 sevenSeg(vec2 uv, vec2 origin, float size, float digit){
  vec2 c = (uv - origin) / size;
  if (c.x < 0.0 || c.x > 1.0 || c.y < 0.0 || c.y > 1.6) return vec3(0.0);
  float w = 0.16;
  float lit = 0.0;
  float g1 = floor(mod(digit, 2.0));
  float g2 = floor(mod(digit / 2.0, 2.0));
  float g3 = floor(mod(digit / 4.0, 2.0));
  float g4 = floor(mod(digit / 8.0, 2.0));
  lit += segBox(c, vec2(w, 0.0), vec2(1.0 - 2.0 * w, w)) * g1;
  lit += segBox(c, vec2(w, 0.72), vec2(1.0 - 2.0 * w, w)) * g2;
  lit += segBox(c, vec2(w, 1.6 - w), vec2(1.0 - 2.0 * w, w)) * g3;
  lit += segBox(c, vec2(0.0, w), vec2(w, 0.72 - w)) * g4;
  lit += segBox(c, vec2(1.0 - w, w), vec2(w, 0.72 - w)) * g1;
  lit += segBox(c, vec2(0.0, 0.72 + w), vec2(w, 0.88 - 2.0 * w)) * g2;
  lit += segBox(c, vec2(1.0 - w, 0.72 + w), vec2(w, 0.88 - 2.0 * w)) * g3;
  return vec3(clamp(lit, 0.0, 1.0));
}
void main(){
  vec2 uv = vTextureCoord;
  vec2 p = uv - 0.5;
  float k = uT;
  float t = uU;
  vec4 s0 = sampleSrc(uv);
  vec3 src = s0.rgb;
  float srcA = s0.a;
  vec3 col = src;
  vec3 fxOnly = vec3(0.0);
  float fxMask = 0.0;
  if (uMode < 0.5) {
    float rows = 14.0;
    float bx = 0.5 + (vnoise(vec2(floor(uv.y * rows), floor(t * 6.0))) - 0.5) * 0.42;
    float bx2 = 0.5 + (vnoise(vec2(floor(uv.y * rows) + 31.0, floor(t * 6.0))) - 0.5) * 0.62 * k;
    float dx = abs(uv.x - bx);
    float bolt = exp(-dx * dx * (260.0 + 900.0 * k));
    float dx2 = abs(uv.x - bx2);
    float bolt2 = exp(-dx2 * dx2 * (500.0 + 900.0 * k)) * 0.45 * k;
    fxOnly = mix(uColA, uColB, uv.y) * (bolt + bolt2) * 1.9 + vec3(0.08, 0.1, 0.18) * bolt * k;
    fxMask = clamp((bolt + bolt2) * 1.6, 0.0, 1.0);
    col = src * (0.72 - 0.2 * k) + fxOnly;
  } else if (uMode < 1.5) {
    float n = fbm(vec2(uv.x * 6.0 + sin(t * 2.0) * 0.4, uv.y * 4.5 - t * 3.2));
    float fl = smoothstep(0.72 - 0.42 * k, 0.05, uv.y + (n - 0.5) * 0.65);
    vec3 fire = mix(uColB, uColA, pow(fl, 1.5)) * (0.6 + fl * 0.9);
    fxOnly = fire;
    fxMask = clamp(fl * (0.55 + 0.4 * k), 0.0, 0.95);
    col = mix(src, fire, fxMask);
  } else if (uMode < 2.5) {
    float n = fbm(vec2(uv.x * 3.2 + p.y * 0.6, uv.y * 2.4 - t * 0.8));
    float s = smoothstep(0.3, 0.78, n) * k;
    vec3 smoke = mix(vec3(0.5, 0.52, 0.56), uColA * 0.9, 0.35);
    fxOnly = smoke;
    fxMask = clamp(s * 0.72, 0.0, 1.0);
    col = mix(src, smoke, fxMask);
  } else if (uMode < 3.5) {
    vec2 q = vec2(uv.x * 62.0 + uv.y * 14.0, uv.y * 9.0 - t * 22.0);
    float rn = h21(floor(q) + vec2(0.0, floor(q.y)));
    float streak = step(0.9 - 0.14 * k, rn) * smoothstep(0.35, 0.0, abs(fract(q.x) - 0.5));
    fxOnly = vec3(0.6, 0.76, 0.95) * streak * (0.5 + 0.5 * k);
    fxMask = clamp(streak * (0.5 + 0.5 * k), 0.0, 1.0);
    col = src * 0.86 + fxOnly;
  } else if (uMode < 4.5) {
    vec2 g = uv * vec2(16.0, 9.0) + vec2(0.0, t * 1.6);
    vec2 cell = floor(g);
    vec2 f = fract(g) - 0.5;
    vec2 off = vec2(h21(cell), h21(cell + 5.0)) - 0.5;
    float flake = smoothstep(0.2, 0.03, length(f - off * 0.55)) * step(0.52, h21(cell + 9.0));
    fxOnly = vec3(0.96, 0.98, 1.0);
    fxMask = clamp(flake * (0.45 + 0.55 * k), 0.0, 1.0);
    col = mix(src * 0.85, fxOnly, fxMask);
  } else if (uMode < 5.5) {
    vec3 acc = vec3(0.0);
    for (int i = 0; i < 18; i++) {
      float fi = float(i);
      vec2 c = vec2(h21(vec2(fi, 3.1)), h21(vec2(fi, 7.7)));
      vec2 pos = fract(c + vec2(0.08 * sin(t * 1.7 + fi), -t * (0.12 + 0.05 * h21(vec2(fi, 1.0)))));
      float d = length((uv - pos) * vec2(1.777, 1.0));
      vec3 tint = mix(uColA, uColB, h21(vec2(fi, 11.3)));
      acc += tint * exp(-d * d * (900.0 + 1400.0 * k)) * (0.5 + 0.8 * k);
    }
    fxOnly = acc * 1.6;
    fxMask = clamp(max(fxOnly.r, max(fxOnly.g, fxOnly.b)), 0.0, 1.0);
    col = src * (0.72 - 0.25 * k) + fxOnly;
  } else if (uMode < 6.5) {
    float bands = 12.0 + floor(uLook.x * 10.0);
    float bi = floor(uv.x * bands);
    float hgt = (0.16 + 0.58 * abs(sin(bi * 1.31 + t * 5.0)) * (0.4 + 0.6 * k)) * (0.65 + 0.35 * h21(vec2(bi, 2.0)));
    float gap = step(0.08, fract(uv.x * bands));
    float bar = step(uv.y, hgt) * gap;
    vec3 barCol = mix(uColB, uColA, clamp(uv.y / max(hgt, 0.01), 0.0, 1.0));
    fxOnly = barCol;
    fxMask = bar * 0.82;
    col = mix(src * 0.45, barCol, fxMask);
  } else if (uMode < 7.5) {
    float wy = 0.5 + (0.24 * sin(uv.x * 22.0 + t * 6.0) + 0.08 * (fbm(vec2(uv.x * 8.0, t)) - 0.5)) * k;
    float line = smoothstep(0.035, 0.0, abs(uv.y - wy));
    float glow = smoothstep(0.12, 0.0, abs(uv.y - wy)) * 0.35;
    fxOnly = mix(uColB, uColA, 0.5 + 0.5 * sin(uv.x * 20.0 + t * 4.0)) * (line + glow);
    fxMask = clamp(line + glow, 0.0, 1.0);
    col = src * 0.7 + fxOnly;
  } else if (uMode < 8.5) {
    float bands = 22.0;
    float xc = (floor(uv.x * bands) + 0.5) / bands;
    float hgt = 0.42 * pow(abs(sin(xc * 33.0 + t * 3.2)), 1.4) * k + 0.03;
    float bar = smoothstep(hgt, hgt - 0.012, abs(uv.y - 0.5));
    fxOnly = mix(uColB, uColA, abs(uv.y - 0.5) * 2.2) * 1.1;
    fxMask = bar * 0.85;
    col = mix(src * 0.55, fxOnly, fxMask);
  } else if (uMode < 9.5) {
    float r = length(p * vec2(1.0, 0.5625) * 2.0);
    float ring = smoothstep(0.03, 0.0, abs(r - (0.55 + 0.12 * k)));
    float spokes = step(0.9, fract(atan(p.y, p.x) * 2.8 + t)) * smoothstep(0.65, 0.55, r) * smoothstep(0.34, 0.42, r);
    float hand = step(0.02 + 0.02 * k, abs(sin(atan(p.y, p.x) - t * 3.0))) * step(r, 0.34);
    vec3 hi = uColA * ring + uColB * spokes * 0.8 + mix(uColA, uColB, 0.5) * (1.0 - hand) * step(r, 0.34) * 0.9;
    fxOnly = hi;
    fxMask = clamp(max(ring, max(spokes * 0.8, (1.0 - hand) * step(r, 0.34) * 0.9)), 0.0, 1.0);
    col = mix(src * 0.35, hi + src * 0.25, 0.55 + 0.3 * k);
  } else if (uMode < 10.5) {
    col = src * 0.4;
    vec2 o = vec2(0.1, 0.64);
    vec3 segAcc = vec3(0.0);
    for (int i = 0; i < 6; i++) {
      float fi = float(i);
      float digit = floor(h21(vec2(floor(t * 4.0), fi * 3.7)) * 10.0);
      float sep = (i == 2 || i == 4) ? 1.0 : 0.0;
      vec2 orig = o + vec2(fi * 0.115 + sep * 0.03, 0.0);
      segAcc += sevenSeg(uv, orig, 0.078, mod(digit + float(i), 10.0)) * mix(uColA, uColB, uv.y) * (0.8 + 0.4 * k);
    }
    col += segAcc + step(0.9, fract(uv.y * 80.0 + t * 2.0)) * 0.05;
    fxOnly = segAcc;
    fxMask = clamp(max(segAcc.r, max(segAcc.g, segAcc.b)), 0.0, 1.0);
  } else if (uMode < 11.5) {
    float fr = 8.0 + floor(k * 14.0);
    vec2 g = fract(uv * vec2(fr, fr * 0.5625));
    float gridLine = max(smoothstep(0.04, 0.0, min(g.x, 1.0 - g.x)), smoothstep(0.04, 0.0, min(g.y, 1.0 - g.y)));
    fxOnly = mix(uColA, uColB, uv.x) * gridLine * (0.55 + 0.45 * k);
    fxMask = clamp(gridLine * (0.55 + 0.45 * k), 0.0, 1.0);
    col = src * 0.55 + fxOnly + vec3(0.03);
  } else if (uMode < 12.5) {
    float band = 0.5 + 0.5 * sin(uv.x * 6.0 + t * 2.0);
    fxOnly = mix(uColA, uColB, clamp(uv.x * 0.5 + band * 0.5, 0.0, 1.0));
    fxMask = 0.72 + 0.24 * k;
    col = mix(src, fxOnly, fxMask) + 0.06 * sin(uv.y * 60.0 + t * 4.0);
  } else if (uMode < 13.5) {
    float d = length(p * vec2(1.0, 0.5625) * 1.6);
    fxOnly = mix(uColA * 0.9, uColB * 1.05, smoothstep(0.05, 0.95, d + 0.15 * sin(t + uv.x * 5.0)));
    fxMask = 0.78 + 0.18 * k;
    col = mix(src, fxOnly, fxMask) + (h21(uv * 400.0) - 0.5) * 0.05;
  } else if (uMode < 14.5) {
    vec2 c = vec2(0.7885 * cos(t * 0.7), 0.7885 * sin(t * 0.7)) * (0.55 + 0.45 * k);
    vec2 z = p * vec2(1.777, 1.0) * (2.4 + 0.8 * k);
    float it = 0.0;
    for (int i = 0; i < 20; i++) {
      z = vec2(z.x * z.x - z.y * z.y, 2.0 * z.x * z.y) + c;
      if (dot(z, z) > 16.0) break;
      it += 1.0;
    }
    vec3 fcol = mix(uColA, uColB, it / 20.0) * (0.4 + 0.6 * smoothstep(0.0, 8.0, it));
    fxOnly = fcol;
    fxMask = 0.8 + 0.15 * k;
    col = mix(src * 0.25, fcol, fxMask);
  } else {
    float ang = atan(p.x, -p.y);
    float rays = 0.5 + 0.5 * sin(ang * (16.0 + floor(k * 16.0)) + t * 2.2 + p.y * 4.0);
    float fall = smoothstep(0.9, 0.0, length(vec2(p.x, p.y * 0.72))) * (0.35 + 0.65 * k);
    fxOnly = mix(uColA, uColB, rays) * rays * fall * 1.5;
    fxMask = clamp(rays * fall * 1.2, 0.0, 1.0);
    col = src * (0.7 - 0.25 * k) + fxOnly;
  }
  if (uBgMode >= 1.5) {
    finalColor = vec4(clip3(col), 1.0);
  } else {
    float outA = clamp(max(srcA, fxMask), 0.0, 1.0);
    vec3 pureFx = fxMask > 0.001 ? clamp(fxOnly / max(fxMask, 0.25), 0.0, 1.0) : vec3(0.0);
    vec3 straight = srcA > 0.01 ? mix(pureFx, col, srcA) : pureFx;
    finalColor = emitColor(straight, outA);
  }
}`;

export const GLSL_FAMILIES: Record<string, string> = {
  film_grain: FILM_GRAIN,
  halation: HALATION,
  halftone: HALFTONE,
  paper_texture: PAPER_TEXTURE,
  vignette: VIGNETTE,
  duotone: DUOTONE,
  grade_glsl: GRADE_GLSL,
  stylize_glsl: STYLIZE_GLSL,
  warp_glsl: WARP_GLSL,
  key_glsl: KEY_GLSL,
  mask_glsl: MASK_GLSL,
  shadow_glsl: SHADOW_GLSL,
  transform_glsl: TRANSFORM_GLSL,
  procedural_glsl: PROCEDURAL_GLSL,
};

export function familyFragment(kernel: string): string | null {
  const body = GLSL_FAMILIES[kernel];
  if (!body) return null;
  return PRELUDE + body;
}
