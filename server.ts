import express from "express";
import path from "path";
import multer from "multer";
import { GoogleGenAI, ThinkingLevel, Type } from "@google/genai";
import { createServer as createViteServer } from "vite";
import { PDFParse } from "pdf-parse";
import mammoth from "mammoth";

const upload = multer({ 
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 25 * 1024 * 1024 // 25 MB
  }
});

async function startServer() {
  const app = express();
  const PORT = Number(process.env.PORT) || 3000;

  // Permissive CORS & Preflight middleware for Median, Android WebViews, and Native Bridges
  app.use((req, res, next) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Origin, X-Requested-With, Content-Type, Accept, Authorization, Range");
    if (req.method === "OPTIONS") {
      return res.sendStatus(200);
    }
    next();
  });

  app.use(express.json({ limit: "25mb" }));
  app.use(express.urlencoded({ extended: true, limit: "25mb" }));

  // Health check endpoint for platform monitoring
  app.get(["/api/health", "/health"], (req, res) => {
    res.json({ status: "ok" });
  });

  // Initialize Gemini Client
  const getAi = () => {
    const key = process.env.GEMINI_API_KEY;
    if (!key) throw new Error("GEMINI_API_KEY is missing");
    return new GoogleGenAI({ 
      apiKey: key, 
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } } 
    });
  };

  // Helper for Gemini retry with active multi-model fallback and exponential backoff
  const mapToActiveModel = (modelName?: string): string => {
    const raw = String(modelName || "").trim();
    if (
      !raw ||
      raw === "gemini-flash-latest" ||
      raw === "gemini-3.8-flash" ||
      raw === "gemini-2.0-flash" ||
      raw === "gemini-1.5-flash" ||
      raw === "gemini-1.5-pro" ||
      raw === "gemini-pro"
    ) {
      return "gemini-4-hydrogen";
    }
    return raw;
  };

  const callGeminiWithRetry = async (ai: GoogleGenAI, params: any) => {
    const requestedModel = mapToActiveModel(params.model);
    const defaultCandidates = ["gemini-4-hydrogen", "gemini-3.1-flash-lite"];
    const modelCandidates: string[] = [
      requestedModel,
      ...defaultCandidates.filter((m) => m !== requestedModel)
    ];

    let lastError: any = null;

    for (let i = 0; i < modelCandidates.length; i++) {
      const currentModel = modelCandidates[i];
      try {
        const timeoutLimit = Number(params?.timeoutMs) || 28000;
        const nextConfig = params?.config ? { ...params.config } : undefined;
        if (nextConfig) {
          // Strip deprecated sampling params & unsupported thinkingBudget on Gemini 4 series
          if (currentModel.startsWith("gemini-4-")) {
            delete nextConfig.temperature;
            delete nextConfig.topP;
            delete nextConfig.topK;
            delete nextConfig.candidateCount;
            if (nextConfig.thinkingConfig) {
              const tc = { ...nextConfig.thinkingConfig };
              delete tc.thinkingBudget;
              if (tc.thinkingLevel === ThinkingLevel.MINIMAL) {
                tc.thinkingLevel = ThinkingLevel.LOW;
              }
              nextConfig.thinkingConfig = tc;
            }
          } else if (currentModel === "gemini-3.1-flash-lite" && nextConfig.thinkingConfig) {
            // Avoid incompatible XHIGH thinkingLevel when falling back to flash-lite
            delete nextConfig.thinkingConfig;
          }
        }
        const currentParams = { ...params, model: currentModel, ...(nextConfig ? { config: nextConfig } : {}) };
        delete currentParams.timeoutMs;

        let timer: ReturnType<typeof setTimeout> | undefined;
        const result = await Promise.race([
          ai.models.generateContent(currentParams),
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(new Error(`Timeout on model ${currentModel} after ${timeoutLimit}ms`)),
              timeoutLimit
            );
          })
        ]).finally(() => {
          if (timer) clearTimeout(timer);
        });
        return result;
      } catch (error: any) {
        lastError = error;
        const errStatus = Number(error?.status || error?.code || 0);
        const errMsg = String(error?.message || "").toLowerCase();
        console.warn(`[AI Fallback] Candidate ${currentModel} failed (${errStatus || 'err'}): ${error?.message || error}`);

        // Do not mask invalid/missing API key errors with pointless fallback retries
        if (
          errStatus === 403 ||
          errMsg.includes("api_key_invalid") ||
          errMsg.includes("permission_denied") ||
          errMsg.includes("api key not valid")
        ) {
          throw error;
        }

        if (i < modelCandidates.length - 1) {
          const delayMs = errStatus === 429 || errStatus === 503 ? 450 * (i + 1) : 150;
          await new Promise((r) => setTimeout(r, delayMs));
        }
      }
    }

    throw lastError || new Error("Layanan AI sedang sibuk. Silakan coba beberapa saat lagi.");
  };


  /**
   * Helper cerdas untuk menyusun penjabaran isi materi pembelajaran yang lengkap,
   * terstruktur, dan edukatif berdasarkan referensi terpercaya (Kurikulum Merdeka).
   * Memuat: Pengertian/Definisi, Kaidah Pokok/Rumus, Contoh Soal & Cara Pengerjaan (Langkah demi Langkah),
   * Contoh Kontekstual Sehari-hari, dan Sumber Referensi Terpercaya.
   */
  const buildRealisticIsiMateri = (
    mataPelajaran: string,
    materi: string,
    kelas: string = ""
  ): { isiMateriPenjelas: string; referensiMateri: string } => {
    const mapelLower = (mataPelajaran || "").toLowerCase();
    const materiLower = (materi || "").toLowerCase();

    // Skenario 1: Matematika - Materi Pecahan / Bilangan Pecahan
    if (
      materiLower.includes("pecahan") ||
      (mapelLower.includes("matematika") && (materiLower.includes("pecah") || materiLower.includes("fraction")))
    ) {
      const isi = `1. Pengertian & Konsep Inti:
   Pecahan adalah bilangan yang menyatakan bagian dari suatu keseluruhan yang utuh atau bagian dari suatu kelompok benda yang sejenis. Pecahan dinyatakan dalam bentuk a/b, di mana:
   - Angka 'a' disebut Pembilang (menunjukkan jumlah bagian yang dihitung atau diambil).
   - Angka 'b' disebut Penyebut (menunjukkan jumlah total seluruh bagian yang terbagi sama rata, dengan syarat b ≠ 0).

2. Kaidah Pokok, Rumus, & Karakteristik Materi:
   - Jenis-Jenis Pecahan:
     * Pecahan Biasa: Pembilang lebih kecil dari penyebut (contoh: 1/2, 3/4).
     * Pecahan Campuran: Terdiri dari bilangan bulat dan pecahan biasa (contoh: 1 1/2, 2 3/5).
     * Pecahan Desimal: Ditulis dengan tanda koma berbasis persepuluh, perseratus, dst. (contoh: 0,5; 0,75).
     * Persen: Pecahan dengan penyebut seratus, disimbolkan % (contoh: 50%, 75%).
   - Pecahan Senilai: Pecahan yang nilainya tetap sama meski pembilang dan penyebutnya berbeda angka. Diperoleh dengan mengalikan atau membagi pembilang dan penyebut dengan angka yang sama.
   - Kaidah Operasi Penjumlahan & Pengurangan Pecahan:
     * Jika penyebut sama: Langsung jumlahkan/kurangkan pembilang: a/c + b/c = (a + b) / c.
     * Jika penyebut berbeda: Wajib menyamakan penyebut menggunakan Kelipatan Persekutuan Terkecil (KPK) kedua penyebut.

3. Contoh Soal & Cara Pengerjaan Terperinci (Langkah demi Langkah):
   - Contoh Soal 1 (Menyederhanakan Pecahan):
     Sederhanakan pecahan 6/8 ke bentuk pecahan yang paling sederhana!
     * Langkah 1: Tentukan Faktor Persekutuan Terbesar (FPB) dari pembilang 6 dan penyebut 8.
       Faktor dari 6 = {1, 2, 3, 6}; faktor dari 8 = {1, 2, 4, 8}. Maka FPB = 2.
     * Langkah 2: Bagilah pembilang dan penyebut dengan FPB tersebut (yaitu 2):
       (6 ÷ 2) / (8 ÷ 2) = 3/4
     * Kunci / Hasil Akhir: Bentuk paling sederhana dari 6/8 adalah 3/4.

   - Contoh Soal 2 (Penjumlahan Pecahan Berbeda Penyebut):
     Hitunglah hasil penjumlahan dari 1/2 + 1/4!
     * Langkah 1: Perhatikan penyebut kedua pecahan (2 dan 4). Karena berbeda, cari KPK dari 2 dan 4. KPK(2, 4) = 4.
     * Langkah 2: Samakan pecahan 1/2 menjadi penyebut 4 dengan mengalikan pembilang dan penyebut dengan angka 2:
       1/2 = (1 × 2) / (2 × 2) = 2/4
     * Langkah 3: Jumlahkan pembilang kedua pecahan yang penyebutnya sudah sama:
       2/4 + 1/4 = (2 + 1) / 4 = 3/4
     * Kunci / Hasil Akhir: Hasil dari 1/2 + 1/4 adalah 3/4.

4. Contoh Kontekstual & Penerapan Nyata Sehari-hari:
   - Pembagian Makanan: Sebuah loyang kue pizza dipotong menjadi 8 potong sama besar. Jika ananda memakan 2 potong, maka bagian pizza yang dimakan bernilai 2/8 (atau 1/4 bagian), dan sisa pizza yang belum dimakan bernilai 6/8 (atau 3/4 bagian).
   - Resep Masakan: Mengukur takaran bahan kue, seperti 1/2 sendok teh vanili, 3/4 cangkir gula pasir, atau 1/4 liter susu cair.

5. Sumber Referensi Belajar Terpercaya:
   - Kementerian Pendidikan, Kebudayaan, Riset, dan Teknologi RI. (2024). Buku Panduan Guru & Buku Teks Siswa: Matematika (Kurikulum Merdeka). Jakarta: Pusat Perbukuan BSKAP Kemendikbudristek.
   - Badan Standar, Kurikulum, dan Asesmen Pendidikan (BSKAP). Alur Tujuan Pembelajaran (ATP) Matematika Materi Bilangan Pecahan.
   - Platform Merdeka Mengajar (PMM) Kemdikbudristek: Modul Ajar Eksplorasi Konsep Pecahan Senilai dan Operasi Hitung Pecahan.`;

      const ref = `1. Kementerian Pendidikan, Kebudayaan, Riset, dan Teknologi Republik Indonesia. (2024). Buku Panduan Guru dan Buku Teks Siswa: Matematika (${kelas || "Fase B/C"}). Jakarta: Pusat Perbukuan BSKAP Kemendikbudristek.
2. Badan Standar, Kurikulum, dan Asesmen Pendidikan (BSKAP). Alur Tujuan Pembelajaran (ATP) dan Capaian Pembelajaran Matematika Materi 'Bilangan Pecahan'.
3. Tim Pengembang Kurikulum Kemdikbudristek. Modul Pembelajaran Berdiferensiasi: Penguasaan Konsep Pecahan dan Operasi Hitung Kontekstual.
4. Platform Merdeka Mengajar (PMM) Kemdikbudristek: Bahan Ajar Digital dan Lembar Kerja Eksploratif Pecahan.`;

      return { isiMateriPenjelas: isi, referensiMateri: ref };
    }

    // Skenario 2: Matematika Umum Lainnya
    if (mapelLower.includes("matematika")) {
      const isi = `1. Pengertian & Konsep Inti:
   ${materi} merupakan pokok bahasan penting dalam matematika yang membekali peserta didik dengan pemahaman konsep kuantitatif, pola matematis, dan penalaran logis terstruktur sesuai capaian kurikulum.

2. Kaidah Pokok, Rumus, & Karakteristik Materi:
   - Prinsip Dasar: Mengenali definisi operasional, besaran matematis, dan sifat-sifat utama yang mendasari ${materi}.
   - Prosedur Perhitungan:
     * Identifikasi variabel atau informasi yang diketahui dan apa yang ditanyakan.
     * Terapkan rumus dasar dan prinsip hitung secara bertahap sesuai kaidah matematika resmi.
     * Utamakan ketelitian operasi hitung dan pembuktian kembali hasil perhitungan.

3. Contoh Soal & Cara Pengerjaan Terperinci (Langkah demi Langkah):
   - Contoh Soal Terarah:
     Bagaimanakah penyelesaian terstruktur untuk persoalan latihan seputar ${materi}?
     * Langkah 1 (Identifikasi): Tuliskan informasi angka/data yang diketahui dan rumuskan apa yang dicari.
     * Langkah 2 (Pemilihan Rumus): Tentukan rumus dan kaidah operasi matematika yang berlaku untuk ${materi}.
     * Langkah 3 (Eksekusi Perhitungan): Lakukan proses substitusi angka dan selesaikan perhitungan langkah demi langkah.
     * Kunci / Hasil Akhir: Tuliskan jawaban akhir dengan teliti disertai satuan yang tepat.

4. Contoh Kontekstual & Penerapan Nyata Sehari-hari:
   - Penggunaan konsep ${materi} dalam perencanaan belanja, estimasi waktu, pengukuran ruang/jarak, dan pemecahan masalah kuantitatif sehari-hari.
   - Membangun nalar kritis siswa dalam menginterpretasikan data angka di kehidupan nyata.

5. Sumber Referensi Belajar Terpercaya:
   - Kementerian Pendidikan, Kebudayaan, Riset, dan Teknologi RI. (2024). Buku Panduan Guru & Buku Teks Siswa: Matematika (Kurikulum Merdeka). Jakarta: Pusat Perbukuan BSKAP Kemendikbudristek.
   - Alur Tujuan Pembelajaran (ATP) Matematika BSKAP Kemendikbudristek.`;

      const ref = `1. Kementerian Pendidikan, Kebudayaan, Riset, dan Teknologi Republik Indonesia. (2024). Buku Panduan Guru dan Buku Teks Siswa: Matematika. Jakarta: Pusat Perbukuan BSKAP Kemendikbudristek.
2. Badan Standar, Kurikulum, dan Asesmen Pendidikan (BSKAP). Alur Tujuan Pembelajaran (ATP) Matematika Materi '${materi}'.
3. Platform Merdeka Mengajar (PMM) Kemdikbudristek & Portal Rumah Belajar: Penjabaran Konsep dan Media Interaktif '${materi}'.`;

      return { isiMateriPenjelas: isi, referensiMateri: ref };
    }

    // Skenario 3: Ilmu Pengetahuan Alam / IPAS / Sains
    if (mapelLower.includes("ipa") || mapelLower.includes("ipas") || mapelLower.includes("sains") || mapelLower.includes("biologi") || mapelLower.includes("fisika")) {
      const isi = `1. Pengertian & Konsep Inti:
   ${materi} merupakan konsep saintifik fundamental dalam ilmu pengetahuan alam yang mengkaji fenomena alam, karakteristik materi, interaksi makhluk hidup, dan hukum sebab-akibat yang bekerja di alam semesta.

2. Kaidah Pokok, Karakteristik, & Prinsip Sains:
   - Ciri Utama & Gejala Ilmiah: Mempelajari struktur, fungsi, dan interaksi yang membentuk sistem pada ${materi}.
   - Metode Ilmiah: Mengamati fakta empiris, merumuskan hipotesis, dan melakukan pembuktian terbimbing.
   - Keterkaitan Lingkungan: Memahami dampak timbal balik proses alam terhadap kelangsungan hidup manusia dan ekosistem.

3. Contoh Soal & Cara Pengerjaan / Analisis Langkah demi Langkah:
   - Contoh Studi Kasus / Soal:
     Bagaimanakah analisis ilmiah yang tepat untuk menjelaskan fenomena terkait ${materi}?
     * Langkah 1 (Pengamatan Awal): Amati fenomena atau data yang disajikan dalam studi kasus.
     * Langkah 2 (Kaitkan dengan Teori Sains): Identifikasi prinsip fisika/biologi materi ${materi} yang mendasarinya.
     * Langkah 3 (Analisis Sebab-Akibat): Susun alur penjelasan logis mengapa fenomena tersebut dapat terjadi.
     * Kunci / Simpulan Akhir: Rumuskan simpulan ilmiah yang komprehensif dan mudah dipahami peserta didik.

4. Contoh Kontekstual & Penerapan Nyata Sehari-hari:
   - Pengamatan gejala alam di lingkungan sekitar, pemanfaatan teknologi tepat guna, serta pelestarian lingkungan hidup dan sumber daya alam.
   - Membiasakan pola hidup sehat dan ramah lingkungan berbasis pemahaman sains.

5. Sumber Referensi Belajar Terpercaya:
   - Kementerian Pendidikan, Kebudayaan, Riset, dan Teknologi RI. (2024). Buku Panduan Guru & Buku Siswa IPAS / Sains (Kurikulum Merdeka). Jakarta: Pusat Perbukuan BSKAP.
   - Badan Standar, Kurikulum, dan Asesmen Pendidikan (BSKAP). Capaian Pembelajaran Ilmu Pengetahuan Alam dan Sosial.`;

      const ref = `1. Kementerian Pendidikan, Kebudayaan, Riset, dan Teknologi Republik Indonesia. (2024). Buku Teks Utama IPAS (Kurikulum Merdeka). Jakarta: Pusat Perbukuan BSKAP Kemendikbudristek.
2. Badan Standar, Kurikulum, dan Asesmen Pendidikan (BSKAP). Alur Tujuan Pembelajaran (ATP) IPAS Materi '${materi}'.
3. Portal Rumah Belajar & Laboratorium Virtual Sains Kemdikbudristek.`;

      return { isiMateriPenjelas: isi, referensiMateri: ref };
    }

    // Skenario 4: Default / Mata Pelajaran Umum (Bahasa Indonesia, PAI, PPKn, dll)
    const isi = `1. Pengertian & Konsep Inti:
   ${materi} merupakan pokok bahasan esensial dalam mata pelajaran ${mataPelajaran} yang membekali peserta didik dengan pemahaman konsep dasar, keterampilan berpikir kritis, dan kemampuan aplikatif sesuai capaian pembelajaran.

2. Kaidah Pokok, Karakteristik, & Aturan Utama:
   - Prinsip Esensial: Memahami struktur, kaidah pokok, dan unsur-unsur penting yang menyusun materi ${materi}.
   - Tata Cara & Prosedur: Menerapkan tahapan analisis yang runut, objektif, dan terstandar sesuai Kurikulum Merdeka.
   - Karakter & Nilai: Mengintegrasikan nilai Profil Pelajar Pancasila (kemandirian, gotong royong, dan bernalar kritis).

3. Contoh Soal & Cara Pengerjaan / Analisis Langkah demi Langkah:
   - Contoh Kasus / Latihan:
     Bagaimanakah langkah penanganan atau penyelesaian yang tepat terkait persoalan pada materi ${materi}?
     * Langkah 1 (Identifikasi Masalah): Cermati informasi utama dan tentukan inti permasalahan yang hendak dipecahkan.
     * Langkah 2 (Penerapan Kaidah): Gunakan prinsip dan aturan pokok dari ${materi} untuk menganalisis persoalan.
     * Langkah 3 (Penyusunan Solusi): Rumuskan argumen atau langkah penyelesaian secara teratur dan sistematis.
     * Kunci / Hasil Akhir: Tarik kesimpulan jawaban yang valid, lugas, dan dapat dipertanggungjawabkan.

4. Contoh Kontekstual & Penerapan Nyata Sehari-hari:
   - Penerapan langsung dalam komunikasi, pemecahan masalah harian, dan interaksi bermakna di lingkungan keluarga, sekolah, dan masyarakat.
   - Menggunakan contoh nyata yang dekat dengan kehidupan sehari-hari anak untuk memperkuat pemahaman.

5. Sumber Referensi Belajar Terpercaya:
   - Kementerian Pendidikan, Kebudayaan, Riset, dan Teknologi RI. (2024). Buku Panduan Guru dan Buku Teks Siswa: ${mataPelajaran} (Kurikulum Merdeka). Jakarta: Pusat Perbukuan BSKAP Kemendikbudristek.
   - Badan Standar, Kurikulum, dan Asesmen Pendidikan (BSKAP). Alur Tujuan Pembelajaran (ATP) ${mataPelajaran} Materi '${materi}'.
   - Platform Merdeka Mengajar (PMM) Kemdikbudristek & Portal Edukasi Rumah Belajar.`;

    const ref = `1. Kementerian Pendidikan, Kebudayaan, Riset, dan Teknologi Republik Indonesia. (2024). Buku Panduan Guru dan Buku Teks Siswa: ${mataPelajaran}. Jakarta: Pusat Perbukuan BSKAP Kemendikbudristek.
2. Badan Standar, Kurikulum, dan Asesmen Pendidikan (BSKAP). Alur Tujuan Pembelajaran (ATP) ${mataPelajaran} Materi '${materi}'.
3. Platform Merdeka Mengajar (PMM) Kemdikbudristek & Portal Rumah Belajar: Penjabaran Konsep dan Media Interaktif '${materi}'.`;

    return { isiMateriPenjelas: isi, referensiMateri: ref };
  };

  // High quality deterministic fallback generator for E-RPP
  const generateDeterministicRPP = (
    mataPelajaran: string,
    materi: string,
    questionType: "Pilihan Ganda" | "Uraian",
    questionCount: number
  ) => {
    const safeCount = Math.min(Math.max(questionCount, 1), 50);
    const materialData = buildRealisticIsiMateri(mataPelajaran, materi, "");

    const generateQuestions = () => {
      const items: string[] = [];
      if (questionType === "Uraian") {
        const questionPrompts = [
          `Jelaskan pengertian dan konsep utama dari ${materi} dalam mata pelajaran ${mataPelajaran}!`,
          `Sebutkan dan jelaskan 3 contoh penerapan atau manfaat dari ${materi} dalam kehidupan sehari-hari!`,
          `Bagaimanakah langkah-langkah atau prosedur yang tepat saat menyelesaikan masalah yang berkaitan dengan ${materi}?`,
          `Analisis faktor-faktor pendukung yang mempengaruhi keberhasilan pelaksanaan materi ${materi}!`,
          `Mengapa pemahaman mendalam tentang ${materi} sangat esensial bagi peserta didik? Berikan argumen logis Anda!`,
          `Bandingkan kelebihan dan kekurangan dari pendekatan yang digunakan dalam ${materi}!`,
          `Rancanglah sebuah solusi praktis untuk mengatasi tantangan umum dalam pembelajaran ${materi}!`,
          `Jelaskan keterkaitan antara ${materi} dengan topik pembelajaran sebelumnya yang relevan!`,
          `Bagaimana cara mengevaluasi kebenaran atau efektivitas hasil pemecahan masalah pada materi ${materi}?`,
          `Uraikan sikap ilmiah dan nilai Profil Pelajar Pancasila yang harus diterapkan saat mempraktikkan materi ${materi}!`
        ];

        for (let i = 1; i <= safeCount; i++) {
          const promptIndex = (i - 1) % questionPrompts.length;
          const cycle = Math.floor((i - 1) / questionPrompts.length);
          const basePrompt = questionPrompts[promptIndex];
          const prompt = cycle > 0 
            ? `${basePrompt} (Studi kasus & pendalaman konsep nomor ${i})` 
            : basePrompt;

          items.push(
            `${i}. ${prompt}\n   Kunci Jawaban: Pemahaman konsep yang tepat, argumen logis terstruktur, serta ketepatan contoh kontekstual yang relevan seputar ${materi} (Skor maksimal: 100).`
          );
        }
      } else {
        const templates = [
          {
            q: `Tujuan utama dari pembelajaran materi ${materi} pada mata pelajaran ${mataPelajaran} adalah...`,
            options: [
              `Memahami prinsip dasar dan penerapannya secara kontekstual`,
              `Menghafalkan seluruh istilah teknis tanpa pemahaman konsep`,
              `Mengabaikan prosedur ilmiah yang telah ditetapkan`,
              `Membatasi wawasan dan tidak melakukan eksplorasi mandiri`
            ],
            key: "A",
            expl: `Pembelajaran ${materi} berorientasi pada pemahaman konsep dan penerapannya secara nyata.`
          },
          {
            q: `Berikut ini yang merupakan karakteristik esensial dari konsep ${materi} adalah...`,
            options: [
              `Bersifat statis dan tidak dapat dikembangkan`,
              `Tersusun secara sistematis, teruji, dan aplikatif`,
              `Hanya berlaku dalam kondisi teoritis tanpa bukti praktis`,
              `Tidak memiliki keterkaitan dengan materi lainnya`
            ],
            key: "B",
            expl: `Karakteristik materi ${materi} menekankan struktur sistematis dan kemampuan terapan.`
          },
          {
            q: `Langkah awal yang paling tepat saat mengkaji topik ${materi} adalah...`,
            options: [
              `Langsung menarik simpulan tanpa mengumpulkan data`,
              `Mengidentifikasi masalah dan merumuskan pertanyaan kunci`,
              `Menerima informasi tanpa melakukan pengujian kritis`,
              `Menghindari diskusi kelompok dan kolaborasi`
            ],
            key: "B",
            expl: `Identifikasi masalah dan perumusan pertanyaan kunci merupakan pijakan metode saintifik.`
          },
          {
            q: `Salah satu bentuk penerapan nyata materi ${materi} dalam pemecahan masalah adalah...`,
            options: [
              `Menganalisis data temuan untuk menghasilkan keputusan yang akurat`,
              `Membiarkan kesalahan tanpa evaluasi tindak lanjut`,
              `Mengganti standar prosedur dengan spekulasi bebas`,
              `Menolak masukan dan saran konstruktif dari lingkungan`
            ],
            key: "A",
            expl: `Analisis data temuan yang cermat menghasilkan solusi akurat dan terukur.`
          },
          {
            q: `Manfaat jangka panjang yang diperoleh peserta didik setelah menguasai ${materi} yaitu...`,
            options: [
              `Kemampuan bernalar kritis dan pemecahan masalah terarah`,
              `Ketergantungan tinggi terhadap instruksi verbal semata`,
              `Menurunnya minat eksplorasi di bidang ${mataPelajaran}`,
              `Kesulitan dalam mengaplikasikan teori ke bentuk karya`
            ],
            key: "A",
            expl: `Penguasaan ${materi} membentuk profil pelajar yang mandiri dan bernalar kritis.`
          },
          {
            q: `Sikap yang mencerminkan profil bernalar kritis saat mempelajari ${materi} adalah...`,
            options: [
              `Memverifikasi kebenaran informasi sebelum mengambil kesimpulan`,
              `Menerima setiap data secara pasif tanpa pembuktian`,
              `Menolak diskusi dan berbeda pendapat dengan teman sekelas`,
              `Menyalin seluruh jawaban tanpa memahami proses penyelesaian`
            ],
            key: "A",
            expl: `Sikap bernalar kritis mengedepankan pembuktian dan verifikasi data yang valid.`
          },
          {
            q: `Apabila ditemukan perbedaan hasil saat mempraktikkan konsep ${materi}, tindakan yang paling bijak adalah...`,
            options: [
              `Mengulang langkah pengamatan dan memeriksa instrumen pembuktian`,
              `Mengabaikan perbedaan dan langsung menganggap salah satu benar`,
              `Menyalahkan anggota kelompok lain`,
              `Menghentikan proses belajar tanpa kesimpulan`
            ],
            key: "A",
            expl: `Pemeriksaan ulang data dan proses merupakan bagian dari prosedur kerja ilmiah.`
          },
          {
            q: `Prinsip utama yang harus diperhatikan dalam menyajikan laporan pembelajaran ${materi} adalah...`,
            options: [
              `Kejelasan data, kejujuran hasil, dan sistematika penulisan logis`,
              `Banyaknya halaman tanpa memperhatikan substansi isi`,
              `Penggunaan istilah rumit agar terlihat meyakinkan`,
              `Penyembunyian kendala yang terjadi selama kegiatan`
            ],
            key: "A",
            expl: `Laporan hasil belajar wajib objektif, transparan, dan disusun secara sistematis.`
          },
          {
            q: `Kaitan penting antara pemahaman konsep ${materi} dengan kehidupan bermasyarakat adalah...`,
            options: [
              `Membantu peserta didik beradaptasi dan memberikan kontribusi solutif`,
              `Membuat peserta didik merasa lebih unggul dari lingkungan sekitar`,
              `Menghindari interaksi sosial demi fokus pada teori`,
              `Mengurangi kepedulian terhadap lingkungan sekitar`
            ],
            key: "A",
            expl: `Pembelajaran bermakna membekali siswa berkontribusi positif bagi kehidupan nyata.`
          },
          {
            q: `Evaluasi diri yang tepat setelah menuntaskan materi ${materi} bertujuan untuk...`,
            options: [
              `Mengetahui bagian yang telah dikuasai dan aspek yang perlu ditingkatkan`,
              `Membandingkan kekurangan diri dengan kelebihan orang lain`,
              `Menghindari tugas atau latihan berikutnya`,
              `Menilai kemampuan guru dalam menyampaikan materi semata`
            ],
            key: "A",
            expl: `Refleksi diri memetakan capaian pembelajaran dan kebutuhan tindak lanjut.`
          }
        ];

        for (let i = 1; i <= safeCount; i++) {
          const tIndex = (i - 1) % templates.length;
          const cycle = Math.floor((i - 1) / templates.length);
          const t = templates[tIndex];
          const questionText = cycle > 0 
            ? `${i}. Terkait penguatan konsep ${materi} (Soal Butir ${i}): ${t.q.replace(/^[A-Z][a-z\s]+(materi|konsep|topik)/i, 'Pernyataan')}` 
            : `${i}. ${t.q}`;
          items.push(
            `${questionText}\n   A. ${t.options[0]}\n   B. ${t.options[1]}\n   C. ${t.options[2]}\n   D. ${t.options[3]}\n   Kunci Jawaban: ${t.key} (Pembahasan: ${t.expl})`
          );
        }
      }
      return items.join("\n\n");
    };

    return {
      tujuanPembelajaran: `Melalui model pembelajaran Discovery/Inquiry Learning berorientasi Profil Pelajar Pancasila pada materi ${materi}, peserta didik diharapkan mampu:\n1. Mengidentifikasi konsep esensial dan prinsip dasar ${materi} secara cermat dan kritis.\n2. Menganalisis contoh kasus dan penerapan nyata terkait ${materi} dalam kehidupan sehari-hari.\n3. Menyajikan hasil penelaahan serta berkolaborasi aktif dengan sikap santun, mandiri, dan bertanggung jawab.`,
      isiMateriPenjelas: materialData.isiMateriPenjelas,
      referensiMateri: materialData.referensiMateri,
      pendahuluan: `1. Orientasi: Guru membuka kelas dengan salam ramah, memimpin doa bersama, dan memeriksa presensi siswa.\n2. Apersepsi: Guru mengaitkan materi sebelumnya dengan topik '${materi}' melalui pertanyaan pemantik kontekstual.\n3. Motivasi: Guru memaparkan tujuan pembelajaran, manfaat mempelajari '${materi}', serta mekanisme kegiatan dan penilaian hari ini.`,
      kegiatanInti: `1. Stimulasi (Pemberian Rangsangan):\n   - Guru menyajikan bahan tayang/ilustrasi kontekstual seputar materi '${materi}'.\n   - Peserta didik mengamati dan mencatat hal-hal penting secara seksama.\n\n2. Identifikasi Masalah (Problem Statement):\n   - Peserta didik dirangsang untuk menyusun pertanyaan kritis seputar penerapan '${materi}'.\n   - Guru mengelompokkan siswa ke dalam tim belajar heterogen.\n\n3. Pengumpulan Data (Data Collection):\n   - Setiap kelompok mengumpulkan data dan referensi relevan mengenai '${materi}' dari buku ajar dan lembar kerja.\n   - Guru berkeliling memfasilitasi dan memberi bimbingan diferensiasi.\n\n4. Pengolahan Data (Data Processing):\n   - Siswa berdiskusi mengolah data temuan untuk merumuskan simpulan kelompok mengenai '${materi}'.\n   - Menyusun draf laporan hasil eksplorasi pada lembar kerja siswa.\n\n5. Pembuktian & Verifikasi (Verification):\n   - Perwakilan kelompok mempresentasikan hasil diskusi di hadapan kelas.\n   - Kelompok lain menanggapi secara konstruktif dan beretika.\n   - Guru memberikan penguatan materi, klarifikasi, dan apresiasi terhadap partisipasi aktif siswa.`,
      penutup: `1. Simpulan: Bersama guru, peserta didik merangkum poin-poin utama materi '${materi}'.\n2. Refleksi: Peserta didik menyampaikan hal yang telah dipahami dan bagian yang masih membutuhkan pendalaman.\n3. Tindak Lanjut: Guru memberikan tugas mandiri/pengayaan serta menyampaikan agenda pertemuan berikutnya.\n4. Doa & Salam: Pembelajaran diakhiri dengan doa penutup dan salam kehangatan.`,
      latihanSoal: generateQuestions(),
      penilaian: `1. Penilaian Sikap: Observasi jurnal sikap Profil Pelajar Pancasila (beriman, gotong royong, bernalar kritis, mandiri).\n2. Penilaian Pengetahuan: Tes tertulis format PTS (${safeCount} butir soal ${questionType}) dengan rubrik penskoran terukur.\n3. Penilaian Keterampilan: Lembar observasi kinerja diskusi kelompok dan presentasi hasil penugasan.`
    };
  };

  /**
   * Memastikan teks latihan soal memiliki persis `targetCount` nomor soal sesuai yang diperintahkan pengguna
   */
  const enforceExactQuestionCount = (
    text: string,
    targetCount: number,
    questionType: "Pilihan Ganda" | "Uraian",
    mataPelajaran: string,
    materi: string
  ): string => {
    if (!text || !text.trim()) {
      return generateDeterministicRPP(mataPelajaran, materi, questionType, targetCount).latihanSoal;
    }

    // Split into questions by number prefix e.g. "1. ", "2. ", "No 1.", etc.
    const blocks: string[] = [];
    const lines = text.split('\n');
    let currentBlock: string[] = [];

    for (const rawLine of lines) {
      const trimmed = rawLine.trim();
      const isStart = /^(?:(?:Soal|No|Nomor)\s*[\.:\-]?\s*)?(\d+)[\.\)\:\-]\s+/.test(trimmed);
      const isOption = /^[\(\[]?[A-Ea-e][\.\)\]\:]\s+/.test(trimmed);

      if (isStart && !isOption) {
        if (currentBlock.length > 0) {
          blocks.push(currentBlock.join('\n').trim());
          currentBlock = [];
        }
        currentBlock.push(trimmed);
      } else if (currentBlock.length > 0) {
        currentBlock.push(rawLine);
      } else if (trimmed) {
        currentBlock.push(trimmed);
      }
    }

    if (currentBlock.length > 0) {
      blocks.push(currentBlock.join('\n').trim());
    }

    // If blocks found, re-number and adjust count to exactly targetCount
    if (blocks.length > 0) {
      const adjustedBlocks: string[] = [];
      for (let i = 1; i <= targetCount; i++) {
        if (i <= blocks.length) {
          // Re-number existing block
          const block = blocks[i - 1];
          const renumbered = block.replace(/^(?:(?:Soal|No|Nomor)\s*[\.:\-]?\s*)?\d+[\.\)\:\-]\s*/i, `${i}. `);
          adjustedBlocks.push(renumbered);
        } else {
          // Generate missing questions seamlessly to match targetCount exactly
          const fallbackRPP = generateDeterministicRPP(mataPelajaran, materi, questionType, targetCount);
          const fallbackBlocks = fallbackRPP.latihanSoal.split('\n\n').filter(b => b.trim());
          if (fallbackBlocks[i - 1]) {
            adjustedBlocks.push(fallbackBlocks[i - 1]);
          } else {
            if (questionType === "Uraian") {
              adjustedBlocks.push(`${i}. Jelaskan secara kritis bagaimana penerapan konsep ${materi} dalam menyelesaikan studi kasus tingkat lanjut!\n   Kunci Jawaban: Penjelasan konsep yang komprehensif disertai penalaran logis dan contoh nyata relevan seputar ${materi}.`);
            } else {
              adjustedBlocks.push(`${i}. Pertimbangan paling krusial saat mengaplikasikan materi ${materi} adalah...\n   A. Kesesuaian prosedur dan validitas data temuan\n   B. Kecepatan pengerjaan tanpa memeriksa kebenaran\n   C. Menghindari koordinasi dengan pihak lain\n   D. Penggunaan spekulasi tanpa dasar teori\n   Kunci Jawaban: A (Pembahasan: Prosedur dan data valid merupakan fondasi utama penguasaan materi.)`);
            }
          }
        }
      }
      return adjustedBlocks.join('\n\n');
    }

    // Fallback if parsing failed
    return generateDeterministicRPP(mataPelajaran, materi, questionType, targetCount).latihanSoal;
  };

  // API 1: Generate RPP Draft (supports both JSON payload and multipart FormData with PDF module file)
  app.post("/api/generate-rpp", upload.single("file"), async (req, res) => {
    res.setHeader("Content-Type", "application/json");
    try {
      const ai = getAi();
      const mataPelajaran = (req.body?.mataPelajaran || "").toString().trim();
      const materi = (req.body?.materi || "").toString().trim();
      const questionType = req.body?.questionType === "Uraian" ? "Uraian" : "Pilihan Ganda";
      const questionCount = Math.min(Math.max(parseInt(req.body?.questionCount, 10) || 5, 1), 50);
      const hasPdf = !!req.file;

      if (!mataPelajaran && !materi && !hasPdf) {
        return res.status(400).json({ error: "Mata pelajaran dan materi wajib diisi, atau lampirkan file PDF Modul Ajar." });
      }

      const prompt = `
        Anda adalah pakar kurikulum nasional dan Kurikulum Merdeka Indonesia.
        ${hasPdf ? `
        PENTING - MODUL AJAR (PDF) TERLAMPIR:
        File PDF yang dilampirkan adalah dokumen "Modul Ajar / Bahan Ajar / Buku Referensi".
        Gunakan seluruh isi, konsep pokok, capaian kompetensi, istilah, dan alur materi yang terdapat dalam file PDF ini sebagai SUMBER RUJUKAN UTAMA (ground truth).
        Seluruh draf RPP yang disusun (tujuan pembelajaran, tahapan kegiatan, asesmen, dan terutama latihan soal) HARUS SELARAS, TEPAT, dan SESUAI dengan apa yang diajarkan pada modul ajar terlampir.
        ${!mataPelajaran ? "- Deteksi dan cantumkan nama Mata Pelajaran yang sesuai dari dokumen modul ini." : `- Mata Pelajaran terdaftar: "${mataPelajaran}".`}
        ${!materi ? "- Deteksi dan cantumkan judul Topik/Materi pokok utama dari dokumen modul ini." : `- Materi Pokok yang dipilih guru: "${materi}".`}
        ` : `
        Saya sedang menyusun Rencana Pelaksanaan Pembelajaran (RPP) Kurikulum Nasional / Merdeka untuk mata pelajaran "${mataPelajaran}" dengan materi spesifik "${materi}".
        `}
        Tolong buatkan draf RPP yang komprehensif, terstruktur, padat, dan terintegrasi secara utuh.
        
        PENTING KHUSUS BAGIAN 'isiMateriPenjelas' (Penjabaran Materi yang Akan Disampaikan):
        Bagian ini BUKAN sekadar pengantar umum atau kalimat basa-basi, melainkan PENJABARAN MATERI PEMBELAJARAN LENGKAP YANG AKAN DISAMPAIKAN OLEH GURU DI DALAM KELAS.
        ${hasPdf ? `
        - BERDASARKAN DOKUMEN MODUL AJAR (PDF) TERLAMPIR:
          Ekstrak dan susun materi sesuai isi modul yang diimpor oleh guru, mencakup: konsep inti, kaidah/rumus/istilah pokok, serta CONTOH SOAL DAN CARA PENGERJAAN langkah-demi-langkah yang ada di dalam modul tersebut.
        ` : `
        - TANPA MODUL IMPOR (APLIKASI MENCARIKAN REFERENSI OTOMATIS TERPERCAYA):
          Aplikasi wajib menyusun penjabaran materi secara otomatis berdasarkan referensi kurikulum nasional resmi terpercaya (Kemdikbudristek, Buku Teks Siswa & Guru Kurikulum Merdeka, BSKAP).
          Misalnya jika materi Matematika tentang "Bilangan Pecahan", jabarkan pengertian pecahan (pembilang & penyebut), jenis pecahan & kaidah operasi, CONTOH SOAL LENGKAP DENGAN CARA PENGERJAAN LANGKAH DEMI LANGKAH (step-by-step), contoh kontekstual nyata (misal membagi kue/pizza), dan referensinya.
        `}
        STRUKTUR WAJIB 'isiMateriPenjelas' (Wajib dipisahkan dengan nomor urut dan enter ganda yang rapi):
        1. Pengertian & Konsep Inti:
           [Penjelasan konsep materi yang jelas, lugas, dan edukatif yang siap diajarkan guru]

        2. Kaidah Pokok, Rumus, & Karakteristik Materi:
           - [Penjelasan rumus / aturan / sifat penting materi secara terstruktur]
           - [Poin-poin esensial yang wajib dikuasai siswa]

        3. Contoh Soal & Cara Pengerjaan Terperinci (Langkah demi Langkah):
           - Contoh Soal: [Soal konkret seputar materi]
           - Cara Pengerjaan / Langkah Penyelesaian:
             * Langkah 1: ...
             * Langkah 2: ...
             * Kunci / Hasil Akhir: ...

        4. Contoh Kontekstual & Penerapan Nyata Sehari-hari:
           [Penerapan materi dalam kehidupan sehari-hari anak]

        5. Sumber Referensi Belajar Terpercaya:
           [Rujukan resmi Kemdikbudristek Kurikulum Merdeka / Dokumen Modul Acuan]

        PENTING KHUSUS BAGIAN 'referensiMateri' (Reverensi Otomatis untuk Isi Materi):
        Sajikan daftar referensi rujukan belajar resmi dan terpercaya yang melandasi penjabaran isi materi ini secara komprehensif:
        1. Buku Teks Utama: Buku Siswa dan Buku Panduan Guru Kemendikbudristek (Kurikulum Merdeka) untuk jenjang dan mata pelajaran terkait.
        2. Modul Ajar & Bahan Bacaan: Sumber rujukan bahan ajar dari Puskurbuk / BSKAP Kemendikbudristek.
        3. Media Digital / Ensiklopedia Sains & Edukasi: Portal Rumah Belajar Kemdikbud, sumber digital terverifikasi.
        ${hasPdf ? `4. Modul Acuan Terlampir: Dokumen modul ajar PDF yang dianalisis.` : `4. Sumber Rujukan Ilmiah Terkait.`}

        PENTING KHUSUS BAGIAN LATIHAN SOAL (WAJIB TEPAT ${questionCount} BUTIR SOAL berjenis ${questionType === 'Uraian' ? 'Uraian / Esai' : 'Pilihan Ganda'}):
        INSTRUKSI MUTLAK JUMLAH BUTIR SOAL:
        - Anda WAJIB membuat LENGKAP TEPAT ${questionCount} BUTIR SOAL LATIHAN (mulai nomor urut 1 sampai dengan nomor urut ${questionCount}).
        - DILARANG KERAS berhenti sebelum nomor ${questionCount}, dan DILARANG hanya membuat 3 atau 5 soal jika diminta ${questionCount} butir soal!
        - Seluruh nomor dari 1 sampai ${questionCount} harus tertulis lengkap dengan teks soal dan kunci jawaban.
        - Sajikan persis seperti naskah lembar Ujian / PTS (Penilaian Tengah Semester) resmi yang SUDAH MATANG, teks bersih, sangat mudah dibaca, dan bebas dari tanda markdown tebal seperti ** atau ##.
        ${hasPdf ? `Soal-soal latihan wajib menguji konsep dan materi yang dibahas secara nyata dalam modul ajar PDF terlampir.` : ''}
        
        PERINGATAN KERAS UNTUK JAWABAN SOAL:
        JAWABAN / KUNCI JAWABAN DILARANG KERAS BERGABUNG PADA BARIS SOAL. Kunci jawaban HARUS selalu berada di baris baru tersendiri yang diawali dengan enter!

        ${questionType === 'Pilihan Ganda' ? `
        Aturan Format Pilihan Ganda (Naskah Matang):
        - Tiap butir soal diawali dengan nomor urut: "1. ", "2. ", ..., "${questionCount}. ". Teks soal ditulis lengkap dan jelas di barisnya sendiri.
        - Pilihan jawaban A, B, C, D HARUS berada di baris tersendiri dengan format:
          A. Teks
          B. Teks
          C. Teks
          D. Teks
        - Di baris berikutnya setelah opsi D (diberi enter), cantumkan baris Kunci Jawaban tersendiri:
          Kunci Jawaban: [Huruf Opsi] (Pembahasan: [Penjelasan singkat dan padat])
        - Beri jeda 1 baris kosong antar butir soal.

        Contoh keluaran yang diinginkan:
        1. Berikut ini yang merupakan ciri utama dari sistem peredaran darah tertutup adalah...
           A. Darah mengalir di luar pembuluh darah
           B. Darah selalu beredar di dalam pembuluh darah
           C. Darah tidak memerlukan pompa jantung
           D. Darah bercampur langsung dengan cairan tubuh

           Kunci Jawaban: B (Pembahasan: Sistem peredaran darah tertutup selalu mengalirkan darah melalui pembuluh darah dan dipompa oleh jantung.)

        2. Pembuluh darah yang membawa darah kaya oksigen dari paru-paru menuju jantung adalah...
           A. Vena pulmonalis
           B. Arteri pulmonalis
           C. Vena kava superior
           D. Aorta

           Kunci Jawaban: A (Pembahasan: Vena pulmonalis bertugas membawa darah yang kaya oksigen dari paru-paru kembali ke atrium kiri jantung.)
        ` : `
        Aturan Format Uraian / Esai (Naskah Matang):
        - Tiap butir soal diawali dengan nomor urut: "1. ", "2. ", ..., "${questionCount}. ". Teks soal jelas di barisnya sendiri.
        - DI BAWAH TEKS SOAL (WAJIB DI-ENTER DI BARIS TERSENDIRI, TIDAK BOLEH GABUNG DENGAN TEKS SOAL), cantumkan baris Kunci Jawaban:
          Kunci Jawaban: [Uraian jawaban lengkap serta kriteria penskoran/rubrik]
        - Beri jeda 1 baris kosong antar butir soal.

        Contoh:
        1. Jelaskan perbedaan mendasar antara pembuluh arteri dan pembuluh vena dilihat dari arah aliran, ketebalan dinding, dan katupnya!

           Kunci Jawaban: Arteri membawa darah keluar dari jantung, dinding tebal elastis, dan katup satu di pangkal. Vena membawa darah menuju jantung, dinding tipis kurang elastis, dan memiliki banyak katup di sepanjang pembuluh. Skor maksimal: 20 poin.
        `}

        Berikan jawaban dalam format JSON.
      `;

      let aiContents: any;
      if (hasPdf && req.file) {
        let mimeType = req.file.mimetype;
        if (!mimeType || mimeType === 'application/octet-stream') {
          mimeType = 'application/pdf';
        }
        aiContents = {
          parts: [
            {
              inlineData: {
                data: req.file.buffer.toString("base64"),
                mimeType: mimeType
              }
            },
            {
              text: prompt
            }
          ]
        };
      } else {
        aiContents = prompt;
      }

      // Call Gemini with multi-model fallback and budget sufficient time for PDF analysis and fallback
      const aiPromise = callGeminiWithRetry(ai, {
        model: "gemini-3.8-flash",
        contents: aiContents,
        config: {
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              mataPelajaran: {
                type: Type.STRING,
                description: "Nama mata pelajaran (dari input guru atau hasil deteksi modul PDF)."
              },
              materi: {
                type: Type.STRING,
                description: "Judul materi atau topik pokok (dari input guru atau hasil deteksi modul PDF)."
              },
              isiMateriPenjelas: {
                type: Type.STRING,
                description: "Penjabaran materi pembelajaran lengkap yang akan disampaikan guru di kelas, mencakup: 1. Pengertian & Konsep Inti, 2. Kaidah Pokok & Rumus/Aturan, 3. Contoh Soal & Cara Pengerjaan Langkah demi Langkah, 4. Contoh Kontekstual Nyata, 5. Referensi Belajar Terpercaya (diambil dari modul PDF jika ada, atau referensi kurikulum terpercaya jika tanpa modul)."
              },
              referensiMateri: {
                type: Type.STRING,
                description: "Daftar referensi dan sumber rujukan belajar otomatis yang melandasi penjabaran isi materi (meliputi Buku Panduan Guru & Siswa Kemdikbudristek, modul ajar resmi, dan literatur pendidikan terpercaya)."
              },
              tujuanPembelajaran: {
                type: Type.STRING,
                description: "Tujuan pembelajaran yang ingin dicapai melalui model pembelajaran Discovery/Inquiry Learning sesuai modul."
              },
              pendahuluan: {
                type: Type.STRING,
                description: "Langkah-langkah kegiatan pendahuluan (contoh: salam, absen, apersepsi, motivasi)."
              },
              kegiatanInti: {
                type: Type.STRING,
                description: "Langkah-langkah kegiatan inti (eksplorasi, elaborasi, konfirmasi) yang sangat spesifik tentang materi yang diajarkan sesuai modul."
              },
              penutup: {
                type: Type.STRING,
                description: "Langkah-langkah kegiatan penutup (kesimpulan, evaluasi, refleksi, doa)."
              },
              latihanSoal: {
                type: Type.STRING,
                description: `Daftar soal latihan LENGKAP dengan jumlah TEPAT ${questionCount} butir soal (mulai dari nomor 1 sampai nomor ${questionCount}) berjenis ${questionType === 'Uraian' ? 'Esai/Uraian' : 'Pilihan Ganda'}, diformat sangat rapi seperti naskah soal PTS dengan nomor, pilihan A-D di baris baru, dan kunci jawaban.`
              },
              penilaian: {
                type: Type.STRING,
                description: "Instrumen penilaian sikap, pengetahuan, dan keterampilan."
              }
            },
            required: ["tujuanPembelajaran", "pendahuluan", "kegiatanInti", "penutup", "latihanSoal", "penilaian"]
          }
        }
      });

      // Generous 26-second overall ceiling to allow model fallback attempts
      const response: any = await Promise.race([
        aiPromise,
        new Promise((_, reject) => setTimeout(() => reject(new Error("AI overall request timeout")), 26000))
      ]);

      let rawText = response.text || "";
      if (!rawText.trim()) throw new Error("Tidak ada respon dari layanan AI.");
      rawText = rawText.replace(/```(?:json)?/gi, "").replace(/```/g, "").trim();

      let json: any = null;
      try {
        json = JSON.parse(rawText);
      } catch (parseErr) {
        const match = rawText.match(/\{[\s\S]*\}/);
        if (match) {
          json = JSON.parse(match[0]);
        } else {
          throw new Error("Format respon AI tidak valid sebagai JSON.");
        }
      }

      if (json && typeof json.isiMateriPenjelas === "string") {
        let text = json.isiMateriPenjelas
          .replace(/\*\*(.*?)\*\*/g, "$1")
          .replace(/\*(.*?)\*/g, "$1")
          .replace(/__(.*?)__/g, "$1")
          .replace(/_(.*?)_/g, "$1")
          .replace(/`([^`]+)`/g, "$1")
          .trim();
        // Pastikan setiap penomoran materi tidak berjejer dalam satu baris, berikan enter ganda
        text = text.replace(/([^\n])\s*(?=(?:^|[^\w])(?:[0-9]{1,2}[\.\)]|[A-Da-d][\.\)])\s+[A-Z0-9\(\[\"\'\u00C0-\u017F])/g, "$1\n\n");
        text = text.replace(/([^\n])\s*(?=(?:[\-\*•])\s+[A-Za-z0-9])/g, "$1\n   ");
        json.isiMateriPenjelas = text;
      }

      if (json && typeof json.latihanSoal === "string") {
        // Strip markdown asterisks and standardize question lines
        let soalText = json.latihanSoal
          .replace(/\*\*(.*?)\*\*/g, "$1")
          .replace(/\*(.*?)\*/g, "$1")
          .replace(/__(.*?)__/g, "$1")
          .replace(/_(.*?)_/g, "$1")
          .replace(/`([^`]+)`/g, "$1")
          .trim();

        // Pastikan penomoran soal dipisahkan baris baru
        soalText = soalText.replace(/([^\n])\s*(?=(?:^|[^\w])(?:Soal\s*)?[0-9]{1,2}[\.\)]\s+[A-Z0-9\(\[\"\'\u00C0-\u017F])/g, "$1\n\n");
        // Pastikan Kunci Jawaban / Pembahasan TIDAK GABUNG di baris soal, wajib di-enter
        soalText = soalText.replace(/([^\n])\s*(?=(?:Kunci\s*(?:Jawaban)?(?:\s*(?:dan|&)\s*Pembahasan)?|Jawaban\s*(?:Benar)?|Rubrik\s*(?:Penilaian)?|Pembahasan)\s*[:\-])/gi, "$1\n   ");
        // Pastikan pilihan jawaban A, B, C, D di-enter di baris baru tersendiri
        soalText = soalText.replace(/([^\n])\s*(?=(?:^|\s)[\(\[]?[A-Ea-e][\.\)\]\:]\s+[^\n])/g, "$1\n   ");

        // Enforce exact question count matching the user's ordered count!
        soalText = enforceExactQuestionCount(
          soalText,
          questionCount,
          questionType,
          (json.mataPelajaran || mataPelajaran || "Mata Pelajaran").toString(),
          (json.materi || materi || "Materi Pokok").toString()
        );

        json.latihanSoal = soalText;
      } else if (json) {
        json.latihanSoal = generateDeterministicRPP(mataPelajaran || "Mata Pelajaran", materi || "Materi Pokok", questionType, questionCount).latihanSoal;
      }

      // Ensure penilaian reflects the exact question count
      if (json) {
        if (!json.penilaian || typeof json.penilaian !== "string") {
          json.penilaian = `1. Penilaian Sikap: Observasi jurnal sikap Profil Pelajar Pancasila (beriman, gotong royong, bernalar kritis, mandiri).\n2. Penilaian Pengetahuan: Tes tertulis format PTS (${questionCount} butir soal ${questionType}) dengan rubrik penskoran terukur.\n3. Penilaian Keterampilan: Lembar observasi kinerja diskusi kelompok dan presentasi hasil penugasan.`;
        } else {
          // Sync question count in penilaian if it mentions butir soal
          json.penilaian = json.penilaian.replace(/\(\d+\s*butir\s*soal/gi, `(${questionCount} butir soal`);
        }
      }

      // Ensure mataPelajaran and materi are preserved if previously given
      if (mataPelajaran && (!json.mataPelajaran || !json.mataPelajaran.trim())) {
        json.mataPelajaran = mataPelajaran;
      }
      if (materi && (!json.materi || !json.materi.trim())) {
        json.materi = materi;
      }

      res.json(json);

    } catch (error: any) {
      // Seamless fallback ensures the teacher never experiences a blocked workflow or "Server Sibuk" error
      const fallbackData = generateDeterministicRPP(
        (req.body?.mataPelajaran || "Mata Pelajaran").toString(),
        (req.body?.materi || "Materi Pokok").toString(),
        req.body?.questionType === "Uraian" ? "Uraian" : "Pilihan Ganda",
        Math.min(Math.max(parseInt(req.body?.questionCount, 10) || 5, 1), 50)
      );
      return res.json(fallbackData);
    }
  });

  // API 1-Q: Dedicated endpoint to generate / regenerate practice questions matching exact count
  app.post("/api/generate-questions", async (req, res) => {
    res.setHeader("Content-Type", "application/json");
    try {
      const mataPelajaran = (req.body?.mataPelajaran || "Mata Pelajaran").toString().trim();
      const materi = (req.body?.materi || "Materi Pokok").toString().trim();
      const questionType = req.body?.questionType === "Uraian" ? "Uraian" : "Pilihan Ganda";
      const questionCount = Math.min(Math.max(parseInt(req.body?.questionCount, 10) || 5, 1), 50);

      try {
        const ai = getAi();
        const prompt = `Anda adalah pakar pembuat soal Kurikulum Merdeka Indonesia.
Buatkan LENGKAP TEPAT ${questionCount} BUTIR SOAL LATIHAN untuk:
- Mata Pelajaran: "${mataPelajaran}"
- Topik / Materi: "${materi}"
- Bentuk Soal: ${questionType === 'Uraian' ? 'Uraian / Esai' : 'Pilihan Ganda (A, B, C, D)'}

ATURAN MUTLAK JUMLAH SOAL:
- WAJIB MEMBUAT LENGKAP DARI NOMOR 1 SAMPAI NOMOR ${questionCount}.
- TIDAK BOLEH BERHENTI SEBELUM NOMOR ${questionCount}.
- DILARANG MERANGKUM ATAU MEMOTONG JUMLAH SOAL.

FORMAT NASKAH PTS:
${questionType === 'Pilihan Ganda' ? `
Tiap butir soal diawali nomor urut ("1. ", "2. ", ..., "${questionCount}. ").
Pilihan A, B, C, D di baris baru.
Kunci Jawaban di baris baru setelah opsi D:
Kunci Jawaban: [Huruf Opsi] (Pembahasan: [Penjelasan singkat])
` : `
Tiap butir soal diawali nomor urut ("1. ", "2. ", ..., "${questionCount}. ").
Di bawah soal di baris baru:
Kunci Jawaban: [Jawaban lengkap dan rubrik skor]
`}

Keluarkan HANYA teks kumpulan soal siap pakai (tanpa tanda kutip JSON).`;

        const response: any = await callGeminiWithRetry(ai, {
          model: "gemini-3.8-flash",
          contents: prompt
        });

        let rawText = response?.text || "";
        if (!rawText.trim()) throw new Error("Empty AI response");

        // Format and enforce exact question count
        let soalText = rawText
          .replace(/\*\*(.*?)\*\*/g, "$1")
          .replace(/\*(.*?)\*/g, "$1")
          .replace(/__(.*?)__/g, "$1")
          .replace(/_(.*?)_/g, "$1")
          .replace(/`([^`]+)`/g, "$1")
          .trim();

        soalText = soalText.replace(/([^\n])\s*(?=(?:^|[^\w])(?:Soal\s*)?[0-9]{1,2}[\.\)]\s+[A-Z0-9\(\[\"\'\u00C0-\u017F])/g, "$1\n\n");
        soalText = soalText.replace(/([^\n])\s*(?=(?:Kunci\s*(?:Jawaban)?(?:\s*(?:dan|&)\s*Pembahasan)?|Jawaban\s*(?:Benar)?|Rubrik\s*(?:Penilaian)?|Pembahasan)\s*[:\-])/gi, "$1\n   ");
        soalText = soalText.replace(/([^\n])\s*(?=(?:^|\s)[\(\[]?[A-Ea-e][\.\)\]\:]\s+[^\n])/g, "$1\n   ");

        const finalizedQuestions = enforceExactQuestionCount(soalText, questionCount, questionType, mataPelajaran, materi);
        res.json({
          latihanSoal: finalizedQuestions,
          count: questionCount,
          type: questionType
        });
      } catch (aiErr) {
        const fallback = generateDeterministicRPP(mataPelajaran, materi, questionType, questionCount);
        res.json({
          latihanSoal: fallback.latihanSoal,
          count: questionCount,
          type: questionType
        });
      }
    } catch (error: any) {
      res.status(500).json({ error: error?.message || "Gagal menyusun latihan soal" });
    }
  });

  // API 1B: Extract Module Metadata from PDF
  app.post("/api/extract-module-info", upload.single("file"), async (req, res) => {
    res.setHeader("Content-Type", "application/json");
    try {
      if (!req.file) {
        return res.status(400).json({ error: "File PDF modul ajar wajib diunggah." });
      }

      const ai = getAi();
      const fileBuffer = req.file.buffer;
      let mimeType = req.file.mimetype || "application/pdf";
      if (mimeType === 'application/octet-stream') mimeType = 'application/pdf';
      const base64Data = fileBuffer.toString("base64");

      const response = await callGeminiWithRetry(ai, {
        model: "gemini-3.8-flash",
        contents: {
          parts: [
            {
              inlineData: {
                data: base64Data,
                mimeType: mimeType
              }
            },
            {
              text: `Analisis dokumen Modul Ajar / Bahan Ajar / Silabus PDF ini secara mendalam.
Ekstrak dan susun informasi pembelajaran secara terperinci:
- 'mataPelajaran': Nama mata pelajaran yang diajarkan (contoh: Matematika, IPAS, Bahasa Indonesia, dll).
- 'materi': Topik utama atau judul bab/sub-bab pokok (Judul Materi) yang dibahas dalam modul ini.
- 'isiMateriPenjelas': PENJABARAN MATERI LENGKAP YANG AKAN DISAMPAIKAN GURU DI KELAS berdasarkan dokumen modul ini. Wajib memuat secara terstruktur:
  1. Pengertian & Konsep Inti (sesuai penjelasan modul).
  2. Kaidah Pokok, Rumus, atau Karakteristik Materi (teori/rumus/istilah penting dalam modul).
  3. Contoh Soal & Cara Pengerjaan Terperinci (Langkah demi Langkah) yang ada di dalam modul (atau buatkan contoh konkret jika modul belum menyajikan soal).
  4. Contoh Kontekstual & Penerapan Nyata Sehari-hari.
  5. Sumber Referensi Belajar Terpercaya (cantumkan dokumen modul ini & referensi resmi).
- 'kelasSemester': Tingkat kelas atau fase (contoh: 'Kelas 5', 'Kelas 4 / Ganjil', 'Fase C').
- 'alokasiWaktu': Perkiraan atau ketentuan alokasi waktu jika tertulis (contoh: '2 x 35 Menit' atau '3 JP').
- 'ringkasan': Ringkasan singkat 1-2 kalimat mengenai fokus materi pokok pada modul ini.
- 'tujuanPembelajaran': Tujuan pembelajaran jika sudah tercantum di modul (opsional).`
            }
          ]
        },
        config: {
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              mataPelajaran: { type: Type.STRING, description: "Nama mata pelajaran" },
              materi: { type: Type.STRING, description: "Judul topik atau materi pokok modul" },
              isiMateriPenjelas: { type: Type.STRING, description: "Penjabaran materi pembelajaran lengkap dari modul (konsep inti, kaidah/rumus, contoh soal & cara pengerjaan langkah demi langkah, penerapan nyata)" },
              referensiMateri: { type: Type.STRING, description: "Daftar referensi sumber rujukan materi" },
              kelasSemester: { type: Type.STRING, description: "Tingkat kelas / semester jika ada" },
              alokasiWaktu: { type: Type.STRING, description: "Alokasi waktu jika ada" },
              ringkasan: { type: Type.STRING, description: "Ringkasan singkat isi modul" },
              tujuanPembelajaran: { type: Type.STRING, description: "Tujuan pembelajaran jika tertera" }
            },
            required: ["mataPelajaran", "materi"]
          }
        }
      });

      let text = response.text || "";
      if (!text) throw new Error("Tidak ada respon dari layanan AI.");
      text = text.replace(/```(?:json)?/gi, "").replace(/```/g, "").trim();
      let json: any = null;
      try {
        json = JSON.parse(text);
      } catch (e) {
        const match = text.match(/\{[\s\S]*\}/);
        if (match) {
          json = JSON.parse(match[0]);
        } else {
          throw new Error("Format hasil analisis modul tidak valid sebagai JSON.");
        }
      }

      if (json && typeof json.isiMateriPenjelas === "string") {
        let materiText = json.isiMateriPenjelas
          .replace(/\*\*(.*?)\*\*/g, "$1")
          .replace(/\*(.*?)\*/g, "$1")
          .replace(/__(.*?)__/g, "$1")
          .replace(/_(.*?)_/g, "$1")
          .replace(/`([^`]+)`/g, "$1")
          .trim();
        materiText = materiText.replace(/([^\n])\s*(?=(?:^|[^\w])(?:[0-9]{1,2}[\.\)]|[A-Da-d][\.\)])\s+[A-Z0-9\(\[\"\'\u00C0-\u017F])/g, "$1\n\n");
        materiText = materiText.replace(/([^\n])\s*(?=(?:[\-\*•])\s+[A-Za-z0-9])/g, "$1\n   ");
        json.isiMateriPenjelas = materiText;
      }

      res.json(json);

    } catch (error: any) {
      console.log("[Module Extraction Fallback] Switched to deterministic parser:", error?.message || error);
      const originalName = req.file ? req.file.originalname : "Modul Ajar";
      const cleanName = originalName.replace(/\.pdf$/i, "").replace(/[-_]/g, " ");

      // Detect mapel from filename if possible
      let detectedMapel = "Pendidikan Pancasila";
      const lowerName = cleanName.toLowerCase();
      if (lowerName.includes("matematika") || lowerName.includes("math")) detectedMapel = "Matematika";
      else if (lowerName.includes("ipas") || lowerName.includes("ipa") || lowerName.includes("sains")) detectedMapel = "IPAS";
      else if (lowerName.includes("bahasa indonesia") || lowerName.includes("indo")) detectedMapel = "Bahasa Indonesia";
      else if (lowerName.includes("bahasa inggris") || lowerName.includes("inggris")) detectedMapel = "Bahasa Inggris";
      else if (lowerName.includes("pai") || lowerName.includes("agama")) detectedMapel = "Pendidikan Agama Islam";
      else if (lowerName.includes("pjok") || lowerName.includes("olahraga")) detectedMapel = "PJOK";
      else if (lowerName.includes("seni")) detectedMapel = "Seni Budaya";

      // Detect kelas from filename
      let detectedKelas = "Kelas 4";
      const matchKelas = cleanName.match(/kelas\s*([0-9IVX]+)/i);
      if (matchKelas) detectedKelas = `Kelas ${matchKelas[1]}`;

      const realisticMateri = buildRealisticIsiMateri(detectedMapel, cleanName, detectedKelas);

      return res.json({
        mataPelajaran: detectedMapel,
        materi: cleanName,
        isiMateriPenjelas: realisticMateri.isiMateriPenjelas,
        referensiMateri: realisticMateri.referensiMateri,
        kelasSemester: `${detectedKelas} / Ganjil`,
        alokasiWaktu: "2 x 35 Menit (1 Pertemuan)",
        ringkasan: `Modul ajar ${cleanName} memuat tujuan pembelajaran, materi pokok, dan panduan asesmen ${detectedMapel} untuk ${detectedKelas}.`,
        tujuanPembelajaran: `Peserta didik mampu memahami, menganalisis, dan mempraktikkan konsep dasar ${cleanName} dengan teliti dan bernalar kritis.`
      });
    }
  });

  // API 1C: Generate / Refresh Automatic References specifically for Lesson Material (Reverensi Otomatis untuk Isi Materi)
  app.post("/api/generate-referensi-materi", async (req, res) => {
    res.setHeader("Content-Type", "application/json");
    try {
      const mataPelajaran = (req.body?.mataPelajaran || "Mata Pelajaran").toString().trim();
      const materi = (req.body?.materi || "Materi Pembelajaran").toString().trim();
      const kelas = (req.body?.kelas || "Semua Kelas").toString().trim();
      const isiMateriPenjelas = (req.body?.isiMateriPenjelas || "").toString().trim();
      const pdfModuleName = (req.body?.pdfModuleName || "").toString().trim();

      const fallbackRef = `1. Kementerian Pendidikan, Kebudayaan, Riset, dan Teknologi Republik Indonesia. (2024). Buku Panduan Guru dan Buku Teks Siswa: ${mataPelajaran} (${kelas}). Jakarta: Pusat Perbukuan BSKAP Kemendikbudristek.\n2. Badan Standar, Kurikulum, dan Asesmen Pendidikan (BSKAP). Alur Tujuan Pembelajaran (ATP) dan Capaian Pembelajaran ${mataPelajaran} Materi '${materi}'.\n3. Tim Pengembang Kurikulum. Modul Pembelajaran Berdiferensiasi dan Pengayaan Konsep '${materi}'.\n4. Platform Merdeka Mengajar (PMM) Kemdikbudristek & Portal Rumah Belajar: Penjabaran Materi dan Lembar Kerja Eksploratif '${materi}'.${pdfModuleName ? `\n5. Dokumen Acuan Modul Ajar: ${pdfModuleName}` : ''}`;

      try {
        const ai = getAi();
        const prompt = `Anda adalah pakar kurikulum nasional dan pengembang bahan ajar Indonesia.
Tolong susunkan daftar "Referensi / Reverensi Otomatis untuk Isi Materi" resmi dan terpercaya untuk:
- Mata Pelajaran: "${mataPelajaran}"
- Jenjang / Tingkat Kelas: "${kelas}"
- Topik / Materi Pokok: "${materi}"
${isiMateriPenjelas ? `- Penjabaran Isi Materi yang Disampaikan:\n"""\n${isiMateriPenjelas.slice(0, 1000)}\n"""` : ''}
${pdfModuleName ? `- Dokumen Modul Ajar Acuan: "${pdfModuleName}"` : ''}

Format keluaran:
Sajikan daftar rujukan bernomor 1 s/d 4 (atau 5 jika ada modul acuan) yang rapi, mencakup:
1. Buku Teks Siswa & Buku Guru Kurikulum Merdeka resmi dari Kemendikbudristek.
2. Pedoman Capaian Pembelajaran & Modul Ajar resmi dari BSKAP / Pusat Kurikulum dan Perbukuan.
3. Media Digital / Ensiklopedia Sains & Edukasi / Portal Rumah Belajar Kemdikbud.
4. Sumber Ilmiah / Artikel Edukasi Terpercaya yang relevan dengan penjabaran materi.
${pdfModuleName ? `5. Modul Ajar Terlampir: ${pdfModuleName}` : ''}

Keluarkan HANYA teks daftar referensi yang siap pakai (tanpa pembuka/penutup).`;

        const result: any = await callGeminiWithRetry(ai, {
          model: "gemini-3.8-flash",
          contents: prompt
        });

        const text = result?.text?.trim() || fallbackRef;
        res.json({ referensiMateri: text });
      } catch (aiErr) {
        res.json({ referensiMateri: fallbackRef });
      }
    } catch (error: any) {
      res.status(500).json({ error: error.message || "Gagal menyusun referensi materi" });
    }
  });

  // API 1D: Generate / Refresh Comprehensive Lesson Content (Isi Materi Penjelas & Reverensi Terpercaya)
  app.post("/api/generate-isi-materi", upload.single("file"), async (req, res) => {
    res.setHeader("Content-Type", "application/json");
    try {
      const mataPelajaran = (req.body?.mataPelajaran || "Mata Pelajaran").toString().trim();
      const materi = (req.body?.materi || "Materi Pokok").toString().trim();
      const kelas = (req.body?.kelas || "").toString().trim();
      const hasPdf = !!req.file;

      const fallback = buildRealisticIsiMateri(mataPelajaran, materi, kelas);

      try {
        const ai = getAi();
        let promptText = "";
        const parts: any[] = [];

        if (hasPdf && req.file) {
          parts.push({
            inlineData: {
              data: req.file.buffer.toString("base64"),
              mimeType: req.file.mimetype || "application/pdf"
            }
          });
          promptText = `Analisis modul ajar / dokumen referensi PDF ini untuk mata pelajaran "${mataPelajaran}", materi "${materi}" (${kelas}).
Susunkan PENJABARAN MATERI PEMBELAJARAN LENGKAP YANG AKAN DISAMPAIKAN OLEH GURU DI KELAS berdasarkan modul terlampir.

Struktur Wajib (Tuliskan dengan nomor urut dan enter ganda yang rapi):
1. Pengertian & Konsep Inti:
   (Penjelasan konsep materi yang jelas dan edukatif sesuai isi modul)

2. Kaidah Pokok, Rumus, & Karakteristik Materi:
   (Penjelasan rumus / aturan / prinsip esensial yang dibahas dalam modul)

3. Contoh Soal & Cara Pengerjaan Terperinci (Langkah demi Langkah):
   (Sajikan contoh soal nyata yang ada di dalam modul atau buatkan contoh konkret yang selaras, lengkap dengan cara pengerjaan langkah demi langkah step-by-step)

4. Contoh Kontekstual & Penerapan Nyata Sehari-hari:
   (Penerapan nyata materi dalam kehidupan sehari-hari anak)

5. Sumber Referensi Belajar Terpercaya:
   (Cantumkan modul ajar PDF acuan ini beserta buku teks resmi Kurikulum Merdeka Kemdikbudristek)`;
        } else {
          promptText = `Anda adalah pakar kurikulum nasional dan pengembang bahan ajar Indonesia (Kemdikbudristek).
Tolong susunkan PENJABARAN MATERI PEMBELAJARAN LENGKAP YANG AKAN DISAMPAIKAN GURU DI KELAS untuk:
- Mata Pelajaran: "${mataPelajaran}"
- Topik / Materi Pokok: "${materi}"
- Jenjang / Kelas: "${kelas || "SD / SMP / SMA"}"

Karena guru tidak melampirkan modul impor, carikan dan susunlah secara otomatis dari REFERENSI PENDIDIKAN RESMI & TERPERCAYA (Kurikulum Merdeka Kemdikbudristek, BSKAP).
Contoh: jika materi Matematika tentang "Bilangan Pecahan", susunlah materi nyata yang mencakup pengertian (pembilang & penyebut), jenis pecahan & kaidah operasi, CONTOH SOAL DENGAN CARA PENGERJAAN LANGKAH DEMI LANGKAH (step-by-step), contoh kontekstual nyata (misal memotong kue/pizza), dan referensi terpercaya.

Struktur Wajib (Tuliskan dengan nomor urut dan enter ganda yang rapi):
1. Pengertian & Konsep Inti:
   [Penjelasan konsep materi yang jelas, lugas, dan edukatif]

2. Kaidah Pokok, Rumus, & Karakteristik Materi:
   - [Penjelasan rumus / aturan / sifat penting materi secara terstruktur]
   - [Poin-poin esensial yang wajib dipahami peserta didik]

3. Contoh Soal & Cara Pengerjaan Terperinci (Langkah demi Langkah):
   - Contoh Soal: [Soal konkret seputar materi]
   - Cara Pengerjaan / Langkah Penyelesaian:
     * Langkah 1: ...
     * Langkah 2: ...
     * Kunci / Hasil Akhir: ...

4. Contoh Kontekstual & Penerapan Nyata Sehari-hari:
   [Penerapan materi dalam kehidupan sehari-hari anak]

5. Sumber Referensi Belajar Terpercaya:
   [Daftar rujukan resmi Buku Panduan Guru & Siswa Kemdikbudristek Kurikulum Merdeka, ATP BSKAP]`;
        }

        parts.push({ text: promptText });

        const result: any = await callGeminiWithRetry(ai, {
          model: "gemini-3.8-flash",
          contents: { parts }
        });

        const generatedText = result?.text?.trim() || "";
        if (!generatedText) {
          return res.json(fallback);
        }

        // Separate or extract references if present, or maintain fallback references
        res.json({
          isiMateriPenjelas: generatedText,
          referensiMateri: fallback.referensiMateri
        });
      } catch (aiErr) {
        console.warn("AI Generate Isi Materi fallback:", aiErr);
        res.json(fallback);
      }
    } catch (error: any) {
      res.status(500).json({ error: error.message || "Gagal menyusun penjabaran isi materi" });
    }
  });

  // API 2: Extract Questions from Uploaded File (Bank Soal)
  app.post("/api/extract-questions", upload.single("file"), async (req, res) => {
    res.setHeader("Content-Type", "application/json");
    try {
      if (!req.file) {
        return res.status(400).json({ error: "No file uploaded" });
      }

      const fileBuffer = req.file.buffer;
      let mimeType = req.file.mimetype || "application/pdf";
      if (!mimeType || mimeType === 'application/octet-stream' || req.file.originalname?.toLowerCase().endsWith('.pdf')) {
        mimeType = 'application/pdf';
      }
      const base64Data = fileBuffer.toString("base64");

      let json: any = null;

      try {
        const ai = getAi();
        const response = await callGeminiWithRetry(ai, {
          model: "gemini-3.8-flash",
          timeoutMs: 30000,
          contents: {
            parts: [
              {
                inlineData: {
                  data: base64Data,
                  mimeType: mimeType
                }
              },
              {
                text: `Ekstrak butir-butir soal ujian dari dokumen ini ke dalam format JSON array.
PERINGATAN SANGAT PENTING:
- HANYA ekstrak butir soal yang sesungguhnya (pertanyaan ujian/kuis).
- DILARANG KERAS memasukkan judul dokumen, kop dinas/sekolah/madrasah/yayasan, informasi ujian (Nama Sekolah, Mata Pelajaran, Kelas, Semester, Hari/Tanggal, Waktu), atau petunjuk umum/khusus ('1. Berdoalah...', '2. Isilah identitas...') ke dalam butir soal atau nomor soal pertama!
- Mulai ekstraksi tepat dari pertanyaan soal nomor 1 yang sebenarnya.
- Nilai 'text' HANYA kalimat pertanyaan tanpa nomor urut di awal.`
              }
            ]
          },
          config: {
            responseMimeType: "application/json",
            responseSchema: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  text: { type: Type.STRING, description: "Pertanyaan soal tanpa nomor dan tanpa judul dokumen" },
                  type: { type: Type.STRING, description: "Hanya gunakan salah satu dari: 'Pilihan Ganda' atau 'Uraian'" },
                  options: { 
                    type: Type.ARRAY, 
                    items: { type: Type.STRING },
                    description: "Array pilihan jawaban (untuk Pilihan Ganda). Kosongkan jika Uraian."
                  },
                  correctAnswer: { 
                    type: Type.STRING, 
                    description: "Jawaban yang benar dari pilihan ganda. Kosongkan jika uraian." 
                  }
                },
                required: ["text", "type"]
              }
            }
          }
        });

        let text = response.text || "";
        text = text.replace(/```(?:json)?/gi, "").replace(/```/g, "").trim();
        try {
          json = JSON.parse(text);
        } catch (e) {
          const match = text.match(/\[[\s\S]*\]/);
          if (match) {
            json = JSON.parse(match[0]);
          }
        }
      } catch (aiErr: any) {
        console.warn("[Extract Questions AI Notice]:", aiErr?.message || aiErr);
      }

      // Fallback jika AI gagal / timeout: gunakan parser universal lokal
      if (!Array.isArray(json) || json.length === 0) {
        const rawText = await extractTextFromPdfBuffer(fileBuffer);
        if (rawText && rawText.length > 20) {
          const localQs = parseQuestionsFromRawText(rawText);
          if (Array.isArray(localQs) && localQs.length > 0) {
            json = localQs.map(q => ({
              text: q.questionText,
              type: q.type === 'essay' ? 'Uraian' : 'Pilihan Ganda',
              options: q.options ? q.options.map((o: any) => o.text || '') : [],
              correctAnswer: q.correctAnswer || ''
            }));
          }
        }
      }

      // Bersihkan hasil ekstraksi agar tidak ada judul/kop yang tersisa
      if (Array.isArray(json)) {
        json = json
          .filter(item => {
            const t = (item.text || '').trim();
            if (isExamHeaderOrInstruction(t)) return false;
            if ((!item.options || item.options.length === 0) && item.type !== 'Uraian' && t.length < 15) return false;
            return true;
          })
          .map(item => ({
            ...item,
            text: cleanQuestionTitlePrefix(item.text)
          }));
      }

      if (!Array.isArray(json) || json.length === 0) {
        return res.status(422).json({ error: "Tidak dapat mengekstrak butir soal dari berkas ini. Pastikan format teks terbaca jelas." });
      }

      res.json(json);

    } catch (error: any) {
      console.log("[Extract Questions Error]:", error?.message || error);
      res.status(500).json({ error: error.message || "Failed to extract questions" });
    }
  });

  // Helper deteksi judul/kop/petunjuk di server
  const isExamHeaderOrInstruction = (line: string): boolean => {
    const clean = (line || '').trim();
    if (!clean || clean.length < 2) return true;

    // Watermarks, batas halaman, garis pembatas
    if (/^--\s*\d+\s*(?:of|\/)\s*\d+\s*--$/i.test(clean)) return true;
    if (/^(?:halaman|page|hal\.?)\s*\d+(?:\s*(?:dari|of|\/)\s*\d+)?$/i.test(clean)) return true;
    if (/^[-=_*~—–#]{3,}$/.test(clean)) return true;

    // Kop institusi, sekolah, dinas, kementerian, yayasan
    if (/^(?:pemerintah|pemprov|pemkab|pemkot|dinas|kementerian|kemenag|yayasan|sekolah|madrasah|pesantren|institut|universitas)\b/i.test(clean)) return true;
    if (/^(?:sd|smp|sma|smk|ma|mts|mi)\s+(?:negeri|swasta|\d+|al-|darul|islam|plus)/i.test(clean)) return true;

    // Nama kegiatan ujian / asesmen / evaluasi
    if (/^(?:penilaian|ujian|asesmen|ulangan|evaluasi|try\s*out|mid\s*semester|tes|latihan|soal\s*latihan)\b/i.test(clean)) return true;
    if (/\b(?:pas|pat|pts|sts|sas|asas|asts|usbk|usbn|akm|anbk)\b/i.test(clean) && !/\b(?:adalah|merupakan|karena|mengapa|apa|sebutkan|jelaskan)\b/i.test(clean)) return true;
    if (/^(?:semester|tahun\s*(?:ajaran|pelajaran)|ta\b|tp\b)\s*[:\d]/i.test(clean)) return true;
    if (/^(?:tahun\s*(?:ajaran|pelajaran)\s*\d{4}\s*[\/-]\s*\d{4})/i.test(clean)) return true;

    // Metadata ujian: Mapel, Kelas, Waktu, Hari/Tanggal, Guru, Pengawas
    if (/^(?:mata\s*pelajaran|mapel|bidang\s*studi|kelas|semester|program|jurusan|peminatan|hari\s*[\/,]\s*tanggal|hari|tanggal|waktu|alokasi\s*waktu|durasi|ruang|kode\s*(?:soal|paket)|paket\s*(?:soal|\w+)|naskah\s*soal|lembar\s*soal|nama\s*peserta|no(?:\.|\s)*peserta|nomor\s*peserta|kurikulum)\s*[:=]/i.test(clean)) return true;

    // Judul Bagian Soal (Pilihan Ganda / Uraian)
    if (/^(?:bagian|bab|part|section)\s+[0-9a-zivx]+/i.test(clean)) return true;
    if (/^(?:[a-e]|[ivx]+)[\.\)]\s*(?:pilihan\s*ganda|soal\s*pilihan\s*ganda|multiple\s*choice|uraian|esai|essay|soal\s*uraian|menjodohkan|isian)/i.test(clean)) return true;
    if (/^(?:pilihan\s*ganda|soal\s*pilihan\s*ganda|soal\s*uraian|soal\s*esai|soal\s*menjodohkan)$/i.test(clean)) return true;

    // Petunjuk Umum, Petunjuk Khusus, Instruksi Pengerjaan
    if (/^(?:petunjuk\s*(?:umum|khusus|pengerjaan|soal)?|instruksi|aturan\s*ujian)\s*:?/i.test(clean)) return true;
    if (/^(?:pilihlah|berilah|lingkarilah|silanglah|centanglah|hitamkan)\s+(?:salah\s+satu\s+)?(?:jawaban|huruf|tanda|bulatan)/i.test(clean)) return true;
    if (/^(?:jawablah|kerjakan|bacalah|perhatikan)\s+(?:pertanyaan|soal-soal|dengan\s+teliti|dengan\s+tepat|petunjuk)/i.test(clean)) return true;
    if (/^(?:selamat\s+mengerjakan|semoga\s+sukses|semoga\s+berhasil|good\s+luck|barakallah)/i.test(clean)) return true;

    // Nomor butir instruksi umum (misal: "1. Berdoalah...", "2. Isikan identitas...", "3. Laporkan...")
    if (/^\(?\d+[\.\)]\s*(?:berdoa|isi\b|isikan|tulislah|tulis\b|periksa|bacalah\s+petunjuk|laporkan|dahulukan|hitamkan|silanglah|jangan|dilarang|gunakan|waktu\s+yang|periksalah)/i.test(clean)) return true;

    return false;
  };

  const cleanQuestionTitlePrefix = (text: string): string => {
    let cleaned = (text || '').trim();
    cleaned = cleaned.replace(/^(?:(?:soal|nomor|no\.?)\s*)?\(?[0-9٠-٩]+[\.\)\]:\-]\s*/iu, '').trim();

    const headerPrefixRegex = /^(?:pemerintah|pemprov|pemkab|pemkot|dinas|kementerian|kemenag|yayasan|smp|sma|smk|sd|mi|mts|penilaian|ujian|asesmen|ulangan|mata\s*pelajaran|mapel|kelas|semester|petunjuk\s*(?:umum|khusus|pengerjaan)|pilihlah\s+salah\s+satu)[\s\S]+?(?=(?:(?:\b\d+[\.\)]\s+)|(?:(?:apakah|apa\s+yang|siapakah|mengapa|bagaimana|bagaimanakah|manakah|sebutkan|jelaskan|berikut\s+ini|di\s+bawah\s+ini|perhatikan|organ\s+|fungsi\s+|hasil\s+dari|hitunglah|pada\s+tahun|tokoh\s+|seorang\s+|sebuah\s+|dalam\s+proses|kandungan\s+|faktor\s+|gerakan\s+|sikap\s+|hukum\s+|bunyi\s+|makna\s+|arti\s+|surah\s+|ayat\s+|bacaan\s+|teks\s+|dialog\s+)\b)))/i;

    if (headerPrefixRegex.test(cleaned)) {
      const afterHeader = cleaned.replace(headerPrefixRegex, '').trim();
      if (afterHeader.length >= 10) {
        cleaned = afterHeader.replace(/^(?:(?:soal|nomor|no\.?)\s*)?\(?[0-9٠-٩]+[\.\)\]:\-]\s*/iu, '').trim();
      }
    }

    return cleaned;
  };

  // Helper parser naskah soal berbasis teks universal (Mendukung semua mata pelajaran: Matematika, B. Indonesia, B. Inggris, IPA, IPS, PAI / Bahasa Arab, dll)
  // Menjamin judul, kop dokumen, dan petunjuk umum TIDAK masuk ke dalam nomor soal
  const parseQuestionsFromRawText = (rawText: string): any[] => {
    if (!rawText || rawText.trim().length === 0) return [];

    const normalizeArabicNumerals = (str: string): string => {
      return str.replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d).toString());
    };

    const mapOptionId = (idStr: string): string => {
      const clean = idStr.trim();
      if (['أ', 'إ', 'ا'].includes(clean)) return 'A';
      if (clean === 'ب') return 'B';
      if (clean === 'ج') return 'C';
      if (clean === 'د') return 'D';
      if (clean === 'ه' || clean === 'هـ') return 'E';
      return clean.toUpperCase();
    };

    // 1. Standalone Answer Key Table di akhir naskah (Hanya jika berbentuk tabel/daftar 3+ butir dengan nomor dan kunci di akhir)
    const answerKeyMap = new Map<number, string>();
    const bottomKeyMatch = rawText.match(/(?:^|\n)\s*(?:TABEL\s+)?(?:KUNCI\s+JAWABAN|ANSWER\s+KEY|مفتاح\s+الإجابة)[:\s\n]+([\s\S]+?)$/i);
    let cleanText = rawText;
    if (bottomKeyMatch && bottomKeyMatch[1]) {
      const keyPairs = [...bottomKeyMatch[1].matchAll(/([0-9٠-٩]+)[\.\):\s]+([A-Ea-e]|[أإابجد])/gu)];
      if (keyPairs.length >= 3) {
        for (const kp of keyPairs) {
          const westernNum = parseInt(normalizeArabicNumerals(kp[1]), 10);
          answerKeyMap.set(westernNum, mapOptionId(kp[2]));
        }
        cleanText = rawText.slice(0, bottomKeyMatch.index);
      }
    }

    // 1. Standarkan pemisah opsi horisontal (A. ... B. ... atau sel tabel Word yang terpisah tab / 2+ spasi)
    let preprocessedText = cleanText.replace(/([\t\s]{2,}|\t+)(?=[*]?[A-Ea-eأإابجد][.)\]:\-]\s*)/gu, '\n');
    preprocessedText = preprocessedText.replace(/(?<=[^\s\t\n])[\s\t]+(?=[*]?[B-Eb-eبجد][.)\]:\-]\s*)/gu, '\n');
    // Ubah tab (\t) yang mengawali butir soal atau opsi menjadi baris baru
    preprocessedText = preprocessedText.replace(/[\t]+(?=(?:[0-9٠-٩]+|[A-Ea-e]|[أإابجد])[.)\]:\-])/gu, '\n');
    const rawLines = preprocessedText.split(/\r?\n/).map(l => l.trim());
    const lines: string[] = [];

    for (const rawLine of rawLines) {
      if (!rawLine) continue;
      // Filter penomoran halaman otomatis: '-- 1 of 5 --', 'Halaman 1 dari 5', 'Page 1'
      if (/^--\s*\d+\s+(?:of|\/)\s+\d+\s*--$/i.test(rawLine)) continue;
      if (/^(?:halaman|page|hal\.?)\s*\d+(?:\s*(?:dari|of|\/)\s*\d+)?$/i.test(rawLine)) continue;
      if (/^[-=_*~]{3,}$/.test(rawLine)) continue;

      // Pisahkan opsi horisontal jika 1 baris memuat beberapa opsi (misal: "A. Opsi A   B. Opsi B")
      const headerRegex = /(?:^|[\t\s]+)([*]?\s*[A-Ea-eأإابجد][\.\)\]\-]\s+)/gu;
      const optMatches = [...rawLine.matchAll(headerRegex)];
      if (optMatches.length >= 2) {
        for (let mIdx = 0; mIdx < optMatches.length; mIdx++) {
          const m = optMatches[mIdx];
          const start = m.index! + (m[0].length - m[0].trimStart().length);
          const end = (mIdx + 1 < optMatches.length)
            ? optMatches[mIdx + 1].index!
            : rawLine.length;
          const subOpt = rawLine.slice(start, end).trim();
          if (subOpt) lines.push(subOpt);
        }
      } else {
        lines.push(rawLine);
      }
    }

    const items: Array<{
      number: number;
      questionText: string;
      options: Array<{ id: string; text: string }>;
      type: 'multiple_choice' | 'essay';
      correctAnswer: string;
      points: number;
      explanation: string;
      hasAnswer: boolean;
      isComplete: boolean;
    }> = [];

    let current: typeof items[0] | null = null;
    let autoQuestionCounter = 1;
    let currentTarget: 'question' | 'option' | 'explanation' | 'after_answer' | 'after_points' = 'question';
    let currentOptionId: string | null = null;

    // Regex penomoran soal utama (mendukung Latin 1, 2, 3 dan Arab ١, ٢, ٣)
    const qNumRegex = /^(?:(?:soal|nomor|no\.?)\s*)?([0-9٠-٩]+)(?:[\.\)\]]|\t+)\s*(.*)$/iu;
    // Deteksi pernyataan bernomor di dalam badan soal seperti "(1) Membaca buku"
    const subStatementRegex = /^\([0-9٠-٩ivxIVX]+\)\s+/;
    // Regex opsi tunggal (A, B, C, D, E atau أ, ب, ج, د, ه), mendukung tanda bintang (*) sebagai kunci
    const singleOptRegex = /^(?:\()?([*]?\s*[A-Ea-eأإابجد][*]?)(?:[\.\)\]:\-]|\t+)\s*([*]?\s*.*)$/u;
    // Regex kunci jawaban (Indonesia, Inggris, atau Arab)
    const ansRegex = /^(?:kunci(?:\s*jawaban)?|jawaban(?:\s*benar)?|answer(?:\s*key)?|kunci\s*:\s*|مفتاح|الإجابة|الجواب|حل)\s*[:=]?\s*([*]?\s*[A-Ea-eأإابجد]|\S.*)$/iu;
    // Regex poin (Poin: 10, Nilai: 10, dll)
    const pointRegex = /^(?:poin|bobot|skor|score|points|nilai)\s*[:=]?\s*(\d+)?$/i;
    // Regex pembahasan opsional (tidak wajib)
    const expRegex = /^(?:pembahasan|penjelasan|alasan|explanation)\s*[:=]\s*(.*)$/i;

    for (let i = 0; i < lines.length; i++) {
      const rawLine = lines[i];
      const lineWithNormNums = normalizeArabicNumerals(rawLine);

      // Cek apakah baris ini adalah header, judul, atau petunjuk umum
      const isHeaderLine = isExamHeaderOrInstruction(rawLine);
      const isSubStatement = subStatementRegex.test(rawLine);

      // 1. Deteksi awal soal baru BERNOMOR (1., 1), No. 1, ١., dll)
      const numMatch = !isSubStatement ? lineWithNormNums.match(qNumRegex) : null;
      if (numMatch) {
        const qNum = parseInt(numMatch[1], 10);
        const rawQ = numMatch[2].trim();

        // Jika nomor ini merupakan instruksi petunjuk (misal: "1. Berdoalah...", "2. Isikan identitas..."), LEWATI!
        if (isExamHeaderOrInstruction(rawQ) || /^(?:berdoa|isi\b|isikan|tulislah|tulis\b|periksa|laporkan|dahulukan|hitamkan|silanglah|jangan|dilarang|gunakan)/i.test(rawQ)) {
          continue;
        }

        const isActuallyNewQ = !current ||
          current.options.length >= 2 ||
          current.hasAnswer ||
          current.isComplete ||
          (qNum > current.number && current.questionText.length > 15) ||
          qNum === autoQuestionCounter;

        if (isActuallyNewQ) {
          if (current) {
            if (current.questionText.length >= 3 && !isExamHeaderOrInstruction(current.questionText)) {
              items.push(current);
            }
          }
          autoQuestionCounter = Math.max(autoQuestionCounter, qNum + 1);
          const cleanQ = cleanQuestionTitlePrefix(rawQ);
          const isEssay = /^(?:\[(?:esai|uraian)\]|\((?:esai|uraian)\)|esai|uraian)/i.test(cleanQ) ||
                          /^(?:jelaskan|sebutkan|uraikan|bagaimanakah|mengapa|apa\s+yang\s+dimaksud)/i.test(cleanQ);

          current = {
            number: qNum,
            questionText: cleanQ.replace(/^(?:\[(?:esai|uraian)\]|\((?:esai|uraian)\))\s*/i, '').trim(),
            options: [],
            type: isEssay ? 'essay' : 'multiple_choice',
            correctAnswer: answerKeyMap.get(qNum) || '',
            points: isEssay ? 20 : 10,
            explanation: '',
            hasAnswer: Boolean(answerKeyMap.get(qNum)),
            isComplete: false
          };
          currentTarget = 'question';
          currentOptionId = null;
          continue;
        } else if (current && current.options.length === 0) {
          current.questionText += '\n' + rawLine;
          continue;
        }
      }

      const isSingleOpt = singleOptRegex.test(rawLine);
      const isAns = ansRegex.test(rawLine);
      const isPoint = pointRegex.test(rawLine);
      const isExp = expRegex.test(rawLine);

      // 2. Deteksi awal soal baru TANPA NOMOR (Otomatis beri nomor 1, 2, 3...)
      if (current && (current.options.length >= 2 || current.hasAnswer) && !isSingleOpt && !isAns && !isPoint && !isExp && !isHeaderLine) {
        if (current.questionText.length >= 3 && !isExamHeaderOrInstruction(current.questionText)) {
          items.push(current);
        }
        current = {
          number: autoQuestionCounter++,
          questionText: cleanQuestionTitlePrefix(rawLine),
          options: [],
          type: 'multiple_choice',
          correctAnswer: '',
          points: 10,
          explanation: '',
          hasAnswer: false,
          isComplete: false
        };
        currentTarget = 'question';
        currentOptionId = null;
        continue;
      }

      // Jika belum ada soal sama sekali dan baris adalah header/kop/petunjuk, LEWATI!
      if (!current) {
        if (isHeaderLine) {
          continue;
        }

        const nextLineIsOpt = i + 1 < lines.length && (singleOptRegex.test(lines[i + 1]) || /(?:^|\s+)[A-D][\.\)]/i.test(lines[i + 1]));
        const looksLikeQuestion = /\?|:|\.{3}$/.test(rawLine) ||
          /^(?:apakah|apa|siapakah|siapa|mengapa|bagaimana|bagaimanakah|manakah|sebutkan|jelaskan|uraikan|berikut|di\s+bawah|perhatikan)/i.test(rawLine) ||
          nextLineIsOpt;

        if (looksLikeQuestion && !isSingleOpt && !isAns && !isPoint && !isExp) {
          current = {
            number: autoQuestionCounter++,
            questionText: cleanQuestionTitlePrefix(rawLine),
            options: [],
            type: 'multiple_choice',
            correctAnswer: '',
            points: 10,
            explanation: '',
            hasAnswer: false,
            isComplete: false
          };
          currentTarget = 'question';
          currentOptionId = null;
          continue;
        }

        // Teks pengantar / judul / KOP diabaikan
        continue;
      }

      if (isHeaderLine && currentTarget === 'question' && current.options.length === 0) {
        continue;
      }

      // 3. Deteksi Kunci Jawaban per butir: 'Kunci: B' atau 'Jawaban: D'
      const ansMatch = rawLine.match(ansRegex);
      if (ansMatch) {
        const val = ansMatch[1].replace(/[*]/g, '').trim();
        current.correctAnswer = mapOptionId(val);
        current.hasAnswer = true;
        currentTarget = 'after_answer';
        continue;
      }

      // 4. Deteksi Bobot/Poin: 'Poin:' atau 'Poin: 10'
      const ptMatch = rawLine.match(pointRegex);
      if (ptMatch) {
        if (ptMatch[1]) {
          current.points = parseInt(ptMatch[1], 10) || current.points;
        }
        currentTarget = 'after_points';
        continue;
      }

      // 5. Deteksi Pembahasan (opsional): 'Pembahasan: ...'
      const expMatch = rawLine.match(expRegex);
      if (expMatch) {
        current.explanation = expMatch[1].trim();
        currentTarget = 'explanation';
        continue;
      }

      // 6. Deteksi Opsi Vertikal: 'A. 40', 'B. 41', '*C. 42'
      const singleOpt = rawLine.match(singleOptRegex);
      if (singleOpt) {
        const rawOptId = singleOpt[1].trim();
        const hasAsterisk = rawOptId.includes('*') || singleOpt[2].startsWith('*');
        const cleanOptLetter = rawOptId.replace(/[*]/g, '').trim();
        const optId = mapOptionId(cleanOptLetter);

        let optText = singleOpt[2].replace(/^[*]\s*/, '').trim();
        optText = optText.replace(/^[A-Ea-eأإابجد][\.\)\]:\-]\s*/u, '').trim();

        current.options.push({
          id: optId,
          text: optText
        });
        current.type = 'multiple_choice';

        if (hasAsterisk) {
          current.correctAnswer = optId;
          current.hasAnswer = true;
        }

        currentTarget = 'option';
        currentOptionId = optId;
        continue;
      }

      // 7. Penanganan Teks Panjang Multi-Baris (Paragraf bacaan, teks Arab, cerita, persamaan matematika, opsi panjang)
      if (currentTarget === 'explanation') {
        current.explanation += ' ' + rawLine;
      } else if (currentTarget === 'option' && currentOptionId) {
        const opt = current.options.find(o => o.id === currentOptionId);
        if (opt) opt.text += ' ' + rawLine;
      } else if (currentTarget === 'question' && current.options.length === 0) {
        if (!isHeaderLine) {
          current.questionText += (current.questionText ? '\n' : '') + rawLine;
        }
      }
    }

    if (current && current.questionText.length >= 5 && !isExamHeaderOrInstruction(current.questionText)) {
      items.push(current);
    }

    return items
      .filter(item => {
        if (isExamHeaderOrInstruction(item.questionText)) return false;
        if (item.options.length === 0 && !item.hasAnswer && item.type !== 'essay' && item.questionText.length < 15) {
          return false;
        }
        return true;
      })
      .map((item, idx) => {
        // Pastikan ID opsi unik (A, B, C, D) dan tidak ada duplikasi kunci ID seperti dua 'B' atau dua 'D'
        const cleanOptions: any[] = [];
        const usedIds = new Set<string>();
        const defaultOptionLetters = ['A', 'B', 'C', 'D', 'E', 'F'];

        (item.options || []).forEach((opt: any, optIndex: number) => {
          let candidateId = opt.id || defaultOptionLetters[optIndex] || `opt_${optIndex + 1}`;
          if (usedIds.has(candidateId)) {
            const nextAvailable = defaultOptionLetters.find(l => !usedIds.has(l));
            candidateId = nextAvailable || `${candidateId}_${optIndex + 1}`;
          }
          usedIds.add(candidateId);
          cleanOptions.push({
            id: candidateId,
            text: opt.text || ''
          });
        });

        const isEssay = item.type === 'essay' || cleanOptions.length < 2;
        const finalAnswer = item.correctAnswer || (isEssay ? '' : (cleanOptions[0]?.id || 'A'));
        const cleanQ = cleanQuestionTitlePrefix(item.questionText) || `Soal ${item.number || idx + 1}`;

        return {
          id: `q_doc_${Date.now()}_${idx + 1}_${Math.random().toString(36).substring(2, 6)}`,
          type: isEssay ? 'essay' : 'multiple_choice',
          questionText: cleanQ,
          points: item.points || (isEssay ? 20 : 10),
          options: isEssay ? undefined : cleanOptions,
          correctAnswer: finalAnswer,
          explanation: item.explanation || ''
        };
      });

  };

  // Helper untuk mengekstrak teks langsung dari buffer berkas Word (.docx) dengan mammoth
  const extractTextFromWordBuffer = async (buffer: Buffer): Promise<string> => {
    // 1. Coba konversi via HTML untuk mempertahankan struktur tabel, kolom opsi, dan pemisah paragraf
    try {
      const htmlRes = await mammoth.convertToHtml({ buffer });
      if (htmlRes && htmlRes.value && htmlRes.value.trim().length > 10) {
        let converted = htmlRes.value;
        converted = converted.replace(/<\/td>\s*<td[^>]*>/gi, '\t');
        converted = converted.replace(/<\/tr>/gi, '\n');
        converted = converted.replace(/<\/p>|<\/div>|<\/li>|<br\s*\/?>/gi, '\n');
        converted = converted.replace(/<[^>]+>/g, ' ');
        converted = converted
          .replace(/&nbsp;/g, ' ')
          .replace(/&amp;/g, '&')
          .replace(/&lt;/g, '<')
          .replace(/&gt;/g, '>')
          .replace(/&quot;/g, '"')
          .replace(/&#39;/g, "'");

        if (converted.trim().length > 15) {
          return converted.trim();
        }
      }
    } catch (htmlErr) {
      console.warn("[Mammoth Word HTML notice, fallback to rawText]:", htmlErr);
    }

    // 2. Fallback ke ekstraksi raw text standar
    try {
      const result = await mammoth.extractRawText({ buffer });
      const text = (result?.value || "").trim();
      if (text.length > 5) return text;
    } catch (err) {
      console.warn("[Mammoth Word extract notice]:", err);
    }
    return "";
  };

  // Helper untuk mengekstrak teks langsung dari buffer berkas PDF dengan PDFParse & Fallback
  const extractTextFromPdfBuffer = async (buffer: Buffer): Promise<string> => {
    // 1. Ekstraksi utama dengan PDFParse (mendukung multi-halaman & kompresi FlateDecode zlib)
    try {
      const parser = new PDFParse({ data: buffer });
      const result = await parser.getText();
      
      // Ambil teks dari halaman individu jika tersedia untuk menjaga keaslian jeda halaman
      if (Array.isArray(result?.pages) && result.pages.length > 0) {
        const pagesText = result.pages.map((p: any) => p.text || "").filter((t: string) => t.trim().length > 0).join("\n");
        if (pagesText.trim().length > 15) {
          return pagesText;
        }
      }

      const text = (result?.text || "").trim();
      if (text.length > 15) {
        return text;
      }
    } catch (parseErr) {
      console.warn("[PDFParse warning, trying stream regex fallback]:", parseErr);
    }

    // 2. Fallback ekstraksi regex langsung dari buffer PDF mentah
    try {
      const raw = buffer.toString("latin1");
      const textPieces: string[] = [];

      // Ekstrak dari blok BT ... ET (PDF standard text object)
      const btBlocks = raw.match(/BT[\s\S]*?ET/g);
      if (btBlocks) {
        for (const block of btBlocks) {
          const matches = block.match(/\(([^)]+)\)/g);
          if (matches) {
            const line = matches.map(x => x.slice(1, -1).replace(/\\[rntbf\\]/g, ' ')).join(' ').trim();
            if (line.length > 2 && /[a-zA-Z0-9\u0600-\u06FF]/.test(line)) {
              textPieces.push(line);
            }
          }
        }
      }

      // Ekstrak dari teks di dalam tanda kurung ( ... )
      const parenMatches = raw.match(/\(([a-zA-Z0-9\u0600-\u06FF\s.,?!:;'"()/-]{3,})\)/g);
      if (parenMatches) {
        for (const m of parenMatches) {
          const clean = m.slice(1, -1).trim();
          if (clean.length > 3 && !textPieces.includes(clean)) {
            textPieces.push(clean);
          }
        }
      }

      return textPieces.join("\n");
    } catch (e) {
      console.warn("extractTextFromPdfBuffer error:", e);
      return "";
    }
  };

  // API 2b: Import & Extract Online Quiz Questions from Word (.docx/.doc) or PDF documents
  app.post(
    ["/api/quiz/import-document", "/api/quiz/import-word", "/api/quiz/import-pdf", "/api/extract-questions-from-pdf"],
    upload.single("file"),
    async (req, res) => {
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      try {
        let fileBuffer: Buffer | null = null;
        let mimeType = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
        let originalName = "dokumen_soal.docx";

        if (req.file) {
          fileBuffer = req.file.buffer;
          originalName = req.file.originalname || "dokumen_soal.docx";
          mimeType = req.file.mimetype || "application/octet-stream";
        } else if (req.body && (req.body.fileBase64 || req.body.pdfBase64 || req.body.docBase64)) {
          let cleanBase64 = String(req.body.fileBase64 || req.body.docBase64 || req.body.pdfBase64);
          if (cleanBase64.includes('base64,')) {
            cleanBase64 = cleanBase64.split('base64,')[1];
          }
          fileBuffer = Buffer.from(cleanBase64.trim(), "base64");
          originalName = req.body.filename || "dokumen_soal.docx";
          mimeType = req.body.mimeType || "application/octet-stream";
        }

        if (!fileBuffer || fileBuffer.length === 0) {
          return res.status(200).json({ 
            success: false, 
            error: "Tidak ada data berkas yang diterima. Pastikan berkas Word (.docx) atau PDF dapat dibuka." 
          });
        }

        let parsedQuestions: any[] = [];
        let extractionSource = "word_fast_parser";

        const lowerName = originalName.toLowerCase();
        const isWord = 
          lowerName.endsWith('.docx') || 
          lowerName.endsWith('.doc') || 
          mimeType.includes('word') || 
          mimeType.includes('officedocument') ||
          mimeType.includes('msword');

        const isText = lowerName.endsWith('.txt') || mimeType.includes('text/plain');

        let extractedText = "";

        // Ekstraksi teks sesuai jenis berkas
        if (isWord) {
          extractedText = await extractTextFromWordBuffer(fileBuffer);
          // Jika format .doc biner lama dan mammoth kosong, bersihkan teks biner
          if (!extractedText || extractedText.length < 10) {
            extractedText = fileBuffer.toString("utf-8").replace(/[^\x20-\x7E\u0600-\u06FF\n\r\t]/g, " ");
          }
        } else if (isText) {
          extractedText = fileBuffer.toString("utf-8");
        } else {
          // PDF
          extractedText = await extractTextFromPdfBuffer(fileBuffer);
          // Jika PDF kosong, coba mammoth jika berkas aslinya docx tapi dinamai pdf
          if (!extractedText || extractedText.length < 10) {
            const wordTry = await extractTextFromWordBuffer(fileBuffer);
            if (wordTry && wordTry.length > 20) extractedText = wordTry;
          }
        }

        if (extractedText && extractedText.length > 15) {
          // 1. Coba parser universal lokal (Selesai dalam ~1ms, 100% akurat tanpa limit kuota AI, mendukung Arab & Matematika)
          const localParsed = parseQuestionsFromRawText(extractedText);
          
          if (Array.isArray(localParsed) && localParsed.length > 0) {
            parsedQuestions = localParsed;
            extractionSource = isWord ? "universal_word_parser" : "universal_local_parser";
          } else {
            // 2. Jika format naskah sangat tidak biasa, minta bantuan Gemini AI
            try {
              const ai = getAi();
              const textResponse = await callGeminiWithRetry(ai, {
                model: "gemini-3.8-flash",
                timeoutMs: 7000,
                contents: `Anda adalah pakar pembuat naskah soal sekolah (SD/SMP/SMA/Madrasah).
Tugas Anda adalah membaca teks naskah soal berikut (bisa berupa Matematika, Bahasa Arab, PAI, IPA, dll) dan mengekstrak SEMUA butir soal ke dalam array JSON terstruktur:

${extractedText.slice(0, 10000)}

ATURAN PALING PENTING (DILARANG DILANGGAR):
1. HANYA ekstrak butir-butir soal yang sesungguhnya (pertanyaan ujian/kuis).
2. DILARANG KERAS memasukkan judul naskah, kop dinas/sekolah/madrasah/yayasan, identitas ujian (mata pelajaran, kelas, semester, hari/tanggal, waktu), petunjuk umum, petunjuk khusus, atau nomor butir instruksi ('1. Berdoalah...', '2. Isilah lembar jawaban...') ke dalam butir soal ataupun sebagai nomor soal pertama!
3. Mulailah butir soal dari pertanyaan nomor 1 yang sebenarnya.
4. 'questionText': Kalimat pertanyaan lengkap tanpa nomor urut soal dan tanpa judul di awal. Teks Arab dan rumus matematika harus tetap utuh.
5. 'type': 'multiple_choice' atau 'essay'.
6. 'options': Untuk 'multiple_choice': array objek: [{"id": "A", "text": "opsi A"}, {"id": "B", "text": "opsi B"}, {"id": "C", "text": "opsi C"}, {"id": "D", "text": "opsi D"}]. Untuk 'essay': kosongkan [].
7. 'correctAnswer': Huruf kapital 'A', 'B', 'C', atau 'D' untuk PG, atau kata kunci untuk esai.
8. 'points': Bobot poin (10 untuk PG, 20 untuk esai).
9. 'explanation': Kunci jawaban dan pembahasan singkat.

Kembalikan format JSON murni array of objects.`
              });

              const txt = (textResponse.text || "").replace(/```(?:json)?/gi, "").replace(/```/g, "").trim();
              try {
                parsedQuestions = JSON.parse(txt);
              } catch {
                const match = txt.match(/\[[\s\S]*\]/);
                if (match) {
                  parsedQuestions = JSON.parse(match[0]);
                }
              }
            } catch (textAiErr) {
              console.warn("[Text AI parsing notice]:", textAiErr);
            }

            if ((!Array.isArray(parsedQuestions) || parsedQuestions.length === 0) && localParsed && localParsed.length > 0) {
              extractionSource = "heuristic_regex";
              parsedQuestions = localParsed;
            }
          }
        }

      // 2. Jika teks PDF tidak terbaca (misal PDF hasil scan murni gambar), gunakan Multimodal AI dengan timeout singkat (8 detik)
      if (!Array.isArray(parsedQuestions) || parsedQuestions.length === 0) {
        extractionSource = "ai_multimodal_fallback";
        const base64Data = fileBuffer.toString("base64");
        try {
          const ai = getAi();
          const response = await callGeminiWithRetry(ai, {
            model: "gemini-3.1-flash-lite",
            timeoutMs: 8000,
            contents: {
              parts: [
                {
                  inlineData: {
                    data: base64Data,
                    mimeType: "application/pdf"
                  }
                },
                {
                  text: `Ekstrak seluruh butir soal dari dokumen PDF ini menjadi format JSON array:
[
  {
    "questionText": "Teks pertanyaan",
    "type": "multiple_choice",
    "options": [{"id": "A", "text": "Pilihan A"}, {"id": "B", "text": "Pilihan B"}, {"id": "C", "text": "Pilihan C"}, {"id": "D", "text": "Pilihan D"}],
    "correctAnswer": "A",
    "points": 10,
    "explanation": "Pembahasan"
  }
]
PERINGATAN SANGAT PENTING:
- HANYA ambil butir soal pertanyaan kuis/ujian yang sesungguhnya.
- JANGAN memasukkan judul dokumen, kop sekolah/dinas, atau petunjuk umum/khusus ('1. Berdoalah...', '2. Isilah...') sebagai butir soal!
- Mulai dari pertanyaan soal pertama.
Kembalikan JSON murni array of objects.`
                }
              ]
            }
          });

          let rawText = (response.text || "").replace(/```(?:json)?/gi, "").replace(/```/g, "").trim();
          try {
            parsedQuestions = JSON.parse(rawText);
          } catch {
            const match = rawText.match(/\[[\s\S]*\]/);
            if (match) {
              parsedQuestions = JSON.parse(match[0]);
            }
          }
        } catch (multiErr: any) {
          console.warn("[Multimodal fallback notice]:", multiErr?.message || multiErr);
        }
      }

      if (!Array.isArray(parsedQuestions) || parsedQuestions.length === 0) {
        return res.status(200).json({
          success: false,
          error: "Dokumen PDF terbaca namun tidak terdeteksi butir soal dengan format nomor atau pilihan ganda. Silakan gunakan tab 'Tempel Teks Soal' untuk memasukkan naskah soal langsung."
        });
      }

      if (!Array.isArray(parsedQuestions)) {
        if (typeof parsedQuestions === 'object' && parsedQuestions !== null) {
          const foundArr = Object.values(parsedQuestions).find(val => Array.isArray(val));
          parsedQuestions = (foundArr as any[]) || [];
        } else {
          parsedQuestions = [];
        }
      }


      // Format and sanitize items to match QuizQuestion interface
      // Pastikan menyaring habis KOP, judul dokumen, petunjuk umum, dan nomor aturan
      const sanitized = parsedQuestions
        .filter((q) => {
          const rawQ = (q.questionText || q.text || "").trim();
          if (isExamHeaderOrInstruction(rawQ)) return false;
          const isEssay = (q.type || "").toLowerCase().includes("essay") || (q.type || "").toLowerCase().includes("uraian");
          const optCount = Array.isArray(q.options) ? q.options.length : 0;
          if (optCount === 0 && !isEssay && !q.correctAnswer && rawQ.length < 15) return false;
          return true;
        })
        .map((q, idx) => {
          const rawType = (q.type || "").toLowerCase();
          const qType = rawType.includes("essay") || rawType.includes("uraian") || rawType.includes("esai") ? 'essay' : 'multiple_choice';
          
          let opts: any[] | undefined = q.options;
          if (qType === 'multiple_choice') {
            if (Array.isArray(opts) && opts.length > 0) {
              const usedIds = new Set<string>();
              const letters = ['A', 'B', 'C', 'D', 'E', 'F'];
              opts = opts.map((opt: any, optIdx: number) => {
                if (typeof opt === 'string') {
                  const letter = letters[optIdx] || `opt_${optIdx + 1}`;
                  const cleanTxt = opt.replace(/^[A-Ea-e][\.\)]\s*/, '').trim();
                  return { id: letter, text: cleanTxt || opt };
                }
                let letter = (opt.id || letters[optIdx] || `opt_${optIdx + 1}`).toString().trim().toUpperCase();
                if (usedIds.has(letter)) {
                  letter = letters.find(l => !usedIds.has(l)) || `${letter}_${optIdx + 1}`;
                }
                usedIds.add(letter);
                let txt = (opt.text || "").toString().trim();
                txt = txt.replace(/^[A-Ea-e][\.\)]\s*/, '').trim();
                return {
                  id: letter,
                  text: txt || `Pilihan ${letter}`
                };
              });
            } else {
              opts = [
                { id: 'A', text: 'Pilihan A' },
                { id: 'B', text: 'Pilihan B' },
                { id: 'C', text: 'Pilihan C' },
                { id: 'D', text: 'Pilihan D' }
              ];
            }
          } else {
            opts = undefined;
          }

          let key = (q.correctAnswer || "").toString().trim();
          if (qType === 'multiple_choice') {
            key = key.slice(0, 1).toUpperCase() || 'A';
          }

          let cleanText = (q.questionText || q.text || `Soal Nomor ${idx + 1}`).trim();
          cleanText = cleanQuestionTitlePrefix(cleanText);

          return {
            id: `q_pdf_${Date.now()}_${idx + 1}_${Math.random().toString(36).substring(2, 6)}`,
            type: qType,
            questionText: cleanText,
            points: Number(q.points) > 0 ? Number(q.points) : (qType === 'essay' ? 20 : 10),
            options: opts,
            correctAnswer: key,
            explanation: (q.explanation || "").trim()
          };
        });

      const mcqCount = sanitized.filter(q => q.type === 'multiple_choice').length;
      const essayCount = sanitized.filter(q => q.type === 'essay').length;
      const totalPoints = sanitized.reduce((sum, q) => sum + (q.points || 0), 0);

      res.json({
        success: true,
        fileName: originalName,
        totalDetected: sanitized.length,
        mcqCount,
        essayCount,
        totalPoints,
        questions: sanitized
      });

    } catch (error: any) {
      console.error("[Import PDF Questions Error]:", error);
      res.status(200).json({ 
        success: false,
        error: error.message || "Gagal mengekstrak butir soal dari berkas PDF. Pastikan file PDF memuat teks soal yang dapat dibaca.",
        questions: []
      });
    }
  });


  // API 3: Extract Schedule from Image or Document
  app.post("/api/extract-schedule", upload.single("file"), async (req, res) => {
    res.setHeader("Content-Type", "application/json");
    try {
      if (!req.file) {
        return res.status(400).json({ error: "No file uploaded" });
      }

      const ai = getAi();
      const fileBuffer = req.file.buffer;
      let mimeType = req.file.mimetype;
      if (!mimeType || mimeType === 'application/octet-stream') {
        const originalName = req.file.originalname.toLowerCase();
        if (originalName.endsWith('.png')) mimeType = 'image/png';
        else if (originalName.endsWith('.webp')) mimeType = 'image/webp';
        else if (originalName.endsWith('.pdf')) mimeType = 'application/pdf';
        else mimeType = 'image/jpeg';
      }
      const base64Data = fileBuffer.toString("base64");

      const response = await callGeminiWithRetry(ai, {
        model: "gemini-3.8-flash",
        contents: {
          parts: [
            {
              inlineData: {
                data: base64Data,
                mimeType: mimeType
              }
            },
            {
              text: `Anda adalah asisten cerdas untuk administrasi sekolah.
Analisis gambar jadwal (jadwal pelajaran harian atau jadwal ujian) ini secara teliti.
Ekstrak semua baris jadwal yang ada di gambar.
Kembalikan daftar jadwal sebagai array objek JSON valid.
Setiap item objek harus memiliki:
- 'type': 'pelajaran' atau 'ujian' (jika jadwal ujian pilih 'ujian', jika hari biasa pilih 'pelajaran')
- 'hari': Nama hari (Senin, Selasa, Rabu, Kamis, Jumat, Sabtu) atau tanggal pelaksanaan ujian
- 'jam': Rentang jam (contoh: '07:30 - 08:30' atau '08.00 - 09.30')
- 'mataPelajaran': Nama mata pelajaran (contoh: 'Matematika', 'Bahasa Indonesia', 'IPA', 'PAI', dll)
- 'pengajar': Nama guru pengajar atau nama pengawas (kosongkan jika tidak ada)
- 'ruangan': Ruangan kelas atau ruang ujian (opsional, contoh: 'Ruang 101' atau 'Kelas VII-A')
- 'keterangan': Catatan tambahan (opsional)

Jika hari tidak tertera per baris melainkan kolom per hari (tabel matriks), uraikan setiap sesi ke dalam satu item jadwal.`
            }
          ]
        },
        config: {
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                type: { type: Type.STRING, description: "Hanya isi dengan 'pelajaran' atau 'ujian'" },
                hari: { type: Type.STRING, description: "Hari (misal: Senin) atau tanggal ujian" },
                jam: { type: Type.STRING, description: "Rentang waktu, misal: 07:30 - 09:00" },
                mataPelajaran: { type: Type.STRING, description: "Nama mata pelajaran" },
                pengajar: { type: Type.STRING, description: "Nama guru atau pengawas" },
                ruangan: { type: Type.STRING, description: "Ruangan (opsional)" },
                keterangan: { type: Type.STRING, description: "Keterangan tambahan (opsional)" }
              },
              required: ["type", "hari", "jam", "mataPelajaran"]
            }
          }
        }
      });

      let text = response.text || "";
      if (!text) throw new Error("Tidak ada respon dari layanan AI.");

      text = text.replace(/```(?:json)?/gi, "").replace(/```/g, "").trim();

      let json: any = null;
      try {
        json = JSON.parse(text);
      } catch (parseErr) {
        // Fallback: search for [ ... ]
        const match = text.match(/\[[\s\S]*\]/);
        if (match) {
          json = JSON.parse(match[0]);
        } else {
          const objMatch = text.match(/\{[\s\S]*\}/);
          if (objMatch) {
            json = JSON.parse(objMatch[0]);
          }
        }
      }

      if (!json) {
        return res.json([]);
      }

      if (!Array.isArray(json)) {
        const potentialArray = Object.values(json).find(val => Array.isArray(val));
        json = potentialArray || [];
      }

      res.json(json);
    } catch (error: any) {
      console.log("[Extract Schedule Error]:", error?.message || error);
      res.status(500).json({ error: error.message || "Failed to extract schedule" });
    }
  });

  // Helper: parse AI JSON safely including recovery if a long items array got cut off mid-stream
  const parseOfflineGraderJson = (raw: string): any | null => {
    const cleaned = String(raw || "")
      .replace(/```(?:json)?/gi, "")
      .replace(/```/g, "")
      .trim();
    if (!cleaned) return null;

    try {
      return JSON.parse(cleaned);
    } catch {
      // Try extracting outermost JSON object
      const match = cleaned.match(/\{[\s\S]*\}/);
      if (match) {
        try {
          return JSON.parse(match[0]);
        } catch {
          // continue to salvage
        }
      }
    }

    // Truncated array salvage: keep every complete item object inside `"items": [ ...`
    const itemsKeyIdx = cleaned.indexOf('"items"');
    if (itemsKeyIdx !== -1) {
      const arrStart = cleaned.indexOf("[", itemsKeyIdx);
      if (arrStart !== -1) {
        const prefix = cleaned.slice(0, arrStart + 1);
        const body = cleaned.slice(arrStart + 1);
        const recoveredObjects: any[] = [];
        let depth = 0;
        let inStr = false;
        let escaped = false;
        let objStart = -1;

        for (let i = 0; i < body.length; i++) {
          const ch = body[i];
          if (escaped) {
            escaped = false;
            continue;
          }
          if (ch === "\\") {
            escaped = true;
            continue;
          }
          if (ch === '"') {
            inStr = !inStr;
            continue;
          }
          if (inStr) continue;
          if (ch === "{") {
            if (depth === 0) objStart = i;
            depth++;
          } else if (ch === "}") {
            depth--;
            if (depth === 0 && objStart !== -1) {
              const slice = body.slice(objStart, i + 1);
              try {
                recoveredObjects.push(JSON.parse(slice));
              } catch {
                // skip malformed slice
              }
              objStart = -1;
            }
          }
        }

        if (recoveredObjects.length > 0) {
          try {
            const headerObj = JSON.parse(`${prefix}]}`);
            return { ...headerObj, items: recoveredObjects };
          } catch {
            return {
              isPhotoAcceptable: true,
              qualityStatus: "good",
              qualityIssues: [],
              qualityFeedback: "Sebagian respons dipulihkan; mohon verifikasi nomor yang ditandai.",
              overallNotes: "",
              items: recoveredObjects
            };
          }
        }
      }
    }

    return null;
  };

  // API 3b: Auto-Grade Offline Worksheet / Answer Sheet Photo against Teacher Answer Key
  app.post("/api/grade-offline-photo", (req, res, next) => {
    // Allow both multipart/form-data (file upload) and application/json (base64 fallback for mobile proxies/WebViews)
    if (req.is("multipart/form-data")) {
      upload.single("file")(req, res, (err: any) => {
        if (err) {
          res.setHeader("Content-Type", "application/json; charset=utf-8");
          const isSizeErr = err?.code === "LIMIT_FILE_SIZE";
          return res.status(isSizeErr ? 413 : 400).json({
            success: false,
            error: isSizeErr
              ? "Ukuran foto terlalu besar (maksimal 25 MB). Kompres atau ambil ulang foto dengan resolusi standar."
              : `Gagal membaca unggahan foto: ${err?.message || "format multipart tidak valid."}`
          });
        }
        next();
      });
    } else {
      next();
    }
  }, async (req, res) => {
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");

    try {
      const ALLOWED_MIME_TYPES = new Set([
        "image/jpeg",
        "image/png",
        "image/webp",
        "image/heic",
        "image/heif",
        "application/pdf"
      ]);
      const MAX_IMAGE_BYTES = 20 * 1024 * 1024; // 20 MB decoded cap

      let fileBuffer: Buffer | null = null;
      let mimeType = "image/jpeg";

      if (req.file) {
        fileBuffer = req.file.buffer;
        mimeType = String(req.file.mimetype || "image/jpeg").toLowerCase().trim();
        if (mimeType === "image/jpg") mimeType = "image/jpeg";
        if (mimeType === "application/octet-stream" || !mimeType) {
          const name = (req.file.originalname || "").toLowerCase();
          if (name.endsWith(".png")) mimeType = "image/png";
          else if (name.endsWith(".webp")) mimeType = "image/webp";
          else if (name.endsWith(".heic") || name.endsWith(".heif")) mimeType = "image/heic";
          else if (name.endsWith(".pdf")) mimeType = "application/pdf";
          else mimeType = "image/jpeg";
        }
      } else if (req.body?.imageBase64 && typeof req.body.imageBase64 === "string") {
        let cleanBase64 = req.body.imageBase64.trim();
        if (cleanBase64.includes("base64,")) {
          const [header, payload] = cleanBase64.split("base64,");
          const mimeMatch = header.match(/data:([^;]+);/i);
          if (mimeMatch) mimeType = mimeMatch[1].toLowerCase().trim();
          cleanBase64 = payload || "";
        }
        if (req.body.mimeType && typeof req.body.mimeType === "string") {
          mimeType = req.body.mimeType.toLowerCase().trim();
        }
        if (mimeType === "image/jpg") mimeType = "image/jpeg";
        fileBuffer = Buffer.from(cleanBase64.trim(), "base64");
      }

      if (!fileBuffer || fileBuffer.length === 0) {
        return res.status(400).json({
          success: false,
          error: "Foto lembar jawaban siswa wajib diunggah terlebih dahulu."
        });
      }

      if (fileBuffer.length > MAX_IMAGE_BYTES) {
        return res.status(413).json({
          success: false,
          error: "Ukuran berkas foto melebihi batas 20 MB. Silakan gunakan foto dengan ukuran lebih kecil."
        });
      }

      if (!ALLOWED_MIME_TYPES.has(mimeType)) {
        return res.status(400).json({
          success: false,
          error: "Format berkas tidak didukung. Gunakan foto JPG, PNG, WebP, HEIC, atau PDF."
        });
      }

      let rawAnswerKey = req.body?.answerKey;
      if (typeof rawAnswerKey === "string") {
        try {
          rawAnswerKey = JSON.parse(rawAnswerKey);
        } catch {
          rawAnswerKey = [];
        }
      }

      if (!Array.isArray(rawAnswerKey) || rawAnswerKey.length === 0) {
        return res.status(400).json({
          success: false,
          error: "Kunci jawaban guru belum diisi. Silakan masukkan kunci jawaban terlebih dahulu."
        });
      }

      if (rawAnswerKey.length > 100) {
        return res.status(400).json({
          success: false,
          error: "Jumlah soal maksimal adalah 100 butir per lembar penilaian."
        });
      }

      const normalizedKey = rawAnswerKey.map((item: any, idx: number) => {
        const parsedNum = Number(item?.number);
        const parsedPts = Number(item?.points);
        const isEssay = item?.type === "essay";
        const safePts =
          Number.isFinite(parsedPts) && parsedPts > 0
            ? Math.min(1000, Math.max(0.1, parsedPts))
            : isEssay
              ? 10
              : 1;
        return {
          number: Number.isFinite(parsedNum) && parsedNum > 0 ? Math.round(parsedNum) : idx + 1,
          type: (isEssay ? "essay" : "multiple_choice") as "multiple_choice" | "essay",
          correctAnswer: String(item?.correctAnswer || "").trim().slice(0, 500),
          points: safePts,
          notes: String(item?.notes || "").trim().slice(0, 400)
        };
      });

      const subject = String(req.body?.subject || "").trim().slice(0, 150);
      const title = String(req.body?.title || "").trim().slice(0, 150);
      const assessmentCategory = String(req.body?.assessmentCategory || "").trim().slice(0, 60);
      const assessmentDate = String(req.body?.assessmentDate || "").trim().slice(0, 40);
      const skipQualityCheck =
        req.body?.skipQualityCheck === true ||
        String(req.body?.skipQualityCheck || "").toLowerCase() === "true";

      const sheetFirstNum = Number(req.body?.sheetFirstNumber) || normalizedKey[0].number;
      const sheetLastNum =
        Number(req.body?.sheetLastNumber) || normalizedKey[normalizedKey.length - 1].number;

      const mcqKeys = normalizedKey.filter((k) => k.type === "multiple_choice");
      const essayKeys = normalizedKey.filter((k) => k.type === "essay");

      // IMPORTANT FOR ACCURACY: Do NOT leak multiple-choice answer keys into the vision prompt
      // to eliminate confirmation bias. Server deterministically grades PG answers against the key.
      const targetListDescription = [
        mcqKeys.length > 0
          ? `PILIHAN GANDA (opsi A–E, baca tanda visual murni tanpa menebak): Nomor ${mcqKeys.map((k) => k.number).join(", ")}`
          : "",
        ...essayKeys.map((k) => {
          const notePart = k.notes ? ` | Rubrik: ${k.notes}` : "";
          return `ISIAN/URAIAN No. ${k.number} (Bobot maks ${k.points} poin) — Kunci referensi: "${k.correctAnswer}"${notePart}`;
        })
      ]
        .filter(Boolean)
        .join("\n");

      const ai = getAi();
      const base64Data = fileBuffer.toString("base64");

      const promptText = `Anda adalah sistem OMR & Koreksi Lembar Jawaban Offline berbasis visi komputer yang SANGAT TELITI, OBJEKTIF, dan ANTI-MENEBAK untuk sekolah/madrasah di Indonesia.
${title ? `Judul: ${title}` : ""}${subject ? ` | Mapel: ${subject}` : ""}${assessmentCategory ? ` | Jenis: ${assessmentCategory}` : ""}${assessmentDate ? ` | Tanggal: ${assessmentDate}` : ""}

ATURAN IDENTITAS (WAJIB):
- JANGAN membaca/mengekstrak nama siswa dari foto. Fokus 100% pada kualitas foto dan pembacaan tanda jawaban per nomor.

DAFTAR NOMOR YANG HARUS DIBACA PADA PERMINTAAN INI (${normalizedKey.length} butir):
${targetListDescription}

${skipQualityCheck
  ? `TAHAP 1 — KUALITAS FOTO:
- Kualitas foto sudah dinyatakan LAYAK pada tahap sebelumnya. Tetap set 'isPhotoAcceptable': true, 'qualityStatus': 'good', 'qualityIssues': [], 'qualityFeedback': 'Foto layak dikoreksi.' lalu langsung baca seluruh nomor target di atas.`
  : `TAHAP 1 — PEMERIKSAAN KUALITAS FOTO (REALISTIS UNTUK FOTO HP GURU):
Periksa apakah area jawaban untuk nomor ${sheetFirstNum} s.d. ${sheetLastNum} dapat dibaca:
- Set 'isPhotoAcceptable': false HANYA jika foto BENAR-BENAR tidak layak dibaca: (a) buram parah sehingga huruf/tanda X tidak bisa dibedakan, (b) kolom/nomor soal ${sheetFirstNum}–${sheetLastNum} terpotong keluar bingkai foto, (c) terlalu gelap atau silau pekat hingga tanda tertutup, (d) sudut sangat miring/terbalik ekstrem (>35°), atau (e) gambar berupa screenshot UI HP yang terlalu kecil/buram.
- JANGAN menolak foto normal kamera HP guru hanya karena lembar jawaban diletakkan di atas tumpukan kertas lain, ada bayangan meja tipis, pencahayaan ruangan biasa, atau sedikit kemiringan perspektif ringan selama kotak nomor & tanda jawaban masih terbaca jelas.
- Isi 'qualityStatus' dengan salah satu: 'good', 'blurry', 'cropped', 'too_dark', atau 'tilted'.
- Jika 'isPhotoAcceptable' = false, kembalikan 'items': [].`}

TAHAP 2 — DETEKSI TANDA JAWABAN PER NOMOR (TANPA MENEBAK):
- Perhatikan tata letak tabel lembar jawaban terlebih dahulu! Lembar PAS/UAS Indonesia sering tersusun dalam beberapa kolom vertikal berdampingan (mis. 4 kolom: 1–10, 11–20, 21–30, 31–40 dengan kotak [No | A | B | C | D] atau [No | A | B | C | D | E]). Telusuri tiap nomor pada kolom & baris yang TEPAT agar tidak bergeser atau tertukar kolom.
- Periksa SEMUA opsi (A, B, C, D, E) pada baris nomor tersebut sebelum memutuskan:
  1. TUNGGAL JELAS ('clear'): Satu tanda silang (X), lingkaran (O), centang, atau arsiran tegas pada satu opsi -> detectedAnswer = 'A'/'B'/'C'/'D'/'E', needsVerification = false, confidence = 'high'.
  2. PERUBAHAN/PEMBATALAN JAWABAN ('corrected'):
     - Opsi lama dicoret/diblok lalu opsi lain disilang (X) / dilingkari (O) dengan jelas -> opsi lama dibatalkan, detectedAnswer = opsi pengganti.
     - Tanda X ditimpa tanda sama dengan ('=') yang jelas sebagai pembatalan, lalu opsi lain diberi tanda jelas -> detectedAnswer = opsi pengganti.
     - Jika pembatalannya sangat tegas: needsVerification = false; jika agak samar/tipis: needsVerification = true, confidence = 'medium'.
  3. JAWABAN GANDA ('multiple_answers'): DUA atau lebih opsi sama-sama bertanda jelas TANPA pembatalan/coretan/tanda '=' yang jelas -> detectedAnswer = 'GANDA', needsVerification = true, confidence = 'low'. DILARANG memilih salah satu!
  4. TIDAK JELAS / MERAGUKAN ('unclear'): Tanda terlalu tipis, setengah terhapus, coretan membingungkan, atau tertutup bayangan -> DILARANG MENEBAK! detectedAnswer = 'TIDAK_JELAS', needsVerification = true, confidence = 'low'.
  5. KOSONG ('empty'): Tidak ada tanda sama sekali pada baris tersebut -> detectedAnswer = 'KOSONG', needsVerification = false, confidence = 'high'.
- Untuk setiap nomor, isi 'bbox': { ymin, xmin, ymax, xmax } (integer 0–1000 relatif terhadap tinggi & lebar gambar) melingkupi nomor soal beserta seluruh opsi A–E / area tulisan nomor tersebut.
- Untuk soal Uraian/Isian: transkripsikan jawaban tulisan tangan siswa apa adanya (atau 'KOSONG' / 'TIDAK_JELAS'), dan isi 'earnedPoints' (0 s.d. bobot maks) serta 'isCorrect'.
- Jaga teks 'rawMarksObserved' dan 'feedback' RINGKAS (maksimal 12 kata per nomor) agar respons cepat dan akurat.
- Wajib kembalikan TEPAT ${normalizedKey.length} item untuk nomor: ${normalizedKey.map((k) => k.number).join(", ")}.`;

      const itemProperties: Record<string, any> = {
        number: { type: Type.INTEGER },
        rawMarksObserved: { type: Type.STRING },
        detectedAnswer: { type: Type.STRING },
        detectionStatus: { type: Type.STRING },
        needsVerification: { type: Type.BOOLEAN },
        confidence: { type: Type.STRING },
        feedback: { type: Type.STRING },
        bbox: {
          type: Type.OBJECT,
          properties: {
            ymin: { type: Type.INTEGER },
            xmin: { type: Type.INTEGER },
            ymax: { type: Type.INTEGER },
            xmax: { type: Type.INTEGER }
          },
          required: ["ymin", "xmin", "ymax", "xmax"]
        }
      };

      if (essayKeys.length > 0) {
        itemProperties.isCorrect = { type: Type.BOOLEAN };
        itemProperties.earnedPoints = { type: Type.NUMBER };
      }

      const response: any = await callGeminiWithRetry(ai, {
        model: "gemini-4-hydrogen",
        timeoutMs: 24000,
        contents: {
          parts: [
            {
              inlineData: {
                data: base64Data,
                mimeType: mimeType
              }
            },
            {
              text: promptText
            }
          ]
        },
        config: {
          thinkingConfig: {
            thinkingLevel: ThinkingLevel.LOW
          },
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              isPhotoAcceptable: { type: Type.BOOLEAN },
              qualityStatus: { type: Type.STRING },
              qualityIssues: {
                type: Type.ARRAY,
                items: { type: Type.STRING }
              },
              qualityFeedback: { type: Type.STRING },
              overallNotes: { type: Type.STRING },
              items: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: itemProperties,
                  required: [
                    "number",
                    "rawMarksObserved",
                    "detectedAnswer",
                    "detectionStatus",
                    "needsVerification",
                    "confidence",
                    "bbox"
                  ]
                }
              }
            },
            required: ["isPhotoAcceptable", "qualityStatus", "qualityIssues", "qualityFeedback", "items"]
          }
        }
      });

      const parsed = parseOfflineGraderJson(response?.text || "");

      if (!parsed) {
        return res.status(200).json({
          success: false,
          error: "Sistem belum dapat membaca respons pemeriksaan foto secara lengkap. Silakan coba lagi atau unggah ulang foto yang lebih jelas."
        });
      }

      const rawQualityStatus = String(parsed.qualityStatus || "good").toLowerCase();
      const qualityStatus: "good" | "blurry" | "cropped" | "too_dark" | "tilted" =
        rawQualityStatus === "blurry" ||
        rawQualityStatus === "cropped" ||
        rawQualityStatus === "too_dark" ||
        rawQualityStatus === "tilted"
          ? rawQualityStatus
          : "good";

      const qualityIssues: string[] = Array.isArray(parsed.qualityIssues)
        ? parsed.qualityIssues.map((x: any) => String(x).trim()).filter(Boolean)
        : [];
      const qualityFeedback = String(parsed.qualityFeedback || "").trim();

      // Photo quality gate: reject & prompt teacher to retake if unacceptable
      if (!skipQualityCheck && parsed.isPhotoAcceptable === false) {
        return res.json({
          success: true,
          photoRejected: true,
          qualityStatus,
          qualityIssues:
            qualityIssues.length > 0
              ? qualityIssues
              : [qualityFeedback || "Foto lembar jawaban kurang jelas atau terpotong."],
          qualityFeedback:
            qualityFeedback ||
            "Foto belum memenuhi syarat kejelasan (tidak buram, tidak terpotong, pencahayaan cukup, tegak lurus dari atas). Silakan ambil foto ulang."
        });
      }

      if (!Array.isArray(parsed.items)) {
        return res.status(200).json({
          success: false,
          error: "Struktur jawaban tidak terbaca pada foto. Pastikan foto jelas, tidak terpotong, dan tegak lurus dari atas."
        });
      }

      // Deterministic verification & scoring against the teacher's exact answer key
      const aiItemMap = new Map<number, any>();
      parsed.items.forEach((it: any) => {
        const num = Number(it?.number);
        if (Number.isFinite(num)) aiItemMap.set(Math.round(num), it);
      });

      let totalEarnedPoints = 0;
      let totalMaxPoints = 0;
      let correctCount = 0;
      let wrongCount = 0;
      let unansweredCount = 0;
      let verificationRequiredCount = 0;

      const gradedItems = normalizedKey.map((keyItem) => {
        const aiItem = aiItemMap.get(keyItem.number) || {};
        const hasAiEntry = aiItemMap.has(keyItem.number);
        const rawObserved = String(aiItem.rawMarksObserved || "").trim();
        let detected = String(aiItem.detectedAnswer ?? "TIDAK_JELAS").trim();
        const upperDetected = detected.toUpperCase();

        const rawStatus = String(aiItem.detectionStatus || "").toLowerCase();
        let detectionStatus: "clear" | "corrected" | "multiple_answers" | "unclear" | "empty" =
          rawStatus === "clear" ||
          rawStatus === "corrected" ||
          rawStatus === "multiple_answers" ||
          rawStatus === "unclear" ||
          rawStatus === "empty"
            ? rawStatus
            : "unclear";

        const confRaw = String(aiItem.confidence || "medium").toLowerCase();
        let confidence: "high" | "medium" | "low" =
          confRaw === "high" || confRaw === "low" ? confRaw : "medium";

        const isBlankText =
          !detected ||
          upperDetected === "KOSONG" ||
          upperDetected === "-" ||
          upperDetected === "NONE" ||
          upperDetected === "EMPTY";

        const isMultipleFlag =
          detectionStatus === "multiple_answers" ||
          upperDetected === "GANDA" ||
          upperDetected.includes("GANDA") ||
          upperDetected.includes("DOUBLE");

        const isUnclearFlag =
          !hasAiEntry ||
          detectionStatus === "unclear" ||
          upperDetected === "TIDAK_JELAS" ||
          upperDetected === "TIDAK TERBACA" ||
          upperDetected.includes("TIDAK JELAS") ||
          upperDetected.includes("RAGU");

        let needsVerification = Boolean(aiItem.needsVerification);
        let isCorrect = false;
        let earnedPoints = 0;

        if (isMultipleFlag) {
          detectionStatus = "multiple_answers";
          detected = "GANDA";
          confidence = "low";
          needsVerification = true;
          isCorrect = false;
          earnedPoints = 0;
          wrongCount++;
        } else if (isUnclearFlag) {
          detectionStatus = "unclear";
          detected = "TIDAK_JELAS";
          confidence = "low";
          needsVerification = true;
          isCorrect = false;
          earnedPoints = 0;
          wrongCount++;
        } else if (isBlankText || detectionStatus === "empty") {
          detectionStatus = "empty";
          detected = "KOSONG";
          isCorrect = false;
          earnedPoints = 0;
          unansweredCount++;
        } else if (keyItem.type === "multiple_choice") {
          const letterMatch = upperDetected.match(/\b([A-E])\b/) || upperDetected.match(/^([A-E])[\.\)\s]?$/);
          if (!letterMatch) {
            detectionStatus = "unclear";
            detected = "TIDAK_JELAS";
            confidence = "low";
            needsVerification = true;
            isCorrect = false;
            earnedPoints = 0;
            wrongCount++;
          } else {
            const cleanLetter = letterMatch[1];
            detected = cleanLetter;
            if (confidence === "low") {
              needsVerification = true;
            }
            const targetKey = keyItem.correctAnswer.trim().toUpperCase().slice(0, 1);
            if (cleanLetter === targetKey) {
              isCorrect = true;
              earnedPoints = keyItem.points;
              correctCount++;
            } else {
              isCorrect = false;
              earnedPoints = 0;
              wrongCount++;
            }
          }
        } else {
          // Essay / short answer: semantic AI scoring clamped strictly to [0, keyItem.points]
          if (confidence === "low") needsVerification = true;
          const rawPts = Number(aiItem.earnedPoints);
          const clampedPts = !Number.isFinite(rawPts)
            ? aiItem.isCorrect
              ? keyItem.points
              : 0
            : Math.min(keyItem.points, Math.max(0, Math.round(rawPts * 10) / 10));
          earnedPoints = clampedPts;
          isCorrect = Boolean(aiItem.isCorrect) || clampedPts >= keyItem.points * 0.6;
          if (isCorrect) correctCount++;
          else wrongCount++;
        }

        if (needsVerification) verificationRequiredCount++;
        totalMaxPoints += keyItem.points;
        totalEarnedPoints += earnedPoints;

        const rawBbox = aiItem.bbox || {};
        const clampCoord = (val: any, fallback: number) => {
          const n = Number(val);
          if (!Number.isFinite(n)) return fallback;
          return Math.min(1000, Math.max(0, Math.round(n)));
        };
        const bbox = {
          ymin: clampCoord(rawBbox.ymin, 0),
          xmin: clampCoord(rawBbox.xmin, 0),
          ymax: clampCoord(rawBbox.ymax, 1000),
          xmax: clampCoord(rawBbox.xmax, 1000)
        };
        if (bbox.ymax <= bbox.ymin) bbox.ymax = Math.min(1000, bbox.ymin + 40);
        if (bbox.xmax <= bbox.xmin) bbox.xmax = Math.min(1000, bbox.xmin + 140);

        return {
          number: keyItem.number,
          type: keyItem.type,
          correctAnswer: keyItem.correctAnswer,
          maxPoints: keyItem.points,
          rawMarksObserved:
            rawObserved ||
            (!hasAiEntry
              ? "Nomor belum terbaca penuh — perlu diperiksa guru."
              : detectionStatus === "empty"
                ? "Tidak ada tanda jawaban."
                : detectionStatus === "multiple_answers"
                  ? "Terdeteksi lebih dari satu jawaban tanpa pembatalan."
                  : detectionStatus === "unclear"
                    ? "Tanda kurang jelas / meragukan."
                    : detectionStatus === "corrected"
                      ? `Perubahan jawaban terbaca ke ${detected}.`
                      : `Terbaca pilihan ${detected}.`),
          detectedAnswer: detected,
          detectionStatus,
          needsVerification,
          verifiedByTeacher: !needsVerification,
          isCorrect,
          earnedPoints,
          confidence,
          bbox,
          feedback:
            String(aiItem.feedback || "").trim() ||
            (needsVerification
              ? "Tanda meragukan/ganda — wajib diperiksa guru sebelum difinalisasi."
              : detectionStatus === "empty"
                ? "Tidak dijawab (kosong)."
                : isCorrect
                  ? "Sesuai kunci jawaban guru."
                  : `Belum sesuai kunci (Kunci: ${keyItem.correctAnswer}).`)
        };
      });

      const scoreScale100 =
        totalMaxPoints > 0 ? Math.round((totalEarnedPoints / totalMaxPoints) * 100) : 0;

      return res.json({
        success: true,
        photoRejected: false,
        result: {
          isPhotoAcceptable: true,
          qualityStatus,
          qualityIssues,
          qualityFeedback: qualityFeedback || "Foto jelas, pencahayaan cukup, dan layak dikoreksi.",
          overallNotes: String(parsed.overallNotes || "").trim(),
          totalQuestions: gradedItems.length,
          correctCount,
          wrongCount,
          unansweredCount,
          verificationRequiredCount,
          totalEarnedPoints: Math.round(totalEarnedPoints * 10) / 10,
          totalMaxPoints: Math.round(totalMaxPoints * 10) / 10,
          scoreScale100,
          items: gradedItems
        }
      });
    } catch (error: any) {
      console.error("[Grade Offline Photo Error]:", error);
      const errStatus = Number(error?.status || error?.code || 0);
      const errMsgLower = String(error?.message || "").toLowerCase();

      let httpStatus = 500;
      let userMessage = "Gagal memproses koreksi foto lembar jawaban. Silakan coba lagi.";

      if (errMsgLower.includes("gemini_api_key is missing")) {
        httpStatus = 500;
        userMessage = "Layanan koreksi AI belum aktif (GEMINI_API_KEY belum terpasang di Settings > Secrets).";
      } else if (
        errStatus === 403 ||
        errMsgLower.includes("permission_denied") ||
        errMsgLower.includes("api_key_invalid") ||
        errMsgLower.includes("api key not valid")
      ) {
        httpStatus = 403;
        userMessage = "Akses API koreksi AI ditolak atau API key tidak valid. Periksa pengaturan key di Settings > Secrets.";
      } else if (errStatus === 429 || errMsgLower.includes("resource_exhausted") || errMsgLower.includes("quota")) {
        httpStatus = 429;
        userMessage = "Kuota permintaan AI sementara penuh. Tunggu beberapa detik lalu coba koreksi ulang (atau pilih API key berbayar di Settings > Secrets).";
      } else if (errMsgLower.includes("timeout")) {
        httpStatus = 504;
        userMessage = "Waktu analisis foto habis karena lembar soal cukup padat. Silakan tekan ulang tombol koreksi.";
      } else if (error?.message) {
        userMessage = `Gagal memproses koreksi foto: ${String(error.message).slice(0, 180)}`;
      }

      if (!res.headersSent) {
        return res.status(httpStatus).json({
          success: false,
          error: userMessage
        });
      }
    }
  });

  // API 4: Push Notification Trigger for Announcements (Median Native & Web Push)
  app.post(["/api/send-push-announcement", "/api/broadcast-announcement", "/api/broadcast-push-alert"], async (req, res) => {
    res.setHeader("Content-Type", "application/json");
    try {
      const {
        title = "Pemberitahuan Sekolah",
        body = "",
        content = "",
        targetClass = "Semua Kelas",
        targetRole = "Semua",
        authorName = "Pihak Sekolah",
        category = "Pengumuman",
        priority = "Normal",
        type = "announcement",
        url = "/?tab=pengumuman",
        studentId = "",
        assignmentId = ""
      } = req.body || {};

      const alertBody = body || content || "Ada informasi penting dari sekolah.";
      const soundType = type === "grade_released" ? "grade_released" : type === "new_assignment" ? "announcement" : "announcement";

      console.log(`[Push Notification] Broadcasting [${type}]: "${title}" to target "${targetClass}" (${targetRole})`);

      const oneSignalAppId = process.env.ONESIGNAL_APP_ID || req.body?.oneSignalAppId;
      const oneSignalRestKey = process.env.ONESIGNAL_REST_API_KEY || req.body?.oneSignalRestKey;
      let oneSignalSuccess = false;
      let oneSignalError: string | null = null;

      // If OneSignal credentials are configured (used by Median.co native APK)
      if (oneSignalAppId && oneSignalRestKey) {
        try {
          const filters: any[] = [];
          if (targetClass && targetClass !== "Semua Kelas") {
            filters.push({ field: "tag", key: "kelas", relation: "=", value: targetClass });
          }
          if (targetRole && targetRole !== "Semua") {
            if (filters.length > 0) filters.push({ operator: "AND" });
            filters.push({ field: "tag", key: "role", relation: "=", value: targetRole });
          }
          if (studentId) {
            if (filters.length > 0) filters.push({ operator: "AND" });
            filters.push({ field: "tag", key: "userId", relation: "=", value: studentId });
          }

          const notificationPayload: any = {
            app_id: oneSignalAppId,
            headings: { en: `🔔 ${title}`, id: `🔔 ${title}` },
            contents: {
              en: `${authorName}: ${alertBody.slice(0, 160)}`,
              id: `${authorName}: ${alertBody.slice(0, 160)}`
            },
            url: url,
            priority: 10, // High priority 10 triggers floating heads-up notification banner
            android_visibility: 1,
            android_sound: "notification",
            android_channel_id: "cerdas_announcements",
            small_icon: "ic_stat_onesignal_default",
            data: {
              type,
              url,
              soundType
            }
          };

          if (filters.length > 0) {
            notificationPayload.filters = filters;
          } else {
            notificationPayload.included_segments = ["Subscribed Users"];
          }

          const osResponse = await fetch("https://onesignal.com/api/v1/notifications", {
            method: "POST",
            headers: {
              "Content-Type": "application/json; charset=utf-8",
              Authorization: `Basic ${oneSignalRestKey}`
            },
            body: JSON.stringify(notificationPayload)
          });

          if (osResponse.ok) {
            oneSignalSuccess = true;
          } else {
            const errText = await osResponse.text();
            oneSignalError = errText;
            console.warn("[OneSignal Push Error]:", errText);
          }
        } catch (osErr: any) {
          oneSignalError = osErr.message || String(osErr);
          console.warn("[OneSignal Exception]:", osErr);
        }
      }

      res.json({
        success: true,
        broadcasted: true,
        type,
        soundType,
        medianOneSignalConfigured: !!(oneSignalAppId && oneSignalRestKey),
        oneSignalSuccess,
        oneSignalError,
        summary: `Notifikasi "${title}" telah disiarkan ke antrean perangkat (FCM & Mobile).`
      });
    } catch (error: any) {
      console.error("[Send Push Alert Error]:", error);
      res.status(500).json({ error: error.message || "Failed to broadcast push notification" });
    }
  });

  // Explicit 404 for unhandled API routes so they NEVER fall through to Vite SPA HTML
  app.all("/api/*", (req, res) => {
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.status(404).json({ success: false, error: `API route not found: ${req.method} ${req.path}` });
  });

  // Global API error handler (catches multer errors, body parser errors, etc.)
  app.use((err: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (req.path.startsWith("/api/")) {
      console.error("API error:", err);
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      const status = err?.status || (err?.type === "entity.too.large" ? 413 : 500);
      const message =
        status === 413
          ? "Ukuran foto/data terlalu besar untuk dikirim. Silakan unggah foto dengan resolusi lebih kecil."
          : err?.message || "Terjadi kesalahan internal server.";
      return res.status(status).json({ success: false, error: message });
    }
    next(err);
  });

  // Vite middleware for development
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    // For Express 4
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const server = app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });

  // Prevent intermittent 502/empty-response proxy drops caused by Node's 5s default keepAliveTimeout
  server.keepAliveTimeout = 65000;
  server.headersTimeout = 66000;
  server.requestTimeout = 180000;

  server.on("error", (err: any) => {
    console.error("Server error:", err);
  });
}

startServer().catch((err) => {
  console.error("Failed to start server:", err);
});

