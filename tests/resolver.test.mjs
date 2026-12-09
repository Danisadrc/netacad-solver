/**
 * Uji logika murni answer-bank: klasifikasi tipe soal + ekstraksi kunci jawaban.
 * Ini bagian yang berasal langsung dari hasil RE components.json.
 *
 * Jalankan: npm test   (atau: node --test tests/)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { classify, correctOf, questionKeyOf, normalizeText } from '../content/answer-bank.js';

test('normalizeText membuang tag & spasi berlebih', () => {
    assert.equal(normalizeText('<p>Halo   <b>dunia</b></p>'), 'Halo dunia');
    assert.equal(normalizeText('a\u00a0b'), 'a b');
});

test('basic: _shouldBeSelected menandai jawaban benar', () => {
    const comp = {
        _id: 'c1',
        body: 'Which protocol is connection oriented?',
        _items: [
            { text: 'UDP' },
            { text: 'TCP', _shouldBeSelected: true },
            { text: 'ICMP' }
        ]
    };
    assert.equal(classify(comp), 'basic');
    const r = correctOf(comp);
    assert.deepEqual(r.correctIndexes, [1]);
    assert.deepEqual(r.correctTexts, ['TCP']);
});

test('basic: multiple answer lewat _isCorrect', () => {
    const comp = {
        _id: 'c2',
        body: 'Select two valid subnet masks',
        _items: [
            { text: '255.255.255.0', _isCorrect: true },
            { text: '255.0.255.0' },
            { text: '255.255.0.0', _isCorrect: true }
        ]
    };
    const r = correctOf(comp);
    assert.deepEqual(r.correctIndexes, [0, 2]);
    assert.deepEqual(r.correctTexts, ['255.255.255.0', '255.255.0.0']);
});

test('basic: bentuk _options[0]._isCorrect (radio Adapt)', () => {
    const comp = {
        _id: 'c3',
        body: 'Q',
        _items: [
            { _options: [{ text: 'A' }] },
            { _options: [{ text: 'B', _isCorrect: true }] }
        ]
    };
    const r = correctOf(comp);
    assert.deepEqual(r.correctIndexes, [1]);
    assert.deepEqual(r.correctTexts, ['B']);
});

test('match: pasangan question -> answer', () => {
    const comp = {
        _id: 'c4',
        body: 'Match the layer to its PDU',
        _items: [
            { question: 'Transport', answer: 'Segment' },
            { question: 'Network', answer: 'Packet' }
        ]
    };
    assert.equal(classify(comp), 'match');
    const r = correctOf(comp);
    assert.deepEqual(r.pairs, [
        { from: 'Transport', to: 'Segment' },
        { from: 'Network', to: 'Packet' }
    ]);
});

test('matchingDropdown: index opsi benar per kategori', () => {
    const comp = {
        _id: 'c5',
        body: 'Choose the cable for each standard',
        _items: [
            { text: '1000BASE-T', _options: [{ text: 'Cat5e' }, { text: 'Cat6', _isCorrect: true }] },
            { text: '100BASE-FX', _options: [{ text: 'Fiber', _isCorrect: true }, { text: 'Coax' }] }
        ]
    };
    assert.equal(classify(comp), 'matchingDropdown');
    const r = correctOf(comp);
    assert.deepEqual(r.correctIndexes, [1, 0]);
    assert.deepEqual(r.correctTexts, ['Cat6', 'Fiber']);
});

test('yesNo: _shouldBeSelected menentukan tombol yes/no', () => {
    const comp = {
        _id: 'c6',
        body: 'True or false questions',
        _items: [
            { _graphic: { alt: 'img1', src: 'a.png' }, _shouldBeSelected: true },
            { _graphic: { alt: 'img2', src: 'b.png' }, _shouldBeSelected: false }
        ]
    };
    assert.equal(classify(comp), 'yesNo');
    const r = correctOf(comp);
    assert.deepEqual(r.correctIndexes, [1, 0]); // 1 = tombol YES, 0 = tombol NO
    /* Kata yang harus diklik ikut disimpan: tanpa ini soal yes/no tanpa gambar
       yang cocok tidak bisa dijawab lewat jalur teks (dan Submit tertahan). */
    assert.deepEqual(r.correctTexts, ['Yes', 'img1', 'No', 'img2']);
});

test('fillBlanks: ambil teks opsi yang _isCorrect', () => {
    const comp = {
        _id: 'c7',
        body: 'Complete the sentence',
        _items: [
            {
                preText: 'The <b>', postText: '</b> layer routes packets.',
                _options: [{ text: 'wrong' }, { text: 'network', _isCorrect: true }]
            }
        ]
    };
    assert.equal(classify(comp), 'fillBlanks');
    const r = correctOf(comp);
    assert.deepEqual(r.correctTexts, ['network']);
});

test('tableDropdown: jawaban per baris tabel', () => {
    const comp = {
        _id: 'c8',
        body: 'Drag the correct value into the table',
        _items: [
            { _options: [{ text: '10', _isCorrect: true }, { text: '20' }] },
            { _options: [{ text: '30' }, { text: '40', _isCorrect: true }] }
        ]
    };
    assert.equal(classify(comp), 'tableDropdown');
    const r = correctOf(comp);
    assert.deepEqual(r.correctTexts, ['10', '40']);
});

test('openText: position dipakai sebagai target drop', () => {
    const comp = {
        _id: 'c9',
        body: 'Drag the term into the box',
        _items: [
            { id: 'x1', _options: { text: 'encapsulation' }, position: [2] },
            { id: 'x2', _options: { text: 'decapsulation' }, position: [0] }
        ]
    };
    assert.equal(classify(comp), 'openText');
    const r = correctOf(comp);
    assert.deepEqual(r.correctIndexes, [2, 0]);
    assert.deepEqual(r.correctTexts, ['encapsulation', 'decapsulation']);
});

test('questionKeyOf stabil terhadap spasi & markup', () => {
    const a = { body: '<p>What is   the MTU of Ethernet?</p>' };
    const b = { body: 'What is the MTU of Ethernet?' };
    assert.equal(questionKeyOf(a), questionKeyOf(b));
    assert.equal(questionKeyOf({ body: '' }), '');
});
