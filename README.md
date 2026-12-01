# NetAcad Solver `v1.1.3`

> Chrome Extension (**Manifest V3**) untuk membantu mengerjakan kuis latihan modul hingga Checkpoint & Final Exam di **Cisco Networking Academy** (`*.netacad.com` & `*.netacad.net`).

Dibangun dengan **Vanilla JavaScript (ES Modules)**, HTML5, dan CSS3 tanpa framework maupun bundler, serta dioptimalkan untuk arsitektur **hybrid Light DOM + nested Shadow DOM** dan **dual-frame SPA** pada platform NetAcad terbaru.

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

### 5. Auto-Complete Module (Module Walker)
- Menelusuri halaman modul satu per satu secara otomatis, menjalankan solver di tiap halaman, lalu lanjut ke halaman berikutnya.
- **Tab Step 1/2/3 (`tabs__nav-item-btn-inner`) diklik otomatis** sampai semua step `is-visited` — termasuk saat komponen tabs sudah ditandai complete.
- Bisa dihentikan kapan saja lewat tombol **Stop Module Walker** atau `Esc`.

### 6. Mode Stealth / Panic Button (`Alt + H`)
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
2. **Checkpoint / Final Exam (AI Mode):**
   - Buka popup → klik ikon **Settings (⚙)** → pilih **AI Provider**, **Model**, masukkan **API Key**, lalu atur **AI Answer Mode** (pilih **`letter-only`** agar fitur *Auto-Click* aktif).
   - Klik **Save Settings**, nyalakan **AI Mode**, lalu klik **Solve** atau **Solve All**.

> **Catatan Privasi:** API Key hanya disimpan secara lokal di browser (`chrome.storage.local`) dan dikirim langsung ke endpoint provider AI pilihan Anda tanpa server perantara.

---

## Struktur Proyek

```text
├── manifest.json                 # Konfigurasi Manifest V3 (v1.1.3)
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
- Rebranding penuh menjadi **NetAcad Solver** dengan versi `1.1.3` dan ikon baru.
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
- Menghapus pembukaan otomatis situs pihak ketiga saat pertama kali ekstensi di-install.
- Mempertahankan seluruh fitur inti: Native Solver, AI fallback, Auto-Click, Solve All, Module Walker, dan Stealth Mode.

---

## Disclaimer

Proyek ini dibuat untuk tujuan pembelajaran, eksplorasi arsitektur Web Components/Chrome Extension (Manifest V3), dan penggunaan pribadi. Segala risiko penggunaan sepenuhnya menjadi tanggung jawab pengguna.
