(async () => {
    const VERSION = '1.6.0';
    const url = (path) => chrome.runtime.getURL(path);

    /* ── Penerima awal (SEBELUM import apa pun) ─────────────────────────────
     * Modul di bawah ini di-import satu per satu; `module-walker-shell.js`
     * adalah yang terakhir relevan. Dulu listener `START_MODULE_WALKER` baru
     * terdaftar setelah import itu selesai, sehingga:
     *   • klik Auto-Complete Module pada detik-detik awal halaman → tidak ada
     *     penerima sama sekali (sendMessage gagal diam-diam);
     *   • satu import yang gagal/melempar → listener tidak pernah ada, tombol
     *     terlihat "tidak merespons" sampai halaman di-refresh.
     * Sekarang pesan START ditampung di sini dan diteruskan begitu shell siap.
     */
    const isTopFrame = window === window.top;
    const pendingStarts = [];
    let walkerApi = null;

    try {
        chrome.runtime.onMessage.addListener((req, sender, sendResponse) => {
            const action = req?.action || req?.type;

            if (action === 'PING_NETACAD') {
                sendResponse({
                    ok: true,
                    version: VERSION,
                    frame: isTopFrame ? 'top' : 'child',
                    walkerReady: !!walkerApi?.startModuleWalker,
                    /* Tombol Start tunggal memakai ini untuk memilih mode:
                       ada outline → Module Walker; tidak ada → Solve All. */
                    hasOutline: !!document.querySelector('#course-outline button[id^="node-button-"]'),
                    humanReady: !!window.NACHuman?.click
                });
                return false;
            }

            if (action !== 'START_MODULE_WALKER') return false;
            // Shell sudah punya listener sendiri → biarkan dia yang menangani.
            if (walkerApi?.startModuleWalker) return false;
            if (!isTopFrame) return false;

            console.log(`NetAcad Solver v${VERSION}: START_MODULE_WALKER ditampung (shell belum siap)`);
            pendingStarts.push({ at: Date.now() });
            return false;
        });
    } catch (e) {
        console.error(`NetAcad Solver v${VERSION}: gagal memasang listener awal`, e);
    }

    // Satu modul rusak tidak boleh mematikan modul lain. Sebelumnya beberapa
    // init dipanggil tanpa try/catch: satu exception sinkron membuat sisa
    // loader (termasuk Module Walker) tidak pernah jalan.
    const safe = (label, fn) => {
        try {
            return fn();
        } catch (err) {
            console.error(`NetAcad Solver v${VERSION}: init ${label} gagal`, err);
            return null;
        }
    };

    const load = async (path, label) => {
        try {
            return await import(url(path));
        } catch (err) {
            console.error(`NetAcad Solver v${VERSION}: failed to load ${label} (${path})`, err);
            return null;
        }
    };

    // ClickGuard HARUS paling awal: ia menambal HTMLElement.prototype.click dan
    // EventTarget.prototype.dispatchEvent di isolated world ini, sehingga semua
    // modul di bawahnya otomatis tidak bisa lagi mengklik tombol Close/Exit/
    // Back/Return milik player course (penyebab "course force close").
    await load('content/click-guard.js', 'click guard');

    /* Humanize: jejak event "manusia" untuk klik, scroll baca, dan sinyal
       kehadiran. Dimuat paling awal supaya SEMUA modul di bawahnya memakai
       klik yang tercatat oleh player (bukan `element.click()` polos). */
    const human = await load('content/humanize.js', 'humanize');
    if (human?.initHumanize) {
        safe('humanize', () => human.initHumanize());
    } else {
        console.error(`NetAcad Solver v${VERSION}: humanize gagal dimuat — interaksi tidak akan terlihat "manusia".`);
    }

    // Diagnosa kuis: pemuat paling awal setelah ClickGuard supaya snapshot
    // tetap bisa diambil walaupun modul solver lain gagal dimuat. Snapshot
    // berisi HTML soal + apa yang bank anggap benar → satu paste cukup untuk
    // memperbaiki kuis yang macet.
    const diag = await load('content/diag.js', 'quiz diagnostics');
    if (diag?.initQuizDiagnostics) {
        safe('quiz diagnostics', () => {
            diag.initQuizDiagnostics();
            diag.installConsoleHelper?.();
        });
    } else {
        console.error(`NetAcad Solver v${VERSION}: diagnosa kuis gagal dimuat — tombol "Salin diagnostik kuis" tidak akan mengisi apa pun.`);
    }

    const stealth = await load('content/stealth-manager.js', 'stealth manager');
    safe('stealth manager', () => stealth?.initStealthMode?.());

    await load('content/ai-toaster.js', 'AI toaster');

    // Answer Bank: penangkap components.json (MAIN-world hook) + bank jawaban
    // persisten + solver kuis mandiri. Dimuat SEBELUM modul lain supaya data
    // jawaban sudah terkumpul saat content.js/CYU solver mulai bekerja.
    const bank = await load('content/answer-bank.js', 'answer bank');
    if (bank?.initAnswerBank) {
        safe('answer bank', () => {
            bank.initAnswerBank().catch((e) => console.error('NetAcad Solver: answer bank init failed', e));
        });
    }

    const content = await load('content/content.js', 'native solver');
    const ui = await load('content/ui-manager.js', 'UI manager');

    if (ui && content) {
        safe('UI manager', () => ui.initUiManager());
        safe('UI updater', () => {
            content.registerUIUpdater?.((questions) => {
                ui.updateQuestions(questions);
            });
        });
    }

    // Auto-Complete Module: orchestrator in the LMS shell, worker in the
    // Course content iframe.
    if (isTopFrame) {
        const shell = await load('content/module-walker-shell.js', 'module walker shell');

        if (shell?.initModuleWalkerShell && shell?.startModuleWalker) {
            safe('module walker shell', () => shell.initModuleWalkerShell());
            walkerApi = shell;
            console.log(`NetAcad Solver v${VERSION}: [Loader] module walker shell ready`);

            if (pendingStarts.length > 0) {
                const queued = pendingStarts.splice(0);
                console.log(
                    `NetAcad Solver v${VERSION}: menjalankan ${queued.length} START yang tertunda`,
                    queued
                );
                safe('pending module walker start', () => {
                    shell.startModuleWalker().catch((e) => {
                        console.error(`NetAcad Solver v${VERSION}: start walker gagal`, e);
                    });
                });
            }
        } else {
            console.error(
                `NetAcad Solver v${VERSION}: module walker shell TIDAK termuat — ` +
                'Auto-Complete Module tidak akan merespons. Reload ekstensi di chrome://extensions ' +
                'lalu refresh halaman NetAcad.'
            );
        }
    }

    const page = await load('content/module-walker-page.js', 'module walker page');
    if (page?.initModuleWalkerPage) {
        safe('module walker page', () => page.initModuleWalkerPage());
    } else {
        console.error(`NetAcad Solver v${VERSION}: Module Walker page worker unavailable — reload the extension.`);
    }

    // Auto-answer CYU: every frame starts its own watchdog when the tab was
    // armed by the Module Walker. This is what answers quizzes that open in a
    // nested frame after "Start" was clicked.
    const cyu = await load('content/cyu-solver.js', 'CYU solver');
    if (cyu?.resumeCyuWatchdogFromStorage) {
        safe('CYU watchdog', () => {
            cyu.resumeCyuWatchdogFromStorage();
            chrome.storage.onChanged.addListener((changes, area) => {
                if (area !== 'local' || !changes.cyuArmedUntil) return;
                const until = Number(changes.cyuArmedUntil.newValue || 0);
                if (until > Date.now()) cyu.startCyuWatchdog?.({ until });
            });
        });
    }

    console.log(`NetAcad Solver v${VERSION}: loader ready (${isTopFrame ? 'top frame' : 'course iframe'})`);
})();
