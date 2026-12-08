/**
 * Pemrosesan Gambar Nyata (Canvas 2D Pixel Processing)
 * 1. Penghapusan Background Tanda Tangan Otomatis -> PNG dengan alpha transparency nyata
 *    Mendukung kertas putih, foto kamera HP, hasil scan, kertas berwarna, dan bayangan ringan.
 *    TIDAK mengubah bentuk/goresan tinta asli dan TIDAK menggunakan AI generator.
 * 2. Optimasi Logo Sekolah & Watermark dengan mempertahankan rasio asli dan transparansi PNG.
 */

export interface SignatureRemovalOptions {
  /** Sensitivitas penghapusan latar (10 - 90, default 42). Lebih tinggi = lebih agresif menghapus bayangan/kertas. */
  sensitivity: number;
  /** Kehalusan tepi anti-alias goresan tinta (4 - 40, default 18). */
  feather: number;
  /** Penguatan ketajaman/kepekatan tinta (0 - 100, default 35). */
  inkBoost: number;
  /** Mode warna tinta: 'original' mempertahankan warna pena asli, 'black' menjadikan hitam pekat resmi. */
  inkMode: 'original' | 'black';
  /** Pangkas area transparan kosong di tepi secara otomatis. */
  autoTrim: boolean;
  /** Bersihkan bintik noise kecil (1-pixel dust). */
  despeckle: boolean;
}

export const DEFAULT_SIG_REMOVAL_OPTIONS: SignatureRemovalOptions = {
  sensitivity: 42,
  feather: 18,
  inkBoost: 35,
  inkMode: 'original',
  autoTrim: true,
  despeckle: true,
};

export interface SignatureRemovalResult {
  success: boolean;
  dataUrl?: string;
  width?: number;
  height?: number;
  aspectRatio?: number;
  inkCoveragePercent?: number;
  alreadyTransparent?: boolean;
  error?: string;
}

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Gagal memuat berkas gambar. Pastikan file berupa PNG, JPG, atau JPEG yang valid.'));
    img.src = src;
  });
}

export function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Gagal membaca berkas gambar dari perangkat.'));
    reader.readAsDataURL(file);
  });
}

/**
 * Hitung estimasi warna latar belakang lokal menggunakan grid blok (mengatasi bayangan ringan & pencahayaan kamera HP yang tidak merata)
 */
function buildLocalBackgroundGrid(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  gridX: number,
  gridY: number
): { r: Float32Array; g: Float32Array; b: Float32Array } {
  const cellR = new Float32Array(gridX * gridY);
  const cellG = new Float32Array(gridX * gridY);
  const cellB = new Float32Array(gridX * gridY);
  const cellValid = new Uint8Array(gridX * gridY);

  // Kumpulkan warna latar global dari tepi gambar sebagai referensi
  const borderSamples: Array<{ r: number; g: number; b: number; luma: number }> = [];
  const stepBorder = Math.max(1, Math.floor(Math.min(w, h) / 60));
  for (let x = 0; x < w; x += stepBorder) {
    for (const y of [0, 1, Math.max(0, h - 2), h - 1]) {
      const idx = (y * w + x) * 4;
      if (data[idx + 3] > 200) {
        const r = data[idx];
        const g = data[idx + 1];
        const b = data[idx + 2];
        borderSamples.push({ r, g, b, luma: 0.299 * r + 0.587 * g + 0.114 * b });
      }
    }
  }
  for (let y = 0; y < h; y += stepBorder) {
    for (const x of [0, 1, Math.max(0, w - 2), w - 1]) {
      const idx = (y * w + x) * 4;
      if (data[idx + 3] > 200) {
        const r = data[idx];
        const g = data[idx + 1];
        const b = data[idx + 2];
        borderSamples.push({ r, g, b, luma: 0.299 * r + 0.587 * g + 0.114 * b });
      }
    }
  }

  let globalR = 250;
  let globalG = 250;
  let globalB = 250;
  if (borderSamples.length > 0) {
    borderSamples.sort((a, b) => a.luma - b.luma);
    const p70 = borderSamples[Math.floor(borderSamples.length * 0.7)];
    globalR = p70.r;
    globalG = p70.g;
    globalB = p70.b;
  }

  const bw = w / gridX;
  const bh = h / gridY;

  for (let gy = 0; gy < gridY; gy++) {
    for (let gx = 0; gx < gridX; gx++) {
      const x0 = Math.floor(gx * bw);
      const y0 = Math.floor(gy * bh);
      const x1 = Math.min(w, Math.ceil((gx + 1) * bw));
      const y1 = Math.min(h, Math.ceil((gy + 1) * bh));

      const samples: Array<{ r: number; g: number; b: number; luma: number; dist: number }> = [];
      const stride = Math.max(1, Math.floor(Math.min(x1 - x0, y1 - y0) / 14));
      for (let y = y0; y < y1; y += stride) {
        for (let x = x0; x < x1; x += stride) {
          const idx = (y * w + x) * 4;
          if (data[idx + 3] < 200) continue;
          const r = data[idx];
          const g = data[idx + 1];
          const b = data[idx + 2];
          const luma = 0.299 * r + 0.587 * g + 0.114 * b;
          const dist = Math.hypot(r - globalR, g - globalG, b - globalB);
          samples.push({ r, g, b, luma, dist });
        }
      }

      const cIdx = gy * gridX + gx;
      if (samples.length === 0) {
        cellR[cIdx] = globalR;
        cellG[cIdx] = globalG;
        cellB[cIdx] = globalB;
        cellValid[cIdx] = 0;
        continue;
      }

      // Ambil piksel yang paling terang / paling dekat warna kertas di blok ini (persentil ke-82 luma)
      // Untuk kertas berwarna gelap sedang, gabungkan preferensi kedekatan ke warna tepi
      const globalLuma = 0.299 * globalR + 0.587 * globalG + 0.114 * globalB;
      if (globalLuma >= 120) {
        samples.sort((a, b) => a.luma - b.luma);
        const start = Math.floor(samples.length * 0.72);
        const end = Math.max(start + 1, Math.floor(samples.length * 0.94));
        let sr = 0, sg = 0, sb = 0, cnt = 0;
        for (let i = start; i < end; i++) {
          sr += samples[i].r;
          sg += samples[i].g;
          sb += samples[i].b;
          cnt++;
        }
        cellR[cIdx] = sr / cnt;
        cellG[cIdx] = sg / cnt;
        cellB[cIdx] = sb / cnt;
      } else {
        samples.sort((a, b) => a.dist - b.dist);
        const end = Math.max(1, Math.floor(samples.length * 0.35));
        let sr = 0, sg = 0, sb = 0;
        for (let i = 0; i < end; i++) {
          sr += samples[i].r;
          sg += samples[i].g;
          sb += samples[i].b;
        }
        cellR[cIdx] = sr / end;
        cellG[cIdx] = sg / end;
        cellB[cIdx] = sb / end;
      }
      cellValid[cIdx] = 1;
    }
  }

  // Smooth grid dengan box blur 3x3 sederhana agar tidak muncul garis blok pada bayangan
  const smoothR = new Float32Array(gridX * gridY);
  const smoothG = new Float32Array(gridX * gridY);
  const smoothB = new Float32Array(gridX * gridY);
  for (let gy = 0; gy < gridY; gy++) {
    for (let gx = 0; gx < gridX; gx++) {
      let sr = 0, sg = 0, sb = 0, wSum = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const ny = Math.max(0, Math.min(gridY - 1, gy + dy));
          const nx = Math.max(0, Math.min(gridX - 1, gx + dx));
          const weight = dx === 0 && dy === 0 ? 4 : 1;
          const nIdx = ny * gridX + nx;
          sr += cellR[nIdx] * weight;
          sg += cellG[nIdx] * weight;
          sb += cellB[nIdx] * weight;
          wSum += weight;
        }
      }
      const cIdx = gy * gridX + gx;
      smoothR[cIdx] = sr / wSum;
      smoothG[cIdx] = sg / wSum;
      smoothB[cIdx] = sb / wSum;
    }
  }

  return { r: smoothR, g: smoothG, b: smoothB };
}

/**
 * Hapus background tanda tangan secara otomatis menjadi PNG alpha transparan nyata.
 */
export async function removeSignatureBackground(
  sourceDataUrl: string,
  opts: Partial<SignatureRemovalOptions> = {}
): Promise<SignatureRemovalResult> {
  const options: SignatureRemovalOptions = { ...DEFAULT_SIG_REMOVAL_OPTIONS, ...opts };

  try {
    const img = await loadImageElement(sourceDataUrl);
    if (!img.naturalWidth || !img.naturalHeight) {
      return { success: false, error: 'Dimensi gambar tidak valid.' };
    }

    // Batasi resolusi kerja agar cepat & hemat ukuran penyimpanan Firestore namun tetap tajam untuk cetak PDF 300 DPI
    const MAX_W = 860;
    const MAX_H = 520;
    const scale = Math.min(1, MAX_W / img.naturalWidth, MAX_H / img.naturalHeight);
    const w = Math.max(1, Math.round(img.naturalWidth * scale));
    const h = Math.max(1, Math.round(img.naturalHeight * scale));

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
      return { success: false, error: 'Browser tidak mendukung pemrosesan Canvas 2D.' };
    }

    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);

    const imgData = ctx.getImageData(0, 0, w, h);
    const data = imgData.data;
    const totalPixels = w * h;

    // Deteksi apakah gambar PNG sudah benar-benar transparan (>25% piksel memiliki alpha < 20)
    let transparentCount = 0;
    for (let i = 3; i < data.length; i += 4) {
      if (data[i] < 20) transparentCount++;
    }
    const alreadyTransparent = transparentCount / totalPixels > 0.25;

    if (!alreadyTransparent) {
      // Estimasi grid background lokal (adaptif terhadap bayangan & kertas berwarna)
      const gridX = 12;
      const gridY = Math.max(6, Math.round((12 * h) / Math.max(1, w)));
      const bg = buildLocalBackgroundGrid(data, w, h, gridX, gridY);

      // Mapping parameter sensitivitas ke rentang threshold kekuatan tinta (0..255)
      // sensitivity 10 -> threshold ~14 (sangat hati-hati, mempertahankan tinta sangat tipis)
      // sensitivity 42 -> threshold ~32 (seimbang untuk foto HP & scan)
      // sensitivity 90 -> threshold ~78 (agresif untuk kertas gelap/berbayang kuat)
      const lowThresh = 10 + (options.sensitivity / 100) * 72;
      const band = Math.max(4, options.feather);
      const highThresh = lowThresh + band;
      const boostFactor = options.inkBoost / 100;

      for (let y = 0; y < h; y++) {
        const fy = ((y + 0.5) / h) * gridY - 0.5;
        const y0 = Math.max(0, Math.min(gridY - 1, Math.floor(fy)));
        const y1 = Math.max(0, Math.min(gridY - 1, y0 + 1));
        const wy = Math.max(0, Math.min(1, fy - y0));

        for (let x = 0; x < w; x++) {
          const idx = (y * w + x) * 4;
          const origA = data[idx + 3];
          if (origA < 10) {
            data[idx + 3] = 0;
            continue;
          }

          const fx = ((x + 0.5) / w) * gridX - 0.5;
          const x0 = Math.max(0, Math.min(gridX - 1, Math.floor(fx)));
          const x1 = Math.max(0, Math.min(gridX - 1, x0 + 1));
          const wx = Math.max(0, Math.min(1, fx - x0));

          const i00 = y0 * gridX + x0;
          const i10 = y0 * gridX + x1;
          const i01 = y1 * gridX + x0;
          const i11 = y1 * gridX + x1;

          const br =
            bg.r[i00] * (1 - wx) * (1 - wy) +
            bg.r[i10] * wx * (1 - wy) +
            bg.r[i01] * (1 - wx) * wy +
            bg.r[i11] * wx * wy;
          const bgC =
            bg.g[i00] * (1 - wx) * (1 - wy) +
            bg.g[i10] * wx * (1 - wy) +
            bg.g[i01] * (1 - wx) * wy +
            bg.g[i11] * wx * wy;
          const bb =
            bg.b[i00] * (1 - wx) * (1 - wy) +
            bg.b[i10] * wx * (1 - wy) +
            bg.b[i01] * (1 - wx) * wy +
            bg.b[i11] * wx * wy;

          const r = data[idx];
          const g = data[idx + 1];
          const b = data[idx + 2];

          const luma = 0.299 * r + 0.587 * g + 0.114 * b;
          const bgLuma = 0.299 * br + 0.587 * bgC + 0.114 * bb;

          // 1. Perbedaan kegelapan relatif terhadap kertas lokal (menangkap tinta hitam/abu/biru tua)
          const darkDiff = Math.max(0, bgLuma - luma);
          // 2. Jarak warna kromatik (menangkap tinta biru/ungu/hijau/merah atau latar kertas berwarna)
          const colorDist = Math.hypot(r - br, g - bgC, b - bb) * 0.62;
          // Jika kertas lebih terang dari piksel, utamakan kombinasi darkDiff & colorDist
          const inkStrength = luma <= bgLuma + 12 ? Math.max(darkDiff, colorDist) : colorDist * 0.45;

          if (inkStrength <= lowThresh) {
            data[idx + 3] = 0;
          } else if (inkStrength >= highThresh) {
            const finalA = Math.min(255, origA);
            data[idx + 3] = finalA;
            if (options.inkMode === 'black') {
              data[idx] = 10;
              data[idx + 1] = 10;
              data[idx + 2] = 12;
            } else if (boostFactor > 0) {
              // Pertahankan rona warna pena asli sambil memperdalam kontras goresan
              const darken = 1 - boostFactor * 0.45;
              data[idx] = Math.max(0, Math.round(r * darken));
              data[idx + 1] = Math.max(0, Math.round(g * darken));
              data[idx + 2] = Math.max(0, Math.round(b * darken));
            }
          } else {
            // Transisi alpha halus (anti-aliasing tepi goresan tinta)
            const t = (inkStrength - lowThresh) / (highThresh - lowThresh);
            // Smoothstep curve
            const smoothT = t * t * (3 - 2 * t);
            const alphaBoosted = Math.min(1, Math.pow(smoothT, 1 - boostFactor * 0.35));
            data[idx + 3] = Math.round(alphaBoosted * origA);
            if (options.inkMode === 'black') {
              data[idx] = 15;
              data[idx + 1] = 15;
              data[idx + 2] = 18;
            } else {
              // Color decontamination: hilangkan halo warna kertas di tepi semi-transparan
              const invA = Math.max(0.25, alphaBoosted);
              const nr = Math.max(0, Math.min(255, Math.round((r - br * (1 - invA)) / invA)));
              const ng = Math.max(0, Math.min(255, Math.round((g - bgC * (1 - invA)) / invA)));
              const nb = Math.max(0, Math.min(255, Math.round((b - bb * (1 - invA)) / invA)));
              data[idx] = nr;
              data[idx + 1] = ng;
              data[idx + 2] = nb;
            }
          }
        }
      }

      // Despeckle ringan: hapus bintik debu terisolasi (tanpa merusak garis tipis tanda tangan)
      if (options.despeckle) {
        const alphaCopy = new Uint8Array(totalPixels);
        for (let i = 0; i < totalPixels; i++) alphaCopy[i] = data[i * 4 + 3];
        for (let y = 1; y < h - 1; y++) {
          for (let x = 1; x < w - 1; x++) {
            const p = y * w + x;
            const a = alphaCopy[p];
            if (a > 0 && a < 170) {
              let neighbors = 0;
              for (let dy = -1; dy <= 1; dy++) {
                for (let dx = -1; dx <= 1; dx++) {
                  if (dx === 0 && dy === 0) continue;
                  if (alphaCopy[(y + dy) * w + (x + dx)] > 55) neighbors++;
                }
              }
              if (neighbors <= 1) {
                data[p * 4 + 3] = 0;
              }
            }
          }
        }
      }
    } else if (options.inkMode === 'black') {
      // Jika sudah PNG transparan dan user memilih mode tinta hitam resmi
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] > 15) {
          data[i] = 10;
          data[i + 1] = 10;
          data[i + 2] = 12;
        }
      }
    }

    ctx.putImageData(imgData, 0, 0);

    // Hitung bounding box & cakupan tinta untuk validasi keamanan
    let minX = w, minY = h, maxX = -1, maxY = -1;
    let opaqueCount = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const a = data[(y * w + x) * 4 + 3];
        if (a > 35) {
          opaqueCount++;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }

    const inkCoveragePercent = (opaqueCount / totalPixels) * 100;

    // Validasi: jika hasil kosong / rusak, JANGAN kembalikan hasil rusak
    if (opaqueCount < 25 || maxX < minX || maxY < minY) {
      return {
        success: false,
        inkCoveragePercent,
        error:
          'Goresan tinta tanda tangan tidak terdeteksi (gambar terlalu pudar atau sensitivitas terlalu tinggi). Turunkan sensitivitas atau unggah foto tanda tangan yang lebih jelas.',
      };
    }

    if (inkCoveragePercent > 82 && !alreadyTransparent) {
      return {
        success: false,
        inkCoveragePercent,
        error:
          'Background belum berhasil dipisahkan karena kontras terlalu rendah. Naikkan sensitivitas penghapusan background atau foto ulang di pencahayaan lebih terang.',
      };
    }

    let outCanvas = canvas;
    if (options.autoTrim) {
      const pad = Math.max(6, Math.round(Math.min(maxX - minX, maxY - minY) * 0.06));
      const tx = Math.max(0, minX - pad);
      const ty = Math.max(0, minY - pad);
      const tw = Math.min(w - tx, maxX - minX + 1 + pad * 2);
      const th = Math.min(h - ty, maxY - minY + 1 + pad * 2);

      const trimCanvas = document.createElement('canvas');
      trimCanvas.width = Math.max(1, tw);
      trimCanvas.height = Math.max(1, th);
      const tCtx = trimCanvas.getContext('2d');
      if (tCtx) {
        tCtx.clearRect(0, 0, tw, th);
        tCtx.drawImage(canvas, tx, ty, tw, th, 0, 0, tw, th);
        outCanvas = trimCanvas;
      }
    }

    // Kompresi ukuran dimensi jika dataUrl terlalu besar untuk Firestore (< 280 KB)
    let outUrl = outCanvas.toDataURL('image/png');
    if (outUrl.length > 360_000) {
      const ratio = Math.sqrt(300_000 / outUrl.length);
      const small = document.createElement('canvas');
      small.width = Math.max(120, Math.round(outCanvas.width * ratio));
      small.height = Math.max(40, Math.round(outCanvas.height * ratio));
      const sCtx = small.getContext('2d');
      if (sCtx) {
        sCtx.imageSmoothingEnabled = true;
        sCtx.imageSmoothingQuality = 'high';
        sCtx.drawImage(outCanvas, 0, 0, small.width, small.height);
        outCanvas = small;
        outUrl = small.toDataURL('image/png');
      }
    }

    return {
      success: true,
      dataUrl: outUrl,
      width: outCanvas.width,
      height: outCanvas.height,
      aspectRatio: outCanvas.width / Math.max(1, outCanvas.height),
      inkCoveragePercent: Math.round(inkCoveragePercent * 100) / 100,
      alreadyTransparent,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || 'Terjadi kesalahan saat memproses penghapusan background tanda tangan.',
    };
  }
}

/**
 * Optimasi Logo Sekolah / Gambar Watermark tanpa merusak rasio asli maupun transparansi PNG.
 */
export async function optimizeSchoolImage(
  file: File,
  maxDim = 560
): Promise<{ dataUrl: string; width: number; height: number; aspectRatio: number }> {
  const allowed = ['image/png', 'image/jpeg', 'image/jpg', 'image/webp'];
  if (!allowed.includes(file.type.toLowerCase())) {
    throw new Error('Format file harus PNG, JPG, atau JPEG.');
  }
  if (file.size > 5 * 1024 * 1024) {
    throw new Error('Ukuran file maksimal 5 MB.');
  }

  const rawUrl = await readFileAsDataUrl(file);
  const img = await loadImageElement(rawUrl);

  const scale = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight));
  const w = Math.max(1, Math.round(img.naturalWidth * scale));
  const h = Math.max(1, Math.round(img.naturalHeight * scale));

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Browser tidak mendukung Canvas 2D.');

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.clearRect(0, 0, w, h);
  ctx.drawImage(img, 0, 0, w, h);

  const isPng = file.type.toLowerCase() === 'image/png' || file.type.toLowerCase() === 'image/webp';
  let dataUrl = isPng ? canvas.toDataURL('image/png') : canvas.toDataURL('image/jpeg', 0.92);

  // Jaga agar tetap ringan di Firestore (< 320 KB)
  if (dataUrl.length > 420_000) {
    const shrink = Math.sqrt(320_000 / dataUrl.length);
    const c2 = document.createElement('canvas');
    c2.width = Math.max(120, Math.round(w * shrink));
    c2.height = Math.max(120, Math.round(h * shrink));
    const ctx2 = c2.getContext('2d');
    if (ctx2) {
      ctx2.imageSmoothingEnabled = true;
      ctx2.imageSmoothingQuality = 'high';
      ctx2.drawImage(canvas, 0, 0, c2.width, c2.height);
      dataUrl = isPng ? c2.toDataURL('image/png') : c2.toDataURL('image/jpeg', 0.88);
    }
  }

  return {
    dataUrl,
    width: w,
    height: h,
    aspectRatio: img.naturalWidth / Math.max(1, img.naturalHeight),
  };
}

function parseHexRgb(hex?: string): [number, number, number] {
  const clean = (hex || '#059669').replace('#', '').trim();
  if (clean.length === 3) {
    return [
      parseInt(clean[0] + clean[0], 16) || 5,
      parseInt(clean[1] + clean[1], 16) || 150,
      parseInt(clean[2] + clean[2], 16) || 105,
    ];
  }
  if (clean.length === 6) {
    return [
      parseInt(clean.slice(0, 2), 16) || 5,
      parseInt(clean.slice(2, 4), 16) || 150,
      parseInt(clean.slice(4, 6), 16) || 105,
    ];
  }
  return [5, 150, 105];
}

/**
 * Buat gambar watermark halus (berwarna asli, diwarnai sesuai hex pilihan, atau abu-abu)
 * dengan penghapusan latar putih otomatis dan opacity lembut agar aman di belakang teks rapor.
 */
export async function makeFaintWatermarkDataUrl(
  sourceDataUrl: string,
  opacity: number,
  options?: { colorMode?: 'original' | 'tinted' | 'grayscale'; tintHex?: string; preserveFullAlpha?: boolean }
): Promise<{ dataUrl: string; aspectRatio: number } | null> {
  try {
    const img = await loadImageElement(sourceDataUrl);
    const maxDim = 520;
    const scale = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.max(1, Math.round(img.naturalWidth * scale));
    const h = Math.max(1, Math.round(img.naturalHeight * scale));

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;

    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    const id = ctx.getImageData(0, 0, w, h);
    const d = id.data;
    const safeAlpha = options?.preserveFullAlpha ? 1 : Math.max(0.03, Math.min(0.32, opacity));
    const colorMode = options?.colorMode || 'original';
    const [tr, tg, tb] = parseHexRgb(options?.tintHex);

    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3] === 0) continue;
      const r = d[i];
      const g = d[i + 1];
      const b = d[i + 2];
      // Hapus piksel putih polos (latar logo JPG non-transparan) agar tidak meninggalkan kotak putih
      if (r > 246 && g > 246 && b > 246) {
        d[i + 3] = 0;
        continue;
      }

      if (colorMode === 'grayscale') {
        const gray = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
        d[i] = gray;
        d[i + 1] = gray;
        d[i + 2] = gray;
      } else if (colorMode === 'tinted') {
        // Petakan intensitas gelap gambar ke warna tint yang dipilih guru/admin
        const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
        const strength = Math.max(0.15, 1 - lum * 0.85);
        d[i] = Math.round(255 - (255 - tr) * strength);
        d[i + 1] = Math.round(255 - (255 - tg) * strength);
        d[i + 2] = Math.round(255 - (255 - tb) * strength);
      }
      // Mode 'original': pertahankan warna RGB asli logo dengan transparansi lembut
      d[i + 3] = Math.round(d[i + 3] * safeAlpha);
    }
    ctx.putImageData(id, 0, 0);
    return {
      dataUrl: canvas.toDataURL('image/png'),
      aspectRatio: img.naturalWidth / Math.max(1, img.naturalHeight),
    };
  } catch {
    return null;
  }
}

/**
 * Alias kompatibel untuk membuat watermark abu-abu halus
 */
export async function makeFaintGrayscaleWatermarkDataUrl(
  sourceDataUrl: string,
  opacity: number
): Promise<{ dataUrl: string; aspectRatio: number } | null> {
  return makeFaintWatermarkDataUrl(sourceDataUrl, opacity, { colorMode: 'grayscale' });
}
