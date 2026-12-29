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
		return {
			'X-Emby-Token': token,
			'Authorization': `MediaBrowser Client="Jellyfin Web", Device="Jellyfin Nothing", DeviceId="jellyfin-nothing", Version="1.0", Token="${token}"`
		};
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
		try {
			const router = window.appRouter || window.parent?.appRouter || window.top?.appRouter;
			if (router && typeof router.show === 'function') {
				router.show(route);
				return;
			}
		} catch (e) { }
		window.location.hash = route.startsWith('#') ? route : `#${route}`;
	}

	function resolvePlaybackManager() {
		if (cachedPlaybackManager && typeof cachedPlaybackManager.play === 'function') {
			return cachedPlaybackManager;
		}
		const direct = window.PlaybackManager || window.playbackManager || window.__jellyfinPlaybackManager;
		if (direct && typeof direct.play === 'function') {
			cachedPlaybackManager = direct;
			return cachedPlaybackManager;
		}
		// Lightweight Webpack module probe (runs once on first Play click if PlaybackManager is not global)
		try {
			const chunkKey = Object.keys(window).find(k => k.indexOf('webpackChunk') === 0);
			const chunkArr = chunkKey ? window[chunkKey] : null;
			if (Array.isArray(chunkArr)) {
				let wpRequire = null;
				chunkArr.push([['__nothing_pm_probe__'], {}, r => { wpRequire = r; }]);
				if (wpRequire && wpRequire.c) {
					const mods = Object.values(wpRequire.c);
					for (let i = 0; i < mods.length; i++) {
						const exp = mods[i] && mods[i].exports;
						if (!exp) continue;
						const cand = exp.playbackManager || exp.default || exp;
						if (cand && typeof cand.play === 'function' && typeof cand.isPlaying === 'function') {
							cachedPlaybackManager = cand;
							window.__jellyfinPlaybackManager = cand;
							return cachedPlaybackManager;
						}
					}
				}
			}
		} catch (e) { }
		return null;
	}

	async function triggerItemPlay(item) {
		if (!item) return;
		try {
			const pm = resolvePlaybackManager();
			if (pm && typeof pm.play === 'function') {
				const serverId = item.ServerId || (window.ApiClient && typeof window.ApiClient.serverId === 'function' ? window.ApiClient.serverId() : '') || '';
				const playParams = {
					ids: [item.Id],
					startPositionTicks: item.UserData?.PlaybackPositionTicks || 0,
					fullscreen: true
				};
				if (serverId) playParams.serverId = serverId;
				if (Array.isArray(item.MediaSources) && item.MediaSources.length > 0) {
					playParams.items = [item];
				}
				await pm.play(playParams);
				return;
			}
		} catch (e) { }
		navigateTo(`/details?id=${getItemDetailId(item)}`);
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
				<div class="sp-reel-led-rail" data-sp="reel-led-rail" style="display:none"></div>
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
				const finish = () => { if (!done) { done = true; resolve(); } };
				document.addEventListener('apiclientready', finish, { once: true });
				setTimeout(finish, 900);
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
					{ ParentId: spotlightCollectionId, Limit: 12, Recursive: true, IncludeItemTypes: 'Movie,Series', Fields: FIELDS },
					`/Users/${uid}/Items?ParentId=${encodeURIComponent(spotlightCollectionId)}&Limit=12&Recursive=true&IncludeItemTypes=Movie,Series&Fields=${FIELDS}`,
					`/Items?ParentId=${encodeURIComponent(spotlightCollectionId)}&Limit=12&Recursive=true&IncludeItemTypes=Movie,Series&Fields=${FIELDS}`,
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
		const ledRail = $('reel-led-rail');

		function isHomeVisible() {
			if (!isNothingActive() || document.hidden || !isHeroVisible || !root.isConnected) return false;
			if (root.style.display === 'none') return false;
			const ownPage = root.closest('.page, [data-role="page"]');
			if (ownPage && ownPage.classList.contains('hide')) return false;
			const ownTab = root.closest('.tabContent, .pageTabContent');
			if (ownTab && !ownTab.classList.contains('is-active')) return false;
			if (document.body.classList.contains('abyss-video-playing')) return false;
			return true;
		}

		function stopAuto() {
			if (autoTimer) { clearInterval(autoTimer); autoTimer = null; }
			if (heroEl) heroEl.classList.add('is-paused');
		}

		function startAuto() {
			if (autoTimer) { clearInterval(autoTimer); autoTimer = null; }
			if (items.length <= 1 || !isHomeVisible() || isHeroHovered) {
				if (heroEl) heroEl.classList.add('is-paused');
				return;
			}
			if (heroEl) heroEl.classList.remove('is-paused');
			autoTimer = setInterval(() => {
				if (!isHomeVisible() || isHeroHovered) {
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
			if (item.ImageTags && !item.ImageTags.Logo && !item.ParentLogoImageTag) return null;
			const isEp = item.Type === 'Episode';
			const logoId = item.ParentLogoImageTag && item.ParentLogoItemId
				? item.ParentLogoItemId
				: (isEp ? (item.SeriesId || item.Id) : item.Id);
			const logoTag = item.ImageTags?.Logo || item.ParentLogoImageTag || null;
			return getFastImageUrl(logoId, 'Logo', 500, 85, logoTag);
		}

		function openTrailerOverlay(item, youtubeId, searchFallback) {
			const existingPlayer = document.body.querySelector('.nothing-trailer-overlay');
			if (existingPlayer) {
				try { existingPlayer._closePlayer?.(false); } catch (e) { }
				existingPlayer.remove();
			}

			const playerOverlay = document.createElement('div');
			playerOverlay.className = 'nothing-trailer-overlay';
			playerOverlay.setAttribute('data-nothing-node', '1');
			playerOverlay.style.cssText = 'position:fixed;top:0;left:0;width:100vw;height:100vh;background-color:#000000;z-index:99999999;display:flex;flex-direction:column;overflow:hidden;';

			const currentOrigin = window.location.origin || 'http://localhost';
			let srcUrl = '';
			let rawYtUrl = youtubeId ? `https://www.youtube.com/watch?v=${youtubeId}` : '';

			if (youtubeId) {
				srcUrl = `https://www.youtube.com/embed/${youtubeId}?autoplay=1&playsinline=1&enablejsapi=1&rel=0&modestbranding=1&origin=${encodeURIComponent(currentOrigin)}`;
			} else if (searchFallback) {
				const q = encodeURIComponent(searchFallback);
				srcUrl = `https://www.youtube.com/embed?listType=search&list=${q}&autoplay=1&playsinline=1&origin=${encodeURIComponent(currentOrigin)}`;
				rawYtUrl = `https://www.youtube.com/results?search_query=${q}`;
			}

			const itemName = getItemDisplayTitle(item) || 'Movie';
			playerOverlay.innerHTML = `
				<div style="position:absolute;top:0;left:0;right:0;height:62px;background:linear-gradient(to bottom, rgba(0,0,0,0.92), transparent);border-bottom:1px dotted rgba(255,255,255,0.16);z-index:10;display:flex;align-items:center;padding:0 18px;gap:14px;pointer-events:auto;">
					<button type="button" class="nothing-trailer-back-btn" style="background:rgba(255,255,255,0.08);border:1px dotted rgba(255,255,255,0.34);color:#ffffff;border-radius:50%;width:40px;height:40px;flex-shrink:0;display:flex;align-items:center;justify-content:center;cursor:pointer;" title="Back">
						<svg width="20" height="20" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path d="M10 19l-7-7m0 0l7-7m-7 7h18" stroke-linecap="round" stroke-linejoin="round" stroke-width="2.2"></path></svg>
					</button>
					<div style="flex:1;color:#ffffff;font-family:var(--nothing-font-dot, monospace);font-size:clamp(13px, 2.2vw, 16px);font-weight:700;letter-spacing:0.14em;text-transform:uppercase;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">
						${escapeHtml(itemName)} // TRAILER
					</div>
					${rawYtUrl ? `<a href="${rawYtUrl}" target="_blank" rel="noopener" style="color:rgba(255,255,255,0.82);font-family:var(--nothing-font-dot, monospace);font-size:12px;letter-spacing:0.12em;text-transform:uppercase;text-decoration:none;border:1px dotted rgba(255,255,255,0.3);padding:6px 12px;flex-shrink:0;">YouTube</a>` : ''}
				</div>
				<div style="flex:1;width:100%;height:100%;display:flex;align-items:center;justify-content:center;position:relative;background:#000;">
					<iframe src="${srcUrl}" style="width:100%;height:100%;border:none;" allow="autoplay; encrypted-media; fullscreen; picture-in-picture; accelerometer; gyroscope" referrerpolicy="strict-origin-when-cross-origin" allowfullscreen></iframe>
				</div>
			`;

			document.body.appendChild(playerOverlay);
			document.body.classList.add('is-video-playing');

			let historyPushed = false;
			try { window.history.pushState({ nothingTrailerOpen: true }, '', window.location.href); historyPushed = true; } catch (e) { }

			let isClosed = false;
			const closePlayer = (shouldPopHistory = false) => {
				if (isClosed) return;
				isClosed = true;
				playerOverlay.style.opacity = '0';
				playerOverlay.style.transition = 'opacity 0.2s ease';
				setTimeout(() => {
					playerOverlay.remove();
					document.body.classList.remove('is-video-playing');
					startAuto();
				}, 200);
				window.removeEventListener('keydown', handleKeyDown);
				window.removeEventListener('popstate', handlePopState);
				window.removeEventListener('hashchange', handleHashChange);
				if (shouldPopHistory && historyPushed) {
					try { window.history.back(); } catch (e) { }
				}
			};
			const handlePopState = () => closePlayer(false);
			const handleHashChange = () => closePlayer(false);
			const handleKeyDown = (e) => { if (e.key === 'Escape' || e.key === 'Backspace') closePlayer(true); };
			playerOverlay._closePlayer = closePlayer;

			const backBtn = playerOverlay.querySelector('.nothing-trailer-back-btn');
			if (backBtn) backBtn.addEventListener('click', () => closePlayer(true));
			window.addEventListener('keydown', handleKeyDown);
			window.addEventListener('popstate', handlePopState);
			window.addEventListener('hashchange', handleHashChange);
		}

		async function playSpotlightTrailer(item) {
			if (!item) return;
			stopAuto();
			const isEp = item.Type === 'Episode';
			const targetId = isEp ? (item.SeriesId || item.Id) : item.Id;

			if (token && userId && targetId) {
				try {
					const res = await fetch(`${base}/Users/${userId}/Items/${targetId}/LocalTrailers`, { headers });
					if (res.ok) {
						const trailers = await res.json();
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
					if (res.ok) {
						fullItem = await res.json();
						trailerUrl = fullItem?.RemoteTrailers?.[0]?.Url || '';
					}
				} catch (e) { }
			}

			let youtubeId = '';
			if (trailerUrl) {
				const ytMatch = trailerUrl.match(/(?:youtu\.be\/|youtube\.com\/(?:embed\/|v\/|watch\?v=|watch\?.+&v=))([\w-]{11})/i);
				if (ytMatch && ytMatch[1]) youtubeId = ytMatch[1];
			}

			if (!youtubeId && novaCfg.enableExternalMetadataProxy === true) {
				const tmdbId = fullItem?.ProviderIds?.Tmdb || fullItem?.ProviderIds?.tmdb || fullItem?.ProviderIds?.TMDB ||
					item?.ProviderIds?.Tmdb || item?.ProviderIds?.tmdb || item?.ProviderIds?.TMDB;
				if (tmdbId) {
					const mediaType = (fullItem?.Type === 'Movie' || (!isEp && item.Type === 'Movie')) ? 'movie' : 'tv';
					try {
						const res = await fetch(`${base}/NovaUI/api/tmdb-videos?tmdbId=${encodeURIComponent(tmdbId)}&type=${mediaType}`, { headers });
						if (res.ok) {
							const data = await res.json();
							if (data?.youtubeId) youtubeId = String(data.youtubeId);
						}
					} catch (e) { }
				}
			}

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
			backdropImg.onerror = () => { if (backdropImg.src !== fallbackUrl) backdropImg.src = fallbackUrl; };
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

		function updateLedRail(activeIdx) {
			if (!ledRail) return;
			ledRail.querySelectorAll('.sp-reel-led-btn').forEach((btn, idx) => {
				btn.classList.toggle('is-active', idx === activeIdx);
				btn.setAttribute('aria-current', idx === activeIdx ? 'true' : 'false');
			});
		}

		function buildLedRail() {
			if (!ledRail) return;
			ledRail.innerHTML = '';
			if (items.length <= 1) {
				ledRail.style.display = 'none';
				return;
			}
			items.forEach((it, idx) => {
				const btn = document.createElement('button');
				btn.type = 'button';
				btn.className = 'sp-reel-led-btn';
				btn.setAttribute('aria-label', `${getItemDisplayTitle(it)} (${formatIndex(idx + 1)})`);
				btn.title = getItemDisplayTitle(it);
				btn.addEventListener('click', e => {
					e.preventDefault();
					e.stopPropagation();
					jumpToIndex(idx);
				});
				ledRail.appendChild(btn);
			});
			ledRail.style.display = 'flex';
			updateLedRail(currentIndex);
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
			updateLedRail(activeItemIdx);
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

		function jumpToIndex(targetIdx) {
			if (items.length <= 1) return;
			stopAuto();
			if (settleTimer) settleCloneSnapNow();
			const normalized = ((targetIdx % items.length) + items.length) % items.length;
			if (normalized === currentIndex) return;
			animateToSlot(normalized + CLONE_PAD, true);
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
				if (ledRail) ledRail.style.display = 'none';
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
			buildLedRail();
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

		const onHeroEnter = () => {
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
		const onHeroLeave = () => {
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
			if (novaCfg.enableTop10Row === false) {
				if (topContainer) topContainer.style.display = 'none';
				return;
			}
			const row = $('top10-row');
			if (!row) return;
			row.innerHTML = '';

			let topItems = [];
			const api = window.ApiClient;
			const uid = userId || (api && typeof api.getCurrentUserId === 'function' ? api.getCurrentUserId() : api?._currentUserId) || '';
			const TOP10_FIELDS = 'CommunityRating,CriticRating,UserData';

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

			if (raw.length) {
				const getRating = (item) => {
					if (typeof item.CommunityRating === 'number' && item.CommunityRating > 0) return item.CommunityRating;
					if (typeof item.CriticRating === 'number' && item.CriticRating > 0) return item.CriticRating > 10 ? item.CriticRating / 10 : item.CriticRating;
					return 0;
				};
				topItems = raw.slice().sort((a, b) => {
					const rateA = getRating(a), rateB = getRating(b);
					if (rateB !== rateA) return rateB - rateA;
					return (b.UserData?.Rating || 0) - (a.UserData?.Rating || 0);
				}).slice(0, 10);
			}

			if (!topItems.length && heroItems.length) {
				topItems = heroItems.slice().sort((a, b) => (b.CommunityRating ?? b.CriticRating ?? 0) - (a.CommunityRating ?? a.CriticRating ?? 0)).slice(0, 10);
			}
			if (!topItems.length) {
				if (topContainer) topContainer.style.display = 'none';
				return;
			}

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
				poster.alt = escapeHtml(item.Name || '');
				poster.loading = 'lazy';

				const tokenParam = token ? `&api_key=${token}` : '';
				const posterUrl = `${base}/Items/${item.Id}/Images/Primary?quality=78&fillWidth=240${tokenParam}`;
				const fallbackUrl = `${base}/Items/${item.Id}/Images/Backdrop/0?quality=78&fillWidth=240${tokenParam}`;
				poster.onerror = () => { if (poster.src !== fallbackUrl) poster.src = fallbackUrl; };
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

	function getSpotlightRenderSig() {
		const c = getNovaCfg();
		return JSON.stringify([
			isNothingActive(),
			c.enableSpotlight !== false,
			c.enableTop10Row !== false,
			String(c.spotlightSource || 'latest').toLowerCase(),
			String(c.spotlightCollectionId || '').trim(),
			isNovaLiteMode()
		]);
	}

	function teardownSpotlight() {
		const roots = document.querySelectorAll('#nothing-spotlight-root');
		for (let i = 0; i < roots.length; i++) {
			try {
				if (typeof roots[i].__nothingCleanup === 'function') roots[i].__nothingCleanup();
			} catch (e) { }
			roots[i].remove();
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

		for (let i = 0; i < homeTabs.length; i++) {
			const homeTab = homeTabs[i];
			let root = homeTab.querySelector('#nothing-spotlight-root');

			if (root && (forceRebuild || root.__nothingRenderedSig !== targetSig)) {
				try { if (typeof root.__nothingCleanup === 'function') root.__nothingCleanup(); } catch (e) { }
				root.remove();
				root = null;
			}

			if (!root) {
				root = document.createElement('div');
				root.id = 'nothing-spotlight-root';
				root.className = 'nothing-spotlight-root';
				root.setAttribute('data-nothing-node', '1');
				root.innerHTML = buildSpotlightMarkup();
				root.__nothingRenderedSig = targetSig;

				const sections = homeTab.querySelector('.sections');
				if (sections && sections.parentNode === homeTab) {
					homeTab.insertBefore(root, sections);
				} else {
					homeTab.insertBefore(root, homeTab.firstChild);
				}
				initSpotlightInstance(root).catch(() => { });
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
						const tabObs = new MutationObserver(syncDisplay);
						tabObs.observe(tab, { attributes: true, attributeFilter: ['class'] });
						addCleanup(() => {
							try { tabObs.disconnect(); } catch (e) { }
							delete tab.dataset.nothingTabObserved;
						});
					} catch (e) { }
				})(homeTab);
			}
		}
	}

	/* ======================================================================
	 * FLOATING HEADER SCROLL STATE
	 * ====================================================================== */
	function syncHeaderScrollState() {
		if (!isMounted || !isNothingActive()) return;
		const scrolled = (window.scrollY || document.documentElement.scrollTop || 0) > 36;
		document.documentElement.classList.toggle('nothing-header-scrolled', scrolled);
	}

	/* ======================================================================
	 * LIFECYCLE CONTROLLER
	 * ====================================================================== */
	function onRouteChange() {
		if (!isMounted || !isNothingActive()) return;
		syncHeaderScrollState();
		mountSpotlight(false);
	}

	function mount() {
		if (isMounted || !isNothingActive()) return;
		isMounted = true;

		if (document.documentElement) {
			document.documentElement.setAttribute('data-nothing-ready', '1');
		}

		let mountTimer = null;
		const scheduleMount = () => {
			if (mountTimer) return;
			mountTimer = setTimeout(() => {
				mountTimer = null;
				onRouteChange();
			}, 60);
		};

		const onScroll = () => syncHeaderScrollState();
		const onApiReady = () => {
			const root = document.getElementById('nothing-spotlight-root');
			if (root && root.dataset.nothingSpotlightInit !== '1') {
				initSpotlightInstance(root).catch(() => { });
			} else {
				mountSpotlight(false);
			}
		};

		window.addEventListener('scroll', onScroll, { passive: true });
		window.addEventListener('hashchange', scheduleMount, { passive: true });
		document.addEventListener('viewshow', scheduleMount, { passive: true });
		document.addEventListener('pageshow', scheduleMount, { passive: true });
		document.addEventListener('apiclientready', onApiReady, { passive: true });

		let domObs = null;
		try {
			domObs = new MutationObserver((mutations) => {
				if (document.querySelector('#indexPage #homeTab #nothing-spotlight-root')) {
					return;
				}
				for (let i = 0; i < mutations.length; i++) {
					const m = mutations[i];
					if (!m.addedNodes || !m.addedNodes.length) continue;
					for (let j = 0; j < m.addedNodes.length; j++) {
						const n = m.addedNodes[j];
						if (n && n.nodeType === 1 && (n.id === 'indexPage' || n.id === 'homeTab' || (n.querySelector && n.querySelector('#indexPage #homeTab, .homePage #homeTab')))) {
							scheduleMount();
							return;
						}
					}
				}
			});
			domObs.observe(document.documentElement, { childList: true, subtree: true });
		} catch (e) { }

		addCleanup(() => {
			if (mountTimer) clearTimeout(mountTimer);
			try { if (domObs) domObs.disconnect(); } catch (e) { }
			window.removeEventListener('scroll', onScroll);
			window.removeEventListener('hashchange', scheduleMount);
			document.removeEventListener('viewshow', scheduleMount);
			document.removeEventListener('pageshow', scheduleMount);
			document.removeEventListener('apiclientready', onApiReady);
			document.documentElement.classList.remove('nothing-header-scrolled');
		});

		onRouteChange();
	}

	function unmount() {
		if (!isMounted) return;
		isMounted = false;

		teardownSpotlight();
		runCleanups();

		if (document.documentElement) {
			document.documentElement.removeAttribute('data-nothing-ready');
			document.documentElement.classList.remove('nothing-header-scrolled');
		}

		const owned = document.querySelectorAll('[data-nothing-node="1"]');
		for (let i = 0; i < owned.length; i++) {
			try { owned[i].remove(); } catch (e) { }
		}
	}

	function syncLifecycle() {
		if (isNothingActive()) {
			if (!isMounted) {
				mount();
			} else {
				mountSpotlight(false);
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
