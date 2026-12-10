import {
  GraderDetectionStatus,
  computeGraderSummaryTotals
} from './offlineGraderUtils';

export interface LocalGridKeyItem {
  number: number;
  type: 'multiple_choice' | 'essay';
  correctAnswer: string;
  points: number;
}

export interface LocalGridBBox {
  ymin: number;
  xmin: number;
  ymax: number;
  xmax: number;
}

export interface LocalGradedItem {
  number: number;
  printedNumber?: number | null;
  numberMismatch?: boolean;
  printedNumberConfirmed?: boolean;
  zoomValidated?: boolean;
  bboxLocked?: boolean;
  shiftWarning?: string;
  type: 'multiple_choice' | 'essay';
  correctAnswer: string;
  maxPoints: number;
  rawMarksObserved: string;
  activeMarks?: string[];
  cancelledMarks?: string[];
  markType?: string;
  initialDetectedAnswer?: string;
  detectedAnswer: string;
  detectionStatus: GraderDetectionStatus;
  manualStatusOverride?: '';
  needsVerification: boolean;
  verifiedByTeacher: boolean;
  isCorrect: boolean;
  earnedPoints: number;
  confidence: 'high' | 'medium' | 'low';
  confidencePercent?: number;
  feedback: string;
  bbox?: LocalGridBBox;
}

export interface DetectedTableBlockGeometry {
  xLeft: number;
  xRight: number;
  yTop: number;
  yBot: number;
  tl: { x: number; y: number };
  tr: { x: number; y: number };
  br: { x: number; y: number };
  bl: { x: number; y: number };
  rowCount: number;
  optCols: number;
}

export interface LocalGridScanSummary {
  isPhotoAcceptable: boolean;
  qualityStatus: 'good' | 'tilted' | 'blurry';
  qualityIssues: string[];
  qualityFeedback: string;
  overallNotes: string;
  layoutColumns: number;
  totalQuestions: number;
  correctCount: number;
  wrongCount: number;
  unansweredCount: number;
  doubleCount: number;
  cancelledCount: number;
  verificationRequiredCount: number;
  totalEarnedPoints: number;
  totalMaxPoints: number;
  computedScoreScale100: number;
  scoreScale100: number;
  usesEqualWeights: boolean;
  manualScoreOverridden: boolean;
  items: LocalGradedItem[];
}

export interface LocalGridScanOutput {
  result: LocalGridScanSummary;
  usedLocalScanner: true;
  gridTablesDetected: number;
  gridRowsDetected: number;
  matchedMcqCount: number;
  appliedAngleDeg: number;
  zoomValidation?: ZoomValidationSummary;
}

export interface ZoomValidationSummary {
  validatedCount: number;
  flaggedCount: number;
  flaggedNumbers: number[];
}

interface VerticalSegment {
  x: number;
  xMin: number;
  xMax: number;
  xTop: number;
  xBot: number;
  y1: number;
  y2: number;
  hitCount: number;
}

interface CellMetrics {
  idx: number;
  innerDens: number;
  outerDens: number;
  midBarDens: number;
  score: number;
}

interface DetectedRowCandidate {
  xLeft: number;
  xRight: number;
  yTop: number;
  yBottom: number;
  slope: number;
  cells: CellMetrics[];
  optCols: number;
  noCellInkDens: number;
}

export interface TableDetectionPass {
  angleDeg: number;
  tables: DetectedRowCandidate[][];
  blockGeometries: DetectedTableBlockGeometry[];
  totalRows: number;
  avgSlope: number;
}

const OPTION_LETTERS = ['A', 'B', 'C', 'D', 'E'] as const;

/**
 * Bradley-Roth integral-image adaptive thresholding.
 * Returns Uint8Array where 1 = dark ink/border pixel, 0 = light paper background.
 */
export function bradleyThreshold(
  gray: Uint8Array,
  w: number,
  h: number,
  radius: number,
  tPct = 0.1
): Uint8Array {
  const stride = w + 1;
  const integral = new Int32Array(stride * (h + 1));

  for (let y = 0; y < h; y++) {
    let rowSum = 0;
    const rowOff = y * w;
    const intRow = (y + 1) * stride;
    const prevIntRow = y * stride;
    for (let x = 0; x < w; x++) {
      rowSum += gray[rowOff + x];
      integral[intRow + x + 1] = integral[prevIntRow + x + 1] + rowSum;
    }
  }

  const out = new Uint8Array(w * h);
  const scale = 1 - tPct;

  for (let y = 0; y < h; y++) {
    const y1 = Math.max(0, y - radius);
    const y2 = Math.min(h - 1, y + radius);
    const intY2 = (y2 + 1) * stride;
    const intY1 = y1 * stride;
    const rowOff = y * w;
    for (let x = 0; x < w; x++) {
      const x1 = Math.max(0, x - radius);
      const x2 = Math.min(w - 1, x + radius);
      const count = (x2 - x1 + 1) * (y2 - y1 + 1);
      const sum =
        integral[intY2 + (x2 + 1)] -
        integral[intY1 + (x2 + 1)] -
        integral[intY2 + x1] +
        integral[intY1 + x1];
      if (gray[rowOff + x] * count < sum * scale) {
        out[rowOff + x] = 1;
      }
    }
  }

  return out;
}

/**
 * Fast grayscale rotation (inverse mapping around image center).
 * Light paper fill (255) outside image bounds.
 */
function rotateGray(gray: Uint8Array, w: number, h: number, angleDeg: number): Uint8Array {
  if (Math.abs(angleDeg) < 0.05) return gray;
  const out = new Uint8Array(w * h);
  out.fill(255);
  const rad = (angleDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const cx = w / 2;
  const cy = h / 2;

  for (let ry = 0; ry < h; ry++) {
    const dy = ry - cy;
    const rowOff = ry * w;
    for (let rx = 0; rx < w; rx++) {
      const dx = rx - cx;
      const ox = Math.round(cx + dx * cos + dy * sin);
      const oy = Math.round(cy - dx * sin + dy * cos);
      if (ox >= 0 && ox < w && oy >= 0 && oy < h) {
        out[rowOff + rx] = gray[oy * w + ox];
      }
    }
  }
  return out;
}

/**
 * Map normalized coordinates from rotated image back onto original image 0..1000 space.
 */
function mapRotatedBoxToOriginalNormalized(
  xminPx: number,
  yminPx: number,
  xmaxPx: number,
  ymaxPx: number,
  w: number,
  h: number,
  angleDeg: number
): LocalGridBBox {
  if (Math.abs(angleDeg) < 0.05) {
    return {
      ymin: Math.max(0, Math.min(1000, Math.round((yminPx / h) * 1000))),
      xmin: Math.max(0, Math.min(1000, Math.round((xminPx / w) * 1000))),
      ymax: Math.max(0, Math.min(1000, Math.round((ymaxPx / h) * 1000))),
      xmax: Math.max(0, Math.min(1000, Math.round((xmaxPx / w) * 1000)))
    };
  }

  const rad = (angleDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const cx = w / 2;
  const cy = h / 2;

  const corners = [
    [xminPx, yminPx],
    [xmaxPx, yminPx],
    [xminPx, ymaxPx],
    [xmaxPx, ymaxPx]
  ];

  let minOx = Infinity;
  let maxOx = -Infinity;
  let minOy = Infinity;
  let maxOy = -Infinity;

  for (const [rx, ry] of corners) {
    const dx = rx - cx;
    const dy = ry - cy;
    const ox = cx + dx * cos + dy * sin;
    const oy = cy - dx * sin + dy * cos;
    if (ox < minOx) minOx = ox;
    if (ox > maxOx) maxOx = ox;
    if (oy < minOy) minOy = oy;
    if (oy > maxOy) maxOy = oy;
  }

  return {
    ymin: Math.max(0, Math.min(1000, Math.round((minOy / h) * 1000))),
    xmin: Math.max(0, Math.min(1000, Math.round((minOx / w) * 1000))),
    ymax: Math.max(0, Math.min(1000, Math.round((maxOy / h) * 1000))),
    xmax: Math.max(0, Math.min(1000, Math.round((maxOx / w) * 1000)))
  };
}

function medianValue(arr: number[]): number {
  if (arr.length === 0) return 0;
  const sorted = [...arr].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

/**
 * Compute mean ink x position along a vertical border segment over [yA..yB] within ±3px of baseX.
 */
function measureBorderCenterX(
  bin: Uint8Array,
  w: number,
  baseX: number,
  yA: number,
  yB: number
): number {
  let sumX = 0;
  let count = 0;
  for (let y = yA; y <= yB; y++) {
    const rowOff = y * w;
    for (let dx = -3; dx <= 3; dx++) {
      const px = baseX + dx;
      if (px >= 0 && px < w && bin[rowOff + px]) {
        sumX += px;
        count++;
      }
    }
  }
  return count > 0 ? sumX / count : baseX;
}

/**
 * Detect printed bordered MCQ table blocks and rows on a binary ink map.
 */
export function detectTablesAtAngle(
  gray: Uint8Array,
  w: number,
  h: number,
  angleDeg: number,
  hasKeyE: boolean
): TableDetectionPass {
  const workGray = rotateGray(gray, w, h, angleDeg);
  const radius = Math.max(10, Math.round(w * 0.015));
  const bin = bradleyThreshold(workGray, w, h, radius, 0.1);

  // 1. Trace vertical table border segments (narrow x±1 check + continuity filter avoids printed letters)
  const rawSegs: Array<{ x: number; y1: number; y2: number; hitCount: number }> = [];
  const yScanStart = Math.max(3, Math.floor(h * 0.02));
  const yScanEnd = Math.min(h - 3, Math.floor(h * 0.97));
  const minSegLen = Math.max(42, Math.min(100, Math.round(h * 0.058)));

  for (let x = 2; x < w - 2; x++) {
    let runStart = -1;
    let gap = 0;
    let hits = 0;
    for (let y = yScanStart; y < yScanEnd; y++) {
      const rowOff = y * w;
      const dark = bin[rowOff + x] || bin[rowOff + x - 1] || bin[rowOff + x + 1];
      if (dark) {
        if (runStart < 0) {
          runStart = y;
          hits = 0;
        }
        hits++;
        gap = 0;
      } else if (runStart >= 0) {
        gap++;
        if (gap > 3) {
          const end = y - gap;
          const len = end - runStart + 1;
          if (len >= minSegLen && hits / len >= 0.66) {
            rawSegs.push({ x, y1: runStart, y2: end, hitCount: hits });
          }
          runStart = -1;
          gap = 0;
          hits = 0;
        }
      }
    }
    if (runStart >= 0) {
      const end = yScanEnd - gap;
      const len = end - runStart + 1;
      if (len >= minSegLen && hits / len >= 0.66) {
        rawSegs.push({ x, y1: runStart, y2: end, hitCount: hits });
      }
    }
  }

  // Merge neighboring columns belonging to the same border line
  const rawMergedSegs: VerticalSegment[] = [];
  for (const s of rawSegs) {
    const match = rawMergedSegs.find(
      (c) =>
        Math.abs(s.x - c.xMax) <= 5 &&
        Math.min(s.y2, c.y2) - Math.max(s.y1, c.y1) > Math.round(minSegLen * 0.4)
    );
    if (match) {
      match.xMin = Math.min(match.xMin, s.x);
      match.xMax = Math.max(match.xMax, s.x);
      match.x = Math.round((match.xMin + match.xMax) / 2);
      match.y1 = Math.min(match.y1, s.y1);
      match.y2 = Math.max(match.y2, s.y2);
      match.hitCount = Math.max(match.hitCount, s.hitCount);
    } else {
      rawMergedSegs.push({
        x: s.x,
        xMin: s.x,
        xMax: s.x,
        xTop: s.x,
        xBot: s.x,
        y1: s.y1,
        y2: s.y2,
        hitCount: s.hitCount
      });
    }
  }

  // Absorb short parallel border fragments (±7px of a full-height vertical border) so they never split rawBlocks
  rawMergedSegs.sort((a, b) => (b.y2 - b.y1) - (a.y2 - a.y1) || b.hitCount - a.hitCount);
  const vSegs: VerticalSegment[] = [];
  for (const s of rawMergedSegs) {
    const host = vSegs.find(
      (k) =>
        Math.abs(s.x - k.x) <= 7 &&
        Math.min(s.y2, k.y2) - Math.max(s.y1, k.y1) >= -8
    );
    if (host) {
      host.y1 = Math.min(host.y1, s.y1);
      host.y2 = Math.max(host.y2, s.y2);
      host.hitCount = Math.max(host.hitCount, s.hitCount);
    } else {
      vSegs.push(s);
    }
  }

  // Measure sub-pixel top & bottom x centers to handle slight vertical lean on each border line
  for (const s of vSegs) {
    const qSpan = Math.max(10, Math.round((s.y2 - s.y1) * 0.25));
    s.xTop = measureBorderCenterX(bin, w, s.x, s.y1, s.y1 + qSpan);
    s.xBot = measureBorderCenterX(bin, w, s.x, s.y2 - qSpan, s.y2);
  }
  // Ignore full-height outer photo/paper border shadows along extreme edges so they never merge into Table 1 (No. 1-10)
  const filteredVSegs = vSegs.filter(
    (s) => !((s.x < w * 0.018 || s.x > w * 0.982) && s.y2 - s.y1 > h * 0.72)
  );
  filteredVSegs.sort((a, b) => a.x - b.x);

  // Check horizontal border ink connecting two adjacent vertical segments (splits side-by-side tables cleanly!)
  const hasConnectingHorizontalBorders = (a: VerticalSegment, b: VerticalSegment): boolean => {
    const gapX = b.x - a.x;
    if (gapX < 10 || gapX > w * 0.24) return false;
    const ovStart = Math.max(a.y1, b.y1);
    const ovEnd = Math.min(a.y2, b.y2);
    const ov = ovEnd - ovStart;
    const hA = a.y2 - a.y1;
    const hB = b.y2 - b.y1;
    const minH = Math.min(hA, hB);
    const maxH = Math.max(hA, hB);
    // Reject mismatched height pairs (e.g. page edge shadow 900px tall vs 220px table column)
    if (maxH > minH * 1.85) return false;
    if (ov < minH * 0.62) return false;

    const checkEdge = (ay: number, by: number): boolean => {
      const span = gapX - 6;
      if (span <= 4) return false;
      for (let dy = -6; dy <= 6; dy++) {
        let darkCount = 0;
        for (let t = 0; t <= span; t++) {
          const px = a.x + 3 + t;
          const frac = t / Math.max(1, span);
          const py = Math.round(ay + (by - ay) * frac) + dy;
          if (py >= 0 && py < h && px >= 0 && px < w) {
            if (
              bin[py * w + px] ||
              (py > 0 && bin[(py - 1) * w + px]) ||
              (py + 1 < h && bin[(py + 1) * w + px])
            ) {
              darkCount++;
            }
          }
        }
        if (darkCount >= span * 0.6) return true;
      }
      return false;
    };

    if (checkEdge(a.y1, b.y1) || checkEdge(a.y2, b.y2)) return true;

    const midAy = Math.round((a.y1 + a.y2) / 2);
    const midBy = Math.round((b.y1 + b.y2) / 2);
    const stepSearch = Math.max(14, Math.round(ov * 0.14));
    for (let off = -stepSearch; off <= stepSearch; off += 3) {
      let darkCount = 0;
      const span = gapX - 6;
      if (span <= 4) break;
      for (let t = 0; t <= span; t++) {
        const px = a.x + 3 + t;
        const py = Math.round(midAy + (midBy - midAy) * (t / span)) + off;
        if (py >= 0 && py < h && bin[py * w + px]) darkCount++;
      }
      if (darkCount >= span * 0.65) return true;
    }

    return false;
  };

  // 2. Group vertical segments connected by horizontal grid lines into tables
  const rawBlocks: VerticalSegment[][] = [];
  let currentBlock: VerticalSegment[] = [];
  for (const s of filteredVSegs) {
    if (currentBlock.length === 0) {
      currentBlock = [s];
    } else {
      const prev = currentBlock[currentBlock.length - 1];
      if (hasConnectingHorizontalBorders(prev, s)) {
        currentBlock.push(s);
      } else {
        rawBlocks.push(currentBlock);
        currentBlock = [s];
      }
    }
  }
  if (currentBlock.length > 0) rawBlocks.push(currentBlock);

  const candidateBlocks = rawBlocks.filter((blk) => blk.length >= 4);
  if (candidateBlocks.length === 0) {
    return { angleDeg, tables: [], blockGeometries: [], totalRows: 0, avgSlope: 0 };
  }

  // Sort tables in reading order: group vertically overlapping tables into horizontal bands, then left->right
  interface PositionedBlock {
    blk: VerticalSegment[];
    xLeft: number;
    yTop: number;
    yBot: number;
  }
  const positioned: PositionedBlock[] = candidateBlocks.map((blk) => ({
    blk,
    xLeft: blk[0].x,
    yTop: Math.min(...blk.map((s) => s.y1)),
    yBot: Math.max(...blk.map((s) => s.y2))
  }));
  positioned.sort((a, b) => a.yTop - b.yTop);

  const bands: PositionedBlock[][] = [];
  for (const item of positioned) {
    const matchBand = bands.find((band) => {
      const ref = band[0];
      const ov = Math.min(item.yBot, ref.yBot) - Math.max(item.yTop, ref.yTop);
      const minH = Math.min(item.yBot - item.yTop, ref.yBot - ref.yTop);
      return ov >= minH * 0.35;
    });
    if (matchBand) {
      matchBand.push(item);
    } else {
      bands.push([item]);
    }
  }
  for (const band of bands) {
    band.sort((a, b) => a.xLeft - b.xLeft);
  }
  const orderedBlocks = bands.flat().map((b) => b.blk);

  // Infer dominant option column count (A..D vs A..E) across cleaned blocks
  const cleanedLineCounts = orderedBlocks.map((blk) => {
    const approxSteps: number[] = [];
    for (let i = 1; i < blk.length; i++) approxSteps.push(blk[i].x - blk[i - 1].x);
    const maxGap = Math.max(...approxSteps, 20);
    return blk.filter((s, idx) => idx === 0 || s.x - blk[idx - 1].x >= maxGap * 0.55).length;
  });
  const dominantLines = medianValue(cleanedLineCounts);
  const use5Opts = hasKeyE || (!hasKeyE && dominantLines >= 7);
  const targetOptCols = use5Opts ? 5 : 4;

  const detectedTables: DetectedRowCandidate[][] = [];
  const blockGeometries: DetectedTableBlockGeometry[] = [];
  let slopeSum = 0;
  let slopeCount = 0;

  for (const rawBlk of orderedBlocks) {
    // Prune stray interior printed-letter stems when a table block has > targetOptCols + 2 segments
    let blk = [...rawBlk];
    if (blk.length > targetOptCols + 2) {
      const firstX = blk[0].x;
      const lastX = blk[blk.length - 1].x;
      const expectedSpan = (lastX - firstX) / (targetOptCols + 1);
      // Keep outer borders and pick strongest grid borders spaced ~expectedSpan apart
      const pruned: VerticalSegment[] = [blk[0]];
      for (const s of blk.slice(1, -1)) {
        const lastKept = pruned[pruned.length - 1];
        if (s.x - lastKept.x < expectedSpan * 0.55) {
          // Competing close lines: keep whichever has higher vertical continuity (hitCount)
          if (s.hitCount > lastKept.hitCount && pruned.length > 1) {
            pruned[pruned.length - 1] = s;
          }
        } else {
          pruned.push(s);
        }
      }
      const lastBorder = blk[blk.length - 1];
      if (lastBorder.x - pruned[pruned.length - 1].x < expectedSpan * 0.45 && pruned.length > 1) {
        pruned[pruned.length - 1] = lastBorder;
      } else {
        pruned.push(lastBorder);
      }
      blk = pruned;
    }

    const leftSeg = blk[0];
    const rightSeg = blk[blk.length - 1];
    const xLeft = leftSeg.x;
    const xRight = rightSeg.x;
    const tw = xRight - xLeft;
    if (tw < 40) continue;

    // Resolve option column segments `[v_A_left, ..., v_D_or_E_right]`
    const optCols = targetOptCols;
    let colSegs: VerticalSegment[] = [];

    if (blk.length >= targetOptCols + 2) {
      colSegs = blk.slice(blk.length - (targetOptCols + 1));
    } else if (blk.length === targetOptCols + 1) {
      const widths = blk.slice(1).map((s, idx) => s.x - blk[idx].x);
      const medW = medianValue(widths);
      if (widths.length > 0 && widths[0] < medW * 1.45 && blk.length >= 5) {
        colSegs = blk;
      } else {
        const startOptX = blk[1]?.x ?? Math.round(xLeft + tw / (targetOptCols + 1));
        const optW = (xRight - startOptX) / targetOptCols;
        colSegs = Array.from({ length: targetOptCols + 1 }, (_, i) => {
          const sx = Math.round(startOptX + i * optW);
          return { ...leftSeg, x: sx, xMin: sx, xMax: sx, xTop: sx, xBot: sx };
        });
      }
    } else {
      const startOptX = blk[1].x - xLeft < tw * 0.35 ? blk[1].x : Math.round(xLeft + tw / (targetOptCols + 1));
      const optW = (xRight - startOptX) / targetOptCols;
      colSegs = Array.from({ length: targetOptCols + 1 }, (_, i) => {
        const sx = Math.round(startOptX + i * optW);
        return { ...leftSeg, x: sx, xMin: sx, xMax: sx, xTop: sx, xBot: sx };
      });
    }

    if (colSegs.length !== optCols + 1) continue;

    // Trapezoidal perspective slopes from top & bottom endpoints
    const topSlope = (rightSeg.y1 - leftSeg.y1) / tw;
    const botSlope = (rightSeg.y2 - leftSeg.y2) / tw;
    const slope = (topSlope + botSlope) / 2;
    const ySpanTable = Math.max(1, leftSeg.y2 - leftSeg.y1);
    const getRowSlope = (yAtLeft: number): number => {
      const frac = Math.max(0, Math.min(1, (yAtLeft - leftSeg.y1) / ySpanTable));
      return topSlope + (botSlope - topSlope) * frac;
    };
    slopeSum += slope;
    slopeCount++;

    const yMin = Math.max(0, Math.min(leftSeg.y1, rightSeg.y1) - 6);
    const yMax = Math.min(h - 1, Math.max(leftSeg.y2, rightSeg.y2) + 6);

    // Detect horizontal row dividers along local row perspective slope
    const hLinesRaw: number[] = [];
    for (let y0 = yMin; y0 <= yMax; y0++) {
      const rSlope = getRowSlope(y0);
      let dark = 0;
      for (let x = xLeft; x <= xRight; x++) {
        const y = Math.round(y0 + rSlope * (x - xLeft));
        if (y >= 0 && y < h) {
          if (bin[y * w + x] || (y > 0 && bin[(y - 1) * w + x]) || (y + 1 < h && bin[(y + 1) * w + x])) {
            dark++;
          }
        }
      }
      if (dark >= tw * 0.56) {
        hLinesRaw.push(y0);
      }
    }

    const hLines: number[] = [];
    for (const y of hLinesRaw) {
      if (hLines.length === 0 || y - hLines[hLines.length - 1] > 5) {
        hLines.push(y);
      } else {
        hLines[hLines.length - 1] = Math.round((hLines[hLines.length - 1] + y) / 2);
      }
    }
    if (hLines.length < 2) continue;

    const steps: number[] = [];
    for (let i = 1; i < hLines.length; i++) steps.push(hLines[i] - hLines[i - 1]);
    const medStep = medianValue(steps);
    if (medStep < 8) continue;

    const cleanHLines = [hLines[0]];
    for (let i = 1; i < hLines.length; i++) {
      const gap = hLines[i] - cleanHLines[cleanHLines.length - 1];
      if (gap >= medStep * 0.45 && gap <= medStep * 1.95) {
        cleanHLines.push(hLines[i]);
      } else if (gap > medStep * 1.95) {
        const subCount = Math.round(gap / medStep);
        if (subCount >= 2 && subCount <= 3) {
          for (let k = 1; k < subCount; k++) {
            cleanHLines.push(Math.round(cleanHLines[cleanHLines.length - 1] + gap / subCount));
          }
          cleanHLines.push(hLines[i]);
        } else if (i === 1) {
          cleanHLines[0] = hLines[i];
        }
      }
    }

    if (cleanHLines.length < 2) continue;

    const tableRows: DetectedRowCandidate[] = [];
    const midTableX = (xLeft + xRight) / 2;

    const interpSegX = (seg: VerticalSegment, yVal: number): number => {
      const spanY = Math.max(1, seg.y2 - seg.y1);
      const frac = Math.max(0, Math.min(1, (yVal - seg.y1) / spanY));
      return seg.xTop + (seg.xBot - seg.xTop) * frac;
    };

    for (let r = 0; r < cleanHLines.length - 1; r++) {
      const y1Base = cleanHLines[r];
      const y2Base = cleanHLines[r + 1];
      const rh = y2Base - y1Base;
      if (rh < 8) continue;

      const rowYMid = (y1Base + y2Base) / 2;
      const topRSlope = getRowSlope(y1Base);
      const botRSlope = getRowSlope(y2Base);
      const rowSlopeMid = (topRSlope + botRSlope) / 2;
      const cells: CellMetrics[] = [];
      for (let c = 0; c < optCols; c++) {
        const x1 = Math.round(interpSegX(colSegs[c], rowYMid));
        const x2 = Math.round(interpSegX(colSegs[c + 1], rowYMid));
        const cw = x2 - x1;
        const cxMid = (x1 + x2) / 2;

        // Slightly deeper interior inset keeps border lines and adjacent-row bleed out of X/letter cells
        const padX = Math.max(3, Math.round(cw * 0.18));
        const padY = Math.max(3, Math.round(rh * 0.17));
        const ix1 = x1 + padX;
        const ix2 = x2 - padX;
        const iy1 = Math.round(y1Base + topRSlope * (cxMid - xLeft)) + padY;
        const iy2 = Math.round(y2Base + botRSlope * (cxMid - xLeft)) - padY;

        let innerTotal = 0;
        let innerDark = 0;
        let outerTotal = 0;
        let outerDark = 0;
        let midBarTotal = 0;
        let midBarDark = 0;

        for (let py = iy1; py <= iy2; py++) {
          if (py < 0 || py >= h) continue;
          const ny = (py - iy1) / Math.max(1, iy2 - iy1) - 0.5;
          const rowOff = py * w;
          for (let px = ix1; px <= ix2; px++) {
            if (px < 0 || px >= w) continue;
            const nx = (px - ix1) / Math.max(1, ix2 - ix1) - 0.5;
            const d = bin[rowOff + px];
            innerTotal++;
            if (d) innerDark++;
            if (Math.abs(nx) > 0.34 || Math.abs(ny) > 0.34) {
              outerTotal++;
              if (d) outerDark++;
            }
            if (Math.abs(ny) <= 0.22 && Math.abs(nx) >= 0.38) {
              midBarTotal++;
              if (d) midBarDark++;
            }
          }
        }

        const innerDens = innerTotal > 0 ? innerDark / innerTotal : 0;
        const outerDens = outerTotal > 0 ? outerDark / outerTotal : 0;
        const midBarDens = midBarTotal > 0 ? midBarDark / midBarTotal : 0;
        const score = innerDens * 0.35 + outerDens * 0.65;
        cells.push({ idx: c, innerDens, outerDens, midBarDens, score });
      }

      // Measure ink inside printed question number cell [xLeft .. colSegs[0].x]
      const noLeftX = Math.round(interpSegX(leftSeg, rowYMid));
      const noRightX = Math.round(interpSegX(colSegs[0], rowYMid));
      const noW = noRightX - noLeftX;
      let noCellInkDens = 0.1;
      if (noW >= 12) {
        const noPadX = Math.max(3, Math.round(noW * 0.16));
        const noPadY = Math.max(3, Math.round(rh * 0.17));
        const noCx = (noLeftX + noRightX) / 2;
        const ny1 = Math.round(y1Base + topRSlope * (noCx - xLeft)) + noPadY;
        const ny2 = Math.round(y2Base + botRSlope * (noCx - xLeft)) - noPadY;
        let noTot = 0;
        let noDark = 0;
        for (let py = ny1; py <= ny2; py++) {
          if (py < 0 || py >= h) continue;
          const rowOff = py * w;
          for (let px = noLeftX + noPadX; px <= noRightX - noPadX; px++) {
            if (px < 0 || px >= w) continue;
            noTot++;
            if (bin[rowOff + px]) noDark++;
          }
        }
        noCellInkDens = noTot > 0 ? noDark / noTot : 0;
      }

      // Tight row bounding box without excessive tilt inflation (adjacent rows never bleed into Zoom crop)
      const rowShiftMid = rowSlopeMid * (midTableX - xLeft);
      const tiltTol = Math.min(Math.round(rh * 0.16), Math.round(Math.abs(rowSlopeMid * tw * 0.32)));
      tableRows.push({
        xLeft,
        xRight,
        yTop: Math.round(y1Base + rowShiftMid - tiltTol),
        yBottom: Math.round(y2Base + rowShiftMid + tiltTol),
        slope: rowSlopeMid,
        cells,
        optCols,
        noCellInkDens
      });
    }

    if (tableRows.length > 0) {
      detectedTables.push(tableRows);
      const topLeftY = cleanHLines[0];
      const botLeftY = cleanHLines[cleanHLines.length - 1];
      const topRightY = Math.round(topLeftY + getRowSlope(topLeftY) * tw);
      const botRightY = Math.round(botLeftY + getRowSlope(botLeftY) * tw);
      blockGeometries.push({
        xLeft,
        xRight,
        yTop: Math.min(topLeftY, topRightY),
        yBot: Math.max(botLeftY, botRightY),
        tl: { x: Math.round(interpSegX(leftSeg, topLeftY)), y: topLeftY },
        tr: { x: Math.round(interpSegX(rightSeg, topRightY)), y: topRightY },
        br: { x: Math.round(interpSegX(rightSeg, botRightY)), y: botRightY },
        bl: { x: Math.round(interpSegX(leftSeg, botLeftY)), y: botLeftY },
        rowCount: tableRows.length,
        optCols
      });
    }
  }

  const totalRows = detectedTables.reduce((acc, t) => acc + t.length, 0);
  const avgSlope = slopeCount > 0 ? slopeSum / slopeCount : 0;
  return { angleDeg, tables: detectedTables, blockGeometries, totalRows, avgSlope };
}

/**
 * Pure TypeScript Computer Vision MCQ Answer Grid Scanner (works in Node tests & Browser ImageData).
 */
export function scanGridAnswerSheetFromGray(
  gray: Uint8Array,
  w: number,
  h: number,
  answerKey: LocalGridKeyItem[]
): LocalGridScanOutput {
  const sortedKey = [...answerKey].sort((a, b) => a.number - b.number);
  const mcqKeys = sortedKey.filter((k) => k.type === 'multiple_choice');
  const essayKeys = sortedKey.filter((k) => k.type === 'essay');
  const hasKeyE = mcqKeys.some((k) => String(k.correctAnswer || '').trim().toUpperCase().startsWith('E'));

  // Pass at 0° first
  let bestPass = detectTablesAtAngle(gray, w, h, 0, hasKeyE);

  // If 0° detected less than ~65% of MCQ rows (e.g. rotated mobile camera shot), probe small deskew angles
  const targetThreshold = Math.max(3, Math.ceil(mcqKeys.length * 0.65));
  if (bestPass.totalRows < targetThreshold && mcqKeys.length > 0) {
    for (const angle of [-1.5, 1.5, -2.5, 2.5, -4, 4]) {
      const candidate = detectTablesAtAngle(gray, w, h, angle, hasKeyE);
      if (
        candidate.tables.length > bestPass.tables.length ||
        (candidate.tables.length === bestPass.tables.length && candidate.totalRows > bestPass.totalRows)
      ) {
        bestPass = candidate;
      }
    }
  }

  // Guard against printed column header rows (`No | A | B | C | D`) at row 0 of each table
  let tables = bestPass.tables.map((t) => [...t]);
  let totalRows = tables.reduce((s, t) => s + t.length, 0);
  if (mcqKeys.length > 0 && tables.length > 0 && totalRows > mcqKeys.length) {
    const excess = totalRows - mcqKeys.length;
    if (excess >= tables.length - 1) {
      const row0MaxScores = tables.map((t) => Math.max(...t[0].cells.map((c) => c.score)));
      const allRow0LookBlankHeader = row0MaxScores.every((sc) => sc < 0.095);
      if (allRow0LookBlankHeader || excess === tables.length) {
        tables = tables.map((t) => t.slice(1)).filter((t) => t.length > 0);
        totalRows = tables.reduce((s, t) => s + t.length, 0);
      }
    }
  }

  const flatRows = tables.flat();
  const gradedItems: LocalGradedItem[] = [];
  let matchedMcqCount = 0;

  for (let i = 0; i < mcqKeys.length; i++) {
    const keyItem = mcqKeys[i];
    const targetKey = String(keyItem.correctAnswer || '').trim().toUpperCase().slice(0, 1);
    const maxPts = Number(keyItem.points) > 0 ? Number(keyItem.points) : 1;
    const row = flatRows[i];

    if (!row) {
      gradedItems.push({
        number: keyItem.number,
        printedNumber: keyItem.number,
        numberMismatch: false,
        printedNumberConfirmed: false,
        zoomValidated: false,
        bboxLocked: true,
        type: 'multiple_choice',
        correctAnswer: targetKey,
        maxPoints: maxPts,
        rawMarksObserved: '',
        activeMarks: [],
        cancelledMarks: [],
        markType: 'local_cv_unmatched',
        initialDetectedAnswer: '',
        detectedAnswer: '',
        detectionStatus: 'unclear',
        manualStatusOverride: '',
        needsVerification: true,
        verifiedByTeacher: false,
        isCorrect: false,
        earnedPoints: 0,
        confidence: 'low',
        confidencePercent: 0,
        feedback: `Baris tabel no. ${keyItem.number} tidak terdeteksi otomatis. Ketuk pilihan jawaban sesuai foto.`
      });
      continue;
    }

    matchedMcqCount++;
    const letters = OPTION_LETTERS.slice(0, row.optCols);
    const ranked = [...row.cells].sort((a, b) => b.score - a.score);
    const bottomScores = ranked.slice(Math.max(1, ranked.length - 2)).map((c) => c.score);
    const baseline =
      bottomScores.reduce((sum, v) => sum + v, 0) / Math.max(1, bottomScores.length);

    const top1 = ranked[0];
    const top2 = ranked[1];
    const gapRatio = top1.score / Math.max(0.01, top2 ? top2.score : 0.01);

    // Check heavy-ink scribbled cancellation (`c1` filled heavy >= 0.48, `c2` crisp X >= 0.11) BEFORE relative threshold
    const isHeavyCancellation =
      top2 &&
      top1.innerDens >= 0.48 &&
      top2.score >= Math.max(0.11, baseline * 1.65) &&
      top1.innerDens > top2.innerDens * 1.38;

    const absFloor = Math.max(0.092, baseline * 1.52);
    const relFloor = Math.max(absFloor, top1.score * 0.56);
    const active = isHeavyCancellation
      ? [top1, top2]
      : ranked.filter(
          (c, rankIdx) =>
            c.score >= relFloor &&
            (rankIdx === 0 || c.outerDens >= 0.068 || c.score >= top1.score * 0.68)
        );

    const bbox = mapRotatedBoxToOriginalNormalized(
      row.xLeft,
      row.yTop,
      row.xRight,
      row.yBottom,
      w,
      h,
      bestPass.angleDeg
    );

    const printedNumberConfirmed = row.noCellInkDens >= 0.008 && row.noCellInkDens <= 0.65;
    let detectedAnswer = '';
    let detectionStatus: GraderDetectionStatus = 'clear';
    let needsVerification = false;
    let activeMarks: string[] = [];
    let cancelledMarks: string[] = [];
    let confidence: 'high' | 'medium' | 'low' = 'high';
    let confidencePercent = 94;
    let feedback = '';

    if (active.length === 0) {
      detectedAnswer = 'KOSONG';
      detectionStatus = 'empty';
      activeMarks = [];
      if (top1.score > 0.068 || gapRatio > 1.32) {
        needsVerification = true;
        confidence = 'low';
        confidencePercent = 52;
        feedback = `Terbaca kosong, namun ada goresan tipis di ${letters[top1.idx]}. Mohon cek potongan foto.`;
      } else {
        confidence = 'high';
        confidencePercent = 90;
        feedback = 'Tidak ada tanda silang (X) terdeteksi pada baris ini (KOSONG).';
      }
    } else if (active.length === 1) {
      const chosenLetter = letters[active[0].idx];
      detectedAnswer = chosenLetter;
      activeMarks = [chosenLetter];
      if (gapRatio < 1.24 || active[0].score < 0.098) {
        detectionStatus = 'unclear';
        needsVerification = true;
        confidence = 'medium';
        confidencePercent = Math.round(Math.min(82, Math.max(58, gapRatio * 55)));
        feedback = `Terbaca ${chosenLetter} dengan kontras tipis — mohon konfirmasi cepat.`;
      } else {
        detectionStatus = 'clear';
        needsVerification = false;
        confidence = 'high';
        confidencePercent = Math.round(Math.min(99, Math.max(85, gapRatio * 48)));
      }
    } else if (isHeavyCancellation && top2) {
      const cancelL = letters[top1.idx];
      const chosenL = letters[top2.idx];
      cancelledMarks = [cancelL];
      activeMarks = [chosenL];
      detectedAnswer = chosenL;
      detectionStatus = 'corrected';
      needsVerification = true;
      confidence = 'medium';
      confidencePercent = 72;
      feedback = `Terdeteksi coretan pembatalan di ${cancelL} dan jawaban aktif ${chosenL}. Mohon pastikan sesuai foto.`;
    } else {
      activeMarks = active.map((c) => letters[c.idx]);
      detectedAnswer = 'GANDA';
      detectionStatus = 'multiple_answers';
      needsVerification = true;
      confidence = 'medium';
      confidencePercent = 65;
      feedback = `Terdeteksi tanda lebih dari satu (${activeMarks.join(', ')}). Mohon verifikasi guru.`;
    }

    if (!printedNumberConfirmed) {
      needsVerification = true;
      confidence = 'low';
      confidencePercent = Math.min(confidencePercent, 55);
      feedback = `Area nomor tercetak no. ${keyItem.number} kurang terbaca jelas pada potongan tabel — harap pastikan posisi baris.`;
    }

    const isAnswerOption = OPTION_LETTERS.includes(detectedAnswer as (typeof OPTION_LETTERS)[number]);
    const isCorrect = isAnswerOption && detectedAnswer === targetKey;
    const earnedPoints = isCorrect ? maxPts : 0;

    if (!feedback) {
      feedback = isCorrect
        ? `Terdeteksi ${detectedAnswer} (Benar).`
        : `Terdeteksi ${detectedAnswer} (Salah, kunci ${targetKey}).`;
    }

    gradedItems.push({
      number: keyItem.number,
      printedNumber: keyItem.number,
      numberMismatch: false,
      printedNumberConfirmed,
      zoomValidated: printedNumberConfirmed,
      bboxLocked: true,
      type: 'multiple_choice',
      correctAnswer: targetKey,
      maxPoints: maxPts,
      rawMarksObserved: [
        ...activeMarks.map((m) => `X:${m}`),
        ...cancelledMarks.map((m) => `BATAL:${m}`)
      ].join(', '),
      activeMarks,
      cancelledMarks,
      markType: 'local_cv_grid_x',
      initialDetectedAnswer: detectedAnswer,
      detectedAnswer,
      detectionStatus,
      manualStatusOverride: '',
      needsVerification,
      verifiedByTeacher: false,
      isCorrect,
      earnedPoints,
      confidence,
      confidencePercent,
      feedback,
      bbox
    });
  }

  // Preserve Essay items cleanly for teacher scoring beside photo
  for (const eKey of essayKeys) {
    const maxPts = Number(eKey.points) > 0 ? Number(eKey.points) : 5;
    gradedItems.push({
      number: eKey.number,
      printedNumber: eKey.number,
      numberMismatch: false,
      printedNumberConfirmed: true,
      zoomValidated: true,
      bboxLocked: true,
      type: 'essay',
      correctAnswer: String(eKey.correctAnswer || '').trim(),
      maxPoints: maxPts,
      rawMarksObserved: '',
      activeMarks: [],
      cancelledMarks: [],
      markType: 'essay_teacher_check',
      initialDetectedAnswer: '',
      detectedAnswer: '',
      detectionStatus: 'unclear',
      manualStatusOverride: '',
      needsVerification: true,
      verifiedByTeacher: false,
      isCorrect: false,
      earnedPoints: 0,
      confidence: 'low',
      confidencePercent: 0,
      feedback: `Soal Uraian No. ${eKey.number}: lihat tulisan jawaban di foto asli lalu isi poin (0–${maxPts}).`
    });
  }

  gradedItems.sort((a, b) => a.number - b.number);
  const validated = validateItemsZoomConsistency(gray, w, h, gradedItems);
  const finalItems = validated.items;
  const totals = computeGraderSummaryTotals(finalItems, null);

  const absAngle = Math.abs(bestPass.angleDeg);
  const hasTiltedRows = absAngle > 0.5 || Math.abs(bestPass.avgSlope) > 0.025;
  const noteParts: string[] = [];
  if (tables.length > 0) {
    noteParts.push(
      `Pemindai tabel LJK lokal mendeteksi ${tables.length} blok tabel (${matchedMcqCount}/${mcqKeys.length} soal PG terbaca).`
    );
  } else {
    noteParts.push(
      'Tabel kotak pilihan ganda tidak terdeteksi jelas pada foto — mode verifikasi manual disiapkan.'
    );
  }
  if (essayKeys.length > 0) {
    noteParts.push(`${essayKeys.length} soal Uraian siap diberi poin langsung oleh guru.`);
  }

  return {
    usedLocalScanner: true,
    gridTablesDetected: tables.length,
    gridRowsDetected: totalRows,
    matchedMcqCount,
    appliedAngleDeg: bestPass.angleDeg,
    zoomValidation: validated.summary,
    result: {
      isPhotoAcceptable: true,
      qualityStatus: tables.length === 0 ? 'blurry' : hasTiltedRows ? 'tilted' : 'good',
      qualityIssues:
        tables.length === 0
          ? ['Garis kotak pilihan ganda tidak terdeteksi jelas pada foto ini.']
          : [],
      qualityFeedback:
        tables.length > 0
          ? 'Tabel pilihan ganda terbaca melalui pemindai LJK lokal.'
          : 'Foto dimuat untuk verifikasi manual karena garis kotak tidak terdeteksi.',
      overallNotes: noteParts.join(' '),
      layoutColumns: Math.max(1, tables.length),
      totalQuestions: totals.totalQuestions,
      correctCount: totals.correctCount,
      wrongCount: totals.wrongCount,
      unansweredCount: totals.unansweredCount,
      doubleCount: totals.doubleCount,
      cancelledCount: totals.cancelledCount,
      verificationRequiredCount: totals.verificationRequiredCount,
      totalEarnedPoints: totals.totalEarnedPoints,
      totalMaxPoints: totals.totalMaxPoints,
      computedScoreScale100: totals.computedScoreScale100,
      scoreScale100: totals.scoreScale100,
      usesEqualWeights: totals.usesEqualWeights,
      manualScoreOverridden: false,
      items: finalItems
    }
  };
}

/**
 * Verify that every MCQ row's cropped bounding box is unique, ordered monotonically inside its column,
 * does not collide/shift onto an adjacent row, and contains printed-number ink on the left side.
 * NEVER shifts coordinates or alters detected answers; flags unverified rows as PERLU VERIFIKASI.
 */
export function validateItemsZoomConsistency<
  T extends {
    number: number;
    printedNumber?: number | null;
    numberMismatch?: boolean;
    type: string;
    needsVerification: boolean;
    feedback: string;
    bbox?: LocalGridBBox;
    shiftWarning?: string;
    zoomValidated?: boolean;
    bboxLocked?: boolean;
  }
>(gray: Uint8Array, w: number, h: number, items: T[]): { items: T[]; summary: ZoomValidationSummary } {
  const mcqWithBox = items.filter((it) => it.type === 'multiple_choice' && it.bbox);
  if (mcqWithBox.length === 0) {
    return {
      items: items.map((it) => ({ ...it, bboxLocked: true, zoomValidated: it.type === 'essay' })),
      summary: { validatedCount: 0, flaggedCount: 0, flaggedNumbers: [] }
    };
  }

  const radius = Math.max(10, Math.round(w * 0.015));
  const bin = bradleyThreshold(gray, w, h, radius, 0.1);

  const overlapNumbers = new Set<number>();
  const nonMonotonicNumbers = new Set<number>();

  // 1. Check unique non-overlapping centers across all MCQ items
  for (let i = 0; i < mcqWithBox.length; i++) {
    const a = mcqWithBox[i];
    const ba = a.bbox!;
    const wa = Math.max(1, ba.xmax - ba.xmin);
    const ha = Math.max(1, ba.ymax - ba.ymin);
    const cxa = (ba.xmin + ba.xmax) / 2;
    const cya = (ba.ymin + ba.ymax) / 2;

    for (let j = i + 1; j < mcqWithBox.length; j++) {
      const b = mcqWithBox[j];
      const bb = b.bbox!;
      const wb = Math.max(1, bb.xmax - bb.xmin);
      const hb = Math.max(1, bb.ymax - bb.ymin);
      const cxb = (bb.xmin + bb.xmax) / 2;
      const cyb = (bb.ymin + bb.ymax) / 2;

      if (Math.abs(cxa - cxb) < Math.min(wa, wb) * 0.48 && Math.abs(cya - cyb) < Math.min(ha, hb) * 0.42) {
        overlapNumbers.add(a.number);
        overlapNumbers.add(b.number);
      }
    }
  }

  // 2. Check monotonic downward order inside each table column
  const sortedMcq = [...mcqWithBox].sort((a, b) => a.number - b.number);
  for (let i = 1; i < sortedMcq.length; i++) {
    const prev = sortedMcq[i - 1];
    const curr = sortedMcq[i];
    const bp = prev.bbox!;
    const bc = curr.bbox!;
    const colW = Math.max(20, Math.min(bp.xmax - bp.xmin, bc.xmax - bc.xmin));
    const sameCol = Math.abs((bp.xmin + bp.xmax) / 2 - (bc.xmin + bc.xmax) / 2) < colW * 0.55;
    if (sameCol && curr.number - prev.number <= 3) {
      const prevCy = (bp.ymin + bp.ymax) / 2;
      const currCy = (bc.ymin + bc.ymax) / 2;
      if (currCy <= prevCy + 1) {
        nonMonotonicNumbers.add(prev.number);
        nonMonotonicNumbers.add(curr.number);
      }
    }
  }

  let validatedCount = 0;
  const flaggedNumbers: number[] = [];

  const nextItems = items.map((it) => {
    if (it.type !== 'multiple_choice') {
      return { ...it, bboxLocked: true, zoomValidated: true };
    }
    if (!it.bbox) {
      flaggedNumbers.push(it.number);
      return {
        ...it,
        bboxLocked: true,
        zoomValidated: false,
        needsVerification: true
      };
    }

    const b = it.bbox;
    const bwNorm = b.xmax - b.xmin;
    const bhNorm = b.ymax - b.ymin;
    const sx1 = Math.max(0, Math.floor((b.xmin / 1000) * w));
    const sy1 = Math.max(0, Math.floor((b.ymin / 1000) * h));
    const sx2 = Math.min(w - 1, Math.ceil((b.xmax / 1000) * w));
    const sy2 = Math.min(h - 1, Math.ceil((b.ymax / 1000) * h));
    const pxW = sx2 - sx1;
    const pxH = sy2 - sy1;

    let leftInkDens = 0;
    if (pxW >= 24 && pxH >= 8) {
      const ix1 = sx1 + Math.max(2, Math.round(pxW * 0.03));
      const ix2 = Math.min(sx2 - 2, sx1 + Math.round(pxW * 0.24));
      const iy1 = sy1 + Math.max(2, Math.round(pxH * 0.16));
      const iy2 = sy2 - Math.max(2, Math.round(pxH * 0.16));
      let tot = 0;
      let dark = 0;
      for (let py = iy1; py <= iy2; py++) {
        const off = py * w;
        for (let px = ix1; px <= ix2; px++) {
          tot++;
          if (bin[off + px]) dark++;
        }
      }
      leftInkDens = tot > 0 ? dark / tot : 0;
    }

    const badBoxDims = bwNorm < 55 || bhNorm < 7 || bwNorm / Math.max(1, bhNorm) < 1.6;
    const isOverlap = overlapNumbers.has(it.number);
    const isOutOfOrder = nonMonotonicNumbers.has(it.number);
    const missingNoInk = leftInkDens < 0.008 || leftInkDens > 0.7;
    const hasNumMismatch = Boolean(it.numberMismatch) || Boolean(it.shiftWarning);

    const zoomOk = !badBoxDims && !isOverlap && !isOutOfOrder && !missingNoInk && !hasNumMismatch;
    if (zoomOk) {
      validatedCount++;
      return { ...it, bboxLocked: true, zoomValidated: true };
    }

    flaggedNumbers.push(it.number);
    const issueMsg = isOverlap
      ? `Area potongan bukti no. ${it.number} bertumpukan dengan baris lain — periksa langsung di foto penuh.`
      : isOutOfOrder
        ? `Urutan baris foto no. ${it.number} tidak berurutan pada kolom — wajib cek guru.`
        : badBoxDims
          ? `Ukuran area foto no. ${it.number} tidak wajar — periksa bukti pada foto penuh.`
          : missingNoInk
            ? `Angka nomor tercetak pada area bukti no. ${it.number} kurang terbaca — pastikan kesesuaian baris.`
            : '';

    const mergedFeedback =
      issueMsg && !String(it.feedback || '').includes(issueMsg)
        ? `${it.feedback ? `${it.feedback} ` : ''}${issueMsg}`.trim()
        : it.feedback;

    return {
      ...it,
      bboxLocked: true,
      zoomValidated: false,
      needsVerification: true,
      shiftWarning: it.shiftWarning || issueMsg || undefined,
      feedback: mergedFeedback
    };
  });

  return {
    items: nextItems,
    summary: {
      validatedCount,
      flaggedCount: flaggedNumbers.length,
      flaggedNumbers
    }
  };
}

function loadImageSrc(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Gagal memuat gambar untuk pemindaian lokal.'));
    img.src = src;
  });
}

export async function validateItemsZoomConsistencyFromDataUrl<
  T extends {
    number: number;
    printedNumber?: number | null;
    numberMismatch?: boolean;
    type: string;
    needsVerification: boolean;
    feedback: string;
    bbox?: LocalGridBBox;
    shiftWarning?: string;
    zoomValidated?: boolean;
    bboxLocked?: boolean;
  }
>(imageUrl: string, items: T[]): Promise<{ items: T[]; summary: ZoomValidationSummary }> {
  if (!imageUrl || items.length === 0) {
    return {
      items,
      summary: { validatedCount: 0, flaggedCount: 0, flaggedNumbers: [] }
    };
  }
  try {
    const img = await loadImageSrc(imageUrl);
    const rawW = img.naturalWidth || img.width;
    const rawH = img.naturalHeight || img.height;
    if (!rawW || !rawH) {
      return { items, summary: { validatedCount: 0, flaggedCount: 0, flaggedNumbers: [] } };
    }
    const targetW = Math.min(960, Math.max(480, rawW));
    const scale = targetW / rawW;
    const w = Math.max(120, Math.round(rawW * scale));
    const h = Math.max(120, Math.round(rawH * scale));

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return { items, summary: { validatedCount: 0, flaggedCount: 0, flaggedNumbers: [] } };

    ctx.drawImage(img, 0, 0, w, h);
    const rgba = ctx.getImageData(0, 0, w, h).data;
    const gray = new Uint8Array(w * h);
    for (let i = 0, p = 0; i < gray.length; i++, p += 4) {
      gray[i] = Math.round(0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2]);
    }
    return validateItemsZoomConsistency(gray, w, h, items);
  } catch {
    return { items, summary: { validatedCount: 0, flaggedCount: 0, flaggedNumbers: [] } };
  }
}

/**
 * Browser canvas wrapper: reads oriented image pixels into grayscale buffer and runs scanGridAnswerSheetFromGray.
 */
export async function runLocalGridPhotoGrading(params: {
  blob?: Blob;
  dataUrl?: string;
  answerKey: LocalGridKeyItem[];
  rotationDeg?: number;
}): Promise<LocalGridScanOutput> {
  let srcUrl = params.dataUrl || '';
  let revokeLater = false;
  if (!srcUrl && params.blob) {
    srcUrl = URL.createObjectURL(params.blob);
    revokeLater = true;
  }
  if (!srcUrl) {
    throw new Error('Data gambar tidak tersedia untuk pemindaian lokal.');
  }

  try {
    const img = await loadImageSrc(srcUrl);
    const rawW = img.naturalWidth || img.width;
    const rawH = img.naturalHeight || img.height;
    if (!rawW || !rawH) {
      throw new Error('Dimensi gambar tidak valid.');
    }

    const normalizedDeg = params.dataUrl
      ? 0
      : (((params.rotationDeg || 0) % 360) + 360) % 360;
    const swap = normalizedDeg === 90 || normalizedDeg === 270;
    const orientedW = swap ? rawH : rawW;
    const orientedH = swap ? rawW : rawH;

    // 1000px target width preserves crisp table borders & fast (<100ms) integral processing on Android WebView
    const targetW = Math.min(1100, Math.max(720, orientedW));
    const scale = targetW / orientedW;
    const w = Math.max(120, Math.round(orientedW * scale));
    const h = Math.max(120, Math.round(orientedH * scale));

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
      throw new Error('Canvas 2D tidak tersedia pada browser ini.');
    }

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
    ctx.translate(w / 2, h / 2);
    ctx.rotate((normalizedDeg * Math.PI) / 180);
    ctx.scale(scale, scale);
    ctx.drawImage(img, -rawW / 2, -rawH / 2);

    const rgba = ctx.getImageData(0, 0, w, h).data;
    const gray = new Uint8Array(w * h);
    for (let i = 0, p = 0; i < gray.length; i++, p += 4) {
      gray[i] = Math.round(0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2]);
    }

    return scanGridAnswerSheetFromGray(gray, w, h, params.answerKey);
  } finally {
    if (revokeLater) {
      URL.revokeObjectURL(srcUrl);
    }
  }
}
