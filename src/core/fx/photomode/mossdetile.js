// photomode/mossdetile.js — r7 s3 parity #11 (r7_s3_parity, ?pmmossdetile, DEFAULT ON since 2026-11-09 08:32Z (pure improvement, t4 A/B; client rule 11-05); ?pmmossdetile=0 = old program): MOSS CARPET DE-TILING per hit.
//
// The live moss carpet (plants/ground.js, r5 detail#14) never shows its 0.6 m tile: three rotated / rescaled lookups of the same
// tile are blended by world-space value noise (~1 m and ~1.8 m cells). That blend is fragment code on the map; the capture sees a
// white map and the tracer samples the tile ONCE at the hit uv, so traced lawns repeat a dark / light blotch every 0.6 m (parity
// VEG-19, crop P16). MOSS_DETILE_GLSL re-does the blend per hit: the moss slots are the per-hit-coverage materials (alphaTest ==
// 2^-12 sentinel, ptshader patch 28), so nothing else is touched. surf.color = albedo x tint: it is rescaled by blend / plain lookup
// (the 4 m value / hue drift of the live shader is already in the per-vertex tint). Same rotations / scales / offsets as the live
// shader; the live plNoise texture taps become an analytic value noise at the same world scales (metres).
//
// Insertion (ptshader.js, r7_s3_deperf): right after the main loop's getSurfaceRecord succeeded, before
// 'scatterRec = bsdfSample( - ray.direction, surf );' and before the AOV block (the denoiser albedo then sees the de-tiled colour),
// under '#ifdef PM_MOSS_DETILE' (define set when the page URL / params carry pmmossdetile=1). Needs: material (Material struct of the
// hit), surf, surfaceHit, ray, attributesArray / ATTR_UV / textureSampleBarycoord, pmTex( vec3( uv, layer ) ). Helpers are prefixed
// pmMd so they cannot collide.
export const MOSS_DETILE_HELPERS = /* glsl */`
	float pmMdH( vec2 p ) { return fract( sin( dot( p, vec2( 127.1, 311.7 ) ) ) * 43758.5453 ); }
	float pmMdVN( vec2 p ) { vec2 i = floor( p ), f = fract( p ); vec2 u = f * f * ( 3.0 - 2.0 * f );
		return mix( mix( pmMdH( i ), pmMdH( i + vec2( 1.0, 0.0 ) ), u.x ), mix( pmMdH( i + vec2( 0.0, 1.0 ) ), pmMdH( i + vec2( 1.0, 1.0 ) ), u.x ), u.y ); }
`;
export const MOSS_DETILE_GLSL = /* glsl */`
				// r7 s3 parity #11 (photomode/mossdetile.js): moss carpet de-tiling like plants/ground.js
				if ( material.alphaTest == 0.000244140625 && material.map != - 1 ) {
					vec2 pmMdUv = textureSampleBarycoord( attributesArray, ATTR_UV, surfaceHit.barycoord, surfaceHit.faceIndices.xyz ).xy;
					vec3 pmMdP = ray.origin + ray.direction * surfaceHit.dist;
					vec2 pmMdU2 = mat2( 0.788, 0.616, - 0.616, 0.788 ) * pmMdUv * 0.69 + vec2( 0.31, 0.77 );
					vec2 pmMdU3 = mat2( - 0.416, 0.909, - 0.909, - 0.416 ) * pmMdUv * 1.31 + vec2( 0.53, 0.19 );
					float pmMdN1 = pmMdVN( pmMdP.xz ), pmMdN2 = pmMdVN( pmMdP.xz / 1.8 + vec2( 17.3, 5.1 ) );
					vec3 pmMdC0 = pmTex( vec3( ( material.mapTransform * vec3( pmMdUv, 1.0 ) ).xy, material.map ) ).rgb;
					vec3 pmMdC = mix( pmMdC0, pmTex( vec3( ( material.mapTransform * vec3( pmMdU2, 1.0 ) ).xy, material.map ) ).rgb, smoothstep( 0.4, 0.6, pmMdN1 ) );
					pmMdC = mix( pmMdC, pmTex( vec3( ( material.mapTransform * vec3( pmMdU3, 1.0 ) ).xy, material.map ) ).rgb, smoothstep( 0.42, 0.62, pmMdN2 ) * 0.75 );
					surf.color *= clamp( pmMdC / max( pmMdC0, vec3( 0.004 ) ), vec3( 0.0 ), vec3( 4.0 ) );
				}
`;
/** ?pmmossdetile=1 */
export function mossDetileOn(P) { return (P?.get?.('pmmossdetile') ?? '1') !== '0'; }
