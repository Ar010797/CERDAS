/**
 * Generator PDF Rapor Resmi Berbasis Vektor Asli (jsPDF + jspdf-autotable)
 * - Seluruh teks, garis, dan tabel vektor tajam saat dicetak.
 * - Mendukung A4 (210 × 297 mm Portrait) dan F4 (210 × 330 mm Portrait).
 * - OTOMATIS MENYESUAIKAN UKURAN FONT, TABEL, MARGIN & SPASI agar SELALU MUAT 1 HALAMAN PENUH
 *   (tidak pernah terpecah menjadi 2 halaman saat diunduh).
 * - Mendukung logo sekolah (rasio asli), watermark BERWARNA lembut (warna asli logo / tint warna pilihan / abu-abu),
 *   dan tanda tangan PNG alpha transparan asli tanpa kotak putih.
 * - Header kop menampilkan alamat sekolah sesuai input pengguna, TANPA nomor telepon.
 * - Nilai diformat standar Indonesia dengan maksimal 2 angka setelah koma.
 * - Aturan wajib: Semester 1 (Ganjil) TIDAK menampilkan bagian E. Keputusan Kenaikan Kelas.
 */

import jsPDF from 'jspdf';
import autoTable, { RowInput } from 'jspdf-autotable';
import {
  RaporPaperSize,
  RaporRecord,
  RaporSettingsData,
  RaporSignatureRecord,
  computePredicate,
  computeTableTotals,
  formatClassOfficialLabel,
  formatIndonesianDate,
  formatNisnClean,
  formatScoreId,
  formatSemesterOfficialLabel,
  formatSummaryScoreId,
} from './raporTypes';
import { isMtsClass } from './schoolClasses';
import { makeFaintWatermarkDataUrl } from './signatureProcessor';

export interface GenerateRaporPdfParams {
  record: RaporRecord;
  settings: RaporSettingsData;
  classAvgKD: Record<string, number | null>;
  classAvgCK: Record<string, number | null>;
  waliSignature?: RaporSignatureRecord | null;
  principalSignature?: RaporSignatureRecord | null;
  paperSize: RaporPaperSize;
  respectFinalSnapshot?: boolean;
}

function detectImageFormat(dataUrl: string): 'PNG' | 'JPEG' | 'WEBP' {
  if (!dataUrl) return 'PNG';
  if (dataUrl.startsWith('data:image/jpeg') || dataUrl.startsWith('data:image/jpg')) return 'JPEG';
  if (dataUrl.startsWith('data:image/webp')) return 'WEBP';
  return 'PNG';
}

function getNaturalAspectRatio(dataUrl: string): Promise<number> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      if (img.naturalWidth && img.naturalHeight) {
        resolve(img.naturalWidth / img.naturalHeight);
      } else {
        resolve(1);
      }
    };
    img.onerror = () => resolve(1);
    img.src = dataUrl;
  });
}

function hexToRgb(hex: string): [number, number, number] {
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

/** Gambar ikon vektor kecil monokrom untuk judul bagian */
function drawBookIcon(pdf: jsPDF, x: number, y: number, s = 1) {
  pdf.setFillColor(0, 0, 0);
  pdf.setDrawColor(0, 0, 0);
  pdf.setLineWidth(0.2);
  const w = 1.9 * s;
  const h = 2.5 * s;
  pdf.rect(x, y - h - 0.1 * s, w, h, 'F');
  pdf.rect(x + 2.2 * s, y - h - 0.1 * s, w, h, 'F');
}

function drawStarIcon(pdf: jsPDF, cx: number, cy: number, r = 1.6) {
  pdf.setFillColor(0, 0, 0);
  const pts: Array<[number, number]> = [];
  for (let i = 0; i < 10; i++) {
    const ang = (Math.PI / 5) * i - Math.PI / 2;
    const rad = i % 2 === 0 ? r : r * 0.45;
    pts.push([cx + Math.cos(ang) * rad, cy + Math.sin(ang) * rad]);
  }
  const lines: Array<[number, number]> = [];
  for (let i = 1; i < pts.length; i++) {
    lines.push([pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]]);
  }
  pdf.lines(lines, pts[0][0], pts[0][1], [1, 1], 'F', true);
}

/**
 * Bangun instance jsPDF rapor resmi — DIJAMIN 1 HALAMAN (auto-fit font, tabel, spasi, & margin)
 */
export async function buildRaporPdf(params: GenerateRaporPdfParams): Promise<jsPDF> {
  const {
    record,
    settings,
    classAvgKD,
    classAvgCK,
    waliSignature,
    principalSignature,
    paperSize,
    respectFinalSnapshot = true,
  } = params;

  const snap = respectFinalSnapshot && record.status === 'final' ? record.finalSnapshot : null;
  const identity = snap?.identity || settings.identity;
  const logo = snap?.logo || settings.logo;
  const watermark = snap?.watermark || settings.watermark;
  const itemsKD = snap?.kompetensiDasar || settings.kompetensiDasar;
  const itemsCK = snap?.ciriKhusus || settings.ciriKhusus;
  const akhlakAspects = snap?.akhlakAspects || settings.akhlakAspects;
  const baseHafalan = snap?.hafalanAspects || settings.hafalanAspects;
  const includeKebersihan =
    snap?.includeKebersihan !== undefined ? snap.includeKebersihan : settings.includeKebersihan;
  const hafalanAspects = includeKebersihan
    ? Array.from(new Set([...baseHafalan, 'Kebersihan']))
    : baseHafalan;
  const predicateRules = snap?.predicateRules || settings.predicateRules;

  const resolvedWaliSig = snap?.waliSignature ?? waliSignature ?? null;
  const resolvedPrincipalSig = snap?.principalSignature ?? principalSignature ?? null;

  const isSemesterGenap = record.semester === '2';
  const isMts = isMtsClass(record.classId);
  const isF4 = paperSize === 'F4';

  const pageW = 210;
  const pageH = isF4 ? 330 : 297;
  const marginX = 10.5;
  const contentW = pageW - marginX * 2; // 189 mm

  // Pre-compute aspect ratios & colored soft watermark image ONCE across fit attempts
  let logoAspect = logo.aspectRatio || 1;
  if (logo.imageUrl) {
    logoAspect = await getNaturalAspectRatio(logo.imageUrl);
  }

  let preparedWatermarkImg: { dataUrl: string; aspectRatio: number } | null = null;
  const wmEnabled = watermark.enabled && watermark.type !== 'none';
  const wmColorMode = watermark.colorMode || 'original';
  const wmColorHex = watermark.color || '#059669';
  const wmOpacity = Math.max(0.03, Math.min(0.3, watermark.opacity ?? 0.12));

  if (wmEnabled && (watermark.type === 'logo' || watermark.type === 'logo_and_text')) {
    const rawWm = watermark.useSchoolLogo ? logo.imageUrl : watermark.customImageUrl;
    if (rawWm) {
      preparedWatermarkImg = await makeFaintWatermarkDataUrl(rawWm, wmOpacity, {
        colorMode: wmColorMode,
        tintHex: wmColorHex,
      });
    }
  }

  let waliSigAspect = resolvedWaliSig?.aspectRatio || 1.9;
  if (resolvedWaliSig?.imageUrl) {
    waliSigAspect = await getNaturalAspectRatio(resolvedWaliSig.imageUrl);
  }
  let principalSigAspect = resolvedPrincipalSig?.aspectRatio || 1.9;
  if (resolvedPrincipalSig?.imageUrl) {
    principalSigAspect = await getNaturalAspectRatio(resolvedPrincipalSig.imageUrl);
  }

  const totalsKD = computeTableTotals(itemsKD, record.scoresKD || {}, classAvgKD, predicateRules);
  const totalsCK = computeTableTotals(itemsCK, record.scoresCK || {}, classAvgCK, predicateRules);

  // Ukuran kolom simetris untuk Tabel A dan Tabel B (Total = 189 mm)
  const colWidths = {
    no: 11,
    mapel: 86,
    kkm: 19,
    angka: 22,
    predikat: 23,
    avg: 28,
  };

  const issuePlace = record.pengesahan?.tempat || identity.tempatPenerbitan || 'Kotayasa';
  const issueDateRaw =
    record.pengesahan?.tanggal ||
    (isSemesterGenap ? identity.tanggalPenerbitanGenap : identity.tanggalPenerbitanGanjil);
  const issueDateFormatted = formatIndonesianDate(issueDateRaw) || '............................';

  const waliName = record.pengesahan?.namaWaliKelas || resolvedWaliSig?.ownerName || '';
  const waliNip = record.pengesahan?.nipWaliKelas || resolvedWaliSig?.ownerNip || '';
  const principalName = record.pengesahan?.namaKepalaSekolah || resolvedPrincipalSig?.ownerName || '';
  const principalNip = record.pengesahan?.nipKepalaSekolah || resolvedPrincipalSig?.ownerNip || '';
  const principalRoleTitle =
    resolvedPrincipalSig?.roleLabel || (isMts ? 'Kepala Madrasah' : 'Kepala Sekolah');
  const parentName = record.pengesahan?.namaOrangTua || '';

  /**
   * Render satu percobaan halaman tunggal dengan faktor kepadatan `d` (1.0 = lapang, <1.0 = lebih rapat).
   * Mengembalikan instance jsPDF beserta posisi Y paling bawah agar loop auto-fit dapat memastikan
   * seluruh isi (kop, identitas, tabel A, tabel B, aspek C, catatan D, keputusan/TTD, slogan) muat di 1 halaman!
   */
  const renderSinglePageAttempt = (d: number): { pdf: jsPDF; contentBottomY: number; maxContentY: number } => {
    const pdf = new jsPDF({
      orientation: 'portrait',
      unit: 'mm',
      format: [pageW, pageH],
      compress: true,
    });

    // Skala font sedikit lebih lembut daripada skala padding agar teks tetap nyaman dibaca
    const fScale = Math.max(0.56, 0.28 + 0.72 * d);
    const sScale = Math.max(0.38, d);
    const marginTop = Math.max(5.2, (isF4 ? 10.5 : 8.5) * sScale);
    const footerBaselineY = pageH - Math.max(4.8, 7.5 * sScale);
    const maxContentY = footerBaselineY - Math.max(4.5, 6.8 * sScale);

    // ========================================================
    // 0. WATERMARK BERWARNA LEMBUT (di belakang seluruh teks & tabel)
    // ========================================================
    if (wmEnabled) {
      const cx = pageW / 2;
      const cy = pageH / 2;
      const wmAngle =
        watermark.position === 'diagonal'
          ? -(watermark.rotation || -30)
          : -(watermark.rotation || 0);

      try {
        if (preparedWatermarkImg) {
          const wMm = Math.max(25, Math.min(140, watermark.size || 85));
          const hMm = wMm / Math.max(0.25, preparedWatermarkImg.aspectRatio || 1);
          const yShift = watermark.type === 'logo_and_text' ? -8 : 0;
          pdf.addImage(
            preparedWatermarkImg.dataUrl,
            'PNG',
            cx - wMm / 2,
            cy - hMm / 2 + yShift,
            wMm,
            hMm,
            undefined,
            'FAST',
            wmAngle
          );
        }

        if (
          watermark.type === 'school_name' ||
          watermark.type === 'custom_text' ||
          watermark.type === 'logo_and_text'
        ) {
          const label =
            watermark.type === 'school_name'
              ? (identity.namaSekolah || 'SEKOLAH ISLAM MIFTAHUSSALAM').toUpperCase()
              : (watermark.customText || identity.namaSekolah || '').toUpperCase();
          if (label) {
            const [r, g, b] = hexToRgb(wmColorHex);
            // Campur warna pilihan ke putih dengan tingkat kelembutan seimbang agar warnanya jelas namun tidak mengganggu teks hitam
            const strength = Math.max(0.1, Math.min(0.42, wmOpacity * 1.65));
            const mixR = Math.round(255 - (255 - r) * strength);
            const mixG = Math.round(255 - (255 - g) * strength);
            const mixB = Math.round(255 - (255 - b) * strength);
            pdf.setTextColor(mixR, mixG, mixB);
            pdf.setFont('times', 'bold');
            const fontSize = Math.max(16, Math.min(38, Math.round((watermark.size || 85) * 0.32)));
            pdf.setFontSize(fontSize);
            const yPos =
              watermark.type === 'logo_and_text' && preparedWatermarkImg
                ? cy + (watermark.size || 85) / 2 / Math.max(0.5, preparedWatermarkImg.aspectRatio) + 4
                : cy;
            pdf.text(label, cx, yPos, {
              align: 'center',
              angle: wmAngle,
              baseline: 'middle',
            });
            pdf.setTextColor(0, 0, 0);
          }
        }
      } catch (wmErr) {
        console.warn('Watermark render notice:', wmErr);
        pdf.setTextColor(0, 0, 0);
      }
    }

    // ========================================================
    // 1. KOP & LOGO SEKOLAH (alamat sesuai input, TANPA nomor telepon)
    // ========================================================
    let y = marginTop;
    const logoScale = Math.max(0.62, 0.35 + 0.65 * d);
    const logoW = Math.max(12, Math.min(40, (logo.widthMm || 26) * logoScale));
    const logoH = Math.min(30 * logoScale, logoW / Math.max(0.3, logoAspect));
    const actualLogoW = logoH * Math.max(0.3, logoAspect);

    if (logo.imageUrl) {
      try {
        const fmt = detectImageFormat(logo.imageUrl);
        if (logo.position === 'center') {
          pdf.addImage(
            logo.imageUrl,
            fmt,
            (pageW - actualLogoW) / 2 + (logo.offsetX || 0),
            y + (logo.offsetY || 0),
            actualLogoW,
            logoH,
            undefined,
            'FAST'
          );
          y += logoH + 2 * sScale;
        } else if (logo.position === 'right') {
          pdf.addImage(
            logo.imageUrl,
            fmt,
            pageW - marginX - actualLogoW - 1.5 + (logo.offsetX || 0),
            y + (logo.offsetY || 0),
            actualLogoW,
            logoH,
            undefined,
            'FAST'
          );
        } else {
          pdf.addImage(
            logo.imageUrl,
            fmt,
            marginX + 1.5 + (logo.offsetX || 0),
            y + (logo.offsetY || 0),
            actualLogoW,
            logoH,
            undefined,
            'FAST'
          );
        }
      } catch (e) {
        console.warn('Logo addImage notice:', e);
      }
    }

    const sidePad = logo.imageUrl && logo.position !== 'center' ? actualLogoW + 6 : 4;
    const titleCenterX =
      logo.imageUrl && logo.position === 'left'
        ? pageW / 2 + Math.min(6, actualLogoW * 0.22)
        : logo.imageUrl && logo.position === 'right'
          ? pageW / 2 - Math.min(6, actualLogoW * 0.22)
          : pageW / 2;
    const headerTextMaxW = contentW - (logo.imageUrl && logo.position !== 'center' ? sidePad + 10 : 8);

    let titleY = y + 4.0 * fScale;
    pdf.setTextColor(0, 0, 0);
    if (identity.namaYayasan?.trim()) {
      pdf.setFont('times', 'bold');
      pdf.setFontSize(8.2 * fScale);
      pdf.text(identity.namaYayasan.trim().toUpperCase(), titleCenterX, titleY - 0.8 * fScale, {
        align: 'center',
        maxWidth: headerTextMaxW,
      });
      titleY += 3.5 * fScale;
    }

    pdf.setFont('times', 'bold');
    pdf.setFontSize(15.2 * fScale);
    pdf.text('LAPORAN HASIL BELAJAR SISWA', titleCenterX, titleY, {
      align: 'center',
      maxWidth: headerTextMaxW,
    });
    titleY += 5.4 * fScale;

    pdf.setFontSize(12.2 * fScale);
    pdf.text((identity.namaSekolah || 'SEKOLAH ISLAM MIFTAHUSSALAM').toUpperCase(), titleCenterX, titleY, {
      align: 'center',
      maxWidth: headerTextMaxW,
    });
    titleY += 5.0 * fScale;

    if (identity.subLokasi?.trim()) {
      pdf.setFontSize(11.8 * fScale);
      pdf.text(identity.subLokasi.trim().toUpperCase(), titleCenterX, titleY, {
        align: 'center',
        maxWidth: headerTextMaxW,
      });
      titleY += 4.0 * fScale;
    }

    // Alamat sekolah sesuai input pengguna pada header kop rapor (TANPA nomor telepon)
    if (identity.alamatSekolah?.trim()) {
      pdf.setFont('times', 'normal');
      pdf.setFontSize(7.9 * fScale);
      pdf.setTextColor(25, 25, 25);
      const addrLines = pdf.splitTextToSize(identity.alamatSekolah.trim(), headerTextMaxW);
      pdf.text(addrLines, titleCenterX, titleY, { align: 'center' });
      titleY += addrLines.length * (3.15 * fScale) + 0.5 * sScale;
    }

    if (identity.emailSekolah?.trim()) {
      pdf.setFont('times', 'normal');
      pdf.setFontSize(7.2 * fScale);
      pdf.setTextColor(40, 40, 40);
      pdf.text(`Email: ${identity.emailSekolah.trim()}`, titleCenterX, titleY, { align: 'center' });
      titleY += 3.0 * fScale;
    }
    pdf.setTextColor(0, 0, 0);

    const headerBottom =
      logo.imageUrl && logo.position !== 'center' ? Math.max(titleY, y + logoH + 1.4) : titleY;
    y = headerBottom + (isF4 ? 2.4 : 1.7) * sScale;

    // ========================================================
    // 2. IDENTITAS SISWA (2 Kolom dengan garis vertikal tipis)
    // ========================================================
    const idStartY = y;
    const dividerX = marginX + contentW * 0.6;
    const leftLabelW = 28.5;
    const leftValX = marginX + leftLabelW + 2.8;
    const leftValMaxW = dividerX - leftValX - 3.5;

    const rightX = dividerX + 5.5;
    const rightLabelW = 27.5;
    const rightValX = rightX + rightLabelW + 2.8;
    const rightValMaxW = marginX + contentW - rightValX;

    const idFontSize = (isF4 ? 9.1 : 8.7) * fScale;
    pdf.setFontSize(idFontSize);
    const lineStep = Math.max(2.7, (isF4 ? 4.35 : 4.0) * sScale + 0.2);

    let ly = idStartY + Math.max(2.3, 3.0 * sScale);
    const leftRows: Array<[string, string, boolean?]> = [
      ['Nama Siswa', record.studentName || '-', true],
      ['NISN', formatNisnClean(record.nisn), false],
      ['Nama Sekolah', identity.namaSekolah || '-', false],
      ['Alamat Sekolah', identity.alamatSekolah || '-', false],
    ];

    for (const [label, value, bold] of leftRows) {
      pdf.setFont('times', 'normal');
      pdf.text(label, marginX + 0.8, ly);
      pdf.text(':', marginX + leftLabelW, ly);
      pdf.setFont('times', bold ? 'bold' : 'normal');
      const wrapped = pdf.splitTextToSize(value, leftValMaxW);
      pdf.text(wrapped, leftValX, ly);
      ly += Math.max(1, wrapped.length) * lineStep;
    }

    let ry = idStartY + Math.max(2.3, 3.0 * sScale);
    const rightRows: Array<[string, string]> = [
      ['Nomor Induk', record.nomorInduk?.trim() || '-'],
      ['Kelas', formatClassOfficialLabel(record.classId)],
      ['Semester', formatSemesterOfficialLabel(record.semester)],
      ['Tahun Pelajaran', record.academicYear || '-'],
    ];

    for (const [label, value] of rightRows) {
      pdf.setFont('times', 'normal');
      pdf.text(label, rightX, ry);
      pdf.text(':', rightX + rightLabelW, ry);
      const wrapped = pdf.splitTextToSize(value, rightValMaxW);
      pdf.text(wrapped, rightValX, ry);
      ry += Math.max(1, wrapped.length) * lineStep;
    }

    const idEndY = Math.max(ly, ry) - 1.2 * sScale;
    pdf.setDrawColor(0, 0, 0);
    pdf.setLineWidth(0.26);
    pdf.line(dividerX, idStartY + 0.4, dividerX, idEndY);

    y = idEndY + Math.max(2.2, (isF4 ? 4.4 : 3.4) * sScale);

    const cellPadY = Math.max(0.45, (isF4 ? 1.65 : 1.18) * sScale);
    const headPadY = Math.max(0.45, 1.05 * sScale);
    const tableFontSize = Math.max(5.8, (isF4 ? 8.9 : 8.4) * fScale);
    const secTitleFontSize = Math.max(6.8, 9.7 * fScale);
    const secGapAfterTitle = Math.max(1.0, 1.6 * sScale);
    const secGapAfterTable = Math.max(2.2, (isF4 ? 4.8 : 3.6) * sScale);
    const iconScale = Math.max(0.68, fScale);

    // ========================================================
    // 3. A. PENGEMBANGAN KOMPETENSI DASAR
    // ========================================================
    drawBookIcon(pdf, marginX + 1.8, y, iconScale);
    pdf.setFont('times', 'bold');
    pdf.setFontSize(secTitleFontSize);
    pdf.setTextColor(0, 0, 0);
    pdf.text('A. Pengembangan Kompetensi Dasar', marginX + 7.2 * iconScale + 0.5, y);
    y += secGapAfterTitle;

    const bodyKD: RowInput[] = [];
    itemsKD.forEach((item, idx) => {
      if (item.isGroup && item.children && item.children.length > 0) {
        const span = item.children.length + 1;
        bodyKD.push([
          { content: String(idx + 1), rowSpan: span, styles: { halign: 'center', valign: 'top' } },
          { content: item.name, styles: { halign: 'left' } },
          '',
          '',
          '',
          '',
        ]);
        item.children.forEach((ch) => {
          const entry = record.scoresKD?.[ch.id];
          const hasVal = entry && entry.nilai !== '' && entry.nilai !== undefined && entry.nilai !== null;
          const kkmText = hasVal
            ? String(entry.kkm !== '' && entry.kkm !== undefined ? entry.kkm : ch.defaultKkm)
            : '-';
          const cAvg = classAvgKD[ch.id];
          bodyKD.push([
            {
              content: `${ch.label}.  ${ch.name}`,
              styles: {
                halign: 'left',
                cellPadding: { top: cellPadY, bottom: cellPadY, left: 3.2, right: 1.8 },
              },
            },
            { content: kkmText, styles: { halign: 'center' } },
            { content: hasVal ? formatScoreId(entry.nilai, 2) : '-', styles: { halign: 'center' } },
            { content: hasVal ? computePredicate(entry.nilai, predicateRules) : '-', styles: { halign: 'center' } },
            { content: cAvg !== null && cAvg !== undefined ? formatScoreId(cAvg, 2) : '-', styles: { halign: 'center' } },
          ]);
        });
      } else {
        const entry = record.scoresKD?.[item.id];
        const hasVal = entry && entry.nilai !== '' && entry.nilai !== undefined && entry.nilai !== null;
        const kkmText = hasVal
          ? String(entry.kkm !== '' && entry.kkm !== undefined ? entry.kkm : item.defaultKkm)
          : '-';
        const cAvg = classAvgKD[item.id];
        bodyKD.push([
          { content: String(idx + 1), styles: { halign: 'center' } },
          { content: item.name, styles: { halign: 'left' } },
          { content: kkmText, styles: { halign: 'center' } },
          { content: hasVal ? formatScoreId(entry.nilai, 2) : '-', styles: { halign: 'center' } },
          { content: hasVal ? computePredicate(entry.nilai, predicateRules) : '-', styles: { halign: 'center' } },
          { content: cAvg !== null && cAvg !== undefined ? formatScoreId(cAvg, 2) : '-', styles: { halign: 'center' } },
        ]);
      }
    });

    bodyKD.push([
      { content: 'Jumlah', colSpan: 2, styles: { halign: 'center', fontStyle: 'bold', fillColor: [248, 248, 248] } },
      { content: '', styles: { fillColor: [248, 248, 248] } },
      { content: formatSummaryScoreId(totalsKD.sumNilai), styles: { halign: 'center', fontStyle: 'bold', fillColor: [248, 248, 248] } },
      { content: '', styles: { fillColor: [248, 248, 248] } },
      { content: formatSummaryScoreId(totalsKD.sumClassAvg), styles: { halign: 'center', fontStyle: 'bold', fillColor: [248, 248, 248] } },
    ]);
    bodyKD.push([
      { content: 'Rata-rata', colSpan: 2, styles: { halign: 'center', fontStyle: 'bold', fillColor: [248, 248, 248] } },
      { content: '', styles: { fillColor: [248, 248, 248] } },
      { content: formatSummaryScoreId(totalsKD.avgNilai), styles: { halign: 'center', fontStyle: 'bold', fillColor: [248, 248, 248] } },
      { content: totalsKD.avgPredikat, styles: { halign: 'center', fontStyle: 'bold', fillColor: [248, 248, 248] } },
      { content: formatSummaryScoreId(totalsKD.avgClassAvg), styles: { halign: 'center', fontStyle: 'bold', fillColor: [248, 248, 248] } },
    ]);

    autoTable(pdf, {
      startY: y,
      margin: { left: marginX, right: marginX, top: marginTop, bottom: 2 },
      tableWidth: contentW,
      theme: 'grid',
      head: [
        [
          { content: 'No', rowSpan: 2, styles: { halign: 'center', valign: 'middle' } },
          { content: 'Mata Pelajaran', rowSpan: 2, styles: { halign: 'center', valign: 'middle' } },
          { content: 'Nilai', colSpan: 3, styles: { halign: 'center', valign: 'middle' } },
          { content: 'Rata-Rata Kelas', rowSpan: 2, styles: { halign: 'center', valign: 'middle' } },
        ],
        [
          { content: 'KKM', styles: { halign: 'center', valign: 'middle' } },
          { content: 'Angka', styles: { halign: 'center', valign: 'middle' } },
          { content: 'Predikat', styles: { halign: 'center', valign: 'middle' } },
        ],
      ],
      body: bodyKD,
      styles: {
        font: 'times',
        fontSize: tableFontSize,
        textColor: [0, 0, 0],
        lineColor: [0, 0, 0],
        lineWidth: 0.22,
        cellPadding: { top: cellPadY, bottom: cellPadY, left: 1.8, right: 1.8 },
        valign: 'middle',
        fillColor: false as any,
      },
      headStyles: {
        fillColor: [246, 246, 246],
        textColor: [0, 0, 0],
        fontStyle: 'bold',
        lineColor: [0, 0, 0],
        lineWidth: 0.24,
        cellPadding: { top: headPadY, bottom: headPadY, left: 1.4, right: 1.4 },
      },
      columnStyles: {
        0: { cellWidth: colWidths.no },
        1: { cellWidth: colWidths.mapel },
        2: { cellWidth: colWidths.kkm },
        3: { cellWidth: colWidths.angka },
        4: { cellWidth: colWidths.predikat },
        5: { cellWidth: colWidths.avg },
      },
    });

    y = ((pdf as any).lastAutoTable?.finalY || y + 50) + secGapAfterTable;

    // ========================================================
    // 4. B. MATA PELAJARAN CIRI KHUSUS
    // ========================================================
    drawBookIcon(pdf, marginX + 1.8, y, iconScale);
    pdf.setFont('times', 'bold');
    pdf.setFontSize(secTitleFontSize);
    pdf.setTextColor(0, 0, 0);
    pdf.text('B. Mata Pelajaran Ciri Khusus', marginX + 7.2 * iconScale + 0.5, y);
    y += secGapAfterTitle;

    const bodyCK: RowInput[] = itemsCK.map((item, idx) => {
      const entry = record.scoresCK?.[item.id];
      const hasVal = entry && entry.nilai !== '' && entry.nilai !== undefined && entry.nilai !== null;
      const kkmText = hasVal
        ? String(entry.kkm !== '' && entry.kkm !== undefined ? entry.kkm : item.defaultKkm)
        : '-';
      const cAvg = classAvgCK[item.id];
      return [
        { content: String(idx + 1), styles: { halign: 'center' } },
        { content: item.name, styles: { halign: 'left' } },
        { content: kkmText, styles: { halign: 'center' } },
        { content: hasVal ? formatScoreId(entry.nilai, 2) : '-', styles: { halign: 'center' } },
        { content: hasVal ? computePredicate(entry.nilai, predicateRules) : '-', styles: { halign: 'center' } },
        { content: cAvg !== null && cAvg !== undefined ? formatScoreId(cAvg, 2) : '-', styles: { halign: 'center' } },
      ];
    });

    bodyCK.push([
      { content: 'Jumlah', colSpan: 2, styles: { halign: 'center', fontStyle: 'bold', fillColor: [248, 248, 248] } },
      { content: '', styles: { fillColor: [248, 248, 248] } },
      { content: formatSummaryScoreId(totalsCK.sumNilai), styles: { halign: 'center', fontStyle: 'bold', fillColor: [248, 248, 248] } },
      { content: '', styles: { fillColor: [248, 248, 248] } },
      { content: formatSummaryScoreId(totalsCK.sumClassAvg), styles: { halign: 'center', fontStyle: 'bold', fillColor: [248, 248, 248] } },
    ]);
    bodyCK.push([
      { content: 'Rata-rata', colSpan: 2, styles: { halign: 'center', fontStyle: 'bold', fillColor: [248, 248, 248] } },
      { content: '', styles: { fillColor: [248, 248, 248] } },
      { content: formatSummaryScoreId(totalsCK.avgNilai), styles: { halign: 'center', fontStyle: 'bold', fillColor: [248, 248, 248] } },
      { content: totalsCK.avgPredikat, styles: { halign: 'center', fontStyle: 'bold', fillColor: [248, 248, 248] } },
      { content: formatSummaryScoreId(totalsCK.avgClassAvg), styles: { halign: 'center', fontStyle: 'bold', fillColor: [248, 248, 248] } },
    ]);

    autoTable(pdf, {
      startY: y,
      margin: { left: marginX, right: marginX, top: marginTop, bottom: 2 },
      tableWidth: contentW,
      theme: 'grid',
      head: [
        [
          { content: 'No', rowSpan: 2, styles: { halign: 'center', valign: 'middle' } },
          { content: 'Mata Pelajaran', rowSpan: 2, styles: { halign: 'center', valign: 'middle' } },
          { content: 'Nilai', colSpan: 3, styles: { halign: 'center', valign: 'middle' } },
          { content: 'Rata-Rata Kelas', rowSpan: 2, styles: { halign: 'center', valign: 'middle' } },
        ],
        [
          { content: 'KKM', styles: { halign: 'center', valign: 'middle' } },
          { content: 'Angka', styles: { halign: 'center', valign: 'middle' } },
          { content: 'Predikat', styles: { halign: 'center', valign: 'middle' } },
        ],
      ],
      body: bodyCK,
      styles: {
        font: 'times',
        fontSize: tableFontSize,
        textColor: [0, 0, 0],
        lineColor: [0, 0, 0],
        lineWidth: 0.22,
        cellPadding: { top: cellPadY, bottom: cellPadY, left: 1.8, right: 1.8 },
        valign: 'middle',
        fillColor: false as any,
      },
      headStyles: {
        fillColor: [246, 246, 246],
        textColor: [0, 0, 0],
        fontStyle: 'bold',
        lineColor: [0, 0, 0],
        lineWidth: 0.24,
        cellPadding: { top: headPadY, bottom: headPadY, left: 1.4, right: 1.4 },
      },
      columnStyles: {
        0: { cellWidth: colWidths.no },
        1: { cellWidth: colWidths.mapel },
        2: { cellWidth: colWidths.kkm },
        3: { cellWidth: colWidths.angka },
        4: { cellWidth: colWidths.predikat },
        5: { cellWidth: colWidths.avg },
      },
    });

    y = ((pdf as any).lastAutoTable?.finalY || y + 36) + secGapAfterTable;

    // ========================================================
    // 5. C. ASPEK KEHADIRAN, AKHLAK & PENGUASAAN HAFALAN
    // ========================================================
    const maxAspectRows = Math.max(3, akhlakAspects.length, hafalanAspects.length);
    const aspectRowH = Math.max(2.4, (isF4 ? 4.1 : 3.65) * sScale);
    const aspectHeadH = Math.max(3.9, 5.7 * sScale);
    const aspectBodyH = maxAspectRows * aspectRowH + Math.max(1.8, 3.2 * sScale);
    const aspectTotalH = aspectHeadH + aspectBodyH;

    drawStarIcon(pdf, marginX + 3.5, y - 1.0 * iconScale, 1.5 * iconScale);
    pdf.setFont('times', 'bold');
    pdf.setFontSize(secTitleFontSize);
    pdf.setTextColor(0, 0, 0);
    pdf.text('C. Aspek Kehadiran, Akhlak & Penguasaan Hafalan', marginX + 7.2 * iconScale + 0.5, y);
    y += secGapAfterTitle;

    const cW1 = contentW * 0.34;
    const cW2 = contentW * 0.32;
    const cW3 = contentW - cW1 - cW2;

    pdf.setFillColor(246, 246, 246);
    pdf.rect(marginX, y, contentW, aspectHeadH, 'F');

    pdf.setDrawColor(0, 0, 0);
    pdf.setLineWidth(0.26);
    pdf.roundedRect(marginX, y, contentW, aspectTotalH, 1.3, 1.3, 'S');
    pdf.setLineWidth(0.22);
    pdf.line(marginX, y + aspectHeadH, marginX + contentW, y + aspectHeadH);
    pdf.line(marginX + cW1, y, marginX + cW1, y + aspectTotalH);
    pdf.line(marginX + cW1 + cW2, y, marginX + cW1 + cW2, y + aspectTotalH);

    pdf.setFont('times', 'bold');
    pdf.setFontSize(Math.max(6.2, (isF4 ? 8.9 : 8.5) * fScale));
    const headTextY = y + aspectHeadH * 0.7;
    pdf.text('Kehadiran', marginX + cW1 / 2, headTextY, { align: 'center' });
    pdf.text('Akhlak', marginX + cW1 + cW2 / 2, headTextY, { align: 'center' });
    pdf.text('Penguasaan Hafalan', marginX + cW1 + cW2 + cW3 / 2, headTextY, { align: 'center' });

    pdf.setFontSize(Math.max(5.9, (isF4 ? 8.6 : 8.2) * fScale));
    const bodyTop = y + aspectHeadH + Math.max(2.6, 4.0 * sScale);

    const attList: Array<[string, number | '' | undefined]> = [
      ['Sakit', record.kehadiran?.sakit],
      ['Izin', record.kehadiran?.izin],
      ['Alpa', record.kehadiran?.alpa],
    ];
    attList.forEach(([lbl, val], i) => {
      const ryPos = bodyTop + i * (aspectRowH + 0.25 * sScale);
      pdf.setFont('times', 'normal');
      pdf.text(lbl, marginX + 11, ryPos);
      pdf.text(':', marginX + 35, ryPos);
      pdf.text(val === '' || val === undefined || val === null ? '-' : String(val), marginX + 40, ryPos);
    });

    akhlakAspects.forEach((asp, i) => {
      const ryPos = bodyTop + i * aspectRowH;
      pdf.setFont('times', 'normal');
      pdf.text(asp, marginX + cW1 + 6.5, ryPos);
      pdf.text(':', marginX + cW1 + 39.5, ryPos);
      pdf.setFont('times', 'bold');
      pdf.text(record.akhlak?.[asp] || '-', marginX + cW1 + 43.5, ryPos);
    });

    hafalanAspects.forEach((asp, i) => {
      const ryPos = bodyTop + i * aspectRowH;
      pdf.setFont('times', 'normal');
      pdf.text(asp, marginX + cW1 + cW2 + 6.5, ryPos);
      pdf.text(':', marginX + cW1 + cW2 + 40.5, ryPos);
      pdf.setFont('times', 'bold');
      pdf.text(record.hafalan?.[asp] || '-', marginX + cW1 + cW2 + 44.5, ryPos);
    });

    y += aspectTotalH + Math.max(2.0, (isF4 ? 3.8 : 2.8) * sScale);

    // ========================================================
    // 6. D. CATATAN WALI KELAS
    // ========================================================
    const noteText = record.catatanWaliKelas?.trim() || '—';
    const noteFontSize = Math.max(6.0, (isF4 ? 8.8 : 8.4) * fScale);
    pdf.setFont('times', 'italic');
    pdf.setFontSize(noteFontSize);
    const noteLines = pdf.splitTextToSize(noteText, contentW - 18);
    const noteLineH = Math.max(2.5, 3.6 * sScale);
    const noteBoxH = Math.max(
      Math.max(8.5, (isF4 ? 15.5 : 13.2) * sScale),
      Math.max(5.0, 7.2 * sScale) + noteLines.length * noteLineH
    );

    pdf.setDrawColor(0, 0, 0);
    pdf.setLineWidth(0.26);
    pdf.roundedRect(marginX, y, contentW, noteBoxH, 1.3, 1.3, 'S');

    pdf.setFont('times', 'bold');
    pdf.setFontSize(Math.max(6.5, 9.2 * fScale));
    pdf.setTextColor(0, 0, 0);
    pdf.text('D. Catatan Wali Kelas', marginX + 3.8, y + Math.max(3.2, 4.4 * sScale));

    pdf.setFont('times', 'italic');
    pdf.setFontSize(noteFontSize);
    pdf.text(noteLines, marginX + contentW / 2, y + Math.max(6.0, 8.4 * sScale), {
      align: 'center',
      lineHeightFactor: 1.25,
    });

    y += noteBoxH + Math.max(2.2, (isF4 ? 4.4 : 3.4) * sScale);

    // ========================================================
    // 7. KEPUTUSAN (KHUSUS SEMESTER 2) & PENGESAHAN
    // ========================================================
    const drawSignaturePng = (
      sig: { imageUrl: string; widthMm: number; heightMm: number; offsetX: number; offsetY: number } | null,
      aspect: number,
      slotCenterX: number,
      lineY: number,
      maxW: number,
      maxH: number
    ) => {
      if (!sig?.imageUrl) return;
      try {
        let w = Math.min(maxW, (sig.widthMm || 26) * Math.max(0.65, d));
        let h = w / Math.max(0.3, aspect);
        if (h > maxH) {
          h = maxH;
          w = h * Math.max(0.3, aspect);
        }
        const x = slotCenterX - w / 2 + (sig.offsetX || 0) * Math.max(0.6, d);
        const yImg = lineY - h - 0.5 + (sig.offsetY || 0) * Math.max(0.6, d);
        pdf.addImage(sig.imageUrl, detectImageFormat(sig.imageUrl), x, yImg, w, h, undefined, 'FAST');
      } catch (err) {
        console.warn('Signature addImage notice:', err);
      }
    };

    let contentBottomY = y;

    if (isSemesterGenap) {
      // SEMESTER 2 (GENAP): Kotak E. Keputusan di kiri + Pengesahan 3 kolom di kanan
      const leftBoxW = 88;
      const boxH = Math.max(18, 26 * sScale);

      pdf.setDrawColor(0, 0, 0);
      pdf.setLineWidth(0.26);
      pdf.roundedRect(marginX, y, leftBoxW, boxH, 1.3, 1.3, 'S');

      pdf.setFont('times', 'bold');
      pdf.setFontSize(Math.max(6.6, 9.2 * fScale));
      pdf.text('E. Keputusan', marginX + 3.8, y + boxH * 0.19);
      pdf.setFontSize(Math.max(5.8, 7.9 * fScale));
      pdf.text('(Untuk Semester 2)', marginX + 3.8, y + boxH * 0.35);

      const innerDivX = marginX + 36.5;
      pdf.setLineWidth(0.2);
      pdf.line(innerDivX, y + boxH * 0.43, innerDivX, y + boxH - 2.0);

      const row1Y = y + boxH * 0.58;
      const row2Y = y + boxH * 0.81;
      const radioR = Math.max(1.15, 1.55 * fScale);

      pdf.setFont('times', record.keputusan?.status === 'naik' ? 'bold' : 'normal');
      pdf.setFontSize(Math.max(5.8, 7.9 * fScale));
      pdf.circle(marginX + 6.2, row1Y - 0.6, radioR, 'S');
      if (record.keputusan?.status === 'naik') {
        pdf.setFillColor(0, 0, 0);
        pdf.circle(marginX + 6.2, row1Y - 0.6, radioR * 0.56, 'F');
      }
      pdf.text('Naik Kelas', marginX + 9.2, row1Y);

      pdf.setFont('times', record.keputusan?.status === 'tinggal' ? 'bold' : 'normal');
      pdf.circle(marginX + 6.2, row2Y - 0.6, radioR, 'S');
      if (record.keputusan?.status === 'tinggal') {
        pdf.setFillColor(0, 0, 0);
        pdf.circle(marginX + 6.2, row2Y - 0.6, radioR * 0.56, 'F');
      }
      pdf.text('Tinggal di Kelas', marginX + 9.2, row2Y);

      const rxText = innerDivX + 2.6;
      const rxLineStart = innerDivX + 20.5;
      const rxLineEnd = marginX + leftBoxW - 2.6;
      pdf.setFont('times', 'normal');
      pdf.text('Kelas Tujuan :', rxText, row1Y);
      pdf.line(rxLineStart, row1Y + 0.7, rxLineEnd, row1Y + 0.7);
      if (record.keputusan?.kelasTujuan) {
        pdf.setFont('times', 'bold');
        pdf.text(String(record.keputusan.kelasTujuan).slice(0, 24), rxLineStart + 0.7, row1Y - 0.1);
      }

      pdf.setFont('times', 'normal');
      pdf.text('Keterangan   :', rxText, row2Y);
      pdf.line(rxLineStart, row2Y + 0.7, rxLineEnd, row2Y + 0.7);
      if (record.keputusan?.keterangan) {
        pdf.text(String(record.keputusan.keterangan).slice(0, 28), rxLineStart + 0.7, row2Y - 0.1);
      }

      // Pengesahan di kanan
      const signX = marginX + leftBoxW + 3.8;
      const signW = contentW - leftBoxW - 3.8;
      const colW = signW / 3;

      pdf.setFont('times', 'bold');
      pdf.setFontSize(Math.max(6.2, 8.5 * fScale));
      pdf.text(`${issuePlace}, ${issueDateFormatted}`, signX + signW / 2, y + Math.max(2.3, 3.1 * sScale), {
        align: 'center',
      });

      const labelY = y + Math.max(5.5, 7.9 * sScale);
      const lineY = y + Math.max(16.2, 23.6 * sScale);
      const nameY = lineY + Math.max(2.4, 3.2 * sScale);
      const nipY = nameY + Math.max(2.2, 2.8 * sScale);
      const hasAnyNip = Boolean(waliNip || principalNip);

      pdf.setLineWidth(0.2);
      pdf.line(signX + colW, labelY - 2.0, signX + colW, lineY + 3.8 * sScale);
      pdf.line(signX + colW * 2, labelY - 2.0, signX + colW * 2, lineY + 3.8 * sScale);

      const drawDottedLine = (x1: number, x2: number, yy: number) => {
        pdf.setLineDashPattern([0.5, 0.9], 0);
        pdf.line(x1, yy, x2, yy);
        pdf.setLineDashPattern([], 0);
      };

      pdf.setFont('times', 'normal');
      pdf.setFontSize(Math.max(5.6, 7.4 * fScale));
      pdf.text('Orang Tua/Wali Murid', signX + colW * 0.5, labelY, { align: 'center' });
      pdf.text('Wali Kelas', signX + colW * 1.5, labelY, { align: 'center' });
      pdf.text(principalRoleTitle, signX + colW * 2.5, labelY, { align: 'center' });

      const sigMaxH = Math.max(7.5, lineY - labelY - 1.4);
      drawSignaturePng(resolvedWaliSig, waliSigAspect, signX + colW * 1.5, lineY, colW - 2.5, sigMaxH);
      drawSignaturePng(resolvedPrincipalSig, principalSigAspect, signX + colW * 2.5, lineY, colW - 2.5, sigMaxH);

      drawDottedLine(signX + 1.8, signX + colW - 1.8, lineY);
      drawDottedLine(signX + colW + 1.8, signX + colW * 2 - 1.8, lineY);
      drawDottedLine(signX + colW * 2 + 1.8, signX + signW - 1.8, lineY);

      pdf.setFont('times', 'bold');
      pdf.setFontSize(Math.max(5.5, 7.1 * fScale));
      if (parentName) {
        pdf.text(parentName, signX + colW * 0.5, nameY, { align: 'center', maxWidth: colW - 2 });
      }
      pdf.text(waliName || '.....................', signX + colW * 1.5, nameY, { align: 'center', maxWidth: colW - 2 });
      pdf.text(principalName || '.....................', signX + colW * 2.5, nameY, { align: 'center', maxWidth: colW - 2 });

      pdf.setFont('times', 'normal');
      pdf.setFontSize(Math.max(4.9, 6.2 * fScale));
      if (waliNip) {
        pdf.text(`NIP. ${waliNip}`, signX + colW * 1.5, nipY, { align: 'center', maxWidth: colW - 2 });
      }
      if (principalNip) {
        pdf.text(`NIP. ${principalNip}`, signX + colW * 2.5, nipY, { align: 'center', maxWidth: colW - 2 });
      }

      contentBottomY = Math.max(y + boxH, hasAnyNip ? nipY + 1 : nameY + 1);
    } else {
      // SEMESTER 1 (GANJIL) — DILARANG menampilkan E. Keputusan / naik kelas / tinggal kelas
      const colW = contentW / 3;
      const topLineY = y + Math.max(2.3, 3.2 * sScale);
      const roleY = y + Math.max(5.2, 7.4 * sScale);
      const sigLineY = y + Math.max(16.0, (isF4 ? 26.0 : 23.2) * sScale);
      const nameY = sigLineY + Math.max(2.6, 3.6 * sScale);
      const nipY = nameY + Math.max(2.3, 3.2 * sScale);
      const hasAnyNip = Boolean(waliNip || principalNip);

      pdf.setDrawColor(0, 0, 0);
      pdf.setLineWidth(0.2);
      pdf.line(marginX + colW, topLineY - 1.2, marginX + colW, (hasAnyNip ? nipY : nameY) + 0.6);
      pdf.line(marginX + colW * 2, topLineY - 1.2, marginX + colW * 2, (hasAnyNip ? nipY : nameY) + 0.6);

      pdf.setFont('times', 'normal');
      pdf.setFontSize(Math.max(6.2, 8.4 * fScale));
      pdf.text('Mengetahui,', marginX + colW * 1.5, topLineY, { align: 'center' });
      pdf.setFont('times', 'bold');
      pdf.text(`${issuePlace}, ${issueDateFormatted}`, marginX + colW * 2.5, topLineY, { align: 'center' });

      pdf.setFont('times', 'bold');
      pdf.setFontSize(Math.max(6.2, 8.4 * fScale));
      pdf.text('Orang Tua/Wali Murid', marginX + colW * 0.5, roleY, { align: 'center' });
      pdf.text(principalRoleTitle, marginX + colW * 1.5, roleY, { align: 'center' });
      pdf.text('Wali Kelas', marginX + colW * 2.5, roleY, { align: 'center' });

      const sigMaxH = Math.max(8.0, sigLineY - roleY - 1.5);
      drawSignaturePng(resolvedPrincipalSig, principalSigAspect, marginX + colW * 1.5, sigLineY, 42, sigMaxH);
      drawSignaturePng(resolvedWaliSig, waliSigAspect, marginX + colW * 2.5, sigLineY, 42, sigMaxH);

      pdf.setLineDashPattern([0.6, 1.0], 0);
      pdf.line(marginX + 9, sigLineY, marginX + colW - 9, sigLineY);
      pdf.line(marginX + colW + 9, sigLineY, marginX + colW * 2 - 9, sigLineY);
      pdf.line(marginX + colW * 2 + 9, sigLineY, marginX + contentW - 9, sigLineY);
      pdf.setLineDashPattern([], 0);

      pdf.setFont('times', 'bold');
      pdf.setFontSize(Math.max(6.0, 8.1 * fScale));
      if (parentName) {
        pdf.text(parentName, marginX + colW * 0.5, nameY, { align: 'center', maxWidth: colW - 6 });
      }
      pdf.text(principalName || '.........................', marginX + colW * 1.5, nameY, { align: 'center', maxWidth: colW - 6 });
      pdf.text(waliName || '.........................', marginX + colW * 2.5, nameY, { align: 'center', maxWidth: colW - 6 });

      pdf.setFont('times', 'normal');
      pdf.setFontSize(Math.max(5.4, 7.1 * fScale));
      if (principalNip) {
        pdf.text(`NIP. ${principalNip}`, marginX + colW * 1.5, nipY, { align: 'center', maxWidth: colW - 6 });
      }
      if (waliNip) {
        pdf.text(`NIP. ${waliNip}`, marginX + colW * 2.5, nipY, { align: 'center', maxWidth: colW - 6 });
      }

      contentBottomY = hasAnyNip ? nipY + 1 : nameY + 1;
    }

    // ========================================================
    // 8. FOOTER SLOGAN (Halaman 1 Tunggal)
    // ========================================================
    pdf.setPage(1);
    pdf.setTextColor(0, 0, 0);
    if (identity.slogan?.trim()) {
      pdf.setFont('times', 'bolditalic');
      pdf.setFontSize(Math.max(8.5, (isF4 ? 13.5 : 12.2) * fScale));
      pdf.text(identity.slogan.trim(), marginX + 0.8, footerBaselineY);
    }

    pdf.setFont('times', 'normal');
    pdf.setFontSize(Math.max(5.8, 7.0 * fScale));
    pdf.setTextColor(65, 65, 65);
    const metaRight = `${record.studentName} · ${record.academicYear} · Semester ${record.semester === '2' ? 'Genap' : 'Ganjil'}`;
    pdf.text(metaRight, pageW - marginX, footerBaselineY, { align: 'right' });
    pdf.setTextColor(0, 0, 0);

    return { pdf, contentBottomY, maxContentY };
  };

  // Loop auto-fit deterministik: pilih kepadatan PALING LAPANG yang muat 100% dalam 1 halaman
  const densitySteps = [1.0, 0.95, 0.9, 0.85, 0.8, 0.75, 0.7, 0.65, 0.6, 0.55, 0.5, 0.45, 0.4];
  let bestAttempt = renderSinglePageAttempt(densitySteps[0]);
  if (bestAttempt.pdf.getNumberOfPages() === 1 && bestAttempt.contentBottomY <= bestAttempt.maxContentY) {
    return bestAttempt.pdf;
  }

  for (let i = 1; i < densitySteps.length; i++) {
    const attempt = renderSinglePageAttempt(densitySteps[i]);
    bestAttempt = attempt;
    if (attempt.pdf.getNumberOfPages() === 1 && attempt.contentBottomY <= attempt.maxContentY) {
      return attempt.pdf;
    }
  }

  // Jaring pengaman akhir jika daftar mapel sangat ekstrem: hapus halaman kosong tambahan bila ada
  while (bestAttempt.pdf.getNumberOfPages() > 1) {
    bestAttempt.pdf.deletePage(bestAttempt.pdf.getNumberOfPages());
  }

  return bestAttempt.pdf;
}

export async function downloadRaporPdf(params: GenerateRaporPdfParams): Promise<void> {
  const pdf = await buildRaporPdf(params);
  const safeName = (params.record.studentName || 'Siswa').replace(/[^a-zA-Z0-9_-]+/g, '_');
  const safeCls = (params.record.classId || 'Kelas').replace(/[^a-zA-Z0-9_-]+/g, '_');
  const safeYear = (params.record.academicYear || '2025-2026').replace(/[^0-9-]+/g, '-');
  const semLabel = params.record.semester === '2' ? 'Genap' : 'Ganjil';
  const fileName = `Rapor_${safeName}_${safeCls}_Sem${params.record.semester}_${semLabel}_${safeYear}_${params.paperSize}.pdf`;
  pdf.save(fileName);
}

export async function generateRaporPdfBlobUrl(params: GenerateRaporPdfParams): Promise<string> {
  const pdf = await buildRaporPdf(params);
  const blob = pdf.output('blob');
  return URL.createObjectURL(blob);
}
