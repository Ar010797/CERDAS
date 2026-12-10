import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  collection,
  doc,
  getDoc,
  setDoc,
  addDoc,
  deleteDoc,
  query,
  where,
  onSnapshot,
  serverTimestamp,
  orderBy
} from 'firebase/firestore';
import { ref, uploadBytes, getDownloadURL } from 'firebase/storage';
import { db, storage } from '../../lib/firebase';
import { useAuth } from '../../contexts/AuthContext';
import { logActivity } from '../../lib/activity';
import { ALL_AVAILABLE_CLASSES, getClassVariants, sortStudentsAlphabetically } from '../../lib/schoolClasses';
import {
  buildSemesterGradeWriteFields,
  extractSemesterGrades,
  GradeSemester,
  normalizeGradeSemester,
  resolveActiveSchoolSemester
} from '../../lib/gradeSync';
import {
  DisplayAnswerStatus,
  RevisionLogEntry,
  OfflineAssessmentMetaEntry,
  buildAssessmentSlotKey,
  isItemPendingVerification,
  resolveDisplayAnswerStatus,
  computeGraderSummaryTotals,
  upsertSubjectGradeNoDuplicate,
  buildRevisionDiff,
  formatGraderScoreId,
  roundScoreMax2,
  extractReadableErrorMessage,
  formatHostingErrorPayload
} from '../../lib/offlineGraderUtils';
import { runLocalGridPhotoGrading, validateItemsZoomConsistencyFromDataUrl } from '../../lib/localGridGrader';
import {
  prepareSinglePassMappedSheet,
  PreparedMappedSheet,
  NormalizedMcqBounds,
  evaluateCameraFrameQuality
} from '../../lib/sheetPerspective';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import {
  Camera,
  Upload,
  RotateCw,
  RotateCcw,
  RefreshCw,
  CheckCircle2,
  XCircle,
  AlertCircle,
  AlertTriangle,
  Plus,
  Trash2,
  Save,
  Sparkles,
  BookOpen,
  FileDown,
  Loader2,
  ArrowRight,
  KeyRound,
  ZoomIn,
  ZoomOut,
  Crop,
  X,
  ClipboardCheck,
  ShieldCheck,
  Eye,
  Edit3,
  History,
  SlidersHorizontal,
  Filter,
  Calendar,
  UserCheck,
  Lock,
  Image as ImageIcon,
  Check,
  ChevronDown,
  ChevronUp
} from 'lucide-react';

interface Student {
  id: string;
  nisn: string;
  name: string;
  absen_number?: string;
  classId: string;
}

interface AnswerKeyItem {
  number: number;
  type: 'multiple_choice' | 'essay';
  correctAnswer: string;
  points: number;
  notes?: string;
}

interface SavedAnswerKey {
  id: string;
  title: string;
  classId: string;
  subject: string;
  assessmentCategory: AssessmentCategory;
  items: AnswerKeyItem[];
  createdBy?: string;
  updatedAt?: any;
}

type AssessmentCategory = 'tugas' | 'ulanganHarian' | 'pts' | 'pas';
type DetectionStatus = 'clear' | 'corrected' | 'multiple_answers' | 'unclear' | 'empty';
type QualityStatus =
  | 'good'
  | 'blurry'
  | 'cropped'
  | 'too_dark'
  | 'tilted'
  | 'folded'
  | 'obstructed';

interface BoundingBox {
  ymin: number;
  xmin: number;
  ymax: number;
  xmax: number;
}

interface GradedItem {
  number: number;
  printedNumber?: number | null;
  numberMismatch?: boolean;
  printedNumberConfirmed?: boolean;
  zoomValidated?: boolean;
  bboxLocked?: boolean;
  type: 'multiple_choice' | 'essay';
  correctAnswer: string;
  maxPoints: number;
  rawMarksObserved: string;
  activeMarks?: string[];
  cancelledMarks?: string[];
  markType?: string;
  initialDetectedAnswer?: string;
  detectedAnswer: string;
  detectionStatus: DetectionStatus;
  manualStatusOverride?: DisplayAnswerStatus | '';
  needsVerification: boolean;
  verifiedByTeacher: boolean;
  isCorrect: boolean;
  earnedPoints: number;
  confidence: 'high' | 'medium' | 'low';
  confidencePercent?: number;
  rechecked?: boolean;
  recheckDisagreed?: boolean;
  recheckNote?: string;
  shiftWarning?: string;
  feedback: string;
  bbox?: BoundingBox;
  evidenceCropUrl?: string;
}

interface GradingResult {
  isPhotoAcceptable: boolean;
  qualityStatus: QualityStatus;
  qualityIssues: string[];
  qualityFeedback: string;
  overallNotes: string;
  layoutColumns?: number;
  totalQuestions: number;
  correctCount: number;
  wrongCount: number;
  unansweredCount: number;
  doubleCount?: number;
  cancelledCount?: number;
  verificationRequiredCount: number;
  totalEarnedPoints: number;
  totalMaxPoints: number;
  computedScoreScale100?: number;
  scoreScale100: number;
  usesEqualWeights?: boolean;
  manualScoreOverridden?: boolean;
  items: GradedItem[];
}

interface PhotoRejection {
  qualityStatus: QualityStatus;
  qualityIssues: string[];
  qualityFeedback: string;
}

interface OfflineHistoryRecord {
  id: string;
  slotKey?: string;
  keyId?: string;
  title: string;
  classId: string;
  subject: string;
  assessmentCategory: AssessmentCategory;
  assessmentDate?: string;
  semester?: GradeSemester;
  studentId: string;
  studentName: string;
  studentAbsen?: string;
  studentSource?: 'daftar_kelas' | 'input_manual';
  scoreScale100: number;
  computedScoreScale100?: number;
  manualScoreOverridden?: boolean;
  totalEarnedPoints: number;
  totalMaxPoints: number;
  correctCount: number;
  wrongCount: number;
  unansweredCount: number;
  doubleCount?: number;
  cancelledCount?: number;
  layoutColumns?: number;
  totalQuestions: number;
  qualityStatus?: QualityStatus;
  originalPhotoUrl?: string;
  items: GradedItem[];
  revisionHistory?: RevisionLogEntry[];
  verifiedBy?: string;
  approvedAtIso?: string;
  gradedBy: string;
  gradedAtIso: string;
  updatedAtIso?: string;
}

const OPTION_LETTERS = ['A', 'B', 'C', 'D', 'E'] as const;

const MANUAL_STATUS_OPTIONS: DisplayAnswerStatus[] = [
  'BENAR',
  'SALAH',
  'KOSONG',
  'GANDA',
  'DIBATALKAN',
  'PERLU VERIFIKASI'
];

const CATEGORY_OPTIONS: { value: AssessmentCategory; shortLabel: string; label: string; targetDesc: string }[] = [
  { value: 'tugas', shortLabel: 'Tugas', label: 'Tugas', targetDesc: 'Masuk ke kolom Nilai Tugas' },
  { value: 'ulanganHarian', shortLabel: 'UH', label: 'UH (Ulangan Harian)', targetDesc: 'Masuk ke kolom Ulangan Harian' },
  { value: 'pts', shortLabel: 'UTS', label: 'UTS (Tengah Semester)', targetDesc: 'Masuk ke kolom UTS / PTS' },
  { value: 'pas', shortLabel: 'UAS', label: 'UAS (Akhir Semester)', targetDesc: 'Masuk ke kolom UAS / PAS' }
];

const CATEGORY_LABELS: Record<AssessmentCategory, string> = {
  tugas: 'Tugas',
  ulanganHarian: 'UH (Ulangan Harian)',
  pts: 'UTS (Tengah Semester)',
  pas: 'UAS (Akhir Semester)'
};

const QUALITY_LABELS: Record<QualityStatus, string> = {
  good: 'Foto Layak',
  blurry: 'Foto Buram / Tidak Fokus',
  cropped: 'Lembar Jawaban Terpotong',
  too_dark: 'Pencahayaan Terlalu Gelap',
  tilted: 'Sudut Foto Terlalu Miring',
  folded: 'Kertas Terlipat / Kusut',
  obstructed: 'Terhalang Bayangan / Benda'
};

function getTodayDateString(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function createDefaultMcqItems(count: number): AnswerKeyItem[] {
  return Array.from({ length: count }, (_, idx) => ({
    number: idx + 1,
    type: 'multiple_choice',
    correctAnswer: 'A',
    points: Math.round((100 / count) * 10) / 10,
    notes: ''
  }));
}

function slugKeyPart(val: string): string {
  return String(val || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 60);
}

function buildAutoKeyDocId(classId: string, subject: string, category: AssessmentCategory): string {
  return `auto__${slugKeyPart(classId)}__${slugKeyPart(subject)}__${slugKeyPart(category)}`;
}

function getTimestampMillis(val: any): number {
  if (!val) return 0;
  if (typeof val?.toMillis === 'function') return val.toMillis();
  if (typeof val?.seconds === 'number') return val.seconds * 1000;
  const parsed = Date.parse(String(val));
  return Number.isFinite(parsed) ? parsed : 0;
}

function isMedianOrAndroidWebView(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  const winAny = window as unknown as Record<string, any>;
  if (winAny.median || winAny.gonative || winAny.ReactNativeWebView || winAny.Capacitor) {
    return true;
  }
  const ua = String(navigator.userAgent || '').toLowerCase();
  return (
    ua.includes('median') ||
    ua.includes('gonative') ||
    ua.includes('; wv)') ||
    (ua.includes('android') && /version\/[\d.]+/.test(ua) && ua.includes('safari')) ||
    (ua.includes('android') && ua.includes('wv'))
  );
}

function readFileAsDataUrlSafe(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      if (result) resolve(result);
      else reject(new Error('Gagal membaca data foto dari perangkat.'));
    };
    reader.onerror = () => reject(new Error('Gagal membaca file foto dari memori perangkat.'));
    reader.readAsDataURL(file);
  });
}

function dataUrlToBlobSafe(dataUrl: string, fallbackType = 'image/jpeg'): Blob | null {
  try {
    const parts = dataUrl.split(',');
    if (parts.length < 2) return null;
    const mimeMatch = parts[0].match(/:(.*?);/);
    const mime = mimeMatch?.[1] || fallbackType;
    const binary = atob(parts[1]);
    const len = binary.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) bytes[i] = binary.charCodeAt(i);
    return new Blob([bytes], { type: mime });
  } catch {
    return null;
  }
}

/**
 * Reliable image loader for Desktop, Android Chrome, and Median.co Android WebView.
 * Tries `URL.createObjectURL` first; automatically falls back to `FileReader.readAsDataURL`
 * when WebView rejects `content://` or ephemeral blob URLs.
 */
async function loadFileToImageElement(file: File): Promise<HTMLImageElement> {
  const tryLoadSrc = (src: string, revokeAfter: boolean) =>
    new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        if (revokeAfter) URL.revokeObjectURL(src);
        if ((img.naturalWidth || img.width) > 0 && (img.naturalHeight || img.height) > 0) {
          resolve(img);
        } else {
          reject(new Error('Dimensi foto tidak valid (0px).'));
        }
      };
      img.onerror = () => {
        if (revokeAfter) URL.revokeObjectURL(src);
        reject(new Error('Gagal memuat gambar'));
      };
      img.src = src;
    });

  // Inside Android WebView/Median, FileReader works even when content:// blob handles expire
  if (!isMedianOrAndroidWebView() && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
    try {
      const objUrl = URL.createObjectURL(file);
      return await tryLoadSrc(objUrl, true);
    } catch {
      // Fall through to FileReader
    }
  }

  try {
    const dataUrl = await readFileAsDataUrlSafe(file);
    return await tryLoadSrc(dataUrl, false);
  } catch {
    // Last attempt via createObjectURL if FileReader failed in WebView
    const objUrl = URL.createObjectURL(file);
    return await tryLoadSrc(objUrl, true);
  }
}

function canvasToBoundedJpegDataUrl(
  canvas: HTMLCanvasElement,
  initialQuality: number,
  maxDataUrlChars: number
): string {
  let q = initialQuality;
  let out = canvas.toDataURL('image/jpeg', q);
  while (out.length > maxDataUrlChars && q > 0.56) {
    q = Math.max(0.54, Number((q - 0.08).toFixed(2)));
    out = canvas.toDataURL('image/jpeg', q);
  }
  return out;
}

function canvasToBlobWithFallback(
  canvas: HTMLCanvasElement,
  dataUrl: string,
  quality: number,
  fallbackFile: Blob
): Promise<Blob> {
  return new Promise((resolve) => {
    try {
      canvas.toBlob(
        (blob) => {
          if (blob && blob.size > 0) {
            resolve(blob);
          } else {
            resolve(dataUrlToBlobSafe(dataUrl) || fallbackFile);
          }
        },
        'image/jpeg',
        quality
      );
    } catch {
      resolve(dataUrlToBlobSafe(dataUrl) || fallbackFile);
    }
  });
}

function postJsonViaXhr(
  url: string,
  jsonBody: string,
  withCredentials: boolean,
  timeoutMs: number
): Promise<{ status: number; statusText: string; ok: boolean; contentType: string; text: string; redirected: boolean; url: string }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url, true);
    xhr.withCredentials = withCredentials;
    xhr.timeout = timeoutMs;
    xhr.setRequestHeader('Content-Type', 'application/json');
    xhr.setRequestHeader('Accept', 'application/json');
    xhr.onload = () => {
      const respUrl = xhr.responseURL || url;
      resolve({
        status: xhr.status || 0,
        statusText: String(xhr.statusText || ''),
        ok: xhr.status >= 200 && xhr.status < 300,
        contentType: String(xhr.getResponseHeader('content-type') || '').toLowerCase(),
        text: typeof xhr.responseText === 'string' ? xhr.responseText : '',
        redirected: Boolean(respUrl && respUrl !== url),
        url: respUrl
      });
    };
    xhr.onerror = () => reject(new TypeError('Failed to fetch (XHR network error)'));
    xhr.ontimeout = () => {
      const err = new Error('Timeout');
      (err as any).name = 'AbortError';
      reject(err);
    };
    xhr.send(jsonBody);
  });
}

async function generateOrientedImageData(
  file: File,
  deg: number,
  maxWidth = 1600,
  quality = 0.9
): Promise<{ blob: Blob; dataUrl: string; width: number; height: number }> {
  const normalizedDeg = ((deg % 360) + 360) % 360;
  const img = await loadFileToImageElement(file);

  const swap = normalizedDeg === 90 || normalizedDeg === 270;
  const rawW = swap ? img.height : img.width;
  const rawH = swap ? img.width : img.height;
  const scale = rawW > maxWidth ? maxWidth / rawW : 1;
  const outW = Math.max(1, Math.round(rawW * scale));
  const outH = Math.max(1, Math.round(rawH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas context unavailable');

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, outW, outH);
  ctx.translate(outW / 2, outH / 2);
  ctx.rotate((normalizedDeg * Math.PI) / 180);
  ctx.scale(scale, scale);
  ctx.drawImage(img, -img.width / 2, -img.height / 2);

  // Keep payload comfortably under serverless 4.5MB limit on mobile/Median WebViews
  const maxChars = isMedianOrAndroidWebView() ? 1_150_000 : 2_600_000;
  const dataUrl = canvasToBoundedJpegDataUrl(canvas, quality, maxChars);
  const blob = await canvasToBlobWithFallback(canvas, dataUrl, quality, file);
  return { blob, dataUrl, width: outW, height: outH };
}

/**
 * Single-pass non-destructive image analyzer + gentle contrast/brightness optimizer.
 * Keeps original image untouched for evidence crops & archiving; produces an enhanced
 * AI copy ONLY when lighting/contrast is dim or flat (never binarizes faint marks!).
 */
async function prepareAiImageSinglePass(
  file: File,
  deg: number,
  enableGentleEnhance: boolean,
  maxWidth = 1280,
  quality = 0.84
): Promise<{
  originalBlob: Blob;
  originalDataUrl: string;
  aiBlob: Blob;
  aiDataUrl: string;
  enhanced: boolean;
  width: number;
  height: number;
  avgLuma: number;
  contrastStd: number;
}> {
  const normalizedDeg = ((deg % 360) + 360) % 360;
  const inWebView = isMedianOrAndroidWebView();
  const effectiveMaxW = inWebView ? Math.min(maxWidth, 1220) : maxWidth;
  const img = await loadFileToImageElement(file);

  const swap = normalizedDeg === 90 || normalizedDeg === 270;
  const rawW = swap ? img.height : img.width;
  const rawH = swap ? img.width : img.height;
  const scale = rawW > effectiveMaxW ? effectiveMaxW / rawW : 1;
  const outW = Math.max(1, Math.round(rawW * scale));
  const outH = Math.max(1, Math.round(rawH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas context unavailable');

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, outW, outH);
  ctx.translate(outW / 2, outH / 2);
  ctx.rotate((normalizedDeg * Math.PI) / 180);
  ctx.scale(scale, scale);
  ctx.drawImage(img, -img.width / 2, -img.height / 2);

  // Fast luminance & contrast sample on tiny 160px thumbnail (<2ms)
  let avgLuma = 180;
  let contrastStd = 55;
  let lowP = 20;
  let highP = 240;
  try {
    const sw = Math.min(160, outW);
    const sh = Math.max(1, Math.round((outH / outW) * sw));
    const sampleCanvas = document.createElement('canvas');
    sampleCanvas.width = sw;
    sampleCanvas.height = sh;
    const sctx = sampleCanvas.getContext('2d');
    if (sctx) {
      sctx.drawImage(canvas, 0, 0, sw, sh);
      const pixels = sctx.getImageData(0, 0, sw, sh).data;
      const hist = new Uint32Array(256);
      const total = sw * sh;
      let sum = 0;
      let sumSq = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        const y = Math.round(0.299 * pixels[i] + 0.587 * pixels[i + 1] + 0.114 * pixels[i + 2]);
        hist[y]++;
        sum += y;
        sumSq += y * y;
      }
      avgLuma = sum / Math.max(1, total);
      contrastStd = Math.sqrt(Math.max(0, sumSq / Math.max(1, total) - avgLuma * avgLuma));

      // 2nd & 98th percentile for safe gentle contrast stretch
      const lowTarget = Math.floor(total * 0.02);
      const highTarget = Math.floor(total * 0.98);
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
  } catch {
    // Ignore sampling errors
  }

  // Keep base64 comfortably under ~850KB JPEG in WebView/Median so Vercel 4.5MB limit & mobile networks never truncate JSON
  const maxDataUrlChars = inWebView ? 1_150_000 : 2_200_000;
  const originalDataUrl = canvasToBoundedJpegDataUrl(canvas, quality, maxDataUrlChars);
  const originalBlob = await canvasToBlobWithFallback(canvas, originalDataUrl, quality, file);

  const span = highP - lowP;
  const needsGentleBoost =
    enableGentleEnhance &&
    avgLuma >= 24 &&
    span >= 28 &&
    (avgLuma < 170 || contrastStd < 52 || highP < 218 || lowP > 42);

  if (!needsGentleBoost) {
    return {
      originalBlob,
      originalDataUrl,
      aiBlob: originalBlob,
      aiDataUrl: originalDataUrl,
      enhanced: false,
      width: outW,
      height: outH,
      avgLuma,
      contrastStd
    };
  }

  // Gentle non-destructive linear stretch blended 62% with original (preserves faint pencil X & ink hierarchy!)
  try {
    const enhCanvas = document.createElement('canvas');
    enhCanvas.width = outW;
    enhCanvas.height = outH;
    const ectx = enhCanvas.getContext('2d');
    if (!ectx) throw new Error('no ctx');
    ectx.drawImage(canvas, 0, 0);
    const imgData = ectx.getImageData(0, 0, outW, outH);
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
    const aiDataUrl = canvasToBoundedJpegDataUrl(enhCanvas, quality, maxDataUrlChars);
    const aiBlob = await canvasToBlobWithFallback(enhCanvas, aiDataUrl, quality, originalBlob);
    return {
      originalBlob,
      originalDataUrl,
      aiBlob,
      aiDataUrl,
      enhanced: true,
      width: outW,
      height: outH,
      avgLuma,
      contrastStd
    };
  } catch {
    return {
      originalBlob,
      originalDataUrl,
      aiBlob: originalBlob,
      aiDataUrl: originalDataUrl,
      enhanced: false,
      width: outW,
      height: outH,
      avgLuma,
      contrastStd
    };
  }
}

async function cropEvidenceThumbnails(
  orientedImageUrl: string,
  items: GradedItem[]
): Promise<GradedItem[]> {
  if (!orientedImageUrl || items.length === 0) return items;

  return new Promise((resolve) => {
    const img = new Image();
    const isLocalUrl =
      orientedImageUrl.startsWith('data:') || orientedImageUrl.startsWith('blob:');
    // Android WebViews can refuse loading `data:`/`blob:` images if crossOrigin='anonymous' is set
    if (!isLocalUrl) {
      img.crossOrigin = 'anonymous';
    }
    img.onload = () => {
      const iw = img.naturalWidth || img.width;
      const ih = img.naturalHeight || img.height;
      if (!iw || !ih) {
        resolve(items);
        return;
      }

      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        resolve(items);
        return;
      }

      const updated = items.map((item) => {
        if (!item.bbox) return item;
        const rowW = Math.max(20, item.bbox.xmax - item.bbox.xmin);
        const rowH = Math.max(6, item.bbox.ymax - item.bbox.ymin);

        // Tight proportional padding on rectified image so adjacent rows (No. 1/2, 9/10, 29/30) never appear inside this crop
        const padY =
          item.type === 'essay'
            ? Math.min(18, Math.max(4, Math.round(rowH * 0.16)))
            : Math.min(4, Math.max(1, Math.round(rowH * 0.06)));
        // Clean left margin keeps printed question number fully visible; right margin covers A-D/E box cleanly
        const padLeft = Math.min(20, Math.max(6, Math.round(rowW * 0.045)));
        const padRight = Math.min(14, Math.max(4, Math.round(rowW * 0.035)));

        const ymin = Math.max(0, item.bbox.ymin - padY);
        const xmin = Math.max(0, item.bbox.xmin - padLeft);
        const ymax = Math.min(1000, item.bbox.ymax + padY);
        const xmax = Math.min(1000, item.bbox.xmax + padRight);

        const sx = Math.max(0, Math.floor((xmin / 1000) * iw));
        const sy = Math.max(0, Math.floor((ymin / 1000) * ih));
        const sw = Math.min(iw - sx, Math.max(36, Math.ceil(((xmax - xmin) / 1000) * iw)));
        const sh = Math.min(ih - sy, Math.max(18, Math.ceil(((ymax - ymin) / 1000) * ih)));

        const targetMaxW = 640;
        const scale = sw > targetMaxW ? targetMaxW / sw : 1;
        canvas.width = Math.max(36, Math.round(sw * scale));
        canvas.height = Math.max(18, Math.round(sh * scale));

        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);

        try {
          const cropUrl = canvas.toDataURL('image/jpeg', 0.86);
          return { ...item, evidenceCropUrl: cropUrl };
        } catch {
          return item;
        }
      });

      resolve(updated);
    };
    img.onerror = () => resolve(items);
    img.src = orientedImageUrl;
  });
}

export default function OfflineGrader() {
  const { userData } = useAuth();
  const isAdmin = userData?.role === 'Admin';

  // Step 1: Identitas & Jenis Penilaian
  const resolveInitialClass = (role?: string | null, assigned?: string | null) => {
    const clean = String(assigned || '').trim();
    if (role !== 'Admin' && clean && clean !== 'Semua Kelas' && clean !== 'Guru Mapel') {
      return clean;
    }
    return 'Kelas 1 A';
  };
  const [selectedClass, setSelectedClass] = useState<string>(() =>
    resolveInitialClass(userData?.role, userData?.assigned_class)
  );
  const classManuallySelectedRef = useRef<boolean>(false);

  useEffect(() => {
    if (classManuallySelectedRef.current) return;
    const assigned = String(userData?.assigned_class || '').trim();
    if (
      userData?.role === 'Guru' &&
      assigned &&
      assigned !== 'Semua Kelas' &&
      assigned !== 'Guru Mapel' &&
      assigned !== selectedClass
    ) {
      setSelectedClass(assigned);
    }
  }, [userData?.role, userData?.assigned_class]);

  const classSelectOptions = useMemo(() => {
    const base = [...ALL_AVAILABLE_CLASSES];
    const assigned = String(userData?.assigned_class || '').trim();
    if (
      assigned &&
      assigned !== 'Semua Kelas' &&
      assigned !== 'Guru Mapel' &&
      !base.includes(assigned)
    ) {
      base.unshift(assigned);
    }
    if (selectedClass && !base.includes(selectedClass)) {
      base.unshift(selectedClass);
    }
    return base;
  }, [userData?.assigned_class, selectedClass]);
  const [students, setStudents] = useState<Student[]>([]);
  const [studentInputMode, setStudentInputMode] = useState<'roster' | 'manual'>('roster');
  const [selectedStudentId, setSelectedStudentId] = useState<string>('');
  const [manualStudentName, setManualStudentName] = useState<string>('');
  const [manualStudentAbsen, setManualStudentAbsen] = useState<string>('');

  const [subjects, setSubjects] = useState<string[]>([]);
  const [selectedSubject, setSelectedSubject] = useState<string>('');
  const [customSubject, setCustomSubject] = useState<string>('');
  const [assessmentCategory, setAssessmentCategory] = useState<AssessmentCategory>('ulanganHarian');
  const [selectedSemester, setSelectedSemester] = useState<GradeSemester>('1');
  const [assessmentDate, setAssessmentDate] = useState<string>(getTodayDateString);
  const [examTitle, setExamTitle] = useState<string>('Penilaian Offline');

  useEffect(() => {
    resolveActiveSchoolSemester().then((sem) => setSelectedSemester(sem)).catch(() => {});
  }, []);

  // Step 2: Kunci Jawaban Guru (tersimpan & dimuat otomatis per kelas + mapel + jenis penilaian)
  const [savedKeys, setSavedKeys] = useState<SavedAnswerKey[]>([]);
  const [keysLoadedForClass, setKeysLoadedForClass] = useState<string>('');
  const [activeKeyId, setActiveKeyId] = useState<string>('');
  const [answerKey, setAnswerKey] = useState<AnswerKeyItem[]>(() => createDefaultMcqItems(10));
  const [bulkKeyInput, setBulkKeyInput] = useState<string>('');
  const [quickMcqCount, setQuickMcqCount] = useState<string>('10');
  const [savingKey, setSavingKey] = useState<boolean>(false);
  const [keyAutoSaveState, setKeyAutoSaveState] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [isKeyCollapsed, setIsKeyCollapsed] = useState<boolean>(false);
  const [gradeJustSavedForStudent, setGradeJustSavedForStudent] = useState<string>('');

  const lastLoadedKeyContextRef = useRef<string>('');
  const keyDirtyRef = useRef<boolean>(false);

  // Step 3: Unggah, Panduan Kamera & Pemetaan Tabel PG
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string>('');
  const [rawOriginalPhotoUrl, setRawOriginalPhotoUrl] = useState<string>('');
  const [orientedPhotoDataUrl, setOrientedPhotoDataUrl] = useState<string>('');
  const [rotationDeg, setRotationDeg] = useState<number>(0);
  const [enhanceForAi, setEnhanceForAi] = useState<boolean>(true);
  const [lastImageEnhanced, setLastImageEnhanced] = useState<boolean>(false);
  const [photoRejection, setPhotoRejection] = useState<PhotoRejection | null>(null);
  const [mappedSheet, setMappedSheet] = useState<PreparedMappedSheet | null>(null);
  const [isPreparingSheet, setIsPreparingSheet] = useState<boolean>(false);
  const [previewTab, setPreviewTab] = useState<'rectified' | 'original'>('rectified');
  const [showCropAdjuster, setShowCropAdjuster] = useState<boolean>(false);
  const [customCropBounds, setCustomCropBounds] = useState<NormalizedMcqBounds | null>(null);

  // Guided Camera Modal State
  const [cameraModalOpen, setCameraModalOpen] = useState<boolean>(false);
  const [cameraStreamReady, setCameraStreamReady] = useState<boolean>(false);
  const [cameraError, setCameraError] = useState<string>('');
  const [capturedSnapshotFile, setCapturedSnapshotFile] = useState<File | null>(null);
  const [capturedSnapshotUrl, setCapturedSnapshotUrl] = useState<string>('');
  const [cameraQuality, setCameraQuality] = useState<{
    avgLuma: number;
    blurVariance: number;
    isTooDark: boolean;
    isBlurry: boolean;
    isClipped: boolean;
    statusLabel: string;
  } | null>(null);

  // Step 4: Hasil Koreksi, Bukti Potongan Foto & Verifikasi
  const [isGrading, setIsGrading] = useState<boolean>(false);
  const [gradingProgress, setGradingProgress] = useState<string>('');
  const [isRechecking, setIsRechecking] = useState<boolean>(false);
  const [recheckStatusText, setRecheckStatusText] = useState<string>('');
  const [recheckingNumber, setRecheckingNumber] = useState<number | null>(null);
  const [gradingError, setGradingError] = useState<{
    message: string;
    code?: string;
    needsReload?: boolean;
  } | null>(null);
  const [gradingResult, setGradingResult] = useState<GradingResult | null>(null);
  const [resultFilter, setResultFilter] = useState<'all' | 'verify' | 'double' | 'cancelled' | 'wrong' | 'empty'>('all');
  const [manualScoreOverride, setManualScoreOverride] = useState<string>('');
  const [editingScoreInline, setEditingScoreInline] = useState<boolean>(false);
  const [editingHistoryId, setEditingHistoryId] = useState<string>('');
  const [editingOriginalPhotoUrl, setEditingOriginalPhotoUrl] = useState<string>('');
  const [teacherApprovedFinal, setTeacherApprovedFinal] = useState<boolean>(false);
  const [savingGrade, setSavingGrade] = useState<boolean>(false);
  const [localScanBanner, setLocalScanBanner] = useState<string>('');

  // History & Modals
  const [historyRecords, setHistoryRecords] = useState<OfflineHistoryRecord[]>([]);
  const [zoomImage, setZoomImageState] = useState<{
    url: string;
    title: string;
    rotatedDeg?: number;
    itemNumber?: number;
  } | null>(null);
  const [zoomScale, setZoomScale] = useState<number>(1);
  const setZoomImage = (
    next:
      | { url: string; title: string; rotatedDeg?: number; itemNumber?: number }
      | null
      | ((
          prev: { url: string; title: string; rotatedDeg?: number; itemNumber?: number } | null
        ) => { url: string; title: string; rotatedDeg?: number; itemNumber?: number } | null)
  ) => {
    if (typeof next === 'function') {
      setZoomImageState(next);
    } else {
      setZoomScale(1);
      setZoomImageState(next);
    }
  };
  const [detailModalRecord, setDetailModalRecord] = useState<OfflineHistoryRecord | null>(null);
  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' } | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const cameraVideoRef = useRef<HTMLVideoElement | null>(null);
  const cameraStreamRef = useRef<MediaStream | null>(null);
  const mappingReqIdRef = useRef<number>(0);
  const resultsSectionRef = useRef<HTMLDivElement | null>(null);
  const activeRunIdRef = useRef<number>(0);
  const aiImageCacheRef = useRef<{
    cacheKey: string;
    originalBlob: Blob;
    originalDataUrl: string;
    aiBlob: Blob;
    aiDataUrl: string;
    enhanced: boolean;
    mimeType: string;
    fileName: string;
    width: number;
    height: number;
    avgLuma: number;
  } | null>(null);
  const lastSavedSnapshotRef = useRef<{
    historyId: string;
    scoreScale100: number;
    items: GradedItem[];
    revisionHistory: RevisionLogEntry[];
  } | null>(null);

  const showToast = (message: unknown, type: 'success' | 'error' = 'success') => {
    const safeMsg = extractReadableErrorMessage(message, 'Terjadi kesalahan. Silakan coba lagi.');
    setToast({ message: safeMsg, type });
    setTimeout(() => setToast(null), 5000);
  };

  const effectiveSubject =
    selectedSubject === '__custom__'
      ? customSubject.trim()
      : selectedSubject || subjects[0] || customSubject.trim() || '';

  const selectedStudentFromRoster = useMemo(
    () => students.find((s) => s.id === selectedStudentId) || null,
    [students, selectedStudentId]
  );

  const resolvedStudentName =
    studentInputMode === 'manual'
      ? manualStudentName.trim()
      : selectedStudentFromRoster?.name || '';

  const isAnswerKeyComplete =
    answerKey.length > 0 && answerKey.every((k) => String(k.correctAnswer).trim().length > 0);

  // Pre-upload identity + assessment completeness gate
  const missingIdentityRequirements = useMemo(() => {
    const missing: string[] = [];
    if (!selectedClass) missing.push('Kelas / Rombel');
    if (!resolvedStudentName) missing.push('Nama Siswa');
    if (!effectiveSubject) missing.push('Mata Pelajaran');
    if (!assessmentCategory) missing.push('Jenis Penilaian');
    if (!assessmentDate) missing.push('Tanggal Penilaian');
    if (!isAnswerKeyComplete) missing.push('Kunci Jawaban Guru');
    return missing;
  }, [selectedClass, resolvedStudentName, effectiveSubject, assessmentCategory, assessmentDate, isAnswerKeyComplete]);

  const isReadyToUpload = missingIdentityRequirements.length === 0;

  // Load Students, Subjects, Saved Answer Keys, and History for selectedClass
  useEffect(() => {
    const variants = getClassVariants(selectedClass);
    const qStudents =
      variants.length === 1
        ? query(collection(db, 'students'), where('classId', '==', variants[0]))
        : query(
            collection(db, 'students'),
            where('classId', 'in', variants.length > 0 ? variants : [selectedClass])
          );

    const unsubStudents = onSnapshot(
      qStudents,
      (snap) => {
        const list = sortStudentsAlphabetically(
          snap.docs.map((d) => ({ id: d.id, ...d.data() } as Student))
        );
        setStudents(list);
        if (list.length > 0 && !list.some((s) => s.id === selectedStudentId)) {
          setSelectedStudentId(list[0].id);
        } else if (list.length === 0) {
          setSelectedStudentId('');
        }
      },
      (err) => {
        console.warn('Students snapshot warning:', err);
      }
    );

    const unsubSubjects = onSnapshot(
      doc(db, 'mata_pelajaran', selectedClass),
      (docSnap) => {
        if (docSnap.exists()) {
          const list = (docSnap.data().subjects || []) as string[];
          setSubjects(list);
          if (list.length > 0 && (!selectedSubject || (selectedSubject !== '__custom__' && !list.includes(selectedSubject)))) {
            setSelectedSubject(list[0]);
          }
        } else {
          setSubjects([]);
          if (selectedSubject !== '__custom__') setSelectedSubject('__custom__');
        }
      },
      (err) => {
        console.warn('Subjects snapshot warning:', err);
        setSubjects([]);
        if (selectedSubject !== '__custom__') setSelectedSubject('__custom__');
      }
    );

    // Reset tracking kunci saat ganti kelas agar kunci kelas baru dimuat otomatis
    setKeysLoadedForClass('');
    setActiveKeyId('');
    keyDirtyRef.current = false;
    lastLoadedKeyContextRef.current = '';

    const qKeys =
      variants.length === 1
        ? query(collection(db, 'kunci_jawaban_offline'), where('classId', '==', variants[0]))
        : query(
            collection(db, 'kunci_jawaban_offline'),
            where('classId', 'in', variants.slice(0, 10))
          );
    const unsubKeys = onSnapshot(
      qKeys,
      (snap) => {
        const list = snap.docs.map((d) => ({ id: d.id, ...d.data() } as SavedAnswerKey));
        list.sort((a, b) => getTimestampMillis(b.updatedAt) - getTimestampMillis(a.updatedAt));
        setSavedKeys(list);
        setKeysLoadedForClass(selectedClass);
      },
      (err) => {
        console.warn('Saved keys snapshot warning:', err);
        setKeysLoadedForClass(selectedClass);
      }
    );

    const qHistory = query(
      collection(db, 'koreksi_foto_offline'),
      where('classId', '==', selectedClass),
      orderBy('gradedAtIso', 'desc')
    );
    let fallbackUnsub: (() => void) | null = null;
    const unsubHistory = onSnapshot(
      qHistory,
      (snap) => {
        setHistoryRecords(snap.docs.map((d) => ({ id: d.id, ...d.data() } as OfflineHistoryRecord)));
      },
      () => {
        const qFallback = query(collection(db, 'koreksi_foto_offline'), where('classId', '==', selectedClass));
        fallbackUnsub = onSnapshot(qFallback, (snap2) => {
          const rows = snap2.docs.map((d) => ({ id: d.id, ...d.data() } as OfflineHistoryRecord));
          rows.sort((a, b) => (b.gradedAtIso || '').localeCompare(a.gradedAtIso || ''));
          setHistoryRecords(rows);
        });
      }
    );

    return () => {
      unsubStudents();
      unsubSubjects();
      unsubKeys();
      unsubHistory();
      if (fallbackUnsub) fallbackUnsub();
    };
  }, [selectedClass]);

  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  // Helper: simpan kunci jawaban aktif ke Firestore + cache lokal agar tidak perlu input ulang saat ganti siswa / muat ulang
  const persistActiveAnswerKey = async (silent = true): Promise<string> => {
    const cleanSubj = effectiveSubject.trim();
    if (!selectedClass || !cleanSubj || answerKey.length === 0) return activeKeyId;
    if (!answerKey.every((k) => String(k.correctAnswer).trim().length > 0)) return activeKeyId;

    const autoDocId = buildAutoKeyDocId(selectedClass, cleanSubj, assessmentCategory);
    const targetDocId = activeKeyId || autoDocId;
    const catShort = CATEGORY_OPTIONS.find((c) => c.value === assessmentCategory)?.shortLabel || 'Penilaian';
    const resolvedTitle =
      examTitle.trim() && examTitle.trim() !== 'Penilaian Offline'
        ? examTitle.trim()
        : `${catShort} ${cleanSubj}`;

    const cleanItems: AnswerKeyItem[] = answerKey.map((item, idx) => ({
      number: Number(item.number) || idx + 1,
      type: item.type === 'essay' ? 'essay' : 'multiple_choice',
      correctAnswer: String(item.correctAnswer || '').trim(),
      points: Number(item.points) > 0 ? Number(item.points) : 1,
      notes: String(item.notes || '').trim()
    }));

    try {
      localStorage.setItem(
        `offline_grader_key__${autoDocId}`,
        JSON.stringify({
          id: targetDocId,
          title: resolvedTitle,
          classId: selectedClass,
          subject: cleanSubj,
          assessmentCategory,
          items: cleanItems,
          savedAtIso: new Date().toISOString()
        })
      );
    } catch {
      // ignore storage quota issues
    }

    if (silent) setKeyAutoSaveState('saving');
    try {
      await setDoc(
        doc(db, 'kunci_jawaban_offline', targetDocId),
        {
          title: resolvedTitle,
          classId: selectedClass,
          subject: cleanSubj,
          assessmentCategory,
          items: cleanItems,
          createdBy: userData?.name || 'Guru',
          updatedAt: serverTimestamp(),
          updatedAtIso: new Date().toISOString()
        },
        { merge: true }
      );
      if (activeKeyId !== targetDocId) setActiveKeyId(targetDocId);
      keyDirtyRef.current = false;
      setKeyAutoSaveState('saved');
      return targetDocId;
    } catch (err) {
      console.warn('Auto-save answer key warning:', err);
      if (silent) setKeyAutoSaveState('idle');
      throw err;
    }
  };

  // Muat otomatis kunci jawaban yang sudah pernah dimasukkan saat memilih / berpindah mapel atau jenis penilaian
  // (Saat hanya ganti siswa pada mapel yang sama, kunci jawaban tetap aktif & tidak berubah)
  useEffect(() => {
    const cleanSubj = effectiveSubject.trim();
    if (!selectedClass || !cleanSubj) return;

    const normSubj = cleanSubj.toLowerCase();
    const contextSig = `${selectedClass}||${normSubj}||${assessmentCategory}`;
    if (lastLoadedKeyContextRef.current === contextSig) return;

    const autoDocId = buildAutoKeyDocId(selectedClass, cleanSubj, assessmentCategory);

    // Tunggu snapshot Firestore kelas aktif siap agar data selalu sinkron antar perangkat
    if (keysLoadedForClass !== selectedClass) {
      try {
        const cachedRaw = localStorage.getItem(`offline_grader_key__${autoDocId}`);
        if (cachedRaw) {
          const cached = JSON.parse(cachedRaw);
          if (Array.isArray(cached?.items) && cached.items.length > 0 && !keyDirtyRef.current) {
            setAnswerKey(cached.items);
            setQuickMcqCount(String(cached.items.length));
            if (cached.id) setActiveKeyId(cached.id);
            if (cached.title) setExamTitle(cached.title);
            setKeyAutoSaveState('saved');
          }
        }
      } catch {
        // ignore invalid cache
      }
      return;
    }

    lastLoadedKeyContextRef.current = contextSig;
    keyDirtyRef.current = false;

    const exactAuto = savedKeys.find((k) => k.id === autoDocId && Array.isArray(k.items) && k.items.length > 0);
    const exactSubjCat = savedKeys.find(
      (k) =>
        String(k.subject || '').trim().toLowerCase() === normSubj &&
        k.assessmentCategory === assessmentCategory &&
        Array.isArray(k.items) &&
        k.items.length > 0
    );
    const sameSubjAnyCat = savedKeys.find(
      (k) =>
        String(k.subject || '').trim().toLowerCase() === normSubj &&
        Array.isArray(k.items) &&
        k.items.length > 0
    );

    const matched = exactAuto || exactSubjCat || sameSubjAnyCat;
    if (matched) {
      const isExactCat = matched.assessmentCategory === assessmentCategory;
      setAnswerKey(matched.items);
      setQuickMcqCount(String(matched.items.length));
      setActiveKeyId(isExactCat ? matched.id : '');
      if (isExactCat && matched.title) {
        setExamTitle(matched.title);
      }
      setKeyAutoSaveState('saved');
      return;
    }

    // Fallback cache lokal jika belum sempat tersimpan ke Firestore
    try {
      const cachedRaw = localStorage.getItem(`offline_grader_key__${autoDocId}`);
      if (cachedRaw) {
        const cached = JSON.parse(cachedRaw);
        if (Array.isArray(cached?.items) && cached.items.length > 0) {
          setAnswerKey(cached.items);
          setQuickMcqCount(String(cached.items.length));
          setActiveKeyId(cached.id || '');
          if (cached.title) setExamTitle(cached.title);
          setKeyAutoSaveState('saved');
          return;
        }
      }
    } catch {
      // ignore
    }

    // Belum ada kunci tersimpan untuk mapel ini — mulai bersih dengan 10 PG default siap diedit
    setActiveKeyId('');
    setKeyAutoSaveState('idle');
    setAnswerKey(createDefaultMcqItems(10));
    setQuickMcqCount('10');
  }, [selectedClass, effectiveSubject, assessmentCategory, savedKeys, keysLoadedForClass]);

  // Simpan otomatis ke Firestore (debounce 800ms) setiap kali guru mengubah kunci jawaban
  useEffect(() => {
    if (!keyDirtyRef.current) return;
    if (!selectedClass || !effectiveSubject.trim() || !isAnswerKeyComplete) return;

    const timer = setTimeout(() => {
      persistActiveAnswerKey(true).catch(() => {});
    }, 800);

    return () => clearTimeout(timer);
  }, [answerKey, examTitle, selectedClass, effectiveSubject, assessmentCategory, isAnswerKeyComplete]);

  const gradedStudentIdsForCurrentTitle = useMemo(() => {
    const cleanTitle = examTitle.trim().toLowerCase();
    const cleanSubj = effectiveSubject.trim().toLowerCase();
    const set = new Set<string>();
    historyRecords.forEach((r) => {
      if (
        r.title.trim().toLowerCase() === cleanTitle &&
        r.subject.trim().toLowerCase() === cleanSubj &&
        r.assessmentCategory === assessmentCategory
      ) {
        set.add(r.studentId);
      }
    });
    return set;
  }, [historyRecords, examTitle, effectiveSubject, assessmentCategory]);

  const totalKeyPoints = useMemo(
    () => Math.round(answerKey.reduce((sum, item) => sum + (Number(item.points) || 0), 0) * 10) / 10,
    [answerKey]
  );

  // Answer Key Actions
  const handleApplyBulkKey = () => {
    const raw = bulkKeyInput.trim();
    if (!raw) {
      showToast('Masukkan daftar kunci jawaban terlebih dahulu, misal: 1.A 2.B 3.C atau ABCDA.', 'error');
      return;
    }

    const numberedMatches = Array.from(raw.matchAll(/(\d{1,3})\s*[\.\:\)\-]?\s*([A-Ea-e])\b/g));
    let parsedLetters: { num: number; letter: string }[] = [];

    if (numberedMatches.length > 0) {
      parsedLetters = numberedMatches.map((m) => ({
        num: parseInt(m[1], 10),
        letter: m[2].toUpperCase()
      }));
    } else {
      const compact = raw.replace(/[^A-Ea-e]/g, '').toUpperCase();
      parsedLetters = compact.split('').map((ch, idx) => ({ num: idx + 1, letter: ch }));
    }

    if (parsedLetters.length === 0) {
      showToast('Format kunci PG tidak dikenali. Gunakan huruf A-E seperti "1.A 2.C 3.B" atau "ACBDA".', 'error');
      return;
    }

    const maxNum = Math.max(...parsedLetters.map((p) => p.num), parsedLetters.length);
    const pointPerItem = Math.round((100 / maxNum) * 10) / 10;
    const mapByNum = new Map<number, string>();
    parsedLetters.forEach((p) => mapByNum.set(p.num, p.letter));

    const newItems: AnswerKeyItem[] = Array.from({ length: maxNum }, (_, idx) => {
      const num = idx + 1;
      return {
        number: num,
        type: 'multiple_choice',
        correctAnswer: mapByNum.get(num) || answerKey[idx]?.correctAnswer || 'A',
        points: pointPerItem,
        notes: ''
      };
    });

    keyDirtyRef.current = true;
    setAnswerKey(newItems);
    setQuickMcqCount(String(newItems.length));
    showToast(`Berhasil menerapkan ${newItems.length} kunci jawaban Pilihan Ganda (tersimpan otomatis).`, 'success');
  };

  const handleGenerateMcqTemplate = (rawCount: number | string) => {
    const parsed = typeof rawCount === 'number' ? rawCount : parseInt(String(rawCount).trim(), 10);
    if (!Number.isFinite(parsed) || parsed < 1) {
      showToast('Masukkan jumlah soal antara 1 sampai 100.', 'error');
      return;
    }
    const safeCount = Math.min(Math.max(Math.round(parsed), 1), 100);
    setQuickMcqCount(String(safeCount));

    // Hitung bobot merata tepat 100 poin (misal 40 soal = 2.5 poin/soal)
    const perItem = Math.floor((100 / safeCount) * 10) / 10;
    const remainder = Math.round((100 - perItem * safeCount) * 10) / 10;

    keyDirtyRef.current = true;
    setAnswerKey((prev) => {
      const prevByNum = new Map<number, AnswerKeyItem>();
      prev.forEach((it) => {
        if (it.type === 'multiple_choice') prevByNum.set(it.number, it);
      });
      return Array.from({ length: safeCount }, (_, idx) => {
        const num = idx + 1;
        const existing = prevByNum.get(num);
        const pts = idx === safeCount - 1 ? Math.round((perItem + remainder) * 10) / 10 : perItem;
        return {
          number: num,
          type: 'multiple_choice' as const,
          correctAnswer: existing?.correctAnswer || 'A',
          points: pts,
          notes: existing?.notes || ''
        };
      });
    });

    if (parsed > 100) {
      showToast('Maksimal 100 soal per lembar. Grid 100 soal Pilihan Ganda telah dibuat.', 'success');
    } else {
      showToast(`Grid ${safeCount} soal Pilihan Ganda siap diisi.`, 'success');
    }
  };

  const handleNormalizePointsTo100 = () => {
    if (answerKey.length === 0) return;
    const perItem = Math.floor((100 / answerKey.length) * 10) / 10;
    const remainder = Math.round((100 - perItem * answerKey.length) * 10) / 10;
    keyDirtyRef.current = true;
    setAnswerKey((prev) =>
      prev.map((item, idx) => ({
        ...item,
        points: idx === prev.length - 1 ? Math.round((perItem + remainder) * 10) / 10 : perItem
      }))
    );
    showToast('Bobot seluruh soal diratakan agar total bernilai 100 poin.', 'success');
  };

  const handleAddKeyItem = (type: 'multiple_choice' | 'essay') => {
    keyDirtyRef.current = true;
    setAnswerKey((prev) => {
      const nextNum = prev.length > 0 ? Math.max(...prev.map((i) => i.number)) + 1 : 1;
      return [
        ...prev,
        {
          number: nextNum,
          type,
          correctAnswer: type === 'multiple_choice' ? 'A' : '',
          points: type === 'multiple_choice' ? 10 : 20,
          notes: ''
        }
      ];
    });
  };

  const handleUpdateKeyItem = (index: number, patch: Partial<AnswerKeyItem>) => {
    keyDirtyRef.current = true;
    setAnswerKey((prev) => prev.map((item, idx) => (idx === index ? { ...item, ...patch } : item)));
  };

  const handleRemoveKeyItem = (index: number) => {
    keyDirtyRef.current = true;
    setAnswerKey((prev) =>
      prev
        .filter((_, idx) => idx !== index)
        .map((item, idx) => ({ ...item, number: idx + 1 }))
    );
  };

  const handleSaveKeyTemplate = async () => {
    if (!examTitle.trim()) {
      showToast('Isi Judul Penilaian terlebih dahulu.', 'error');
      return;
    }
    if (!effectiveSubject) {
      showToast('Pilih atau isi Mata Pelajaran terlebih dahulu.', 'error');
      return;
    }
    if (!isAnswerKeyComplete) {
      showToast('Pastikan seluruh nomor soal sudah memiliki kunci jawaban.', 'error');
      return;
    }

    setSavingKey(true);
    try {
      await persistActiveAnswerKey(false);
      showToast(
        `Kunci jawaban ${effectiveSubject} (${answerKey.length} soal) tersimpan dan otomatis dipakai untuk seluruh siswa!`,
        'success'
      );
    } catch (err: any) {
      showToast('Gagal menyimpan kunci jawaban: ' + (err?.message || 'Error'), 'error');
    } finally {
      setSavingKey(false);
    }
  };

  const handleLoadSavedKey = (saved: SavedAnswerKey) => {
    const nextCat = saved.assessmentCategory || 'ulanganHarian';
    const nextSubj = String(saved.subject || '').trim();
    lastLoadedKeyContextRef.current = `${selectedClass}||${nextSubj.toLowerCase()}||${nextCat}`;
    keyDirtyRef.current = false;

    setActiveKeyId(saved.id);
    setExamTitle(saved.title);
    setAssessmentCategory(nextCat);
    if (subjects.includes(nextSubj)) {
      setSelectedSubject(nextSubj);
    } else {
      setSelectedSubject('__custom__');
      setCustomSubject(nextSubj);
    }
    setAnswerKey(saved.items || []);
    setQuickMcqCount(String(saved.items?.length || 10));
    setKeyAutoSaveState('saved');
    setGradingResult(null);
    setLocalScanBanner('');
    setPhotoRejection(null);
    showToast(`Kunci jawaban "${saved.title}" (${nextSubj}) dimuat.`, 'success');
  };

  const handleDeleteSavedKey = async (id: string) => {
    try {
      await deleteDoc(doc(db, 'kunci_jawaban_offline', id));
      try {
        localStorage.removeItem(`offline_grader_key__${id}`);
      } catch {
        // ignore
      }
      if (activeKeyId === id) {
        setActiveKeyId('');
        setKeyAutoSaveState('idle');
      }
      showToast('Template kunci jawaban dihapus.', 'success');
    } catch (err: any) {
      showToast('Gagal menghapus template: ' + (err?.message || ''), 'error');
    }
  };

  const hasEssaysInKey = useMemo(
    () => answerKey.some((k) => k.type === 'essay'),
    [answerKey]
  );
  const hasKeyEInKey = useMemo(
    () =>
      answerKey.some(
        (k) =>
          k.type === 'multiple_choice' &&
          String(k.correctAnswer || '').trim().toUpperCase().startsWith('E')
      ),
    [answerKey]
  );

  // Image handling & single-pass pre-grading mapping
  const applySelectedPhotoFile = (file: File) => {
    if (!isReadyToUpload) {
      showToast(
        'Lengkapi identitas penilaian dan kunci jawaban terlebih dahulu sebelum mengunggah foto.',
        'error'
      );
      return;
    }
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    activeRunIdRef.current += 1;
    mappingReqIdRef.current += 1;
    aiImageCacheRef.current = null;
    setSelectedFile(file);
    setPreviewUrl(URL.createObjectURL(file));
    setRawOriginalPhotoUrl('');
    setOrientedPhotoDataUrl('');
    setMappedSheet(null);
    setCustomCropBounds(null);
    setShowCropAdjuster(false);
    setPreviewTab('rectified');
    setLastImageEnhanced(false);
    setRotationDeg(0);
    setGradingResult(null);
    setIsRechecking(false);
    setRecheckStatusText('');
    setRecheckingNumber(null);
    setResultFilter('all');
    setManualScoreOverride('');
    setEditingScoreInline(false);
    setEditingHistoryId('');
    setEditingOriginalPhotoUrl('');
    lastSavedSnapshotRef.current = null;
    setPhotoRejection(null);
    setGradingError(null);
    setLocalScanBanner('');
    setTeacherApprovedFinal(false);
    setGradeJustSavedForStudent('');
  };

  const handleFileChosen = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    applySelectedPhotoFile(file);
    e.target.value = '';
  };

  // Single-pass pre-grading perspective detection & table mapping whenever photo/rotation changes
  useEffect(() => {
    if (!selectedFile) {
      setMappedSheet(null);
      setIsPreparingSheet(false);
      return;
    }
    const isPdf =
      selectedFile.type === 'application/pdf' ||
      selectedFile.name.toLowerCase().endsWith('.pdf');
    if (isPdf) {
      setMappedSheet(null);
      setIsPreparingSheet(false);
      return;
    }

    const reqId = ++mappingReqIdRef.current;
    const cacheKey = `${selectedFile.name}_${selectedFile.size}_${selectedFile.lastModified}_${rotationDeg}_${enhanceForAi}`;
    setIsPreparingSheet(true);

    prepareSinglePassMappedSheet({
      loadImage: () => loadFileToImageElement(selectedFile),
      cacheKey,
      fileName: selectedFile.name || 'lembar_jawaban.jpg',
      rotationDeg,
      hasEssays: hasEssaysInKey,
      hasKeyE: hasKeyEInKey,
      enableGentleEnhance: enhanceForAi,
      inWebView: isMedianOrAndroidWebView(),
      customBounds: customCropBounds
    })
      .then((sheet) => {
        if (reqId !== mappingReqIdRef.current) return;
        setMappedSheet(sheet);
        setRawOriginalPhotoUrl(sheet.orientedOriginalDataUrl);
        setOrientedPhotoDataUrl(sheet.activeGradingDataUrl);
        setLastImageEnhanced(sheet.enhanced);
        aiImageCacheRef.current = {
          cacheKey: `${sheet.cacheKey}_${sheet.hasEssays ? 'ess' : 'mcq'}_${JSON.stringify(sheet.appliedBounds)}`,
          originalBlob: sheet.activeGradingBlob,
          originalDataUrl: sheet.activeGradingDataUrl,
          aiBlob: sheet.enhancedAiBlob,
          aiDataUrl: sheet.enhancedAiDataUrl,
          enhanced: sheet.enhanced,
          mimeType: 'image/jpeg',
          fileName: sheet.fileName,
          width: sheet.activeWidth,
          height: sheet.activeHeight,
          avgLuma: sheet.quality.avgLuma
        };
      })
      .catch((err) => {
        if (reqId !== mappingReqIdRef.current) return;
        console.warn('[OfflineGrader] Pre-grading perspective mapping fallback:', err);
      })
      .finally(() => {
        if (reqId === mappingReqIdRef.current) {
          setIsPreparingSheet(false);
        }
      });
  }, [selectedFile, rotationDeg, enhanceForAi, hasEssaysInKey, hasKeyEInKey]);

  const handleUpdateCropBounds = async (nextBounds: NormalizedMcqBounds) => {
    setCustomCropBounds(nextBounds);
    if (!mappedSheet) return;
    const reqId = ++mappingReqIdRef.current;
    try {
      const updated = await mappedSheet.reapplyBounds(nextBounds, hasEssaysInKey);
      if (reqId !== mappingReqIdRef.current) return;
      setMappedSheet(updated);
      setOrientedPhotoDataUrl(updated.activeGradingDataUrl);
      aiImageCacheRef.current = {
        cacheKey: `${updated.cacheKey}_${updated.hasEssays ? 'ess' : 'mcq'}_${JSON.stringify(updated.appliedBounds)}`,
        originalBlob: updated.activeGradingBlob,
        originalDataUrl: updated.activeGradingDataUrl,
        aiBlob: updated.enhancedAiBlob,
        aiDataUrl: updated.enhancedAiDataUrl,
        enhanced: updated.enhanced,
        mimeType: 'image/jpeg',
        fileName: updated.fileName,
        width: updated.activeWidth,
        height: updated.activeHeight,
        avgLuma: updated.quality.avgLuma
      };
    } catch {
      // ignore re-crop glitch
    }
  };

  // Guided Camera Stream lifecycle & real-time quality hints
  const stopCameraStream = () => {
    if (cameraStreamRef.current) {
      cameraStreamRef.current.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch {
          // ignore
        }
      });
      cameraStreamRef.current = null;
    }
    setCameraStreamReady(false);
  };

  const closeGuidedCamera = () => {
    stopCameraStream();
    if (capturedSnapshotUrl) URL.revokeObjectURL(capturedSnapshotUrl);
    setCapturedSnapshotFile(null);
    setCapturedSnapshotUrl('');
    setCameraQuality(null);
    setCameraError('');
    setCameraModalOpen(false);
  };

  const openGuidedCamera = async () => {
    if (!isReadyToUpload) {
      showToast(
        'Lengkapi identitas penilaian dan kunci jawaban terlebih dahulu sebelum mengambil foto.',
        'error'
      );
      return;
    }
    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== 'function'
    ) {
      cameraInputRef.current?.click();
      return;
    }
    setCapturedSnapshotFile(null);
    if (capturedSnapshotUrl) URL.revokeObjectURL(capturedSnapshotUrl);
    setCapturedSnapshotUrl('');
    setCameraError('');
    setCameraQuality(null);
    setCameraModalOpen(true);

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1920 },
          height: { ideal: 1080 }
        },
        audio: false
      });
      cameraStreamRef.current = stream;
      if (cameraVideoRef.current) {
        cameraVideoRef.current.srcObject = stream;
        await cameraVideoRef.current.play().catch(() => {});
      }
      setCameraStreamReady(true);
    } catch (err: any) {
      console.warn('[OfflineGrader] Live camera unavailable, falling back to native camera:', err);
      stopCameraStream();
      setCameraModalOpen(false);
      showToast(
        'Membuka kamera perangkat langsung (izin kamera web tidak tersedia).',
        'success'
      );
      cameraInputRef.current?.click();
    }
  };

  useEffect(() => {
    if (!cameraModalOpen || !cameraStreamReady || capturedSnapshotUrl) return;
    const vid = cameraVideoRef.current;
    if (vid && cameraStreamRef.current && vid.srcObject !== cameraStreamRef.current) {
      vid.srcObject = cameraStreamRef.current;
      vid.play().catch(() => {});
    }

    const canvas = document.createElement('canvas');
    canvas.width = 160;
    canvas.height = 120;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });

    const interval = setInterval(() => {
      const video = cameraVideoRef.current;
      if (!video || !ctx || video.readyState < 2 || video.videoWidth < 60) return;
      try {
        ctx.drawImage(video, 0, 0, 160, 120);
        const imgData = ctx.getImageData(0, 0, 160, 120);
        setCameraQuality(evaluateCameraFrameQuality(imgData));
      } catch {
        // ignore frame check error
      }
    }, 520);

    return () => clearInterval(interval);
  }, [cameraModalOpen, cameraStreamReady, capturedSnapshotUrl]);

  useEffect(() => {
    return () => {
      stopCameraStream();
    };
  }, []);

  const snapGuidedPhoto = () => {
    const video = cameraVideoRef.current;
    if (!video || video.readyState < 2 || !video.videoWidth || !video.videoHeight) {
      showToast('Kamera belum siap. Tunggu 1 detik lalu coba ambil foto.', 'error');
      return;
    }
    const c = document.createElement('canvas');
    c.width = video.videoWidth;
    c.height = video.videoHeight;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, c.width, c.height);
    c.toBlob(
      (blob) => {
        if (!blob) {
          showToast('Gagal menangkap gambar dari kamera.', 'error');
          return;
        }
        const file = new File([blob], `lembar_jawaban_${Date.now()}.jpg`, { type: 'image/jpeg' });
        if (capturedSnapshotUrl) URL.revokeObjectURL(capturedSnapshotUrl);
        setCapturedSnapshotFile(file);
        setCapturedSnapshotUrl(URL.createObjectURL(file));
      },
      'image/jpeg',
      0.92
    );
  };

  const retakeGuidedPhoto = () => {
    if (capturedSnapshotUrl) URL.revokeObjectURL(capturedSnapshotUrl);
    setCapturedSnapshotFile(null);
    setCapturedSnapshotUrl('');
  };

  const confirmGuidedPhoto = () => {
    if (!capturedSnapshotFile) return;
    const chosen = capturedSnapshotFile;
    closeGuidedCamera();
    applySelectedPhotoFile(chosen);
  };

  const blobToDataUrl = (blob: Blob): Promise<string> =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('Gagal membaca berkas foto.'));
      reader.readAsDataURL(blob);
    });

  const buildGradingBatches = (items: AnswerKeyItem[]): AnswerKeyItem[][] => {
    const mcqs = items.filter((it) => it.type === 'multiple_choice');
    const essays = items.filter((it) => it.type === 'essay');
    const batches: AnswerKeyItem[][] = [];

    // 1x pembacaan utama untuk lembar pilihan ganda standar hingga 40 soal (jauh lebih cepat & anti-geser kolom!)
    const MCQ_BATCH_SIZE = 40;
    const ESSAY_BATCH_SIZE = 8;

    if (items.length <= 40 && essays.length === 0) {
      return [items];
    }
    if (items.length <= 18 && essays.length <= 4) {
      return [items];
    }

    for (let i = 0; i < mcqs.length; i += MCQ_BATCH_SIZE) {
      batches.push(mcqs.slice(i, i + MCQ_BATCH_SIZE));
    }
    for (let i = 0; i < essays.length; i += ESSAY_BATCH_SIZE) {
      batches.push(essays.slice(i, i + ESSAY_BATCH_SIZE));
    }
    return batches.length > 0 ? batches : [items];
  };

  const resolveApiUrl = (routePath: string): { url: string; crossOrigin: boolean } => {
    const metaEnv = (import.meta as unknown as { env?: Record<string, string | undefined> }).env;
    const rawBase = String(metaEnv?.VITE_API_BASE_URL || '').trim().replace(/\/+$/, '');
    if (!rawBase) {
      return { url: routePath, crossOrigin: false };
    }
    try {
      const parsed = new URL(rawBase);
      const isCross = typeof window !== 'undefined' && parsed.origin !== window.location.origin;
      return { url: `${rawBase}${routePath}`, crossOrigin: isCross };
    } catch {
      return { url: routePath, crossOrigin: false };
    }
  };

  const requestGradeBatch = async (params: {
    uploadBlob: Blob;
    getCompactVariant: () => Promise<{ blob: Blob; dataUrl: string } | null>;
    fileName: string;
    mimeType: string;
    base64DataUrl: string;
    batchItems: AnswerKeyItem[];
    skipQualityCheck: boolean;
    sheetFirstNumber: number;
    sheetLastNumber: number;
    batchLabel?: string;
    recheckMode?: boolean;
    previousReadings?: Array<{ number: number; detectedAnswer: string }>;
    silentProgress?: boolean;
  }): Promise<any> => {
    const inWebView = isMedianOrAndroidWebView();
    // In Median / Android WebView: ALWAYS try JSON imageBase64 first (multipart content:// blobs often fail or truncate!)
    const attempts: Array<{ mode: 'multipart' | 'json'; compact: boolean; retryDelayMs: number }> = inWebView
      ? [
          { mode: 'json', compact: false, retryDelayMs: 450 },
          { mode: 'json', compact: true, retryDelayMs: 900 },
          { mode: 'multipart', compact: true, retryDelayMs: 0 }
        ]
      : [
          { mode: 'multipart', compact: false, retryDelayMs: 450 },
          { mode: 'json', compact: false, retryDelayMs: 950 },
          { mode: 'json', compact: true, retryDelayMs: 0 }
        ];

    const { url: endpointUrl, crossOrigin } = resolveApiUrl('/api/grade-offline-photo');
    const { url: healthUrl } = resolveApiUrl('/api/health');
    // 'include' forwards session cookies on same-origin preview; cross-origin uses 'omit' safely
    const defaultCredentials: RequestCredentials = crossOrigin ? 'omit' : 'include';

    let lastErrorMessage = 'Gagal menghubungi layanan koreksi foto. Silakan coba lagi.';
    let lastErrorCode = '';
    let lastNeedsReload = false;
    let didWarmupSession = false;
    let multipartAccepted = false;
    let sawAuthHtml = 0;
    let sawStaticSpaHtml = 0;

    const timeoutMs = params.batchItems.length > 25 ? 72000 : 58000;

    for (let idx = 0; idx < attempts.length; idx++) {
      const attempt = attempts[idx];
      const useMultipart =
        !inWebView && (attempt.mode === 'multipart' || (multipartAccepted && !attempt.compact));
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);

      if (idx > 0 && params.batchLabel && !params.silentProgress) {
        setGradingProgress(
          `${params.batchLabel} — mencoba ulang otomatis (${idx + 1}/${attempts.length})...`
        );
      }

      try {
        const compactVariant = attempt.compact ? await params.getCompactVariant() : null;
        // Batas body default Vercel Serverless Functions adalah 4,5 MB
        const MAX_VERCEL_JSON_BYTES = 3_900_000;
        const HARD_VERCEL_JSON_BYTES = 4_300_000;
        const HARD_VERCEL_MULTIPART_BYTES = 4_200_000;
        let status = 0;
        let statusText = '';
        let ok = false;
        let contentType = '';
        let rawText = '';
        let redirected = false;
        let finalUrl = '';

        if (useMultipart || (inWebView && attempt.mode === 'multipart')) {
          let targetBlob = compactVariant?.blob || params.uploadBlob;
          if (targetBlob.size > HARD_VERCEL_MULTIPART_BYTES) {
            const autoCompact = compactVariant || (await params.getCompactVariant());
            if (autoCompact?.blob && autoCompact.blob.size <= HARD_VERCEL_MULTIPART_BYTES) {
              targetBlob = autoCompact.blob;
            } else {
              const sizeMb = (targetBlob.size / (1024 * 1024)).toFixed(1);
              throw Object.assign(
                new Error(
                  `Ukuran foto/berkas terlalu besar (${sizeMb} MB, batas server hosting 4 MB). Ambil ulang foto dengan resolusi standar lalu coba lagi.`
                ),
                { fatal: true, handled: true }
              );
            }
          }

          const buildForm = () => {
            const formData = new FormData();
            formData.append('file', targetBlob, params.fileName);
            formData.append('answerKey', JSON.stringify(params.batchItems));
            formData.append('subject', effectiveSubject);
            formData.append('assessmentCategory', assessmentCategory);
            formData.append('assessmentDate', assessmentDate);
            formData.append('title', examTitle.trim());
            formData.append('skipQualityCheck', String(params.skipQualityCheck));
            formData.append('sheetFirstNumber', String(params.sheetFirstNumber));
            formData.append('sheetLastNumber', String(params.sheetLastNumber));
            if (params.recheckMode) {
              formData.append('recheckMode', 'true');
              if (params.previousReadings && params.previousReadings.length > 0) {
                formData.append('previousReadings', JSON.stringify(params.previousReadings));
              }
            }
            return formData;
          };

          let res: Response;
          try {
            res = await fetch(endpointUrl, {
              method: 'POST',
              headers: { Accept: 'application/json' },
              body: buildForm(),
              credentials: defaultCredentials,
              cache: 'no-store',
              signal: controller.signal
            });
          } catch (netErr: any) {
            // Retry with credentials:'omit' if CORS preflight rejected credentials:'include' in WebView
            if (defaultCredentials === 'include' && netErr?.name !== 'AbortError') {
              res = await fetch(endpointUrl, {
                method: 'POST',
                headers: { Accept: 'application/json' },
                body: buildForm(),
                credentials: 'omit',
                cache: 'no-store',
                signal: controller.signal
              });
            } else {
              throw netErr;
            }
          }

          status = res.status;
          statusText = String(res.statusText || '');
          ok = res.ok;
          contentType = String(res.headers.get('content-type') || '').toLowerCase();
          rawText = await res.text();
          redirected = res.redirected;
          finalUrl = String(res.url || '').toLowerCase();
        } else {
          let dataUrlToSend =
            compactVariant?.dataUrl ||
            params.base64DataUrl ||
            (await blobToDataUrl(params.uploadBlob));
          let mimeToSend = compactVariant?.dataUrl ? 'image/jpeg' : params.mimeType;

          const buildJsonBody = (imgStr: string, imgMime: string) =>
            JSON.stringify({
              imageBase64: imgStr,
              mimeType: imgMime,
              answerKey: params.batchItems,
              subject: effectiveSubject,
              assessmentCategory,
              assessmentDate,
              title: examTitle.trim(),
              skipQualityCheck: params.skipQualityCheck,
              sheetFirstNumber: params.sheetFirstNumber,
              sheetLastNumber: params.sheetLastNumber,
              ...(params.recheckMode
                ? {
                    recheckMode: true,
                    previousReadings: params.previousReadings || []
                  }
                : {})
            });

          let jsonPayload = buildJsonBody(dataUrlToSend, mimeToSend);
          let payloadBytes = new Blob([jsonPayload]).size;
          if (payloadBytes > MAX_VERCEL_JSON_BYTES) {
            const autoCompact = compactVariant || (await params.getCompactVariant());
            if (autoCompact?.dataUrl) {
              dataUrlToSend = autoCompact.dataUrl;
              mimeToSend = 'image/jpeg';
              jsonPayload = buildJsonBody(dataUrlToSend, mimeToSend);
              payloadBytes = new Blob([jsonPayload]).size;
            }
          }
          if (payloadBytes > HARD_VERCEL_JSON_BYTES) {
            const sizeMb = (payloadBytes / (1024 * 1024)).toFixed(1);
            throw Object.assign(
              new Error(
                `Ukuran data foto terlalu besar (${sizeMb} MB, melebihi batas request hosting 4,5 MB). Gunakan foto JPG/PNG resolusi standar atau perkecil file PDF lalu coba lagi.`
              ),
              { fatal: true, handled: true }
            );
          }

          try {
            let res: Response;
            try {
              res = await fetch(endpointUrl, {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  Accept: 'application/json'
                },
                credentials: defaultCredentials,
                cache: 'no-store',
                body: jsonPayload,
                signal: controller.signal
              });
            } catch (fetchErr: any) {
              if (fetchErr?.name === 'AbortError') throw fetchErr;
              // Retry once with credentials:'omit' for strict WebView CORS bridges
              res = await fetch(endpointUrl, {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  Accept: 'application/json'
                },
                credentials: 'omit',
                cache: 'no-store',
                body: jsonPayload,
                signal: controller.signal
              });
            }
            status = res.status;
            statusText = String(res.statusText || '');
            ok = res.ok;
            contentType = String(res.headers.get('content-type') || '').toLowerCase();
            rawText = await res.text();
            redirected = res.redirected;
            finalUrl = String(res.url || '').toLowerCase();
          } catch (bothFetchErr: any) {
            if (bothFetchErr?.name === 'AbortError') throw bothFetchErr;
            // Final WebView resilience: XMLHttpRequest works on older Android WebView builds where fetch() fails
            const xhrRes = await postJsonViaXhr(
              endpointUrl,
              jsonPayload,
              !crossOrigin && !inWebView,
              timeoutMs
            );
            status = xhrRes.status;
            statusText = xhrRes.statusText;
            ok = xhrRes.ok;
            contentType = xhrRes.contentType;
            rawText = xhrRes.text;
            redirected = xhrRes.redirected;
            finalUrl = String(xhrRes.url || '').toLowerCase();
          }
        }

        const res = { status, statusText, ok, redirected, url: finalUrl };
        // Strip UTF-8 BOM if present before JSON detection
        const trimmed = rawText.replace(/^\uFEFF/, '').trim();
        const lowerTrimmed = trimmed.toLowerCase();
        const isHtmlPayload =
          contentType.includes('text/html') ||
          lowerTrimmed.startsWith('<!doctype html') ||
          lowerTrimmed.startsWith('<html');

        const isAuthRedirect =
          res.status === 401 ||
          (res.redirected &&
            (finalUrl.includes('cookie_check') ||
              finalUrl.includes('applet-auth-bridge') ||
              finalUrl.includes('accounts.google.com') ||
              finalUrl.includes('signin') ||
              finalUrl.includes('/login'))) ||
          lowerTrimmed.includes('__cookie_check') ||
          lowerTrimmed.includes('applet-auth-bridge') ||
          lowerTrimmed.includes('<title>cookie check</title>') ||
          lowerTrimmed.includes('cookie check') ||
          lowerTrimmed.includes('accounts.google.com') ||
          lowerTrimmed.includes('third-party cookies');

        const isWarmupHtml =
          isHtmlPayload &&
          (lowerTrimmed.includes('warmup_start_time') ||
            lowerTrimmed.includes('warming up') ||
            lowerTrimmed.includes('starting server') ||
            lowerTrimmed.includes('app is starting') ||
            lowerTrimmed.includes('waking up') ||
            lowerTrimmed.includes('please wait while'));

        let retryDelayOverrideMs = 0;
        let data: any = null;
        if (trimmed && (trimmed.startsWith('{') || trimmed.startsWith('['))) {
          try {
            data = JSON.parse(trimmed);
          } catch {
            data = null;
          }
        }

        if (data && typeof data === 'object') {
          if (useMultipart) multipartAccepted = true;
          if (res.ok && data.success) {
            return data;
          }
          // Selalu baca error terstruktur secara aman (mencegah [object Object] saat Vercel/proxy mengembalikan { error: { code, message } })
          const formatted = formatHostingErrorPayload(data, res.status, statusText, trimmed);
          const errText = formatted.message;
          if (
            !formatted.retryable ||
            res.status === 400 ||
            res.status === 403 ||
            res.status === 404
          ) {
            throw Object.assign(new Error(errText), {
              fatal: true,
              code: formatted.code,
              needsReload: formatted.needsReload,
              handled: true
            });
          }
          lastErrorMessage = errText;
          lastErrorCode = formatted.code;
          lastNeedsReload = formatted.needsReload;
          if (
            formatted.code === 'AI_OVERLOADED' ||
            formatted.code === 'AI_QUOTA' ||
            formatted.code === 'AI_TIMEOUT'
          ) {
            if (idx >= 1) {
              throw Object.assign(new Error(errText), {
                fatal: true,
                code: formatted.code,
                needsReload: formatted.needsReload,
                handled: true
              });
            }
            retryDelayOverrideMs = 1500;
          }
        } else if (isAuthRedirect) {
          sawAuthHtml++;
          lastNeedsReload = true;
          lastErrorMessage =
            'Sesi cookie browser perlu diperbarui (terblokir/kedaluwarsa di browser HP). Ketuk "Muat Ulang Halaman" atau pastikan cookie browser aktif, lalu coba koreksi lagi.';
          if (!didWarmupSession && !crossOrigin) {
            didWarmupSession = true;
            try {
              const docAny = document as unknown as {
                requestStorageAccess?: () => Promise<void>;
              };
              if (typeof docAny.requestStorageAccess === 'function') {
                await docAny.requestStorageAccess().catch(() => {});
              }
              await fetch(healthUrl, {
                method: 'GET',
                credentials: 'include',
                cache: 'no-store'
              });
            } catch {
              // ignore warm-up error
            }
          }
          if (sawAuthHtml >= 2) {
            throw Object.assign(new Error(lastErrorMessage), {
              fatal: true,
              needsReload: true,
              handled: true
            });
          }
        } else if (isWarmupHtml) {
          lastNeedsReload = false;
          lastErrorMessage =
            'Server sedang sibuk atau baru dimulai ulang sementara. Tunggu beberapa detik lalu ketuk "Coba Koreksi Ulang".';
          retryDelayOverrideMs = 1500;
        } else if (res.status === 413) {
          lastErrorMessage =
            'Ukuran foto terlalu besar untuk dikirim. Mengompres foto otomatis...';
          lastNeedsReload = false;
        } else if (res.status === 429) {
          lastErrorMessage =
            'Kuota permintaan AI sementara penuh karena banyak koreksi bersamaan. Tunggu beberapa detik lalu coba ulang.';
          lastNeedsReload = false;
          retryDelayOverrideMs = 1500;
        } else if (res.status === 500 || res.status === 502 || res.status === 503 || res.status === 504) {
          lastErrorMessage = `Server koreksi sedang sibuk atau waktu tunggu habis (HTTP ${res.status}). Silakan coba ulang beberapa detik lagi.`;
          lastNeedsReload = false;
          retryDelayOverrideMs = 1500;
        } else if (res.status === 403) {
          lastErrorMessage =
            'Akses ke layanan koreksi ditolak sementara oleh server (HTTP 403). Coba muat ulang halaman lalu ulangi.';
          lastNeedsReload = true;
        } else {
          const titleMatch = trimmed.match(/<title[^>]*>([^<]{1,80})<\/title>/i);
          console.warn(
            `[OfflineGrader] Non-JSON response status=${res.status} type="${contentType}" redirected=${res.redirected} title="${titleMatch?.[1]?.trim() || ''}"`
          );
          const isSpaShell =
            lowerTrimmed.includes('id="root"') ||
            lowerTrimmed.includes('memuat cerdas') ||
            res.status === 404 ||
            res.status === 405;
          if (isSpaShell) {
            sawStaticSpaHtml++;
            lastErrorCode = 'NOT_FOUND';
            lastErrorMessage = `Layanan API koreksi belum aktif di alamat hosting ini (HTTP ${res.status}). Pastikan aplikasi dibuka melalui alamat server yang benar.`;
            lastNeedsReload = false;
            if (sawStaticSpaHtml >= 2) {
              throw Object.assign(new Error(lastErrorMessage), {
                fatal: true,
                code: 'NOT_FOUND',
                handled: true
              });
            }
          } else if (isHtmlPayload && res.status === 200) {
            // Probe /api/health to distinguish a healthy session (proxy intercepted a transient 502/503/504)
            // from a genuinely expired browser session.
            let sessionHealthy = false;
            if (!crossOrigin) {
              try {
                const hRes = await fetch(healthUrl, {
                  method: 'GET',
                  credentials: 'include',
                  cache: 'no-store',
                  headers: { Accept: 'application/json' }
                });
                const hType = String(hRes.headers.get('content-type') || '').toLowerCase();
                if (hRes.ok && hType.includes('application/json')) {
                  const hJson = await hRes.json().catch(() => null);
                  sessionHealthy = Boolean(hJson && hJson.status === 'ok');
                }
              } catch {
                sessionHealthy = false;
              }
            }

            if (sessionHealthy) {
              lastNeedsReload = false;
              lastErrorMessage =
                'Server AI sedang mengalami lonjakan trafik sementara. Tunggu beberapa detik lalu ketuk "Coba Koreksi Ulang".';
              retryDelayOverrideMs = 1500;
            } else {
              sawAuthHtml++;
              lastNeedsReload = true;
              lastErrorMessage =
                'Sesi akses server perlu diperbarui oleh browser. Silakan ketuk "Muat Ulang Halaman" lalu coba koreksi lagi.';
              if (sawAuthHtml >= 2) {
                throw Object.assign(new Error(lastErrorMessage), {
                  fatal: true,
                  needsReload: true,
                  handled: true
                });
              }
            }
          } else if (!trimmed) {
            lastErrorMessage = `Koneksi ke server koreksi terputus tanpa respons (HTTP ${res.status || 'kosong'}). Periksa koneksi internet lalu coba ulang.`;
            lastNeedsReload = false;
          } else {
            const plainSnippet = !isHtmlPayload
              ? extractReadableErrorMessage(trimmed.slice(0, 180), '')
              : '';
            const statusDesc = `${res.status}${statusText ? ` ${statusText}` : ''}`;
            lastErrorMessage = plainSnippet
              ? `Respons server tidak valid (HTTP ${statusDesc}): ${plainSnippet}`
              : `Respons server tidak valid (HTTP ${statusDesc}). Silakan coba koreksi ulang atau muat ulang halaman.`;
            lastNeedsReload = isHtmlPayload;
          }
        }

        if (idx < attempts.length - 1) {
          const waitMs = retryDelayOverrideMs || attempt.retryDelayMs || 600 * (idx + 1);
          await new Promise((r) => setTimeout(r, waitMs));
          continue;
        }
      } catch (err: any) {
        if (err?.fatal) {
          throw err;
        }
        if (err?.name === 'AbortError') {
          lastErrorMessage =
            'Waktu tunggu analisis foto habis. Silakan coba ulang dengan foto yang jelas dan koneksi stabil.';
          lastNeedsReload = false;
        } else {
          lastErrorMessage = extractReadableErrorMessage(
            err,
            'Foto gagal dikirim karena koneksi ke server terganggu.'
          );
        }
      } finally {
        clearTimeout(timer);
      }

      if (idx < attempts.length - 1) {
        const waitMs = attempt.retryDelayMs || 600 * (idx + 1);
        await new Promise((r) => setTimeout(r, waitMs));
      }
    }

    throw Object.assign(new Error(lastErrorMessage), {
      code: lastErrorCode || undefined,
      needsReload: lastNeedsReload,
      handled: true
    });
  };

  const parseScoreOverride = (raw: string): number | null => {
    const clean = String(raw || '').trim().replace(',', '.');
    if (!clean) return null;
    const parsed = Number(clean);
    if (!Number.isFinite(parsed)) return null;
    return roundScoreMax2(Math.min(100, Math.max(0, parsed)));
  };

  // Recalculate totals whenever AI merges or teacher edits/verifies answers
  const recalculateResultTotals = (
    items: GradedItem[],
    prev: GradingResult,
    overrideRaw: string = manualScoreOverride
  ): GradingResult => {
    const overrideNum = parseScoreOverride(overrideRaw);
    const totals = computeGraderSummaryTotals(items, overrideNum);
    return {
      ...prev,
      items,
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
      manualScoreOverridden: overrideNum !== null
    };
  };

  // Targeted Pass-2 recheck ONLY on ambiguous/flagged items (never re-scans clear rows!)
  const handleRecheckItems = async (
    targetNumbers: number[],
    options?: {
      isBackground?: boolean;
      runId?: number;
      baseItems?: GradedItem[];
      forceOverwriteVerified?: boolean;
      singleRowNumber?: number;
    }
  ) => {
    const uniqueNums = Array.from(new Set(targetNumbers.filter((n) => Number.isFinite(n)))).sort(
      (a, b) => a - b
    );
    if (uniqueNums.length === 0) return;

    const cachedMedia = aiImageCacheRef.current;
    if (!cachedMedia && !selectedFile) {
      if (!options?.isBackground) {
        showToast('Unggah ulang foto lembar jawaban untuk menjalankan cek ulang AI.', 'error');
      }
      return;
    }

    const expectedRunId = options?.runId ?? activeRunIdRef.current;
    const sourceItems = options?.baseItems || gradingResult?.items || [];
    const batchItems: AnswerKeyItem[] = uniqueNums.map((num) => {
      const fromKey = answerKey.find((k) => Number(k.number) === num);
      if (fromKey) return fromKey;
      const fromRes = sourceItems.find((it) => Number(it.number) === num);
      return {
        number: num,
        type: fromRes?.type || 'multiple_choice',
        correctAnswer: fromRes?.correctAnswer || 'A',
        points: fromRes?.maxPoints || 1
      };
    });

    const previousReadings = uniqueNums.map((num) => {
      const found = sourceItems.find((it) => Number(it.number) === num);
      return {
        number: num,
        detectedAnswer: found?.initialDetectedAnswer || found?.detectedAnswer || 'KOSONG'
      };
    });

    const sortedKey = [...answerKey].sort((a, b) => a.number - b.number);
    const sheetFirstNumber = sortedKey[0]?.number ?? 1;
    const sheetLastNumber = sortedKey[sortedKey.length - 1]?.number ?? Math.max(sortedKey.length, uniqueNums[uniqueNums.length - 1] || 1);

    setIsRechecking(true);
    setRecheckingNumber(options?.singleRowNumber ?? null);
    setRecheckStatusText(
      uniqueNums.length === 1
        ? `Memverifikasi ulang No. ${uniqueNums[0]}...`
        : `Memverifikasi ulang ${uniqueNums.length} nomor meragukan (${uniqueNums.slice(0, 6).join(', ')}${uniqueNums.length > 6 ? '...' : ''})...`
    );

    try {
      let uploadBlob = cachedMedia?.aiBlob || selectedFile!;
      let aiDataUrl = cachedMedia?.aiDataUrl || '';
      let originalDataUrl = cachedMedia?.originalDataUrl || orientedPhotoDataUrl || '';
      let mimeType = cachedMedia?.mimeType || selectedFile?.type || 'image/jpeg';
      let fileName = cachedMedia?.fileName || selectedFile?.name || 'lembar_jawaban.jpg';

      if (!cachedMedia && selectedFile && selectedFile.type !== 'application/pdf') {
        const prep = await prepareAiImageSinglePass(selectedFile, rotationDeg, enhanceForAi, 1280, 0.84);
        uploadBlob = prep.aiBlob;
        aiDataUrl = prep.aiDataUrl;
        originalDataUrl = prep.originalDataUrl;
        mimeType = 'image/jpeg';
      }

      const recheckData = await requestGradeBatch({
        uploadBlob,
        getCompactVariant: async () => {
          if (!selectedFile || selectedFile.type === 'application/pdf') return null;
          try {
            const compact = await generateOrientedImageData(selectedFile, rotationDeg, 1024, 0.72);
            return { blob: compact.blob, dataUrl: compact.dataUrl };
          } catch {
            return null;
          }
        },
        fileName,
        mimeType,
        base64DataUrl: aiDataUrl,
        batchItems,
        skipQualityCheck: true,
        sheetFirstNumber,
        sheetLastNumber,
        recheckMode: true,
        previousReadings,
        silentProgress: true
      });

      if (expectedRunId !== activeRunIdRef.current) return;

      const recheckedItemsRaw: GradedItem[] = Array.isArray(recheckData?.result?.items)
        ? recheckData.result.items
        : [];
      if (recheckedItemsRaw.length === 0) return;

      const recheckedByNum = new Map<number, GradedItem>();
      recheckedItemsRaw.forEach((it) => recheckedByNum.set(Number(it.number), it));

      let cropsToCompute: GradedItem[] = [];
      let disagreementCount = 0;
      let resolvedCount = 0;

      setGradingResult((prev) => {
        if (!prev) return prev;
        const mergedItems = prev.items.map((existing) => {
          const fresh = recheckedByNum.get(Number(existing.number));
          if (!fresh) return existing;
          // Never overwrite manual decision made by teacher during background recheck
          if (existing.verifiedByTeacher && !options?.forceOverwriteVerified) {
            return existing;
          }
          if (fresh.recheckDisagreed) disagreementCount++;
          else if (!fresh.needsVerification) resolvedCount++;
          const merged: GradedItem = {
            ...existing,
            ...fresh,
            evidenceCropUrl: existing.evidenceCropUrl || fresh.evidenceCropUrl,
            bbox: fresh.bbox || existing.bbox,
            manualStatusOverride: options?.forceOverwriteVerified ? '' : existing.manualStatusOverride,
            verifiedByTeacher: false,
            rechecked: true
          };
          if (!merged.evidenceCropUrl && merged.bbox) {
            cropsToCompute.push(merged);
          }
          return merged;
        });
        return recalculateResultTotals(mergedItems, prev);
      });

      if (cropsToCompute.length > 0 && originalDataUrl) {
        const withCrops = await cropEvidenceThumbnails(originalDataUrl, cropsToCompute);
        const cropMap = new Map<number, string>();
        withCrops.forEach((c) => {
          if (c.evidenceCropUrl) cropMap.set(Number(c.number), c.evidenceCropUrl);
        });
        if (cropMap.size > 0 && expectedRunId === activeRunIdRef.current) {
          setGradingResult((prev) => {
            if (!prev) return prev;
            return {
              ...prev,
              items: prev.items.map((it) =>
                cropMap.has(Number(it.number))
                  ? { ...it, evidenceCropUrl: cropMap.get(Number(it.number)) }
                  : it
              )
            };
          });
        }
      }

      if (!options?.isBackground) {
        if (disagreementCount > 0) {
          showToast(
            `Cek ulang selesai: ${disagreementCount} nomor berbeda antara 2 pembacaan dan tetap ditandai PERLU VERIFIKASI.`,
            'error'
          );
        } else {
          showToast(
            `Cek ulang ${uniqueNums.length} nomor selesai${resolvedCount > 0 ? ` (${resolvedCount} terbaca konsisten)` : ''}.`,
            'success'
          );
        }
      } else if (disagreementCount > 0) {
        showToast(
          `Verifikasi ulang otomatis: ${disagreementCount} nomor menunjukkan hasil berbeda — wajib dicek guru.`,
          'error'
        );
      }
    } catch (err: any) {
      const safeErr = extractReadableErrorMessage(
        err,
        'Gagal menjalankan cek ulang nomor meragukan.'
      );
      if (!options?.isBackground) {
        showToast(safeErr, 'error');
      } else {
        console.warn('[OfflineGrader] Background recheck skipped:', safeErr);
      }
    } finally {
      if (expectedRunId === activeRunIdRef.current) {
        setIsRechecking(false);
        setRecheckStatusText('');
        setRecheckingNumber(null);
      }
    }
  };

  const handleRunAutoGrade = async () => {
    if (!isReadyToUpload) {
      showToast(`Lengkapi terlebih dahulu: ${missingIdentityRequirements.join(', ')}.`, 'error');
      return;
    }
    if (!selectedFile) {
      showToast('Unggah atau ambil foto lembar jawaban siswa terlebih dahulu.', 'error');
      return;
    }

    const runId = activeRunIdRef.current + 1;
    activeRunIdRef.current = runId;

    setIsGrading(true);
    setGradingProgress('Memeriksa kualitas & menyiapkan foto...');
    setGradingError(null);
    setLocalScanBanner('');
    setGradingResult(null);
    setIsRechecking(false);
    setRecheckStatusText('');
    setRecheckingNumber(null);
    setResultFilter('all');
    setManualScoreOverride('');
    setEditingScoreInline(false);
    setPhotoRejection(null);
    setTeacherApprovedFinal(false);
    setGradeJustSavedForStudent('');

    // Pastikan kunci jawaban mapel ini otomatis tersimpan sebelum koreksi dijalankan
    if (keyDirtyRef.current || !activeKeyId) {
      persistActiveAnswerKey(true).catch(() => {});
    }

    try {
      let uploadBlob: Blob = selectedFile;
      let aiDataUrl = '';
      let originalDataUrl = '';
      let uploadMimeType = selectedFile.type || 'image/jpeg';
      let wasEnhanced = false;
      let cachedCompact: { blob: Blob; dataUrl: string } | null | undefined;

      const isPdf =
        selectedFile.type === 'application/pdf' ||
        selectedFile.name.toLowerCase().endsWith('.pdf');

      const getCompactVariant = async (): Promise<{ blob: Blob; dataUrl: string } | null> => {
        if (isPdf) return null;
        if (cachedCompact !== undefined) return cachedCompact;
        try {
          const compact = await generateOrientedImageData(selectedFile, rotationDeg, 1024, 0.72);
          cachedCompact = { blob: compact.blob, dataUrl: compact.dataUrl };
        } catch {
          cachedCompact = null;
        }
        return cachedCompact;
      };

      if (!isPdf) {
        const expectedCacheKey = `${selectedFile.name}_${selectedFile.size}_${selectedFile.lastModified}_${rotationDeg}_${enhanceForAi}`;
        let activeSheet = mappedSheet;

        if (!activeSheet || activeSheet.cacheKey !== expectedCacheKey || activeSheet.hasEssays !== hasEssaysInKey) {
          activeSheet = await prepareSinglePassMappedSheet({
            loadImage: () => loadFileToImageElement(selectedFile),
            cacheKey: expectedCacheKey,
            fileName: selectedFile.name || 'lembar_jawaban.jpg',
            rotationDeg,
            hasEssays: hasEssaysInKey,
            hasKeyE: hasKeyEInKey,
            enableGentleEnhance: enhanceForAi,
            inWebView: isMedianOrAndroidWebView(),
            customBounds: customCropBounds
          });
          if (runId !== activeRunIdRef.current) return;
          setMappedSheet(activeSheet);
        }

        if (Math.min(activeSheet.activeWidth, activeSheet.activeHeight) < 200) {
          setPhotoRejection({
            qualityStatus: 'blurry',
            qualityIssues: [
              `Resolusi area foto terlalu kecil (${activeSheet.activeWidth}×${activeSheet.activeHeight} piksel).`
            ],
            qualityFeedback:
              'Resolusi foto terlalu rendah untuk membaca nomor soal dan tanda silang (X). Ambil foto lebih dekat dan jelas.'
          });
          showToast('Foto terlalu kecil/buram. Silakan ambil foto ulang.', 'error');
          return;
        }
        if (activeSheet.quality.avgLuma < 24) {
          setPhotoRejection({
            qualityStatus: 'too_dark',
            qualityIssues: ['Foto hampir gelap total sehingga tanda jawaban tidak terlihat.'],
            qualityFeedback:
              'Pencahayaan terlalu gelap. Foto ulang lembar jawaban di tempat terang tanpa bayangan menutup kertas.'
          });
          showToast('Foto terlalu gelap. Silakan foto ulang di tempat lebih terang.', 'error');
          return;
        }

        // Unify coordinate space: both grading (AI or Local CV) AND evidence zoom crops read from `activeGradingDataUrl`!
        uploadBlob = activeSheet.enhancedAiBlob;
        aiDataUrl = activeSheet.enhancedAiDataUrl;
        originalDataUrl = activeSheet.activeGradingDataUrl;
        uploadMimeType = 'image/jpeg';
        wasEnhanced = activeSheet.enhanced;
        setRawOriginalPhotoUrl(activeSheet.orientedOriginalDataUrl);
        setOrientedPhotoDataUrl(activeSheet.activeGradingDataUrl);
        setLastImageEnhanced(wasEnhanced);

        aiImageCacheRef.current = {
          cacheKey: `${activeSheet.cacheKey}_${activeSheet.hasEssays ? 'ess' : 'mcq'}_${JSON.stringify(activeSheet.appliedBounds)}`,
          originalBlob: activeSheet.activeGradingBlob,
          originalDataUrl: activeSheet.activeGradingDataUrl,
          aiBlob: activeSheet.enhancedAiBlob,
          aiDataUrl: activeSheet.enhancedAiDataUrl,
          enhanced: activeSheet.enhanced,
          mimeType: 'image/jpeg',
          fileName: activeSheet.fileName,
          width: activeSheet.activeWidth,
          height: activeSheet.activeHeight,
          avgLuma: activeSheet.quality.avgLuma
        };
      }

      const sortedKey = [...answerKey].sort((a, b) => a.number - b.number);
      const sheetFirstNumber = sortedKey[0]?.number ?? 1;
      const sheetLastNumber = sortedKey[sortedKey.length - 1]?.number ?? sortedKey.length;
      const batches = buildGradingBatches(sortedKey);
      const allItems: GradedItem[] = [];
      let mergedQualityStatus: QualityStatus = 'good';
      let mergedQualityIssues: string[] = [];
      let mergedQualityFeedback = 'Foto jelas, pencahayaan cukup, dan layak dikoreksi.';
      let detectedLayoutColumns = 1;
      const mergedNotes: string[] = [];
      let usedLocalFallback = false;

      // Batch 1: verify overall photo quality + grade main pass (up to 40 PG in 1 request!)
      const firstBatch = batches[0];
      const firstBatchStart = firstBatch[0]?.number ?? 1;
      const firstBatchEnd = firstBatch[firstBatch.length - 1]?.number ?? firstBatchStart;
      const firstBatchLabel =
        batches.length === 1
          ? `Membaca nomor soal & tanda X (${sortedKey.length} soal)`
          : `Koreksi no. ${firstBatchStart}–${firstBatchEnd} (1/${batches.length})`;
      setGradingProgress(`${firstBatchLabel}...`);

      try {
        const firstData = await requestGradeBatch({
          uploadBlob,
          getCompactVariant,
          fileName: selectedFile.name || 'lembar_jawaban.jpg',
          mimeType: uploadMimeType,
          base64DataUrl: aiDataUrl,
          batchItems: firstBatch,
          skipQualityCheck: false,
          sheetFirstNumber,
          sheetLastNumber,
          batchLabel: firstBatchLabel
        });

        if (runId !== activeRunIdRef.current) return;

        if (firstData.photoRejected) {
          setPhotoRejection({
            qualityStatus: firstData.qualityStatus || 'blurry',
            qualityIssues: Array.isArray(firstData.qualityIssues) ? firstData.qualityIssues : [],
            qualityFeedback: firstData.qualityFeedback || 'Foto kurang jelas. Silakan foto ulang.'
          });
          showToast('Foto ditolak karena kurang layak dibaca. Silakan ambil foto ulang.', 'error');
          return;
        }

        const firstRes = firstData.result as GradingResult;
        if (!firstRes || !Array.isArray(firstRes.items)) {
          throw new Error(`Hasil koreksi untuk no. ${firstBatchStart}–${firstBatchEnd} tidak lengkap. Silakan coba lagi.`);
        }
        mergedQualityStatus = firstRes.qualityStatus || 'good';
        mergedQualityIssues = Array.isArray(firstRes.qualityIssues) ? firstRes.qualityIssues : [];
        mergedQualityFeedback = firstRes.qualityFeedback || mergedQualityFeedback;
        if (typeof firstRes.layoutColumns === 'number' && firstRes.layoutColumns >= 1) {
          detectedLayoutColumns = firstRes.layoutColumns;
        }
        if (firstRes.overallNotes) mergedNotes.push(firstRes.overallNotes);
        allItems.push(...firstRes.items);

        // Process remaining batches only for sheets > 40 PG or mixed essay sheets
        const remainingBatches = batches.slice(1);
        if (remainingBatches.length > 0) {
          for (let idx = 0; idx < remainingBatches.length; idx++) {
            if (idx > 0) await new Promise((r) => setTimeout(r, 250));
            const batch = remainingBatches[idx];
            const bStart = batch[0]?.number ?? 1;
            const bEnd = batch[batch.length - 1]?.number ?? bStart;
            const stepNumber = idx + 2;
            const batchLabel = `Mengoreksi no. ${bStart}–${bEnd} (${stepNumber}/${batches.length})`;
            setGradingProgress(`${batchLabel}...`);

            const data = await requestGradeBatch({
              uploadBlob,
              getCompactVariant,
              fileName: selectedFile.name || 'lembar_jawaban.jpg',
              mimeType: uploadMimeType,
              base64DataUrl: aiDataUrl,
              batchItems: batch,
              skipQualityCheck: true,
              sheetFirstNumber,
              sheetLastNumber,
              batchLabel: `Koreksi no. ${bStart}–${bEnd}`
            });
            if (runId !== activeRunIdRef.current) return;
            const batchRes = data.result as GradingResult;
            if (!batchRes || !Array.isArray(batchRes.items)) {
              throw new Error(`Hasil koreksi untuk no. ${bStart}–${bEnd} tidak lengkap. Silakan coba lagi.`);
            }
            if (batchRes.overallNotes) mergedNotes.push(batchRes.overallNotes);
            allItems.push(...batchRes.items);
          }
        }
      } catch (batchErr: any) {
        const errCode = typeof batchErr?.code === 'string' ? batchErr.code : '';
        if ((errCode === 'AI_CONFIG' || errCode === 'NOT_FOUND') && !isPdf) {
          // Automatic zero-API-key client-side CV grid scanner fallback on already-rectified coordinates
          setGradingProgress('Memindai tabel lembar jawaban langsung di perangkat...');
          const localOut = await runLocalGridPhotoGrading({
            blob: uploadBlob,
            dataUrl: originalDataUrl || aiDataUrl,
            answerKey: sortedKey.map((k) => ({
              number: k.number,
              type: k.type,
              correctAnswer: k.correctAnswer,
              points: k.points
            })),
            rotationDeg: originalDataUrl || aiDataUrl ? 0 : rotationDeg
          });
          if (runId !== activeRunIdRef.current) return;

          usedLocalFallback = true;
          mergedQualityStatus = localOut.result.qualityStatus;
          mergedQualityIssues = localOut.result.qualityIssues;
          mergedQualityFeedback = localOut.result.qualityFeedback;
          detectedLayoutColumns = localOut.result.layoutColumns;
          if (localOut.result.overallNotes) mergedNotes.push(localOut.result.overallNotes);
          allItems.push(...(localOut.result.items as GradedItem[]));

          const mcqTotal = sortedKey.filter((k) => k.type === 'multiple_choice').length;
          if (localOut.gridTablesDetected > 0) {
            setLocalScanBanner(
              `Mode Pemindai LJK Lokal aktif (tanpa API key server): ${localOut.gridTablesDetected} blok tabel dan ${localOut.matchedMcqCount}/${mcqTotal} nomor pilihan ganda terbaca pada area yang diluruskan. Silakan cek potongan foto atau soal bertanda verifikasi sebelum menyimpan.`
            );
          } else {
            setLocalScanBanner(
              'Mode Koreksi Lokal aktif: garis tabel kotak tidak terbaca jelas pada foto ini, silakan ketuk jawaban per nomor sambil melihat foto asli.'
            );
          }
        } else {
          throw batchErr;
        }
      }

      // Restore original order by question number
      allItems.sort((a, b) => a.number - b.number);

      // Validate Zoom bbox consistency & uniqueness on the EXACT coordinate image BEFORE cropping thumbnails
      setGradingProgress('Memvalidasi posisi baris & menyiapkan potongan foto Zoom...');
      let validatedItems: GradedItem[] = allItems;
      if (originalDataUrl && !usedLocalFallback) {
        const zCheck = await validateItemsZoomConsistencyFromDataUrl(originalDataUrl, allItems);
        validatedItems = zCheck.items;
      }

      // Crop evidence thumbnails from the exact same rectified/deskewed coordinate image
      const itemsWithEvidence = originalDataUrl
        ? await cropEvidenceThumbnails(originalDataUrl, validatedItems)
        : validatedItems;

      const totals = computeGraderSummaryTotals(itemsWithEvidence, null);
      const combinedResult: GradingResult = {
        isPhotoAcceptable: true,
        qualityStatus: mergedQualityStatus,
        qualityIssues: mergedQualityIssues,
        qualityFeedback: mergedQualityFeedback,
        overallNotes: Array.from(new Set(mergedNotes)).join(' '),
        layoutColumns: detectedLayoutColumns,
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
        items: itemsWithEvidence
      };

      // Display clear answers IMMEDIATELY without waiting for ambiguous recheck
      setGradingResult(combinedResult);

      // Targeted Pass-2 recheck ONLY on ambiguous/flagged items (1..8 rows) when AI server active
      const ambiguousNumbers = itemsWithEvidence
        .filter(
          (it) =>
            it.type === 'multiple_choice' &&
            (it.needsVerification ||
              it.detectionStatus === 'unclear' ||
              it.detectionStatus === 'multiple_answers' ||
              it.numberMismatch ||
              Boolean(it.shiftWarning))
        )
        .map((it) => it.number);

      if (!usedLocalFallback && ambiguousNumbers.length > 0 && ambiguousNumbers.length <= 8 && !isPdf) {
        showToast(
          `Pembacaan utama selesai (${formatGraderScoreId(totals.scoreScale100)}). Memeriksa ulang ${ambiguousNumbers.length} nomor meragukan secara otomatis...`,
          'success'
        );
        void handleRecheckItems(ambiguousNumbers, {
          isBackground: true,
          runId,
          baseItems: itemsWithEvidence
        });
      } else if (usedLocalFallback) {
        showToast(
          `Pemindaian foto lokal selesai! Nilai sementara: ${formatGraderScoreId(totals.scoreScale100)} (${totals.correctCount} benar). Periksa soal bertanda verifikasi sebelum Simpan.`,
          totals.verificationRequiredCount > 0 ? 'error' : 'success'
        );
      } else if (totals.verificationRequiredCount > 0) {
        showToast(
          `Koreksi terbaca (${formatGraderScoreId(totals.scoreScale100)}). Ada ${totals.verificationRequiredCount} soal yang perlu diverifikasi guru sebelum disimpan.`,
          'error'
        );
      } else {
        showToast(
          `Koreksi otomatis selesai! Nilai sementara: ${formatGraderScoreId(totals.scoreScale100)} (${totals.correctCount} benar dari ${itemsWithEvidence.length} soal).`,
          'success'
        );
      }
    } catch (err: any) {
      const message = extractReadableErrorMessage(
        err,
        'Gagal melakukan koreksi otomatis. Silakan coba lagi.'
      );
      if (err?.handled) {
        console.warn('[OfflineGrader] Koreksi tertunda:', message);
      } else {
        console.error('Auto-grade error:', message, err);
      }
      setGradingError({
        message,
        code: typeof err?.code === 'string' ? err.code : undefined,
        needsReload: Boolean(err?.needsReload)
      });
      showToast(message, 'error');
    } finally {
      if (runId === activeRunIdRef.current) {
        setIsGrading(false);
        setGradingProgress('');
      }
    }
  };

  // Mode cadangan langsung jika AI server belum aktif: siapkan lembar verifikasi manual di samping foto
  const handleStartManualPhotoGrading = () => {
    const sortedKey = [...answerKey].sort((a, b) => a.number - b.number);
    if (sortedKey.length === 0) {
      showToast('Isi kunci jawaban terlebih dahulu.', 'error');
      return;
    }
    const items: GradedItem[] = sortedKey.map((k) => ({
      number: k.number,
      printedNumber: k.number,
      numberMismatch: false,
      type: k.type,
      correctAnswer: k.correctAnswer,
      maxPoints: k.points || 1,
      rawMarksObserved: '',
      activeMarks: [],
      cancelledMarks: [],
      markType: 'manual',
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
      feedback: 'Silakan ketuk pilihan jawaban atau nilai sesuai foto lembar jawaban siswa.'
    }));
    const totals = computeGraderSummaryTotals(items, null);
    setGradingError(null);
    setLocalScanBanner('');
    setPhotoRejection(null);
    setResultFilter('all');
    setManualScoreOverride('');
    setEditingScoreInline(false);
    setTeacherApprovedFinal(false);
    setGradeJustSavedForStudent('');
    setGradingResult({
      isPhotoAcceptable: true,
      qualityStatus: 'good',
      qualityIssues: [],
      qualityFeedback: 'Mode Koreksi Manual Sambil Lihat Foto aktif.',
      overallNotes: 'Isi jawaban siswa di bawah sambil melihat foto, lalu tekan Simpan Hasil.',
      layoutColumns: 1,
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
      items
    });
    showToast(
      'Mode koreksi manual dibuka. Ketuk pilihan A/B/C/D/E sesuai foto, lalu Simpan.',
      'success'
    );
  };

  const handleTeacherSelectOption = (index: number, option: string) => {
    if (!gradingResult) return;
    const nextItems = gradingResult.items.map((item, idx) => {
      if (idx !== index) return item;
      const clean = option.trim().toUpperCase();
      if (clean === 'KOSONG') {
        return {
          ...item,
          detectedAnswer: 'KOSONG',
          detectionStatus: 'empty' as DetectionStatus,
          manualStatusOverride: '' as const,
          needsVerification: false,
          verifiedByTeacher: true,
          isCorrect: false,
          earnedPoints: 0,
          feedback: 'Ditetapkan KOSONG oleh guru (0 poin).'
        };
      }
      if (clean === 'GANDA') {
        return {
          ...item,
          detectedAnswer: 'GANDA',
          detectionStatus: 'multiple_answers' as DetectionStatus,
          manualStatusOverride: '' as const,
          needsVerification: false,
          verifiedByTeacher: true,
          isCorrect: false,
          earnedPoints: 0,
          feedback: 'Dikonfirmasi GANDA oleh guru (tidak dihitung benar, 0 poin).'
        };
      }
      const targetKey = item.correctAnswer.trim().toUpperCase().slice(0, 1);
      const match = clean === targetKey;
      const hadCancellation =
        item.detectionStatus === 'corrected' ||
        (Array.isArray(item.cancelledMarks) && item.cancelledMarks.length > 0);
      return {
        ...item,
        detectedAnswer: clean,
        detectionStatus: (hadCancellation ? 'corrected' : 'clear') as DetectionStatus,
        manualStatusOverride: '' as const,
        needsVerification: false,
        verifiedByTeacher: true,
        isCorrect: match,
        earnedPoints: match ? item.maxPoints : 0,
        feedback: `Diverifikasi guru: ${clean} (${match ? 'Benar' : `Salah, kunci ${targetKey}`}).`
      };
    });
    setGradingResult(recalculateResultTotals(nextItems, gradingResult));
  };

  const handleEditItemNumber = (index: number, rawNum: string) => {
    if (!gradingResult) return;
    const parsed = parseInt(rawNum, 10);
    if (!Number.isFinite(parsed) || parsed < 1 || parsed > 200) return;

    const matchedKey = answerKey.find((k) => Number(k.number) === parsed);
    const nextItems = gradingResult.items.map((item, idx) => {
      if (idx !== index) return item;
      const nextCorrectKey = matchedKey ? matchedKey.correctAnswer : item.correctAnswer;
      const nextMaxPts = matchedKey ? matchedKey.points : item.maxPoints;
      const cleanAns = String(item.detectedAnswer || '').trim().toUpperCase();
      const canAutoMatch =
        item.type === 'multiple_choice' &&
        ['A', 'B', 'C', 'D', 'E'].includes(cleanAns);
      const isMatch = canAutoMatch
        ? cleanAns === String(nextCorrectKey).trim().toUpperCase().slice(0, 1)
        : item.isCorrect;

      return {
        ...item,
        number: parsed,
        printedNumber: parsed,
        numberMismatch: false,
        shiftWarning: undefined,
        correctAnswer: nextCorrectKey,
        maxPoints: nextMaxPts,
        isCorrect: canAutoMatch ? isMatch : item.isCorrect,
        earnedPoints: canAutoMatch ? (isMatch ? nextMaxPts : 0) : Math.min(nextMaxPts, item.earnedPoints),
        verifiedByTeacher: true,
        feedback: matchedKey
          ? `Nomor diubah guru ke No. ${parsed} (kunci ${nextCorrectKey}).`
          : `Nomor diubah guru ke No. ${parsed}.`
      };
    });
    setGradingResult(recalculateResultTotals(nextItems, gradingResult));
  };

  const handleChangeItemStatus = (index: number, nextStatus: DisplayAnswerStatus) => {
    if (!gradingResult) return;
    const nextItems = gradingResult.items.map((item, idx) => {
      if (idx !== index) return item;
      if (nextStatus === 'PERLU VERIFIKASI') {
        return {
          ...item,
          manualStatusOverride: 'PERLU VERIFIKASI' as DisplayAnswerStatus,
          needsVerification: true,
          verifiedByTeacher: false,
          isCorrect: false,
          earnedPoints: 0,
          feedback: 'Ditandai PERLU VERIFIKASI oleh guru.'
        };
      }
      if (nextStatus === 'KOSONG') {
        return {
          ...item,
          detectedAnswer: 'KOSONG',
          detectionStatus: 'empty' as DetectionStatus,
          manualStatusOverride: 'KOSONG' as DisplayAnswerStatus,
          needsVerification: false,
          verifiedByTeacher: true,
          isCorrect: false,
          earnedPoints: 0,
          feedback: 'Status diubah guru ke KOSONG (0 poin).'
        };
      }
      if (nextStatus === 'GANDA') {
        return {
          ...item,
          detectedAnswer: 'GANDA',
          detectionStatus: 'multiple_answers' as DetectionStatus,
          manualStatusOverride: 'GANDA' as DisplayAnswerStatus,
          needsVerification: false,
          verifiedByTeacher: true,
          isCorrect: false,
          earnedPoints: 0,
          feedback: 'Status diubah guru ke GANDA (0 poin).'
        };
      }
      if (nextStatus === 'DIBATALKAN') {
        const cleanAns = String(item.detectedAnswer || '').trim().toUpperCase();
        const isLetter = ['A', 'B', 'C', 'D', 'E'].includes(cleanAns);
        const targetKey = item.correctAnswer.trim().toUpperCase().slice(0, 1);
        const match = isLetter && cleanAns === targetKey;
        return {
          ...item,
          detectionStatus: 'corrected' as DetectionStatus,
          manualStatusOverride: 'DIBATALKAN' as DisplayAnswerStatus,
          needsVerification: false,
          verifiedByTeacher: true,
          isCorrect: item.type === 'multiple_choice' ? match : item.isCorrect,
          earnedPoints:
            item.type === 'multiple_choice' ? (match ? item.maxPoints : 0) : item.earnedPoints,
          feedback: isLetter
            ? `Status ralat/dibatalkan diverifikasi guru — jawaban akhir ${cleanAns} (${match ? 'Benar' : 'Salah'}).`
            : 'Status ditandai DIBATALKAN oleh guru.'
        };
      }
      const makeCorrect = nextStatus === 'BENAR';
      const targetAns =
        makeCorrect &&
        item.type === 'multiple_choice' &&
        (item.detectedAnswer === 'KOSONG' || item.detectedAnswer === 'GANDA' || item.detectedAnswer === 'TIDAK_JELAS')
          ? item.correctAnswer.trim().toUpperCase().slice(0, 1)
          : item.detectedAnswer;
      return {
        ...item,
        detectedAnswer: targetAns,
        detectionStatus: (item.detectionStatus === 'corrected' ? 'corrected' : 'clear') as DetectionStatus,
        manualStatusOverride: nextStatus,
        needsVerification: false,
        verifiedByTeacher: true,
        isCorrect: makeCorrect,
        earnedPoints: makeCorrect ? item.maxPoints : 0,
        feedback: `Status ditetapkan ${nextStatus} oleh guru.`
      };
    });
    setGradingResult(recalculateResultTotals(nextItems, gradingResult));
  };

  const handleEditEssayAnswer = (index: number, newVal: string) => {
    if (!gradingResult) return;
    const nextItems = gradingResult.items.map((item, idx) => {
      if (idx !== index) return item;
      return {
        ...item,
        detectedAnswer: newVal,
        needsVerification: false,
        verifiedByTeacher: true
      };
    });
    setGradingResult(recalculateResultTotals(nextItems, gradingResult));
  };

  const handleToggleItemCorrect = (index: number) => {
    if (!gradingResult) return;
    const nextItems = gradingResult.items.map((item, idx) => {
      if (idx !== index) return item;
      const ans = String(item.detectedAnswer || '').trim().toUpperCase();
      if (!item.isCorrect && (ans === 'KOSONG' || ans === 'GANDA' || ans === 'TIDAK_JELAS')) {
        showToast(
          `No. ${item.number} berstatus ${ans}. Pilih jawaban akhir (A–E) terlebih dahulu jika ingin menetapkan Benar.`,
          'error'
        );
        return item;
      }
      const nextCorrect = !item.isCorrect;
      return {
        ...item,
        manualStatusOverride: (nextCorrect ? 'BENAR' : 'SALAH') as DisplayAnswerStatus,
        needsVerification: false,
        verifiedByTeacher: true,
        isCorrect: nextCorrect,
        earnedPoints: nextCorrect ? item.maxPoints : 0,
        feedback: nextCorrect ? 'Disetujui BENAR oleh guru.' : 'Ditetapkan SALAH oleh guru.'
      };
    });
    setGradingResult(recalculateResultTotals(nextItems, gradingResult));
  };

  const handleVerifyItem = (index: number) => {
    if (!gradingResult) return;
    const item = gradingResult.items[index];
    const clean = String(item.detectedAnswer || '').trim().toUpperCase();
    if (item.type === 'multiple_choice' && clean === 'TIDAK_JELAS') {
      showToast(
        `Pilih jawaban akhir (A–E, Kosong, atau Ganda) pada No. ${item.number} terlebih dahulu.`,
        'error'
      );
      return;
    }
    const nextItems = gradingResult.items.map((it, idx) =>
      idx === index
        ? {
            ...it,
            needsVerification: false,
            manualStatusOverride: it.manualStatusOverride === 'PERLU VERIFIKASI' ? '' : it.manualStatusOverride,
            verifiedByTeacher: true,
            ...(clean === 'GANDA' || clean === 'KOSONG'
              ? { isCorrect: false, earnedPoints: 0 }
              : {}),
            feedback:
              clean === 'GANDA'
                ? 'Dikonfirmasi GANDA oleh guru (0 poin).'
                : it.feedback || 'Disetujui oleh guru.'
          }
        : it
    );
    setGradingResult(recalculateResultTotals(nextItems, gradingResult));
  };

  const handleEditItemPoints = (index: number, rawPoints: string) => {
    if (!gradingResult) return;
    const val = Math.max(0, parseFloat(rawPoints.replace(',', '.')) || 0);
    const nextItems = gradingResult.items.map((item, idx) => {
      if (idx !== index) return item;
      const clamped = roundScoreMax2(Math.min(item.maxPoints, val));
      const isDoubleOrEmpty =
        item.detectedAnswer === 'KOSONG' || item.detectedAnswer === 'GANDA';
      return {
        ...item,
        needsVerification: false,
        verifiedByTeacher: true,
        earnedPoints: isDoubleOrEmpty ? 0 : clamped,
        isCorrect: isDoubleOrEmpty ? false : clamped >= item.maxPoints * 0.6
      };
    });
    setGradingResult(recalculateResultTotals(nextItems, gradingResult));
  };

  const handleManualScoreOverrideChange = (rawVal: string) => {
    setManualScoreOverride(rawVal);
    if (gradingResult) {
      setGradingResult(recalculateResultTotals(gradingResult.items, gradingResult, rawVal));
    }
  };

  const duplicateQuestionNumbers = useMemo(() => {
    if (!gradingResult) return [] as number[];
    const counts = new Map<number, number>();
    gradingResult.items.forEach((it) => {
      const n = Number(it.number);
      counts.set(n, (counts.get(n) || 0) + 1);
    });
    return Array.from(counts.entries())
      .filter(([, count]) => count > 1)
      .map(([n]) => n)
      .sort((a, b) => a - b);
  }, [gradingResult]);

  const unverifiedItems = useMemo(() => {
    if (!gradingResult) return [];
    return gradingResult.items.filter((it) => isItemPendingVerification(it));
  }, [gradingResult]);

  const activeSlotKey = useMemo(
    () =>
      buildAssessmentSlotKey(
        effectiveSubject,
        assessmentCategory,
        examTitle.trim() || 'Penilaian Offline',
        assessmentDate
      ),
    [effectiveSubject, assessmentCategory, examTitle, assessmentDate]
  );

  const matchingExistingHistory = useMemo(() => {
    if (editingHistoryId) {
      return historyRecords.find((r) => r.id === editingHistoryId) || null;
    }
    if (!resolvedStudentName || !effectiveSubject || !assessmentDate) return null;
    const targetId =
      studentInputMode === 'roster'
        ? selectedStudentFromRoster?.id || ''
        : students.find(
            (s) => s.name.trim().toLowerCase() === manualStudentName.trim().toLowerCase()
          )?.id || '';
    return (
      historyRecords.find((r) => {
        const sameStudent = targetId
          ? r.studentId === targetId
          : r.studentName.trim().toLowerCase() === resolvedStudentName.trim().toLowerCase();
        if (!sameStudent) return false;
        const recSlot =
          r.slotKey ||
          buildAssessmentSlotKey(
            r.subject,
            r.assessmentCategory,
            r.title || 'Penilaian Offline',
            r.assessmentDate || ''
          );
        return recSlot === activeSlotKey;
      }) || null
    );
  }, [
    editingHistoryId,
    historyRecords,
    resolvedStudentName,
    effectiveSubject,
    assessmentDate,
    studentInputMode,
    selectedStudentFromRoster?.id,
    students,
    manualStudentName,
    activeSlotKey
  ]);

  const filteredResultItems = useMemo(() => {
    if (!gradingResult) return [] as Array<{ item: GradedItem; idx: number }>;
    return gradingResult.items
      .map((item, idx) => ({ item, idx }))
      .filter(({ item }) => {
        if (resultFilter === 'all') return true;
        const disp = resolveDisplayAnswerStatus(item);
        if (resultFilter === 'verify') return isItemPendingVerification(item);
        if (resultFilter === 'double') return disp === 'GANDA' || item.detectedAnswer === 'GANDA';
        if (resultFilter === 'cancelled') {
          return (
            disp === 'DIBATALKAN' ||
            item.detectionStatus === 'corrected' ||
            (Array.isArray(item.cancelledMarks) && item.cancelledMarks.length > 0)
          );
        }
        if (resultFilter === 'empty') return disp === 'KOSONG' || item.detectedAnswer === 'KOSONG';
        if (resultFilter === 'wrong') return !item.isCorrect && item.detectedAnswer !== 'KOSONG';
        return true;
      });
  }, [gradingResult, resultFilter]);

  const canFinalizeAndSave =
    Boolean(gradingResult) &&
    Boolean(resolvedStudentName) &&
    Boolean(effectiveSubject) &&
    Boolean(assessmentDate) &&
    !isRechecking &&
    duplicateQuestionNumbers.length === 0 &&
    unverifiedItems.length === 0 &&
    teacherApprovedFinal;

  // Upload untouched ORIGINAL photo to Firebase Storage safely (with fast timeout), or compact fallback <= 180KB
  const persistOriginalPhoto = async (historyDocId: string): Promise<string> => {
    if (!selectedFile || selectedFile.type === 'application/pdf') return '';
    try {
      const oriented = await generateOrientedImageData(selectedFile, rotationDeg, 1280, 0.82);
      try {
        const safeClass = selectedClass.replace(/[^a-zA-Z0-9_-]/g, '_');
        const photoRef = ref(storage, `offline_grading_photos/${safeClass}/${historyDocId}.jpg`);
        await Promise.race([
          uploadBytes(photoRef, oriented.blob, { contentType: 'image/jpeg' }),
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error('Storage upload timeout')), 7000)
          )
        ]);
        const downloadUrl = await getDownloadURL(photoRef);
        return downloadUrl;
      } catch (storageErr) {
        console.warn('Storage upload fallback to compact JPEG:', storageErr);
        const compact = await generateOrientedImageData(selectedFile, rotationDeg, 680, 0.56);
        return compact.dataUrl.length < 180000 ? compact.dataUrl : '';
      }
    } catch {
      return '';
    }
  };

  // Load any saved history entry back into Stage 4 for manual editing & revision tracking
  const handleLoadHistoryForEdit = (rec: OfflineHistoryRecord) => {
    activeRunIdRef.current += 1;
    setDetailModalRecord(null);
    setIsRechecking(false);
    setRecheckStatusText('');
    setPhotoRejection(null);
    setGradingError(null);
    setResultFilter('all');

    // Match student in roster or switch to manual
    const rosterHit = students.find((s) => s.id === rec.studentId);
    if (rosterHit) {
      setStudentInputMode('roster');
      setSelectedStudentId(rosterHit.id);
    } else {
      setStudentInputMode('manual');
      setManualStudentName(rec.studentName);
      setManualStudentAbsen(rec.studentAbsen || '');
    }

    if (subjects.includes(rec.subject)) {
      setSelectedSubject(rec.subject);
    } else {
      setSelectedSubject('__custom__');
      setCustomSubject(rec.subject);
    }
    setAssessmentCategory(rec.assessmentCategory || 'ulanganHarian');
    if (rec.semester) setSelectedSemester(normalizeGradeSemester(rec.semester));
    setAssessmentDate(rec.assessmentDate || getTodayDateString());
    setExamTitle(rec.title || 'Penilaian Offline');

    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setSelectedFile(null);
    setPreviewUrl('');
    setOrientedPhotoDataUrl(rec.originalPhotoUrl || '');
    setEditingHistoryId(rec.id);
    setEditingOriginalPhotoUrl(rec.originalPhotoUrl || '');

    const loadedItems: GradedItem[] = (rec.items || []).map((it) => ({
      ...it,
      verifiedByTeacher: it.verifiedByTeacher ?? true
    }));

    const isOverridden = Boolean(rec.manualScoreOverridden);
    const overrideText = isOverridden ? String(roundScoreMax2(rec.scoreScale100)) : '';
    setManualScoreOverride(overrideText);
    setEditingScoreInline(false);
    setLocalScanBanner('');

    const totals = computeGraderSummaryTotals(
      loadedItems,
      isOverridden ? roundScoreMax2(rec.scoreScale100) : null
    );

    setGradingResult({
      isPhotoAcceptable: true,
      qualityStatus: rec.qualityStatus || 'good',
      qualityIssues: [],
      qualityFeedback: 'Memuat data koreksi tersimpan untuk diedit ulang.',
      overallNotes: '',
      layoutColumns: rec.layoutColumns || 1,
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
      manualScoreOverridden: isOverridden,
      items: loadedItems
    });

    lastSavedSnapshotRef.current = {
      historyId: rec.id,
      scoreScale100: rec.scoreScale100,
      items: loadedItems,
      revisionHistory: Array.isArray(rec.revisionHistory) ? rec.revisionHistory : []
    };

    setTeacherApprovedFinal(false);
    setGradeJustSavedForStudent('');
    setIsKeyCollapsed(true);

    setTimeout(() => {
      resultsSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 100);
    showToast(
      `Membuka hasil koreksi ${rec.studentName} untuk diedit ulang. Perubahan akan memperbarui data lama tanpa duplikasi.`,
      'success'
    );
  };

  // Save verified grading result WITHOUT duplicating grades + record revision history
  const handleSaveGradeToDatabase = async () => {
    if (!gradingResult) return;
    if (duplicateQuestionNumbers.length > 0) {
      showToast(
        `Terdapat nomor soal ganda (${duplicateQuestionNumbers.map((n) => `No. ${n}`).join(', ')}). Perbaiki nomor soal sebelum menyimpan.`,
        'error'
      );
      return;
    }
    if (unverifiedItems.length > 0) {
      showToast(
        `Masih ada ${unverifiedItems.length} nomor (${unverifiedItems.map((u) => `No. ${u.number}`).join(', ')}) yang wajib diverifikasi guru sebelum disimpan.`,
        'error'
      );
      return;
    }
    if (!teacherApprovedFinal) {
      showToast('Centang konfirmasi persetujuan akhir guru sebelum menyimpan nilai.', 'error');
      return;
    }

    setSavingGrade(true);
    try {
      const nowIso = new Date().toISOString();
      const cleanTitle = examTitle.trim() || 'Penilaian Offline';
      const baseSlotKey = buildAssessmentSlotKey(effectiveSubject, assessmentCategory, cleanTitle, assessmentDate);
      const slotKey = selectedSemester === '2' ? `s2__${baseSlotKey}` : baseSlotKey;
      const editorName = userData?.name || 'Guru';

      // 1. Resolve student record (roster match or auto-register manual student in existing `students` collection)
      let targetStudentId = '';
      let targetStudentName = resolvedStudentName;
      let targetStudentAbsen = '';

      if (studentInputMode === 'roster' && selectedStudentFromRoster) {
        targetStudentId = selectedStudentFromRoster.id;
        targetStudentName = selectedStudentFromRoster.name;
        targetStudentAbsen = selectedStudentFromRoster.absen_number || '';
      } else {
        const cleanManual = manualStudentName.trim();
        const existingMatch = students.find(
          (s) => s.name.trim().toLowerCase() === cleanManual.toLowerCase()
        );
        if (existingMatch) {
          targetStudentId = existingMatch.id;
          targetStudentName = existingMatch.name;
          targetStudentAbsen = existingMatch.absen_number || '';
        } else {
          const nextAbsen = manualStudentAbsen.trim() || String(students.length + 1);
          const newStudentDoc = await addDoc(collection(db, 'students'), {
            name: cleanManual,
            classId: selectedClass,
            nisn: '',
            absen_number: nextAbsen,
            createdFrom: 'offline_grader',
            createdAt: serverTimestamp()
          });
          targetStudentId = newStudentDoc.id;
          targetStudentName = cleanManual;
          targetStudentAbsen = nextAbsen;
        }
      }

      // 2. Duplicate-free document ID lookup (update existing doc for same student + assessment slot!)
      const existingRec =
        (editingHistoryId ? historyRecords.find((r) => r.id === editingHistoryId) : null) ||
        historyRecords.find((r) => {
          if (r.studentId !== targetStudentId) return false;
          const rSlot =
            r.slotKey ||
            buildAssessmentSlotKey(
              r.subject,
              r.assessmentCategory,
              r.title || 'Penilaian Offline',
              r.assessmentDate || ''
            );
          return rSlot === slotKey;
        }) ||
        null;

      const isUpdatingExisting = Boolean(existingRec || editingHistoryId);
      const historyDocId =
        existingRec?.id ||
        editingHistoryId ||
        `${targetStudentId}_${slotKey.slice(0, 48)}`;

      // 3. Store original photo safely (preserve existing photo if editing without uploading a new one)
      let originalPhotoUrl = editingOriginalPhotoUrl || existingRec?.originalPhotoUrl || '';
      if (selectedFile && selectedFile.type !== 'application/pdf') {
        const uploaded = await persistOriginalPhoto(historyDocId);
        if (uploaded) originalPhotoUrl = uploaded;
      }

      const sortedFinalItems = [...gradingResult.items].sort((a, b) => a.number - b.number);
      const finalScore = roundScoreMax2(gradingResult.scoreScale100);

      // Keep Firestore document size safely well below 1MB even for large sheets
      const shouldKeepInlineThumbnails = sortedFinalItems.length <= 25;
      const serializedItems = sortedFinalItems.map((it) => {
        const clean: Record<string, any> = {
          number: it.number,
          type: it.type,
          correctAnswer: it.correctAnswer,
          maxPoints: it.maxPoints,
          rawMarksObserved: it.rawMarksObserved || '',
          detectedAnswer: it.detectedAnswer,
          detectionStatus: it.detectionStatus,
          needsVerification: Boolean(it.needsVerification),
          verifiedByTeacher: Boolean(it.verifiedByTeacher),
          isCorrect: Boolean(it.isCorrect),
          earnedPoints: roundScoreMax2(it.earnedPoints),
          confidence: it.confidence || 'medium',
          feedback: it.feedback || ''
        };
        if (typeof it.printedNumber === 'number') clean.printedNumber = it.printedNumber;
        if (it.numberMismatch) clean.numberMismatch = true;
        if (Array.isArray(it.activeMarks) && it.activeMarks.length > 0) clean.activeMarks = it.activeMarks;
        if (Array.isArray(it.cancelledMarks) && it.cancelledMarks.length > 0) clean.cancelledMarks = it.cancelledMarks;
        if (it.markType) clean.markType = it.markType;
        if (it.initialDetectedAnswer) clean.initialDetectedAnswer = it.initialDetectedAnswer;
        if (typeof it.confidencePercent === 'number') clean.confidencePercent = it.confidencePercent;
        if (it.manualStatusOverride) clean.manualStatusOverride = it.manualStatusOverride;
        if (it.rechecked) clean.rechecked = true;
        if (it.recheckDisagreed) clean.recheckDisagreed = true;
        if (it.recheckNote) clean.recheckNote = it.recheckNote;
        if (it.bbox) clean.bbox = it.bbox;
        if (shouldKeepInlineThumbnails && it.evidenceCropUrl && it.evidenceCropUrl.length < 16000) {
          clean.evidenceCropUrl = it.evidenceCropUrl;
        }
        return clean;
      });

      // 4. Build revision audit log entry (stored inside the same `koreksi_foto_offline` doc)
      const prevRevList: RevisionLogEntry[] = Array.isArray(existingRec?.revisionHistory)
        ? [...existingRec!.revisionHistory!]
        : Array.isArray(lastSavedSnapshotRef.current?.revisionHistory) &&
            lastSavedSnapshotRef.current?.historyId === historyDocId
          ? [...lastSavedSnapshotRef.current.revisionHistory]
          : [];

      const prevItemsForDiff =
        existingRec?.items ||
        (lastSavedSnapshotRef.current?.historyId === historyDocId
          ? lastSavedSnapshotRef.current.items
          : []);
      const prevScoreForDiff =
        existingRec?.scoreScale100 ??
        (lastSavedSnapshotRef.current?.historyId === historyDocId
          ? lastSavedSnapshotRef.current.scoreScale100
          : finalScore);

      const diffLines = isUpdatingExisting
        ? buildRevisionDiff(prevItemsForDiff, sortedFinalItems, prevScoreForDiff, finalScore)
        : sortedFinalItems
            .filter(
              (it) =>
                it.verifiedByTeacher &&
                it.initialDetectedAnswer &&
                it.initialDetectedAnswer !== it.detectedAnswer
            )
            .map((it) => `No. ${it.number}: AI ${it.initialDetectedAnswer} → Guru ${it.detectedAnswer}`)
            .slice(0, 20);

      if (gradingResult.manualScoreOverridden && !diffLines.some((l) => l.startsWith('Nilai akhir'))) {
        diffLines.push(
          `Penyesuaian nilai akhir manual: ${formatGraderScoreId(gradingResult.computedScoreScale100 ?? finalScore)} → ${formatGraderScoreId(finalScore)}`
        );
      }

      const newRevEntry: RevisionLogEntry = {
        editedAtIso: nowIso,
        editedBy: editorName,
        previousScore: roundScoreMax2(prevScoreForDiff),
        newScore: finalScore,
        action: !isUpdatingExisting
          ? 'simpan_awal'
          : editingHistoryId
            ? 'edit_riwayat'
            : 'perbarui_hasil',
        reason: !isUpdatingExisting
          ? diffLines.length > 0
            ? `Simpan awal (${diffLines.length} penyesuaian guru)`
            : 'Simpan hasil koreksi awal terverifikasi'
          : diffLines.length > 0
            ? `Diperbarui (${diffLines.length} perubahan)`
            : 'Disimpan ulang tanpa perubahan butir',
        changes: diffLines
      };

      const nextRevisionHistory = [...prevRevList, newRevEntry].slice(-40);

      // 5. Save/Update full correction history & audit trail (same doc ID = zero duplicates!)
      await setDoc(
        doc(db, 'koreksi_foto_offline', historyDocId),
        {
          slotKey,
          keyId: activeKeyId || '',
          title: cleanTitle,
          classId: selectedClass,
          subject: effectiveSubject,
          assessmentCategory,
          semester: selectedSemester,
          assessmentDate,
          studentId: targetStudentId,
          studentName: targetStudentName,
          studentAbsen: targetStudentAbsen,
          studentSource: studentInputMode === 'manual' ? 'input_manual' : 'daftar_kelas',
          scoreScale100: finalScore,
          computedScoreScale100: roundScoreMax2(gradingResult.computedScoreScale100 ?? finalScore),
          manualScoreOverridden: Boolean(gradingResult.manualScoreOverridden),
          totalEarnedPoints: roundScoreMax2(gradingResult.totalEarnedPoints),
          totalMaxPoints: roundScoreMax2(gradingResult.totalMaxPoints),
          correctCount: gradingResult.correctCount,
          wrongCount: gradingResult.wrongCount,
          unansweredCount: gradingResult.unansweredCount,
          doubleCount: gradingResult.doubleCount || 0,
          cancelledCount: gradingResult.cancelledCount || 0,
          layoutColumns: gradingResult.layoutColumns || 1,
          totalQuestions: gradingResult.totalQuestions,
          qualityStatus: gradingResult.qualityStatus,
          originalPhotoUrl,
          items: serializedItems,
          revisionHistory: nextRevisionHistory,
          verifiedBy: editorName,
          approvedAtIso: nowIso,
          gradedBy: existingRec?.gradedBy || editorName,
          gradedAtIso: existingRec?.gradedAtIso || nowIso,
          updatedAtIso: nowIso,
          updatedAt: serverTimestamp(),
          ...(isUpdatingExisting ? {} : { createdAt: serverTimestamp() })
        },
        { merge: true }
      );

      // 6. Sync strictly to `grades/{studentId}` on the selected Semester (1 or 2) WITHOUT duplicates!
      const gradeRef = doc(db, 'grades', targetStudentId);
      const gradeSnap = await getDoc(gradeRef);
      const existingData = gradeSnap.exists() ? gradeSnap.data() : {};
      const semesterGrades = { ...extractSemesterGrades(existingData, selectedSemester) };
      const currentSubj = semesterGrades[effectiveSubject];
      const existingMeta: OfflineAssessmentMetaEntry[] = Array.isArray(existingData.offlineAssessmentsMeta)
        ? existingData.offlineAssessmentsMeta
        : [];

      const { updatedSubj, updatedMeta, wasUpdated } = upsertSubjectGradeNoDuplicate(
        currentSubj,
        existingMeta,
        {
          historyId: historyDocId,
          slotKey,
          semester: selectedSemester,
          subject: effectiveSubject,
          category: assessmentCategory,
          title: cleanTitle,
          assessmentDate,
          score: finalScore,
          nowIso
        }
      );

      const nextSemesterMap = {
        ...semesterGrades,
        [effectiveSubject]: updatedSubj
      };
      const semWriteFields = buildSemesterGradeWriteFields(
        existingData,
        selectedSemester,
        nextSemesterMap
      );

      await setDoc(
        gradeRef,
        {
          studentId: targetStudentId,
          studentName: targetStudentName,
          classId: selectedClass,
          ...semWriteFields,
          offlineAssessmentsMeta: updatedMeta,
          academicYearId: existingData.academicYearId || 'active',
          lastUpdatedSemester: selectedSemester,
          lastUpdatedFromOfflineGrader: serverTimestamp()
        },
        { merge: true }
      );

      if (userData) {
        await logActivity(
          userData.name,
          userData.assigned_class || 'Admin',
          `${isUpdatingExisting || wasUpdated ? 'Memperbarui' : 'Menyimpan'} hasil koreksi foto (${CATEGORY_LABELS[assessmentCategory]}) "${cleanTitle}" tgl ${assessmentDate} untuk ${targetStudentName} (${effectiveSubject}: ${formatGraderScoreId(finalScore)})`
        );
      }

      // Pastikan kunci jawaban mapel ini ikut tersimpan agar siswa berikutnya langsung pakai kunci yang sama
      if (keyDirtyRef.current || !activeKeyId) {
        persistActiveAnswerKey(true).catch(() => {});
      }

      setEditingHistoryId(historyDocId);
      setEditingOriginalPhotoUrl(originalPhotoUrl);
      lastSavedSnapshotRef.current = {
        historyId: historyDocId,
        scoreScale100: finalScore,
        items: sortedFinalItems,
        revisionHistory: nextRevisionHistory
      };
      setGradeJustSavedForStudent(targetStudentId);

      showToast(
        isUpdatingExisting || wasUpdated
          ? `Nilai ${targetStudentName} berhasil diperbarui menjadi ${formatGraderScoreId(finalScore)} pada ${CATEGORY_LABELS[assessmentCategory]} ${effectiveSubject} (Semester ${selectedSemester}, otomatis masuk Input Nilai & Rapor).`
          : `Nilai ${targetStudentName} (${formatGraderScoreId(finalScore)}) berhasil disimpan ke ${CATEGORY_LABELS[assessmentCategory]} ${effectiveSubject} (Semester ${selectedSemester}, otomatis masuk Input Nilai & Rapor).`,
        'success'
      );
    } catch (err: any) {
      console.error('Save grade error:', err);
      showToast(
        'Hasil koreksi gagal disimpan: ' +
          extractReadableErrorMessage(err, 'Silakan coba lagi.'),
        'error'
      );
    } finally {
      setSavingGrade(false);
    }
  };

  const handleNextStudent = () => {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    activeRunIdRef.current += 1;
    mappingReqIdRef.current += 1;
    aiImageCacheRef.current = null;
    setSelectedFile(null);
    setPreviewUrl('');
    setRawOriginalPhotoUrl('');
    setOrientedPhotoDataUrl('');
    setMappedSheet(null);
    setCustomCropBounds(null);
    setShowCropAdjuster(false);
    setPreviewTab('rectified');
    setLastImageEnhanced(false);
    setRotationDeg(0);
    setGradingResult(null);
    setLocalScanBanner('');
    setIsRechecking(false);
    setRecheckStatusText('');
    setRecheckingNumber(null);
    setResultFilter('all');
    setManualScoreOverride('');
    setEditingScoreInline(false);
    setEditingHistoryId('');
    setEditingOriginalPhotoUrl('');
    lastSavedSnapshotRef.current = null;
    setPhotoRejection(null);
    setTeacherApprovedFinal(false);
    setGradeJustSavedForStudent('');

    let nextName = '';
    if (studentInputMode === 'manual') {
      setManualStudentName('');
      setManualStudentAbsen('');
    } else if (students.length > 0) {
      const currentIdx = students.findIndex((s) => s.id === selectedStudentId);
      const nextUngraded =
        students.find((s, idx) => idx > currentIdx && !gradedStudentIdsForCurrentTitle.has(s.id)) ||
        students.find((s, idx) => idx !== currentIdx && !gradedStudentIdsForCurrentTitle.has(s.id));
      if (nextUngraded) {
        setSelectedStudentId(nextUngraded.id);
        nextName = nextUngraded.name;
      } else if (currentIdx >= 0 && currentIdx + 1 < students.length) {
        setSelectedStudentId(students[currentIdx + 1].id);
        nextName = students[currentIdx + 1].name;
      }
    }

    // Ringkas panel kunci secara otomatis agar di HP guru langsung fokus ke pilih siswa & foto
    setIsKeyCollapsed(true);
    showToast(
      nextName
        ? `Siap koreksi ${nextName} — kunci ${effectiveSubject} (${answerKey.length} soal) tetap aktif.`
        : `Siap untuk siswa berikutnya — kunci ${effectiveSubject} (${answerKey.length} soal) tetap aktif.`,
      'success'
    );
  };

  const handleExportHistoryPDF = () => {
    if (historyRecords.length === 0) {
      showToast('Belum ada data hasil koreksi offline untuk dicetak.', 'error');
      return;
    }
    const pdf = new jsPDF('portrait', 'mm', 'a4');
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(13);
    pdf.text('REKAP HASIL KOREKSI FOTO LEMBAR JAWABAN OFFLINE', 105, 15, { align: 'center' });
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(9.5);
    pdf.text(`Kelas: ${selectedClass}  •  Total Data: ${historyRecords.length} Penilaian`, 105, 21, {
      align: 'center'
    });

    autoTable(pdf, {
      startY: 27,
      head: [['No', 'Tanggal', 'Nama Siswa', 'Mapel & Kategori', 'Benar / Soal', 'Nilai']],
      body: historyRecords.map((r, i) => [
        String(i + 1),
        r.assessmentDate || (r.gradedAtIso ? r.gradedAtIso.slice(0, 10) : '-'),
        r.studentName,
        `${r.title}\n${r.subject} (${CATEGORY_LABELS[r.assessmentCategory] || r.assessmentCategory})`,
        `${r.correctCount} / ${r.totalQuestions}`,
        formatGraderScoreId(r.scoreScale100)
      ]),
      theme: 'grid',
      headStyles: { fillColor: [67, 56, 202] },
      styles: { fontSize: 8.5, valign: 'middle' },
      columnStyles: {
        0: { cellWidth: 10, halign: 'center' },
        1: { cellWidth: 24, halign: 'center' },
        4: { cellWidth: 24, halign: 'center' },
        5: { cellWidth: 18, halign: 'center', fontStyle: 'bold' }
      }
    });

    pdf.save(`Rekap_Koreksi_Foto_${selectedClass.replace(/\s+/g, '_')}.pdf`);
    showToast('Rekap PDF hasil koreksi berhasil diunduh.', 'success');
  };

  const handleDeleteHistory = async (id: string) => {
    try {
      await deleteDoc(doc(db, 'koreksi_foto_offline', id));
      if (editingHistoryId === id) {
        setEditingHistoryId('');
        setEditingOriginalPhotoUrl('');
        lastSavedSnapshotRef.current = null;
      }
      showToast('Riwayat koreksi dihapus.', 'success');
    } catch {
      showToast('Gagal menghapus riwayat.', 'error');
    }
  };

  const renderDetectionBadge = (item: GradedItem) => {
    const status = resolveDisplayAnswerStatus(item);
    if (status === 'PERLU VERIFIKASI') {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-100 dark:bg-amber-950/70 text-amber-800 dark:text-amber-300 text-[10px] font-extrabold tracking-wide">
          <AlertCircle className="w-3 h-3 shrink-0" />
          PERLU VERIFIKASI
        </span>
      );
    }
    if (status === 'GANDA') {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-rose-100 dark:bg-rose-950/70 text-rose-700 dark:text-rose-300 text-[10px] font-extrabold tracking-wide">
          <AlertTriangle className="w-3 h-3 shrink-0" />
          GANDA
        </span>
      );
    }
    if (status === 'DIBATALKAN') {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-indigo-100 dark:bg-indigo-950/70 text-indigo-700 dark:text-indigo-300 text-[10px] font-extrabold tracking-wide">
          <RotateCw className="w-3 h-3 shrink-0" />
          DIBATALKAN
        </span>
      );
    }
    if (status === 'KOSONG') {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-200/80 dark:bg-slate-800 text-slate-700 dark:text-slate-300 text-[10px] font-extrabold tracking-wide">
          KOSONG
        </span>
      );
    }
    if (status === 'BENAR') {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-100 dark:bg-emerald-950/70 text-emerald-700 dark:text-emerald-300 text-[10px] font-extrabold tracking-wide">
          <Check className="w-3 h-3 shrink-0" />
          BENAR
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800 text-[10px] font-extrabold tracking-wide">
        <X className="w-3 h-3 shrink-0" />
        SALAH
      </span>
    );
  };

  return (
    <div className="space-y-6 pb-12">
      {/* Toast Notification */}
      {toast && (
        <div className="fixed bottom-6 right-6 z-50 animate-in slide-in-from-bottom-5 max-w-md">
          <div
            className={`flex items-start gap-2.5 px-4 py-3 rounded-2xl shadow-xl border text-sm font-semibold ${
              toast.type === 'success'
                ? 'bg-emerald-600 text-white border-emerald-500'
                : 'bg-rose-600 text-white border-rose-500'
            }`}
          >
            {toast.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
            ) : (
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            )}
            <span>{toast.message}</span>
          </div>
        </div>
      )}

      {/* Header & Alur Ringkas */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl p-5 sm:p-6 border border-slate-200/80 dark:border-slate-800 shadow-2xs space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="w-11 h-11 rounded-xl bg-indigo-600 text-white flex items-center justify-center shrink-0">
              <Camera className="w-5 h-5" />
            </div>
            <div>
              <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
                Koreksi Soal Otomatis Berbasis Foto AI
              </h1>
              <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-400">
                Terintegrasi langsung ke sistem penilaian (Tugas, UH, UTS, UAS). Identitas siswa ditentukan guru agar nilai tidak pernah tertukar.
              </p>
            </div>
          </div>

          <div className="text-xs text-slate-600 dark:text-slate-300 bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 rounded-xl px-3.5 py-2.5 flex items-center gap-2 shrink-0">
            <ShieldCheck className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
            <span>Anti-Menebak & Wajib Verifikasi Guru untuk Jawaban Ganda/Ragu</span>
          </div>
        </div>

        {/* 7-Step Flow Bar */}
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2 pt-2 border-t border-slate-100 dark:border-slate-800 text-[11px] font-semibold">
          {[
            { num: 1, label: 'Pilih Kelas', done: Boolean(selectedClass) },
            { num: 2, label: 'Nama Siswa', done: Boolean(resolvedStudentName) },
            { num: 3, label: 'Mapel & Jenis', done: Boolean(effectiveSubject && assessmentDate) },
            { num: 4, label: 'Kunci Jawaban', done: isAnswerKeyComplete },
            { num: 5, label: 'Unggah Foto', done: Boolean(selectedFile && !photoRejection) },
            { num: 6, label: 'Verifikasi Guru', done: Boolean(gradingResult && unverifiedItems.length === 0) },
            { num: 7, label: 'Simpan Nilai', done: false }
          ].map((step) => (
            <div
              key={step.num}
              className={`px-2.5 py-2 rounded-xl border flex items-center gap-2 ${
                step.done
                  ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300'
                  : 'bg-slate-50 dark:bg-slate-800/50 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
              }`}
            >
              <span
                className={`w-5 h-5 rounded-md text-[10px] font-bold flex items-center justify-center shrink-0 tabular-nums ${
                  step.done ? 'bg-emerald-600 text-white' : 'bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-200'
                }`}
              >
                {step.done ? <Check className="w-3 h-3" /> : step.num}
              </span>
              <span className="truncate">{step.label}</span>
            </div>
          ))}
        </div>
      </div>

      {/* Main 2-Column Workbench */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* LEFT COLUMN (5 cols): TAHAP 1 (IDENTITAS & JENIS PENILAIAN) + TAHAP 2 (KUNCI JAWABAN) */}
        <div className="xl:col-span-5 space-y-6">
          {/* TAHAP 1: IDENTITAS & JENIS PENILAIAN */}
          <section className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-2xs overflow-hidden">
            <div className="p-4 sm:p-5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2 bg-slate-50/70 dark:bg-slate-800/40">
              <div className="flex items-center gap-2.5">
                <span className="w-6 h-6 rounded-lg bg-indigo-600 text-white text-xs font-bold flex items-center justify-center tabular-nums">
                  1
                </span>
                <div>
                  <h2 className="text-sm font-bold text-slate-900 dark:text-white">Identitas & Jenis Penilaian</h2>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Wajib diisi lengkap sebelum mengunggah foto
                  </p>
                </div>
              </div>
              <UserCheck className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
            </div>

            <div className="p-4 sm:p-5 space-y-4">
              {/* Kelas & Tanggal Penilaian */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    Kelas / Rombel <span className="text-rose-500">*</span>
                  </label>
                  <select
                    value={selectedClass}
                    onChange={(e) => {
                      classManuallySelectedRef.current = true;
                      setSelectedClass(e.target.value);
                    }}
                    className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-bold text-slate-800 dark:text-white outline-none focus:ring-2 focus:ring-indigo-500"
                  >
                    {classSelectOptions.map((c) => (
                      <option key={c} value={c}>
                        {c}
                        {!isAdmin && userData?.assigned_class === c ? ' (Kelas Wali)' : ''}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    Tanggal Penilaian <span className="text-rose-500">*</span>
                  </label>
                  <div className="relative">
                    <Calendar className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="date"
                      value={assessmentDate}
                      onChange={(e) => setAssessmentDate(e.target.value)}
                      className="w-full pl-8 pr-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-bold text-slate-800 dark:text-white outline-none focus:ring-2 focus:ring-indigo-500 tabular-nums"
                    />
                  </div>
                </div>
              </div>

              {/* Nama Siswa (Pilih dari Daftar Kelas atau Ketik Manual) */}
              <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="text-xs font-bold text-slate-800 dark:text-white">
                    Nama Siswa <span className="text-rose-500">*</span>
                  </label>
                  <div className="inline-flex rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 p-0.5 text-[11px] font-bold">
                    <button
                      type="button"
                      onClick={() => {
                        setStudentInputMode('roster');
                        setGradingResult(null);
                      }}
                      className={`px-2.5 py-1 rounded-md transition-colors cursor-pointer ${
                        studentInputMode === 'roster'
                          ? 'bg-indigo-600 text-white'
                          : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                      }`}
                    >
                      Daftar Kelas
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setStudentInputMode('manual');
                        setGradingResult(null);
                      }}
                      className={`px-2.5 py-1 rounded-md transition-colors cursor-pointer ${
                        studentInputMode === 'manual'
                          ? 'bg-indigo-600 text-white'
                          : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                      }`}
                    >
                      Input Manual
                    </button>
                  </div>
                </div>

                {studentInputMode === 'roster' ? (
                  <select
                    value={selectedStudentId}
                    onChange={(e) => {
                      setSelectedStudentId(e.target.value);
                      if (gradeJustSavedForStudent) {
                        if (previewUrl) URL.revokeObjectURL(previewUrl);
                        setSelectedFile(null);
                        setPreviewUrl('');
                        setOrientedPhotoDataUrl('');
                        setRotationDeg(0);
                        setPhotoRejection(null);
                        setGradeJustSavedForStudent('');
                      }
                      setGradingResult(null);
                      setTeacherApprovedFinal(false);
                    }}
                    className="w-full px-3 py-2.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-bold text-slate-800 dark:text-white outline-none focus:ring-2 focus:ring-indigo-500"
                  >
                    {students.length === 0 ? (
                      <option value="">Belum ada siswa di {selectedClass} — gunakan Input Manual</option>
                    ) : (
                      students.map((s, idx) => {
                        const isDone = gradedStudentIdsForCurrentTitle.has(s.id);
                        return (
                          <option key={s.id} value={s.id}>
                            No. {idx + 1} — {s.name}{' '}
                            {isDone ? '(Sudah Dinilai)' : ''}
                          </option>
                        );
                      })
                    )}
                  </select>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                    <div className="sm:col-span-9">
                      <input
                        type="text"
                        value={manualStudentName}
                        onChange={(e) => setManualStudentName(e.target.value)}
                        placeholder="Ketik nama lengkap siswa..."
                        className="w-full px-3 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-bold text-slate-800 dark:text-white outline-none focus:ring-2 focus:ring-indigo-500"
                      />
                    </div>
                    <div className="sm:col-span-3">
                      <input
                        type="text"
                        value={manualStudentAbsen}
                        onChange={(e) => setManualStudentAbsen(e.target.value)}
                        placeholder="No. Absen"
                        className="w-full px-3 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-semibold text-slate-800 dark:text-white outline-none focus:ring-2 focus:ring-indigo-500"
                      />
                    </div>
                    <p className="sm:col-span-12 text-[11px] text-slate-500 dark:text-slate-400">
                      Jika nama manual belum ada di daftar {selectedClass}, sistem akan otomatis mendaftarkannya saat nilai disimpan.
                    </p>
                  </div>
                )}

                <p className="text-[11px] text-indigo-700 dark:text-indigo-300 font-medium">
                  Identitas siswa dikunci dari pilihan guru di atas (tidak dibaca dari foto) agar nilai tidak pernah tertukar.
                </p>
              </div>

              {/* Mata Pelajaran & Judul */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    Mata Pelajaran <span className="text-rose-500">*</span>
                  </label>
                  <select
                    value={selectedSubject}
                    onChange={(e) => setSelectedSubject(e.target.value)}
                    className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-bold text-slate-800 dark:text-white outline-none focus:ring-2 focus:ring-indigo-500"
                  >
                    {subjects.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                    <option value="__custom__">Mapel Lainnya (Ketik Manual)</option>
                  </select>
                  {selectedSubject === '__custom__' && (
                    <input
                      type="text"
                      value={customSubject}
                      onChange={(e) => setCustomSubject(e.target.value)}
                      placeholder="Tulis nama mata pelajaran..."
                      className="mt-2 w-full px-3 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-semibold text-slate-800 dark:text-white outline-none focus:ring-2 focus:ring-indigo-500"
                    />
                  )}
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    Judul / Keterangan Soal
                  </label>
                  <input
                    type="text"
                    value={examTitle}
                    onChange={(e) => setExamTitle(e.target.value)}
                    placeholder="Contoh: UH 1 Bab Pecahan"
                    className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-semibold text-slate-800 dark:text-white outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                </div>
              </div>

              {/* Jenis Penilaian & Semester */}
              <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
                <div className="lg:col-span-2">
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1.5">
                    Jenis Penilaian (Target Kolom Input Nilai) <span className="text-rose-500">*</span>
                  </label>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    {CATEGORY_OPTIONS.map((opt) => {
                      const active = assessmentCategory === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          onClick={() => setAssessmentCategory(opt.value)}
                          className={`p-2.5 rounded-xl border text-left transition-all cursor-pointer ${
                            active
                              ? 'bg-indigo-600 text-white border-indigo-600 shadow-sm'
                              : 'bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:border-indigo-400'
                          }`}
                        >
                          <div className="text-xs font-extrabold">{opt.shortLabel}</div>
                          <div
                            className={`text-[10px] mt-0.5 leading-tight ${
                              active ? 'text-indigo-100' : 'text-slate-500 dark:text-slate-400'
                            }`}
                          >
                            {opt.value === 'ulanganHarian'
                              ? 'Ulangan Harian'
                              : opt.value === 'pts'
                                ? 'Tengah Sem.'
                                : opt.value === 'pas'
                                  ? 'Akhir Sem.'
                                  : 'Tugas Harian'}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1.5">
                    Semester Rapor <span className="text-rose-500">*</span>
                  </label>
                  <div className="grid grid-cols-2 gap-2">
                    {([
                      { id: '1' as GradeSemester, label: 'Sem 1', sub: 'Ganjil' },
                      { id: '2' as GradeSemester, label: 'Sem 2', sub: 'Genap' }
                    ]).map((semOpt) => {
                      const active = selectedSemester === semOpt.id;
                      return (
                        <button
                          key={semOpt.id}
                          type="button"
                          onClick={() => setSelectedSemester(semOpt.id)}
                          className={`p-2.5 rounded-xl border text-left transition-all cursor-pointer ${
                            active
                              ? 'bg-emerald-600 text-white border-emerald-600 shadow-sm'
                              : 'bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:border-emerald-400'
                          }`}
                        >
                          <div className="text-xs font-extrabold">{semOpt.label}</div>
                          <div
                            className={`text-[10px] mt-0.5 leading-tight ${
                              active ? 'text-emerald-100' : 'text-slate-500 dark:text-slate-400'
                            }`}
                          >
                            {semOpt.sub}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            </div>
          </section>

          {/* TAHAP 2: KUNCI JAWABAN GURU */}
          <section className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-2xs overflow-hidden">
            <div className="p-4 sm:p-5 border-b border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 bg-slate-50/70 dark:bg-slate-800/40">
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="w-6 h-6 rounded-lg bg-indigo-600 text-white text-xs font-bold flex items-center justify-center tabular-nums shrink-0">
                  2
                </span>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <h2 className="text-sm font-bold text-slate-900 dark:text-white">Kunci Jawaban Guru</h2>
                    {keyAutoSaveState === 'saving' && (
                      <span className="text-[10px] font-semibold text-amber-600 dark:text-amber-400">
                        • Menyimpan...
                      </span>
                    )}
                    {keyAutoSaveState === 'saved' && (
                      <span className="text-[10px] font-semibold text-emerald-600 dark:text-emerald-400 inline-flex items-center gap-0.5">
                        <CheckCircle2 className="w-3 h-3" />
                        Tersimpan otomatis
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                    Cukup isi 1× per mapel — otomatis dipakai saat ganti siswa
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => setIsKeyCollapsed((prev) => !prev)}
                  className="px-2.5 py-1.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold flex items-center gap-1 cursor-pointer"
                >
                  {isKeyCollapsed ? (
                    <>
                      <ChevronDown className="w-3.5 h-3.5" />
                      <span>Ubah Kunci</span>
                    </>
                  ) : (
                    <>
                      <ChevronUp className="w-3.5 h-3.5" />
                      <span>Ringkas</span>
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={handleSaveKeyTemplate}
                  disabled={savingKey}
                  className="px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer"
                >
                  {savingKey ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                  <span>{activeKeyId ? 'Simpan' : 'Simpan'}</span>
                </button>
              </div>
            </div>

            {isKeyCollapsed ? (
              <div className="p-4 flex flex-wrap items-center justify-between gap-2 bg-emerald-50/60 dark:bg-emerald-950/20">
                <div className="flex items-center gap-2 min-w-0">
                  <Lock className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                  <p className="text-xs text-slate-700 dark:text-slate-200">
                    Kunci aktif <strong>{effectiveSubject || 'Mapel'}</strong> (
                    {CATEGORY_OPTIONS.find((c) => c.value === assessmentCategory)?.shortLabel}) •{' '}
                    <strong className="tabular-nums">{answerKey.length} soal</strong> •{' '}
                    <span className="tabular-nums">{totalKeyPoints} poin</span> — tetap dipakai untuk siswa berikutnya.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setIsKeyCollapsed(false)}
                  className="text-xs font-bold text-indigo-600 dark:text-indigo-400 hover:underline shrink-0 cursor-pointer"
                >
                  Lihat / Edit
                </button>
              </div>
            ) : (
            <div className="p-4 sm:p-5 space-y-4">
              {savedKeys.length > 0 && (
                <div className="space-y-1.5">
                  <label className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 block">
                    Kunci Tersimpan ({selectedClass})
                  </label>
                  <div className="flex flex-wrap gap-1.5">
                    {savedKeys.map((k) => {
                      const catShort =
                        CATEGORY_OPTIONS.find((c) => c.value === k.assessmentCategory)?.shortLabel || 'UH';
                      return (
                        <div
                          key={k.id}
                          className={`inline-flex items-center rounded-xl border text-xs transition-colors ${
                            activeKeyId === k.id
                              ? 'bg-indigo-50 dark:bg-indigo-950/60 border-indigo-400 dark:border-indigo-700 text-indigo-700 dark:text-indigo-300 font-bold'
                              : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200'
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => handleLoadSavedKey(k)}
                            className="px-2.5 py-1.5 flex items-center gap-1.5 cursor-pointer"
                          >
                            <KeyRound className="w-3 h-3 shrink-0" />
                            <span>
                              {k.subject} • {catShort} ({k.items?.length || 0} soal)
                            </span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteSavedKey(k.id)}
                            className="pr-2 pl-1 py-1.5 text-slate-400 hover:text-rose-500 cursor-pointer"
                            title="Hapus kunci tersimpan"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        </div>
                      );
                    })}
                    {activeKeyId && (
                      <button
                        type="button"
                        onClick={() => {
                          setActiveKeyId('');
                          setKeyAutoSaveState('idle');
                          keyDirtyRef.current = false;
                          setExamTitle('Penilaian Offline Baru');
                        }}
                        className="px-2.5 py-1.5 rounded-xl border border-dashed border-slate-300 dark:border-slate-700 text-xs text-slate-500 hover:text-indigo-600 cursor-pointer"
                      >
                        + Kunci Baru
                      </button>
                    )}
                  </div>
                </div>
              )}

              {/* Quick Generator & Bulk Paste */}
              <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/80 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-bold text-slate-700 dark:text-slate-200">
                    Isi Cepat Kunci Pilihan Ganda (A–E)
                  </span>
                  <div className="flex items-center gap-1.5">
                    <span className="text-[11px] text-slate-500 dark:text-slate-400">Jumlah:</span>
                    <input
                      type="text"
                      inputMode="numeric"
                      pattern="[0-9]*"
                      aria-label="Jumlah soal pilihan ganda (1 sampai 100)"
                      placeholder="1-100"
                      value={quickMcqCount}
                      onFocus={(e) => e.currentTarget.select()}
                      onChange={(e) => {
                        const digitsOnly = e.target.value.replace(/[^0-9]/g, '').slice(0, 3);
                        setQuickMcqCount(digitsOnly);
                      }}
                      onBlur={() => {
                        const parsed = parseInt(quickMcqCount, 10);
                        if (!Number.isFinite(parsed) || parsed < 1) {
                          setQuickMcqCount(String(answerKey.length || 10));
                        } else if (parsed > 100) {
                          setQuickMcqCount('100');
                        } else {
                          setQuickMcqCount(String(parsed));
                        }
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          handleGenerateMcqTemplate(quickMcqCount);
                        }
                      }}
                      className="w-16 px-2 py-1 text-center text-xs font-bold bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-800 dark:text-white tabular-nums outline-none focus:ring-2 focus:ring-indigo-500"
                    />
                    <button
                      type="button"
                      onClick={() => handleGenerateMcqTemplate(quickMcqCount)}
                      className="px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[11px] font-bold text-indigo-600 dark:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-950/60 cursor-pointer"
                    >
                      Buat Grid
                    </button>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] text-slate-500 dark:text-slate-400 mr-0.5">Cepat:</span>
                  {[5, 10, 15, 20, 25, 30, 35, 40, 50].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => handleGenerateMcqTemplate(preset)}
                      className={`px-2 py-0.5 rounded-md text-[11px] font-semibold border transition-colors cursor-pointer tabular-nums ${
                        answerKey.length === preset && answerKey.every((k) => k.type === 'multiple_choice')
                          ? 'bg-indigo-600 border-indigo-600 text-white'
                          : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:border-indigo-400 hover:text-indigo-600 dark:hover:text-indigo-400'
                      }`}
                    >
                      {preset}
                    </button>
                  ))}
                </div>

                <div className="flex gap-2">
                  <input
                    type="text"
                    value={bulkKeyInput}
                    onChange={(e) => setBulkKeyInput(e.target.value)}
                    placeholder="Tempel cepat: 1.A 2.C 3.B 4.E atau ACBED..."
                    className="flex-1 px-3 py-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg text-xs text-slate-800 dark:text-white outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                  <button
                    type="button"
                    onClick={handleApplyBulkKey}
                    className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold shrink-0 cursor-pointer"
                  >
                    Terapkan
                  </button>
                </div>
              </div>

              <div className="flex items-center justify-between gap-2 text-xs">
                <div className="text-slate-600 dark:text-slate-300 font-medium tabular-nums">
                  Total: <strong className="text-slate-900 dark:text-white">{answerKey.length} soal</strong> • Bobot:{' '}
                  <strong className="text-indigo-600 dark:text-indigo-400">{totalKeyPoints} poin</strong>
                </div>
                <button
                  type="button"
                  onClick={handleNormalizePointsTo100}
                  className="text-[11px] font-bold text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer"
                >
                  Samakan Total = 100
                </button>
              </div>

              {/* Answer Key Grid */}
              <div className="max-h-[360px] overflow-y-auto space-y-2 pr-1">
                {answerKey.map((item, idx) => (
                  <div
                    key={`${item.number}-${idx}`}
                    className="p-2.5 rounded-xl border border-slate-200/90 dark:border-slate-800 bg-white dark:bg-slate-900 flex flex-col gap-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="w-7 h-7 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-bold flex items-center justify-center shrink-0 tabular-nums">
                          {item.number}
                        </span>
                        <select
                          value={item.type}
                          onChange={(e) =>
                            handleUpdateKeyItem(idx, {
                              type: e.target.value as 'multiple_choice' | 'essay',
                              correctAnswer: e.target.value === 'multiple_choice' ? 'A' : ''
                            })
                          }
                          className="px-2 py-1 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[11px] font-semibold text-slate-700 dark:text-slate-200 outline-none"
                        >
                          <option value="multiple_choice">PG</option>
                          <option value="essay">Isian</option>
                        </select>

                        {item.type === 'multiple_choice' && (
                          <div className="flex items-center gap-1">
                            {OPTION_LETTERS.map((letter) => (
                              <button
                                key={letter}
                                type="button"
                                onClick={() => handleUpdateKeyItem(idx, { correctAnswer: letter })}
                                className={`w-7 h-7 rounded-lg text-xs font-bold border transition-colors cursor-pointer ${
                                  item.correctAnswer.toUpperCase() === letter
                                    ? 'bg-emerald-600 text-white border-emerald-600'
                                    : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-700'
                                }`}
                              >
                                {letter}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <input
                          type="number"
                          min={0.5}
                          step={0.5}
                          value={item.points}
                          onChange={(e) => handleUpdateKeyItem(idx, { points: parseFloat(e.target.value) || 1 })}
                          className="w-13 px-1.5 py-1 text-center text-xs font-bold bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-700 dark:text-slate-200 tabular-nums"
                        />
                        <span className="text-[10px] text-slate-400">pt</span>
                        <button
                          type="button"
                          onClick={() => handleRemoveKeyItem(idx)}
                          className="p-1 text-slate-400 hover:text-rose-500 transition-colors cursor-pointer"
                          title="Hapus nomor ini"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    {item.type === 'essay' && (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pl-9">
                        <input
                          type="text"
                          value={item.correctAnswer}
                          onChange={(e) => handleUpdateKeyItem(idx, { correctAnswer: e.target.value })}
                          placeholder="Kunci jawaban isian/uraian..."
                          className="px-2.5 py-1.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-xs text-slate-800 dark:text-white outline-none focus:ring-1 focus:ring-indigo-500"
                        />
                        <input
                          type="text"
                          value={item.notes || ''}
                          onChange={(e) => handleUpdateKeyItem(idx, { notes: e.target.value })}
                          placeholder="Rubrik penilaian (opsional)..."
                          className="px-2.5 py-1.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-xs text-slate-800 dark:text-white outline-none focus:ring-1 focus:ring-indigo-500"
                        />
                      </div>
                    )}
                  </div>
                ))}
              </div>

              <div className="flex items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => handleAddKeyItem('multiple_choice')}
                  className="flex-1 py-2 rounded-xl border border-dashed border-slate-300 dark:border-slate-700 text-xs font-bold text-slate-600 dark:text-slate-300 hover:border-indigo-400 hover:text-indigo-600 flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Tambah PG</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleAddKeyItem('essay')}
                  className="flex-1 py-2 rounded-xl border border-dashed border-slate-300 dark:border-slate-700 text-xs font-bold text-slate-600 dark:text-slate-300 hover:border-indigo-400 hover:text-indigo-600 flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Tambah Isian</span>
                </button>
              </div>
            </div>
            )}
          </section>
        </div>

        {/* RIGHT COLUMN (7 cols): TAHAP 3 (UNGGAH & PEMERIKSAAN FOTO) + TAHAP 4 (HASIL, BUKTI & VERIFIKASI) */}
        <section className="xl:col-span-7 space-y-6">
          {/* TAHAP 3: UNGGAH FOTO & PEMERIKSAAN KUALITAS */}
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-2xs overflow-hidden">
            <div className="p-4 sm:p-5 border-b border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 bg-slate-50/70 dark:bg-slate-800/40">
              <div className="flex items-center gap-2.5">
                <span className="w-6 h-6 rounded-lg bg-indigo-600 text-white text-xs font-bold flex items-center justify-center tabular-nums">
                  3
                </span>
                <div>
                  <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                    Unggah & Pemeriksaan Foto Lembar Jawaban
                  </h2>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Target: <strong>{resolvedStudentName || 'Belum dipilih'}</strong> • {effectiveSubject || 'Mapel'} •{' '}
                    {CATEGORY_LABELS[assessmentCategory]}
                  </p>
                </div>
              </div>

              <div className="text-xs text-slate-500 dark:text-slate-400 font-medium tabular-nums">
                Terkoreksi: <strong className="text-emerald-600 dark:text-emerald-400">{gradedStudentIdsForCurrentTitle.size}</strong> /{' '}
                {students.length} siswa
              </div>
            </div>

            <div className="p-4 sm:p-5 space-y-4">
              {/* Pre-Upload Gate Banner if incomplete */}
              {!isReadyToUpload ? (
                <div className="p-5 rounded-2xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 space-y-2.5">
                  <div className="flex items-center gap-2 text-amber-800 dark:text-amber-300 font-bold text-sm">
                    <Lock className="w-4 h-4 shrink-0" />
                    <span>Unggah Foto Terkunci — Lengkapi Identitas & Kunci Jawaban Terlebih Dahulu</span>
                  </div>
                  <p className="text-xs text-amber-700 dark:text-amber-300/90">
                    Untuk mencegah nilai tertukar atau salah kategori, lengkapi data berikut sebelum mengunggah foto:
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {missingIdentityRequirements.map((req) => (
                      <span
                        key={req}
                        className="px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-amber-300 dark:border-amber-700 text-[11px] font-bold text-amber-800 dark:text-amber-300"
                      >
                        • {req}
                      </span>
                    ))}
                  </div>
                </div>
              ) : (
                <>
                  {/* Photo Guidelines + Upload Buttons */}
                  <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-2.5">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed">
                        <strong>Syarat Foto Layak:</strong> Jelas (tidak buram), tidak terpotong, kertas rata (tidak terlipat), pencahayaan cukup tanpa bayangan/benda menutup, dan diambil tegak lurus dari atas.
                      </p>
                      <div className="flex items-center gap-2 shrink-0">
                        <input
                          ref={fileInputRef}
                          type="file"
                          accept="image/*,application/pdf"
                          onChange={handleFileChosen}
                          className="hidden"
                        />
                        <input
                          ref={cameraInputRef}
                          type="file"
                          accept="image/*"
                          capture="environment"
                          onChange={handleFileChosen}
                          className="hidden"
                        />
                        <button
                          type="button"
                          onClick={openGuidedCamera}
                          className="px-3 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                        >
                          <Camera className="w-3.5 h-3.5" />
                          <span>Kamera Panduan</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => fileInputRef.current?.click()}
                          className="px-3 py-2 rounded-xl bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                        >
                          <Upload className="w-3.5 h-3.5" />
                          <span>Pilih Foto</span>
                        </button>
                      </div>
                    </div>
                    <label className="inline-flex items-center gap-2 text-[11px] text-slate-600 dark:text-slate-300 cursor-pointer select-none pt-1 border-t border-slate-200/70 dark:border-slate-700/70 w-full">
                      <input
                        type="checkbox"
                        checked={enhanceForAi}
                        onChange={(e) => setEnhanceForAi(e.target.checked)}
                        className="w-3.5 h-3.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                      />
                      <SlidersHorizontal className="w-3 h-3 text-indigo-500 shrink-0" />
                      <span>
                        Optimasi kontras ringan otomatis jika foto redup (hanya untuk pembacaan AI; <strong>foto asli tetap utuh</strong>).
                      </span>
                    </label>
                  </div>

                  {/* Photo Rejection Banner */}
                  {photoRejection && (
                    <div className="p-4 sm:p-5 rounded-2xl bg-rose-50 dark:bg-rose-950/50 border border-rose-300 dark:border-rose-800 space-y-3">
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex items-start gap-2.5">
                          <AlertTriangle className="w-5 h-5 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
                          <div>
                            <h3 className="text-sm font-bold text-rose-900 dark:text-rose-200">
                              Foto Tidak Layak — Silakan Ambil / Unggah Foto Ulang
                            </h3>
                            <p className="text-xs font-semibold text-rose-700 dark:text-rose-300 mt-0.5">
                              Status: {QUALITY_LABELS[photoRejection.qualityStatus] || 'Foto Ditolak'}
                            </p>
                          </div>
                        </div>
                      </div>
                      <p className="text-xs text-rose-800 dark:text-rose-200">{photoRejection.qualityFeedback}</p>
                      {photoRejection.qualityIssues.length > 0 && (
                        <ul className="list-disc pl-5 text-xs text-rose-700 dark:text-rose-300 space-y-1">
                          {photoRejection.qualityIssues.map((issue, idx) => (
                            <li key={idx}>{issue}</li>
                          ))}
                        </ul>
                      )}
                      <div className="flex flex-wrap gap-2 pt-1">
                        <button
                          type="button"
                          onClick={openGuidedCamera}
                          className="px-3.5 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                        >
                          <Camera className="w-3.5 h-3.5" />
                          <span>Foto Ulang via Kamera</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => fileInputRef.current?.click()}
                          className="px-3.5 py-2 rounded-xl bg-white dark:bg-slate-900 border border-rose-300 dark:border-rose-700 text-rose-700 dark:text-rose-300 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                        >
                          <Upload className="w-3.5 h-3.5" />
                          <span>Unggah Foto Pengganti</span>
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Dropzone or Photo Preview */}
                  {!selectedFile ? (
                    <div
                      onClick={() => fileInputRef.current?.click()}
                      className="border-2 border-dashed border-slate-300 dark:border-slate-700 rounded-2xl p-8 text-center hover:border-indigo-400 dark:hover:border-indigo-600 transition-colors cursor-pointer bg-slate-50/50 dark:bg-slate-800/30"
                    >
                      <Upload className="w-8 h-8 text-slate-400 mx-auto mb-2.5" />
                      <p className="text-sm font-bold text-slate-700 dark:text-slate-200">
                        Klik di sini untuk mengunggah foto lembar jawaban {resolvedStudentName}
                      </p>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                        Mendukung pilihan ganda A–E tanda silang (X) atau lingkaran, pembatalan coret / tanda (=), serta jawaban isian.
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {selectedFile.type !== 'application/pdf' && (
                        <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700">
                          <div className="inline-flex items-center gap-1 bg-white dark:bg-slate-900 p-1 rounded-lg border border-slate-200 dark:border-slate-700">
                            <button
                              type="button"
                              onClick={() => setPreviewTab('rectified')}
                              className={`px-2.5 py-1 rounded-md text-[11px] font-bold transition-colors cursor-pointer ${
                                previewTab === 'rectified'
                                  ? 'bg-indigo-600 text-white'
                                  : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                              }`}
                            >
                              Area PG Diluruskan
                            </button>
                            <button
                              type="button"
                              onClick={() => setPreviewTab('original')}
                              className={`px-2.5 py-1 rounded-md text-[11px] font-bold transition-colors cursor-pointer ${
                                previewTab === 'original'
                                  ? 'bg-indigo-600 text-white'
                                  : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                              }`}
                            >
                              Foto Asli
                            </button>
                          </div>

                          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                            {isPreparingSheet ? (
                              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 font-semibold">
                                <Loader2 className="w-3 h-3 animate-spin" />
                                Mendeteksi sudut &amp; meluruskan tabel...
                              </span>
                            ) : mappedSheet ? (
                              <>
                                <span
                                  className={`px-2 py-0.5 rounded-md font-semibold border ${
                                    mappedSheet.gridDetected
                                      ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                                      : 'bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800'
                                  }`}
                                >
                                  {mappedSheet.gridDetected
                                    ? `Tabel PG: ${mappedSheet.tableCount} blok • ${mappedSheet.rowCount} baris`
                                    : 'Area PG dipetakan manual'}
                                </span>
                                {(mappedSheet.quality.isTooDark ||
                                  mappedSheet.quality.isBlurry ||
                                  mappedSheet.quality.isClipped ||
                                  mappedSheet.quality.isTilted) ? (
                                  <span className="px-2 py-0.5 rounded-md font-semibold bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-800">
                                    {mappedSheet.quality.qualitySummary}
                                  </span>
                                ) : (
                                  <span className="px-2 py-0.5 rounded-md font-semibold bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
                                    Siap dikoreksi (miring {mappedSheet.quality.skewAngleDeg.toFixed(1)}°)
                                  </span>
                                )}
                              </>
                            ) : null}
                          </div>
                        </div>
                      )}

                      <div className="relative rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-100 dark:bg-slate-950 overflow-hidden flex items-center justify-center min-h-[260px] max-h-[400px]">
                        {selectedFile.type === 'application/pdf' ? (
                          <div className="p-6 text-center">
                            <BookOpen className="w-10 h-10 text-indigo-600 mx-auto mb-2" />
                            <p className="text-sm font-bold text-slate-800 dark:text-white">{selectedFile.name}</p>
                            <p className="text-xs text-slate-500 mt-1">Dokumen PDF siap diperiksa</p>
                          </div>
                        ) : (
                          (() => {
                            const activePreviewSrc =
                              previewTab === 'rectified' && mappedSheet?.rectifiedMcqDataUrl
                                ? mappedSheet.rectifiedMcqDataUrl
                                : rawOriginalPhotoUrl || previewUrl;
                            const activePreviewRot =
                              previewTab === 'rectified' && mappedSheet?.rectifiedMcqDataUrl ? 0 : rotationDeg;
                            const activePreviewTitle =
                              previewTab === 'rectified' && mappedSheet?.rectifiedMcqDataUrl
                                ? `Area Pilihan Ganda Diluruskan — ${resolvedStudentName}`
                                : `Foto Asli Lembar Jawaban — ${resolvedStudentName}`;
                            return (
                              <img
                                src={activePreviewSrc}
                                alt={activePreviewTitle}
                                className="max-h-[380px] w-auto object-contain transition-transform duration-200 cursor-zoom-in"
                                style={activePreviewRot ? { transform: `rotate(${activePreviewRot}deg)` } : undefined}
                                onClick={() =>
                                  setZoomImage({
                                    url: activePreviewSrc,
                                    title: activePreviewTitle,
                                    rotatedDeg: activePreviewRot
                                  })
                                }
                              />
                            );
                          })()
                        )}

                        <div className="absolute top-3 right-3 flex flex-wrap items-center justify-end gap-1.5">
                          {selectedFile.type !== 'application/pdf' && (
                            <>
                              <button
                                type="button"
                                onClick={() => setRotationDeg((prev) => (prev + 90) % 360)}
                                className="p-2 rounded-xl bg-white/95 dark:bg-slate-900/95 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 shadow-sm hover:bg-white cursor-pointer"
                                title="Putar foto 90 derajat"
                              >
                                <RotateCw className="w-4 h-4" />
                              </button>
                              {mappedSheet && (
                                <button
                                  type="button"
                                  onClick={() => setShowCropAdjuster((prev) => !prev)}
                                  className={`px-2.5 py-2 rounded-xl border shadow-sm text-xs font-bold flex items-center gap-1 cursor-pointer ${
                                    showCropAdjuster
                                      ? 'bg-indigo-600 text-white border-indigo-600'
                                      : 'bg-white/95 dark:bg-slate-900/95 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:bg-white'
                                  }`}
                                  title="Atur ulang batas pemotongan area PG"
                                >
                                  <Crop className="w-3.5 h-3.5" />
                                  <span className="hidden sm:inline">Atur Batas</span>
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => {
                                  const activeSrc =
                                    previewTab === 'rectified' && mappedSheet?.rectifiedMcqDataUrl
                                      ? mappedSheet.rectifiedMcqDataUrl
                                      : rawOriginalPhotoUrl || previewUrl;
                                  const activeRot =
                                    previewTab === 'rectified' && mappedSheet?.rectifiedMcqDataUrl ? 0 : rotationDeg;
                                  setZoomImage({
                                    url: activeSrc,
                                    title:
                                      previewTab === 'rectified' && mappedSheet?.rectifiedMcqDataUrl
                                        ? `Perbesar Tabel PG — ${resolvedStudentName}`
                                        : `Foto Asli Lembar Jawaban — ${resolvedStudentName}`,
                                    rotatedDeg: activeRot
                                  });
                                }}
                                className="p-2 rounded-xl bg-white/95 dark:bg-slate-900/95 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 shadow-sm hover:bg-white cursor-pointer"
                                title="Perbesar tabel pilihan ganda"
                              >
                                <ZoomIn className="w-4 h-4" />
                              </button>
                              <button
                                type="button"
                                onClick={openGuidedCamera}
                                className="px-2.5 py-2 rounded-xl bg-white/95 dark:bg-slate-900/95 text-indigo-700 dark:text-indigo-300 border border-slate-200 dark:border-slate-700 shadow-sm hover:bg-white text-xs font-bold flex items-center gap-1 cursor-pointer"
                                title="Ambil ulang foto via kamera panduan"
                              >
                                <Camera className="w-3.5 h-3.5" />
                                <span className="hidden sm:inline">Ambil Ulang</span>
                              </button>
                            </>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              if (previewUrl) URL.revokeObjectURL(previewUrl);
                              setSelectedFile(null);
                              setPreviewUrl('');
                              setRawOriginalPhotoUrl('');
                              setOrientedPhotoDataUrl('');
                              setMappedSheet(null);
                              setCustomCropBounds(null);
                              setShowCropAdjuster(false);
                              aiImageCacheRef.current = null;
                              setGradingResult(null);
                              setLocalScanBanner('');
                              setPhotoRejection(null);
                              setTeacherApprovedFinal(false);
                            }}
                            className="p-2 rounded-xl bg-white/95 dark:bg-slate-900/95 text-rose-600 border border-slate-200 dark:border-slate-700 shadow-sm hover:bg-rose-50 cursor-pointer"
                            title="Hapus foto"
                          >
                            <X className="w-4 h-4" />
                          </button>
                        </div>
                      </div>

                      {/* Pengaturan Batas Pemotongan Area PG */}
                      {showCropAdjuster && mappedSheet && selectedFile.type !== 'application/pdf' && (
                        <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 space-y-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div>
                              <p className="text-xs font-bold text-slate-800 dark:text-white">
                                Sesuaikan Batas Pemotongan Area Pilihan Ganda
                              </p>
                              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                                Geser batas jika bagian nomor 1–10 atau kolom kanan terpotong atau terlalu longgar.
                              </p>
                            </div>
                            <button
                              type="button"
                              onClick={() => {
                                setCustomCropBounds(null);
                                handleUpdateCropBounds(mappedSheet.detectedBounds);
                              }}
                              className="px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[11px] font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-100 flex items-center gap-1 cursor-pointer"
                            >
                              <RotateCcw className="w-3 h-3" />
                              <span>Reset Otomatis</span>
                            </button>
                          </div>
                          {(() => {
                            const activeBounds = customCropBounds || mappedSheet.appliedBounds;
                            const pct = (v: number) => Math.round(v * 100);
                            return (
                              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-[11px]">
                                <label className="space-y-1">
                                  <span className="font-semibold text-slate-600 dark:text-slate-300 flex justify-between">
                                    <span>Atas</span>
                                    <span className="tabular-nums">{pct(activeBounds.top)}%</span>
                                  </span>
                                  <input
                                    type="range"
                                    min={0}
                                    max={60}
                                    value={pct(activeBounds.top)}
                                    onChange={(e) => {
                                      const nextTop = Math.min(Number(e.target.value) / 100, activeBounds.bottom - 0.15);
                                      handleUpdateCropBounds({ ...activeBounds, top: Math.max(0, nextTop) });
                                    }}
                                    className="w-full accent-indigo-600"
                                  />
                                </label>
                                <label className="space-y-1">
                                  <span className="font-semibold text-slate-600 dark:text-slate-300 flex justify-between">
                                    <span>Bawah</span>
                                    <span className="tabular-nums">{pct(activeBounds.bottom)}%</span>
                                  </span>
                                  <input
                                    type="range"
                                    min={25}
                                    max={100}
                                    value={pct(activeBounds.bottom)}
                                    onChange={(e) => {
                                      const nextBottom = Math.max(Number(e.target.value) / 100, activeBounds.top + 0.15);
                                      handleUpdateCropBounds({ ...activeBounds, bottom: Math.min(1, nextBottom) });
                                    }}
                                    className="w-full accent-indigo-600"
                                  />
                                </label>
                                <label className="space-y-1">
                                  <span className="font-semibold text-slate-600 dark:text-slate-300 flex justify-between">
                                    <span>Kiri</span>
                                    <span className="tabular-nums">{pct(activeBounds.left)}%</span>
                                  </span>
                                  <input
                                    type="range"
                                    min={0}
                                    max={45}
                                    value={pct(activeBounds.left)}
                                    onChange={(e) => {
                                      const nextLeft = Math.min(Number(e.target.value) / 100, activeBounds.right - 0.2);
                                      handleUpdateCropBounds({ ...activeBounds, left: Math.max(0, nextLeft) });
                                    }}
                                    className="w-full accent-indigo-600"
                                  />
                                </label>
                                <label className="space-y-1">
                                  <span className="font-semibold text-slate-600 dark:text-slate-300 flex justify-between">
                                    <span>Kanan</span>
                                    <span className="tabular-nums">{pct(activeBounds.right)}%</span>
                                  </span>
                                  <input
                                    type="range"
                                    min={55}
                                    max={100}
                                    value={pct(activeBounds.right)}
                                    onChange={(e) => {
                                      const nextRight = Math.max(Number(e.target.value) / 100, activeBounds.left + 0.2);
                                      handleUpdateCropBounds({ ...activeBounds, right: Math.min(1, nextRight) });
                                    }}
                                    className="w-full accent-indigo-600"
                                  />
                                </label>
                              </div>
                            );
                          })()}
                        </div>
                      )}

                      <button
                        type="button"
                        onClick={handleRunAutoGrade}
                        disabled={isGrading}
                        className="w-full py-3 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white text-sm font-bold flex items-center justify-center gap-2 shadow-sm transition-all cursor-pointer active:scale-[0.99]"
                      >
                        {isGrading ? (
                          <>
                            <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                            <span>{gradingProgress || 'Memeriksa Kualitas Foto & Mendeteksi Jawaban...'}</span>
                          </>
                        ) : (
                          <>
                            <Sparkles className="w-4 h-4" />
                            <span>Periksa Foto & Koreksi Otomatis Sekarang</span>
                          </>
                        )}
                      </button>

                      {gradingError && !isGrading && (
                        <div className="p-3.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/70 text-xs text-rose-900 dark:text-rose-200 space-y-2.5">
                          <div className="flex items-start gap-2">
                            <AlertCircle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
                            <p className="leading-relaxed font-medium">
                              {extractReadableErrorMessage(
                                gradingError.message,
                                'Gagal memproses koreksi foto. Silakan coba lagi.'
                              )}
                            </p>
                          </div>
                          <div className="flex flex-wrap items-center gap-2 pl-6">
                            {gradingError.code === 'AI_CONFIG' && (
                              <button
                                type="button"
                                onClick={handleStartManualPhotoGrading}
                                className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-[11px] flex items-center gap-1 cursor-pointer"
                              >
                                <Edit3 className="w-3.5 h-3.5" />
                                <span>Koreksi Manual Sambil Lihat Foto</span>
                              </button>
                            )}
                            {gradingError.needsReload && (
                              <button
                                type="button"
                                onClick={() => window.location.reload()}
                                className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-bold text-[11px] cursor-pointer"
                              >
                                Muat Ulang Halaman
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={handleRunAutoGrade}
                              className="px-3 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-rose-300 dark:border-rose-700 text-rose-700 dark:text-rose-300 font-bold text-[11px] hover:bg-rose-100/60 cursor-pointer"
                            >
                              Coba Koreksi Ulang
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </>
              )}
            </div>
          </div>

          {/* TAHAP 4: HASIL KOREKSI, POTONGAN FOTO BUKTI & VERIFIKASI GURU */}
          {gradingResult && (
            <div
              ref={resultsSectionRef}
              className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-2xs overflow-hidden"
            >
              <div className="p-4 sm:p-5 border-b border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3 bg-slate-50/70 dark:bg-slate-800/40">
                <div className="flex items-center gap-2.5">
                  <span className="w-6 h-6 rounded-lg bg-indigo-600 text-white text-xs font-bold flex items-center justify-center tabular-nums">
                    4
                  </span>
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                        Hasil Koreksi & Verifikasi: {resolvedStudentName}
                      </h2>
                      {editingHistoryId && (
                        <span className="px-2 py-0.5 rounded-md bg-indigo-100 dark:bg-indigo-950/70 text-indigo-700 dark:text-indigo-300 text-[10px] font-bold">
                          Mode Edit Data Tersimpan
                        </span>
                      )}
                      {lastImageEnhanced && (
                        <span className="px-2 py-0.5 rounded-md bg-slate-200/80 dark:bg-slate-800 text-slate-600 dark:text-slate-300 text-[10px] font-semibold">
                          Kontras AI Dioptimalkan
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      {effectiveSubject} • {CATEGORY_LABELS[assessmentCategory]} • {assessmentDate}
                      {gradingResult.layoutColumns && gradingResult.layoutColumns > 1
                        ? ` • Terdeteksi ${gradingResult.layoutColumns} kolom`
                        : ''}
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {(rawOriginalPhotoUrl || editingOriginalPhotoUrl || orientedPhotoDataUrl || previewUrl) && (
                    <button
                      type="button"
                      onClick={() =>
                        setZoomImage({
                          url: rawOriginalPhotoUrl || editingOriginalPhotoUrl || orientedPhotoDataUrl || previewUrl,
                          title: `Foto Asli Lembar Jawaban — ${resolvedStudentName}`,
                          rotatedDeg: rawOriginalPhotoUrl || editingOriginalPhotoUrl || orientedPhotoDataUrl ? 0 : rotationDeg
                        })
                      }
                      className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-xs font-bold text-slate-700 dark:text-slate-200 flex items-center gap-1.5 cursor-pointer"
                    >
                      <ImageIcon className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                      <span>Foto Asli</span>
                    </button>
                  )}

                  {unverifiedItems.length > 0 && selectedFile && selectedFile.type !== 'application/pdf' && !localScanBanner && (
                    <button
                      type="button"
                      disabled={isRechecking}
                      onClick={() =>
                        handleRecheckItems(
                          unverifiedItems.map((u) => u.number),
                          { isBackground: false, forceOverwriteVerified: true }
                        )
                      }
                      className="px-3 py-2 rounded-xl border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/50 hover:bg-amber-100 disabled:opacity-55 text-xs font-bold text-amber-800 dark:text-amber-200 flex items-center gap-1.5 cursor-pointer"
                      title="Baca ulang khusus nomor yang meragukan saja (tanpa scan ulang seluruh lembar)"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${isRechecking ? 'animate-spin' : ''}`} />
                      <span>Cek Ulang Meragukan ({unverifiedItems.length})</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={handleNextStudent}
                    className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-xs font-bold text-slate-700 dark:text-slate-200 flex items-center gap-1.5 cursor-pointer"
                  >
                    <span>Siswa Berikutnya</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              <div className="p-4 sm:p-5 space-y-4">
                {localScanBanner && (
                  <div className="p-3 rounded-xl bg-indigo-50/80 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-800/70 text-xs text-indigo-900 dark:text-indigo-200 flex items-start gap-2.5">
                    <Sparkles className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0 mt-0.5" />
                    <p className="leading-relaxed font-medium">{localScanBanner}</p>
                  </div>
                )}
                {/* Summary Score Strip (6 tiles incl. Ganda + manual score override) */}
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 tabular-nums">
                  <div className="p-3 rounded-xl bg-indigo-50 dark:bg-indigo-950/50 border border-indigo-200 dark:border-indigo-800 text-center relative">
                    <div className="flex items-center justify-center gap-1">
                      <span className="text-[11px] font-bold text-indigo-600 dark:text-indigo-400">
                        Nilai Akhir
                      </span>
                      <button
                        type="button"
                        onClick={() => setEditingScoreInline((prev) => !prev)}
                        className="p-0.5 rounded text-indigo-500 hover:bg-indigo-100 dark:hover:bg-indigo-900/60 cursor-pointer"
                        title="Ubah nilai akhir secara manual"
                      >
                        <Edit3 className="w-3 h-3" />
                      </button>
                    </div>
                    {editingScoreInline ? (
                      <div className="mt-1 flex items-center justify-center gap-1">
                        <input
                          type="number"
                          min={0}
                          max={100}
                          step={0.01}
                          value={manualScoreOverride === '' ? String(gradingResult.scoreScale100) : manualScoreOverride}
                          onChange={(e) => handleManualScoreOverrideChange(e.target.value)}
                          placeholder={String(gradingResult.computedScoreScale100 ?? gradingResult.scoreScale100)}
                          className="w-16 px-1.5 py-0.5 text-center text-sm font-black rounded-lg bg-white dark:bg-slate-900 border border-indigo-400 text-indigo-700 dark:text-indigo-200 outline-none"
                        />
                        {manualScoreOverride !== '' && (
                          <button
                            type="button"
                            onClick={() => {
                              handleManualScoreOverrideChange('');
                              setEditingScoreInline(false);
                            }}
                            className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-200 cursor-pointer"
                            title="Kembalikan ke rumus otomatis"
                          >
                            Reset
                          </button>
                        )}
                      </div>
                    ) : (
                      <span className="text-2xl font-black text-indigo-700 dark:text-indigo-300 block">
                        {formatGraderScoreId(gradingResult.scoreScale100)}
                      </span>
                    )}
                    <span className="text-[9.5px] text-indigo-600/80 dark:text-indigo-300/80 block mt-0.5">
                      {gradingResult.manualScoreOverridden
                        ? `Manual (rumus: ${formatGraderScoreId(gradingResult.computedScoreScale100)})`
                        : gradingResult.usesEqualWeights
                          ? `${gradingResult.correctCount} ÷ ${gradingResult.totalQuestions} × 100`
                          : `${formatGraderScoreId(gradingResult.totalEarnedPoints)} / ${formatGraderScoreId(gradingResult.totalMaxPoints)} poin`}
                    </span>
                  </div>

                  <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-center">
                    <span className="text-[11px] font-bold text-emerald-600 dark:text-emerald-400 block">Benar</span>
                    <span className="text-xl font-bold text-emerald-700 dark:text-emerald-300">
                      {gradingResult.correctCount}
                    </span>
                    <span className="text-[10px] text-emerald-600/75 dark:text-emerald-400/75 block">
                      dari {gradingResult.totalQuestions} soal
                    </span>
                  </div>

                  <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-center">
                    <span className="text-[11px] font-bold text-rose-600 dark:text-rose-400 block">Salah</span>
                    <span className="text-xl font-bold text-rose-700 dark:text-rose-300">
                      {gradingResult.wrongCount}
                    </span>
                    <span className="text-[10px] text-rose-600/75 dark:text-rose-400/75 block">
                      termasuk ganda
                    </span>
                  </div>

                  <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 text-center">
                    <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400 block">Kosong</span>
                    <span className="text-xl font-bold text-slate-800 dark:text-white">
                      {gradingResult.unansweredCount}
                    </span>
                    <span className="text-[10px] text-slate-400 block">0 poin</span>
                  </div>

                  <div className="p-3 rounded-xl bg-rose-50/70 dark:bg-rose-950/30 border border-rose-200/80 dark:border-rose-800/70 text-center">
                    <span className="text-[11px] font-bold text-rose-600 dark:text-rose-400 block">Ganda</span>
                    <span className="text-xl font-bold text-rose-700 dark:text-rose-300">
                      {gradingResult.doubleCount || 0}
                    </span>
                    <span className="text-[10px] text-rose-500/80 block">
                      ralat: {gradingResult.cancelledCount || 0}
                    </span>
                  </div>

                  <div
                    className={`p-3 rounded-xl border text-center ${
                      unverifiedItems.length > 0
                        ? 'bg-amber-50 dark:bg-amber-950/50 border-amber-300 dark:border-amber-700'
                        : 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800'
                    }`}
                  >
                    <span
                      className={`text-[11px] font-bold block ${
                        unverifiedItems.length > 0
                          ? 'text-amber-700 dark:text-amber-300'
                          : 'text-emerald-600 dark:text-emerald-400'
                      }`}
                    >
                      Perlu Cek
                    </span>
                    <span
                      className={`text-xl font-bold ${
                        unverifiedItems.length > 0
                          ? 'text-amber-800 dark:text-amber-200'
                          : 'text-emerald-700 dark:text-emerald-300'
                      }`}
                    >
                      {unverifiedItems.length}
                    </span>
                    <span className="text-[10px] text-slate-500 dark:text-slate-400 block">
                      {unverifiedItems.length > 0 ? 'wajib cek guru' : 'semua aman'}
                    </span>
                  </div>
                </div>

                {/* Live non-blocking background recheck indicator */}
                {isRechecking && (
                  <div className="p-3 rounded-xl bg-indigo-50 dark:bg-indigo-950/50 border border-indigo-200 dark:border-indigo-800 flex items-center gap-2.5 text-xs font-semibold text-indigo-800 dark:text-indigo-200">
                    <Loader2 className="w-4 h-4 animate-spin shrink-0 text-indigo-600 dark:text-indigo-400" />
                    <span>
                      {recheckStatusText || 'Memverifikasi ulang nomor meragukan...'} Jawaban yang sudah jelas tetap bisa langsung diperiksa atau diedit.
                    </span>
                  </div>
                )}

                {/* Duplicate question number alert */}
                {duplicateQuestionNumbers.length > 0 && (
                  <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-300 dark:border-rose-700 flex items-center gap-2 text-xs font-bold text-rose-800 dark:text-rose-200">
                    <AlertTriangle className="w-4 h-4 shrink-0 text-rose-600" />
                    <span>
                      Nomor soal duplikat terdeteksi: {duplicateQuestionNumbers.map((n) => `No. ${n}`).join(', ')}. Ubah nomor soal pada kolom No agar setiap nomor unik sebelum disimpan.
                    </span>
                  </div>
                )}

                {/* Duplicate-free update notice */}
                {matchingExistingHistory && (
                  <div className="p-3 rounded-xl bg-indigo-50/80 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-800 flex items-start gap-2 text-xs text-indigo-900 dark:text-indigo-200">
                    <History className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0 mt-0.5" />
                    <span>
                      Data penilaian yang sama untuk <strong>{resolvedStudentName}</strong> sudah ada (nilai sebelumnya:{' '}
                      <strong>{formatGraderScoreId(matchingExistingHistory.scoreScale100)}</strong>). Menyimpan sekarang akan{' '}
                      <strong>memperbarui data lama tanpa membuat duplikasi nilai</strong> dan mencatat riwayat perubahan.
                    </span>
                  </div>
                )}

                {/* Quality & Verification Status Banner */}
                {unverifiedItems.length > 0 ? (
                  <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/50 border border-amber-300 dark:border-amber-700 flex items-start gap-2.5 text-xs text-amber-900 dark:text-amber-200">
                    <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                    <div>
                      <p className="font-bold">
                        Perlu Verifikasi Guru ({unverifiedItems.length} soal):{' '}
                        {unverifiedItems.map((u) => `No. ${u.number}`).join(', ')}
                      </p>
                      <p className="text-[11px] mt-0.5 opacity-90">
                        Sistem tidak menebak tanda yang meragukan, coretan pembatalan tidak pasti, atau dua pembacaan yang berbeda. Periksa bukti foto lalu pilih jawaban akhir (A–E, Kosong, atau konfirmasi Ganda) sebelum menyimpan.
                      </p>
                    </div>
                  </div>
                ) : (
                  <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 flex items-center gap-2 text-xs font-semibold text-emerald-800 dark:text-emerald-300">
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                    <span>
                      Seluruh butir jawaban telah diperiksa ({gradingResult.qualityFeedback}). Anda tetap dapat mengedit nomor, jawaban, status, atau nilai akhir kapan saja.
                    </span>
                  </div>
                )}

                {/* Quick Filter Tabs */}
                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                  <span className="inline-flex items-center gap-1 text-slate-500 dark:text-slate-400 font-semibold mr-1">
                    <Filter className="w-3.5 h-3.5" />
                    Filter:
                  </span>
                  {(
                    [
                      { id: 'all', label: `Semua (${gradingResult.items.length})` },
                      { id: 'verify', label: `Perlu Verifikasi (${unverifiedItems.length})` },
                      { id: 'double', label: `Ganda (${gradingResult.doubleCount || 0})` },
                      { id: 'cancelled', label: `Dibatalkan/Ralat (${gradingResult.cancelledCount || 0})` },
                      { id: 'wrong', label: `Salah (${gradingResult.wrongCount})` },
                      { id: 'empty', label: `Kosong (${gradingResult.unansweredCount})` }
                    ] as const
                  ).map((tab) => {
                    const active = resultFilter === tab.id;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => setResultFilter(tab.id)}
                        className={`px-2.5 py-1 rounded-lg font-bold border transition-colors cursor-pointer ${
                          active
                            ? 'bg-indigo-600 text-white border-indigo-600'
                            : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700'
                        }`}
                      >
                        {tab.label}
                      </button>
                    );
                  })}
                </div>

                {/* Compact 6-Column Results & Manual Verification Table */}
                <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="bg-slate-50 dark:bg-slate-800/80 border-b border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300">
                        <th className="px-2.5 py-2.5 font-bold text-center w-16">No. Soal</th>
                        <th className="px-2.5 py-2.5 font-bold min-w-[165px]">Jawaban Terdeteksi</th>
                        <th className="px-2.5 py-2.5 font-bold w-36">Status Jawaban</th>
                        <th className="px-2.5 py-2.5 font-bold min-w-[205px]">Jawaban Akhir</th>
                        <th className="px-2.5 py-2.5 font-bold text-center w-28">Hasil Penilaian</th>
                        <th className="px-2.5 py-2.5 font-bold min-w-[140px]">Keyakinan AI</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {filteredResultItems.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="px-4 py-6 text-center text-xs text-slate-500 dark:text-slate-400">
                            Tidak ada nomor soal pada filter ini.
                          </td>
                        </tr>
                      ) : (
                        filteredResultItems.map(({ item, idx }) => {
                          const rowNeedsAttention = isItemPendingVerification(item);
                          const isDupNum = duplicateQuestionNumbers.includes(Number(item.number));
                          const dispStatus = resolveDisplayAnswerStatus(item);
                          const confPct =
                            typeof item.confidencePercent === 'number'
                              ? item.confidencePercent
                              : item.confidence === 'high'
                                ? 92
                                : item.confidence === 'medium'
                                  ? 72
                                  : 45;
                          const confLabel =
                            confPct >= 82 ? 'Tinggi' : confPct >= 60 ? 'Sedang' : 'Rendah';
                          const confBarColor =
                            confPct >= 82
                              ? 'bg-emerald-500'
                              : confPct >= 60
                                ? 'bg-amber-500'
                                : 'bg-rose-500';
                          const isRowRechecking = isRechecking && recheckingNumber === item.number;

                          return (
                            <tr
                              key={`${idx}_${item.number}`}
                              className={
                                isDupNum
                                  ? 'bg-rose-50/70 dark:bg-rose-950/25'
                                  : rowNeedsAttention
                                    ? 'bg-amber-50/70 dark:bg-amber-950/25'
                                    : 'hover:bg-slate-50/70 dark:hover:bg-slate-800/40'
                              }
                            >
                              {/* 1. Nomor Soal (editable + printedNumber mismatch/shift flag) */}
                              <td className="px-2.5 py-2.5 text-center align-top tabular-nums">
                                <input
                                  type="number"
                                  min={1}
                                  max={200}
                                  value={item.number}
                                  onChange={(e) => handleEditItemNumber(idx, e.target.value)}
                                  className={`w-12 px-1 py-1 text-center rounded-lg font-extrabold border text-xs outline-none focus:ring-1 focus:ring-indigo-500 ${
                                    isDupNum || item.numberMismatch
                                      ? 'bg-rose-100/80 dark:bg-rose-950/60 border-rose-400 text-rose-800 dark:text-rose-200'
                                      : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-800 dark:text-white'
                                  }`}
                                  title="Klik untuk memperbaiki nomor soal jika salah baca"
                                />
                                {item.numberMismatch && (
                                  <span className="block mt-1 text-[9.5px] font-bold text-amber-700 dark:text-amber-300 leading-tight">
                                    Cetak: {item.printedNumber ?? '?'}
                                  </span>
                                )}
                                {item.shiftWarning && (
                                  <span
                                    className="block mt-0.5 text-[9px] font-bold text-rose-600 dark:text-rose-400 leading-tight"
                                    title={item.shiftWarning}
                                  >
                                    Cek posisi!
                                  </span>
                                )}
                              </td>

                              {/* 2. Jawaban Terdeteksi & Potongan Bukti */}
                              <td className="px-2.5 py-2.5 align-top space-y-1.5">
                                {item.evidenceCropUrl ? (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setZoomImage({
                                        url: item.evidenceCropUrl!,
                                        title: `Bukti Foto Asli — Soal No. ${item.number} (${resolvedStudentName})`,
                                        itemNumber: item.number
                                      })
                                    }
                                    className="group relative block rounded-lg overflow-hidden border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 w-40 h-12 cursor-zoom-in"
                                    title="Klik untuk memperbesar atau geser posisi potongan foto"
                                  >
                                    <img
                                      src={item.evidenceCropUrl}
                                      alt={`Bukti No. ${item.number}`}
                                      className="w-full h-full object-contain"
                                    />
                                    {item.zoomValidated === false && (
                                      <span
                                        className="absolute top-0.5 left-0.5 px-1 py-0.5 rounded bg-amber-500/90 text-white text-[8.5px] font-bold leading-none"
                                        title="Posisi potongan baris perlu dipastikan"
                                      >
                                        Cek
                                      </span>
                                    )}
                                    <span className="absolute bottom-0.5 right-0.5 px-1.5 py-0.5 rounded bg-slate-900/75 text-white text-[9px] font-bold opacity-85 group-hover:opacity-100">
                                      Zoom
                                    </span>
                                  </button>
                                ) : (
                                  <div className="text-[11px] font-bold text-slate-700 dark:text-slate-200">
                                    AI: {item.initialDetectedAnswer || item.detectedAnswer || '-'}
                                  </div>
                                )}

                                <div className="flex flex-wrap items-center gap-1">
                                  {Array.isArray(item.activeMarks) && item.activeMarks.length > 0 && (
                                    <span className="px-1.5 py-0.5 rounded bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800 text-[10px] font-bold">
                                      X aktif: {item.activeMarks.join(', ')}
                                    </span>
                                  )}
                                  {Array.isArray(item.cancelledMarks) && item.cancelledMarks.length > 0 && (
                                    <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 border border-slate-300 dark:border-slate-700 text-[10px] font-semibold line-through">
                                      Batal: {item.cancelledMarks.join(', ')}
                                    </span>
                                  )}
                                </div>
                                {item.rawMarksObserved && (
                                  <p className="text-[10.5px] text-slate-500 dark:text-slate-400 leading-snug line-clamp-2" title={item.rawMarksObserved}>
                                    {item.rawMarksObserved}
                                  </p>
                                )}
                              </td>

                              {/* 3. Status Jawaban (exact label + manual dropdown) */}
                              <td className="px-2.5 py-2.5 align-top space-y-1.5">
                                <div>{renderDetectionBadge(item)}</div>
                                <select
                                  value={dispStatus}
                                  onChange={(e) =>
                                    handleChangeItemStatus(idx, e.target.value as DisplayAnswerStatus)
                                  }
                                  className="w-full px-1.5 py-1 rounded-lg bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[10.5px] font-semibold text-slate-700 dark:text-slate-200 outline-none focus:ring-1 focus:ring-indigo-500 cursor-pointer"
                                  title="Ubah status jawaban secara manual"
                                >
                                  {MANUAL_STATUS_OPTIONS.map((st) => (
                                    <option key={st} value={st}>
                                      {st}
                                    </option>
                                  ))}
                                </select>
                                {item.verifiedByTeacher && (
                                  <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-emerald-700 dark:text-emerald-400">
                                    <ShieldCheck className="w-3 h-3 shrink-0" />
                                    Dicek guru
                                  </span>
                                )}
                              </td>

                              {/* 4. Jawaban Akhir (A–E / Kosong / Ganda + Kunci) */}
                              <td className="px-2.5 py-2.5 align-top space-y-1.5">
                                <div className="flex items-center justify-between gap-2 text-[10.5px]">
                                  <span className="text-slate-500 dark:text-slate-400">
                                    Kunci:{' '}
                                    <strong className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-100">
                                      {item.correctAnswer}
                                    </strong>
                                  </span>
                                  <span className="font-bold text-indigo-700 dark:text-indigo-300">
                                    Akhir: {item.detectedAnswer || '-'}
                                  </span>
                                </div>

                                {item.type === 'multiple_choice' ? (
                                  <div className="flex flex-wrap items-center gap-1">
                                    {OPTION_LETTERS.map((opt) => {
                                      const selected = item.detectedAnswer === opt;
                                      return (
                                        <button
                                          key={opt}
                                          type="button"
                                          onClick={() => handleTeacherSelectOption(idx, opt)}
                                          className={`w-6.5 h-6.5 rounded-md text-[11px] font-bold border transition-colors cursor-pointer ${
                                            selected
                                              ? 'bg-indigo-600 text-white border-indigo-600'
                                              : 'bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:border-indigo-400'
                                          }`}
                                        >
                                          {opt}
                                        </button>
                                      );
                                    })}
                                    <button
                                      type="button"
                                      onClick={() => handleTeacherSelectOption(idx, 'KOSONG')}
                                      className={`px-1.5 h-6.5 rounded-md text-[10px] font-bold border transition-colors cursor-pointer ${
                                        item.detectedAnswer === 'KOSONG'
                                          ? 'bg-slate-700 text-white border-slate-700'
                                          : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-100'
                                      }`}
                                    >
                                      Kosong
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => handleTeacherSelectOption(idx, 'GANDA')}
                                      className={`px-1.5 h-6.5 rounded-md text-[10px] font-bold border transition-colors cursor-pointer ${
                                        item.detectedAnswer === 'GANDA'
                                          ? 'bg-rose-600 text-white border-rose-600'
                                          : 'bg-white dark:bg-slate-800 text-rose-600 dark:text-rose-300 border-rose-200 dark:border-rose-800 hover:bg-rose-50'
                                      }`}
                                      title="Konfirmasi jawaban ganda (0 poin, bukan benar)"
                                    >
                                      Ganda
                                    </button>
                                  </div>
                                ) : (
                                  <input
                                    type="text"
                                    value={item.detectedAnswer}
                                    onChange={(e) => handleEditEssayAnswer(idx, e.target.value)}
                                    className="px-2 py-1 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-semibold text-slate-800 dark:text-white w-full outline-none focus:ring-1 focus:ring-indigo-500 text-xs"
                                  />
                                )}

                                {item.feedback && (
                                  <p className="text-[10px] text-slate-500 dark:text-slate-400 leading-snug">
                                    {item.feedback}
                                  </p>
                                )}
                              </td>

                              {/* 5. Hasil Penilaian (Benar/Salah + poin + tombol Setujui) */}
                              <td className="px-2.5 py-2.5 text-center space-y-1.5 align-top tabular-nums">
                                <button
                                  type="button"
                                  onClick={() => handleToggleItemCorrect(idx)}
                                  className={`w-full inline-flex items-center justify-center gap-1 px-2 py-1 rounded-lg text-[11px] font-bold border cursor-pointer transition-colors ${
                                    rowNeedsAttention
                                      ? 'bg-amber-50 dark:bg-amber-950/60 text-amber-800 dark:text-amber-200 border-amber-300 dark:border-amber-700'
                                      : item.isCorrect
                                        ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                                        : 'bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800'
                                  }`}
                                >
                                  {rowNeedsAttention ? (
                                    <>
                                      <AlertCircle className="w-3 h-3" />
                                      <span>Cek</span>
                                    </>
                                  ) : item.isCorrect ? (
                                    <>
                                      <CheckCircle2 className="w-3 h-3" />
                                      <span>Benar</span>
                                    </>
                                  ) : (
                                    <>
                                      <XCircle className="w-3 h-3" />
                                      <span>{item.detectedAnswer === 'KOSONG' ? 'Kosong' : item.detectedAnswer === 'GANDA' ? 'Ganda' : 'Salah'}</span>
                                    </>
                                  )}
                                </button>

                                <div className="inline-flex items-center gap-1 justify-center">
                                  <input
                                    type="number"
                                    min={0}
                                    max={item.maxPoints}
                                    step={0.5}
                                    value={item.earnedPoints}
                                    onChange={(e) => handleEditItemPoints(idx, e.target.value)}
                                    className="w-12 px-1 py-0.5 text-center bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-md font-bold text-slate-800 dark:text-white text-[11px]"
                                  />
                                  <span className="text-[10px] text-slate-400">/{formatGraderScoreId(item.maxPoints)}</span>
                                </div>

                                {rowNeedsAttention && (
                                  <button
                                    type="button"
                                    onClick={() => handleVerifyItem(idx)}
                                    className="w-full px-2 py-1 rounded-md bg-amber-600 hover:bg-amber-700 text-white text-[10px] font-bold cursor-pointer"
                                  >
                                    {item.detectedAnswer === 'GANDA' ? 'Konfirmasi Ganda' : 'Setujui'}
                                  </button>
                                )}
                              </td>

                              {/* 6. Tingkat Keyakinan AI + perbandingan cek ulang + tombol cek ulang per baris */}
                              <td className="px-2.5 py-2.5 align-top space-y-1.5 tabular-nums">
                                <div className="flex items-center justify-between gap-1 text-[10.5px]">
                                  <span className="font-bold text-slate-700 dark:text-slate-200">
                                    {confLabel} ({confPct}%)
                                  </span>
                                  {selectedFile && selectedFile.type !== 'application/pdf' && (
                                    <button
                                      type="button"
                                      disabled={isRechecking}
                                      onClick={() =>
                                        handleRecheckItems([item.number], {
                                          isBackground: false,
                                          forceOverwriteVerified: true,
                                          singleRowNumber: item.number
                                        })
                                      }
                                      className="p-1 rounded-md text-slate-500 hover:text-indigo-600 hover:bg-indigo-50 dark:hover:bg-indigo-950/60 disabled:opacity-40 cursor-pointer"
                                      title={`Baca ulang khusus No. ${item.number}`}
                                    >
                                      <RefreshCw className={`w-3 h-3 ${isRowRechecking ? 'animate-spin text-indigo-600' : ''}`} />
                                    </button>
                                  )}
                                </div>
                                <div className="w-full h-1.5 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
                                  <div
                                    className={`h-full rounded-full transition-all ${confBarColor}`}
                                    style={{ width: `${Math.min(99, Math.max(8, confPct))}%` }}
                                  />
                                </div>
                                {item.rechecked && (
                                  <span
                                    className={`inline-block text-[9.5px] font-bold px-1.5 py-0.5 rounded ${
                                      item.recheckDisagreed
                                        ? 'bg-amber-100 dark:bg-amber-950/70 text-amber-800 dark:text-amber-300'
                                        : 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300'
                                    }`}
                                  >
                                    {item.recheckDisagreed ? '2 baca berbeda' : '2 baca konsisten'}
                                  </span>
                                )}
                                {item.recheckNote && (
                                  <p className="text-[9.5px] text-amber-700 dark:text-amber-300 leading-snug">
                                    {item.recheckNote}
                                  </p>
                                )}
                                {item.shiftWarning && (
                                  <p className="text-[9.5px] text-rose-600 dark:text-rose-400 leading-snug">
                                    {item.shiftWarning}
                                  </p>
                                )}
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>

                {/* Final Teacher Verification & Save Gate */}
                <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 space-y-3">
                  <label className="flex items-start gap-2.5 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={teacherApprovedFinal}
                      disabled={unverifiedItems.length > 0 || duplicateQuestionNumbers.length > 0}
                      onChange={(e) => setTeacherApprovedFinal(e.target.checked)}
                      className="mt-0.5 w-4 h-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 disabled:opacity-40"
                    />
                    <span className="text-xs font-semibold text-slate-700 dark:text-slate-200 leading-relaxed">
                      Saya telah memeriksa hasil koreksi serta bukti foto untuk{' '}
                      <strong>{resolvedStudentName}</strong> dan menyetujui nilai akhir{' '}
                      <strong className="text-indigo-600 dark:text-indigo-400 tabular-nums">
                        {formatGraderScoreId(gradingResult.scoreScale100)}
                      </strong>{' '}
                      untuk {matchingExistingHistory ? 'memperbarui' : 'dimasukkan ke'} kolom{' '}
                      <strong>{CATEGORY_LABELS[assessmentCategory]}</strong> mata pelajaran{' '}
                      <strong>{effectiveSubject}</strong> ({assessmentDate}).
                    </span>
                  </label>

                  <div className="flex flex-wrap items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={handleNextStudent}
                      className={`px-4 py-2.5 rounded-xl text-xs sm:text-sm font-bold flex items-center gap-1.5 cursor-pointer transition-colors ${
                        gradeJustSavedForStudent
                          ? 'bg-indigo-600 hover:bg-indigo-700 text-white shadow-sm'
                          : 'bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700'
                      }`}
                    >
                      <span>Siswa Berikutnya (Kunci Sama)</span>
                      <ArrowRight className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={handleSaveGradeToDatabase}
                      disabled={savingGrade || !canFinalizeAndSave}
                      className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-45 disabled:cursor-not-allowed text-white text-xs sm:text-sm font-bold flex items-center gap-2 shadow-sm cursor-pointer transition-colors"
                    >
                      {savingGrade ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <ClipboardCheck className="w-4 h-4" />
                      )}
                      <span>
                        {savingGrade
                          ? 'Menyimpan Nilai & Foto Asli...'
                          : matchingExistingHistory
                            ? `Perbarui Nilai ${CATEGORY_OPTIONS.find((c) => c.value === assessmentCategory)?.shortLabel}`
                            : gradeJustSavedForStudent
                              ? 'Tersimpan — Perbarui Nilai'
                              : `Simpan Nilai ke ${CATEGORY_OPTIONS.find((c) => c.value === assessmentCategory)?.shortLabel}`}
                      </span>
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}
        </section>
      </div>

      {/* RIWAYAT KOREKSI & BUKTI FOTO */}
      <section className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-2xs overflow-hidden">
        <div className="p-4 sm:p-5 border-b border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white">
              Riwayat Koreksi & Bukti Foto Tersimpan ({selectedClass})
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Menyimpan foto asli lembar jawaban, riwayat verifikasi guru, serta sinkron otomatis ke kategori Tugas, UH, UTS, atau UAS.
            </p>
          </div>
          <button
            type="button"
            onClick={handleExportHistoryPDF}
            disabled={historyRecords.length === 0}
            className="px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-40 text-xs font-bold text-slate-700 dark:text-slate-200 flex items-center gap-1.5 cursor-pointer"
          >
            <FileDown className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
            <span>Unduh Rekap PDF</span>
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs sm:text-sm">
            <thead>
              <tr className="bg-slate-50/70 dark:bg-slate-800/50 border-b border-slate-100 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                <th className="px-5 py-3 font-semibold">Tanggal</th>
                <th className="px-5 py-3 font-semibold">Siswa</th>
                <th className="px-5 py-3 font-semibold">Mapel & Jenis Penilaian</th>
                <th className="px-5 py-3 font-semibold text-center">Benar / Soal</th>
                <th className="px-5 py-3 font-semibold text-center">Nilai</th>
                <th className="px-5 py-3 font-semibold text-right">Bukti & Aksi</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {historyRecords.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-5 py-8 text-center text-slate-500 dark:text-slate-400 text-xs">
                    Belum ada hasil koreksi foto yang disimpan untuk {selectedClass}.
                  </td>
                </tr>
              ) : (
                historyRecords.map((rec) => {
                  const revCount = Array.isArray(rec.revisionHistory) ? rec.revisionHistory.length : 0;
                  return (
                    <tr key={rec.id} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/30">
                      <td className="px-5 py-3.5 text-xs font-semibold text-slate-600 dark:text-slate-300 tabular-nums whitespace-nowrap">
                        {rec.assessmentDate || (rec.gradedAtIso ? rec.gradedAtIso.slice(0, 10) : '-')}
                      </td>
                      <td className="px-5 py-3.5">
                        <div className="flex items-center gap-1.5">
                          <p className="font-bold text-slate-800 dark:text-white">{rec.studentName}</p>
                          {revCount > 1 && (
                            <span
                              className="px-1.5 py-0.5 rounded bg-indigo-50 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-300 text-[9.5px] font-bold"
                              title={`Memiliki ${revCount} catatan riwayat perubahan`}
                            >
                              Rev {revCount}
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] text-slate-400">
                          {rec.studentAbsen ? `No. Absen ${rec.studentAbsen}` : 'Siswa'} • Verifikasi:{' '}
                          {rec.verifiedBy || rec.gradedBy}
                        </p>
                      </td>
                      <td className="px-5 py-3.5">
                        <p className="font-semibold text-slate-700 dark:text-slate-200">{rec.subject}</p>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">
                          {CATEGORY_LABELS[rec.assessmentCategory] || rec.assessmentCategory} • {rec.title}
                        </p>
                      </td>
                      <td className="px-5 py-3.5 text-center font-semibold text-slate-700 dark:text-slate-200 tabular-nums">
                        {rec.correctCount} / {rec.totalQuestions}
                      </td>
                      <td className="px-5 py-3.5 text-center tabular-nums">
                        <span
                          className={`inline-block px-2.5 py-1 rounded-lg font-bold text-xs ${
                            rec.scoreScale100 >= 75
                              ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300'
                              : 'bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300'
                          }`}
                        >
                          {formatGraderScoreId(rec.scoreScale100)}
                        </span>
                      </td>
                      <td className="px-5 py-3.5 text-right space-x-1 whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => handleLoadHistoryForEdit(rec)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-bold text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/60 hover:bg-emerald-100 rounded-lg cursor-pointer"
                          title="Edit ulang hasil koreksi ini tanpa membuat duplikasi nilai"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                          <span>Edit</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setDetailModalRecord(rec)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-bold text-indigo-600 dark:text-indigo-400 bg-indigo-50 dark:bg-indigo-950/60 hover:bg-indigo-100 rounded-lg cursor-pointer"
                          title="Lihat foto asli, rincian koreksi, & riwayat perubahan"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          <span>Bukti</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteHistory(rec.id)}
                          className="p-1.5 text-slate-400 hover:text-rose-500 rounded-lg hover:bg-rose-50 dark:hover:bg-rose-950/40 transition-colors cursor-pointer align-middle"
                          title="Hapus riwayat koreksi"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Modal Detail Riwayat & Foto Asli */}
      {detailModalRecord && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setDetailModalRecord(null)}
        >
          <div
            className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-2xl w-full max-w-4xl max-h-[90vh] flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="p-5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-3">
              <div>
                <h3 className="text-base sm:text-lg font-bold text-slate-900 dark:text-white">
                  Arsip Koreksi: {detailModalRecord.studentName}
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {detailModalRecord.classId} • {detailModalRecord.subject} •{' '}
                  {CATEGORY_LABELS[detailModalRecord.assessmentCategory]} •{' '}
                  {detailModalRecord.assessmentDate || '-'} • Nilai:{' '}
                  <strong className="text-indigo-600 dark:text-indigo-400">
                    {formatGraderScoreId(detailModalRecord.scoreScale100)}
                  </strong>
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleLoadHistoryForEdit(detailModalRecord)}
                  className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Edit3 className="w-3.5 h-3.5" />
                  <span>Edit Ulang</span>
                </button>
                <button
                  type="button"
                  onClick={() => setDetailModalRecord(null)}
                  className="p-2 rounded-xl text-slate-400 hover:text-slate-700 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            <div className="p-5 overflow-y-auto space-y-5">
              {detailModalRecord.originalPhotoUrl ? (
                <div className="space-y-2">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                    <ImageIcon className="w-3.5 h-3.5" />
                    Foto Asli Lembar Jawaban Tersimpan
                  </h4>
                  <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-100 dark:bg-slate-950 p-3 flex justify-center">
                    <img
                      src={detailModalRecord.originalPhotoUrl}
                      alt={`Lembar jawaban ${detailModalRecord.studentName}`}
                      className="max-h-72 object-contain rounded-lg cursor-zoom-in"
                      onClick={() =>
                        setZoomImage({
                          url: detailModalRecord.originalPhotoUrl!,
                          title: `Foto Asli — ${detailModalRecord.studentName}`
                        })
                      }
                    />
                  </div>
                </div>
              ) : (
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800 text-xs text-slate-500 dark:text-slate-400">
                  Lampiran foto asli tidak tersimpan pada entri ini (mis. file PDF atau kompresi).
                </div>
              )}

              <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-700">
                      <th className="px-3 py-2 text-center w-10">No</th>
                      <th className="px-3 py-2">Potongan</th>
                      <th className="px-3 py-2 text-center">Kunci</th>
                      <th className="px-3 py-2 text-center">Jawaban</th>
                      <th className="px-3 py-2">Pengamatan & Keterangan</th>
                      <th className="px-3 py-2 text-center">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {(detailModalRecord.items || []).map((it) => (
                      <tr key={it.number}>
                        <td className="px-3 py-2 text-center font-bold tabular-nums">{it.number}</td>
                        <td className="px-3 py-2">
                          {it.evidenceCropUrl ? (
                            <img
                              src={it.evidenceCropUrl}
                              alt={`No ${it.number}`}
                              className="w-24 h-10 object-cover rounded border border-slate-200 dark:border-slate-700 cursor-zoom-in"
                              onClick={() =>
                                setZoomImage({
                                  url: it.evidenceCropUrl!,
                                  title: `Bukti Soal No. ${it.number} — ${detailModalRecord.studentName}`
                                })
                              }
                            />
                          ) : (
                            <span className="text-[11px] text-slate-400">-</span>
                          )}
                        </td>
                        <td className="px-3 py-2 text-center font-bold">{it.correctAnswer}</td>
                        <td className="px-3 py-2 text-center font-bold text-indigo-600 dark:text-indigo-400">
                          {it.detectedAnswer}
                        </td>
                        <td className="px-3 py-2 text-[11px] text-slate-600 dark:text-slate-300">
                          <div>{it.rawMarksObserved}</div>
                          <div className="text-slate-400">{it.feedback}</div>
                        </td>
                        <td className="px-3 py-2 text-center">
                          {renderDetectionBadge(it)}
                          <div className="text-[10px] text-slate-400 mt-0.5 tabular-nums">
                            {formatGraderScoreId(it.earnedPoints)}/{formatGraderScoreId(it.maxPoints)}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Riwayat Perubahan Hasil Koreksi */}
              {Array.isArray(detailModalRecord.revisionHistory) && detailModalRecord.revisionHistory.length > 0 && (
                <div className="space-y-2">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                    <History className="w-3.5 h-3.5" />
                    Riwayat Perubahan Hasil Koreksi ({detailModalRecord.revisionHistory.length})
                  </h4>
                  <div className="space-y-2">
                    {[...detailModalRecord.revisionHistory].reverse().map((rev, rIdx) => (
                      <div
                        key={`${rev.editedAtIso}_${rIdx}`}
                        className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 text-xs space-y-1"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-bold text-slate-800 dark:text-white">
                            {rev.editedBy} • {rev.reason}
                          </span>
                          <span className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                            {rev.editedAtIso ? new Date(rev.editedAtIso).toLocaleString('id-ID') : '-'}
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-600 dark:text-slate-300 tabular-nums">
                          Nilai: <strong>{formatGraderScoreId(rev.previousScore)}</strong> →{' '}
                          <strong className="text-indigo-600 dark:text-indigo-400">
                            {formatGraderScoreId(rev.newScore)}
                          </strong>
                        </div>
                        {Array.isArray(rev.changes) && rev.changes.length > 0 && (
                          <div className="flex flex-wrap gap-1 pt-1">
                            {rev.changes.map((chg, cIdx) => (
                              <span
                                key={cIdx}
                                className="px-2 py-0.5 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[10.5px] text-slate-700 dark:text-slate-300"
                              >
                                {chg}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Modal Zoom Gambar (Foto Penuh / Potongan Bukti + Perbesaran & Geser Baris Presisi) */}
      {zoomImage && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/88 backdrop-blur-xs flex flex-col items-center justify-center p-4 gap-3"
          onClick={() => setZoomImage(null)}
        >
          <div
            className="flex flex-wrap items-center justify-between gap-2 w-full max-w-5xl text-white"
            onClick={(e) => e.stopPropagation()}
          >
            <span className="text-sm font-bold">{zoomImage.title}</span>
            <div className="flex flex-wrap items-center gap-1.5">
              <div className="inline-flex items-center gap-1 rounded-lg bg-white/10 px-1.5 py-1">
                <button
                  type="button"
                  onClick={() => setZoomScale((s) => Math.max(0.75, Number((s - 0.25).toFixed(2))))}
                  className="p-1 rounded hover:bg-white/20 cursor-pointer"
                  title="Perkecil tampilan"
                >
                  <ZoomOut className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setZoomScale(1)}
                  className="px-1.5 text-[11px] font-bold tabular-nums hover:underline cursor-pointer"
                  title="Kembalikan ke 100%"
                >
                  {Math.round(zoomScale * 100)}%
                </button>
                <button
                  type="button"
                  onClick={() => setZoomScale((s) => Math.min(4, Number((s + 0.25).toFixed(2))))}
                  className="p-1 rounded hover:bg-white/20 cursor-pointer"
                  title="Perbesar tampilan"
                >
                  <ZoomIn className="w-3.5 h-3.5" />
                </button>
              </div>
              {typeof zoomImage.itemNumber === 'number' && orientedPhotoDataUrl && gradingResult && (
                <>
                  <button
                    type="button"
                    onClick={async () => {
                      const target = gradingResult.items.find((it) => it.number === zoomImage.itemNumber);
                      if (!target?.bbox) return;
                      const step = Math.max(4, Math.round((target.bbox.ymax - target.bbox.ymin) * 0.45));
                      const nextBbox = {
                        ...target.bbox,
                        ymin: Math.max(0, target.bbox.ymin - step),
                        ymax: Math.max(8, target.bbox.ymax - step)
                      };
                      const [recropped] = await cropEvidenceThumbnails(orientedPhotoDataUrl, [
                        { ...target, bbox: nextBbox }
                      ]);
                      setGradingResult((prev) =>
                        prev
                          ? {
                              ...prev,
                              items: prev.items.map((it) =>
                                it.number === target.number
                                  ? { ...it, bbox: nextBbox, evidenceCropUrl: recropped?.evidenceCropUrl || it.evidenceCropUrl }
                                  : it
                              )
                            }
                          : prev
                      );
                      if (recropped?.evidenceCropUrl) {
                        setZoomImage((prev) => (prev ? { ...prev, url: recropped.evidenceCropUrl! } : prev));
                      }
                    }}
                    className="px-2.5 py-1.5 rounded-lg bg-white/15 hover:bg-white/25 text-xs font-bold flex items-center gap-1 cursor-pointer"
                    title="Geser potongan foto ke baris atas"
                  >
                    <ChevronUp className="w-3.5 h-3.5" /> Geser Atas
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      const target = gradingResult.items.find((it) => it.number === zoomImage.itemNumber);
                      if (!target?.bbox) return;
                      const step = Math.max(4, Math.round((target.bbox.ymax - target.bbox.ymin) * 0.45));
                      const nextBbox = {
                        ...target.bbox,
                        ymin: Math.min(992, target.bbox.ymin + step),
                        ymax: Math.min(1000, target.bbox.ymax + step)
                      };
                      const [recropped] = await cropEvidenceThumbnails(orientedPhotoDataUrl, [
                        { ...target, bbox: nextBbox }
                      ]);
                      setGradingResult((prev) =>
                        prev
                          ? {
                              ...prev,
                              items: prev.items.map((it) =>
                                it.number === target.number
                                  ? { ...it, bbox: nextBbox, evidenceCropUrl: recropped?.evidenceCropUrl || it.evidenceCropUrl }
                                  : it
                              )
                            }
                          : prev
                      );
                      if (recropped?.evidenceCropUrl) {
                        setZoomImage((prev) => (prev ? { ...prev, url: recropped.evidenceCropUrl! } : prev));
                      }
                    }}
                    className="px-2.5 py-1.5 rounded-lg bg-white/15 hover:bg-white/25 text-xs font-bold flex items-center gap-1 cursor-pointer"
                    title="Geser potongan foto ke baris bawah"
                  >
                    <ChevronDown className="w-3.5 h-3.5" /> Geser Bawah
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setZoomImage({
                        url: rawOriginalPhotoUrl || orientedPhotoDataUrl,
                        title: `Foto Lembar Jawaban Penuh — ${resolvedStudentName}`
                      })
                    }
                    className="px-2.5 py-1.5 rounded-lg bg-indigo-500/80 hover:bg-indigo-500 text-xs font-bold cursor-pointer"
                  >
                    Foto Penuh
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={() => setZoomImage(null)}
                className="p-2 rounded-full bg-white/15 text-white hover:bg-white/25 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
          </div>
          <div
            className="w-full max-w-5xl max-h-[80vh] overflow-auto flex items-center justify-center rounded-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <img
              src={zoomImage.url}
              alt={zoomImage.title}
              className="object-contain rounded-xl shadow-2xl bg-white transition-all duration-150"
              style={{
                maxWidth: zoomScale === 1 ? '100%' : 'none',
                maxHeight: zoomScale === 1 ? '78vh' : 'none',
                width: zoomScale === 1 ? 'auto' : `${Math.round(zoomScale * 100)}%`,
                ...(zoomImage.rotatedDeg ? { transform: `rotate(${zoomImage.rotatedDeg}deg)` } : {})
              }}
            />
          </div>
        </div>
      )}

      {/* Modal Kamera Panduan Bingkai Lembar Jawaban */}
      {cameraModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/95 flex flex-col items-center justify-between p-3 sm:p-5 text-white">
          <div className="w-full max-w-3xl flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm sm:text-base font-bold">Kamera Panduan Lembar Jawaban</h3>
              <p className="text-[11px] text-slate-300">
                Posisikan seluruh kertas di bingkai luar &amp; tabel PG di area kotak atas. Pastikan kamera lurus.
              </p>
            </div>
            <button
              type="button"
              onClick={closeGuidedCamera}
              className="p-2 rounded-full bg-white/15 hover:bg-white/25 cursor-pointer"
              title="Tutup kamera"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          <div className="relative w-full max-w-3xl flex-1 my-3 rounded-2xl overflow-hidden bg-black border border-white/15 flex items-center justify-center">
            {capturedSnapshotUrl ? (
              <img
                src={capturedSnapshotUrl}
                alt="Hasil Tangkap Kamera"
                className="w-full h-full max-h-[68vh] object-contain"
              />
            ) : (
              <>
                <video
                  ref={cameraVideoRef}
                  autoPlay
                  playsInline
                  muted
                  className="w-full h-full max-h-[68vh] object-contain"
                />
                {/* Bingkai Panduan Non-Destruktif (hanya visual overlay, tidak memotong foto) */}
                <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-4 sm:p-6">
                  <div className="relative w-full h-full max-w-[92%] max-h-[94%] rounded-2xl border-2 border-white/75 shadow-[0_0_0_9999px_rgba(2,6,23,0.38)] flex flex-col justify-between p-3">
                    <div className="flex items-center justify-between text-[10px] font-bold uppercase tracking-wider text-white/90">
                      <span className="px-2 py-0.5 rounded bg-slate-900/75">Bingkai Seluruh Lembar</span>
                      <span className="px-2 py-0.5 rounded bg-slate-900/75">Posisi Lurus (0°)</span>
                    </div>

                    {/* Area Panduan Tabel Pilihan Ganda */}
                    <div className="w-full h-[54%] rounded-xl border-2 border-dashed border-emerald-400/90 bg-emerald-400/5 flex flex-col items-center justify-center relative px-3 text-center">
                      <div className="w-full border-t border-emerald-300/40 absolute top-1/2 left-0" />
                      <span className="relative z-10 px-2.5 py-1 rounded-lg bg-slate-950/80 text-emerald-300 text-[11px] font-bold">
                        Area Tabel Pilihan Ganda (No. 1–40) — Pastikan Tidak Terpotong
                      </span>
                    </div>

                    <div className="text-center">
                      <span className="px-2.5 py-0.5 rounded bg-slate-900/75 text-[10px] text-slate-200">
                        Jika ada soal Uraian, biarkan di bawah kotak hijau dalam bingkai luar
                      </span>
                    </div>
                  </div>
                </div>
              </>
            )}

            {/* Indikator Kualitas Real-Time */}
            {!capturedSnapshotUrl && cameraQuality && (
              <div className="pointer-events-none absolute bottom-3 left-1/2 -translate-x-1/2 z-20 flex flex-wrap items-center justify-center gap-1.5">
                <span
                  className={`px-3 py-1 rounded-full text-xs font-bold shadow-lg ${
                    cameraQuality.isTooDark || cameraQuality.isBlurry || cameraQuality.isClipped
                      ? 'bg-amber-500 text-slate-950'
                      : 'bg-emerald-500 text-slate-950'
                  }`}
                >
                  {cameraQuality.statusLabel}
                </span>
              </div>
            )}

            {cameraError && (
              <div className="absolute inset-0 bg-slate-950/90 flex items-center justify-center p-6 text-center">
                <p className="text-xs text-rose-300 font-semibold">{cameraError}</p>
              </div>
            )}
          </div>

          <div className="w-full max-w-3xl flex flex-wrap items-center justify-center gap-2.5">
            {capturedSnapshotUrl ? (
              <>
                <button
                  type="button"
                  onClick={retakeGuidedPhoto}
                  className="px-4 py-2.5 rounded-xl bg-white/15 hover:bg-white/25 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                >
                  <RefreshCw className="w-4 h-4" />
                  <span>Ambil Ulang</span>
                </button>
                <button
                  type="button"
                  onClick={confirmGuidedPhoto}
                  className="px-5 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-slate-950 text-xs sm:text-sm font-black flex items-center gap-1.5 cursor-pointer"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  <span>Gunakan Foto Ini</span>
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => {
                    closeGuidedCamera();
                    fileInputRef.current?.click();
                  }}
                  className="px-4 py-2.5 rounded-xl bg-white/15 hover:bg-white/25 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                >
                  <Upload className="w-4 h-4" />
                  <span>Pilih dari Galeri</span>
                </button>
                <button
                  type="button"
                  onClick={snapGuidedPhoto}
                  disabled={!cameraStreamReady}
                  className="px-6 py-3 rounded-full bg-indigo-500 hover:bg-indigo-600 disabled:opacity-50 text-white text-sm font-black flex items-center gap-2 shadow-lg cursor-pointer"
                >
                  <Camera className="w-4 h-4" />
                  <span>Ambil Foto</span>
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
