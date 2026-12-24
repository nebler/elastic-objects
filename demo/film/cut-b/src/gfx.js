// Immediate-mode light: each frame the film pushes dots and line segments into two
// instanced batches. Everything is additive, with depth of field done per sprite.
import * as THREE from "three";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { ShaderPass } from "three/examples/jsm/postprocessing/ShaderPass.js";

export const W = 1920, H = 1080;
export const S = { glow: 0, dot: 1, ticket: 2, ring: 3, diamond: 4, orb: 5, sector: 6 };

const U = { uFocus: { value: 3 }, uAper: { value: 0 }, uPx: { value: H }, uAspect: { value: W / H } };

class Sprites {
  constructor(cap) {
    this.cap = cap; this.n = 0;
    this.p = new Float32Array(cap * 4); this.c = new Float32Array(cap * 4); this.s = new Float32Array(cap * 4);
    const g = (this.geo = new THREE.InstancedBufferGeometry());
    g.setAttribute("position", new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    this.attrs = [["aP", this.p], ["aC", this.c], ["aS", this.s]].map(([k, a]) => { const b = new THREE.InstancedBufferAttribute(a, 4); b.setUsage(THREE.DynamicDrawUsage); g.setAttribute(k, b); return b; });
    // Light adds; solid things (orbs, tickets, diamonds) also cover what is behind them.
    this.mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({
      uniforms: U, transparent: true, depthWrite: false, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
      vertexShader: `
        attribute vec4 aP, aC, aS; uniform float uFocus, uAper, uPx;
        varying vec2 vUv; varying vec4 vC; varying vec2 vS; varying float vPx;
        void main(){
          vec4 mv = viewMatrix * vec4(aP.xyz,1.); float d = max(.02,-mv.z);
          float ppu = projectionMatrix[1][1]*uPx*.5/d;
          float s = aP.w, a = 1.;
          float mn = 1.1/ppu; if (s < mn) { a *= (s*s)/(mn*mn); s = mn; }
          float coc = min(uAper*abs(1.-uFocus/d)*uPx, 46.)/ppu;
          float s2 = s + coc; a *= pow(s/s2, 1.7); 
          float c = cos(aS.z), n = sin(aS.z); vec2 q = position.xy;
          vUv = q; vC = vec4(aC.rgb, aC.a*a); vS = aS.xy; vPx = s2*ppu;
          vec2 o = vec2(q.x*c - q.y*n, q.x*n + q.y*c)*s2;
          vec4 cl = projectionMatrix * (mv + vec4(o,0.,0.));
          vec4 nr = projectionMatrix * (mv + vec4(0.,0.,min(aS.w*s, d*.5),0.));
          cl.z = nr.z/nr.w*cl.w; gl_Position = cl;
        }`,
      fragmentShader: `
        varying vec2 vUv; varying vec4 vC; varying vec2 vS; varying float vPx;
        void main(){
          float r = length(vUv), aa = 1.6/max(vPx,1.6), a = 0., occ = 0.; vec3 col = vC.rgb; int k = int(vS.x+.5);
          if (k==0) a = max(0., exp(-r*r*5.)-.0067);
          else if (k==1) { a = smoothstep(.62+aa,.62-aa,r)*.95 + .22*max(0.,1.-r)*(1.-r); }
          else if (k==2) { vec2 q = abs(vUv)-vec2(.52,.52); float d = length(max(q,0.))+min(max(q.x,q.y),0.)-.1; occ = smoothstep(aa,-aa,d); a = occ*(.62+.5*smoothstep(-.28,0.,d)) + .1*max(0.,1.-r); }
          else if (k==3) { float w = max(vS.y, aa*.8); a = exp(-pow((r-.86)/w,2.)); }
          else if (k==4) { float d = abs(vUv.x)+abs(vUv.y); occ = smoothstep(.62+aa,.62-aa,d); a = occ*.95 + .3*max(0.,1.-r)*(1.-r); }
          else if (k==5) {
            float R = .5, q = r/R; float body = smoothstep(1.+aa*2.,1.-aa*2.,q);
            float rim = pow(clamp(q,0.,1.),4.)*body; float core = exp(-q*q*3.2)*body;
            float hl = exp(-dot(vUv-vec2(-.17,.2),vUv-vec2(-.17,.2))*70.)*body;
            float halo = q>1. ? pow(max(0.,1.-(r-R)/(1.-R)),2.6)*.5 : .5;
            occ = body*.86; a = body*.24 + rim*.8 + core*.34*vS.y + hl*.5 + halo*.32; col = mix(col, vec3(1.), clamp(hl*.7 + core*.16*vS.y,0.,1.));
          }
          else { float an = atan(vUv.x,vUv.y); if (an<0.) an += 6.2831853; float w = .055; float e = .02;
            float in_ = smoothstep(0.,e,an)*smoothstep(vS.y+.001,vS.y-e,an); a = smoothstep(w+aa,w-aa,abs(r-.86))*in_; occ = a*.8; }
          a *= vC.a; occ *= min(1.,vC.a); if (a < .0008) discard; gl_FragColor = vec4(col*a, occ);
        }`,
    }));
    this.mesh.frustumCulled = false;
  }
  /** p world position, s radius, c rgb, a alpha, k shape, q shape parameter, rot, bias towards the camera in radii */
  put(p, s, c, a, k = 0, q = 0, rot = 0, bias = 1) {
    if (a <= 0.002 || s <= 0 || this.n >= this.cap) return;
    const i = this.n++ * 4;
    this.p[i] = p[0]; this.p[i + 1] = p[1]; this.p[i + 2] = p[2]; this.p[i + 3] = s;
    this.c[i] = c[0]; this.c[i + 1] = c[1]; this.c[i + 2] = c[2]; this.c[i + 3] = a;
    this.s[i] = k; this.s[i + 1] = q; this.s[i + 2] = rot; this.s[i + 3] = bias;
  }
  flush() { this.geo.instanceCount = this.n; for (const a of this.attrs) { a.clearUpdateRanges(); a.addUpdateRange(0, this.n * 4); a.needsUpdate = true; } this.n = 0; }
}

class Lines {
  constructor(cap) {
    this.cap = cap; this.n = 0;
    this.a = new Float32Array(cap * 4); this.b = new Float32Array(cap * 4); this.ca = new Float32Array(cap * 4); this.cb = new Float32Array(cap * 4);
    const g = (this.geo = new THREE.InstancedBufferGeometry());
    g.setAttribute("position", new THREE.BufferAttribute(new Float32Array([0, -1, 0, 1, -1, 0, 1, 1, 0, 0, 1, 0]), 3));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    this.attrs = [["aA", this.a], ["aB", this.b], ["aCa", this.ca], ["aCb", this.cb]].map(([k, v]) => { const b = new THREE.InstancedBufferAttribute(v, 4); b.setUsage(THREE.DynamicDrawUsage); g.setAttribute(k, b); return b; });
    this.mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({
      uniforms: U, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
      vertexShader: `
        attribute vec4 aA,aB,aCa,aCb; uniform float uPx,uAspect,uFocus,uAper; varying vec4 vC; varying float vY;
        void main(){
          vec4 va = viewMatrix*vec4(aA.xyz,1.), vb = viewMatrix*vec4(aB.xyz,1.);
          float near = -.02; if (va.z>near && vb.z>near) { gl_Position = vec4(2.,2.,2.,1.); return; }
          if (va.z>near) va = mix(vb,va,(near-vb.z)/(va.z-vb.z)); else if (vb.z>near) vb = mix(va,vb,(near-va.z)/(vb.z-va.z));
          vec4 a = projectionMatrix*va, b = projectionMatrix*vb;
          vec2 as = vec2(uAspect,1.); vec2 d = (b.xy/b.w-a.xy/a.w)*as; d = length(d)<1e-6 ? vec2(1.,0.) : normalize(d);
          vec2 n = vec2(-d.y,d.x)/as; vec4 p = mix(a,b,position.x); float dist = -mix(va.z,vb.z,position.x);
          float ppu = projectionMatrix[1][1]*uPx*.5/dist; float w = mix(aA.w,aB.w,position.x)*ppu*1.8; float al = 1.;
          if (w<1.5) { al = w/1.5; w = 1.5; }
          float coc = min(uAper*abs(1.-uFocus/dist)*uPx,46.); al *= w/(w+coc); w += coc;
          p.xy += n*position.y*w*2./uPx*p.w; gl_Position = p; vY = position.y; vC = mix(aCa,aCb,position.x); vC.a *= al;
        }`,
      fragmentShader: `varying vec4 vC; varying float vY; void main(){ float a = exp(-vY*vY*4.5)*vC.a*(1.-vY*vY); gl_FragColor = vec4(vC.rgb*a,1.); }`,
    }));
    this.mesh.frustumCulled = false;
  }
  seg(a, b, wa, wb, c, aa, ab, cb = c) {
    if ((aa <= 0.002 && ab <= 0.002) || this.n >= this.cap) return;
    const i = this.n++ * 4;
    this.a.set([a[0], a[1], a[2], wa], i); this.b.set([b[0], b[1], b[2], wb], i);
    this.ca.set([c[0], c[1], c[2], aa], i); this.cb.set([cb[0], cb[1], cb[2], ab], i);
  }
  flush() { this.geo.instanceCount = this.n; for (const a of this.attrs) { a.clearUpdateRanges(); a.addUpdateRange(0, this.n * 4); a.needsUpdate = true; } this.n = 0; }
}

function makeGlobe(land) {
  const u = { uC: { value: new THREE.Vector3() }, uSun: { value: new THREE.Vector3() }, uYaw: { value: 0 }, uFade: { value: 1 }, uAsp: U.uAspect, uPx: U.uPx, uFocus: U.uFocus, uAper: U.uAper };
  const rot = `vec3 yaw(vec3 p,float a){float c=cos(a),s=sin(a);return vec3(c*p.x+s*p.z,p.y,-s*p.x+c*p.z);}`;
  const body = new THREE.Mesh(new THREE.SphereGeometry(0.997, 128, 96), new THREE.ShaderMaterial({
    uniforms: u,
    vertexShader: `uniform vec3 uC; varying vec3 vN,vP; void main(){ vN = normalize(position); vP = position+uC; gl_Position = projectionMatrix*viewMatrix*vec4(vP,1.); }`,
    fragmentShader: `uniform vec3 uSun; uniform float uFade; varying vec3 vN,vP;
      void main(){ vec3 n = normalize(vN), v = normalize(cameraPosition-vP); float s = dot(n,uSun), f = 1.-max(0.,dot(n,v));
        float day = smoothstep(-.12,.55,s), dusk = exp(-pow((s-.02)/.13,2.));
        vec3 c = vec3(.013,.021,.041) + day*vec3(.018,.052,.085) + dusk*vec3(.055,.03,.018);
        c += pow(f,3.2)*(vec3(.05,.13,.2)*(.35+day) + dusk*vec3(.16,.08,.03));
        vec3 h = normalize(uSun+v); c += day*pow(max(0.,dot(n,h)),40.)*vec3(.05,.09,.11);
        gl_FragColor = vec4(c*uFade,1.); }`,
  }));
  const air = new THREE.Mesh(new THREE.SphereGeometry(1.6, 64, 48), new THREE.ShaderMaterial({
    uniforms: u, side: THREE.BackSide, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: `uniform vec3 uC; varying vec3 vP; void main(){ vP = position+uC; gl_Position = projectionMatrix*viewMatrix*vec4(vP,1.); }`,
    fragmentShader: `uniform vec3 uSun,uC; uniform float uFade; varying vec3 vP;
      void main(){ vec3 rd = normalize(vP-cameraPosition), oc = uC-cameraPosition; float b = dot(oc,rd); vec3 q = cameraPosition+rd*b-uC; float d = length(q);
        float s = dot(q/d,uSun); float g = exp(-max(0.,d-1.)*26.)*.55 + exp(-max(0.,d-1.)*7.)*.2; g *= smoothstep(.6,.2,d-1.);
        float day = smoothstep(-.35,.6,s), dusk = exp(-pow((s+.02)/.22,2.));
        vec3 c = mix(vec3(.05,.12,.2),vec3(.22,.58,.78),day) + dusk*vec3(.5,.25,.09); gl_FragColor = vec4(c*g*uFade,1.); }`,
  }));
  const n = land.length / 2, P = new Float32Array(n * 3), D = Math.PI / 180;
  for (let i = 0; i < n; i++) { const lo = (land[i * 2] / 100) * D, la = (land[i * 2 + 1] / 100) * D; P.set([Math.cos(la) * Math.sin(lo), Math.sin(la), Math.cos(la) * Math.cos(lo)], i * 3); }
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3)); g.setIndex([0, 1, 2, 0, 2, 3]);
  g.setAttribute("aP", new THREE.InstancedBufferAttribute(P, 3)); g.instanceCount = n;
  const dots = new THREE.Mesh(g, new THREE.ShaderMaterial({
    uniforms: u, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    vertexShader: `attribute vec3 aP; uniform vec3 uC,uSun; uniform float uYaw,uPx,uFocus,uAper; varying vec2 vUv; varying vec3 vC; ${rot}
      void main(){ vec3 n = yaw(aP,uYaw); vec3 e = normalize(cross(vec3(0.,1.,0.),n)), t = cross(n,e);
        vec3 w = n*1.001+uC; vec4 mv = viewMatrix*vec4(w,1.); float d = -mv.z, ppu = projectionMatrix[1][1]*uPx*.5/d;
        float s0 = .0052, coc = min(uAper*abs(1.-uFocus/d)*uPx,40.)/ppu, sz = s0+coc*.7; float a = pow(s0/sz,1.9);
        float s = dot(n,uSun), day = smoothstep(-.1,.45,s), dusk = exp(-pow((s-.03)/.1,2.)); float f = max(0.,dot(n,normalize(cameraPosition-w)));
        vC = (vec3(.085,.12,.185) + day*vec3(.12,.26,.32) + dusk*vec3(.4,.23,.1))*a*(.25+.75*f); vUv = position.xy;
        gl_Position = projectionMatrix*viewMatrix*vec4(w+(e*position.x+t*position.y)*sz*1.15,1.); }`,
    fragmentShader: `uniform float uFade; varying vec2 vUv; varying vec3 vC; void main(){ float r = length(vUv), w = fwidth(r); gl_FragColor = vec4(vC*smoothstep(.87+w,.87-w,r)*uFade,1.); }`,
  }));
  const group = new THREE.Group(); group.add(body, air, dots); body.renderOrder = 0; air.renderOrder = 1; dots.renderOrder = 2;
  for (const m of [body, air, dots]) m.frustumCulled = false;
  return { group, u, body };
}

const Finish = {
  uniforms: { tDiffuse: { value: null }, uExp: { value: 1 } },
  vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy,0.,1.); }`,
  fragmentShader: `uniform sampler2D tDiffuse; uniform float uExp; varying vec2 vUv;
    float h(vec2 p){ return fract(52.9829189*fract(dot(p,vec2(.06711056,.00583715)))); }
    void main(){ vec3 c = texture2D(tDiffuse,vUv).rgb*uExp; vec2 q = vUv-.5; c *= 1.-.55*dot(q,q)*1.35;
      c += vec3(.0145,.0215,.039); c *= 1.08; c = c/pow(1.+c*c*c,vec3(.33333));
      c += (h(gl_FragCoord.xy)-.5)/255.; gl_FragColor = vec4(c,1.); }`,
};

export function createStage(canvas, land) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, preserveDrawingBuffer: true, powerPreference: "high-performance" });
  renderer.setPixelRatio(1); renderer.setSize(W, H, false); renderer.outputColorSpace = THREE.LinearSRGBColorSpace; renderer.toneMapping = THREE.NoToneMapping;
  const scene = new THREE.Scene(); scene.background = new THREE.Color(0, 0, 0);
  const camera = new THREE.PerspectiveCamera(30, W / H, 0.02, 60);
  const globes = [makeGlobe(land), makeGlobe(land)];
  for (const g of globes) scene.add(g.group);
  const sprites = new Sprites(90000), lines = new Lines(60000);
  lines.mesh.renderOrder = 5; sprites.mesh.renderOrder = 6; scene.add(lines.mesh, sprites.mesh);
  const rt = new THREE.WebGLRenderTarget(W, H, { type: THREE.HalfFloatType, samples: 4 });
  const composer = new EffectComposer(renderer, rt); composer.setPixelRatio(1); composer.setSize(W, H);
  composer.addPass(new RenderPass(scene, camera));
  const bloom = new UnrealBloomPass(new THREE.Vector2(W / 2, H / 2), 0.3, 0.55, 0.42); composer.addPass(bloom);
  const fin = new ShaderPass(Finish); composer.addPass(fin);
  return { renderer, camera, globes, sprites, lines, bloom, fin, U, draw() { sprites.flush(); lines.flush(); composer.render(0); } };
}
