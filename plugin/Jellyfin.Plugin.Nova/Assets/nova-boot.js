/**
 * nova-boot.js
 * ---------------------------------------------------------------
 * Boots Jellyfin Nova UI cleanly without modifying jellyfin-web
 * webpack chunks on disk:
 *  - Optionally locks Jellyfin web theme to dark
 *  - Manages live accent color, Performance / Lite Mode (default: auto),
 *    and Custom Video OSD flags with instant zero-refresh updates
 *  - Automatically mounts the native inline Spotlight inside
 *    #indexPage #homeTab and keeps visibility synced with tabs
 *  - Syncs saved plugin settings across tabs instantly and detects
 *    newly installed plugin versions automatically without manual F5
 * ---------------------------------------------------------------
 */
(function () {
    'use strict';

    if (window.__novaBootInitialized) return;
    window.__novaBootInitialized = true;

    var cfg = Object.assign({}, window.__NOVA_CONFIG__ || {});
    var VER = String(cfg.version || '1.0.13.16');
    var ENABLED = cfg.enabled !== false;
    var ACTIVE_THEME = 'nova';
    var ENABLE_SPOTLIGHT = cfg.enableSpotlight !== false;
    var FORCE_DARK_THEME = cfg.forceDarkTheme !== false;
    var ENABLE_CUSTOM_VIDEO_OSD = cfg.enableCustomVideoOsd !== false;
    var PERF_MODE = 'auto';
    var IS_LITE_MODE = false;
    var ACCENT_COLOR = '#00d26a';
    var ACCENT_RGB = '0, 210, 106';
    var ACCENT_CONTRAST = '#ffffff';
    var lastAppliedSig = '';
    var lastServerCheckTs = 0;
    var serverCheckInFlight = false;
    var pendingReloadVer = '';
    var syncChannel = null;

    function normalizeTheme(val) {
        var t = String(val || 'nova').trim().toLowerCase();
        return t === 'nothing' ? 'nothing' : 'nova';
    }

    function isNovaThemeActive() {
        return ENABLED && ACTIVE_THEME === 'nova';
    }

    function isNothingThemeActive() {
        return ENABLED && ACTIVE_THEME === 'nothing';
    }

    function normalizeHexColor(val) {
        var s = String(val || '').trim().toLowerCase();
        if (/^#[0-9a-f]{6}$/.test(s)) return s;
        if (/^[0-9a-f]{6}$/.test(s)) return '#' + s;
        return '#00d26a';
    }

    function computeLiteMode(mode) {
        var m = String(mode || 'auto').toLowerCase();
        if (m === 'on') return true;
        if (m === 'off') return false;
        try {
            var ua = navigator.userAgent || '';
            var isTvUa = /web0s|webos|tizen|smart-tv|smarttv|appletv|aftb|aftt|aftm|afts|bravia|viera|netcast|xbox|playstation/i.test(ua);
            var lowMem = typeof navigator.deviceMemory === 'number' && navigator.deviceMemory <= 3;
            var lowCpu = typeof navigator.hardwareConcurrency === 'number' && navigator.hardwareConcurrency <= 4;
            var reducedMotion = Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
            var isTvLayout = Boolean(document.body && document.body.classList.contains('layout-tv'));
            return isTvUa || lowMem || lowCpu || reducedMotion || isTvLayout;
        } catch (e) {
            return false;
        }
    }

    function buildConfigSig(c) {
        if (!c) return '';
        return JSON.stringify([
            String(c.version || ''),
            c.enabled !== false,
            normalizeTheme(c.activeTheme),
            c.enableSpotlight !== false,
            c.forceDarkTheme !== false,
            normalizeHexColor(c.accentColor),
            c.enableTop10Row !== false,
            String(c.nothingTop10Style || 'carousel').toLowerCase(),
            String(c.nothingDetailsStyle || 'editorial').toLowerCase(),
            c.enableHoverTrailers !== false,
            c.enableLibraryBanner !== false,
            c.enableCustomVideoOsd !== false,
            c.enableHeroThemeVideo !== false,
            String(c.spotlightSource || 'latest').toLowerCase(),
            String(c.spotlightCollectionId || '').trim(),
            String(c.performanceMode || 'auto').toLowerCase(),
            Boolean(c.enableExternalMetadataProxy)
        ]);
    }

    function applyForceDarkTheme() {
        if (!FORCE_DARK_THEME || !ENABLED) return;
        try {
            Object.keys(localStorage)
                .filter(function (k) { return k.endsWith('-appTheme'); })
                .forEach(function (k) { localStorage.setItem(k, 'dark'); });

            if (!localStorage.__novaDarkPatched) {
                var origSetItem = localStorage.setItem.bind(localStorage);
                localStorage.setItem = function (key, value) {
                    if (typeof key === 'string' && key.endsWith('-appTheme') && FORCE_DARK_THEME && ENABLED) {
                        value = 'dark';
                    }
                    return origSetItem(key, value);
                };
                localStorage.__novaDarkPatched = true;
            }
        } catch (e) { }
    }

    function syncRootClassesAndVars() {
        try {
            var rootEl = document.documentElement;
            if (!rootEl) return;
            var novaActive = isNovaThemeActive();
            var nothingActive = isNothingThemeActive();

            rootEl.setAttribute('data-nova-theme', ENABLED ? ACTIVE_THEME : 'none');
            rootEl.classList.toggle('nova-theme-nova', novaActive);
            rootEl.classList.toggle('nova-theme-nothing', nothingActive);
            if (document.body) {
                document.body.classList.toggle('nova-theme-nova', novaActive);
                document.body.classList.toggle('nova-theme-nothing', nothingActive);
            }

            rootEl.style.setProperty('--nova-accent', ACCENT_COLOR);
            rootEl.style.setProperty('--nova-accent-rgb', ACCENT_RGB);
            rootEl.style.setProperty('--nova-accent-contrast', ACCENT_CONTRAST);
            rootEl.style.setProperty('--abyss-accent-color', ACCENT_COLOR);

            var useNativeOsd = !ENABLED || !ENABLE_CUSTOM_VIDEO_OSD;
            rootEl.classList.toggle('nova-native-osd', useNativeOsd);
            if (document.body) document.body.classList.toggle('nova-native-osd', useNativeOsd);

            var liteActive = ENABLED && IS_LITE_MODE;
            rootEl.classList.toggle('nova-lite-mode', liteActive);
            if (document.body) document.body.classList.toggle('nova-lite-mode', liteActive);
        } catch (e) { }
    }

    function checkLateTvLayoutForAutoLite() {
        if (!ENABLED || PERF_MODE !== 'auto' || IS_LITE_MODE) return;
        try {
            if (document.body && document.body.classList.contains('layout-tv')) {
                IS_LITE_MODE = true;
                cfg.isLiteMode = true;
                window.__NOVA_CONFIG__ = cfg;
                syncRootClassesAndVars();
                ensureLayoutStyle();
                try {
                    window.dispatchEvent(new CustomEvent('nova-config-updated', { detail: Object.assign({}, cfg) }));
                } catch (e2) { }
            }
        } catch (e) { }
    }

    function setStylesheetsDisabled(keys, disabled) {
        var links = document.querySelectorAll('link[rel="stylesheet"]');
        for (var i = 0; i < links.length; i++) {
            var href = String(links[i].getAttribute('href') || '');
            for (var k = 0; k < keys.length; k++) {
                if (href.indexOf(keys[k]) !== -1) {
                    links[i].disabled = Boolean(disabled);
                    break;
                }
            }
        }
    }

    function setNovaStylesheetsDisabled(disabled) {
        setStylesheetsDisabled(['abyss.css', 'library-banner.css', 'movie-details.css', 'spotlight.css'], disabled);
    }

    function setNothingStylesheetsDisabled(disabled) {
        setStylesheetsDisabled(['nothing.css'], disabled);
    }

    function ensureLayoutStyle() {
        var head = document.head || document.documentElement;
        if (!head) return;

        var existingAccent = document.getElementById('nova-accent-override-style');
        if (!isNovaThemeActive()) {
            if (existingAccent) existingAccent.remove();
            var existingLiteOff = document.getElementById('nova-lite-mode-style');
            if (existingLiteOff) existingLiteOff.remove();
            var existingSpotOff = document.getElementById('nova-spotlight-layout-style');
            if (existingSpotOff) existingSpotOff.remove();
            return;
        }

        if (ACCENT_COLOR !== '#00d26a') {
            if (!existingAccent) {
                existingAccent = document.createElement('style');
                existingAccent.id = 'nova-accent-override-style';
                head.appendChild(existingAccent);
            }
            existingAccent.textContent =
                ':root { --nova-accent: ' + ACCENT_COLOR + '; --nova-accent-rgb: ' + ACCENT_RGB + '; --nova-accent-contrast: ' + ACCENT_CONTRAST + '; --abyss-accent-color: ' + ACCENT_COLOR + '; }\n' +
                '.abyss-seekbar-fill, .abyss-seekbar-knob, .abyss-hud-bar-fill, .mdl-slider-background-lower, .sliderKnobInner, .itemProgressBarForeground { background: var(--nova-accent) !important; background-color: var(--nova-accent) !important; }\n' +
                '.abyss-seekbar-knob, .sliderKnobInner { box-shadow: 0 0 10px var(--nova-accent), 0 0 4px var(--nova-accent) !important; }\n' +
                '.abyss-hud-pill .abyss-hud-icon-wrap, .abyss-hud-seek-delta { color: var(--nova-accent) !important; }\n';
        } else if (existingAccent) {
            existingAccent.remove();
        }

        var existingLite = document.getElementById('nova-lite-mode-style');
        if (IS_LITE_MODE) {
            if (!existingLite) {
                existingLite = document.createElement('style');
                existingLite.id = 'nova-lite-mode-style';
                existingLite.textContent =
                    'html.nova-lite-mode *, html.nova-lite-mode *::before, html.nova-lite-mode *::after { backdrop-filter: none !important; -webkit-backdrop-filter: none !important; }\n' +
                    'html.nova-lite-mode .library-marquee-track { animation: none !important; }\n' +
                    'html.nova-lite-mode .card:hover, html.nova-lite-mode .cardBox, html.nova-lite-mode .cardScalable { transition: none !important; }\n';
                head.appendChild(existingLite);
            }
        } else if (existingLite) {
            existingLite.remove();
        }

        var existingSpotStyle = document.getElementById('nova-spotlight-layout-style');
        if (!ENABLE_SPOTLIGHT) {
            if (existingSpotStyle) existingSpotStyle.remove();
            return;
        }
        if (!existingSpotStyle) {
            var style = document.createElement('style');
            style.id = 'nova-spotlight-layout-style';
            style.textContent =
                '#indexPage.homePage { padding: 0 !important; outline: 0; }\n' +
                '#nova-spotlight-root { width: 100%; display: block; position: relative; margin: 0; padding: 0; }\n' +
                '@media (max-width: 768px) {\n' +
                '  .sectionTabs,\n' +
                '  .headerTabs,\n' +
                '  .emby-tabs,\n' +
                '  .emby-tabs-slider,\n' +
                '  .focuscontainer-x.sectionTabs,\n' +
                '  div[data-role="controlgroup"] {\n' +
                '    display: none !important;\n' +
                '  }\n' +
                '}\n';
            head.appendChild(style);
        }
    }

    function resolveAssetPrefix() {
        try {
            if (window.ApiClient && typeof window.ApiClient.serverAddress === 'function') {
                var addr = String(window.ApiClient.serverAddress() || '').replace(/\/$/, '');
                if (addr) return addr + '/NovaUI/';
            }
        } catch (e) { }
        return 'ui/';
    }

    function ensureStylesheet(head, key, href, forceVersion, v) {
        var link = document.querySelector('link[rel="stylesheet"][href*="' + key + '"]');
        if (!link) {
            link = document.createElement('link');
            link.rel = 'stylesheet';
            link.href = href;
            link.onerror = function () { link.remove(); };
            head.appendChild(link);
        } else {
            link.disabled = false;
            if (forceVersion && String(link.getAttribute('href') || '').indexOf('v=' + v) === -1) {
                link.href = href;
            }
        }
    }

    function ensureScript(head, key, src, onload) {
        if (document.querySelector('script[src*="' + key + '"]')) return;
        var s = document.createElement('script');
        s.src = src;
        s.async = false;
        if (typeof onload === 'function') s.onload = onload;
        s.onerror = function () { s.remove(); };
        head.appendChild(s);
    }

    function ensureAssetsLoaded(forceVersion) {
        if (!ENABLED) return;
        var head = document.head || document.documentElement;
        if (!head) return;
        var v = forceVersion || VER;
        var prefix = resolveAssetPrefix();

        if (isNothingThemeActive()) {
            ensureStylesheet(head, 'nothing.css', prefix + 'nothing.css?v=' + v, forceVersion, v);
            ensureScript(head, 'nothing.js', prefix + 'nothing.js?v=' + v);
            return;
        }

        if (!isNovaThemeActive()) return;

        var styles = [
            ['abyss.css', prefix + 'abyss.css?v=' + v],
            ['library-banner.css', prefix + 'library-banner.css?v=' + v],
            ['movie-details.css', prefix + 'movie-details.css?v=' + v]
        ];
        if (ENABLE_SPOTLIGHT) {
            styles.push(['spotlight.css', prefix + 'spotlight.css?v=' + v]);
        }
        for (var i = 0; i < styles.length; i++) {
            ensureStylesheet(head, styles[i][0], styles[i][1], forceVersion, v);
        }
        if (ENABLE_SPOTLIGHT) {
            ensureScript(head, 'spotlight.js', prefix + 'spotlight.js?v=' + v, function () { mountSpotlightIframe(); });
        }
        ensureScript(head, 'library-banner.js', prefix + 'library-banner.js?v=' + v);
        ensureScript(head, 'movie-details.js', prefix + 'movie-details.js?v=' + v);
    }

    function mountSpotlightIframe() {
        if (!isNovaThemeActive() || !ENABLE_SPOTLIGHT) {
            var roots = document.querySelectorAll('#nova-spotlight-root');
            for (var r = 0; r < roots.length; r++) {
                try {
                    if (typeof roots[r].__novaCleanup === 'function') roots[r].__novaCleanup();
                } catch (e) { }
                roots[r].remove();
            }
            return;
        }

        var homeTabs = document.querySelectorAll('#indexPage #homeTab, .homePage #homeTab');
        for (var i = 0; i < homeTabs.length; i++) {
            var homeTab = homeTabs[i];
            var root = homeTab.querySelector('#nova-spotlight-root');

            if (!root && typeof window.__novaMountSpotlight === 'function') {
                root = window.__novaMountSpotlight(homeTab);
            }
            if (!root) continue;

            if (homeTab.dataset.novaTabObserved !== 'true') {
                homeTab.dataset.novaTabObserved = 'true';
                (function (tab, spotRoot) {
                    var parentPage = tab.closest('.page, [data-role="page"]');
                    if (parentPage) {
                        var allTabs = parentPage.querySelectorAll('.tabContent, .pageTabContent');
                        var anyActive = false;
                        for (var j = 0; j < allTabs.length; j++) {
                            if (allTabs[j].classList.contains('is-active')) {
                                anyActive = true;
                                break;
                            }
                        }
                        if (!anyActive) {
                            tab.classList.add('is-active');
                        }
                    }

                    var syncDisplay = function () {
                        var active = tab.classList.contains('is-active');
                        var curRoot = tab.querySelector('#nova-spotlight-root') || spotRoot;
                        if (!curRoot || !curRoot.isConnected) return;
                        curRoot.style.display = active ? 'block' : 'none';
                        try {
                            curRoot.dispatchEvent(new CustomEvent('nova-spotlight-visibility', { detail: { visible: active } }));
                        } catch (e) { }
                    };

                    syncDisplay();
                    try {
                        new MutationObserver(syncDisplay).observe(tab, {
                            attributes: true,
                            attributeFilter: ['class']
                        });
                    } catch (e) { }
                })(homeTab, root);
            }
        }
    }

    function applyNovaConfigLive(nextCfg, options) {
        if (nextCfg && typeof nextCfg === 'object') {
            cfg = Object.assign({}, cfg, nextCfg);
        }

        VER = String(cfg.version || VER || '1.0.13.16');
        ENABLED = cfg.enabled !== false;
        ACTIVE_THEME = normalizeTheme(cfg.activeTheme);
        ENABLE_SPOTLIGHT = cfg.enableSpotlight !== false;
        FORCE_DARK_THEME = cfg.forceDarkTheme !== false;
        ENABLE_CUSTOM_VIDEO_OSD = cfg.enableCustomVideoOsd !== false;

        ACCENT_COLOR = normalizeHexColor(cfg.accentColor);
        var r = parseInt(ACCENT_COLOR.slice(1, 3), 16);
        var g = parseInt(ACCENT_COLOR.slice(3, 5), 16);
        var b = parseInt(ACCENT_COLOR.slice(5, 7), 16);
        ACCENT_RGB = r + ', ' + g + ', ' + b;
        var lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
        ACCENT_CONTRAST = lum > 0.62 ? '#0b0d13' : '#ffffff';

        PERF_MODE = String(cfg.performanceMode || 'auto').toLowerCase();
        if (PERF_MODE !== 'off' && PERF_MODE !== 'auto' && PERF_MODE !== 'on') PERF_MODE = 'auto';
        IS_LITE_MODE = computeLiteMode(PERF_MODE);

        cfg.version = VER;
        cfg.enabled = ENABLED;
        cfg.activeTheme = ACTIVE_THEME;
        cfg.accentColor = ACCENT_COLOR;
        cfg.performanceMode = PERF_MODE;
        cfg.isLiteMode = IS_LITE_MODE;
        window.__NOVA_CONFIG__ = cfg;
        lastAppliedSig = buildConfigSig(cfg);

        syncRootClassesAndVars();
        setNovaStylesheetsDisabled(!isNovaThemeActive());
        setNothingStylesheetsDisabled(!isNothingThemeActive());
        applyForceDarkTheme();
        ensureLayoutStyle();
        if (ENABLED) {
            ensureAssetsLoaded();
        }
        mountSpotlightIframe();

        try {
            window.dispatchEvent(new CustomEvent('nova-config-updated', { detail: Object.assign({}, cfg) }));
        } catch (e) { }

        if (options && options.broadcast) {
            var payload = { ts: Date.now(), cfg: cfg };
            try {
                if (syncChannel) syncChannel.postMessage(payload);
            } catch (e) { }
            try {
                localStorage.setItem('nova_live_cfg_sync', JSON.stringify(payload));
            } catch (e) { }
        }
    }

    function isVideoPlaybackActive() {
        try {
            if (document.body && (document.body.classList.contains('abyss-video-playing') || document.body.classList.contains('is-video-playing'))) return true;
            if (document.querySelector('.nothing-trailer-overlay, #videoOsdPage:not(.hide), .videoOsdPage:not(.hide), .videoPlayerContainer video')) return true;
            var h = String(window.location.hash || '').toLowerCase();
            if (h.indexOf('#/video') === 0 || h.indexOf('#!/video') === 0) return true;
        } catch (e) { }
        return false;
    }

    function resolveVersionJsonUrl() {
        return resolveAssetPrefix() + 'version.json?t=' + Date.now();
    }

    function checkServerVersionAndConfig(force) {
        if (serverCheckInFlight) return Promise.resolve(null);
        var now = Date.now();
        if (!force) {
            if (document.hidden || isVideoPlaybackActive()) return Promise.resolve(null);
            if (now - lastServerCheckTs < 20000) return Promise.resolve(null);
        }
        lastServerCheckTs = now;
        serverCheckInFlight = true;

        return fetch(resolveVersionJsonUrl(), { cache: 'no-store', credentials: 'same-origin' })
            .then(function (res) {
                if (!res.ok) return null;
                return res.json();
            })
            .then(function (serverCfg) {
                if (!serverCfg || typeof serverCfg !== 'object') return null;

                var prevVer = VER;
                var serverVer = String(serverCfg.version || '');
                var verChanged = Boolean(serverVer && prevVer && serverVer !== prevVer);
                if (verChanged) {
                    pendingReloadVer = serverVer;
                }

                var nextSig = buildConfigSig(serverCfg);
                if (nextSig && nextSig !== lastAppliedSig) {
                    applyNovaConfigLive(serverCfg, { broadcast: Boolean(force) });
                }

                if (verChanged && ENABLED) {
                    ensureAssetsLoaded(serverVer);
                }

                if (pendingReloadVer && !isVideoPlaybackActive()) {
                    var reloadTarget = pendingReloadVer;
                    try {
                        if (sessionStorage.getItem('nova_auto_reloaded_ver') !== reloadTarget) {
                            sessionStorage.setItem('nova_auto_reloaded_ver', reloadTarget);
                            pendingReloadVer = '';
                            window.location.reload();
                            return serverCfg;
                        }
                        pendingReloadVer = '';
                    } catch (e) { }
                }
                return serverCfg;
            })
            .catch(function () { return null; })
            .finally(function () { serverCheckInFlight = false; });
    }

    window.__novaApplyConfig = applyNovaConfigLive;
    window.__novaSyncFromServer = checkServerVersionAndConfig;

    // Cross-tab instant sync (BroadcastChannel + localStorage fallback)
    try {
        if (typeof BroadcastChannel !== 'undefined') {
            syncChannel = new BroadcastChannel('nova-config-sync');
            syncChannel.onmessage = function (ev) {
                var incoming = ev && ev.data && ev.data.cfg;
                if (incoming && buildConfigSig(incoming) !== lastAppliedSig) {
                    applyNovaConfigLive(incoming, { broadcast: false });
                }
            };
        }
    } catch (e) { }

    window.addEventListener('storage', function (ev) {
        if (ev.key !== 'nova_live_cfg_sync' || !ev.newValue) return;
        try {
            var parsed = JSON.parse(ev.newValue);
            var incoming = parsed && parsed.cfg;
            if (incoming && buildConfigSig(incoming) !== lastAppliedSig) {
                applyNovaConfigLive(incoming, { broadcast: false });
            }
        } catch (e) { }
    });

    var observedMainDrawers = typeof WeakSet !== 'undefined' ? new WeakSet() : null;

    function resolveNovaDrawerLabel() {
        try {
            var docLang = String(document.documentElement.lang || '').toLowerCase();
            if (document.documentElement.dir === 'rtl' || docLang.indexOf('ar') === 0) {
                return 'إعدادات Nova';
            }
        } catch (e) { }
        return 'Nova Settings';
    }

    function isNovaConfigRouteActive() {
        try {
            var h = decodeURIComponent(String(window.location.hash || '')).toLowerCase();
            return h.indexOf('configurationpage') !== -1 && h.indexOf('jellyfin nova') !== -1;
        } catch (e) {
            return false;
        }
    }

    function ensureNovaDrawerMenuItem() {
        try {
            var drawers = document.querySelectorAll('.mainDrawer');
            var onNovaPage = isNovaConfigRouteActive();
            var labelText = resolveNovaDrawerLabel();

            for (var i = 0; i < drawers.length; i++) {
                var drawer = drawers[i];

                if (observedMainDrawers && !observedMainDrawers.has(drawer)) {
                    observedMainDrawers.add(drawer);
                    try {
                        new MutationObserver(function () {
                            ensureNovaDrawerMenuItem();
                        }).observe(drawer, { childList: true, subtree: true });
                    } catch (eObs) { }
                }

                var adminBox = drawer.querySelector('.adminMenuOptions');
                if (!adminBox) continue;

                var existing = adminBox.querySelector('.novaDrawerSettingsLink');
                if (existing) {
                    var txtEl = existing.querySelector('.navMenuOptionText');
                    if (txtEl && txtEl.textContent !== labelText) txtEl.textContent = labelText;
                    existing.classList.toggle('navMenuOption-selected', onNovaPage);
                    continue;
                }

                var link = document.createElement('a');
                link.setAttribute('is', 'emby-linkbutton');
                link.className = 'navMenuOption lnkMediaFolder novaDrawerSettingsLink' + (onNovaPage ? ' navMenuOption-selected' : '');
                link.setAttribute('data-itemid', 'nova-settings');
                link.setAttribute('href', '#/configurationpage?name=Jellyfin%20Nova');
                link.innerHTML =
                    '<span class="material-icons navMenuOptionIcon palette" aria-hidden="true"></span>' +
                    '<span class="navMenuOptionText"></span>';
                var labelSpan = link.querySelector('.navMenuOptionText');
                if (labelSpan) labelSpan.textContent = labelText;

                link.addEventListener('click', function (ev) {
                    ev.preventDefault();
                    var targetRoute = 'configurationpage?name=Jellyfin%20Nova';
                    try {
                        var router = window.appRouter || (window.parent && window.parent.appRouter) || (window.top && window.top.appRouter);
                        if (router && typeof router.show === 'function') {
                            Promise.resolve(router.show(targetRoute)).catch(function () {
                                window.location.hash = '#/' + targetRoute;
                            });
                            return;
                        }
                    } catch (eNav) { }
                    window.location.hash = '#/' + targetRoute;
                });

                adminBox.appendChild(link);
            }
        } catch (e) { }
    }

    // Initial boot
    applyNovaConfigLive(cfg, { broadcast: false });
    ensureNovaDrawerMenuItem();
    setTimeout(ensureNovaDrawerMenuItem, 800);
    if (!document.body) {
        document.addEventListener('DOMContentLoaded', function () {
            checkLateTvLayoutForAutoLite();
            syncRootClassesAndVars();
            ensureLayoutStyle();
            mountSpotlightIframe();
            ensureNovaDrawerMenuItem();
        }, { once: true });
    }
    document.addEventListener('viewshow', function () {
        checkLateTvLayoutForAutoLite();
        ensureNovaDrawerMenuItem();
    }, { passive: true });
    document.addEventListener('apiclientready', ensureNovaDrawerMenuItem, { passive: true });
    document.addEventListener('click', function (ev) {
        if (ev.target && ev.target.closest && ev.target.closest('.mainDrawerButton')) {
            ensureNovaDrawerMenuItem();
            setTimeout(ensureNovaDrawerMenuItem, 60);
        }
    }, true);

    // Mount observer for Home Spotlight (disconnects once bound to #homeTab)
    try {
        var timer = null;
        var obs = null;
        var checkAndDisconnectIfBound = function () {
            if (!obs) return;
            var boundTab = document.querySelector('#indexPage #homeTab[data-nova-tab-observed="true"]');
            if (boundTab) {
                obs.disconnect();
                obs = null;
            }
        };

        var scheduleMount = function () {
            if (timer) return;
            timer = setTimeout(function () {
                timer = null;
                mountSpotlightIframe();
                checkAndDisconnectIfBound();
            }, 60);
        };

        if (isNovaThemeActive() && ENABLE_SPOTLIGHT) {
            obs = new MutationObserver(function (mutations) {
                for (var i = 0; i < mutations.length; i++) {
                    var m = mutations[i];
                    if (!m.addedNodes || !m.addedNodes.length) continue;
                    var target = m.target;
                    if (target && target.nodeType === 1 && target.closest && target.closest('#videoOsdPage, .videoOsdBottom, .videoSubtitles, .videoSubtitlesInner, .itemsContainer, .scrollSlider, .abyss-custom-osd-bar, .abyss-gesture-hud')) {
                        continue;
                    }
                    for (var j = 0; j < m.addedNodes.length; j++) {
                        if (m.addedNodes[j].nodeType === 1) {
                            scheduleMount();
                            return;
                        }
                    }
                }
            });
            obs.observe(document.documentElement, { childList: true, subtree: true });
            checkAndDisconnectIfBound();
        }

        window.addEventListener('hashchange', function () {
            scheduleMount();
            ensureNovaDrawerMenuItem();
        }, { passive: true });
        document.addEventListener('viewshow', function () {
            scheduleMount();
            ensureNovaDrawerMenuItem();
            checkServerVersionAndConfig(false);
        }, { passive: true });
        document.addEventListener('pageshow', function () {
            scheduleMount();
            ensureNovaDrawerMenuItem();
        }, { passive: true });
        document.addEventListener('visibilitychange', function () {
            if (!document.hidden) checkServerVersionAndConfig(false);
        }, { passive: true });
        setTimeout(function () { checkServerVersionAndConfig(false); }, 1500);
    } catch (e) { }
})();
