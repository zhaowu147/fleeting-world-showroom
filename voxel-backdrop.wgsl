struct Scene {
  viewport: vec4f, // viewport width and height in tiles, elapsed seconds, motion enabled
  grid: vec4u,     // columns and rows, including a one-tile overscan
  pointer: vec4f,  // pointer uv.x, uv.y, smoothed energy, aspect ratio
  colors: array<vec4f, 18>,
  mood: vec4f,     // rgb: smoothed active garment atmosphere tint, w: harmony blend strength
  ripples: array<vec4f, 2>, // xy: click uv, z: age seconds (<0 inactive), w: strength
  healPulse: vec4f, // xy: click uv, z: trigger time, w: active (0 or 1) for quick socket refill
}

struct Voxel {
  centerHeight: vec4f, // xy: grid center, z: 3D extrusion height, w: socketVacancy (0=present, 1=plucked empty socket)
  color: vec4f,        // rgb: pure tile color, a: healGleam
}

@group(0) @binding(0) var<uniform> scene: Scene;
@group(0) @binding(1) var<storage, read_write> voxelOutput: array<Voxel>;
@group(0) @binding(2) var<storage, read> voxels: array<Voxel>;
@group(0) @binding(3) var<storage, read> wallTakeoff: array<f32>;

fn hash1(n: f32) -> f32 {
  return fract(sin(n * 127.1 + 311.7) * 43758.5453123);
}

fn hash2(p: vec2f) -> f32 {
  return fract(sin(dot(p, vec2f(127.1, 311.7))) * 43758.5453123);
}

// Smooth musical phrasing: alternates gracefully between calm flowing water waves and expressive rhythmic climaxes.
fn musicalIntensity(t: f32) -> f32 {
  let cycle = fract(t / 16.0);
  let rise = smoothstep(0.30, 0.54, cycle);
  let fall = 1.0 - smoothstep(0.74, 0.95, cycle);
  let phrase = rise * fall;
  let breath = 0.5 + 0.5 * sin(t * 0.45 - 0.8);
  return clamp(0.08 + phrase * 0.84 + breath * 0.05, 0.08, 0.96);
}

// Continuous, soft tactile relief wave: stays gracefully in the lower ~4%-15% with zero hard columns.
fn reliefWaveEnvelope(x: f32, t: f32, intensity: f32) -> vec2f {
  let wave1 = 0.5 + 0.5 * sin(x * 6.28318 * 1.15 - t * 0.95);
  let wave2 = 0.5 + 0.5 * sin(x * 6.28318 * 2.10 + t * 0.62 + 0.9);
  let wave3 = 0.5 + 0.5 * sin(x * 6.28318 * 3.45 - t * 1.35 + 2.1);

  let edgeTaper = 0.68 + 0.32 * sin(clamp(x, 0.0, 1.0) * 3.14159);

  let dx = x - scene.pointer.x;
  let pointerGlow = exp(-dx * dx * 24.0) * scene.pointer.z * 0.045;

  let baseWave = 0.032 + 0.038 * wave1 + 0.020 * wave2 + 0.012 * wave3;
  let swell = (0.014 + 0.030 * wave1 + 0.018 * wave3) * intensity;
  let waveHeight = (baseWave + swell) * edgeTaper + pointerGlow;

  let waterCurrent = (0.028 + 0.034 * wave1 + 0.014 * wave2 + 0.022 * intensity * wave1) * edgeTaper + pointerGlow;

  return vec2f(waveHeight, waterCurrent);
}

fn brandFieldColor(uv: vec2f, waterCurrent: f32, t: f32) -> vec3f {
  let c0  = scene.colors[0].rgb;
  let c1  = scene.colors[1].rgb;
  let c2  = scene.colors[2].rgb;
  let c3  = scene.colors[3].rgb;
  let c4  = scene.colors[4].rgb;
  let c5  = scene.colors[5].rgb;
  let c6  = scene.colors[6].rgb;
  let c7  = scene.colors[7].rgb;
  let c8  = scene.colors[8].rgb;
  let c9  = scene.colors[9].rgb;
  let c10 = scene.colors[10].rgb;
  let c11 = scene.colors[11].rgb;
  let c12 = scene.colors[12].rgb;
  let c13 = scene.colors[13].rgb;
  let c14 = scene.colors[14].rgb;
  let c15 = scene.colors[15].rgb;
  let c16 = scene.colors[16].rgb;
  let c17 = scene.colors[17].rgb;

  let waveInfluence = exp(-uv.y * 2.4);
  let silkCurve = 0.048 * sin(uv.x * 3.4 - t * 0.42) + 0.020 * cos(uv.x * 6.0 - t * 0.72);
  let lift = (waterCurrent - 0.055) * 0.65 * waveInfluence;
  let p = vec2f(
    clamp(uv.x + 0.025 * sin(uv.y * 4.0 - t * 0.30), 0.0, 1.0),
    clamp(uv.y + silkCurve * (1.0 - uv.y * 0.45) - lift, 0.0, 1.0)
  );

  var sky = mix(c9, c4, smoothstep(0.08, 0.40, p.x));
  sky = mix(sky, c0, smoothstep(0.32, 0.68, p.x));
  sky = mix(sky, c14, smoothstep(0.64, 0.94, p.x));

  var veil = mix(c10, c2, smoothstep(0.05, 0.24, p.x));
  veil = mix(veil, c7, smoothstep(0.21, 0.38, p.x));
  veil = mix(veil, c16, smoothstep(0.34, 0.52, p.x));
  veil = mix(veil, c1, smoothstep(0.48, 0.68, p.x));
  veil = mix(veil, c5, smoothstep(0.66, 0.84, p.x));
  veil = mix(veil, c3, smoothstep(0.80, 0.96, p.x));

  var drift = mix(c11, c12, smoothstep(0.06, 0.28, p.x));
  drift = mix(drift, c15, smoothstep(0.24, 0.54, p.x));
  drift = mix(drift, c6, smoothstep(0.50, 0.74, p.x));
  drift = mix(drift, c17, smoothstep(0.70, 0.95, p.x));

  var anchor = mix(c13, c12, smoothstep(0.16, 0.44, p.x));
  anchor = mix(anchor, c6, smoothstep(0.40, 0.68, p.x));
  anchor = mix(anchor, c8, smoothstep(0.64, 0.92, p.x));

  let diag = p.y + (p.x - 0.5) * 0.12;
  let anchorMask = 1.0 - smoothstep(0.02, 0.22, diag);
  let driftMask = smoothstep(0.05, 0.22, diag) * (1.0 - smoothstep(0.38, 0.62, diag));
  let veilMask = smoothstep(0.28, 0.54, diag) * (1.0 - smoothstep(0.68, 0.90, p.y));
  let skyMask = smoothstep(0.56, 0.82, p.y - (p.x - 0.5) * 0.05);

  var color = mix(drift, anchor, anchorMask * 0.65);
  color = mix(color, veil, clamp(veilMask + (1.0 - driftMask - anchorMask * 0.65) * 0.48, 0.0, 1.0));
  color = mix(color, sky, skyMask);

  let bloomDist = length((uv - vec2f(0.80, 0.60)) * vec2f(1.0, 1.3));
  color = mix(color, c3, smoothstep(0.46, 0.0, bloomDist) * 0.26);

  let mistDist = length((uv - vec2f(0.16, 0.50)) * vec2f(1.0, 1.35));
  color = mix(color, c2, smoothstep(0.44, 0.0, mistDist) * 0.26);

  let celadonDist = length((uv - vec2f(0.50, 0.36)) * vec2f(1.0, 1.45));
  color = mix(color, c15, smoothstep(0.36, 0.0, celadonDist) * 0.22);

  // Subtle garment-driven atmosphere harmony around center stage
  let moodDist = length((uv - vec2f(0.50, 0.48)) * vec2f(1.12, 1.32));
  let moodHalo = smoothstep(0.72, 0.0, moodDist) * scene.mood.w;
  color = mix(color, mix(color, scene.mood.rgb, 0.46), moodHalo);

  return color;
}

@compute @workgroup_size(64)
fn animateVoxels(@builtin(global_invocation_id) invocation: vec3u) {
  let index = invocation.x;
  let count = scene.grid.x * scene.grid.y;
  if (index >= count) { return; }

  let col = index % scene.grid.x;
  let row = index / scene.grid.x;
  let cell = vec2f(f32(col), f32(row));
  let center = cell + vec2f(0.5) - vec2f(scene.grid.xy) * 0.5;
  let uv = clamp(center / scene.viewport.xy + vec2f(0.5), vec2f(0.0), vec2f(1.0));
  let time = scene.viewport.z;
  let motion = scene.viewport.w;
  let t = time * motion;

  let openingReveal = mix(1.0, smoothstep(0.32, 1.45, time - uv.y * 0.34), motion);
  let openingSilver = mix(
    vec3f(0.84, 0.855, 0.87),
    vec3f(0.08, 0.095, 0.11),
    smoothstep(0.0, 0.86, uv.y)
  );

  let intensity = musicalIntensity(t);
  let env = reliefWaveEnvelope(uv.x, t, intensity);
  let waveHeight = env.x;
  let waterCurrent = env.y;

  let brand = brandFieldColor(uv, waterCurrent, t);

  let tileNoise = hash2(cell) - 0.5;
  let finalBrand = clamp(brand * (1.0 + tileNoise * 0.022), vec3f(0.0), vec3f(1.0));

  // TRUE SHARED-CELL PLUCKING & POST-BUILD REFILL:
  // If this exact wall cell was assigned to a flying hologram voxel (wallTakeoff[index] > 0.0):
  //   1) At t == takeoffAt: this tile genuinely leaves the wall, exposing a recessed micro-socket.
  //   2) Throughout the foot-to-head tornado build (t ~ 3.0s..10.2s): the socket stays visibly empty!
  //   3) After the head finishes locking in (t >= 10.4s): sockets gently refill back to flush plane!
  let takeoffAt = wallTakeoff[index];
  var vacancy = 0.0;
  var healGleam = 0.0;
  if (takeoffAt > 0.0 && motion > 0.5) {
    // Open the socket 70ms AFTER the flying cube has already lifted forward off the wall -> strict "fly first, then empty" causality!
    let plucked = smoothstep(takeoffAt + 0.07, takeoffAt + 0.17, t);
    // Gentle wave refill starting after full model + skirt construction completes (~12.0s)
    let distFromCenter = length(uv - vec2f(0.5, 0.5));
    var healStart = 12.2 + distFromCenter * 1.8 + hash2(cell + vec2f(5.3, 2.7)) * 0.9;
    var healDur = 0.90;
    if (scene.healPulse.w > 0.5) {
      let healDist = length((uv - scene.healPulse.xy) * vec2f(scene.pointer.w, 1.0));
      let fastStart = scene.healPulse.z + healDist * 0.85;
      if (fastStart < healStart) {
        healStart = fastStart;
        healDur = 0.42;
      }
    }
    let refilled = smoothstep(healStart, healStart + healDur, t);
    vacancy = plucked * (1.0 - refilled);
    healGleam = exp(-pow((t - (healStart + healDur * 0.65)) * 4.5, 2.0)) * plucked;
  }

  var rippleRelief = 0.0;
  var rippleGleam = 0.0;
  var rippleVacancy = 0.0;
  if (motion > 0.5) {
    let cellDrop = smoothstep(0.56, 0.94, hash2(cell + vec2f(13.1, 4.7)));
    for (var ri = 0u; ri < 2u; ri = ri + 1u) {
      let rp = scene.ripples[ri];
      if (rp.z >= 0.0 && rp.z < 2.2 && rp.w > 0.001) {
        let d = length((uv - rp.xy) * vec2f(scene.pointer.w, 1.0));
        let radius = rp.z * 0.58;
        let decay = (1.0 - smoothstep(0.32, 2.15, rp.z)) * smoothstep(0.0, 0.035, rp.z) * rp.w;
        let ring1 = exp(-pow((d - radius) / 0.034, 2.0));
        let ring2 = exp(-pow((d - max(0.0, radius - 0.054)) / 0.022, 2.0)) * 0.48;
        rippleRelief += (ring1 * 0.68 + ring2 * 0.30) * decay;
        rippleGleam += ring1 * decay * 0.42;
        rippleVacancy = max(rippleVacancy, ring2 * decay * cellDrop * 0.72);
      }
    }
  }

  let ambientBreath = (0.04 + 0.03 * sin(uv.x * 5.0 - t * 0.65 + uv.y * 3.2)) * (0.65 + 0.35 * hash2(cell + vec2f(17.0, 9.0)));
  let yNorm = uv.y / max(waveHeight, 0.001);
  let fadeOut = 1.0 - smoothstep(0.10, 1.05, yNorm);
  let softPleat = 0.78 + 0.22 * sin(uv.x * 28.0 - t * 0.85 + uv.y * 14.0);
  let reliefWave = fadeOut * fadeOut * softPleat * (0.18 + 0.24 * intensity);
  let totalVacancy = clamp(max(vacancy, rippleVacancy), 0.0, 1.0);
  // When plucked, tile height drops cleanly to 0 (socket cavity shaded in fragment); when refilling, rises back flush
  let height = (ambientBreath + reliefWave + rippleRelief) * (1.0 - totalVacancy) * openingReveal * motion;

  // Whisper-soft tone-on-tone architectural micro-recess (never dark noise, never fights the central hologram)
  let socketColor = finalBrand * 0.935;
  var surfaceColor = mix(finalBrand, socketColor, totalVacancy);
  surfaceColor = mix(surfaceColor, vec3f(0.97, 0.98, 0.99), clamp(healGleam * 0.22 + rippleGleam * 0.34, 0.0, 0.45));

  let color = mix(openingSilver, clamp(surfaceColor, vec3f(0.0), vec3f(1.0)), openingReveal);

  voxelOutput[index].centerHeight = vec4f(center, height, totalVacancy);
  voxelOutput[index].color = vec4f(color, clamp(healGleam + rippleGleam, 0.0, 1.0));
}

struct VertexOutput {
  @builtin(position) position: vec4f,
  @location(0) color: vec3f,
  @location(1) localUv: vec2f,
  @location(2) faceNormal: vec3f,
  @location(3) relief: f32,
  @location(4) vacancy: f32,
}

@vertex
fn cubeVertex(
  @location(0) corner: vec3f,
  @location(1) faceNormal: vec3f,
  @builtin(instance_index) index: u32,
) -> VertexOutput {
  let voxel = voxels[index];
  let height = mix(-0.14, voxel.centerHeight.z, corner.z + 0.5);
  let point = voxel.centerHeight.xy + corner.xy + vec2f(0.14, 0.24) * height;

  let sideShade = min(faceNormal.x, 0.0) * 0.13 + min(faceNormal.y, 0.0) * 0.16;
  let topLift = max(faceNormal.z, 0.0) * (0.012 + 0.040 * clamp(voxel.centerHeight.z, 0.0, 2.5));
  let shade = 1.0 + sideShade + topLift;

  var result: VertexOutput;
  result.position = vec4f(point * 2.0 / scene.viewport.xy, 0.5 - clamp(height, -0.2, 3.6) * 0.10, 1.0);
  result.color = clamp(voxel.color.rgb * shade, vec3f(0.0), vec3f(1.0));
  result.localUv = corner.xy + vec2f(0.5);
  result.faceNormal = faceNormal;
  result.relief = voxel.centerHeight.z;
  result.vacancy = voxel.centerHeight.w;
  return result;
}

@fragment
fn cubeFragment(input: VertexOutput) -> @location(0) vec4f {
  var col = input.color;

  if (input.faceNormal.z > 0.5) {
    let edgeTop = smoothstep(0.72, 1.0, input.localUv.y);
    let edgeLeft = smoothstep(0.28, 0.0, input.localUv.x);
    let edgeBottom = smoothstep(0.28, 0.0, input.localUv.y);
    let edgeRight = smoothstep(0.72, 1.0, input.localUv.x);

    // Normal tile: top-left highlight + bottom-right bevel shadow.
    // Plucked socket (vacancy == 1): inverted inner-cavity shadow (top-left dark, bottom-right soft catch-light)
    // so it reads unmistakably as a genuine 3D recessed hole where a micro-cube was plucked out!
    let normalShade = max(edgeTop, edgeLeft) * (0.055 + 0.045 * clamp(input.relief, 0.0, 1.0))
      - max(edgeBottom, edgeRight) * 0.068;
    let socketShade = -max(edgeTop, edgeLeft) * 0.045 + max(edgeBottom, edgeRight) * 0.028;
    let bevel = mix(normalShade, socketShade, input.vacancy);

    col = clamp(col * (1.0 + bevel), vec3f(0.0), vec3f(1.0));
  }

  return vec4f(col, 1.0);
}
