/**
 * nothing.js
 * ---------------------------------------------------------------
 * Modular runtime controller for the "Nothing" Jellyfin theme.
 * Stage 2:
 *  - Full-Bleed Vertical Film-Reel Spotlight Hero Banner
 *  - Dot-Matrix Top 10 Row
 *  - Floating Transparent Header Scroll State
 *  - Native PlaybackManager + Trailer Overlay integration
 *  - Zero-refresh live switching & clean mount/unmount lifecycle
 * ---------------------------------------------------------------
 */
(function () {
	'use strict';

	if (window.__nothingThemeLoaded) return;
	window.__nothingThemeLoaded = true;

	const AUTO_INTERVAL = 5500;
	const CLONE_PAD = 2;
	const FIELDS = 'Overview,RunTimeTicks,UserData,OfficialRating,CommunityRating,CriticRating,Genres,Taglines,People,SeriesName,SeriesId,ParentIndexNumber,IndexNumber,PlaybackPositionTicks,BackdropImageTags,RemoteTrailers,ProviderIds,ProductionYear,ImageTags,ParentLogoImageTag,ParentLogoItemId,SeriesPrimaryImageTag';

	let isMounted = false;
	let cleanupFns = [];
	let cachedPlaybackManager = null;
	let osdEnsureTimers = [];

	function getNovaCfg() {
		return window.__NOVA_CONFIG__ || {};
	}

	function isNothingActive() {
		const c = getNovaCfg();
		return c.enabled !== false && String(c.activeTheme || 'nova').trim().toLowerCase() === 'nothing';
	}

	function isNovaLiteMode() {
		return Boolean(getNovaCfg().isLiteMode || document.documentElement.classList.contains('nova-lite-mode'));
	}

	function addCleanup(fn) {
		if (typeof fn === 'function') cleanupFns.push(fn);
	}

	function runCleanups() {
		while (cleanupFns.length) {
			const fn = cleanupFns.pop();
			try { fn(); } catch (e) { }
		}
	}

	function getBaseUrl() {
		try {
			const api = window.ApiClient;
			if (api && typeof api.serverAddress === 'function') {
				const addr = api.serverAddress();
				if (addr) return addr.replace(/\/$/, '');
			}
		} catch (e) { }
		try {
			const loc = window.location;
			const origin = `${loc.protocol}//${loc.host}`;
			const match = loc.pathname.match(/^(.*?)\/web\b/);
			const basePath = match ? match[1] : '';
			return `${origin}${basePath}`;
		} catch (e) { }
		try {
			const creds = JSON.parse(localStorage.getItem('jellyfin_credentials'));
			const s = creds?.Servers?.[0];
			return (s?.ManualAddress || s?.LocalAddress || s?.RemoteAddress || '').replace(/\/$/, '');
		} catch (e) { return ''; }
	}

	function getAuth() {
		try {
			const api = window.ApiClient;
			if (api && typeof api.accessToken === 'function') {
				const tok = api.accessToken();
				const uid = typeof api.getCurrentUserId === 'function' ? api.getCurrentUserId() : api._currentUserId;
				if (tok && uid) return { token: tok, userId: uid };
			}
		} catch (e) { }
		try {
			const creds = JSON.parse(localStorage.getItem('jellyfin_credentials'));
			const s = creds?.Servers?.[0];
			return { token: s?.AccessToken, userId: s?.UserId };
		} catch (e) { return {}; }
	}

	function authHeaders(token) {
		if (!token) return {};
		return {
			'X-Emby-Token': token,
			'Authorization': `MediaBrowser Client="Jellyfin Web", Device="Jellyfin Nothing", DeviceId="jellyfin-nothing", Version="1.0", Token="${token}"`
		};
	}

	function sanitizeYoutubeId(val) {
		const m = String(val || '').trim().match(/^[\w-]{11}$/);
		return m ? m[0] : '';
	}

	function cssEscapeVal(val) {
		const s = String(val ?? '');
		if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') return CSS.escape(s);
		return s.replace(/["\\]/g, '\\$&');
	}

	function escapeHtml(str) {
		return String(str || '').replace(/[&<>"']/g, c => ({
			'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
		}[c]));
	}

	function formatRuntime(ticks) {
		if (!ticks) return null;
		const mins = Math.floor(ticks / 600000000);
		if (mins <= 0) return null;
		if (mins < 60) return `${mins}m`;
		const h = Math.floor(mins / 60), m = mins % 60;
		return m > 0 ? `${h}h ${m}m` : `${h}h`;
	}

	function formatIndex(num) {
		return String(num).padStart(2, '0');
	}

	function getItemDisplayTitle(item) {
		if (!item) return '';
		return (item.Type === 'Episode' ? item.SeriesName : item.Name) || item.Name || '';
	}

	function getItemDetailId(item) {
		if (!item) return '';
		return item.Type === 'Episode' ? (item.SeriesId || item.Id) : item.Id;
	}

	function getDirectorName(item) {
		if (!item || !Array.isArray(item.People)) return '';
		const dir = item.People.find(p => p && String(p.Type || '').toLowerCase() === 'director' && p.Name);
		return dir ? dir.Name : '';
	}

	function buildLedMeterHtml(communityRating) {
		const score10 = Number(communityRating) || 0;
		if (score10 <= 0) return '';
		const filled = Math.max(1, Math.min(5, Math.round(score10 / 2)));
		let html = '';
		for (let i = 0; i < 5; i++) {
			const isPeak = i === filled - 1 && score10 >= 8.0;
			const cls = i < filled ? (isPeak ? 'sp-led-pip is-lit is-peak' : 'sp-led-pip is-lit') : 'sp-led-pip';
			html += `<span class="${cls}"></span>`;
		}
		return html;
	}

	function navigateTo(route) {
		const fallbackHash = route.startsWith('#') ? route : `#${route}`;
		try {
			const router = window.appRouter || window.parent?.appRouter || window.top?.appRouter;
			if (router && typeof router.show === 'function') {
				Promise.resolve(router.show(route)).catch(() => {
					window.location.hash = fallbackHash;
				});
				return;
			}
		} catch (e) { }
		window.location.hash = fallbackHash;
	}

	function isPlaybackManagerCandidate(cand) {
		if (!cand || typeof cand.play !== 'function') return false;
		// Require orchestrator-only methods so individual player plugins (e.g. HtmlVideoPlayer) are never mistakenly matched
		return (
			typeof cand.getCurrentPlayer === 'function' ||
			typeof cand.getPlaylist === 'function' ||
			typeof cand.playNext === 'function' ||
			typeof cand.currentItem === 'function'
		);
	}

	function findPlaybackManagerInRequire(req) {
		if (!req) return null;
		const inspectExports = (exp) => {
			if (!exp) return null;
			if (isPlaybackManagerCandidate(exp)) return exp;
			if (typeof exp !== 'object') return null;
			const priorityKeys = ['f', 'default', 'playbackManager', 'PlaybackManager'];
			for (let k = 0; k < priorityKeys.length; k++) {
				try {
					const v = exp[priorityKeys[k]];
					if (isPlaybackManagerCandidate(v)) return v;
				} catch (e) { }
			}
			let keys = [];
			try { keys = Object.keys(exp); } catch (e) { return null; }
			for (let j = 0; j < keys.length; j++) {
				try {
					const v = exp[keys[j]];
					if (isPlaybackManagerCandidate(v)) return v;
				} catch (e) { }
			}
			return null;
		};

		try {
			if (req.c) {
				try {
					const cached39738 = req.c[39738];
					if (cached39738 && cached39738.loaded !== false && cached39738.exports) {
						const c0 = inspectExports(cached39738.exports);
						if (c0) return c0;
					}
				} catch (e) { }

				const ids = Object.keys(req.c);
				for (let i = 0; i < ids.length; i++) {
					try {
						const mod = req.c[ids[i]];
						if (!mod || mod.loaded === false || !mod.exports) continue;
						const found = inspectExports(mod.exports);
						if (found) return found;
					} catch (e) { }
				}
			}
		} catch (e) { }

		// Direct module lookup for Jellyfin 10.11 main bundle
		try {
			if (req.m && typeof req.m[39738] === 'function' && typeof req.m[86663] === 'function') {
				const m39738 = req(39738);
				const cand = inspectExports(m39738);
				if (cand) return cand;
			}
		} catch (e) {
			if (req.c && req.c[39738] && req.c[39738].loaded === false) {
				try { delete req.c[39738]; } catch (e2) { }
			}
		}
		return null;
	}

	function registerPlaybackManager(pm) {
		if (!isPlaybackManagerCandidate(pm)) return null;
		if (!pm.__nothingThemePlayGuarded) {
			pm.__nothingThemePlayGuarded = true;
			const origPlay = pm.play.bind(pm);
			pm.play = function (options) {
				try {
					if (
						isNothingActive() &&
						options &&
						options.fullscreen === false &&
						options.enableRemotePlayers === false &&
						options.aspectRatio === 'cover'
					) {
						const hash = (window.location.hash || '').toLowerCase();
						if (
							hash.includes('details') ||
							hash.includes('item') ||
							document.querySelector('#itemDetailPage:not(.hide), .itemDetailPage:not(.hide)')
						) {
							return Promise.resolve();
						}
					}
				} catch (e) { }
				return origPlay(options);
			};
		}
		cachedPlaybackManager = pm;
		window.__jellyfinPlaybackManager = pm;
		window.PlaybackManager = pm;
		return cachedPlaybackManager;
	}

	function resolvePlaybackManager() {
		if (isPlaybackManagerCandidate(cachedPlaybackManager)) {
			return cachedPlaybackManager;
		}
		const direct = window.PlaybackManager || window.playbackManager || window.__jellyfinPlaybackManager;
		if (isPlaybackManagerCandidate(direct)) {
			return registerPlaybackManager(direct);
		}
		// Check previously captured webpack require first
		const existingReq = window.__webpackRequire || window.__jellyfinRequire || window.__webpack_require__;
		if (existingReq) {
			const found = findPlaybackManagerInRequire(existingReq);
			if (found) return registerPlaybackManager(found);
			return null;
		}
		// Capture Jellyfin Webpack runtime using a unique chunk ID so retries always run
		try {
			const chunkKey = Object.keys(window).find(k => k.indexOf('webpackChunk') === 0);
			const chunkArr =
				(chunkKey ? window[chunkKey] : null) ||
				window.webpackChunk ||
				window.webpackChunkjellyfin_web ||
				self.webpackChunk ||
				self.webpackChunkjellyfin_web;
			if (chunkArr && typeof chunkArr.push === 'function') {
				let wpRequire = null;
				const probeId = '__nothing_pm_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7);
				chunkArr.push([[probeId], {}, r => { wpRequire = r; }]);
				if (wpRequire) {
					window.__webpackRequire = wpRequire;
					window.__jellyfinRequire = wpRequire;
					const found = findPlaybackManagerInRequire(wpRequire);
					if (found) return registerPlaybackManager(found);
				}
			}
		} catch (e) { }
		return null;
	}

	function clearEnsureVideoOsdTimers() {
		while (osdEnsureTimers.length) {
			clearTimeout(osdEnsureTimers.pop());
		}
	}

	function ensureVideoOsdAfterPlay() {
		clearEnsureVideoOsdTimers();
		const check = (allowForce) => {
			if (!isMounted || !isNothingActive()) return;
			const osd = document.getElementById('videoOsdPage');
			if (osd && !osd.classList.contains('hide')) {
				syncNothingVideoOsd();
				return;
			}
			const v = document.querySelector('.videoPlayerContainer video, video.htmlvideoplayer');
			const vp = document.querySelector('.videoPlayerContainer-onTop, .videoPlayerContainer');
			let vpVisible = false;
			if (vp && !vp.classList.contains('hide')) {
				try { vpVisible = getComputedStyle(vp).display !== 'none'; } catch (e) { vpVisible = false; }
			}
			const pm = cachedPlaybackManager || window.PlaybackManager || window.__jellyfinPlaybackManager;
			const playing = Boolean(
				(v && (!v.paused || v.currentTime > 0 || v.readyState >= 1 || v.currentSrc)) ||
				vpVisible ||
				(pm && typeof pm.isPlayingVideo === 'function' && pm.isPlayingVideo())
			);
			if (!playing || !allowForce) return;
			const fallbackToHash = () => {
				if (!(window.location.hash || '').toLowerCase().includes('video')) {
					window.location.hash = '#/video';
				}
			};
			try {
				const router = window.appRouter || window.parent?.appRouter || window.top?.appRouter;
				if (router && typeof router.showVideoOsd === 'function') {
					Promise.resolve(router.showVideoOsd()).catch(fallbackToHash);
				} else {
					fallbackToHash();
				}
			} catch (e) {
				fallbackToHash();
			}
		};
		osdEnsureTimers.push(setTimeout(() => check(true), 1100));
		osdEnsureTimers.push(setTimeout(() => check(true), 2400));
	}

	async function triggerItemPlay(item, opts) {
		if (!item) return;
		const itemId = typeof item === 'string' ? item : (item.Id || item.id);
		if (!itemId) return;
		stopNothingThemeVideos();
		try {
			const { userId } = getAuth();
			if (userId) detailItemCache.delete(`${userId}:${itemId}`);
		} catch (e) { }

		const serverId = (typeof item === 'object' && item.ServerId)
			|| (window.ApiClient && typeof window.ApiClient.serverId === 'function' ? window.ApiClient.serverId() : '')
			|| '';
		const startTicks = (opts && typeof opts.startPositionTicks === 'number')
			? opts.startPositionTicks
			: (typeof item === 'object' ? (item.UserData?.PlaybackPositionTicks || 0) : 0);

		// 1. Primary: Jellyfin internal PlaybackManager (Webpack captured or global)
		const pm = resolvePlaybackManager();
		if (pm && typeof pm.play === 'function') {
			const playParams = {
				ids: [itemId],
				startPositionTicks: startTicks,
				fullscreen: true
			};
			if (serverId) playParams.serverId = serverId;
			if (opts && opts.mediaSourceId) playParams.mediaSourceId = opts.mediaSourceId;
			if (opts && typeof opts.audioStreamIndex === 'number') playParams.audioStreamIndex = opts.audioStreamIndex;
			if (opts && typeof opts.subtitleStreamIndex === 'number') playParams.subtitleStreamIndex = opts.subtitleStreamIndex;
			if (
				typeof item === 'object' &&
				!opts?.mediaSourceId &&
				Array.isArray(item.MediaSources) &&
				item.MediaSources.length > 0
			) {
				playParams.items = [item];
				delete playParams.ids;
			}

			try {
				const res = pm.play(playParams);
				if (res && typeof res.then === 'function') await res;
				ensureVideoOsdAfterPlay();
				return;
			} catch (err) {
				// Retry cleanly with minimal canonical parameters
				try {
					const fallbackParams = { ids: [itemId], startPositionTicks: startTicks, fullscreen: true };
					if (serverId) fallbackParams.serverId = serverId;
					const res2 = pm.play(fallbackParams);
					if (res2 && typeof res2.then === 'function') await res2;
					ensureVideoOsdAfterPlay();
					return;
				} catch (e2) { }
			}
		}

		// 2. Fallback: Native hidden Play/Resume button on active #itemDetailPage if playing this item
		try {
			const activeId = resolveDetailItemId();
			const detailPage = getActiveDetailPage();
			if (detailPage && activeId === itemId) {
				const sel = startTicks > 0
					? '.mainDetailButtons [data-action="resume"], .mainDetailButtons .btnResume, .mainDetailButtons [data-action="play"], .mainDetailButtons .btnPlay, [data-action="resume"], .btnResume, [data-action="play"], .btnPlay'
					: '.mainDetailButtons [data-action="play"], .mainDetailButtons .btnPlay, [data-action="play"], .btnPlay, [data-action="resume"], .btnResume';
				const candidates = detailPage.querySelectorAll(sel);
				for (let i = 0; i < candidates.length; i++) {
					const btn = candidates[i];
					if (!btn.closest('.nothing-details-root')) {
						btn.click();
						ensureVideoOsdAfterPlay();
						return;
					}
				}
			}
		} catch (e) { }

		// 3. Fallback: Scoped native card button for this exact item ID
		try {
			const cards = document.querySelectorAll(`[data-id="${cssEscapeVal(itemId)}"]`);
			for (let i = 0; i < cards.length; i++) {
				if (cards[i].closest('.nothing-details-root')) continue;
				const btn = cards[i].querySelector('[data-action="resume"], [data-action="play"], .btnPlay');
				if (btn) {
					btn.click();
					ensureVideoOsdAfterPlay();
					return;
				}
			}
		} catch (e) { }

		// 4. Fallback: Jellyfin appRouter invokeItem / play
		try {
			const router = window.appRouter || window.parent?.appRouter || window.top?.appRouter;
			if (router) {
				if (typeof router.play === 'function') {
					router.play(itemId);
					return;
				}
				if (typeof router.invokeItem === 'function') {
					router.invokeItem(itemId);
					return;
				}
			}
		} catch (e) { }

		// 5. Last resort: navigate to details only if not already on this item's details page
		const targetDetailId = typeof item === 'object' ? getItemDetailId(item) : itemId;
		if (targetDetailId && resolveDetailItemId() !== targetDetailId) {
			navigateTo(`/details?id=${targetDetailId}`);
		}
	}

	function stopNothingThemeVideos() {
		const vids = document.querySelectorAll('.nd-theme-video');
		for (let i = 0; i < vids.length; i++) {
			try { vids[i].pause(); } catch (e) { }
			try { vids[i].removeAttribute('src'); vids[i].load(); } catch (e) { }
			try { vids[i].remove(); } catch (e) { }
		}
	}

	function openNothingTrailerModal(item, youtubeId, searchFallback, onCloseCb) {
		const safeYtId = sanitizeYoutubeId(youtubeId);
		if (!safeYtId) {
			if (searchFallback) {
				const q = encodeURIComponent(searchFallback);
				window.open(`https://www.youtube.com/results?search_query=${q}`, '_blank', 'noopener,noreferrer');
			}
			if (typeof onCloseCb === 'function') onCloseCb();
			return;
		}

		const existingPlayer = document.body.querySelector('.nothing-trailer-overlay');
		if (existingPlayer) {
			try { existingPlayer._closePlayer?.(false, true); } catch (e) { }
			existingPlayer.remove();
		}

		stopNothingThemeVideos();
		const playerOverlay = document.createElement('div');
		playerOverlay.className = 'nothing-trailer-overlay';
		playerOverlay.setAttribute('data-nothing-node', '1');
		playerOverlay.style.cssText = 'position:fixed;top:0;left:0;width:100vw;height:100vh;background-color:#000000;z-index:99999999;display:flex;flex-direction:column;overflow:hidden;';

		const currentOrigin = window.location.origin || 'http://localhost';
		const rawYtUrl = `https://www.youtube.com/watch?v=${safeYtId}`;
		const srcUrl = `https://www.youtube.com/embed/${safeYtId}?autoplay=1&playsinline=1&enablejsapi=1&rel=0&modestbranding=1&origin=${encodeURIComponent(currentOrigin)}`;

		const itemName = getItemDisplayTitle(item) || 'Movie';
		playerOverlay.innerHTML = `
			<div style="position:absolute;top:0;left:0;right:0;height:62px;background:linear-gradient(to bottom, rgba(0,0,0,0.92), transparent);z-index:10;display:flex;align-items:center;padding:0 18px;gap:14px;pointer-events:auto;">
				<button type="button" class="nothing-trailer-back-btn" style="background:rgba(255,255,255,0.1);border:none;color:#ffffff;border-radius:50%;width:40px;height:40px;flex-shrink:0;display:flex;align-items:center;justify-content:center;cursor:pointer;" title="Back">
					<svg width="20" height="20" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path d="M10 19l-7-7m0 0l7-7m-7 7h18" stroke-linecap="round" stroke-linejoin="round" stroke-width="2.2"></path></svg>
				</button>
				<div style="flex:1;color:#ffffff;font-family:var(--nothing-font-dot, monospace);font-size:clamp(13px, 2.2vw, 16px);font-weight:700;letter-spacing:0.14em;text-transform:uppercase;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">
					${escapeHtml(itemName)} // TRAILER
				</div>
				<a href="${escapeHtml(rawYtUrl)}" target="_blank" rel="noopener noreferrer" style="color:rgba(255,255,255,0.82);font-family:var(--nothing-font-dot, monospace);font-size:12px;letter-spacing:0.12em;text-transform:uppercase;text-decoration:none;background:rgba(255,255,255,0.1);border-radius:999px;padding:6px 14px;flex-shrink:0;">YouTube</a>
			</div>
			<div style="flex:1;width:100%;height:100%;display:flex;align-items:center;justify-content:center;position:relative;background:#000;">
				<iframe src="${escapeHtml(srcUrl)}" style="width:100%;height:100%;border:none;" allow="autoplay; encrypted-media; fullscreen; picture-in-picture; accelerometer; gyroscope" referrerpolicy="strict-origin-when-cross-origin" allowfullscreen></iframe>
			</div>
		`;

		document.body.appendChild(playerOverlay);
		document.body.classList.add('is-video-playing');

		let historyPushed = false;
		try { window.history.pushState({ nothingTrailerOpen: true }, '', window.location.href); historyPushed = true; } catch (e) { }

		let isClosed = false;
		let closeTimer = null;
		const finishRemove = () => {
			if (closeTimer) { clearTimeout(closeTimer); closeTimer = null; }
			playerOverlay.remove();
			if (!document.body.querySelector('.nothing-trailer-overlay')) {
				document.body.classList.remove('is-video-playing');
			}
			if (typeof onCloseCb === 'function') onCloseCb();
		};
		const closePlayer = (shouldPopHistory = false, immediate = false) => {
			if (isClosed) return;
			isClosed = true;
			window.removeEventListener('keydown', handleKeyDown, true);
			window.removeEventListener('popstate', handlePopState);
			window.removeEventListener('hashchange', handleHashChange);
			if (immediate) {
				finishRemove();
			} else {
				playerOverlay.style.opacity = '0';
				playerOverlay.style.transition = 'opacity 0.2s ease';
				closeTimer = setTimeout(finishRemove, 200);
			}
			if (shouldPopHistory && historyPushed) {
				try { window.history.back(); } catch (e) { }
			}
		};
		const handlePopState = () => closePlayer(false, false);
		const handleHashChange = () => closePlayer(false, false);
		const handleKeyDown = (e) => {
			const t = e.target;
			if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/i.test(t.tagName))) return;
			if (e.key === 'Escape' || e.key === 'Backspace') {
				e.preventDefault();
				e.stopPropagation();
				closePlayer(true, false);
			}
		};
		playerOverlay._closePlayer = closePlayer;

		const backBtn = playerOverlay.querySelector('.nothing-trailer-back-btn');
		if (backBtn) backBtn.addEventListener('click', () => closePlayer(true, false));
		window.addEventListener('keydown', handleKeyDown, true);
		window.addEventListener('popstate', handlePopState);
		window.addEventListener('hashchange', handleHashChange);
	}

	async function playTrailerForItem(item, onCloseCb) {
		if (!item) return;
		const startHash = window.location.hash;
		const isStillHere = () => isMounted && isNothingActive() && window.location.hash === startHash;
		const { token, userId } = getAuth();
		const base = getBaseUrl();
		const headers = authHeaders(token);
		const cfg = getNovaCfg();
		const isEp = item.Type === 'Episode';
		const targetId = isEp ? (item.SeriesId || item.Id) : item.Id;

		if (token && userId && targetId) {
			try {
				const res = await fetch(`${base}/Users/${userId}/Items/${targetId}/LocalTrailers`, { headers });
				if (!isStillHere()) return;
				if (res.ok) {
					const trailers = await res.json();
					if (!isStillHere()) return;
					if (Array.isArray(trailers) && trailers.length) {
						await triggerItemPlay(trailers[0]);
						return;
					}
				}
			} catch (e) { }
		}

		let trailerUrl = item.RemoteTrailers?.[0]?.Url || '';
		let fullItem = item;
		if (!trailerUrl && token && userId && targetId) {
			try {
				const res = await fetch(`${base}/Users/${userId}/Items/${targetId}`, { headers });
				if (!isStillHere()) return;
				if (res.ok) {
					fullItem = await res.json();
					if (!isStillHere()) return;
					trailerUrl = fullItem?.RemoteTrailers?.[0]?.Url || '';
				}
			} catch (e) { }
		}

		let youtubeId = '';
		if (trailerUrl) {
			const ytMatch = trailerUrl.match(/(?:youtu\.be\/|youtube\.com\/(?:embed\/|v\/|watch\?v=|watch\?.+&v=))([\w-]{11})/i);
			if (ytMatch && ytMatch[1]) youtubeId = sanitizeYoutubeId(ytMatch[1]);
		}

		if (!youtubeId && cfg.enableExternalMetadataProxy === true) {
			const tmdbId = fullItem?.ProviderIds?.Tmdb || fullItem?.ProviderIds?.tmdb || fullItem?.ProviderIds?.TMDB ||
				item?.ProviderIds?.Tmdb || item?.ProviderIds?.tmdb || item?.ProviderIds?.TMDB;
			if (tmdbId) {
				const mediaType = (fullItem?.Type === 'Movie' || (!isEp && item.Type === 'Movie')) ? 'movie' : 'tv';
				try {
					const res = await fetch(`${base}/NovaUI/api/tmdb-videos?tmdbId=${encodeURIComponent(tmdbId)}&type=${mediaType}`, { headers });
					if (!isStillHere()) return;
					if (res.ok) {
						const data = await res.json();
						if (!isStillHere()) return;
						if (data?.youtubeId) youtubeId = sanitizeYoutubeId(data.youtubeId);
					}
				} catch (e) { }
			}
		}

		if (!isStillHere()) return;
		const titleName = getItemDisplayTitle(item) || fullItem?.Name || 'Movie';
		const year = fullItem?.ProductionYear || item?.ProductionYear || '';
		if (youtubeId) openNothingTrailerModal(fullItem || item, youtubeId, null, onCloseCb);
		else openNothingTrailerModal(fullItem || item, null, `${titleName} ${year} Official Trailer`.trim(), onCloseCb);
	}

	/* ======================================================================
	 * SPOTLIGHT MARKUP & VERTICAL FILM-REEL CONTROLLER
	 * ====================================================================== */
	function buildSpotlightMarkup() {
		return `
			<svg class="sp-svg-defs" aria-hidden="true" focusable="false">
				<defs>
					<filter id="nothing-reel-blur-soft" x="-5%" y="-15%" width="110%" height="130%">
						<feGaussianBlur in="SourceGraphic" stdDeviation="0 4.5" />
					</filter>
					<filter id="nothing-reel-blur-fast" x="-5%" y="-25%" width="110%" height="150%">
						<feGaussianBlur in="SourceGraphic" stdDeviation="0 9.5" />
					</filter>
				</defs>
			</svg>

			<div class="sp-hero-wrapper" data-sp="hero-wrapper" style="--sp-auto-ms: ${AUTO_INTERVAL}ms">
				<div class="sp-reel-viewport" data-sp="reel-viewport">
					<div class="sp-reel-track is-instant" data-sp="reel-track"></div>
				</div>
				<div class="sp-reel-edge-fade is-top" aria-hidden="true"></div>
				<div class="sp-reel-edge-fade is-bottom" aria-hidden="true"></div>

				<button type="button" class="sp-edge-arrow is-top" data-sp="nav-arrow-up" aria-label="Previous title" title="Previous" style="display:none">
					<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 44 20" fill="currentColor" aria-hidden="true">
						<circle cx="22" cy="4" r="1.45"/>
						<circle cx="17.5" cy="7.2" r="1.4"/><circle cx="26.5" cy="7.2" r="1.4"/>
						<circle cx="13" cy="10.4" r="1.35"/><circle cx="31" cy="10.4" r="1.35"/>
						<circle cx="8.5" cy="13.6" r="1.3"/><circle cx="35.5" cy="13.6" r="1.3"/>
						<circle cx="4" cy="16.8" r="1.2"/><circle cx="40" cy="16.8" r="1.2"/>
					</svg>
				</button>
				<button type="button" class="sp-edge-arrow is-bottom" data-sp="nav-arrow-down" aria-label="Next title" title="Next" style="display:none">
					<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 44 20" fill="currentColor" aria-hidden="true">
						<circle cx="4" cy="3.2" r="1.2"/><circle cx="40" cy="3.2" r="1.2"/>
						<circle cx="8.5" cy="6.4" r="1.3"/><circle cx="35.5" cy="6.4" r="1.3"/>
						<circle cx="13" cy="9.6" r="1.35"/><circle cx="31" cy="9.6" r="1.35"/>
						<circle cx="17.5" cy="12.8" r="1.4"/><circle cx="26.5" cy="12.8" r="1.4"/>
						<circle cx="22" cy="16" r="1.45"/>
					</svg>
				</button>
				<div class="sp-reel-ruler" data-sp="reel-ruler" role="slider" tabindex="0" aria-orientation="vertical" aria-label="Spotlight slide selector" style="display:none">
					<div class="sp-ruler-counter" data-sp="ruler-counter" aria-live="polite">
						<span class="sp-ruler-cur" data-sp="ruler-cur">01</span>
						<span class="sp-ruler-sep">/</span>
						<span class="sp-ruler-tot" data-sp="ruler-tot">10</span>
					</div>
					<div class="sp-ruler-preview" data-sp="ruler-preview" aria-hidden="true">
						<span class="sp-ruler-preview-dot"></span>
						<span class="sp-ruler-preview-idx" data-sp="ruler-preview-idx">01</span>
						<span class="sp-ruler-preview-title" data-sp="ruler-preview-title"></span>
					</div>
					<div class="sp-ruler-track" data-sp="ruler-track">
						<div class="sp-ruler-ticks" data-sp="ruler-ticks"></div>
						<div class="sp-ruler-hover-tick" data-sp="ruler-hover-tick"></div>
						<div class="sp-ruler-indicator" data-sp="ruler-indicator"></div>
					</div>
				</div>
			</div>

			<div class="sp-top10-container" data-sp="top10-container">
				<div class="top10-header-wrap">
					<h2 class="top10-heading">
						<span class="top10-tag">TOP 10</span>
						<span>Top Movies &amp; Shows Today</span>
					</h2>
					<div class="top10-arrows">
						<button type="button" class="top10-arrow" data-sp="top10-arrow-left" aria-label="Scroll left">
							<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 24" width="18" height="22" fill="currentColor" aria-hidden="true">
								<circle cx="5" cy="12" r="1.5"/>
								<circle cx="8.8" cy="8.5" r="1.4"/><circle cx="8.8" cy="15.5" r="1.4"/>
								<circle cx="12.6" cy="5" r="1.3"/><circle cx="12.6" cy="19" r="1.3"/>
							</svg>
						</button>
						<button type="button" class="top10-arrow" data-sp="top10-arrow-right" aria-label="Scroll right">
							<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 24" width="18" height="22" fill="currentColor" aria-hidden="true">
								<circle cx="7.4" cy="5" r="1.3"/><circle cx="7.4" cy="19" r="1.3"/>
								<circle cx="11.2" cy="8.5" r="1.4"/><circle cx="11.2" cy="15.5" r="1.4"/>
								<circle cx="15" cy="12" r="1.5"/>
							</svg>
						</button>
					</div>
				</div>
				<div class="top10-row" data-sp="top10-row"></div>
			</div>
			<div class="sp-empty" data-sp="empty" style="display:none">Nothing to show</div>
		`;
	}

	async function initSpotlightInstance(root) {
		if (!root || root.dataset.nothingSpotlightInit === '1') return;
		root.dataset.nothingSpotlightInit = '1';

		const $ = name => root.querySelector(`[data-sp="${name}"]`);
		const novaCfg = getNovaCfg();

		let { token, userId } = getAuth();
		if (!token || !userId) {
			await new Promise(resolve => {
				let done = false;
				let waitTimer = null;
				const finish = () => {
					if (!done) {
						done = true;
						if (waitTimer) { clearTimeout(waitTimer); waitTimer = null; }
						document.removeEventListener('apiclientready', finish);
						resolve();
					}
				};
				document.addEventListener('apiclientready', finish, { once: true });
				waitTimer = setTimeout(finish, 900);
			});
			({ token, userId } = getAuth());
		}

		if (!root.isConnected || !isNothingActive()) return;

		const base = getBaseUrl();
		if (!token || !userId) {
			const emptyEl = $('empty');
			if (emptyEl) emptyEl.style.display = 'flex';
			root.dataset.nothingSpotlightInit = '0';
			return;
		}

		const headers = authHeaders(token);

		async function fetchItems() {
			let items = [];
			const api = window.ApiClient;
			const uid = userId || (api && typeof api.getCurrentUserId === 'function' ? api.getCurrentUserId() : api?._currentUserId) || '';
			const spotlightSource = String(novaCfg.spotlightSource || 'latest').toLowerCase();
			const spotlightCollectionId = String(novaCfg.spotlightCollectionId || '').trim();

			const fetchByQuery = async (apiOpts, userHttpPath, globalHttpPath, sourceTag) => {
				let out = [];
				if (api && typeof api.getItems === 'function') {
					try {
						const d = await api.getItems(uid || undefined, apiOpts);
						const raw = Array.isArray(d) ? d : (d?.Items || []);
						if (raw.length) out = raw.map(i => ({ ...i, _source: sourceTag }));
					} catch (e) { }
				}
				if (out.length === 0 && uid && userHttpPath) {
					try {
						const res = await fetch(`${base}${userHttpPath}`, { headers });
						if (res.ok) {
							const data = await res.json();
							const raw = Array.isArray(data) ? data : (data?.Items || []);
							if (raw.length) out = raw.map(i => ({ ...i, _source: sourceTag }));
						}
					} catch (e) { }
				}
				if (out.length === 0 && globalHttpPath) {
					try {
						const res = await fetch(`${base}${globalHttpPath}`, { headers });
						if (res.ok) {
							const data = await res.json();
							const raw = Array.isArray(data) ? data : (data?.Items || []);
							if (raw.length) out = raw.map(i => ({ ...i, _source: sourceTag }));
						}
					} catch (e) { }
				}
				return out;
			};

			if (spotlightSource === 'collection' && spotlightCollectionId) {
				items = await fetchByQuery(
					{ ParentId: spotlightCollectionId, Limit: 10, Recursive: true, IncludeItemTypes: 'Movie,Series', Fields: FIELDS },
					`/Users/${uid}/Items?ParentId=${encodeURIComponent(spotlightCollectionId)}&Limit=10&Recursive=true&IncludeItemTypes=Movie,Series&Fields=${FIELDS}`,
					`/Items?ParentId=${encodeURIComponent(spotlightCollectionId)}&Limit=10&Recursive=true&IncludeItemTypes=Movie,Series&Fields=${FIELDS}`,
					'collection'
				);
			} else if (spotlightSource === 'random') {
				items = await fetchByQuery(
					{ Limit: 10, Recursive: true, IncludeItemTypes: 'Movie,Series', SortBy: 'Random', Fields: FIELDS },
					`/Users/${uid}/Items?Limit=10&Recursive=true&IncludeItemTypes=Movie,Series&SortBy=Random&Fields=${FIELDS}`,
					`/Items?Limit=10&Recursive=true&IncludeItemTypes=Movie,Series&SortBy=Random&Fields=${FIELDS}`,
					'random'
				);
			} else if (spotlightSource === 'toprated') {
				items = await fetchByQuery(
					{ Limit: 10, Recursive: true, IncludeItemTypes: 'Movie,Series', SortBy: 'CommunityRating,DateCreated', SortOrder: 'Descending', Fields: FIELDS },
					`/Users/${uid}/Items?Limit=10&Recursive=true&IncludeItemTypes=Movie,Series&SortBy=CommunityRating,DateCreated&SortOrder=Descending&Fields=${FIELDS}`,
					`/Items?Limit=10&Recursive=true&IncludeItemTypes=Movie,Series&SortBy=CommunityRating,DateCreated&SortOrder=Descending&Fields=${FIELDS}`,
					'toprated'
				);
			}

			if (items.length > 0) return items;

			if (api && typeof api.getItems === 'function') {
				try {
					const d = await api.getItems(uid || undefined, {
						Limit: 10, Recursive: true, IncludeItemTypes: 'Movie,Series',
						SortBy: 'DateCreated', SortOrder: 'Descending', Fields: FIELDS
					});
					const raw = Array.isArray(d) ? d : (d?.Items || []);
					if (raw.length) items = raw.map(i => ({ ...i, _source: 'latest' }));
				} catch (e) { }
			}

			if (items.length === 0 && uid) {
				try {
					const latestRes = await fetch(`${base}/Users/${uid}/Items/Latest?Limit=10&IncludeItemTypes=Movie,Series&Fields=${FIELDS}`, { headers });
					if (latestRes.ok) {
						const latestData = await latestRes.json();
						const raw = Array.isArray(latestData) ? latestData : (latestData.Items || []);
						if (raw.length) items = raw.map(i => ({ ...i, _source: 'latest' }));
					}
				} catch (e) { }
			}

			if (items.length === 0) {
				try {
					const res = await fetch(`${base}/Items?Limit=10&Recursive=true&SortBy=DateCreated&SortOrder=Descending&IncludeItemTypes=Movie,Series&Fields=${FIELDS}`, { headers });
					if (res.ok) {
						const d = await res.json();
						const raw = Array.isArray(d) ? d : (d?.Items || []);
						if (raw.length) items = raw.map(i => ({ ...i, _source: 'latest' }));
					}
				} catch (e) { }
			}

			return items;
		}

		let items = [];
		let currentIndex = 0;
		let currentSlot = 0;
		let autoTimer = null;
		let settleTimer = null;
		let isHeroVisible = true;
		let isHeroHovered = false;
		let lastSwipeTime = 0;

		const heroEl = $('hero-wrapper');
		const trackEl = $('reel-track');
		const upBtn = $('nav-arrow-up');
		const downBtn = $('nav-arrow-down');
		const rulerEl = $('reel-ruler');
		const rulerTrackEl = $('ruler-track');
		const rulerTicksEl = $('ruler-ticks');
		const rulerIndicatorEl = $('ruler-indicator');
		const rulerHoverTickEl = $('ruler-hover-tick');
		const rulerCurEl = $('ruler-cur');
		const rulerTotEl = $('ruler-tot');
		const rulerPreviewEl = $('ruler-preview');
		const rulerPreviewIdxEl = $('ruler-preview-idx');
		const rulerPreviewTitleEl = $('ruler-preview-title');
		let rulerBound = false;
		let isRulerScrubbing = false;
		let rulerWheelLockUntil = 0;

		function isHomeVisible() {
			if (!isNothingActive() || document.hidden || !isHeroVisible || !root.isConnected) return false;
			if (root.style.display === 'none') return false;
			const ownPage = root.closest('.page, [data-role="page"]');
			if (ownPage && ownPage.classList.contains('hide')) return false;
			const ownTab = root.closest('.tabContent, .pageTabContent');
			if (ownTab && !ownTab.classList.contains('is-active')) return false;
			if (document.body.classList.contains('abyss-video-playing') || document.body.classList.contains('is-video-playing')) return false;
			if (document.querySelector('.nothing-trailer-overlay')) return false;
			return true;
		}

		function stopAuto() {
			if (autoTimer) { clearInterval(autoTimer); autoTimer = null; }
			if (heroEl) heroEl.classList.add('is-paused');
		}

		function startAuto() {
			if (autoTimer) { clearInterval(autoTimer); autoTimer = null; }
			if (items.length <= 1 || !isHomeVisible() || isHeroHovered || isRulerScrubbing) {
				if (heroEl) heroEl.classList.add('is-paused');
				return;
			}
			if (heroEl) heroEl.classList.remove('is-paused');
			autoTimer = setInterval(() => {
				if (!isHomeVisible() || isHeroHovered || isRulerScrubbing) {
					stopAuto();
					return;
				}
				stepSlide(1, false);
			}, AUTO_INTERVAL);
		}

		function getFastImageUrl(itemId, type, width = 800, quality = 80, tag = null) {
			const tokenParam = token ? `&api_key=${token}` : '';
			const tagParam = tag ? `&tag=${tag}` : '';
			return `${base}/Items/${itemId}/Images/${type}?quality=${quality}&fillWidth=${width}${tagParam}${tokenParam}`;
		}

		function getCanonicalBackdropUrl(item) {
			if (!item) return null;
			const isEp = item.Type === 'Episode';
			const backdropTargetId = isEp ? (item.SeriesId || item.Id) : item.Id;
			const dateSeed = Math.floor(Date.now() / (1000 * 60 * 60 * 24));
			const backdropTags = item.BackdropImageTags || item.SeriesBackdropImageTags || [];
			const bw = isNovaLiteMode() ? 720 : Math.min(1280, Math.max(720, Math.round((window.innerWidth || 1280) * Math.min(window.devicePixelRatio || 1, 1.5))));
			if (!isEp && backdropTags.length > 0) {
				const backdropIdx = backdropTags.length > 1 ? (dateSeed % backdropTags.length) : 0;
				const tag = backdropTags[backdropIdx];
				const tokenParam = token ? `&api_key=${token}` : '';
				const tagParam = tag ? `&tag=${tag}` : '';
				return `${base}/Items/${backdropTargetId}/Images/Backdrop/${backdropIdx}?quality=80&fillWidth=${bw}${tagParam}${tokenParam}`;
			}
			const primaryTag = isEp
				? (item.SeriesPrimaryImageTag || item.ImageTags?.Primary || null)
				: (item.ImageTags?.Primary || null);
			return getFastImageUrl(backdropTargetId, 'Primary', bw, 80, primaryTag);
		}

		function getCanonicalLogoUrl(item) {
			if (!item) return null;
			const ownLogo = item.ImageTags?.Logo;
			const parentLogo = item.ParentLogoImageTag;
			if (!ownLogo && !parentLogo) return null;
			const isEp = item.Type === 'Episode';
			if (ownLogo) {
				return getFastImageUrl(item.Id, 'Logo', 500, 85, ownLogo);
			}
			const parentLogoId = item.ParentLogoItemId || (isEp ? (item.SeriesId || item.Id) : item.Id);
			return getFastImageUrl(parentLogoId, 'Logo', 500, 85, parentLogo);
		}

		function openTrailerOverlay(item, youtubeId, searchFallback) {
			openNothingTrailerModal(item, youtubeId, searchFallback, () => {
				if (root.isConnected && isNothingActive()) startAuto();
			});
		}

		async function playSpotlightTrailer(item) {
			if (!item) return;
			stopAuto();
			const startHash = window.location.hash;
			const isStillHere = () => isMounted && isNothingActive() && root.isConnected && window.location.hash === startHash;
			const authNow = getAuth();
			const curTok = authNow.token || token;
			const curUid = authNow.userId || userId;
			const curHeaders = authHeaders(curTok);
			const isEp = item.Type === 'Episode';
			const targetId = isEp ? (item.SeriesId || item.Id) : item.Id;

			if (curTok && curUid && targetId) {
				try {
					const res = await fetch(`${base}/Users/${curUid}/Items/${targetId}/LocalTrailers`, { headers: curHeaders });
					if (!isStillHere()) return;
					if (res.ok) {
						const trailers = await res.json();
						if (!isStillHere()) return;
						if (Array.isArray(trailers) && trailers.length) {
							await triggerItemPlay(trailers[0]);
							return;
						}
					}
				} catch (e) { }
			}

			let trailerUrl = item.RemoteTrailers?.[0]?.Url || '';
			let fullItem = item;
			if (!trailerUrl && curTok && curUid && targetId) {
				try {
					const res = await fetch(`${base}/Users/${curUid}/Items/${targetId}`, { headers: curHeaders });
					if (!isStillHere()) return;
					if (res.ok) {
						fullItem = await res.json();
						if (!isStillHere()) return;
						trailerUrl = fullItem?.RemoteTrailers?.[0]?.Url || '';
					}
				} catch (e) { }
			}

			let youtubeId = '';
			if (trailerUrl) {
				const ytMatch = trailerUrl.match(/(?:youtu\.be\/|youtube\.com\/(?:embed\/|v\/|watch\?v=|watch\?.+&v=))([\w-]{11})/i);
				if (ytMatch && ytMatch[1]) youtubeId = sanitizeYoutubeId(ytMatch[1]);
			}

			if (!youtubeId && getNovaCfg().enableExternalMetadataProxy === true) {
				const tmdbId = fullItem?.ProviderIds?.Tmdb || fullItem?.ProviderIds?.tmdb || fullItem?.ProviderIds?.TMDB ||
					item?.ProviderIds?.Tmdb || item?.ProviderIds?.tmdb || item?.ProviderIds?.TMDB;
				if (tmdbId) {
					const mediaType = (fullItem?.Type === 'Movie' || (!isEp && item.Type === 'Movie')) ? 'movie' : 'tv';
					try {
						const res = await fetch(`${base}/NovaUI/api/tmdb-videos?tmdbId=${encodeURIComponent(tmdbId)}&type=${mediaType}`, { headers: curHeaders });
						if (!isStillHere()) return;
						if (res.ok) {
							const data = await res.json();
							if (!isStillHere()) return;
							if (data?.youtubeId) youtubeId = sanitizeYoutubeId(data.youtubeId);
						}
					} catch (e) { }
				}
			}

			if (!isStillHere()) return;
			const titleName = getItemDisplayTitle(item) || fullItem?.Name || 'Movie';
			const year = fullItem?.ProductionYear || item?.ProductionYear || '';
			if (youtubeId) openTrailerOverlay(fullItem || item, youtubeId);
			else openTrailerOverlay(fullItem || item, null, `${titleName} ${year} Official Trailer`.trim());
		}

		function createFilmCardElement(item, itemIdx, slotIdx) {
			const isEp = item.Type === 'Episode';
			const detailId = getItemDetailId(item);
			const detailRoute = `/details?id=${detailId}`;
			const titleText = getItemDisplayTitle(item);
			const yearText = item.ProductionYear ? String(item.ProductionYear) : '';
			const runtimeText = formatRuntime(item.RunTimeTicks);
			const directorText = getDirectorName(item);
			const genresText = Array.isArray(item.Genres) && item.Genres.length ? item.Genres.slice(0, 2).join(' / ') : '';
			const categoryText = genresText || (item.Type === 'Series' ? 'Series' : 'Feature Film');

			const card = document.createElement('article');
			card.className = 'sp-reel-card';
			card.dataset.itemIdx = String(itemIdx);
			card.dataset.slotIdx = String(slotIdx);
			card.setAttribute('tabindex', '-1');

			const backdropWrap = document.createElement('div');
			backdropWrap.className = 'sp-card-backdrop';
			const backdropImg = document.createElement('img');
			backdropImg.className = 'sp-card-backdrop-img';
			backdropImg.alt = titleText;
			backdropImg.loading = slotIdx <= CLONE_PAD + 2 ? 'eager' : 'lazy';
			backdropImg.style.objectPosition = isEp ? 'center center' : 'center 22%';
			const backdropUrl = getCanonicalBackdropUrl(item);
			const fallbackUrl = getFastImageUrl(item.Id, 'Primary', 1024, 80, item.ImageTags?.Primary || null);
			backdropImg.onerror = () => {
				backdropImg.onerror = null;
				if (backdropUrl && fallbackUrl) backdropImg.src = fallbackUrl;
			};
			backdropImg.src = backdropUrl || fallbackUrl;
			backdropWrap.appendChild(backdropImg);

			const scrim = document.createElement('div');
			scrim.className = 'sp-card-scrim';

			const overlay = document.createElement('div');
			overlay.className = 'sp-card-overlay';

			const topRow = document.createElement('div');
			topRow.className = 'sp-card-top-row';
			const yearBlock = document.createElement('div');
			yearBlock.className = 'sp-card-year-block';
			if (yearText) {
				const yearEl = document.createElement('div');
				yearEl.className = 'sp-card-year';
				yearEl.textContent = yearText;
				yearBlock.appendChild(yearEl);
			}
			const eyebrow = document.createElement('div');
			eyebrow.className = 'sp-card-eyebrow';
			if (item.OfficialRating) {
				const pill = document.createElement('span');
				pill.className = 'meta-pill';
				pill.textContent = item.OfficialRating;
				eyebrow.appendChild(pill);
			}
			if (runtimeText) {
				const pill = document.createElement('span');
				pill.className = 'meta-pill';
				pill.textContent = runtimeText;
				eyebrow.appendChild(pill);
			}
			if (!item.OfficialRating && !runtimeText && item.Type) {
				const pill = document.createElement('span');
				pill.className = 'meta-pill';
				pill.textContent = item.Type === 'Series' ? 'SERIES' : 'MOVIE';
				eyebrow.appendChild(pill);
			}
			yearBlock.appendChild(eyebrow);
			topRow.appendChild(yearBlock);

			const bottomRow = document.createElement('div');
			bottomRow.className = 'sp-card-bottom-row';

			const leftCol = document.createElement('div');
			leftCol.className = 'sp-card-left-col';

			const logoUrl = getCanonicalLogoUrl(item);
			const titleEl = document.createElement('div');
			titleEl.className = 'sp-card-title';
			titleEl.textContent = titleText;

			if (logoUrl) {
				const logoEl = document.createElement('img');
				logoEl.className = 'sp-card-logo';
				logoEl.alt = titleText;
				logoEl.loading = 'lazy';
				titleEl.style.display = 'none';
				logoEl.onerror = () => {
					logoEl.style.display = 'none';
					titleEl.style.display = 'block';
				};
				logoEl.src = logoUrl;
				leftCol.appendChild(logoEl);
			}
			leftCol.appendChild(titleEl);

			let episodePrefix = '';
			if (isEp) {
				const epParts = [];
				if (item.ParentIndexNumber != null && item.IndexNumber != null) {
					episodePrefix = `S${item.ParentIndexNumber} E${item.IndexNumber}`;
					epParts.push(episodePrefix);
				}
				if (item.Name) epParts.push(item.Name);
				if (epParts.length) {
					const epEl = document.createElement('div');
					epEl.className = 'sp-card-episode';
					epEl.textContent = epParts.join(' \u2013 ');
					leftCol.appendChild(epEl);
				}
			}

			const played = item.UserData?.PlayedPercentage;
			if (played && played > 0 && item._source === 'resume') {
				const progWrap = document.createElement('div');
				progWrap.className = 'sp-card-progress-wrap';
				const progBar = document.createElement('div');
				progBar.className = 'sp-card-progress-bar';
				progBar.style.width = `${Math.min(played, 100)}%`;
				progWrap.appendChild(progBar);
				leftCol.appendChild(progWrap);
			}

			if (item.Overview) {
				const plotEl = document.createElement('div');
				plotEl.className = 'sp-card-plot';
				plotEl.textContent = item.Overview;
				leftCol.appendChild(plotEl);
			}

			const buttonsEl = document.createElement('div');
			buttonsEl.className = 'sp-card-buttons';

			const playBtn = document.createElement('button');
			playBtn.type = 'button';
			playBtn.className = 'btn btn-play emby-button';
			const isResume = item._source === 'resume';
			const btnLabel = isResume
				? (isEp ? `Continue ${episodePrefix}` : 'Resume')
				: (isEp ? `Play ${episodePrefix}`.trim() : 'Play');
			playBtn.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" width="17" height="17" fill="currentColor" aria-hidden="true"><circle cx="4" cy="3" r="1.5"/><circle cx="4" cy="7.6" r="1.5"/><circle cx="4" cy="12.3" r="1.5"/><circle cx="4" cy="17" r="1.5"/><circle cx="8.5" cy="5.3" r="1.5"/><circle cx="8.5" cy="10" r="1.5"/><circle cx="8.5" cy="14.6" r="1.5"/><circle cx="13" cy="7.6" r="1.5"/><circle cx="13" cy="12.3" r="1.5"/><circle cx="17.2" cy="10" r="1.5"/></svg><span class="sp-nothing-label">${escapeHtml(btnLabel)}</span><span class="sp-nothing-dot is-red" aria-hidden="true"></span>`;
			playBtn.addEventListener('click', e => {
				e.preventDefault();
				e.stopPropagation();
				triggerItemPlay(item);
			});
			buttonsEl.appendChild(playBtn);

			const trailerBtn = document.createElement('button');
			trailerBtn.type = 'button';
			trailerBtn.className = 'btn btn-trailer emby-button';
			trailerBtn.setAttribute('aria-label', 'Watch Trailer');
			trailerBtn.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" width="17" height="17" fill="currentColor" aria-hidden="true"><circle cx="10" cy="2.5" r="1.35"/><circle cx="15.3" cy="4.7" r="1.35"/><circle cx="17.5" cy="10" r="1.35"/><circle cx="15.3" cy="15.3" r="1.35"/><circle cx="10" cy="17.5" r="1.35"/><circle cx="4.7" cy="15.3" r="1.35"/><circle cx="2.5" cy="10" r="1.35"/><circle cx="4.7" cy="4.7" r="1.35"/><circle cx="8.8" cy="7.8" r="1.2"/><circle cx="8.8" cy="12.2" r="1.2"/><circle cx="12.5" cy="10" r="1.2"/></svg><span class="sp-nothing-label">Trailer</span><span class="sp-nothing-dot" aria-hidden="true"></span>`;
			trailerBtn.addEventListener('click', e => {
				e.preventDefault();
				e.stopPropagation();
				playSpotlightTrailer(item);
			});
			buttonsEl.appendChild(trailerBtn);
			leftCol.appendChild(buttonsEl);

			const creditsEl = document.createElement('div');
			creditsEl.className = 'sp-card-credits';
			if (directorText) {
				const dirCol = document.createElement('div');
				dirCol.className = 'sp-credit-col';
				dirCol.innerHTML = `<span class="sp-credit-label">Director</span><span class="sp-credit-val">${escapeHtml(directorText)}</span>`;
				creditsEl.appendChild(dirCol);
			}
			const catCol = document.createElement('div');
			catCol.className = 'sp-credit-col';
			catCol.innerHTML = `<span class="sp-credit-label">Category</span><span class="sp-credit-val">${escapeHtml(categoryText)}</span>`;
			creditsEl.appendChild(catCol);
			if (!directorText && runtimeText) {
				const rtCol = document.createElement('div');
				rtCol.className = 'sp-credit-col';
				rtCol.innerHTML = `<span class="sp-credit-label">Runtime</span><span class="sp-credit-val">${escapeHtml(runtimeText)}</span>`;
				creditsEl.appendChild(rtCol);
			}
			leftCol.appendChild(creditsEl);

			const rightCol = document.createElement('div');
			rightCol.className = 'sp-card-right-col';

			if (item.CommunityRating || item.CriticRating) {
				const ratingBlock = document.createElement('div');
				ratingBlock.className = 'sp-card-rating-block';
				const ledHtml = buildLedMeterHtml(item.CommunityRating || (item.CriticRating ? item.CriticRating / 10 : 0));
				if (ledHtml) {
					const meterEl = document.createElement('div');
					meterEl.className = 'sp-card-led-meter';
					meterEl.innerHTML = ledHtml;
					ratingBlock.appendChild(meterEl);
				}
				const scoreParts = [];
				if (item.CommunityRating) scoreParts.push(`IMDb ${item.CommunityRating.toFixed(1)}`);
				if (item.CriticRating) scoreParts.push(`Critics ${Math.round(item.CriticRating)}%`);
				if (scoreParts.length) {
					const scoreEl = document.createElement('div');
					scoreEl.className = 'sp-card-score-label';
					scoreEl.textContent = scoreParts.join(' / ');
					ratingBlock.appendChild(scoreEl);
				}
				rightCol.appendChild(ratingBlock);
			}

			const tagline = Array.isArray(item.Taglines) && item.Taglines.length ? item.Taglines[0] : '';
			if (tagline) {
				const quoteEl = document.createElement('div');
				quoteEl.className = 'sp-card-quote';
				quoteEl.textContent = `\u201C${tagline}\u201D`;
				rightCol.appendChild(quoteEl);
			} else if (genresText) {
				const quoteEl = document.createElement('div');
				quoteEl.className = 'sp-card-quote';
				quoteEl.textContent = genresText;
				rightCol.appendChild(quoteEl);
			}

			const exploreBtn = document.createElement('button');
			exploreBtn.type = 'button';
			exploreBtn.className = 'sp-card-explore-btn';
			exploreBtn.innerHTML = `<span>Explore</span><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 18 18" width="15" height="15" fill="currentColor" aria-hidden="true"><circle cx="5.5" cy="3.5" r="1.25"/><circle cx="9.8" cy="3.5" r="1.25"/><circle cx="14.2" cy="3.5" r="1.35"/><circle cx="14.2" cy="7.8" r="1.25"/><circle cx="14.2" cy="12.2" r="1.25"/><circle cx="10.4" cy="7.3" r="1.25"/><circle cx="6.8" cy="10.9" r="1.25"/><circle cx="3.3" cy="14.4" r="1.25"/></svg>`;
			exploreBtn.addEventListener('click', e => {
				e.preventDefault();
				e.stopPropagation();
				navigateTo(detailRoute);
			});
			rightCol.appendChild(exploreBtn);

			bottomRow.appendChild(leftCol);
			bottomRow.appendChild(rightCol);

			overlay.appendChild(topRow);
			overlay.appendChild(bottomRow);

			card.appendChild(backdropWrap);
			card.appendChild(scrim);
			card.appendChild(overlay);

			card.addEventListener('click', e => {
				if (Date.now() - lastSwipeTime < 350) return;
				if (e.target.closest('button, a')) return;
				e.preventDefault();
				e.stopPropagation();
				const clickedSlot = Number(card.dataset.slotIdx);
				if (items.length > 1 && clickedSlot !== currentSlot) {
					stepSlide(clickedSlot > currentSlot ? 1 : -1, true);
				} else {
					navigateTo(detailRoute);
				}
			});

			return card;
		}

		function getRulerItemPosPct(idx, count) {
			if (count <= 1) return 50;
			return (idx / (count - 1)) * 100;
		}

		function updateRulerIndicator(activeIdx) {
			if (!rulerEl || items.length <= 1) return;
			const n = items.length;
			const clamped = Math.max(0, Math.min(n - 1, activeIdx));
			if (rulerCurEl) rulerCurEl.textContent = formatIndex(clamped + 1);
			if (rulerTotEl) rulerTotEl.textContent = formatIndex(n);

			const exactPct = getRulerItemPosPct(clamped, n);
			if (rulerIndicatorEl) {
				rulerIndicatorEl.style.top = `${exactPct.toFixed(3)}%`;
			}

			if (rulerTicksEl) {
				rulerTicksEl.querySelectorAll('.sp-ruler-tick.is-major').forEach(tick => {
					const tIdx = Number(tick.dataset.itemIdx);
					tick.classList.toggle('is-active', tIdx === clamped);
				});
			}

			const activeTitle = getItemDisplayTitle(items[clamped]);
			rulerEl.setAttribute('aria-valuemin', '1');
			rulerEl.setAttribute('aria-valuemax', String(n));
			rulerEl.setAttribute('aria-valuenow', String(clamped + 1));
			rulerEl.setAttribute('aria-valuetext', `${formatIndex(clamped + 1)} / ${formatIndex(n)} — ${activeTitle}`);
		}

		function showRulerPreview(idx, show) {
			if (!rulerEl || !rulerPreviewEl || items.length <= 1) return;
			if (!show) {
				rulerEl.classList.remove('is-hovering');
				return;
			}
			const n = items.length;
			const clamped = Math.max(0, Math.min(n - 1, idx));
			const pct = getRulerItemPosPct(clamped, n);
			if (rulerPreviewIdxEl) rulerPreviewIdxEl.textContent = formatIndex(clamped + 1);
			if (rulerPreviewTitleEl) rulerPreviewTitleEl.textContent = getItemDisplayTitle(items[clamped]);
			rulerPreviewEl.style.top = `${pct.toFixed(2)}%`;
			if (rulerHoverTickEl) rulerHoverTickEl.style.top = `${pct.toFixed(2)}%`;
			rulerEl.classList.add('is-hovering');
		}

		function getRulerIndexFromClientY(clientY) {
			if (!rulerTrackEl || items.length <= 1) return 0;
			const rect = rulerTrackEl.getBoundingClientRect();
			if (rect.height <= 0) return currentIndex;
			const ratio = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
			return Math.round(ratio * (items.length - 1));
		}

		function bindRulerInteractions() {
			if (!rulerEl || !rulerTrackEl || rulerBound) return;
			rulerBound = true;

			const onPointerDown = (e) => {
				if (items.length <= 1) return;
				if (e.button !== undefined && e.button !== 0 && e.pointerType === 'mouse') return;
				e.preventDefault();
				e.stopPropagation();
				isRulerScrubbing = true;
				rulerEl.classList.add('is-scrubbing');
				stopAuto();
				try { rulerTrackEl.setPointerCapture(e.pointerId); } catch (err) { }
				const idx = getRulerIndexFromClientY(e.clientY);
				showRulerPreview(idx, true);
				if (idx !== currentIndex) jumpToIndex(idx, false);
			};

			const onPointerMove = (e) => {
				if (items.length <= 1) return;
				const idx = getRulerIndexFromClientY(e.clientY);
				if (isRulerScrubbing) {
					e.preventDefault();
					e.stopPropagation();
					showRulerPreview(idx, true);
					if (idx !== currentIndex) jumpToIndex(idx, false);
				} else if (e.pointerType !== 'touch') {
					showRulerPreview(idx, true);
				}
			};

			const finishScrub = (e) => {
				if (!isRulerScrubbing) return;
				isRulerScrubbing = false;
				rulerEl.classList.remove('is-scrubbing');
				if (e && e.pointerId !== undefined) {
					try { rulerTrackEl.releasePointerCapture(e.pointerId); } catch (err) { }
				}
				if (!e || e.pointerType === 'touch') {
					showRulerPreview(currentIndex, false);
				}
				startAuto();
			};

			rulerTrackEl.addEventListener('pointerdown', onPointerDown);
			rulerTrackEl.addEventListener('pointermove', onPointerMove);
			rulerTrackEl.addEventListener('pointerup', finishScrub);
			rulerTrackEl.addEventListener('pointercancel', finishScrub);
			rulerTrackEl.addEventListener('lostpointercapture', () => finishScrub(null));

			rulerEl.addEventListener('pointerleave', () => {
				if (!isRulerScrubbing) showRulerPreview(currentIndex, false);
			});

			// Prevent hero horizontal swipe from hijacking vertical ruler touch drags
			['touchstart', 'touchmove', 'touchend'].forEach(evtName => {
				rulerEl.addEventListener(evtName, e => {
					e.stopPropagation();
				}, { passive: true });
			});

			rulerEl.addEventListener('click', e => {
				e.stopPropagation();
			});

			rulerEl.addEventListener('wheel', e => {
				if (items.length <= 1) return;
				if (Math.abs(e.deltaY) < 4) return;
				e.preventDefault();
				e.stopPropagation();
				const now = Date.now();
				if (now < rulerWheelLockUntil) return;
				rulerWheelLockUntil = now + 220;
				stepSlide(e.deltaY > 0 ? 1 : -1, true);
				showRulerPreview(currentIndex, true);
			}, { passive: false });

			rulerEl.addEventListener('keydown', e => {
				if (items.length <= 1) return;
				if (e.key === 'ArrowUp') {
					e.preventDefault();
					e.stopPropagation();
					stepSlide(-1, true);
				} else if (e.key === 'ArrowDown') {
					e.preventDefault();
					e.stopPropagation();
					stepSlide(1, true);
				} else if (e.key === 'Home') {
					e.preventDefault();
					e.stopPropagation();
					jumpToIndex(0);
				} else if (e.key === 'End') {
					e.preventDefault();
					e.stopPropagation();
					jumpToIndex(items.length - 1);
				}
			});
		}

		function buildRulerRail() {
			if (!rulerEl || !rulerTicksEl) return;
			rulerTicksEl.innerHTML = '';
			if (items.length <= 1) {
				rulerEl.style.display = 'none';
				return;
			}

			const n = items.length;
			const subdivisions = 4; // 1 major + 3 minor ticks per interval
			const totalSegments = (n - 1) * subdivisions;
			const frag = document.createDocumentFragment();

			for (let s = 0; s <= totalSegments; s++) {
				const isMajor = (s % subdivisions) === 0;
				const tick = document.createElement('span');
				tick.className = isMajor ? 'sp-ruler-tick is-major' : 'sp-ruler-tick is-minor';
				const pct = totalSegments > 0 ? (s / totalSegments) * 100 : 0;
				tick.style.top = `${pct.toFixed(3)}%`;
				if (isMajor) {
					tick.dataset.itemIdx = String(s / subdivisions);
				}
				frag.appendChild(tick);
			}

			rulerTicksEl.appendChild(frag);
			rulerEl.style.display = 'flex';
			bindRulerInteractions();
			updateRulerIndicator(currentIndex);
		}

		function applyActiveCardClasses(activeSlot, activeItemIdx) {
			if (!trackEl) return;
			const cards = trackEl.querySelectorAll('.sp-reel-card');
			cards.forEach(card => {
				const sIdx = Number(card.dataset.slotIdx);
				const iIdx = Number(card.dataset.itemIdx);
				const isMatch = sIdx === activeSlot || (items.length > 1 && iIdx === activeItemIdx && (activeSlot < CLONE_PAD || activeSlot >= CLONE_PAD + items.length));
				card.classList.toggle('is-active', isMatch);
				card.setAttribute('tabindex', sIdx === activeSlot ? '0' : '-1');
			});
			updateRulerIndicator(activeItemIdx);
		}

		function settleCloneSnapNow() {
			if (!trackEl || !heroEl || items.length <= 1) return;
			if (settleTimer) {
				clearTimeout(settleTimer);
				settleTimer = null;
			}
			trackEl.classList.remove('is-transitioning', 'is-fast-jump');
			trackEl.querySelectorAll('.sp-reel-card.is-leaving').forEach(c => c.classList.remove('is-leaving'));

			const n = items.length;
			if (currentSlot < CLONE_PAD || currentSlot >= CLONE_PAD + n) {
				const realSlot = currentIndex + CLONE_PAD;
				trackEl.classList.add('is-instant');
				heroEl.style.setProperty('--sp-slot', String(realSlot));
				currentSlot = realSlot;
				applyActiveCardClasses(currentSlot, currentIndex);
				void trackEl.offsetHeight;
				trackEl.classList.remove('is-instant');
			}
		}

		function animateToSlot(nextSlot, restartTimer) {
			if (!trackEl || !heroEl || items.length <= 1) return;

			if (settleTimer) {
				settleCloneSnapNow();
			}

			const n = items.length;
			const prevSlot = currentSlot;
			const distance = Math.abs(nextSlot - prevSlot);
			if (distance === 0) return;

			const prevCard = trackEl.querySelector(`.sp-reel-card[data-slot-idx="${prevSlot}"]`);
			if (prevCard && !isNovaLiteMode()) {
				prevCard.classList.remove('is-leaving');
				void prevCard.offsetWidth;
				prevCard.classList.add('is-leaving');
			}

			const isFastJump = distance > 1;
			const durationMs = isFastJump ? 820 : 680;
			heroEl.style.setProperty('--sp-reel-dur', `${durationMs}ms`);

			if (!isNovaLiteMode()) {
				trackEl.classList.add('is-transitioning');
				if (isFastJump) trackEl.classList.add('is-fast-jump');
			}

			currentSlot = nextSlot;
			currentIndex = ((nextSlot - CLONE_PAD) % n + n) % n;

			heroEl.style.setProperty('--sp-slot', String(currentSlot));
			applyActiveCardClasses(currentSlot, currentIndex);

			if (restartTimer) {
				stopAuto();
				startAuto();
			}

			settleTimer = setTimeout(() => {
				settleCloneSnapNow();
			}, durationMs + 35);
		}

		function stepSlide(delta, userInitiated = true) {
			if (items.length <= 1) return;
			if (userInitiated) stopAuto();
			if (settleTimer) settleCloneSnapNow();
			const targetSlot = currentSlot + (delta >= 0 ? 1 : -1);
			animateToSlot(targetSlot, userInitiated);
		}

		function jumpToIndex(targetIdx, restartTimer = true) {
			if (items.length <= 1) return;
			stopAuto();
			if (settleTimer) settleCloneSnapNow();
			const normalized = ((targetIdx % items.length) + items.length) % items.length;
			if (normalized === currentIndex) return;
			animateToSlot(normalized + CLONE_PAD, restartTimer && !isRulerScrubbing);
		}

		function buildReel() {
			if (!trackEl || !heroEl || !items.length) return;
			trackEl.innerHTML = '';

			const n = items.length;
			if (n === 1) {
				trackEl.classList.add('is-single', 'is-instant');
				trackEl.appendChild(createFilmCardElement(items[0], 0, 0));
				currentSlot = 0;
				currentIndex = 0;
				heroEl.style.setProperty('--sp-slot', '0');
				applyActiveCardClasses(0, 0);
				if (upBtn) upBtn.style.display = 'none';
				if (downBtn) downBtn.style.display = 'none';
				if (rulerEl) rulerEl.style.display = 'none';
				return;
			}

			trackEl.classList.remove('is-single');
			trackEl.classList.add('is-instant');

			const sequence = [];
			for (let i = CLONE_PAD; i >= 1; i--) {
				sequence.push((n - (i % n)) % n);
			}
			for (let i = 0; i < n; i++) {
				sequence.push(i);
			}
			for (let i = 0; i < CLONE_PAD; i++) {
				sequence.push(i % n);
			}

			sequence.forEach((itemIdx, slotIdx) => {
				trackEl.appendChild(createFilmCardElement(items[itemIdx], itemIdx, slotIdx));
			});

			currentIndex = 0;
			currentSlot = CLONE_PAD;
			heroEl.style.setProperty('--sp-slot', String(currentSlot));
			buildRulerRail();
			applyActiveCardClasses(currentSlot, currentIndex);

			if (upBtn) upBtn.style.display = 'inline-flex';
			if (downBtn) downBtn.style.display = 'inline-flex';

			requestAnimationFrame(() => {
				void trackEl.offsetHeight;
				trackEl.classList.remove('is-instant');
			});
		}

		if (upBtn) {
			upBtn.addEventListener('click', e => {
				e.preventDefault();
				e.stopPropagation();
				stepSlide(-1, true);
			});
		}
		if (downBtn) {
			downBtn.addEventListener('click', e => {
				e.preventDefault();
				e.stopPropagation();
				stepSlide(1, true);
			});
		}

		const onHeroEnter = (e) => {
			if (e && e.pointerType === 'touch') return;
			isHeroHovered = true;
			stopAuto();
		};
		const onHeroPointerMove = (e) => {
			if (!heroEl || e.pointerType === 'touch' || items.length <= 1) return;
			const rect = heroEl.getBoundingClientRect();
			if (rect.height <= 0) return;
			const relY = (e.clientY - rect.top) / rect.height;
			heroEl.classList.toggle('is-near-top', relY <= 0.28);
			heroEl.classList.toggle('is-near-bottom', relY >= 0.74);
		};
		const onHeroLeave = (e) => {
			if (e && e.pointerType === 'touch') return;
			isHeroHovered = false;
			if (heroEl) {
				heroEl.classList.remove('is-near-top', 'is-near-bottom');
			}
			startAuto();
		};
		const onHeroKeyDown = (e) => {
			if (e.target && /^(INPUT|TEXTAREA|SELECT)$/i.test(e.target.tagName)) return;
			if (e.key === 'ArrowUp') {
				e.preventDefault();
				stepSlide(-1, true);
			} else if (e.key === 'ArrowDown') {
				e.preventDefault();
				stepSlide(1, true);
			}
		};

		let touchStartX = 0;
		let touchStartY = 0;
		let touchAxis = null;

		if (heroEl) {
			heroEl.addEventListener('pointerenter', onHeroEnter);
			heroEl.addEventListener('pointermove', onHeroPointerMove, { passive: true });
			heroEl.addEventListener('pointerleave', onHeroLeave);
			heroEl.addEventListener('keydown', onHeroKeyDown);

			heroEl.addEventListener('touchstart', e => {
				e.stopPropagation();
				const t = e.touches?.[0] || e.changedTouches?.[0];
				if (!t) return;
				touchStartX = t.clientX;
				touchStartY = t.clientY;
				touchAxis = null;
			}, { passive: true });

			heroEl.addEventListener('touchmove', e => {
				e.stopPropagation();
				const t = e.touches?.[0] || e.changedTouches?.[0];
				if (!t) return;
				const dx = t.clientX - touchStartX;
				const dy = t.clientY - touchStartY;
				if (!touchAxis && (Math.abs(dx) > 8 || Math.abs(dy) > 8)) {
					touchAxis = Math.abs(dx) >= Math.abs(dy) ? 'x' : 'y';
				}
				if (touchAxis === 'x' && e.cancelable) {
					e.preventDefault();
				}
			}, { passive: false });

			heroEl.addEventListener('touchend', e => {
				e.stopPropagation();
				const t = e.changedTouches?.[0];
				if (!t) { touchAxis = null; return; }
				const diffX = t.clientX - touchStartX;
				const diffY = t.clientY - touchStartY;
				const wasHorizontal = touchAxis === 'x' || Math.abs(diffX) > Math.abs(diffY);
				touchAxis = null;
				if (wasHorizontal && Math.abs(diffX) > 36 && items.length > 1) {
					lastSwipeTime = Date.now();
					if (e.cancelable) e.preventDefault();
					stepSlide(diffX < 0 ? 1 : -1, true);
				}
			}, { passive: false });

			['swipeleft', 'swiperight'].forEach(evtName => {
				heroEl.addEventListener(evtName, e => {
					e.stopPropagation();
					if (e.cancelable) e.preventDefault();
				});
			});
		}

		async function initTop10Row(heroItems = []) {
			const topContainer = $('top10-container');
			const cfgNow = getNovaCfg();
			if (cfgNow.enableTop10Row === false) {
				if (topContainer) topContainer.style.display = 'none';
				return;
			}
			const styleMode = String(cfgNow.nothingTop10Style || 'carousel').toLowerCase() === 'interactive'
				? 'interactive'
				: 'carousel';

			let topItems = [];
			const api = window.ApiClient;
			const uid = userId || (api && typeof api.getCurrentUserId === 'function' ? api.getCurrentUserId() : api?._currentUserId) || '';
			const TOP10_FIELDS = 'CommunityRating,CriticRating,UserData,BackdropImageTags,ProductionYear,RunTimeTicks,Genres,OfficialRating,Overview,SeriesId,MediaSources';

			let raw = [];
			if (api && typeof api.getItems === 'function') {
				try {
					const data = await api.getItems(uid || undefined, {
						Limit: 30, Recursive: true, SortBy: 'DateCreated', SortOrder: 'Descending',
						IncludeItemTypes: 'Movie,Series', Fields: TOP10_FIELDS
					});
					raw = Array.isArray(data) ? data : (data?.Items || []);
				} catch (e) { }
			}
			if (!raw.length && uid) {
				try {
					const res = await fetch(`${base}/Users/${uid}/Items?Limit=30&Recursive=true&SortBy=DateCreated&SortOrder=Descending&IncludeItemTypes=Movie,Series&Fields=${TOP10_FIELDS}`, { headers });
					if (res.ok) {
						const data = await res.json();
						raw = Array.isArray(data) ? data : (data?.Items || []);
					}
				} catch (e) { }
			}

			if (!root.isConnected || !isNothingActive()) return;

			const getRating = (item) => {
				if (typeof item.CommunityRating === 'number' && item.CommunityRating > 0) return item.CommunityRating;
				if (typeof item.CriticRating === 'number' && item.CriticRating > 0) return item.CriticRating > 10 ? item.CriticRating / 10 : item.CriticRating;
				return 0;
			};

			if (raw.length) {
				topItems = raw.slice().sort((a, b) => {
					const rateA = getRating(a), rateB = getRating(b);
					if (rateB !== rateA) return rateB - rateA;
					return (b.UserData?.Rating || 0) - (a.UserData?.Rating || 0);
				}).slice(0, 10);
			}

			if (!topItems.length && heroItems.length) {
				topItems = heroItems.slice().sort((a, b) => getRating(b) - getRating(a)).slice(0, 10);
			}
			if (!topItems.length) {
				if (topContainer) topContainer.style.display = 'none';
				return;
			}

			if (styleMode === 'interactive' && topContainer) {
				renderInteractiveTop10(topContainer, topItems, base, token);
				return;
			}

			const row = $('top10-row');
			if (!row) return;
			row.innerHTML = '';

			topItems.slice(0, 10).forEach((item, idx) => {
				const card = document.createElement('div');
				card.className = 'top10-card';
				card.setAttribute('role', 'button');
				card.setAttribute('tabindex', '0');
				card.setAttribute('data-id', item.Id);

				const num = document.createElement('div');
				num.className = 'top10-num';
				num.textContent = formatIndex(idx + 1);

				const posterWrap = document.createElement('div');
				posterWrap.className = 'top10-poster-wrap';

				const poster = document.createElement('img');
				poster.className = 'top10-poster';
				poster.alt = item.Name || '';
				poster.loading = 'lazy';

				const tokenParam = token ? `&api_key=${token}` : '';
				const posterUrl = `${base}/Items/${item.Id}/Images/Primary?quality=78&fillWidth=240${tokenParam}`;
				const fallbackUrl = `${base}/Items/${item.Id}/Images/Backdrop/0?quality=78&fillWidth=240${tokenParam}`;
				poster.onerror = () => {
					poster.onerror = null;
					poster.src = fallbackUrl;
				};
				poster.src = posterUrl;

				const overlay = document.createElement('div');
				overlay.className = 'top10-card-overlay';

				const titleEl = document.createElement('div');
				titleEl.className = 'top10-overlay-title';
				titleEl.textContent = item.Name || '';

				const metaEl = document.createElement('div');
				metaEl.className = 'top10-overlay-meta';
				if (item.CommunityRating) {
					const starBadge = document.createElement('span');
					starBadge.className = 'top10-meta-badge red';
					starBadge.textContent = `${item.CommunityRating.toFixed(1)}`;
					metaEl.appendChild(starBadge);
				}

				overlay.appendChild(titleEl);
				overlay.appendChild(metaEl);
				posterWrap.appendChild(poster);
				posterWrap.appendChild(overlay);
				card.appendChild(num);
				card.appendChild(posterWrap);

				const openDetail = () => {
					navigateTo(`/details?id=${getItemDetailId(item)}`);
				};
				card.onclick = openDetail;
				card.onkeydown = (e) => {
					if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openDetail(); }
				};
				row.appendChild(card);
			});

			const leftBtn = $('top10-arrow-left');
			const rightBtn = $('top10-arrow-right');
			if (leftBtn) leftBtn.onclick = () => row.scrollBy({ left: -380, behavior: 'smooth' });
			if (rightBtn) rightBtn.onclick = () => row.scrollBy({ left: 380, behavior: 'smooth' });

			if (!row.dataset.nothingSwipeGuard) {
				row.dataset.nothingSwipeGuard = '1';
				const stopRowTouch = e => e.stopPropagation();
				const stopRowPointer = e => { if (e.pointerType !== 'mouse') e.stopPropagation(); };
				['touchstart', 'touchmove', 'touchend', 'touchcancel'].forEach(evtName => {
					row.addEventListener(evtName, stopRowTouch, { passive: true });
				});
				['pointerdown', 'pointermove', 'pointerup', 'pointercancel'].forEach(evtName => {
					row.addEventListener(evtName, stopRowPointer, { passive: true });
				});
				['swipeleft', 'swiperight'].forEach(evtName => {
					row.addEventListener(evtName, e => {
						e.stopPropagation();
						if (e.cancelable) e.preventDefault();
					});
				});
			}
		}

		items = await fetchItems();
		if (!root.isConnected || !isNothingActive()) return;

		if (!items.length) {
			const emptyEl = $('empty');
			if (emptyEl) emptyEl.style.display = 'flex';
		} else {
			const emptyEl = $('empty');
			if (emptyEl) emptyEl.style.display = 'none';
			buildReel();
			startAuto();
		}

		initTop10Row(items).catch(() => { });

		const pauseOrResume = () => {
			if (!root.isConnected) {
				try { root.__nothingCleanup?.(); } catch (e) { }
				return;
			}
			if (!isHomeVisible()) {
				stopAuto();
			} else {
				startAuto();
			}
		};

		let io = null;
		const onVisEvent = (e) => {
			isHeroVisible = Boolean(e?.detail?.visible);
			pauseOrResume();
		};
		root.addEventListener('nothing-spotlight-visibility', onVisEvent);

		if ('IntersectionObserver' in window && heroEl) {
			io = new IntersectionObserver((entries) => {
				if (!root.isConnected) {
					try { root.__nothingCleanup?.(); } catch (e) { }
					return;
				}
				for (const entry of entries) {
					isHeroVisible = entry.isIntersecting;
					pauseOrResume();
				}
			}, { threshold: 0.05 });
			io.observe(heroEl);
		}

		window.addEventListener('hashchange', pauseOrResume, { passive: true });
		document.addEventListener('visibilitychange', pauseOrResume, { passive: true });

		root.__nothingCleanup = () => {
			stopAuto();
			if (settleTimer) clearTimeout(settleTimer);
			try { if (io) io.disconnect(); } catch (e) { }
			try {
				if (heroEl) {
					heroEl.removeEventListener('pointerenter', onHeroEnter);
					heroEl.removeEventListener('pointermove', onHeroPointerMove);
					heroEl.removeEventListener('pointerleave', onHeroLeave);
					heroEl.removeEventListener('keydown', onHeroKeyDown);
				}
			} catch (e) { }
			try { root.removeEventListener('nothing-spotlight-visibility', onVisEvent); } catch (e) { }
			try { window.removeEventListener('hashchange', pauseOrResume); } catch (e) { }
			try { document.removeEventListener('visibilitychange', pauseOrResume); } catch (e) { }
		};
	}

	function renderInteractiveTop10(container, topItems, base, token) {
		if (!container || !topItems.length) return;
		const tok = token ? `&api_key=${token}` : '';
		const list = topItems.slice(0, 10);
		let activeIdx = 0;

		const getStageBackdrop = (it) => {
			if (!it) return '';
			const bdTag = Array.isArray(it.BackdropImageTags) && it.BackdropImageTags.length ? it.BackdropImageTags[0] : '';
			if (bdTag) return `${base}/Items/${encodeURIComponent(it.Id)}/Images/Backdrop/0?quality=85&fillWidth=1280&tag=${bdTag}${tok}`;
			const prTag = it.ImageTags?.Primary || '';
			return `${base}/Items/${encodeURIComponent(it.Id)}/Images/Primary?quality=82&fillWidth=900${prTag ? `&tag=${prTag}` : ''}${tok}`;
		};

		const buildMeta = (it) => {
			const parts = [];
			if (it.ProductionYear) parts.push(String(it.ProductionYear));
			const rt = formatRuntime(it.RunTimeTicks);
			if (rt) parts.push(rt.toUpperCase());
			if (Array.isArray(it.Genres) && it.Genres.length) parts.push(it.Genres.slice(0, 2).join(' / ').toUpperCase());
			if (typeof it.CommunityRating === 'number' && it.CommunityRating > 0) parts.push(`IMDb ${it.CommunityRating.toFixed(1)}`);
			return parts.join(' · ');
		};

		const getScoreStr = (it) => {
			if (typeof it.CommunityRating === 'number' && it.CommunityRating > 0) return it.CommunityRating.toFixed(1);
			if (typeof it.CriticRating === 'number' && it.CriticRating > 0) {
				return it.CriticRating > 10 ? `${Math.round(it.CriticRating)}%` : it.CriticRating.toFixed(1);
			}
			return it.ProductionYear ? String(it.ProductionYear) : '--';
		};

		container.classList.add('is-interactive-top10');
		container.innerHTML = `
			<div class="nova-n-head">
				<div class="nova-n-title">TOP 10</div>
				<div class="nova-n-meta">TOP MOVIES &amp; SHOWS // [ ${String(list.length).padStart(2, '0')} ]</div>
			</div>
			<div class="nova-t10-grid">
				<div class="nova-t10-stage" data-t10="stage">
					<img class="nova-t10-backdrop" data-t10="backdrop" alt="" />
					<div class="nova-t10-stage-content">
						<span class="nova-t10-rank-pill" data-t10="rank">RANK // 01</span>
						<h3 class="nova-t10-stage-title" data-t10="title"></h3>
						<div class="nova-t10-stage-meta" data-t10="meta"></div>
						<div class="nova-t10-actions">
							<button type="button" class="nova-t10-play" data-t10="play">
								<svg viewBox="0 0 20 20" width="16" height="16" fill="currentColor" aria-hidden="true"><circle cx="4" cy="3" r="1.5"/><circle cx="4" cy="7.6" r="1.5"/><circle cx="4" cy="12.3" r="1.5"/><circle cx="4" cy="17" r="1.5"/><circle cx="8.5" cy="5.3" r="1.5"/><circle cx="8.5" cy="10" r="1.5"/><circle cx="8.5" cy="14.6" r="1.5"/><circle cx="13" cy="7.6" r="1.5"/><circle cx="13" cy="12.3" r="1.5"/><circle cx="17.2" cy="10" r="1.5"/></svg>
								<span>PLAY</span>
								<span class="nova-t10-play-dot" aria-hidden="true"></span>
							</button>
							<button type="button" class="nova-t10-details" data-t10="details">DETAILS &rarr;</button>
						</div>
					</div>
				</div>
				<div class="nova-t10-list" data-t10="list"></div>
			</div>
		`;

		const bdImg = container.querySelector('[data-t10="backdrop"]');
		const rankEl = container.querySelector('[data-t10="rank"]');
		const titleEl = container.querySelector('[data-t10="title"]');
		const metaEl = container.querySelector('[data-t10="meta"]');
		const listEl = container.querySelector('[data-t10="list"]');
		const stageEl = container.querySelector('[data-t10="stage"]');
		const playBtn = container.querySelector('[data-t10="play"]');
		const detailsBtn = container.querySelector('[data-t10="details"]');

		function selectItem(idx) {
			activeIdx = Math.max(0, Math.min(list.length - 1, idx));
			const it = list[activeIdx];
			if (!it) return;
			if (bdImg) {
				const nextUrl = getStageBackdrop(it);
				if (bdImg.dataset.srcUrl !== nextUrl) {
					const prTag = it.ImageTags?.Primary || '';
					const primaryFallback = `${base}/Items/${encodeURIComponent(it.Id)}/Images/Primary?quality=82&fillWidth=900${prTag ? `&tag=${prTag}` : ''}${tok}`;
					bdImg.dataset.srcUrl = nextUrl;
					bdImg.style.opacity = '0.25';
					bdImg.alt = it.Name || '';
					bdImg.onload = () => {
						if (bdImg.dataset.srcUrl === nextUrl) bdImg.style.opacity = '0.92';
					};
					bdImg.onerror = () => {
						bdImg.onerror = null;
						if (nextUrl !== primaryFallback) {
							bdImg.onload = () => { bdImg.style.opacity = '0.92'; };
							bdImg.src = primaryFallback;
						} else {
							bdImg.style.opacity = '0.92';
						}
					};
					bdImg.src = nextUrl;
					if (bdImg.complete && bdImg.naturalWidth > 0) {
						bdImg.style.opacity = '0.92';
					}
				}
			}
			if (rankEl) rankEl.textContent = `RANK // ${String(activeIdx + 1).padStart(2, '0')}`;
			if (titleEl) titleEl.textContent = it.Name || '';
			if (metaEl) metaEl.textContent = buildMeta(it);

			if (listEl) {
				const rows = listEl.querySelectorAll('.nova-t10-row');
				rows.forEach((r, rIdx) => {
					r.classList.toggle('is-active', rIdx === activeIdx);
					r.setAttribute('aria-current', rIdx === activeIdx ? 'true' : 'false');
				});
			}
		}

		let lastRowPointerType = 'mouse';
		let touchRowWasActive = false;

		list.forEach((it, idx) => {
			const btn = document.createElement('button');
			btn.type = 'button';
			btn.className = 'nova-t10-row';
			btn.innerHTML = `
				<span class="nova-t10-row-dot" aria-hidden="true"></span>
				<span class="nova-t10-row-idx">${String(idx + 1).padStart(2, '0')}</span>
				<span class="nova-t10-row-name">${escapeHtml(it.Name || '')}</span>
				<span class="nova-t10-row-score">${escapeHtml(getScoreStr(it))}</span>
			`;
			btn.addEventListener('pointerdown', (e) => {
				lastRowPointerType = e.pointerType || 'mouse';
				touchRowWasActive = (idx === activeIdx);
			});
			btn.addEventListener('mouseenter', () => {
				if (lastRowPointerType === 'touch') return;
				selectItem(idx);
			});
			btn.addEventListener('focus', () => {
				if (lastRowPointerType === 'touch') return;
				selectItem(idx);
			});
			btn.addEventListener('click', (e) => {
				e.preventDefault();
				if (lastRowPointerType === 'touch') {
					const shouldNavigate = touchRowWasActive;
					lastRowPointerType = 'mouse';
					touchRowWasActive = false;
					if (shouldNavigate) {
						navigateTo(`/details?id=${getItemDetailId(it)}`);
					} else {
						selectItem(idx);
					}
					return;
				}
				if (idx === activeIdx) {
					navigateTo(`/details?id=${getItemDetailId(it)}`);
				} else {
					selectItem(idx);
				}
			});
			if (listEl) listEl.appendChild(btn);
		});

		playBtn?.addEventListener('click', (e) => {
			e.preventDefault();
			e.stopPropagation();
			const cur = list[activeIdx];
			if (cur) triggerItemPlay(cur);
		});

		detailsBtn?.addEventListener('click', (e) => {
			e.preventDefault();
			e.stopPropagation();
			const cur = list[activeIdx];
			if (cur) navigateTo(`/details?id=${getItemDetailId(cur)}`);
		});

		stageEl?.addEventListener('click', (e) => {
			if (e.target.closest('button')) return;
			const cur = list[activeIdx];
			if (cur) navigateTo(`/details?id=${getItemDetailId(cur)}`);
		});

		selectItem(0);
	}

	/* ======================================================================
	 * PERMANENT NOTHING MY MEDIA HORIZONTAL RAIL (REPLACES .section0)
	 * ====================================================================== */
	const myMediaCountsCache = new Map();
	let myMediaMountBusy = false;

	function attachHorizontalSwipeGuard(el) {
		if (!el || el.dataset.nothingSwipeGuard === '1') return;
		el.dataset.nothingSwipeGuard = '1';
		const stopTouch = (e) => e.stopPropagation();
		const stopPointer = (e) => { if (e.pointerType !== 'mouse') e.stopPropagation(); };
		['touchstart', 'touchmove', 'touchend', 'touchcancel'].forEach(evtName => {
			el.addEventListener(evtName, stopTouch, { passive: true });
		});
		['pointerdown', 'pointermove', 'pointerup', 'pointercancel'].forEach(evtName => {
			el.addEventListener(evtName, stopPointer, { passive: true });
		});
		['swipeleft', 'swiperight'].forEach(evtName => {
			el.addEventListener(evtName, (e) => {
				e.stopPropagation();
				if (e.cancelable) e.preventDefault();
			});
		});
	}

	function navigateToLibraryView(view) {
		if (!view || !view.Id) return;
		try {
			const router = window.appRouter || window.parent?.appRouter || window.top?.appRouter;
			if (router && typeof router.showItem === 'function') {
				router.showItem(view);
				return;
			}
		} catch (e) { }
		const colType = String(view.CollectionType || '').toLowerCase();
		if (colType === 'movies') navigateTo(`/movies.html?topParentId=${encodeURIComponent(view.Id)}`);
		else if (colType === 'tvshows') navigateTo(`/tv.html?topParentId=${encodeURIComponent(view.Id)}`);
		else if (colType === 'music') navigateTo(`/music.html?topParentId=${encodeURIComponent(view.Id)}`);
		else if (colType === 'livetv') navigateTo(`/livetv.html?topParentId=${encodeURIComponent(view.Id)}`);
		else navigateTo(`/list.html?parentId=${encodeURIComponent(view.Id)}`);
	}

	function teardownMyMediaRail() {
		document.querySelectorAll('#nova-nothing-mymedia').forEach(el => {
			try { el.remove(); } catch (e) { }
		});
		if (document.body) document.body.classList.remove('nova-nothing-home-mounted');
	}

	function getActiveHomeTab() {
		const tabs = document.querySelectorAll('#indexPage #homeTab, .homePage #homeTab');
		if (!tabs.length) return null;
		for (let i = tabs.length - 1; i >= 0; i--) {
			const t = tabs[i];
			const p = t.closest('.page, [data-role="page"]');
			if (p && p.classList.contains('hide')) continue;
			if (t.classList.contains('is-active') || t.offsetWidth > 0 || t.offsetHeight > 0) return t;
		}
		for (let i = tabs.length - 1; i >= 0; i--) {
			const p = tabs[i].closest('.page, [data-role="page"]');
			if (!p || !p.classList.contains('hide')) return tabs[i];
		}
		return tabs[tabs.length - 1];
	}

	async function mountNothingMyMediaRail() {
		if (!isMounted || !isNothingActive()) {
			teardownMyMediaRail();
			return;
		}
		const homeTab = getActiveHomeTab();
		if (!homeTab) return;

		const { token: curToken, userId: curUserId } = getAuth();
		const uidKey = String(curUserId || '');

		// Ensure existing rail stays in the exact slot right above Top 10 / .sections
		const existing = homeTab.querySelector('#nova-nothing-mymedia');
		const spotlightRoot = homeTab.querySelector('#nothing-spotlight-root');
		const top10El = spotlightRoot ? spotlightRoot.querySelector('[data-sp="top10-container"]') : null;
		if (existing && existing.dataset.viewsLoaded === '1' && existing.dataset.userId === uidKey && uidKey) {
			if (spotlightRoot && top10El && existing.parentNode !== spotlightRoot) {
				spotlightRoot.insertBefore(existing, top10El);
			}
			if (document.body) document.body.classList.add('nova-nothing-home-mounted');
			return;
		}
		if (myMediaMountBusy) return;
		myMediaMountBusy = true;

		try {
			const views = await getNothingUserViews();
			if (!isMounted || !isNothingActive() || !homeTab.isConnected || !views.length) return;

			let railSection = homeTab.querySelector('#nova-nothing-mymedia');
			if (!railSection) {
				railSection = document.createElement('section');
				railSection.id = 'nova-nothing-mymedia';
				railSection.className = 'nova-n-mymedia';
				railSection.setAttribute('data-nothing-node', '1');
			}

			railSection.innerHTML = `
				<div class="nova-n-head">
					<div class="nova-n-title">MY MEDIA</div>
					<div class="nova-n-meta">LIBRARIES // [ ${String(views.length).padStart(2, '0')} ]</div>
				</div>
				<div class="nova-n-rail" data-mm="rail"></div>
			`;

			const railEl = railSection.querySelector('[data-mm="rail"]');
			attachHorizontalSwipeGuard(railSection);
			if (railEl) attachHorizontalSwipeGuard(railEl);
			const { token, userId } = getAuth();
			const base = getBaseUrl();
			const headers = token ? authHeaders(token) : {};

			views.forEach((v, idx) => {
				const btn = document.createElement('button');
				btn.type = 'button';
				btn.className = 'nova-n-lib';
				btn.setAttribute('data-lib-id', v.Id);
				const countCacheKey = `${userId || ''}:${v.Id}`;
				const cachedCount = myMediaCountsCache.get(countCacheKey);
				const countLabel = typeof cachedCount === 'number' ? String(cachedCount) : '';
				btn.innerHTML = `
					<span class="nova-n-lib-idx">${String(idx + 1).padStart(2, '0')}</span>
					<span class="nova-n-lib-name">${escapeHtml(v.Name || 'LIBRARY')}</span>
					<span class="nova-n-lib-count" data-mm-count="${escapeHtml(v.Id)}">${escapeHtml(countLabel)}</span>
					<span class="nova-n-lib-dot" aria-hidden="true"></span>
				`;
				const cEl = btn.querySelector('.nova-n-lib-count');
				btn.addEventListener('click', (e) => {
					e.preventDefault();
					navigateToLibraryView(v);
				});
				if (railEl) railEl.appendChild(btn);

				// Fetch exact library item count asynchronously if not cached
				if (cachedCount === undefined && token && userId) {
					const colType = String(v.CollectionType || '').toLowerCase();
					let typeFilter = '';
					if (colType === 'movies') typeFilter = '&IncludeItemTypes=Movie';
					else if (colType === 'tvshows') typeFilter = '&IncludeItemTypes=Series';
					else if (colType === 'music') typeFilter = '&IncludeItemTypes=MusicAlbum';
					else if (colType === 'boxsets') typeFilter = '&IncludeItemTypes=BoxSet';
					fetch(`${base}/Users/${encodeURIComponent(userId)}/Items?ParentId=${encodeURIComponent(v.Id)}&Recursive=true&Limit=0${typeFilter}`, { headers })
						.then(r => (r.ok ? r.json() : null))
						.then(d => {
							const cnt = Number(d?.TotalRecordCount);
							if (Number.isFinite(cnt) && cnt >= 0) {
								myMediaCountsCache.set(countCacheKey, cnt);
								if (cEl && cEl.isConnected) cEl.textContent = String(cnt);
							}
						})
						.catch(() => { });
				}
			});

			railSection.dataset.viewsLoaded = '1';
			railSection.dataset.userId = String(userId || '');

			// Place right between Spotlight Hero and Top 10 (or at top of #homeTab if Spotlight is off)
			const spNow = homeTab.querySelector('#nothing-spotlight-root');
			const t10Now = spNow ? spNow.querySelector('[data-sp="top10-container"]') : null;
			if (spNow && t10Now) {
				spNow.insertBefore(railSection, t10Now);
			} else if (spNow) {
				spNow.appendChild(railSection);
			} else {
				const sections = homeTab.querySelector('.sections');
				if (sections && sections.parentNode === homeTab) {
					homeTab.insertBefore(railSection, sections);
				} else {
					homeTab.insertBefore(railSection, homeTab.firstChild);
				}
			}

			if (document.body) document.body.classList.add('nova-nothing-home-mounted');
		} finally {
			myMediaMountBusy = false;
		}
	}

	function getSpotlightRenderSig() {
		const c = getNovaCfg();
		return JSON.stringify([
			isNothingActive(),
			c.enableSpotlight !== false,
			c.enableTop10Row !== false,
			String(c.nothingTop10Style || 'carousel').toLowerCase(),
			String(c.spotlightSource || 'latest').toLowerCase(),
			String(c.spotlightCollectionId || '').trim(),
			isNovaLiteMode(),
			String(getAuth().userId || '')
		]);
	}

	function teardownSpotlight() {
		const roots = document.querySelectorAll('#nothing-spotlight-root');
		for (let i = 0; i < roots.length; i++) {
			const r = roots[i];
			const rail = r.querySelector('#nova-nothing-mymedia');
			if (rail && isMounted && isNothingActive()) {
				const tab = r.closest('#homeTab');
				if (tab) {
					const sections = tab.querySelector('.sections');
					if (sections && sections.parentNode === tab) tab.insertBefore(rail, sections);
					else tab.insertBefore(rail, tab.firstChild);
				}
			}
			try {
				if (typeof r.__nothingCleanup === 'function') r.__nothingCleanup();
			} catch (e) { }
			r.remove();
		}
		if (!document.querySelector('#nova-nothing-mymedia') && document.body) {
			document.body.classList.remove('nova-nothing-home-mounted');
		}
	}

	function mountSpotlight(forceRebuild) {
		const cfg = getNovaCfg();
		if (!isNothingActive() || cfg.enableSpotlight === false) {
			teardownSpotlight();
			return;
		}

		const homeTabs = document.querySelectorAll('#indexPage #homeTab, .homePage #homeTab');
		const targetSig = getSpotlightRenderSig();
		const curUid = String(getAuth().userId || '');

		for (let i = 0; i < homeTabs.length; i++) {
			const homeTab = homeTabs[i];
			let root = homeTab.querySelector('#nothing-spotlight-root');
			let rescuedRail = null;

			if (root && (forceRebuild || root.__nothingRenderedSig !== targetSig)) {
				const rail = root.querySelector('#nova-nothing-mymedia');
				if (rail && rail.dataset.userId === curUid && curUid) {
					rescuedRail = rail;
					rail.remove();
				}
				try { if (typeof root.__nothingCleanup === 'function') root.__nothingCleanup(); } catch (e) { }
				root.remove();
				root = null;
			}

			let createdNewRoot = false;
			if (!root) {
				createdNewRoot = true;
				root = document.createElement('div');
				root.id = 'nothing-spotlight-root';
				root.className = 'nothing-spotlight-root';
				root.setAttribute('data-nothing-node', '1');
				root.innerHTML = buildSpotlightMarkup();
				root.__nothingRenderedSig = targetSig;

				if (rescuedRail) {
					const t10El = root.querySelector('[data-sp="top10-container"]');
					if (t10El) root.insertBefore(rescuedRail, t10El);
					else root.appendChild(rescuedRail);
				}

				const sections = homeTab.querySelector('.sections');
				if (sections && sections.parentNode === homeTab) {
					homeTab.insertBefore(root, sections);
				} else {
					homeTab.insertBefore(root, homeTab.firstChild);
				}
				initSpotlightInstance(root).catch(() => { });
				if (!rescuedRail) {
					mountNothingMyMediaRail().catch(() => { });
				}
			} else if (root.dataset.nothingSpotlightInit === '0') {
				const authNow = getAuth();
				if (authNow.token && authNow.userId) {
					initSpotlightInstance(root).catch(() => { });
				}
			}

			if (homeTab.dataset.nothingTabObserved !== 'true') {
				homeTab.dataset.nothingTabObserved = 'true';
				(function (tab) {
					const parentPage = tab.closest('.page, [data-role="page"]');
					if (parentPage) {
						const allTabs = parentPage.querySelectorAll('.tabContent, .pageTabContent');
						let anyActive = false;
						for (let j = 0; j < allTabs.length; j++) {
							if (allTabs[j].classList.contains('is-active')) {
								anyActive = true;
								break;
							}
						}
						if (!anyActive) tab.classList.add('is-active');
					}

					const syncDisplay = () => {
						const active = tab.classList.contains('is-active');
						const curRoot = tab.querySelector('#nothing-spotlight-root');
						if (!curRoot || !curRoot.isConnected) return;
						curRoot.style.display = active ? 'block' : 'none';
						try {
							curRoot.dispatchEvent(new CustomEvent('nothing-spotlight-visibility', { detail: { visible: active } }));
						} catch (e) { }
					};

					syncDisplay();
					try {
						const tabObs = new MutationObserver(() => {
							if (!tab.isConnected) {
								try { tabObs.disconnect(); } catch (e) { }
								return;
							}
							syncDisplay();
						});
						tabObs.observe(tab, { attributes: true, attributeFilter: ['class'] });
						addCleanup(() => {
							try { tabObs.disconnect(); } catch (e) { }
							delete tab.dataset.nothingTabObserved;
						});
					} catch (e) { }
				})(homeTab);
			} else if (createdNewRoot) {
				const active = homeTab.classList.contains('is-active');
				root.style.display = active ? 'block' : 'none';
				try {
					root.dispatchEvent(new CustomEvent('nothing-spotlight-visibility', { detail: { visible: active } }));
				} catch (e) { }
			}
		}
	}

	/* ======================================================================
	 * BESPOKE NOTHING DOT-MATRIX HEADER ICONS
	 * ====================================================================== */
	const NOTHING_HEADER_ICONS = {
		back: '<svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><circle cx="4" cy="10" r="1.35" class="nothing-dot-accent"/><circle cx="7.2" cy="6.8" r="1.25"/><circle cx="7.2" cy="13.2" r="1.25"/><circle cx="10.4" cy="3.8" r="1.2"/><circle cx="10.4" cy="16.2" r="1.2"/><circle cx="8" cy="10" r="1.25"/><circle cx="12" cy="10" r="1.25"/><circle cx="16" cy="10" r="1.25"/></svg>',
		home: '<svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><circle cx="10" cy="3.2" r="1.3" class="nothing-dot-accent"/><circle cx="6.8" cy="6.2" r="1.2"/><circle cx="13.2" cy="6.2" r="1.2"/><circle cx="3.8" cy="9.2" r="1.2"/><circle cx="16.2" cy="9.2" r="1.2"/><circle cx="5.2" cy="12.5" r="1.2"/><circle cx="14.8" cy="12.5" r="1.2"/><circle cx="5.2" cy="16" r="1.2"/><circle cx="8.4" cy="16" r="1.2"/><circle cx="11.6" cy="16" r="1.2"/><circle cx="14.8" cy="16" r="1.2"/><circle cx="10" cy="12.5" r="1.15"/></svg>',
		menu: '<svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><circle cx="4" cy="5.5" r="1.25"/><circle cx="8" cy="5.5" r="1.25"/><circle cx="12" cy="5.5" r="1.25"/><circle cx="16" cy="5.5" r="1.25"/><circle cx="4" cy="10" r="1.25" class="nothing-dot-accent"/><circle cx="8" cy="10" r="1.25"/><circle cx="12" cy="10" r="1.25"/><circle cx="16" cy="10" r="1.25"/><circle cx="4" cy="14.5" r="1.25"/><circle cx="8" cy="14.5" r="1.25"/><circle cx="12" cy="14.5" r="1.25"/><circle cx="16" cy="14.5" r="1.25"/></svg>',
		search: '<svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><circle cx="8.5" cy="3.5" r="1.2"/><circle cx="12" cy="5" r="1.2"/><circle cx="13.5" cy="8.5" r="1.2"/><circle cx="12" cy="12" r="1.2"/><circle cx="8.5" cy="13.5" r="1.2"/><circle cx="5" cy="12" r="1.2"/><circle cx="3.5" cy="8.5" r="1.2"/><circle cx="5" cy="5" r="1.2"/><circle cx="14.3" cy="14.3" r="1.25"/><circle cx="16.7" cy="16.7" r="1.35" class="nothing-dot-accent"/></svg>',
		cast: '<svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><circle cx="3.5" cy="4.5" r="1.2"/><circle cx="7.2" cy="4.5" r="1.2"/><circle cx="11" cy="4.5" r="1.2"/><circle cx="14.8" cy="4.5" r="1.2"/><circle cx="16.8" cy="7.5" r="1.2"/><circle cx="16.8" cy="11.2" r="1.2"/><circle cx="16.8" cy="15" r="1.2"/><circle cx="13.2" cy="15" r="1.2"/><circle cx="3.8" cy="15" r="1.45" class="nothing-dot-accent"/><circle cx="3.8" cy="11.5" r="1.1"/><circle cx="6.8" cy="12.5" r="1.1"/><circle cx="7.5" cy="15" r="1.1"/><circle cx="3.8" cy="8.2" r="1.05"/><circle cx="8.8" cy="9.8" r="1.05"/><circle cx="10.4" cy="15" r="1.05"/></svg>',
		sync: '<svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><circle cx="7" cy="6.2" r="1.35"/><circle cx="13" cy="6.2" r="1.35" class="nothing-dot-accent"/><circle cx="4.2" cy="10.4" r="1.2"/><circle cx="7" cy="9.8" r="1.2"/><circle cx="9.8" cy="10.4" r="1.2"/><circle cx="13" cy="9.8" r="1.2"/><circle cx="15.8" cy="10.4" r="1.2"/><circle cx="3.5" cy="14" r="1.2"/><circle cx="6.8" cy="14" r="1.2"/><circle cx="10" cy="14" r="1.2"/><circle cx="13.2" cy="14" r="1.2"/><circle cx="16.5" cy="14" r="1.2"/></svg>',
		user: '<svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><circle cx="10" cy="4.2" r="1.2"/><circle cx="7.6" cy="6.2" r="1.2"/><circle cx="12.4" cy="6.2" r="1.2"/><circle cx="10" cy="8.2" r="1.2" class="nothing-dot-accent"/><circle cx="6.8" cy="12.4" r="1.2"/><circle cx="10" cy="11.8" r="1.2"/><circle cx="13.2" cy="12.4" r="1.2"/><circle cx="4.4" cy="15.4" r="1.25"/><circle cx="7.6" cy="15.4" r="1.2"/><circle cx="12.4" cy="15.4" r="1.2"/><circle cx="15.6" cy="15.4" r="1.25"/></svg>',
		dice: '<svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><circle cx="4" cy="4" r="1.15"/><circle cx="8" cy="4" r="1.15"/><circle cx="12" cy="4" r="1.15"/><circle cx="16" cy="4" r="1.15"/><circle cx="4" cy="8" r="1.15"/><circle cx="16" cy="8" r="1.15"/><circle cx="4" cy="12" r="1.15"/><circle cx="16" cy="12" r="1.15"/><circle cx="4" cy="16" r="1.15"/><circle cx="8" cy="16" r="1.15"/><circle cx="12" cy="16" r="1.15"/><circle cx="16" cy="16" r="1.15"/><circle cx="7.6" cy="7.6" r="1.2"/><circle cx="12.4" cy="12.4" r="1.2"/><circle cx="10" cy="10" r="1.3" class="nothing-dot-accent"/></svg>',
		bell: '<svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><circle cx="10" cy="3.5" r="1.25" class="nothing-dot-accent"/><circle cx="7.2" cy="6.2" r="1.2"/><circle cx="12.8" cy="6.2" r="1.2"/><circle cx="5.8" cy="9.6" r="1.2"/><circle cx="14.2" cy="9.6" r="1.2"/><circle cx="4.5" cy="13" r="1.2"/><circle cx="8.2" cy="13" r="1.2"/><circle cx="11.8" cy="13" r="1.2"/><circle cx="15.5" cy="13" r="1.2"/><circle cx="10" cy="16.4" r="1.35"/></svg>',
		more: '<svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><circle cx="10" cy="4.5" r="1.65"/><circle cx="10" cy="10" r="1.65" class="nothing-dot-accent"/><circle cx="10" cy="15.5" r="1.65"/></svg>'
	};

	function resolveHeaderIconKey(btn) {
		if (!btn) return null;
		if (btn.classList.contains('headerUserButtonRound')) return null;
		if (btn.querySelector('img')) return null;
		try {
			const bg = btn.style && btn.style.backgroundImage;
			if (bg && bg !== 'none') return null;
		} catch (e) { }

		const cls = String(btn.className || '').toLowerCase();
		if (cls.includes('headerbackbutton') || cls.includes('headerbutton-back')) return 'back';
		if (cls.includes('headerhomebutton')) return 'home';
		if (cls.includes('maindrawerbutton')) return 'menu';
		if (cls.includes('headersearchbutton')) return 'search';
		if (cls.includes('headercastbutton')) return 'cast';
		if (cls.includes('headersyncplaybutton')) return 'sync';
		if (cls.includes('headeruserbutton')) return 'user';

		const iconEl = btn.querySelector('.material-icons, .material-icons-round, .material-symbols-rounded, span, i');
		const iconCls = String(iconEl?.className || '').toLowerCase();
		const iconTxt = String(iconEl?.textContent || '').trim().toLowerCase();
		const title = String(btn.getAttribute('title') || btn.getAttribute('aria-label') || '').toLowerCase();

		if (iconCls.includes('arrow_back') || iconTxt === 'arrow_back') return 'back';
		if (iconCls.includes('home') || iconTxt === 'home') return 'home';
		if (iconCls.includes('menu') || iconTxt === 'menu') return 'menu';
		if (iconCls.includes('search') || iconTxt === 'search') return 'search';
		if (iconCls.includes('cast') || iconTxt.includes('cast')) return 'cast';
		if (iconCls.includes('group') || iconTxt.includes('group')) return 'sync';
		if (iconCls.includes('person') || iconTxt === 'person' || iconTxt === 'account_circle') return 'user';
		if (iconCls.includes('casino') || iconCls.includes('shuffle') || iconTxt === 'casino' || iconTxt === 'shuffle' || title.includes('random')) return 'dice';
		if (iconCls.includes('notification') || iconTxt.includes('notification')) return 'bell';
		if (iconCls.includes('more_vert') || iconTxt === 'more_vert') return 'more';
		return null;
	}

	function enhanceHeaderIcons() {
		if (!isMounted || !isNothingActive()) return;
		const header = document.querySelector('.skinHeader:not(.osdHeader)');
		if (!header) return;
		const buttons = header.querySelectorAll('button.headerButton, button.mainDrawerButton, .headerLeft button, .headerRight button');
		for (let i = 0; i < buttons.length; i++) {
			const btn = buttons[i];
			const hasBgImg = Boolean(btn.style && btn.style.backgroundImage && btn.style.backgroundImage !== 'none');
			const key = (btn.classList.contains('headerUserButtonRound') || btn.querySelector('img') || hasBgImg)
				? null
				: resolveHeaderIconKey(btn);
			if (!key || !NOTHING_HEADER_ICONS[key]) {
				const stale = btn.querySelector('.nothing-hdr-svg');
				if (stale) stale.remove();
				btn.removeAttribute('data-nothing-icon-btn');
				btn.removeAttribute('data-nothing-icon-key');
				continue;
			}
			if (btn.getAttribute('data-nothing-icon-key') === key && btn.querySelector('.nothing-hdr-svg')) continue;

			const prev = btn.querySelector('.nothing-hdr-svg');
			if (prev) prev.remove();

			const wrap = document.createElement('span');
			wrap.className = 'nothing-hdr-svg';
			wrap.setAttribute('data-nothing-node', '1');
			wrap.setAttribute('aria-hidden', 'true');
			wrap.innerHTML = NOTHING_HEADER_ICONS[key];

			btn.setAttribute('data-nothing-icon-btn', '1');
			btn.setAttribute('data-nothing-icon-key', key);
			btn.appendChild(wrap);
		}
	}

	function restoreHeaderIcons() {
		const btns = document.querySelectorAll('[data-nothing-icon-btn="1"]');
		for (let i = 0; i < btns.length; i++) {
			btns[i].removeAttribute('data-nothing-icon-btn');
			btns[i].removeAttribute('data-nothing-icon-key');
		}
		const cardBtns = document.querySelectorAll('[data-nothing-card-icon-btn="1"]');
		for (let i = 0; i < cardBtns.length; i++) {
			cardBtns[i].removeAttribute('data-nothing-card-icon-btn');
			cardBtns[i].removeAttribute('data-nothing-card-icon-key');
		}
	}

	/* ======================================================================
	 * BESPOKE NOTHING DOT-MATRIX CARD ACTION ICONS (CHECK / FAVORITE / MORE)
	 * ====================================================================== */
	const NOTHING_CARD_ACTION_ICONS = {
		check: '<svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><circle cx="3.8" cy="10.4" r="1.25"/><circle cx="6.1" cy="12.7" r="1.25"/><circle cx="8.4" cy="15" r="1.4" class="nothing-dot-accent"/><circle cx="10.7" cy="12.4" r="1.25"/><circle cx="12.9" cy="9.8" r="1.25"/><circle cx="15.1" cy="7.2" r="1.25"/><circle cx="17.2" cy="4.8" r="1.2"/></svg>',
		favorite: '<svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><circle cx="6.7" cy="5.2" r="1.2"/><circle cx="13.3" cy="5.2" r="1.2"/><circle cx="4.1" cy="7.6" r="1.2"/><circle cx="10" cy="7.6" r="1.2"/><circle cx="15.9" cy="7.6" r="1.2"/><circle cx="4.8" cy="10.6" r="1.2"/><circle cx="15.2" cy="10.6" r="1.2"/><circle cx="7.2" cy="13.2" r="1.2"/><circle cx="12.8" cy="13.2" r="1.2"/><circle cx="10" cy="15.8" r="1.4" class="nothing-dot-accent"/></svg>',
		more: '<svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><circle cx="10" cy="4.6" r="1.55"/><circle cx="10" cy="10" r="1.55" class="nothing-dot-accent"/><circle cx="10" cy="15.4" r="1.55"/></svg>'
	};

	function resolveCardActionIconKey(btn) {
		if (!btn) return null;
		const isAttr = String(btn.getAttribute('is') || '').toLowerCase();
		const actionAttr = String(btn.getAttribute('data-action') || '').toLowerCase();
		if (isAttr === 'emby-playstatebutton' || btn.hasAttribute('data-played')) return 'check';
		if (isAttr === 'emby-ratingbutton' || btn.hasAttribute('data-likes')) return 'favorite';
		if (actionAttr === 'menu') return 'more';

		const iconEl = btn.querySelector('.material-icons, .material-icons-round, .material-symbols-rounded, span, i');
		const iconCls = String(iconEl?.className || '').toLowerCase();
		const iconTxt = String(iconEl?.textContent || '').trim().toLowerCase();
		const title = String(btn.getAttribute('title') || btn.getAttribute('aria-label') || '').toLowerCase();

		if (iconCls.includes('check') || iconTxt === 'check' || title.includes('played') || title.includes('watched')) return 'check';
		if (iconCls.includes('favorite') || iconTxt.includes('favorite') || title.includes('favorite')) return 'favorite';
		if (iconCls.includes('more_vert') || iconTxt === 'more_vert' || title.includes('more')) return 'more';
		return null;
	}

	function enhanceHomeCardIcons(scope) {
		if (!isMounted || !isNothingActive()) return;
		const rootScope = (scope && typeof scope.querySelectorAll === 'function') ? scope : document;
		const buttons = rootScope.querySelectorAll('#indexPage .cardOverlayButton-br button, .homePage .cardOverlayButton-br button');
		for (let i = 0; i < buttons.length; i++) {
			const btn = buttons[i];
			const key = resolveCardActionIconKey(btn);
			if (!key || !NOTHING_CARD_ACTION_ICONS[key]) continue;
			if (btn.getAttribute('data-nothing-card-icon-key') === key && btn.querySelector('.nothing-card-svg')) continue;

			const prev = btn.querySelector('.nothing-card-svg');
			if (prev) prev.remove();

			const wrap = document.createElement('span');
			wrap.className = 'nothing-card-svg';
			wrap.setAttribute('data-nothing-node', '1');
			wrap.setAttribute('aria-hidden', 'true');
			wrap.innerHTML = NOTHING_CARD_ACTION_ICONS[key];

			btn.setAttribute('data-nothing-card-icon-btn', '1');
			btn.setAttribute('data-nothing-card-icon-key', key);
			btn.appendChild(wrap);
		}
	}

	/* ======================================================================
	 * FLOATING HEADER SCROLL STATE, DRAWER BRAND & SEARCH ENHANCEMENTS
	 * ====================================================================== */
	function syncHeaderScrollState() {
		if (!isMounted || !isNothingActive()) return;
		const scrolled = (window.scrollY || document.documentElement.scrollTop || 0) > 36;
		document.documentElement.classList.toggle('nothing-header-scrolled', scrolled);
	}

	function enhanceDrawerBrand() {
		if (!isMounted || !isNothingActive()) return;
		const drawers = document.querySelectorAll('.mainDrawer');
		for (let i = 0; i < drawers.length; i++) {
			const drawer = drawers[i];
			const scrollWrap = drawer.querySelector('.mainDrawer-scrollContainer, .scrollContainer');
			if (!scrollWrap) continue;
			if (scrollWrap.querySelector('.nothing-drawer-brand') || scrollWrap.querySelector('.adminDrawerLogo')) continue;

			const brand = document.createElement('div');
			brand.className = 'nothing-drawer-brand';
			brand.setAttribute('data-nothing-node', '1');
			brand.innerHTML =
				'<span class="nothing-drawer-brand-title"><span>NOTHING</span><span class="nothing-drawer-brand-dot" aria-hidden="true"></span></span>' +
				'<span class="nothing-drawer-brand-tag">MEDIA</span>';
			scrollWrap.insertBefore(brand, scrollWrap.firstChild);
		}
	}

	function enhanceSearchPage() {
		if (!isMounted || !isNothingActive()) return;
		const searchPage = document.querySelector('#searchPage:not(.hide)');
		if (!searchPage) return;

		const fieldsInner = searchPage.querySelector('.searchFieldsInner');
		const input = searchPage.querySelector('#searchTextInput');
		if (input) {
			if (!input.getAttribute('placeholder')) {
				input.setAttribute('placeholder', 'SEARCH LIBRARY...');
			}
			if (input.dataset.nothingSearchBound !== '1') {
				input.dataset.nothingSearchBound = '1';
				const onSearchEsc = (e) => {
					if (!isMounted || !isNothingActive()) return;
					if (e.key === 'Escape') {
						if (input.value) {
							const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
							if (setter) setter.call(input, '');
							else input.value = '';
							input.dispatchEvent(new Event('input', { bubbles: true }));
						} else {
							input.blur();
						}
					}
				};
				input.addEventListener('keydown', onSearchEsc);
				addCleanup(() => {
					try { input.removeEventListener('keydown', onSearchEsc); } catch (e) { }
					try { delete input.dataset.nothingSearchBound; } catch (e) { }
				});
			}
		}

		if (fieldsInner && !fieldsInner.querySelector('.nothing-search-kbd')) {
			const kbd = document.createElement('span');
			kbd.className = 'nothing-search-kbd';
			kbd.setAttribute('data-nothing-node', '1');
			kbd.textContent = 'ESC';
			fieldsInner.appendChild(kbd);
		}
	}

	/* ======================================================================
	 * STAGE 4: NOTHING INDUSTRIAL FILM-INDEX LIBRARY BANNER
	 * ====================================================================== */
	let libBannerSeq = 0;
	let cachedViews = null;
	let cachedViewsUid = '';
	const libDataCache = new Map();

	function isNonLibraryRoute() {
		const hash = String(window.location.hash || '').toLowerCase();
		if (
			hash === '' || hash === '#' ||
			hash.includes('home') ||
			hash.includes('details') ||
			hash.includes('item.html') ||
			hash.includes('player') ||
			hash.includes('video') ||
			hash.includes('search') ||
			hash.includes('dashboard') ||
			hash.includes('settings') ||
			hash.includes('preferences') ||
			hash.includes('mypreferences') ||
			hash.includes('configurationpage')
		) {
			if ((hash.includes('parentid=') || hash.includes('topparentid=')) && !hash.includes('details') && !hash.includes('item.html')) {
				return false;
			}
			return true;
		}
		return false;
	}

	function getActiveLibraryPage() {
		if (isNonLibraryRoute()) return null;
		const candidates = document.querySelectorAll(
			'#moviesPage:not(.hide), #tvRecommendedPage:not(.hide), #tvPage:not(.hide), #musicRecommendedPage:not(.hide), #musicPage:not(.hide), #listPage:not(.hide), #itemsPage:not(.hide), div[data-role="page"].libraryPage:not(.hide)'
		);
		for (let i = 0; i < candidates.length; i++) {
			const el = candidates[i];
			if (
				el.id === 'indexPage' ||
				el.id === 'searchPage' ||
				el.id === 'itemDetailPage' ||
				el.id === 'videoOsdPage' ||
				el.classList.contains('homePage') ||
				el.classList.contains('itemDetailPage') ||
				el.classList.contains('detailPage')
			) continue;
			if (el.offsetWidth > 0 || el.offsetHeight > 0 || el.classList.contains('is-active')) {
				return el;
			}
		}
		return null;
	}

	async function getNothingUserViews() {
		const { token, userId } = getAuth();
		if (!token || !userId) return [];
		if (cachedViews && cachedViews.length && cachedViewsUid === userId) return cachedViews;
		const base = getBaseUrl();
		try {
			const api = window.ApiClient;
			if (api && typeof api.getUserViews === 'function') {
				const res = await api.getUserViews({}, userId);
				if (res?.Items?.length) {
					cachedViews = res.Items;
					cachedViewsUid = userId;
					return cachedViews;
				}
			}
		} catch (e) { }
		try {
			const res = await fetch(`${base}/Users/${userId}/Views`, { headers: authHeaders(token) });
			if (res.ok) {
				const d = await res.json();
				if (d?.Items?.length) {
					cachedViews = d.Items;
					cachedViewsUid = userId;
					return cachedViews;
				}
			}
		} catch (e) { }
		return [];
	}

	async function resolveLibraryParentId(pageEl) {
		const hash = String(window.location.hash || '');
		let m = hash.match(/(?:topParentId|parentId)=([a-f0-9-]+)/i);
		if (m) return m[1];

		m = String(window.location.search || '').match(/(?:topParentId|parentId)=([a-f0-9-]+)/i);
		if (m) return m[1];

		try {
			const p = window.Emby?.Page?.params;
			if (p?.topParentId) return p.topParentId;
			if (p?.parentId) return p.parentId;
		} catch (e) { }

		if (pageEl) {
			const attr = pageEl.getAttribute('data-topparentid') || pageEl.getAttribute('data-parentid');
			if (attr) return attr;
		}

		const views = await getNothingUserViews();
		if (views.length) {
			const lowerHash = hash.toLowerCase();
			if (lowerHash.includes('movies')) {
				const mv = views.find(v => v.CollectionType === 'movies');
				if (mv) return mv.Id;
			}
			if (lowerHash.includes('tv')) {
				const tv = views.find(v => v.CollectionType === 'tvshows');
				if (tv) return tv.Id;
			}
			if (lowerHash.includes('music')) {
				const mu = views.find(v => v.CollectionType === 'music');
				if (mu) return mu.Id;
			}
			const titleEl = document.querySelector('.skinHeader .pageTitle');
			if (titleEl) {
				const txt = titleEl.textContent.trim().toLowerCase();
				const hit = views.find(v => String(v.Name || '').trim().toLowerCase() === txt);
				if (hit) return hit.Id;
			}
		}
		return null;
	}

	async function fetchNothingLibrarySummary(parentId) {
		const { token, userId } = getAuth();
		if (!token || !userId) return null;
		const cacheKey = `${userId}:${parentId}`;
		const cached = libDataCache.get(cacheKey);
		if (cached && (Date.now() - cached.ts) < 180000) return cached.val;

		const base = getBaseUrl();
		const headers = authHeaders(token);

		let meta = null;
		const views = await getNothingUserViews();
		meta = views.find(v => v.Id === parentId) || null;
		if (!meta) {
			try {
				const r = await fetch(`${base}/Users/${userId}/Items/${encodeURIComponent(parentId)}`, { headers });
				if (r.ok) meta = await r.json();
			} catch (e) { }
		}

		const colType = String(meta?.CollectionType || '').toLowerCase();
		let includeTypes = 'Movie,Series,MusicAlbum,AudioBook,Book,Video';
		if (colType === 'movies') includeTypes = 'Movie';
		else if (colType === 'tvshows') includeTypes = 'Series';
		else if (colType === 'music') includeTypes = 'MusicAlbum';
		else if (colType === 'boxsets') includeTypes = 'BoxSet';

		let totalCount = 0;
		let items = [];
		let fetchOk = false;
		try {
			const url = `${base}/Users/${userId}/Items?ParentId=${encodeURIComponent(parentId)}&Recursive=true&IncludeItemTypes=${encodeURIComponent(includeTypes)}&SortBy=Random&Limit=12&Fields=BackdropImageTags,ImageTags,ProductionYear`;
			const res = await fetch(url, { headers });
			if (res.ok) {
				const data = await res.json();
				totalCount = Number(data?.TotalRecordCount || 0);
				items = Array.isArray(data?.Items) ? data.Items : [];
				fetchOk = true;
			}
		} catch (e) { }

		const val = {
			id: parentId,
			name: meta?.Name || 'Library',
			collectionType: colType,
			totalCount: totalCount || items.length,
			items
		};
		if (fetchOk) {
			libDataCache.set(cacheKey, { val, ts: Date.now() });
		}
		return val;
	}

	function removeNothingLibraryBanners(keepEl) {
		const banners = document.querySelectorAll('.nothing-lib-banner');
		for (let i = 0; i < banners.length; i++) {
			if (banners[i] !== keepEl) banners[i].remove();
		}
	}

	async function updateLibraryBanner() {
		const seq = ++libBannerSeq;
		const cfg = getNovaCfg();
		if (!isMounted || !isNothingActive() || cfg.enableLibraryBanner === false) {
			removeNothingLibraryBanners(null);
			return;
		}

		const pageEl = getActiveLibraryPage();
		if (!pageEl) {
			removeNothingLibraryBanners(null);
			return;
		}

		const parentId = await resolveLibraryParentId(pageEl);
		if (seq !== libBannerSeq || !isNothingActive()) return;
		if (!parentId) {
			removeNothingLibraryBanners(null);
			return;
		}

		const existing = pageEl.querySelector('.nothing-lib-banner');
		if (existing && existing.getAttribute('data-parent-id') === parentId) {
			removeNothingLibraryBanners(existing);
			return;
		}

		const summary = await fetchNothingLibrarySummary(parentId);
		if (seq !== libBannerSeq || !pageEl.isConnected || !isNothingActive()) return;
		if (!summary) {
			removeNothingLibraryBanners(null);
			return;
		}

		const { token } = getAuth();
		const base = getBaseUrl();
		const tok = token ? `&api_key=${token}` : '';

		const getBackdrop = (it) => {
			if (!it) return '';
			if (it.BackdropImageTags?.length) {
				return `${base}/Items/${it.Id}/Images/Backdrop/0?quality=78&fillWidth=1200&tag=${it.BackdropImageTags[0]}${tok}`;
			}
			if (it.ImageTags?.Primary) {
				return `${base}/Items/${it.Id}/Images/Primary?quality=78&fillWidth=900&tag=${it.ImageTags.Primary}${tok}`;
			}
			return '';
		};

		const getThumb = (it) => {
			if (!it) return '';
			if (it.BackdropImageTags?.length) {
				return `${base}/Items/${it.Id}/Images/Backdrop/0?quality=72&fillWidth=220&tag=${it.BackdropImageTags[0]}${tok}`;
			}
			if (it.ImageTags?.Primary) {
				return `${base}/Items/${it.Id}/Images/Primary?quality=72&fillWidth=180&tag=${it.ImageTags.Primary}${tok}`;
			}
			return '';
		};

		const heroItem = summary.items.find(i => i.BackdropImageTags?.length) || summary.items[0];
		const heroBgUrl = getBackdrop(heroItem);

		const eyebrowType = summary.collectionType === 'movies'
			? 'CINEMA // CATALOG'
			: summary.collectionType === 'tvshows'
				? 'SERIES // CATALOG'
				: summary.collectionType === 'music'
					? 'AUDIO // CATALOG'
					: 'LIBRARY // INDEX';

		const banner = document.createElement('section');
		banner.className = 'nothing-lib-banner';
		banner.setAttribute('data-nothing-node', '1');
		banner.setAttribute('data-parent-id', parentId);

		banner.innerHTML = `
			<div class="nothing-lib-banner-bg">${heroBgUrl ? `<img src="${heroBgUrl}" alt="" />` : ''}</div>
			<div class="nothing-lib-banner-scrim"></div>
			<div class="nothing-lib-banner-dots"></div>
			<div class="nothing-lib-banner-inner">
				<div class="nothing-lib-left">
					<div class="nothing-lib-eyebrow">
						<span class="nothing-lib-eyebrow-dot" aria-hidden="true"></span>
						<span>${escapeHtml(eyebrowType)}</span>
					</div>
					<h1 class="nothing-lib-title">${escapeHtml(summary.name)}</h1>
				</div>
				<div class="nothing-lib-right">
					<div class="nothing-lib-telemetry">
						<div class="nothing-lib-stat">
							<span class="nothing-lib-stat-val">${String(summary.totalCount).padStart(2, '0')}</span>
							<span class="nothing-lib-stat-lbl">TITLES</span>
						</div>
						<span class="nothing-lib-stat-sep" aria-hidden="true"></span>
						<button type="button" class="nothing-lib-shuffle-btn" title="Play Random Title">
							<span>SHUFFLE</span>
							<span class="nothing-lib-shuffle-dot" aria-hidden="true"></span>
						</button>
					</div>
					<div class="nothing-lib-strip"></div>
				</div>
			</div>
		`;

		const bgImg = banner.querySelector('.nothing-lib-banner-bg img');
		const strip = banner.querySelector('.nothing-lib-strip');
		const thumbItems = summary.items.filter(i => i.BackdropImageTags?.length || i.ImageTags?.Primary).slice(0, 5);
		if (strip) {
			thumbItems.forEach((it) => {
				const btn = document.createElement('button');
				btn.type = 'button';
				btn.className = 'nothing-lib-thumb';
				btn.title = it.Name || '';
				btn.innerHTML = `<img src="${getThumb(it)}" alt="${escapeHtml(it.Name || '')}" loading="lazy" />`;
				btn.addEventListener('mouseenter', () => {
					if (bgImg && !isNovaLiteMode()) {
						const nextBg = getBackdrop(it);
						if (nextBg) bgImg.src = nextBg;
					}
				});
				btn.addEventListener('click', (e) => {
					e.preventDefault();
					e.stopPropagation();
					navigateTo(`/details?id=${getItemDetailId(it)}`);
				});
				strip.appendChild(btn);
			});
		}

		const shuffleBtn = banner.querySelector('.nothing-lib-shuffle-btn');
		if (shuffleBtn) {
			shuffleBtn.addEventListener('click', (e) => {
				e.preventDefault();
				e.stopPropagation();
				const playable = summary.items;
				if (!playable.length) return;
				const pick = playable[Math.floor(Math.random() * playable.length)];
				triggerItemPlay(pick);
			});
		}

		removeNothingLibraryBanners(null);
		pageEl.insertBefore(banner, pageEl.firstChild);
	}

	/* ======================================================================
	 * STAGE 5: NOTHING EDITORIAL DETAILS PAGE (MOVIES, SERIES, SEASONS, EPISODES)
	 * ====================================================================== */
	let detailsRenderSeq = 0;
	const detailItemCache = new Map();

	function resolveDetailItemId() {
		const hash = String(window.location.hash || '');
		let m = hash.match(/[?&]id=([a-f0-9-]+)/i);
		if (m) return m[1];
		m = String(window.location.search || '').match(/[?&]id=([a-f0-9-]+)/i);
		if (m) return m[1];
		try {
			if (window.Emby?.Page?.params?.id) return window.Emby.Page.params.id;
		} catch (e) { }
		return null;
	}

	function getActiveDetailPage() {
		const hash = String(window.location.hash || '').toLowerCase();
		if (!hash.includes('details') && !hash.includes('item.html')) return null;
		const pages = document.querySelectorAll('#itemDetailPage:not(.hide), .itemDetailPage:not(.hide)');
		if (!pages.length) return null;
		for (let i = pages.length - 1; i >= 0; i--) {
			const p = pages[i];
			if (p.offsetWidth > 0 || p.offsetHeight > 0 || p.classList.contains('is-active')) return p;
		}
		return pages[pages.length - 1];
	}

	function cleanupNothingDetails(pageEl) {
		stopNothingThemeVideos();
		const pages = pageEl ? [pageEl] : Array.from(document.querySelectorAll('#itemDetailPage, .itemDetailPage'));
		for (let i = 0; i < pages.length; i++) {
			const p = pages[i];
			p.classList.remove('nothing-details-active', 'nothing-native-passthrough');
			p.removeAttribute('data-nothing-detail-id');
			p.removeAttribute('data-nothing-detail-style');
			p.querySelectorAll('.nothing-details-root').forEach(el => el.remove());
		}
	}

	function formatBytes(bytes) {
		const b = Number(bytes) || 0;
		if (b <= 0) return '';
		const gb = b / (1024 * 1024 * 1024);
		if (gb >= 1) return `${gb.toFixed(1)} GB`;
		const mb = b / (1024 * 1024);
		return `${Math.round(mb)} MB`;
	}

	function formatMinutes(ticks) {
		if (!ticks) return '';
		const mins = Math.round(ticks / 600000000);
		return mins > 0 ? `${mins} MIN` : '';
	}

	function extractMediaSpecs(mediaSource) {
		const chips = [];
		if (!mediaSource) return chips;
		const streams = Array.isArray(mediaSource.MediaStreams) ? mediaSource.MediaStreams : [];
		const video = streams.find(s => s.Type === 'Video');
		const audio = streams.find(s => s.Type === 'Audio' && s.IsDefault) || streams.find(s => s.Type === 'Audio');

		if (video) {
			const w = Number(video.Width) || 0;
			const h = Number(video.Height) || 0;
			if (w >= 3800 || h >= 2000) chips.push({ text: '4K', hi: true });
			else if (w >= 1900 || h >= 1000) chips.push({ text: '1080P', hi: true });
			else if (w >= 1200 || h >= 700) chips.push({ text: '720P', hi: false });

			const vRange = String(video.VideoRangeType || video.VideoRange || '').toUpperCase();
			if (vRange.includes('DOVI') || vRange.includes('DOLBY')) chips.push({ text: 'DOLBY VISION', hi: true });
			else if (vRange.includes('HDR10+') || vRange.includes('HDR10PLUS')) chips.push({ text: 'HDR10+', hi: true });
			else if (vRange.includes('HDR')) chips.push({ text: 'HDR', hi: true });

			const vCodec = String(video.Codec || '').toUpperCase();
			if (vCodec) chips.push({ text: vCodec === 'H264' ? 'H.264' : vCodec, hi: false });
		}

		if (audio) {
			const title = String(audio.DisplayTitle || audio.Title || '').toUpperCase();
			const aCodec = String(audio.Codec || '').toUpperCase();
			const ch = audio.ChannelLayout || (audio.Channels === 8 ? '7.1' : audio.Channels === 6 ? '5.1' : audio.Channels === 2 ? '2.0' : '');
			if (title.includes('ATMOS')) chips.push({ text: 'ATMOS', hi: true });
			else if (aCodec) chips.push({ text: `${aCodec}${ch ? ' ' + ch : ''}`, hi: false });
		}

		const sizeTxt = formatBytes(mediaSource.Size);
		if (sizeTxt) chips.push({ text: sizeTxt, hi: false });

		return chips;
	}

	function syncNativeTrackSelect(pageEl, selector, val) {
		if (!pageEl || val == null) return;
		try {
			const nativeSel = pageEl.querySelector(selector);
			if (!nativeSel) return;
			nativeSel.value = String(val);
			nativeSel.dispatchEvent(new Event('change', { bubbles: true }));
		} catch (e) { }
	}

	function closeAllNothingDropdowns(exceptWrap) {
		document.querySelectorAll('.n-dropdown-wrap').forEach(w => {
			if (exceptWrap && w === exceptWrap) return;
			const menu = w.querySelector('.n-dropdown');
			const trig = w.querySelector('.n-dd-trigger');
			if (menu) menu.classList.remove('is-open');
			if (trig) trig.setAttribute('aria-expanded', 'false');
		});
	}

	let nothingDropdownGlobalBound = false;
	function ensureNothingDropdownGlobalListeners() {
		if (nothingDropdownGlobalBound) return;
		nothingDropdownGlobalBound = true;
		document.addEventListener('click', (e) => {
			if (!e.target || !e.target.closest || !e.target.closest('.n-dropdown-wrap')) {
				closeAllNothingDropdowns(null);
			}
		});
		document.addEventListener('keydown', (e) => {
			if (e.key === 'Escape') {
				const openMenu = document.querySelector('.n-dropdown.is-open');
				if (openMenu) {
					const trig = openMenu.closest('.n-dropdown-wrap')?.querySelector('.n-dd-trigger');
					closeAllNothingDropdowns(null);
					if (trig) trig.focus();
				}
			}
		});
	}

	function createNothingDropdown({ prefix, headerTitle, countUnit, options, selectedValue, onSelect, variant }) {
		ensureNothingDropdownGlobalListeners();
		const wrap = document.createElement('div');
		wrap.className = variant === 'chip' ? 'n-dropdown-wrap is-chip-trigger' : 'n-dropdown-wrap';

		const selectedOpt = options.find(o => String(o.value) === String(selectedValue)) || options[0] || { value: '', label: '--', shortLabel: '--' };
		const trigger = document.createElement('button');
		trigger.type = 'button';
		trigger.className = 'n-dd-trigger';
		trigger.setAttribute('aria-haspopup', 'listbox');
		trigger.setAttribute('aria-expanded', 'false');
		trigger.innerHTML =
			(prefix ? `<span class="n-dd-prefix">${escapeHtml(prefix)}</span>` : '') +
			`<span class="n-dd-val">${escapeHtml(selectedOpt.shortLabel || selectedOpt.label)}</span>` +
			'<span class="n-dd-chevron" aria-hidden="true">&#9662;</span>';

		const menu = document.createElement('div');
		menu.className = 'n-dropdown';
		menu.setAttribute('role', 'listbox');

		const countStr = `${String(options.length).padStart(2, '0')} ${countUnit || 'ITEMS'}`;
		menu.innerHTML = `
			<div class="n-dd-header">
				<span class="n-dd-head-title"><span class="n-red-dot" aria-hidden="true"></span><span>${escapeHtml(headerTitle || prefix || 'SELECT')}</span></span>
				<span>${escapeHtml(countStr)}</span>
			</div>
			<div class="n-dd-list"></div>
			<div class="n-dd-footer">
				<span>NOTHING // TRACKS</span>
				<span>ESC TO CLOSE</span>
			</div>
		`;

		const listEl = menu.querySelector('.n-dd-list');
		options.forEach((opt, idx) => {
			const isSel = String(opt.value) === String(selectedOpt.value);
			const btn = document.createElement('button');
			btn.type = 'button';
			btn.className = isSel ? 'n-dd-item is-selected' : 'n-dd-item';
			btn.setAttribute('role', 'option');
			btn.setAttribute('aria-selected', isSel ? 'true' : 'false');
			const hasNonLatin = /[^\u0000-\u024F\u2000-\u206F]/.test(String(opt.label || ''));
			btn.innerHTML = `
				<div class="n-dd-item-left">
					<span class="n-dd-num">${String(idx + 1).padStart(2, '0')}</span>
					<div class="n-dd-text-wrap">
						<div class="n-dd-title${hasNonLatin ? ' is-nonlatin' : ''}">${escapeHtml(opt.label)}</div>
						${opt.sub ? `<div class="n-dd-sub">${escapeHtml(opt.sub)}</div>` : ''}
					</div>
				</div>
				<span class="n-dd-radio" aria-hidden="true"><span class="n-dd-radio-dot"></span></span>
			`;
			btn.addEventListener('click', (ev) => {
				ev.preventDefault();
				ev.stopPropagation();
				const valSpan = trigger.querySelector('.n-dd-val');
				if (valSpan) valSpan.textContent = opt.shortLabel || opt.label;
				listEl.querySelectorAll('.n-dd-item').forEach(el => {
					const active = el === btn;
					el.classList.toggle('is-selected', active);
					el.setAttribute('aria-selected', active ? 'true' : 'false');
				});
				closeAllNothingDropdowns(null);
				if (typeof onSelect === 'function') onSelect(opt.value, opt);
			});
			listEl.appendChild(btn);
		});

		trigger.addEventListener('click', (ev) => {
			ev.preventDefault();
			ev.stopPropagation();
			const wasOpen = menu.classList.contains('is-open');
			closeAllNothingDropdowns(wrap);
			if (!wasOpen) {
				menu.classList.remove('is-align-end', 'is-drop-up');
				const tRect = trigger.getBoundingClientRect();
				const menuW = Math.min(310, window.innerWidth - 24);
				if (tRect.left + menuW > window.innerWidth - 16) {
					menu.classList.add('is-align-end');
				}
				if (window.innerHeight - tRect.bottom < 220 && tRect.top > 260) {
					menu.classList.add('is-drop-up');
				}
				menu.classList.add('is-open');
				trigger.setAttribute('aria-expanded', 'true');
			} else {
				menu.classList.remove('is-open');
				trigger.setAttribute('aria-expanded', 'false');
			}
		});

		wrap.appendChild(trigger);
		wrap.appendChild(menu);
		return wrap;
	}

	const _ndCodecProbe = document.createElement('video');
	const ND_CAN_H264 = Boolean(_ndCodecProbe.canPlayType('video/mp4; codecs="avc1.42E01E"'));
	const ND_CAN_HEVC = Boolean(
		_ndCodecProbe.canPlayType('video/mp4; codecs="hvc1.1.6.L93.B0"') ||
		_ndCodecProbe.canPlayType('video/mp4; codecs="hev1.1.6.L93.B0"')
	);

	function buildThemeVideoUrl(themeVid, base, token, forceTranscode) {
		if (!themeVid || !themeVid.Id) return null;
		const authParam = token ? `&api_key=${token}` : '';
		const ms = themeVid.MediaSources?.[0];
		const vStream = ms?.MediaStreams?.find(s => s.Type === 'Video');
		const codec = String(vStream?.Codec || '').toLowerCase();
		const container = String(themeVid.Container || ms?.Container || themeVid.Path || '').toLowerCase();
		const isHevc = codec.includes('hevc') || codec.includes('h265');
		const isBadContainer = /\.(mkv|avi|ts|wmv|flv)$/i.test(container) || /^(mkv|matroska|avi|mpegts|wmv)$/i.test(container);
		const isWebm = /webm/i.test(container);

		if (forceTranscode || !ND_CAN_H264 || (isHevc && !ND_CAN_HEVC) || isBadContainer) {
			if (ND_CAN_H264) {
				return `${base}/Videos/${themeVid.Id}/stream.mp4?VideoCodec=h264&AudioCodec=aac&VideoBitRate=4000000&MaxWidth=1280${authParam}`;
			}
			if (!isWebm) {
				return `${base}/Videos/${themeVid.Id}/stream.webm?VideoCodec=vp8&AudioCodec=vorbis&VideoBitRate=1200000&MaxWidth=854${authParam}`;
			}
		}

		try {
			const api = window.ApiClient;
			if (api && typeof api.getVideoStreamUrl === 'function') {
				const u = api.getVideoStreamUrl(themeVid.Id, { static: true });
				if (u) return u;
			}
		} catch (e) { }

		return `${base}/Videos/${themeVid.Id}/stream?static=true${authParam}`;
	}

	async function startDetailsHeroThemeVideo(stageEl, item, base, token, userId) {
		const cfg = getNovaCfg();
		if (cfg.enableHeroThemeVideo === false || isNovaLiteMode()) return;
		if (!stageEl || !stageEl.isConnected || !item) return;

		const targetId = item.Type === 'Episode' || item.Type === 'Season' ? (item.SeriesId || item.Id) : item.Id;
		const headers = authHeaders(token);
		let themeVid = null;

		// 1. Try ApiClient theme media helpers first
		try {
			const api = window.ApiClient;
			if (api) {
				if (typeof api.getThemeMedia === 'function' && userId) {
					const res = await api.getThemeMedia(userId, targetId, true);
					const list = res?.ThemeVideosResult?.Items || res?.Items || [];
					if (Array.isArray(list) && list.length) themeVid = list[0];
				}
				if (!themeVid && typeof api.getThemeVideos === 'function') {
					const res = await api.getThemeVideos(targetId);
					const list = Array.isArray(res) ? res : (res?.Items || res?.ThemeVideosResult?.Items || []);
					if (Array.isArray(list) && list.length) themeVid = list[0];
				}
			}
		} catch (e) { }

		// 2. Direct HTTP ThemeMedia fallback (local backdrops/backdrop.mp4 or theme video in movie folder)
		if (!themeVid) {
			try {
				const res = await fetch(`${base}/Items/${encodeURIComponent(targetId)}/ThemeMedia?userId=${encodeURIComponent(userId)}&inheritFromParent=true`, { headers });
				if (res.ok) {
					const data = await res.json();
					const list = data?.ThemeVideosResult?.Items || (Array.isArray(data?.Items) ? data.Items : (Array.isArray(data) ? data : []));
					if (Array.isArray(list) && list.length) themeVid = list[0];
				}
			} catch (e) { }
		}

		// 3. Fallback to LocalTrailers inside the movie folder if no ThemeVideo exists
		if (!themeVid) {
			try {
				const res = await fetch(`${base}/Users/${userId}/Items/${encodeURIComponent(targetId)}/LocalTrailers`, { headers });
				if (res.ok) {
					const trailers = await res.json();
					if (Array.isArray(trailers) && trailers.length) themeVid = trailers[0];
				}
			} catch (e) { }
		}

		if (!themeVid || !themeVid.Id || !stageEl.isConnected || !isNothingActive()) return;
		if (document.body.classList.contains('abyss-video-playing')) return;

		const initialUrl = buildThemeVideoUrl(themeVid, base, token, false);
		if (!initialUrl) return;

		const vid = document.createElement('video');
		vid.className = 'nd-theme-video';
		vid.setAttribute('data-nothing-node', '1');
		vid.src = initialUrl;
		vid.muted = true;
		vid.autoplay = true;
		vid.loop = false;
		vid.playsInline = true;
		vid.setAttribute('muted', '');
		vid.setAttribute('playsinline', '');

		let triedTranscode = false;
		vid.addEventListener('playing', () => {
			if (vid.isConnected) vid.classList.add('is-playing');
		}, { once: true });

		// Play ONCE on page open, then smoothly fade out to reveal the daily-rotating backdrop image
		vid.addEventListener('ended', () => {
			vid.classList.remove('is-playing');
			setTimeout(() => {
				try { vid.pause(); } catch (e) { }
				try { vid.removeAttribute('src'); vid.load(); } catch (e) { }
				try { vid.remove(); } catch (e) { }
			}, 950);
		}, { once: true });

		const canRetryTranscode = () => vid.isConnected && isNothingActive() && !document.body.classList.contains('abyss-video-playing');

		vid.addEventListener('error', () => {
			if (!canRetryTranscode()) {
				try { vid.remove(); } catch (e) { }
				return;
			}
			if (!triedTranscode) {
				triedTranscode = true;
				const fallbackUrl = buildThemeVideoUrl(themeVid, base, token, true);
				if (fallbackUrl && fallbackUrl !== vid.src) {
					vid.src = fallbackUrl;
					vid.play().catch(() => { try { vid.remove(); } catch (e) { } });
					return;
				}
			}
			try { vid.remove(); } catch (e) { }
		});

		stageEl.appendChild(vid);
		vid.play().catch((err) => {
			if (!canRetryTranscode() || (err && (err.name === 'AbortError' || err.name === 'NotAllowedError'))) {
				try { vid.remove(); } catch (e) { }
				return;
			}
			if (!triedTranscode) {
				triedTranscode = true;
				const fallbackUrl = buildThemeVideoUrl(themeVid, base, token, true);
				if (fallbackUrl && fallbackUrl !== vid.src) {
					vid.src = fallbackUrl;
					vid.play().catch(() => { try { vid.remove(); } catch (e) { } });
					return;
				}
			}
			try { vid.remove(); } catch (e) { }
		});
	}

	function syncCenteredActionSheets() {
		if (!isMounted || !isNothingActive()) return;
		const sheets = document.querySelectorAll('.actionSheet');
		for (let i = 0; i < sheets.length; i++) {
			const container = sheets[i].closest('.dialogContainer');
			if (container && !container.classList.contains('nothing-centered-sheet')) {
				container.classList.add('nothing-centered-sheet');
			}
		}
	}

	async function renderNothingDetailsPage() {
		const seq = ++detailsRenderSeq;
		if (!isMounted || !isNothingActive()) {
			cleanupNothingDetails(null);
			return;
		}

		const pageEl = getActiveDetailPage();
		if (!pageEl) {
			stopNothingThemeVideos();
			return;
		}

		const itemId = resolveDetailItemId();
		if (!itemId) return;

		const detailsStyle = String(getNovaCfg().nothingDetailsStyle || 'editorial').toLowerCase() === 'poster' ? 'poster' : 'editorial';

		if (
			pageEl.getAttribute('data-nothing-detail-id') === itemId &&
			pageEl.getAttribute('data-nothing-detail-style') === detailsStyle &&
			pageEl.querySelector('.nothing-details-root')
		) {
			return;
		}

		// Immediately clear stale previous movie view & mask native UI while loading new item (zero old-UI flash)
		pageEl.classList.remove('nothing-native-passthrough');
		if (
			(pageEl.getAttribute('data-nothing-detail-id') && pageEl.getAttribute('data-nothing-detail-id') !== itemId) ||
			(pageEl.getAttribute('data-nothing-detail-style') && pageEl.getAttribute('data-nothing-detail-style') !== detailsStyle)
		) {
			stopNothingThemeVideos();
			pageEl.querySelectorAll('.nothing-details-root').forEach(el => el.remove());
			pageEl.removeAttribute('data-nothing-detail-id');
			pageEl.removeAttribute('data-nothing-detail-style');
		}

		const { token, userId } = getAuth();
		if (!token || !userId) {
			cleanupNothingDetails(pageEl);
			pageEl.classList.add('nothing-native-passthrough');
			return;
		}
		const base = getBaseUrl();
		const headers = authHeaders(token);
		const detailCacheKey = `${userId}:${itemId}`;

		// Fast path: check 90s in-memory cache first, else fetch single main item immediately
		let item = null;
		const cachedEntry = detailItemCache.get(detailCacheKey);
		if (cachedEntry && (Date.now() - cachedEntry.ts) < 90000) {
			item = cachedEntry.val;
		} else {
			try {
				const res = await fetch(`${base}/Users/${userId}/Items/${encodeURIComponent(itemId)}`, { headers });
				if (res.ok) {
					item = await res.json();
					if (detailItemCache.size >= 60) {
						detailItemCache.delete(detailItemCache.keys().next().value);
					}
					detailItemCache.set(detailCacheKey, { val: item, ts: Date.now() });
				}
			} catch (e) { }
		}

		if (seq !== detailsRenderSeq || !pageEl.isConnected || !isNothingActive()) return;
		if (!item) {
			cleanupNothingDetails(pageEl);
			pageEl.classList.add('nothing-native-passthrough');
			return;
		}

		if (item.Type === 'Person') {
			renderNothingPersonPage(pageEl, item, itemId, seq, base, token, userId, headers);
			return;
		}

		if (item.Type === 'BoxSet' || item.Type === 'Playlist') {
			renderNothingCollectionPage(pageEl, item, itemId, seq, base, token, userId, headers);
			return;
		}

		const supportedTypes = ['Movie', 'Series', 'Season', 'Episode', 'Video', 'MusicVideo'];
		if (supportedTypes.indexOf(item.Type) === -1) {
			cleanupNothingDetails(pageEl);
			pageEl.classList.add('nothing-native-passthrough');
			return;
		}

		stopNothingThemeVideos();

		const isSeries = item.Type === 'Series';
		const isSeason = item.Type === 'Season';
		const isEpisode = item.Type === 'Episode';
		const tok = token ? `&api_key=${token}` : '';

		// Fire secondary fetches in background (DO NOT block initial hero paint!)
		const seasonsPromise = isSeries
			? fetch(`${base}/Shows/${encodeURIComponent(item.Id)}/Seasons?UserId=${encodeURIComponent(userId)}&Fields=Overview,ImageTags,UserData`, { headers }).then(r => r.ok ? r.json() : null).catch(() => null)
			: Promise.resolve(null);

		const nextUpPromise = isSeries
			? fetch(`${base}/Shows/NextUp?SeriesId=${encodeURIComponent(item.Id)}&UserId=${encodeURIComponent(userId)}&Limit=1&Fields=Overview,MediaSources,UserData`, { headers }).then(r => r.ok ? r.json() : null).catch(() => null)
			: Promise.resolve(null);

		const seasonEpisodesPromise = isSeason
			? fetch(`${base}/Shows/${encodeURIComponent(item.SeriesId || item.ParentId || item.Id)}/Episodes?SeasonId=${encodeURIComponent(item.Id)}&UserId=${encodeURIComponent(userId)}&Fields=Overview,RunTimeTicks,UserData,ImageTags`, { headers }).then(r => r.ok ? r.json() : null).catch(() => null)
			: Promise.resolve(null);

		const similarTargetId = isSeason || isEpisode ? (item.SeriesId || item.Id) : item.Id;
		const similarPromise = fetch(`${base}/Items/${encodeURIComponent(similarTargetId)}/Similar?UserId=${encodeURIComponent(userId)}&Limit=12&Fields=ProductionYear,ImageTags`, { headers }).then(r => r.ok ? r.json() : null).catch(() => null);

		const extrasPromise = (!isSeason && !isEpisode)
			? fetch(`${base}/Users/${userId}/Items/${encodeURIComponent(item.Id)}/SpecialFeatures`, { headers }).then(r => r.ok ? r.json() : null).catch(() => null)
			: Promise.resolve(null);

		// Daily auto-rotating Backdrop & Logo URLs
		const dateSeed = Math.floor(Date.now() / (1000 * 60 * 60 * 24));
		const ownBackdrops = Array.isArray(item.BackdropImageTags) ? item.BackdropImageTags : [];
		const parentBackdrops = Array.isArray(item.ParentBackdropImageTags) ? item.ParentBackdropImageTags : [];
		const bdTargetId = ownBackdrops.length
			? item.Id
			: (item.ParentBackdropItemId || item.SeriesId || item.Id);
		const bdList = ownBackdrops.length ? ownBackdrops : parentBackdrops;
		const bdIdx = bdList.length > 1 ? (dateSeed % bdList.length) : 0;
		const bdTag = bdList[bdIdx] || null;
		const backdropUrl = bdTag
			? `${base}/Items/${bdTargetId}/Images/Backdrop/${bdIdx}?quality=85&fillWidth=1600&tag=${bdTag}${tok}`
			: `${base}/Items/${item.Id}/Images/Primary?quality=85&fillWidth=1200${tok}`;

		const logoTargetId = item.ImageTags?.Logo
			? item.Id
			: (item.ParentLogoItemId || (isSeason || isEpisode ? item.SeriesId : null));
		const logoTag = item.ImageTags?.Logo || item.ParentLogoImageTag || null;
		const logoUrl = (logoTargetId && logoTag)
			? `${base}/Items/${logoTargetId}/Images/Logo?quality=90&fillWidth=600&tag=${logoTag}${tok}`
			: null;

		// Primary playback target (upgraded dynamically when NextUp resolves for Series)
		let primaryPlayTarget = item;
		const playedPct = Number(primaryPlayTarget?.UserData?.PlayedPercentage || 0);
		const isResumable = playedPct > 1 && playedPct < 98;
		const remainingMins = (isResumable && primaryPlayTarget?.RunTimeTicks)
			? Math.max(1, Math.round((primaryPlayTarget.RunTimeTicks * (1 - playedPct / 100)) / 600000000))
			: 0;

		let playBtnLabel = 'PLAY FILM';
		if (isSeries) playBtnLabel = 'PLAY SERIES';
		else if (isSeason) playBtnLabel = 'PLAY SEASON';
		else if (isEpisode) playBtnLabel = isResumable ? 'RESUME EPISODE' : 'PLAY EPISODE';
		else playBtnLabel = isResumable ? 'RESUME FILM' : 'PLAY FILM';

		// Eyebrow segments
		const eyebrowParts = [];
		if (isSeason || isEpisode) {
			if (item.SeriesName) eyebrowParts.push({ text: item.SeriesName, route: item.SeriesId ? `/details?id=${item.SeriesId}` : null });
			if (isEpisode && item.SeasonName) eyebrowParts.push({ text: item.SeasonName, route: item.SeasonId ? `/details?id=${item.SeasonId}` : null });
			if (isEpisode && item.IndexNumber != null) eyebrowParts.push({ text: `EPISODE ${String(item.IndexNumber).padStart(2, '0')}` });
			if (isSeason) eyebrowParts.push({ text: item.Name || 'SEASON' });
		} else {
			eyebrowParts.push({ text: isSeries ? 'SERIES' : 'FEATURE' });
			if (Array.isArray(item.Genres) && item.Genres.length) {
				item.Genres.slice(0, 2).forEach(g => eyebrowParts.push({ text: g }));
			}
		}

		// Metadata tokens
		const metaHtmlParts = [];
		if (item.ProductionYear) metaHtmlParts.push(`<span>${escapeHtml(item.ProductionYear)}</span>`);
		const rtMin = formatMinutes(item.RunTimeTicks);
		if (rtMin) metaHtmlParts.push(`<span>${escapeHtml(rtMin)}</span>`);
		if (item.OfficialRating) metaHtmlParts.push(`<span>${escapeHtml(item.OfficialRating)}</span>`);
		if (typeof item.CommunityRating === 'number' && item.CommunityRating > 0) {
			metaHtmlParts.push(`<span class="nd-meta-rating">IMDb ${item.CommunityRating.toFixed(1)}</span>`);
		}
		if (typeof item.CriticRating === 'number' && item.CriticRating > 0) {
			metaHtmlParts.push(`<span>CRITICS ${Math.round(item.CriticRating)}%</span>`);
		}

		// Credits & Cast (Director, Writer, Creator + expanded Actors list)
		const people = Array.isArray(item.People) ? item.People : [];
		const dedupePeople = (arr) => {
			const seen = new Set();
			const out = [];
			arr.forEach(p => {
				if (!p || !p.Name) return;
				const key = p.Id ? `id:${p.Id}` : `name:${String(p.Name).toLowerCase()}`;
				if (seen.has(key)) return;
				seen.add(key);
				out.push(p);
			});
			return out;
		};
		const directorPeople = dedupePeople(people.filter(p => String(p.Type || '').toLowerCase() === 'director'));
		const writerPeople = dedupePeople(people.filter(p => String(p.Type || '').toLowerCase() === 'writer'));
		const creatorPeople = dedupePeople(people.filter(p => String(p.Type || '').toLowerCase() === 'creator'));
		const actorPeople = dedupePeople(people.filter(p => {
			const t = String(p.Type || '').toLowerCase();
			return t === 'actor' || t === 'gueststar';
		})).slice(0, 60);
		const studios = Array.isArray(item.Studios) ? item.Studios.map(s => s.Name).filter(Boolean) : [];

		// Build unified Cast & Crew portraits: Director(s) & Writer(s) first with crew badge, then up to 60 Actors
		const castCrewMap = new Map();
		const castCrewOrder = [];
		const addCastCrewPerson = (p, roleLabel, isCrew) => {
			if (!p || !p.Name) return;
			const key = p.Id ? `id:${p.Id}` : `name:${String(p.Name).toLowerCase()}`;
			const existing = castCrewMap.get(key);
			if (existing) {
				if (isCrew && roleLabel && existing.crewRoles.indexOf(roleLabel) === -1) {
					existing.crewRoles.push(roleLabel);
					existing.isCrew = true;
				} else if (!isCrew && roleLabel && !existing.actorRole) {
					existing.actorRole = roleLabel;
				}
				return;
			}
			const entry = {
				person: p,
				isCrew: Boolean(isCrew),
				crewRoles: isCrew && roleLabel ? [roleLabel] : [],
				actorRole: !isCrew ? (roleLabel || '') : ''
			};
			castCrewMap.set(key, entry);
			castCrewOrder.push(entry);
		};

		directorPeople.slice(0, 6).forEach(p => addCastCrewPerson(p, 'DIRECTOR', true));
		writerPeople.slice(0, 6).forEach(p => addCastCrewPerson(p, 'WRITER', true));
		if (!directorPeople.length && !writerPeople.length) {
			creatorPeople.slice(0, 4).forEach(p => addCastCrewPerson(p, 'CREATOR', true));
		}
		actorPeople.forEach(p => addCastCrewPerson(p, p.Role || '', false));
		const hasCrewInRow = castCrewOrder.some(e => e.isCrew);

		const formatPersonLinks = (list, limit) => list.slice(0, limit).map(p => (
			p.Id
				? `<button type="button" class="nd-credit-link" data-nd-route="/details?id=${escapeHtml(p.Id)}">${escapeHtml(p.Name)}</button>`
				: escapeHtml(p.Name)
		)).join(', ');

		const creditRows = [];
		if (directorPeople.length) creditRows.push({ key: 'DIRECTOR', val: formatPersonLinks(directorPeople, 6) });
		if (writerPeople.length) creditRows.push({ key: 'WRITER', val: formatPersonLinks(writerPeople, 6) });
		if (creatorPeople.length && !directorPeople.length) creditRows.push({ key: 'CREATOR', val: formatPersonLinks(creatorPeople, 4) });
		if (studios.length) creditRows.push({ key: 'STUDIO', val: escapeHtml(studios.slice(0, 3).join(' · ')) });
		if (Array.isArray(item.Genres) && item.Genres.length) {
			creditRows.push({ key: 'GENRES', val: escapeHtml(item.Genres.join(' · ')) });
		}
		if (item.PremiereDate) {
			try {
				const d = new Date(item.PremiereDate);
				if (!isNaN(d.getTime())) {
					creditRows.push({ key: 'RELEASED', val: escapeHtml(d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })) });
				}
			} catch (e) { }
		}

		// Media sources & selected track state
		const mediaSources = Array.isArray(primaryPlayTarget?.MediaSources) ? primaryPlayTarget.MediaSources : [];
		let selectedSourceIdx = 0;
		let selectedAudioIdx = null;
		let selectedSubIdx = -1;
		let userChangedSub = false;

		function initDefaultsForSource(src) {
			userChangedSub = false;
			if (!src || !Array.isArray(src.MediaStreams)) {
				selectedAudioIdx = null;
				selectedSubIdx = -1;
				return;
			}
			const aDef = src.MediaStreams.find(s => s.Type === 'Audio' && s.IsDefault) || src.MediaStreams.find(s => s.Type === 'Audio');
			selectedAudioIdx = aDef ? aDef.Index : null;
			const sDef = src.MediaStreams.find(s => s.Type === 'Subtitle' && s.IsDefault);
			selectedSubIdx = sDef ? sDef.Index : -1;
		}
		initDefaultsForSource(mediaSources[0]);

		// Build root DOM
		const isPosterLayout = detailsStyle === 'poster';
		const root = document.createElement('div');
		root.className = isPosterLayout ? 'nothing-details-root is-poster-layout' : 'nothing-details-root';
		root.setAttribute('data-nothing-node', '1');

		const eyebrowHtml = eyebrowParts.map((p, idx) => {
			const sep = idx > 0 ? '<span class="nd-meta-sep">/</span>' : '';
			if (p.route) {
				return `${sep}<button type="button" class="nd-eyebrow-link" data-nd-route="${escapeHtml(p.route)}">${escapeHtml(p.text)}</button>`;
			}
			return `${sep}<span>${escapeHtml(p.text)}</span>`;
		}).join('');

		const tagline = Array.isArray(item.Taglines) && item.Taglines.length ? item.Taglines[0] : '';
		const overview = String(item.Overview || '').trim();
		const isLongOverview = overview.length > (isPosterLayout ? 380 : 260);

		let isFav = Boolean(item.UserData?.IsFavorite);
		let isPlayed = Boolean(item.UserData?.Played);

		const buildDotGaugeSvg = (label, valueText, ratio) => {
			const totalDots = 28;
			const clamped = Math.max(0, Math.min(1, Number(ratio) || 0));
			const litCount = Math.round(clamped * totalDots);
			const cx = 44;
			const cy = 44;
			const r = 38;
			let dots = '';
			for (let i = 0; i < totalDots; i++) {
				const angle = (-Math.PI / 2) + (i / totalDots) * Math.PI * 2;
				const x = (cx + r * Math.cos(angle)).toFixed(2);
				const y = (cy + r * Math.sin(angle)).toFixed(2);
				const isLit = i < litCount;
				dots += `<circle cx="${x}" cy="${y}" r="${isLit ? '1.95' : '1.65'}" class="ndp-gauge-dot${isLit ? ' is-lit' : ''}" />`;
			}
			return `
				<div class="ndp-gauge" aria-label="${escapeHtml(label)} ${escapeHtml(valueText)}">
					<svg class="ndp-gauge-svg" viewBox="0 0 88 88" aria-hidden="true">${dots}</svg>
					<div class="ndp-gauge-center">
						<span class="ndp-gauge-label">${escapeHtml(label)}</span>
						<span class="ndp-gauge-val">${escapeHtml(valueText)}</span>
					</div>
				</div>
			`;
		};

		if (isPosterLayout) {
			const posterTargetId = item.ImageTags?.Primary
				? item.Id
				: ((isSeason || isEpisode) && item.SeriesId ? item.SeriesId : item.Id);
			const posterTag = item.ImageTags?.Primary
				|| ((isSeason || isEpisode) ? item.SeriesPrimaryImageTag : null)
				|| null;
			const posterUrl = posterTag
				? `${base}/Items/${encodeURIComponent(posterTargetId)}/Images/Primary?quality=86&fillWidth=420&tag=${posterTag}${tok}`
				: `${base}/Items/${encodeURIComponent(posterTargetId)}/Images/Primary?quality=86&fillWidth=420${tok}`;

			const hasNonLatinTitle = /[^\u0000-\u024F\u2000-\u206F]/.test(String(item.Name || ''));

			const posterMetaParts = [];
			if (item.ProductionYear) posterMetaParts.push(`<span>${escapeHtml(item.ProductionYear)}</span>`);
			if (rtMin) posterMetaParts.push(`<span>${escapeHtml(rtMin)}</span>`);
			if (item.OfficialRating) posterMetaParts.push(`<span>${escapeHtml(item.OfficialRating)}</span>`);
			if (!item.OfficialRating && Array.isArray(item.Genres) && item.Genres.length) {
				posterMetaParts.push(`<span>${escapeHtml(item.Genres.slice(0, 2).join(' / '))}</span>`);
			}

			let gaugesHtml = '';
			if (typeof item.CommunityRating === 'number' && item.CommunityRating > 0) {
				gaugesHtml += buildDotGaugeSvg('IMDB', item.CommunityRating.toFixed(1), item.CommunityRating / 10);
			}
			if (typeof item.CriticRating === 'number' && item.CriticRating > 0) {
				const cPct = Math.round(item.CriticRating);
				gaugesHtml += buildDotGaugeSvg('CRITICS', `${cPct}%`, cPct / 100);
			}

			const inlineCredits = [];
			if (directorPeople.length) inlineCredits.push({ key: 'DIR.', val: formatPersonLinks(directorPeople, 4) });
			if (writerPeople.length && !directorPeople.length) inlineCredits.push({ key: 'WRITER', val: formatPersonLinks(writerPeople, 4) });
			if (creatorPeople.length && !directorPeople.length && !writerPeople.length) inlineCredits.push({ key: 'CREATOR', val: formatPersonLinks(creatorPeople, 3) });
			if (studios.length) inlineCredits.push({ key: 'STUDIO', val: escapeHtml(studios.slice(0, 2).join(' · ')) });
			if (Array.isArray(item.Genres) && item.Genres.length) inlineCredits.push({ key: 'GENRE', val: escapeHtml(item.Genres.slice(0, 3).join(' · ')) });

			const firstCast = castCrewOrder[0];
			const formatCastReadout = (entry) => {
				if (!entry || !entry.person) return '';
				const roleStr = entry.isCrew ? entry.crewRoles.join(' · ') : (entry.actorRole || '');
				return roleStr ? `${entry.person.Name} — ${roleStr}` : entry.person.Name;
			};
			const initialCastReadout = firstCast ? formatCastReadout(firstCast) : '';

			const fallbackLibLabel = (isSeries || isSeason || isEpisode) ? 'SHOWS' : 'MOVIES';
			const topLeftHtml = (isSeason || isEpisode)
				? `<span class="ndp-brand-dot" aria-hidden="true"></span><span>NOTHING // <span class="ndp-lib-name" data-nd="poster-lib-name">${escapeHtml(fallbackLibLabel)}</span></span><span class="nd-meta-sep">/</span>${eyebrowHtml}`
				: `<span class="ndp-brand-dot" aria-hidden="true"></span><span>NOTHING // <span class="ndp-lib-name" data-nd="poster-lib-name">${escapeHtml(fallbackLibLabel)}</span></span>`;

			root.innerHTML = `
				<div class="ndp-hero">
					<div class="ndp-hero-bg" data-nd="hero-stage">
						<img class="nd-backdrop-img" src="${backdropUrl}" alt="${escapeHtml(item.Name || '')}" />
						<div class="ndp-hero-fade"></div>
					</div>

					<div class="ndp-hero-inner">
						<div class="ndp-topbar">
							<div class="ndp-topbar-brand">${topLeftHtml}</div>
							<div class="ndp-topbar-specs" data-nd="poster-top-specs"></div>
						</div>

						<div class="ndp-hero-row">
							<div class="ndp-poster-col">
								<div class="ndp-poster-frame">
									<img class="ndp-poster-img" data-nd="poster-img" src="${posterUrl}" alt="${escapeHtml(item.Name || '')}" />
								</div>
							</div>

							<div class="ndp-hero-main">
								<h1 class="ndp-title${hasNonLatinTitle ? ' is-nonlatin' : ''}" data-nd="title">${escapeHtml(item.Name || '')}</h1>

								${posterMetaParts.length ? `<div class="ndp-meta-line">${posterMetaParts.join('<span class="ndp-meta-dot">&middot;</span>')}</div>` : ''}

								${isResumable ? `
									<div class="nd-progress-block ndp-progress-block">
										<div class="nd-progress-track"><div class="nd-progress-fill" style="width:${Math.min(100, Math.round(playedPct))}%"></div></div>
										<span class="nd-progress-text">${Math.round(playedPct)}%${remainingMins ? ` &middot; ${remainingMins} MIN LEFT` : ''}</span>
									</div>
								` : ''}

								<div class="ndp-action-row">
									<button type="button" class="ndp-play-pill" data-nd="btn-play">
										<span class="ndp-play-dot" aria-hidden="true"></span>
										<span data-nd="btn-play-label">${escapeHtml(playBtnLabel)}</span>
									</button>
									<span class="ndp-vsep" aria-hidden="true"></span>
									${isResumable ? `
										<button type="button" class="ndp-action-btn" data-nd="btn-restart">
											<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg>
											<span>RESTART</span>
										</button>
									` : ''}
									<button type="button" class="ndp-action-btn ${isFav ? 'is-favorite' : ''}" data-nd="btn-favorite">
										<svg viewBox="0 0 24 24" fill="${isFav ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>
										<span>FAVORITE</span>
									</button>
									<button type="button" class="ndp-action-btn ${isPlayed ? 'is-active' : ''}" data-nd="btn-watched">
										<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>
										<span>${isPlayed ? 'WATCHED' : 'MARK WATCHED'}</span>
									</button>
									${!isSeason && !isEpisode ? `
										<button type="button" class="ndp-action-btn" data-nd="btn-trailer">
											<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><polygon points="6 4 20 12 6 20 6 4"/></svg>
											<span>TRAILER</span>
										</button>
									` : ''}
									<div class="ndp-inline-tracks" data-nd="spec-track-bar"></div>
									<span class="ndp-vsep" aria-hidden="true"></span>
									<button type="button" class="ndp-action-btn" data-nd="btn-more">
										<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
										<span>MORE</span>
									</button>
								</div>
							</div>

							${gaugesHtml ? `<div class="ndp-gauges">${gaugesHtml}</div>` : ''}
						</div>
					</div>
				</div>

				<div class="ndp-body">
					<div class="ndp-body-inner">
						<div class="ndp-editorial-grid">
							<div class="ndp-col-synopsis">
								${overview ? `
									<h2 class="nd-sec-label">SYNOPSIS</h2>
									${tagline ? `<p class="ndp-tagline">&ldquo;${escapeHtml(tagline)}&rdquo;</p>` : ''}
									<p class="ndp-synopsis ${isLongOverview ? 'is-clamped' : ''}" data-nd="synopsis">${escapeHtml(overview)}</p>
									${isLongOverview ? '<button type="button" class="nd-readmore-btn" data-nd="readmore">READ MORE</button>' : ''}
								` : ''}
								${inlineCredits.length ? `
									<div class="ndp-credits-inline">
										${inlineCredits.map(r => `<span class="ndp-credit-item"><span class="ndp-credit-k">${r.key}</span><span class="ndp-credit-v">${r.val}</span></span>`).join('')}
									</div>
								` : ''}
							</div>

							${castCrewOrder.length ? `
								<div class="ndp-col-cast">
									<div class="ndp-cast-header">
										<h2 class="nd-sec-label">${hasCrewInRow ? 'CAST &amp; CREW' : 'CAST'}</h2>
										<div class="ndp-cast-right">
											<span class="ndp-cast-readout" data-nd="cast-readout">${escapeHtml(initialCastReadout)}</span>
											<div class="nd-cast-nav" data-nd="cast-nav">
												<button type="button" class="nd-cast-arrow" data-nd="cast-prev" aria-label="Scroll Cast Left">
													<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>
												</button>
												<button type="button" class="nd-cast-arrow" data-nd="cast-next" aria-label="Scroll Cast Right">
													<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>
												</button>
											</div>
										</div>
									</div>
									<div class="nd-cast-row" data-nd="cast-row"></div>
								</div>
							` : ''}
						</div>

						<div class="nd-section" data-nd="seasons-section" style="display:none">
							<h2 class="nd-sec-label">${isSeason ? 'EPISODES' : 'SEASONS &amp; EPISODES'}</h2>
							${isSeries ? '<div class="nd-season-tabs" data-nd="season-tabs"></div>' : ''}
							<div class="nd-episodes-grid" data-nd="episodes-grid"></div>
						</div>

						<div class="nd-section" data-nd="extras-section" style="display:none">
							<h2 class="nd-sec-label">SPECIAL FEATURES</h2>
							<div class="nd-rail" data-nd="extras-rail"></div>
						</div>

						<div class="nd-section" data-nd="similar-section" style="display:none">
							<h2 class="nd-sec-label">MORE LIKE THIS</h2>
							<div class="nd-rail" data-nd="similar-rail"></div>
						</div>
					</div>
				</div>
			`;

			const posterImg = root.querySelector('[data-nd="poster-img"]');
			if (posterImg) {
				posterImg.onerror = () => {
					posterImg.onerror = null;
					posterImg.src = backdropUrl;
				};
			}

			// Resolve exact parent library name (e.g. MOVIES, ARABIC MOVIES, SHOWS) asynchronously
			const libNameEl = root.querySelector('[data-nd="poster-lib-name"]');
			if (libNameEl && token && userId) {
				const ancestorTargetId = (isSeason || isEpisode) && item.SeriesId ? item.SeriesId : item.Id;
				fetch(`${base}/Items/${encodeURIComponent(ancestorTargetId)}/Ancestors?UserId=${encodeURIComponent(userId)}`, { headers })
					.then(r => (r.ok ? r.json() : null))
					.then(ancestors => {
						if (!Array.isArray(ancestors) || !libNameEl.isConnected || seq !== detailsRenderSeq) return;
						const libFolder = ancestors.find(a => a && (a.Type === 'CollectionFolder' || a.Type === 'UserView'))
							|| ancestors.find(a => a && a.Type === 'Folder' && a.Name && a.CollectionType);
						const resolvedName = String(libFolder?.Name || '').trim();
						if (resolvedName) {
							libNameEl.textContent = resolvedName;
							if (/[^\u0000-\u024F\u2000-\u206F]/.test(resolvedName)) {
								libNameEl.classList.add('is-nonlatin');
							}
						}
					})
					.catch(() => { });
			}
		} else {
			root.innerHTML = `
			<div class="nd-hero-stage" data-nd="hero-stage">
				<img class="nd-backdrop-img" src="${backdropUrl}" alt="${escapeHtml(item.Name || '')}" />
				<div class="nd-hero-fade"></div>
				<button type="button" class="nd-center-play" data-nd="center-play" aria-label="${escapeHtml(playBtnLabel)}" title="${escapeHtml(playBtnLabel)}">
					<svg viewBox="0 0 64 64" fill="currentColor" aria-hidden="true">
						<circle cx="14" cy="10" r="3.1"/>
						<circle cx="14" cy="18.8" r="3.1"/>
						<circle cx="14" cy="27.6" r="3.1"/>
						<circle cx="14" cy="36.4" r="3.1"/>
						<circle cx="14" cy="45.2" r="3.1"/>
						<circle cx="14" cy="54" r="3.1"/>
						<circle cx="22.8" cy="14.4" r="3.1"/>
						<circle cx="31.6" cy="18.8" r="3.1"/>
						<circle cx="40.4" cy="23.2" r="3.1"/>
						<circle cx="49.2" cy="27.6" r="3.1"/>
						<circle cx="56" cy="32" r="3.4" class="nd-play-tip-dot"/>
						<circle cx="49.2" cy="36.4" r="3.1"/>
						<circle cx="40.4" cy="40.8" r="3.1"/>
						<circle cx="31.6" cy="45.2" r="3.1"/>
						<circle cx="22.8" cy="49.6" r="3.1"/>
					</svg>
				</button>
			</div>

			<div class="nd-container">
				<div class="nd-eyebrow">
					<span class="nd-eyebrow-dot" aria-hidden="true"></span>
					${eyebrowHtml}
				</div>

				${logoUrl ? `<img class="nd-logo" data-nd="logo" src="${logoUrl}" alt="${escapeHtml(item.Name || '')}" />` : ''}
				<h1 class="nd-title" data-nd="title" ${logoUrl ? 'style="display:none"' : ''}>${escapeHtml(item.Name || '')}</h1>

				${metaHtmlParts.length ? `<div class="nd-meta-line">${metaHtmlParts.join('<span class="nd-meta-sep">&middot;</span>')}</div>` : ''}

				${isResumable ? `
					<div class="nd-progress-block">
						<div class="nd-progress-track"><div class="nd-progress-fill" style="width:${Math.min(100, Math.round(playedPct))}%"></div></div>
						<span class="nd-progress-text">${Math.round(playedPct)}%${remainingMins ? ` &middot; ${remainingMins} MIN LEFT` : ''}</span>
					</div>
				` : ''}

				<div class="nd-actions-row">
					<button type="button" class="nd-btn-primary" data-nd="btn-play">
						<svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><circle cx="4" cy="3" r="1.5"/><circle cx="4" cy="7.6" r="1.5"/><circle cx="4" cy="12.3" r="1.5"/><circle cx="4" cy="17" r="1.5"/><circle cx="8.5" cy="5.3" r="1.5"/><circle cx="8.5" cy="10" r="1.5"/><circle cx="8.5" cy="14.6" r="1.5"/><circle cx="13" cy="7.6" r="1.5"/><circle cx="13" cy="12.3" r="1.5"/><circle cx="17.2" cy="10" r="1.5"/></svg>
						<span data-nd="btn-play-label">${escapeHtml(playBtnLabel)}</span>
						<span class="nd-btn-dot" aria-hidden="true"></span>
					</button>
					${isResumable ? `
						<button type="button" class="nd-btn-ghost" data-nd="btn-restart">
							<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg>
							<span>RESTART</span>
						</button>
					` : ''}
					<button type="button" class="nd-btn-ghost ${isFav ? 'is-favorite' : ''}" data-nd="btn-favorite">
						<svg viewBox="0 0 24 24" fill="${isFav ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>
						<span>FAVORITE</span>
					</button>
					<button type="button" class="nd-btn-ghost ${isPlayed ? 'is-active' : ''}" data-nd="btn-watched">
						<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>
						<span>${isPlayed ? 'WATCHED' : 'MARK WATCHED'}</span>
					</button>
					${!isSeason && !isEpisode ? `
						<button type="button" class="nd-btn-ghost" data-nd="btn-trailer">
							<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="6 4 20 12 6 20 6 4"/></svg>
							<span>TRAILER</span>
						</button>
					` : ''}
					<button type="button" class="nd-btn-ghost" data-nd="btn-more">
						<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
						<span>MORE</span>
					</button>
				</div>

				<div class="nd-spec-track-bar" data-nd="spec-track-bar"></div>

				<div class="nd-editorial-grid">
					<div class="nd-col-left">
						${overview ? `
							<h2 class="nd-sec-label">SYNOPSIS</h2>
							${tagline ? `<p class="nd-tagline">&ldquo;${escapeHtml(tagline)}&rdquo;</p>` : ''}
							<p class="nd-synopsis ${isLongOverview ? 'is-clamped' : ''}" data-nd="synopsis">${escapeHtml(overview)}</p>
							${isLongOverview ? '<button type="button" class="nd-readmore-btn" data-nd="readmore">READ MORE</button>' : ''}
						` : ''}
						${creditRows.length ? `
							<div class="nd-credits-grid">
								${creditRows.map(r => `<span class="nd-credit-key">${r.key}</span><span class="nd-credit-val">${r.val}</span>`).join('')}
							</div>
						` : ''}
					</div>
					${castCrewOrder.length ? `
						<div class="nd-col-right">
							<div class="nd-sec-head">
								<h2 class="nd-sec-label">${hasCrewInRow ? 'CAST &amp; CREW' : 'CAST'}</h2>
								<div class="nd-cast-nav" data-nd="cast-nav">
									<button type="button" class="nd-cast-arrow" data-nd="cast-prev" aria-label="Scroll Cast Left">
										<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>
									</button>
									<button type="button" class="nd-cast-arrow" data-nd="cast-next" aria-label="Scroll Cast Right">
										<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>
									</button>
								</div>
							</div>
							<div class="nd-cast-row" data-nd="cast-row"></div>
						</div>
					` : ''}
				</div>

				<div class="nd-section" data-nd="seasons-section" style="display:none">
					<h2 class="nd-sec-label">${isSeason ? 'EPISODES' : 'SEASONS & EPISODES'}</h2>
					${isSeries ? '<div class="nd-season-tabs" data-nd="season-tabs"></div>' : ''}
					<div class="nd-episodes-grid" data-nd="episodes-grid"></div>
				</div>

				<div class="nd-section" data-nd="extras-section" style="display:none">
					<h2 class="nd-sec-label">SPECIAL FEATURES</h2>
					<div class="nd-rail" data-nd="extras-rail"></div>
				</div>

				<div class="nd-section" data-nd="similar-section" style="display:none">
					<h2 class="nd-sec-label">MORE LIKE THIS</h2>
					<div class="nd-rail" data-nd="similar-rail"></div>
				</div>
			</div>
		`;
		}

		// Logo error fallback -> bold text title
		const logoEl = root.querySelector('[data-nd="logo"]');
		const titleEl = root.querySelector('[data-nd="title"]');
		if (logoEl && titleEl) {
			logoEl.onerror = () => {
				logoEl.style.display = 'none';
				titleEl.style.display = 'block';
			};
		}

		// Eyebrow route links
		root.querySelectorAll('[data-nd-route]').forEach(btn => {
			btn.addEventListener('click', (e) => {
				e.preventDefault();
				navigateTo(btn.getAttribute('data-nd-route'));
			});
		});

		// Read more toggle
		const readMoreBtn = root.querySelector('[data-nd="readmore"]');
		const synEl = root.querySelector('[data-nd="synopsis"]');
		if (readMoreBtn && synEl) {
			readMoreBtn.addEventListener('click', () => {
				const clamped = synEl.classList.toggle('is-clamped');
				readMoreBtn.textContent = clamped ? 'READ MORE' : 'SHOW LESS';
			});
		}

		// Render Specs + Track Selectors (Version / Audio / Subtitles)
		const specBar = root.querySelector('[data-nd="spec-track-bar"]');
		const posterTopSpecs = root.querySelector('[data-nd="poster-top-specs"]');
		function renderSpecAndTrackBar() {
			if (posterTopSpecs) posterTopSpecs.innerHTML = '';
			if (!specBar) return;
			specBar.innerHTML = '';
			const src = mediaSources[selectedSourceIdx];
			if (!src) {
				specBar.style.display = 'none';
				return;
			}
			specBar.style.display = 'flex';

			const chips = extractMediaSpecs(src);
			if (isPosterLayout) {
				if (posterTopSpecs && chips.length) {
					posterTopSpecs.innerHTML = chips
						.map(c => `<span class="ndp-spec-item${c.hi ? ' is-hi' : ''}">${escapeHtml(c.text)}</span>`)
						.join('<span class="ndp-spec-sep">&middot;</span>');
				}
			} else {
				chips.forEach(c => {
					const span = document.createElement('span');
					span.className = c.hi ? 'nd-spec-chip is-highlight' : 'nd-spec-chip';
					span.textContent = c.text;
					specBar.appendChild(span);
				});
			}

			const ddVariant = isPosterLayout ? 'inline' : 'chip';

			// Source / Version dropdown (when multiple versions exist)
			if (mediaSources.length > 1) {
				const verOptions = mediaSources.map((ms, idx) => {
					const specs = extractMediaSpecs(ms).map(s => s.text).join(' · ');
					return {
						value: String(idx),
						label: ms.Name || `Version ${idx + 1}`,
						shortLabel: ms.Name || `V${idx + 1}`,
						sub: specs
					};
				});
				specBar.appendChild(createNothingDropdown({
					prefix: 'VER:',
					headerTitle: 'MEDIA VERSIONS',
					countUnit: 'VERSIONS',
					options: verOptions,
					selectedValue: String(selectedSourceIdx),
					variant: ddVariant,
					onSelect: (val) => {
						selectedSourceIdx = Number(val) || 0;
						const nextSrc = mediaSources[selectedSourceIdx];
						initDefaultsForSource(nextSrc);
						syncNativeTrackSelect(pageEl, '#selectSource, .selectSource', nextSrc?.Id);
						renderSpecAndTrackBar();
					}
				}));
			}

			const streams = Array.isArray(src.MediaStreams) ? src.MediaStreams : [];
			const audioStreams = streams.filter(s => s.Type === 'Audio');
			const subStreams = streams.filter(s => s.Type === 'Subtitle');

			if (audioStreams.length) {
				const audioOptions = audioStreams.map(st => {
					const lang = st.DisplayLanguage || (st.Language ? st.Language.toUpperCase() : '') || 'Default';
					const codec = String(st.Codec || '').toUpperCase();
					const layout = st.ChannelLayout || (st.Channels === 8 ? '7.1' : st.Channels === 6 ? '5.1' : st.Channels === 2 ? 'Stereo' : '');
					const subParts = [];
					if (codec) subParts.push(codec);
					if (layout) subParts.push(String(layout).toUpperCase());
					if (st.BitRate) subParts.push(`${Math.round(st.BitRate / 1000)} KBPS`);
					if (st.IsDefault) subParts.push('DEFAULT');
					const disp = st.DisplayTitle || `${lang}${codec ? ' - ' + codec : ''}`;
					return {
						value: String(st.Index),
						label: disp,
						shortLabel: disp,
						sub: subParts.join(' · ')
					};
				});
				specBar.appendChild(createNothingDropdown({
					prefix: 'AUDIO:',
					headerTitle: 'AUDIO TRACKS',
					countUnit: 'TRACKS',
					options: audioOptions,
					selectedValue: String(selectedAudioIdx),
					variant: ddVariant,
					onSelect: (val) => {
						selectedAudioIdx = Number(val);
						syncNativeTrackSelect(pageEl, '#selectAudio, .selectAudio', selectedAudioIdx);
					}
				}));
			}

			if (subStreams.length) {
				const subOptions = [{
					value: '-1',
					label: 'Off',
					shortLabel: 'Off',
					sub: 'NO SUBTITLES'
				}].concat(subStreams.map(st => {
					const lang = st.DisplayLanguage || (st.Language ? st.Language.toUpperCase() : 'Subtitle');
					const codec = String(st.Codec || '').toUpperCase();
					const subParts = [];
					if (codec) subParts.push(codec);
					if (st.IsExternal) subParts.push('EXTERNAL');
					if (st.IsForced) subParts.push('FORCED');
					if (st.IsDefault) subParts.push('DEFAULT');
					const disp = st.DisplayTitle || lang;
					return {
						value: String(st.Index),
						label: disp,
						shortLabel: disp,
						sub: subParts.join(' · ')
					};
				}));
				specBar.appendChild(createNothingDropdown({
					prefix: 'SUB:',
					headerTitle: 'SUBTITLES',
					countUnit: 'TRACKS',
					options: subOptions,
					selectedValue: String(selectedSubIdx),
					variant: ddVariant,
					onSelect: (val) => {
						selectedSubIdx = Number(val);
						userChangedSub = true;
						syncNativeTrackSelect(pageEl, '#selectSubtitle, .selectSubtitle', selectedSubIdx);
					}
				}));
			}

			if (isPosterLayout && !specBar.children.length) {
				specBar.style.display = 'none';
			}
		}
		renderSpecAndTrackBar();

		// Wire Play / Resume / Restart
		const buildPlayOpts = (forceZero) => {
			const src = mediaSources[selectedSourceIdx];
			const o = {};
			if (forceZero) o.startPositionTicks = 0;
			if (src?.Id) {
				o.mediaSourceId = src.Id;
				if (typeof selectedAudioIdx === 'number' && Number.isFinite(selectedAudioIdx)) {
					o.audioStreamIndex = selectedAudioIdx;
				}
				if (typeof selectedSubIdx === 'number' && Number.isFinite(selectedSubIdx) && (selectedSubIdx >= 0 || userChangedSub)) {
					o.subtitleStreamIndex = selectedSubIdx;
				}
			}
			return o;
		};

		const doPlay = (forceZero) => triggerItemPlay(primaryPlayTarget, buildPlayOpts(forceZero));
		root.querySelector('[data-nd="btn-play"]')?.addEventListener('click', () => doPlay(false));
		root.querySelector('[data-nd="center-play"]')?.addEventListener('click', () => doPlay(false));
		root.querySelector('[data-nd="btn-restart"]')?.addEventListener('click', () => doPlay(true));

		// Wire Favorite toggle
		const favBtn = root.querySelector('[data-nd="btn-favorite"]');
		if (favBtn) {
			let favBusy = false;
			favBtn.addEventListener('click', async () => {
				if (favBusy) return;
				favBusy = true;
				const next = !isFav;
				try {
					const method = next ? 'POST' : 'DELETE';
					const r = await fetch(`${base}/Users/${userId}/FavoriteItems/${encodeURIComponent(item.Id)}`, { method, headers });
					if (r.ok) {
						isFav = next;
						item.UserData = { ...(item.UserData || {}), IsFavorite: isFav };
						detailItemCache.delete(detailCacheKey);
						favBtn.classList.toggle('is-favorite', isFav);
						const svg = favBtn.querySelector('svg');
						if (svg) svg.setAttribute('fill', isFav ? 'currentColor' : 'none');
					}
				} catch (e) { } finally {
					favBusy = false;
				}
			});
		}

		// Wire Watched toggle
		const watchedBtn = root.querySelector('[data-nd="btn-watched"]');
		if (watchedBtn) {
			let watchedBusy = false;
			watchedBtn.addEventListener('click', async () => {
				if (watchedBusy) return;
				watchedBusy = true;
				const next = !isPlayed;
				try {
					const method = next ? 'POST' : 'DELETE';
					const r = await fetch(`${base}/Users/${userId}/PlayedItems/${encodeURIComponent(item.Id)}`, { method, headers });
					if (r.ok) {
						isPlayed = next;
						item.UserData = { ...(item.UserData || {}), Played: isPlayed, PlayedPercentage: 0, PlaybackPositionTicks: 0 };
						detailItemCache.delete(detailCacheKey);
						watchedBtn.classList.toggle('is-active', isPlayed);
						const lbl = watchedBtn.querySelector('span');
						if (lbl) lbl.textContent = isPlayed ? 'WATCHED' : 'MARK WATCHED';
					}
				} catch (e) { } finally {
					watchedBusy = false;
				}
			});
		}

		// Wire Trailer
		root.querySelector('[data-nd="btn-trailer"]')?.addEventListener('click', () => {
			playTrailerForItem(item);
		});

		// Wire + MORE directly to Jellyfin's real native full context menu button (centered modal popup)
		root.querySelector('[data-nd="btn-more"]')?.addEventListener('click', (e) => {
			e.preventDefault();
			e.stopPropagation();
			const nativeMore = findNativeMoreButton(pageEl);
			if (nativeMore) {
				nativeMore.click();
				requestAnimationFrame(syncCenteredActionSheets);
				setTimeout(syncCenteredActionSheets, 50);
			}
		});

		// Populate Circular Monochrome-to-Color Cast & Crew Portraits (Director, Writer, Cast)
		const castRow = root.querySelector('[data-nd="cast-row"]');
		const castReadoutEl = root.querySelector('[data-nd="cast-readout"]');
		if (castRow) {
			attachHorizontalSwipeGuard(castRow);
			castCrewOrder.forEach((entry, idx) => {
				const person = entry.person;
				const card = document.createElement('button');
				card.type = 'button';
				card.className = isPosterLayout && idx === 0 ? 'nd-cast-card is-selected' : 'nd-cast-card';
				const imgUrl = person.PrimaryImageTag
					? `${base}/Items/${person.Id}/Images/Primary?quality=82&fillWidth=220&tag=${person.PrimaryImageTag}${tok}`
					: '';
				const initials = String(person.Name || '?').split(/\s+/).slice(0, 2).map(s => s[0]).join('').toUpperCase();
				const roleText = entry.isCrew
					? entry.crewRoles.join(' · ')
					: (entry.actorRole || '');
				card.innerHTML = isPosterLayout
					? `
						<div class="nd-cast-avatar">
							${imgUrl ? `<img src="${imgUrl}" alt="${escapeHtml(person.Name || '')}" loading="lazy" />` : `<div class="nd-cast-initials">${escapeHtml(initials)}</div>`}
						</div>
						<span class="nd-cast-name">${escapeHtml(person.Name || '')}</span>
					`
					: `
						<div class="nd-cast-avatar">
							${imgUrl ? `<img src="${imgUrl}" alt="${escapeHtml(person.Name || '')}" loading="lazy" />` : `<div class="nd-cast-initials">${escapeHtml(initials)}</div>`}
						</div>
						<span class="nd-cast-name">${escapeHtml(person.Name || '')}</span>
						${roleText ? `<span class="nd-cast-role${entry.isCrew ? ' is-crew' : ''}">${escapeHtml(roleText)}</span>` : ''}
					`;
				const img = card.querySelector('img');
				if (img) {
					img.onerror = () => {
						img.replaceWith(Object.assign(document.createElement('div'), { className: 'nd-cast-initials', textContent: initials }));
					};
				}
				if (isPosterLayout && castReadoutEl) {
					const updateCastReadout = () => {
						castReadoutEl.textContent = roleText ? `${person.Name} — ${roleText}` : (person.Name || '');
						castRow.querySelectorAll('.nd-cast-card.is-selected').forEach(el => el.classList.remove('is-selected'));
						card.classList.add('is-selected');
					};
					card.addEventListener('mouseenter', updateCastReadout);
					card.addEventListener('focus', updateCastReadout);
				}
				if (person.Id) {
					card.addEventListener('click', () => navigateTo(`/details?id=${person.Id}`));
				}
				castRow.appendChild(card);
			});

			const castPrev = root.querySelector('[data-nd="cast-prev"]');
			const castNext = root.querySelector('[data-nd="cast-next"]');
			if (castPrev) castPrev.addEventListener('click', () => castRow.scrollBy({ left: -340, behavior: 'smooth' }));
			if (castNext) castNext.addEventListener('click', () => castRow.scrollBy({ left: 340, behavior: 'smooth' }));
		}

		// Protect horizontal rails on Details page from parent swipe gestures
		root.querySelectorAll('[data-nd="season-tabs"], [data-nd="extras-rail"], [data-nd="similar-rail"]').forEach(attachHorizontalSwipeGuard);

		// Render Episodes Grid helper (used by both TV Series Season Tabs and Season Page)
		const epGrid = root.querySelector('[data-nd="episodes-grid"]');
		function renderEpisodeCards(episodes) {
			if (!epGrid) return;
			epGrid.innerHTML = '';
			episodes.forEach(ep => {
				const card = document.createElement('div');
				card.className = 'nd-ep-card';
				const thumbUrl = ep.ImageTags?.Primary
					? `${base}/Items/${ep.Id}/Images/Primary?quality=80&fillWidth=340&tag=${ep.ImageTags.Primary}${tok}`
					: backdropUrl;
				const epCode = (ep.ParentIndexNumber != null && ep.IndexNumber != null)
					? `S${String(ep.ParentIndexNumber).padStart(2, '0')}E${String(ep.IndexNumber).padStart(2, '0')}`
					: (ep.IndexNumber != null ? `EP ${String(ep.IndexNumber).padStart(2, '0')}` : 'EPISODE');
				const epRt = formatMinutes(ep.RunTimeTicks);
				const epPct = Number(ep.UserData?.PlayedPercentage || 0);

				card.innerHTML = `
					<div class="nd-ep-thumb">
						<img src="${thumbUrl}" alt="${escapeHtml(ep.Name || '')}" loading="lazy" />
						<div class="nd-ep-play-overlay">
							<button type="button" class="nd-ep-play-btn" aria-label="Play Episode">
								<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>
							</button>
						</div>
						${epPct > 1 && epPct < 98 ? `<div class="nd-ep-prog"><div class="nd-ep-prog-fill" style="width:${Math.round(epPct)}%"></div></div>` : ''}
					</div>
					<div class="nd-ep-body">
						<div class="nd-ep-meta">
							<span>${escapeHtml(epCode)}${ep.UserData?.Played ? ' &middot; WATCHED' : ''}</span>
							${epRt ? `<span>${escapeHtml(epRt)}</span>` : ''}
						</div>
						<div class="nd-ep-title">${escapeHtml(ep.Name || '')}</div>
						${ep.Overview ? `<div class="nd-ep-desc">${escapeHtml(ep.Overview)}</div>` : ''}
					</div>
				`;

				card.querySelector('.nd-ep-play-btn')?.addEventListener('click', (e) => {
					e.preventDefault();
					e.stopPropagation();
					triggerItemPlay(ep);
				});
				card.addEventListener('click', () => navigateTo(`/details?id=${ep.Id}`));
				epGrid.appendChild(card);
			});
		}

		// Mount into #itemDetailPage IMMEDIATELY after main item resolves (zero delay!)
		pageEl.querySelectorAll('.nothing-details-root').forEach(el => el.remove());
		pageEl.classList.add('nothing-details-active');
		pageEl.setAttribute('data-nothing-detail-id', itemId);
		pageEl.setAttribute('data-nothing-detail-style', detailsStyle);
		pageEl.insertBefore(root, pageEl.firstChild);

		// Start silent ambient Hero Theme Video (plays once then fades back to daily backdrop)
		startDetailsHeroThemeVideo(root.querySelector('[data-nd="hero-stage"]'), item, base, token, userId).catch(() => { });

		// Stream secondary sections asynchronously (Seasons, NextUp, Extras, Similar)
		const renderPosterRail = (sectionEl, railEl, list) => {
			if (!sectionEl || !railEl || !list.length) return;
			sectionEl.style.display = 'block';
			list.forEach(it => {
				const btn = document.createElement('button');
				btn.type = 'button';
				btn.className = 'nd-poster-card';
				const pUrl = it.ImageTags?.Primary
					? `${base}/Items/${it.Id}/Images/Primary?quality=80&fillWidth=260&tag=${it.ImageTags.Primary}${tok}`
					: `${base}/Items/${it.Id}/Images/Backdrop/0?quality=80&fillWidth=300${tok}`;
				btn.innerHTML = `
					<div class="nd-poster-img-wrap"><img src="${pUrl}" alt="${escapeHtml(it.Name || '')}" loading="lazy" /></div>
					<div class="nd-poster-name">${escapeHtml(it.Name || '')}</div>
					${it.ProductionYear ? `<div class="nd-poster-year">${escapeHtml(it.ProductionYear)}</div>` : ''}
				`;
				btn.addEventListener('click', () => {
					if (it.Type === 'Video') triggerItemPlay(it);
					else navigateTo(`/details?id=${it.Id}`);
				});
				railEl.appendChild(btn);
			});
		};

		Promise.all([seasonsPromise, nextUpPromise, seasonEpisodesPromise]).then(([seasonsData, nextUpData, seasonEpsData]) => {
			if (seq !== detailsRenderSeq || !root.isConnected || !isNothingActive()) return;
			const seasons = Array.isArray(seasonsData?.Items) ? seasonsData.Items : [];
			const nextUpItem = Array.isArray(nextUpData?.Items) && nextUpData.Items.length ? nextUpData.Items[0] : null;
			const directSeasonEpisodes = Array.isArray(seasonEpsData?.Items) ? seasonEpsData.Items : [];

			if (isSeries && nextUpItem) {
				primaryPlayTarget = nextUpItem;
				const epPct = Number(nextUpItem?.UserData?.PlayedPercentage || 0);
				if (nextUpItem.ParentIndexNumber != null && nextUpItem.IndexNumber != null) {
					const code = `S${String(nextUpItem.ParentIndexNumber).padStart(2, '0')} E${String(nextUpItem.IndexNumber).padStart(2, '0')}`;
					const nextLabel = (epPct > 1 && epPct < 98) ? `RESUME ${code}` : `PLAY ${code}`;
					const playSpan = root.querySelector('[data-nd="btn-play-label"]') || root.querySelector('[data-nd="btn-play"] span');
					if (playSpan) playSpan.textContent = nextLabel;
				}
			}

			const seasonsSec = root.querySelector('[data-nd="seasons-section"]');
			if (isSeason && directSeasonEpisodes.length) {
				if (seasonsSec) seasonsSec.style.display = 'block';
				renderEpisodeCards(directSeasonEpisodes);
			} else if (isSeries && seasons.length) {
				if (seasonsSec) seasonsSec.style.display = 'block';
				const tabsWrap = root.querySelector('[data-nd="season-tabs"]');
				const seasonCache = new Map();
				let seasonLoadSeq = 0;
				const loadSeason = async (season, tabBtn) => {
					const sSeq = ++seasonLoadSeq;
					if (tabsWrap) {
						tabsWrap.querySelectorAll('.nd-season-tab').forEach(b => b.classList.remove('is-active'));
						if (tabBtn) tabBtn.classList.add('is-active');
					}
					if (seasonCache.has(season.Id)) {
						renderEpisodeCards(seasonCache.get(season.Id));
						return;
					}
					if (epGrid) epGrid.innerHTML = '<div class="nd-progress-text" style="padding:12px 0;">LOADING EPISODES...</div>';
					try {
						const r = await fetch(`${base}/Shows/${encodeURIComponent(item.Id)}/Episodes?SeasonId=${encodeURIComponent(season.Id)}&UserId=${encodeURIComponent(userId)}&Fields=Overview,RunTimeTicks,UserData,ImageTags`, { headers });
						if (sSeq !== seasonLoadSeq || seq !== detailsRenderSeq || !root.isConnected || !isNothingActive()) return;
						if (!r.ok) {
							if (epGrid) epGrid.innerHTML = '<div class="nd-progress-text" style="padding:12px 0;">UNABLE TO LOAD EPISODES</div>';
							return;
						}
						const d = await r.json();
						if (sSeq !== seasonLoadSeq || seq !== detailsRenderSeq || !root.isConnected || !isNothingActive()) return;
						const eps = Array.isArray(d?.Items) ? d.Items : [];
						seasonCache.set(season.Id, eps);
						renderEpisodeCards(eps);
					} catch (e) {
						if (sSeq === seasonLoadSeq && seq === detailsRenderSeq && root.isConnected && isNothingActive() && epGrid) {
							epGrid.innerHTML = '<div class="nd-progress-text" style="padding:12px 0;">UNABLE TO LOAD EPISODES</div>';
						}
					}
				};

				if (tabsWrap) {
					const defaultSeasonId = nextUpItem?.SeasonId || seasons[0].Id;
					let defaultSeason = seasons[0];
					let defaultBtn = null;
					seasons.forEach((s) => {
						const btn = document.createElement('button');
						btn.type = 'button';
						btn.className = 'nd-season-tab';
						btn.textContent = s.Name || `SEASON ${s.IndexNumber ?? ''}`;
						btn.addEventListener('click', () => loadSeason(s, btn));
						tabsWrap.appendChild(btn);
						if (s.Id === defaultSeasonId) {
							defaultSeason = s;
							defaultBtn = btn;
						}
					});
					loadSeason(defaultSeason, defaultBtn || tabsWrap.firstChild);
				}
			}
		}).catch(() => { });

		extrasPromise.then((extrasData) => {
			if (seq !== detailsRenderSeq || !root.isConnected || !isNothingActive()) return;
			const extraItems = Array.isArray(extrasData) ? extrasData : (Array.isArray(extrasData?.Items) ? extrasData.Items : []);
			renderPosterRail(root.querySelector('[data-nd="extras-section"]'), root.querySelector('[data-nd="extras-rail"]'), extraItems);
		}).catch(() => { });

		similarPromise.then((similarData) => {
			if (seq !== detailsRenderSeq || !root.isConnected || !isNothingActive()) return;
			const similarItems = Array.isArray(similarData?.Items) ? similarData.Items : [];
			renderPosterRail(root.querySelector('[data-nd="similar-section"]'), root.querySelector('[data-nd="similar-rail"]'), similarItems);
		}).catch(() => { });
	}

	function findNativeMoreButton(pageEl) {
		if (!pageEl) return null;
		const selectors = [
			'.mainDetailButtons .btnMoreCommands',
			'.btnMoreCommands',
			'button[data-action="menu"]',
			'button[data-action="more"]'
		];
		for (let i = 0; i < selectors.length; i++) {
			const nodes = pageEl.querySelectorAll(selectors[i]);
			for (let j = 0; j < nodes.length; j++) {
				const el = nodes[j];
				if (!el.closest('.nothing-details-root') && !el.closest('.card')) {
					return el;
				}
			}
		}
		return null;
	}

	/* ======================================================================
	 * STAGE 5B: NOTHING PERSON / ACTOR DETAILS PAGE
	 * Ported from Nova Person layout with Nothing OS Doto typography & frameless OLED styling
	 * ====================================================================== */
	function formatPersonBirthDate(birthDateStr, deathDateStr) {
		if (!birthDateStr) return 'N/A';
		try {
			const birthDate = new Date(birthDateStr);
			if (isNaN(birthDate.getTime())) return 'N/A';
			const months = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
			const birthMonth = birthDate.getUTCMonth();
			const day = birthDate.getUTCDate();
			const year = birthDate.getUTCFullYear();
			const month = months[birthMonth];

			let ageStr = '';
			if (deathDateStr) {
				const deathDate = new Date(deathDateStr);
				if (!isNaN(deathDate.getTime())) {
					let age = deathDate.getUTCFullYear() - year;
					const dm = deathDate.getUTCMonth() - birthMonth;
					if (dm < 0 || (dm === 0 && deathDate.getUTCDate() < day)) age--;
					if (age > 0 && age < 130) ageStr = ` (DIED AT ${age})`;
				}
			} else {
				const now = new Date();
				let age = now.getFullYear() - year;
				const m = now.getMonth() - birthMonth;
				if (m < 0 || (m === 0 && now.getDate() < day)) age--;
				if (age > 0 && age < 120) ageStr = ` (${age} YEARS OLD)`;
			}
			return `${month} ${day}, ${year}${ageStr}`;
		} catch (e) {
			return 'N/A';
		}
	}

	function classifyPersonRole(roleStr) {
		if (!roleStr) return null;
		const r = String(roleStr).toLowerCase();
		if (r.includes('director') || r.includes('directing')) return 'DIRECTOR';
		if (r.includes('writer') || r.includes('writing') || r.includes('screenplay')) return 'WRITER';
		if (r.includes('composer') || r.includes('music') || r.includes('sound')) return 'COMPOSER';
		if (r.includes('producer') || r.includes('production')) return 'PRODUCER';
		if (r.includes('cinematograph') || r.includes('camera')) return 'CINEMATOGRAPHER';
		if (r.includes('editor') || r.includes('editing')) return 'EDITOR';
		if (r.includes('creator')) return 'CREATOR';
		if (r.includes('actress')) return 'ACTRESS';
		if (r.includes('actor') || r.includes('acting') || r.includes('gueststar')) return 'ACTOR';
		return null;
	}

	function roleToKnownFor(roleName) {
		if (roleName === 'DIRECTOR') return 'Directing';
		if (roleName === 'WRITER') return 'Writing';
		if (roleName === 'COMPOSER') return 'Music';
		if (roleName === 'PRODUCER') return 'Producing';
		if (roleName === 'CINEMATOGRAPHER') return 'Cinematography';
		if (roleName === 'EDITOR') return 'Editing';
		if (roleName === 'CREATOR') return 'Creating';
		return 'Acting';
	}

	function inferRoleFromOverview(overview) {
		const txt = String(overview || '').toLowerCase();
		if (txt.includes('director') || txt.includes('directed')) return 'DIRECTOR';
		if (txt.includes('screenwriter') || txt.includes('playwright') || txt.includes('writer')) return 'WRITER';
		if (txt.includes('composer') || txt.includes('musician')) return 'COMPOSER';
		if (txt.includes('producer')) return 'PRODUCER';
		if (txt.includes('cinematographer')) return 'CINEMATOGRAPHER';
		if (txt.includes('actress')) return 'ACTRESS';
		return 'ACTOR';
	}

	function detectRoleFromFilmography(items, personId, personName) {
		if (!Array.isArray(items) || !items.length) return null;
		const typeCounts = {};
		for (let i = 0; i < items.length; i++) {
			const ppl = items[i]?.People;
			if (!Array.isArray(ppl)) continue;
			for (let j = 0; j < ppl.length; j++) {
				const p = ppl[j];
				if (p && (p.Id === personId || (personName && p.Name === personName))) {
					const t = String(p.Type || '').trim();
					if (t) typeCounts[t] = (typeCounts[t] || 0) + 1;
				}
			}
		}
		const priority = ['Director', 'Writer', 'Producer', 'Composer', 'Creator', 'Actor', 'GuestStar'];
		for (let i = 0; i < priority.length; i++) {
			if (typeCounts[priority[i]]) return classifyPersonRole(priority[i]);
		}
		let best = null;
		let bestCount = 0;
		Object.keys(typeCounts).forEach(k => {
			if (typeCounts[k] > bestCount) {
				bestCount = typeCounts[k];
				best = k;
			}
		});
		return classifyPersonRole(best);
	}

	function renderNothingPersonPage(pageEl, item, itemId, seq, base, token, userId, headers) {
		stopNothingThemeVideos();
		const tok = token ? `&api_key=${token}` : '';

		// Portrait URL
		const primaryTag = item.PrimaryImageTag || item.ImageTags?.Primary || '';
		const tagParam = primaryTag ? `&tag=${primaryTag}` : '';
		const portraitUrl = `${base}/Items/${encodeURIComponent(item.Id)}/Images/Primary?quality=90&fillWidth=1000${tagParam}${tok}`;

		// Stacked First / Last Name (matching Nova Person layout)
		const fullName = String(item.Name || '').trim();
		const nameParts = fullName.split(/\s+/);
		const firstName = nameParts[0] || '';
		const lastName = nameParts.slice(1).join(' ');
		const nameHtml = lastName ? `${escapeHtml(firstName)}<br>${escapeHtml(lastName)}` : escapeHtml(firstName);

		// Biography
		const overview = String(item.Overview || '').trim() || 'No biography available for this person.';
		const hasLongBio = overview.length > 250;

		// Initial role (refined immediately once filmography resolves)
		const initialRole = inferRoleFromOverview(item.Overview);
		const birthStr = formatPersonBirthDate(item.PremiereDate || item.BirthDate, item.EndDate || item.DeathDate);
		const placeOfBirth = item.PlaceOfBirth || (Array.isArray(item.ProductionLocations) && item.ProductionLocations.length ? item.ProductionLocations.join(', ') : '') || 'N/A';

		// External Databases (IMDb, TMDB)
		const dbLinks = [];
		const imdbId = item.ProviderIds?.Imdb || item.ProviderIds?.imdb;
		const tmdbId = item.ProviderIds?.Tmdb || item.ProviderIds?.tmdb || item.ProviderIds?.TMDB;
		if (imdbId) {
			dbLinks.push(`<a href="https://www.imdb.com/name/${encodeURIComponent(imdbId)}" target="_blank" rel="noopener" class="np-db-link">IMDb</a>`);
		}
		if (tmdbId) {
			dbLinks.push(`<a href="https://www.themoviedb.org/person/${encodeURIComponent(tmdbId)}" target="_blank" rel="noopener" class="np-db-link">TMDB</a>`);
		}
		const dbHtml = dbLinks.length ? dbLinks.join('<span class="np-db-sep">/</span>') : 'N/A';

		let isFav = Boolean(item.UserData?.IsFavorite);

		// Root carries .nothing-details-root so instant CSS masking & cleanup work seamlessly
		const root = document.createElement('div');
		root.className = 'nothing-details-root nothing-person-root';
		root.setAttribute('data-nothing-node', '1');

		root.innerHTML = `
			<div class="np-hero-bg">
				<img src="${portraitUrl}" alt="${escapeHtml(fullName)}" class="np-hero-img" data-np="portrait" />
				<div class="np-gradient-overlay"></div>
			</div>

			<section class="np-hero-content">
				<div class="np-left-col">
					<div class="np-name-wrap">
						<h1 class="np-name-title">${nameHtml}</h1>
						<div class="np-role-row">
							<span class="np-role-dot" aria-hidden="true"></span>
							<span class="np-role-badge" data-np="role-badge">${escapeHtml(initialRole)}</span>
						</div>
					</div>

					<div class="np-bio-wrap ${hasLongBio ? 'is-truncated' : ''}" data-np="bio-box">
						<p class="np-bio-text">${escapeHtml(overview)}</p>
					</div>
					${hasLongBio ? `
						<button type="button" class="np-read-more-btn" data-np="read-more">
							<span>READ MORE</span>
							<svg width="12" height="12" fill="none" stroke="currentColor" viewBox="0 0 24 24" style="transition:transform 0.28s ease;"><path d="M19 9l-7 7-7-7" stroke-linecap="round" stroke-linejoin="round" stroke-width="2.2"></path></svg>
						</button>
					` : ''}

					<div class="np-info-grid">
						<div class="np-info-label">BORN</div>
						<div class="np-info-val">${escapeHtml(birthStr)}</div>

						<div class="np-info-label">BIRTH PLACE</div>
						<div class="np-info-val">${escapeHtml(placeOfBirth)}</div>

						<div class="np-info-label">KNOWN FOR</div>
						<div class="np-info-val" data-np="known-for">${escapeHtml(roleToKnownFor(initialRole))}</div>

						<div class="np-info-label">DATABASES</div>
						<div class="np-info-val">${dbHtml}</div>

						<div class="np-info-label">ALSO KNOWN AS</div>
						<div class="np-info-val">${escapeHtml(fullName)}</div>
					</div>
				</div>

				<div class="np-right-actions">
					<div class="np-action-btns">
						<button type="button" class="np-action-btn ${isFav ? 'is-fav' : ''}" data-np="btn-fav" title="${isFav ? 'Remove Favorite' : 'Add to Favorites'}" aria-label="${isFav ? 'Remove Favorite' : 'Add to Favorites'}">
							<svg width="20" height="20" fill="${isFav ? 'currentColor' : 'none'}" stroke="currentColor" viewBox="0 0 24 24"><path d="M4.318 6.318a4.5 4.5 0 000 6.364L12 20.364l7.682-7.682a4.5 4.5 0 00-6.364-6.364L12 7.636l-1.318-1.318a4.5 4.5 0 00-6.364 0z" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"></path></svg>
						</button>
						<button type="button" class="np-action-btn" data-np="btn-more" title="More Options" aria-label="More Options">
							<svg width="20" height="20" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path d="M12 5v.01M12 12v.01M12 19v.01M12 6a1 1 0 110-2 1 1 0 010 2zm0 7a1 1 0 110-2 1 1 0 010 2zm0 7a1 1 0 110-2 1 1 0 010 2z" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"></path></svg>
						</button>
					</div>
				</div>
			</section>

			<section class="np-movies-section">
				<div class="np-movies-header">
					<h2 data-np="movies-heading">MOVIES &amp; SHOWS</h2>
					<span class="np-movies-count" data-np="movies-count"></span>
				</div>
				<div class="np-movies-grid" data-np="movies-grid">
					<p class="np-movies-empty">LOADING FILMOGRAPHY...</p>
				</div>
			</section>
		`;

		// Hide broken portrait cleanly instead of showing a broken image icon
		const portraitImg = root.querySelector('[data-np="portrait"]');
		if (portraitImg) {
			portraitImg.onerror = () => {
				portraitImg.style.display = 'none';
			};
		}

		// Read more / Read less toggle
		const readMoreBtn = root.querySelector('[data-np="read-more"]');
		const bioBox = root.querySelector('[data-np="bio-box"]');
		if (readMoreBtn && bioBox) {
			readMoreBtn.addEventListener('click', () => {
				const truncated = bioBox.classList.toggle('is-truncated');
				const label = readMoreBtn.querySelector('span');
				const chevron = readMoreBtn.querySelector('svg');
				if (label) label.textContent = truncated ? 'READ MORE' : 'READ LESS';
				if (chevron) chevron.style.transform = truncated ? 'rotate(0deg)' : 'rotate(180deg)';
			});
		}

		// Favorite toggle
		const favBtn = root.querySelector('[data-np="btn-fav"]');
		if (favBtn) {
			let favBusy = false;
			favBtn.addEventListener('click', async () => {
				if (favBusy) return;
				favBusy = true;
				const next = !isFav;
				try {
					const method = next ? 'POST' : 'DELETE';
					const r = await fetch(`${base}/Users/${userId}/FavoriteItems/${encodeURIComponent(item.Id)}`, { method, headers });
					if (r.ok) {
						isFav = next;
						item.UserData = { ...(item.UserData || {}), IsFavorite: isFav };
						detailItemCache.delete(`${userId}:${item.Id}`);
						favBtn.classList.toggle('is-fav', isFav);
						const labelText = isFav ? 'Remove Favorite' : 'Add to Favorites';
						favBtn.title = labelText;
						favBtn.setAttribute('aria-label', labelText);
						const svg = favBtn.querySelector('svg');
						if (svg) svg.setAttribute('fill', isFav ? 'currentColor' : 'none');
					}
				} catch (e) { } finally {
					favBusy = false;
				}
			});
		}

		// More button -> native Jellyfin command menu centered via Nothing modal CSS
		const moreBtn = root.querySelector('[data-np="btn-more"]');
		if (moreBtn) {
			moreBtn.addEventListener('click', (e) => {
				e.preventDefault();
				e.stopPropagation();
				const nativeMore = findNativeMoreButton(pageEl);
				if (nativeMore) {
					nativeMore.click();
					requestAnimationFrame(syncCenteredActionSheets);
					setTimeout(syncCenteredActionSheets, 50);
				}
			});
		}

		// Mount IMMEDIATELY (zero flash of native Jellyfin Person view!)
		pageEl.querySelectorAll('.nothing-details-root').forEach(el => el.remove());
		pageEl.classList.add('nothing-details-active');
		pageEl.setAttribute('data-nothing-detail-id', itemId);
		pageEl.insertBefore(root, pageEl.firstChild);

		// Stream filmography & exact role in ONE background request
		const filmUrl = `${base}/Users/${encodeURIComponent(userId)}/Items?PersonIds=${encodeURIComponent(itemId)}&IncludeItemTypes=Movie,Series&Recursive=true&Fields=People,ImageTags,BackdropImageTags,ProductionYear,PremiereDate&SortBy=PremiereDate,SortName&SortOrder=Descending&Limit=24`;
		fetch(filmUrl, { headers })
			.then(r => {
				if (!r.ok) throw new Error(String(r.status));
				return r.json();
			})
			.then(data => {
				if (seq !== detailsRenderSeq || !root.isConnected || !isNothingActive()) return;
				const credits = Array.isArray(data?.Items) ? data.Items : [];

				// Update detected role & Known For from Jellyfin People arrays
				const detectedRole = detectRoleFromFilmography(credits, itemId, fullName);
				if (detectedRole) {
					const badgeEl = root.querySelector('[data-np="role-badge"]');
					const knownEl = root.querySelector('[data-np="known-for"]');
					if (badgeEl) badgeEl.textContent = detectedRole;
					if (knownEl) knownEl.textContent = roleToKnownFor(detectedRole);
				}

				const grid = root.querySelector('[data-np="movies-grid"]');
				const countEl = root.querySelector('[data-np="movies-count"]');
				const headingEl = root.querySelector('[data-np="movies-heading"]');
				if (!grid) return;

				if (!credits.length) {
					grid.innerHTML = '<p class="np-movies-empty">NO TITLES FOUND IN LIBRARY</p>';
					return;
				}

				const hasMovies = credits.some(c => c.Type === 'Movie');
				const hasSeries = credits.some(c => c.Type === 'Series');
				if (headingEl) {
					if (hasMovies && !hasSeries) headingEl.textContent = 'MOVIES';
					else if (!hasMovies && hasSeries) headingEl.textContent = 'TV SHOWS';
					else headingEl.textContent = 'MOVIES & SHOWS';
				}
				if (countEl) {
					countEl.textContent = `[ ${String(credits.length).padStart(2, '0')} ]`;
				}

				grid.innerHTML = '';
				credits.forEach(m => {
					const card = document.createElement('button');
					card.type = 'button';
					card.className = 'np-movie-card';

					const bdTag = Array.isArray(m.BackdropImageTags) && m.BackdropImageTags.length ? m.BackdropImageTags[0] : '';
					const prTag = m.ImageTags?.Primary || '';
					const thumbUrl = bdTag
						? `${base}/Items/${encodeURIComponent(m.Id)}/Images/Backdrop/0?quality=82&fillWidth=520&tag=${bdTag}${tok}`
						: `${base}/Items/${encodeURIComponent(m.Id)}/Images/Primary?quality=82&fillWidth=420${prTag ? `&tag=${prTag}` : ''}${tok}`;
					const mYear = m.ProductionYear || (m.PremiereDate ? new Date(m.PremiereDate).getUTCFullYear() : '');
					const mTypeLabel = m.Type === 'Series' ? 'SERIES' : 'MOVIE';
					const metaStr = mYear ? `${mYear} · ${mTypeLabel}` : mTypeLabel;

					card.innerHTML = `
						<div class="np-card-img-wrap">
							<img src="${thumbUrl}" alt="${escapeHtml(m.Name || '')}" loading="lazy" class="np-card-img" />
							<div class="np-card-overlay"><span>VIEW ${mTypeLabel}</span></div>
						</div>
						<h3 class="np-card-title">${escapeHtml(m.Name || '')}</h3>
						<p class="np-card-year">${escapeHtml(metaStr)}</p>
					`;
					const img = card.querySelector('img');
					if (img) {
						img.onerror = () => {
							img.style.opacity = '0';
						};
					}
					card.addEventListener('click', () => navigateTo(`/details?id=${m.Id}`));
					grid.appendChild(card);
				});
			})
			.catch(() => {
				if (!root.isConnected) return;
				const grid = root.querySelector('[data-np="movies-grid"]');
				if (grid) grid.innerHTML = '<p class="np-movies-empty">UNABLE TO LOAD FILMOGRAPHY</p>';
			});
	}

	/* ======================================================================
	 * STAGE 7A: NOTHING COLLECTIONS / BOXSET / PLAYLIST DETAILS PAGE
	 * ====================================================================== */
	function formatTotalHours(ticks) {
		const mins = Math.round((Number(ticks) || 0) / 600000000);
		if (mins <= 0) return '';
		const h = Math.floor(mins / 60);
		const m = mins % 60;
		return h > 0 ? (m > 0 ? `${h}H ${m}M` : `${h}H`) : `${m}M`;
	}

	function renderNothingCollectionPage(pageEl, item, itemId, seq, base, token, userId, headers) {
		stopNothingThemeVideos();
		const tok = token ? `&api_key=${token}` : '';
		const isPlaylist = item.Type === 'Playlist';
		const dateSeed = Math.floor(Date.now() / (1000 * 60 * 60 * 24));
		const bdList = Array.isArray(item.BackdropImageTags) ? item.BackdropImageTags : [];
		const bdIdx = bdList.length > 1 ? (dateSeed % bdList.length) : 0;
		const bdTag = bdList[bdIdx] || null;
		const initialBackdrop = bdTag
			? `${base}/Items/${encodeURIComponent(item.Id)}/Images/Backdrop/${bdIdx}?quality=85&fillWidth=1600&tag=${bdTag}${tok}`
			: (item.ImageTags?.Primary ? `${base}/Items/${encodeURIComponent(item.Id)}/Images/Primary?quality=85&fillWidth=1200&tag=${item.ImageTags.Primary}${tok}` : '');
		const logoUrl = item.ImageTags?.Logo
			? `${base}/Items/${encodeURIComponent(item.Id)}/Images/Logo?quality=90&fillWidth=600&tag=${item.ImageTags.Logo}${tok}`
			: null;

		const overview = String(item.Overview || '').trim();
		const isLongOverview = overview.length > 260;
		let isFav = Boolean(item.UserData?.IsFavorite);
		let collectionItems = [];
		let activeSort = 'chrono';

		const root = document.createElement('div');
		root.className = 'nothing-details-root nothing-collection-root';
		root.setAttribute('data-nothing-node', '1');

		root.innerHTML = `
			<div class="nc-hero-stage" data-nc="hero-stage">
				<img class="nc-backdrop-img" data-nc="backdrop" ${initialBackdrop ? `src="${initialBackdrop}"` : ''} alt="${escapeHtml(item.Name || '')}" ${initialBackdrop ? '' : 'style="opacity:0"'} />
				<div class="nc-hero-fade"></div>
			</div>

			<div class="nc-container">
				<div class="nc-eyebrow">
					<span class="nc-eyebrow-dot" aria-hidden="true"></span>
					<span>${isPlaylist ? 'PLAYLIST' : 'COLLECTION'}</span>
					<span class="nc-eyebrow-sep">/</span>
					<span data-nc="count-pill">LOADING...</span>
				</div>

				${logoUrl ? `<img class="nc-logo" data-nc="logo" src="${logoUrl}" alt="${escapeHtml(item.Name || '')}" />` : ''}
				<h1 class="nc-title" data-nc="title" ${logoUrl ? 'style="display:none"' : ''}>${escapeHtml(item.Name || '')}</h1>

				<div class="nc-meta-line" data-nc="meta-line"></div>

				<div class="nc-actions-row">
					<button type="button" class="nd-btn-primary" data-nc="btn-play-all">
						<svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><circle cx="4" cy="3" r="1.5"/><circle cx="4" cy="7.6" r="1.5"/><circle cx="4" cy="12.3" r="1.5"/><circle cx="4" cy="17" r="1.5"/><circle cx="8.5" cy="5.3" r="1.5"/><circle cx="8.5" cy="10" r="1.5"/><circle cx="8.5" cy="14.6" r="1.5"/><circle cx="13" cy="7.6" r="1.5"/><circle cx="13" cy="12.3" r="1.5"/><circle cx="17.2" cy="10" r="1.5"/></svg>
						<span>PLAY ALL</span>
						<span class="nd-btn-dot" aria-hidden="true"></span>
					</button>
					<button type="button" class="nd-btn-ghost" data-nc="btn-shuffle">
						<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="16 3 21 3 21 8"/><line x1="4" y1="20" x2="21" y2="3"/><polyline points="21 16 21 21 16 21"/><line x1="15" y1="15" x2="21" y2="21"/><line x1="4" y1="4" x2="9" y2="9"/></svg>
						<span>SHUFFLE</span>
					</button>
					<button type="button" class="nd-btn-ghost ${isFav ? 'is-favorite' : ''}" data-nc="btn-fav">
						<svg viewBox="0 0 24 24" fill="${isFav ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>
						<span>FAVORITE</span>
					</button>
					<button type="button" class="nd-btn-ghost" data-nc="btn-more">
						<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
						<span>MORE</span>
					</button>
				</div>

				${overview ? `
					<p class="nc-synopsis ${isLongOverview ? 'is-clamped' : ''}" data-nc="synopsis">${escapeHtml(overview)}</p>
					${isLongOverview ? '<button type="button" class="nd-readmore-btn" data-nc="readmore">READ MORE</button>' : ''}
				` : ''}

				<section class="nc-items-section">
					<div class="nc-items-header">
						<div class="nc-items-heading-wrap">
							<h2>INCLUDED TITLES</h2>
							<span class="nc-items-count" data-nc="items-count"></span>
						</div>
						<div class="nc-sort-tabs" data-nc="sort-tabs">
							<button type="button" class="nc-sort-btn is-active" data-sort="chrono">CHRONOLOGICAL</button>
							<button type="button" class="nc-sort-btn" data-sort="rating">RATING</button>
							<button type="button" class="nc-sort-btn" data-sort="alpha">A–Z</button>
						</div>
					</div>
					<div class="nc-grid" data-nc="grid">
						<p class="nc-empty">LOADING COLLECTION...</p>
					</div>
				</section>
			</div>
		`;

		const logoEl = root.querySelector('[data-nc="logo"]');
		const titleEl = root.querySelector('[data-nc="title"]');
		if (logoEl && titleEl) {
			logoEl.onerror = () => {
				logoEl.style.display = 'none';
				titleEl.style.display = 'block';
			};
		}

		const synEl = root.querySelector('[data-nc="synopsis"]');
		const rmBtn = root.querySelector('[data-nc="readmore"]');
		if (synEl && rmBtn) {
			rmBtn.addEventListener('click', () => {
				const clamped = synEl.classList.toggle('is-clamped');
				rmBtn.textContent = clamped ? 'READ MORE' : 'SHOW LESS';
			});
		}

		// Play All
		root.querySelector('[data-nc="btn-play-all"]')?.addEventListener('click', () => {
			triggerItemPlay(item, { startPositionTicks: 0 });
		});

		// Shuffle
		root.querySelector('[data-nc="btn-shuffle"]')?.addEventListener('click', async () => {
			stopNothingThemeVideos();
			const pm = resolvePlaybackManager();
			if (pm && typeof pm.shuffle === 'function') {
				try {
					const res = pm.shuffle(item);
					if (res && typeof res.then === 'function') await res;
					ensureVideoOsdAfterPlay();
					return;
				} catch (e) { }
			}
			if (collectionItems.length) {
				const shuffled = collectionItems.slice();
				for (let i = shuffled.length - 1; i > 0; i--) {
					const j = Math.floor(Math.random() * (i + 1));
					const tmp = shuffled[i];
					shuffled[i] = shuffled[j];
					shuffled[j] = tmp;
				}
				if (pm && typeof pm.play === 'function') {
					const serverId = item.ServerId
						|| (window.ApiClient && typeof window.ApiClient.serverId === 'function' ? window.ApiClient.serverId() : '')
						|| '';
					const params = {
						ids: shuffled.map(x => x.Id).filter(Boolean),
						startPositionTicks: 0,
						fullscreen: true
					};
					if (serverId) params.serverId = serverId;
					if (params.ids.length) {
						try {
							const res = pm.play(params);
							if (res && typeof res.then === 'function') await res;
							ensureVideoOsdAfterPlay();
							return;
						} catch (e) { }
					}
				}
				triggerItemPlay(shuffled[0], { startPositionTicks: 0 });
			} else {
				triggerItemPlay(item, { startPositionTicks: 0 });
			}
		});

		// Favorite toggle
		const favBtn = root.querySelector('[data-nc="btn-fav"]');
		if (favBtn) {
			let favBusy = false;
			favBtn.addEventListener('click', async () => {
				if (favBusy) return;
				favBusy = true;
				const next = !isFav;
				try {
					const method = next ? 'POST' : 'DELETE';
					const r = await fetch(`${base}/Users/${userId}/FavoriteItems/${encodeURIComponent(item.Id)}`, { method, headers });
					if (r.ok) {
						isFav = next;
						item.UserData = { ...(item.UserData || {}), IsFavorite: isFav };
						detailItemCache.delete(`${userId}:${item.Id}`);
						favBtn.classList.toggle('is-favorite', isFav);
						const svg = favBtn.querySelector('svg');
						if (svg) svg.setAttribute('fill', isFav ? 'currentColor' : 'none');
					}
				} catch (e) { } finally {
					favBusy = false;
				}
			});
		}

		// + MORE native command sheet (centered)
		root.querySelector('[data-nc="btn-more"]')?.addEventListener('click', (e) => {
			e.preventDefault();
			e.stopPropagation();
			const nativeMore = findNativeMoreButton(pageEl);
			if (nativeMore) {
				nativeMore.click();
				requestAnimationFrame(syncCenteredActionSheets);
				setTimeout(syncCenteredActionSheets, 50);
			}
		});

		function renderCollectionGrid() {
			const grid = root.querySelector('[data-nc="grid"]');
			if (!grid) return;
			if (!collectionItems.length) {
				grid.innerHTML = '<p class="nc-empty">NO TITLES IN THIS COLLECTION</p>';
				return;
			}
			const list = collectionItems.slice();
			if (activeSort === 'rating') {
				list.sort((a, b) => (Number(b.CommunityRating) || 0) - (Number(a.CommunityRating) || 0));
			} else if (activeSort === 'alpha') {
				list.sort((a, b) => String(a.Name || '').localeCompare(String(b.Name || '')));
			} else if (!isPlaylist) {
				list.sort((a, b) => {
					const ta = a.PremiereDate ? Date.parse(a.PremiereDate) : NaN;
					const tb = b.PremiereDate ? Date.parse(b.PremiereDate) : NaN;
					if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) return ta - tb;
					return (Number(a.ProductionYear) || 9999) - (Number(b.ProductionYear) || 9999);
				});
			}

			grid.innerHTML = '';
			list.forEach((m, idx) => {
				const card = document.createElement('div');
				card.className = 'nc-card';
				const mBd = Array.isArray(m.BackdropImageTags) && m.BackdropImageTags.length ? m.BackdropImageTags[0] : '';
				const mPr = m.ImageTags?.Primary || '';
				const thumbUrl = mBd
					? `${base}/Items/${encodeURIComponent(m.Id)}/Images/Backdrop/0?quality=82&fillWidth=560&tag=${mBd}${tok}`
					: `${base}/Items/${encodeURIComponent(m.Id)}/Images/Primary?quality=82&fillWidth=420${mPr ? `&tag=${mPr}` : ''}${tok}`;
				const pct = Number(m.UserData?.PlayedPercentage || 0);
				const watched = Boolean(m.UserData?.Played);
				const rt = formatMinutes(m.RunTimeTicks);
				const metaBits = [];
				if (m.ProductionYear) metaBits.push(String(m.ProductionYear));
				if (rt) metaBits.push(rt);
				if (typeof m.CommunityRating === 'number' && m.CommunityRating > 0) metaBits.push(`IMDb ${m.CommunityRating.toFixed(1)}`);

				card.innerHTML = `
					<div class="nc-card-img-wrap">
						<img src="${thumbUrl}" alt="${escapeHtml(m.Name || '')}" loading="lazy" class="nc-card-img" />
						<span class="nc-card-idx">${String(idx + 1).padStart(2, '0')}</span>
						${watched ? '<span class="nc-card-watched" title="Watched">WATCHED</span>' : ''}
						<div class="nc-card-hover">
							<button type="button" class="nc-card-play" aria-label="Play ${escapeHtml(m.Name || '')}">
								<svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>
							</button>
						</div>
						${pct > 1 && pct < 98 ? `<div class="nc-card-prog"><div class="nc-card-prog-fill" style="width:${Math.round(pct)}%"></div></div>` : ''}
					</div>
					<div class="nc-card-title">${escapeHtml(m.Name || '')}</div>
					${metaBits.length ? `<div class="nc-card-meta">${escapeHtml(metaBits.join(' · '))}</div>` : ''}
				`;

				const img = card.querySelector('img');
				if (img) img.onerror = () => { img.style.opacity = '0'; };

				card.querySelector('.nc-card-play')?.addEventListener('click', (e) => {
					e.preventDefault();
					e.stopPropagation();
					triggerItemPlay(m);
				});
				card.addEventListener('click', () => navigateTo(`/details?id=${m.Id}`));
				grid.appendChild(card);
			});
		}

		// Sort tab switching
		root.querySelectorAll('.nc-sort-btn').forEach(btn => {
			btn.addEventListener('click', () => {
				activeSort = btn.getAttribute('data-sort') || 'chrono';
				root.querySelectorAll('.nc-sort-btn').forEach(b => b.classList.toggle('is-active', b === btn));
				renderCollectionGrid();
			});
		});

		// Mount IMMEDIATELY (zero flash of native BoxSet page)
		pageEl.querySelectorAll('.nothing-details-root').forEach(el => el.remove());
		pageEl.classList.add('nothing-details-active');
		pageEl.setAttribute('data-nothing-detail-id', itemId);
		pageEl.insertBefore(root, pageEl.firstChild);

		// Fetch items in this BoxSet / Playlist asynchronously
		const queryUrl = isPlaylist
			? `${base}/Playlists/${encodeURIComponent(itemId)}/Items?UserId=${encodeURIComponent(userId)}&Fields=Overview,Genres,CommunityRating,RunTimeTicks,ProductionYear,UserData,ImageTags,BackdropImageTags`
			: `${base}/Users/${encodeURIComponent(userId)}/Items?ParentId=${encodeURIComponent(itemId)}&SortBy=PremiereDate,ProductionYear,SortName&SortOrder=Ascending&Fields=Overview,Genres,CommunityRating,RunTimeTicks,ProductionYear,UserData,ImageTags,BackdropImageTags`;

		fetch(queryUrl, { headers })
			.then(r => {
				if (!r.ok) throw new Error(String(r.status));
				return r.json();
			})
			.then(data => {
				if (seq !== detailsRenderSeq || !root.isConnected || !isNothingActive()) return;
				collectionItems = Array.isArray(data?.Items) ? data.Items : [];

				const countPill = root.querySelector('[data-nc="count-pill"]');
				if (countPill) countPill.textContent = `${collectionItems.length} ${collectionItems.length === 1 ? 'TITLE' : 'TITLES'}`;

				const itemsCount = root.querySelector('[data-nc="items-count"]');
				if (itemsCount) itemsCount.textContent = `[ ${String(collectionItems.length).padStart(2, '0')} ]`;

				// Fallback hero backdrop from first movie if BoxSet has none
				if (!initialBackdrop && collectionItems.length) {
					const firstWithBd = collectionItems.find(x => Array.isArray(x.BackdropImageTags) && x.BackdropImageTags.length) || collectionItems[0];
					const bdImg = root.querySelector('[data-nc="backdrop"]');
					if (bdImg && firstWithBd) {
						const fTag = firstWithBd.BackdropImageTags?.[0];
						bdImg.onerror = () => { bdImg.style.opacity = '0'; };
						bdImg.src = fTag
							? `${base}/Items/${encodeURIComponent(firstWithBd.Id)}/Images/Backdrop/0?quality=85&fillWidth=1600&tag=${fTag}${tok}`
							: `${base}/Items/${encodeURIComponent(firstWithBd.Id)}/Images/Primary?quality=85&fillWidth=1200${tok}`;
						bdImg.style.opacity = '';
					}
				}

				// Aggregate telemetry (year span, total runtime, avg IMDb)
				const years = collectionItems.map(x => Number(x.ProductionYear)).filter(y => y > 1880).sort((a, b) => a - b);
				const totalTicks = collectionItems.reduce((sum, x) => sum + (Number(x.RunTimeTicks) || 0), 0);
				const ratings = collectionItems.map(x => Number(x.CommunityRating)).filter(r => r > 0);
				const metaParts = [];
				if (years.length) {
					metaParts.push(`<span>${years[0] === years[years.length - 1] ? years[0] : `${years[0]} – ${years[years.length - 1]}`}</span>`);
				}
				const totalStr = formatTotalHours(totalTicks);
				if (totalStr) metaParts.push(`<span>${escapeHtml(totalStr)} TOTAL</span>`);
				if (ratings.length) {
					const avg = ratings.reduce((s, v) => s + v, 0) / ratings.length;
					metaParts.push(`<span class="nd-meta-rating">AVG IMDb ${avg.toFixed(1)}</span>`);
				}
				const metaLine = root.querySelector('[data-nc="meta-line"]');
				if (metaLine && metaParts.length) {
					metaLine.innerHTML = metaParts.join('<span class="nd-meta-sep">&middot;</span>');
				}

				renderCollectionGrid();
			})
			.catch(() => {
				if (!root.isConnected) return;
				const countPill = root.querySelector('[data-nc="count-pill"]');
				if (countPill) countPill.textContent = 'UNAVAILABLE';
				const grid = root.querySelector('[data-nc="grid"]');
				if (grid) grid.innerHTML = '<p class="nc-empty">UNABLE TO LOAD COLLECTION</p>';
			});
	}

	/* ======================================================================
	 * STAGE 7B: NOTHING LOGIN BRANDING ENHANCEMENT
	 * ====================================================================== */
	function enhanceLoginPage() {
		if (!isMounted || !isNothingActive()) return;
		const loginPage = document.querySelector('#loginPage:not(.hide)');
		if (!loginPage) return;
		const inner = loginPage.querySelector('.padded-left.padded-right');
		if (!inner || inner.querySelector('.nothing-login-brand')) return;

		const brand = document.createElement('div');
		brand.className = 'nothing-login-brand';
		brand.setAttribute('data-nothing-node', '1');
		brand.innerHTML = `
			<div class="nothing-login-wordmark">
				<span>NOTHING</span>
				<span class="nothing-login-dot" aria-hidden="true"></span>
			</div>
			<div class="nothing-login-sub">MEDIA SERVER ACCESS</div>
		`;
		inner.insertBefore(brand, inner.firstChild);
	}

	/* ======================================================================
	 * STAGE 6: NOTHING VIDEO PLAYER OSD (FRAMELESS OLED x RED LED x DOTO)
	 * ====================================================================== */
	let osdSyncTimer = null;
	let osdToastTimer = null;
	let osdShowTotalTime = false;
	let osdAspectIdx = 0;
	let osdLastNonZeroVol = 100;
	let osdLastMenuAt = 0;
	let osdPendingSeekTicks = null;
	let osdLastManualSeekAt = 0;
	let osdSeekCommitTimer = null;
	let osdSeekAccumDelta = 0;
	let osdSeekWasPlaying = false;
	let osdLastHiddenState = null;
	let osdBrightnessVal = 1.0;
	let osdDocTouchWakeupBound = false;
	let osdIsGestureDoubleTap = false;
	let osdSynthMouseToggle = false;

	function getActivePlaybackPlayer(pm) {
		if (!pm) return null;
		try {
			return (typeof pm.getCurrentPlayer === 'function' ? pm.getCurrentPlayer() : null)
				|| (typeof pm.getPlayer === 'function' ? pm.getPlayer() : null)
				|| pm._currentPlayer
				|| null;
		} catch (e) {
			return null;
		}
	}

	const OSD_ASPECT_MODES = [
		{ id: 'auto', css: 'contain', label: 'ASPECT // FIT' },
		{ id: 'cover', css: 'cover', label: 'ASPECT // COVER' },
		{ id: 'fill', css: 'fill', label: 'ASPECT // FILL' }
	];

	function formatOsdTime(totalSec) {
		const s = Math.max(0, Math.floor(Number(totalSec) || 0));
		const h = Math.floor(s / 3600);
		const m = Math.floor((s % 3600) / 60);
		const sec = s % 60;
		const pad = n => String(n).padStart(2, '0');
		return h > 0 ? `${h}:${pad(m)}:${pad(sec)}` : `${pad(m)}:${pad(sec)}`;
	}

	function getActiveVideoOsdPage() {
		const p = document.getElementById('videoOsdPage');
		if (p && !p.classList.contains('hide') && p.style.display !== 'none') return p;
		const alt = document.querySelector('.videoOsdPage:not(.hide)');
		if (alt && alt.style.display !== 'none') return alt;
		return null;
	}

	function getMainVideoElement() {
		return document.querySelector('.videoPlayerContainer video, video.htmlvideoplayer');
	}

	function getOsdTimeState() {
		const pm = resolvePlaybackManager();
		const v = getMainVideoElement();
		let curTicks = 0;
		let durTicks = 0;
		let bufPct = 0;
		let paused = false;
		let isTranscode = false;

		if (pm) {
			const player = (typeof pm.getCurrentPlayer === 'function' ? pm.getCurrentPlayer() : null)
				|| (typeof pm.getPlayer === 'function' ? pm.getPlayer() : null)
				|| pm._currentPlayer
				|| null;
			try {
				if (typeof pm.duration === 'function') {
					durTicks = Number(player ? pm.duration(player) : pm.duration()) || 0;
				}
			} catch (e) { }
			if (!(durTicks > 0)) {
				const curItem = getOsdCurrentItem();
				if (curItem && curItem.RunTimeTicks) {
					durTicks = Number(curItem.RunTimeTicks) || 0;
				}
			}

			try {
				const playMethod = typeof pm.playMethod === 'function' ? pm.playMethod(player) : null;
				if (playMethod === 'Transcode' || playMethod === 'DirectStream') isTranscode = true;

				const rawToTicks = (val) => {
					if (!Number.isFinite(val) || val < 0) return 0;
					// PlaybackManager.currentTime() returns milliseconds (1ms = 10,000 ticks), while some wrappers return ticks
					if (durTicks > 0 && val * 10000 > durTicks * 1.05 && val <= durTicks * 1.05) {
						return Math.round(val);
					}
					return Math.round(val * 10000);
				};

				if (player && typeof pm.getCurrentTicks === 'function') {
					const t = Number(pm.getCurrentTicks(player));
					if (Number.isFinite(t) && t >= 0) curTicks = t;
				} else if (typeof pm.currentTime === 'function') {
					const raw = Number(player ? pm.currentTime(player) : pm.currentTime());
					if (Number.isFinite(raw) && raw >= 0) curTicks = rawToTicks(raw);
				} else if (player && typeof player.currentTime === 'function') {
					const raw = Number(player.currentTime());
					if (Number.isFinite(raw) && raw >= 0) curTicks = rawToTicks(raw);
				}

				if (durTicks > 0 && curTicks > durTicks) curTicks = durTicks;

				if (typeof pm.paused === 'function') {
					paused = Boolean(player ? pm.paused(player) : pm.paused());
				}
			} catch (e) { }
		}

		if (v) {
			if (!(durTicks > 0) && Number.isFinite(v.duration) && v.duration > 0) {
				durTicks = Math.round(v.duration * 10000000);
			}
			// Direct-play HTML5 video currentTime is always freshest; transcode uses PlaybackManager offset ticks
			if (Number.isFinite(v.currentTime) && v.currentTime >= 0 && (!isTranscode || !(curTicks > 0))) {
				curTicks = Math.round(v.currentTime * 10000000);
			}
			if (!pm || typeof pm.paused !== 'function') {
				paused = Boolean(v.paused);
			}
			try {
				const durSecTmp = durTicks / 10000000;
				if (v.buffered && v.buffered.length > 0 && durSecTmp > 0) {
					const end = v.buffered.end(v.buffered.length - 1);
					bufPct = Math.max(0, Math.min(100, (end / durSecTmp) * 100));
				}
			} catch (e) { }
		}

		if (osdPendingSeekTicks !== null) {
			const elapsed = Date.now() - osdLastManualSeekAt;
			const vTicks = (v && Number.isFinite(v.currentTime)) ? Math.round(v.currentTime * 10000000) : curTicks;
			const isSettled = !osdSeekCommitTimer && (!v || !v.seeking) && Math.abs(vTicks - osdPendingSeekTicks) <= 15000000 && elapsed > 250;
			if (!isSettled && (osdSeekCommitTimer !== null || elapsed < 1800)) {
				curTicks = osdPendingSeekTicks;
			} else {
				osdPendingSeekTicks = null;
			}
		}

		return {
			curSec: curTicks / 10000000,
			durSec: durTicks / 10000000,
			bufPct,
			paused
		};
	}

	function getOsdCurrentItem() {
		const pm = resolvePlaybackManager();
		if (!pm) return null;
		try {
			if (typeof pm.currentItem === 'function') {
				const item = pm.currentItem();
				if (item) return item;
				const pl = typeof pm.getCurrentPlayer === 'function' ? pm.getCurrentPlayer() : pm._currentPlayer;
				if (pl) return pm.currentItem(pl);
			}
		} catch (e) { }
		return null;
	}

	function getOsdVolumeState() {
		const pm = resolvePlaybackManager();
		const player = getActivePlaybackPlayer(pm);
		const v = getMainVideoElement();
		let vol = 100;
		let muted = false;
		let gotVol = false;
		let gotMuted = false;

		// For active local HTML5 <video> playback (Desktop, Mobile, TV web), read <video>.volume directly first.
		// On mobile browsers Jellyfin's PlaybackManager.setVolume() can be a silent no-op while <video>.volume
		// is directly writable; reading <video> prevents stale pm.getVolume() from snapping the slider back.
		const hasLocalVideo = Boolean(v && (v.currentSrc || v.src || v.readyState > 0));
		if (hasLocalVideo) {
			const parsedV = Number(v.volume);
			if (Number.isFinite(parsedV)) {
				const rawV = Math.max(0, Math.min(1, parsedV));
				vol = Math.round(100 * Math.pow(rawV, 1 / 3));
				gotVol = true;
			}
			muted = Boolean(v.muted);
			gotMuted = true;
		}

		if (pm && player && (!gotVol || !gotMuted)) {
			try {
				if (!gotVol && typeof pm.getVolume === 'function') {
					const pv = Number(pm.getVolume(player));
					if (Number.isFinite(pv) && !(pv === 1 && v && Number.isFinite(v.volume) && v.volume > 0.01)) {
						vol = Math.round(pv > 0 && pv < 1 ? pv * 100 : pv);
						gotVol = true;
					}
				}
				if (!gotMuted && typeof pm.isMuted === 'function') {
					muted = Boolean(pm.isMuted(player));
					gotMuted = true;
				}
			} catch (e) { }
		}
		if (v) {
			if (!gotVol) {
				const parsedV = Number(v.volume);
				const rawV = Math.max(0, Math.min(1, Number.isFinite(parsedV) ? parsedV : 1));
				vol = Math.round(100 * Math.pow(rawV, 1 / 3));
			}
			if (!gotMuted) muted = Boolean(v.muted);
		}
		vol = Math.max(0, Math.min(100, vol));
		if (vol > 0 && !muted) osdLastNonZeroVol = vol;
		return { vol, muted };
	}

	function setOsdMutedState(shouldMute, showToast) {
		const pm = resolvePlaybackManager();
		const player = getActivePlaybackPlayer(pm);
		const v = getMainVideoElement();
		const { vol } = getOsdVolumeState();
		if (shouldMute) {
			if (vol > 0) osdLastNonZeroVol = vol;
			if (pm && typeof pm.setMute === 'function') {
				try { pm.setMute(true, player || undefined); } catch (e) { }
			}
			if (v) {
				try { v.muted = true; } catch (e) { }
			}
			if (showToast) showNothingOsdToast('MUTED');
			return;
		}
		const targetVol = vol > 0 ? vol : (osdLastNonZeroVol || 100);
		if (pm && typeof pm.setVolume === 'function') {
			try {
				if (typeof pm.setMute === 'function') pm.setMute(false, player || undefined);
				if (vol <= 0) pm.setVolume(targetVol, player || undefined);
			} catch (e) { }
		}
		if (v) {
			try {
				v.muted = false;
				if (vol <= 0) v.volume = Math.pow(targetVol / 100, 3);
			} catch (e) { }
		}
		if (showToast) showNothingOsdToast(`VOL ${targetVol}%`);
	}

	function setOsdVolume(pct, showToast) {
		const clamped = Math.max(0, Math.min(100, Math.round(Number(pct) || 0)));
		const isMuted = clamped === 0;
		const targetLinear = Math.pow(clamped / 100, 3);
		const pm = resolvePlaybackManager();
		const player = getActivePlaybackPlayer(pm);
		const v = getMainVideoElement();
		if (clamped > 0) osdLastNonZeroVol = clamped;
		if (pm && typeof pm.setVolume === 'function') {
			try {
				if (typeof pm.setMute === 'function') pm.setMute(isMuted, player || undefined);
				pm.setVolume(clamped, player || undefined);
			} catch (e) { }
		}
		// Always write directly to <video> as well (same cubic curve as Jellyfin htmlVideoPlayer)
		// because PlaybackManager.setVolume() silently no-ops on mobile devices.
		if (v) {
			try {
				v.volume = targetLinear;
				if (v.muted !== isMuted) v.muted = isMuted;
			} catch (e) { }
		}
		if (showToast) {
			showNothingOsdToast(isMuted ? 'MUTED' : `VOL ${clamped}%`);
		}
	}

	function resumePlaybackIfWantedAfterSeek() {
		if (!osdSeekWasPlaying) return;
		const attempt = (isFinal) => {
			if (!getActiveVideoOsdPage()) {
				osdSeekWasPlaying = false;
				return;
			}
			const v = getMainVideoElement();
			const pm = resolvePlaybackManager();
			if (osdSeekWasPlaying) {
				if (v && v.paused && !v.ended && !v.seeking) {
					const p = v.play();
					if (p && typeof p.catch === 'function') {
						p.catch(() => {
							if (pm && typeof pm.unpause === 'function') {
								try { pm.unpause(); } catch (e) { }
							}
						});
					}
				} else if (!v && pm && typeof pm.paused === 'function' && pm.paused()) {
					if (typeof pm.unpause === 'function') {
						try { pm.unpause(); } catch (e) { }
					}
				}
			}
			if (isFinal && !osdSeekCommitTimer) {
				osdSeekWasPlaying = false;
				osdSeekAccumDelta = 0;
			}
		};
		setTimeout(() => attempt(false), 120);
		setTimeout(() => attempt(true), 450);
	}

	function executeRawOsdSeek(targetTicks) {
		const clampedTicks = Math.max(0, Math.floor(targetTicks));
		osdLastManualSeekAt = Date.now();
		osdPendingSeekTicks = clampedTicks;
		const pm = resolvePlaybackManager();
		const v = getMainVideoElement();
		if (pm && typeof pm.seek === 'function') {
			try {
				pm.seek(clampedTicks);
				resumePlaybackIfWantedAfterSeek();
				return;
			} catch (e) { }
		}
		const targetSec = clampedTicks / 10000000;
		if (v && Number.isFinite(targetSec)) {
			try { v.currentTime = targetSec; } catch (e) { }
			resumePlaybackIfWantedAfterSeek();
		}
	}

	function doOsdSeek(targetSec) {
		const { durSec, paused } = getOsdTimeState();
		if (!osdSeekCommitTimer && !osdSeekWasPlaying) {
			osdSeekWasPlaying = !paused;
		}
		const clamped = durSec > 0 ? Math.max(0, Math.min(durSec, targetSec)) : Math.max(0, targetSec);
		const targetTicks = Math.floor(clamped * 10000000);
		if (osdSeekCommitTimer) {
			clearTimeout(osdSeekCommitTimer);
			osdSeekCommitTimer = null;
		}
		osdSeekAccumDelta = 0;
		executeRawOsdSeek(targetTicks);
	}

	function doOsdSeekDelta(deltaSec) {
		const now = Date.now();
		const { curSec, durSec, paused } = getOsdTimeState();
		if (!osdSeekCommitTimer && (now - osdLastManualSeekAt) > 600) {
			osdSeekWasPlaying = !paused;
			osdSeekAccumDelta = 0;
		} else if (osdSeekAccumDelta !== 0 && Math.sign(deltaSec) !== Math.sign(osdSeekAccumDelta)) {
			osdSeekAccumDelta = 0;
		}
		osdSeekAccumDelta += deltaSec;
		const baseSec = osdPendingSeekTicks !== null ? (osdPendingSeekTicks / 10000000) : curSec;
		const targetSec = durSec > 0 ? Math.max(0, Math.min(durSec, baseSec + deltaSec)) : Math.max(0, baseSec + deltaSec);
		const targetTicks = Math.floor(targetSec * 10000000);
		osdLastManualSeekAt = now;
		osdPendingSeekTicks = targetTicks;
		const shownDelta = osdSeekAccumDelta || deltaSec;
		const sign = shownDelta >= 0 ? '+' : '';
		showNothingOsdToast(`${sign}${Math.round(shownDelta)}S`);
		if (osdSeekCommitTimer) clearTimeout(osdSeekCommitTimer);
		osdSeekCommitTimer = setTimeout(() => {
			osdSeekCommitTimer = null;
			const finalTicks = osdPendingSeekTicks !== null ? osdPendingSeekTicks : targetTicks;
			executeRawOsdSeek(finalTicks);
		}, 110);
	}

	function showNothingOsdToast(text) {
		if (!getActiveVideoOsdPage() || !document.body) return;
		let toast = document.body.querySelector(':scope > .nothing-osd-toast');
		if (!toast) {
			toast = document.createElement('div');
			toast.className = 'nothing-osd-toast';
			toast.setAttribute('data-nothing-node', '1');
			toast.innerHTML = '<span class="nothing-osd-toast-dot" aria-hidden="true"></span><span data-no="toast-text"></span>';
			document.body.appendChild(toast);
		}
		const txtEl = toast.querySelector('[data-no="toast-text"]');
		if (txtEl) txtEl.textContent = String(text || '');
		toast.classList.add('is-visible');
		if (osdToastTimer) clearTimeout(osdToastTimer);
		osdToastTimer = setTimeout(() => {
			toast.classList.remove('is-visible');
		}, 1250);
	}

	function triggerNativeOsdButton(selectors, isMenu) {
		if (isMenu) {
			const now = Date.now();
			if (now - osdLastMenuAt < 320) return true;
			osdLastMenuAt = now;
		}
		const page = getActiveVideoOsdPage() || document;
		for (let i = 0; i < selectors.length; i++) {
			const btn = page.querySelector(selectors[i]) || document.querySelector(selectors[i]);
			if (!btn || btn.closest('.nothing-osd-bar')) continue;
			try {
				if (window.PointerEvent) {
					btn.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, composed: true }));
				}
				btn.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, composed: true }));
				btn.click();
				if (window.PointerEvent) {
					btn.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, composed: true }));
				}
				btn.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, composed: true }));
				if (isMenu) {
					requestAnimationFrame(syncCenteredActionSheets);
					setTimeout(syncCenteredActionSheets, 60);
				}
				return true;
			} catch (e) { }
		}
		return false;
	}

	function toggleOsdPlayPause() {
		const pm = resolvePlaybackManager();
		const v = getMainVideoElement();
		if (pm) {
			if (typeof pm.playPause === 'function') {
				try {
					const wasPaused = typeof pm.paused === 'function' ? pm.paused() : false;
					pm.playPause();
					showNothingOsdToast(wasPaused ? 'PLAYING' : 'PAUSED');
					return;
				} catch (e) { }
			}
			if (typeof pm.paused === 'function') {
				try {
					if (pm.paused()) {
						if (typeof pm.unpause === 'function') pm.unpause();
						showNothingOsdToast('PLAYING');
					} else {
						if (typeof pm.pause === 'function') pm.pause();
						showNothingOsdToast('PAUSED');
					}
					return;
				} catch (e) { }
			}
		}
		if (v) {
			if (v.paused) { v.play().catch(() => { }); showNothingOsdToast('PLAYING'); }
			else { v.pause(); showNothingOsdToast('PAUSED'); }
			return;
		}
		triggerNativeOsdButton(['#videoOsdPage .btnPause', '.videoOsdBottom .btnPause', '.btnPause'], false);
	}

	function getPlayPauseSvg(isPaused) {
		if (isPaused) {
			return '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="6" cy="4.5" r="1.7"/><circle cx="6" cy="9.5" r="1.7"/><circle cx="6" cy="14.5" r="1.7"/><circle cx="6" cy="19.5" r="1.7"/><circle cx="11" cy="7" r="1.7"/><circle cx="11" cy="12" r="1.7"/><circle cx="11" cy="17" r="1.7"/><circle cx="16" cy="9.5" r="1.7"/><circle cx="16" cy="14.5" r="1.7"/><circle cx="20.5" cy="12" r="1.9" class="no-pp-red-dot"/></svg>';
		}
		return '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="4.5" width="4" height="15" rx="1.5"/><rect x="14" y="4.5" width="4" height="15" rx="1.5"/></svg>';
	}

	function getVolumeSvg(vol, muted) {
		if (muted || vol <= 0) {
			return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>';
		}
		if (vol < 50) {
			return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/></svg>';
		}
		return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>';
	}

	function resetNothingVideoBrightness(videoEl) {
		osdBrightnessVal = 1.0;
		const v = videoEl || getMainVideoElement();
		if (v) {
			try { v.style.removeProperty('filter'); } catch (e) { }
		}
		const brightOv = document.getElementById('nothing-brightness-overlay');
		if (brightOv) {
			brightOv.style.opacity = '0';
			brightOv.style.display = 'none';
		}
	}

	function isNothingOsdCurrentlyHidden() {
		const page = getActiveVideoOsdPage();
		const osdBottom = page ? page.querySelector('.videoOsdBottom, .videoOsBottom') : null;
		if (osdBottom) {
			return osdBottom.classList.contains('videoOsdBottom-hidden')
				|| osdBottom.classList.contains('osd-hidden')
				|| osdBottom.classList.contains('hide');
		}
		return Boolean(document.body && document.body.classList.contains('nothing-osd-hidden'));
	}

	function wakeUpNothingOsd() {
		const activePage = getActiveVideoOsdPage();
		if (!activePage) return;
		try {
			osdSynthMouseToggle = !osdSynthMouseToggle;
			const x1 = osdSynthMouseToggle ? 120 : 220;
			const y1 = osdSynthMouseToggle ? 120 : 220;
			const x2 = x1 + 45;
			const y2 = y1 + 45;
			if (typeof PointerEvent === 'function') {
				document.dispatchEvent(new PointerEvent('pointermove', {
					bubbles: true, cancelable: true, pointerType: 'mouse',
					clientX: x1, clientY: y1, screenX: x1, screenY: y1
				}));
				document.dispatchEvent(new PointerEvent('pointermove', {
					bubbles: true, cancelable: true, pointerType: 'mouse',
					clientX: x2, clientY: y2, screenX: x2, screenY: y2
				}));
			} else {
				document.dispatchEvent(new MouseEvent('mousemove', {
					bubbles: true, cancelable: true,
					clientX: x1, clientY: y1, screenX: x1, screenY: y1
				}));
				document.dispatchEvent(new MouseEvent('mousemove', {
					bubbles: true, cancelable: true,
					clientX: x2, clientY: y2, screenX: x2, screenY: y2
				}));
			}
		} catch (e) { }

		activePage.querySelectorAll('.videoOsdBottom, .videoOsBottom, .videoOsdBottom-maincontrols').forEach(el => {
			el.classList.remove('videoOsdBottom-hidden', 'osd-hidden', 'hide');
		});
		document.querySelectorAll('.skinHeader, #videoOsdPage .videoOsdHeader, .videoOsdHeader').forEach(el => {
			el.classList.remove('osdHeader-hidden', 'hide');
		});
		if (document.body) document.body.classList.remove('nothing-osd-hidden');
		const bar = activePage.querySelector('.nothing-osd-bar');
		if (bar && typeof bar._nothingUpdate === 'function') bar._nothingUpdate();
	}

	function hideNothingOsd() {
		const activePage = getActiveVideoOsdPage();
		if (!activePage) return;
		activePage.querySelectorAll('.videoOsdBottom, .videoOsBottom, .videoOsdBottom-maincontrols').forEach(el => {
			el.classList.add('videoOsdBottom-hidden');
		});
		document.querySelectorAll('.skinHeader, #videoOsdPage .videoOsdHeader, .videoOsdHeader').forEach(el => {
			el.classList.add('osdHeader-hidden');
		});
		if (document.body) document.body.classList.add('nothing-osd-hidden');
	}

	function initNothingMobileVideoGestures() {
		if (!isMounted || !isNothingActive() || getNovaCfg().enableCustomVideoOsd === false) return;
		const videoContainer = getActiveVideoOsdPage();
		if (!videoContainer) return;

		if (!osdDocTouchWakeupBound) {
			osdDocTouchWakeupBound = true;
			const onDocTouchWakeup = (e) => {
				if (!isMounted || !isNothingActive() || getNovaCfg().enableCustomVideoOsd === false) return;
				if (!getActiveVideoOsdPage() || !isNothingOsdCurrentlyHidden()) return;
				const target = e.target;
				if (target && target.closest && target.closest('button, input, select, a, .nothing-osd-bar, .no-vol-hit, .no-seek-hit, .dialog, .actionSheet')) {
					return;
				}
				wakeUpNothingOsd();
			};
			if (window.PointerEvent) {
				document.addEventListener('pointerdown', (e) => {
					if (e.pointerType === 'touch' || e.pointerType === 'pen' || window.innerWidth <= 900) {
						onDocTouchWakeup(e);
					}
				}, { capture: true, passive: true });
			} else {
				document.addEventListener('touchstart', onDocTouchWakeup, { capture: true, passive: true });
			}
		}

		const isTouch = ('ontouchstart' in window) || (navigator.maxTouchPoints > 0) || (window.innerWidth <= 900);
		if (!isTouch) return;
		if (videoContainer.dataset.nothingGesturesActive === '1') return;
		videoContainer.dataset.nothingGesturesActive = '1';

		let hud = document.getElementById('nothing-gesture-hud');
		if (!hud) {
			hud = document.createElement('div');
			hud.id = 'nothing-gesture-hud';
			hud.className = 'nothing-gesture-hud';
			hud.setAttribute('data-nothing-node', '1');
			hud.innerHTML = '<div class="nothing-hud-pill" id="nothing-hud-pill-content"></div>';
			document.body.appendChild(hud);
		}

		let rippleContainer = document.getElementById('nothing-gesture-ripple-container');
		if (!rippleContainer) {
			rippleContainer = document.createElement('div');
			rippleContainer.id = 'nothing-gesture-ripple-container';
			rippleContainer.className = 'nothing-gesture-ripple-container';
			rippleContainer.setAttribute('data-nothing-node', '1');
			rippleContainer.innerHTML = `
				<div class="nothing-ripple-circle nothing-ripple-left" id="nothing-ripple-left">
					<svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M11 18V6l-8.5 6 8.5 6zm.5-6l8.5 6V6l-8.5 6z"/></svg>
					<span>-10S</span>
				</div>
				<div class="nothing-ripple-circle nothing-ripple-right" id="nothing-ripple-right">
					<svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M4 18l8.5-6L4 6v12zm9-12v12l8.5-6L13 6z"/></svg>
					<span>+10S</span>
				</div>
			`;
			document.body.appendChild(rippleContainer);
		}

		const pillContent = document.getElementById('nothing-hud-pill-content');
		const rippleLeft = document.getElementById('nothing-ripple-left');
		const rippleRight = document.getElementById('nothing-ripple-right');

		let startX = 0, startY = 0;
		let initialVolPct = 100;
		let initialBright = osdBrightnessVal;
		let initialTime = 0;
		let currentSeekTargetTime = null;
		let singleTapToggleTimer = null;
		let osdWasHiddenOnTouchStart = false;
		let gestureType = null;
		let isSwiping = false;
		let hudTimeout = null;
		let lastTapTime = 0;
		let lastTapX = 0;
		let lastTapY = 0;
		let resetDoubleTapTimer = null;
		let cachedTouchRect = null;
		let touchMoveRafId = 0;
		let latestTouchX = 0;
		let latestTouchY = 0;

		const isInteractiveTarget = (target) => {
			if (!target || !target.closest) return false;
			return Boolean(target.closest('button, input, select, a, .nothing-osd-bar, .no-vol-hit, .no-seek-hit, .videoOsdBottom, .videoOsdHeader, .headerTop, .skinHeader, .paper-icon-button-light, .dialog, .actionSheet'));
		};

		if (!window.__nothingVideoDblClickGuardBound) {
			window.__nothingVideoDblClickGuardBound = true;
			document.addEventListener('dblclick', (e) => {
				if (osdIsGestureDoubleTap && getActiveVideoOsdPage()) {
					e.preventDefault();
					e.stopPropagation();
					if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();
					osdIsGestureDoubleTap = false;
				}
			}, true);
		}

		const showHudVisible = () => {
			clearTimeout(hudTimeout);
			hud.classList.add('is-visible');
			hudTimeout = setTimeout(() => {
				hud.classList.remove('is-visible');
			}, 900);
		};

		const ensureBarHudNodes = (mode, iconKey, iconSvg) => {
			if (!pillContent) return;
			if (pillContent._hudMode !== mode) {
				pillContent._hudMode = mode;
				pillContent.innerHTML = '<span class="nothing-hud-dot" aria-hidden="true"></span><span class="nothing-hud-icon"></span><div class="nothing-hud-bar-bg"><div class="nothing-hud-bar-fill"></div></div><span class="nothing-hud-val"></span>';
				pillContent._barIcon = pillContent.querySelector('.nothing-hud-icon');
				pillContent._barFill = pillContent.querySelector('.nothing-hud-bar-fill');
				pillContent._barVal = pillContent.querySelector('.nothing-hud-val');
				pillContent._barIconKey = null;
			}
			if (pillContent._barIconKey !== iconKey && pillContent._barIcon) {
				pillContent._barIconKey = iconKey;
				pillContent._barIcon.innerHTML = iconSvg;
			}
		};

		const showVolumeHUD = (pct, isMuted) => {
			const p = Math.max(0, Math.min(100, Math.round(pct)));
			const iconKey = (isMuted || p === 0) ? 'mute' : (p < 50 ? 'low' : 'high');
			ensureBarHudNodes('vol', iconKey, getVolumeSvg(p, isMuted));
			if (pillContent._barFill) pillContent._barFill.style.transform = `scaleX(${p / 100})`;
			if (pillContent._barVal) pillContent._barVal.textContent = isMuted || p === 0 ? 'MUTE' : `${p}%`;
			showHudVisible();
		};

		const showBrightnessHUD = (pct) => {
			const p = Math.max(0, Math.min(100, Math.round(pct)));
			const sunSvg = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><line x1="12" y1="2" x2="12" y2="5"/><line x1="12" y1="19" x2="12" y2="22"/><line x1="4.93" y1="4.93" x2="7.05" y2="7.05"/><line x1="16.95" y1="16.95" x2="19.07" y2="19.07"/><line x1="2" y1="12" x2="5" y2="12"/><line x1="19" y1="12" x2="22" y2="12"/><line x1="4.93" y1="19.07" x2="7.05" y2="16.95"/><line x1="16.95" y1="7.05" x2="19.07" y2="4.93"/></svg>';
			ensureBarHudNodes('bright', 'bright', sunSvg);
			if (pillContent._barFill) pillContent._barFill.style.transform = `scaleX(${p / 100})`;
			if (pillContent._barVal) pillContent._barVal.textContent = `${p}%`;
			showHudVisible();
		};

		const showSeekHUD = (targetTime, deltaSecs, duration) => {
			if (!pillContent) return;
			const sign = deltaSecs >= 0 ? '+' : '';
			const dirKey = deltaSecs >= 0 ? 'fwd' : 'rew';
			if (pillContent._hudMode !== 'seek') {
				pillContent._hudMode = 'seek';
				pillContent.innerHTML = '<span class="nothing-hud-dot" aria-hidden="true"></span><span class="nothing-hud-icon"></span><div class="nothing-hud-seek-info"><span data-nh="curr"></span><span class="nothing-hud-seek-sep">/</span><span class="nothing-hud-seek-dur" data-nh="dur"></span><span class="nothing-hud-seek-delta" data-nh="delta"></span></div>';
				pillContent._seekIcon = pillContent.querySelector('.nothing-hud-icon');
				pillContent._seekCurr = pillContent.querySelector('[data-nh="curr"]');
				pillContent._seekDur = pillContent.querySelector('[data-nh="dur"]');
				pillContent._seekDelta = pillContent.querySelector('[data-nh="delta"]');
				pillContent._seekDirKey = null;
			}
			if (pillContent._seekDirKey !== dirKey && pillContent._seekIcon) {
				pillContent._seekDirKey = dirKey;
				pillContent._seekIcon.innerHTML = deltaSecs >= 0
					? '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M4 18l8.5-6L4 6v12zm9-12v12l8.5-6L13 6z"/></svg>'
					: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M11 18V6l-8.5 6 8.5 6zm.5-6l8.5 6V6l-8.5 6z"/></svg>';
			}
			if (pillContent._seekCurr) pillContent._seekCurr.textContent = formatOsdTime(targetTime);
			if (pillContent._seekDur) pillContent._seekDur.textContent = formatOsdTime(duration);
			if (pillContent._seekDelta) pillContent._seekDelta.textContent = `(${sign}${Math.round(deltaSecs)}S)`;
			showHudVisible();
		};

		const applyVideoBrightness = (newBright, v) => {
			let brightOv = document.getElementById('nothing-brightness-overlay');
			const mountTarget = document.fullscreenElement || document.body;
			if (newBright <= 1.0) {
				if (v) v.style.removeProperty('filter');
				if (newBright >= 0.99) {
					if (brightOv) {
						brightOv.style.opacity = '0';
						brightOv.style.display = 'none';
					}
				} else {
					if (!brightOv) {
						brightOv = document.createElement('div');
						brightOv.id = 'nothing-brightness-overlay';
						brightOv.className = 'nothing-brightness-overlay';
						brightOv.setAttribute('data-nothing-node', '1');
					}
					if (brightOv.parentNode !== mountTarget) {
						mountTarget.appendChild(brightOv);
					}
					brightOv.style.display = 'block';
					brightOv.style.opacity = String(Math.max(0, Math.min(0.7, 1 - newBright)));
				}
			} else {
				if (brightOv) {
					brightOv.style.opacity = '0';
					brightOv.style.display = 'none';
				}
				if (v) {
					v.style.setProperty('filter', `brightness(${newBright})`, 'important');
				}
			}
		};

		const triggerRipple = (side) => {
			const ripple = side === 'left' ? rippleLeft : rippleRight;
			if (!ripple) return;
			ripple.classList.remove('is-active');
			void ripple.offsetWidth;
			ripple.classList.add('is-active');
			setTimeout(() => {
				ripple.classList.remove('is-active');
			}, 450);
		};

		videoContainer.addEventListener('touchstart', (e) => {
			if (!isMounted || !isNothingActive() || getNovaCfg().enableCustomVideoOsd === false) return;
			if (e.touches.length !== 1) return;
			if (isInteractiveTarget(e.target)) return;

			osdWasHiddenOnTouchStart = isNothingOsdCurrentlyHidden();
			if (osdWasHiddenOnTouchStart) {
				wakeUpNothingOsd();
			}

			const touch = e.touches[0];
			const v = getMainVideoElement();
			const { curSec } = getOsdTimeState();

			cachedTouchRect = videoContainer.getBoundingClientRect();
			startX = touch.clientX;
			startY = touch.clientY;
			latestTouchX = startX;
			latestTouchY = startY;

			const volState = getOsdVolumeState();
			initialVolPct = volState.muted ? 0 : volState.vol;
			initialBright = osdBrightnessVal;
			initialTime = curSec > 0 ? curSec : ((v && Number.isFinite(v.currentTime) && v.currentTime > 0) ? v.currentTime : 0);
			currentSeekTargetTime = null;
			gestureType = null;
			isSwiping = false;
			clearTimeout(singleTapToggleTimer);

			const now = Date.now();
			const timeDiff = now - lastTapTime;
			const distDiff = Math.hypot(touch.clientX - lastTapX, touch.clientY - lastTapY);

			if (timeDiff < 320 && distDiff < 50) {
				osdIsGestureDoubleTap = true;
				clearTimeout(resetDoubleTapTimer);
				resetDoubleTapTimer = setTimeout(() => { osdIsGestureDoubleTap = false; }, 400);

				const rect = cachedTouchRect || videoContainer.getBoundingClientRect();
				const relX = touch.clientX - rect.left;
				if (relX < rect.width * 0.35) {
					doOsdSeekDelta(-10);
					triggerRipple('left');
					lastTapTime = 0;
					return;
				} else if (relX > rect.width * 0.65) {
					doOsdSeekDelta(10);
					triggerRipple('right');
					lastTapTime = 0;
					return;
				} else {
					toggleOsdPlayPause();
					const bar = videoContainer.querySelector('.nothing-osd-bar');
					if (bar && typeof bar._nothingUpdate === 'function') setTimeout(bar._nothingUpdate, 60);
					lastTapTime = 0;
					return;
				}
			}
			lastTapTime = now;
			lastTapX = touch.clientX;
			lastTapY = touch.clientY;
		}, { passive: true });

		const processTouchSwipeFrame = () => {
			touchMoveRafId = 0;
			const rect = cachedTouchRect || videoContainer.getBoundingClientRect();
			const deltaX = latestTouchX - startX;
			const deltaY = latestTouchY - startY;
			const relX = startX - rect.left;
			const v = getMainVideoElement();

			if (!gestureType) {
				if (Math.abs(deltaY) > 20 && Math.abs(deltaY) > Math.abs(deltaX)) {
					gestureType = relX > rect.width * 0.5 ? 'vol' : 'bright';
					isSwiping = true;
				} else if (Math.abs(deltaX) > 20 && Math.abs(deltaX) > Math.abs(deltaY)) {
					gestureType = 'seek';
					isSwiping = true;
				}
			}

			if (!isSwiping) return;

			if (gestureType === 'vol') {
				const changePct = (-deltaY / (rect.height || 300)) * 140;
				const newVolPct = Math.max(0, Math.min(100, Math.round(initialVolPct + changePct)));
				setOsdVolume(newVolPct, false);
				const bar = videoContainer.querySelector('.nothing-osd-bar');
				if (bar && typeof bar._syncVolUI === 'function') bar._syncVolUI(newVolPct, newVolPct === 0);
				showVolumeHUD(newVolPct, newVolPct === 0);
			} else if (gestureType === 'bright') {
				const change = (-deltaY / (rect.height || 300)) * 1.4;
				const newBright = Math.max(0.3, Math.min(1.8, initialBright + change));
				osdBrightnessVal = newBright;
				applyVideoBrightness(newBright, v);
				showBrightnessHUD(((newBright - 0.3) / 1.5) * 100);
			} else if (gestureType === 'seek') {
				const { durSec } = getOsdTimeState();
				const duration = durSec > 0 ? durSec : ((v && Number.isFinite(v.duration) && v.duration > 0) ? v.duration : 0);
				const deltaSecs = Math.round(deltaX * 0.35);
				const targetTime = Math.max(0, Math.min(duration || 999999, initialTime + deltaSecs));
				currentSeekTargetTime = targetTime;
				if (duration > 0) {
					const pct = Math.max(0, Math.min(100, (targetTime / duration) * 100));
					const bar = videoContainer.querySelector('.nothing-osd-bar');
					if (bar) {
						const sf = bar.querySelector('[data-no="seek-fill"]');
						const st = bar.querySelector('[data-no="seek-thumb"]');
						if (sf) sf.style.width = `${pct.toFixed(2)}%`;
						if (st) st.style.left = `${pct.toFixed(2)}%`;
					}
				}
				showSeekHUD(targetTime, targetTime - initialTime, duration || 0);
			}
		};

		videoContainer.addEventListener('touchmove', (e) => {
			if (!isMounted || !isNothingActive() || getNovaCfg().enableCustomVideoOsd === false) return;
			if (e.touches.length !== 1) return;
			if (isInteractiveTarget(e.target)) return;
			latestTouchX = e.touches[0].clientX;
			latestTouchY = e.touches[0].clientY;
			if (!isSwiping && (Math.abs(latestTouchX - startX) > 14 || Math.abs(latestTouchY - startY) > 14)) {
				if (e.cancelable) e.preventDefault();
			} else if (isSwiping && e.cancelable) {
				e.preventDefault();
			}
			if (!touchMoveRafId) {
				touchMoveRafId = requestAnimationFrame(processTouchSwipeFrame);
			}
		}, { passive: false });

		const resetTouchGestureState = () => {
			if (touchMoveRafId) {
				cancelAnimationFrame(touchMoveRafId);
				touchMoveRafId = 0;
			}
			cachedTouchRect = null;
			gestureType = null;
			isSwiping = false;
			currentSeekTargetTime = null;
		};

		videoContainer.addEventListener('touchcancel', resetTouchGestureState, { passive: true });

		videoContainer.addEventListener('touchend', () => {
			if (touchMoveRafId) {
				cancelAnimationFrame(touchMoveRafId);
				touchMoveRafId = 0;
				processTouchSwipeFrame();
			}
			const tapMoveDist = Math.hypot(latestTouchX - startX, latestTouchY - startY);
			cachedTouchRect = null;
			if (gestureType === 'seek' && currentSeekTargetTime !== null) {
				doOsdSeek(currentSeekTargetTime);
			} else if (!isSwiping && !osdIsGestureDoubleTap && tapMoveDist < 14) {
				if (osdWasHiddenOnTouchStart) {
					wakeUpNothingOsd();
				} else if (!isNothingOsdCurrentlyHidden()) {
					clearTimeout(singleTapToggleTimer);
					singleTapToggleTimer = setTimeout(() => {
						if (!osdIsGestureDoubleTap && !isNothingOsdCurrentlyHidden()) {
							hideNothingOsd();
						}
					}, 280);
				}
			}
			gestureType = null;
			isSwiping = false;
			currentSeekTargetTime = null;
		}, { passive: true });
	}

	function stopNothingVideoOsdSync() {
		if (osdSyncTimer) {
			clearInterval(osdSyncTimer);
			osdSyncTimer = null;
		}
		if (osdToastTimer) {
			clearTimeout(osdToastTimer);
			osdToastTimer = null;
		}
		if (osdSeekCommitTimer) {
			clearTimeout(osdSeekCommitTimer);
			osdSeekCommitTimer = null;
		}
		osdPendingSeekTicks = null;
		osdSeekAccumDelta = 0;
		osdSeekWasPlaying = false;
		osdLastHiddenState = null;
		resetNothingVideoBrightness();
		document.querySelectorAll('.nothing-osd-toast.is-visible, .nothing-gesture-hud.is-visible').forEach(el => {
			el.classList.remove('is-visible');
		});
		if (document.body) {
			document.body.classList.remove('nothing-osd-hidden');
		}
	}

	function cleanupNothingVideoOsd() {
		stopNothingVideoOsdSync();
		osdAspectIdx = 0;
		try {
			const v = getMainVideoElement();
			if (v) v.style.removeProperty('object-fit');
		} catch (e) { }
		document.querySelectorAll('.nothing-osd-bar, .nothing-osd-toast, #nothing-gesture-hud, #nothing-gesture-ripple-container, #nothing-brightness-overlay').forEach(el => {
			try { el.remove(); } catch (e) { }
		});
	}

	function syncNothingVideoOsd() {
		if (!isMounted || !isNothingActive() || getNovaCfg().enableCustomVideoOsd === false) {
			cleanupNothingVideoOsd();
			return;
		}

		const page = getActiveVideoOsdPage();
		if (!page) {
			stopNothingVideoOsdSync();
			return;
		}

		const osdBottom = page.querySelector('.videoOsdBottom, .videoOsBottom');
		if (!osdBottom) return;

		// Mirror native hidden state onto body so top OSD header fades in/out in lockstep
		const isHidden = osdBottom.classList.contains('videoOsdBottom-hidden')
			|| osdBottom.classList.contains('osd-hidden')
			|| osdBottom.classList.contains('hide');
		document.body.classList.toggle('nothing-osd-hidden', isHidden);

		let bar = osdBottom.querySelector('.nothing-osd-bar');
		if (!bar) {
			bar = document.createElement('div');
			bar.className = 'nothing-osd-bar';
			bar.setAttribute('data-nothing-node', '1');
			bar.innerHTML = `
				<div class="no-seek-row">
					<span class="no-time-curr" data-no="time-curr">00:00</span>
					<div class="no-seek-hit focusable" data-no="seek-hit" role="slider" aria-label="Seek timeline" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0" tabindex="0">
						<div class="no-seek-track">
							<div class="no-seek-buf" data-no="seek-buf"></div>
							<div class="no-seek-fill" data-no="seek-fill"></div>
							<div class="no-chapter-ticks" data-no="chapter-ticks"></div>
							<div class="no-seek-thumb" data-no="seek-thumb"></div>
						</div>
						<div class="no-seek-tooltip" data-no="seek-tooltip">
							<span class="no-seek-tooltip-dot" aria-hidden="true"></span>
							<span data-no="seek-tooltip-text">00:00</span>
						</div>
					</div>
					<button type="button" class="no-time-rem focusable" data-no="time-rem" title="Toggle remaining / total time">-00:00</button>
				</div>

				<div class="no-controls-row">
					<div class="no-ctrl-group no-ctrl-left">
						<button type="button" class="no-btn focusable" data-no="btn-sub" title="Subtitles" aria-label="Subtitles">
							<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4" width="20" height="16" rx="2"/><line x1="6" y1="12" x2="10" y2="12"/><line x1="14" y1="12" x2="18" y2="12"/><line x1="6" y1="16" x2="14" y2="16"/></svg>
							<span class="no-btn-label">SUB</span>
						</button>
						<button type="button" class="no-btn focusable" data-no="btn-aud" title="Audio Tracks" aria-label="Audio Tracks">
							<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>
							<span class="no-btn-label">AUD</span>
						</button>
						<div class="no-vol-group">
							<button type="button" class="no-btn focusable" data-no="btn-vol" title="Mute / Unmute" aria-label="Mute or unmute"></button>
							<div class="no-vol-hit focusable" data-no="vol-hit" role="slider" tabindex="0" aria-label="Volume" aria-valuemin="0" aria-valuemax="100" aria-valuenow="100" title="Volume">
								<div class="no-vol-track">
									<div class="no-vol-fill" data-no="vol-fill"></div>
									<div class="no-vol-thumb" data-no="vol-thumb"></div>
								</div>
							</div>
						</div>
					</div>

					<div class="no-ctrl-group no-ctrl-center">
						<button type="button" class="no-btn focusable" data-no="btn-prev" title="Previous / Chapter" aria-label="Previous">
							<svg viewBox="0 0 24 24" fill="currentColor"><path d="M6 6h2v12H6zm3.5 6 8.5 6V6z"/></svg>
						</button>
						<button type="button" class="no-btn no-btn-skip focusable" data-no="btn-rew" title="Rewind 10s" aria-label="Rewind 10 seconds">
							<span>-10S</span>
						</button>
						<button type="button" class="no-btn no-btn-playpause focusable" data-no="btn-pp" title="Play / Pause" aria-label="Play or Pause"></button>
						<button type="button" class="no-btn no-btn-skip focusable" data-no="btn-fwd" title="Forward 10s" aria-label="Forward 10 seconds">
							<span>+10S</span>
						</button>
						<button type="button" class="no-btn focusable" data-no="btn-next" title="Next / Chapter" aria-label="Next">
							<svg viewBox="0 0 24 24" fill="currentColor"><path d="M6 18l8.5-6L6 6v12zM16 6v12h2V6h-2z"/></svg>
						</button>
					</div>

					<div class="no-ctrl-group no-ctrl-right">
						<button type="button" class="no-btn focusable" data-no="btn-aspect" title="Aspect Ratio" aria-label="Cycle Aspect Ratio">
							<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4" width="20" height="16" rx="2"/><polyline points="7 9 7 15 11 15"/><polyline points="17 15 17 9 13 9"/></svg>
						</button>
						<button type="button" class="no-btn no-btn-pip focusable" data-no="btn-pip" title="Picture-in-Picture" aria-label="Picture in Picture">
							<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4" width="20" height="16" rx="2"/><rect x="12" y="11" width="7" height="6" rx="1" fill="currentColor"/></svg>
						</button>
						<button type="button" class="no-btn focusable" data-no="btn-sett" title="Playback Settings" aria-label="Playback Settings">
							<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.604.852.997 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
						</button>
						<button type="button" class="no-btn focusable" data-no="btn-fs" title="Fullscreen" aria-label="Toggle Fullscreen">
							<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>
						</button>
					</div>
				</div>
			`;

			osdBottom.appendChild(bar);

			// Bind Seek Timeline Pointer & Hover Tooltip
			const seekHit = bar.querySelector('[data-no="seek-hit"]');
			const seekFill = bar.querySelector('[data-no="seek-fill"]');
			const seekThumb = bar.querySelector('[data-no="seek-thumb"]');
			const seekTip = bar.querySelector('[data-no="seek-tooltip"]');
			const seekTipTxt = bar.querySelector('[data-no="seek-tooltip-text"]');
			let draggingSeek = false;
			let pendingSeekSec = 0;

			const getFractionFromX = (clientX) => {
				const rect = seekHit.getBoundingClientRect();
				if (!rect.width) return 0;
				return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
			};

			const updateTooltipAt = (clientX) => {
				const frac = getFractionFromX(clientX);
				const { durSec } = getOsdTimeState();
				const sec = durSec * frac;
				let label = formatOsdTime(sec);
				const item = getOsdCurrentItem();
				if (item && Array.isArray(item.Chapters) && item.Chapters.length) {
					const ticks = sec * 10000000;
					let chName = '';
					for (let i = item.Chapters.length - 1; i >= 0; i--) {
						if ((item.Chapters[i].StartPositionTicks || 0) <= ticks) {
							chName = item.Chapters[i].Name || '';
							break;
						}
					}
					if (chName) label = `${label} · ${chName}`;
				}
				if (seekTipTxt) seekTipTxt.textContent = label;
				if (seekTip) {
					seekTip.style.left = `${(frac * 100).toFixed(2)}%`;
					seekTip.classList.add('is-visible');
				}
				return { frac, sec };
			};

			seekHit.addEventListener('touchstart', (e) => { e.stopPropagation(); }, { passive: true });
			seekHit.addEventListener('touchmove', (e) => { e.stopPropagation(); }, { passive: true });
			seekHit.addEventListener('pointerdown', (e) => {
				if (e.button !== undefined && e.button !== 0) return;
				e.preventDefault();
				e.stopPropagation();
				draggingSeek = true;
				seekHit.classList.add('is-dragging');
				try { seekHit.setPointerCapture(e.pointerId); } catch (err) { }
				const { frac, sec } = updateTooltipAt(e.clientX);
				pendingSeekSec = sec;
				if (seekFill) seekFill.style.width = `${(frac * 100).toFixed(2)}%`;
				if (seekThumb) seekThumb.style.left = `${(frac * 100).toFixed(2)}%`;
			});

			seekHit.addEventListener('pointermove', (e) => {
				const { frac, sec } = updateTooltipAt(e.clientX);
				if (!draggingSeek) return;
				e.preventDefault();
				e.stopPropagation();
				pendingSeekSec = sec;
				if (seekFill) seekFill.style.width = `${(frac * 100).toFixed(2)}%`;
				if (seekThumb) seekThumb.style.left = `${(frac * 100).toFixed(2)}%`;
			});

			const endSeekDrag = (e, commitSeek) => {
				if (!draggingSeek) return;
				draggingSeek = false;
				seekHit.classList.remove('is-dragging');
				if (e && e.pointerId !== undefined) {
					try { seekHit.releasePointerCapture(e.pointerId); } catch (err) { }
				}
				if (commitSeek) doOsdSeek(pendingSeekSec);
				if (seekTip) {
					let inside = false;
					if (e && e.pointerType !== 'touch' && typeof e.clientX === 'number' && typeof e.clientY === 'number') {
						const rect = seekHit.getBoundingClientRect();
						inside = e.clientX >= rect.left && e.clientX <= rect.right && e.clientY >= rect.top && e.clientY <= rect.bottom;
					}
					if (!inside) seekTip.classList.remove('is-visible');
				}
			};
			seekHit.addEventListener('pointerup', (e) => endSeekDrag(e, true));
			seekHit.addEventListener('pointercancel', (e) => endSeekDrag(e, false));
			seekHit.addEventListener('pointerleave', () => {
				if (!draggingSeek && seekTip) seekTip.classList.remove('is-visible');
			});
			seekHit.addEventListener('keydown', (e) => {
				if (e.key === 'ArrowRight') {
					e.preventDefault(); e.stopPropagation();
					doOsdSeekDelta(10);
					updateBarUI();
				} else if (e.key === 'ArrowLeft') {
					e.preventDefault(); e.stopPropagation();
					doOsdSeekDelta(-10);
					updateBarUI();
				} else if (e.key === 'Enter' || e.key === ' ') {
					e.preventDefault(); e.stopPropagation();
					toggleOsdPlayPause();
					setTimeout(updateBarUI, 60);
				}
			});

			// Toggle Remaining vs Total Time
			bar.querySelector('[data-no="time-rem"]')?.addEventListener('click', (e) => {
				e.preventDefault();
				e.stopPropagation();
				osdShowTotalTime = !osdShowTotalTime;
				updateBarUI();
			});

			// Volume Drag, Touch, Mouse Fallback, Wheel & TV D-Pad / Keyboard
			const volHit = bar.querySelector('[data-no="vol-hit"]');
			const btnVol = bar.querySelector('[data-no="btn-vol"]');
			const vFillEl = bar.querySelector('[data-no="vol-fill"]');
			const vThumbEl = bar.querySelector('[data-no="vol-thumb"]');
			let draggingVol = false;
			let cachedVolRect = null;

			const renderVolUI = (volVal, mutedVal) => {
				const effVol = mutedVal ? 0 : Math.max(0, Math.min(100, Math.round(volVal)));
				if (vFillEl) vFillEl.style.width = `${effVol}%`;
				if (vThumbEl) vThumbEl.style.left = `${effVol}%`;
				if (volHit) volHit.setAttribute('aria-valuenow', String(effVol));
				if (btnVol) {
					const vState = mutedVal || volVal <= 0 ? 'mute' : (volVal < 50 ? 'low' : 'high');
					if (btnVol.dataset.vstate !== vState) {
						btnVol.dataset.vstate = vState;
						btnVol.innerHTML = getVolumeSvg(volVal, mutedVal);
					}
				}
			};

			const applyVolX = (clientX) => {
				const rect = cachedVolRect || (volHit ? volHit.getBoundingClientRect() : null);
				if (!rect || !rect.width) return;
				const pct = Math.max(0, Math.min(100, ((clientX - rect.left) / rect.width) * 100));
				const rounded = Math.round(pct);
				setOsdVolume(rounded, true);
				renderVolUI(rounded, rounded === 0);
			};

			if (volHit) {
				volHit.addEventListener('touchstart', (e) => { e.stopPropagation(); }, { passive: true });
				volHit.addEventListener('touchmove', (e) => { e.stopPropagation(); }, { passive: true });
				if (window.PointerEvent) {
					volHit.addEventListener('pointerdown', (e) => {
						if (e.button !== undefined && e.button !== 0) return;
						e.preventDefault();
						e.stopPropagation();
						draggingVol = true;
						cachedVolRect = volHit.getBoundingClientRect();
						volHit.classList.add('is-dragging');
						try { volHit.setPointerCapture(e.pointerId); } catch (err) { }
						applyVolX(e.clientX);
					});
					volHit.addEventListener('pointermove', (e) => {
						if (!draggingVol) return;
						e.preventDefault();
						e.stopPropagation();
						applyVolX(e.clientX);
					});
					const endVol = (e) => {
						if (!draggingVol) return;
						draggingVol = false;
						cachedVolRect = null;
						volHit.classList.remove('is-dragging');
						if (e && e.pointerId !== undefined) {
							try { volHit.releasePointerCapture(e.pointerId); } catch (err) { }
						}
					};
					volHit.addEventListener('pointerup', endVol);
					volHit.addEventListener('pointercancel', endVol);
				} else {
					const getClientX = (ev) => (ev.touches && ev.touches[0] ? ev.touches[0].clientX : ev.clientX);
					const onMouseMove = (ev) => {
						if (!draggingVol) return;
						ev.preventDefault();
						applyVolX(getClientX(ev));
					};
					const endFallback = () => {
						if (!draggingVol) return;
						draggingVol = false;
						cachedVolRect = null;
						volHit.classList.remove('is-dragging');
						window.removeEventListener('mousemove', onMouseMove);
						window.removeEventListener('mouseup', endFallback);
						window.removeEventListener('touchmove', onMouseMove);
						window.removeEventListener('touchend', endFallback);
						window.removeEventListener('touchcancel', endFallback);
					};
					volHit.addEventListener('mousedown', (e) => {
						if (e.button !== 0) return;
						e.preventDefault();
						e.stopPropagation();
						draggingVol = true;
						cachedVolRect = volHit.getBoundingClientRect();
						volHit.classList.add('is-dragging');
						applyVolX(e.clientX);
						window.addEventListener('mousemove', onMouseMove);
						window.addEventListener('mouseup', endFallback);
					});
					volHit.addEventListener('touchstart', (e) => {
						e.stopPropagation();
						draggingVol = true;
						cachedVolRect = volHit.getBoundingClientRect();
						volHit.classList.add('is-dragging');
						applyVolX(getClientX(e));
						window.addEventListener('touchmove', onMouseMove, { passive: false });
						window.addEventListener('touchend', endFallback);
						window.addEventListener('touchcancel', endFallback);
					}, { passive: true });
				}

				volHit.addEventListener('keydown', (e) => {
					const { vol, muted } = getOsdVolumeState();
					const cur = muted ? 0 : vol;
					if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
						e.preventDefault(); e.stopPropagation();
						const next = Math.min(100, cur + 5);
						setOsdVolume(next, true);
						renderVolUI(next, next === 0);
					} else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
						e.preventDefault(); e.stopPropagation();
						const next = Math.max(0, cur - 5);
						setOsdVolume(next, true);
						renderVolUI(next, next === 0);
					} else if (e.key === 'Home') {
						e.preventDefault(); e.stopPropagation();
						setOsdVolume(0, true);
						renderVolUI(0, true);
					} else if (e.key === 'End') {
						e.preventDefault(); e.stopPropagation();
						setOsdVolume(100, true);
						renderVolUI(100, false);
					} else if (e.key === 'Enter' || e.key === ' ') {
						e.preventDefault(); e.stopPropagation();
						const nextMute = !(muted || vol <= 0);
						setOsdMutedState(nextMute, true);
						const after = getOsdVolumeState();
						renderVolUI(after.vol, after.muted);
					}
				});
			}

			const onVolWheel = (e) => {
				e.preventDefault();
				e.stopPropagation();
				const step = (e.deltaY || 0) < 0 ? 5 : -5;
				const { vol, muted } = getOsdVolumeState();
				const next = Math.max(0, Math.min(100, (muted ? 0 : vol) + step));
				setOsdVolume(next, true);
				renderVolUI(next, next === 0);
			};
			volHit?.addEventListener('wheel', onVolWheel, { passive: false });
			btnVol?.addEventListener('wheel', onVolWheel, { passive: false });

			btnVol?.addEventListener('click', (e) => {
				e.preventDefault();
				e.stopPropagation();
				const { vol, muted } = getOsdVolumeState();
				setOsdMutedState(!(muted || vol <= 0), true);
				const after = getOsdVolumeState();
				renderVolUI(after.vol, after.muted);
			});

			// Subtitles & Audio & Settings native menus
			bar.querySelector('[data-no="btn-sub"]')?.addEventListener('click', (e) => {
				e.preventDefault(); e.stopPropagation();
				triggerNativeOsdButton(['#videoOsdPage .btnSubtitles', '.videoOsdBottom .btnSubtitles', '.btnSubtitles', '[data-action="subtitles"]'], true);
			});
			bar.querySelector('[data-no="btn-aud"]')?.addEventListener('click', (e) => {
				e.preventDefault(); e.stopPropagation();
				triggerNativeOsdButton(['#videoOsdPage .btnAudio', '.videoOsdBottom .btnAudio', '.btnAudio', '[data-action="audio"]'], true);
			});
			bar.querySelector('[data-no="btn-sett"]')?.addEventListener('click', (e) => {
				e.preventDefault(); e.stopPropagation();
				triggerNativeOsdButton(['#videoOsdPage .btnVideoOsdSettings', '.videoOsdBottom .btnVideoOsdSettings', '.btnVideoOsdSettings', '.btnSettings', '[data-action="settings"]'], true);
			});

			// Transport Buttons
			bar.querySelector('[data-no="btn-pp"]')?.addEventListener('click', (e) => {
				e.preventDefault(); e.stopPropagation();
				toggleOsdPlayPause();
				setTimeout(updateBarUI, 60);
			});
			bar.querySelector('[data-no="btn-rew"]')?.addEventListener('click', (e) => {
				e.preventDefault(); e.stopPropagation();
				doOsdSeekDelta(-10);
			});
			bar.querySelector('[data-no="btn-fwd"]')?.addEventListener('click', (e) => {
				e.preventDefault(); e.stopPropagation();
				doOsdSeekDelta(10);
			});
			bar.querySelector('[data-no="btn-prev"]')?.addEventListener('click', (e) => {
				e.preventDefault(); e.stopPropagation();
				const pm = resolvePlaybackManager();
				try {
					if (pm && typeof pm.getCurrentPlaylistIndex === 'function' && pm.getCurrentPlaylistIndex() > 0 && typeof pm.previousTrack === 'function') {
						pm.previousTrack();
						showNothingOsdToast('PREVIOUS');
						return;
					}
				} catch (err) { }
				try {
					const item = getOsdCurrentItem();
					if (item && Array.isArray(item.Chapters) && item.Chapters.length > 1 && pm && typeof pm.previousChapter === 'function') {
						pm.previousChapter();
						showNothingOsdToast('PREV CHAPTER');
						return;
					}
				} catch (err) { }
				doOsdSeek(0);
				showNothingOsdToast('RESTART 00:00');
			});
			bar.querySelector('[data-no="btn-next"]')?.addEventListener('click', (e) => {
				e.preventDefault(); e.stopPropagation();
				const pm = resolvePlaybackManager();
				try {
					const nativeNext = page.querySelector('.btnNextTrack:not(.hide):not([disabled])');
					if (nativeNext && pm && typeof pm.nextTrack === 'function') {
						pm.nextTrack();
						showNothingOsdToast('NEXT');
						return;
					}
				} catch (err) { }
				try {
					const item = getOsdCurrentItem();
					if (item && Array.isArray(item.Chapters) && item.Chapters.length > 1 && pm && typeof pm.nextChapter === 'function') {
						pm.nextChapter();
						showNothingOsdToast('NEXT CHAPTER');
						return;
					}
				} catch (err) { }
				doOsdSeekDelta(60);
			});

			// Aspect Ratio cycle
			bar.querySelector('[data-no="btn-aspect"]')?.addEventListener('click', (e) => {
				e.preventDefault(); e.stopPropagation();
				const pm = resolvePlaybackManager();
				const v = getMainVideoElement();
				osdAspectIdx = (osdAspectIdx + 1) % OSD_ASPECT_MODES.length;
				const mode = OSD_ASPECT_MODES[osdAspectIdx];
				if (pm && typeof pm.setAspectRatio === 'function') {
					try { pm.setAspectRatio(mode.id); } catch (err) { }
				}
				if (v) {
					v.style.setProperty('object-fit', mode.css, 'important');
				}
				showNothingOsdToast(mode.label);
			});

			// Picture-in-Picture
			bar.querySelector('[data-no="btn-pip"]')?.addEventListener('click', async (e) => {
				e.preventDefault(); e.stopPropagation();
				const v = getMainVideoElement();
				if (document.pictureInPictureElement) {
					try { await document.exitPictureInPicture(); return; } catch (err) { }
				}
				if (v && typeof v.requestPictureInPicture === 'function') {
					try { await v.requestPictureInPicture(); return; } catch (err) { }
				}
				triggerNativeOsdButton(['#videoOsdPage .btnPip:not(.hide)', '.btnPip:not(.hide)'], false);
			});

			// Fullscreen
			bar.querySelector('[data-no="btn-fs"]')?.addEventListener('click', (e) => {
				e.preventDefault(); e.stopPropagation();
				if (triggerNativeOsdButton(['#videoOsdPage .btnFullscreen:not(.hide)', '.videoOsdBottom .btnFullscreen:not(.hide)', '.btnFullscreen:not(.hide)', 'button[data-action="fullscreen"]:not(.hide)'], false)) {
					return;
				}
				const pm = resolvePlaybackManager();
				if (pm && typeof pm.toggleFullscreen === 'function') {
					try { pm.toggleFullscreen(); return; } catch (err) { }
				}
				try {
					if (document.fullscreenElement || document.webkitFullscreenElement) {
						const exitFn = document.exitFullscreen || document.webkitExitFullscreen;
						if (exitFn) Promise.resolve(exitFn.call(document)).catch(() => { });
					} else {
						const d = document.documentElement;
						const reqFn = d.requestFullscreen || d.webkitRequestFullscreen;
						if (reqFn) Promise.resolve(reqFn.call(d)).catch(() => { });
					}
				} catch (err) { }
			});

			// Attach updater onto bar element for live 250ms sync
			let lastChapterItemId = '';
			function updateBarUI() {
				if (!bar.isConnected) return;
				const { curSec, durSec, bufPct, paused } = getOsdTimeState();
				const pct = durSec > 0 ? Math.max(0, Math.min(100, (curSec / durSec) * 100)) : 0;

				const tc = bar.querySelector('[data-no="time-curr"]');
				const tr = bar.querySelector('[data-no="time-rem"]');
				if (tc) tc.textContent = formatOsdTime(draggingSeek ? pendingSeekSec : curSec);
				if (tr) {
					const dispSec = draggingSeek ? pendingSeekSec : curSec;
					tr.textContent = osdShowTotalTime
						? formatOsdTime(durSec)
						: `-${formatOsdTime(Math.max(0, durSec - dispSec))}`;
				}

				const bufEl = bar.querySelector('[data-no="seek-buf"]');
				if (bufEl) bufEl.style.width = `${bufPct.toFixed(1)}%`;

				if (!draggingSeek) {
					if (seekFill) seekFill.style.width = `${pct.toFixed(2)}%`;
					if (seekThumb) seekThumb.style.left = `${pct.toFixed(2)}%`;
					if (seekHit) seekHit.setAttribute('aria-valuenow', String(Math.round(pct)));
				}

				const ppBtn = bar.querySelector('[data-no="btn-pp"]');
				if (ppBtn) {
					const stateStr = paused ? 'paused' : 'playing';
					if (ppBtn.dataset.state !== stateStr) {
						ppBtn.dataset.state = stateStr;
						ppBtn.innerHTML = getPlayPauseSvg(paused);
					}
				}

				// Volume UI sync (skip while user is actively dragging slider)
				if (!draggingVol) {
					const { vol, muted } = getOsdVolumeState();
					renderVolUI(vol, muted);
				}

				// Chapter markers (render once per playing item)
				const item = getOsdCurrentItem();
				if (item && item.Id && item.Id !== lastChapterItemId && durSec > 0) {
					lastChapterItemId = item.Id;
					const ticksWrap = bar.querySelector('[data-no="chapter-ticks"]');
					if (ticksWrap) {
						ticksWrap.innerHTML = '';
						const chapters = Array.isArray(item.Chapters) ? item.Chapters : [];
						chapters.forEach(ch => {
							const chSec = (ch.StartPositionTicks || 0) / 10000000;
							if (chSec > 10 && chSec < durSec - 10) {
								const tick = document.createElement('span');
								tick.className = 'no-chapter-tick';
								tick.style.left = `${((chSec / durSec) * 100).toFixed(2)}%`;
								ticksWrap.appendChild(tick);
							}
						});
					}
				}
			}

			bar._nothingUpdate = updateBarUI;
			bar._syncVolUI = renderVolUI;
			bar._isDragging = () => draggingSeek || draggingVol;
		}

		initNothingMobileVideoGestures();
		if (typeof bar._nothingUpdate === 'function') bar._nothingUpdate();

		if (!osdSyncTimer) {
			osdSyncTimer = setInterval(() => {
				if (!isMounted || !isNothingActive() || getNovaCfg().enableCustomVideoOsd === false) {
					cleanupNothingVideoOsd();
					return;
				}
				const activePage = getActiveVideoOsdPage();
				if (!activePage) {
					stopNothingVideoOsdSync();
					return;
				}
				const bottom = activePage.querySelector('.videoOsdBottom, .videoOsBottom');
				if (bottom) {
					const hiddenNow = bottom.classList.contains('videoOsdBottom-hidden')
						|| bottom.classList.contains('osd-hidden')
						|| bottom.classList.contains('hide');
					const wasHidden = osdLastHiddenState;
					osdLastHiddenState = hiddenNow;
					document.body.classList.toggle('nothing-osd-hidden', hiddenNow);
					const b = bottom.querySelector('.nothing-osd-bar');
					if (b && typeof b._nothingUpdate === 'function') {
						const isDrag = typeof b._isDragging === 'function' && b._isDragging();
						if (!hiddenNow || isDrag || wasHidden !== hiddenNow) {
							b._nothingUpdate();
						}
					} else {
						syncNothingVideoOsd();
					}
				}
			}, 250);
		}
	}

	/* ======================================================================
	 * 2-SECOND HOVER CARD MORPH (PORTRAIT 2:3 -> WIDE 16:9 TRAILER PREVIEW)
	 * ====================================================================== */
	const nothingCardTrailerCache = new Map();
	let hoveredNothingCardEl = null;
	let activeNothingExpandedCardEl = null;
	let nothingHoverLoaderCardEl = null;
	let nothingHoverPrefetchTimer = null;
	let nothingHoverExpandTimer = null;
	let nothingCardTrailerMuted = true;

	function lruSetHoverMap(map, key, val, max = 100) {
		if (map.has(key)) map.delete(key);
		map.set(key, val);
		if (map.size > max) {
			const firstKey = map.keys().next().value;
			if (firstKey !== undefined) map.delete(firstKey);
		}
	}

	async function fetchHoverWithTimeout(url, options = {}, timeoutMs = 3500) {
		if (typeof AbortController === 'undefined') {
			return fetch(url, options);
		}
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), timeoutMs);
		try {
			return await fetch(url, { ...options, signal: controller.signal });
		} finally {
			clearTimeout(timer);
		}
	}

	function extractNothingCardItemId(card) {
		if (!card) return null;
		const directId = card.getAttribute('data-id') || card.getAttribute('data-itemid');
		if (directId && /^[0-9a-fA-F]{32}$/.test(directId)) return directId;

		const childWithId = card.querySelector('[data-id], [data-itemid]');
		if (childWithId) {
			const cid = childWithId.getAttribute('data-id') || childWithId.getAttribute('data-itemid');
			if (cid && /^[0-9a-fA-F]{32}$/.test(cid)) return cid;
		}

		const imgContainer = card.querySelector('.cardImageContainer, img');
		if (imgContainer) {
			const bg = imgContainer.style?.backgroundImage || imgContainer.getAttribute('src') || '';
			const m = bg.match(/\/Items\/([0-9a-fA-F]{32})\/Images\//i);
			if (m && m[1]) return m[1];
		}
		return null;
	}

	function isEligibleNothingHoverCard(card) {
		if (!card || !card.isConnected) return false;
		if (card.closest('#castContent, #guestCastContent, .person-custom-wrapper, .movie-custom-wrapper, .series-custom-wrapper, .season-custom-wrapper, .episode-custom-wrapper, .nothing-details-root, #nothing-spotlight-root, #nova-nothing-mymedia, #loginPage')) {
			return false;
		}
		const itemType = (card.getAttribute('data-type') || '').toLowerCase();
		if (
			itemType === 'person' ||
			itemType === 'collectionfolder' ||
			itemType === 'userview' ||
			itemType === 'folder' ||
			itemType === 'musicalbum' ||
			itemType === 'musicartist' ||
			itemType === 'audio' ||
			itemType === 'photo'
		) {
			return false;
		}
		const isNonPortraitClass = card.classList.contains('backdropCard') ||
			card.classList.contains('overflowBackdropCard') ||
			card.classList.contains('squareCard') ||
			card.classList.contains('overflowSquareCard');
		if (isNonPortraitClass) return false;
		const isPortraitClass = card.classList.contains('portraitCard') || card.classList.contains('overflowPortraitCard');
		const scalable = card.querySelector('.cardScalable');
		if (!scalable) return false;
		if (!isPortraitClass) {
			if (scalable.offsetWidth < 60 || scalable.offsetHeight < 80) return false;
			if (!(scalable.offsetHeight > scalable.offsetWidth * 1.12)) return false;
		}
		return Boolean(extractNothingCardItemId(card));
	}

	function removeNothingHoverCardLoader(card = null) {
		const target = card || nothingHoverLoaderCardEl;
		if (target) {
			target.classList.remove('nothing-card-hover-loading');
			const existing = target.querySelector('.nothing-card-hover-loader');
			if (existing) existing.remove();
			if (nothingHoverLoaderCardEl === target) nothingHoverLoaderCardEl = null;
		}
		if (!card && nothingHoverLoaderCardEl) {
			nothingHoverLoaderCardEl.classList.remove('nothing-card-hover-loading');
			const existing = nothingHoverLoaderCardEl.querySelector('.nothing-card-hover-loader');
			if (existing) existing.remove();
			nothingHoverLoaderCardEl = null;
		}
	}

	function showNothingHoverCardLoader(card) {
		removeNothingHoverCardLoader();
		if (!card || !card.isConnected || activeNothingExpandedCardEl === card) return;
		const scalable = card.querySelector('.cardScalable');
		if (!scalable) return;

		const old = scalable.querySelector('.nothing-card-hover-loader');
		if (old) old.remove();

		const loader = document.createElement('div');
		loader.className = 'nothing-card-hover-loader';
		loader.setAttribute('data-nothing-node', '1');
		loader.setAttribute('aria-hidden', 'true');
		loader.innerHTML = `
			<svg class="nothing-card-loader-svg" viewBox="0 0 28 28">
				<circle class="nothing-card-loader-track" cx="14" cy="14" r="11"></circle>
				<circle class="nothing-card-loader-ring" cx="14" cy="14" r="11"></circle>
			</svg>
			<svg class="nothing-card-loader-play" viewBox="0 0 24 24" fill="currentColor">
				<path d="M9 7.5v9l7.5-4.5z"></path>
			</svg>
		`;
		scalable.appendChild(loader);
		card.classList.add('nothing-card-hover-loading');
		nothingHoverLoaderCardEl = card;
	}

	async function fetchNothingHoverItemDetails(itemId) {
		if (!itemId) return null;
		const { token, userId } = getAuth();
		const cacheKey = `${userId || ''}:${itemId}`;
		const cached = detailItemCache.get(cacheKey);
		if (cached && cached.val) return cached.val;

		const base = getBaseUrl();
		const headers = { ...authHeaders(token), 'Accept': 'application/json' };
		let item = null;

		try {
			const api = window.ApiClient;
			if (api && typeof api.getItem === 'function' && userId) {
				item = await api.getItem(userId, itemId);
			}
		} catch (e) { }

		if (!item && token && userId) {
			try {
				const res = await fetchHoverWithTimeout(
					`${base}/Users/${encodeURIComponent(userId)}/Items/${encodeURIComponent(itemId)}`,
					{ headers },
					3500
				);
				if (res.ok) item = await res.json();
			} catch (e) { }
		}

		if (item && userId) {
			if (detailItemCache.size >= 60) {
				const oldestKey = detailItemCache.keys().next().value;
				if (oldestKey !== undefined) detailItemCache.delete(oldestKey);
			}
			detailItemCache.set(cacheKey, { val: item, ts: Date.now() });
		}
		return item;
	}

	async function resolveNothingCardTrailerData(itemId) {
		if (!itemId) return null;
		if (nothingCardTrailerCache.has(itemId)) {
			return nothingCardTrailerCache.get(itemId);
		}

		const pendingPromise = (async () => {
			const { token, userId } = getAuth();
			const base = getBaseUrl();
			const headers = { ...authHeaders(token), 'Accept': 'application/json' };
			const tokenParam = token ? `&api_key=${encodeURIComponent(token)}` : '';

			const item = await fetchNothingHoverItemDetails(itemId);

			// 1. Backdrop & Logo URLs
			const primaryFallbackUrl = `${base}/Items/${encodeURIComponent(itemId)}/Images/Primary?fillWidth=720&quality=80${tokenParam}`;
			let backdropUrl = primaryFallbackUrl;
			if (item) {
				if (item.BackdropImageTags && item.BackdropImageTags.length > 0) {
					backdropUrl = `${base}/Items/${encodeURIComponent(itemId)}/Images/Backdrop/0?fillWidth=720&quality=80&tag=${item.BackdropImageTags[0]}${tokenParam}`;
				} else if (item.ParentBackdropImageTags && item.ParentBackdropImageTags.length > 0) {
					const parentBId = item.ParentBackdropItemId || item.SeriesId || itemId;
					backdropUrl = `${base}/Items/${encodeURIComponent(parentBId)}/Images/Backdrop/0?fillWidth=720&quality=80&tag=${item.ParentBackdropImageTags[0]}${tokenParam}`;
				}
			}

			let logoUrl = null;
			if (item?.ImageTags?.Logo) {
				logoUrl = `${base}/Items/${encodeURIComponent(itemId)}/Images/Logo?fillWidth=300&quality=85&tag=${item.ImageTags.Logo}${tokenParam}`;
			} else if (item?.ParentLogoImageTag) {
				const parentLId = item.ParentLogoItemId || item.SeriesId || itemId;
				logoUrl = `${base}/Items/${encodeURIComponent(parentLId)}/Images/Logo?fillWidth=300&quality=85&tag=${item.ParentLogoImageTag}${tokenParam}`;
			}

			// Preload backdrop & logo into RAM before the 2s mark
			let resolvedBackdropUrl = backdropUrl;
			let resultObj = null;
			const preImg = new Image();
			preImg.onerror = () => {
				resolvedBackdropUrl = primaryFallbackUrl;
				if (resultObj) resultObj.backdropUrl = primaryFallbackUrl;
			};
			preImg.src = backdropUrl;
			if (logoUrl) {
				const preLogo = new Image();
				preLogo.src = logoUrl;
			}

			// 2. Local Trailers first
			let streamUrl = null;
			let localTrailerItem = null;
			if (token && userId && ND_CAN_H264 && (!item || item.LocalTrailerCount === undefined || item.LocalTrailerCount > 0)) {
				try {
					const localRes = await fetchHoverWithTimeout(
						`${base}/Users/${encodeURIComponent(userId)}/Items/${encodeURIComponent(itemId)}/LocalTrailers`,
						{ headers },
						3000
					);
					if (localRes.ok) {
						const localTrailers = await localRes.json();
						if (Array.isArray(localTrailers) && localTrailers.length > 0 && localTrailers[0].Id) {
							localTrailerItem = localTrailers[0];
							streamUrl = buildThemeVideoUrl(localTrailerItem, base, token, false);
						}
					}
				} catch (e) { }
			}

			// 3. Extract YouTube ID from RemoteTrailers
			let youtubeId = '';
			if (!streamUrl && item?.RemoteTrailers && item.RemoteTrailers.length > 0) {
				const rUrl = item.RemoteTrailers[0].Url || '';
				const ytMatch = rUrl.match(/(?:youtu\.be\/|youtube\.com\/(?:embed\/|v\/|watch\?v=|watch\?.+&v=))([\w-]{11})/i);
				if (ytMatch && ytMatch[1]) {
					youtubeId = sanitizeYoutubeId(ytMatch[1]);
				}
			}

			// 4. Fallback: server-side cached TMDB trailer proxy (if enabled)
			if (!streamUrl && !youtubeId && item && token && getNovaCfg().enableExternalMetadataProxy === true) {
				const tmdbId = item.ProviderIds?.Tmdb || item.ProviderIds?.tmdb || item.ProviderIds?.TMDB;
				if (tmdbId) {
					const mediaType = item.Type === 'Series' ? 'tv' : 'movie';
					try {
						const res = await fetchHoverWithTimeout(
							`${base}/NovaUI/api/tmdb-videos?tmdbId=${encodeURIComponent(tmdbId)}&type=${mediaType}`,
							{ headers },
							3500
						);
						if (res.ok) {
							const data = await res.json();
							if (data?.youtubeId) {
								youtubeId = sanitizeYoutubeId(data.youtubeId);
							}
						}
					} catch (e) { }
				}
			}

			resultObj = {
				itemId,
				item,
				name: item?.Name || '',
				backdropUrl: resolvedBackdropUrl,
				logoUrl,
				streamUrl,
				localTrailerItem,
				youtubeId
			};
			lruSetHoverMap(nothingCardTrailerCache, itemId, resultObj, 100);
			return resultObj;
		})();

		lruSetHoverMap(nothingCardTrailerCache, itemId, pendingPromise, 100);
		return pendingPromise;
	}

	function destroyNothingCardTrailerMedia(card) {
		if (!card) return;
		const stage = card.querySelector('.nothing-card-trailer-stage');
		if (!stage) return;

		const video = stage.querySelector('video');
		if (video) {
			try {
				video.pause();
				video.removeAttribute('src');
				video.load();
				video.remove();
			} catch (e) { }
		}

		const iframe = stage.querySelector('iframe');
		if (iframe) {
			try {
				iframe.remove();
			} catch (e) { }
		}
	}

	function collapseNothingExpandedCard(card, immediate = false) {
		if (!card) return;
		removeNothingHoverCardLoader(card);
		if (activeNothingExpandedCardEl === card) {
			activeNothingExpandedCardEl = null;
			document.body?.classList.remove('nothing-has-expanded-card');
		}
		if (card._nothingCollapseCleanupTimer) {
			clearTimeout(card._nothingCollapseCleanupTimer);
			card._nothingCollapseCleanupTimer = null;
		}

		destroyNothingCardTrailerMedia(card);

		const scalable = card.querySelector('.cardScalable');
		const cardBox = card.querySelector('.cardBox');
		const geom = card._nothingMorphGeom;

		card.classList.remove('nothing-card-expanded');

		const resetCardDom = () => {
			card.classList.remove('nothing-card-morph-active', 'nothing-card-grid-morph');
			card.style.width = '';
			card.style.height = '';
			card.style.marginLeft = '';
			card.style.marginRight = '';
			if (cardBox) {
				cardBox.style.width = '';
				cardBox.style.left = '';
				cardBox.style.top = '';
				cardBox.style.removeProperty('--nothing-morph-tx');
			}
			if (scalable) {
				scalable.style.width = '';
				scalable.style.height = '';
				scalable.style.removeProperty('--nothing-morph-tx');
			}
			const stage = card.querySelector('.nothing-card-trailer-stage');
			if (stage) stage.remove();
			delete card._nothingMorphGeom;
		};

		if (immediate) {
			resetCardDom();
			return;
		}

		if (geom && scalable) {
			if (!geom.isGridWrap) {
				card.style.width = `${geom.portraitCardWidth}px`;
				card.style.marginLeft = '0px';
				card.style.marginRight = '0px';
			}
			if (cardBox) {
				cardBox.style.width = `${geom.portraitScalableWidth}px`;
				cardBox.style.setProperty('--nothing-morph-tx', '0px');
			}
			scalable.style.width = `${geom.portraitScalableWidth}px`;
			scalable.style.setProperty('--nothing-morph-tx', '0px');
		}

		card._nothingCollapseCleanupTimer = setTimeout(() => {
			card._nothingCollapseCleanupTimer = null;
			if (card.classList.contains('nothing-card-expanded')) return;
			resetCardDom();
		}, 540);
	}

	function setNothingCardTrailerMuteState(stage, muted) {
		nothingCardTrailerMuted = muted;
		const muteBtn = stage.querySelector('.nothing-card-trailer-mute-btn');
		if (muteBtn) {
			muteBtn.innerHTML = muted
				? `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon><line x1="23" y1="9" x2="17" y2="15"></line><line x1="17" y1="9" x2="23" y2="15"></line></svg>`
				: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon><path d="M15.54 8.46a5 5 0 0 1 0 7.07"></path><path d="M19.07 4.93a10 10 0 0 1 0 14.14"></path></svg>`;
			muteBtn.title = muted ? 'Unmute Trailer' : 'Mute Trailer';
		}

		const video = stage.querySelector('video');
		if (video) {
			video.muted = muted;
		}

		const iframe = stage.querySelector('iframe');
		if (iframe && iframe.contentWindow) {
			try {
				const func = muted ? 'mute' : 'unMute';
				iframe.contentWindow.postMessage(JSON.stringify({ event: 'command', func, args: [] }), '*');
				if (!muted) {
					iframe.contentWindow.postMessage(JSON.stringify({ event: 'command', func: 'setVolume', args: [100] }), '*');
				}
			} catch (e) { }
		}
	}

	function clearNothingHoverCardTimers() {
		if (nothingHoverPrefetchTimer) {
			clearTimeout(nothingHoverPrefetchTimer);
			nothingHoverPrefetchTimer = null;
		}
		if (nothingHoverExpandTimer) {
			clearTimeout(nothingHoverExpandTimer);
			nothingHoverExpandTimer = null;
		}
		removeNothingHoverCardLoader();
	}

	function resetNothingHoverTrailers(immediate = false) {
		clearNothingHoverCardTimers();
		hoveredNothingCardEl = null;
		if (activeNothingExpandedCardEl) {
			collapseNothingExpandedCard(activeNothingExpandedCardEl, immediate);
		}
	}

	async function expandNothingCardWithTrailer(card, itemId) {
		removeNothingHoverCardLoader(card);
		if (!isMounted || !isNothingActive() || getNovaCfg().enableHoverTrailers === false || isNovaLiteMode()) return;
		if (!card || !card.isConnected || hoveredNothingCardEl !== card || document.hidden) return;
		if (
			document.body?.classList.contains('abyss-video-playing') ||
			document.body?.classList.contains('is-video-playing') ||
			document.querySelector('#videoOsdPage:not(.hide), .nothing-trailer-overlay')
		) return;

		if (activeNothingExpandedCardEl && activeNothingExpandedCardEl !== card) {
			collapseNothingExpandedCard(activeNothingExpandedCardEl);
		}

		const scalable = card.querySelector('.cardScalable');
		const cardBox = card.querySelector('.cardBox');
		if (!scalable) return;

		if (card._nothingCollapseCleanupTimer) {
			clearTimeout(card._nothingCollapseCleanupTimer);
			card._nothingCollapseCleanupTimer = null;
		}

		const container = card.closest('.itemsContainer');
		const containerStyle = container ? window.getComputedStyle(container) : null;
		const isRtl = (containerStyle ? containerStyle.direction : window.getComputedStyle(card).direction) === 'rtl';
		const isGridWrap = Boolean(
			container && (
				container.classList.contains('vertical-wrap') ||
				(containerStyle && (
					containerStyle.flexWrap === 'wrap' ||
					containerStyle.flexWrap === 'wrap-reverse' ||
					containerStyle.display.includes('grid')
				))
			)
		);

		const cardRect = card.getBoundingClientRect();
		const boxRect = cardBox ? cardBox.getBoundingClientRect() : null;
		const geom = card._nothingMorphGeom || {
			portraitCardWidth: card.offsetWidth,
			portraitCardHeight: cardRect.height,
			portraitScalableWidth: scalable.offsetWidth,
			portraitScalableHeight: scalable.offsetHeight,
			boxOffsetLeft: boxRect ? (boxRect.left - cardRect.left) : 0,
			boxOffsetTop: boxRect ? (boxRect.top - cardRect.top) : 0,
			isGridWrap,
			isRtl
		};
		card._nothingMorphGeom = geom;

		const marginH = Math.max(0, geom.portraitCardWidth - geom.portraitScalableWidth);
		const targetScalableWidth = Math.min(
			Math.round(geom.portraitScalableHeight * (16 / 9)),
			Math.round(window.innerWidth * 0.72)
		);
		const targetCardWidth = targetScalableWidth + marginH;
		const deltaWidth = Math.max(0, targetScalableWidth - geom.portraitScalableWidth);

		const rect = scalable.getBoundingClientRect();
		const viewportW = window.innerWidth;

		card.classList.add('nothing-card-morph-active');
		if (geom.isGridWrap) {
			card.classList.add('nothing-card-grid-morph');
			card.style.height = `${geom.portraitCardHeight}px`;
			if (cardBox) {
				cardBox.style.left = `${geom.boxOffsetLeft}px`;
				cardBox.style.top = `${geom.boxOffsetTop}px`;
				cardBox.style.width = `${geom.portraitScalableWidth}px`;
				cardBox.style.setProperty('--nothing-morph-tx', '0px');
			}
		} else {
			card.style.width = `${geom.portraitCardWidth}px`;
			card.style.marginLeft = '0px';
			card.style.marginRight = '0px';
			if (cardBox) {
				cardBox.style.width = `${geom.portraitScalableWidth}px`;
				cardBox.style.setProperty('--nothing-morph-tx', '0px');
			}
		}
		scalable.style.width = `${geom.portraitScalableWidth}px`;
		scalable.style.height = `${geom.portraitScalableHeight}px`;
		scalable.style.setProperty('--nothing-morph-tx', '0px');

		const oldStage = scalable.querySelector('.nothing-card-trailer-stage');
		if (oldStage) oldStage.remove();

		const stage = document.createElement('div');
		stage.className = 'nothing-card-trailer-stage';
		stage.setAttribute('data-nothing-node', '1');
		stage.innerHTML = `
			<img class="nothing-card-trailer-backdrop" alt="" />
			<div class="nothing-card-trailer-video-wrap"></div>
			<div class="nothing-card-trailer-bar">
				<div class="nothing-card-trailer-brand"></div>
				<div class="nothing-card-trailer-actions">
					<button type="button" class="nothing-card-trailer-btn is-play" title="Play">
						<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"></path></svg>
					</button>
					<button type="button" class="nothing-card-trailer-btn nothing-card-trailer-mute-btn" title="Unmute Trailer"></button>
				</div>
			</div>
		`;
		scalable.appendChild(stage);
		setNothingCardTrailerMuteState(stage, nothingCardTrailerMuted);

		const playQuickBtn = stage.querySelector('.nothing-card-trailer-btn.is-play');
		if (playQuickBtn) {
			playQuickBtn.addEventListener('click', async (e) => {
				e.preventDefault();
				e.stopPropagation();
				collapseNothingExpandedCard(card, true);
				const itemObj = await fetchNothingHoverItemDetails(itemId);
				await triggerItemPlay(itemObj || itemId);
			});
		}

		const muteBtn = stage.querySelector('.nothing-card-trailer-mute-btn');
		if (muteBtn) {
			muteBtn.addEventListener('click', (e) => {
				e.preventDefault();
				e.stopPropagation();
				setNothingCardTrailerMuteState(stage, !nothingCardTrailerMuted);
			});
		}

		stage.addEventListener('click', (e) => {
			if (e.target.closest('.nothing-card-trailer-actions')) return;
			e.preventDefault();
			e.stopPropagation();
			collapseNothingExpandedCard(card, true);

			const nativeLink = card.querySelector('.cardOverlayContainer[data-action="link"], .cardImageContainer.itemAction, a.itemAction[data-action="link"], .cardText-first a.itemAction');
			if (nativeLink) {
				nativeLink.click();
				return;
			}
			navigateTo(`/details?id=${itemId}`);
		});

		void card.offsetWidth;

		activeNothingExpandedCardEl = card;
		document.body?.classList.add('nothing-has-expanded-card');

		requestAnimationFrame(() => {
			if (activeNothingExpandedCardEl !== card || !card.isConnected) return;
			card.classList.add('nothing-card-expanded');
			scalable.style.width = `${targetScalableWidth}px`;
			if (cardBox) {
				cardBox.style.width = `${targetScalableWidth}px`;
			}

			const rightSafeEdge = geom.isGridWrap ? (viewportW - 44) : (viewportW - 24);
			const leftSafeEdge = geom.isGridWrap ? 44 : 24;

			if (!geom.isGridWrap) {
				card.style.width = `${targetCardWidth}px`;
				if (geom.isRtl) {
					const overflowLeft = Math.max(0, leftSafeEdge - (rect.right - targetScalableWidth));
					const maxRightShift = Math.max(0, (viewportW - 24) - rect.right);
					const clampedShift = Math.min(overflowLeft, maxRightShift, deltaWidth);
					if (clampedShift > 0) {
						card.style.marginRight = `-${Math.round(clampedShift)}px`;
					}
				} else {
					const overflowRight = Math.max(0, (rect.left + targetScalableWidth) - rightSafeEdge);
					const maxLeftShift = Math.max(0, rect.left - 24);
					const clampedShift = Math.min(overflowRight, maxLeftShift, deltaWidth);
					if (clampedShift > 0) {
						card.style.marginLeft = `-${Math.round(clampedShift)}px`;
					}
				}
			} else {
				const overflowRight = Math.max(0, (rect.left + targetScalableWidth) - rightSafeEdge);
				const maxLeftShift = Math.max(0, rect.left - leftSafeEdge);
				const centeredShift = Math.round(deltaWidth / 2);
				const gridShift = Math.min(deltaWidth, Math.max(overflowRight, Math.min(centeredShift, maxLeftShift)));
				if (gridShift > 0) {
					const shiftVal = `-${Math.round(gridShift)}px`;
					if (cardBox) {
						cardBox.style.setProperty('--nothing-morph-tx', shiftVal);
					} else {
						scalable.style.setProperty('--nothing-morph-tx', shiftVal);
					}
				}
			}
		});

		const data = await resolveNothingCardTrailerData(itemId);
		if (!data || activeNothingExpandedCardEl !== card || !stage.isConnected) return;

		const backdropImg = stage.querySelector('.nothing-card-trailer-backdrop');
		if (backdropImg && data.backdropUrl) {
			backdropImg.src = data.backdropUrl;
		}

		const brandEl = stage.querySelector('.nothing-card-trailer-brand');
		if (brandEl) {
			if (data.logoUrl) {
				brandEl.innerHTML = `<img class="nothing-card-trailer-logo" src="${escapeHtml(data.logoUrl)}" alt="${escapeHtml(data.name)}" />`;
			} else {
				brandEl.innerHTML = `<div class="nothing-card-trailer-title">${escapeHtml(data.name)}</div>`;
			}
		}

		const videoWrap = stage.querySelector('.nothing-card-trailer-video-wrap');
		if (!videoWrap) return;

		if (data.streamUrl) {
			const vid = document.createElement('video');
			vid.className = 'nothing-card-trailer-video';
			vid.src = data.streamUrl;
			vid.autoplay = true;
			vid.loop = true;
			vid.muted = nothingCardTrailerMuted;
			vid.playsInline = true;
			vid.setAttribute('playsinline', '');
			if (nothingCardTrailerMuted) vid.setAttribute('muted', '');

			let retriedTranscode = false;
			vid.addEventListener('error', () => {
				if (retriedTranscode || !data.localTrailerItem || !vid.isConnected) return;
				retriedTranscode = true;
				const { token } = getAuth();
				const fallbackUrl = buildThemeVideoUrl(data.localTrailerItem, getBaseUrl(), token, true);
				if (fallbackUrl && fallbackUrl !== vid.src) {
					vid.src = fallbackUrl;
					vid.play().catch(() => { });
				}
			});

			vid.addEventListener('playing', () => {
				if (videoWrap.isConnected) videoWrap.classList.add('is-playing');
			}, { once: true });

			videoWrap.appendChild(vid);
			vid.play().catch(() => {
				vid.muted = true;
				setNothingCardTrailerMuteState(stage, true);
				vid.play().catch(() => { });
			});
		} else if (data.youtubeId) {
			const origin = encodeURIComponent(window.location.origin || 'http://localhost');
			const iframe = document.createElement('iframe');
			iframe.className = 'nothing-card-trailer-iframe';
			iframe.allow = 'autoplay; encrypted-media';
			iframe.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
			iframe.src = `https://www.youtube.com/embed/${data.youtubeId}?autoplay=1&mute=1&controls=0&showinfo=0&rel=0&iv_load_policy=3&modestbranding=1&playsinline=1&loop=1&playlist=${data.youtubeId}&enablejsapi=1&origin=${origin}`;
			videoWrap.appendChild(iframe);

			iframe.addEventListener('load', () => {
				setTimeout(() => {
					if (!stage.isConnected || activeNothingExpandedCardEl !== card) return;
					videoWrap.classList.add('is-playing');
					if (!nothingCardTrailerMuted) {
						setNothingCardTrailerMuteState(stage, false);
					}
				}, 550);
			}, { once: true });
		}
	}

	function initNothingHoverCardTrailerSystem() {
		let lastPointerCardEl = null;

		const onPointerOver = (e) => {
			if (e.pointerType === 'touch') return;
			if (!isMounted || !isNothingActive() || getNovaCfg().enableHoverTrailers === false || isNovaLiteMode()) return;
			const card = e.target?.closest?.('.card');
			if (card === hoveredNothingCardEl || (card && card === lastPointerCardEl)) return;
			lastPointerCardEl = card || null;

			clearNothingHoverCardTimers();

			if (activeNothingExpandedCardEl && activeNothingExpandedCardEl !== card) {
				collapseNothingExpandedCard(activeNothingExpandedCardEl);
			}

			if (!card || !isEligibleNothingHoverCard(card)) {
				hoveredNothingCardEl = null;
				return;
			}

			hoveredNothingCardEl = card;
			const itemId = extractNothingCardItemId(card);
			if (!itemId) return;

			// Show Nothing Red circular countdown loader before expanding to 16:9 trailer
			if (activeNothingExpandedCardEl !== card) {
				showNothingHoverCardLoader(card);
			}

			// Prefetch trailer metadata & preload backdrop at 1100ms
			nothingHoverPrefetchTimer = setTimeout(() => {
				if (hoveredNothingCardEl === card && isMounted && isNothingActive() && !document.hidden) {
					resolveNothingCardTrailerData(itemId).catch(() => { });
				}
			}, 1100);

			// Morph portrait card into wide 16:9 trailer preview after exact 2000ms hover
			nothingHoverExpandTimer = setTimeout(() => {
				if (hoveredNothingCardEl === card && isMounted && isNothingActive() && !document.hidden) {
					expandNothingCardWithTrailer(card, itemId);
				}
			}, 2000);
		};

		const onPointerOut = (e) => {
			const related = e.relatedTarget;
			if (lastPointerCardEl && (!related || !lastPointerCardEl.contains(related))) {
				lastPointerCardEl = null;
			}
			if (!hoveredNothingCardEl) return;
			if (related && hoveredNothingCardEl.contains(related)) return;

			const leavingCard = hoveredNothingCardEl;
			setTimeout(() => {
				if (leavingCard.isConnected && leavingCard.matches(':hover')) return;
				if (hoveredNothingCardEl === leavingCard) {
					hoveredNothingCardEl = null;
					clearNothingHoverCardTimers();
				}
				if (activeNothingExpandedCardEl === leavingCard) {
					collapseNothingExpandedCard(leavingCard);
				}
			}, 35);
		};

		const onHoverScroll = () => {
			if (!hoveredNothingCardEl && !activeNothingExpandedCardEl && !nothingHoverLoaderCardEl) return;
			resetNothingHoverTrailers(false);
		};

		const onHoverHashChange = () => {
			resetNothingHoverTrailers(true);
		};

		const onHoverVisibility = () => {
			if (document.hidden) {
				resetNothingHoverTrailers(false);
			}
		};

		document.addEventListener('pointerover', onPointerOver, { passive: true });
		document.addEventListener('pointerout', onPointerOut, { passive: true });
		document.addEventListener('scroll', onHoverScroll, { capture: true, passive: true });
		window.addEventListener('hashchange', onHoverHashChange, { passive: true });
		document.addEventListener('visibilitychange', onHoverVisibility, { passive: true });

		addCleanup(() => {
			resetNothingHoverTrailers(true);
			nothingCardTrailerCache.clear();
			document.removeEventListener('pointerover', onPointerOver);
			document.removeEventListener('pointerout', onPointerOut);
			document.removeEventListener('scroll', onHoverScroll, true);
			window.removeEventListener('hashchange', onHoverHashChange);
			document.removeEventListener('visibilitychange', onHoverVisibility);
			document.body?.classList.remove('nothing-has-expanded-card');
		});
	}

	/* ======================================================================
	 * LIFECYCLE CONTROLLER
	 * ====================================================================== */
	function onRouteChange() {
		if (!isMounted || !isNothingActive()) return;
		if (getActiveVideoOsdPage()) {
			syncNothingVideoOsd();
			return;
		}
		syncHeaderScrollState();
		mountSpotlight(false);
		mountNothingMyMediaRail().catch(() => { });
		enhanceHeaderIcons();
		enhanceHomeCardIcons();
		enhanceDrawerBrand();
		enhanceSearchPage();
		enhanceLoginPage();
		updateLibraryBanner().catch(() => { });
		renderNothingDetailsPage().catch(() => { });
		syncNothingVideoOsd();
	}

	function mount() {
		if (isMounted || !isNothingActive()) return;
		isMounted = true;

		if (document.documentElement) {
			document.documentElement.setAttribute('data-nothing-ready', '1');
		}

		// Pre-hook Jellyfin Webpack PlaybackManager early so every Play button works immediately
		resolvePlaybackManager();
		const pmHookT1 = setTimeout(resolvePlaybackManager, 600);
		const pmHookT2 = setTimeout(resolvePlaybackManager, 1800);
		addCleanup(() => { clearTimeout(pmHookT1); clearTimeout(pmHookT2); });

		let mountTimer = null;
		const scheduleMount = () => {
			if (mountTimer) return;
			mountTimer = setTimeout(() => {
				mountTimer = null;
				onRouteChange();
			}, 60);
		};

		let cardIconTimer = null;
		const scheduleCardIconEnhance = () => {
			if (cardIconTimer) return;
			cardIconTimer = setTimeout(() => {
				cardIconTimer = null;
				enhanceHomeCardIcons();
			}, 70);
		};

		const onScroll = () => syncHeaderScrollState();
		const onVisibility = () => {
			document.querySelectorAll('.nd-theme-video').forEach(v => {
				try {
					if (document.hidden || document.body.classList.contains('abyss-video-playing')) v.pause();
					else v.play().catch(() => { });
				} catch (e) { }
			});
		};
		const onGlobalKeyDown = (e) => {
			if (!isMounted || !isNothingActive()) return;
			if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
			if (
				document.body?.classList.contains('abyss-video-playing') ||
				document.body?.classList.contains('is-video-playing') ||
				getActiveVideoOsdPage() ||
				document.querySelector('.nothing-trailer-overlay')
			) return;
			const target = e.target;
			if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/i.test(target.tagName))) return;
			e.preventDefault();
			const existingInput = document.querySelector('#searchPage:not(.hide) #searchTextInput');
			if (existingInput) {
				existingInput.focus();
				return;
			}
			navigateTo('/search');
			setTimeout(() => {
				const inp = document.querySelector('#searchPage:not(.hide) #searchTextInput');
				if (inp) inp.focus();
			}, 260);
		};
		const onApiReady = () => {
			const root = document.getElementById('nothing-spotlight-root');
			if (root && root.dataset.nothingSpotlightInit !== '1') {
				initSpotlightInstance(root).catch(() => { });
			} else {
				mountSpotlight(false);
			}
			mountNothingMyMediaRail().catch(() => { });
			enhanceHeaderIcons();
			enhanceHomeCardIcons();
			enhanceDrawerBrand();
			enhanceSearchPage();
			updateLibraryBanner().catch(() => { });
			renderNothingDetailsPage().catch(() => { });
		};

		const blurStaleCardFocus = () => {
			try {
				if (document.body && document.body.classList.contains('layout-tv')) return;
				const active = document.activeElement;
				if (active && active !== document.body && typeof active.blur === 'function' && active.closest && active.closest('.card')) {
					active.blur();
				}
			} catch (e) { }
		};

		const onInstantRoute = () => {
			blurStaleCardFocus();
			setTimeout(blurStaleCardFocus, 120);
			renderNothingDetailsPage().catch(() => { });
			syncNothingVideoOsd();
			enhanceHomeCardIcons();
			setTimeout(enhanceHomeCardIcons, 220);
			if ((window.location.hash || '').toLowerCase().includes('video')) {
				setTimeout(syncNothingVideoOsd, 160);
				setTimeout(syncNothingVideoOsd, 480);
				setTimeout(syncNothingVideoOsd, 1000);
			}
			scheduleMount();
		};
		window.addEventListener('scroll', onScroll, { passive: true });
		document.addEventListener('visibilitychange', onVisibility, { passive: true });
		window.addEventListener('keydown', onGlobalKeyDown);
		window.addEventListener('hashchange', onInstantRoute, { passive: true });
		document.addEventListener('viewshow', onInstantRoute, { passive: true });
		document.addEventListener('pageshow', scheduleMount, { passive: true });
		document.addEventListener('apiclientready', onApiReady, { passive: true });

		let domObs = null;
		try {
			domObs = new MutationObserver((mutations) => {
				for (let i = 0; i < mutations.length; i++) {
					const m = mutations[i];
					if (!m.addedNodes || !m.addedNodes.length) continue;
					const mt = m.target;
					if (mt && mt.nodeType === 1 && mt.closest && mt.closest('.videoSubtitles, .videoSubtitlesInner, .nothing-osd-bar, .nothing-osd-toast, .nothing-card-trailer-stage, .nothing-card-hover-loader')) {
						continue;
					}
					const inVideoOsd = mt && mt.nodeType === 1 && mt.closest && mt.closest('#videoOsdPage, .videoOsdBottom');
					if (mt && mt.nodeType === 1 && mt.closest && mt.closest('.cardOverlayButton-br')) {
						scheduleCardIconEnhance();
					}
					for (let j = 0; j < m.addedNodes.length; j++) {
						const n = m.addedNodes[j];
						if (!n || n.nodeType !== 1) continue;
						if (inVideoOsd && n.id !== 'videoOsdPage' && !(n.classList && n.classList.contains('videoOsdBottom'))) {
							continue;
						}
						if (n.classList && (n.classList.contains('card') || n.classList.contains('cardOverlayButton-br') || n.classList.contains('itemsContainer'))) {
							scheduleCardIconEnhance();
						}
						if (n.classList && (n.classList.contains('actionSheet') || n.classList.contains('dialogContainer'))) {
							syncCenteredActionSheets();
						}
						if (
							n.id === 'indexPage' ||
							n.id === 'homeTab' ||
							n.id === 'searchPage' ||
							n.id === 'loginPage' ||
							n.id === 'itemDetailPage' ||
							n.id === 'videoOsdPage' ||
							n.id === 'moviesPage' ||
							n.id === 'tvRecommendedPage' ||
							n.id === 'musicRecommendedPage' ||
							n.id === 'listPage' ||
							(n.classList && (n.classList.contains('mainDrawer') || n.classList.contains('skinHeader') || n.classList.contains('headerButton') || n.classList.contains('libraryPage') || n.classList.contains('itemDetailPage') || n.classList.contains('videoOsdBottom'))) ||
							(n.querySelector && n.querySelector('#indexPage #homeTab, .homePage #homeTab, #searchPage, #loginPage, #itemDetailPage, .itemDetailPage, #videoOsdPage, .videoOsdBottom, .mainDrawer, .headerButton, .libraryPage, .actionSheet'))
						) {
							scheduleMount();
							syncCenteredActionSheets();
							return;
						}
					}
				}
			});
			domObs.observe(document.documentElement, { childList: true, subtree: true });
		} catch (e) { }

		addCleanup(() => {
			clearEnsureVideoOsdTimers();
			if (mountTimer) clearTimeout(mountTimer);
			if (cardIconTimer) clearTimeout(cardIconTimer);
			try { if (domObs) domObs.disconnect(); } catch (e) { }
			window.removeEventListener('scroll', onScroll);
			document.removeEventListener('visibilitychange', onVisibility);
			window.removeEventListener('keydown', onGlobalKeyDown);
			window.removeEventListener('hashchange', onInstantRoute);
			document.removeEventListener('viewshow', onInstantRoute);
			document.removeEventListener('pageshow', scheduleMount);
			document.removeEventListener('apiclientready', onApiReady);
			document.documentElement.classList.remove('nothing-header-scrolled');
		});

		initNothingHoverCardTrailerSystem();
		onRouteChange();
	}

	function unmount() {
		if (!isMounted) return;
		isMounted = false;

		clearEnsureVideoOsdTimers();
		document.querySelectorAll('.nothing-trailer-overlay').forEach(el => {
			try { el._closePlayer?.(false, true); } catch (e) { }
		});
		if (document.body) {
			document.body.classList.remove('is-video-playing');
		}
		teardownSpotlight();
		teardownMyMediaRail();
		cleanupNothingDetails(null);
		cleanupNothingVideoOsd();
		restoreHeaderIcons();
		runCleanups();
		detailItemCache.clear();
		libDataCache.clear();
		myMediaCountsCache.clear();

		if (document.documentElement) {
			document.documentElement.removeAttribute('data-nothing-ready');
			document.documentElement.classList.remove('nothing-header-scrolled');
		}

		const owned = document.querySelectorAll('[data-nothing-node="1"]');
		for (let i = 0; i < owned.length; i++) {
			try { owned[i].remove(); } catch (e) { }
		}
		document.querySelectorAll('.nothing-centered-sheet').forEach(el => el.classList.remove('nothing-centered-sheet'));
	}

	function syncLifecycle() {
		if (isNothingActive()) {
			if (!isMounted) {
				mount();
			} else {
				mountSpotlight(false);
				mountNothingMyMediaRail().catch(() => { });
				updateLibraryBanner().catch(() => { });
				if (getNovaCfg().enableHeroThemeVideo === false || isNovaLiteMode()) {
					stopNothingThemeVideos();
				}
				if (getNovaCfg().enableHoverTrailers === false || isNovaLiteMode()) {
					resetNothingHoverTrailers(true);
				}
				const wantDetailsStyle = String(getNovaCfg().nothingDetailsStyle || 'editorial').toLowerCase() === 'poster' ? 'poster' : 'editorial';
				document.querySelectorAll('#itemDetailPage, .itemDetailPage').forEach((p) => {
					if (p.querySelector('.nothing-details-root') && p.getAttribute('data-nothing-detail-style') !== wantDetailsStyle) {
						cleanupNothingDetails(p);
					}
				});
				renderNothingDetailsPage().catch(() => { });
				syncNothingVideoOsd();
			}
		} else {
			unmount();
		}
	}

	window.__novaThemes = window.__novaThemes || {};
	window.__novaThemes.nothing = {
		id: 'nothing',
		name: 'Nothing',
		mount: mount,
		unmount: unmount,
		remountSpotlight: function () { mountSpotlight(true); },
		isMounted: function () { return isMounted; }
	};

	window.addEventListener('nova-config-updated', syncLifecycle);

	if (document.readyState === 'loading') {
		document.addEventListener('DOMContentLoaded', syncLifecycle, { once: true });
	} else {
		syncLifecycle();
	}
})();
