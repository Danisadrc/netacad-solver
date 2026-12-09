# NetAcad Solver Hybrid — v1.6.0

Gabungan dua sumber:

| Sumber | Yang diambil |
|---|---|
| [`Danisadrc/netacad-solver`](https://github.com/Danisadrc/netacad-solver) v1.2.2 | Module Walker (auto-complete modul/unit, tab Step 1/2/3, tap Lab/Packet Tracer), Solve All, Stealth, AI Assistant, CYU solver |
| `NetAcad Genius` v1.5.0 (hasil RE) | Pemetaan kunci jawaban `components.json` (`_shouldBeSelected` / `_isCorrect` / `_options[]._isCorrect` / `_graphic.alt` / `position`) + 7 solver tipe soal |

Masalah yang dilaporkan: **walker jalan untuk modul/unit, tapi kuis tidak mau auto-solve.**
Penyebabnya bukan pada walker, tapi pada *pipeline jawaban* yang dipakai repo v1.2.2:

```
background webRequest (lihat URL) → content script fetch(url) ulang → cocokkan .<_id> → klik index ke-i
```

Empat titik gagal: URL tak lolos izin host/CORS, request kedua ditolak, content script telat siap,
dan **pemetaan opsi memakai index DOM** (`_items[i]` ↔ input ke-i) padahal player mengacak urutan opsi per siswa.

---

## Yang diubah

### 1. `content/page-hook.js` (baru, `world: "MAIN"`)

Mem-patch `XMLHttpRequest.open/send` dan `window.fetch` **di dunia halaman**, lalu mengirim
body asli `components.json` ke isolated world lewat `postMessage`.

- Tidak ada request kedua → tidak ada CORS, tidak ada credential hilang.
- Tetap menangkap respons walau content script belum siap.
- Menangani `responseType = 'json'` maupun teks.

Content script biasa tidak bisa melakukan ini: ia hidup di isolated world dengan `window` terpisah,
jadi patch-nya tidak menyentuh XHR milik player. Itulah alasan `chrome.webRequest` dipakai di versi lama.

### 2. `content/answer-bank.js` (baru)

Otak jawabannya:

- **Capture** — menerima `postMessage` dari page-hook; cadangan: membaca `window.netacadComponents`
  milik `content.js` (tanpa request tambahan).
- **Bank persisten** — `chrome.storage.local.answerBankDB`: `teks soal → { tipe, teks jawaban }`.
  Kuis yang sama bisa dijawab instan di halaman lain / setelah reload, bahkan sebelum JSON datang lagi.
- **Mapping per TEKS, bukan index** — inilah perbaikan utama: opsi dicocokkan dengan teks jawaban
  benar, jadi urutan acak tidak menukar jawaban.
- **7 solver tipe soal** (basic, match, matchingDropdown, yesNo, fillBlanks, tableDropdown, openText)
  dengan jalur cadangan `id` → teks.
- **Siklus otomatis**: isi jawaban → tunggu Submit/Check aktif → klik (sekali per soal) → tutup
  feedback (Continue/Next). Tombol berbahaya (`Reset`, `Retry`, `Show Answer`, `Skip`, `Finish Exam`,
  `Submit Final Exam`, `End Exam`, `Turn In`) diblokir.

### 3. Integrasi

- `content/loader.js` — `answer-bank.js` dimuat **sebelum** modul lain, jadi bank sudah terisi saat
  `content.js` dan `cyu-solver.js` mulai bekerja.
- `manifest.json` — entri content script baru `page-hook.js` (`world: "MAIN"`, `document_start`,
  `all_frames`), versi `1.3.0`, kedua file masuk `web_accessible_resources`.
- `popup/` — toggle **“Answer Bank — auto jawab kuis”** + status live
  (`bank: N jawaban · M komponen · K klik`).

Modul lama **tidak dihapus**: Module Walker, Solve All, Stealth, AI, CYU tetap seperti aslinya.
Answer Bank hanya menambah lapisan jawaban yang lebih akurat.

---

## Alur baru

```
player NetAcad  ──GET components.json──►  page-hook (MAIN world)
                                              │ postMessage(response asli)
                                              ▼
                     answer-bank (isolated world) ──► BANK (memori + storage)
                                              │
      ┌───────────────────────────────────────┼───────────────────────────┐
      ▼                                       ▼                           ▼
 solveVisible()                        solveByText()              autoCycle()
 (id → class, 7 tipe)            (cocokkan teks soal di DB)   (submit → continue)
      │                                       │                           │
      └──────────────► klik label/opsi benar ─┴──► tombol Submit aktif ────┘
```

---

## Cara pasang

1. `chrome://extensions` → aktifkan **Developer mode**.
2. **Load unpacked** → pilih folder ini.
3. Buka halaman modul/kuis NetAcad, lalu refresh.
4. Pastikan toggle **Answer Bank** menyala (default: menyala).
5. Untuk modul: tetap pakai **Auto-Complete Module** seperti biasa.

Konsol menampilkan:

```
[AnswerBank] +12 komponen (total 12) · bank 12
[AnswerBank] siap · 12 entri bank · auto=true
```

### API konsol

```js
NACBank.stats()        // { components, learned, solved, submitted, bank }
NACBank.dump()         // seluruh bank jawaban (JSON)
NACBank.solveVisible() // jawab semua soal yang tampak
NACBank.autoCycle()    // satu siklus jawab→submit
NACBank.setEnabled(false)
```

---

## Pengujian

| Uji | Hasil |
|---|---|
| `node --test tests/resolver.test.mjs` | **11/11 lulus** — klasifikasi + ekstraksi kunci jawaban untuk 7 tipe soal |
| `tests/fixture.html` di Chrome headless | **20/20 lulus** — DOM palsu: pencocokan teks saat urutan opsi diacak, 2 soal yes/no di satu halaman, checkbox "Yes" + Submit sesudahnya, 4 uji ClickGuard, 3 uji anti-skor-25, dan ingest bentuk terbungkus |
| `tests/page-hook.test.mjs` | **7/7 lulus** — penangkapan `page.json`/`assessment.json`, bentuk terbungkus, XHR, dan penolakan JSON non-kuis |
| `tests/walk-order.test.mjs` | **7/7 lulus** — `rotateFrom` (mulai dari modul aktif, berputar), `firstPending`, dan `rotateToActive` untuk bab |
| `tests/active-module.html` di Chrome headless | **4/4 lulus** — outline tiruan: modul yang dibuka terdeteksi walau modul lain ter-expand, fallback ke modul ter-expand, modul exam tidak dipilih |
| `tests/diag.html` di Chrome headless | **18/18 lulus** — seperti sebelumnya, plus snapshot per frame (`quizDiagFrame::…`) ikut ditulis sehingga kuis di iframe terbaca popup |
| `tests/submit-confirm.html` di Chrome headless | **20/20 lulus** — dialog NetAcad tiruan: kotak `Yes, confirm my submission.` terdeteksi **per teks** dan dicentang otomatis, Submit **tidak** diklik di siklus yang sama, diklik sekali setelah kotak tercentang, Submit di luar dialog tidak pernah disentuh, tidak di-spam, dialog tetap diproses setelah daftar soal dihapus, dan **checkbox yatim di luar dialog diabaikan** (tidak dicentang, `submitConfirm()` = `null`) |
| `tests/submit-confirm.test.mjs` | **10/10 lulus** — wiring: `findSubmitConfirm()` diekspor, Submit dicari ber-scope dialog, urutan centang→Submit, guard dialog-tanpa-soal, batas percobaan, `cyu-solver` menyerahkan dialog ke Answer Bank, dan pemeriksaan wadah dialog untuk checkbox yatim |
| `tests/popup-diag.test.mjs` | **7/7 lulus** — rantai wiring popup → `content/diag.js` → `web_accessible_resources` → loader **sebelum** solver → `predict()`, plus penggabungan snapshot **semua frame** (`quizDiagFrame::`) |
| `tests/humanize.html` di Chrome headless | **16/16 lulus** — klik mengirim pointermove/over/down/up + koordinat, radio tercentang sinkron, `read()` menggulir bertahap lalu kembali ke atas, presence mengirim `NAC_HUMAN` (aktif/nonaktif), ambient berhenti saat presence mati, dan `NUDGE_PROGRESS` memicu fokus |
| `tests/humanize.test.mjs` | **8/8 lulus** — wiring: `click/read/setActive/initHumanize` diekspor, page-hook menambal `hasFocus`/`hidden`/`visibilityState` hanya saat sesi aktif, humanize dimuat sebelum solver, `nacClick` dipakai Answer Bank, dan shell membangunkan progres (`nudgeProgress`, `refreshModuleProgress`, relay background) |
| `tests/popup-session.test.mjs` | **10/10 lulus** — popup hanya punya satu `#btn-session` (tanpa `btn-solve-all`/`btn-walk-module`), kelas aura + keyframes ada, kontrol lama pindah ke modal, Mulai memilih walker/Solve All lewat `hasOutline`, Hentikan mematikan presence + kedua mode, dan versi 1.6.0 konsisten |
| `tests/antiloop.test.mjs` | **8/8 lulus** — gerbang sesi pada interval bank, STOP/START + latch, anggaran 3 percobaan per soal (termasuk `solveByText`), penjaga komponen tanpa flag, dialog hantu, CYU watchdog di-disarm saat Stop dan tidak di-arm ulang setelah abort, `cyuArmedUntil` dihapus popup, dan pembatalan start |
| `tests/pacing.test.mjs` | **6/6 lulus** — preset `slow` 2.4× / `normal` 1.4× / `fast` 0.8×, `pause()` menunggu sesuai skala, dan wiring popup (`#select-pace` → `paceSpeed`) |
| `tests/loader-smoke.html` di Chrome headless | **lulus di 3 mode** — normal, `?early=1` (START dikirim sebelum shell siap → diantrekan), `?bodynull=1` (simulasi `document_start`): listener terdaftar, walker merespons, status `Walking 1.1 (1/2)…` |
| `node --check` seluruh `content/*.js`, `background/*.js`, `popup/popup.js` | lulus |

Menjalankan fixture:

```bash
python -m http.server 8080
# buka http://localhost:8080/tests/fixture.html
# buka http://localhost:8080/tests/loader-smoke.html?early=1
```

`tests/loader-smoke.html` memuat `content/loader.js` yang **asli** dengan stub `chrome`,
jadi ia menguji jalur popup → content script tanpa perlu memasang ekstensi.

Fixture Q2 sengaja membalik urutan opsi di DOM vs JSON — jalur lama akan salah klik di sini,
Answer Bank tetap benar karena mencocokkan teks.

---

## Batasan yang tetap ada

- Jika `components.json` tidak dikirim (mis. Final Exam yang penilaiannya di server), bank kosong →
  jatuh ke AI Assistant seperti sebelumnya.
- `Auto-Answer CYU` dan Answer Bank bisa sama-sama mengklik Submit. Answer Bank punya jeda 8 detik
  per soal, jadi klik ganda jarang terjadi, tapi kalau ingin benar-benar bersih matikan salah satu.
- Soal yang memakai iframe **cross-origin** tetap tidak bisa dijawab (batas browser, bukan bug).
- `world: "MAIN"` butuh Chrome 111+ (Edge/Brave/Opera versi baru juga OK).

---

## v1.3.2 — loop modul, skor 25, dan Packet Tracer

### 1. Tidak lagi loop di satu modul

`startModuleWalker()` dulu hanya memproses **modul yang sedang terbuka**
(`findTargetMaterialModule()` memprioritaskan node `aria-expanded="true"`). Karena modul itu
tidak mencapai 100%, menekan Start lagi mengulang modul yang sama — terlihat seperti loop.

Sekarang ada loop modul di shell:

```
pickNextModule() ──► walkModuleChapters(modul) ──► modul 100%?
        ▲                                              │
        └──────────── modul berikutnya ◄───────────────┘
```

- Setiap modul diproses **sekali** (`visitedModules`), jadi tidak bisa diulang.
- Modul yang tidak menghasilkan progres masuk `stalledModules` dan dilewati.
- Batas `MAX_MODULES_PER_RUN = 25` modul per sekali Start.

### 2. Skor 25 → jawaban dicocokkan lewat teks, Submit ditahan

Dua bug yang membuat nilai jeblok:

| Bug | Akibat |
|---|---|
| `solveBasic()` memakai `#<id>-<i>-input` lebih dulu | id mengikuti urutan **setelah** diacak → jawaban tertukar |
| `autoCycle()` submit begitu **satu** soal terjawab | 3 soal lain kosong → nilai 25 |

Perbaikan:

- Opsi dicocokkan **per teks** (persis dulu, lalu "saling memuat" hanya untuk teks > 12 karakter).
  Jalur `id` sekarang hanya cadangan kalau tidak ada teks yang bisa dicocokkan.
- Centang yang tidak ada di daftar jawaban dibersihkan (checkbox di-uncheck, radio dipindah).
- `unansweredHosts()` menghitung pertanyaan yang **benar-benar tampil** (per `mcq-view`,
  `matching-view`, … — tag player tidak dihitung, karena isinya seluruh kuis).
  Submit ditahan selama masih ada yang kosong; setelah 20 detik menunggu barulah dipaksa
  supaya walker tidak menggantung.
- `content.js` (native solver) sekarang mendelegasikan tombol Solve ke `NACBank.solveVisible()`
  dan tidak lagi memakai pemetaan index DOM.

### 3. Packet Tracer: klik dua tombol, tab baru ditutup otomatis

Blok seperti *"14.3.5 Packet Tracer – Basic Router Configuration Review"* punya dua tombol
(buka aktivitas + unduh berkas) dan masing-masing membuka tab baru. Alur barunya:

1. `completePacketTracers()` menemukan container `pt-activity` / `[class*="packet-tracer"]`
   atau komponen yang judulnya memuat "Packet Tracer".
2. Semua tombol di dalamnya diklik (keduanya), dengan tab baru **diizinkan** agar handler LMS
   mencatat completion.
3. Sebelum klik, content script mengirim `ARM_POPUP_CLOSE` ke background.
4. `chrome.tabs.onCreated` / `onUpdated` di background menutup tab yang berasal dari tab course
   tersebut dalam ±1,4 detik. Tab course itu sendiri tidak pernah ditutup.

---

## v1.3.3 — "Auto-Complete Module" tidak merespons

Gejalanya: tombol diklik, tidak ada toast, tidak ada status, walker tidak jalan. Empat
penyebab, semuanya diperbaiki.

### 1. Pesan START tidak punya penerima

`loader.js` meng-import 7 modul berurutan, dan listener `START_MODULE_WALKER` baru terdaftar
setelah `module-walker-shell.js` selesai di-import. Klik pada jendela itu — atau satu import
yang gagal — membuat `chrome.tabs.sendMessage` gagal tanpa suara.

Sekarang listener dipasang **sebelum import pertama**, menampung pesan START, lalu
meneruskannya begitu shell siap:

```
click ─► listener awal ─► antre ─► shell ready ─► startModuleWalker()
```

Listener itu juga menjawab `PING_NETACAD`, jadi popup bisa membedakan "halaman belum siap"
dari "walker rusak".

### 2. Satu exception mematikan seluruh loader

`initStealthMode()`, `initUiManager()`, `initModuleWalkerPage()` dulu dipanggil tanpa
`try/catch`. Satu error sinkron membuat sisa IIFE berhenti — termasuk pendaftaran listener
walker. Sekarang semuanya lewat `safe(label, fn)`.

### 3. Status `isSolvingAll` yang tertinggal

`popup.js` dulu:

```js
if (isSolvingAllActive) return;              // diam total
btnWalkModule.disabled = isSolvingAllActive; // tombol mati
```

Kalau Solve All pernah berhenti mendadak (halaman di-refresh saat solve jalan), storage
menyimpan `isSolvingAll: true` selamanya → tombol tidak pernah bereaksi. Sekarang tombol
tidak pernah `disabled`; Solve All yang menempel otomatis dihentikan lalu walker langsung
dijalankan.

### 4. Kegagalan `sendMessage` ditelan `.catch(() => {})`

Setelah **Reload** ekstensi, content script di tab yang sudah terbuka jadi yatim. Pesan
gagal, tapi popup diam. Sekarang:

- `sendToActiveTab()` membaca `chrome.runtime.lastError`;
- kalau gagal → pesan di popup: *"Refresh halaman NetAcad (F5), lalu klik lagi"*;
- satu retry otomatis 700 ms untuk tab yang baru dibuka;
- status walker yang menempel dibersihkan lewat `GET_WALKER_STATE`.

### Perbaikan kecil yang ikut masuk

- `startModuleWalker()` tidak lagi berhenti di "walker already running" selamanya: run tanpa
  heartbeat selama 5 menit diakhiri lalu dimulai ulang.
- `ensureOutlineOpen()` menerima `#course-outline[role="tree"]` maupun tree bersarang.
- Toast fallback DOM kalau `ai-toaster.js` gagal dimuat — walker tidak lagi berjalan tanpa
  tanda apa pun di layar.

---

## v1.6.0 — kuis yang terus berputar, dan Hentikan yang tidak menghentikan

Dua keluhan setelah v1.5.0: **kuis dikerjakan berulang-ulang** dan **tombol
Hentikan tidak berefek**. Keduanya bukan satu bug, melainkan empat sumber
yang saling menutupi.

### 1. Checkbox konfirmasi "yatim" = dialog hantu

Diagnostik user menunjukkan `submitDialog` dengan `hasConfirmBox: true` tetapi
`containerTag` kosong dan `hasSubmitButton: false`. Artinya: label
"Yes, confirm my submission." ada di DOM, **tetapi tidak di dalam dialog mana
pun**. `findSubmitConfirm()` lama tetap mengembalikan objek, sehingga
`autoCycle` mengira halaman selalu berada di layar konfirmasi dan berhenti
setiap detik — kuis tidak pernah selesai.

| Perbaikan | Efek |
|---|---|
| `hasSubmitDialogAncestor()` baru | checkbox hanya sah kalau ada leluhur berupa modal (atau komponen kecil) yang memuat teks dialog **dan** tombol Submit |
| pencarian dimulai dari `parentElement` | `label[class*="confirm"]` tidak lagi dianggap wadahnya sendiri |
| `body`/`html` diabaikan | teks seluruh halaman tidak bisa "membuktikan" adanya dialog |
| `if (!container) return null;` | checkbox tanpa wadah tidak pernah menghasilkan dialog |
| `MODAL_SEL` + `notify-view`, `.notify__popup`, `.abs__dialog` | dialog asli NetAcad tetap dikenali |
| `[class*="confirm"]` dihapus dari `MODAL_SEL` | terlalu luas: cocok dengan label konfirmasi itu sendiri |

### 2. Player me-render ulang soal → penanda hilang → klik tanpa henti

`ANSWERED_HOSTS` adalah `WeakSet`: begitu NetAcad mengganti elemen host setelah
satu opsi diklik, penandanya lenyap dan opsi yang sama diklik lagi — terlihat
sebagai "kuis berputar".

- `attemptsByQuestion` (`Map`) dengan kunci **teks soal** (stabil walau host
  diganti): maksimal **3 percobaan per pertanyaan per sesi**, jeda minimal
  **15 detik** antar percobaan.
- `solveByText()` — jalur cadangan yang dulu tidak dibatasi — kini memakai
  anggaran yang sama dengan kunci teks host.
- `isAnswerableComponent()`: komponen tanpa teks soal/opsi dan tanpa flag
  jawaban (grid gambar `_graphic.alt` di diagnostik user) bukan pertanyaan;
  dulu ditebak "No" setiap detik.
- `solveYesNo()` tidak lagi menebak kalau `_items` tidak punya
  `_shouldBeSelected` sama sekali.

### 3. Watchdog CYU menyalakan dirinya sendiri — inilah "Stop tidak works"

`module-walker-page.js` meng-arm CYU watchdog di blok `finally`, **termasuk
saat walk di-abort**. Urutannya: Hentikan → `stopPageWalker()` → disarm →
`finally` → arm lagi → kuis dijawab tiap 3 detik selama 5 menit. Flag
`cyuArmedUntil` juga dibaca ulang loader setiap halaman, jadi efeknya bertahan
antar navigasi.

| Perbaikan | Efek |
|---|---|
| `if (!wasAborted) armCyuWatchdog()` | walk yang dihentikan tidak menyalakan watchdog |
| `disarmCyuAutoSolve({ suppressMs })` | Stop memasang penekan 10 detik; arm berikutnya ditolak |
| `installCyuStopGuard()` | setiap frame mematikan watchdog-nya saat menerima `STOP_*` |
| `START_*` membersihkan penekan | Mulai lagi tetap instan |
| popup menghapus `cyuArmedUntil` | frame yang tidak sempat menerima pesan tetap berhenti |
| `startCyuWatchdog()` menghormati penekan | resume dari storage tidak membangkitkan kuis yang sudah dihentikan |

### 4. Tombol saat "Menyiapkan…" tidak bisa dibatalkan

Klik kedua saat `sessionStarting` dulu langsung `return` — user merasa tombol
mati. Sekarang klik itu memanggil `stopSession()`, dan `startSession()` berhenti
di setiap `await` lewat `cancelStartIfRequested()`.

### 5. Diagnostik multi-frame

`quizHostsFound: 0 · frameCount: 4 · quizHostsFound: 0` di laporan user berarti
kuisnya ada di iframe, sedangkan snapshot lama hanya menyimpan **satu** frame
yang menang menulis. Sekarang setiap frame menulis salinannya ke
`quizDiagFrame::<scope>::<url>`, dan popup menggabungkannya menjadi
`{ frameCount, framesWithQuiz, frames: [...] }` (maks 8 frame terbaru).

---

## v1.5.0 — progres yang tidak tercentang, dan satu tombol beraura

Gejala: kuis **selesai** dan ter-submit, tapi modul tetap **tidak tercentang**
di Course Outline — seolah sistem tidak percaya halaman itu benar-benar
dikerjakan. Sekaligus popup diminta bersih: **satu** tombol Mulai/Hentikan
dengan aura megah misterius sebelum & sesudah diklik.

### Kenapa progres tidak tercatat

NetAcad (player Adapt + statement xAPI) menilai sebuah halaman "dikerjakan"
dari sinyal aktivitas, bukan dari jawaban yang benar:

| Sinyal | Yang terjadi sebelumnya | Akibat |
|---|---|---|
| `document.hasFocus()` / `document.hidden` | tab dianggap tidak aktif saat automasi berjalan | statement "experienced"/"completed" tidak dikirim |
| scroll halaman | lompatan `scrollTop` sebesar 60% layar tiap 260 ms | tidak ada bukti "membaca"; `inview` tidak terpicu |
| klik | `element.click()` tanpa koordinat & tanpa `pointerdown` | interaksi tidak tercatat sebagai interaksi pengguna |
| jeda setelah submit | langsung pindah halaman | statement terakhir belum sempat terkirim |

### Perbaikan

| Bagian | Perubahan |
|---|---|
| `content/humanize.js` (baru) | `click()` mengirim `pointermove → pointerover → mousedown → pointerup → mouseup → click` **dengan koordinat**; `read()` menggulir bertahap dengan jeda acak + gerak mouse; `setActive()` menyalakan denyut aktivitas latar (mouse kecil, micro-scroll, beacon fokus) |
| `content/page-hook.js` (MAIN world) | selama sesi aktif, `document.hasFocus()` menjawab `true`, `document.hidden` → `false`, `visibilityState` → `'visible'`. Hanya aktif saat sesi berjalan |
| `content/answer-bank.js` | semua klik lewat `nacClick()` → `window.NACHuman.click()` (jatuh ke `el.click()` bila humanize tidak ada, mis. di harness) |
| `content/cyu-solver.js`, `content/module-walker-page.js` | klik & scroll halaman didelegasikan ke humanize; walker tidak lagi "melompat ke dasar" kalau bacaan manusiawi sudah mencapai bawah |
| `content/module-walker-shell.js` | poll bab 6 s → **12 s**; setelah 3 s belum tercentang, `nudgeProgress()` membangunkan player; setelah bab selesai `refreshModuleProgress()` menutup & membuka node modul untuk memaksa refetch GraphQL + jeda 2,2 s sebelum pindah |
| `background/background.js` | `NUDGE_PROGRESS` diteruskan balik ke **semua frame** tab pengirim (sebelumnya pesan hanya sampai background dan diabaikan) |
| `content/loader.js` | memuat `humanize.js` paling awal (setelah ClickGuard) dan menyalakan `initHumanize()`; `PING_NETACAD` kini melaporkan `hasOutline` + `humanReady` |

### Popup: satu tombol, aura megah

- **Satu** tombol `#btn-session`: **Mulai** sebelum diklik, **Hentikan** sesudahnya.
- Sebelum klik: cincin `conic-gradient` violet–cyan berputar, halo bernapas, inti kaca gelap.
- Sesudah klik: aura berganti merah-delima, cincin berputar lebih cepat, halo lebih terang.
- Otomatis memilih mode: halaman punya **Course Outline** → Module Walker; halaman kuis tunggal → Solve All. Tidak ada lagi dua tombol yang saling mengunci.
- Semua kontrol lain (toggle AI/CYU/Answer Bank, kecepatan, diagnosa, Stealth, API key) pindah ke modal **Pengaturan**.
- Mulai menyalakan `humanPresence`; Hentikan mematikannya dan mengirim `STOP_MODULE_WALKER` + `STOP_SOLVE_ALL`.

Kalau progres masih belum tercentang, kirim **Pengaturan → Salin diagnostik kuis**
plus satu entri xAPI/Network: dengan itu penyebabnya bisa dipastikan, bukan ditebak.

---

## v1.4.1 — "Yes, confirm my submission." lalu Submit

Gejala: kuis sudah dijawab semua, layar berhenti di kartu **Submit My
Assessment** — *"Are you sure you want to submit the quiz?"* — dengan checkbox
**"Yes, confirm my submission."** dan tombol **Submit**. Tidak ada yang bergerak.

### Penyebab

Dua hal, keduanya membuat kuis mati di halaman terakhir:

1. **Submit ditekan tanpa mencentang kotak.** Tombol Submit baru berfungsi
   setelah kotak itu dicentang, jadi kliknya tidak menghasilkan apa pun.
2. **Frame berhenti sebelum sempat menangani dialog.** `autoCycle()` punya guard
   `if (QAll(QUIZ_SELECTOR).length === 0) return;`. Begitu NetAcad meng-unmount
   daftar soal (yang memang terjadi saat dialog muncul), guard itu membuat frame
   tidak melakukan apa pun — termasuk tidak mencentang kotak.

`cyu-solver.js` memperburuknya: `confirmSubmitPrompt()` menganggap ini dialog
"Are you sure?" biasa dan langsung menekan tombol berlabel `Submit`.

### Perbaikan

| Bagian | Perubahan |
|---|---|
| `findSubmitConfirm()` (baru, `answer-bank.js`) | mendeteksi dialog dari teks (`are you sure … submit`, `submit my assessment`), mencari kotak konfirmasi **per teks label** (`controlTextOf`), lalu tombol Submit **hanya di dalam container dialog** (`findButton(..., { scopes: [dialog] })`) |
| `activateControl()` (baru) | mencentang kotak tanpa toggle: klik label → klik kontrol → setter native + `input`/`change` (React) → verifikasi `checked` |
| `autoCycle()` | urutan dipaksa **centang dulu, Submit di siklus berikutnya**; dialog diperiksa **sebelum** syarat `answeredCount > 0` dan sebelum gate `pending` |
| guard awal `autoCycle()` | `if (QAll(QUIZ_SELECTOR).length === 0 && !findSubmitConfirm()) return;` — dialog tetap dilayani walau soal sudah tidak dirender |
| `findButton()` | opsi `allowSubmitAssessment` — label "Submit My Assessment" hanya boleh diklik **di dalam** dialog konfirmasi, tetap ditolak di halaman ujian |
| `cyu-solver.confirmSubmitPrompt()` | menyerahkan dialog ke Answer Bank (`window.NACBank.submitConfirm()`), tidak menekan Submit sendiri |
| pembatas | `dialogSubmitCount`: 3 percobaan pertama jeda 2 s, sesudahnya 15 s, berhenti total di 8 percobaan; `confirmBoxAttempts` membatasi usaha pencentangan |
| diagnosa | snapshot kini memuat `submitDialog` (`checked`, `hasConfirmBox`, `hasSubmitButton`, `boxLabel`), dan dialog bisa didiagnosa walau daftar soal sudah hilang |

Log yang muncul di Console saat berhasil:

```
[AnswerBank] dialog submit: mencentang "Yes, confirm my submission."
[AnswerBank] dialog submit: Submit ditekan (percobaan 1, kotak konfirmasi tercentang)
```

---

## v1.4.0 — Diagnosa kuis: satu klik jadi satu artefak

Kuis masih belum selesai di sebagian percobaan, dan penyebabnya **tidak bisa
ditebak dari luar** — bisa bank kosong, host soal tidak ketemu, tipe soal salah
dibaca, atau teks opsi tidak cocok. v1.4.0 berhenti menebak: satu klik
menghasilkan satu JSON yang memuat semuanya.

### 1. `content/diag.js` (baru)

Dimuat **paling awal** di setiap frame (setelah `click-guard.js`, sebelum
solver), jadi snapshot tetap bisa diambil walau modul solver lain gagal.

Snapshot berisi:

| Bagian | Isi | Untuk apa |
|---|---|---|
| `hosts[]` | tag + CSS class + `outerHTML` mentah tiap soal (≤7 KB) | menulis selector yang benar-benar cocok |
| `hosts[].inputs/buttons` | `checked`, `disabled`, `aria-pressed`, `data-nac-selected` | melihat kenapa soal dianggap masih kosong |
| `unansweredHosts` | jumlah soal yang belum terjawab | tahu ini macet di soal ke berapa |
| **`prediction[]`** | **apa yang bank anggap benar vs opsi yang ada di DOM** | **penyebab langsungnya** |
| `bank` / `capturedUrls` | jumlah jawaban belajar + URL penangkapan | mendeteksi bank kosong |
| `componentsSample` | bentuk `_items`/`_options` mentah | mencocokkan pembacaan `_shouldBeSelected` |

`prediction[]` dihitung oleh `predict()` di `content/answer-bank.js`. Empat
keadaan yang dilaporkan, masing-masing menunjuk satu perbaikan:

| Keadaan | Arti | Perbaikan |
|---|---|---|
| `hostFound:false` | `._id` soal tidak ada di DOM | tambah selector host |
| `correctTexts:[]` | kunci jawaban tidak terbaca dari JSON | tambah bentuk kunci baru |
| `options:[]` | opsi tidak dikenali (bukan input/label) | tambah pola opsi |
| `textsMatch:false` + `optionsUnmatched` | teks jawaban ≠ teks opsi | normalisasi teks / alias |

### 2. Popup: tombol "Salin diagnostik kuis"

`popup.html` + `popup.js` + `popup.css`:

- mengirim `COLLECT_QUIZ_DIAGNOSTICS` ke **semua frame** tab aktif
  (`chrome.tabs.sendMessage` tanpa `frameId`);
- frame yang punya kuis menulis `chrome.storage.local.quizDiagnostics` dan
  menjawab `{ quizHostsFound }`;
- popup membaca storage, menyalin JSON ke clipboard, menampilkan di kotak
  `#diag-out`, dan menyediakan unduhan `netacad-quiz-diagnostics.json`;
- ringkasan langsung: `N soal terlihat · M belum terjawab · bank X · iframe kuis`.
- di DevTools: `NACDiag()` melakukan hal yang sama tanpa membuka popup.

### 3. Cadangan markup generik

Kalau NetAcad mengganti custom element kuis, `hosts` kosong dan diagnosa tidak
berguna. `findHostsWithSource()` jatuh ke container generik
(`[role=radiogroup]`, `.mcq`, `form`, `[class*=question|quiz|assessment|component]`)
yang **berisi radio/checkbox**, jadi HTML-nya tetap tertangkap. Snapshot
menandai `hostSource: "generic-fallback"` — artinya selector solver yang harus
disesuaikan. Form pencarian/login tidak ikut tertangkap karena radio/checkbox
wajib ada.

### 4. Watcher macet

Frame dengan soal belum terjawab menulis snapshot pertama segera, lalu menulis
ulang tiap 30 detik setelah macet >12 detik. Jadi kalau kamu lupa klik tombol,
datanya sudah ada.

---

## v1.3.7 — Auto-Complete mulai dari modul yang sedang dibuka

Gejala: saat berada di **Modul 5**, menekan Auto-Complete tetap mulai dari
**Modul 1**. Urutan walker selalu mengikuti urutan Course Outline, bukan posisi
user.

### 1. Deteksi modul yang sedang dibuka

`findActiveModuleButton()` (`module-walker-shell.js`) memakai beberapa penanda,
berurutan:

| Prioritas | Penanda |
|---|---|
| 1 | `aria-current="page"` / `aria-selected="true"` pada node modul |
| 2 | kelas `active` / `is-active` / `current` / `selected` pada wrapper node |
| 3 | **bab yang sedang aktif** di dalam modul (`subModuleContainer.active`) |
| 4 | satu-satunya modul dengan `aria-expanded="true"` |

Bab aktif dipakai sebelum `aria-expanded` karena NetAcad menandai posisi user
di bab, bukan di modul — modul lain bisa tetap ter-expand di sidebar.

`findTargetMaterialModule()` juga memakai modul aktif ini lebih dulu, jadi
walker tidak lagi "melompat" ke modul yang kebetulan ter-expand.

### 2. Urutan dirotasi dari modul itu

`content/walk-order.js` (baru, bisa diuji tanpa DOM):

```
rotateFrom(m1 m2 m3 m4, m3) → m3 m4 m1 m2
```

- Walker mengerjakan **m3 → m4 → m1 → m2** (berputar), jadi modul sebelum
  posisi user tetap dikerjakan di akhir, bukan diulang dari awal.
- Bab juga dirotasi: **bab yang sedang dibuka** jadi titik awal, lalu berputar.
  Kalau bab 3.2 yang terbuka, walker mulai dari 3.2 → 3.3 → … → 3.1.
- Modul/bab yang sudah 100% atau sudah dilewati tetap difilter seperti biasa
  (`visited` / `stalled`), dan `MAX_MODULES_PER_RUN = 25` tetap berlaku.

### 3. Titik start terlihat di Console

```
NetAcad Solver v1.3.7: start module { id: "node-button-5", title: "Module 5: …", order: [...] }
```

---

## v1.3.6 — "centang Yes" tidak pernah diklik, Submit tidak pernah ditekan

Gejala: semua soal kuis sudah terjawab, tinggal satu soal Yes/No yang **tidak**
tercentang, lalu Submit tidak pernah ditekan — walker menggantung di halaman
terakhir.

### 1. Soal Yes/No dicari secara GLOBAL

`solveYesNo()` memakai `document.querySelector('.img_question')`, jadi hanya
soal pertama di halaman yang diklik; soal kedua (dan seterusnya) tetap kosong.
Sekarang semuanya **per-host**:

| Bentuk DOM | Cara diklik |
|---|---|
| tombol player `.user_selects_yes` / `.user_selects_no` | diklik langsung di dalam host |
| radio/checkbox berlabel "Yes"/"No" | dicocokkan lewat TEKS, lalu input di-set native |
| label/div/tombol biasa (tanpa `<input>`) | diklik lewat teks yang dinormalisasi + penanda |
| `<img class="img_question">` dengan `alt` tertentu | host dicari lewat `alt` bila `body` soal pendek |

Kontrol yang sudah aktif (`is-selected`, `aria-pressed`, `checked`) tidak
diklik ulang, dan elemen yang diklik diberi `data-nac-selected="1"`.

### 2. Submit selalu dicoba setiap siklus

Dulu Submit hanya dicoba pada siklus yang **benar-benar mengklik** sesuatu:

```
siklus N   : soal terakhir ("Yes") diklik → Submit masih disabled → dilewati
siklus N+1 : tidak ada yang bisa diklik → blok Submit tidak pernah dijalankan
```

Halaman pun berhenti di soal terakhir. Sekarang Submit dicek setiap siklus
selama **semua host soal sudah terjawab** (`pending = 0`), dengan pengaman:

- cooldown `pace(1500)` dan kunci per pertanyaan → tidak dobel-klik;
- gate `pending` tetap aktif: selama ada soal kosong Submit ditahan (maks 30 s,
  lalu dipaksa) supaya skor tidak jadi 25;
- setelah Submit diklik, barulah panel feedback/Continue diproses.

### 3. `cyu-solver` memakai bank jawaban lebih dulu

Walker modul menjalankan `answerPass()`; sebelumnya lapisan pertama tidak
pernah menyentuh bank jawaban sehingga `genericOptionPass` memilih **opsi
pertama** (acak) — pada soal yes/no itu bisa "No" padahal jawabannya "Yes".
Sekarang `bankSolvePass()` berjalan paling awal, dan `isOptionSelected()`
mengenali penanda `data-nac-selected="1"` supaya opsi yang sudah dijawab tidak
ditimpa lapisan lain.

---

## v1.3.5 — kecepatan automasi diturunkan (agar aktivitas tercatat sistem)

Gejala: modul diklik semua, kuis dijawab, tapi progres NetAcad tetap 0% /
tidak tercatat — "saking cepatnya". Player mencatat `viewed`/xAPI dari interaksi
yang benar-benar terjadi di DOM; klik beruntun 60–250 ms tidak sempat ia proses.

### 1. Satu knob untuk semua jeda — `content/pacing.js`

Setiap `sleep`/`wait` di jalur automasi sekarang dihitung lewat `pace(ms)`.
Tidak ada lagi angka jeda yang tersebar dan tidak konsisten.

| Preset | Skala | `pace(500)` | Kapan dipakai |
|---|---|---|---|
| **`slow`** (default) | **2.4×** | 1200 ms | aman: semua interaksi sempat dicatat |
| `normal` | 1.4× | 700 ms | lebih cepat, masih wajar |
| `fast` | 0.8× | 400 ms | hanya kalau sistem sudah terbukti menerima |

Nilai disimpan di `chrome.storage.local.paceSpeed` dan bisa diganti dari popup
(**Kecepatan automasi** → Lambat / Normal / Cepat). `pacing.js` mendengarkan
`chrome.storage.onChanged`, jadi tab yang sudah terbuka langsung ikut melambat —
tidak perlu reload ekstensi.

### 2. Yang ikut melambat

| Modul | Jeda yang sekarang ber-`pace()` |
|---|---|
| `module-walker-page.js` | seluruh `abortableSleep`: navigasi tab, scroll natural per 260 ms, buka/tutup panel, sapuan CYU & kuis |
| `module-walker-shell.js` | `abortableSleep` antar modul/bab: ekspansi modul, klik subbab, tunggu iframe |
| `answer-bank.js` | jeda antar klik opsi **240 ms**, anti-spam 700 ms, putaran ulang 300/250 ms |
| `cyu-solver.js` | seluruh `ctx.wait` + watchdog (`100–900 ms` → `240–2160 ms`) |
| `module-files.js` | `tap` modul-file (`TAP_SETTLE_MS` 650 ms) |
| `solve-all-engine.js` | seluruh polling Submit/next-question |
| `ai-auto-clicker.js` | jeda antar opsi jawaban AI |
| `content.js` | retry `setQuestionSections` |

### 3. Anggaran waktu ikut diskalakan

Karena jeda 2.4× lebih panjang, batas waktu tetap akan habis sebelum kuis
selesai. Sekarang anggaran juga dihitung lewat `pace()`:

- sapuan kuis: `pace(90 s)` bila bank berisi, `pace(25 s)` bila kosong;
- sapuan CYU: `pace(120 s)`.

Pada mode lambat artinya ~216 s kerja nyata — tanpa membuat walker terlihat
macet, karena timeout shell tetap berbasis **keheningan** 90 s dan heartbeat
`PAGE_WALK_PROGRESS` tiap 5 s terus dikirim.

### Kalau ingin lebih lambat lagi

Ubah `PACE_PRESETS` di `content/pacing.js` (mis. `slow: { scale: 3.5 }`) lalu
Reload ekstensi. Semua jalur ikut menyesuaikan.

---

## v1.3.4 — macet di halaman kuis (bank jawaban kosong)

Gejala: walker masuk kuis, "Question 1" tidak pernah terjawab, walker duduk di
halaman itu. Popup menulis **`bank: kosong`**.

### 1. Penangkap jawaban terlalu sempit

`page-hook.js` dulu hanya menangkap URL yang memuat `components.json`. Player
NetAcad yang lebih baru bisa menyajikan data komponen yang sama lewat endpoint
lain (`page.json`, `assessment.json`, atau `components.json?version=…`), sehingga
bank tetap kosong walau semuanya sehat.

Sekarang hook memeriksa **setiap respons JSON** dan mengenali bentuk datanya:

```
[{ _id, _items: [{ _shouldBeSelected | _isCorrect | _options[]._isCorrect }] }]
```

Bentuk terbungkus (`{components: […]}` / `{data:{components: […]}}`) juga
di-unwrap sebelum dikirim. `background.js` ikut mencakup `*.netacad.net` dan
query string pada filter `webRequest`-nya.

### 2. `ingest()` menerima bentuk terbungkus

`answer-bank.js` dulu menolak apa pun yang bukan array telanjang, jadi data dari
`page.json` terbuang. Sekarang dibuka sebelum diproses.

### 3. Walker tidak lagi mati di satu halaman

| Sebelum | Sekarang |
|---|---|
| Shell menunggu `PAGE_WALK_DONE` dengan timeout **tetap 240 s** | Heartbeat `PAGE_WALK_PROGRESS` tiap 5 s; timeout **90 s keheningan** — worker yang masih bekerja tidak diputus |
| Kuis tanpa data tetap disapu sampai menit-an | Bank kosong → sapuan kuis dibatasi **25 s** lalu halaman diserahkan |
| Tidak ada petunjuk di console | `warn('bank jawaban kosong — kuis tidak bisa dijawab …')` |

Sapuan kuis yang panjang tetap dapat 90 s kalau bank sudah berisi jawaban.

### Kalau masih macet

Buka Console dengan context **NetAcad Solver Hybrid** dan cari:

```
[AnswerBank] +N komponen (total M) · bank K dari <url>
```

- **tidak ada baris itu** → belum ada respons JSON yang bentuknya bank komponen
  di frame kuis; kirim isi tab Network (filter `json`) ke sini.
- **ada, tapi bank tetap 0** → komponen masuk tetapi kunci jawaban tidak terbaca;
  popup akan menampilkan `komponen tertangkap, kunci jawaban tidak terbaca`.

---

## Troubleshooting: "course force close sendiri"

Gejalanya: setelah ekstensi bekerja beberapa detik, modul/kuis tiba-tiba tertutup dan kembali ke
outline (atau tab-nya hilang). Itu **bukan** NetAcad yang menutup sesi — ada tiga jalur di dalam
ekstensi yang mencari tombol penutup di **seluruh halaman**, lalu mengkliknya:

| Jalur | Kode | Kenapa berbahaya |
|---|---|---|
| `dismissNotifications()` | `cyu-solver.js` | `[role="dialog"]` di seluruh document + regex `^(close\|continue\|ok\|…)$` → bisa mengenai tombol Close player |
| `dismissFeedbackModalIfPresent()` | `solve-all-engine.js` | pola yang sama |
| Hotgraphic close | `module-walker-page.js` | `.notify__close-btn` dicari **document-wide**, ikut menembus shadow root player |

Perbaikan yang sekarang berlaku:

1. **`content/click-guard.js`** — dimuat **paling awal** di `loader.js`. Menambal
   `HTMLElement.prototype.click` **dan** `EventTarget.prototype.dispatchEvent` (untuk
   `click`, `mousedown/mouseup`, `pointerdown/pointerup`) di isolated world. Setiap klik pada
   tombol berlabel `close/exit/leave/quit/back/return/logout/finish/end/reset/done` **dan** pada
   `<a href>` yang menuju `logout|signout|close|exit|leave` **ditolak**, kecuali elemen itu berada
   di dalam area notifikasi, feedback, toast, atau layar hasil assessment.
   Klik yang ditolak dicatat di console (`[ClickGuard] diblokir: …`) dan di `window.__NAC_BLOCKED`.
2. **`window.close()` dinetralkan** — di `page-hook.js` (MAIN world) dan di `click-guard.js`
   (isolated world), jadi halaman tidak bisa menutup tab-nya sendiri.
3. **Dialog yang berisi player dilewati** — `dismissNotifications()` dan
   `dismissFeedbackModalIfPresent()` sekarang `continue` bila dialog itu memuat
   `lib-assessment-player`, `assessment-player`, `page-view`, `article-view`, `app-root`, atau iframe.
4. **Hotgraphic close dibatasi** — hanya `.hotgraphic-popup__close` di dalam komponen dan
   `notify-view`/`.notify__popup`, tidak lagi seluruh document.

### Kalau masih menutup sendiri

Buka DevTools (F12) → Console, lalu cek:

```js
window.__NAC_BLOCKED        // 30 klik terakhir yang ditolak ClickGuard
NACClickGuard.blocked()     // sama, tapi selalu array baru
```

- **Ada entri baru** saat course menutup → penyebabnya klik, dan guard sudah mencegahnya.
  Kalau course tetap menutup padahal guard mencatat blokir, berarti penutupan datang dari
  sisi server/halaman, bukan dari ekstensi.
- **Tidak ada entri** → penyebabnya navigasi, bukan klik. Lihat tab Network: cari request
  terakhir sebelum halaman berganti. Matikan **Auto-Complete Module** dan ulangi; kalau
  berhenti, berarti walker yang memindahkan halaman (memang tugasnya — modul berikutnya).

---


```
content/click-guard.js  # pengaman global: tolak klik Close/Exit/Back + netralkan window.close()
content/page-hook.js    # MAIN-world hook: tangkap body components.json
content/answer-bank.js  # bank jawaban + 7 solver + siklus jawab→submit
tests/resolver.test.mjs # 11 unit test logika murni
tests/fixture.html      # uji DOM end-to-end di browser (10 PASS)
package.json            # hanya untuk `npm test` (diabaikan Chrome)
```
