// photomode/deperfpt.js — r7 s3 M4 (r7_s3_deperf): the round-4 GRIME de-perfection (materials/deperf.js) evaluated PER HIT in the tracer.
// =============================================================================================================
// The live shaders compute EDGE / GRIME per pixel; the tracer got them from the per-VERTEX capture (capture.js renders vertices as
// points: screen derivatives 0, vertices ON the creases), so run-off streaks / splash / moss / litter were vertex samples smeared over
// whole triangles and the EDGE wear / crease dirt fired at full strength at every corner vertex (random lighter / darker faces). Here:
//   * capture.js neutralises EDGE wear / chips / crease dirt / handled band and all GRIME in the capture program (?pmdpcap);
//   * materials.js writes the material's grime parameters into fields the tracer leaves inert on opaque, non-leaf surfaces
//     (attenuationColor = .25 + .2 x (streak, splash, cavity), x = .1 for interior grime: x < .5 is the flag, > 0 so the back-face
//     medium term stays 1 with attenuationDistance Inf; sheenColor = (moss, round((groundY + 50) x 100) + dust, litter x density) with
//     sheen 0 / sheenRoughness 1, which the leaf checks (sheenRoughness < 1) never read; the Material struct has no thickness field);
//   * ptshader patch 35 inserts PM_GRIME_GLSL right after the main loop's getSurfaceRecord (before bsdfSample and the AOVs): (a) run-off
//     streaks + the dirty lip under copings, (b) soil splash band, (c) cavity dirt from the hit's library ORM texel (R = AO, A = height),
//     (d) moss in those cavities, (e) dust on sheltered high ledges, (g) leaf litter (PM_DP_LITTER). Same hash / value noise as the
//     library (mlH / mlVN / mlN / mlDpN3 / mlDpH4) = streaks and leaves where RT has them. The rain-occlusion height map is the tracer's
//     shelter layer (a 1024^2 8-bit copy, ~6 cm texels: coarser than RT's 3 cm float map). Not ported here: handled zones, the leaves'
//     normal relief; the EDGE bevel / wear / chips / crease dirt are PM_EDGE_GLSL below (#8, ?pmdpedge: parity packs mlEdge per vertex).
// Colour / roughness only; leaf roughness >= .6 (no wet-leaf glints). Desk-room cameras: no encoding, no capture change (studyCamProtect).

export const PM_GRIME_GLSL = /* glsl */`
				// r7 s3 M4 (photomode/deperfpt.js): per-hit GRIME on materials materials.js flagged (attenuationColor.x < .5 on an opaque,
				// non-alpha, non-sheen material: leaves never qualify)
				if ( material.attenuationColor.x < 0.5 && material.transmission == 0.0 && material.alphaTest == 0.0 && material.sheen == 0.0 && material.sheenRoughness > 0.9999 ) {
					float pmDpInt = material.attenuationColor.x < 0.2 ? 1.0 : 0.0;
					vec3 pmDpG = clamp( ( material.attenuationColor - 0.25 ) * 5.0, 0.0, 2.0 );   // streak, splash, cavity
					if ( pmDpInt > 0.5 ) pmDpG.x = 0.0;
					float pmDpGY = floor( material.sheenColor.y ) * 0.01 - 50.0;
					vec3 pmDpG2 = vec3( material.sheenColor.x, fract( material.sheenColor.y ), material.sheenColor.z );   // moss, dust, litter x density
					vec3 pmP = ray.origin + ray.direction * surfaceHit.dist;
					vec3 pmNn = normalize( surfaceHit.faceNormal * surfaceHit.side );
					vec3 col = surf.color;
					float rgh = sqrt( max( surf.roughness, 0.0 ) );
					float gVert = 1.0 - smoothstep( 0.45, 0.85, abs( pmNn.y ) );
					float gUp = smoothstep( 0.6, 0.92, pmNn.y );
					vec2 gH = pmNn.xz / max( length( pmNn.xz ), 1e-4 );
					vec2 tgS = vec2( - gH.y, gH.x ) * gVert;
					float occOk = ( pmShelterLayer >= 0.0 ? 1.0 : 0.0 ) * ( 1.0 - pmDpInt );
					float hOut = min( pmDpOccH( pmP.xz + gH * 0.09 * gVert ), pmDpOccH( pmP.xz + gH * 0.16 * gVert + tgS * 0.04 ) );
					float hOut2 = min( pmDpOccH( pmP.xz + gH * 0.45 * gVert ), pmDpOccH( pmP.xz + gH * 0.6 * gVert - tgS * 0.05 ) );
					float openF = ( 1.0 - smoothstep( 0.03, 0.35, hOut - pmP.y ) ) * occOk;
					float openS = ( 1.0 - smoothstep( 0.03, 0.35, hOut2 - pmP.y ) ) * occOk;
					float gYm = gVert > 0.01 ? ( openF > 0.5 ? hOut : ( openS > 0.5 ? hOut2 : pmDpGY ) ) : pmDpGY;
					float gyy = pmP.y - gYm;
					vec2 tg = vec2( - gH.y, gH.x );
					float hc = dot( pmP.xz, tg ) + ( 1.0 - gVert ) * dot( pmP.xz, vec2( 0.37, 0.61 ) );
					float g1 = pmDpN( vec2( hc * 0.55, pmP.y * 0.05 ), 32.0 ), g2 = pmDpN( vec2( hc * 2.1, pmP.y * 0.11 ), 32.0 ), g3 = pmDpN( vec2( hc * 6.5, pmP.y * 0.31 ), 64.0 );
					float gN = pmDpN3( pmP * 2.3, 32.0 ), gF = pmDpN3( pmP * 11.0 + 1.7, 64.0 );
					// (a) run-off streaks under the wall top / coping
					if ( pmDpG.x > 0.0 && gVert * openS > 0.01 ) {
						float dt = pmDpOccH( pmP.xz - gH * 0.06 ) - pmP.y;
						float st = g1 * 0.6 + g2 * 0.28 + g3 * 0.12;
						float len = 0.4 + 2.4 * pmDpN( vec2( hc * 0.4, 7.3 ), 32.0 );
						float streak = ( 1.0 - smoothstep( 0.0, len, dt ) ) * smoothstep( 0.54, 0.8, st );
						streak += ( 1.0 - smoothstep( 0.0, 0.14 + 0.08 * g2, dt ) ) * 0.42;
						streak *= step( 0.015, dt ) * ( 1.0 - smoothstep( 6.0, 8.0, dt ) ) * gVert * openS * pmDpG.x;
						streak = clamp( streak, 0.0, 1.0 );
						col = mix( col, col * vec3( 0.76, 0.78, 0.74 ), streak * ( 0.55 + 0.45 * g3 ) );
					}
					// (b) soil splash band above the real ground in front of an exposed face
					if ( pmDpG.y > 0.0 && gVert > 0.01 ) {
						float sp = ( 1.0 - smoothstep( 0.04, 0.22 + 0.18 * gN, gyy ) ) * step( - 0.05, gyy ) * gVert * max( openF, openS * 0.6 );
						sp *= 0.5 + 0.5 * smoothstep( 0.35, 0.75, gF * 0.7 + g3 * 0.3 );
						col = mix( col, col * vec3( 0.68, 0.64, 0.58 ), clamp( sp * pmDpG.y, 0.0, 1.0 ) );
						rgh = mix( rgh, min( 1.0, rgh + 0.08 ), sp * pmDpG.y );
					}
					// (c) cavity dirt from the library ORM texel (R = AO, A = height)
					float cav = 0.0;
					if ( pmDpG.z > 0.0 && material.roughnessMap != - 1 ) {
						vec2 pmDpUv = textureSampleBarycoord( attributesArray, ATTR_UV, surfaceHit.barycoord, surfaceHit.faceIndices.xyz ).xy;
						vec4 pmDpO = pmTex( vec3( ( material.roughnessMapTransform * vec3( pmDpUv, 1.0 ) ).xy, material.roughnessMap ) );
						float cav2 = smoothstep( 0.92, 0.45, pmDpO.r ) * 0.7 + smoothstep( 0.32, 0.08, pmDpO.a ) * 0.5;
						col *= 1.0 - 0.32 * clamp( cav2, 0.0, 1.0 ) * pmDpG.z * ( 0.6 + 0.4 * gF );
						cav = cav2 * 0.8;
					}
					// (d) moss in those cavities on damp outdoor surfaces
					if ( pmDpG2.x > 0.0 && cav > 0.01 ) {
						float damp = max( openS * max( gUp, 1.0 - smoothstep( 0.1, 0.7, gyy ) ), ( 1.0 - smoothstep( 0.0, 0.35, gyy ) ) * occOk );
						float mm = smoothstep( 0.35, 0.8, cav * ( 0.55 + 0.6 * gN ) ) * damp * smoothstep( 0.35, 0.65, gN * 0.7 + gF * 0.3 ) * pmDpG2.x;
						vec3 mossC = mix( vec3( 0.026, 0.042, 0.012 ), vec3( 0.07, 0.1, 0.026 ), gF );
						col = mix( col, mossC, clamp( mm, 0.0, 0.9 ) );
						rgh = mix( rgh, 0.9, clamp( mm, 0.0, 1.0 ) );
					}
					// (e) dust on sheltered up-facing ledges high above the floor / ground
					if ( pmDpG2.y > 0.0 && gUp > 0.01 ) {
						float du = gUp * ( 1.0 - openS ) * smoothstep( 1.9, 2.5, pmP.y - pmDpGY ) * ( 0.6 + 0.4 * gN ) * pmDpG2.y;
						vec3 dustC = vec3( dot( col, vec3( 0.333 ) ) ) * 0.5 + vec3( 0.11, 0.105, 0.095 );
						col = mix( col, dustC, clamp( du * 0.55, 0.0, 1.0 ) );
						rgh = mix( rgh, 0.88, clamp( du * 0.7, 0.0, 1.0 ) );
					}
#ifdef PM_DP_LITTER
					// (g) leaf litter collected by the wind against walls / risers / kerbs + sparse random leaves
					if ( pmDpG2.z > 0.0 && gUp > 0.01 && occOk > 0.5 ) {
						float nearO = 0.0;
						for ( int k = 0; k < 8; k ++ ) {
							float a = float( k ) * 0.7854 + 0.3;
							float rad = k < 4 ? 0.28 : 0.6;
							float hk = pmDpOccH( pmP.xz + vec2( cos( a ), sin( a ) ) * rad ) - pmP.y;
							nearO = max( nearO, smoothstep( 0.08, 0.35, hk ) * ( 1.0 - smoothstep( 1.8, 3.5, hk ) ) * ( k < 4 ? 1.0 : 0.6 ) );
						}
						float cl = pmDpN( pmP.xz * 0.35, 16.0 ) * 0.6 + pmDpN( pmP.xz * 1.3 + 0.5, 32.0 ) * 0.4;
						float dens = ( 0.05 + 0.42 * nearO * smoothstep( 0.25, 0.7, cl ) + 0.1 * smoothstep( 0.62, 0.85, cl ) ) * mix( 0.2, 1.0, openS ) * pmDpG2.z * gUp;
						if ( dens > 0.004 ) {
							float cs = 0.075 * 1.333;
							vec2 lp = pmP.xz / cs;
							float aaW = max( ( state.firstRay ? surfaceHit.dist * 6e-4 : 0.02 ) / cs, 1e-4 );
							vec2 base = floor( lp ) - 1.0;
							float cov = 0.0, lao = 0.0; vec3 lcol = vec3( 0.0 );
							for ( int j = 0; j < 9; j ++ ) {
								vec2 cid = base + vec2( float( j - ( j / 3 ) * 3 ), float( j / 3 ) );
								vec4 h = pmDpH4( cid * 1.37 + 11.3 );
								if ( h.x > dens ) continue;
								vec4 h2 = pmDpH4( cid * 0.731 + 3.7 );
								vec2 c = cid + 0.2 + 0.6 * h.yz;
								float ang = h.w * 6.2832, ca = cos( ang ), sa = sin( ang );
								vec2 q = lp - c; q = vec2( q.x * ca + q.y * sa, - q.x * sa + q.y * ca );
								float kind = h2.x < 0.58 ? 0.0 : ( h2.x < 0.84 ? 1.0 : 2.0 );
								float L = kind < 0.5 ? mix( 0.3, 0.5, h2.y ) : ( kind < 1.5 ? mix( 0.5, 0.82, h2.y ) : mix( 0.1, 0.18, h2.y ) );
								float W = L * ( kind < 0.5 ? mix( 0.34, 0.48, h2.z ) : ( kind < 1.5 ? mix( 0.1, 0.15, h2.z ) : mix( 0.6, 0.9, h2.z ) ) );
								float xl = q.x / L;
								float yb = q.y - W * ( h2.w - 0.5 ) * 0.9 * ( xl * xl - 0.3 );
								float prof = pow( max( 1.0 - xl * xl, 0.0 ), kind > 0.5 && kind < 1.5 ? 0.55 : 0.8 ) * ( 1.0 - 0.28 * xl * step( kind, 1.5 ) );
								if ( kind > 1.5 ) prof *= 0.65 + 0.7 * pmDpVN( q * 30.0 + h.yz * 50.0 );
								float f = abs( yb ) - W * prof;
								float fe = max( f, ( abs( xl ) - 1.0 ) * L );
								float inside = 1.0 - smoothstep( - aaW, aaW, fe );
								lao = max( lao, ( 1.0 - smoothstep( 0.0, 0.06 + aaW, fe ) ) * ( 1.0 - inside ) );
								if ( inside <= 0.0 ) continue;
								float pc = fract( h2.z * 5.13 + h.y * 2.71 );
								vec3 lc;
								if ( kind > 0.5 && kind < 1.5 ) lc = pc < 0.55 ? vec3( 0.24, 0.19, 0.1 ) : vec3( 0.12, 0.1, 0.065 );
								else if ( kind > 1.5 ) lc = pc < 0.6 ? vec3( 0.085, 0.052, 0.026 ) : vec3( 0.11, 0.09, 0.06 );
								else lc = pc < 0.25 ? vec3( 0.095, 0.058, 0.028 ) : ( pc < 0.4 ? vec3( 0.15, 0.075, 0.035 ) : ( pc < 0.72 ? vec3( 0.22, 0.15, 0.06 ) : ( pc < 0.88 ? vec3( 0.26, 0.21, 0.08 ) : vec3( 0.13, 0.14, 0.05 ) ) ) );
								lc = mix( vec3( dot( lc, vec3( 0.3, 0.55, 0.15 ) ) ), lc, 0.72 );
								float edgeD = clamp( - f / max( W * prof, 1e-3 ), 0.0, 1.0 );
								lc *= ( 0.72 + 0.56 * pmDpVN( q * 12.0 + h.zw * 40.0 ) ) * mix( 0.68, 1.0, smoothstep( 0.0, 0.35, edgeD ) );
								lc *= 1.0 - 0.2 * ( 1.0 - smoothstep( 0.0, 0.07, abs( yb ) / max( W, 1e-3 ) ) ) * step( kind, 1.5 );
								lcol = mix( lcol, lc, inside );
								cov = max( cov, inside );
							}
							float lod = smoothstep( 0.06, 0.25, aaW );
							lcol = mix( lcol, vec3( 0.14, 0.095, 0.045 ), lod );
							cov = mix( cov, clamp( dens * 0.32, 0.0, 0.5 ), lod );
							col *= 1.0 - 0.38 * lao * ( 1.0 - lod ) * ( 1.0 - cov );
							float wl = mix( 0.6, 1.0, openS );
							lcol *= 1.0 - 0.34 * wl;
							// v3: the soaked-stone darkening RT applies on top (patch.js wet block with mlGrowth = cov x .8: porous term x .52 + the
							// film term, ~x .68 in the open; a touch more saturation); the tracer's leaf colour missed it (d2: leaves +20 sRGB vs RT)
							// v4 (d3 512 spp, leaf masks vs RT: still +15-20 sRGB and warmer at s4_kerb / g_pebbleCourt / g_slabPath; RT's soaked
							// leaves read grey-brown): in the open ~half the chroma and x .48 (was x 1.12 chroma, x .68)
							lcol = max( mix( vec3( dot( lcol, vec3( 0.2126, 0.7152, 0.0722 ) ) ), lcol, 1.0 - 0.45 * openS ), 0.0 ) * ( 1.0 - 0.52 * openS );
							col = mix( col, lcol, cov );
							rgh = mix( rgh, 0.66, cov );   // no wet-leaf gloss in the tracer (live .36-.5 wet): leaves stay matte
						}
					}
#endif
					surf.color = col;
					surf.roughness = rgh * rgh;
					surf.filteredRoughness = applyFilteredGlossy( surf.roughness, state.accumulatedRoughness );
				}
`;

// helpers (top level, after the textures sampler): the library hash / value noise and the shelter-map height (-100 = none)
export const PM_GRIME_HELPERS = /* glsl */`
	float pmDpH( vec2 p ) { vec3 p3 = fract( vec3( p.xyx ) * 0.1031 ); p3 += dot( p3, p3.yzx + 33.33 ); return fract( ( p3.x + p3.y ) * p3.z ); }
	float pmDpVN( vec2 p ) {
		vec2 i = floor( p ), f = fract( p ); vec2 u = f * f * ( 3.0 - 2.0 * f );
		return mix( mix( pmDpH( i ), pmDpH( i + vec2( 1.0, 0.0 ) ), u.x ), mix( pmDpH( i + vec2( 0.0, 1.0 ) ), pmDpH( i + vec2( 1.0, 1.0 ) ), u.x ), u.y );
	}
	float pmDpN( vec2 p, float cells ) { return pmDpVN( p * cells + cells * 1.37 ); }
	float pmDpN3( vec3 p, float c ) { return pmDpN( p.xy + p.z * 0.713, c ) * 0.5 + pmDpN( p.zx * 1.07 + p.y * 0.537 + 0.31, c ) * 0.5; }
	vec4 pmDpH4( vec2 p ) { vec4 p4 = fract( vec4( p.xyxy ) * vec4( 0.1031, 0.1030, 0.0973, 0.1099 ) ); p4 += dot( p4, p4.wzxy + 33.33 ); return fract( ( p4.xxyz + p4.yzzw ) * p4.zywx ); }
	float pmDpOccH( vec2 xz ) {
		vec2 uv = vec2( ( xz.x - pmShelterBounds.x ) / pmShelterBounds.z, 1.0 - ( xz.y - pmShelterBounds.y ) / pmShelterBounds.w );
		if ( pmShelterLayer < 0.0 || any( lessThan( uv, vec2( 0.0 ) ) ) || any( greaterThan( uv, vec2( 1.0 ) ) ) ) return - 100.0;
		return mix( pmShelterRange.x, pmShelterRange.y, textureLod( textures, vec3( uv, pmShelterLayer ), 0.0 ).r );
	}
`;

// r7 s3 M4 (?pmdpwall): the GARDEN PLASTER's own weathering (modules/walls/materials.js patchPlaster; the library GRIME is off on it)
// per hit. The capture (capture.js, same switch) drops these terms from the vertex colour (broad drift -> its mean .985, lanes / lip /
// mottling / repairs / flaked coat -> none); they come back here as one multiplicative factor, with the module's hash / value noise
// (wH / wVN = pmDpH / pmDpVN) so the lanes sit where RT has them. Not ported: the hairline cracks (crack origins live in a module
// uniform; RT fades them beyond 4 m) and the sill drips (uWDrip). The coping's rain-occlusion height comes from the 8-bit shelter
// layer (~10 cm steps at 3 m) sampled 5 cm INSIDE the face (the 8 cm texels blur the 16 cm coping overhang; inside the wall the map
// is the coping top either way).
// v3: the fine run-off CURTAIN (patchPlaster sn / sMask: hc x 2.6 / 9 / 23, metres long; st = max(under x .18, sill, wSt)): inside the
// garden the capture takes its mean (sMask = .31, the area mean of smoothstep(.38, .8, sn)) and the hit multiplies back the ratio of
// the full-resolution curtain + bloom to that mean, with st from the coping (under) and the plaster's streak tint (TINT.wall b .06,
// lattice strips .03); sill drips keep only the mean. Town walls (outG) keep the capture's own curtain.
// materials.js flag: attenuationColor = (.55, .25 + .5 x kind + .1 x curtain k, .25 + .2 x lanes k),
// sheenColor = (lip k, mottle / drift k, repairs k).
export const PM_WALL_GLSL = /* glsl */`
				// r7 s3 M4 (photomode/deperfpt.js PM_WALL_GLSL): garden plaster weathering per hit
				if ( material.attenuationColor.x > 0.52 && material.attenuationColor.x < 0.58 && material.transmission == 0.0 && material.alphaTest == 0.0 && material.sheen == 0.0 && material.sheenRoughness > 0.9999 ) {
					float pmWKind = material.attenuationColor.y > 0.5 ? 1.0 : 0.0;
					float pmWCur = clamp( ( material.attenuationColor.y - 0.25 - 0.5 * pmWKind ) * 10.0, 0.0, 2.0 );
					float pmWLane = clamp( ( material.attenuationColor.z - 0.25 ) * 5.0, 0.0, 2.0 );
					vec3 pmWk = material.sheenColor;   // lip, mottle / drift, repairs / flakes
					vec3 pmWp = ray.origin + ray.direction * surfaceHit.dist;
					vec3 pmWn = normalize( textureSampleBarycoord( attributesArray, ATTR_NORMAL, surfaceHit.barycoord, surfaceHit.faceIndices.xyz ).xyz ) * surfaceHit.side;
					// pixel footprint (m) for the module's fwidth() fades; secondary hits: coarse
					float pmWpix = max( ( state.firstRay ? 2.0 * invProjectionMatrix[ 1 ][ 1 ] / resolution.y : 0.004 ) * surfaceHit.dist, 1e-5 );
					float vert = 1.0 - smoothstep( 0.5, 0.85, abs( pmWn.y ) );
					vec2 tg = normalize( vec2( - pmWn.z, pmWn.x ) + vec2( 1e-4, 0.0 ) );
					float hc = dot( pmWp.xz, tg );
					float b1 = pmDpVN( vec2( hc * 0.35, pmWp.y * 0.45 ) ), b2 = pmDpVN( vec2( hc * 1.3 + 7.0, pmWp.y * 1.1 ) );
					vec3 m = vec3( mix( 1.0, ( 0.91 + 0.1 * b1 + 0.05 * b2 ) / 0.985, pmWk.y ) );
					float occH = pmDpOccH( pmWp.xz - pmWn.xz * 0.05 );
					float dt = occH - pmWp.y;
					float under = step( - 50.0, occH ) * step( 0.0, dt ) * ( 1.0 - smoothstep( 0.1, 2.4, dt ) );
					float occH2 = pmDpOccH( pmWp.xz + pmWn.xz * 0.7 );
					under *= 1.0 - step( - 50.0, occH2 ) * smoothstep( 0.05, 0.4, occH2 - pmWp.y );
					float outG = smoothstep( 0.5, 3.0, max( abs( pmWp.x ) - 28.7, abs( pmWp.z ) - 22.7 ) );
					// fine grime mottling (wall vertex streak code b = .06: x (.4 + .6 x .06))
					float fade = 1.0 - smoothstep( 0.05, 0.22, pmWpix * 9.2 );
					float mot = pmDpVN( vec2( hc * 26.0, pmWp.y * 26.0 ) ) * 0.6 + pmDpVN( vec2( hc * 71.0 + 2.0, pmWp.y * 71.0 ) ) * 0.4;
					m *= 1.0 - 0.1 * smoothstep( 0.45, 0.85, mot ) * fade * 0.436 * pmWk.y;
					// run-off under the coping drip tiles, lane by lane (0.2 m pitch) + the grimy lip under the corbels
					{
						float lc = hc / 0.2, ci = floor( lc ), cf = fract( lc );
						float cl = pmDpVN( vec2( hc * 0.17, 1.7 ) );
						float pres = step( pmDpH( vec2( ci, 3.1 ) ), 0.1 + 0.55 * smoothstep( 0.3, 0.8, cl ) );
						float len = 0.25 + 2.3 * pow( pmDpH( vec2( ci, 5.7 ) ), 1.7 );
						float wdt = 0.07 + 0.2 * pmDpH( vec2( ci, 9.2 ) );
						float ctr = 0.5 + ( pmDpH( vec2( ci, 2.4 ) ) - 0.5 ) * 0.4 + ( pmDpVN( vec2( ci * 3.1, pmWp.y * 1.7 ) ) - 0.5 ) * 0.22;
						float widen = 1.0 + 1.4 * ( 1.0 - smoothstep( 0.0, 0.45, dt ) );
						float laneM = 1.0 - smoothstep( wdt * 0.35 * widen, wdt * widen, abs( cf - ctr ) );
						float fadeL = 1.0 - smoothstep( len * 0.25, len, dt + ( pmDpVN( vec2( hc * 7.0, pmWp.y * 3.0 ) ) - 0.5 ) * 0.2 );
						float tex = 0.65 + 0.35 * pmDpVN( vec2( hc * 31.0, pmWp.y * 2.0 ) );
						float ds = under * pres * laneM * fadeL * vert * tex * ( 0.45 + 0.55 * pmDpH( vec2( ci, 7.7 ) ) );
						m = mix( m, m * vec3( 0.6, 0.64, 0.58 ), clamp( ds * 0.7 * pmWLane, 0.0, 1.0 ) );
						float lipU = under * ( 1.0 - smoothstep( 0.02, 0.16 + 0.12 * b1, dt ) ) * vert;
						m *= 1.0 - clamp( 0.14 * lipU * ( 0.6 + 0.4 * b2 ) * pmWk.x, 0.0, 0.9 );
					}
					// v3: the fine run-off curtain + its grey-green bloom, as the ratio to the capture's mean (inside the garden)
					if ( pmWCur > 0.0 ) {
						float sn = pmDpVN( vec2( hc * 2.6, pmWp.y * 0.22 ) ) * 0.45 + pmDpVN( vec2( hc * 9.0, pmWp.y * 0.35 ) ) * 0.35 + pmDpVN( vec2( hc * 23.0 + 3.0, pmWp.y * 0.9 ) ) * 0.2;
						float sHi = smoothstep( 0.38, 0.8, sn );
						float sCap = mix( sHi, 0.31, 1.0 - outG );
						sHi = clamp( mix( sCap, sHi, pmWCur ), 0.0, 1.0 );
						float st = clamp( max( under * 0.18, mix( 0.06, 0.03, pmWKind ) ), 0.0, 1.0 ) * mix( 0.55, 1.0, vert );
						vec3 k1 = vec3( 0.56, 0.585, 0.55 ), k2 = vec3( 0.78, 0.84, 0.72 );
						m *= mix( vec3( 1.0 ), k1, st * sHi * 0.8 ) / mix( vec3( 1.0 ), k1, st * sCap * 0.8 );
						m *= mix( vec3( 1.0 ), k2, st * ( 1.0 - sHi ) * 0.25 ) / mix( vec3( 1.0 ), k2, st * ( 1.0 - sCap ) * 0.25 );
					}
					// lived-in repairs (newer / older lime patches, crisp trowelled edge + dirt line) and the flaked top coat
					if ( pmWk.z > 0.0 ) {
						float inG2 = 1.0 - outG;
						vec2 rq = vec2( hc / 1.7, pmWp.y / 1.25 );
						vec2 rc = floor( rq ), rf = fract( rq );
						float rh = pmDpH( rc * 1.91 + 3.7 ), rk = pmDpH( rc * 2.73 + 1.1 );
						vec2 rcen = vec2( 0.25 + 0.5 * pmDpH( rc + 5.3 ), 0.25 + 0.5 * pmDpH( rc + 8.9 ) );
						vec2 rsz = vec2( 0.12 + 0.2 * pmDpH( rc + 2.2 ), 0.1 + 0.22 * pmDpH( rc + 6.6 ) );
						vec2 rd = abs( rf - rcen ) - rsz;
						float warp = ( pmDpVN( vec2( hc * 3.1, pmWp.y * 3.3 ) ) - 0.5 ) * 0.16 + ( pmDpVN( vec2( hc * 9.0, pmWp.y * 9.0 ) ) - 0.5 ) * 0.07 + ( pmDpVN( vec2( hc * 31.0, pmWp.y * 31.0 ) ) - 0.5 ) * 0.02;
						float sd = length( max( rd, 0.0 ) ) + min( max( rd.x, rd.y ), 0.0 ) - 0.08 + warp;
						float fwR = pmWpix / 1.4 + 1e-4;
						float lowZ = 1.0 - smoothstep( 1.4, 2.6, pmWp.y );
						float isP = step( rh, 0.3 * ( 0.4 + 0.6 * lowZ ) ) * inG2 * vert * ( 1.0 - pmWKind ) * min( pmWk.z, 1.0 );
						float pm = ( 1.0 - smoothstep( - fwR, fwR, sd ) ) * isP;
						float rim = ( 1.0 - smoothstep( 0.0, 0.012 + fwR, abs( sd ) ) ) * isP;
						vec3 fresh = rk > 0.45 ? vec3( 1.09, 1.085, 1.06 ) : vec3( 0.945, 0.935, 0.905 );
						float halo = ( 1.0 - smoothstep( 0.0, 0.06, sd ) ) * step( 0.0, sd ) * isP;
						m *= mix( vec3( 1.0 ), fresh, halo * 0.35 );
						m *= mix( vec3( 1.0 ), fresh * ( 0.97 + 0.06 * pmDpVN( vec2( hc * 4.0, pmWp.y * 4.0 ) ) ), pm );
						m *= 1.0 - 0.07 * rim;
						float fz = max( ( 1.0 - smoothstep( 0.85, 1.15, pmWp.y ) ) * smoothstep( 0.5, 0.62, pmWp.y ), step( - 50.0, occH ) * ( 1.0 - smoothstep( 0.05, 0.35, dt ) ) * step( 0.0, dt ) );
						float fn = pmDpVN( vec2( hc * 5.5, pmWp.y * 7.0 ) ) * 0.6 + pmDpVN( vec2( hc * 17.0 + 1.3, pmWp.y * 19.0 ) ) * 0.3 + pmDpVN( vec2( hc * 47.0, pmWp.y * 47.0 ) ) * 0.1;
						float fth = 0.8 - 0.05 * fz;
						float fwF = pmWpix * 8.0 + 1e-4;
						float fMask = fz * inG2 * vert * step( 0.55, pmDpVN( vec2( hc * 0.6 + 9.0, pmWp.y * 0.3 ) ) ) * ( 1.0 - pmWKind ) * min( pmWk.z, 1.0 );
						float flake = smoothstep( fth - fwF, fth + fwF, fn ) * fMask;
						float flLip = smoothstep( fth - 0.035 - fwF, fth - 0.035 + fwF, fn ) * fMask;
						m *= mix( vec3( 1.0 ), vec3( 1.03, 1.03, 1.02 ), clamp( flLip - flake, 0.0, 1.0 ) * 0.8 );
						m = mix( m, m * vec3( 0.84, 0.82, 0.77 ), flake );
					}
					surf.color *= m;
				}
`;

// the capture-program side of ?pmdpwall (capture.js): module source line -> neutral value
export const PM_WALL_CAPTURE = [
  ['diffuseColor.rgb *= 0.91 + 0.1 * b1 + 0.05 * b2;', 'diffuseColor.rgb *= 0.985;'],
  ['float mot = wVN( vec2( hc * 26.0, wp.y * 26.0 ) ) * 0.6 + wVN( vec2( hc * 71.0 + 2.0, wp.y * 71.0 ) ) * 0.4;', 'float mot = 0.0;'],
  ['float ds = under * pres * laneM * fadeL * vert * tex * ( 0.45 + 0.55 * wH( vec2( ci, 7.7 ) ) );', 'float ds = 0.0;'],
  ['float lipU = under * ( 1.0 - smoothstep( 0.02, 0.16 + 0.12 * b1, dt ) ) * vert;', 'float lipU = 0.0;'],
  ['float isP = step( rh, 0.3 * ( 0.4 + 0.6 * lowZ ) ) * inG2 * vert * ( 1.0 - uWKind );', 'float isP = 0.0;'],
  ['float fMask = fz * inG2 * vert * step( 0.55, wVN( vec2( hc * 0.6 + 9.0, wp.y * 0.3 ) ) ) * ( 1.0 - uWKind );', 'float fMask = 0.0;'],
  // v3 curtain: its mean inside the garden (outG inline: it is computed further down in patchPlaster)
  ['float sMask = smoothstep( 0.38, 0.8, sn );', 'float sMask = mix( smoothstep( 0.38, 0.8, sn ), 0.31, 1.0 - smoothstep( 0.5, 3.0, max( abs( wp.x ) - 28.7, abs( wp.z ) - 22.7 ) ) );'],
];

// r7 s3 deperf #8 (?pmdpedge, DEFAULT OFF): the library EDGE block (materials/deperf.js) PER HIT - the rounded / worn arris (bevel normal
// roll, lighter worn edge, chips), the handled band and the concave crease dirt. The crease distances come per vertex from convert.js
// (r7_s3_parity: mlEdge.xyz in the spare halves of si.edgePack stand-ins: A.z.lo, B.z.lo, B.z.hi = convex +d, concave -(d + .001),
// none 60000); RT's screen derivatives become the analytic gradient on the hit triangle (bvh positions), RT's pixel footprint the ray
// footprint. materials.js puts the material's EDGE uniforms into fields that are inert on these stand-ins: emissive.rgb (integers:
// K / C / H quantised, emissiveIntensity 0), iridescenceIor = 2 + tint bits / 2^22 (iridescence 0; the flag), metalness = groundY + 100
// (ptshader 37 gates: metalness 0, translucency 0 on them). Not ported: mlEdge.w (the narrow-member clamp uses the distance sum of an
// opposite convex crease pair instead), the crease mask feeding the grime moss (mlEdgeCav).
export const PM_EDGE_HELPERS = /* glsl */`
	vec3 pmEdgeVtx( usampler2DArray tex, uint i ) { return vec3( unpackHalf2x16( pmAttrFetch( tex, 0, i ).z ).x, unpackHalf2x16( pmAttrFetch( tex, 1, i ).z ) ); }
`;
export const PM_EDGE_GLSL = /* glsl */`
				// r7 s3 deperf #8 (photomode/deperfpt.js PM_EDGE_GLSL): per-hit EDGE on stand-ins materials.js flagged
				if ( material.iridescenceIor > 1.9999 && material.emissiveIntensity == 0.0 ) {
					uint eKq = uint( material.emissive.r + 0.5 ), eCq = uint( material.emissive.g + 0.5 ), eHq = uint( material.emissive.b + 0.5 );
					uint eTq = uint( ( material.iridescenceIor - 2.0 ) * 4194304.0 + 0.5 );
					vec4 eK = vec4( float( eKq & 255u ) * 0.00015, float( ( eKq >> 8 ) & 31u ) * 0.05, float( ( eKq >> 13 ) & 31u ) * 0.05, float( ( eKq >> 18 ) & 31u ) * 0.05 );
					vec4 eC = vec4( float( eCq & 127u ) * 0.0005, 0.4 + float( ( eCq >> 7 ) & 63u ) * 0.01, float( ( eCq >> 13 ) & 31u ) * 0.05, - 0.16 + float( ( eCq >> 18 ) & 63u ) * 0.005 );
					vec4 eH = vec4( float( eHq & 31u ) * 0.05, 0.6 + float( ( eHq >> 5 ) & 63u ) * 0.01, float( ( eHq >> 11 ) & 31u ) * 0.1, float( ( eHq >> 16 ) & 31u ) * 0.01 );
					vec3 eT = 0.8 + vec3( float( eTq & 127u ), float( ( eTq >> 7 ) & 127u ), float( ( eTq >> 14 ) & 127u ) ) * 0.01;
					uvec3 eF = surfaceHit.faceIndices.xyz;
					vec3 eE0 = pmEdgeVtx( attributesArray, eF.x ), eE1 = pmEdgeVtx( attributesArray, eF.y ), eE2 = pmEdgeVtx( attributesArray, eF.z );
					// per crease line: none if a vertex has none; convex / concave from the vertex farthest from the line (a vertex ON the line
					// has an ambiguous sign); d linear over the triangle like RT's varying
					vec3 eNone = max( max( step( 50000.0, eE0 ), step( 50000.0, eE1 ) ), step( 50000.0, eE2 ) );
					vec3 eA0 = abs( eE0 ), eA1 = abs( eE1 ), eA2 = abs( eE2 );
					vec3 eSel = mix( mix( eE2, eE1, step( eA2, eA1 ) ), eE0, step( max( eA1, eA2 ), eA0 ) );
					vec3 eCav = ( 1.0 - eNone ) * ( 1.0 - step( 0.0, eSel ) );
					vec3 eD0 = mix( eE0, - eE0 - 0.001, eCav ), eD1 = mix( eE1, - eE1 - 0.001, eCav ), eD2 = mix( eE2, - eE2 - 0.001, eCav );
					vec3 eB = surfaceHit.barycoord;
					vec3 dd = eB.x * eD0 + eB.y * eD1 + eB.z * eD2;
					vec3 eFar = max( eNone, step( dd, vec3( - 0.004 ) ) );
					dd = mix( max( dd, vec3( 0.0 ) ), vec3( 100.0 ), eFar );
					vec3 dv = mix( dd, vec3( 100.0 ), eCav ), dk = mix( vec3( 100.0 ), dd, eCav );
					float dX = min( min( dv.x, dv.y ), dv.z ), dK = min( min( dk.x, dk.y ), dk.z );
					float eOk = 1.0 - eNone.x * eNone.y * eNone.z;
					// analytic in-plane gradients of the three line distances on the triangle (RT: screen derivatives of dX)
					vec3 eP0 = texelFetch1D( bvh.position, eF.x ).xyz, eP1 = texelFetch1D( bvh.position, eF.y ).xyz, eP2 = texelFetch1D( bvh.position, eF.z ).xyz;
					vec3 eX1 = eP1 - eP0, eX2 = eP2 - eP0, eNt = cross( eX1, eX2 );
					float eNN = max( dot( eNt, eNt ), 1e-20 );
					vec3 eGa = cross( eX2, eNt ) / eNN, eGb = cross( eNt, eX1 ) / eNN;
					vec3 eL1 = eD1 - eD0, eL2 = eD2 - eD0;
					vec3 eGx = eL1.x * eGa + eL2.x * eGb, eGy = eL1.y * eGa + eL2.y * eGb, eGz = eL1.z * eGa + eL2.z * eGb;
					vec3 eG = dv.x <= min( dv.y, dv.z ) ? eGx : ( dv.y <= dv.z ? eGy : eGz );
					float eGL = length( eG );
					float gOk = step( 0.55, eGL ) * step( eGL, 1.6 ) * step( dX, 99.0 );
					// narrow members (RT: mlEdge.w = 2 + the width between two opposite parallel creases): the distance sum of an opposite
					// convex pair
					vec3 eCv = ( 1.0 - eFar ) * ( 1.0 - eCav );
					float eW = 1e3;
					if ( eCv.x * eCv.y > 0.5 && dot( eGx, eGy ) < - 0.9 * length( eGx ) * length( eGy ) ) eW = min( eW, dd.x + dd.y );
					if ( eCv.x * eCv.z > 0.5 && dot( eGx, eGz ) < - 0.9 * length( eGx ) * length( eGz ) ) eW = min( eW, dd.x + dd.z );
					if ( eCv.y * eCv.z > 0.5 && dot( eGy, eGz ) < - 0.9 * length( eGy ) * length( eGz ) ) eW = min( eW, dd.y + dd.z );
					vec3 eWP = ray.origin + ray.direction * surfaceHit.dist;
					vec3 eNg = normalize( surfaceHit.faceNormal * surfaceHit.side );
					float pix = max( surfaceHit.dist * ( state.firstRay ? 6.0e-4 : 3.0e-3 ) / max( abs( dot( ray.direction, eNg ) ), 0.15 ), 1e-5 );
					float yy = eWP.y - ( material.metalness - 100.0 );
					float nA = pmDpN3( eWP * 9.0, 32.0 ), nB = pmDpN3( eWP * 37.0 + 3.1, 64.0 );
					float up = smoothstep( 0.6, 0.9, eNg.y );
					float hand = smoothstep( 0.72, 0.86, yy ) * ( 1.0 - smoothstep( 1.12, 1.32, yy ) );
					float rr = eK.x * ( 0.55 + 0.9 * nA ) * ( 1.0 + eH.z * up ) * ( 1.0 + 0.6 * eH.x * hand );
					rr = min( rr, 0.28 * max( eW, 0.002 ) );
					float aa = smoothstep( 0.7, 2.4, rr / pix ) * eOk;
					vec3 col = surf.color;
					float rgh = sqrt( max( surf.roughness, 0.0 ) );
					vec3 eN = surf.normal;
					bool eBent = false;
					// bevel: the shading normal rolls over the convex arris
					float t = clamp( 1.0 - dX / max( rr, 1e-5 ), 0.0, 1.0 );
					float s = 0.72 * pow( t, 1.4 ) * eK.y * aa * gOk;
					if ( s > 0.001 ) {
						vec3 eV = - eG / max( eGL, 1e-5 );
						eV = normalize( eV - eN * dot( eV, eN ) + vec3( 1e-6 ) );
						eN = normalize( eN * sqrt( max( 1.0 - s * s, 0.0 ) ) + eV * s ); eBent = true;
					}
					// worn arris + chips (convex), fading out by footprint
					float wb = ( 1.0 - smoothstep( 0.0, rr * ( 1.1 + 1.4 * nB ), dX ) ) * eOk;
					float wa = wb * smoothstep( 0.25, 0.65, nA * 0.6 + nB * 0.4 ) * eK.z * smoothstep( 0.3, 1.2, rr / pix );
					col = mix( col, col * eT, clamp( wa, 0.0, 1.0 ) );
					rgh = clamp( rgh + eC.w * wa, 0.03, 1.0 );
					float cn = pmDpN3( eWP * 61.0 + 7.7, 64.0 );
					float chip = smoothstep( 0.66, 0.74, cn + ( 1.0 - clamp( dX / ( rr * 2.2 ), 0.0, 1.0 ) ) * 0.42 - 0.3 ) * step( dX, rr * 2.2 ) * eK.w * aa;
					if ( chip > 0.001 ) {
						col *= mix( 1.0, 1.08 - 0.22 * step( 0.5, nB ), chip );
						rgh = mix( rgh, min( 1.0, rgh + 0.18 ), chip );
						vec3 cj = vec3( cn, nB, fract( cn * 7.13 + nA * 3.7 ) ) - 0.5;
						eN = normalize( eN + cj * 0.9 * chip ); eBent = true;
					}
					// handled band: polished + darker (grease) convex edges at hand height
					float hb = clamp( hand * wb * eH.x, 0.0, 1.0 );
					rgh = mix( rgh, rgh * 0.62, hb );
					col *= mix( 1.0, eH.y, hb );
					// concave creases: dirt / dust build-up
					float cr = eC.x * ( 0.45 + 1.1 * nA );
					float cv = ( 1.0 - smoothstep( 0.0, cr, dK ) ) * eOk * ( 0.55 + 0.45 * smoothstep( 0.3, 0.7, nB ) );
					cv *= smoothstep( 0.2, 1.0, cr / pix );
					col *= mix( 1.0, eC.y, clamp( cv * eC.z, 0.0, 1.0 ) );
					rgh = min( 1.0, rgh + eH.w * cv * eC.z );
					surf.color = col;
					surf.roughness = rgh * rgh;
					surf.filteredRoughness = applyFilteredGlossy( surf.roughness, state.accumulatedRoughness );
					if ( eBent && dot( eN, eNg ) > 0.05 ) { surf.normal = eN; surf.normalBasis = getBasisFromNormal( surf.normal ); surf.normalInvBasis = inverse( surf.normalBasis ); }
				}
`;
