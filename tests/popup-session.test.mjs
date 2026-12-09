/**
 * Uji popup "satu tombol" + aura.
 *
 * Permintaan: UI bersih, HANYA satu tombol Mulai/Hentikan, dengan aura megah
 * misterius sebelum & sesudah diklik. Semua kontrol lain pindah ke modal
 * Pengaturan. Tombol yang sama harus memilih mode otomatis: Module Walker
 * kalau halaman punya Course Outline, Solve All kalau halaman kuis tunggal.
 *
 * Jalankan: node --test tests/popup-session.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(root, rel), 'utf8');

const html = read('popup/popup.html');
const js = read('popup/popup.js');
const css = read('popup/popup.css');

test('popup.html hanya punya SATU tombol aksi (btn-session)', () => {
    assert.equal((html.match(/id="btn-session"/g) || []).length, 1, '#btn-session harus tepat satu');
    for (const dead of ['btn-solve-all', 'btn-walk-module', 'solve-all-progress', 'walker-progress']) {
        assert.ok(!html.includes(`id="${dead}"`), `tombol lama #${dead} masih ada di HTML`);
    }
    assert.ok(html.includes('id="btn-session-label"'), 'label tombol tidak ada');
    assert.ok(html.includes('id="btn-session-sub"'), 'sub-label tombol tidak ada');
    assert.ok(html.includes('id="session-status"'), 'status sesi tidak ada');
    assert.ok(html.includes('id="session-meta"'), 'meta sesi tidak ada');
});

test('aura: cincin, halo, inti, dan keadaan aktif ada di CSS', () => {
    for (const cls of ['aura-btn', 'aura-ring', 'aura-halo', 'aura-core', 'aura-label', 'aura-sub']) {
        assert.ok(html.includes(cls), `HTML tidak memakai .${cls}`);
        assert.ok(css.includes(`.${cls}`), `CSS tidak mendefinisikan .${cls}`);
    }
    assert.ok(css.includes('.aura-btn.active'), 'tidak ada gaya "sesudah diklik"');
    assert.ok(css.includes('@keyframes aura-spin'), 'aura tidak berputar');
    assert.ok(css.includes('@keyframes aura-breathe'), 'aura tidak bernapas');
    assert.ok(css.includes('prefers-reduced-motion'), 'tidak ada pengaman reduced-motion');
});

test('semua kontrol lama pindah ke modal Pengaturan', () => {
    assert.ok(html.includes('id="settings-modal"'), 'modal pengaturan tidak ada');
    for (const id of ['toggle-auto-solve', 'toggle-ai', 'toggle-cyu', 'toggle-bank', 'select-pace']) {
        assert.ok(html.includes(`id="${id}"`), `#${id} hilang dari modal`);
    }
    assert.ok(html.includes('id="btn-diag"'), 'tombol diagnosa tidak ada di modal');
    assert.ok(html.includes('id="select-provider"'), 'pengaturan AI tidak ada di modal');
});

test('pilihan kecepatan memakai nilai yang dikenal pacing.js', () => {
    const values = [...html.matchAll(/<option value="(slow|normal|fast|cepat)">/g)].map((m) => m[1]);
    assert.ok(values.includes('slow') && values.includes('normal') && values.includes('fast'),
        `nilai select-pace tidak cocok: ${values.join(',')}`);
    assert.ok(!values.includes('cepat'), 'nilai "cepat" tidak dikenal pacing.js');
});

test('popup.js memasang handler pada tombol tunggal, bukan tombol lama', () => {
    assert.ok(js.includes("getElementById('btn-session')"), 'popup.js tidak mengambil #btn-session');
    assert.ok(js.includes("btnSession?.addEventListener('click'"), 'handler klik belum dipasang');
    assert.ok(!js.includes("btnSolveAll?.addEventListener('click'"), 'handler Solve All lama masih ada');
    assert.ok(!js.includes("btnWalkModule?.addEventListener('click'"), 'handler walker lama masih ada');
    assert.ok(js.includes('const startSession = async ()'), 'startSession tidak ada');
    assert.ok(js.includes('const stopSession = async ('), 'stopSession tidak ada');
});

test('Mulai: pilih walker kalau ada Course Outline, kalau tidak Solve All', () => {
    assert.ok(js.includes('info.hasOutline !== false'), 'cabang hasOutline tidak ada');
    assert.ok(js.includes("type: 'START_MODULE_WALKER'"), 'START_MODULE_WALKER tidak dikirim');
    assert.ok(js.includes("type: 'SOLVE_ALL_QUESTIONS'"), 'SOLVE_ALL_QUESTIONS tidak dikirim');
    assert.ok(js.includes('sendToActiveTab(message, 2000, useWalker ? { frameId: 0 } : {})'),
        'START_MODULE_WALKER harus ke frame atas (frameId: 0)');
    assert.ok(/const pingOnce = \(\) => sendToActiveTab\(\{ type: 'PING_NETACAD' \}, 1600, \{ frameId: 0 \}\)/.test(js),
        'PING tidak dibatasi ke frame atas');
});

test('Mulai menyalakan presence, Hentikan mematikan dan menghentikan kedua mode', () => {
    assert.ok(/humanPresence: true/.test(js), 'Mulai tidak menyalakan humanPresence');
    const stop = js.slice(js.indexOf('const stopSession = async ('), js.indexOf('const startSession = async ('));
    assert.ok(stop.includes('humanPresence: false'), 'Hentikan tidak mematikan humanPresence');
    assert.ok(stop.includes("type: 'STOP_MODULE_WALKER'"), 'STOP_MODULE_WALKER tidak dikirim');
    assert.ok(stop.includes("type: 'STOP_SOLVE_ALL'"), 'STOP_SOLVE_ALL tidak dikirim');
    assert.ok(stop.includes('isWalkingModule: false') && stop.includes('isSolvingAll: false'),
        'status sesi tidak dibersihkan');
});

test('renderSession menampilkan Mulai/Hentikan + keadaan aura', () => {
    assert.ok(js.includes('const renderSession = ()'), 'renderSession tidak ada');
    assert.ok(js.includes("btnSession.classList.toggle('active'"), 'kelas .active tidak dipasang');
    assert.ok(js.includes("'Hentikan'") && js.includes("'Mulai'"), 'label Mulai/Hentikan tidak berganti');
    assert.ok(js.includes('aria-pressed'), 'status aksesibilitas tombol tidak diperbarui');
});

test('versi 1.6.0 konsisten di seluruh paket', () => {
    const manifest = JSON.parse(read('manifest.json'));
    assert.equal(manifest.version, '1.6.0', 'manifest.json belum 1.6.0');
    assert.equal(JSON.parse(read('package.json')).version, '1.6.0', 'package.json belum 1.6.0');
    for (const rel of ['content/loader.js', 'content/module-files.js', 'content/module-walker-page.js', 'content/module-walker-shell.js']) {
        assert.ok(read(rel).includes("'1.6.0'"), `${rel} belum 1.6.0`);
    }
    assert.ok(html.includes('v1.6.0'), 'badge popup belum 1.6.0');
    assert.ok(read('tests/loader-smoke.html').includes("'1.6.0'"), 'stub loader-smoke belum 1.6.0');
});

test('manifest mendaftarkan humanize.js sebagai web accessible resource', () => {
    const manifest = JSON.parse(read('manifest.json'));
    const res = manifest.web_accessible_resources.flatMap((entry) => entry.resources);
    assert.ok(res.includes('content/humanize.js'), 'content/humanize.js tidak bisa dimuat loader');
    assert.ok(res.includes('content/diag.js'), 'content/diag.js hilang');
});
