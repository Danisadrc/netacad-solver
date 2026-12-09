# NetAcad Solver `v1.2.2`

> Chrome Extension (**Manifest V3**) untuk membantu mengerjakan kuis latihan modul hingga Checkpoint & Final Exam di **Cisco Networking Academy** (`*.netacad.com` & `*.netacad.net`).

Dibangun dengan **Vanilla JavaScript (ES Modules)**, HTML5, dan CSS3 tanpa framework maupun bundler, serta dioptimalkan untuk arsitektur **hybrid Light DOM + nested Shadow DOM** dan **dual-frame SPA** pada platform NetAcad terbaru.

> [!WARNING]
> **Status fitur — baca dulu sebelum memakai.**
> **Auto-Answer Check Your Understanding (CYU) masih BETA dan BELUM STABIL.** Fitur ini bisa berhenti di tengah kuis, melewati soal, atau meninggalkan kuis dalam keadaan setengah terjawab — terutama pada player NetAcad yang render-nya lambat atau memakai tipe soal non-pilihan-ganda. **Module Walker** juga masih BETA karena bergantung pada CYU. Native Solver, AI Assistant, Auto-Click, Solve All, dan Stealth Mode sudah stabil dipakai sehari-hari.
> Rincian masalah yang masih terbuka ada di [Status, Batasan & Troubleshooting](#status-batasan--troubleshooting).

| Fitur | Status | Catatan singkat |
| :--- | :--- | :--- |
| Native Solver (`components.json`) | ✅ **Stabil** | Sumber jawaban utama kuis latihan modul. |
| AI Assistant + Visual Extractor | ✅ **Stabil** | Butuh API Key; kualitas jawaban tergantung model. |
| Auto-Click jawaban AI (`letter-only`) | ✅ **Stabil** | Bergantung pada format balasan AI. |
| Solve All (auto-solve & advance) | 🟡 **Cukup stabil** | Bisa meleset pada halaman dengan banyak soal sekaligus. |
| Stealth Mode (`Alt + H`) | ✅ **Stabil** | — |
| Module Walker (auto-complete modul) | 🟠 **BETA** | Bergantung pada CYU dan xAPI NetAcad yang lambat. |
| **Auto-Answer CYU** | 🔴 **BELUM STABIL (BETA)** | Sering butuh pengawasan; lihat batasan di bawah. |

---

## Fitur Utama

### 1. Native Solver (Tanpa AI)
- Membaca kunci jawaban langsung dari file kurikulum `components.json` untuk kuis latihan modul (*Check Your Understanding*).
- Mendukung **7 tipe soal**: Pilihan Ganda (`basic`), Matching (`match`), Dropdown (`dropdownSelect`), Yes/No (`yesNo`), Open Text Input (`openTextInput`), Fill in the Blanks (`fillBlanks`), dan Table Dropdown (`tableDropdown`).
- Mendukung pemicu tombol **Solve** maupun shortcut **`Ctrl + Hover`** langsung pada opsi jawaban.

### 2. AI Assistant & Visual Extractor (Checkpoint / Final Exam)
- Aktif otomatis sebagai *fallback* pada soal yang tidak menyediakan `components.json` (seperti Checkpoint Exam & Final Exam).
- Mendukung **3 Provider AI**:
  - **OpenAI:** `gpt-4o`, `gpt-4o-mini`, `gpt-4-turbo`
  - **Google Gemini (endpoint dinamis):** `gemini-2.5-flash` *(Recommended)*, `gemini-2.5-pro`, `gemini-2.0-flash`
  - **DeepSeek:** `deepseek-chat`
- **4 Mode Jawaban AI:**
  - `letter-only` — Hanya huruf jawaban (mis. `A` atau `A, C`).
  - `brief` — Huruf + teks jawaban ringkas.
  - `hint` — Petunjuk tanpa langsung membocorkan jawaban.
  - `full-academic` — Jawaban lengkap beserta penjelasan konsep.
- **Floating AI Toaster** yang tampil di `window.top` (tidak terpotong iframe), bisa digeser (*drag & drop*), dan menyimpan posisi terakhir.
- **Tombol Copy** untuk menyalin teks soal, daftar opsi/kategori, URL gambar topologi, serta link `.pdf` ke clipboard.

### 3. Auto-Click Jawaban AI
- Saat *AI Answer Mode* diset ke **`letter-only`**, ekstensi otomatis mengklik pilihan jawaban (single maupun multiple choice) sesuai balasan AI.
- Kompatibel dengan struktur Adapt BEM di Light DOM maupun Shadow DOM, serta mencegah *uncheck* pada opsi yang sudah terpilih.

### 4. Solve All (Auto-Solve & Auto-Advance Loop)
- Satu klik dari popup untuk menjawab semua soal secara berurutan: **pilih jawaban → tunggu tombol Submit aktif → klik Submit → tutup modal feedback → lanjut ke soal berikutnya**.
- **Fast-Path Multi-Soal (Checkpoint / Final Exam):** Jika halaman menampilkan banyak soal sekaligus tanpa tombol Submit per soal, engine otomatis melewati polling Submit (`0ms`) dan tidak menunggu transisi halaman sehingga proses jauh lebih cepat.
- **Jeda Aman Adaptif:** `180ms` (Native vertikal), `300ms` (Native carousel), dan `700ms` (AI Mode / Checkpoint / Final Exam).
- **Safety Guards:** Tombol dinamis **Stop Solving** + indikator progres real-time di popup, pengaman anti-infinite loop, serta pemblokiran ketat tombol terlarang (`Reset`, `Retry`, `Show Answer`, `Skip`, `Skip All`, pill `Q1`, `Finish Exam`, `Submit Final Exam`, `Submit Assessment`, `Submit All`, `End Exam`, `Complete Exam`, `Turn In`).

### 5. Auto-Complete Module (Module Walker) — 🟠 *BETA*
- Menelusuri halaman modul satu per satu secara otomatis, menjalankan solver di tiap halaman, lalu lanjut ke halaman berikutnya.
- **Tab Step 1/2/3 (`tabs__nav-item-btn-inner`) diklik otomatis** sampai semua step `is-visited` — termasuk saat komponen tabs sudah ditandai complete.
- **Lab / Activity cukup di-*tap*, bukan diunduh:** setiap blok Lab, Packet Tracer, atau Activity yang belum `is-complete` diaktifkan kontrol peluncurannya (klik), jadi LMS tetap mengirim *launch*/xAPI dan modul mencapai 100%. Link **file** (`*.pdf`, `*.pka`, `download`) dibatalkan lewat `preventDefault` sehingga tidak ada unduhan; link **lab player** yang memang `target="_blank"` dibiarkan terbuka di tabnya sendiri seperti klik manual, tanpa memindahkan halaman modul yang sedang ditelusuri.
- Bisa dihentikan kapan saja lewat tombol **Stop Module Walker** atau `Esc`.

### 6. Auto-Answer Check Your Understanding (CYU) — 🔴 *BELUM STABIL (BETA)*

> [!CAUTION]
> Fitur ini **belum stabil**. Jangan mengandalkannya untuk menuntaskan kuis tanpa diawasi: selalu cek hasilnya di halaman modul dan pastikan setiap blok CYU benar-benar `is-complete`. Kalau macet, matikan toggle **Auto-Answer CYU**, selesaikan kuis manual, lalu reload halaman.

- Setiap blok **Check Your Understanding** di dalam modul diselesaikan otomatis penuh: **klik Start/Resume → jawab semua soal → Submit/Check → tutup feedback → klik Continue/Close di layar hasil**.
- Sumber jawaban berlapis: **Native** (`components.json`) → **key `components.json` dicocokkan per opsi** → tombol **Solve** yang ter-inject → **AI** (`letter-only`, jika API Key tersedia) → **opsi generik** (radio / `role=radio` / baris `.mcq__item`) → *paksa state native* (`checked` + event `input`/`change`) sebagai upaya terakhir.
- **Opsi benar-benar terpilih.** Klik dilakukan berurutan pada **label → baris opsi → `input`**; kalau player mengabaikan semuanya, `checked` disetel lewat native setter dan event `change` dikirim, sehingga tombol Submit yang tadinya `disabled` aktif.
- **Setiap soal di-submit.** Tombol Submit/Check **ditunggu sampai aktif** (player baru mengaktifkannya setelah jawaban diterima), lalu diklik sekali per soal. Sebelumnya tombol yang masih `disabled` disaring keluar dari daftar kandidat, sehingga soal sudah terisi tapi tidak pernah terkirim.
- **Ritme jawab → submit → lanjut per soal.** Setelah submit, panel feedback ditutup (Continue/Next), lalu solver menunggu sampai **soal berikutnya benar-benar termuat** sebelum menjawab — identitas soal dihitung dari teks pertanyaan + label opsi, jadi panel feedback tidak dianggap "soal baru".
- **Deteksi tidak bergantung nama komponen:** kuis yang sudah terbuka tetap dikenali walau tidak ada judul "Check Your Understanding" dan tidak memakai `<mcq-view>` (fallback ke `lib-assessment-player` / `assessment-player` / grup radio).
- **Tidak menyerah sebelum soal render:** setelah Start, solver menunggu sampai 20 detik selama shell player masih terpasang; kalau Start sama sekali tidak bereaksi, penantian dipotong setelah 3 detik.
- **Watchdog setelah walk:** kuis yang baru muncul beberapa detik setelah Start diklik tetap dijawab (maks. 5 menit, jalan di semua frame lewat flag `chrome.storage`). Watchdog otomatis berhenti saat walker dimatikan.
- Tidak bergantung pada toggle **Solve & Copy Buttons**: CYU tetap dijawab walau tombol Solve tidak di-inject.
- **Loop guard:** hitungan percobaan disimpan per halaman (`sessionStorage`) dan hanya bertambah saat memang ada soal/hasil/tombol Start yang bisa dikerjakan. Setelah 3 percobaan gagal, CYU dilewati dan dicatat di console — walker tidak lagi berputar-putar di halaman yang sama.
- Bisa dimatikan lewat toggle **Auto-Answer CYU** di popup.

### 7. Mode Stealth / Panic Button (`Alt + H`)
- Menyembunyikan atau menampilkan seluruh tombol **Solve/Copy** dan kotak **AI Toast** secara instan di seluruh frame (baik LMS Shell React di luar maupun iframe `Course content` di dalam).
- Tetap menyapu dan menyembunyikan tombol baru secara otomatis saat berpindah bab di SPA (`<page-view>`).

---

## Shortcut Keyboard

| Shortcut | Fungsi |
| :--- | :--- |
| **`Alt + H`** | Toggle **Stealth Mode** (sembunyikan/tampilkan seluruh UI ekstensi & hentikan Solve All) |
| **`Esc`** | Hentikan loop **Solve All** / **Module Walker** secara darurat |
| **`Ctrl + Hover`** | Isi otomatis jawaban pada kuis modul (Native Mode) |

---

## Cara Instalasi (Load Unpacked)

1. Clone repository ini atau download sebagai ZIP lalu ekstrak:
   ```bash
   git clone https://github.com/Danisadrc/netacad-solver.git
   ```
2. Buka browser berbasis Chromium (Chrome, Edge, Brave, Opera), lalu buka alamat:
   ```text
   chrome://extensions
   ```
3. Aktifkan **Developer mode** di pojok kanan atas.
4. Klik **Load unpacked**, lalu pilih folder repository hasil clone/ekstrak.
5. Pin ekstensi **NetAcad Solver** di toolbar browser dan buka (atau *refresh*) halaman kursus NetAcad.

---

## Cara Penggunaan

1. **Kuis Latihan Modul (Native Mode):**
   - Buka popup ekstensi, pastikan **Solve & Copy Buttons** aktif dan **AI Mode** mati.
   - Klik tombol **Solve** di soal, gunakan `Ctrl + Hover`, atau klik **Solve All** di popup.
   - **Auto-Complete Module** sekarang juga menjawab **Check Your Understanding** secara otomatis (toggle **Auto-Answer CYU**, aktif secara bawaan) — ⚠️ fitur ini **masih BETA / belum stabil**, awasi hasilnya dan cek apakah tiap blok CYU sudah `is-complete`.
2. **Checkpoint / Final Exam (AI Mode):**
   - Buka popup → klik ikon **Settings (⚙)** → pilih **AI Provider**, **Model**, masukkan **API Key**, lalu atur **AI Answer Mode** (pilih **`letter-only`** agar fitur *Auto-Click* aktif).
   - Klik **Save Settings**, nyalakan **AI Mode**, lalu klik **Solve** atau **Solve All**.

> **Catatan Privasi:** API Key hanya disimpan secara lokal di browser (`chrome.storage.local`) dan dikirim langsung ke endpoint provider AI pilihan Anda tanpa server perantara.

---

## Status, Batasan & Troubleshooting

### Yang masih belum stabil (CYU & Module Walker)

| # | Masalah | Penyebab / gejala | Dampak |
| :--- | :--- | :--- | :--- |
| 1 | Kuis berhenti di tengah jalan | Player butuh **> 3 detik** mengaktifkan Submit, solver lanjut ke pass berikutnya | Sisa soal tidak ter-submit |
| 2 | Soal terlewati (carousel) | Tombol `Next` muncul sebelum soal berikutnya ter-mount | 1 soal tidak terjawab |
| 3 | Hanya kuis pertama tuntas | Halaman memuat **beberapa blok CYU** sekaligus | Blok lain tetap kosong |
| 4 | Tipe soal khusus tidak terisi | `matching`, `dropdownSelect`, `tableDropdown`, `fillBlanks` dengan markup tak dikenal | Submit tetap `disabled` |
| 5 | Kuis tidak terdeteksi sama sekali | CYU di-**cross-origin iframe** atau player versi baru | Tidak ada jawaban otomatis |
| 6 | Kuis dilewati setelah 3 kali | *Attempt registry* (`sessionStorage`) mengarantina scope yang gagal | Halaman itu dilewati sampai reload |
| 7 | Walker berhenti sebelum halaman terakhir | xAPI NetAcad lambat menandai `is-complete`, atau timeout per halaman (240 detik) habis | Modul tidak 100% |

### Kalau CYU macet — langkah cepat

1. **Reload halaman modul** (`F5`). Registry percobaan disimpan per halaman, jadi reload memberi jatah 3 percobaan baru.
2. Pastikan ekstensi sudah **di-reload di `chrome://extensions`** setelah update — content script lama masih memakai kode versi sebelumnya.
3. Buka **DevTools → Console** dan cari log berawalan `NetAcad Solver v1.2.2:`.
4. Kalau ada baris `CYU diagnostics {...}`, itu dump kondisi saat macet: lihat `submitButtons` (apakah `(disabled)`), `openQuestions`, `resultsVisible`, `feedback`, dan `optionCount`.
5. Untuk sementara: matikan toggle **Auto-Answer CYU**, jawab kuis manual, lalu nyalakan lagi untuk halaman berikutnya.
6. Kalau walker yang macet, tekan **`Esc`** (atau tombol **Stop Module Walker**) lalu jalankan ulang dari halaman itu.

### Yang *tidak* akan dilakukan solver (sengaja)

- Tidak pernah mengklik `Reset`, `Retry`, `Show Answer`, `Skip`, `Skip All`, `Finish Exam`, `Submit Final Exam`, `Submit Assessment`, `Submit All`, `End Exam`, `Complete Exam`, `Turn In`.
- Tidak menyentuh **Checkpoint Exam**, **Final Exam**, **Practice Final**, maupun **Packet Tracer Assessment** lewat jalur CYU (dilewati berdasarkan judul halaman).
- Tidak meng-unduh file lab (`*.pdf`, `*.pka`) — hanya men-*tap* kontrol peluncurannya.

### Melaporkan bug CYU

Sertakan: versi ekstensi (dari popup), URL halaman modul, isi baris `CYU diagnostics` dari Console, dan tipe soal yang gagal (pilihan ganda / matching / dropdown / isian).

---

## Struktur Proyek

```text
├── manifest.json                 # Konfigurasi Manifest V3 (v1.2.2)
├── background/
│   └── background.js             # Service Worker: client API AI & interceptor components.json
├── content/
│   ├── loader.js                 # Bootstrapper dynamic ES Module (all_frames: true)
│   ├── domHelper.js              # Traversal hybrid Light DOM, nested Shadow DOM & iframe
│   ├── content.js                # Native Solver berbasis components.json (7 tipe soal)
│   ├── ui-manager.js             # Injeksi tombol Solve & Copy untuk soal native
│   ├── visual-extractor.js       # Scraper visual untuk Checkpoint & Final Exam
│   ├── ai-auto-clicker.js        # Auto-click jawaban AI pada mode letter-only
│   ├── ai-toaster.js             # Jendela toast mengambang (draggable) di window.top
│   ├── stealth-manager.js        # Pengelola Stealth Mode (Alt + H) lintas frame
│   ├── solve-all-engine.js       # Engine Auto-Solve & Auto-Advance Loop + fast-path
│   ├── cyu-solver.js             # Auto-jawab Check Your Understanding (BETA — start → jawab → submit → tutup hasil)
│   ├── module-files.js           # Tap kontrol Lab/Activity di halaman (tanpa unduh)
│   ├── module-walker-shell.js    # Orchestrator Auto-Complete Module di LMS shell
│   └── module-walker-page.js     # Penelusuran halaman modul (page walker)
├── popup/
│   ├── popup.html                # UI Popup & Modal Settings
│   ├── popup.js                  # Logika kontrol, sinkronisasi storage & messaging
│   └── popup.css                 # Styling dark glassmorphism
└── icons/
    ├── icon16.png                # Ikon toolbar (16x16)
    ├── icon48.png                # Ikon halaman ekstensi & header popup (48x48)
    └── icon128.png               # Ikon utama ekstensi (128x128)
```

---

## Credits & Acknowledgements

Proyek ini merupakan hasil modifikasi dan pengembangan lebih lanjut (*fork/remix*) dari:


- **[NetAcad Genius](https://ko-fi.com/adam_walker)** (`v1.5.0`) — Basis kode utama (*Native Solver*, *AI Assistant*, *Visual Extractor*, *Floating AI Toaster*, dan antarmuka *Popup*). Terima kasih kepada pembuat aslinya (**Adam Walker**).
- **MeowCad** — Basis arsitektur *native solver* awal berbasis `components.json` dan traversal Shadow DOM (`meowcad-*`) yang menjadi fondasi deteksi kuis modul.

### Perubahan pada Versi Ini (NetAcad Solver)
- Rebranding penuh menjadi **NetAcad Solver** dengan versi `1.2.2` dan ikon baru.
- **Catatan status:** Native Solver, AI Assistant, Auto-Click, Solve All, dan Stealth Mode sudah stabil. **Auto-Answer CYU dan Module Walker masih BETA** dan bisa berhenti di tengah kuis (lihat [Status, Batasan & Troubleshooting](#status-batasan--troubleshooting)).
- **Logika solver & Module Walker tetap sama dengan versi asli**, dengan satu perbaikan khusus: tab Step 1/2/3 (`tabs__nav-item-btn-inner`) sekarang diklik otomatis sampai semua step `is-visited`.
- **Fix v1.0.4:** klik tab diarahkan ke label `.tabs__nav-item-btn-inner` (bukan hanya `<button>`), menunggu `is-visited` benar-benar muncul, dan mengulang lintas render Lit sampai semua step beres.
- **v1.0.5:** menambah log diagnostik (`NetAcad Solver v1.0.5: ...`) untuk memastikan page walker termuat dan tab Step 1/2/3 terdeteksi, serta mencegah content script login iframe (`auth.netacad.com`) mencoba fetch `components.json` (CORS noise).
- **v1.0.6:** walker tidak lagi wajib menemukan `<app-root>`/`<page-view>` sebelum menyapu tab, dan tetap menyapu tab Step 1/2/3 walau struktur halaman baru tidak punya `page-view`. Log rinci ditambahkan untuk menunjukkan frame, target walk, jumlah tab, dan hasil tiap klik.
- **v1.0.7:** log diagnostik di shell (start, outline, target modul, daftar bab, klik bab, kirim/terima `WALK_CURRENT_PAGE`, timeout) untuk memastikan Auto-Complete benar-benar berjalan sebelum page walker dipanggil.
- **v1.0.8:** page walker tidak pernah lagi berjalan di top frame LMS (penyebab walker mengklik tab *Course Outline/Resources*), dan tab hanya dideteksi dari kelas `.tabs__nav-item-btn` / `.js-tabs-nav-item-btn-click` agar tab shell tidak tersentuh.
- **v1.0.9:** label tab ditampilkan sebagai teks (bukan array yang terlipat), progres tiap pass tab dicatat, dan durasi natural scroll dilaporkan agar titik macet terlihat jelas.
- **v1.1.0:** tab Step 1/2/3 disapu lebih dulu sebelum natural scroll (scroll dibatasi 20 detik), lalu disapu ulang setelah scroll, supaya tab tidak pernah terlewat hanya karena halaman sangat panjang atau shell timeout.
- **v1.1.1:** tab diklik ulang walau sudah `is-visited` (flag lama bisa nyangkut), status sukses dicek dari `isSelected`/`aria-selected`, dan isi panel tiap tab diselesaikan sebelum pindah step.
- **v1.1.2:** klik tombol Start pada Check Your Understanding sebelum mencari jawaban, dan buka link lab/Packet Tracer yang membuka tab baru di akhir walk (maks. 5 link per halaman).
- **v1.1.3:** panel tab aktif dipilih dengan benar (tidak lagi menyelesaikan seluruh panel berulang kali), tombol Start dicari berdasarkan teks pada semua button/role=button, timeout page walk dinaikkan ke 180 detik, dan polling sidebar ke 6 detik.
- **v1.2.0 (CYU auto-answer):** menambah `content/cyu-solver.js` yang menuntaskan siklus **Check Your Understanding** end-to-end: deteksi blok CYU, klik **Start/Resume**, jawab semua soal (native `components.json` → tombol Solve ter-inject → AI `letter-only` → blind fallback), klik **Submit/Check** per soal, tutup modal feedback, lalu klik **Continue/Close/Return** di layar hasil hingga blok benar-benar `is-complete`. Ditambah **attempt registry** per halaman (`sessionStorage`, maks. 3 percobaan) sehingga CYU yang gagal tidak lagi membuat walker scroll berulang-ulang di halaman yang sama; klik tombol **Start** di luar blok CYU sekarang diabaikan; sweep kuis generik dilewati bila CYU tidak selesai; `window.netacadNativeQuestions` diperbaiki agar tetap sinkron (referensi array tidak lagi diganti saat re-scan); toggle baru **Auto-Answer CYU** di popup.
- **v1.2.0 (lab + quiz lanjutan):**
  - **Modul lab sekarang benar-benar terbuka filenya.** *(Diganti di v1.2.2: file tidak lagi dimuat di tab background karena Chrome mengunduhnya — sekarang cukup di-tap di halaman.)* `content/module-files.js` mengumpulkan link file pada blok **Lab / Packet Tracer / Activity** (PDF diprioritaskan), mengklik link-nya tanpa memindahkan tab modul (`preventDefault`), lalu meminta service worker membuka file aslinya di **tab background** yang ditutup kembali setelah ±9 detik. Handler `OPEN_BACKGROUND_TAB` ditambahkan di `background.js`.
  - **Kuis yang cuma "terbuka" sekarang dijawab.** Deteksi scope diperluas (fallback ke `lib-assessment-player` / `assessment-player` dan grup radio walau tanpa judul CYU / `<mcq-view>`), matching `components.json` dicocokkan langsung per teks opsi, ditambah pass **opsi generik** (radio / `role=radio` / label Adapt), batas pass dinaikkan ke 30, dan layar hasil dicari juga di level `document` supaya bisa ditutup.
  - **Watchdog CYU** berjalan di semua frame selama 5 menit setelah walk (flag `chrome.storage.local.cyuArmedUntil`, dipulihkan `loader.js`), jadi kuis yang muncul terlambat atau di dalam iframe tetap dijawab.
  - `isInsideScope` kini menembus batas iframe, `meowcad-solve` dikirim `composed`, dan waktu tunggu xAPI setelah membuka file lab dinaikkan ke 2 detik.
- **v1.2.1 (kuis benar-benar dipilih & di-submit):**
  - **Pemilihan opsi dipaksa lewat event native.** Banyak player NetAcad/Adapt hanya mendengarkan `change` pada `input`-nya; klik pada `label` (apalagi yang tidak punya `for=` atau berada di shadow root lain) tidak pernah sampai ke handler-nya, jadi tombol Submit tetap `disabled` dan kuis seolah "tidak memilih". Sekarang `selectOptionGroup()` mencoba **label → baris opsi → `input`**, lalu menyetel `checked` lewat *native setter* dan mengirim `input` + `change` (`bubbles` + `composed`) sebagai upaya terakhir.
  - **Submit bisa diklik ulang per soal.** Sebelumnya tombol Submit yang sudah pernah diklik dikunci permanen (`WeakSet`), sehingga soal ke-2 dan seterusnya tidak pernah di-submit. Sekarang memakai `WeakMap` + jeda 1,5 detik dan satu submit per pass, jadi ritme **jawab → submit → lanjut** berjalan untuk setiap soal.
  - **Layar feedback ditutup.** Setelah Submit, tombol **Continue/Next** pada panel feedback (baik di dalam maupun di samping host soal) diklik otomatis supaya soal berikutnya benar-benar dimuat.
  - **Tidak menyerah sebelum soal muncul.** Setelah Start diklik, solver menunggu hingga **20 detik** selama shell player masih terpasang (dulu hanya 5 detik, sehingga artikel sudah ditandai `is-complete` saat soal belum sempat render dan kuis dilewati selamanya). Jika klik Start tidak memunculkan apa pun, penantian dipotong setelah 3 detik.
  - **Attempt registry hanya memakan jatah saat ada yang bisa dikerjakan.** Scope yang masih loading (belum ada soal, hasil, player, atau tombol Start) *defer* tanpa menambah hitungan, dan scope yang sudah selesai dicatat di `finishedScopes` agar tidak dibuka ulang. Ini menghilangkan kuarantina dini sekaligus loop buka-jawab berulang.
  - Deteksi "selesai" tidak lagi berhenti di `article-view.is-complete` (NetAcad menandainya begitu assessment **dilihat**): selama masih ada soal atau layar hasil, soal tetap dijawab. Diagnostik `CYU diagnostics` menampilkan jumlah opsi, kelas opsi, dan daftar tombol saat kuis macet.
- **v1.2.2 (lab cukup di-tap & submit benar-benar per soal):**
  - **Lab tidak lagi diunduh.** `content/module-files.js` ditulis ulang: tidak ada lagi `chrome.tabs.create` / `OPEN_BACKGROUND_TAB` (handler-nya dihapus dari `background.js`) yang dulu memuat URL file sehingga Chrome mengunduh PDF/PKA. Sekarang blok **Lab / Packet Tracer / Activity** yang belum `is-complete` dicari kontrol peluncurannya (link file, link ber-`download`, tombol Open/Launch), lalu di-**tap** dengan `preventDefault` pada fase *capture* untuk link file — handler LMS + statement xAPI tetap jalan, tetapi tidak ada unduhan. Link lab player yang `target="_blank"` (bukan file) dibiarkan terbuka di tabnya sendiri seperti klik manual.
  - **`openLabLinks()` (Ctrl/Cmd-click) dihapus** dari page walker. Fungsi itu membuka tab untuk semua link `target="_blank"` (termasuk file) sehingga memicu unduhan dan membuat tab walker kehilangan fokus.
  - **Submit tidak lagi disaring saat `disabled`.** `findSubmitButtons()` tetap mengumpulkan tombol Submit/Check yang belum aktif, lalu `waitForSubmitButton()` melakukan polling sampai player mengaktifkannya (maks. 3 detik) sebelum mengklik. Inilah penyebab utama "soal terisi tapi tidak pernah ter-submit": tombol yang masih `disabled` dulu dibuang dari kandidat, jadi solver tidak pernah menunggu dan langsung menyerah.
  - **Satu submit per soal, dengan identitas soal yang stabil.** `questionKey()` dibangun dari teks pertanyaan + label opsi (bukan seluruh isi host), sehingga panel feedback tidak dikira soal baru. `submitCounts` + `lastSubmittedKey` mencegah submit ganda, tetapi tetap mengizinkan **satu retry** bila klik pertama diabaikan player (tidak ada feedback yang muncul).
  - **Menunggu soal berikutnya benar-benar termuat.** `advanceAfterSubmit()` menutup feedback (Continue di dalam host → panel feedback → footer), lalu mem-polling sampai `questionKey()` berubah atau layar hasil muncul (maks. 4,5 detik). Tombol `Next` footer hanya diklik sekali supaya soal berikutnya tidak terlewat pada kuis carousel.
  - **Kuis yang belum pernah dibuka tidak lagi dilewati.** `article-view.is-complete` dipasang NetAcad begitu assessment **dilihat**, jadi scope dengan tombol **Start/Resume** yang masih menunggu dianggap *belum* selesai (`isScopeDone()`). Sebelumnya `isScopeFinished()` membuat kuis yang belum di-Start langsung dianggap selesai dan tidak pernah dijawab.
  - **Nudge event native.** Bila Submit masih `disabled` padahal opsi sudah terpilih, `input`/`change` dikirim ulang ke input yang `checked` agar state internal player ikut sinkron.
  - **Dialog konfirmasi submit** ("Are you sure…?") ikut dijawab (`confirmSubmitPrompt`), dan tombol `Reset`/`Retry`/`Show Answer`/`Submit Final Exam` tetap diblokir oleh daftar larangan.
  - Diagnostik `CYU diagnostics` kini menampilkan `question`, `submitButtons` (termasuk status `disabled`), dan `feedback`; budget satu sweep CYU dinaikkan ke **120 detik** dan timeout page walk ke **240 detik**.
  - **Status jujur:** perbaikan di atas membuat *submit per soal* berjalan pada player standar (diuji dengan 6 skenario DOM sintetis), tetapi **CYU tetap BETA** — tipe soal khusus, kuis ganda dalam satu halaman, player yang sangat lambat, dan iframe cross-origin masih bisa membuat kuis berhenti di tengah. Selalu cek hasilnya manual.
- Menghapus pembukaan otomatis situs pihak ketiga saat pertama kali ekstensi di-install.
- Mempertahankan seluruh fitur inti: Native Solver, AI fallback, Auto-Click, Solve All, Module Walker, dan Stealth Mode.

---

## Pembaruan hybrid (v1.6.0)

Cabang `feat/hybrid-v1.6.0` memuat perbaikan untuk player NetAcad terbaru. Ringkasnya:

- **Answer Bank berbasis teks** — kunci jawaban dari `components.json` dicocokkan lewat teks opsi (bukan index), jadi tetap benar walau urutan opsi diacak per siswa (`content/page-hook.js`, `content/answer-bank.js`).
- **Human presence** — klik/scroll/fokus dikirim berpola manusia, ditambah `nudgeProgress()` dan `refreshModuleProgress()`, supaya progres modul benar-benar tercatat.
- **Anti-loop** — anggaran 3 percobaan per soal, cooldown Submit, dan checkbox konfirmasi yatim tidak lagi dianggap dialog (`dialogAncestorOf()`).
- **Hentikan benar-benar berhenti** — watchdog CYU di-disarm dan tidak di-arm ulang setelah abort.
- **Satu tombol Mulai/Hentikan**, **pacing** 3 preset, **diagnostik multi-frame**, serta **9 unit test + 6 harness DOM** (`npm test`).

Detail lengkap — cara pasang, pengaturan, diagnostik, troubleshooting, dan batasan: [`docs/HYBRID.md`](docs/HYBRID.md).

---

## Disclaimer

Proyek ini dibuat untuk tujuan pembelajaran, eksplorasi arsitektur Web Components/Chrome Extension (Manifest V3), dan penggunaan pribadi. Segala risiko penggunaan sepenuhnya menjadi tanggung jawab pengguna.
