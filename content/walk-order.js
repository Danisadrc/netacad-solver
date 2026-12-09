/**
 * walk-order.js — logika urutan modul/bab untuk Module Walker.
 *
 * Dipisahkan dari `module-walker-shell.js` supaya bisa diuji tanpa DOM dan
 * tanpa `chrome`. Yang dijaga di sini: walker **mulai dari modul yang sedang
 * dibuka** di tab, lalu berputar ke modul berikutnya, bukan selalu mulai dari
 * modul pertama di Course Outline.
 */

/**
 * Urutkan ulang daftar supaya `startId` jadi elemen pertama, diikuti sisanya
 * secara berputar. Kalau `startId` tidak ada di daftar, urutan asli dipertahankan.
 *
 * @template {{id:string}} T
 * @param {T[]} items
 * @param {string|null|undefined} startId
 * @returns {T[]}
 */
export function rotateFrom(items, startId) {
    const list = Array.isArray(items) ? items.slice() : [];
    if (!startId) return list;

    const idx = list.findIndex((item) => item && item.id === startId);
    if (idx <= 0) return list;

    return list.slice(idx).concat(list.slice(0, idx));
}

/**
 * Pilih modul berikutnya dari daftar yang SUDAH dirotasi.
 *
 * @param {Array<{id:string}>} ordered
 * @param {(item:any) => boolean} isPending  true bila modul masih perlu dikerjakan
 *                                             dan belum dikunjungi/dilewati
 * @returns {any|null}
 */
export function firstPending(ordered, isPending) {
    if (!Array.isArray(ordered) || typeof isPending !== 'function') return null;
    return ordered.find((item) => item && isPending(item)) || null;
}

/**
 * Letakkan bab yang sedang aktif di depan, sisanya tetap berurutan dan
 * berputar. Ini yang membuat walker melanjutkan dari bab yang sedang dibuka,
 * bukan mengulang bab pertama modul.
 *
 * @template {{id:string}} T
 * @param {T[]} chapters
 * @param {(chapter:T) => boolean} isActive
 * @returns {T[]}
 */
export function rotateToActive(chapters, isActive) {
    const list = Array.isArray(chapters) ? chapters.slice() : [];
    if (!list.length || typeof isActive !== 'function') return list;

    const idx = list.findIndex((chapter) => {
        try {
            return !!isActive(chapter);
        } catch (e) {
            return false;
        }
    });
    if (idx <= 0) return list;

    return list.slice(idx).concat(list.slice(0, idx));
}
