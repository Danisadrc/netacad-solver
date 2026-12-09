/**
 * Uji urutan walker: Auto-Complete Module harus MULAI dari modul yang sedang
 * dibuka di tab, lalu berputar ke modul berikutnya — bukan selalu modul #1.
 *
 * Jalankan: node --test tests/walk-order.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rotateFrom, firstPending, rotateToActive } from '../content/walk-order.js';

const mods = [
    { id: 'm1', title: 'Module 1' },
    { id: 'm2', title: 'Module 2' },
    { id: 'm3', title: 'Module 3' },
    { id: 'm4', title: 'Module 4' }
];

const ids = (list) => list.map((x) => x.id);

test('rotateFrom memulai dari modul yang sedang dibuka', () => {
    assert.deepEqual(ids(rotateFrom(mods, 'm3')), ['m3', 'm4', 'm1', 'm2']);
    assert.deepEqual(ids(rotateFrom(mods, 'm1')), ['m1', 'm2', 'm3', 'm4']);
    assert.deepEqual(ids(rotateFrom(mods, 'm4')), ['m4', 'm1', 'm2', 'm3']);
});

test('rotateFrom tidak mengubah apa pun bila modul tidak dikenal / kosong', () => {
    assert.deepEqual(ids(rotateFrom(mods, 'm9')), ['m1', 'm2', 'm3', 'm4']);
    assert.deepEqual(ids(rotateFrom(mods, null)), ['m1', 'm2', 'm3', 'm4']);
    assert.deepEqual(rotateFrom([], 'm1'), []);
});

test('rotateFrom tidak memodifikasi array input', () => {
    const copy = mods.slice();
    rotateFrom(copy, 'm3');
    assert.deepEqual(ids(copy), ['m1', 'm2', 'm3', 'm4']);
});

test('firstPending mengambil yang pertama masih perlu dikerjakan, urutan dihormati', () => {
    const ordered = rotateFrom(mods, 'm3');
    const visited = new Set(['m3']);                 // modul yang sedang dibuka sudah selesai
    const pending = firstPending(
        ordered,
        (m) => !visited.has(m.id) && m.percent < 100
    );
    assert.equal(pending?.id, undefined, 'percent belum ada → tidak ada yang pending');

    const withPercent = ordered.map((m, i) => ({ ...m, percent: i === 0 ? 100 : 0 }));
    const next = firstPending(withPercent, (m) => !visited.has(m.id) && m.percent < 100);
    assert.equal(next?.id, 'm4', 'lanjut ke modul SETELAH modul yang dibuka, bukan ke m1');
});

test('firstPending berputar kembali ke awal bila modul sesudahnya sudah selesai', () => {
    const ordered = rotateFrom(mods, 'm3').map((m) => ({ ...m, percent: 100 }));
    ordered[2].percent = 0;                       // m1 (di akhir daftar rotasi)
    ordered[3].percent = 0;                       // m2
    // m3 + m4 sudah selesai → walker berputar ke m1
    const done = new Set(['m3', 'm4']);
    const next = firstPending(ordered, (m) => !done.has(m.id) && m.percent < 100);
    assert.equal(next?.id, 'm1');
});

test('rotateToActive menjadikan bab aktif sebagai titik awal', () => {
    const chapters = [
        { id: 'c1' }, { id: 'c2' }, { id: 'c3' }, { id: 'c4' }
    ];
    assert.deepEqual(
        ids(rotateToActive(chapters, (c) => c.id === 'c3')),
        ['c3', 'c4', 'c1', 'c2']
    );
});

test('rotateToActive aman saat tidak ada bab aktif / array kosong', () => {
    const chapters = [{ id: 'c1' }, { id: 'c2' }];
    assert.deepEqual(ids(rotateToActive(chapters, () => false)), ['c1', 'c2']);
    assert.deepEqual(rotateToActive([], () => true), []);
    assert.doesNotThrow(() => rotateToActive(chapters, () => { throw new Error('boom'); }));
});
