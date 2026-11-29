// Post-processing chain:
//   [prepass: view normals + depth, foliage alpha-tested, current frame -> GTAO + ctx.env.uniforms.uSceneDepth]
//   MSAA HDR render -> GTAO -> bloom -> grade (contrast/saturation/tint/vignette) -> AgX output -> grain
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { windVariant } from './wind.js';

const GradeShader = {
  uniforms: {
    tDiffuse: { value: null }, uVignette: { value: 0.28 }, uContrast: { value: 1.0 }, uSat: { value: 1 },
    uLift: { value: new THREE.Vector3(0, 0, 0) }, uGain: { value: new THREE.Vector3(1, 1, 1) },
    uRes: { value: new THREE.Vector2(1, 1) },
  },
  vertexShader: /* glsl */`varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
  fragmentShader: /* glsl */`
    uniform sampler2D tDiffuse; uniform float uVignette, uContrast, uSat; uniform vec3 uLift, uGain; uniform vec2 uRes;
    varying vec2 vUv;
    void main(){
      vec4 c = texture2D(tDiffuse, vUv);
      vec3 col = max(c.rgb, 0.0) * uGain;
      // filmic contrast around mid-grey in log space (scene-linear, before tone mapping)
      const float pivot = 0.18;
      col = pivot * pow(col / pivot + 1e-5, vec3(uContrast));
      col += uLift * (1.0 / (1.0 + col * 6.0));                 // lift only the deep shadows
      float l = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col = max(mix(vec3(l), col, uSat), 0.0);
      vec2 q = vUv - 0.5; q.x *= uRes.x / uRes.y;
      col *= 1.0 - uVignette * smoothstep(0.25, 1.05, length(q));
      gl_FragColor = vec4(col, c.a);
    }`,
};
const GrainShader = { // after tone mapping, in display space
  uniforms: { tDiffuse: { value: null }, uTime: { value: 0 }, uAmt: { value: 0.018 } },
  vertexShader: GradeShader.vertexShader,
  fragmentShader: /* glsl */`
    uniform sampler2D tDiffuse; uniform float uTime, uAmt; varying vec2 vUv;
    float h(vec2 p){ return fract(sin(dot(p, vec2(12.9898,78.233))) * 43758.5453); }
    void main(){ vec4 c = texture2D(tDiffuse, vUv); float n = h(vUv * 1000.0 + fract(uTime) * 91.7) - 0.5;
      c.rgb += n * uAmt * (1.0 - c.rgb * 0.6); gl_FragColor = c; }`,
};

/**
 * Normal/depth prepass with per-object material swap: opaque -> shared MeshNormalMaterial,
 * alpha-tested foliage -> alpha-tested normal variant (keeps wind sway), transparent / noAO -> hidden.
 */
class Prepass {
  constructor(ctx) {
    this.ctx = ctx;
    this.cache = new Map();
    this.swapped = []; this.hidden = [];
  }
  // Normal-material variant per source material. Alpha channel carries SMOOTHNESS (1 - roughness;
  // material.userData.avgRoughness overrides, e.g. for roughness-mapped library materials) for SSR.
  // Variants differ only by uniforms (opacity) except side/alphaTest/wind => few programs.
  variant(m) {
    if (!m) return null;
    if (m.transparent && !(m.alphaTest > 0)) return 'hide';
    let v = this.cache.get(m.uuid);
    if (!v) {
      const props = { side: m.side, alphaTest: m.alphaTest || 0, alphaToCoverage: false };
      if (m.alphaTest > 0) { props.map = m.map || null; props.alphaMap = m.alphaMap || null; }
      // round 3 opt-in: material.userData.prepassNormalMap = true copies the tangent-space normal map (standard
      // uv) into the normal variant, so GTAO / SSR / contact see per-tile tilt (e.g. a polished 金砖 floor)
      if (m.userData.prepassNormalMap && m.normalMap) {
        props.normalMap = m.normalMap; props.normalMapType = m.normalMapType;
        if (m.normalScale) props.normalScale = m.normalScale.clone();
      }
      v = windVariant(m, this.ctx, THREE.MeshNormalMaterial, props) || new THREE.MeshNormalMaterial(props);
      v.blending = THREE.NoBlending;
      const r = m.userData.avgRoughness ?? (m.roughness !== undefined ? m.roughness : 1);
      v.opacity = Math.min(1, Math.max(0.001, 1 - r));
      v.userData.smoothness = v.opacity;
      this.cache.set(m.uuid, v);
    }
    return v;
  }
  render(renderer, scene, camera, target) {
    const sw = this.swapped, hd = this.hidden;
    scene.traverse((o) => {
      if (!o.visible) return;
      if (o.isPoints || o.isLine || o.isSprite) { o.visible = false; hd.push(o); return; }
      if (!o.isMesh) return;
      const u = o.userData;
      // a module may supply its own prepass material (e.g. foliage with custom vertex logic + alphaTest)
      if (u.prepassMaterial) { sw.push(o, o.material); o.material = u.prepassMaterial; return; }
      // foliage often expands/animates cards in custom vertex code we cannot replicate -> hide
      if (u.noAO || u.foliage || o === this.ctx.env.sky) { o.visible = false; hd.push(o); return; }
      const m = Array.isArray(o.material) ? o.material[0] : o.material;
      // custom vertex patches (other than core wind) are unknown here: keep geometry but plain normals
      const v = this.variant(m);
      if (v === 'hide' || !v) { o.visible = false; hd.push(o); return; }
      sw.push(o, o.material); o.material = v;
    });
    const bg = scene.background, fog = scene.fog;
    scene.background = null; scene.fog = null;
    const cc = renderer.getClearColor(new THREE.Color()), ca = renderer.getClearAlpha(), ac = renderer.autoClear;
    renderer.setRenderTarget(target); renderer.setClearColor(0x7777ff, 0); renderer.autoClear = false; renderer.clear();
    renderer.render(scene, camera);
    renderer.setRenderTarget(null); renderer.setClearColor(cc, ca); renderer.autoClear = ac;
    scene.background = bg; scene.fog = fog;
    for (let i = 0; i < sw.length; i += 2) sw[i].material = sw[i + 1];
    for (const o of hd) o.visible = true;
    sw.length = 0; hd.length = 0;
  }
}

export function createPost(ctx, { width, height, samples = 4, ao = true, aoSamples = 24, pdSamples = 16, lite = false }) {
  const { renderer, scene, camera } = ctx;
  const rt = new THREE.WebGLRenderTarget(width, height, { type: THREE.HalfFloatType, samples });
  const composer = new EffectComposer(renderer, rt);
  composer.setPixelRatio(renderer.getPixelRatio());
  composer.setSize(width, height);
  composer.addPass(new RenderPass(scene, camera));
  let gtao = null, prepass = null;
  if (ao) {
    gtao = new GTAOPass(scene, camera, width, height);
    gtao._renderGBuffer = false;          // we render the G-buffer ourselves (prepass), before the beauty pass
    gtao.blendIntensity = 0.9;
    gtao.updateGtaoMaterial({ radius: 0.7, distanceExponent: 1.6, thickness: 1.4, scale: 1.0, samples: aoSamples, distanceFallOff: 1.0 });
    gtao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, rings: pdSamples <= 8 ? 1 : 2, samples: pdSamples });
    gtao.userData = { aoMode: 'beauty' };
    composer.addPass(gtao);
    prepass = new Prepass(ctx);
    const u = ctx.env.uniforms;
    u.uSceneDepth.value = gtao.depthTexture;
  }
  const bloom = new UnrealBloomPass(new THREE.Vector2(lite ? Math.max(1, width >> 1) : width, lite ? Math.max(1, height >> 1) : height), 0.35, 0.6, 0.95);
  // round 3: clamp the per-pixel bloom INPUT luminance (scene-linear, pre-exposure) so sub-pixel speculars
  // (wet leaf glints) cannot become bloomed stars; lamps / flames still bloom (clamp >> lantern silk radiance)
  {
    const hp = bloom.materialHighPassFilter;
    hp.uniforms.uBloomClamp = { value: ctx.params?.has('bloomclamp') ? parseFloat(ctx.params.get('bloomclamp')) : 8.0 };
    hp.fragmentShader = 'uniform float uBloomClamp;\n' + hp.fragmentShader.replace(
      'vec4 texel = texture2D( tDiffuse, vUv );',
      'vec4 texel = texture2D( tDiffuse, vUv );\n\t\t\ttexel.rgb *= min( 1.0, uBloomClamp / max( luminance( texel.rgb ), 1e-4 ) );');
    hp.needsUpdate = true;
  }
  composer.addPass(bloom);
  const grade = new ShaderPass(GradeShader);
  composer.addPass(grade);
  const output = new OutputPass();
  composer.addPass(output);
  const grain = new ShaderPass(GrainShader);
  if (!lite) composer.addPass(grain);
  const renderPass = composer.passes[0];
  // FX slots (see core/fx/index.js): passes are re-ordered into the fixed pipeline skeleton
  const slots = { hdr: [], postAO: [], preGrade: [], ldr: [] };
  const rebuild = () => {
    const by = (a) => a.slice().sort((x, y) => x.order - y.order).map((e) => e.pass);
    composer.passes = [renderPass, ...by(slots.hdr), ...(gtao ? [gtao] : []), ...by(slots.postAO), bloom, ...by(slots.preGrade), grade, output, ...by(slots.ldr), ...(lite ? [] : [grain])];
    for (const p of composer.passes) p.renderToScreen = false;
    composer.passes[composer.passes.length - 1].renderToScreen = true;
  };
  if (lite) rebuild();
  // hooks: beforePrepass / afterPrepass (r) around the normal/depth prepass; afterUpdate (env) right after the
  // time-of-day grade is set each frame (round 3: FX that modulate grade contrast / saturation go here)
  const hooks = { beforePrepass: [], afterPrepass: [], afterUpdate: [] };
  const syncSizes = () => {
    const u = ctx.env.uniforms;
    if (gtao) u.uDepthResolution.value.set(gtao.width, gtao.height);
    grade.uniforms.uRes.value.set(composer._width || width, composer._height || height);
  };
  syncSizes();
  return {
    composer, gtao, bloom, grade, grain, prepass, output, renderPass, slots, hooks,
    insertPass(slot, pass, order = 0) {
      if (!slots[slot]) throw new Error('unknown post slot ' + slot);
      slots[slot].push({ pass, order });
      pass.setSize?.(composer._width * composer._pixelRatio || width, composer._height * composer._pixelRatio || height);
      rebuild();
    },
    get depthTexture() { return gtao ? gtao.depthTexture : null; },
    /**
     * GTAO ownership. 'beauty' (default, stock): the GTAO pass multiplies the whole HDR beauty after the render.
     * 'material' (set by fx/gi): the composer's GTAO pass is skipped; the FX calls computeAO() right after the
     * prepass and applies the AO inside the material shaders to the INDIRECT light only (probe / sky irradiance
     * and specular occlusion), so direct sun / lamp light is no longer darkened. Radius 0.5 m in that mode: the
     * GI probes (0.5 m hall grid, visibility-weighted) own the larger-scale occlusion.
     */
    setAOMode(mode) {
      if (!gtao) return false;
      const m = mode === 'material' ? 'material' : 'beauty';
      gtao.userData.aoMode = m;
      gtao.enabled = m === 'beauty';
      gtao.updateGtaoMaterial({ radius: m === 'material' ? 0.5 : 0.7 });
      return true;
    },
    get aoMode() { return gtao ? gtao.userData.aoMode : 'off'; },
    /** 'material' mode: GTAO + denoise of THIS frame's prepass into gtao.pdRenderTarget (AO in .r); beauty untouched */
    computeAO(r = renderer) {
      if (!gtao) return null;
      const o = gtao.output;
      gtao.output = GTAOPass.OUTPUT.Off;
      gtao.render(r, null, null);
      gtao.output = o;
      return gtao.pdRenderTarget.texture;
    },
    setSize(w, h) { composer.setPixelRatio(renderer.getPixelRatio()); composer.setSize(w, h); syncSizes(); },
    /** time-of-day grading */
    update(env) {
      grain.uniforms.uTime.value = env.uniforms.uTime.value;
      const day = env.day, night = env.night, dusk = env.dusk;
      const g = grade.uniforms;
      g.uContrast.value = 1.0 + 0.12 * day - 0.04 * dusk;            // crisper rainy daylight, soft dusk
      g.uSat.value = 0.98 + 0.08 * day;                              // AgX desaturates mid-tones; restore 鲜润
      g.uLift.value.set(0.0012 * night, 0.0019 * night, 0.0042 * night); // cool moonlit shadows
      g.uGain.value.set(1.0 + 0.025 * dusk, 1.0, 1.0 - 0.035 * dusk + 0.02 * night);
      g.uVignette.value = 0.2 + 0.12 * night;
      bloom.strength = 0.16 + 0.5 * env.lamps;
      bloom.threshold = 0.95 - 0.3 * env.lamps;
      bloom.radius = 0.55;
      const u = env.uniforms; u.uCameraNearFar.value.set(camera.near, camera.far);
      for (const h of hooks.afterUpdate) h(env);
    },
    /** bloom input clamp (scene-linear luminance per pixel), default 8 */
    get bloomClamp() { return bloom.materialHighPassFilter.uniforms.uBloomClamp.value; },
    set bloomClamp(v) { bloom.materialHighPassFilter.uniforms.uBloomClamp.value = v; },
    render(dt) {
      for (const h of hooks.beforePrepass) h(renderer);
      if (prepass) prepass.render(renderer, scene, camera, gtao.normalRenderTarget);
      for (const h of hooks.afterPrepass) h(renderer);
      composer.render(dt);
    },
  };
}
