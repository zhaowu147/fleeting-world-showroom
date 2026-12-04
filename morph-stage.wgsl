// FLEETING WORLD — Zero-Stutter Direct GPU Particle-to-Particle Directional Morph Stage
// Mode 0 (Opening):       Bottom -> Top 3D Tornado Funnel (shoes -> crown)
// Mode 1 (Front -> Back): Top -> Bottom Liquid Silk Wave (crown -> ankles, NO full-screen scatter!)
// Mode 2 (Back -> Board): Smooth Directional Silk Unfold into Craft & Palette Board
// Particle colors dynamically bloom into the active garment's signature brand palette while in motion!

struct MorphUniforms {
  vp: mat4x4f,
  right: vec4f,      // camera right basis
  up: vec4f,         // camera up basis
  timing: vec4f,     // x: progress t [0..1], y: swirl clock tau, z: mode (0=intro tornado, 1=top->bot ripple, 2=bot->top reverse), w: spawn [0..1]
  quadFrom: vec4f,   // x: halfW, y: halfH, z: offsetY, w: fromPhotoAlpha
  quadTo: vec4f,     // x: halfW, y: halfH, z: offsetY, w: toPhotoAlpha
  tint0: vec4f,      // garment signature color A (rgb), w: particleWorldSize
  tint1: vec4f,      // garment signature color B (rgb), w: motionEnabled
  tint2: vec4f,      // garment signature color C (rgb), w: activeWaveDir (1=top->bot, -1=bot->top)
  brushPos: vec4f,   // xy: pointer world pos on z=0 plane, z: brush energy [0..1], w: brush radius
  brushVel: vec4f,   // xy: smoothed pointer world velocity, zw: unused
  rippleWave: vec4f, // xy: click world pos on z=0 plane, z: wavefront world radius, w: ripple energy [0..1]
}

const TAU: f32 = 6.2831853;
const PI: f32 = 3.14159265;

@group(0) @binding(0) var<uniform> u: MorphUniforms;
@group(0) @binding(1) var<storage, read> fromData: array<vec4f>; // x, y, heightOrder(0=bot..1=top), seed
@group(0) @binding(2) var<storage, read> fromCols: array<u32>;
@group(0) @binding(3) var<storage, read> toData: array<vec4f>;
@group(0) @binding(4) var<storage, read> toCols: array<u32>;
@group(0) @binding(5) var<storage, read_write> outPos: array<vec4f>; // xyz: worldPos, w: size
@group(0) @binding(6) var<storage, read_write> outCol: array<vec4f>; // rgb: premul-ready color, a: alpha

fn unpackRGBA(pc: u32) -> vec4f {
  return vec4f(
    f32(pc & 255u),
    f32((pc >> 8u) & 255u),
    f32((pc >> 16u) & 255u),
    f32(pc >> 24u)
  ) / 255.0;
}

fn garmentColor(seed: f32) -> vec3f {
  if (seed < 0.38) {
    return mix(u.tint0.rgb, u.tint1.rgb, seed / 0.38);
  }
  return mix(u.tint1.rgb, u.tint2.rgb, (seed - 0.38) / 0.62);
}

@compute @workgroup_size(256)
fn updateMorph(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= arrayLength(&outPos)) { return; }

  let fd = fromData[i];
  let td = toData[i];
  let fc = unpackRGBA(fromCols[i]);
  let tc = unpackRGBA(toCols[i]);

  let r1 = td.w;
  let r2 = fract(r1 * 91.371 + 0.17);
  let r3 = fract(r1 * 13.173 + 0.61);

  let prog = u.timing.x;
  let tau = u.timing.y;
  let mode = u.timing.z;
  let spawn = u.timing.w;
  let baseSize = u.tint0.w;

  let fromPos = vec3f(fd.x, fd.y + u.quadFrom.z, 0.0);
  let toPos = vec3f(td.x, td.y + u.quadTo.z, 0.0);

  if (mode < 0.5) {
    // MODE 0: Opening 3D Tornado Funnel (Bottom -> Top: shoes -> crown!)
    let band = 0.20;
    let jit = (r2 - 0.5) * 0.08;
    var e = clamp((prog * (1.0 + band + 0.08) - td.z - jit - 0.04) / band, 0.0, 1.0);
    e = e * e * (3.0 - 2.0 * e);

    var pos: vec3f;
    if (e >= 1.0) {
      pos = toPos;
    } else {
      let hv = clamp(td.z * 0.72 + r3 * 0.42 - 0.07, -0.02, 1.06);
      let yv = -0.70 + hv * 1.40 + 0.045 * sin(tau * 1.3 + r1 * 40.0);
      var rv = 0.05 + 0.40 * pow(max(hv, 0.0), 1.45) + (r2 - 0.5) * 0.09;
      rv = rv * (1.0 + 2.4 * (1.0 - spawn));
      let omega = (0.90 + 0.50 * r3) / (rv + 0.20);

      let rt = abs(toPos.x);
      let phiT = select(PI, 0.0, toPos.x >= 0.0);
      let k = 1.0 - e;
      let ang = phiT + k * k * (r1 * TAU + omega * tau);
      let r = mix(rv, rt, e);
      let ey = 1.0 - k * k;
      pos = vec3f(r * cos(ang), mix(yv, toPos.y, ey), r * sin(ang));
    }

    // Garment-driven signature particle color while swirling -> exact photo RGB on lock!
    let inFlight = sin(e * PI);
    let sigCol = garmentColor(r1);
    let col = mix(mix(sigCol, tc.rgb, smoothstep(0.42, 0.95, e)), sigCol * 1.12, inFlight * 0.55);
    let settledFade = 1.0 - u.quadTo.w * smoothstep(0.94, 1.0, e);
    let a = tc.a * mix(spawn, 1.0, e) * settledFade;
    let sz = baseSize * (1.08 + 1.35 * (1.0 - e));

    outPos[i] = vec4f(pos, sz);
    outCol[i] = vec4f(clamp(col, vec3f(0.0), vec3f(1.0)), a);
    return;
  }

  if (mode > 3.5) {
    // MODE 4: Idle Interactive Particles — Silk Breeze Brush + Wall Click Ripple Shockwave
    let delta = toPos.xy - u.brushPos.xy;
    let dist = length(delta);
    let radius = max(u.brushPos.w, 0.01);
    let brushRaw = smoothstep(radius, 0.0, dist) * u.brushPos.z;

    let rDelta = toPos.xy - u.rippleWave.xy;
    let rDist = length(rDelta);
    let rRing = exp(-pow((rDist - u.rippleWave.z) / 0.11, 2.0));
    let rippleRaw = rRing * u.rippleWave.w;

    let combinedRaw = max(brushRaw, rippleRaw);
    if (combinedRaw < 0.008 || tc.a < 0.02) {
      outPos[i] = vec4f(0.0, 0.0, 0.0, 0.0);
      outCol[i] = vec4f(0.0);
      return;
    }

    let wb = brushRaw * brushRaw * (3.0 - 2.0 * brushRaw);
    let wr = rippleRaw * rippleRaw * (3.0 - 2.0 * rippleRaw);
    let radialB = delta / max(dist, 0.001);
    let radialR = rDelta / max(rDist, 0.001);
    let swirlAng = r1 * TAU + tau * 1.45;

    let brushXY = u.brushVel.xy * (0.048 + 0.052 * r2) * wb
      + radialB * (0.022 + 0.032 * r1) * wb
      + vec2f(cos(swirlAng), sin(swirlAng)) * (0.016 + 0.014 * r3) * wb;
    let rippleXY = radialR * (0.012 + 0.018 * r2) * wr
      + vec2f(cos(swirlAng * 1.3), sin(swirlAng * 1.3)) * (0.007 + 0.008 * r1) * wr;
    let driftZ = (0.055 + 0.095 * r3) * wb + (0.028 + 0.046 * r3) * wr;
    let pos = toPos + vec3f(brushXY + rippleXY, driftZ);

    let wPeak = max(wb, wr);
    let sigCol = garmentColor(r1);
    let col = mix(tc.rgb, sigCol * 1.06, wPeak * 0.36);
    let a = tc.a * smoothstep(0.008, 0.15, combinedRaw);
    let sz = baseSize * (1.03 + 0.65 * wb + 0.36 * wr);

    outPos[i] = vec4f(pos, sz);
    outCol[i] = vec4f(clamp(col, vec3f(0.0), vec3f(1.0)), a);
    return;
  }

  if (mode > 2.5) {
    // MODE 3: Cross-Collection — Refined Sculptural Scatter -> Soft-Landing Tornado Re-Converge
    let burstRaw = clamp(prog / 0.36, 0.0, 1.0);
    let burst = 1.0 - pow(1.0 - burstRaw, 2.6);

    // Sculptural central vortex (keeps FLEETING WORLD masthead and margins clean & airy)
    let hv = clamp(td.z * 0.72 + r3 * 0.36 - 0.04, 0.0, 1.0);
    let theta = r1 * TAU + tau * (1.15 + 0.85 * r2) * select(-1.0, 1.0, r3 > 0.5);
    let rad = 0.06 + 0.42 * pow(hv, 1.25) + (r2 - 0.5) * 0.14;
    let cloudY = mix(-0.70, 0.54, hv) + 0.05 * sin(tau * 1.4 + r1 * 16.0);
    let cloudPos = vec3f(rad * cos(theta), cloudY, rad * sin(theta) * 0.75);
    let scatterPos = mix(fromPos, cloudPos, burst);

    // Phase 2: Bottom -> Top Tornado Re-Convergence (finishes by prog ~0.94 so the tail melts in with zero pop)
    let convProg = clamp((prog - 0.32) / 0.62, 0.0, 1.0);
    let band = 0.28;
    let jit = (r2 - 0.5) * 0.08;
    let e = clamp((convProg * (1.0 + band + 0.10) - td.z - jit - 0.04) / band, 0.0, 1.0);
    let kLin = 1.0 - e;
    // Soft cubic-out blend for silk-like deceleration right as each particle lands
    let eSmooth = mix(e * e * (3.0 - 2.0 * e), 1.0 - kLin * kLin * kLin, 0.55);

    var pos: vec3f;
    if (e >= 1.0) {
      pos = toPos;
    } else {
      let k = 1.0 - eSmooth;
      let swirlA = k * k * (2.0 + 1.4 * r3) * select(-1.0, 1.0, r1 > 0.5);
      let cs = cos(swirlA);
      let sn = sin(swirlA);
      let rel = scatterPos - toPos;
      let spun = vec3f(rel.x * cs - rel.z * sn, rel.y, rel.x * sn + rel.z * cs);
      pos = toPos + spun * k;
    }

    // Color melts early into exact incoming photo RGB before landing, eliminating any last-frame color snap
    let sigCol = garmentColor(r1);
    let inCloud = clamp(burst * (1.0 - smoothstep(0.46, 0.90, eSmooth)), 0.0, 1.0);
    let baseCol = mix(fc.rgb, tc.rgb, smoothstep(0.24, 0.72, prog));
    let col = mix(baseCol, sigCol * 1.08, inCloud * 0.76);

    let coveredByFrom = u.quadFrom.w * (1.0 - smoothstep(0.0, 0.12, prog));
    let coveredByTo = u.quadTo.w * smoothstep(0.76, 0.98, eSmooth);
    let tailFade = 1.0 - smoothstep(0.90, 0.99, prog);
    let vis = clamp(1.0 - max(coveredByFrom, coveredByTo), 0.0, 1.0) * tailFade;
    let airy = mix(1.0, 0.64, inCloud);
    let a = mix(fc.a, tc.a, smoothstep(0.28, 0.62, prog)) * vis * airy;
    let landTaper = mix(1.0, 0.72, smoothstep(0.55, 1.0, eSmooth));
    let sz = baseSize * (0.94 + 0.52 * inCloud) * landTaper;

    outPos[i] = vec4f(pos, sz);
    outCol[i] = vec4f(clamp(col, vec3f(0.0), vec3f(1.0)), a);
    return;
  }

  // MODE 1 (Top -> Bottom silky ripple: Front -> Back -> Board)
  // MODE 2 (Bottom -> Top reverse silky ripple: Back -> Front)
  // Graceful directional silk wave with an unhurried, zero-pop landing tail.
  let avgH = 0.5 * (fd.z + td.z); // 0=bottom, 1=top
  let waveOrder = select(avgH, 1.0 - avgH, mode < 1.5); // mode 1: 0 at crown -> 1 at shoes!
  let waveProg = clamp(prog / 0.93, 0.0, 1.0);
  let band = 0.34;
  let jit = (r2 - 0.5) * 0.08;
  let e = clamp((waveProg * (1.0 + band + 0.10) - waveOrder - jit - 0.04) / band, 0.0, 1.0);
  let kLin = 1.0 - e;
  let eSmooth = mix(e * e * (3.0 - 2.0 * e), 1.0 - kLin * kLin * kLin, 0.45);

  // Silky 3D ribbon arc (decays smoothly to zero before landing)
  let arc = sin(eSmooth * PI);
  let settleDamp = 1.0 - smoothstep(0.68, 0.98, eSmooth);
  let swirlDir = select(-1.0, 1.0, r1 > 0.5);
  let arcAmp = 0.13 + 0.11 * r3;
  let rippleX = sin(eSmooth * PI * 1.35 + r1 * TAU) * 0.060 * arc * settleDamp * swirlDir;
  let rippleY = cos(eSmooth * PI + r2 * 4.0) * 0.022 * arc * settleDamp;
  let rippleZ = arc * arcAmp * settleDamp * (0.65 + 0.7 * sin(r1 * TAU + tau * 0.4));

  let pos = mix(fromPos, toPos, eSmooth) + vec3f(rippleX, rippleY, rippleZ);

  // Color returns to exact To-photo RGB well before particles dissolve
  let photoMix = mix(fc.rgb, tc.rgb, smoothstep(0.08, 0.84, eSmooth));
  let sigCol = garmentColor(r1);
  let col = mix(photoMix, sigCol * 1.06, arc * settleDamp * 0.78);
  let baseAlpha = mix(fc.a, tc.a, eSmooth);

  // Wide, silky crossfade into the already-revealed photo + global tail fade so zero particles snap off at prog=1
  let coveredByFrom = u.quadFrom.w * (1.0 - smoothstep(0.0, 0.10, e));
  let coveredByTo = u.quadTo.w * smoothstep(0.76, 0.98, eSmooth);
  let tailFade = 1.0 - smoothstep(0.90, 0.99, prog);
  let vis = clamp(1.0 - max(coveredByFrom, coveredByTo), 0.0, 1.0) * tailFade;
  let a = baseAlpha * vis;
  let landTaper = mix(1.0, 0.74, smoothstep(0.60, 1.0, eSmooth));
  let sz = baseSize * (0.98 + 1.18 * arc) * landTaper;

  outPos[i] = vec4f(pos, sz);
  outCol[i] = vec4f(clamp(col, vec3f(0.0), vec3f(1.0)), a);
}

// ---------- Particle Render Pass ----------
@group(0) @binding(7) var<storage, read> rPos: array<vec4f>;
@group(0) @binding(8) var<storage, read> rCol: array<vec4f>;

struct ParticleVO {
  @builtin(position) position: vec4f,
  @location(0) color: vec4f,
  @location(1) uv: vec2f,
}

@vertex
fn particleVertex(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> ParticleVO {
  var corner = array<vec2f, 6>(
    vec2f(-0.5, -0.5), vec2f(0.5, -0.5), vec2f(0.5, 0.5),
    vec2f(-0.5, -0.5), vec2f(0.5, 0.5), vec2f(-0.5, 0.5)
  );
  let q = rPos[ii];
  let c = rCol[ii];
  var o: ParticleVO;
  if (c.a < 0.01 || q.w <= 0.00001) {
    o.position = vec4f(0.0, 0.0, 2.0, 1.0);
    o.color = vec4f(0.0);
    o.uv = vec2f(0.0);
    return o;
  }
  let cn = corner[vi];
  let w = q.xyz + (u.right.xyz * cn.x + u.up.xyz * cn.y) * q.w;
  o.position = u.vp * vec4f(w, 1.0);
  o.color = c;
  o.uv = cn * 2.0;
  return o;
}

@fragment
fn particleFragment(i: ParticleVO) -> @location(0) vec4f {
  let d = length(i.uv);
  if (d > 1.0) { discard; }
  let soft = 1.0 - smoothstep(0.55, 1.0, d);
  let a = i.color.a * soft;
  if (a < 0.01) { discard; }
  return vec4f(i.color.rgb * a, a);
}

// ---------- Masked Dual-Photo Wave-Clipped Render Pass (Zero Stutter Crossfade!) ----------
@group(0) @binding(9) var fromTex: texture_2d<f32>;
@group(0) @binding(10) var toTex: texture_2d<f32>;
@group(0) @binding(11) var texSampler: sampler;

struct PhotoVO {
  @builtin(position) position: vec4f,
  @location(0) uv: vec2f,
  @location(1) isTo: f32,
  @location(2) worldPos: vec2f,
}

@vertex
fn photoVertex(@builtin(vertex_index) vi: u32, @builtin(instance_index) inst: u32) -> PhotoVO {
  var corner = array<vec2f, 6>(
    vec2f(0.0, 0.0), vec2f(1.0, 0.0), vec2f(1.0, 1.0),
    vec2f(0.0, 0.0), vec2f(1.0, 1.0), vec2f(0.0, 1.0)
  );
  let c = corner[vi];
  let q = select(u.quadFrom, u.quadTo, inst == 1u);
  let zOff = select(0.001, 0.002, inst == 1u);
  var o: PhotoVO;
  let wx = (c.x * 2.0 - 1.0) * q.x;
  let wy = (c.y * 2.0 - 1.0) * q.y + q.z;
  o.position = u.vp * vec4f(wx, wy, zOff, 1.0);
  o.uv = vec2f(c.x, 1.0 - c.y);
  o.isTo = f32(inst);
  o.worldPos = vec2f(wx, wy);
  return o;
}

@fragment
fn photoFragment(i: PhotoVO) -> @location(0) vec4f {
  let prog = u.timing.x;
  let mode = u.timing.z;
  let yUp = 1.0 - i.uv.y; // 0=bottom, 1=top

  if (i.isTo < 0.5) {
    // FROM photo: smoothly wiped away right as the directional particle wave arrives (or instant dissolve on burst)!
    let baseA = u.quadFrom.w;
    if (baseA < 0.005) { discard; }
    let texel = textureSampleLevel(fromTex, texSampler, i.uv, 0.0);
    var wipe = 1.0;
    if (mode > 3.5) {
      wipe = 0.0;
    } else if (mode > 2.5) {
      wipe = 1.0 - smoothstep(0.0, 0.14, prog);
    } else if (mode > 0.5) {
      let waveOrder = select(yUp, 1.0 - yUp, mode < 1.5);
      let waveProg = clamp(prog / 0.93, 0.0, 1.0);
      wipe = 1.0 - smoothstep(waveOrder - 0.02, waveOrder + 0.14, waveProg * 1.44);
    }
    let a = texel.a * baseA * wipe;
    if (a < 0.01) { discard; }
    return vec4f(texel.rgb * a, a);
  } else {
    // TO photo: smoothly revealed right behind the settling particle wave!
    let baseA = u.quadTo.w;
    if (baseA < 0.005) { discard; }
    let texel = textureSampleLevel(toTex, texSampler, i.uv, 0.0);
    var reveal = 1.0;
    if (mode > 3.5) {
      var hole = 0.0;
      if (u.brushPos.z > 0.005) {
        let brushDist = length(i.worldPos - u.brushPos.xy);
        hole = max(hole, smoothstep(u.brushPos.w * 0.88, u.brushPos.w * 0.12, brushDist) * u.brushPos.z * 0.90);
      }
      if (u.rippleWave.w > 0.005) {
        let rDist = length(i.worldPos - u.rippleWave.xy);
        let rBand = exp(-pow((rDist - u.rippleWave.z) / 0.11, 2.0)) * u.rippleWave.w * 0.65;
        hole = max(hole, rBand);
      }
      reveal = 1.0 - hole;
    } else if (mode > 2.5) {
      let convProg = clamp((prog - 0.32) / 0.62, 0.0, 1.0);
      reveal = smoothstep(yUp + 0.25, yUp + 0.36, convProg * 1.38);
    } else if (mode > 0.5) {
      let waveOrder = select(yUp, 1.0 - yUp, mode < 1.5);
      let waveProg = clamp(prog / 0.93, 0.0, 1.0);
      reveal = smoothstep(waveOrder + 0.28, waveOrder + 0.41, waveProg * 1.44);
    }
    let a = texel.a * baseA * reveal;
    if (a < 0.01) { discard; }
    return vec4f(texel.rgb * a, a);
  }
}
