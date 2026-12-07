/**
 * Generator PDF Rapor Resmi Berbasis Vektor Asli (jsPDF + jspdf-autotable)
 * - Bukan screenshot/gambar latar belakang — seluruh teks, garis, dan tabel vektor tajam saat dicetak.
 * - Mendukung A4 (210 × 297 mm Portrait) dan F4 (210 × 330 mm Portrait).
 * - Desain hitam putih resmi mengikuti dokumen acuan Sekolah Islam Miftahussalam.
 * - Mendukung logo sekolah (rasio asli), watermark abu-abu halus di setiap halaman,
 *   dan tanda tangan PNG alpha transparan asli tanpa kotak putih.
 * - Aturan wajib: Semester 1 (Ganjil) TIDAK menampilkan bagian E. Keputusan Kenaikan Kelas.
 * - Otomatis menambah halaman & nomor halaman jika konten lebih dari 1 halaman.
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
import { makeFaintGrayscaleWatermarkDataUrl } from './signatureProcessor';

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
  const clean = (hex || '#9ca3af').replace('#', '').trim();
  if (clean.length === 3) {
    return [
      parseInt(clean[0] + clean[0], 16) || 156,
      parseInt(clean[1] + clean[1], 16) || 163,
      parseInt(clean[2] + clean[2], 16) || 175,
    ];
  }
  if (clean.length === 6) {
    return [
      parseInt(clean.slice(0, 2), 16) || 156,
      parseInt(clean.slice(2, 4), 16) || 163,
      parseInt(clean.slice(4, 6), 16) || 175,
    ];
  }
  return [156, 163, 175];
}

/** Gambar ikon vektor kecil monokrom untuk judul bagian */
function drawBookIcon(pdf: jsPDF, x: number, y: number) {
  pdf.setFillColor(0, 0, 0);
  pdf.setDrawColor(0, 0, 0);
  pdf.setLineWidth(0.2);
  pdf.rect(x, y - 2.6, 1.9, 2.5, 'F');
  pdf.rect(x + 2.2, y - 2.6, 1.9, 2.5, 'F');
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
 * Bangun instance jsPDF rapor resmi (dapat diunduh, dibuka sebagai blob URL, atau dicetak)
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
  const marginX = 11;
  const contentW = pageW - marginX * 2; // 188 mm
  const marginTop = isF4 ? 11.5 : 9.5;
  const footerReserve = 15;

  const pdf = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: [pageW, pageH],
    compress: true,
  });

  // Pre-compute aspect ratios & faint grayscale watermark image
  let logoAspect = logo.aspectRatio || 1;
  if (logo.imageUrl) {
    logoAspect = await getNaturalAspectRatio(logo.imageUrl);
  }

  let preparedWatermarkImg: { dataUrl: string; aspectRatio: number } | null = null;
  const wmEnabled = watermark.enabled && watermark.type !== 'none';
  if (wmEnabled && (watermark.type === 'logo' || watermark.type === 'logo_and_text')) {
    const rawWm = watermark.useSchoolLogo ? logo.imageUrl : watermark.customImageUrl;
    if (rawWm) {
      preparedWatermarkImg = await makeFaintGrayscaleWatermarkDataUrl(
        rawWm,
        watermark.opacity ?? 0.06
      );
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

  // Helper gambar watermark di halaman tertentu (harus halus di bawah teks/tabel)
  const drawWatermarkOnCurrentPage = () => {
    if (!wmEnabled) return;
    const cx = pageW / 2;
    const cy = pageH / 2;
    const wmAngle =
      watermark.position === 'diagonal'
        ? -(watermark.rotation || -30) // jsPDF angle CCW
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
          const [r, g, b] = hexToRgb(watermark.color || '#9ca3af');
          // Campur warna ke putih sesuai opacity agar benar-benar halus pada semua PDF viewer & printer B&W
          const op = Math.max(0.04, Math.min(0.22, watermark.opacity ?? 0.08));
          const mixR = Math.round(255 - (255 - r) * op * 2.2);
          const mixG = Math.round(255 - (255 - g) * op * 2.2);
          const mixB = Math.round(255 - (255 - b) * op * 2.2);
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
  };

  // Gambar watermark pada halaman pertama SEBELUM teks & tabel agar selalu berada di lapisan belakang
  drawWatermarkOnCurrentPage();

  // ========================================================
  // 1. KOP & LOGO SEKOLAH
  // ========================================================
  let y = marginTop;
  const logoW = Math.max(14, Math.min(42, logo.widthMm || 27));
  const logoH = Math.min(34, logoW / Math.max(0.3, logoAspect));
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
        y += logoH + 2.5;
      } else if (logo.position === 'right') {
        pdf.addImage(
          logo.imageUrl,
          fmt,
          pageW - marginX - actualLogoW - 2 + (logo.offsetX || 0),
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
          marginX + 2 + (logo.offsetX || 0),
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

  const titleCenterX =
    logo.imageUrl && logo.position === 'left'
      ? pageW / 2 + 5
      : logo.imageUrl && logo.position === 'right'
        ? pageW / 2 - 5
        : pageW / 2;

  let titleY = y + 4.5;
  pdf.setTextColor(0, 0, 0);
  if (identity.namaYayasan?.trim()) {
    pdf.setFont('times', 'bold');
    pdf.setFontSize(8.5);
    pdf.text(identity.namaYayasan.trim().toUpperCase(), titleCenterX, titleY - 1, { align: 'center' });
    titleY += 3.8;
  }

  pdf.setFont('times', 'bold');
  pdf.setFontSize(16);
  pdf.text('LAPORAN HASIL BELAJAR SISWA', titleCenterX, titleY, { align: 'center' });
  titleY += 6.2;

  pdf.setFontSize(13);
  pdf.text((identity.namaSekolah || 'SEKOLAH ISLAM MIFTAHUSSALAM').toUpperCase(), titleCenterX, titleY, {
    align: 'center',
  });
  titleY += 5.8;

  if (identity.subLokasi?.trim()) {
    pdf.setFontSize(13);
    pdf.text(identity.subLokasi.trim().toUpperCase(), titleCenterX, titleY, { align: 'center' });
    titleY += 4.5;
  }

  const contactLine = [
    identity.nomorTelepon?.trim() ? `Telp. ${identity.nomorTelepon.trim()}` : '',
    identity.emailSekolah?.trim() ? `Email: ${identity.emailSekolah.trim()}` : '',
  ]
    .filter(Boolean)
    .join('  |  ');
  if (contactLine) {
    pdf.setFont('times', 'normal');
    pdf.setFontSize(7.5);
    pdf.text(contactLine, titleCenterX, titleY, { align: 'center' });
    titleY += 3.5;
  }

  const headerBottom =
    logo.imageUrl && logo.position !== 'center' ? Math.max(titleY, y + logoH + 2) : titleY;
  y = headerBottom + (isF4 ? 3 : 2);

  // ========================================================
  // 2. IDENTITAS SISWA (2 Kolom dengan garis vertikal tipis)
  // ========================================================
  const idStartY = y;
  const dividerX = marginX + contentW * 0.6;
  const leftLabelW = 29;
  const leftValX = marginX + leftLabelW + 3;
  const leftValMaxW = dividerX - leftValX - 4;

  const rightX = dividerX + 6;
  const rightLabelW = 28;
  const rightValX = rightX + rightLabelW + 3;
  const rightValMaxW = marginX + contentW - rightValX;

  pdf.setFontSize(isF4 ? 9.3 : 8.9);
  const lineStep = isF4 ? 4.6 : 4.25;

  let ly = idStartY + 3.2;
  const leftRows: Array<[string, string, boolean?]> = [
    ['Nama Siswa', record.studentName || '-', true],
    ['NISN', formatNisnClean(record.nisn), false],
    ['Nama Sekolah', identity.namaSekolah || '-', false],
    ['Alamat Sekolah', identity.alamatSekolah || '-', false],
  ];

  for (const [label, value, bold] of leftRows) {
    pdf.setFont('times', 'normal');
    pdf.text(label, marginX + 1, ly);
    pdf.text(':', marginX + leftLabelW, ly);
    pdf.setFont('times', bold ? 'bold' : 'normal');
    const wrapped = pdf.splitTextToSize(value, leftValMaxW);
    pdf.text(wrapped, leftValX, ly);
    ly += Math.max(1, wrapped.length) * lineStep;
  }

  let ry = idStartY + 3.2;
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

  const idEndY = Math.max(ly, ry) - 1.5;
  pdf.setDrawColor(0, 0, 0);
  pdf.setLineWidth(0.28);
  pdf.line(dividerX, idStartY + 0.5, dividerX, idEndY);

  y = idEndY + (isF4 ? 5 : 3.8);

  // Ukuran kolom simetris untuk Tabel A dan Tabel B (Total = 188 mm)
  const colWidths = {
    no: 11,
    mapel: 85,
    kkm: 19,
    angka: 22,
    predikat: 23,
    avg: 28,
  };
  const cellPadY = isF4 ? 1.8 : 1.3;
  const tableFontSize = isF4 ? 9.1 : 8.6;

  // ========================================================
  // 3. A. PENGEMBANGAN KOMPETENSI DASAR
  // ========================================================
  drawBookIcon(pdf, marginX + 2, y);
  pdf.setFont('times', 'bold');
  pdf.setFontSize(10);
  pdf.setTextColor(0, 0, 0);
  pdf.text('A. Pengembangan Kompetensi Dasar', marginX + 8, y);
  y += 1.8;

  const totalsKD = computeTableTotals(itemsKD, record.scoresKD || {}, classAvgKD, predicateRules);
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
          { content: `${ch.label}.  ${ch.name}`, styles: { halign: 'left', cellPadding: { top: cellPadY, bottom: cellPadY, left: 3.5, right: 2 } } },
          { content: kkmText, styles: { halign: 'center' } },
          { content: hasVal ? formatScoreId(entry.nilai) : '-', styles: { halign: 'center' } },
          { content: hasVal ? computePredicate(entry.nilai, predicateRules) : '-', styles: { halign: 'center' } },
          { content: cAvg !== null && cAvg !== undefined ? formatScoreId(cAvg) : '-', styles: { halign: 'center' } },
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
        { content: hasVal ? formatScoreId(entry.nilai) : '-', styles: { halign: 'center' } },
        { content: hasVal ? computePredicate(entry.nilai, predicateRules) : '-', styles: { halign: 'center' } },
        { content: cAvg !== null && cAvg !== undefined ? formatScoreId(cAvg) : '-', styles: { halign: 'center' } },
      ]);
    }
  });

  bodyKD.push([
    { content: 'Jumlah', colSpan: 2, styles: { halign: 'center', fontStyle: 'bold', fillColor: [250, 250, 250] } },
    { content: '', styles: { fillColor: [250, 250, 250] } },
    { content: formatSummaryScoreId(totalsKD.sumNilai), styles: { halign: 'center', fontStyle: 'bold', fillColor: [250, 250, 250] } },
    { content: '', styles: { fillColor: [250, 250, 250] } },
    { content: formatSummaryScoreId(totalsKD.sumClassAvg), styles: { halign: 'center', fontStyle: 'bold', fillColor: [250, 250, 250] } },
  ]);
  bodyKD.push([
    { content: 'Rata-rata', colSpan: 2, styles: { halign: 'center', fontStyle: 'bold', fillColor: [250, 250, 250] } },
    { content: '', styles: { fillColor: [250, 250, 250] } },
    { content: formatSummaryScoreId(totalsKD.avgNilai), styles: { halign: 'center', fontStyle: 'bold', fillColor: [250, 250, 250] } },
    { content: totalsKD.avgPredikat, styles: { halign: 'center', fontStyle: 'bold', fillColor: [250, 250, 250] } },
    { content: formatSummaryScoreId(totalsKD.avgClassAvg), styles: { halign: 'center', fontStyle: 'bold', fillColor: [250, 250, 250] } },
  ]);

  let lastWatermarkPage = 1;
  const ensurePageWatermark = () => {
    const cur = pdf.getNumberOfPages();
    if (cur > lastWatermarkPage) {
      lastWatermarkPage = cur;
      drawWatermarkOnCurrentPage();
    }
  };

  autoTable(pdf, {
    startY: y,
    margin: { left: marginX, right: marginX, top: 14, bottom: footerReserve },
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
      lineWidth: 0.24,
      cellPadding: { top: cellPadY, bottom: cellPadY, left: 2, right: 2 },
      valign: 'middle',
      fillColor: false as any,
    },
    headStyles: {
      fillColor: [247, 247, 247],
      textColor: [0, 0, 0],
      fontStyle: 'bold',
      lineColor: [0, 0, 0],
      lineWidth: 0.26,
      cellPadding: { top: 1.15, bottom: 1.15, left: 1.5, right: 1.5 },
    },
    columnStyles: {
      0: { cellWidth: colWidths.no },
      1: { cellWidth: colWidths.mapel },
      2: { cellWidth: colWidths.kkm },
      3: { cellWidth: colWidths.angka },
      4: { cellWidth: colWidths.predikat },
      5: { cellWidth: colWidths.avg },
    },
    willDrawPage: () => {
      ensurePageWatermark();
    },
  });

  y = ((pdf as any).lastAutoTable?.finalY || y + 60) + (isF4 ? 5.5 : 4.2);

  // ========================================================
  // 4. B. MATA PELAJARAN CIRI KHUSUS
  // ========================================================
  if (y + 30 > pageH - footerReserve) {
    pdf.addPage([pageW, pageH], 'portrait');
    ensurePageWatermark();
    y = 14;
  }

  drawBookIcon(pdf, marginX + 2, y);
  pdf.setFont('times', 'bold');
  pdf.setFontSize(10);
  pdf.setTextColor(0, 0, 0);
  pdf.text('B. Mata Pelajaran Ciri Khusus', marginX + 8, y);
  y += 1.8;

  const totalsCK = computeTableTotals(itemsCK, record.scoresCK || {}, classAvgCK, predicateRules);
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
      { content: hasVal ? formatScoreId(entry.nilai) : '-', styles: { halign: 'center' } },
      { content: hasVal ? computePredicate(entry.nilai, predicateRules) : '-', styles: { halign: 'center' } },
      { content: cAvg !== null && cAvg !== undefined ? formatScoreId(cAvg) : '-', styles: { halign: 'center' } },
    ];
  });

  bodyCK.push([
    { content: 'Jumlah', colSpan: 2, styles: { halign: 'center', fontStyle: 'bold', fillColor: [250, 250, 250] } },
    { content: '', styles: { fillColor: [250, 250, 250] } },
    { content: formatSummaryScoreId(totalsCK.sumNilai), styles: { halign: 'center', fontStyle: 'bold', fillColor: [250, 250, 250] } },
    { content: '', styles: { fillColor: [250, 250, 250] } },
    { content: formatSummaryScoreId(totalsCK.sumClassAvg), styles: { halign: 'center', fontStyle: 'bold', fillColor: [250, 250, 250] } },
  ]);
  bodyCK.push([
    { content: 'Rata-rata', colSpan: 2, styles: { halign: 'center', fontStyle: 'bold', fillColor: [250, 250, 250] } },
    { content: '', styles: { fillColor: [250, 250, 250] } },
    { content: formatSummaryScoreId(totalsCK.avgNilai), styles: { halign: 'center', fontStyle: 'bold', fillColor: [250, 250, 250] } },
    { content: totalsCK.avgPredikat, styles: { halign: 'center', fontStyle: 'bold', fillColor: [250, 250, 250] } },
    { content: formatSummaryScoreId(totalsCK.avgClassAvg), styles: { halign: 'center', fontStyle: 'bold', fillColor: [250, 250, 250] } },
  ]);

  autoTable(pdf, {
    startY: y,
    margin: { left: marginX, right: marginX, top: 14, bottom: footerReserve },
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
      lineWidth: 0.24,
      cellPadding: { top: cellPadY, bottom: cellPadY, left: 2, right: 2 },
      valign: 'middle',
      fillColor: false as any,
    },
    headStyles: {
      fillColor: [247, 247, 247],
      textColor: [0, 0, 0],
      fontStyle: 'bold',
      lineColor: [0, 0, 0],
      lineWidth: 0.26,
      cellPadding: { top: 1.15, bottom: 1.15, left: 1.5, right: 1.5 },
    },
    columnStyles: {
      0: { cellWidth: colWidths.no },
      1: { cellWidth: colWidths.mapel },
      2: { cellWidth: colWidths.kkm },
      3: { cellWidth: colWidths.angka },
      4: { cellWidth: colWidths.predikat },
      5: { cellWidth: colWidths.avg },
    },
    willDrawPage: () => {
      ensurePageWatermark();
    },
  });

  y = ((pdf as any).lastAutoTable?.finalY || y + 40) + (isF4 ? 5.5 : 4.2);

  // ========================================================
  // 5. C. ASPEK KEHADIRAN, AKHLAK & PENGUASAAN HAFALAN
  // ========================================================
  const maxAspectRows = Math.max(3, akhlakAspects.length, hafalanAspects.length);
  const aspectRowH = isF4 ? 4.3 : 3.9;
  const aspectHeadH = 6.2;
  const aspectBodyH = maxAspectRows * aspectRowH + 3.8;
  const aspectTotalH = aspectHeadH + aspectBodyH;

  if (y + aspectTotalH + 6 > pageH - footerReserve) {
    pdf.addPage([pageW, pageH], 'portrait');
    ensurePageWatermark();
    y = 14;
  }

  drawStarIcon(pdf, marginX + 3.8, y - 1.1, 1.6);
  pdf.setFont('times', 'bold');
  pdf.setFontSize(10);
  pdf.setTextColor(0, 0, 0);
  pdf.text('C. Aspek Kehadiran, Akhlak & Penguasaan Hafalan', marginX + 8, y);
  y += 1.8;

  const cW1 = contentW * 0.34;
  const cW2 = contentW * 0.32;
  const cW3 = contentW - cW1 - cW2;

  // Header latar abu sangat muda
  pdf.setFillColor(247, 247, 247);
  pdf.rect(marginX, y, contentW, aspectHeadH, 'F');

  // Kotak luar dengan sudut sedikit membulat
  pdf.setDrawColor(0, 0, 0);
  pdf.setLineWidth(0.28);
  pdf.roundedRect(marginX, y, contentW, aspectTotalH, 1.5, 1.5, 'S');
  pdf.setLineWidth(0.24);
  pdf.line(marginX, y + aspectHeadH, marginX + contentW, y + aspectHeadH);
  pdf.line(marginX + cW1, y, marginX + cW1, y + aspectTotalH);
  pdf.line(marginX + cW1 + cW2, y, marginX + cW1 + cW2, y + aspectTotalH);

  pdf.setFont('times', 'bold');
  pdf.setFontSize(isF4 ? 9.1 : 8.7);
  pdf.text('Kehadiran', marginX + cW1 / 2, y + 4.3, { align: 'center' });
  pdf.text('Akhlak', marginX + cW1 + cW2 / 2, y + 4.3, { align: 'center' });
  pdf.text('Penguasaan Hafalan', marginX + cW1 + cW2 + cW3 / 2, y + 4.3, { align: 'center' });

  pdf.setFontSize(isF4 ? 8.8 : 8.4);
  const bodyTop = y + aspectHeadH + 4.5;

  // Kolom 1: Kehadiran
  const attList: Array<[string, number | '' | undefined]> = [
    ['Sakit', record.kehadiran?.sakit],
    ['Izin', record.kehadiran?.izin],
    ['Alpa', record.kehadiran?.alpa],
  ];
  attList.forEach(([lbl, val], i) => {
    const ryPos = bodyTop + i * (aspectRowH + 0.4);
    pdf.setFont('times', 'normal');
    pdf.text(lbl, marginX + 12, ryPos);
    pdf.text(':', marginX + 36, ryPos);
    pdf.text(val === '' || val === undefined || val === null ? '-' : String(val), marginX + 41, ryPos);
  });

  // Kolom 2: Akhlak
  akhlakAspects.forEach((asp, i) => {
    const ryPos = bodyTop + i * aspectRowH;
    pdf.setFont('times', 'normal');
    pdf.text(asp, marginX + cW1 + 7, ryPos);
    pdf.text(':', marginX + cW1 + 40, ryPos);
    pdf.setFont('times', 'bold');
    pdf.text(record.akhlak?.[asp] || '-', marginX + cW1 + 44, ryPos);
  });

  // Kolom 3: Penguasaan Hafalan
  hafalanAspects.forEach((asp, i) => {
    const ryPos = bodyTop + i * aspectRowH;
    pdf.setFont('times', 'normal');
    pdf.text(asp, marginX + cW1 + cW2 + 7, ryPos);
    pdf.text(':', marginX + cW1 + cW2 + 41, ryPos);
    pdf.setFont('times', 'bold');
    pdf.text(record.hafalan?.[asp] || '-', marginX + cW1 + cW2 + 45, ryPos);
  });

  y += aspectTotalH + (isF4 ? 4.2 : 3.2);

  // ========================================================
  // 6. D. CATATAN WALI KELAS
  // ========================================================
  const noteText = record.catatanWaliKelas?.trim() || '—';
  pdf.setFont('times', 'italic');
  pdf.setFontSize(isF4 ? 9 : 8.6);
  const noteLines = pdf.splitTextToSize(noteText, contentW - 22);
  const noteBoxH = Math.max(isF4 ? 17.5 : 15, 8.2 + noteLines.length * 4.0);

  // Cek ruang untuk Catatan + Pengesahan bersama-sama agar tidak terpotong jelek
  const signBlockNeeded = isSemesterGenap ? 34 : 36;
  if (y + noteBoxH + signBlockNeeded > pageH - footerReserve) {
    pdf.addPage([pageW, pageH], 'portrait');
    ensurePageWatermark();
    y = 14;
  }

  pdf.setDrawColor(0, 0, 0);
  pdf.setLineWidth(0.28);
  pdf.roundedRect(marginX, y, contentW, noteBoxH, 1.5, 1.5, 'S');

  pdf.setFont('times', 'bold');
  pdf.setFontSize(9.5);
  pdf.setTextColor(0, 0, 0);
  pdf.text('D. Catatan Wali Kelas', marginX + 4, y + 4.8);

  pdf.setFont('times', 'italic');
  pdf.setFontSize(isF4 ? 9 : 8.6);
  pdf.text(noteLines, marginX + contentW / 2, y + 9.4, { align: 'center', lineHeightFactor: 1.32 });

  y += noteBoxH + (isF4 ? 5 : 3.8);

  // ========================================================
  // 7. KEPUTUSAN (KHUSUS SEMESTER 2) & PENGESAHAN
  // ========================================================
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
      let w = Math.min(maxW, sig.widthMm || 28);
      let h = w / Math.max(0.3, aspect);
      if (h > maxH) {
        h = maxH;
        w = h * Math.max(0.3, aspect);
      }
      const x = slotCenterX - w / 2 + (sig.offsetX || 0);
      const yImg = lineY - h - 0.6 + (sig.offsetY || 0);
      pdf.addImage(sig.imageUrl, detectImageFormat(sig.imageUrl), x, yImg, w, h, undefined, 'FAST');
    } catch (err) {
      console.warn('Signature addImage notice:', err);
    }
  };

  if (isSemesterGenap) {
    // SEMESTER 2 (GENAP): Kotak E. Keputusan di kiri + Pengesahan 3 kolom di kanan
    const leftBoxW = 88;
    const boxH = 27.5;

    pdf.setDrawColor(0, 0, 0);
    pdf.setLineWidth(0.28);
    pdf.roundedRect(marginX, y, leftBoxW, boxH, 1.5, 1.5, 'S');

    pdf.setFont('times', 'bold');
    pdf.setFontSize(9.5);
    pdf.text('E. Keputusan', marginX + 4, y + 5.2);
    pdf.setFontSize(8.2);
    pdf.text('(Untuk Semester 2)', marginX + 4, y + 9.6);

    const innerDivX = marginX + 36.5;
    pdf.setLineWidth(0.22);
    pdf.line(innerDivX, y + 11.8, innerDivX, y + boxH - 2.6);

    // Pilihan radio Naik Kelas / Tinggal di Kelas
    pdf.setFont('times', record.keputusan?.status === 'naik' ? 'bold' : 'normal');
    pdf.setFontSize(8.1);
    pdf.circle(marginX + 6.3, y + 15.2, 1.65, 'S');
    if (record.keputusan?.status === 'naik') {
      pdf.setFillColor(0, 0, 0);
      pdf.circle(marginX + 6.3, y + 15.2, 0.95, 'F');
    }
    pdf.text('Naik Kelas', marginX + 9.4, y + 16.1);

    pdf.setFont('times', record.keputusan?.status === 'tinggal' ? 'bold' : 'normal');
    pdf.circle(marginX + 6.3, y + 21.6, 1.65, 'S');
    if (record.keputusan?.status === 'tinggal') {
      pdf.setFillColor(0, 0, 0);
      pdf.circle(marginX + 6.3, y + 21.6, 0.95, 'F');
    }
    pdf.text('Tinggal di Kelas', marginX + 9.4, y + 22.5);

    // Kelas Tujuan & Keterangan
    const rxText = innerDivX + 2.8;
    const rxLineStart = innerDivX + 21;
    const rxLineEnd = marginX + leftBoxW - 2.8;
    pdf.setFont('times', 'normal');
    pdf.text('Kelas Tujuan :', rxText, y + 16.1);
    pdf.line(rxLineStart, y + 16.8, rxLineEnd, y + 16.8);
    if (record.keputusan?.kelasTujuan) {
      pdf.setFont('times', 'bold');
      pdf.text(String(record.keputusan.kelasTujuan).slice(0, 22), rxLineStart + 0.8, y + 15.9);
    }

    pdf.setFont('times', 'normal');
    pdf.text('Keterangan   :', rxText, y + 22.5);
    pdf.line(rxLineStart, y + 23.2, rxLineEnd, y + 23.2);
    if (record.keputusan?.keterangan) {
      pdf.text(String(record.keputusan.keterangan).slice(0, 26), rxLineStart + 0.8, y + 22.3);
    }

    // Pengesahan di kanan
    const signX = marginX + leftBoxW + 4;
    const signW = contentW - leftBoxW - 4; // 96 mm
    const colW = signW / 3;

    pdf.setFont('times', 'bold');
    pdf.setFontSize(8.7);
    pdf.text(`${issuePlace}, ${issueDateFormatted}`, signX + signW / 2, y + 3.2, { align: 'center' });

    const labelY = y + 8.5;
    const lineY = y + 25.2;

    pdf.setLineWidth(0.22);
    pdf.line(signX + colW, labelY - 2.5, signX + colW, lineY + 4.2);
    pdf.line(signX + colW * 2, labelY - 2.5, signX + colW * 2, lineY + 4.2);

    const drawDottedLine = (x1: number, x2: number, yy: number) => {
      pdf.setLineDashPattern([0.5, 0.9], 0);
      pdf.line(x1, yy, x2, yy);
      pdf.setLineDashPattern([], 0);
    };

    pdf.setFont('times', 'normal');
    pdf.setFontSize(7.6);
    pdf.text('Orang Tua/Wali Murid', signX + colW * 0.5, labelY, { align: 'center' });
    pdf.text('Wali Kelas', signX + colW * 1.5, labelY, { align: 'center' });
    pdf.text(principalRoleTitle, signX + colW * 2.5, labelY, { align: 'center' });

    // Tanda tangan PNG transparan Wali Kelas & Kepala Sekolah
    drawSignaturePng(resolvedWaliSig, waliSigAspect, signX + colW * 1.5, lineY, colW - 3, 14.5);
    drawSignaturePng(resolvedPrincipalSig, principalSigAspect, signX + colW * 2.5, lineY, colW - 3, 14.5);

    drawDottedLine(signX + 2, signX + colW - 2, lineY);
    drawDottedLine(signX + colW + 2, signX + colW * 2 - 2, lineY);
    drawDottedLine(signX + colW * 2 + 2, signX + signW - 2, lineY);

    pdf.setFont('times', 'bold');
    pdf.setFontSize(7.3);
    if (parentName) {
      pdf.text(parentName, signX + colW * 0.5, lineY + 3.4, { align: 'center', maxWidth: colW - 2 });
    }
    pdf.text(waliName || '.....................', signX + colW * 1.5, lineY + 3.4, { align: 'center', maxWidth: colW - 2 });
    pdf.text(principalName || '.....................', signX + colW * 2.5, lineY + 3.4, { align: 'center', maxWidth: colW - 2 });

    pdf.setFont('times', 'normal');
    pdf.setFontSize(6.4);
    if (waliNip) {
      pdf.text(`NIP. ${waliNip}`, signX + colW * 1.5, lineY + 6.4, { align: 'center', maxWidth: colW - 2 });
    }
    if (principalNip) {
      pdf.text(`NIP. ${principalNip}`, signX + colW * 2.5, lineY + 6.4, { align: 'center', maxWidth: colW - 2 });
    }
  } else {
    // SEMESTER 1 (GANJIL) — DILARANG menampilkan E. Keputusan / naik kelas / tinggal kelas
    // Layout penuh 3 kolom seimbang tanpa ruang kosong
    const colW = contentW / 3;
    const topLineY = y + 3.5;
    const roleY = y + 8.0;
    const sigLineY = y + (isF4 ? 27.5 : 25.0);

    pdf.setDrawColor(0, 0, 0);
    pdf.setLineWidth(0.22);
    pdf.line(marginX + colW, topLineY - 1.5, marginX + colW, sigLineY + 6.5);
    pdf.line(marginX + colW * 2, topLineY - 1.5, marginX + colW * 2, sigLineY + 6.5);

    pdf.setFont('times', 'normal');
    pdf.setFontSize(8.6);
    pdf.text('Mengetahui,', marginX + colW * 1.5, topLineY, { align: 'center' });
    pdf.setFont('times', 'bold');
    pdf.text(`${issuePlace}, ${issueDateFormatted}`, marginX + colW * 2.5, topLineY, { align: 'center' });

    pdf.setFont('times', 'bold');
    pdf.setFontSize(8.6);
    pdf.text('Orang Tua/Wali Murid', marginX + colW * 0.5, roleY, { align: 'center' });
    pdf.text(principalRoleTitle, marginX + colW * 1.5, roleY, { align: 'center' });
    pdf.text('Wali Kelas', marginX + colW * 2.5, roleY, { align: 'center' });

    drawSignaturePng(resolvedPrincipalSig, principalSigAspect, marginX + colW * 1.5, sigLineY, 44, isF4 ? 17.5 : 15.5);
    drawSignaturePng(resolvedWaliSig, waliSigAspect, marginX + colW * 2.5, sigLineY, 44, isF4 ? 17.5 : 15.5);

    pdf.setLineDashPattern([0.6, 1.0], 0);
    pdf.line(marginX + 9, sigLineY, marginX + colW - 9, sigLineY);
    pdf.line(marginX + colW + 9, sigLineY, marginX + colW * 2 - 9, sigLineY);
    pdf.line(marginX + colW * 2 + 9, sigLineY, marginX + contentW - 9, sigLineY);
    pdf.setLineDashPattern([], 0);

    pdf.setFont('times', 'bold');
    pdf.setFontSize(8.3);
    if (parentName) {
      pdf.text(parentName, marginX + colW * 0.5, sigLineY + 3.8, { align: 'center', maxWidth: colW - 6 });
    }
    pdf.text(principalName || '.........................', marginX + colW * 1.5, sigLineY + 3.8, { align: 'center', maxWidth: colW - 6 });
    pdf.text(waliName || '.........................', marginX + colW * 2.5, sigLineY + 3.8, { align: 'center', maxWidth: colW - 6 });

    pdf.setFont('times', 'normal');
    pdf.setFontSize(7.3);
    if (principalNip) {
      pdf.text(`NIP. ${principalNip}`, marginX + colW * 1.5, sigLineY + 7.2, { align: 'center', maxWidth: colW - 6 });
    }
    if (waliNip) {
      pdf.text(`NIP. ${waliNip}`, marginX + colW * 2.5, sigLineY + 7.2, { align: 'center', maxWidth: colW - 6 });
    }
  }

  // ========================================================
  // 8. FOOTER SLOGAN & NOMOR HALAMAN OTOMATIS (JIKA > 1 HAL)
  // ========================================================
  const totalPages = pdf.getNumberOfPages();
  for (let p = 1; p <= totalPages; p++) {
    pdf.setPage(p);
    pdf.setTextColor(0, 0, 0);

    // Header mini konsisten untuk halaman lanjutan (> 1)
    if (p > 1) {
      pdf.setFont('times', 'bold');
      pdf.setFontSize(8);
      pdf.text(
        `${(identity.namaSekolah || 'SEKOLAH ISLAM MIFTAHUSSALAM').toUpperCase()} — RAPOR ${record.studentName.toUpperCase()}`,
        marginX,
        8.5
      );
      pdf.setFont('times', 'normal');
      pdf.text(
        `${formatClassOfficialLabel(record.classId)} | Semester ${record.semester === '2' ? 'Genap' : 'Ganjil'} ${record.academicYear}`,
        pageW - marginX,
        8.5,
        { align: 'right' }
      );
      pdf.setDrawColor(0, 0, 0);
      pdf.setLineWidth(0.25);
      pdf.line(marginX, 10, pageW - marginX, 10);
    }

    // Slogan kiri bawah pada halaman terakhir (atau semua halaman agar resmi)
    if (p === totalPages && identity.slogan?.trim()) {
      pdf.setFont('times', 'bolditalic');
      pdf.setFontSize(isF4 ? 14 : 13);
      pdf.text(identity.slogan.trim(), marginX + 1, pageH - 8.5);
    }

    // Metadata kecil kanan bawah + nomor halaman otomatis jika > 1 halaman
    pdf.setFont('times', 'normal');
    pdf.setFontSize(7.2);
    pdf.setTextColor(65, 65, 65);
    const metaRight =
      totalPages > 1
        ? `${record.studentName} · Sem. ${record.semester} (${record.academicYear}) · Halaman ${p} dari ${totalPages}`
        : `${record.studentName} · ${record.academicYear} · Semester ${record.semester === '2' ? 'Genap' : 'Ganjil'}`;
    pdf.text(metaRight, pageW - marginX, pageH - 8.5, { align: 'right' });
    pdf.setTextColor(0, 0, 0);
  }

  return pdf;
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
