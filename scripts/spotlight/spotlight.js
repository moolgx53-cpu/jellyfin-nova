/**
 * spotlight.js
 * ---------------------------------------------------------------
 * Native inline Spotlight Hero Carousel & Top 10 Row component.
 * Mounts directly inside #indexPage #homeTab (no <iframe> overhead):
 *  - Zero extra browser document/JS context
 *  - Natural auto-height (no blank gap when Top 10 is disabled)
 *  - Native TV remote / keyboard spatial focus navigation
 *  - Direct ApiClient / PlaybackManager integration
 *  - Native html.nova-lite-mode & --nova-accent support
 * ---------------------------------------------------------------
 */
(function () {
	'use strict';

	if (window.__novaSpotlightComponentLoaded) return;
	window.__novaSpotlightComponentLoaded = true;

	const AUTO_INTERVAL = 5000;
	const FIELDS = 'Overview,RunTimeTicks,UserData,OfficialRating,CommunityRating,SeriesName,SeriesId,ParentIndexNumber,IndexNumber,PlaybackPositionTicks,BackdropImageTags,RemoteTrailers,ProviderIds,ProductionYear,ImageTags,ParentLogoImageTag,ParentLogoItemId,SeriesPrimaryImageTag';

	function getNovaCfg() {
		return window.__NOVA_CONFIG__ || {};
	}

	function isNovaThemeActive() {
		const c = getNovaCfg();
		return c.enabled !== false && String(c.activeTheme || 'nova').toLowerCase() === 'nova';
	}

	function isNovaLiteMode() {
		return Boolean(getNovaCfg().isLiteMode || document.documentElement.classList.contains('nova-lite-mode'));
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
			'Authorization': `MediaBrowser Client="Jellyfin Web", Device="Jellyfin Nova", DeviceId="jellyfin-nova", Version="1.0", Token="${token}"`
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
		if (mins < 60) return `${mins}m`;
		const h = Math.floor(mins / 60), m = mins % 60;
		return m > 0 ? `${h}h ${m}m` : `${h}h`;
	}

	function metaPillWithIcon(iconSvg, text) {
		const span = document.createElement('span');
		span.className = 'meta-pill';
		span.innerHTML = `${iconSvg}<span>${escapeHtml(text)}</span>`;
		return span;
	}

	function navigateTo(route) {
		window.location.hash = route;
	}

	const isLegacyWebView = !(window.CSS && typeof window.CSS.supports === 'function' && window.CSS.supports('inset', '0'));

	function startZoom(imgEl, durationMs, fromScale, toScale) {
		if (!imgEl) return;
		if (isLegacyWebView || isNovaLiteMode()) {
			imgEl.style.transition = 'opacity 0.45s cubic-bezier(0.16, 1, 0.3, 1)';
			imgEl.style.transform = 'translate3d(0, 0, 0)';
			return;
		}
		const angle = Math.random() * Math.PI * 2;
		const panDistance = 1.4;
		const panX = (Math.cos(angle) * panDistance).toFixed(2);
		const panY = (Math.sin(angle) * panDistance).toFixed(2);

		imgEl.style.transition = 'opacity 0.45s cubic-bezier(0.16, 1, 0.3, 1), transform 0s';
		imgEl.style.transform = `scale(${fromScale}) translate3d(0%, 0%, 0)`;
		void imgEl.offsetWidth;
		imgEl.style.transition = `opacity 0.45s cubic-bezier(0.16, 1, 0.3, 1), transform ${Math.round(durationMs / 1000)}s linear`;
		imgEl.style.transform = `scale(${toScale}) translate3d(${panX}%, ${panY}%, 0)`;
	}

	function buildSpotlightMarkup() {
		return `
			<div class="sp-hero-wrapper" data-sp="hero-wrapper">
				<div class="sp-backdrop" data-sp="backdrop">
					<img class="backdrop-layer active" data-sp="backdrop-img-a" alt="" />
					<img class="backdrop-layer" data-sp="backdrop-img-b" alt="" />
				</div>
				<div class="sp-content" data-sp="content">
					<img class="sp-logo" data-sp="logo" alt="" />
					<div class="sp-title" data-sp="title"></div>
					<div class="sp-episode-label" data-sp="episode-label"></div>
					<div class="sp-meta" data-sp="meta"></div>
					<div class="sp-progress-wrap" data-sp="progress-wrap" style="display:none">
						<div class="sp-progress-bar" data-sp="progress-bar"></div>
					</div>
					<div class="sp-plot" data-sp="plot"></div>
					<div class="sp-buttons" data-sp="buttons"></div>
				</div>
				<div class="sp-carousel-dots" data-sp="carousel-dots"></div>
				<button type="button" class="nav-arrow sp-nav-left" data-sp="nav-arrow-left" aria-label="Previous item">
					<svg xmlns="http://www.w3.org/2000/svg" height="26" viewBox="0 -960 960 960" width="26" fill="currentColor">
						<path d="M560-240 320-480l240-240 56 56-184 184 184 184-56 56Z" />
					</svg>
				</button>
				<button type="button" class="nav-arrow sp-nav-right" data-sp="nav-arrow-right" aria-label="Next item">
					<svg xmlns="http://www.w3.org/2000/svg" height="26" viewBox="0 -960 960 960" width="26" fill="currentColor">
						<path d="M504-480 320-664l56-56 240 240-240 240-56-56 184-184Z" />
					</svg>
				</button>
				<div class="sp-showcase-3d-wrapper" data-sp="showcase-3d-wrapper"></div>
				<div class="sp-clickzone" data-sp="clickzone" role="button" tabindex="0" aria-label="View item details"></div>
			</div>

			<div class="sp-top10-container" data-sp="top10-container">
				<div class="top10-header-wrap">
					<h2 class="top10-heading">
						<span class="top10-tag">TOP 10</span>
						<span>Top Movies &amp; Shows Today</span>
					</h2>
					<div class="top10-arrows">
						<button type="button" class="top10-arrow" data-sp="top10-arrow-left" aria-label="Scroll left">
							<svg xmlns="http://www.w3.org/2000/svg" height="20" viewBox="0 -960 960 960" width="20" fill="currentColor">
								<path d="M560-240 320-480l240-240 56 56-184 184 184 184-56 56Z" />
							</svg>
						</button>
						<button type="button" class="top10-arrow" data-sp="top10-arrow-right" aria-label="Scroll right">
							<svg xmlns="http://www.w3.org/2000/svg" height="20" viewBox="0 -960 960 960" width="20" fill="currentColor">
								<path d="M504-480 320-664l56-56 240 240-240 240-56-56 184-184Z" />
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
		if (!root || root.dataset.novaSpotlightInit === '1') return;
		root.dataset.novaSpotlightInit = '1';

		const $ = name => root.querySelector(`[data-sp="${name}"]`);
		const novaCfg = getNovaCfg();

		// Wait briefly for Jellyfin ApiClient auth if not ready at first tick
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

		const base = getBaseUrl();
		if (!token || !userId) {
			const emptyEl = $('empty');
			if (emptyEl) emptyEl.style.display = 'flex';
			root.dataset.novaSpotlightInit = '0';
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
		let autoTimer = null;
		let isHeroVisible = true;
		let isHoveringShowcase = false;
		let renderSeq = 0;
		let currentActiveLayerKey = 'a';
		let backdropResetTimer = null;

		const dailyPosterCache = {};
		const spotlightCardTrailerCache = new Map();
		let showcasePrefetchTimer = null;
		let showcaseExpandTimer = null;
		let activeShowcaseExpandedCard = null;
		let showcaseTrailerMuted = false;

		function isHomeVisible() {
			if (document.hidden || !isHeroVisible || !root.isConnected) return false;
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
		}

		function startAuto() {
			stopAuto();
			if (items.length <= 1 || !isHomeVisible() || isHoveringShowcase) return;
			autoTimer = setInterval(() => {
				if (!isHomeVisible() || isHoveringShowcase) {
					stopAuto();
					return;
				}
				currentIndex = (currentIndex + 1) % items.length;
				renderItem(currentIndex);
			}, AUTO_INTERVAL);
		}

		function clearShowcaseHoverTimers() {
			if (showcasePrefetchTimer) { clearTimeout(showcasePrefetchTimer); showcasePrefetchTimer = null; }
			if (showcaseExpandTimer) { clearTimeout(showcaseExpandTimer); showcaseExpandTimer = null; }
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

		async function getDailyPosterUrl(item) {
			if (!item) return null;
			if (dailyPosterCache[item.Id]) return dailyPosterCache[item.Id];

			const tmdbId = item.ProviderIds?.Tmdb || item.ProviderIds?.tmdb || item.ProviderIds?.TMDB;
			const defaultPoster = `${base}/Items/${item.Id}/Images/Primary?quality=85&fillWidth=300`;
			if (!tmdbId || novaCfg.enableExternalMetadataProxy !== true) {
				dailyPosterCache[item.Id] = defaultPoster;
				return defaultPoster;
			}

			const dateSeed = Math.floor(Date.now() / (1000 * 60 * 60 * 24));
			const mediaType = item.Type === 'Movie' ? 'movie' : 'tv';
			try {
				const res = await fetch(`${base}/NovaUI/api/tmdb-images?tmdbId=${encodeURIComponent(tmdbId)}&type=${mediaType}&kind=posters`, { headers });
				if (res.ok) {
					const data = await res.json();
					const urls = Array.isArray(data?.urls) ? data.urls : [];
					if (urls.length > 0) {
						const fullUrl = urls[dateSeed % urls.length];
						dailyPosterCache[item.Id] = fullUrl;
						return fullUrl;
					}
				}
			} catch (e) { }

			dailyPosterCache[item.Id] = defaultPoster;
			return defaultPoster;
		}

		async function triggerSpotlightItemPlay(item) {
			if (!item) return;
			try {
				if (typeof window.__abyssPlayMediaItem === 'function') {
					await window.__abyssPlayMediaItem(item);
					return;
				}
			} catch (e) { }
			try {
				const pm = window.PlaybackManager || window.__jellyfinPlaybackManager;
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
			navigateTo(`/video?id=${item.Id}`);
		}

		async function resolveSpotlightCardTrailerData(item) {
			if (!item || !item.Id) return null;
			if (spotlightCardTrailerCache.has(item.Id)) return spotlightCardTrailerCache.get(item.Id);

			const pendingPromise = (async () => {
				const isEp = item.Type === 'Episode';
				const targetId = isEp ? (item.SeriesId || item.Id) : item.Id;
				const hasBackdrop = Array.isArray(item.BackdropImageTags) && item.BackdropImageTags.length > 0;
				const primaryFallbackUrl = getFastImageUrl(item.Id, 'Primary', 800, 80);
				const rawBackdropUrl = (!isEp && hasBackdrop) ? getFastImageUrl(targetId, 'Backdrop', 800, 80) : primaryFallbackUrl;
				const rawLogoUrl = getFastImageUrl(targetId, 'Logo', 350, 85);

				const backdropUrl = await new Promise(resolve => {
					const bImg = new Image();
					bImg.onload = () => resolve(rawBackdropUrl);
					bImg.onerror = () => resolve(primaryFallbackUrl);
					bImg.src = rawBackdropUrl;
				});

				const hasKnownLogoTag = Boolean(item.ImageTags?.Logo || item.ParentLogoImageTag);
				const logoUrl = hasKnownLogoTag
					? await new Promise(resolve => {
						const lImg = new Image();
						lImg.onload = () => resolve(rawLogoUrl);
						lImg.onerror = () => resolve(null);
						lImg.src = rawLogoUrl;
					})
					: null;

				const canPlayMp4 = Boolean(document.createElement('video').canPlayType('video/mp4; codecs="avc1.42E01E"'));
				let streamUrl = null;
				if (token && userId && targetId && canPlayMp4) {
					try {
						const res = await fetch(`${base}/Users/${userId}/Items/${targetId}/LocalTrailers`, { headers });
						if (res.ok) {
							const trailers = await res.json();
							if (Array.isArray(trailers) && trailers.length > 0 && trailers[0].Id) {
								streamUrl = `${base}/Videos/${trailers[0].Id}/stream?static=true&api_key=${encodeURIComponent(token)}`;
							}
						}
					} catch (e) { }
				}

				let trailerUrl = item.RemoteTrailers?.[0]?.Url || '';
				let fullItem = item;
				if (!streamUrl && !trailerUrl && token && userId && targetId) {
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

				if (!streamUrl && !youtubeId && novaCfg.enableExternalMetadataProxy === true) {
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

				const result = {
					itemId: item.Id,
					name: (isEp ? item.SeriesName : item.Name) || item.Name || '',
					backdropUrl,
					logoUrl,
					streamUrl,
					youtubeId
				};
				spotlightCardTrailerCache.set(item.Id, result);
				return result;
			})();

			spotlightCardTrailerCache.set(item.Id, pendingPromise);
			return pendingPromise;
		}

		function destroyShowcaseCardMedia(card) {
			if (!card) return;
			const stage = card.querySelector('.showcase-trailer-stage');
			if (!stage) return;
			const video = stage.querySelector('video');
			if (video) {
				try { video.pause(); video.removeAttribute('src'); video.load(); video.remove(); } catch (e) { }
			}
			const iframe = stage.querySelector('iframe');
			if (iframe) {
				try { iframe.remove(); } catch (e) { }
			}
		}

		function collapseShowcaseCard(card, immediate = false) {
			if (!card) return;
			card.classList.remove('is-timer-counting');
			if (activeShowcaseExpandedCard === card) activeShowcaseExpandedCard = null;
			if (card._showcaseCleanupTimer) {
				clearTimeout(card._showcaseCleanupTimer);
				card._showcaseCleanupTimer = null;
			}
			destroyShowcaseCardMedia(card);
			card.classList.remove('is-trailer-expanded');
			const wrapper = $('showcase-3d-wrapper');
			if (wrapper) wrapper.classList.remove('has-expanded-card');

			const removeStage = () => {
				const stage = card.querySelector('.showcase-trailer-stage');
				if (stage) stage.remove();
			};
			if (immediate) {
				removeStage();
			} else {
				card._showcaseCleanupTimer = setTimeout(() => {
					card._showcaseCleanupTimer = null;
					if (!card.classList.contains('is-trailer-expanded')) removeStage();
				}, 540);
			}
		}

		function setShowcaseTrailerMuteState(stage, muted) {
			showcaseTrailerMuted = muted;
			const muteBtn = stage.querySelector('.showcase-trailer-mute-btn');
			if (muteBtn) {
				muteBtn.innerHTML = muted
					? `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon><line x1="23" y1="9" x2="17" y2="15"></line><line x1="17" y1="9" x2="23" y2="15"></line></svg>`
					: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon><path d="M15.54 8.46a5 5 0 0 1 0 7.07"></path><path d="M19.07 4.93a10 10 0 0 1 0 14.14"></path></svg>`;
				muteBtn.title = muted ? 'Unmute Trailer' : 'Mute Trailer';
			}
			const video = stage.querySelector('video');
			if (video) video.muted = muted;
			const iframe = stage.querySelector('iframe');
			if (iframe && iframe.contentWindow) {
				try {
					const func = muted ? 'mute' : 'unMute';
					iframe.contentWindow.postMessage(JSON.stringify({ event: 'command', func, args: [] }), '*');
					if (!muted) iframe.contentWindow.postMessage(JSON.stringify({ event: 'command', func: 'setVolume', args: [100] }), '*');
				} catch (e) { }
			}
		}

		async function expandShowcaseCardWithTrailer(card, item) {
			if (!card || !card.isConnected || !card.classList.contains('is-center')) return;
			if (activeShowcaseExpandedCard && activeShowcaseExpandedCard !== card) {
				collapseShowcaseCard(activeShowcaseExpandedCard, true);
			}
			if (card._showcaseCleanupTimer) {
				clearTimeout(card._showcaseCleanupTimer);
				card._showcaseCleanupTimer = null;
			}
			const oldStage = card.querySelector('.showcase-trailer-stage');
			if (oldStage) oldStage.remove();

			const stage = document.createElement('div');
			stage.className = 'showcase-trailer-stage';
			stage.innerHTML = `
				<img class="showcase-trailer-backdrop" alt="" />
				<div class="showcase-trailer-video-wrap"></div>
				<div class="showcase-trailer-bar">
					<div class="showcase-trailer-brand"></div>
					<div class="showcase-trailer-actions">
						<button type="button" class="showcase-trailer-btn is-play" title="Play">
							<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"></path></svg>
						</button>
						<button type="button" class="showcase-trailer-btn showcase-trailer-mute-btn" title="Mute Trailer"></button>
					</div>
				</div>
			`;
			card.appendChild(stage);
			setShowcaseTrailerMuteState(stage, showcaseTrailerMuted);

			const playQuickBtn = stage.querySelector('.showcase-trailer-btn.is-play');
			if (playQuickBtn) {
				playQuickBtn.addEventListener('click', async e => {
					e.preventDefault();
					e.stopPropagation();
					collapseShowcaseCard(card, true);
					await triggerSpotlightItemPlay(item);
				});
			}
			const muteBtn = stage.querySelector('.showcase-trailer-mute-btn');
			if (muteBtn) {
				muteBtn.addEventListener('click', e => {
					e.preventDefault();
					e.stopPropagation();
					setShowcaseTrailerMuteState(stage, !showcaseTrailerMuted);
				});
			}

			const wrapper = $('showcase-3d-wrapper');
			if (wrapper) wrapper.classList.add('has-expanded-card');
			activeShowcaseExpandedCard = card;
			requestAnimationFrame(() => {
				if (activeShowcaseExpandedCard !== card) return;
				card.classList.add('is-trailer-expanded');
			});

			const data = await resolveSpotlightCardTrailerData(item);
			if (!data || activeShowcaseExpandedCard !== card || !stage.isConnected) return;

			const backdropImg = stage.querySelector('.showcase-trailer-backdrop');
			if (backdropImg && data.backdropUrl) backdropImg.src = data.backdropUrl;

			const brandEl = stage.querySelector('.showcase-trailer-brand');
			if (brandEl) {
				brandEl.innerHTML = data.logoUrl
					? `<img class="showcase-trailer-logo" src="${escapeHtml(data.logoUrl)}" alt="${escapeHtml(data.name)}" />`
					: `<div class="showcase-trailer-title">${escapeHtml(data.name)}</div>`;
			}

			const videoWrap = stage.querySelector('.showcase-trailer-video-wrap');
			if (!videoWrap) return;

			if (data.streamUrl) {
				const vid = document.createElement('video');
				vid.className = 'showcase-trailer-video';
				vid.src = data.streamUrl;
				vid.autoplay = true;
				vid.loop = true;
				vid.muted = showcaseTrailerMuted;
				vid.playsInline = true;
				vid.setAttribute('playsinline', '');
				if (showcaseTrailerMuted) vid.setAttribute('muted', '');
				vid.addEventListener('playing', () => {
					if (videoWrap.isConnected) videoWrap.classList.add('is-playing');
				}, { once: true });
				videoWrap.appendChild(vid);
				vid.play().catch(() => {
					vid.muted = true;
					setShowcaseTrailerMuteState(stage, true);
					vid.play().catch(() => { });
				});
			} else if (data.youtubeId) {
				const origin = encodeURIComponent(window.location.origin || 'http://localhost');
				const iframe = document.createElement('iframe');
				iframe.className = 'showcase-trailer-iframe';
				iframe.allow = 'autoplay; encrypted-media';
				iframe.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
				iframe.src = `https://www.youtube.com/embed/${data.youtubeId}?autoplay=1&mute=1&controls=0&showinfo=0&rel=0&iv_load_policy=3&modestbranding=1&playsinline=1&loop=1&playlist=${data.youtubeId}&enablejsapi=1&origin=${origin}`;
				videoWrap.appendChild(iframe);
				iframe.addEventListener('load', () => {
					setTimeout(() => {
						if (!stage.isConnected || activeShowcaseExpandedCard !== card) return;
						videoWrap.classList.add('is-playing');
						if (!showcaseTrailerMuted) setShowcaseTrailerMuteState(stage, false);
					}, 550);
				}, { once: true });
			}
		}

		function startShowcaseCardHover(card, item) {
			if (novaCfg.enableHoverTrailers === false || isNovaLiteMode()) return;
			if (!card || !card.classList.contains('is-center')) return;
			clearShowcaseHoverTimers();
			if (activeShowcaseExpandedCard === card) return;

			card.classList.remove('is-timer-counting');
			void card.offsetWidth;
			card.classList.add('is-timer-counting');

			showcasePrefetchTimer = setTimeout(() => {
				resolveSpotlightCardTrailerData(item).catch(() => { });
			}, 350);

			showcaseExpandTimer = setTimeout(() => {
				card.classList.remove('is-timer-counting');
				expandShowcaseCardWithTrailer(card, item);
			}, 2000);
		}

		function init3DShowcase() {
			const wrapper = $('showcase-3d-wrapper');
			if (!wrapper || !items.length) return;
			wrapper.innerHTML = '';

			items.forEach((item, idx) => {
				const card = document.createElement('div');
				card.className = 'showcase-3d-card';

				const img = document.createElement('img');
				img.className = 'showcase-poster-img';
				img.alt = escapeHtml(item.Name || '');
				img.loading = 'lazy';
				img.src = `${base}/Items/${item.Id}/Images/Primary?quality=85&fillWidth=300`;

				if (!item.ImageTags || !item.ImageTags.Primary) {
					getDailyPosterUrl(item).then(posterUrl => {
						if (posterUrl && img) img.src = posterUrl;
					});
				}

				const timerBar = document.createElement('div');
				timerBar.className = 'showcase-hover-timer';
				timerBar.setAttribute('aria-hidden', 'true');
				timerBar.innerHTML = `<div class="showcase-hover-timer-fill"></div>`;

				card.appendChild(img);
				card.appendChild(timerBar);

				card.addEventListener('pointerenter', () => {
					isHoveringShowcase = true;
					stopAuto();
					if (idx === currentIndex) startShowcaseCardHover(card, item);
				});

				card.addEventListener('pointerleave', () => {
					isHoveringShowcase = false;
					clearShowcaseHoverTimers();
					card.classList.remove('is-timer-counting');
					if (activeShowcaseExpandedCard === card) collapseShowcaseCard(card, false);
					startAuto();
				});

				card.onclick = e => {
					if (e.target.closest('.showcase-trailer-actions')) return;
					e.stopPropagation();
					if (idx === currentIndex) {
						clearShowcaseHoverTimers();
						collapseShowcaseCard(card, true);
						const detailId = item.Type === 'Episode' ? (item.SeriesId || item.Id) : item.Id;
						navigateTo(`/details?id=${detailId}`);
					} else {
						clearShowcaseHoverTimers();
						if (activeShowcaseExpandedCard) collapseShowcaseCard(activeShowcaseExpandedCard, true);
						stopAuto();
						currentIndex = idx;
						renderItem(currentIndex);
						if (isHoveringShowcase) startShowcaseCardHover(card, item);
						else startAuto();
					}
				};

				wrapper.appendChild(card);
			});

			update3DShowcase(currentIndex);
		}

		function update3DShowcase(currentIdx) {
			const cards = root.querySelectorAll('.showcase-3d-card');
			if (!cards.length) return;
			const total = items.length;

			cards.forEach((card, idx) => {
				if (idx !== currentIdx) {
					card.classList.remove('is-timer-counting');
					if (activeShowcaseExpandedCard === card) collapseShowcaseCard(card, true);
				}
				let offset = idx - currentIdx;
				let pos = (offset + total) % total;
				if (pos > Math.floor(total / 2)) pos -= total;

				const isCenter = pos === 0;
				const isAdjacent = Math.abs(pos) === 1;
				const isVisible = Math.abs(pos) <= 1;

				card.style.display = isVisible ? 'block' : 'none';
				if (isVisible) {
					card.style.transform = `translate3d(${pos * 45}%, 0, 0) scale(${isCenter ? 1 : (isAdjacent ? 0.85 : 0.7)}) rotateY(${pos * -10}deg)`;
					card.style.zIndex = isCenter ? 10 : (isAdjacent ? 5 : 1);
					card.style.opacity = isCenter ? 1 : (isAdjacent ? 0.38 : 0);
				}
				card.classList.toggle('is-center', isCenter);
			});
		}

		function updateDots() {
			const dotsWrap = $('carousel-dots');
			if (!dotsWrap) return;
			const dots = [...dotsWrap.querySelectorAll('.dot')];
			dots.forEach((dot, i) => {
				const dist = Math.abs(i - currentIndex);
				dot.className = 'dot' + (
					dist === 0 ? ' dot-active' :
						dist === 1 ? ' dot-near' :
							dist === 2 ? ' dot-far' : ' dot-hidden'
				);
			});
		}

		function setupHeroArrows() {
			const leftBtn = $('nav-arrow-left');
			const rightBtn = $('nav-arrow-right');
			if (leftBtn) {
				leftBtn.onclick = e => {
					e.preventDefault();
					e.stopPropagation();
					if (!items.length) return;
					stopAuto();
					currentIndex = (currentIndex - 1 + items.length) % items.length;
					renderItem(currentIndex);
					startAuto();
				};
			}
			if (rightBtn) {
				rightBtn.onclick = e => {
					e.preventDefault();
					e.stopPropagation();
					if (!items.length) return;
					stopAuto();
					currentIndex = (currentIndex + 1) % items.length;
					renderItem(currentIndex);
					startAuto();
				};
			}
		}

		function buildDots() {
			const container = $('carousel-dots');
			if (!container) return;
			container.innerHTML = '';
			if (items.length <= 1) { container.style.display = 'none'; return; }
			container.style.display = 'flex';
			items.forEach((_, i) => {
				const dot = document.createElement('button');
				dot.type = 'button';
				dot.className = 'dot';
				dot.setAttribute('aria-label', `Item ${i + 1}`);
				dot.addEventListener('click', e => {
					e.stopPropagation();
					stopAuto();
					currentIndex = i;
					renderItem(i);
					startAuto();
				});
				container.appendChild(dot);
			});
			updateDots();
			setupHeroArrows();
		}

		function openSpotlightTrailerOverlay(item, youtubeId, searchFallback) {
			const existingPlayer = document.body.querySelector('.abyss-trailer-player-overlay');
			if (existingPlayer) {
				try { existingPlayer._closePlayer?.(false); } catch (e) { }
				existingPlayer.remove();
			}

			const playerOverlay = document.createElement('div');
			playerOverlay.className = 'abyss-trailer-player-overlay';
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

			const itemName = (item?.Type === 'Episode' ? item?.SeriesName : item?.Name) || item?.Name || 'Movie';
			playerOverlay.innerHTML = `
				<div style="position:absolute;top:0;left:0;right:0;height:60px;background:linear-gradient(to bottom, rgba(0,0,0,0.9), transparent);z-index:10;display:flex;align-items:center;padding:0 16px;gap:12px;pointer-events:auto;">
					<button type="button" class="abyss-trailer-back-btn" style="background:rgba(255,255,255,0.15);border:none;color:#ffffff;border-radius:50%;width:40px;height:40px;flex-shrink:0;display:flex;align-items:center;justify-content:center;cursor:pointer;" title="Back">
						<svg width="22" height="22" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path d="M10 19l-7-7m0 0l7-7m-7 7h18" stroke-linecap="round" stroke-linejoin="round" stroke-width="2.2"></path></svg>
					</button>
					<div style="flex:1;color:#ffffff;font-size:clamp(13px, 3.5vw, 16px);font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">
						${escapeHtml(itemName)} - Official Trailer
					</div>
					${rawYtUrl ? `<a href="${rawYtUrl}" target="_blank" rel="noopener" style="color:rgba(255,255,255,0.75);font-size:12px;text-decoration:none;background:rgba(255,255,255,0.12);padding:6px 12px;border-radius:20px;flex-shrink:0;display:flex;align-items:center;gap:4px;">YouTube</a>` : ''}
				</div>
				<div style="flex:1;width:100%;height:100%;display:flex;align-items:center;justify-content:center;position:relative;background:#000;">
					<iframe src="${srcUrl}" style="width:100%;height:100%;border:none;" allow="autoplay; encrypted-media; fullscreen; picture-in-picture; accelerometer; gyroscope" referrerpolicy="strict-origin-when-cross-origin" allowfullscreen></iframe>
				</div>
			`;

			document.body.appendChild(playerOverlay);
			document.body.classList.add('is-video-playing');

			let historyPushed = false;
			try { window.history.pushState({ abyssTrailerOpen: true }, '', window.location.href); historyPushed = true; } catch (e) { }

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

			const backBtn = playerOverlay.querySelector('.abyss-trailer-back-btn');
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
			const api = window.ApiClient;

			if (token && userId && targetId) {
				try {
					const res = await fetch(`${base}/Users/${userId}/Items/${targetId}/LocalTrailers`, { headers });
					if (res.ok) {
						const trailers = await res.json();
						if (Array.isArray(trailers) && trailers.length) {
							if (api && typeof api.play === 'function') { api.play({ ids: [trailers[0].Id] }); return; }
							const pm = window.PlaybackManager;
							if (pm && typeof pm.play === 'function') { pm.play({ ids: [trailers[0].Id] }); return; }
							navigateTo(`/video?id=${trailers[0].Id}`);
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

			const titleName = (isEp ? item.SeriesName : item.Name) || fullItem?.Name || 'Movie';
			const year = fullItem?.ProductionYear || item?.ProductionYear || '';
			if (youtubeId) openSpotlightTrailerOverlay(fullItem || item, youtubeId);
			else openSpotlightTrailerOverlay(fullItem || item, null, `${titleName} ${year} Official Trailer`.trim());
		}

		let touchStartX = 0;
		let touchStartY = 0;
		let touchAxis = null;
		let isHorizontalSwipe = false;
		let lastSwipeTime = 0;

		const heroEl = $('hero-wrapper');
		if (heroEl) {
			const stopTouchPropagation = e => {
				if (e.target && e.target.closest && e.target.closest('.sp-top10-container')) return;
				e.stopPropagation();
			};
			const stopNonMousePointer = e => {
				if (e.pointerType === 'mouse') return;
				if (e.target && e.target.closest && e.target.closest('.sp-top10-container')) return;
				e.stopPropagation();
			};

			heroEl.addEventListener('touchstart', e => {
				if (e.target && e.target.closest && e.target.closest('.sp-top10-container')) return;
				e.stopPropagation();
				const t = e.touches && e.touches[0] ? e.touches[0] : (e.changedTouches && e.changedTouches[0]);
				if (!t) return;
				touchStartX = t.clientX;
				touchStartY = t.clientY;
				touchAxis = null;
				isHorizontalSwipe = false;
			}, { passive: true });

			heroEl.addEventListener('touchmove', e => {
				if (e.target && e.target.closest && e.target.closest('.sp-top10-container')) return;
				e.stopPropagation();
				const t = e.touches && e.touches[0] ? e.touches[0] : (e.changedTouches && e.changedTouches[0]);
				if (!t) return;
				const dx = t.clientX - touchStartX;
				const dy = t.clientY - touchStartY;
				if (!touchAxis && (Math.abs(dx) > 8 || Math.abs(dy) > 8)) {
					touchAxis = Math.abs(dx) >= Math.abs(dy) ? 'x' : 'y';
				}
				if (touchAxis === 'x') {
					isHorizontalSwipe = true;
					if (e.cancelable) e.preventDefault();
				}
			}, { passive: false });

			heroEl.addEventListener('touchend', e => {
				if (e.target && e.target.closest && e.target.closest('.sp-top10-container')) return;
				e.stopPropagation();
				const t = e.changedTouches && e.changedTouches[0];
				if (!t) {
					touchAxis = null;
					isHorizontalSwipe = false;
					return;
				}
				const diffX = t.clientX - touchStartX;
				const diffY = t.clientY - touchStartY;
				const wasHorizontal = touchAxis === 'x' || Math.abs(diffX) > Math.abs(diffY);
				touchAxis = null;
				if (wasHorizontal && Math.abs(diffX) > 36 && items.length > 1) {
					isHorizontalSwipe = true;
					lastSwipeTime = Date.now();
					if (e.cancelable) e.preventDefault();
					stopAuto();
					currentIndex = diffX < 0
						? (currentIndex + 1) % items.length
						: (currentIndex - 1 + items.length) % items.length;
					renderItem(currentIndex);
					startAuto();
				} else {
					isHorizontalSwipe = false;
				}
			}, { passive: false });

			heroEl.addEventListener('touchcancel', e => {
				stopTouchPropagation(e);
				touchAxis = null;
				isHorizontalSwipe = false;
			}, { passive: true });

			['pointerdown', 'pointermove', 'pointerup', 'pointercancel'].forEach(evtName => {
				heroEl.addEventListener(evtName, stopNonMousePointer, { passive: true });
			});

			['swipeleft', 'swiperight'].forEach(evtName => {
				heroEl.addEventListener(evtName, e => {
					e.stopPropagation();
					if (e.cancelable) e.preventDefault();
				});
			});
		}

		async function renderItem(index) {
			const item = items[index];
			if (!item) return;
			const myRenderSeq = ++renderSeq;

			const isEp = item.Type === 'Episode';
			const detailId = isEp ? (item.SeriesId || item.Id) : item.Id;
			const detailRoute = `/details?id=${detailId}`;

			const activeImg = $(currentActiveLayerKey === 'a' ? 'backdrop-img-a' : 'backdrop-img-b');
			const nextLayerKey = currentActiveLayerKey === 'a' ? 'b' : 'a';
			const nextImg = $(currentActiveLayerKey === 'a' ? 'backdrop-img-b' : 'backdrop-img-a');

			const backdropUrl = getCanonicalBackdropUrl(item);
			const fallbackBackdropUrl = getFastImageUrl(item.Id, 'Primary', 1024, 80, item.ImageTags?.Primary || null);
			if (nextImg) nextImg.style.objectPosition = isEp ? 'center center' : 'center 20%';

			let didSwapBackdrop = false;
			const swapBackdrop = (url) => {
				if (didSwapBackdrop || myRenderSeq !== renderSeq || !nextImg || !activeImg) return;
				didSwapBackdrop = true;
				nextImg.src = url;
				nextImg.classList.add('active');
				activeImg.classList.remove('active');
				currentActiveLayerKey = nextLayerKey;
				startZoom(nextImg, 5000, 1, 1.08);
				clearTimeout(backdropResetTimer);
				backdropResetTimer = setTimeout(() => {
					if (!activeImg.classList.contains('active')) {
						activeImg.style.transition = 'none';
						activeImg.style.transform = '';
					}
				}, 500);
			};

			const preloader = new Image();
			preloader.onload = () => swapBackdrop(backdropUrl);
			preloader.onerror = () => swapBackdrop(fallbackBackdropUrl);
			preloader.src = backdropUrl;
			if (preloader.complete && preloader.naturalWidth !== 0) swapBackdrop(backdropUrl);

			// Preload adjacent slides
			const nextIdx = (index + 1) % items.length;
			const prevIdx = (index - 1 + items.length) % items.length;
			[nextIdx, prevIdx].forEach(idx => {
				const it = items[idx];
				if (it) {
					const bUrl = getCanonicalBackdropUrl(it);
					if (bUrl) (new Image()).src = bUrl;
				}
			});

			updateDots();
			update3DShowcase(index);

			const logoEl = $('logo');
			const titleEl = $('title');
			const logoUrl = getCanonicalLogoUrl(item);

			if (!logoUrl) {
				if (logoEl) logoEl.style.display = 'none';
				if (titleEl) { titleEl.style.display = 'block'; titleEl.textContent = isEp ? item.SeriesName : item.Name; }
			} else {
				const logoPreloader = new Image();
				logoPreloader.onload = () => {
					if (myRenderSeq !== renderSeq) return;
					if (logoEl) { logoEl.src = logoUrl; logoEl.style.display = 'block'; }
					if (titleEl) titleEl.style.display = 'none';
				};
				logoPreloader.onerror = () => {
					if (myRenderSeq !== renderSeq) return;
					if (logoEl) logoEl.style.display = 'none';
					if (titleEl) { titleEl.style.display = 'block'; titleEl.textContent = isEp ? item.SeriesName : item.Name; }
				};
				logoPreloader.src = logoUrl;
			}

			let episodePrefix = '';
			const episodeLabelEl = $('episode-label');
			if (episodeLabelEl) {
				if (isEp) {
					const parts = [];
					if (item.ParentIndexNumber != null && item.IndexNumber != null) {
						episodePrefix = `S${item.ParentIndexNumber} E${item.IndexNumber}`;
						parts.push(episodePrefix);
					}
					if (item.Name) parts.push(item.Name);
					episodeLabelEl.textContent = parts.join('  \u2013  ');
					episodeLabelEl.style.display = 'block';
				} else {
					episodeLabelEl.textContent = '';
					episodeLabelEl.style.display = 'none';
				}
			}

			const buttonsEl = $('buttons');
			if (buttonsEl) {
				buttonsEl.innerHTML = '';
				const playBtn = document.createElement('button');
				playBtn.type = 'button';
				playBtn.className = 'btn btn-play emby-button';
				const isResume = item._source === 'resume';
				const btnLabel = isResume
					? (isEp ? `Continue ${episodePrefix}` : 'Resume')
					: (isEp ? `Play ${episodePrefix}`.trim() : 'Play');
				playBtn.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" height="24px" viewBox="0 -960 960 960" width="24px" fill="currentColor"><path d="M320-273v-414q0-17 12-28.5t28-11.5q5 0 10.5 1.5T381-721l326 207q9 6 13.5 15t4.5 19q0 10-4.5 19T707-446L381-239q-5 3-10.5 4.5T360-233q-16 0-28-11.5T320-273Z"/></svg>${escapeHtml(btnLabel)}`;
				playBtn.onclick = e => {
					e.preventDefault();
					e.stopPropagation();
					if (activeShowcaseExpandedCard) collapseShowcaseCard(activeShowcaseExpandedCard, true);
					triggerSpotlightItemPlay(item);
				};
				buttonsEl.appendChild(playBtn);

				const trailerBtn = document.createElement('button');
				trailerBtn.className = 'btn btn-trailer emby-button';
				trailerBtn.type = 'button';
				trailerBtn.setAttribute('aria-label', 'Watch Trailer');
				trailerBtn.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" height="24px" viewBox="0 -960 960 960" width="24px" fill="currentColor"><path d="m380-300 280-180-280-180v360ZM480-80q-83 0-156-31.5T197-197q-54-54-85.5-127T80-480q0-83 31.5-156T197-763q54-54 127-85.5T480-880q83 0 156 31.5T763-763q54 54 85.5 127T880-480q0 83-31.5 156T763-197q-54 54-127 85.5T480-80Zm0-80q134 0 227-93t93-227q0-134-93-227t-227-93q-134 0-227 93t-93 227q0 134 93 227t227 93Zm0-320Z"/></svg><span>Trailer</span>`;
				trailerBtn.onclick = e => {
					e.preventDefault();
					e.stopPropagation();
					playSpotlightTrailer(item);
				};
				buttonsEl.appendChild(trailerBtn);
			}

			const metaEl = $('meta');
			if (metaEl) {
				metaEl.innerHTML = '';
				const SVG_RATING = `<svg xmlns="http://www.w3.org/2000/svg" height="20px" viewBox="0 -960 960 960" width="20px" fill="#e3e3e3"><path d="M168-144q-29 0-50.5-21.5T96-216v-528q0-29.7 21.5-50.85Q139-816 168-816h624q29 0 50.5 21.15T864-744v528q0 29-21.5 50.5T792-144H168Zm337.5-154.35Q516-308.7 516-324v-168q0-15.3-10.29-25.65Q495.42-528 480.21-528t-25.71 10.35Q444-507.3 444-492v168q0 15.3 10.29 25.65Q464.58-288 479.79-288t25.71-10.35ZM480-600q14 0 25-11t11-25.5q0-14.5-11-25T479.5-672q-14.5 0-25 10.35T444-636q0 14 10.35 25T480-600ZM168-228h72v-72h-72v72Zm552 0h72v-72h-72v72ZM168-372h72v-72h-72v72Zm552 0h72v-72h-72v72ZM168-516h72v-72h-72v72Zm552 0h72v-72h-72v72ZM168-660h72v-72h-72v72Zm552 0h72v-72h-72v72Z"/></svg>`;
				const SVG_CLOCK = `<svg xmlns="http://www.w3.org/2000/svg" height="20px" viewBox="0 -960 960 960" width="20px" fill="#e3e3e3"><path d="M516-510v-174q0-15.3-10.29-25.65Q495.42-720 480.21-720t-25.71 10.35Q444-699.3 444-684v189q0 8 3 14.5t8 11.5l133.85 133.85Q600-324 614.5-324.5 629-325 640-336t11-25.5q0-14.5-11.34-25.75L516-510ZM480-96q-79.38 0-149.19-30T208.5-208.5Q156-261 126-330.96t-30-149.5Q96-560 126-630q30-70 82.5-122t122.46-82q69.96-30 149.5-30t149.55 30.24q70 30.24 121.79 82.08 51.78 51.84 81.99 121.92Q864-559.68 864-480q0 79.38-30 149.19T752-208.5Q700-156 629.87-126T480-96Z"/></svg>`;
				const SVG_STAR = `<svg xmlns="http://www.w3.org/2000/svg" height="20px" viewBox="0 -960 960 960" width="20px" fill="#e3e3e3"><path d="m480-285-164 98q-11 6-21.5 5t-18.5-7q-8-6-12-16.5t-1-21.5l43-183-145-123q-9-8-11-18.5t1-20.5q3-10 11-16.5t20-7.5l190-17 75-174q5-11 14-16.5t19-5.5q10 0 19 5.5t14 16.5l75 175 190 16q12 1 20 8t11 17q3 10 .5 20T798-533L654-410l43 183q3 11-1 21.5T684-189q-8 6-18.5 7t-21.5-5l-164-98Z"/></svg>`;

				if (item.OfficialRating) metaEl.appendChild(metaPillWithIcon(SVG_RATING, item.OfficialRating));
				const rt = formatRuntime(item.RunTimeTicks);
				if (rt) metaEl.appendChild(metaPillWithIcon(SVG_CLOCK, rt));
				if (item.CommunityRating) metaEl.appendChild(metaPillWithIcon(SVG_STAR, item.CommunityRating.toFixed(1)));
			}

			const played = item.UserData?.PlayedPercentage;
			const progWrap = $('progress-wrap');
			const progBar = $('progress-bar');
			if (progWrap && progBar) {
				if (played && played > 0 && item._source === 'resume') {
					progWrap.style.display = 'block';
					progBar.style.width = `${Math.min(played, 100)}%`;
				} else {
					progWrap.style.display = 'none';
				}
			}

			const plotEl = $('plot');
			if (plotEl) plotEl.textContent = item.Overview || '';

			const clickzone = $('clickzone');
			if (clickzone) {
				let lastNavTime = 0;
				const triggerNav = (e) => {
					if (Date.now() - lastSwipeTime < 350) return;
					if (e) {
						if (e.cancelable) e.preventDefault();
						e.stopPropagation();
					}
					const now = Date.now();
					if (now - lastNavTime < 400) return;
					lastNavTime = now;
					navigateTo(detailRoute);
				};
				clickzone.onclick = triggerNav;
				clickzone.ontouchend = (e) => {
					if (isHorizontalSwipe || Date.now() - lastSwipeTime < 350) return;
					const t = e.changedTouches && e.changedTouches[0];
					if (t && Math.abs(t.clientX - touchStartX) < 15 && Math.abs(t.clientY - touchStartY) < 15) {
						triggerNav(e);
					}
				};
				clickzone.onkeydown = (e) => {
					if (e.key === 'Enter' || e.key === ' ') triggerNav(e);
				};
			}

			const contentEl = $('content');
			const backdropEl = $('backdrop');
			if (backdropEl) backdropEl.classList.add('loaded');
			if (contentEl) contentEl.classList.add('visible');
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
				num.textContent = idx + 1;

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
					starBadge.textContent = `\u2605 ${item.CommunityRating.toFixed(1)}`;
					metaEl.appendChild(starBadge);
				}

				overlay.appendChild(titleEl);
				overlay.appendChild(metaEl);
				posterWrap.appendChild(poster);
				posterWrap.appendChild(overlay);
				card.appendChild(num);
				card.appendChild(posterWrap);

				const openDetail = () => {
					const detailId = item.Type === 'Episode' ? (item.SeriesId || item.Id) : item.Id;
					navigateTo(`/details?id=${detailId}`);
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

			if (!row.dataset.novaSwipeGuard) {
				row.dataset.novaSwipeGuard = '1';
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
		if (!items.length) {
			const emptyEl = $('empty');
			if (emptyEl) emptyEl.style.display = 'flex';
		} else {
			const emptyEl = $('empty');
			if (emptyEl) emptyEl.style.display = 'none';
			items.slice(0, 2).forEach(it => {
				const bUrl = getCanonicalBackdropUrl(it);
				if (bUrl) (new Image()).src = bUrl;
				const lUrl = getCanonicalLogoUrl(it);
				if (lUrl) (new Image()).src = lUrl;
			});
			buildDots();
			init3DShowcase();
			await renderItem(0);
			startAuto();
		}

		initTop10Row(items).catch(() => { });

		const pauseOrResume = () => {
			if (!isHomeVisible()) {
				stopAuto();
				clearShowcaseHoverTimers();
				if (activeShowcaseExpandedCard) collapseShowcaseCard(activeShowcaseExpandedCard, true);
			} else {
				startAuto();
			}
		};

		let io = null;
		const onVisEvent = (e) => {
			isHeroVisible = Boolean(e?.detail?.visible);
			pauseOrResume();
		};
		root.addEventListener('nova-spotlight-visibility', onVisEvent);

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

		root.__novaCleanup = () => {
			stopAuto();
			clearShowcaseHoverTimers();
			if (activeShowcaseExpandedCard) collapseShowcaseCard(activeShowcaseExpandedCard, true);
			try { if (io) io.disconnect(); } catch (e) { }
			try { root.removeEventListener('nova-spotlight-visibility', onVisEvent); } catch (e) { }
			try { window.removeEventListener('hashchange', pauseOrResume); } catch (e) { }
			try { document.removeEventListener('visibilitychange', pauseOrResume); } catch (e) { }
		};
	}

	function getSpotlightRenderSig() {
		const c = getNovaCfg();
		return JSON.stringify([
			isNovaThemeActive(),
			c.enableSpotlight !== false,
			c.enableTop10Row !== false,
			String(c.spotlightSource || 'latest').toLowerCase(),
			String(c.spotlightCollectionId || '').trim(),
			isNovaLiteMode()
		]);
	}

	function mountSpotlight(homeTab) {
		const cfg = getNovaCfg();
		if (!isNovaThemeActive() || cfg.enableSpotlight === false) return null;
		const target = homeTab || document.querySelector('#indexPage #homeTab, .homePage #homeTab');
		if (!target) return null;

		// Remove any legacy iframe if present when native component mounts
		const legacyIframe = target.querySelector('iframe.featurediframe');
		if (legacyIframe) legacyIframe.remove();

		let root = target.querySelector('#nova-spotlight-root');
		if (!root) {
			root = document.createElement('div');
			root.id = 'nova-spotlight-root';
			root.className = 'nova-spotlight-root';
			root.innerHTML = buildSpotlightMarkup();

			const sections = target.querySelector('.sections');
			if (sections && sections.parentNode === target) {
				target.insertBefore(root, sections);
			} else {
				target.insertBefore(root, target.firstChild);
			}
		}

		root.__novaRenderedSig = getSpotlightRenderSig();
		initSpotlightInstance(root).catch(() => { });
		return root;
	}

	window.__novaMountSpotlight = mountSpotlight;

	// Live config update reaction (instant re-mount or teardown without browser refresh)
	window.addEventListener('nova-config-updated', () => {
		const cfg = getNovaCfg();
		const existing = document.getElementById('nova-spotlight-root');
		if (!isNovaThemeActive() || cfg.enableSpotlight === false) {
			if (existing) {
				try { if (typeof existing.__novaCleanup === 'function') existing.__novaCleanup(); } catch (e) { }
				existing.remove();
			}
			return;
		}
		const sig = getSpotlightRenderSig();
		if (existing && existing.__novaRenderedSig !== sig) {
			const parentTab = existing.closest('#homeTab') || existing.parentElement;
			try { if (typeof existing.__novaCleanup === 'function') existing.__novaCleanup(); } catch (e) { }
			existing.remove();
			mountSpotlight(parentTab);
		} else if (!existing) {
			mountSpotlight();
		}
	});

	// Auto-mount if homeTab already exists
	if (isNovaThemeActive() && getNovaCfg().enableSpotlight !== false) {
		mountSpotlight();
	}
	document.addEventListener('viewshow', () => mountSpotlight(), { passive: true });
	document.addEventListener('apiclientready', () => {
		if (!isNovaThemeActive()) return;
		const root = document.getElementById('nova-spotlight-root');
		if (root && root.dataset.novaSpotlightInit !== '1') {
			initSpotlightInstance(root).catch(() => { });
		} else {
			mountSpotlight();
		}
	}, { passive: true });
})();
