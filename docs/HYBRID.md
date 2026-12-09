# NetAcad Solver Hybrid — v1.6.0

> Dokumen ini menjelaskan perubahan pada cabang `feat/hybrid-v1.6.0` terhadap
> basis v1.2.2: apa yang berubah, cara memasang, cara memakai, dan cara kerja
> bagian-bagian barunya.
>
> Ekstensi Chrome **Manifest V3** untuk Cisco Networking Academy
> (`*.netacad.com` & `*.netacad.net`). Vanilla JavaScript (ES Modules), tanpa
> framework dan tanpa bundler.

---

## 1. Ringkasan

Cabang ini menjawab masalah utama v1.2.2 di player NetAcad terbaru: **jawaban
sudah benar tetapi progres tidak tercatat**, kuis dijawab berulang tanpa henti,
dan **Hentikan** kadang tidak benar-benar berhenti. Tiga perubahan besar:

| Masalah di v1.2.2 | Penyebab | Solusi di cabang ini |
|---|---|---|
| Progres modul tidak tercentang walau kuis selesai | NetAcad menilai dari sinyal aktivitas (xAPI), bukan dari jawaban benar | **Human presence**: klik/scroll/fokus dikirim berpola manusia + `nudgeProgress()` + `refreshModuleProgress()` |
| Opsi jawaban tertukar antar siswa | Kunci jawaban disimpan berdasarkan urutan/index opsi | **Answer Bank berbasis teks**: `components.json` ditangkap di `world: "MAIN"`, opsi dicocokkan lewat teks/normalisasi, bukan index |
| Klik Submit berulang tanpa akhir | Dialog "Submit My Assessment" dirender ulang; checkbox yatim dianggap dialog | **Guard dialog submit**: `dialogAncestorOf()` + anggaran 3 percobaan/soal + cooldown klik |
| **Hentikan** tidak menghentikan kuis | Watchdog CYU hidup kembali setelah abort | `installCyuStopGuard()` + `watchdogSuppressedUntil`, watchdog tidak di-arm ulang |

Selain itu automasi kendali dipadatkan menjadi **satu tombol Mulai/Hentikan**
(pengaturan lain masuk ke modal gerigi), dan ditambahkan **diagnostik
multi-frame** serta **pacing** (3 preset kecepatan).

---

## 2. Yang berubah dibanding v1.2.2

### File baru

| File | Fungsi |
|---|---|
| `content/page-hook.js` | Content script `world: "MAIN"`, `document_start`, `all_frames`. Menambal `XMLHttpRequest`/`fetch` untuk menangkap `components.json`, serta menjaga `document.hasFocus()` / `visibilityState` selama sesi. |
| `content/answer-bank.js` | Bank jawaban (teks soal → teks jawaban), pencocokan opsi, `submitConfirm()`/`confirmSubmitBox()`, guard anti-loop, `solveByText()` dengan throttle. |
| `content/pacing.js` | Skala kecepatan global: `slow` 2.4× (default), `normal` 1.4×, `fast` 0.8×. |
| `content/humanize.js` | Klik berjejak (`pointermove → pointerover → mousedown → pointerup → mouseup → click` + koordinat), scroll bertahap, jeda acak, heartbeat presence. |
| `content/click-guard.js` | Menolak klik `Close`/`Exit`/`Back` di luar notifikasi agar walker tidak keluar dari course. |
| `content/diag.js` | Snapshot diagnostik per frame (`quizDiagFrame::`), soal belum terjawab, prediksi bank vs DOM, status dialog submit. |
| `content/walk-order.js` | Logika urutan modul: `rotateFrom`, `firstPending`, `rotateToActive`. |
| `tests/` | 9 unit test Node + 6 harness DOM (Chrome headless). |
| `package.json` | `npm test`, `npm run serve`. |
| `CHANGELOG.md` | Riwayat teknis v1.2.2 → v1.6.0. |
| `.gitignore` | `node_modules/`, `.tmp-harness/`, `dist/`, `*.zip`. |

### File yang diubah

`manifest.json` (versi, izin, content script MAIN world, `web_accessible_resources`),
`background/background.js` (relay antar-frame, proxy AI, cadangan `components.json`),
`content/{loader,content,cyu-solver,solve-all-engine,module-files,module-walker-page,module-walker-shell,visual-extractor,ai-auto-clicker}.js`,
`popup/{popup.html,popup.css,popup.js}`.

Tidak diubah: `content/{domHelper,ai-toaster,stealth-manager,ui-manager}.js`, seluruh `icons/`.

---

## 3. Pemasangan

Butuh **Chrome 111+** (atau Edge/Brave/Opera versi baru), karena content script
memakai `world: "MAIN"`.

```bash
git clone https://github.com/Danisadrc/netacad-solver.git
cd netacad-solver
git checkout feat/hybrid-v1.6.0     # cabang PR ini
```

1. Buka `chrome://extensions` (Edge: `edge://extensions`).
2. Aktifkan **Developer mode**.
3. **Load unpacked** → pilih folder repo (yang berisi `manifest.json`).
4. Pin ikon ekstensi ke toolbar.
5. Buka tab NetAcad → **F5**, lalu buka popup: badge harus menunjukkan `v1.6.0`.

Setiap kali kode berubah: `chrome://extensions` → **Reload** → **F5** di tab NetAcad.

---

## 4. Cara pakai

1. Login ke netacad.com, buka **course** dan salah satu **modul** (halaman yang
   punya *Course Outline* di kiri).
2. Klik ikon ekstensi.
3. Tekan tombol besar **Mulai**.
4. Biarkan tab NetAcad tetap terbuka dan tidak minimized. Anda boleh pindah ke
   tab lain, tetapi jangan tutup tab NetAcad.
5. Berhenti kapan saja: tombol yang sama (**Hentikan**) atau **Esc**.

Mode dipilih otomatis:

```
Mulai
  ├─ halaman punya Course Outline?  → Module Walker
  └─ tidak (kuis tunggal)           → Solve All (halaman itu saja)
```

Status berjalan tampil di popup (`Walking 1.1 (1/2)…`, `Solving question 3…`) dan
di `session-meta`.

---

## 5. Alur Module Walker

```
baca Course Outline → pilih modul yang sedang terbuka → daftar bab
  untuk setiap bab:
    klik tab Step 1 / 2 / 3
    scroll bertahap (human read) supaya "content viewed" tercatat
    tap Lab / Packet Tracer / Activity di tempat (tab baru langsung ditutup)
    jawab Check Your Understanding lewat Answer Bank
    nudgeProgress() bila 3 detik belum tercentang
    refreshModuleProgress() → buka/tutup node modul agar status diambil ulang
  modul selesai → modul berikutnya
berhenti saat semua modul selesai / Hentikan / Esc
```

Kontrol peluncuran Lab / Packet Tracer ditekan **di tempat**, bukan membuka tab
latar. File `.pdf` / `.pka` tidak pernah diunduh — hanya aktivitas peluncurannya
yang tercatat.

---

## 6. Pengaturan

Ikon gerigi di popup membuka modal **Pengaturan**.

| Kontrol | Fungsi |
|---|---|
| **Solve & Copy Buttons** | Tampilkan tombol solver + salin jawaban di dalam halaman. |
| **AI Mode** | Bantuan AI untuk soal tanpa kunci jawaban. |
| **Auto-Answer CYU** | Selesaikan blok *Check Your Understanding* otomatis. |
| **Answer Bank** | Jawab dari `components.json`. Status `bank: N` = jumlah entri tersimpan. |
| **Kecepatan automasi** | `Lambat` (2.4×, default), `Normal` (1.4×), `Cepat` (0.8×). |
| **Provider / Model** | OpenAI (`gpt-4o`, `gpt-4o-mini`, `gpt-4-turbo`), Gemini (`gemini-2.5-flash`, `gemini-2.5-pro`, `gemini-2.0-flash`), DeepSeek (`deepseek-chat`). |
| **AI Answer Mode** | `Letter Only` (default), `Brief`, `Academic`, `Hint Only`. |
| **API Key** | Disimpan lokal di `chrome.storage.local`; hanya dikirim ke provider yang dipilih. |
| **Salin diagnostik kuis** | Kumpulkan snapshot semua frame → clipboard (JSON). |

### Shortcut

| Tombol | Fungsi |
|---|---|
| `Esc` | Hentikan walker / Solve All. |
| `Alt + H` | Stealth Mode (sembunyikan UI solver di halaman). |
| `Ctrl + Hover` | Pada opsi jawaban, memicu solver untuk opsi tersebut. |

---

## 7. Cara jawaban didapat

Tiga lapis, dipakai berurutan.

### 7.1 Answer Bank (utama)

Player NetAcad mengirim `components.json` berisi kunci jawaban
(`_shouldBeSelected`, `_isCorrect`, `_options[]._isCorrect`, `_graphic.alt`).
`content/page-hook.js` menangkapnya di dunia halaman, mengirim ke isolated world
lewat `postMessage`, lalu menyimpan pasangan **teks soal → teks jawaban** di
`chrome.storage.local`.

Saat menjawab, opsi DOM dicocokkan **berdasarkan teks** (dinormalisasi), bukan
index — sehingga tetap benar walau NetAcad mengacak urutan opsi per siswa.

### 7.2 Solver halaman (`cyu-solver.js` + `answer-bank.js`)

Untuk Check Your Understanding: klik Start/Resume → jawab semua soal → tunggu
tombol Submit aktif → klik Submit → tutup panel feedback → lanjut soal berikut.
Setiap soal punya **anggaran 3 percobaan** dengan jeda minimal 15 detik; setelah
itu soal dilewati supaya tidak terjadi klik berulang tanpa akhir.

### 7.3 AI Assistant (fallback)

Kalau `components.json` tidak tersedia (mis. Final Exam yang dinilai di server),
soal dikirim ke provider AI pilihan pengguna, lalu jawaban diklik otomatis
(mode `Letter Only`) atau ditampilkan sebagai hint.

---

## 8. Human presence

NetAcad mengirim statement xAPI berdasarkan sinyal aktivitas. Automasi biasa
sering gagal tercentang karena sinyalnya tidak wajar:

| Sinyal | Automasi biasa | Yang dikirim cabang ini |
|---|---|---|
| Klik | `element.click()` tanpa koordinat | `pointermove → pointerover → mousedown → pointerup → mouseup → click` dengan koordinat |
| Scroll | lompat 60% layar tiap 260 ms | scroll bertahap + jeda acak + gerakan mouse, lalu kembali ke atas |
| Fokus tab | tab dianggap tidak aktif | `document.hasFocus() === true`, `hidden === false`, `visibilityState === 'visible'` selama sesi |
| Setelah bab selesai | langsung pindah | poll 12 detik → `nudgeProgress()` → `refreshModuleProgress()` → jeda 2.2 detik |

Presence hanya hidup selama sesi (Mulai … Hentikan).

---

## 9. Anti-loop & perbaikan v1.6.0

Bagian ini yang paling banyak berubah dibanding v1.2.2:

1. **Dialog hantu ditolak.** Checkbox `Yes, confirm my submission.` yang yatim
   (tidak berada di dalam dialog) tidak lagi dianggap dialog submit — diperiksa
   lewat `dialogAncestorOf()`.
2. **Anggaran 3 percobaan per soal.** Setelah 3 percobaan atau gagal berulang,
   soal dilewati; tidak ada klik ulang pasca re-render.
3. **Watchdog CYU patuh pada stop.** `installCyuStopGuard()` +
   `watchdogSuppressedUntil`: watchdog di-disarm dan **tidak** di-arm ulang
   setelah abort.
4. **Interval bank digerbangi sesi.** Timer Answer Bank hanya hidup selama sesi.
5. **Batal saat start.** Klik **Hentikan** ketika popup masih menampilkan
   `Menyiapkan…` membatalkan start (`cancelStartIfRequested`).
6. **Diagnostik multi-frame.** Snapshot per frame dikirim dengan awalan
   `quizDiagFrame::` lalu digabung oleh popup.

---

## 10. Diagnostik

**Pengaturan → Salin diagnostik kuis** menghasilkan satu JSON berisi kondisi
semua frame:

```json
{
  "at": "2026-12-09T15:30:05.570Z",
  "version": "1.6.0",
  "frameCount": 4,
  "framesWithQuiz": 1,
  "frames": [
    {
      "url": "https://www.netacad.com/...",
      "isTopFrame": false,
      "quizHostsFound": 6,
      "unansweredHosts": 1,
      "hostSource": "quiz-selector",
      "bank": { "bank": 112, "components": 67, "learned": 112, "solved": 28, "submitted": 1 },
      "submitDialog": { "hasConfirmBox": true, "checked": false, "hasSubmitButton": true },
      "prediction": [{ "hostFound": true, "textsMatch": true }],
      "hosts": [{ "html": "<mcq-view>…" }]
    }
  ]
}
```

| Field | Arti |
|---|---|
| `framesWithQuiz` | Berapa frame yang benar-benar berisi soal. `0` = kuis tidak terdeteksi. |
| `hostSource` | `quiz-selector` = markup dikenali; `generic-fallback` = selector perlu disesuaikan. |
| `bank.learned` | Jumlah jawaban tersimpan. `0` = bank kosong untuk course ini. |
| `prediction[].textsMatch` | `false` = teks jawaban bank tidak ada di daftar opsi DOM. |
| `submitDialog` | Apakah checkbox konfirmasi sudah dicentang dan tombol Submit ditemukan. |
| `hosts[].html` | HTML mentah soal — bahan untuk memperbaiki selector. |

---

## 11. Troubleshooting

| Gejala | Penyebab umum | Solusi |
|---|---|---|
| Tombol **Mulai** tidak bereaksi | Content script belum siap / halaman bukan NetAcad | F5 halaman, lalu coba lagi; kalau tetap, Reload ekstensi. |
| Walker mulai lalu berhenti | Halaman tanpa Course Outline | Buka halaman modul/course, bukan dashboard. |
| Kuis dijawab berulang | Build lama atau soal tanpa kunci | Pakai v1.6.0+; soal tanpa bukti jawaban dilewati. |
| **Hentikan** tidak menghentikan kuis | Watchdog dari build lama masih hidup | Reload ekstensi lalu F5 (watchdog v1.6.0 sudah di-disarm). |
| Modul 100% tapi tidak tercentang | Statement xAPI belum terkirim / tab tidak fokus | Pace **Lambat**, biarkan tab aktif, tunggu poll 12 detik; kirim diagnostik. |
| `bank: 0` terus | `components.json` belum tertangkap | Buka halaman kuisnya dulu (biarkan soal tampil), lalu buka popup. |
| Badge popup versi lama | Ekstensi belum di-reload | `chrome://extensions` → Reload → F5. |

---

## 12. Izin & privasi

| Izin | Dipakai untuk |
|---|---|
| `storage` | Bank jawaban, pengaturan, API key (lokal), status sesi. |
| `tabs` | Kirim pesan ke tab NetAcad, tutup tab Packet Tracer yang baru terbuka. |
| `webRequest` | Melihat URL `components.json` untuk mengambil datanya sebagai cadangan. |
| `host_permissions` NetAcad | Content script hanya di `*.netacad.com` / `*.netacad.net`. |
| `host_permissions` AI | Hanya `api.openai.com`, `api.deepseek.com`, `generativelanguage.googleapis.com`, dan hanya saat AI Mode aktif. |

Tidak ada telemetri dan tidak ada server pihak pengembang. Semua data tersimpan
di `chrome.storage.local`; ekstensi tidak memuat skrip dari internet.

---

## 13. Pengujian

Butuh **Node 20+**.

```bash
npm test          # 9 file unit test
npm run serve     # harness DOM di http://localhost:8080
```

Harness DOM (Chrome headless): `tests/fixture.html`,
`tests/submit-confirm.html`, `tests/diag.html`, `tests/humanize.html`,
`tests/active-module.html`, `tests/loader-smoke.html`.

| Uji | Hasil |
|---|---|
| Unit test (`node --test`, 9 file) | **74/74 lulus** |
| `tests/fixture.html` | 20/20 |
| `tests/submit-confirm.html` | 20/20 |
| `tests/diag.html` | 18/18 |
| `tests/humanize.html` | 16/16 |
| `tests/active-module.html` | 4/4 |
| `tests/loader-smoke.html` | 6/6 × 3 mode |
| Load unpacked di Chrome 158 | service worker hidup, popup render `v1.6.0`, 0 error manifest |

---

## 14. Batasan yang diketahui

- Selector kuis bergantung pada markup player NetAcad; kalau struktur berubah,
  `quizHostsFound: 0` akan muncul di diagnostik dan selector perlu disesuaikan.
- Soal tanpa kunci jawaban di `components.json` (mis. Final Exam yang dinilai di
  server) hanya bisa dijawab lewat AI — dan hasilnya bergantung pada provider.
- Pacing `Cepat` (0.8×) memperbesar risiko progres tidak tercatat.
- Module Walker tetap bergantung pada CYU solver; bila CYU berhenti, walker ikut
  berhenti dan tombol **Mulai** perlu ditekan lagi.

---

## 15. Atribusi

- Pemetaan kunci jawaban `components.json` (`_shouldBeSelected` / `_isCorrect` /
  `_options[]._isCorrect` / `_graphic.alt` / `position`) serta tujuh solver tipe
  soal berasal dari hasil reverse engineering **NetAcad Genius v1.5.0**, dengan
  **Adam Walker** sebagai penulis basis kode native.
- Seluruh perubahan di cabang ini (Answer Bank berbasis teks, human presence,
  anti-loop, guard dialog submit, diagnostik multi-frame, pacing, popup satu
  tombol, dan dokumen ini) dikerjakan di cabang PR ini.

Proyek ini tidak berafiliasi dengan Cisco Systems, Inc. maupun Cisco Networking
Academy. "Cisco", "NetAcad", "Packet Tracer" adalah merek pemiliknya masing-masing.
