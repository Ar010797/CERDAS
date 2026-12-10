import { detectTablesAtAngle, DetectedTableBlockGeometry } from './localGridGrader';

export interface Point2D {
  x: number;
  y: number;
}

export interface McqQuadCorners {
  tl: Point2D;
  tr: Point2D;
  br: Point2D;
  bl: Point2D;
}

export interface NormalizedMcqBounds {
  top: number;
  left: number;
  bottom: number;
  right: number;
}

export interface PhotoQualityMetrics {
  avgLuma: number;
  contrastStd: number;
  blurVariance: number;
  skewAngleDeg: number;
  edgeClippingRisk: boolean;
  isTooDark: boolean;
  isBlurry: boolean;
  isTilted: boolean;
  isClipped: boolean;
  qualitySummary: string;
}

export interface McqQuadDetectionResult {
  gridDetected: boolean;
  tableCount: number;
  rowCount: number;
  quad: McqQuadCorners;
  normalizedBounds: NormalizedMcqBounds;
  skewAngleDeg: number;
  quality: PhotoQualityMetrics;
}

export interface PreparedMappedSheet {
  cacheKey: string;
  fileName: string;
  orientedWidth: number;
  orientedHeight: number;
  orientedOriginalDataUrl: string;
  orientedOriginalBlob: Blob;
  rectifiedMcqDataUrl: string;
  rectifiedMcqBlob: Blob;
  mcqWidth: number;
  mcqHeight: number;
  rectifiedSheetDataUrl: string;
  rectifiedSheetBlob: Blob;
  activeGradingDataUrl: string;
  activeGradingBlob: Blob;
  enhancedAiDataUrl: string;
  enhancedAiBlob: Blob;
  enhanced: boolean;
  activeWidth: number;
  activeHeight: number;
  detectedQuad: McqQuadCorners;
  detectedBounds: NormalizedMcqBounds;
  appliedBounds: NormalizedMcqBounds;
  gridDetected: boolean;
  tableCount: number;
  rowCount: number;
  quality: PhotoQualityMetrics;
  hasEssays: boolean;
  /** Re-crop/re-warp the cached oriented sheet in <30ms when teacher nudges crop edges */
  reapplyBounds: (bounds: NormalizedMcqBounds, hasEssaysNext: boolean) => Promise<PreparedMappedSheet>;
}

/**
 * Analyze grayscale brightness, contrast, Laplacian sharpness, and edge clipping risk.
 */
export function analyzeImageQualityFromGray(
  gray: Uint8Array,
  w: number,
  h: number,
  bounds?: NormalizedMcqBounds,
  skewAngleDeg = 0
): PhotoQualityMetrics {
  const xStart = Math.max(1, Math.floor(w * 0.08));
  const xEnd = Math.min(w - 2, Math.ceil(w * 0.92));
  const yStart = Math.max(1, Math.floor(h * 0.08));
  const yEnd = Math.min(h - 2, Math.ceil(h * 0.92));

  let sum = 0;
  let sumSq = 0;
  let lumaCount = 0;

  let lapSum = 0;
  let lapSumSq = 0;
  let lapCount = 0;

  const stride = w >= 480 ? 2 : 1;
  for (let y = yStart; y <= yEnd; y += stride) {
    const off = y * w;
    for (let x = xStart; x <= xEnd; x += stride) {
      const c = gray[off + x];
      sum += c;
      sumSq += c * c;
      lumaCount++;

      const lap = 4 * c - gray[off + x - 1] - gray[off + x + 1] - gray[off - w + x] - gray[off + w + x];
      lapSum += lap;
      lapSumSq += lap * lap;
      lapCount++;
    }
  }

  const avgLuma = lumaCount > 0 ? sum / lumaCount : 160;
  const contrastStd = lumaCount > 0 ? Math.sqrt(Math.max(0, sumSq / lumaCount - avgLuma * avgLuma)) : 50;
  const lapMean = lapCount > 0 ? lapSum / lapCount : 0;
  const blurVariance = lapCount > 0 ? Math.max(0, lapSumSq / lapCount - lapMean * lapMean) : 120;

  // Check if content sits flush against image edges (high dark density in outer 1.2% rim)
  let rimDark = 0;
  let rimTotal = 0;
  const rimY = Math.max(2, Math.round(h * 0.012));
  for (let x = Math.round(w * 0.08); x < Math.round(w * 0.92); x += 4) {
    for (let y = 1; y < rimY; y++) {
      rimTotal++;
      if (gray[y * w + x] < 95) rimDark++;
    }
    for (let y = h - rimY; y < h - 1; y++) {
      rimTotal++;
      if (gray[y * w + x] < 95) rimDark++;
    }
  }
  const rimRatio = rimTotal > 0 ? rimDark / rimTotal : 0;
  const boundsClipped = bounds
    ? bounds.left <= 0.008 || bounds.right >= 0.992 || bounds.top <= 0.008 || bounds.bottom >= 0.992
    : false;
  const edgeClippingRisk = boundsClipped || rimRatio > 0.36;

  const isTooDark = avgLuma < 56;
  const isBlurry = blurVariance < 38;
  const isTilted = Math.abs(skewAngleDeg) > 1.8;
  const isClipped = edgeClippingRisk;

  const warnings: string[] = [];
  if (isTooDark) warnings.push('terlalu gelap');
  if (isBlurry) warnings.push('kurang fokus / buram');
  if (isTilted) warnings.push(`miring ${Math.abs(skewAngleDeg).toFixed(1)}°`);
  if (isClipped) warnings.push('tepi terlalu mepet/terpotong');

  const qualitySummary =
    warnings.length === 0
      ? 'Pencahayaan cukup, fokus tajam, posisi lembar baik.'
      : `Perhatian: ${warnings.join(', ')}.`;

  return {
    avgLuma,
    contrastStd,
    blurVariance,
    skewAngleDeg,
    edgeClippingRisk,
    isTooDark,
    isBlurry,
    isTilted,
    isClipped,
    qualitySummary
  };
}

function unrotatePoint(px: number, py: number, w: number, h: number, angleDeg: number): Point2D {
  if (Math.abs(angleDeg) < 0.05) return { x: px, y: py };
  const rad = (angleDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const cx = w / 2;
  const cy = h / 2;
  const dx = px - cx;
  const dy = py - cy;
  return {
    x: cx + dx * cos + dy * sin,
    y: cy - dx * sin + dy * cos
  };
}

/**
 * Solve 8x8 linear system (Gaussian elimination with partial pivoting) for 2D projective homography:
 * dst (u,v) -> src (x,y)
 */
export function solveHomography8Dof(dstPts: Point2D[], srcPts: Point2D[]): number[] | null {
  if (dstPts.length !== 4 || srcPts.length !== 4) return null;
  const A: number[][] = [];
  const b: number[] = [];

  for (let i = 0; i < 4; i++) {
    const u = dstPts[i].x;
    const v = dstPts[i].y;
    const x = srcPts[i].x;
    const y = srcPts[i].y;

    A.push([u, v, 1, 0, 0, 0, -u * x, -v * x]);
    b.push(x);
    A.push([0, 0, 0, u, v, 1, -u * y, -v * y]);
    b.push(y);
  }

  const n = 8;
  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    let maxAbs = Math.abs(A[col][col]);
    for (let row = col + 1; row < n; row++) {
      const val = Math.abs(A[row][col]);
      if (val > maxAbs) {
        maxAbs = val;
        pivotRow = row;
      }
    }
    if (maxAbs < 1e-9) return null;

    if (pivotRow !== col) {
      [A[col], A[pivotRow]] = [A[pivotRow], A[col]];
      [b[col], b[pivotRow]] = [b[pivotRow], b[col]];
    }

    const pivot = A[col][col];
    for (let j = col; j < n; j++) A[col][j] /= pivot;
    b[col] /= pivot;

    for (let row = 0; row < n; row++) {
      if (row === col) continue;
      const factor = A[row][col];
      if (Math.abs(factor) < 1e-12) continue;
      for (let j = col; j < n; j++) {
        A[row][j] -= factor * A[col][j];
      }
      b[row] -= factor * b[col];
    }
  }

  return b; // [h0, h1, h2, h3, h4, h5, h6, h7], h8 = 1
}

/**
 * Pure grayscale 4-corner inverse perspective warp with bilinear sub-pixel sampling.
 */
export function warpPerspectiveGray(
  gray: Uint8Array,
  w: number,
  h: number,
  quad: McqQuadCorners,
  outW: number,
  outH: number
): Uint8Array {
  const dstPts: Point2D[] = [
    { x: 0, y: 0 },
    { x: outW - 1, y: 0 },
    { x: outW - 1, y: outH - 1 },
    { x: 0, y: outH - 1 }
  ];
  const srcPts: Point2D[] = [quad.tl, quad.tr, quad.br, quad.bl];
  const H = solveHomography8Dof(dstPts, srcPts);
  const out = new Uint8Array(outW * outH);
  out.fill(255);
  if (!H) return out;

  const [h0, h1, h2, h3, h4, h5, h6, h7] = H;
  for (let v = 0; v < outH; v++) {
    const rowOff = v * outW;
    const h1v = h1 * v + h2;
    const h4v = h4 * v + h5;
    const h7v = h7 * v + 1;
    for (let u = 0; u < outW; u++) {
      const denom = h6 * u + h7v;
      if (Math.abs(denom) < 1e-6) continue;
      const sx = (h0 * u + h1v) / denom;
      const sy = (h3 * u + h4v) / denom;
      if (sx < 0 || sx >= w - 1 || sy < 0 || sy >= h - 1) continue;

      const x0 = sx | 0;
      const y0 = sy | 0;
      const fx = sx - x0;
      const fy = sy - y0;
      const idx = y0 * w + x0;
      const p00 = gray[idx];
      const p10 = gray[idx + 1];
      const p01 = gray[idx + w];
      const p11 = gray[idx + w + 1];
      const top = p00 + (p10 - p00) * fx;
      const bot = p01 + (p11 - p01) * fx;
      out[rowOff + u] = Math.round(top + (bot - top) * fy);
    }
  }
  return out;
}

/**
 * Detect the outer 4-corner quadrilateral of the MCQ grid block area + quality metrics.
 */
export function detectMcqQuadAndBounds(
  gray: Uint8Array,
  w: number,
  h: number,
  hasKeyE = false
): McqQuadDetectionResult {
  let bestPass = detectTablesAtAngle(gray, w, h, 0, hasKeyE);
  if (
    bestPass.tables.length === 0 ||
    bestPass.totalRows < 4 ||
    (bestPass.totalRows % 10 !== 0 && bestPass.totalRows < 60)
  ) {
    for (const angle of [-1.5, 1.5, -2.5, 2.5, -4, 4]) {
      const cand = detectTablesAtAngle(gray, w, h, angle, hasKeyE);
      if (
        cand.tables.length > bestPass.tables.length ||
        (cand.tables.length === bestPass.tables.length && cand.totalRows > bestPass.totalRows)
      ) {
        bestPass = cand;
      }
    }
  }

  const clampPt = (p: Point2D): Point2D => ({
    x: Math.max(0, Math.min(w - 1, p.x)),
    y: Math.max(0, Math.min(h - 1, p.y))
  });

  if (bestPass.blockGeometries.length === 0) {
    const fallbackBounds: NormalizedMcqBounds = {
      top: 0.14,
      left: 0.04,
      bottom: 0.88,
      right: 0.96
    };
    const fallbackQuad: McqQuadCorners = {
      tl: { x: Math.round(fallbackBounds.left * w), y: Math.round(fallbackBounds.top * h) },
      tr: { x: Math.round(fallbackBounds.right * w), y: Math.round(fallbackBounds.top * h) },
      br: { x: Math.round(fallbackBounds.right * w), y: Math.round(fallbackBounds.bottom * h) },
      bl: { x: Math.round(fallbackBounds.left * w), y: Math.round(fallbackBounds.bottom * h) }
    };
    const quality = analyzeImageQualityFromGray(gray, w, h, fallbackBounds, 0);
    return {
      gridDetected: false,
      tableCount: 0,
      rowCount: 0,
      quad: fallbackQuad,
      normalizedBounds: fallbackBounds,
      skewAngleDeg: 0,
      quality
    };
  }

  // Unrotate each block corner back to original `gray` coordinates
  const blocks: DetectedTableBlockGeometry[] = bestPass.blockGeometries.map((bg) => {
    const tl = unrotatePoint(bg.tl.x, bg.tl.y, w, h, bestPass.angleDeg);
    const tr = unrotatePoint(bg.tr.x, bg.tr.y, w, h, bestPass.angleDeg);
    const br = unrotatePoint(bg.br.x, bg.br.y, w, h, bestPass.angleDeg);
    const bl = unrotatePoint(bg.bl.x, bg.bl.y, w, h, bestPass.angleDeg);
    return {
      ...bg,
      tl,
      tr,
      br,
      bl,
      xLeft: Math.min(tl.x, bl.x),
      xRight: Math.max(tr.x, br.x),
      yTop: Math.min(tl.y, tr.y),
      yBot: Math.max(bl.y, br.y)
    };
  });

  const minTopY = Math.min(...blocks.map((b) => b.yTop));
  const maxBotY = Math.max(...blocks.map((b) => b.yBot));
  const totalSpanY = Math.max(20, maxBotY - minTopY);

  const topBand = [...blocks]
    .filter((b) => b.yTop - minTopY <= totalSpanY * 0.35)
    .sort((a, b) => a.tl.x - b.tl.x);
  const botBand = [...blocks]
    .filter((b) => maxBotY - b.yBot <= totalSpanY * 0.35)
    .sort((a, b) => a.bl.x - b.bl.x);

  const leftTopBlk = topBand[0] || blocks[0];
  const rightTopBlk = topBand[topBand.length - 1] || blocks[blocks.length - 1];
  const leftBotBlk = botBand[0] || blocks[0];
  const rightBotBlk = botBand[botBand.length - 1] || blocks[blocks.length - 1];

  const minLeftX = Math.min(...blocks.map((b) => Math.min(b.tl.x, b.bl.x)));
  const maxRightX = Math.max(...blocks.map((b) => Math.max(b.tr.x, b.br.x)));
  const totalSpanX = Math.max(40, maxRightX - minLeftX);

  const padX = Math.max(12, Math.round(totalSpanX * 0.025));
  const padTop = Math.max(12, Math.round(totalSpanY * 0.07));
  const padBot = Math.max(12, Math.round(totalSpanY * 0.05));

  const medianOf = (arr: number[]): number => {
    if (arr.length === 0) return 0;
    const s = [...arr].sort((a, b) => a - b);
    const mid = Math.floor(s.length / 2);
    return s.length % 2 === 1 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
  };

  const blockTopSlopes = (topBand.length > 0 ? topBand : blocks).map(
    (b) => (b.tr.y - b.tl.y) / Math.max(10, b.tr.x - b.tl.x)
  );
  const blockBotSlopes = (botBand.length > 0 ? botBand : blocks).map(
    (b) => (b.br.y - b.bl.y) / Math.max(10, b.br.x - b.bl.x)
  );
  const medTopSlope = medianOf(blockTopSlopes);
  const medBotSlope = medianOf(blockBotSlopes);

  const crossTopSlope =
    rightTopBlk.tr.x - leftTopBlk.tl.x > 40
      ? (rightTopBlk.tr.y - leftTopBlk.tl.y) / (rightTopBlk.tr.x - leftTopBlk.tl.x)
      : medTopSlope;
  const crossBotSlope =
    rightBotBlk.br.x - leftBotBlk.bl.x > 40
      ? (rightBotBlk.br.y - leftBotBlk.bl.y) / (rightBotBlk.br.x - leftBotBlk.bl.x)
      : medBotSlope;

  const topSlope =
    topBand.length >= 2 &&
    Math.abs(leftTopBlk.rowCount - rightTopBlk.rowCount) <= 1 &&
    Math.abs(crossTopSlope - medTopSlope) <= 0.025
      ? (crossTopSlope + medTopSlope) / 2
      : medTopSlope;

  const botSlope =
    botBand.length >= 2 &&
    Math.abs(leftBotBlk.rowCount - rightBotBlk.rowCount) <= 1 &&
    Math.abs(crossBotSlope - medBotSlope) <= 0.025
      ? (crossBotSlope + medBotSlope) / 2
      : medBotSlope;

  const leftEdgeX = minLeftX - padX;
  const rightEdgeX = maxRightX + padX;
  const spanEdgeW = rightEdgeX - leftEdgeX;

  // Envelope projection guarantees every top/bottom row of all columns stays strictly inside quad
  const envTopYAtLeft = Math.min(
    ...(topBand.length > 0 ? topBand : blocks).flatMap((b) => [
      b.tl.y - topSlope * (b.tl.x - leftEdgeX),
      b.tr.y - topSlope * (b.tr.x - leftEdgeX)
    ])
  );
  const envBotYAtLeft = Math.max(
    ...(botBand.length > 0 ? botBand : blocks).flatMap((b) => [
      b.bl.y - botSlope * (b.bl.x - leftEdgeX),
      b.br.y - botSlope * (b.br.x - leftEdgeX)
    ])
  );

  const tlRaw: Point2D = {
    x: leftEdgeX,
    y: envTopYAtLeft - padTop
  };
  const trRaw: Point2D = {
    x: rightEdgeX,
    y: envTopYAtLeft + topSlope * spanEdgeW - padTop
  };
  const blRaw: Point2D = {
    x: leftEdgeX,
    y: envBotYAtLeft + padBot
  };
  const brRaw: Point2D = {
    x: rightEdgeX,
    y: envBotYAtLeft + botSlope * spanEdgeW + padBot
  };

  // Refine xLeft/xRight slant using leftmost/rightmost outer table verticals when single-band
  if (topBand.length === botBand.length && leftTopBlk === leftBotBlk) {
    tlRaw.x = leftTopBlk.tl.x - padX;
    blRaw.x = leftBotBlk.bl.x - padX;
  }
  if (topBand.length === botBand.length && rightTopBlk === rightBotBlk) {
    trRaw.x = rightTopBlk.tr.x + padX;
    brRaw.x = rightBotBlk.br.x + padX;
  }

  const quad: McqQuadCorners = {
    tl: clampPt(tlRaw),
    tr: clampPt(trRaw),
    br: clampPt(brRaw),
    bl: clampPt(blRaw)
  };

  const normalizedBounds: NormalizedMcqBounds = {
    top: Math.max(0, Math.min(0.95, Math.min(quad.tl.y, quad.tr.y) / h)),
    left: Math.max(0, Math.min(0.95, Math.min(quad.tl.x, quad.bl.x) / w)),
    bottom: Math.min(1, Math.max(0.05, Math.max(quad.bl.y, quad.br.y) / h)),
    right: Math.min(1, Math.max(0.05, Math.max(quad.tr.x, quad.br.x) / w))
  };

  const topAngle = (Math.atan2(quad.tr.y - quad.tl.y, Math.max(1, quad.tr.x - quad.tl.x)) * 180) / Math.PI;
  const botAngle = (Math.atan2(quad.br.y - quad.bl.y, Math.max(1, quad.br.x - quad.bl.x)) * 180) / Math.PI;
  const skewAngleDeg = Number(((topAngle + botAngle) / 2).toFixed(2));
  const quality = analyzeImageQualityFromGray(gray, w, h, normalizedBounds, skewAngleDeg);

  return {
    gridDetected: true,
    tableCount: bestPass.tables.length,
    rowCount: bestPass.totalRows,
    quad,
    normalizedBounds,
    skewAngleDeg,
    quality
  };
}

/**
 * Warp RGBA source canvas using exact 4-corner projective homography onto a straightened rectangle canvas.
 */
export function warpPerspectiveCanvas(
  srcCanvas: HTMLCanvasElement,
  quad: McqQuadCorners,
  outW: number,
  outH: number
): HTMLCanvasElement {
  const sw = srcCanvas.width;
  const sh = srcCanvas.height;
  const sctx = srcCanvas.getContext('2d', { willReadFrequently: true });
  const dstCanvas = document.createElement('canvas');
  dstCanvas.width = outW;
  dstCanvas.height = outH;
  const dctx = dstCanvas.getContext('2d');
  if (!sctx || !dctx) return srcCanvas;

  const dstPts: Point2D[] = [
    { x: 0, y: 0 },
    { x: outW - 1, y: 0 },
    { x: outW - 1, y: outH - 1 },
    { x: 0, y: outH - 1 }
  ];
  const H = solveHomography8Dof(dstPts, [quad.tl, quad.tr, quad.br, quad.bl]);
  if (!H) {
    dctx.drawImage(srcCanvas, 0, 0, outW, outH);
    return dstCanvas;
  }

  const srcData = sctx.getImageData(0, 0, sw, sh).data;
  const outImg = dctx.createImageData(outW, outH);
  const dstData = outImg.data;
  const [h0, h1, h2, h3, h4, h5, h6, h7] = H;

  for (let v = 0; v < outH; v++) {
    const h1v = h1 * v + h2;
    const h4v = h4 * v + h5;
    const h7v = h7 * v + 1;
    let dstPtr = v * outW * 4;

    for (let u = 0; u < outW; u++) {
      const denom = h6 * u + h7v;
      if (Math.abs(denom) < 1e-6) {
        dstData[dstPtr] = 255;
        dstData[dstPtr + 1] = 255;
        dstData[dstPtr + 2] = 255;
        dstData[dstPtr + 3] = 255;
        dstPtr += 4;
        continue;
      }
      const sx = (h0 * u + h1v) / denom;
      const sy = (h3 * u + h4v) / denom;

      if (sx < 0 || sx >= sw - 1 || sy < 0 || sy >= sh - 1) {
        dstData[dstPtr] = 255;
        dstData[dstPtr + 1] = 255;
        dstData[dstPtr + 2] = 255;
        dstData[dstPtr + 3] = 255;
        dstPtr += 4;
        continue;
      }

      const x0 = sx | 0;
      const y0 = sy | 0;
      const fx = sx - x0;
      const fy = sy - y0;
      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;

      const p00 = (y0 * sw + x0) * 4;
      const p10 = p00 + 4;
      const p01 = p00 + sw * 4;
      const p11 = p01 + 4;

      dstData[dstPtr] = Math.round(srcData[p00] * w00 + srcData[p10] * w10 + srcData[p01] * w01 + srcData[p11] * w11);
      dstData[dstPtr + 1] = Math.round(
        srcData[p00 + 1] * w00 + srcData[p10 + 1] * w10 + srcData[p01 + 1] * w01 + srcData[p11 + 1] * w11
      );
      dstData[dstPtr + 2] = Math.round(
        srcData[p00 + 2] * w00 + srcData[p10 + 2] * w10 + srcData[p01 + 2] * w01 + srcData[p11 + 2] * w11
      );
      dstData[dstPtr + 3] = 255;
      dstPtr += 4;
    }
  }

  dctx.putImageData(outImg, 0, 0);
  return dstCanvas;
}

/**
 * Produce a full-sheet deskewed canvas (preserving Uraian underneath if sheet has essays)
 * by counter-rotating around sheet center by `-skewAngleDeg`.
 */
function buildDeskewedFullSheetCanvas(srcCanvas: HTMLCanvasElement, skewAngleDeg: number): HTMLCanvasElement {
  if (Math.abs(skewAngleDeg) < 0.25) return srcCanvas;
  const w = srcCanvas.width;
  const h = srcCanvas.height;
  const out = document.createElement('canvas');
  out.width = w;
  out.height = h;
  const ctx = out.getContext('2d');
  if (!ctx) return srcCanvas;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);
  ctx.translate(w / 2, h / 2);
  ctx.rotate((-skewAngleDeg * Math.PI) / 180);
  ctx.drawImage(srcCanvas, -w / 2, -h / 2);
  return out;
}

function clampBounds(bounds: NormalizedMcqBounds): NormalizedMcqBounds {
  const left = Math.max(0, Math.min(0.9, bounds.left));
  const right = Math.max(left + 0.08, Math.min(1, bounds.right));
  const top = Math.max(0, Math.min(0.9, bounds.top));
  const bottom = Math.max(top + 0.08, Math.min(1, bounds.bottom));
  return { top, left, bottom, right };
}

/**
 * Compute updated quadrilateral corners when teacher adjusts normalized crop bounds relative to detected quad.
 */
function applyNormalizedBoundsToQuad(
  detectedBounds: NormalizedMcqBounds,
  detectedQuad: McqQuadCorners,
  nextBounds: NormalizedMcqBounds,
  w: number,
  h: number
): McqQuadCorners {
  const sameAsDetected =
    Math.abs(nextBounds.top - detectedBounds.top) < 0.002 &&
    Math.abs(nextBounds.left - detectedBounds.left) < 0.002 &&
    Math.abs(nextBounds.bottom - detectedBounds.bottom) < 0.002 &&
    Math.abs(nextBounds.right - detectedBounds.right) < 0.002;

  if (sameAsDetected) return detectedQuad;

  // Offset the detected trapezoidal corners by the delta between user bounds and detected bounds
  const dTop = (nextBounds.top - detectedBounds.top) * h;
  const dBot = (nextBounds.bottom - detectedBounds.bottom) * h;
  const dLeft = (nextBounds.left - detectedBounds.left) * w;
  const dRight = (nextBounds.right - detectedBounds.right) * w;

  const clampPt = (x: number, y: number): Point2D => ({
    x: Math.max(0, Math.min(w - 1, Math.round(x))),
    y: Math.max(0, Math.min(h - 1, Math.round(y)))
  });

  const tl = clampPt(detectedQuad.tl.x + dLeft, detectedQuad.tl.y + dTop);
  const tr = clampPt(detectedQuad.tr.x + dRight, detectedQuad.tr.y + dTop);
  const br = clampPt(detectedQuad.br.x + dRight, detectedQuad.br.y + dBot);
  const bl = clampPt(detectedQuad.bl.x + dLeft, detectedQuad.bl.y + dBot);

  if (tr.x - tl.x < 40 || bl.y - tl.y < 40) {
    return {
      tl: { x: Math.round(nextBounds.left * w), y: Math.round(nextBounds.top * h) },
      tr: { x: Math.round(nextBounds.right * w), y: Math.round(nextBounds.top * h) },
      br: { x: Math.round(nextBounds.right * w), y: Math.round(nextBounds.bottom * h) },
      bl: { x: Math.round(nextBounds.left * w), y: Math.round(nextBounds.bottom * h) }
    };
  }
  return { tl, tr, br, bl };
}

function canvasToBoundedJpeg(canvas: HTMLCanvasElement, quality: number, maxDataUrlChars: number): string {
  let q = quality;
  let out = canvas.toDataURL('image/jpeg', q);
  while (out.length > maxDataUrlChars && q > 0.56) {
    q = Math.max(0.54, Number((q - 0.08).toFixed(2)));
    out = canvas.toDataURL('image/jpeg', q);
  }
  return out;
}

function dataUrlToBlob(dataUrl: string): Blob | null {
  try {
    const parts = dataUrl.split(',');
    if (parts.length < 2) return null;
    const mimeMatch = parts[0].match(/:(.*?);/);
    const mime = mimeMatch?.[1] || 'image/jpeg';
    const binary = atob(parts[1]);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return new Blob([bytes], { type: mime });
  } catch {
    return null;
  }
}

function canvasToBlobFast(canvas: HTMLCanvasElement, dataUrl: string, quality: number): Promise<Blob> {
  return new Promise((resolve) => {
    try {
      canvas.toBlob(
        (blob) => {
          if (blob && blob.size > 0) resolve(blob);
          else resolve(dataUrlToBlob(dataUrl) || new Blob([], { type: 'image/jpeg' }));
        },
        'image/jpeg',
        quality
      );
    } catch {
      resolve(dataUrlToBlob(dataUrl) || new Blob([], { type: 'image/jpeg' }));
    }
  });
}

function buildGentleEnhancedCanvas(srcCanvas: HTMLCanvasElement, avgLuma: number, contrastStd: number): {
  canvas: HTMLCanvasElement;
  enhanced: boolean;
} {
  const w = srcCanvas.width;
  const h = srcCanvas.height;
  const sctx = srcCanvas.getContext('2d', { willReadFrequently: true });
  if (!sctx) return { canvas: srcCanvas, enhanced: false };

  const sw = Math.min(180, w);
  const sh = Math.max(1, Math.round((h / w) * sw));
  const sampleCanvas = document.createElement('canvas');
  sampleCanvas.width = sw;
  sampleCanvas.height = sh;
  const sampleCtx = sampleCanvas.getContext('2d');
  let lowP = 20;
  let highP = 240;
  if (sampleCtx) {
    sampleCtx.drawImage(srcCanvas, 0, 0, sw, sh);
    const px = sampleCtx.getImageData(0, 0, sw, sh).data;
    const hist = new Uint32Array(256);
    const tot = sw * sh;
    for (let i = 0; i < px.length; i += 4) {
      hist[Math.round(0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2])]++;
    }
    const lowTarget = Math.floor(tot * 0.02);
    const highTarget = Math.floor(tot * 0.98);
    let acc = 0;
    for (let b = 0; b < 256; b++) {
      acc += hist[b];
      if (acc >= lowTarget) {
        lowP = b;
        break;
      }
    }
    acc = 0;
    for (let b = 0; b < 256; b++) {
      acc += hist[b];
      if (acc >= highTarget) {
        highP = b;
        break;
      }
    }
  }

  const span = highP - lowP;
  const needsBoost =
    avgLuma >= 24 && span >= 28 && (avgLuma < 170 || contrastStd < 52 || highP < 218 || lowP > 42);
  if (!needsBoost) return { canvas: srcCanvas, enhanced: false };

  const enhCanvas = document.createElement('canvas');
  enhCanvas.width = w;
  enhCanvas.height = h;
  const ectx = enhCanvas.getContext('2d');
  if (!ectx) return { canvas: srcCanvas, enhanced: false };

  ectx.drawImage(srcCanvas, 0, 0);
  const imgData = ectx.getImageData(0, 0, w, h);
  const d = imgData.data;
  const blend = 0.62;
  const invSpan = 242 / Math.max(30, span);
  const lut = new Uint8ClampedArray(256);
  for (let v = 0; v < 256; v++) {
    const stretched = Math.min(255, Math.max(0, (v - lowP) * invSpan + 8));
    lut[v] = Math.round(v * (1 - blend) + stretched * blend);
  }
  for (let i = 0; i < d.length; i += 4) {
    d[i] = lut[d[i]];
    d[i + 1] = lut[d[i + 1]];
    d[i + 2] = lut[d[i + 2]];
  }
  ectx.putImageData(imgData, 0, 0);
  return { canvas: enhCanvas, enhanced: true };
}

/**
 * Single-pass sheet preparation:
 * 1) Decodes & rotates photo once onto `orientedCanvas`
 * 2) Runs 4-corner MCQ table detection + quality diagnostics
 * 3) Perspective-warps the MCQ area into a razor-straight `rectifiedMcqCanvas`
 * 4) Builds a deskewed full sheet (`rectifiedSheetCanvas`) preserving Uraian below
 * 5) Caches oriented canvas inside `reapplyBounds()` so teacher crop adjustments take <30ms
 */
export async function prepareSinglePassMappedSheet(params: {
  loadImage: () => Promise<HTMLImageElement>;
  cacheKey: string;
  fileName: string;
  rotationDeg: number;
  hasEssays: boolean;
  hasKeyE: boolean;
  enableGentleEnhance: boolean;
  inWebView: boolean;
  customBounds?: NormalizedMcqBounds | null;
}): Promise<PreparedMappedSheet> {
  const img = await params.loadImage();
  const normalizedDeg = ((params.rotationDeg % 360) + 360) % 360;
  const swap = normalizedDeg === 90 || normalizedDeg === 270;
  const rawW = swap ? img.height : img.width;
  const rawH = swap ? img.width : img.height;
  const maxWidth = params.inWebView ? 1240 : 1380;
  const scale = rawW > maxWidth ? maxWidth / rawW : 1;
  const outW = Math.max(120, Math.round(rawW * scale));
  const outH = Math.max(120, Math.round(rawH * scale));

  const orientedCanvas = document.createElement('canvas');
  orientedCanvas.width = outW;
  orientedCanvas.height = outH;
  const octx = orientedCanvas.getContext('2d', { willReadFrequently: true });
  if (!octx) throw new Error('Canvas 2D tidak tersedia pada perangkat.');

  octx.fillStyle = '#ffffff';
  octx.fillRect(0, 0, outW, outH);
  octx.translate(outW / 2, outH / 2);
  octx.rotate((normalizedDeg * Math.PI) / 180);
  octx.scale(scale, scale);
  octx.drawImage(img, -img.width / 2, -img.height / 2);

  // Extract single grayscale buffer once for detection + quality analysis
  const rgba = octx.getImageData(0, 0, outW, outH).data;
  const gray = new Uint8Array(outW * outH);
  for (let i = 0, p = 0; i < gray.length; i++, p += 4) {
    gray[i] = Math.round(0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2]);
  }

  const detected = detectMcqQuadAndBounds(gray, outW, outH, params.hasKeyE);
  const maxDataUrlChars = params.inWebView ? 1_150_000 : 2_200_000;
  const jpgQuality = 0.86;
  const orientedOriginalDataUrl = canvasToBoundedJpeg(orientedCanvas, jpgQuality, maxDataUrlChars);
  const orientedOriginalBlob = await canvasToBlobFast(orientedCanvas, orientedOriginalDataUrl, jpgQuality);

  const deskewedSheetCanvas = buildDeskewedFullSheetCanvas(orientedCanvas, detected.skewAngleDeg);
  const rectifiedSheetDataUrl =
    Math.abs(detected.skewAngleDeg) < 0.25
      ? orientedOriginalDataUrl
      : canvasToBoundedJpeg(deskewedSheetCanvas, jpgQuality, maxDataUrlChars);
  const rectifiedSheetBlob =
    Math.abs(detected.skewAngleDeg) < 0.25
      ? orientedOriginalBlob
      : await canvasToBlobFast(deskewedSheetCanvas, rectifiedSheetDataUrl, jpgQuality);

  const buildOutputForBounds = async (
    boundsRaw: NormalizedMcqBounds,
    hasEssaysNext: boolean
  ): Promise<PreparedMappedSheet> => {
    const appliedBounds = clampBounds(boundsRaw);
    const activeQuad = applyNormalizedBoundsToQuad(
      detected.normalizedBounds,
      detected.quad,
      appliedBounds,
      outW,
      outH
    );

    const topSpan = Math.hypot(activeQuad.tr.x - activeQuad.tl.x, activeQuad.tr.y - activeQuad.tl.y);
    const botSpan = Math.hypot(activeQuad.br.x - activeQuad.bl.x, activeQuad.br.y - activeQuad.bl.y);
    const leftSpan = Math.hypot(activeQuad.bl.x - activeQuad.tl.x, activeQuad.bl.y - activeQuad.tl.y);
    const rightSpan = Math.hypot(activeQuad.br.x - activeQuad.tr.x, activeQuad.br.y - activeQuad.tr.y);
    const srcSpanW = Math.max(80, (topSpan + botSpan) / 2);
    const srcSpanH = Math.max(60, (leftSpan + rightSpan) / 2);

    const mcqOutW = Math.min(1260, Math.max(860, Math.round(srcSpanW * 1.15)));
    const mcqOutH = Math.max(160, Math.round((srcSpanH / srcSpanW) * mcqOutW));

    const rectifiedMcqCanvas = warpPerspectiveCanvas(orientedCanvas, activeQuad, mcqOutW, mcqOutH);
    const rectifiedMcqDataUrl = canvasToBoundedJpeg(rectifiedMcqCanvas, jpgQuality, maxDataUrlChars);
    const rectifiedMcqBlob = await canvasToBlobFast(rectifiedMcqCanvas, rectifiedMcqDataUrl, jpgQuality);

    // Unified single-coordinate image: if essays exist, both AI and cropEvidenceThumbnails work on deskewed full sheet;
    // if MCQ-only, both AI and cropEvidenceThumbnails work on the rectified MCQ table!
    const activeCanvas = hasEssaysNext ? deskewedSheetCanvas : rectifiedMcqCanvas;
    const activeGradingDataUrl = hasEssaysNext ? rectifiedSheetDataUrl : rectifiedMcqDataUrl;
    const activeGradingBlob = hasEssaysNext ? rectifiedSheetBlob : rectifiedMcqBlob;

    let enhancedAiDataUrl = activeGradingDataUrl;
    let enhancedAiBlob = activeGradingBlob;
    let enhanced = false;
    if (params.enableGentleEnhance) {
      const enh = buildGentleEnhancedCanvas(
        activeCanvas,
        detected.quality.avgLuma,
        detected.quality.contrastStd
      );
      if (enh.enhanced) {
        enhancedAiDataUrl = canvasToBoundedJpeg(enh.canvas, jpgQuality, maxDataUrlChars);
        enhancedAiBlob = await canvasToBlobFast(enh.canvas, enhancedAiDataUrl, jpgQuality);
        enhanced = true;
      }
    }

    return {
      cacheKey: params.cacheKey,
      fileName: params.fileName,
      orientedWidth: outW,
      orientedHeight: outH,
      orientedOriginalDataUrl,
      orientedOriginalBlob,
      rectifiedMcqDataUrl,
      rectifiedMcqBlob,
      mcqWidth: mcqOutW,
      mcqHeight: mcqOutH,
      rectifiedSheetDataUrl,
      rectifiedSheetBlob,
      activeGradingDataUrl,
      activeGradingBlob,
      enhancedAiDataUrl,
      enhancedAiBlob,
      enhanced,
      activeWidth: activeCanvas.width,
      activeHeight: activeCanvas.height,
      detectedQuad: detected.quad,
      detectedBounds: detected.normalizedBounds,
      appliedBounds,
      gridDetected: detected.gridDetected,
      tableCount: detected.tableCount,
      rowCount: detected.rowCount,
      quality: detected.quality,
      hasEssays: hasEssaysNext,
      reapplyBounds: (nextB, nextEssays) => buildOutputForBounds(nextB, nextEssays)
    };
  };

  return buildOutputForBounds(params.customBounds || detected.normalizedBounds, params.hasEssays);
}

/**
 * Live camera frame quality evaluator on a downscaled ImageData frame.
 */
export function evaluateCameraFrameQuality(imageData: ImageData): {
  avgLuma: number;
  blurVariance: number;
  isTooDark: boolean;
  isBlurry: boolean;
  isClipped: boolean;
  statusLabel: string;
} {
  const w = imageData.width;
  const h = imageData.height;
  const data = imageData.data;
  const gray = new Uint8Array(w * h);
  for (let i = 0, p = 0; i < gray.length; i++, p += 4) {
    gray[i] = Math.round(0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2]);
  }
  const q = analyzeImageQualityFromGray(gray, w, h);
  let statusLabel = 'Posisi & cahaya baik — siap ambil foto';
  if (q.isTooDark) statusLabel = 'Terlalu gelap — tambah cahaya';
  else if (q.isBlurry) statusLabel = 'Agak buram — tahan kamera sebentar';
  else if (q.isClipped) statusLabel = 'Tepi mepet — mundurkan kamera sedikit';

  return {
    avgLuma: Math.round(q.avgLuma),
    blurVariance: Math.round(q.blurVariance),
    isTooDark: q.isTooDark,
    isBlurry: q.isBlurry,
    isClipped: q.isClipped,
    statusLabel
  };
}
