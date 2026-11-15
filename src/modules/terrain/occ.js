// terrain/occ.js — rain-occlusion GLSL for terrain shader patches that must coexist with the material
// library's patch (which may already declare the shared uRainOccMap sampler and an mlRainExposure()).
// Never declare a uniform twice, never leave a declared sampler without a value.
import { RAIN_OCC_GLSL } from '../../core/rainocc.js';

const DECL = /uniform\s+(?:(?:highp|mediump|lowp)\s+)?(?:sampler2D\s+uRainOccMap|vec4\s+uRainOccBounds|float\s+uRainOccValid)\s*;/g;

/** GLSL to paste after #include <common>, given the fragment source as it stands (after the library patch). */
export function occGlsl(fs) {
  const wet = /uniform\s+float\s+uWetness\s*;/.test(fs) ? '' : 'uniform float uWetness;\n';
  if (fs.includes('mlRainExposure')) return wet + '#define rainExposure( p, s ) mlRainExposure( p, s )\n';
  if (/uniform\s+(?:\w+\s+)?sampler2D\s+uRainOccMap/.test(fs)) return wet + RAIN_OCC_GLSL.replace(DECL, '');
  return wet + RAIN_OCC_GLSL;
}
