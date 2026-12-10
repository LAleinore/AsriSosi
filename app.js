(() => {
  const canvas = document.getElementById("ascii-canvas");
  const ctx = canvas.getContext("2d", { alpha: false });

  // Offscreen glow buffers for rich multi-stage phosphor bloom
  const glowCanvas = document.createElement("canvas");
  const glowCtx = glowCanvas.getContext("2d");
  const wideGlowCanvas = document.createElement("canvas");
  const wideGlowCtx = wideGlowCanvas.getContext("2d");

  const PHRASE = "let it bloom ";
  const NAME_TEXT = "Asteria";
  const LOOP_DURATION = 22.0;

  // Interactive 3D drag inspection
  let dragOffsetX = 0;
  let dragOffsetY = 0;
  let targetOffsetX = 0;
  let targetOffsetY = 0;
  let isDragging = false;
  let lastPointerX = 0;
  let lastPointerY = 0;
  let lastInteractionTime = -10;

  canvas.addEventListener("pointerdown", (e) => {
    isDragging = true;
    lastPointerX = e.clientX;
    lastPointerY = e.clientY;
    lastInteractionTime = performance.now() * 0.001;
    if (canvas.setPointerCapture) canvas.setPointerCapture(e.pointerId);
  });

  canvas.addEventListener("pointermove", (e) => {
    if (!isDragging) return;
    const dx = e.clientX - lastPointerX;
    const dy = e.clientY - lastPointerY;
    lastPointerX = e.clientX;
    lastPointerY = e.clientY;
    targetOffsetY += dx * 0.008;
    targetOffsetX += dy * 0.006;
    targetOffsetX = Math.max(-0.65, Math.min(0.65, targetOffsetX));
    lastInteractionTime = performance.now() * 0.001;
  });

  const endDrag = () => {
    isDragging = false;
  };
  canvas.addEventListener("pointerup", endDrag);
  canvas.addEventListener("pointercancel", endDrag);

  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
  const lerp = (a, b, t) => a + (b - a) * t;
  const smoothstep = (e0, e1, x) => {
    const t = clamp((x - e0) / (e1 - e0), 0, 1);
    return t * t * (3 - 2 * t);
  };
  const easeInOutCubic = (t) =>
    t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;

  let dpr = 1;
  let viewW = 0;
  let viewH = 0;
  let cols = 0;
  let rows = 0;
  let cellW = 5.4;
  let cellH = 9.5;
  let fontSize = 9;

  let zBuf = new Float32Array(0);
  let lumBuf = new Float32Array(0);
  let aoBuf = new Float32Array(0);
  let spotBuf = new Float32Array(0);
  let typeBuf = new Uint8Array(0); // 0=empty, 1=petal, 2=anther, 3=stem/leaf, 4=filament
  let petalIdBuf = new Int16Array(0);

  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    viewW = window.innerWidth;
    viewH = window.innerHeight;
    canvas.width = Math.floor(viewW * dpr);
    canvas.height = Math.floor(viewH * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const minDim = Math.min(viewW, viewH);
    fontSize = clamp(Math.round(minDim / 56), 8, 15);
    ctx.font = `600 ${fontSize}px "Cascadia Mono", "Fira Code", "JetBrains Mono", "Consolas", monospace`;
    const m = ctx.measureText("X");
    cellW = Math.max(4.6, m.width * 0.96);
    cellH = Math.max(7.5, Math.round(fontSize * 1.1));

    cols = Math.ceil(viewW / cellW) + 2;
    rows = Math.ceil(viewH / cellH) + 2;

    const total = cols * rows;
    zBuf = new Float32Array(total);
    lumBuf = new Float32Array(total);
    aoBuf = new Float32Array(total);
    spotBuf = new Float32Array(total);
    typeBuf = new Uint8Array(total);
    petalIdBuf = new Int16Array(total);

    glowCanvas.width = Math.max(1, Math.floor(viewW * 0.5));
    glowCanvas.height = Math.max(1, Math.floor(viewH * 0.5));
    wideGlowCanvas.width = Math.max(1, Math.floor(viewW * 0.25));
    wideGlowCanvas.height = Math.max(1, Math.floor(viewH * 0.25));
  }

  window.addEventListener("resize", resize);
  resize();

  const TEPALS_PER_LILY = 6;
  const U_SEGS = 10;
  const V_SEGS = 14;

  const vertCount = (U_SEGS + 1) * (V_SEGS + 1);
  const petalScreenX = new Float32Array(vertCount);
  const petalScreenY = new Float32Array(vertCount);
  const petalScreenZ = new Float32Array(vertCount);
  const petalAO = new Float32Array(vertCount);
  const petalSpot = new Float32Array(vertCount);
  const wX = new Float32Array(vertCount);
  const wY = new Float32Array(vertCount);
  const wZ = new Float32Array(vertCount);

  function normalize3(x, y, z) {
    const len = Math.hypot(x, y, z) || 1;
    return [x / len, y / len, z / len];
  }

  function cross3(ax, ay, az, bx, by, bz) {
    return [ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx];
  }

  function makeBasis(dx, dy, dz) {
    const up = normalize3(dx, dy, dz);
    const ref = Math.abs(up[1]) > 0.92 ? [0, 0, 1] : [0, 1, 0];
    const rightRaw = cross3(ref[0], ref[1], ref[2], up[0], up[1], up[2]);
    const right = normalize3(rightRaw[0], rightRaw[1], rightRaw[2]);
    const fwd = cross3(up[0], up[1], up[2], right[0], right[1], right[2]);
    return { right, up, fwd };
  }

  // Bouquet of 16 lilies (8 white + 8 red) arranged in 3 balanced 3D tiers:
  // - Upper crown ring: 4 lilies (2 white, 2 red)
  // - Middle ring: 6 lilies (3 white, 3 red)
  // - Outer lower ring: 6 lilies (3 white, 3 red)
  const LILIES = [];
  {
    // 1. Upper crown ring (4 lilies: 2 white, 2 red)
    const CROWN_COUNT = 4;
    for (let k = 0; k < CROWN_COUNT; k++) {
      const a = (k / CROWN_COUNT) * Math.PI * 2 + 0.32;
      const r = 0.42;
      const cx = Math.cos(a) * r;
      const cz = Math.sin(a) * r;
      const cy = 0.34 + 0.04 * Math.sin(k * 1.9);
      const tiltOut = 0.32;
      LILIES.push({
        cx,
        cy,
        cz,
        basis: makeBasis(Math.cos(a) * tiltOut, 0.94, Math.sin(a) * tiltOut),
        scale: 0.88 + 0.03 * Math.cos(k * 1.5),
        azOffset: a * 0.6 + k * 0.45,
        delay: k * 0.02,
        isRed: k % 2 === 1,
      });
    }

    // 2. Middle ring (6 lilies: 3 white, 3 red)
    const MID_COUNT = 6;
    for (let k = 0; k < MID_COUNT; k++) {
      const a = (k / MID_COUNT) * Math.PI * 2 + 0.18;
      const r = 0.84;
      const cx = Math.cos(a) * r;
      const cz = Math.sin(a) * r;
      const cy = 0.08 + 0.06 * Math.sin(k * 2.1);
      const tiltOut = 0.6;
      LILIES.push({
        cx,
        cy,
        cz,
        basis: makeBasis(Math.cos(a) * tiltOut, 0.8, Math.sin(a) * tiltOut),
        scale: 0.84 + 0.04 * Math.cos(k * 1.7),
        azOffset: a * 0.7 + k * 0.4,
        delay: 0.04 + k * 0.02,
        isRed: k % 2 === 0,
      });
    }

    // 3. Outer lower ring (6 lilies: 3 white, 3 red, staggered between middle lilies)
    const OUTER_COUNT = 6;
    for (let k = 0; k < OUTER_COUNT; k++) {
      const a = (k / OUTER_COUNT) * Math.PI * 2 + 0.7;
      const r = 1.22;
      const cx = Math.cos(a) * r;
      const cz = Math.sin(a) * r;
      const cy = -0.22 + 0.06 * Math.cos(k * 1.8);
      const tiltOut = 0.88;
      LILIES.push({
        cx,
        cy,
        cz,
        basis: makeBasis(Math.cos(a) * tiltOut, 0.52, Math.sin(a) * tiltOut),
        scale: 0.8 + 0.04 * Math.sin(k * 1.4),
        azOffset: a * 0.8 + k * 0.5,
        delay: 0.08 + k * 0.02,
        isRed: k % 2 === 1,
      });
    }
  }

  // Slender arching lily leaves below the 16-flower bouquet
  const LEAVES = [];
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * Math.PI * 2 + 0.35;
    LEAVES.push({
      cx: Math.cos(a) * 0.2,
      cy: -0.52 - (i % 2) * 0.09,
      cz: Math.sin(a) * 0.2,
      az: a,
      len: 0.78 + (i % 3) * 0.1,
      width: 0.105,
      arch: 0.6 + (i % 2) * 0.12,
    });
  }

  // Ambient drifting white, crimson, rose, and golden sparkles around the bouquet
  const SPARKLE_COUNT = 54;
  const sparkleChars = [".", "*", "+", "·", "°", "x"];
  const sparkleColors = [
    [255, 255, 255],
    [255, 88, 108],
    [255, 190, 198],
    [255, 218, 138],
  ];
  const sparkles = [];
  for (let i = 0; i < SPARKLE_COUNT; i++) {
    const angle = (i / SPARKLE_COUNT) * Math.PI * 2 + (i % 3) * 0.4;
    const dist = 0.38 + (0.21 * ((i * 13) % 11)) / 11;
    sparkles.push({
      angle,
      dist,
      speed: 0.2 + (0.18 * ((i * 5) % 7)) / 7,
      phase: i * 1.37,
      ch: sparkleChars[i % sparkleChars.length],
      rgb: sparkleColors[i % sparkleColors.length],
    });
  }

  function transformAndProject(
    x,
    y,
    z,
    cosX,
    sinX,
    cosY,
    sinY,
    scalePx,
    centerCol,
    centerRow
  ) {
    const x1 = x * cosY + z * sinY;
    const z1 = -x * sinY + z * cosY;
    const y2 = y * cosX - z1 * sinX;
    const z2 = y * sinX + z1 * cosX;

    const camDist = 5.4;
    const persp = camDist / (camDist - z2);
    const px = x1 * scalePx * persp;
    const py = -y2 * scalePx * persp;

    return {
      gx: centerCol + px / cellW,
      gy: centerRow + py / cellH,
      gz: z2,
      wx: x1,
      wy: y2,
      wz: z2,
    };
  }

  function rasterizeTri(
    ax,
    ay,
    az,
    aao,
    aspot,
    bx,
    by,
    bz,
    bao,
    bspot,
    cx,
    cy,
    cz,
    cao,
    cspot,
    lum,
    petalId,
    cellType
  ) {
    const minX = Math.max(0, Math.floor(Math.min(ax, bx, cx)));
    const maxX = Math.min(cols - 1, Math.ceil(Math.max(ax, bx, cx)));
    const minY = Math.max(0, Math.floor(Math.min(ay, by, cy)));
    const maxY = Math.min(rows - 1, Math.ceil(Math.max(ay, by, cy)));

    const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (Math.abs(area) < 1e-5) return;
    const invArea = 1 / area;

    for (let r = minY; r <= maxY; r++) {
      const py = r + 0.5;
      for (let c = minX; c <= maxX; c++) {
        const px = c + 0.5;
        const w0 = ((bx - px) * (cy - py) - (by - py) * (cx - px)) * invArea;
        const w1 = ((cx - px) * (ay - py) - (cy - py) * (ax - px)) * invArea;
        const w2 = 1 - w0 - w1;

        if (w0 >= -0.002 && w1 >= -0.002 && w2 >= -0.002) {
          const z = w0 * az + w1 * bz + w2 * cz;
          const idx = r * cols + c;
          if (z > zBuf[idx]) {
            zBuf[idx] = z;
            lumBuf[idx] = lum;
            aoBuf[idx] = w0 * aao + w1 * bao + w2 * cao;
            spotBuf[idx] = w0 * aspot + w1 * bspot + w2 * cspot;
            typeBuf[idx] = cellType;
            petalIdBuf[idx] = petalId;
          }
        }
      }
    }
  }

  function plotPoint(gx, gy, gz, lum, cellType, petalId, radiusCols = 0) {
    const cx = Math.round(gx);
    const cy = Math.round(gy);
    for (let dy = -radiusCols; dy <= radiusCols; dy++) {
      const r = cy + dy;
      if (r < 0 || r >= rows) continue;
      for (let dx = -radiusCols; dx <= radiusCols; dx++) {
        if (dx * dx + dy * dy > radiusCols * radiusCols + 0.25) continue;
        const c = cx + dx;
        if (c < 0 || c >= cols) continue;
        const idx = r * cols + c;
        if (gz > zBuf[idx]) {
          zBuf[idx] = gz;
          lumBuf[idx] = lum;
          aoBuf[idx] = 1.0;
          spotBuf[idx] = 0;
          typeBuf[idx] = cellType;
          petalIdBuf[idx] = petalId;
        }
      }
    }
  }

  function renderLilyBouquet(bloom, flowerScale, rotX, rotY, centerCol, centerRow) {
    const cosX = Math.cos(rotX);
    const sinX = Math.sin(rotX);
    const cosY = Math.cos(rotY);
    const sinY = Math.sin(rotY);

    const baseDim = Math.min(viewW, viewH);
    const scalePx = baseDim * 0.23 * flowerScale;

    const lx = -0.55;
    const ly = 0.68;
    const lz = 0.48;
    const lLen = Math.hypot(lx, ly, lz);
    const lnx = lx / lLen;
    const lny = ly / lLen;
    const lnz = lz / lLen;

    // 1. Slender stems connecting the 16 lilies into a bouquet
    const stemBaseX = 0;
    const stemBaseY = -1.02;
    const stemBaseZ = 0;
    const STEM_SEGS = 16;
    for (let li = 0; li < LILIES.length; li++) {
      const lily = LILIES[li];
      const ctrlX = lily.cx * 0.44;
      const ctrlY = lerp(lily.cy, stemBaseY, 0.46) - 0.08;
      const ctrlZ = lily.cz * 0.44;

      for (let s = 0; s <= STEM_SEGS; s++) {
        const t = s / STEM_SEGS;
        const it = 1 - t;
        const sx = it * it * lily.cx + 2 * it * t * ctrlX + t * t * stemBaseX;
        const sy = it * it * lily.cy + 2 * it * t * ctrlY + t * t * stemBaseY;
        const sz = it * it * lily.cz + 2 * it * t * ctrlZ + t * t * stemBaseZ;
        const proj = transformAndProject(
          sx,
          sy,
          sz,
          cosX,
          sinX,
          cosY,
          sinY,
          scalePx,
          centerCol,
          centerRow
        );
        const shade = 0.36 + 0.38 * (1 - t);
        plotPoint(proj.gx, proj.gy, proj.gz, shade, 3, -10 - li, 0);
      }
    }

    // 2. Subtle arching lily leaves at the lower bouquet
    const leafGrow = smoothstep(0.05, 0.65, bloom);
    if (leafGrow > 0.02) {
      const L_V = 8;
      const L_U = 2;
      for (let lv = 0; lv < LEAVES.length; lv++) {
        const leaf = LEAVES[lv];
        const cosA = Math.cos(leaf.az);
        const sinA = Math.sin(leaf.az);
        const len = leaf.len * (0.45 + 0.55 * leafGrow);

        for (let iv = 0; iv <= L_V; iv++) {
          const v = iv / L_V;
          const wEnv = Math.sin(Math.pow(v, 0.72) * Math.PI);
          for (let iu = 0; iu <= L_U; iu++) {
            const u = (iu / L_U) * 2 - 1;
            const idx = iv * (L_U + 1) + iu;
            const side = u * leaf.width * wEnv;
            const rDist = v * len * Math.sin(0.55 + v * leaf.arch);
            const hDist = v * len * Math.cos(0.55 + v * leaf.arch * 1.15);

            const wx = leaf.cx + cosA * rDist - sinA * side;
            const wz = leaf.cz + sinA * rDist + cosA * side;
            const wy = leaf.cy + hDist;

            const proj = transformAndProject(
              wx,
              wy,
              wz,
              cosX,
              sinX,
              cosY,
              sinY,
              scalePx,
              centerCol,
              centerRow
            );
            petalScreenX[idx] = proj.gx;
            petalScreenY[idx] = proj.gy;
            petalScreenZ[idx] = proj.gz;
            petalAO[idx] = 0.35 + 0.65 * v;
            petalSpot[idx] = 0;
            wX[idx] = proj.wx;
            wY[idx] = proj.wy;
            wZ[idx] = proj.wz;
          }
        }

        for (let iv = 0; iv < L_V; iv++) {
          for (let iu = 0; iu < L_U; iu++) {
            const i0 = iv * (L_U + 1) + iu;
            const i1 = i0 + 1;
            const i2 = i0 + (L_U + 1);
            const i3 = i2 + 1;
            const lum = 0.22 + 0.35 * ((iv + 0.5) / L_V);
            rasterizeTri(
              petalScreenX[i0],
              petalScreenY[i0],
              petalScreenZ[i0],
              petalAO[i0],
              0,
              petalScreenX[i1],
              petalScreenY[i1],
              petalScreenZ[i1],
              petalAO[i1],
              0,
              petalScreenX[i2],
              petalScreenY[i2],
              petalScreenZ[i2],
              petalAO[i2],
              0,
              lum,
              -20 - lv,
              3
            );
            rasterizeTri(
              petalScreenX[i1],
              petalScreenY[i1],
              petalScreenZ[i1],
              petalAO[i1],
              0,
              petalScreenX[i3],
              petalScreenY[i3],
              petalScreenZ[i3],
              petalAO[i3],
              0,
              petalScreenX[i2],
              petalScreenY[i2],
              petalScreenZ[i2],
              petalAO[i2],
              0,
              lum,
              -20 - lv,
              3
            );
          }
        }
      }
    }

    // 3. Render each of the 16 lilies (8 white + 8 red)
    for (let li = 0; li < LILIES.length; li++) {
      const lily = LILIES[li];
      const { right, up, fwd } = lily.basis;
      const localBloom = smoothstep(lily.delay, 0.82 + lily.delay * 0.75, bloom);

      for (let p = 0; p < TEPALS_PER_LILY; p++) {
        const isInner = p % 2 === 1;
        const az = p * (Math.PI / 3) + lily.azOffset;
        const cosAz = Math.cos(az);
        const sinAz = Math.sin(az);

        const globalPetalId = li * TEPALS_PER_LILY + p;

        // Lily tepal base radius and dimensions
        const rBase = lerp(0.014, isInner ? 0.028 : 0.04, localBloom) * lily.scale;
        const width =
          (isInner ? 0.275 : 0.232) * lily.scale * lerp(0.54, 1.04, localBloom);
        const length =
          (isInner ? 0.56 : 0.59) * lily.scale * lerp(0.84, 1.0, localBloom);

        const closedTilt = isInner ? 0.16 : 0.22;
        const openTilt = isInner ? 0.44 : 0.5;
        const baseTilt = lerp(closedTilt, openTilt, localBloom);

        for (let iv = 0; iv <= V_SEGS; iv++) {
          const v = iv / V_SEGS;
          // Lanceolate lily petal envelope: narrow throat, full belly, crisp pointed tip
          const wEnvBud = Math.sin(Math.pow(v, 0.85) * Math.PI) * 0.88;
          const wEnvOpen =
            Math.sin(Math.pow(v, 0.78) * Math.PI) * (1.06 - 0.18 * v);
          const wEnv = lerp(wEnvBud, wEnvOpen, localBloom);

          for (let iu = 0; iu <= U_SEGS; iu++) {
            const u = (iu / U_SEGS) * 2 - 1;
            const idx = iv * (U_SEGS + 1) + iu;

            const side = u * width * 0.5 * wEnv;

            // Funnel/throat cupping near base + signature lily midrib crease
            const throatCup =
              (1 - u * u) *
              (1 - v * 0.65) *
              lerp(0.04, 0.065, localBloom) *
              lily.scale;
            const midrib =
              (1 - Math.abs(u)) *
              0.024 *
              Math.sin(v * Math.PI) *
              lily.scale *
              localBloom;

            // Closed bud curves inward to form a pointed torpedo; open lily flares & recurves backward
            const budInward =
              (1 - localBloom) * Math.pow(v, 1.55) * (isInner ? 0.56 : 0.5);
            const flare =
              localBloom * Math.pow(v, 0.85) * (isInner ? 0.78 : 0.88);
            const recurve =
              localBloom *
              Math.pow(Math.max(0, v - 0.52) / 0.48, 1.75) *
              (isInner ? 0.62 : 0.76);
            const ruffle =
              0.018 *
              Math.sin(v * 11.0 + u * 2.4 + p * 1.7) *
              (u * u) *
              Math.sin(v * Math.PI) *
              localBloom;

            const angle = baseTilt + flare + recurve - budInward + ruffle;

            const radial = rBase + Math.sin(angle) * length * v - throatCup * 0.35;
            const height =
              Math.cos(angle) * length * v +
              midrib * 0.4 +
              (isInner ? 0.015 : 0.0) * lily.scale;

            // Local lily coordinates
            const lxLocal = cosAz * radial - sinAz * side;
            const lzLocal = sinAz * radial + cosAz * side;
            const lyLocal = height;

            // Map from lily local basis to bouquet 3D coordinates
            const bx =
              lily.cx +
              right[0] * lxLocal +
              up[0] * lyLocal +
              fwd[0] * lzLocal;
            const by =
              lily.cy +
              right[1] * lxLocal +
              up[1] * lyLocal +
              fwd[1] * lzLocal;
            const bz =
              lily.cz +
              right[2] * lxLocal +
              up[2] * lyLocal +
              fwd[2] * lzLocal;

            // Ambient occlusion: deep rich throat -> luminous open margins & tips
            const throatAO = lerp(0.14, 0.96, Math.pow(v, 0.82));
            const marginLight = 0.08 * (u * u) * localBloom;
            const tipGlow = Math.pow(v, 2.4) * 0.14 * localBloom;
            petalAO[idx] = clamp(throatAO + marginLight + tipGlow, 0.06, 1.0);

            // Subtle Oriental lily freckles/spots near the lower-mid throat
            const inSpotZone =
              v > 0.14 && v < 0.58 && Math.abs(u) < 0.64 && localBloom > 0.25;
            if (inSpotZone) {
              const sWave =
                Math.sin(u * 23.0 + v * 31.0 + globalPetalId * 4.7) *
                Math.cos(u * 17.0 - v * 27.0 + p * 3.1);
              petalSpot[idx] = sWave > 0.56 ? (sWave - 0.56) * 2.2 : 0;
            } else {
              petalSpot[idx] = 0;
            }

            const proj = transformAndProject(
              bx,
              by,
              bz,
              cosX,
              sinX,
              cosY,
              sinY,
              scalePx,
              centerCol,
              centerRow
            );
            petalScreenX[idx] = proj.gx;
            petalScreenY[idx] = proj.gy;
            petalScreenZ[idx] = proj.gz;
            wX[idx] = proj.wx;
            wY[idx] = proj.wy;
            wZ[idx] = proj.wz;
          }
        }

        for (let iv = 0; iv < V_SEGS; iv++) {
          const vMid = (iv + 0.5) / V_SEGS;
          const rimBoost = Math.pow(vMid, 3.6) * 0.13 * localBloom;

          for (let iu = 0; iu < U_SEGS; iu++) {
            const i0 = iv * (U_SEGS + 1) + iu;
            const i1 = i0 + 1;
            const i2 = i0 + (U_SEGS + 1);
            const i3 = i2 + 1;

            const e1x = wX[i1] - wX[i0];
            const e1y = wY[i1] - wY[i0];
            const e1z = wZ[i1] - wZ[i0];
            const e2x = wX[i2] - wX[i0];
            const e2y = wY[i2] - wY[i0];
            const e2z = wZ[i2] - wZ[i0];

            let nx = e1y * e2z - e1z * e2y;
            let ny = e1z * e2x - e1x * e2z;
            let nz = e1x * e2y - e1y * e2x;
            const nLen = Math.hypot(nx, ny, nz) || 1;
            nx /= nLen;
            ny /= nLen;
            nz /= nLen;

            if (nz < 0) {
              nx = -nx;
              ny = -ny;
              nz = -nz;
            }

            const diff = Math.max(0, nx * lnx + ny * lny + nz * lnz);
            const frontFill = Math.max(0, nz) * 0.18;
            const avgAO =
              (petalAO[i0] + petalAO[i1] + petalAO[i2] + petalAO[i3]) * 0.25;
            const budLift = (1 - localBloom) * 0.1;

            const lum = clamp(
              (0.11 + diff * 0.62 + frontFill) * avgAO + rimBoost + budLift,
              0.04,
              1.0
            );

            rasterizeTri(
              petalScreenX[i0],
              petalScreenY[i0],
              petalScreenZ[i0],
              petalAO[i0],
              petalSpot[i0],
              petalScreenX[i1],
              petalScreenY[i1],
              petalScreenZ[i1],
              petalAO[i1],
              petalSpot[i1],
              petalScreenX[i2],
              petalScreenY[i2],
              petalScreenZ[i2],
              petalAO[i2],
              petalSpot[i2],
              lum,
              globalPetalId,
              1
            );

            rasterizeTri(
              petalScreenX[i1],
              petalScreenY[i1],
              petalScreenZ[i1],
              petalAO[i1],
              petalSpot[i1],
              petalScreenX[i3],
              petalScreenY[i3],
              petalScreenZ[i3],
              petalAO[i3],
              petalSpot[i3],
              petalScreenX[i2],
              petalScreenY[i2],
              petalScreenZ[i2],
              petalAO[i2],
              petalSpot[i2],
              lum,
              globalPetalId,
              1
            );
          }
        }
      }

      // 6 long arching stamens + 1 central pistil per lily
      if (localBloom > 0.22) {
        const stamenVis = smoothstep(0.22, 0.78, localBloom);
        const FIL_STEPS = 7;

        for (let s = 0; s < 6; s++) {
          const sa = s * (Math.PI / 3) + lily.azOffset + Math.PI / 6;
          const cosS = Math.cos(sa);
          const sinS = Math.sin(sa);
          const reach = (0.17 + (s % 2) * 0.025) * lily.scale * stamenVis;
          const tipH = (0.36 + (s % 2) * 0.03) * lily.scale * (0.45 + 0.55 * stamenVis);

          let tipX = 0;
          let tipY = 0;
          let tipZ = 0;

          for (let k = 1; k <= FIL_STEPS; k++) {
            const ft = k / FIL_STEPS;
            const r = reach * Math.pow(ft, 1.35);
            const h = tipH * ft;
            const lxL = cosS * r;
            const lzL = sinS * r;

            const bx = lily.cx + right[0] * lxL + up[0] * h + fwd[0] * lzL;
            const by = lily.cy + right[1] * lxL + up[1] * h + fwd[1] * lzL;
            const bz = lily.cz + right[2] * lxL + up[2] * h + fwd[2] * lzL;

            if (k === FIL_STEPS) {
              tipX = bx;
              tipY = by;
              tipZ = bz;
            }

            const proj = transformAndProject(
              bx,
              by,
              bz,
              cosX,
              sinX,
              cosY,
              sinY,
              scalePx,
              centerCol,
              centerRow
            );
            plotPoint(
              proj.gx,
              proj.gy,
              proj.gz + 0.08,
              (0.48 + 0.42 * ft) * stamenVis,
              4,
              -2,
              0
            );
          }

          // Plump golden-amber anther bar at the tip of each stamen
          const tanX = -sinS * 0.028 * lily.scale;
          const tanZ = cosS * 0.028 * lily.scale;
          for (let a = -2; a <= 2; a++) {
            const f = a * 0.5;
            const ax =
              tipX + right[0] * tanX * f + up[0] * 0.01 * Math.abs(f) + fwd[0] * tanZ * f;
            const ay =
              tipY + right[1] * tanX * f + up[1] * 0.01 * Math.abs(f) + fwd[1] * tanZ * f;
            const az =
              tipZ + right[2] * tanX * f + up[2] * 0.01 * Math.abs(f) + fwd[2] * tanZ * f;
            const projA = transformAndProject(
              ax,
              ay,
              az,
              cosX,
              sinX,
              cosY,
              sinY,
              scalePx,
              centerCol,
              centerRow
            );
            plotPoint(
              projA.gx,
              projA.gy,
              projA.gz + 0.12,
              (0.82 + 0.18 * (1 - Math.abs(f))) * stamenVis,
              2,
              -2,
              0
            );
          }
        }

        // Central pistil rising slightly higher than the stamens
        const pistilH = 0.43 * lily.scale * (0.45 + 0.55 * stamenVis);
        for (let k = 1; k <= 8; k++) {
          const ft = k / 8;
          const h = pistilH * ft;
          const bx = lily.cx + up[0] * h;
          const by = lily.cy + up[1] * h;
          const bz = lily.cz + up[2] * h;
          const projP = transformAndProject(
            bx,
            by,
            bz,
            cosX,
            sinX,
            cosY,
            sinY,
            scalePx,
            centerCol,
            centerRow
          );
          const isStigma = k >= 7;
          plotPoint(
            projP.gx,
            projP.gy,
            projP.gz + 0.11,
            isStigma ? 0.96 * stamenVis : 0.58 * stamenVis,
            isStigma ? 2 : 4,
            -3,
            0
          );
        }
      }
    }
  }

  function pruneSpecks() {
    for (let r = 1; r < rows - 1; r++) {
      const off = r * cols;
      for (let c = 1; c < cols - 1; c++) {
        const idx = off + c;
        if (typeBuf[idx] !== 1) continue;
        let card = 0;
        if (typeBuf[idx - 1] !== 0) card++;
        if (typeBuf[idx + 1] !== 0) card++;
        if (typeBuf[idx - cols] !== 0) card++;
        if (typeBuf[idx + cols] !== 0) card++;
        if (card <= 1) {
          typeBuf[idx] = 0;
        }
      }
    }
  }

  function applyInterPetalShadows() {
    for (let r = 2; r < rows - 2; r++) {
      const off = r * cols;
      for (let c = 2; c < cols - 2; c++) {
        const idx = off + c;
        if (typeBuf[idx] !== 1) continue;
        const z = zBuf[idx];
        const pid = petalIdBuf[idx];

        let maxNeighborZ = z;
        const nIdx = [
          idx - 1,
          idx + 1,
          idx - cols,
          idx + cols,
          idx - 2,
          idx + 2,
          idx - 2 * cols,
          idx + 2 * cols,
        ];
        for (let k = 0; k < nIdx.length; k++) {
          const ni = nIdx[k];
          if (typeBuf[ni] === 1 && petalIdBuf[ni] !== pid && zBuf[ni] > maxNeighborZ) {
            maxNeighborZ = zBuf[ni];
          }
        }
        const dz = maxNeighborZ - z;
        if (dz > 0.05) {
          const shadow = clamp(1 - dz * 1.85, 0.16, 1);
          lumBuf[idx] *= shadow;
          aoBuf[idx] *= shadow;
        }
      }
    }
  }

  function getOutlineChar(c, r) {
    let gx = 0;
    let gy = 0;
    for (let dy = -1; dy <= 1; dy++) {
      const rr = r + dy;
      if (rr < 0 || rr >= rows) continue;
      const wY = dy === 0 ? 2 : 1;
      for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dy === 0) continue;
        const cc = c + dx;
        if (cc < 0 || cc >= cols) continue;
        if (typeBuf[rr * cols + cc] !== 0) {
          const wX = dx === 0 ? 2 : 1;
          gx += dx * wY;
          gy += dy * wX;
        }
      }
    }

    const ax = Math.abs(gx);
    const ay = Math.abs(gy);
    if (ax < 0.01 && ay < 0.01) return "*";
    if (ax < ay * 0.45) return "-";
    if (ay < ax * 0.45) return "|";
    return gx * gy > 0 ? "/" : "\\";
  }

  // Dual botanical palette:
  // - Red lily: deep velvet burgundy throat -> rich crimson-scarlet -> luminous coral-red highlights
  // - White lily: soft celadon-pearl throat -> alabaster-ivory midtones -> pure snow-white highlights
  function getPetalColor(lum, ao, petalId, spot) {
    const lilyIdx = petalId >= 0 ? Math.floor(petalId / TEPALS_PER_LILY) : 0;
    const isRed = LILIES[lilyIdx] ? LILIES[lilyIdx].isRed : false;
    const warmth = Math.sin(lilyIdx * 1.4 + petalId * 0.6) * 0.5 + 0.5;
    let shade = clamp(lum * (0.4 + 0.6 * ao), 0, 1);

    if (isRed) {
      if (spot > 0.05) {
        shade = clamp(shade * (1 - spot * 0.36), 0.05, 1);
      }

      // Deep velvet burgundy / garnet throat shadows
      if (shade < 0.24) {
        const t = shade / 0.24;
        const r = Math.round(lerp(56, 150, t) + warmth * 8);
        const g = Math.round(lerp(6, 14, t));
        const b = Math.round(lerp(14, 28, t) + (1 - warmth) * 8);
        return `rgb(${clamp(r, 0, 255)},${clamp(g, 0, 255)},${clamp(b, 0, 255)})`;
      }

      // Rich crimson / scarlet-ruby midtones
      if (shade < 0.66) {
        const t = (shade - 0.24) / 0.42;
        const r = Math.round(lerp(150, 240, t));
        const g = Math.round(lerp(14, 42, t) + warmth * 12 * t);
        const b = Math.round(lerp(28, 56, t) + (1 - warmth) * 10 * (1 - t * 0.4));
        return `rgb(${clamp(r, 0, 255)},${clamp(g, 0, 255)},${clamp(b, 0, 255)})`;
      }

      // Luminous vermilion-scarlet & warm coral-red highlights on recurved margins
      const t = (shade - 0.66) / 0.34;
      const r = Math.round(lerp(240, 255, t));
      const g = Math.round(lerp(42, 142 + warmth * 16, t));
      const b = Math.round(lerp(56, 152, t));
      return `rgb(${clamp(r, 0, 255)},${clamp(g, 0, 255)},${clamp(b, 0, 255)})`;
    }

    // White lily palette
    if (spot > 0.05) {
      shade = clamp(shade * (1 - spot * 0.22), 0.06, 1);
    }

    // Delicate celadon-pearl / soft silver-sage throat shadows
    if (shade < 0.24) {
      const t = shade / 0.24;
      const r = Math.round(lerp(62, 148, t) + warmth * 6);
      const g = Math.round(lerp(76, 166, t) + warmth * 6);
      const b = Math.round(lerp(68, 158, t) + (1 - warmth) * 8);
      return `rgb(${clamp(r, 0, 255)},${clamp(g, 0, 255)},${clamp(b, 0, 255)})`;
    }

    // Luminous alabaster / ivory-silk midtones
    if (shade < 0.66) {
      const t = (shade - 0.24) / 0.42;
      const r = Math.round(lerp(148, 232, t) + warmth * 6 * t);
      const g = Math.round(lerp(166, 238, t) + warmth * 4 * t);
      const b = Math.round(lerp(158, 242, t) + (1 - warmth) * 8);
      return `rgb(${clamp(r, 0, 255)},${clamp(g, 0, 255)},${clamp(b, 0, 255)})`;
    }

    // Pure glowing snow-white highlights on open recurved margins
    const t = (shade - 0.66) / 0.34;
    const r = Math.round(lerp(232, 255, t));
    const g = Math.round(lerp(238, 255, t));
    const b = Math.round(lerp(242, 255, t));
    return `rgb(${clamp(r, 0, 255)},${clamp(g, 0, 255)},${clamp(b, 0, 255)})`;
  }

  function getPetalChar(lum, c, r, spot) {
    if (spot > 0.35) return "*";
    if (lum < 0.09) return ".";
    if (lum < 0.17) return (c + r) % 3 === 0 ? ":" : ".";
    if (lum < 0.68) {
      const phase = (c + r * 5) % PHRASE.length;
      const ch = PHRASE[phase];
      if (ch === " ") return lum > 0.4 ? " " : ".";
      return ch;
    }
    if (lum < 0.77) return "o";
    if (lum < 0.88) return "X";
    return "%";
  }

  function drawIntroText(text, alpha, centerCol, centerRow, pulseGlow) {
    const startCol = Math.round(centerCol - text.length * 0.5);
    const row = Math.round(centerRow);
    ctx.save();
    ctx.font = `600 ${fontSize}px "Cascadia Mono", "Fira Code", "JetBrains Mono", "Consolas", monospace`;
    ctx.textBaseline = "top";
    ctx.fillStyle = `rgba(255, 244, 246, ${alpha})`;
    if (pulseGlow) {
      ctx.shadowColor = "rgba(235, 70, 90, 0.9)";
      ctx.shadowBlur = 14;
    }
    for (let i = 0; i < text.length; i++) {
      ctx.fillText(text[i], (startCol + i) * cellW, row * cellH);
    }
    ctx.restore();
  }

  // Top ASCII-style bloom reveal of "Asteria" when the lilies are fully open
  function drawNameReveal(t, elapsed) {
    const OPEN_START = 7.35;
    const OPEN_END = 17.35;
    if (t < OPEN_START || t > OPEN_END) return;

    const minDim = Math.min(viewW, viewH);
    const nameSize = clamp(Math.round(minDim / 22), 20, 42);
    const yPos = clamp(viewH * 0.105, 26, 92);
    const cx = viewW * 0.5;

    let displayText = "";
    let alpha = 1.0;
    let expandT = 1.0;
    let flourishAlpha = 0.0;

    if (t < 7.72) {
      // Blinking cursor spark at the top center before unfolding
      const blink = Math.floor((t - OPEN_START) * 8) % 2 === 0 ? "_" : " ";
      displayText = blink;
      alpha = smoothstep(OPEN_START, OPEN_START + 0.14, t);
      expandT = 0.0;
    } else if (t < 8.58) {
      // Unfolding character by character in the same typing-bloom style
      const p = (t - 7.72) / 0.86;
      const count = clamp(Math.ceil(p * NAME_TEXT.length), 1, NAME_TEXT.length);
      const showCursor = count < NAME_TEXT.length || Math.floor((t - 7.72) * 7) % 2 === 0;
      displayText = NAME_TEXT.slice(0, count) + (showCursor ? "_" : "");
      alpha = 1.0;
      expandT = easeInOutCubic(smoothstep(0.35, 1.0, p));
      flourishAlpha = smoothstep(0.6, 1.0, p);
    } else if (t < 16.45) {
      // Fully opened, softly breathing & glowing
      displayText = NAME_TEXT;
      alpha = 1.0;
      expandT = 1.0;
      flourishAlpha = 1.0;
    } else {
      // Unhurried folding back right before the lilies start closing
      const p = (t - 16.45) / (OPEN_END - 16.45);
      const remain = Math.max(0, Math.ceil((1 - p) * NAME_TEXT.length));
      displayText = remain > 0 ? NAME_TEXT.slice(0, remain) + "_" : "_";
      alpha = 1 - smoothstep(0.68, 1.0, p);
      expandT = 1 - easeInOutCubic(clamp(p * 1.2, 0, 1));
      flourishAlpha = Math.max(0, 1 - p * 2.2);
    }

    const pulse = 0.88 + 0.12 * Math.sin(elapsed * 2.4);
    const tracking = lerp(1.0, nameSize * 0.3, expandT);

    ctx.save();
    ctx.font = `600 ${nameSize}px "Cascadia Mono", "Fira Code", "JetBrains Mono", "Consolas", monospace`;
    ctx.textBaseline = "middle";
    ctx.textAlign = "center";

    // Measure individual characters so letter-spacing unfolds smoothly from the center
    const chars = Array.from(displayText);
    const widths = chars.map((ch) => ctx.measureText(ch).width);
    const totalW =
      widths.reduce((acc, w) => acc + w, 0) +
      Math.max(0, chars.length - 1) * tracking;

    ctx.shadowColor = `rgba(235, 62, 84, ${(0.92 * alpha * pulse).toFixed(3)})`;
    ctx.shadowBlur = 18;
    ctx.fillStyle = `rgba(255, 246, 248, ${(alpha * pulse).toFixed(3)})`;

    let cursorX = cx - totalW * 0.5;
    for (let i = 0; i < chars.length; i++) {
      const w = widths[i];
      ctx.fillText(chars[i], cursorX + w * 0.5, yPos);
      cursorX += w + tracking;
    }

    // Delicate flanking ASCII sparkles around "Asteria" once opened
    if (flourishAlpha > 0.02) {
      const subSize = clamp(Math.round(nameSize * 0.52), 11, 20);
      ctx.font = `600 ${subSize}px "Cascadia Mono", "Fira Code", "JetBrains Mono", "Consolas", monospace`;
      const twinkleL = 0.55 + 0.45 * Math.sin(elapsed * 3.2);
      const twinkleR = 0.55 + 0.45 * Math.sin(elapsed * 3.2 + 1.6);
      const offset = totalW * 0.5 + nameSize * 0.85;

      ctx.fillStyle = `rgba(255, 165, 175, ${(flourishAlpha * twinkleL * 0.9).toFixed(3)})`;
      ctx.fillText("· *", cx - offset, yPos);

      ctx.fillStyle = `rgba(255, 165, 175, ${(flourishAlpha * twinkleR * 0.9).toFixed(3)})`;
      ctx.fillText("* ·", cx + offset, yPos);
    }

    ctx.restore();
  }

  function drawSparkles(elapsed, bloom, centerCol, centerRow) {
    if (bloom < 0.22) return;
    const vis = smoothstep(0.22, 0.72, bloom);
    const baseDim = Math.min(viewW, viewH);

    ctx.save();
    ctx.font = `600 ${fontSize}px "Cascadia Mono", "Fira Code", "JetBrains Mono", "Consolas", monospace`;
    ctx.textBaseline = "top";

    for (let i = 0; i < sparkles.length; i++) {
      const sp = sparkles[i];
      const drift = (elapsed * sp.speed + sp.phase) % (Math.PI * 2);
      const radiusPx =
        baseDim * (sp.dist + 0.05 * Math.sin(drift)) * (0.65 + 0.35 * bloom);
      const a = sp.angle + elapsed * 0.14;
      const gx = Math.round(centerCol + (Math.cos(a) * radiusPx) / cellW);
      const gy = Math.round(
        centerRow + (Math.sin(a) * radiusPx * 0.82 - Math.sin(drift) * 14) / cellH
      );

      if (gx < 1 || gx >= cols - 1 || gy < 1 || gy >= rows - 1) continue;
      if (typeBuf[gy * cols + gx] !== 0) continue;

      const twinkle =
        0.35 +
        0.65 * Math.pow(0.5 + 0.5 * Math.sin(elapsed * 3.1 + sp.phase * 2), 2);
      const alpha = (vis * twinkle * 0.85).toFixed(2);
      const [r, g, b] = sp.rgb;
      ctx.fillStyle = `rgba(${r},${g},${b},${alpha})`;
      ctx.fillText(sp.ch, gx * cellW, gy * cellH);
    }
    ctx.restore();
  }

  function getAnimationState(timeSec) {
    const t = ((timeSec % LOOP_DURATION) + LOOP_DURATION) % LOOP_DURATION;

    if (t < 0.48) {
      const blink = Math.floor(t * 5) % 2 === 0 ? "_" : " ";
      return { t, mode: "text", text: "hi." + blink, alpha: 1 };
    }
    if (t < 0.72) {
      return { t, mode: "text", text: "blo_", alpha: 1 };
    }
    if (t < 1.05) {
      return { t, mode: "text", text: "bloom", alpha: 1 };
    }

    // 1. Bud bouquet appears
    if (t < 1.85) {
      const p = easeInOutCubic((t - 1.05) / 0.8);
      return {
        t,
        mode: "flower",
        bloom: 0,
        scale: lerp(0.16, 0.58, p),
        rotY: t * 0.32,
        rotX: lerp(0.24, 0.34, p),
      };
    }

    // 2. Buds swell & gently tilt
    if (t < 3.8) {
      const p = easeInOutCubic((t - 1.85) / 1.95);
      return {
        t,
        mode: "flower",
        bloom: lerp(0.0, 0.12, p),
        scale: lerp(0.58, 0.86, p),
        rotY: t * 0.32,
        rotX: lerp(0.34, 0.48, p),
      };
    }

    // 3. Staggered opening into 16 full white and red lilies
    if (t < 7.4) {
      const p = easeInOutCubic((t - 3.8) / 3.6);
      return {
        t,
        mode: "flower",
        bloom: lerp(0.12, 1.0, p),
        scale: lerp(0.86, 1.12, p),
        rotY: t * 0.32,
        rotX: lerp(0.48, 0.62, p),
      };
    }

    // 4. Long, unhurried full bloom hold (10 seconds!) with "Asteria" revealed above
    if (t < 17.4) {
      const holdElapsed = t - 7.4;
      const sway = Math.sin(holdElapsed * 0.85) * 0.045;
      const breathe = Math.sin(holdElapsed * 1.1) * 0.015;
      return {
        t,
        mode: "flower",
        bloom: 1.0,
        scale: 1.12 + breathe,
        rotY: t * 0.32,
        rotX: 0.62 + sway,
      };
    }

    // 5. Gentle, unhurried closing back into buds
    if (t < 20.4) {
      const p = easeInOutCubic((t - 17.4) / 3.0);
      return {
        t,
        mode: "flower",
        bloom: lerp(1.0, 0.0, p),
        scale: lerp(1.12, 0.56, p),
        rotY: t * 0.32,
        rotX: lerp(0.62, 0.3, p),
      };
    }

    // 6. Shrink & outro text
    if (t < 21.15) {
      const p = easeInOutCubic((t - 20.4) / 0.75);
      return {
        t,
        mode: "flower",
        bloom: 0,
        scale: lerp(0.56, 0.14, p),
        rotY: t * 0.32,
        rotX: 0.3,
      };
    }
    if (t < 21.48) {
      return { t, mode: "text", text: "bloom", alpha: 1 };
    }
    if (t < 21.74) {
      return { t, mode: "text", text: "blo_", alpha: 1 };
    }
    return { t, mode: "text", text: "hi._", alpha: 1 };
  }

  const startTime = performance.now() * 0.001;

  function frame(nowMs) {
    const now = nowMs * 0.001;
    const elapsed = now - startTime;

    if (!isDragging && now - lastInteractionTime > 1.8) {
      targetOffsetX *= 0.96;
      targetOffsetY *= 0.96;
    }
    dragOffsetX = lerp(dragOffsetX, targetOffsetX, 0.12);
    dragOffsetY = lerp(dragOffsetY, targetOffsetY, 0.12);

    ctx.fillStyle = "#000000";
    ctx.fillRect(0, 0, viewW, viewH);

    const centerCol = cols * 0.5;
    // Slight downward shift so the top "Asteria" reveal has clean breathing room above the bouquet
    const centerRow = rows * 0.57;
    const state = getAnimationState(elapsed);

    if (state.mode === "text") {
      drawIntroText(state.text, state.alpha, centerCol, rows * 0.5, true);
      requestAnimationFrame(frame);
      return;
    }

    zBuf.fill(-1e9);
    lumBuf.fill(0);
    aoBuf.fill(0);
    spotBuf.fill(0);
    typeBuf.fill(0);
    petalIdBuf.fill(-1);

    renderLilyBouquet(
      state.bloom,
      state.scale,
      state.rotX + dragOffsetX,
      state.rotY + dragOffsetY,
      centerCol,
      centerRow
    );
    pruneSpecks();
    applyInterPetalShadows();

    // Subtle glowing radial crimson & pearl aura behind the open lily bouquet
    if (state.bloom > 0.1) {
      const auraR = Math.min(viewW, viewH) * 0.52 * state.scale;
      const cxPx = centerCol * cellW;
      const cyPx = centerRow * cellH;
      const grad = ctx.createRadialGradient(
        cxPx,
        cyPx,
        auraR * 0.05,
        cxPx,
        cyPx,
        auraR
      );
      grad.addColorStop(
        0,
        `rgba(220, 48, 68, ${(0.16 * state.bloom).toFixed(3)})`
      );
      grad.addColorStop(
        0.55,
        `rgba(185, 130, 145, ${(0.08 * state.bloom).toFixed(3)})`
      );
      grad.addColorStop(1, "rgba(0, 0, 0, 0)");
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, viewW, viewH);
    }

    ctx.font = `600 ${fontSize}px "Cascadia Mono", "Fira Code", "JetBrains Mono", "Consolas", monospace`;
    ctx.textBaseline = "top";

    for (let r = 0; r < rows; r++) {
      const y = r * cellH;
      const rowOffset = r * cols;
      for (let c = 0; c < cols; c++) {
        const idx = rowOffset + c;
        const kind = typeBuf[idx];
        if (kind === 0) continue;

        const x = c * cellW;

        if (kind === 3) {
          const lum = lumBuf[idx];
          const ch = lum > 0.45 ? "|" : (c + r) % 2 === 0 ? ":" : ".";
          const gVal = Math.round(lerp(56, 138, clamp(lum, 0, 1)));
          const rVal = Math.round(lerp(18, 52, clamp(lum, 0, 1)));
          const bVal = Math.round(lerp(36, 72, clamp(lum, 0, 1)));
          ctx.fillStyle = `rgb(${rVal},${gVal},${bVal})`;
          ctx.fillText(ch, x, y);
          continue;
        }

        if (kind === 4) {
          const lum = lumBuf[idx];
          const ch = lum > 0.72 ? ":" : ".";
          ctx.fillStyle = lum > 0.75 ? "#f5f2e6" : "#d8d6c4";
          ctx.fillText(ch, x, y);
          continue;
        }

        if (kind === 2) {
          const ch = lumBuf[idx] > 0.85 ? "X" : lumBuf[idx] > 0.68 ? "*" : "x";
          ctx.fillStyle = lumBuf[idx] > 0.86 ? "#fff06b" : "#ffae2b";
          ctx.fillText(ch, x, y);
          continue;
        }

        const isEdge =
          c === 0 ||
          c === cols - 1 ||
          r === 0 ||
          r === rows - 1 ||
          typeBuf[idx - 1] === 0 ||
          typeBuf[idx + 1] === 0 ||
          typeBuf[idx - cols] === 0 ||
          typeBuf[idx + cols] === 0;

        const pid = petalIdBuf[idx];
        if (isEdge) {
          const ch = getOutlineChar(c, r);
          const lilyIdx = pid >= 0 ? Math.floor(pid / TEPALS_PER_LILY) : -1;
          const isRed = lilyIdx >= 0 && LILIES[lilyIdx] ? LILIES[lilyIdx].isRed : false;
          ctx.fillStyle = isRed ? "#ffd4d8" : "#ffffff";
          ctx.fillText(ch, x, y);
          continue;
        }

        const lum = lumBuf[idx];
        const ao = aoBuf[idx];
        const spot = spotBuf[idx];
        const ch = getPetalChar(lum, c, r, spot);
        ctx.fillStyle = getPetalColor(lum, ao, pid, spot);
        ctx.fillText(ch, x, y);
      }
    }

    drawSparkles(elapsed, state.bloom, centerCol, centerRow);
    drawNameReveal(state.t, elapsed);

    // Dual-pass phosphor glow (tight neon bloom + wide soft aura)
    glowCtx.clearRect(0, 0, glowCanvas.width, glowCanvas.height);
    glowCtx.save();
    glowCtx.filter = "blur(5px)";
    glowCtx.drawImage(canvas, 0, 0, glowCanvas.width, glowCanvas.height);
    glowCtx.restore();

    wideGlowCtx.clearRect(0, 0, wideGlowCanvas.width, wideGlowCanvas.height);
    wideGlowCtx.save();
    wideGlowCtx.filter = "blur(14px)";
    wideGlowCtx.drawImage(
      glowCanvas,
      0,
      0,
      wideGlowCanvas.width,
      wideGlowCanvas.height
    );
    wideGlowCtx.restore();

    ctx.save();
    ctx.globalCompositeOperation = "screen";
    ctx.globalAlpha = 0.65;
    ctx.drawImage(glowCanvas, 0, 0, viewW, viewH);
    ctx.globalAlpha = 0.45;
    ctx.drawImage(wideGlowCanvas, 0, 0, viewW, viewH);
    ctx.restore();

    requestAnimationFrame(frame);
  }

  requestAnimationFrame(frame);
})();
