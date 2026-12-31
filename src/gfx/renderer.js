import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { settings } from '../core/save.js';

export const QUALITY = {
  low: { dpr: 1, shadow: 0, bloom: false, density: 0.45, rain: 500 },
  medium: { dpr: 1.25, shadow: 1024, bloom: true, density: 0.7, rain: 1200 },
  high: { dpr: 1.6, shadow: 2048, bloom: true, density: 1, rain: 2200 },
  ultra: { dpr: 2, shadow: 4096, bloom: true, density: 1.3, rain: 3500 }
};
export const q = () => QUALITY[settings.quality] || QUALITY.high;

const Grade = {
  uniforms: { tDiffuse: { value: null }, time: { value: 0 }, stop: { value: 0 }, hurt: { value: 0 }, lens: { value: 0 }, amount: { value: 1 } },
  vertexShader: 'varying vec2 vUv;void main(){vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
  fragmentShader: `
  uniform sampler2D tDiffuse;uniform float time,stop,hurt,lens,amount;varying vec2 vUv;
  float h(vec2 p){return fract(sin(dot(p,vec2(41.3,289.1)))*45758.5);}
  void main(){
    vec2 uv=vUv,d=uv-.5;
    if(lens>0.){ // ফার্স্ট-পার্সনে লেন্সে বৃষ্টির ফোঁটা
      vec2 g=uv*vec2(14.,9.),id=floor(g);float r=h(id),life=fract(time*.25+r);
      vec2 p=fract(g)-vec2(.3+r*.4,.3+h(id+3.)*.4);float drop=smoothstep(.16,.05,length(p))*step(.82,r)*(1.-life);
      uv+=p*drop*.08*lens;
    }
    vec2 ca=d*dot(d,d)*.008;
    vec3 c=vec3(texture2D(tDiffuse,uv+ca).r,texture2D(tDiffuse,uv).g,texture2D(tDiffuse,uv-ca).b);
    float l=dot(c,vec3(.299,.587,.114));
    vec3 graded=mix(c,c*mix(vec3(.9,.98,1.12),vec3(1.08,1.,.92),smoothstep(.1,.7,l)),amount);
    graded=mix(graded,vec3(l)*vec3(.8,.9,1.1),stop*.9);
    graded*=1.-dot(d,d)*.75;
    graded=mix(graded,vec3(.45,0.,0.),hurt*smoothstep(.1,.5,dot(d,d)));
    gl_FragColor=vec4(graded,1.);
  }`
};

export function createRenderer(canvas) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: settings.quality !== 'low', powerPreference: 'high-performance' });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(62, 1, 0.08, 900);
  const composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  const bloom = new UnrealBloomPass(new THREE.Vector2(512, 512), 0.55, 0.5, 0.85);
  const grade = new ShaderPass(Grade);
  composer.addPass(bloom); composer.addPass(new OutputPass()); composer.addPass(grade);

  // ডিভাইস অনুযায়ী তিন ধাপ: 0 = সিনেমাটিক ইফেক্ট, 1 = সাধারণ (ডিফল্ট), 2 = সামঞ্জস্য (আলো-শেডার ছাড়া)
  // কোনো ধাপে পর্দা কালো এলে নিজে থেকে পরের ধাপে যায়।
  let mode = /[?&]safe/.test(location.search) || settings.safe ? 2 : settings.fx ? 0 : 1, dark = 0, frame = 0;
  const problems = [];
  renderer.debug.onShaderError = (gl, program, vs, fs) => {
    problems.push('shader: ' + (gl.getShaderInfoLog(fs) || gl.getShaderInfoLog(vs) || gl.getProgramInfoLog(program) || '').slice(0, 120));
    mode = Math.min(2, mode + 1);
  };
  const px = new Uint8Array(4);
  function isBlack() {
    const gl = renderer.getContext(), W = gl.drawingBufferWidth, H = gl.drawingBufferHeight;
    for (const [x, y] of [[0.5, 0.5], [0.3, 0.3], [0.7, 0.3], [0.5, 0.2], [0.35, 0.65], [0.65, 0.65], [0.5, 0.8]]) {
      gl.readPixels((W * x) | 0, (H * y) | 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      if (px[0] + px[1] + px[2] > 6) return false;
    }
    return true;
  }
  const basic = new WeakMap();
  function simplify() {
    renderer.shadowMap.enabled = false; scene.environment = null;
    scene.background = scene.fog ? scene.fog.color.clone().multiplyScalar(2.5) : new THREE.Color(0x202838);
    scene.traverse(o => {
      if (o.isLight) o.visible = false;
      if (!o.isMesh || !o.material || o.material.isMeshBasicMaterial) return;
      const m = o.material;
      if (m.isShaderMaterial) { o.visible = false; return; }
      if (!basic.has(m)) {
        const color = m.color.clone(); if (color.r + color.g + color.b < 0.25) color.addScalar(0.08);
        basic.set(m, new THREE.MeshBasicMaterial({ color, map: m.map || null, side: m.side, transparent: m.transparent, opacity: m.opacity, depthWrite: m.depthWrite }));
      }
      o.material = basic.get(m);
    });
  }
  function render(hasWorld) {
    renderer.toneMappingExposure = 1.3 * settings.bright;
    if (renderer.domElement.width < 2) resize();
    if (mode === 2 && frame % 15 === 0) simplify();
    if (mode === 0) composer.render(); else renderer.render(scene, camera);
    if (++frame % 20 === 0 && hasWorld && mode < 2) {
      dark = isBlack() ? dark + 1 : 0;
      if (dark >= 2) { dark = 0; mode++; console.warn('[graphics] কালো ফ্রেম, ধাপ ' + mode); }
    }
  }
  function info() {
    const gl = renderer.getContext(), ext = gl.getExtension('WEBGL_debug_renderer_info');
    const gpu = String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER)).slice(0, 70);
    return `v5 · ধাপ ${mode} · ${innerWidth}×${innerHeight} · ${isBlack() ? 'কালো' : 'ছবি আছে'} · ${gpu}${problems.length ? ' · ' + problems[0] : ''}`;
  }

  function resize() {
    const w = window.innerWidth, h = window.innerHeight, dpr = Math.min(window.devicePixelRatio || 1, q().dpr);
    renderer.setPixelRatio(dpr); renderer.setSize(w, h);
    composer.setPixelRatio(dpr); composer.setSize(w, h);
    camera.aspect = w / h; camera.updateProjectionMatrix();
  }
  function apply() {
    renderer.shadowMap.enabled = settings.shadows && q().shadow > 0;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    bloom.enabled = q().bloom && settings.bloom > 0;
    bloom.strength = 0.55 * settings.bloom;
    grade.uniforms.amount.value = settings.grade;
    scene.traverse(o => { if (o.material) [].concat(o.material).forEach(m => (m.needsUpdate = true)); });
    resize();
  }
  addEventListener('resize', resize);
  apply();
  return { renderer, scene, camera, composer, grade, apply, render, info, mode: () => mode };
}
