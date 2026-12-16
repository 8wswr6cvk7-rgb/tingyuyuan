// Planar reflections for horizontal planes (mirrored camera + oblique near-plane clip, as three's
// Reflector, so no clipping-plane program variants exist: every material compiles exactly as in the
// main HDR pass). Two instances are used by the water module:
//   * the pond surface (y = WATER_Y), sampled by the water shader with a perturbed reflected ray;
//   * the puddle plane (paving top, y = 0.03), published as ctx.env.uniforms.uGroundRefl* for puddles.
// Both are rendered from the water module's per-frame update, only when their plane is actually
// visible (see visibility.js), at half resolution, MSAA + mipmapped (rough reflections use mips).
// setup() narrows the mirrored frustum to the screen rectangle where the plane is visible (+margin for
// ripple-perturbed lookups): three's frustum culling then drops everything that cannot appear in the
// visible part of the plane, and the RT's texels are spent there only.
//
// What goes into a reflection (catalog below): a shared scan of the scene classifies every object
// once; each reflector applies its own static rules and a per-frame screen-size cull:
//   always out: our own water/koi/leaves, points/lines/sprites, the weather root, userData.noReflect,
//               invisible helpers (colorWrite=false shadow proxies), ground-hugging foliage cards
//               (foliage + noCastShadow);
//   per plane : meshes lying entirely below/at the plane (+margin); small interior props and the side
//               rooms' furnishings (rooms are only seen through doorways in a reflection; the large
//               interior shells and anything glowing stay, so a doorway never shows the sky behind the
//               building and lit lanterns still read); instanced scatter whose single instance is small
//               (pebbles, cobbles, tufts); low borrowed scenery beyond the garden walls;
//   per frame : objects whose mirrored image would be smaller than a few pixels in the RT (never lamps).
import * as THREE from 'three';

const _box = new THREE.Box3();
const GLOW_NAME = /lantern|silk|paper|candle|flame|lamp|灯|绢|纸|烛/i;
const _sph = new THREE.Sphere();
const _m4 = new THREE.Matrix4();

// ------------------------------------------------------------------------------------- catalog
export function createCatalog(ctx) {
  const { scene } = ctx;
  const own = new Set();
  const bboxCache = new Map();        // uuid -> { count, box } (instanced bounds are costly)
  const cat = {
    own, entries: [], always: [], version: 0,
    addOwn(o) { own.add(o); },
    scan() {
      const entries = [], always = [];
      scene.updateMatrixWorld();
      let rootName = '';
      const visit = (o, insideWeather) => {
        if (o === ctx.env?.sky) return;   // keep the sky
        const u = o.userData;
        let out = own.has(o) || insideWeather || u.noReflect === true || o.isPoints || o.isLine || o.isSprite;
        if (!out && o.isMesh) {
          const mats = Array.isArray(o.material) ? o.material : [o.material];
          if (mats.every((m) => !m || m.colorWrite === false || m.visible === false)) out = true;
          else if (u.foliage && (u.noCastShadow || u.noShadow)) out = true;   // ground-hugging cards
        }
        if (out) { always.push(o); return; }     // whole subtree hidden by hiding this node
        if (o.isMesh && o.geometry) {
          let box, instR = 0;
          if (o.isInstancedMesh) {
            const c = bboxCache.get(o.uuid);
            if (c && c.count === o.count && c.ver === (o.instanceMatrix.version || 0)) { box = c.box; instR = c.instR; }
            else {
              o.computeBoundingBox();
              box = o.boundingBox.clone();
              // typical size of ONE instance (geometry radius x median instance scale x world scale)
              if (!o.geometry.boundingSphere) o.geometry.computeBoundingSphere();
              const sc = [];
              const step = Math.max(1, Math.floor(o.count / 16));
              for (let i = 0; i < o.count; i += step) { o.getMatrixAt(i, _m4); sc.push(_m4.getMaxScaleOnAxis()); }
              sc.sort((a, b) => a - b);
              instR = o.geometry.boundingSphere.radius * (sc.length ? sc[sc.length >> 1] : 1) * o.matrixWorld.getMaxScaleOnAxis();
              bboxCache.set(o.uuid, { count: o.count, ver: o.instanceMatrix.version || 0, box, instR });
            }
            _box.copy(box).applyMatrix4(o.matrixWorld);
          } else {
            if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
            _box.copy(o.geometry.boundingBox).applyMatrix4(o.matrixWorld);
          }
          if (!_box.isEmpty()) {
            _box.getBoundingSphere(_sph);
            // lamps / lit paper / lantern silk: bright at night at any size, never screen-size culled
            // (the scan may run by day, when lamp-driven emissives are still black: also trust the round-3
            // lampShell hint and the lantern / window-paper material names)
            const glow = u.lampShell === true || (Array.isArray(o.material) ? o.material : [o.material]).some((m) => m && (m.emissiveMap ||
              (m.emissive && (m.emissive.r + m.emissive.g + m.emissive.b) > 0.01) || GLOW_NAME.test(m.name || '')));
            entries.push({ o, root: rootName, cx: _sph.center.x, cy: _sph.center.y, cz: _sph.center.z, r: _sph.radius, minY: _box.min.y, maxY: _box.max.y,
              minX: _box.min.x, maxX: _box.max.x, minZ: _box.min.z, maxZ: _box.max.z, interior: !!u.interior, instR, glow });
          }
        }
        for (const ch of o.children) visit(ch, false);
      };
      for (const ch of scene.children) { rootName = ch.name || ''; visit(ch, ch.name === 'weather'); }
      cat.entries = entries; cat.always = always; cat.version++;
    },
  };
  return cat;
}

// ------------------------------------------------------------------------------------- reflector
export function createPlanarReflector(ctx, catalog, {
  planeY, scale = 0.5, samples = 4, name = 'reflection', fogScale = 0.75,
  belowMargin = 0.05, interiorMinR = 2.0, minPixels = 3, dynamicMaxR = 4.0,
  instMaxR = 0.3, interiorSkipRoots = [], outside = null, lean = false,
} = {}) {
  const { renderer, scene } = ctx;
  const size = new THREE.Vector2();
  renderer.getDrawingBufferSize(size);
  const rt = new THREE.WebGLRenderTarget(Math.max(4, Math.round(size.x * scale)), Math.max(4, Math.round(size.y * scale)), {
    type: THREE.HalfFloatType, samples, generateMipmaps: true,
    minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter,
  });
  rt.texture.name = name;
  rt.texture.anisotropy = Math.min(16, renderer.capabilities.getMaxAnisotropy());
  const cam = new THREE.PerspectiveCamera();
  const texMatrix = new THREE.Matrix4();          // world -> projective texture coords of the LAST rendered frame
  const pendingMatrix = new THREE.Matrix4();      // for the camera of this frame (copied on render)
  const normal = new THREE.Vector3(0, 1, 0);
  const planePos = new THREE.Vector3(0, planeY, 0);
  const camPos = new THREE.Vector3(), lookAt = new THREE.Vector3(), target = new THREE.Vector3(), view = new THREE.Vector3();
  const rot = new THREE.Matrix4();
  const plane = new THREE.Plane();
  const clip = new THREE.Vector4(), q = new THREE.Vector4();
  const stats = { calls: 0, triangles: 0, hidden: 0, culledSmall: 0, ms: 0, frames: 0 };
  const win = { x0: -1, x1: 1, y0: -1, y1: 1 };            // NDC sub-window of the mirrored camera (pending)
  const winRendered = { x0: -1, x1: 1, y0: -1, y1: 1 };    // ... of the RT contents
  const _sub = new THREE.Matrix4();

  // per-reflector lists derived from the catalog
  let catVer = -1, staticHide = [], dynamic = [];
  function rebuild() {
    catVer = catalog.version;
    const hide = new Set(catalog.always);
    const dyn = [];
    for (const e of catalog.entries) {
      if (e.maxY < planeY + belowMargin) { hide.add(e.o); continue; }
      if (e.interior && ((e.r < interiorMinR && !e.glow) || interiorSkipRoots.includes(e.root))) { hide.add(e.o); continue; }
      if (lean) {
        const nm = e.o.name || '';
        if (nm.startsWith('hall_tile_') || nm.startsWith('tiles-')) { hide.add(e.o); continue; }
        if (e.root === 'plants' && !/bamboo|lotus/i.test(nm)) { hide.add(e.o); continue; }
      }
      if (e.instR > 0 && e.instR < instMaxR) { hide.add(e.o); continue; }     // scattered small instances
      if (outside && e.maxY < outside.maxY && (e.maxX < outside.minX || e.minX > outside.maxX || e.maxZ < outside.minZ || e.minZ > outside.maxZ)) { hide.add(e.o); continue; }
      if (e.r < dynamicMaxR && !e.glow) dyn.push(e);
    }
    // keep only top-most entries (hiding a parent hides its subtree)
    staticHide = [...hide].filter((o) => { let p = o.parent; while (p) { if (hide.has(p)) return false; p = p.parent; } return true; });
    dynamic = dyn.filter((e) => { let p = e.o.parent; while (p) { if (hide.has(p)) return false; p = p.parent; } return true; });
    stats.hidden = staticHide.length;
  }

  const api = {
    rt, texture: rt.texture, texMatrix, pendingMatrix, camera: cam, stats, planeY, window: winRendered,
    resize() {
      renderer.getDrawingBufferSize(size);
      const w = Math.max(4, Math.round(size.x * scale)), h = Math.max(4, Math.round(size.y * scale));
      if (w !== rt.width || h !== rt.height) rt.setSize(w, h);
    },
    /**
     * Set up the mirrored camera for `camera` (no rendering). Returns false if the eye is below the plane.
     * region: optional screen-space NDC rectangle {x0,x1,y0,y1} where the plane is visible; the mirrored
     * frustum is narrowed to it (+margin), so three's culling drops everything that cannot show up in the
     * visible part of the plane, and the RT's texels are spent there only.
     */
    setup(camera, region = null, margin = 0.2) {
      camera.updateMatrixWorld();
      camPos.setFromMatrixPosition(camera.matrixWorld);
      if (camPos.y <= planeY + 0.01) return false;
      planePos.set(camPos.x, planeY, camPos.z);
      rot.extractRotation(camera.matrixWorld);
      view.subVectors(planePos, camPos).reflect(normal).negate().add(planePos);
      lookAt.set(0, 0, -1).applyMatrix4(rot).add(camPos);
      target.subVectors(planePos, lookAt).reflect(normal).negate().add(planePos);
      cam.position.copy(view);
      cam.up.set(0, 1, 0).applyMatrix4(rot).reflect(normal);
      cam.lookAt(target);
      cam.near = camera.near; cam.far = camera.far;
      cam.fov = camera.fov; cam.aspect = camera.aspect; cam.zoom = camera.zoom;
      cam.layers.mask = camera.layers.mask;
      cam.updateMatrixWorld();
      cam.projectionMatrix.copy(camera.projectionMatrix);
      // sub-window: the mirrored image is flipped horizontally (x' = -x), vertical is unchanged
      win.x0 = -1; win.x1 = 1; win.y0 = -1; win.y1 = 1;
      if (region && region.x1 > region.x0 && region.y1 > region.y0) {
        // the window may extend past the screen edge (by part of the margin): perturbed lookups near the
        // frame border then still find real content instead of clamped edge texels
        const ov = 1 + margin * 0.6;
        win.x0 = Math.max(-ov, -region.x1 - margin); win.x1 = Math.min(ov, -region.x0 + margin);
        win.y0 = Math.max(-ov, region.y0 - margin); win.y1 = Math.min(ov, region.y1 + margin);
        if (win.x1 - win.x0 < 0.05) { const c = (win.x0 + win.x1) / 2; win.x0 = c - 0.025; win.x1 = c + 0.025; }
        if (win.y1 - win.y0 < 0.05) { const c = (win.y0 + win.y1) / 2; win.y0 = c - 0.025; win.y1 = c + 0.025; }
        const sx = 2 / (win.x1 - win.x0), sy = 2 / (win.y1 - win.y0);
        _sub.set(sx, 0, 0, -(win.x0 + win.x1) / (win.x1 - win.x0), 0, sy, 0, -(win.y0 + win.y1) / (win.y1 - win.y0), 0, 0, 1, 0, 0, 0, 0, 1);
        cam.projectionMatrix.premultiply(_sub);
      }
      pendingMatrix.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
      pendingMatrix.multiply(cam.projectionMatrix).multiply(cam.matrixWorldInverse);
      // oblique near plane = reflection plane (Lengyel); three's frustum culling then also drops
      // everything entirely below the plane
      plane.setFromNormalAndCoplanarPoint(normal, planePos).applyMatrix4(cam.matrixWorldInverse);
      clip.set(plane.normal.x, plane.normal.y, plane.normal.z, plane.constant);
      const P = cam.projectionMatrix.elements;
      q.x = (Math.sign(clip.x) + P[8]) / P[0];
      q.y = (Math.sign(clip.y) + P[9]) / P[5];
      q.z = -1.0;
      q.w = (1.0 + P[10]) / P[14];
      clip.multiplyScalar(2.0 / clip.dot(q));
      P[2] = clip.x; P[6] = clip.y; P[10] = clip.z + 1.0 - 0.0005; P[14] = clip.w;
      cam.projectionMatrixInverse.copy(cam.projectionMatrix).invert();
      return true;
    },
    /** render the mirrored view prepared by setup(). swap(on): caller hook run around the pass (uniform swaps). */
    render(camera, { swap } = {}) {
      const t0 = performance.now();
      if (catVer !== catalog.version) rebuild();
      // screen-size cull of small objects (mirrored image smaller than minPixels in the RT)
      const pxPerRad = rt.height / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) * (win.y1 - win.y0) / 2) * (camera.zoom || 1);
      const cx = cam.position.x, cy = cam.position.y, cz = cam.position.z;
      const vis = [];
      for (const o of staticHide) if (o.visible) { o.visible = false; vis.push(o); }
      let culled = 0;
      for (const e of dynamic) {
        const o = e.o; if (!o.visible) continue;
        const dx = e.cx - cx, dy = e.cy - cy, dz = e.cz - cz;
        const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (d > e.r && e.r * pxPerRad < minPixels * d) { o.visible = false; vis.push(o); culled++; }
      }
      const prevRT = renderer.getRenderTarget();
      const prevShadow = renderer.shadowMap.autoUpdate;
      const prevXR = renderer.xr.enabled;
      const prevAuto = renderer.autoClear;
      const fog = scene.fog; const prevDens = fog ? fog.near : 0;
      if (fog) fog.near = prevDens * fogScale;   // mirrored camera's fog path runs below the plane
      const info = renderer.info.render; const c0 = info.calls, tr0 = info.triangles;
      if (swap) swap(true);
      renderer.xr.enabled = false;
      renderer.shadowMap.autoUpdate = false;
      renderer.autoClear = true;
      renderer.setRenderTarget(rt);
      renderer.render(scene, cam);
      renderer.setRenderTarget(prevRT);
      renderer.autoClear = prevAuto;
      renderer.shadowMap.autoUpdate = prevShadow;
      renderer.xr.enabled = prevXR;
      if (swap) swap(false);
      if (fog) fog.near = prevDens;
      for (const o of vis) o.visible = true;
      texMatrix.copy(pendingMatrix);
      Object.assign(winRendered, win);
      stats.calls = info.calls - c0; stats.triangles = info.triangles - tr0;
      stats.culledSmall = culled; stats.frames++;
      stats.ms = performance.now() - t0;
    },
    /** DEBUG: list of meshes the last set-up mirrored camera would draw, grouped by scene root */
    debugDrawList(camera) {
      if (catVer !== catalog.version) rebuild();
      const pxPerRad = rt.height / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) * (win.y1 - win.y0) / 2) * (camera.zoom || 1);
      const hidden = new Set(staticHide);
      for (const e of dynamic) {
        const dx = e.cx - cam.position.x, dy = e.cy - cam.position.y, dz = e.cz - cam.position.z;
        const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (d > e.r && e.r * pxPerRad < minPixels * d) hidden.add(e.o);
      }
      const fr = new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse));
      const out = [];
      const walk = (o, rootName) => {
        if (!o.visible || hidden.has(o)) return;
        if ((o.isMesh || o.isPoints || o.isLine) && (o.frustumCulled === false || fr.intersectsObject(o))) {
          const g = o.geometry, idx = g.index ? g.index.count : g.attributes.position.count;
          out.push({ root: rootName, name: o.name, tris: Math.round(idx / 3) * (o.isInstancedMesh ? o.count : 1), interior: !!o.userData.interior, foliage: !!o.userData.foliage, mat: (Array.isArray(o.material) ? o.material[0] : o.material)?.name || '' });
        }
        for (const c of o.children) walk(c, rootName);
      };
      for (const c of scene.children) walk(c, c.name || c.type);
      return out;
    },
    /** pre-compile with this reflector's render target bound (same program keys as the HDR main pass) */
    compile(camera) {
      api.setup(camera);
      const prev = renderer.getRenderTarget();
      renderer.setRenderTarget(rt);
      let p;
      try { p = renderer.compileAsync(scene, cam, scene); } finally { renderer.setRenderTarget(prev); }
      return p;
    },
  };
  return api;
}
