/**
 * Uji wiring dialog "Submit My Assessment".
 *
 * Gejala yang dijaga: setelah semua soal dijawab, NetAcad menampilkan
 * "Are you sure you want to submit the quiz?" + checkbox
 * "Yes, confirm my submission." + tombol Submit. Urutannya WAJIB centang dulu,
 * baru Submit — kalau Submit ditekan lebih dulu, dialog tidak pernah tertutup
 * dan halaman menggantung.
 *
 * Jalankan: node --test tests/submit-confirm.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(root, rel), 'utf8');

const bank = read('content/answer-bank.js');

test('answer-bank mengekspor findSubmitConfirm()', () => {
    assert.match(bank, /export function findSubmitConfirm\(\)/, 'findSubmitConfirm tidak diekspor');
    assert.ok(bank.includes('CONFIRM_BOX_TEXT'), 'pola teks kotak konfirmasi tidak ada');
    assert.ok(bank.includes('SUBMIT_DIALOG_TEXT'), 'pola teks dialog submit tidak ada');
});

test('kotak konfirmasi dicari per TEKS, bukan index', () => {
    const fn = bank.slice(bank.indexOf('function findConfirmControl'), bank.indexOf('export function findSubmitConfirm'));
    assert.ok(fn.includes('controlTextOf'), 'label kotak tidak dibaca dari teks');
    assert.ok(fn.includes('CONFIRM_BOX_TEXT.test'), 'teks label tidak dicocokkan');
    assert.ok(fn.includes('role="checkbox"'), 'role=checkbox tidak didukung');
});

test('Submit hanya diklik setelah kotak tercentang', () => {
    const start = bank.indexOf('const dialog = findSubmitConfirm();');
    assert.ok(start > 0, 'autoCycle tidak memeriksa dialog submit');
    const block = bank.slice(start, start + 2200);
    const checkIdx = block.indexOf('if (dialog.target && !dialog.checked)');
    /* Submit sekarang lewat nacClick() (content/humanize.js) supaya punya
       jejak event pointer — tapi urutannya tetap: centang dulu, baru Submit. */
    const submitIdx = Math.max(
        block.indexOf('nacClick(dialog.submit)'),
        block.indexOf('dialog.submit.click()')
    );
    assert.ok(checkIdx > 0, 'cabang pencentangan tidak ada');
    assert.ok(submitIdx > checkIdx, 'Submit harus berada SETELAH cabang pencentangan');
    assert.ok(block.includes('return;                       // Submit diklik pada siklus berikutnya'),
        'setelah mencentang harus berhenti, tidak langsung Submit');
});

test('dialog tetap dilayani walau daftar soal sudah hilang', () => {
    assert.match(bank, /QAll\(QUIZ_SELECTOR\)\.length === 0 && !findSubmitConfirm\(\)\) return/,
        'guard awal memblokir dialog tanpa soal');
});

test('Submit di dalam dialog dicari dengan scope dialog (bukan seluruh halaman)', () => {
    const fn = bank.slice(bank.indexOf('export function findSubmitConfirm'), bank.indexOf('let blockedSubmitSince'));
    assert.ok(fn.includes('scopes: [el]'), 'pencarian Submit tidak dibatasi ke container dialog');
    assert.ok(fn.includes('allowSubmitAssessment: true'), 'label "Submit My Assessment" akan ditolak DANGER_TEXT');
});

test('klik Submit tidak di-spam (cooldown + batas percobaan)', () => {
    assert.ok(bank.includes('dialogSubmitCount'), 'tidak ada penghitung percobaan');
    assert.ok(bank.includes('dialogSubmitCount >= 8'), 'tidak ada batas percobaan');
    assert.ok(bank.includes('confirmBoxAttempts'), 'pencentangan tidak dibatasi');
});

test('NACBank menyediakan submitConfirm() + confirmSubmitBox()', () => {
    assert.ok(bank.includes('submitConfirm: () =>'), 'API submitConfirm tidak ada');
    assert.ok(bank.includes('confirmSubmitBox: () =>'), 'API confirmSubmitBox tidak ada');
});

test('cyu-solver menyerahkan dialog ke Answer Bank (tidak menekan Submit sendiri)', () => {
    const cyu = read('content/cyu-solver.js');
    const fn = cyu.slice(cyu.indexOf('async function confirmSubmitPrompt'));
    const guard = fn.indexOf('window.NACBank?.submitConfirm?.()');
    const click = fn.indexOf('domClick(button)');
    assert.ok(guard > 0, 'cyu-solver tidak memeriksa dialog Answer Bank');
    assert.ok(guard < click, 'guard harus SEBELUM tombol dialog diklik');
});

test('dialog hantu (checkbox yatim) tidak dianggap dialog', () => {
    assert.ok(bank.includes('function hasSubmitDialogAncestor'), 'tidak ada pemeriksaan wadah dialog');
    assert.ok(bank.includes('if (!hasSubmitDialogAncestor(box)) continue;'),
        'checkbox di luar dialog masih diterima');
    assert.ok(bank.includes('if (!container) return null;'),
        'dialog tanpa wadah masih dikembalikan (autoCycle berhenti tiap detik)');
    /* Fixture DOM-nya ada di tests/submit-confirm.html: checkbox yatim harus
       diabaikan, sementara dialog asli tetap terdeteksi dan Submit tetap 1×. */
    const html = read('tests/submit-confirm.html');
    assert.ok(html.includes('id="orphan-confirm-box"'), 'fixture checkbox yatim hilang');
    assert.ok(html.includes('checkbox yatim tanpa dialog → submitConfirm() null'),
        'fixture tidak menguji checkbox yatim');
});

test('diagnosa ikut merekam status dialog submit', () => {
    const diag = read('content/diag.js');
    assert.ok(diag.includes('submitDialog'), 'snapshot tidak memuat submitDialog');
    assert.ok(diag.includes('hasQuizDom && !hasDialog'), 'snapshot dialog-tanpa-soal akan ditolak');
});
