(async () => {
    const VERSION = '1.2.2';
    const url = (path) => chrome.runtime.getURL(path);

    // Each module is imported defensively: one broken/missing file must never
    // stop the rest of the extension (this is what silently killed the Module
    // Walker when a new file was added before the extension was reloaded).
    const load = async (path, label) => {
        try {
            return await import(url(path));
        } catch (err) {
            console.error(`NetAcad Solver v${VERSION}: failed to load ${label} (${path})`, err);
            return null;
        }
    };

    const stealth = await load('content/stealth-manager.js', 'stealth manager');
    stealth?.initStealthMode?.();

    await load('content/ai-toaster.js', 'AI toaster');

    const content = await load('content/content.js', 'native solver');
    const ui = await load('content/ui-manager.js', 'UI manager');

    if (ui && content) {
        ui.initUiManager();
        content.registerUIUpdater?.((questions) => {
            ui.updateQuestions(questions);
        });
    }

    // Auto-Complete Module: orchestrator in the LMS shell, worker in the
    // Course content iframe.
    if (window === window.top) {
        const shell = await load('content/module-walker-shell.js', 'module walker shell');
        shell?.initModuleWalkerShell?.();
    }

    const page = await load('content/module-walker-page.js', 'module walker page');
    if (page?.initModuleWalkerPage) {
        page.initModuleWalkerPage();
    } else {
        console.error(`NetAcad Solver v${VERSION}: Module Walker page worker unavailable — reload the extension.`);
    }

    // Auto-answer CYU: every frame starts its own watchdog when the tab was
    // armed by the Module Walker. This is what answers quizzes that open in a
    // nested frame after "Start" was clicked.
    const cyu = await load('content/cyu-solver.js', 'CYU solver');
    if (cyu?.resumeCyuWatchdogFromStorage) {
        cyu.resumeCyuWatchdogFromStorage();
        try {
            chrome.storage.onChanged.addListener((changes, area) => {
                if (area !== 'local' || !changes.cyuArmedUntil) return;
                const until = Number(changes.cyuArmedUntil.newValue || 0);
                if (until > Date.now()) cyu.startCyuWatchdog?.({ until });
            });
        } catch (e) { }
    }

    console.log(`NetAcad Solver v${VERSION}: loader ready (${window === window.top ? 'top frame' : 'course iframe'})`);
})();
