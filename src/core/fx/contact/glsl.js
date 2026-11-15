// GLSL for the `contact` FX: deferred PCSS shadow resolve (sun/moon + lamp cube maps, comparison samplers only)
// and screen-space contact shadows.
//
// Frame flow: prepass (depth + normals) -> afterPrepass: contact trace + blur -> RESOLVE passes evaluate PCSS for
// the sun/moon (and the lit shadow-casting lamps) once per PIXEL of the prepass surface and store it, x contact,
// in the atlas -> the beauty pass (MSAA, overdraw) only fetches it. A fragment that is not the prepass surface
// (alpha-tested foliage, glass, reflections, an MSAA edge sample without a matching neighbour) evaluates the shadow
// itself: an array-free PCSS for the sun/moon (beauty pass only), a 5-tap receiver-plane PCF for lamps.
// (Forward PCSS in the beauty pass cost 4-6 ms at 1440p — overdraw x 4xMSAA x register pressure; deferred ~0.5 ms.)
//
// Texture-unit budget: ANGLE/D3D11 allows 16 fragment samplers and many scene materials already use
// 15-16 (4 point shadow cubes, LTC, DFG, IBL, rain/sky/reflection maps, PBR maps; +1 gi, +1 ssr). The
// patched materials therefore stay sampler-neutral:
//   - dfgLUT (16x16) is read from the atlas (exact: same bilinear + clamp-to-edge)   -1 unit
//   + fxAtlas: masks + ltc_1 | ltc_2 | dfg                                            +1 unit
//     (NOT a constant array: a dynamically indexed 256-entry GLSL const array costs ~20 ms/frame at 1440p
//      through ANGLE/HLSL — measured 2026-10-08)
//     (-2 more while RectArea portals exist, i.e. without the gi FX)
// All chunk changes are guarded by `#ifdef FX_CS`, defined only by this feature's material patch,
// so unpatched materials (and the whole app without ?fx=contact) compile three's stock code.
//
// Robustness: other patches may INLINE the light loop instead of using `#include` (hall_frame expands
// lights_fragment_begin with its roof gate, the gi FX inlines a copy of the chunk it snapshotted before
// this feature installed its edits). transformLoop() is therefore idempotent and is applied both to the
// global ShaderChunk (install) and, per material, to whatever the earlier patches inlined (patchSource).
import * as THREE from 'three';

// declarations prepended to every patched fragment shader (the chunks below reference them)
//   fxShA   : x tan(light angular radius), y max blocker distance (m), z light depth range far-near (m), w 1 = PCSS on
//   fxShB   : xy shadow frustum width/height (m), zw 1 / map size
//   fxShC   : x constant bias (m), y slope bias (texels of receiver slope), z max receiver slope, w noise frame
//   fxAtlas : RGBA float atlas, width max( mask width W, 144 ), height 2 H + 64:
//             rows [0, H)      mask A: r = sun/moon visibility (PCSS x contact, before shadow intensity),
//                                      g = view depth of the prepass surface, b / a = contact toward lamp slot 0 / 1
//             rows [H, 2H)     mask B: visibility of point shadow 0..3 (three's point-shadow order, PCSS)
//             rows [2H, 2H+64) x [0,128) LTC tables ltc_1 | ltc_2, x [128,144) x 16 rows: the DFG table (rg)
//   fxCsP   : xy mask size W, H (px), z 1 = masks valid for this render (main beauty pass only)
//   fxCsL0/1: lamp contact slots: xyz lamp position (view space, this frame), w fade weight (0 = slot unused)
//   fxPtPos : columns 0..3 = view position of the lamp whose shadow was resolved into mask B channel i, w 1 = valid
//   fxPtP   : y 1 = mask B valid this frame
export const FRAG_DECL = /* glsl */`
#define FX_CS 1
uniform vec4 fxShA;
uniform vec4 fxShB;
uniform vec4 fxShC;
uniform sampler2D fxAtlas;
uniform vec4 fxCsP;
uniform vec4 fxCsL0;
uniform vec4 fxCsL1;
uniform mat4 fxPtPos;
uniform vec4 fxPtP;
uniform vec4 fxPtDbg;   // debug (?fxcontact=vis|vispt#): w > 0.5 shows point shadow #z instead of the sun / moon term, y > 0.5 shows three's stock kernel
#ifdef FX_CS_DEBUG
float fxDbg = 1.0;
float fxDbgPt = 1.0;
#endif
vec2 fxAtlasSize() { return vec2( max( fxCsP.x, 144.0 ), 2.0 * fxCsP.y + 64.0 ); }
// DFG: texture2D( dfgLUT, uv ).rg on the 16x16 table (LinearFilter, ClampToEdge) == bilinear fetch in the atlas
// with the texel-space coordinate clamped to the outer texel centres
vec2 fxDFG( vec2 uv ) {
	vec2 t = clamp( uv * 16.0, 0.5, 15.5 );
	return texture( fxAtlas, ( vec2( 128.0, 2.0 * fxCsP.y ) + t ) / fxAtlasSize() ).rg;
}
#define FX_DFG( uv ) fxDFG( uv )
// ltc_1 | ltc_2 live side by side in the atlas, above the masks
vec4 fxLTC( vec2 uv, float xo ) {
	return texture( fxAtlas, vec2( uv.x * 64.0 + xo, uv.y * 64.0 + 2.0 * fxCsP.y ) / fxAtlasSize() );
}
#define FX_LTC1( uv ) fxLTC( uv, 0.0 )
#define FX_LTC2( uv ) fxLTC( uv, 64.0 )
`;

// ---------------------------------------------------------------------------------------------- shared shadow code
// Directional PCSS (orthographic sun/moon map), stock comparison sampler only, no arrays (register pressure):
//  * a texel at lateral offset r can only occlude part of the light disc if its blocker lies at least
//    (r - rMin) / tan(angular radius) above the receiver -> each search tap is a hardware compare against
//    that cone-limited reference depth (blocked fraction w, bilinear 2x2 PCF per tap)
//  * fully lit / fully covered search -> early out (most pixels: FX_CS_NB compares)
//  * otherwise the blocker distance of every blocked tap is found by bisection in log distance (each step
//    one compare), weighted mean -> penumbra radius = mean distance * tan(angular radius)
//  * filter: hardware-compare PCF taps on a Vogel disc of that radius, on the receiver plane
// needs: fxShA, fxShB, fxShC, PI2, vogelDiskSample
export const DIR_FNS = /* glsl */`
	#ifndef FX_CS_NB
		#define FX_CS_NB 16
	#endif
	#ifndef FX_CS_NS
		#define FX_CS_NS 3
	#endif
	#ifndef FX_CS_NF
		#define FX_CS_NF 32
	#endif
	float fxIGN( vec2 p ) { return fract( 52.9829189 * fract( dot( p, vec2( 0.06711056, 0.00583715 ) ) ) ); }
	// receiver plane (metres of light depth per metre lateral, along the map's u / v) from the screen derivatives
	// of the projected shadow coordinate (forward path)
	vec2 fxPlaneFromDerivs( vec3 ddx, vec3 ddy ) {
		float det = ddx.x * ddy.y - ddx.y * ddy.x;
		vec2 g = abs( det ) > 1e-20 ? vec2( ddy.y * ddx.z - ddx.y * ddy.z, ddx.x * ddy.z - ddy.x * ddx.z ) / det : vec2( 0.0 );
		return g * fxShA.z / fxShB.xy;
	}
	// one search tap i: offset o (m) on the map plane and its cone-limited minimum blocker distance L (m)
	void fxTap( int i, float phi, float rMin, float lr, float tanA, out vec2 o, out float L ) {
		float r = i == 0 ? 0.0 : rMin * exp2( lr * ( float( i ) - 0.5 ) / float( FX_CS_NB - 1 ) );
		float th = float( i ) * 2.399963229728653 + phi;
		o = vec2( cos( th ), sin( th ) ) * r;
		L = max( r - rMin, 0.0 ) / tanA;
	}
	float fxPCSS( sampler2DShadow sm, vec3 c, vec2 gm ) {
		vec2 F = fxShB.xy;
		float R = fxShA.z;
		vec2 texM = F * fxShB.zw;
		float tex = max( texM.x, texM.y );
		float tanA = fxShA.x;
		float dMax = fxShA.y;
		float slp = length( gm );
		if ( slp > fxShC.z ) { gm *= fxShC.z / slp; slp = fxShC.z; }
		float bias = fxShC.x + fxShC.y * slp * tex;
		float zr = c.z * R - bias;                            // biased receiver depth (m from the near plane)
		float phi = fxIGN( gl_FragCoord.xy + fxShC.w * 5.588238 ) * PI2;
		float rMin = tex * 0.75;
		float rMax = max( dMax * tanA, rMin * 2.0 );
		float lr = log2( rMax / rMin );
		vec2 o; float L;
		// ---- blocker search: tap 0 is the receiver itself, then log-spaced radii rMin .. rMax
		float wSum = 0.0;
		for ( int i = 0; i < FX_CS_NB; i ++ ) {
			fxTap( i, phi, rMin, lr, tanA, o, L );
			wSum += 1.0 - textureLod( sm, vec3( c.xy + o / F, ( zr + dot( gm, o ) - L ) / R ), 0.0 );
		}
		if ( wSum < 1e-3 ) return 1.0;
		if ( wSum > float( FX_CS_NB ) - 1e-3 ) return 0.0;
		// ---- blocker distance per blocked tap (log bisection between its cone limit and dMax)
		float dSum = 0.0, wB = 0.0;
		float lHi0 = log2( dMax );
		for ( int i = 0; i < FX_CS_NB; i ++ ) {
			fxTap( i, phi, rMin, lr, tanA, o, L );
			vec2 uv = c.xy + o / F;
			float zo = zr + dot( gm, o );
			float w = 1.0 - textureLod( sm, vec3( uv, ( zo - L ) / R ), 0.0 );
			if ( w < 1e-3 ) continue;
			float lo = log2( max( L, 0.01 ) ), hi = lHi0;
			for ( int k = 0; k < FX_CS_NS; k ++ ) {
				float m = 0.5 * ( lo + hi );
				float b = 1.0 - textureLod( sm, vec3( uv, ( zo - exp2( m ) ) / R ), 0.0 );
				if ( b > 0.5 ) lo = m; else hi = m;
			}
			dSum += w * exp2( 0.5 * ( lo + hi ) ); wB += w;
		}
		float pen = max( dSum / max( wB, 1e-3 ) * tanA, rMin );
		// ---- filter (tap count follows the penumbra size: contact-scale penumbrae of a few texels are fully
		//      resolved by a dozen bilinear compares, wide ones get FX_CS_NF)
		int nf = int( clamp( pen / tex * 4.0, 12.0, float( FX_CS_NF ) ) );
		float s = 0.0;
		for ( int i = 0; i < FX_CS_NF; i ++ ) {
			if ( i >= nf ) break;
			vec2 q = vogelDiskSample( i, nf, phi ) * pen;
			s += textureLod( sm, vec3( c.xy + q / F, ( zr + dot( gm, q ) ) / R ), 0.0 );
		}
		return s / float( nf );
	}
	// stock-equivalent PCF (three's Vogel/IGN kernel, explicit LOD): PCSS off, and scene renders other than the beauty pass
	float fxPCF( sampler2DShadow sm, vec3 c, float radiusTexels, float bias, vec2 mapSize ) {
		vec2 r = radiusTexels / mapSize;
		float phi = fxIGN( gl_FragCoord.xy ) * PI2;
		float s = 0.0;
		for ( int i = 0; i < 5; i ++ ) s += textureLod( sm, vec3( c.xy + vogelDiskSample( i, 5, phi ) * r, c.z + bias ), 0.0 );
		return s * 0.2;
	}
`;

// Point (cube) shadows: helpers + a 5-tap receiver-plane PCF (forward fallback)
// needs: fxShC, PI2, vogelDiskSample
export const PT_LITE_FNS = /* glsl */`
	float fxMax3( vec3 v ) { return max( max( v.x, v.y ), v.z ); }
	// explicit LOD 0 for the cube compare (implicit derivatives are undefined in divergent loops;
	// GLSL ES 3.0 has no textureLod for samplerCubeShadow, textureGrad with zero gradients is the equivalent)
	float fxCubeCmp( samplerCubeShadow sm, vec4 c ) { return textureGrad( sm, c, vec3( 0.0 ), vec3( 0.0 ) ); }
	// face-axis distance -> stored cube depth (perspective, three's convention)
	float fxPtDepth( float z, float n, float f ) { return f * ( z - n ) / ( z * ( f - n ) ); }
	// shared setup: p = light -> fragment (world, normal-biased), pn = receiver plane normal (any sign)
	// -> w, dist, plane (pn facing the light, pd), bias, tangent frame
	struct FxPt { vec3 w; float dist; vec3 pn; float pd; float biasM; vec3 tg; vec3 bt; float texA; };
	FxPt fxPtSetup( vec3 p, vec3 pn, float mapSize ) {
		FxPt s;
		s.dist = length( p );
		s.w = p / s.dist;
		s.pn = dot( pn, pn ) > 1e-24 ? normalize( pn ) : - s.w;
		if ( dot( s.pn, s.w ) > 0.0 ) s.pn = - s.pn;                // plane normal facing the light
		s.pd = dot( s.pn, p );                                        // receiver plane: dot( pn, x ) = pd ( < 0 )
		float cosI = max( - dot( s.pn, s.w ), 0.05 );
		s.texA = 2.0 / mapSize;                                       // angle of one texel at a face centre
		s.biasM = 0.004 + 0.003 * s.dist + 1.5 * s.dist * s.texA * sqrt( 1.0 - cosI * cosI ) / cosI;
		vec3 aw = abs( s.w );
		s.tg = normalize( cross( s.w, aw.x > aw.z ? vec3( 0.0, 1.0, 0.0 ) : vec3( 1.0, 0.0, 0.0 ) ) );
		s.bt = cross( s.w, s.tg );
		return s;
	}
	// distance along direction d (from the light) to the receiver plane, minus the bias
	float fxPtPlaneT( FxPt s, vec3 d ) { return min( s.pd / min( dot( s.pn, d ), - 0.02 ), s.dist * 4.0 ) - s.biasM; }
	float fxPointPCF( samplerCubeShadow sm, float n, float f, float mapSize, float radiusTexels, vec3 p, vec3 pn ) {
		float zr = fxMax3( abs( p ) );
		if ( zr > f || zr < n ) return 1.0;
		FxPt s = fxPtSetup( p, pn, mapSize );
		float phi = fxIGN( gl_FragCoord.xy + fxShC.w * 5.588238 ) * PI2;
		float s0 = 0.0;
		for ( int i = 0; i < 5; i ++ ) {
			vec2 o = vogelDiskSample( i, 5, phi ) * radiusTexels * s.texA * 0.5;
			vec3 d = normalize( s.w + s.tg * o.x + s.bt * o.y );
			s0 += fxCubeCmp( sm, vec4( d, fxPtDepth( fxMax3( abs( d ) ) * fxPtPlaneT( s, d ), n, f ) ) );
		}
		return s0 * 0.2;
	}
`;

// Contact-hardening soft shadows for the lamp cube maps (resolve pass only), comparison sampler only.
// Light = sphere of radius R (m): a lantern's glowing silk / paper shade, a flame. Angles are measured
// at the light. A blocker at distance db (from the light) seen at angular offset a from the receiver
// direction can occlude part of the source only if db <= R dr / ( a dr + R ) (cone test per tap);
// blocker distance by log bisection; penumbra angle = R ( dr - db ) / ( db dr ); per-tap reference
// depth = the receiver PLANE intersected with that tap direction (no acne under wide kernels, no
// peter-panning from the stock perspective-depth bias).
// Two blocker layers, split at dS (a quarter of the way to the receiver): the luminaire's own parts and anything
// near the lamp (wide, soft penumbrae) vs the scene occluders nearer the receiver (contact-hardened). One mean
// blocker distance for both would let a lantern's bottom plate or tassels wash out every chair shadow in the room.
// Each layer gets its own blocker distance, penumbra and filter; V = Vnear x (far-clear fraction of the taps the
// near layer leaves open), and where the receiver's own direction is near-covered (far blockers hidden behind it
// in the single-layer map) the near filter's taps are tested all the way to the receiver plane.
export const PT_FNS = /* glsl */`
	#ifndef FX_PT_NB
		#define FX_PT_NB 8
	#endif
	#ifndef FX_PT_NS
		#define FX_PT_NS 3
	#endif
	#ifndef FX_PT_NF
		#define FX_PT_NF 24
	#endif
	// search tap i: direction d, cone limit (radial distance) dc
	void fxPtTap( FxPt s, int i, float phi, float aMin, float la, float R, out vec3 d, out float dc ) {
		float a = i == 0 ? 0.0 : aMin * exp2( la * ( float( i ) - 0.5 ) / float( FX_PT_NB - 1 ) );
		float th = float( i ) * 2.399963229728653 + phi;
		d = normalize( s.w + ( s.tg * cos( th ) + s.bt * sin( th ) ) * a );
		dc = min( R * s.dist / ( a * s.dist + R ), fxPtPlaneT( s, d ) );
	}
	float fxPointPCSS( samplerCubeShadow sm, float n, float f, float mapSize, vec3 p, float R, vec3 pn ) {
		float zr = fxMax3( abs( p ) );
		if ( zr > f || zr < n ) return 1.0;
		FxPt s = fxPtSetup( p, pn, mapSize );
		float phi = fxIGN( gl_FragCoord.xy + fxShC.w * 5.588238 ) * PI2;
		float dist = s.dist;
		float dLo = max( n * 1.05, 0.02 );
		float dS = max( 0.25 * dist, dLo * 1.5 );
		float aMin = 0.75 * s.texA;
		float aMax = clamp( R * ( dist - dLo ) / ( dLo * dist ), aMin * 2.0, 0.35 );
		float la = log2( aMax / aMin );
		vec3 d; float dc;
		// ---- blocker search: tap 0 = the receiver direction, then log-spaced angles aMin .. aMax
		float wN = 0.0, wF = 0.0, c0 = 1.0;
		for ( int i = 0; i < FX_PT_NB; i ++ ) {
			fxPtTap( s, i, phi, aMin, la, R, d, dc );
			float m3 = fxMax3( abs( d ) );
			float cS = fxCubeCmp( sm, vec4( d, fxPtDepth( m3 * min( dS, dc ), n, f ) ) );   // 1: nothing nearer
			if ( i == 0 ) c0 = cS;
			wN += 1.0 - cS;
			wF += dc > dS ? max( cS - fxCubeCmp( sm, vec4( d, fxPtDepth( m3 * dc, n, f ) ) ), 0.0 ) : 0.0;
		}
		if ( wN + wF < 1e-3 ) return 1.0;
		if ( wN + wF > float( FX_PT_NB ) - 1e-3 ) return 0.0;
		// ---- blocker distance per blocked tap and layer (log bisection)
		float dN = 0.0, dF = 0.0, wN2 = 0.0, wF2 = 0.0;
		for ( int i = 0; i < FX_PT_NB; i ++ ) {
			fxPtTap( s, i, phi, aMin, la, R, d, dc );
			float m3 = fxMax3( abs( d ) );
			float cS = fxCubeCmp( sm, vec4( d, fxPtDepth( m3 * min( dS, dc ), n, f ) ) );
			float nT = 1.0 - cS;
			float fT = dc > dS ? max( cS - fxCubeCmp( sm, vec4( d, fxPtDepth( m3 * dc, n, f ) ) ), 0.0 ) : 0.0;
			if ( nT > 1e-3 ) {
				float lo = log2( dLo ), hi = log2( max( min( dS, dc ), dLo * 1.01 ) );
				for ( int k = 0; k < FX_PT_NS; k ++ ) {
					float m = 0.5 * ( lo + hi );
					if ( fxCubeCmp( sm, vec4( d, fxPtDepth( m3 * exp2( m ), n, f ) ) ) < 0.5 ) hi = m; else lo = m;
				}
				dN += nT * exp2( 0.5 * ( lo + hi ) ); wN2 += nT;
			}
			if ( fT > 1e-3 ) {
				float lo = log2( dS ), hi = log2( max( dc, dS * 1.01 ) );
				for ( int k = 0; k < FX_PT_NS; k ++ ) {
					float m = 0.5 * ( lo + hi );
					float b = cS - fxCubeCmp( sm, vec4( d, fxPtDepth( m3 * exp2( m ), n, f ) ) );
					if ( b > 0.5 * cS ) hi = m; else lo = m;              // blocker in ( dS, exp2( m ) )
				}
				dF += fT * exp2( 0.5 * ( lo + hi ) ); wF2 += fT;
			}
		}
		// ---- filters on the receiver plane
		float vN = 1.0, vF = 1.0, vNall = 1.0, aF = 1.0;
		if ( wN2 > 1e-3 ) {
			float db = dN / wN2;
			float pen = clamp( R * max( dist - db, 0.0 ) / ( db * dist ), aMin, 0.35 );
			float sum = 0.0, sumAll = 0.0;
			int nf = int( clamp( pen / s.texA * 2.0, 6.0, float( FX_PT_NF / 2 ) ) );
			for ( int i = 0; i < FX_PT_NF / 2; i ++ ) {
				if ( i >= nf ) break;
				vec2 o = vogelDiskSample( i, nf, phi ) * pen;
				vec3 q = normalize( s.w + s.tg * o.x + s.bt * o.y );
				float m3 = fxMax3( abs( q ) ), pT = fxPtPlaneT( s, q );
				sum += fxCubeCmp( sm, vec4( q, fxPtDepth( m3 * min( dS, pT ), n, f ) ) );
				sumAll += fxCubeCmp( sm, vec4( q, fxPtDepth( m3 * pT, n, f ) ) );
			}
			vN = sum / float( nf );
			vNall = sumAll / float( nf );
		}
		// far layer: of the taps NOT already covered by a near blocker (A), the fraction that also clears the far
		// occluders (B): V = Vnear * B / A (a plain product Vnear x Vfar counts near-covered taps as lit twice and
		// lets a near penumbra glow through a far wall). No near-open taps in the far kernel -> Vall decides.
		if ( wF2 > 1e-3 ) {
			float db = dF / wF2;
			float pen = clamp( R * max( dist - db, 0.0 ) / ( db * dist ), aMin, 0.35 );
			float sA = 0.0, sB = 0.0;
			int nf = int( clamp( pen / s.texA * 4.0, 8.0, float( FX_PT_NF ) ) );
			for ( int i = 0; i < FX_PT_NF; i ++ ) {
				if ( i >= nf ) break;
				vec2 o = vogelDiskSample( i, nf, phi + 1.3 ) * pen;
				vec3 q = normalize( s.w + s.tg * o.x + s.bt * o.y );
				float m3 = fxMax3( abs( q ) ), pT = fxPtPlaneT( s, q );
				float a = fxCubeCmp( sm, vec4( q, fxPtDepth( m3 * min( dS, pT ), n, f ) ) );
				sA += a;
				sB += min( a, fxCubeCmp( sm, vec4( q, fxPtDepth( m3 * pT, n, f ) ) ) );
			}
			aF = sA / float( nf );
			vF = sB / max( sA, 1e-3 );
		}
		// The map stores only the FIRST surface from the lamp: where the receiver's own direction is covered by a
		// near blocker (c0 -> 0), anything farther along it (the wall panel between an oil lamp and the porch floor,
		// behind the books next to the lamp) is invisible to the far-layer search, and Vnear x 1 would let the near
		// blocker's soft penumbra glow through the solid wall. There the near filter's own taps decide, tested all
		// the way to the receiver plane (far blockers then share the near kernel — only inside a near shadow).
		float v = mix( vNall, mix( vNall, vN * vF, smoothstep( 0.0, 0.15, aF ) ), c0 );
		return v;
	}
`;

// ---------------------------------------------------------------------------------------------- material side
export const SHADOW_PARS = /* glsl */`
#ifdef FX_CS
	// The resolved masks at this fragment. ok = this fragment IS the prepass surface of its pixel (or, for an MSAA
	// edge sample, of a neighbouring pixel: the surface that owns the sample usually owns a pixel next to it);
	// matched by view depth, predicted from this fragment's own depth slope for the neighbours.
	struct FxCsM { vec4 a; vec4 b; bool ok; };
	FxCsM fxCsFetch( vec3 viewPos ) {
		FxCsM r; r.a = vec4( 1.0 ); r.b = vec4( 1.0 ); r.ok = false;
		float z = - viewPos.z;
		float dzx = dFdx( z ), dzy = dFdy( z );               // (uniform control flow: before any branch)
		#ifndef FX_CS_NOCONTACT
		if ( fxCsP.z > 0.5 ) {
			ivec2 px = ivec2( gl_FragCoord.xy );
			ivec2 lim = ivec2( fxCsP.xy ) - 1;
			if ( px.x <= lim.x && px.y <= lim.y ) {
				float tol = 0.0015 + 0.0015 * z;
				vec4 m = texelFetch( fxAtlas, px, 0 );
				float e = abs( m.g - z );
				ivec2 best = px;
				if ( e > tol ) {
					for ( int k = 0; k < 9; k ++ ) {
						if ( k == 4 ) continue;
						ivec2 o = ivec2( k - 3 * ( k / 3 ) - 1, k / 3 - 1 );
						ivec2 q = clamp( px + o, ivec2( 0 ), lim );
						vec4 mq = texelFetch( fxAtlas, q, 0 );
						float eq = abs( mq.g - ( z + dzx * float( o.x ) + dzy * float( o.y ) ) );
						if ( eq < e ) { e = eq; best = q; m = mq; }
					}
				}
				if ( e <= tol + 0.25 * ( abs( dzx ) + abs( dzy ) ) ) {
					r.a = m; r.ok = true;
					if ( fxPtP.y > 0.5 ) r.b = texelFetch( fxAtlas, best + ivec2( 0, int( fxCsP.y ) ), 0 );
				}
			}
		}
		#endif
		return r;
	}
	// lamp contact for the point light at view position lp (matched against the two lamp slots)
	float fxLampContact( vec3 lp, FxCsM m ) {
		if ( ! m.ok ) return 1.0;
		vec3 d0 = lp - fxCsL0.xyz, d1 = lp - fxCsL1.xyz;
		if ( fxCsL0.w > 0.0 && dot( d0, d0 ) < 1e-4 ) return mix( 1.0, m.a.b, fxCsL0.w );
		if ( fxCsL1.w > 0.0 && dot( d1, d1 ) < 1e-4 ) return mix( 1.0, m.a.a, fxCsL1.w );
		return 1.0;
	}
#endif

// The material carries NO shadow-filter code of its own beyond three's stock kernels: compiled-in (even unexecuted)
// PCSS loops cost 1.5-5 ms in the 1440p beauty pass through register pressure alone (measured 2026-10-09).
#if defined( FX_CS ) && defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0 && defined( SHADOWMAP_TYPE_PCF ) && ! defined( FX_CS_X_DIR )
	#define FX_CS_PCSS 1
#endif
// stock call under another name: the transformed chunk's fallback branch must not match the stock anchor again
#define fxStockShadow getShadow
#if defined( FX_CS ) && defined( USE_SHADOWMAP ) && NUM_POINT_LIGHT_SHADOWS > 0 && defined( SHADOWMAP_TYPE_PCF ) && ! defined( FX_CS_X_PT )
	#define FX_CS_PCSS_PT 1
#endif
#define fxStockPointShadow getPointShadow
`;

// ---------------------------------------------------------------------------------------------- chunk transforms
const R_INC = /IncidentLight\s+directLight\s*;/;
const R_POINT = /getPointLightInfo\s*\(\s*pointLight\s*,\s*geometryPosition\s*,\s*directLight\s*\)\s*;/;
const R_DIR = /directLight\.color\s*\*=\s*\(\s*directLight\.visible\s*&&\s*receiveShadow\s*\)\s*\?\s*getShadow\s*\(\s*directionalShadowMap\s*\[\s*i\s*\]\s*,\s*directionalLightShadow\.shadowMapSize\s*,\s*([^;]*?)\s*,\s*directionalLightShadow\.shadowBias\s*,\s*directionalLightShadow\.shadowRadius\s*,\s*vDirectionalShadowCoord\s*\[\s*i\s*\]\s*\)\s*:\s*1\.0\s*;/g;
const R_PT = /directLight\.color\s*\*=\s*\(\s*directLight\.visible\s*&&\s*receiveShadow\s*\)\s*\?\s*getPointShadow\s*\(\s*pointShadowMap\s*\[\s*i\s*\]\s*,\s*pointLightShadow\.shadowMapSize\s*,\s*([^;]*?)\s*,\s*pointLightShadow\.shadowBias\s*,\s*pointLightShadow\.shadowRadius\s*,\s*vPointShadowCoord\s*\[\s*i\s*\]\s*,\s*pointLightShadow\.shadowCameraNear\s*,\s*pointLightShadow\.shadowCameraFar\s*\)\s*:\s*1\.0\s*;/g;
const R_DFG = /texture(?:2D)?\s*\(\s*dfgLUT\s*,\s*(vec2\s*\([^()]*\))\s*\)\s*\.rg/g;
const R_LTC = /texture(?:2D)?\s*\(\s*ltc_([12])\s*,\s*([A-Za-z_]\w*)\s*\)/g;

const INC_ADD = `
#ifdef FX_CS
	FxCsM fxCsM = fxCsFetch( geometryPosition );
#endif
`;
// (hall_frame splices its roof gate onto the call text itself: the call stays verbatim, code goes after it)
const POINT_ADD = `
		#ifdef FX_CS
		directLight.color *= fxLampContact( pointLight.position, fxCsM );
		#endif`;
// resolved mask where this fragment is the prepass surface, three's stock kernel otherwise (foliage, glass,
// reflections, unmatched MSAA edge samples)
// (the intensity expression is declared once, followed by a comma: later text patches that rewrite the stock
//  argument `directionalLightShadow.shadowIntensity,` — the gi FX darkens closed-sky areas that way — then apply
//  to the masked AND the fallback branch alike)
const dirBlock = (I) => `
		#if defined( FX_CS_PCSS )
		{ float fxDirS = 1.0;
		  float fxDirI = ${I}, fxDirPad = 0.0;
		  if ( directLight.visible && receiveShadow ) {
		    fxDirS = fxCsM.ok ? mix( 1.0, fxCsM.a.r, fxDirI ) : fxStockShadow( directionalShadowMap[ i ], directionalLightShadow.shadowMapSize, fxDirI, directionalLightShadow.shadowBias, directionalLightShadow.shadowRadius, vDirectionalShadowCoord[ i ] );
		    #ifdef FX_CS_DEBUG
		    fxDbg = ( fxCsM.ok && fxPtDbg.y < 0.5 ? fxCsM.a.r : fxStockShadow( directionalShadowMap[ i ], directionalLightShadow.shadowMapSize, 1.0, directionalLightShadow.shadowBias, directionalLightShadow.shadowRadius, vDirectionalShadowCoord[ i ] ) ) * saturate( dot( geometryNormal, directLight.direction ) * 1.5 );
		    #endif
		  }
		  directLight.color *= fxDirS;
		}
		#else
		directLight.color *= ( directLight.visible && receiveShadow ) ? fxStockShadow( directionalShadowMap[ i ], directionalLightShadow.shadowMapSize, ${I}, directionalLightShadow.shadowBias, directionalLightShadow.shadowRadius, vDirectionalShadowCoord[ i ] ) : 1.0;
		#endif
`;

// mask B channel i holds point shadow i when it was resolved for exactly this lamp (position check)
const ptBlock = (I) => `
		#if defined( FX_CS_PCSS_PT ) && UNROLLED_LOOP_INDEX < 4
		{ float fxPtS = 1.0;
		  if ( directLight.visible && receiveShadow ) {
		    vec4 fxPp = fxPtPos[ i ];
		    vec3 fxDl = pointLight.position - fxPp.xyz;
		    bool fxPtOk = fxCsM.ok && fxPp.w > 0.5 && dot( fxDl, fxDl ) < 1e-4;
		    fxPtS = fxPtOk ? mix( 1.0, fxCsM.b[ i ], ${I} ) : fxStockPointShadow( pointShadowMap[ i ], pointLightShadow.shadowMapSize, ${I}, pointLightShadow.shadowBias, pointLightShadow.shadowRadius, vPointShadowCoord[ i ], pointLightShadow.shadowCameraNear, pointLightShadow.shadowCameraFar );
		    #ifdef FX_CS_DEBUG
		    if ( abs( fxPtDbg.z - float( UNROLLED_LOOP_INDEX ) ) < 0.5 ) fxDbgPt = ( fxPtOk && fxPtDbg.y < 0.5 ? fxCsM.b[ i ] : fxStockPointShadow( pointShadowMap[ i ], pointLightShadow.shadowMapSize, 1.0, pointLightShadow.shadowBias, pointLightShadow.shadowRadius, vPointShadowCoord[ i ], pointLightShadow.shadowCameraNear, pointLightShadow.shadowCameraFar ) ) * saturate( dot( geometryNormal, directLight.direction ) * 1.5 );
		    #endif
		  }
		  directLight.color *= fxPtS;
		}
		#else
		directLight.color *= ( directLight.visible && receiveShadow ) ? fxStockPointShadow( pointShadowMap[ i ], pointLightShadow.shadowMapSize, ${I}, pointLightShadow.shadowBias, pointLightShadow.shadowRadius, vPointShadowCoord[ i ], pointLightShadow.shadowCameraNear, pointLightShadow.shadowCameraFar ) : 1.0;
		#endif
`;

/**
 * Light-loop / BRDF text transform (global chunk or an inlined copy inside a material's source).
 * Idempotent: already-transformed text is left alone. Returns { s, n: {inc, point, dir, dfg, ltc} }.
 */
export function transformLoop(s) {
  const n = { inc: 0, point: 0, dir: 0, pt: 0, dfg: 0, ltc: 0 };
  if (!s.includes('fxCsFetch( geometryPosition )')) s = s.replace(R_INC, (m) => { n.inc++; return m + INC_ADD; });
  if (!s.includes('fxLampContact( pointLight.position')) s = s.replace(R_POINT, (m) => { n.point++; return m + POINT_ADD; });
  s = s.replace(R_DIR, (m, I) => { n.dir++; return dirBlock(I.trim()); });
  s = s.replace(R_PT, (m, I) => { n.pt++; return ptBlock(I.trim()); });
  s = s.replace(R_DFG, (m, uv) => { n.dfg++; return `FX_DFG( ${uv} )`; });
  s = s.replace(R_LTC, (m, k, uv) => { n.ltc++; return `FX_LTC${k}( ${uv} )`; });
  return { s, n };
}

const DECL_DFG = /uniform\s+sampler2D\s+dfgLUT\s*;/;
// (three's build strips comments and may put both declarations on one line)
const DECL_LTC = /uniform\s+sampler2D\s+ltc_1\s*;(?:[ \t]*\/\/[^\n]*)?\s*uniform\s+sampler2D\s+ltc_2\s*;(?:[ \t]*\/\/[^\n]*)?/;
const NEW_DFG = `
#if ! defined( FX_CS ) || defined( FX_CS_KEEP_DFG )
	uniform sampler2D dfgLUT;
#endif
#ifndef FX_CS
	#define FX_DFG( uv ) texture2D( dfgLUT, uv ).rg
#endif
`;
const NEW_LTC = `
	#if ! defined( FX_CS ) || defined( FX_CS_KEEP_LTC )
		uniform sampler2D ltc_1; // RGBA Float
		uniform sampler2D ltc_2; // RGBA Float
	#endif
	#ifndef FX_CS
		#define FX_LTC1( uv ) texture2D( ltc_1, uv )
		#define FX_LTC2( uv ) texture2D( ltc_2, uv )
	#endif
`;

/**
 * Per-material source fix-up (runs inside this feature's onBeforeCompile, i.e. after every earlier patch):
 * transforms inlined light-loop copies and, as a last resort, keeps the stock samplers declared when a
 * reference survives that the transforms could not rewrite (costs the unit, but the program compiles).
 */
export function patchSource(fs) {
  const r = transformLoop(fs);
  let s = r.s, pre = '';
  const strip = (t, decl) => t.replace(new RegExp(decl.source, 'g'), '');
  if (/\bdfgLUT\b/.test(strip(s, DECL_DFG)) && !DECL_DFG.test(s)) pre += '#define FX_CS_KEEP_DFG\n';
  if (/\bltc_[12]\b/.test(s.replace(/uniform\s+sampler2D\s+ltc_[12]\s*;/g, '')) && !/uniform\s+sampler2D\s+ltc_1\s*;/.test(s)) pre += '#define FX_CS_KEEP_LTC\n';
  return { s, pre, n: r.n };
}

let installed = null;
/**
 * Global ShaderChunk overrides (guarded by FX_CS). Must run before any lit material compiles.
 * All-or-nothing: if three's chunk text does not match (version change / another override), nothing is
 * changed and the feature disables itself (adding samplers without freeing units would break programs).
 */
export function installChunks() {
  if (installed !== null) return installed;
  const C = THREE.ShaderChunk;
  const fail = (what) => { console.warn('[fx contact] chunk anchor not found — feature disabled:', what); installed = false; return false; };
  const lfb = transformLoop(C.lights_fragment_begin);
  if (lfb.n.inc !== 1 || lfb.n.point !== 1 || lfb.n.dir !== 1 || lfb.n.pt !== 1 || lfb.n.dfg !== 1) return fail('lights_fragment_begin ' + JSON.stringify(lfb.n));
  if (!DECL_DFG.test(C.lights_physical_pars_fragment)) return fail('dfgLUT declaration');
  const lpp = transformLoop(C.lights_physical_pars_fragment.replace(DECL_DFG, NEW_DFG));
  if (lpp.n.dfg < 1 || lpp.n.ltc < 2) return fail('lights_physical_pars_fragment ' + JSON.stringify(lpp.n));
  if (!DECL_LTC.test(C.lights_pars_begin)) return fail('ltc declarations');
  C.lights_fragment_begin = lfb.s;
  C.lights_physical_pars_fragment = lpp.s;
  C.lights_pars_begin = C.lights_pars_begin.replace(DECL_LTC, NEW_LTC);
  C.shadowmap_pars_fragment = C.shadowmap_pars_fragment + SHADOW_PARS;
  installed = true;
  return true;
}

// ---------------------------------------------------------------------------------------------- passes
// debug (?fxcontact=vis): output the directional visibility term (PCSS x contact, before intensity)
export const DEBUG_TAIL = /* glsl */`
#include <dithering_fragment>
#ifdef FX_CS_DEBUG
gl_FragColor = vec4( vec3( 0.04 + 0.5 * ( fxPtDbg.w > 0.5 ? fxDbgPt : fxDbg ) ), 1.0 );
#endif
`;

export const FS_VERT = /* glsl */`
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4( position.xy, 0.0, 1.0 ); }`;

// copies ltc_1 | ltc_2 | dfg into the atlas (viewport = the 144x64 table region above the mask)
export const LTC_FRAG = /* glsl */`
uniform sampler2D tL1, tL2, tDFG;
uniform float uY0;
void main() {
  ivec2 p = ivec2( gl_FragCoord.xy ) - ivec2( 0, int( uY0 ) );
  if ( p.x < 64 ) gl_FragColor = texelFetch( tL1, p, 0 );
  else if ( p.x < 128 ) gl_FragColor = texelFetch( tL2, ivec2( p.x - 64, p.y ), 0 );
  else gl_FragColor = p.y < 16 ? vec4( texelFetch( tDFG, ivec2( p.x - 128, p.y ), 0 ).rg, 0.0, 1.0 ) : vec4( 0.0 );
}`;

// screen-space contact shadows: march the prepass depth toward the sun/moon and toward two lamps
export const CONTACT_FRAG = /* glsl */`
precision highp float;
uniform sampler2D tDepth;
uniform sampler2D tNormal;
uniform mat4 uProj, uInvProj;
uniform vec3 uL;            // direction toward the sun/moon, view space (zero length: skip)
uniform vec4 uLamp0, uLamp1;// lamp slots: view-space position, w = range (<= 0: slot unused)
uniform vec2 uRes;          // mask size (px)
uniform vec4 uP;            // x ray length (m), y thickness base (m), z thickness per metre depth, w noise frame
uniform vec4 uQ;            // x near, y far, z pixel angle (rad / px), w ray length growth per metre depth
varying vec2 vUv;
#ifndef STEPS
#define STEPS 20
#endif
float linZ( float d ) { return uQ.x * uQ.y / ( uQ.y - d * ( uQ.y - uQ.x ) ); }
vec3 viewPos( vec2 uv, float d ) { vec4 p = uInvProj * vec4( uv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0 ); return p.xyz / p.w; }
float ign( vec2 p ) { return fract( 52.9829189 * fract( dot( p, vec2( 0.06711056, 0.00583715 ) ) ) ); }

// visibility along dir over len metres: 0 = a surface in the depth buffer lies across the ray within the
// assumed thickness. A depth-buffer sample can only occlude if the visible surface there lies ABOVE the
// receiver's tangent plane (every point of a ray toward the light does): this rejects the classic false
// hits at convex edges (a camera-facing riser "in front of" the ray below a step nosing, tile bevels,
// the receiver's own faceting). Hits near the ray end fade out (no cut line at the ray length).
// Thin occluders (strings, wires, rods: <= 3 px across in screen x or y, in front of what lies on both sides) are
// about as deep as they are wide: the global thickness guess would turn each string of the study's guqin into a
// 5 cm wall and shade its whole sound board (-17 % at night, 2026-10-10). A horizontal surface has constant view
// depth along screen x (no camera roll), so the x test also catches strings lying close over a grazing board.
float fxLinAt( ivec2 p ) { return linZ( texelFetch( tDepth, clamp( p, ivec2( 0 ), ivec2( uRes ) - 1 ), 0 ).r ); }
float trace( vec3 P0, vec3 N, vec3 P, vec3 dir, float len, float tol, float thick, float jit ) {
  float occ = 0.0;
  for ( int i = 0; i < STEPS; i ++ ) {
    float f = ( float( i ) + jit ) / float( STEPS );
    float t = len * f * f;                                 // denser near the receiver
    vec3 Q = P + dir * t;
    vec4 cl = uProj * vec4( Q, 1.0 );
    if ( cl.w <= 0.0 ) break;
    vec2 q = cl.xy / cl.w * 0.5 + 0.5;
    if ( q.x <= 0.0 || q.y <= 0.0 || q.x >= 1.0 || q.y >= 1.0 ) break;
    ivec2 iq = ivec2( q * uRes );
    float sz = linZ( texelFetch( tDepth, iq, 0 ).r );
    float qz = - Q.z;
    float delta = qz - sz;                                 // > 0: the ray point is behind the visible surface
    if ( delta <= tol || delta >= thick ) continue;
    float h = dot( Q * ( sz / qz ) - P0, N );              // visible surface height above the tangent plane
    float tolH = 0.002 + sz * uQ.z;
    if ( h <= tolH ) continue;
    float th = thick;
    {
      float pxS = sz * uQ.z;                               // metres per pixel at the occluder
      float rx = min( fxLinAt( iq - ivec2( 2, 0 ) ), fxLinAt( iq + ivec2( 2, 0 ) ) );
      float ry = min( fxLinAt( iq - ivec2( 0, 2 ) ), fxLinAt( iq + ivec2( 0, 2 ) ) );
      if ( max( rx, ry ) - sz > max( 0.003, 0.75 * pxS ) ) th = min( thick, 1.5 * pxS + 0.001 );
      if ( delta >= th ) continue;
    }
    float w = smoothstep( tolH, 2.0 * tolH, h ) * ( 1.0 - smoothstep( 0.7 * th, th, delta ) );
    occ = max( occ, w * ( 1.0 - smoothstep( 0.45, 1.0, f ) ) );
    if ( occ > 0.99 ) break;
  }
  return 1.0 - occ;
}

float lampVis( vec4 L, vec3 P0, vec3 N, vec3 P, float len, float tol, float thick, float jit ) {
  if ( L.w <= 0.0 ) return 1.0;
  vec3 d = L.xyz - P;
  float dl = length( d );
  if ( dl > L.w || dl < 0.25 ) return 1.0;                // out of reach / inside the lantern itself
  vec3 Ld = d / dl;
  if ( dot( N, Ld ) <= 0.0 ) return 1.0;
  return trace( P0, N, P, Ld, min( len, dl - 0.12 ), tol, thick, jit );
}

void main() {
  ivec2 px = ivec2( gl_FragCoord.xy );
  float d = texelFetch( tDepth, px, 0 ).r;
  if ( d >= 0.999999 ) { gl_FragColor = vec4( 1.0, 1.0e4, 1.0, 1.0 ); return; }
  vec2 uv = ( vec2( px ) + 0.5 ) / uRes;
  vec3 P = viewPos( uv, d );
  float z = - P.z;
  vec3 N = normalize( texelFetch( tNormal, px, 0 ).xyz * 2.0 - 1.0 );
  vec3 V = normalize( - P );
  float NoV = max( abs( dot( N, V ) ), 0.08 );
  float pxM = z * uQ.z;                                    // metres per pixel at this depth
  // one-pixel depth holes (the floor of a sub-pixel crack between slabs / tiles, ground seen through a
  // single-pixel gap): rasterisation hits them only every few pixels, a contact shadow there just turns
  // geometric aliasing into a dotted line -> no screen-space term on them
  {
    ivec2 lim = ivec2( uRes ) - 1;
    float hz = max( 0.02, 3.0 * pxM );
    float zl = linZ( texelFetch( tDepth, clamp( px - ivec2( 1, 0 ), ivec2( 0 ), lim ), 0 ).r );
    float zr = linZ( texelFetch( tDepth, clamp( px + ivec2( 1, 0 ), ivec2( 0 ), lim ), 0 ).r );
    float zd = linZ( texelFetch( tDepth, clamp( px - ivec2( 0, 1 ), ivec2( 0 ), lim ), 0 ).r );
    float zu = linZ( texelFetch( tDepth, clamp( px + ivec2( 0, 1 ), ivec2( 0 ), lim ), 0 ).r );
    if ( ( z - zl > hz && z - zr > hz ) || ( z - zd > hz && z - zu > hz ) ) { gl_FragColor = vec4( 1.0, z, 1.0, 1.0 ); return; }
  }
  // depth error of re-sampling the receiver's own surface one pixel away (grazing views -> larger)
  float tol = pxM * sqrt( max( 1.0 - NoV * NoV, 0.0 ) ) / NoV * 1.25 + 0.0008 * z + 0.0015;
  vec3 P0 = P;
  P += N * ( pxM * 0.75 + 0.001 );
  float len = uP.x * ( 1.0 + uQ.w * z );
  float thick = uP.y + uP.z * z;
  float jit = ign( gl_FragCoord.xy + uP.w * 5.588238 );
  float sun = dot( uL, uL ) > 0.5 && dot( N, uL ) > 0.0 ? trace( P0, N, P, uL, len, tol, thick, jit ) : 1.0;
  float l0 = lampVis( uLamp0, P0, N, P, len, tol, thick, jit );
  float l1 = lampVis( uLamp1, P0, N, P, len, tol, thick, jit );
  gl_FragColor = vec4( sun, z, l0, l1 );
}`;

// depth-aware separable blur of the mask channels r, b, a (removes the ray jitter, keeps depth breaks)
export const BLUR_FRAG = /* glsl */`
precision highp float;
uniform sampler2D tIn;
uniform ivec2 uDir;
uniform vec2 uRes;
varying vec2 vUv;
void main() {
  ivec2 px = ivec2( gl_FragCoord.xy );
  vec4 c = texelFetch( tIn, px, 0 );
  if ( c.g > 9000.0 ) { gl_FragColor = c; return; }
  float z = c.g;
  float tolZ = 0.015 + 0.02 * z;
  vec3 s = c.rba; float ws = 1.0;
  ivec2 lim = ivec2( uRes ) - 1;
  for ( int i = 1; i <= 4; i ++ ) {
    float wg = exp( - float( i * i ) / 8.0 );
    for ( int k = -1; k <= 1; k += 2 ) {
      ivec2 p = clamp( px + uDir * ( i * k ), ivec2( 0 ), lim );
      vec4 t = texelFetch( tIn, p, 0 );
      float w = wg * max( 0.0, 1.0 - abs( t.g - z ) / tolZ );
      s += t.rba * w; ws += w;
    }
  }
  s /= ws;
  gl_FragColor = vec4( s.x, z, s.y, s.z );
}`;

// ---------------------------------------------------------------------------------------------- resolve passes
// shared by both resolve passes: position / normal reconstruction from the prepass
const RESOLVE_COMMON = /* glsl */`
precision highp float;
precision highp sampler2DShadow;
precision highp samplerCubeShadow;
#define PI2 6.283185307179586
#define saturate( a ) clamp( a, 0.0, 1.0 )
uniform sampler2D tDepth;
uniform sampler2D tNormal;
uniform mat4 uInvProj, uViewInv;
uniform vec2 uRes;
uniform float uY0;           // first atlas row of the mask this pass writes
uniform vec4 fxShA, fxShB, fxShC;
varying vec2 vUv;
vec2 vogelDiskSample( int sampleIndex, int samplesCount, float phi ) {
	float r = sqrt( ( float( sampleIndex ) + 0.5 ) / float( samplesCount ) );
	float theta = float( sampleIndex ) * 2.399963229728653 + phi;
	return vec2( cos( theta ), sin( theta ) ) * r;
}
vec3 viewPosD( ivec2 q, float d ) {
	vec2 uv = ( vec2( q ) + 0.5 ) / uRes;
	vec4 v = uInvProj * vec4( uv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0 );
	return v.xyz / v.w;
}
vec3 viewPosAt( ivec2 q ) { q = clamp( q, ivec2( 0 ), ivec2( uRes ) - 1 ); return viewPosD( q, texelFetch( tDepth, q, 0 ).r ); }
// receiver plane normal (view space): the smooth prepass normal, unless the depth buffer's own face (least-
// discontinuous neighbour differences) disagrees strongly — hard-edged geometry with averaged vertex normals
vec3 planeNormal( ivec2 px, vec3 P, vec3 Nv ) {
	vec3 pl = viewPosAt( px - ivec2( 1, 0 ) ), pr = viewPosAt( px + ivec2( 1, 0 ) );
	vec3 pd = viewPosAt( px - ivec2( 0, 1 ) ), pu = viewPosAt( px + ivec2( 0, 1 ) );
	float ex = min( abs( pr.z - P.z ), abs( P.z - pl.z ) ), ey = min( abs( pu.z - P.z ), abs( P.z - pd.z ) );
	float brk = max( 0.03, 0.02 * - P.z );
	if ( ex > brk || ey > brk ) return Nv;                     // one-pixel feature: no usable neighbours
	vec3 dx = abs( pr.z - P.z ) < abs( P.z - pl.z ) ? pr - P : P - pl;
	vec3 dy = abs( pu.z - P.z ) < abs( P.z - pd.z ) ? pu - P : P - pd;
	vec3 nf = cross( dx, dy );
	if ( dot( nf, nf ) < 1e-24 ) return Nv;
	nf = normalize( nf );
	if ( dot( nf, P ) > 0.0 ) nf = - nf;                       // facing the camera
	return dot( nf, Nv ) > 0.9 ? Nv : nf;
}
`;

// sun / moon: PCSS (or stock PCF) at the prepass surface x screen-space contact -> mask A
export const RESOLVE_DIR_FRAG = RESOLVE_COMMON + /* glsl */`
uniform sampler2D tCs;       // blurred contact trace: r sun, b / a lamp slots
uniform sampler2DShadow tShadow;
uniform mat4 uShadowM;       // world -> shadow map (three's light.shadow.matrix)
uniform mat3 uLRot;          // world -> shadow camera view (rotation)
uniform vec4 uS;             // x normal bias (m), y 1 = contact input valid, z PCF radius (texels), w PCF bias
uniform float uMode;         // 0 light off (visibility 1), 1 stock-like PCF, 2 PCSS
#define FX_CS_NB 16
#define FX_CS_NS 4
#define FX_CS_NF 40
${DIR_FNS}
void main() {
	ivec2 px = ivec2( gl_FragCoord.xy ) - ivec2( 0, int( uY0 ) );
	float d = texelFetch( tDepth, px, 0 ).r;
	vec4 cs = uS.y > 0.5 ? texelFetch( tCs, px, 0 ) : vec4( 1.0 );
	if ( d >= 0.999999 ) { gl_FragColor = vec4( 1.0, 1.0e4, 1.0, 1.0 ); return; }
	vec3 P = viewPosD( px, d );
	vec3 Nv = normalize( texelFetch( tNormal, px, 0 ).xyz * 2.0 - 1.0 );
	mat3 VI = mat3( uViewInv );
	vec3 Pw = ( uViewInv * vec4( P, 1.0 ) ).xyz;
	vec4 sc = uShadowM * vec4( Pw + VI * Nv * uS.x, 1.0 );
	vec3 c = sc.xyz / sc.w;
	float vis = 1.0;
	if ( uMode > 0.5 && c.x >= 0.0 && c.x <= 1.0 && c.y >= 0.0 && c.y <= 1.0 && c.z <= 1.0 ) {
		if ( uMode > 1.5 ) {
			vec3 nl = uLRot * ( VI * planeNormal( px, P, Nv ) );
			vec2 gm = nl.xy / max( nl.z, 1e-3 );            // (slope clamped inside)
			vis = fxPCSS( tShadow, c, gm );
		} else vis = fxPCF( tShadow, c, uS.z, uS.w, 1.0 / fxShB.zw );
	}
	gl_FragColor = vec4( min( vis, cs.r ), - P.z, cs.b, cs.a );
}`;

// lamps: contact-hardening PCSS for up to 4 shadow-casting point lights -> mask B (one channel each)
export const RESOLVE_PT_FRAG = RESOLVE_COMMON + /* glsl */`
uniform samplerCubeShadow tPt0, tPt1, tPt2, tPt3;
uniform vec4 uPtPos[ 4 ];    // world position, w 1 = resolve this lamp
uniform vec4 uPtCam[ 4 ];    // x shadow near, y shadow far, z map size, w normal bias
uniform vec4 uPtSrc;         // emitter radius (m) per lamp (<= 0: 5-tap PCF)
uniform vec4 uPtRad;         // stock shadow radius (texels) per lamp
float fxIGN( vec2 p ) { return fract( 52.9829189 * fract( dot( p, vec2( 0.06711056, 0.00583715 ) ) ) ); }
${PT_LITE_FNS}
${PT_FNS}
float lampVis( samplerCubeShadow sm, vec4 lp, vec4 cam, float R, float rad, vec3 Pw, vec3 Nw, vec3 Npl ) {
	if ( lp.w < 0.5 ) return 1.0;
	vec3 toL = lp.xyz - Pw;
	if ( dot( toL, toL ) > cam.y * cam.y ) return 1.0;
	if ( dot( Nw, toL ) <= 0.0 ) return 0.0;                   // facing away from the lamp: its own shadow
	vec3 p = Pw + Nw * cam.w - lp.xyz;
	return R > 0.0 ? fxPointPCSS( sm, cam.x, cam.y, cam.z, p, R, Npl ) : fxPointPCF( sm, cam.x, cam.y, cam.z, rad, p, Npl );
}
void main() {
	ivec2 px = ivec2( gl_FragCoord.xy ) - ivec2( 0, int( uY0 ) );
	float d = texelFetch( tDepth, px, 0 ).r;
	if ( d >= 0.999999 ) { gl_FragColor = vec4( 1.0 ); return; }
	vec3 P = viewPosD( px, d );
	vec3 Nv = normalize( texelFetch( tNormal, px, 0 ).xyz * 2.0 - 1.0 );
	mat3 VI = mat3( uViewInv );
	vec3 Pw = ( uViewInv * vec4( P, 1.0 ) ).xyz;
	vec3 Nw = normalize( VI * Nv );
	vec3 Npl = VI * planeNormal( px, P, Nv );
	gl_FragColor = vec4(
		lampVis( tPt0, uPtPos[ 0 ], uPtCam[ 0 ], uPtSrc.x, uPtRad.x, Pw, Nw, Npl ),
		lampVis( tPt1, uPtPos[ 1 ], uPtCam[ 1 ], uPtSrc.y, uPtRad.y, Pw, Nw, Npl ),
		lampVis( tPt2, uPtPos[ 2 ], uPtCam[ 2 ], uPtSrc.z, uPtRad.z, Pw, Nw, Npl ),
		lampVis( tPt3, uPtPos[ 3 ], uPtCam[ 3 ], uPtSrc.w, uPtRad.w, Pw, Nw, Npl ) );
}`;

// debug overlay (?fxcontact=mask): shows the contact mask in the ldr slot
export const DEBUG_FRAG = /* glsl */`
uniform sampler2D tDiffuse;
uniform sampler2D tMask;
uniform vec2 uScale;
varying vec2 vUv;
void main() {
  vec4 c = texture2D( tDiffuse, vUv );
  vec4 t = texture2D( tMask, vUv * uScale );
  float m = min( t.r, min( t.b, t.a ) );
  gl_FragColor = vec4( mix( c.rgb * 0.25, vec3( m ), 0.85 ), 1.0 );
}`;
