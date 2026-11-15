// Local reflection probes: box-projected, roughness-prefiltered (PMREM cubeUV) captures of the REAL scene
// (GI-lit materials, real lights and shadows) for the rooms of the hall. Two components per room, captured
// once on an early frame (behind the loading screen):
//   DAY   : reference afternoon (14:00) — sky, sun, GI, lamps off
//   LAMPS : lamps + emissives only (sun off, sky IBL off, sky dome hidden, fog black)
// Live blend: DAY x (live upper-sky statistic / capture-time statistic, per channel) + LAMPS x lamps on-factor.
// The current blend lives in layers 1..R of the GI array texture (one sampler for all of GI).
import * as THREE from 'three';
import { rawMat } from './pass.js';

const ROOM_KEYS = ['hall', 'study', 'bedroom', 'porch'];

export function createReflections(ctx, o) {
  const L = ctx.layout, H = L.HALL;
  const fy = H.floorY;
  const rooms = [];
  for (const k of ROOM_KEYS) {
    const r = H.rooms[k];
    if (!r) continue;
    const top = k === 'porch' ? 3.05 : 4.4;
    const min = new THREE.Vector3(H.center[0] + r.xr[0], fy - 0.02, H.center[1] + r.zr[0]);
    const max = new THREE.Vector3(H.center[0] + r.xr[1], fy + top, H.center[1] + r.zr[1]);
    const pos = new THREE.Vector3((min.x + max.x) / 2, fy + 1.45, (min.z + max.z) / 2);
    rooms.push({ key: k, min, max, pos });
  }
  const R = rooms.length;
  const uniforms = {
    giBoxMin: { value: rooms.map((r) => new THREE.Vector4(r.min.x, r.min.y, r.min.z, 0)) },
    giBoxMax: { value: rooms.map((r) => new THREE.Vector4(r.max.x, r.max.y, r.max.z, 0)) },
    giBoxPos: { value: rooms.map((r) => new THREE.Vector4(r.pos.x, r.pos.y, r.pos.z, 0)) },
  };
  const uniformsGLSL = /* glsl */`
#define GI_NR ${R}
uniform vec4 giBoxMin[ GI_NR ], giBoxMax[ GI_NR ], giBoxPos[ GI_NR ];`;
  // cubeUV sampling of an array layer (same layout as the scene environment; helpers from three's chunk)
  const functionsGLSL = /* glsl */`
#ifdef ENVMAP_TYPE_CUBE_UV
vec3 giBilinearCubeUV( float layer, vec3 direction, float mipInt ) {
  float face = getFace( direction );
  float filterInt = max( cubeUV_minMipLevel - mipInt, 0.0 );
  mipInt = max( mipInt, cubeUV_minMipLevel );
  float faceSize = exp2( mipInt );
  highp vec2 uv = getUV( direction, face ) * ( faceSize - 2.0 ) + 1.0;
  if ( face > 2.0 ) { uv.y += faceSize; face -= 3.0; }
  uv.x += face * faceSize;
  uv.x += filterInt * 3.0 * cubeUV_minTileSize;
  uv.y += 4.0 * ( exp2( CUBEUV_MAX_MIP ) - faceSize );
  uv.x *= CUBEUV_TEXEL_WIDTH; uv.y *= CUBEUV_TEXEL_HEIGHT;
  return texture( giTex, vec3( uv, layer ) ).rgb;
}
vec3 giCubeUV( float layer, vec3 dir, float roughness ) {
  float mip = clamp( roughnessToMip( roughness ), cubeUV_m0, CUBEUV_MAX_MIP );
  float mipF = fract( mip ), mipInt = floor( mip );
  vec3 c0 = giBilinearCubeUV( layer, dir, mipInt );
  if ( mipF == 0.0 ) return c0;
  return mix( c0, giBilinearCubeUV( layer, dir, mipInt + 1.0 ), mipF );
}
#endif
// room box containing p: index (or -1) and blend weight (feathered at the faces)
int giRoom( vec3 p, out float w ) {
  w = 0.0; int best = - 1;
  for ( int i = 0; i < GI_NR; i ++ ) {
    vec3 d = min( p - giBoxMin[ i ].xyz, giBoxMax[ i ].xyz - p );
    float m = min( min( d.x, d.z ), d.y + 0.25 );
    float wi = smoothstep( - 0.05, 0.3, m );
    if ( wi > w ) { w = wi; best = i; }
  }
  return best;
}
vec3 giBoxDir( int i, vec3 p, vec3 r ) {
  vec3 bmin = giBoxMin[ i ].xyz, bmax = giBoxMax[ i ].xyz;
  vec3 q = clamp( p, bmin + 0.01, bmax - 0.01 );
  vec3 rr = sign( r + 1e-9 ) * max( abs( r ), vec3( 1e-5 ) );
  vec3 t = ( mix( bmin, bmax, step( 0.0, rr ) ) - q ) / rr;
  float th = min( min( t.x, t.y ), t.z );
  return normalize( q + r * th - giBoxPos[ i ].xyz );
}`;
  // inside the GI specular block (rv: view-space roughness-bent reflection, rw: world)
  const applyGLSL = /* glsl */`
#ifdef ENVMAP_TYPE_CUBE_UV
    if ( giParams.z > 0.5 ) {
      float rw8; int ri = giRoom( giWP, rw8 );
      if ( ri >= 0 && rw8 > 0.0 ) {
        float layer = float( 1 + ri );
        vec3 loc = giCubeUV( layer, giBoxDir( ri, giWP, rw ), material.roughness );
        radiance = mix( radiance, loc, rw8 );
        if ( giParams.y > 4.5 ) giDbg = giCubeUV( layer, giBoxDir( ri, giWP, normalize( ( vec4( reflect( - geometryViewDir, geometryNormal ), 0.0 ) * viewMatrix ).xyz ) ), 0.0 ) * 4.0 * 3.14159;
        #ifdef USE_CLEARCOAT
        vec3 crv = reflect( - geometryViewDir, geometryClearcoatNormal );
        vec3 crw = normalize( ( vec4( crv, 0.0 ) * viewMatrix ).xyz );
        clearcoatRadiance = mix( clearcoatRadiance, giCubeUV( layer, giBoxDir( ri, giWP, crw ), material.clearcoatRoughness ), rw8 );
        #endif
      }
    }
#endif`;

  // ------------------------------------------------------------------ capture + blend
  const st = { rooms: rooms.map((r) => r.key), ready: false, captureMs: 0 };
  let comp = null, capStats = null, cubeRT = null, cubeCam = null, pmrem = null, pmremRT = null, copyMat = null, blendMat = null;
  let captured = false, precompiled = false, precompileRT = null, lastBlend = { lamps: -1, env: null };
  const COPY = /* glsl */`
uniform sampler2D src;
out vec4 oC;
void main() { oC = vec4( texelFetch( src, ivec2( gl_FragCoord.xy ), 0 ).rgb, 1.0 ); }`;
  const BLEND = /* glsl */`
uniform sampler2DArray comp;
uniform sampler2D curStats, capStats;
uniform float uLayer, uLamps;
out vec4 oC;
void main() {
  ivec2 p = ivec2( gl_FragCoord.xy );
  int l = int( uLayer );
  vec3 day = texelFetch( comp, ivec3( p, 2 * l ), 0 ).rgb;
  vec3 lam = texelFetch( comp, ivec3( p, 2 * l + 1 ), 0 ).rgb;
  vec3 k = texelFetch( curStats, ivec2( 0, 0 ), 0 ).rgb / max( texelFetch( capStats, ivec2( 0, 0 ), 0 ).rgb, vec3( 1e-5 ) );
  oC = vec4( day * k + lam * uLamps, 1.0 );
}`;

  // Hidden while capturing: particles / blended sheets (rain, mist), and everything that cannot be seen from the
  // rooms except as a few texels through a door (pavilions, far walls, the town backdrop) — box-projected room
  // probes do not represent them meaningfully, and skipping them keeps the capture from compiling shader
  // programs for parts of the garden the camera has not looked at yet (seconds on a cold cache).
  const KEEP_R = 20;                                     // m from the hall centre
  const hc = new THREE.Vector3(H.center[0], fy + 2, H.center[1]);
  const sph = new THREE.Sphere();
  function hideTransient(scene) {
    const hidden = [];
    scene.updateMatrixWorld();
    scene.traverseVisible((x) => {
      if (x === scene) return;
      if (x.isPoints || x.isLine || x.isSprite) { x.visible = false; hidden.push(x); return; }
      if (!x.isMesh) return;
      const m = Array.isArray(x.material) ? x.material[0] : x.material;
      if (m && m.transparent && m.depthWrite === false) { x.visible = false; hidden.push(x); return; }
      if (x.isInstancedMesh || x === ctx.env.sky || !x.geometry) return;
      if (!x.geometry.boundingSphere) x.geometry.computeBoundingSphere();
      sph.copy(x.geometry.boundingSphere).applyMatrix4(x.matrixWorld);
      if (sph.center.distanceTo(hc) - sph.radius > KEEP_R) { x.visible = false; hidden.push(x); }
    });
    return hidden;
  }

  // r5: everything the capture renders with is created on frame 1 and its programs compiled off the main thread
  const CAP_FRAME = 16;              // capture at the latest on this frame, ready or not (shots wait for frame 24)
  let prepDone = false, statsCopy = null;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  async function compileWait(fn) {
    const r = ctx.renderer, before = new Set(r.info.programs || []), prev = r.getRenderTarget();
    r.setRenderTarget(precompileRT);   // programs are keyed by the target: float RT, no tone mapping (as at capture)
    try { fn(); } finally { r.setRenderTarget(prev); }
    const fresh = (r.info.programs || []).filter((p) => !before.has(p));
    const alive = (p) => !!p && p.program !== undefined && typeof p.isReady === 'function';
    for (const p of fresh) { while (alive(p) && !p.isReady()) await sleep(16); }
    for (const p of fresh) { if (!alive(p)) continue; try { p.getUniforms(); p.getAttributes(); } catch (e) { /* three logs link errors */ } }
    return fresh.length;
  }
  // r6 fix 1 (H1, verifier: near-black rectangle over the left 52-97 % of view=pond loaded at the pond pose): a room
  // probe must never store a non-finite texel. One frame-6 capture of the PORCH cube held ~20 NaN texels (a scene
  // fragment that shades NaN for the cube camera, see PROGRESS_r6.md); PMREM's blur smeared them over every rough
  // mip, every facade fragment feathering into the porch box got a NaN specular, and the bloom mip chain spread
  // those into a screen-wide block. The cube -> cubeUV copy (three's PMREM cubemap material, the first pass of
  // fromCubemap) now replaces non-finite / > half-float-range texels by black before any blur. Same program count
  // (the material is recompiled once in this prep, in parallel); the stock behaviour is ?gisafecube=0.
  function sanitizeCube(g) {
    const m = g._cubemapMaterial;
    if (!m || m.userData.giSafe || ctx.params?.get('gisafecube') === '0') return;
    const src = 'gl_FragColor = textureCube( envMap, vec3( flipEnvMap * vOutputDirection.x, vOutputDirection.yz ) );';
    if (!m.fragmentShader.includes(src)) { st.safeCube = 'anchor missing'; return; }
    m.fragmentShader = m.fragmentShader.replace(src,
      'vec4 giC = textureCube( envMap, vec3( flipEnvMap * vOutputDirection.x, vOutputDirection.yz ) );\n'
      + '\t\t\t\tbool giOk = all( lessThan( abs( giC.rgb ), vec3( 6.0e4 ) ) ) && ! any( isnan( giC.rgb ) );\n'
      + '\t\t\t\tgl_FragColor = vec4( giOk ? giC.rgb : vec3( 0.0 ), 1.0 );');
    m.userData.giSafe = true;
    m.needsUpdate = true;
    st.safeCube = true;
    g._compileMaterial(m);
  }
  function startPrep(s) {
    const r = ctx.renderer, size = o.cubeSize;
    st.prepT0 = performance.now();
    precompileRT = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType });
    cubeRT = new THREE.WebGLCubeRenderTarget(size, { type: THREE.HalfFloatType, generateMipmaps: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
    cubeCam = new THREE.CubeCamera(0.05, 60, cubeRT);
    pmrem = new THREE.PMREMGenerator(r);
    comp = new THREE.WebGLArrayRenderTarget(o.texW, o.texH, 2 * R, { type: THREE.HalfFloatType, format: THREE.RGBAFormat, depthBuffer: false, generateMipmaps: false });
    capStats = new THREE.WebGLRenderTarget(2, 1, { type: THREE.HalfFloatType, depthBuffer: false });
    copyMat = rawMat(COPY, { src: { value: null } });
    blendMat = rawMat(BLEND, { comp: { value: comp.texture }, curStats: { value: null }, capStats: { value: capStats.texture }, uLayer: { value: 0 }, uLamps: { value: 0 } });
    statsCopy = rawMat(COPY, { src: { value: null } });
    const jobs = [];
    // the scene as the room probes see it (transient / far objects hidden as during the capture)
    const hid = hideTransient(ctx.scene);
    try {
      const cam = new THREE.PerspectiveCamera(90, 1, 0.05, 60);
      cam.position.copy(rooms[0].pos); cam.updateMatrixWorld();
      jobs.push(compileWait(() => r.compile(ctx.scene, cam, ctx.scene)));
    } catch (e) { /* compile happens during the capture */ }
    finally { for (const x of hid) x.visible = true; }
    // PMREM: cube -> cubeUV, blur and GGX programs (generator targets allocated now, at the capture size; three r186
    // internals, guarded: on failure they compile during the capture as before)
    jobs.push(compileWait(() => {
      pmrem.compileCubemapShader();
      sanitizeCube(pmrem);
      try {
        pmrem._setSize(size);
        const t = pmrem._allocateTargets(); t.dispose();
        for (const m of [pmrem._blurMaterial, pmrem._ggxMaterial]) if (m) pmrem._compileMaterial(m);
      } catch (e) { st.pmremPrep = String(e); }
    }));
    // GI's own passes of the capture and the live blend
    jobs.push(s.runner.prep(copyMat, comp), s.runner.prep(statsCopy, capStats), s.runner.prep(blendMat, s.giRT));
    Promise.allSettled(jobs).then((rs) => {
      prepDone = true;
      st.prepPrograms = rs.reduce((n, x) => n + (x.status === 'fulfilled' ? (x.value || 0) : 0), 0);
      st.prepMs = Math.round(performance.now() - st.prepT0);
    });
  }

  function captureRooms(renderer, scene, runner, layerOf, lap) {
    for (let i = 0; i < R; i++) {
      cubeCam.position.copy(rooms[i].pos);
      cubeCam.updateMatrixWorld(true);
      const np0 = renderer.info.programs?.length || 0;
      cubeCam.update(renderer, scene);
      lap?.('cube' + i);
      if (lap && i === 0) {
        const pr = renderer.info.programs || [];
        st.t.newPrograms = pr.length - np0;
      }
      pmremRT = pmrem.fromCubemap(cubeRT.texture, pmremRT);   // first call allocates the generator's targets
      copyMat.uniforms.src.value = pmremRT.texture;
      runner.run(copyMat, comp, layerOf(i));
      lap?.('pm' + i);
    }
  }

  return {
    layers: R, uniforms, uniformsGLSL, functionsGLSL, applyGLSL,
    update(env, s) {
      if (!captured) return;
      const lamps = s.factors.lamps;
      if (lastBlend.env === ctx.scene.environment && Math.abs(lastBlend.lamps - lamps) < 0.002) return;
      blendMat.uniforms.curStats.value = s.probes.curStats.texture;
      blendMat.uniforms.uLamps.value = lamps;
      for (let i = 0; i < R; i++) { blendMat.uniforms.uLayer.value = i; s.runner.run(blendMat, s.giRT, 1 + i); }
      lastBlend.env = ctx.scene.environment; lastBlend.lamps = lamps;
    },
    afterFrame(env, s) {
      if (captured) return;
      if (!precompiled) {
        // frame 1: compile (in parallel, KHR_parallel_shader_compile) every program the capture needs and the first
        // frames have not used yet. r5: the capture WAITS (non-blocking) until all of them are linked — before,
        // the synchronous capture two frames later blocked on them (cube -> cubeUV, PMREM blur / GGX, copy, blend:
        // part of the ~1 s first-frame task of the share package) — at most until frame CAP_FRAME.
        precompiled = true;
        startPrep(s);
      }
      if (s.frame < 3) return;
      if (!prepDone && s.frame < CAP_FRAME) return;
      captured = true;
      st.prepReady = prepDone; st.prepFrame = s.frame;
      const t0 = performance.now();
      const { renderer, scene } = ctx;
      pmremRT = null;
      const E = ctx.env, Lt = E.dirLight;
      const saved = { time: E.time, envI: scene.environmentIntensity, fog: scene.fog ? scene.fog.color.clone() : null, bg: scene.background, skyVis: E.sky.visible, autoUpd: scene.matrixWorldAutoUpdate };
      const hidden = hideTransient(scene);
      s.shared.uniforms.giParams.value.z = 0;
      // r5 (reqs#5): no synchronous readback as a timing fence (it read a HALF_FLOAT target into a Float32Array:
      // GL_INVALID_OPERATION, the '0x502 before refl captureRooms' of the audit). ?gitime=1 keeps per-step laps
      // (correct Uint16Array readback, synchronous: profiling only).
      let lap = null;
      if (ctx.params?.get('gitime') === '1') {
        const sp = new Uint16Array(8);
        lap = (k) => { renderer.readRenderTargetPixels(capStats, 0, 0, 1, 1, sp); const t = performance.now(); st.t[k] = Math.round(t - st._t); st._t = t; };
      }
      st.t = {}; st._t = performance.now();
      try {
        // DAY reference
        E.setTime(14.0); E.update(0, true); ctx.lights.update(0, E); E.updateShadowFrame(new THREE.Vector3());
        s.probes_measure?.();
        s.liveFactors(E);
        s.combine();
        lap?.('setupDay');
        captureRooms(renderer, scene, s.runner, (i) => 2 * i, lap);
        lap?.('day');
        statsCopy.uniforms.src.value = s.probesRef().curStats.texture;
        s.runner.run(statsCopy, capStats);
        // LAMPS only
        E.setTime(22.5); E.update(0, true); ctx.lights.update(0, E);
        Lt.intensity = 0;
        scene.environmentIntensity = 0;
        E.sky.visible = false;
        if (scene.fog) scene.fog.color.setRGB(0, 0, 0);
        s.combineLampsOnly();
        lap?.('setupLamps');
        captureRooms(renderer, scene, s.runner, (i) => 2 * i + 1);
        lap?.('lamps');
      } finally {
        for (const x of hidden) x.visible = true;
        E.sky.visible = saved.skyVis;
        scene.environmentIntensity = saved.envI;
        if (scene.fog && saved.fog) scene.fog.color.copy(saved.fog);
        E.setTime(saved.time); E.update(0, true); ctx.lights.update(0, E);
        s.probes_measure?.();
        s.combine();
        renderer.setRenderTarget(null);
      }
      statsCopy.dispose(); precompileRT?.dispose(); precompileRT = null;
      cubeRT.dispose(); pmremRT?.dispose(); pmrem.dispose(); copyMat.dispose();
      lastBlend.env = null; lastBlend.lamps = -1;
      s.shared.uniforms.giParams.value.z = 1;
      st.ready = true;
      st.captureMs = Math.round(performance.now() - t0);
    },
    stats() { return st; },
  };
}
