import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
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
} from '../../lib/raporTypes';
import { isMtsClass } from '../../lib/schoolClasses';
import { makeFaintWatermarkDataUrl } from '../../lib/signatureProcessor';

export interface RaporDocumentViewProps {
  record: RaporRecord;
  settings: RaporSettingsData;
  classAvgKD: Record<string, number | null>;
  classAvgCK: Record<string, number | null>;
  waliSignature?: RaporSignatureRecord | null;
  principalSignature?: RaporSignatureRecord | null;
  paperSize: RaporPaperSize;
  /** Jika true dan rapor sudah final, gunakan snapshot arsip agar perubahan ttd/desain baru tidak mengubah arsip lama */
  respectFinalSnapshot?: boolean;
  /** Skala visual untuk pratinjau layar (1 = ukuran penuh mm) */
  scale?: number;
  className?: string;
  id?: string;
}

/** Ikon monokrom tipis resmi sesuai gambar acuan rapor */
const BookIcon = () => (
  <svg width="14" height="11" viewBox="0 0 24 18" fill="none" className="inline-block shrink-0" aria-hidden="true">
    <path d="M1 2.5C1 1.7 1.7 1 2.5 1H9C10.7 1 12 2.3 12 4V16.5C12 15.7 10.9 15 9.5 15H2.5C1.7 15 1 14.3 1 13.5V2.5Z" fill="#000" />
    <path d="M23 2.5C23 1.7 22.3 1 21.5 1H15C13.3 1 12 2.3 12 4V16.5C12 15.7 13.1 15 14.5 15H21.5C22.3 15 23 14.3 23 13.5V2.5Z" fill="#000" />
    <line x1="12" y1="3" x2="12" y2="16.5" stroke="#fff" strokeWidth="1.2" />
  </svg>
);

const StarIcon = () => (
  <svg width="12" height="12" viewBox="0 0 24 24" fill="#000" className="inline-block shrink-0" aria-hidden="true">
    <path d="M12 2l2.9 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l7.1-1.01L12 2z" />
  </svg>
);

const UsersIcon = () => (
  <svg width="14" height="11" viewBox="0 0 24 18" fill="#000" className="inline-block shrink-0" aria-hidden="true">
    <circle cx="12" cy="5" r="3" />
    <path d="M7 16c0-2.8 2.2-5 5-5s5 2.2 5 5H7z" />
    <circle cx="5.5" cy="7" r="2.2" />
    <path d="M2 16c0-2 1.5-3.6 3.5-3.6 1 0 1.8.4 2.4 1-.9 1-1.4 2-1.5 2.6H2z" />
    <circle cx="18.5" cy="7" r="2.2" />
    <path d="M22 16h-4.4c-.1-.6-.6-1.6-1.5-2.6.6-.6 1.4-1 2.4-1 2 0 3.5 1.6 3.5 3.6z" />
  </svg>
);

const HeartHandIcon = () => (
  <svg width="13" height="11" viewBox="0 0 24 20" fill="#000" className="inline-block shrink-0" aria-hidden="true">
    <path d="M12 18s-7.5-4.8-9.8-9.2C.8 6 2.5 2.5 6 2.5c2 0 3.6 1.1 4.5 2.6C11.4 3.6 13 2.5 15 2.5c3.5 0 5.2 3.5 3.8 6.3C16.5 13.2 12 18 12 18z" />
  </svg>
);

const QuranIcon = () => (
  <svg width="13" height="11" viewBox="0 0 24 18" fill="none" className="inline-block shrink-0" aria-hidden="true">
    <rect x="2" y="2" width="9" height="13" rx="1" stroke="#000" strokeWidth="2" />
    <rect x="13" y="2" width="9" height="13" rx="1" stroke="#000" strokeWidth="2" />
    <line x1="4.5" y1="6" x2="8.5" y2="6" stroke="#000" strokeWidth="1.3" />
    <line x1="4.5" y1="9.5" x2="8.5" y2="9.5" stroke="#000" strokeWidth="1.3" />
    <line x1="15.5" y1="6" x2="19.5" y2="6" stroke="#000" strokeWidth="1.3" />
    <line x1="15.5" y1="9.5" x2="19.5" y2="9.5" stroke="#000" strokeWidth="1.3" />
  </svg>
);

const PencilIcon = () => (
  <svg width="11" height="11" viewBox="0 0 24 24" fill="#000" className="inline-block shrink-0" aria-hidden="true">
    <path d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04a1 1 0 000-1.41l-2.34-2.34a1 1 0 00-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z" />
  </svg>
);

const TrophyIcon = () => (
  <svg width="12" height="12" viewBox="0 0 24 24" fill="#000" className="inline-block shrink-0" aria-hidden="true">
    <path d="M19 4h-2V2H7v2H5c-1.1 0-2 .9-2 2v2c0 2.6 1.9 4.7 4.4 5 1 1.5 2.3 2.5 3.6 2.8V19H8v2h8v-2h-3v-3.2c1.3-.3 2.6-1.3 3.6-2.8 2.5-.3 4.4-2.4 4.4-5V6c0-1.1-.9-2-2-2zM5 8V6h2v4.9C5.8 10.4 5 9.3 5 8zm14 0c0 1.3-.8 2.4-2 2.9V6h2v2z" />
  </svg>
);

export const RaporDocumentView: React.FC<RaporDocumentViewProps> = ({
  record,
  settings,
  classAvgKD,
  classAvgCK,
  waliSignature,
  principalSignature,
  paperSize,
  respectFinalSnapshot = true,
  scale = 1,
  className = '',
  id,
}) => {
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

  const pageWidthMm = 210;
  const pageHeightMm = paperSize === 'F4' ? 330 : 297;
  const isF4 = paperSize === 'F4';

  const totalsKD = computeTableTotals(itemsKD, record.scoresKD || {}, classAvgKD, predicateRules);
  const totalsCK = computeTableTotals(itemsCK, record.scoresCK || {}, classAvgCK, predicateRules);

  const wmImgSrc = watermark.useSchoolLogo ? logo.imageUrl : watermark.customImageUrl;
  const showWatermark = watermark.enabled && watermark.type !== 'none';
  const wmAngle = watermark.position === 'diagonal' ? (watermark.rotation || -30) : watermark.rotation;
  const wmColorMode = watermark.colorMode || 'original';
  const wmColorHex = watermark.color || '#059669';
  const wmOpacity = Math.max(0.03, Math.min(0.3, watermark.opacity ?? 0.12));
  const wmLabel =
    watermark.type === 'school_name'
      ? identity.namaSekolah.toUpperCase()
      : watermark.customText || identity.namaSekolah.toUpperCase();

  // Jika mode warna gambar watermark 'tinted', proses warna secara halus di canvas
  const [tintedWmUrl, setTintedWmUrl] = useState<string>('');
  useEffect(() => {
    let active = true;
    if (
      !showWatermark ||
      !wmImgSrc ||
      wmColorMode !== 'tinted' ||
      (watermark.type !== 'logo' && watermark.type !== 'logo_and_text')
    ) {
      setTintedWmUrl('');
      return;
    }
    makeFaintWatermarkDataUrl(wmImgSrc, 1, {
      colorMode: 'tinted',
      tintHex: wmColorHex,
      preserveFullAlpha: true,
    }).then((res) => {
      if (active) setTintedWmUrl(res?.dataUrl || '');
    });
    return () => {
      active = false;
    };
  }, [showWatermark, wmImgSrc, wmColorMode, wmColorHex, watermark.type]);

  // Pengukuran otomatis agar seluruh konten + footer SELALU pas di 1 halaman kertas (A4 / F4)
  const sheetRef = useRef<HTMLElement | null>(null);
  const contentBoxRef = useRef<HTMLDivElement | null>(null);
  const [autoFitScale, setAutoFitScale] = useState<number>(1);

  useLayoutEffect(() => {
    const sheetEl = sheetRef.current;
    const innerEl = contentBoxRef.current;
    if (!sheetEl || !innerEl) return;

    const recalc = () => {
      const style = window.getComputedStyle(sheetEl);
      const padTop = parseFloat(style.paddingTop) || 0;
      const padBottom = parseFloat(style.paddingBottom) || 0;
      const availH = sheetEl.clientHeight - padTop - padBottom;
      const naturalH = innerEl.scrollHeight;
      if (availH > 50 && naturalH > availH + 1) {
        const nextScale = Math.max(0.52, Math.floor((availH / naturalH) * 1000) / 1000);
        setAutoFitScale((prev) => (Math.abs(prev - nextScale) > 0.004 ? nextScale : prev));
      } else {
        setAutoFitScale((prev) => (prev !== 1 ? 1 : prev));
      }
    };

    recalc();
    const rafId = requestAnimationFrame(recalc);
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(recalc);
      ro.observe(innerEl);
      ro.observe(sheetEl);
    }
    return () => {
      cancelAnimationFrame(rafId);
      if (ro) ro.disconnect();
    };
  }, [paperSize, itemsKD, itemsCK, akhlakAspects, hafalanAspects, record, identity, logo]);

  const issuePlace = record.pengesahan?.tempat || identity.tempatPenerbitan || 'Kotayasa';
  const issueDateRaw =
    record.pengesahan?.tanggal ||
    (isSemesterGenap ? identity.tanggalPenerbitanGenap : identity.tanggalPenerbitanGanjil);
  const issueDateFormatted = formatIndonesianDate(issueDateRaw);

  const waliName =
    record.pengesahan?.namaWaliKelas || resolvedWaliSig?.ownerName || '';
  const waliNip =
    record.pengesahan?.nipWaliKelas || resolvedWaliSig?.ownerNip || '';
  const principalName =
    record.pengesahan?.namaKepalaSekolah || resolvedPrincipalSig?.ownerName || '';
  const principalNip =
    record.pengesahan?.nipKepalaSekolah || resolvedPrincipalSig?.ownerNip || '';
  const principalRoleTitle =
    resolvedPrincipalSig?.roleLabel || (isMts ? 'Kepala Madrasah' : 'Kepala Sekolah');
  const parentName = record.pengesahan?.namaOrangTua || '';

  const logoWidthPx = `${logo.widthMm || 27}mm`;
  const logoHeightPx = `${Math.round(((logo.widthMm || 27) / Math.max(0.25, logo.aspectRatio || 1)) * 10) / 10}mm`;

  // Dimensi kertas dalam CSS mm
  const fontBase = isF4 ? '9.6pt' : '8.9pt';
  const cellPad = isF4 ? '1.85mm 2.1mm' : '1.25mm 1.9mm';

  const wrapperStyle: React.CSSProperties =
    scale !== 1
      ? {
          width: `calc(${pageWidthMm}mm * ${scale})`,
          height: `calc(${pageHeightMm}mm * ${scale})`,
          overflow: 'hidden',
        }
      : {
          width: `${pageWidthMm}mm`,
          height: `${pageHeightMm}mm`,
          overflow: 'hidden',
        };

  return (
    <div style={wrapperStyle} className={`mx-auto ${className}`}>
      <article
        ref={sheetRef}
        id={id}
        data-rapor-paper={paperSize}
        className="rapor-print-sheet bg-white text-black relative select-text box-border border border-neutral-300 print:border-0 shadow-md print:shadow-none"
        style={{
          width: `${pageWidthMm}mm`,
          height: `${pageHeightMm}mm`,
          overflow: 'hidden',
          padding: isF4 ? '11mm 10.5mm 9.5mm 10.5mm' : '8.5mm 10mm 7.5mm 10mm',
          fontFamily: 'Georgia, "Times New Roman", Times, serif',
          fontSize: fontBase,
          lineHeight: 1.25,
          color: '#000000',
          backgroundColor: '#ffffff',
          transform: scale !== 1 ? `scale(${scale})` : undefined,
          transformOrigin: 'top left',
          WebkitPrintColorAdjust: 'exact',
          printColorAdjust: 'exact',
        }}
      >
        {/* LAYER WATERMARK BERWARNA LEMBUT (di belakang seluruh teks dan tabel) */}
        {showWatermark && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 flex items-center justify-center overflow-hidden"
            style={{ zIndex: 0 }}
          >
            <div
              className="flex flex-col items-center justify-center text-center"
              style={{
                opacity: wmOpacity,
                transform: `rotate(${wmAngle}deg)`,
                maxWidth: '88%',
              }}
            >
              {(watermark.type === 'logo' || watermark.type === 'logo_and_text') && wmImgSrc && (
                <img
                  src={wmColorMode === 'tinted' && tintedWmUrl ? tintedWmUrl : wmImgSrc}
                  alt=""
                  referrerPolicy="no-referrer"
                  style={{
                    width: `${watermark.size || 85}mm`,
                    maxHeight: `${watermark.size || 85}mm`,
                    objectFit: 'contain',
                    filter: wmColorMode === 'grayscale' ? 'grayscale(100%)' : 'none',
                  }}
                />
              )}
              {(watermark.type === 'school_name' ||
                watermark.type === 'custom_text' ||
                watermark.type === 'logo_and_text') && (
                <div
                  style={{
                    color: wmColorHex,
                    fontSize: `${Math.max(14, Math.round((watermark.size || 85) * 0.34))}pt`,
                    fontWeight: 700,
                    letterSpacing: '0.08em',
                    marginTop: watermark.type === 'logo_and_text' && wmImgSrc ? '4mm' : 0,
                    lineHeight: 1.15,
                    fontFamily: 'Georgia, "Times New Roman", serif',
                    textTransform: 'uppercase',
                  }}
                >
                  {wmLabel}
                </div>
              )}
            </div>
          </div>
        )}

        {/* WRAPPER AUTO-FIT 1 HALAMAN (konten utama + footer selalu pas dalam 1 lembar kertas) */}
        <div
          ref={contentBoxRef}
          className="relative flex flex-col justify-between"
          style={{
            zIndex: 1,
            minHeight: autoFitScale < 1 ? undefined : '100%',
            width: autoFitScale < 1 ? `${100 / autoFitScale}%` : '100%',
            transform: autoFitScale < 1 ? `scale(${autoFitScale})` : undefined,
            transformOrigin: 'top left',
          }}
        >
        {/* KONTEN UTAMA RAPOR */}
        <div className="relative flex-1">
          {/* 1. KOP & LOGO SEKOLAH */}
          <header
            className="relative mb-2.5"
            style={{
              minHeight: logo.imageUrl && logo.position !== 'center' ? `${Math.max(22, (logo.widthMm || 27) / Math.max(0.4, logo.aspectRatio || 1))}mm` : undefined,
            }}
          >
            {logo.position === 'center' && logo.imageUrl && (
              <div
                className="flex justify-center mb-1.5"
                style={{
                  transform: `translate(${logo.offsetX || 0}mm, ${logo.offsetY || 0}mm)`,
                }}
              >
                <img
                  src={logo.imageUrl}
                  alt="Logo Sekolah"
                  referrerPolicy="no-referrer"
                  style={{
                    width: logoWidthPx,
                    height: logoHeightPx,
                    maxHeight: '34mm',
                    objectFit: 'contain',
                  }}
                />
              </div>
            )}

            {logo.position === 'left' && logo.imageUrl && (
              <div
                className="absolute left-2 top-0"
                style={{
                  transform: `translate(${logo.offsetX || 0}mm, ${logo.offsetY || 0}mm)`,
                }}
              >
                <img
                  src={logo.imageUrl}
                  alt="Logo Sekolah"
                  referrerPolicy="no-referrer"
                  style={{
                    width: logoWidthPx,
                    height: logoHeightPx,
                    maxHeight: '34mm',
                    objectFit: 'contain',
                  }}
                />
              </div>
            )}

            {logo.position === 'right' && logo.imageUrl && (
              <div
                className="absolute right-2 top-0"
                style={{
                  transform: `translate(${logo.offsetX || 0}mm, ${logo.offsetY || 0}mm)`,
                }}
              >
                <img
                  src={logo.imageUrl}
                  alt="Logo Sekolah"
                  referrerPolicy="no-referrer"
                  style={{
                    width: logoWidthPx,
                    height: logoHeightPx,
                    maxHeight: '34mm',
                    objectFit: 'contain',
                  }}
                />
              </div>
            )}

            <div
              className="text-center"
              style={{
                paddingLeft: logo.imageUrl && logo.position === 'left' ? `${Math.max(18, (logo.widthMm || 27) + 4)}mm` : '4mm',
                paddingRight: logo.imageUrl && logo.position === 'right' ? `${Math.max(18, (logo.widthMm || 27) + 4)}mm` : logo.imageUrl && logo.position === 'left' ? '14mm' : '4mm',
                paddingTop: '1mm',
              }}
            >
              {identity.namaYayasan?.trim() && (
                <div style={{ fontSize: '8.5pt', fontWeight: 600, letterSpacing: '0.06em', textTransform: 'uppercase' }}>
                  {identity.namaYayasan.trim()}
                </div>
              )}
              <h1
                style={{
                  fontSize: '15.5pt',
                  fontWeight: 700,
                  letterSpacing: '0.02em',
                  lineHeight: 1.18,
                  margin: 0,
                  color: '#000000',
                }}
              >
                LAPORAN HASIL BELAJAR SISWA
              </h1>
              <div
                style={{
                  fontSize: '12.5pt',
                  fontWeight: 700,
                  letterSpacing: '0.02em',
                  lineHeight: 1.25,
                  textTransform: 'uppercase',
                  color: '#000000',
                }}
              >
                {identity.namaSekolah || 'SEKOLAH ISLAM MIFTAHUSSALAM'}
              </div>
              {identity.subLokasi?.trim() && (
                <div
                  style={{
                    fontSize: '12.5pt',
                    fontWeight: 700,
                    letterSpacing: '0.03em',
                    lineHeight: 1.22,
                    textTransform: 'uppercase',
                    color: '#000000',
                  }}
                >
                  {identity.subLokasi.trim()}
                </div>
              )}
              {identity.alamatSekolah?.trim() && (
                <div
                  style={{
                    fontSize: '8.1pt',
                    color: '#111111',
                    marginTop: '0.7mm',
                    lineHeight: 1.25,
                    fontWeight: 400,
                  }}
                >
                  {identity.alamatSekolah.trim()}
                </div>
              )}
              {identity.emailSekolah?.trim() && (
                <div style={{ fontSize: '7.4pt', color: '#222222', marginTop: '0.4mm' }}>
                  Email: {identity.emailSekolah.trim()}
                </div>
              )}
            </div>
          </header>

          {/* 2. IDENTITAS SISWA (2 Kolom dengan garis pemisah vertikal tipis) */}
          <section
            className="grid mb-3"
            style={{
              gridTemplateColumns: '1.22fr 0.78fr',
              fontSize: isF4 ? '9.3pt' : '8.9pt',
              lineHeight: 1.38,
              paddingTop: '1mm',
              paddingBottom: '1mm',
            }}
          >
            <div style={{ paddingRight: '5mm', borderRight: '0.75pt solid #000000' }}>
              <table className="w-full" style={{ borderCollapse: 'collapse' }}>
                <tbody>
                  <tr>
                    <td style={{ width: '29mm', verticalAlign: 'top', padding: '0.4mm 0' }}>Nama Siswa</td>
                    <td style={{ width: '4mm', verticalAlign: 'top', padding: '0.4mm 0' }}>:</td>
                    <td style={{ verticalAlign: 'top', padding: '0.4mm 0', fontWeight: 600 }}>
                      {record.studentName || '-'}
                    </td>
                  </tr>
                  <tr>
                    <td style={{ verticalAlign: 'top', padding: '0.4mm 0' }}>NISN</td>
                    <td style={{ verticalAlign: 'top', padding: '0.4mm 0' }}>:</td>
                    <td style={{ verticalAlign: 'top', padding: '0.4mm 0', fontVariantNumeric: 'tabular-nums' }}>
                      {formatNisnClean(record.nisn)}
                    </td>
                  </tr>
                  <tr>
                    <td style={{ verticalAlign: 'top', padding: '0.4mm 0' }}>Nama Sekolah</td>
                    <td style={{ verticalAlign: 'top', padding: '0.4mm 0' }}>:</td>
                    <td style={{ verticalAlign: 'top', padding: '0.4mm 0' }}>
                      {identity.namaSekolah || '-'}
                    </td>
                  </tr>
                  <tr>
                    <td style={{ verticalAlign: 'top', padding: '0.4mm 0' }}>Alamat Sekolah</td>
                    <td style={{ verticalAlign: 'top', padding: '0.4mm 0' }}>:</td>
                    <td style={{ verticalAlign: 'top', padding: '0.4mm 0' }}>
                      {identity.alamatSekolah || '-'}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>

            <div style={{ paddingLeft: '6mm' }}>
              <table className="w-full" style={{ borderCollapse: 'collapse' }}>
                <tbody>
                  <tr>
                    <td style={{ width: '28mm', verticalAlign: 'top', padding: '0.4mm 0' }}>Nomor Induk</td>
                    <td style={{ width: '4mm', verticalAlign: 'top', padding: '0.4mm 0' }}>:</td>
                    <td style={{ verticalAlign: 'top', padding: '0.4mm 0', fontVariantNumeric: 'tabular-nums' }}>
                      {record.nomorInduk?.trim() || '-'}
                    </td>
                  </tr>
                  <tr>
                    <td style={{ verticalAlign: 'top', padding: '0.4mm 0' }}>Kelas</td>
                    <td style={{ verticalAlign: 'top', padding: '0.4mm 0' }}>:</td>
                    <td style={{ verticalAlign: 'top', padding: '0.4mm 0' }}>
                      {formatClassOfficialLabel(record.classId)}
                    </td>
                  </tr>
                  <tr>
                    <td style={{ verticalAlign: 'top', padding: '0.4mm 0' }}>Semester</td>
                    <td style={{ verticalAlign: 'top', padding: '0.4mm 0' }}>:</td>
                    <td style={{ verticalAlign: 'top', padding: '0.4mm 0' }}>
                      {formatSemesterOfficialLabel(record.semester)}
                    </td>
                  </tr>
                  <tr>
                    <td style={{ verticalAlign: 'top', padding: '0.4mm 0' }}>Tahun Pelajaran</td>
                    <td style={{ verticalAlign: 'top', padding: '0.4mm 0' }}>:</td>
                    <td style={{ verticalAlign: 'top', padding: '0.4mm 0', fontVariantNumeric: 'tabular-nums' }}>
                      {record.academicYear || '-'}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>

          {/* 3. A. PENGEMBANGAN KOMPETENSI DASAR */}
          <section className="mb-3 page-break-inside-avoid">
            <div className="flex items-center gap-1.5 mb-1" style={{ fontSize: '10pt', fontWeight: 700, paddingLeft: '2mm' }}>
              <BookIcon />
              <span>A. Pengembangan Kompetensi Dasar</span>
            </div>

            <div style={{ border: '0.85pt solid #000000', borderRadius: '4px', overflow: 'hidden' }}>
              <table className="w-full" style={{ borderCollapse: 'collapse', tableLayout: 'fixed', fontSize: isF4 ? '9.2pt' : '8.75pt' }}>
                <colgroup>
                  <col style={{ width: '11mm' }} />
                  <col />
                  <col style={{ width: '19mm' }} />
                  <col style={{ width: '22mm' }} />
                  <col style={{ width: '24mm' }} />
                  <col style={{ width: '28mm' }} />
                </colgroup>
                <thead>
                  <tr style={{ backgroundColor: '#f7f7f7' }}>
                    <th rowSpan={2} style={{ borderRight: '0.7pt solid #000', borderBottom: '0.8pt solid #000', padding: '1.4mm', textAlign: 'center', fontWeight: 700 }}>
                      No
                    </th>
                    <th rowSpan={2} style={{ borderRight: '0.7pt solid #000', borderBottom: '0.8pt solid #000', padding: '1.4mm', textAlign: 'center', fontWeight: 700 }}>
                      Mata Pelajaran
                    </th>
                    <th colSpan={3} style={{ borderRight: '0.7pt solid #000', borderBottom: '0.7pt solid #000', padding: '1mm', textAlign: 'center', fontWeight: 700 }}>
                      Nilai
                    </th>
                    <th rowSpan={2} style={{ borderBottom: '0.8pt solid #000', padding: '1.4mm', textAlign: 'center', fontWeight: 700 }}>
                      Rata-Rata Kelas
                    </th>
                  </tr>
                  <tr style={{ backgroundColor: '#f7f7f7' }}>
                    <th style={{ borderRight: '0.7pt solid #000', borderBottom: '0.8pt solid #000', padding: '0.9mm', textAlign: 'center', fontWeight: 700 }}>
                      KKM
                    </th>
                    <th style={{ borderRight: '0.7pt solid #000', borderBottom: '0.8pt solid #000', padding: '0.9mm', textAlign: 'center', fontWeight: 700 }}>
                      Angka
                    </th>
                    <th style={{ borderRight: '0.7pt solid #000', borderBottom: '0.8pt solid #000', padding: '0.9mm', textAlign: 'center', fontWeight: 700 }}>
                      Predikat
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {itemsKD.map((item, idx) => {
                    if (item.isGroup && item.children && item.children.length > 0) {
                      const spanCount = item.children.length + 1;
                      return (
                        <React.Fragment key={item.id}>
                          <tr>
                            <td
                              rowSpan={spanCount}
                              style={{
                                borderRight: '0.7pt solid #000',
                                borderBottom: '0.7pt solid #000',
                                padding: cellPad,
                                textAlign: 'center',
                                verticalAlign: 'top',
                                fontVariantNumeric: 'tabular-nums',
                              }}
                            >
                              {idx + 1}
                            </td>
                            <td
                              style={{
                                borderRight: '0.7pt solid #000',
                                borderBottom: '0.6pt solid #000',
                                padding: cellPad,
                                textAlign: 'left',
                              }}
                            >
                              {item.name}
                            </td>
                            <td style={{ borderRight: '0.7pt solid #000', borderBottom: '0.6pt solid #000', padding: cellPad }} />
                            <td style={{ borderRight: '0.7pt solid #000', borderBottom: '0.6pt solid #000', padding: cellPad }} />
                            <td style={{ borderRight: '0.7pt solid #000', borderBottom: '0.6pt solid #000', padding: cellPad }} />
                            <td style={{ borderBottom: '0.6pt solid #000', padding: cellPad }} />
                          </tr>
                          {item.children.map((ch) => {
                            const entry = record.scoresKD?.[ch.id];
                            const hasVal = entry && entry.nilai !== '' && entry.nilai !== undefined && entry.nilai !== null;
                            const kkmDisplay = hasVal
                              ? entry.kkm !== '' && entry.kkm !== undefined
                                ? entry.kkm
                                : ch.defaultKkm
                              : entry?.kkm !== '' && entry?.kkm !== undefined && entry?.kkm !== null && hasVal
                                ? entry.kkm
                                : '-';
                            const cAvg = classAvgKD[ch.id];
                            return (
                              <tr key={ch.id}>
                                <td
                                  style={{
                                    borderRight: '0.7pt solid #000',
                                    borderBottom: '0.6pt solid #000',
                                    padding: cellPad,
                                    paddingLeft: '3.2mm',
                                    textAlign: 'left',
                                  }}
                                >
                                  {ch.label}. {ch.name}
                                </td>
                                <td style={{ borderRight: '0.7pt solid #000', borderBottom: '0.6pt solid #000', padding: cellPad, textAlign: 'center', fontVariantNumeric: 'tabular-nums' }}>
                                  {kkmDisplay}
                                </td>
                                <td style={{ borderRight: '0.7pt solid #000', borderBottom: '0.6pt solid #000', padding: cellPad, textAlign: 'center', fontVariantNumeric: 'tabular-nums' }}>
                                  {hasVal ? formatScoreId(entry.nilai) : '-'}
                                </td>
                                <td style={{ borderRight: '0.7pt solid #000', borderBottom: '0.6pt solid #000', padding: cellPad, textAlign: 'center' }}>
                                  {hasVal ? computePredicate(entry.nilai, predicateRules) : '-'}
                                </td>
                                <td style={{ borderBottom: '0.6pt solid #000', padding: cellPad, textAlign: 'center', fontVariantNumeric: 'tabular-nums' }}>
                                  {cAvg !== null && cAvg !== undefined ? formatScoreId(cAvg) : '-'}
                                </td>
                              </tr>
                            );
                          })}
                        </React.Fragment>
                      );
                    }

                    const entry = record.scoresKD?.[item.id];
                    const hasVal = entry && entry.nilai !== '' && entry.nilai !== undefined && entry.nilai !== null;
                    const kkmDisplay = hasVal
                      ? entry.kkm !== '' && entry.kkm !== undefined
                        ? entry.kkm
                        : item.defaultKkm
                      : '-';
                    const cAvg = classAvgKD[item.id];
                    return (
                      <tr key={item.id}>
                        <td style={{ borderRight: '0.7pt solid #000', borderBottom: '0.6pt solid #000', padding: cellPad, textAlign: 'center', fontVariantNumeric: 'tabular-nums' }}>
                          {idx + 1}
                        </td>
                        <td style={{ borderRight: '0.7pt solid #000', borderBottom: '0.6pt solid #000', padding: cellPad, textAlign: 'left' }}>
                          {item.name}
                        </td>
                        <td style={{ borderRight: '0.7pt solid #000', borderBottom: '0.6pt solid #000', padding: cellPad, textAlign: 'center', fontVariantNumeric: 'tabular-nums' }}>
                          {kkmDisplay}
                        </td>
                        <td style={{ borderRight: '0.7pt solid #000', borderBottom: '0.6pt solid #000', padding: cellPad, textAlign: 'center', fontVariantNumeric: 'tabular-nums' }}>
                          {hasVal ? formatScoreId(entry.nilai) : '-'}
                        </td>
                        <td style={{ borderRight: '0.7pt solid #000', borderBottom: '0.6pt solid #000', padding: cellPad, textAlign: 'center' }}>
                          {hasVal ? computePredicate(entry.nilai, predicateRules) : '-'}
                        </td>
                        <td style={{ borderBottom: '0.6pt solid #000', padding: cellPad, textAlign: 'center', fontVariantNumeric: 'tabular-nums' }}>
                          {cAvg !== null && cAvg !== undefined ? formatScoreId(cAvg) : '-'}
                        </td>
                      </tr>
                    );
                  })}

                  {/* Baris Jumlah & Rata-rata */}
                  <tr style={{ fontWeight: 700, backgroundColor: '#fafafa' }}>
                    <td colSpan={2} style={{ borderRight: '0.7pt solid #000', borderBottom: '0.7pt solid #000', padding: cellPad, textAlign: 'center' }}>
                      Jumlah
                    </td>
                    <td style={{ borderRight: '0.7pt solid #000', borderBottom: '0.7pt solid #000', padding: cellPad, textAlign: 'center' }} />
                    <td style={{ borderRight: '0.7pt solid #000', borderBottom: '0.7pt solid #000', padding: cellPad, textAlign: 'center', fontVariantNumeric: 'tabular-nums' }}>
                      {formatSummaryScoreId(totalsKD.sumNilai)}
                    </td>
                    <td style={{ borderRight: '0.7pt solid #000', borderBottom: '0.7pt solid #000', padding: cellPad, textAlign: 'center' }} />
                    <td style={{ borderBottom: '0.7pt solid #000', padding: cellPad, textAlign: 'center', fontVariantNumeric: 'tabular-nums' }}>
                      {formatSummaryScoreId(totalsKD.sumClassAvg)}
                    </td>
                  </tr>
                  <tr style={{ fontWeight: 700, backgroundColor: '#fafafa' }}>
                    <td colSpan={2} style={{ borderRight: '0.7pt solid #000', padding: cellPad, textAlign: 'center' }}>
                      Rata-rata
                    </td>
                    <td style={{ borderRight: '0.7pt solid #000', padding: cellPad, textAlign: 'center' }} />
                    <td style={{ borderRight: '0.7pt solid #000', padding: cellPad, textAlign: 'center', fontVariantNumeric: 'tabular-nums' }}>
                      {formatSummaryScoreId(totalsKD.avgNilai)}
                    </td>
                    <td style={{ borderRight: '0.7pt solid #000', padding: cellPad, textAlign: 'center' }}>
                      {totalsKD.avgPredikat}
                    </td>
                    <td style={{ padding: cellPad, textAlign: 'center', fontVariantNumeric: 'tabular-nums' }}>
                      {formatSummaryScoreId(totalsKD.avgClassAvg)}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>

          {/* 4. B. MATA PELAJARAN CIRI KHUSUS */}
          <section className="mb-3 page-break-inside-avoid">
            <div className="flex items-center gap-1.5 mb-1" style={{ fontSize: '10pt', fontWeight: 700, paddingLeft: '2mm' }}>
              <BookIcon />
              <span>B. Mata Pelajaran Ciri Khusus</span>
            </div>

            <div style={{ border: '0.85pt solid #000000', borderRadius: '4px', overflow: 'hidden' }}>
              <table className="w-full" style={{ borderCollapse: 'collapse', tableLayout: 'fixed', fontSize: isF4 ? '9.2pt' : '8.75pt' }}>
                <colgroup>
                  <col style={{ width: '11mm' }} />
                  <col />
                  <col style={{ width: '19mm' }} />
                  <col style={{ width: '22mm' }} />
                  <col style={{ width: '24mm' }} />
                  <col style={{ width: '28mm' }} />
                </colgroup>
                <thead>
                  <tr style={{ backgroundColor: '#f7f7f7' }}>
                    <th rowSpan={2} style={{ borderRight: '0.7pt solid #000', borderBottom: '0.8pt solid #000', padding: '1.4mm', textAlign: 'center', fontWeight: 700 }}>
                      No
                    </th>
                    <th rowSpan={2} style={{ borderRight: '0.7pt solid #000', borderBottom: '0.8pt solid #000', padding: '1.4mm', textAlign: 'center', fontWeight: 700 }}>
                      Mata Pelajaran
                    </th>
                    <th colSpan={3} style={{ borderRight: '0.7pt solid #000', borderBottom: '0.7pt solid #000', padding: '1mm', textAlign: 'center', fontWeight: 700 }}>
                      Nilai
                    </th>
                    <th rowSpan={2} style={{ borderBottom: '0.8pt solid #000', padding: '1.4mm', textAlign: 'center', fontWeight: 700 }}>
                      Rata-Rata Kelas
                    </th>
                  </tr>
                  <tr style={{ backgroundColor: '#f7f7f7' }}>
                    <th style={{ borderRight: '0.7pt solid #000', borderBottom: '0.8pt solid #000', padding: '0.9mm', textAlign: 'center', fontWeight: 700 }}>
                      KKM
                    </th>
                    <th style={{ borderRight: '0.7pt solid #000', borderBottom: '0.8pt solid #000', padding: '0.9mm', textAlign: 'center', fontWeight: 700 }}>
                      Angka
                    </th>
                    <th style={{ borderRight: '0.7pt solid #000', borderBottom: '0.8pt solid #000', padding: '0.9mm', textAlign: 'center', fontWeight: 700 }}>
                      Predikat
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {itemsCK.map((item, idx) => {
                    const entry = record.scoresCK?.[item.id];
                    const hasVal = entry && entry.nilai !== '' && entry.nilai !== undefined && entry.nilai !== null;
                    const kkmDisplay = hasVal
                      ? entry.kkm !== '' && entry.kkm !== undefined
                        ? entry.kkm
                        : item.defaultKkm
                      : '-';
                    const cAvg = classAvgCK[item.id];
                    return (
                      <tr key={item.id}>
                        <td style={{ borderRight: '0.7pt solid #000', borderBottom: '0.6pt solid #000', padding: cellPad, textAlign: 'center', fontVariantNumeric: 'tabular-nums' }}>
                          {idx + 1}
                        </td>
                        <td style={{ borderRight: '0.7pt solid #000', borderBottom: '0.6pt solid #000', padding: cellPad, textAlign: 'left' }}>
                          {item.name}
                        </td>
                        <td style={{ borderRight: '0.7pt solid #000', borderBottom: '0.6pt solid #000', padding: cellPad, textAlign: 'center', fontVariantNumeric: 'tabular-nums' }}>
                          {kkmDisplay}
                        </td>
                        <td style={{ borderRight: '0.7pt solid #000', borderBottom: '0.6pt solid #000', padding: cellPad, textAlign: 'center', fontVariantNumeric: 'tabular-nums' }}>
                          {hasVal ? formatScoreId(entry.nilai) : '-'}
                        </td>
                        <td style={{ borderRight: '0.7pt solid #000', borderBottom: '0.6pt solid #000', padding: cellPad, textAlign: 'center' }}>
                          {hasVal ? computePredicate(entry.nilai, predicateRules) : '-'}
                        </td>
                        <td style={{ borderBottom: '0.6pt solid #000', padding: cellPad, textAlign: 'center', fontVariantNumeric: 'tabular-nums' }}>
                          {cAvg !== null && cAvg !== undefined ? formatScoreId(cAvg) : '-'}
                        </td>
                      </tr>
                    );
                  })}

                  <tr style={{ fontWeight: 700, backgroundColor: '#fafafa' }}>
                    <td colSpan={2} style={{ borderRight: '0.7pt solid #000', borderBottom: '0.7pt solid #000', padding: cellPad, textAlign: 'center' }}>
                      Jumlah
                    </td>
                    <td style={{ borderRight: '0.7pt solid #000', borderBottom: '0.7pt solid #000', padding: cellPad, textAlign: 'center' }} />
                    <td style={{ borderRight: '0.7pt solid #000', borderBottom: '0.7pt solid #000', padding: cellPad, textAlign: 'center', fontVariantNumeric: 'tabular-nums' }}>
                      {formatSummaryScoreId(totalsCK.sumNilai)}
                    </td>
                    <td style={{ borderRight: '0.7pt solid #000', borderBottom: '0.7pt solid #000', padding: cellPad, textAlign: 'center' }} />
                    <td style={{ borderBottom: '0.7pt solid #000', padding: cellPad, textAlign: 'center', fontVariantNumeric: 'tabular-nums' }}>
                      {formatSummaryScoreId(totalsCK.sumClassAvg)}
                    </td>
                  </tr>
                  <tr style={{ fontWeight: 700, backgroundColor: '#fafafa' }}>
                    <td colSpan={2} style={{ borderRight: '0.7pt solid #000', padding: cellPad, textAlign: 'center' }}>
                      Rata-rata
                    </td>
                    <td style={{ borderRight: '0.7pt solid #000', padding: cellPad, textAlign: 'center' }} />
                    <td style={{ borderRight: '0.7pt solid #000', padding: cellPad, textAlign: 'center', fontVariantNumeric: 'tabular-nums' }}>
                      {formatSummaryScoreId(totalsCK.avgNilai)}
                    </td>
                    <td style={{ borderRight: '0.7pt solid #000', padding: cellPad, textAlign: 'center' }}>
                      {totalsCK.avgPredikat}
                    </td>
                    <td style={{ padding: cellPad, textAlign: 'center', fontVariantNumeric: 'tabular-nums' }}>
                      {formatSummaryScoreId(totalsCK.avgClassAvg)}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>

          {/* 5. C. ASPEK KEHADIRAN, AKHLAK & PENGUASAAN HAFALAN */}
          <section className="mb-3 page-break-inside-avoid">
            <div className="flex items-center gap-1.5 mb-1" style={{ fontSize: '10pt', fontWeight: 700, paddingLeft: '2mm' }}>
              <StarIcon />
              <span>C. Aspek Kehadiran, Akhlak &amp; Penguasaan Hafalan</span>
            </div>

            <div style={{ border: '0.85pt solid #000000', borderRadius: '4px', overflow: 'hidden' }}>
              <table className="w-full" style={{ borderCollapse: 'collapse', tableLayout: 'fixed', fontSize: isF4 ? '9pt' : '8.5pt' }}>
                <colgroup>
                  <col style={{ width: '34%' }} />
                  <col style={{ width: '32%' }} />
                  <col style={{ width: '34%' }} />
                </colgroup>
                <thead>
                  <tr style={{ backgroundColor: '#f7f7f7' }}>
                    <th style={{ borderRight: '0.7pt solid #000', borderBottom: '0.7pt solid #000', padding: '1.3mm', fontWeight: 700 }}>
                      <span className="inline-flex items-center justify-center gap-1.5">
                        <UsersIcon /> Kehadiran
                      </span>
                    </th>
                    <th style={{ borderRight: '0.7pt solid #000', borderBottom: '0.7pt solid #000', padding: '1.3mm', fontWeight: 700 }}>
                      <span className="inline-flex items-center justify-center gap-1.5">
                        <HeartHandIcon /> Akhlak
                      </span>
                    </th>
                    <th style={{ borderBottom: '0.7pt solid #000', padding: '1.3mm', fontWeight: 700 }}>
                      <span className="inline-flex items-center justify-center gap-1.5">
                        <QuranIcon /> Penguasaan Hafalan
                      </span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    {/* Kehadiran */}
                    <td style={{ borderRight: '0.7pt solid #000', padding: '2mm 6mm', verticalAlign: 'top' }}>
                      <table className="w-full" style={{ borderCollapse: 'collapse' }}>
                        <tbody>
                          {[
                            ['Sakit', record.kehadiran?.sakit],
                            ['Izin', record.kehadiran?.izin],
                            ['Alpa', record.kehadiran?.alpa],
                          ].map(([label, val]) => (
                            <tr key={String(label)}>
                              <td style={{ padding: '0.6mm 0', width: '58%' }}>{label}</td>
                              <td style={{ padding: '0.6mm 0', width: '12%' }}>:</td>
                              <td style={{ padding: '0.6mm 0', fontVariantNumeric: 'tabular-nums' }}>
                                {val === '' || val === undefined || val === null ? '-' : `${val}`}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </td>

                    {/* Akhlak */}
                    <td style={{ borderRight: '0.7pt solid #000', padding: '2mm 5mm', verticalAlign: 'top' }}>
                      <table className="w-full" style={{ borderCollapse: 'collapse' }}>
                        <tbody>
                          {akhlakAspects.map((asp) => (
                            <tr key={asp}>
                              <td style={{ padding: '0.5mm 0', width: '68%' }}>{asp}</td>
                              <td style={{ padding: '0.5mm 0', width: '10%' }}>:</td>
                              <td style={{ padding: '0.5mm 0', fontWeight: 600 }}>
                                {record.akhlak?.[asp] || '-'}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </td>

                    {/* Penguasaan Hafalan */}
                    <td style={{ padding: '1.8mm 5mm', verticalAlign: 'top' }}>
                      <table className="w-full" style={{ borderCollapse: 'collapse' }}>
                        <tbody>
                          {hafalanAspects.map((asp) => (
                            <tr key={asp}>
                              <td style={{ padding: '0.35mm 0', width: '68%' }}>{asp}</td>
                              <td style={{ padding: '0.35mm 0', width: '10%' }}>:</td>
                              <td style={{ padding: '0.35mm 0', fontWeight: 600 }}>
                                {record.hafalan?.[asp] || '-'}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>

          {/* 6. D. CATATAN WALI KELAS */}
          <section
            className="mb-3 page-break-inside-avoid"
            style={{
              border: '0.85pt solid #000000',
              borderRadius: '4px',
              padding: isF4 ? '2.2mm 4mm 3.2mm 4mm' : '1.8mm 3.5mm 2.6mm 3.5mm',
              minHeight: isF4 ? '18mm' : '15mm',
            }}
          >
            <div className="flex items-center gap-1.5 mb-1" style={{ fontSize: '9.5pt', fontWeight: 700 }}>
              <PencilIcon />
              <span>D. Catatan Wali Kelas</span>
            </div>
            <div
              className="text-center italic"
              style={{
                fontSize: isF4 ? '9.1pt' : '8.7pt',
                lineHeight: 1.38,
                whiteSpace: 'pre-wrap',
                padding: '0.4mm 6mm',
              }}
            >
              {record.catatanWaliKelas?.trim() || '—'}
            </div>
          </section>

          {/* 7. KEPUTUSAN KENAIKAN KELAS (KHUSUS SEMESTER 2) & PENGESAHAN */}
          {isSemesterGenap ? (
            <section
              className="grid items-start page-break-inside-avoid"
              style={{
                gridTemplateColumns: '0.96fr 1.04fr',
                gap: '4mm',
                marginTop: isF4 ? '4mm' : '2.5mm',
              }}
            >
              {/* Kotak E. Keputusan — HANYA tampil di Semester 2 / Genap */}
              <div
                style={{
                  border: '0.85pt solid #000000',
                  borderRadius: '4px',
                  padding: '2.2mm 3mm 2.8mm 3mm',
                  fontSize: '8.3pt',
                }}
              >
                <div className="flex items-center gap-1.5" style={{ fontSize: '9.5pt', fontWeight: 700 }}>
                  <TrophyIcon />
                  <span>E. Keputusan</span>
                </div>
                <div style={{ fontSize: '8.2pt', fontWeight: 600, marginBottom: '1.8mm' }}>
                  (Untuk Semester 2)
                </div>

                <div
                  className="grid items-start"
                  style={{ gridTemplateColumns: '0.92fr 1.25fr', gap: '2.5mm' }}
                >
                  <div style={{ borderRight: '0.65pt solid #000', paddingRight: '2mm' }}>
                    <div className="flex items-center gap-1.5 mb-1.5">
                      <span
                        className="inline-flex items-center justify-center shrink-0"
                        style={{
                          width: '3.6mm',
                          height: '3.6mm',
                          borderRadius: '999px',
                          border: '0.75pt solid #000',
                        }}
                      >
                        {record.keputusan?.status === 'naik' && (
                          <span style={{ width: '2mm', height: '2mm', borderRadius: '999px', backgroundColor: '#000', display: 'block' }} />
                        )}
                      </span>
                      <span style={{ fontWeight: record.keputusan?.status === 'naik' ? 700 : 400 }}>
                        Naik Kelas
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <span
                        className="inline-flex items-center justify-center shrink-0"
                        style={{
                          width: '3.6mm',
                          height: '3.6mm',
                          borderRadius: '999px',
                          border: '0.75pt solid #000',
                        }}
                      >
                        {record.keputusan?.status === 'tinggal' && (
                          <span style={{ width: '2mm', height: '2mm', borderRadius: '999px', backgroundColor: '#000', display: 'block' }} />
                        )}
                      </span>
                      <span style={{ fontWeight: record.keputusan?.status === 'tinggal' ? 700 : 400 }}>
                        Tinggal di Kelas
                      </span>
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex items-baseline gap-1">
                      <span className="shrink-0">Kelas Tujuan :</span>
                      <span
                        className="flex-1 truncate"
                        style={{ borderBottom: '0.6pt solid #000', minHeight: '3.8mm', fontWeight: 600, paddingLeft: '1mm' }}
                      >
                        {record.keputusan?.kelasTujuan || ''}
                      </span>
                    </div>
                    <div className="flex items-baseline gap-1">
                      <span className="shrink-0">Keterangan&nbsp;&nbsp; :</span>
                      <span
                        className="flex-1"
                        style={{ borderBottom: '0.6pt solid #000', minHeight: '3.8mm', paddingLeft: '1mm', wordBreak: 'break-word' }}
                      >
                        {record.keputusan?.keterangan || ''}
                      </span>
                    </div>
                  </div>
                </div>
              </div>

              {/* Pengesahan 3 Kolom (samping E. Keputusan) */}
              <div style={{ fontSize: '7.9pt' }}>
                <div className="text-center font-bold mb-1" style={{ fontSize: '8.7pt' }}>
                  {issuePlace}, {issueDateFormatted || '............................'}
                </div>

                <div className="grid grid-cols-3 text-center">
                  {/* Orang Tua / Wali Murid (tanda tangan manual) */}
                  <div style={{ borderRight: '0.65pt solid #000', padding: '0 1.2mm' }}>
                    <div style={{ minHeight: '4.5mm' }}>Orang Tua/Wali Murid</div>
                    <div style={{ height: isF4 ? '18mm' : '15.5mm' }} />
                    <div style={{ borderBottom: '0.75pt dotted #000', margin: '0 1.5mm' }} />
                    <div style={{ marginTop: '0.8mm', fontSize: '7.4pt', fontWeight: 600, minHeight: '3.5mm' }}>
                      {parentName || ''}
                    </div>
                  </div>

                  {/* Wali Kelas */}
                  <div style={{ borderRight: '0.65pt solid #000', padding: '0 1.2mm' }}>
                    <div style={{ minHeight: '4.5mm' }}>Wali Kelas</div>
                    <div
                      className="relative flex items-end justify-center overflow-visible"
                      style={{ height: isF4 ? '18mm' : '15.5mm' }}
                    >
                      {resolvedWaliSig?.imageUrl && (
                        <img
                          src={resolvedWaliSig.imageUrl}
                          alt="Tanda Tangan Wali Kelas"
                          referrerPolicy="no-referrer"
                          style={{
                            width: `${Math.min(31, (resolvedWaliSig.widthMm || 26) * 0.86)}mm`,
                            maxHeight: `${isF4 ? 17 : 15}mm`,
                            objectFit: 'contain',
                            background: 'transparent',
                            transform: `translate(${resolvedWaliSig.offsetX || 0}mm, ${resolvedWaliSig.offsetY || 0}mm)`,
                            position: 'relative',
                            zIndex: 2,
                          }}
                        />
                      )}
                    </div>
                    <div style={{ borderBottom: '0.75pt dotted #000', margin: '0 1.5mm' }} />
                    <div style={{ marginTop: '0.8mm', fontSize: '7.4pt', fontWeight: 600 }}>
                      {waliName || '.........................'}
                    </div>
                    {waliNip && (
                      <div style={{ fontSize: '6.6pt', color: '#222' }}>NIP. {waliNip}</div>
                    )}
                  </div>

                  {/* Kepala Sekolah / Kepala Madrasah */}
                  <div style={{ padding: '0 1.2mm' }}>
                    <div style={{ minHeight: '4.5mm' }}>{principalRoleTitle}</div>
                    <div
                      className="relative flex items-end justify-center overflow-visible"
                      style={{ height: isF4 ? '18mm' : '15.5mm' }}
                    >
                      {resolvedPrincipalSig?.imageUrl && (
                        <img
                          src={resolvedPrincipalSig.imageUrl}
                          alt={`Tanda Tangan ${principalRoleTitle}`}
                          referrerPolicy="no-referrer"
                          style={{
                            width: `${Math.min(31, (resolvedPrincipalSig.widthMm || 26) * 0.86)}mm`,
                            maxHeight: `${isF4 ? 17 : 15}mm`,
                            objectFit: 'contain',
                            background: 'transparent',
                            transform: `translate(${resolvedPrincipalSig.offsetX || 0}mm, ${resolvedPrincipalSig.offsetY || 0}mm)`,
                            position: 'relative',
                            zIndex: 2,
                          }}
                        />
                      )}
                    </div>
                    <div style={{ borderBottom: '0.75pt dotted #000', margin: '0 1.5mm' }} />
                    <div style={{ marginTop: '0.8mm', fontSize: '7.4pt', fontWeight: 600 }}>
                      {principalName || '.........................'}
                    </div>
                    {principalNip && (
                      <div style={{ fontSize: '6.6pt', color: '#222' }}>NIP. {principalNip}</div>
                    )}
                  </div>
                </div>
              </div>
            </section>
          ) : (
            /* SEMESTER 1 (GANJIL) — TANPA BAGIAN KEPUTUSAN KENAIKAN KELAS, LAYOUT PENUH & SEIMBANG */
            <section
              className="page-break-inside-avoid"
              style={{
                marginTop: isF4 ? '6mm' : '4mm',
                fontSize: '8.7pt',
              }}
            >
              <div className="grid grid-cols-3 text-center items-start">
                {/* Orang Tua / Wali Murid */}
                <div style={{ borderRight: '0.65pt solid #000', padding: '0 5mm' }}>
                  <div style={{ minHeight: '4.8mm' }}>&nbsp;</div>
                  <div style={{ fontWeight: 600 }}>Orang Tua/Wali Murid</div>
                  <div style={{ height: isF4 ? '21mm' : '18mm' }} />
                  <div style={{ borderBottom: '0.75pt dotted #000', margin: '0 6mm' }} />
                  <div style={{ marginTop: '1mm', fontSize: '8.3pt', fontWeight: 600, minHeight: '4mm' }}>
                    {parentName || ''}
                  </div>
                </div>

                {/* Kepala Sekolah / Madrasah */}
                <div style={{ borderRight: '0.65pt solid #000', padding: '0 5mm' }}>
                  <div style={{ minHeight: '4.8mm' }}>Mengetahui,</div>
                  <div style={{ fontWeight: 600 }}>{principalRoleTitle}</div>
                  <div
                    className="relative flex items-end justify-center overflow-visible"
                    style={{ height: isF4 ? '21mm' : '18mm' }}
                  >
                    {resolvedPrincipalSig?.imageUrl && (
                      <img
                        src={resolvedPrincipalSig.imageUrl}
                        alt={`Tanda Tangan ${principalRoleTitle}`}
                        referrerPolicy="no-referrer"
                        style={{
                          width: `${Math.min(44, resolvedPrincipalSig.widthMm || 32)}mm`,
                          maxHeight: `${isF4 ? 20 : 17}mm`,
                          objectFit: 'contain',
                          background: 'transparent',
                          transform: `translate(${resolvedPrincipalSig.offsetX || 0}mm, ${resolvedPrincipalSig.offsetY || 0}mm)`,
                          position: 'relative',
                          zIndex: 2,
                        }}
                      />
                    )}
                  </div>
                  <div style={{ borderBottom: '0.75pt dotted #000', margin: '0 6mm' }} />
                  <div style={{ marginTop: '1mm', fontSize: '8.3pt', fontWeight: 600 }}>
                    {principalName || '.........................'}
                  </div>
                  {principalNip && (
                    <div style={{ fontSize: '7.4pt', color: '#222' }}>NIP. {principalNip}</div>
                  )}
                </div>

                {/* Wali Kelas */}
                <div style={{ padding: '0 5mm' }}>
                  <div style={{ minHeight: '4.8mm', fontWeight: 600 }}>
                    {issuePlace}, {issueDateFormatted || '............................'}
                  </div>
                  <div style={{ fontWeight: 600 }}>Wali Kelas</div>
                  <div
                    className="relative flex items-end justify-center overflow-visible"
                    style={{ height: isF4 ? '21mm' : '18mm' }}
                  >
                    {resolvedWaliSig?.imageUrl && (
                      <img
                        src={resolvedWaliSig.imageUrl}
                        alt="Tanda Tangan Wali Kelas"
                        referrerPolicy="no-referrer"
                        style={{
                          width: `${Math.min(44, resolvedWaliSig.widthMm || 32)}mm`,
                          maxHeight: `${isF4 ? 20 : 17}mm`,
                          objectFit: 'contain',
                          background: 'transparent',
                          transform: `translate(${resolvedWaliSig.offsetX || 0}mm, ${resolvedWaliSig.offsetY || 0}mm)`,
                          position: 'relative',
                          zIndex: 2,
                        }}
                      />
                    )}
                  </div>
                  <div style={{ borderBottom: '0.75pt dotted #000', margin: '0 6mm' }} />
                  <div style={{ marginTop: '1mm', fontSize: '8.3pt', fontWeight: 600 }}>
                    {waliName || '.........................'}
                  </div>
                  {waliNip && (
                    <div style={{ fontSize: '7.4pt', color: '#222' }}>NIP. {waliNip}</div>
                  )}
                </div>
              </div>
            </section>
          )}
        </div>

        {/* 8. FOOTER SLOGAN SEKOLAH */}
        <footer
          className="relative pt-2.5 flex items-end justify-between"
          style={{ zIndex: 1 }}
        >
          <div
            style={{
              fontSize: isF4 ? '14pt' : '12.8pt',
              fontStyle: 'italic',
              fontWeight: 700,
              letterSpacing: '0.01em',
              color: '#000000',
              fontFamily: 'Georgia, "Times New Roman", serif',
            }}
          >
            {identity.slogan?.trim() || ''}
          </div>
          <div style={{ fontSize: '7pt', color: '#444444' }}>
            {record.studentName} · {record.academicYear} · Semester {record.semester === '2' ? 'Genap' : 'Ganjil'}
          </div>
        </footer>
        </div>
      </article>
    </div>
  );
};

export default RaporDocumentView;
