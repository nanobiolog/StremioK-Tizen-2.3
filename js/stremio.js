/* Stremio addon protocol client. Global namespace: Stremio
   Mirrors how user-configured addons expose
   catalog / meta / stream resources over HTTP JSON. */
var Stremio = (function () {
    'use strict';

    var sourceHealth = typeof StremioSourceHealth !== 'undefined' ? StremioSourceHealth.create({
        getItem: function (k) { return JSON.stringify(U.store.get(k, [])); },
        setItem: function (k, v) { U.store.set(k, JSON.parse(v)); }
    }) : null;

    var ADDONS_KEY = 'stremiok.addons';

    // Defaults for a fresh install. Cinemeta = catalogs + metadata, OpenSubtitles v3 =
    // subtitles. The user can add/remove more in Settings; this app hosts no content itself.
    // (WatchHub isn't one: its answers say it's only for clients Stremio authorizes in
    // writing. "Where to watch" comes from TMDB instead; see thirdPartyNote.)
    var DEFAULT_ADDONS = [
        'https://v3-cinemeta.strem.io/manifest.json',
        'https://opensubtitles-v3.strem.io/manifest.json'
    ];
    // Addons whose operator limits who may use them: what Settings says about one you add.
    var RESTRICTED = {
        'org.stremio.watchhub': 'Üçüncü taraf hizmet: işletmecisi yalnızca Stremio’nun yazılı olarak yetkilendirdiği uygulamalar için olduğunu belirtiyor ve Veloom bunlardan biri değil. Kendi sorumluluğunuzda kullanın.'
    };
    var RESTRICTED_HOSTS = { 'watchhub.strem.io': 'org.stremio.watchhub' };
    // The note for an addon (its manifest id, or its URL before it has loaded), or ''.
    function thirdPartyNote(idOrUrl) {
        var id = '' + (idOrUrl || ''), p = U.parseUrl(id);
        if (p && RESTRICTED_HOSTS[p.host]) { id = RESTRICTED_HOSTS[p.host]; }
        return Object.prototype.hasOwnProperty.call(RESTRICTED, id) ? RESTRICTED[id] : '';
    }

    // An addon's manifest URL from what was typed / imported (U.parseUrl: http(s) only,
    // stremio:// links, no credentials): "…/manifest.json" as is (a query after it kept,
    // e.g. ?config=…), else "/manifest.json" added to the path. null if it isn't a URL.
    function normalizeManifestUrl(input) {
        var p = U.parseUrl(input);
        if (!p) { return null; }
        if (U.isManifestUrl(p)) { return p.href; }
        var root = p.href.slice(0, p.href.length - (p.query ? p.query.length + 1 : 0) - p.hash.length);
        if (root.slice(-1) === '/') { root = root.slice(0, -1); }
        return root + '/manifest.json' + (p.query ? '?' + p.query : '');
    }

    function baseOf(manifestUrl) {
        return manifestUrl.replace(/\/manifest\.json.*$/, '');
    }

    // The default addons are for a first launch only: once the list has been saved, it's
    // yours, even empty (removing the last addon used to bring the defaults back).
    function getAddonUrls() {
        var list = U.store.get(ADDONS_KEY, null);
        if (!Array.isArray(list)) { list = DEFAULT_ADDONS.slice(); }
        return list.slice();
    }

    function saveAddonUrls(list) { U.store.set(ADDONS_KEY, list); }
    // Your addons or playlists changed (added, removed, moved, refreshed, a playlist edited,
    // switched off or reloaded, local-network links allowed or not): a new revision. A load
    // still under way for the old one keeps nothing (it's loaded again as things are now),
    // and every cache that came from the old one goes: details, sources, their notes, the
    // catalog pages kept for an addon's empty answers.
    var _rev = 0;
    function configChanged() {
        _rev++;
        _loaded = null; _loading = null;
        resetMetaCache();
        _streamCache = {}; _streamOrder = [];
        if (_streamNotes) { _streamNotes.clear(); }
        if (_lastGood) { _lastGood.clear(); }
    }

    function addAddon(input) {
        var url = normalizeManifestUrl(input);
        if (!url) { return false; }
        var list = getAddonUrls();
        if (list.indexOf(url) === -1) { list.push(url); saveAddonUrls(list); }
        configChanged();
        return url;
    }

    // Your order (Settings › Addons ▲▼): the higher addon is asked first wherever one answer
    // is used (a title's details: the first that has them) and listed first where several are.
    // dir: -1 / 1 one place, -Infinity / Infinity to the top / bottom (U.moveIn)
    function moveAddon(url, dir) {
        var list = getAddonUrls();
        if (!U.moveIn(list, list.indexOf(url), dir)) { return false; }
        saveAddonUrls(list);
        configChanged();   // (rebuilt from the saved manifests: nothing fetched)
        return true;
    }

    // Addons you turned off (Settings › Content › Addons, OK on one): kept in your list, in
    // their place, but not loaded, so nothing is asked of them (rows, details, sources,
    // subtitles, search) until they're turned on again. A backup can wait there.
    var OFF_KEY = 'stremiok.addonsoff';
    function offUrls() { var l = U.store.get(OFF_KEY, []); return Array.isArray(l) ? l.filter(function (u) { return typeof u === 'string'; }) : []; }
    function isAddonOff(url) { return offUrls().indexOf(url) !== -1; }
    function setAddonOff(url, off) {
        var l = offUrls().filter(function (u) { return u !== url; });
        if (off) { l.push(url); }
        U.store.set(OFF_KEY, l);
        configChanged();   // (loaded again without it, or with it: from the saved manifests)
    }
    function removeAddon(url) {
        var list = getAddonUrls().filter(function (u) { return u !== url; });
        saveAddonUrls(list);
        if (isAddonOff(url)) { U.store.set(OFF_KEY, offUrls().filter(function (u) { return u !== url; })); }   // (added again: on)
        var o = originsAll();
        if (o[url]) { delete o[url]; U.store.set(ORIGIN_KEY, o); }   // (added again by hand: none)
        configChanged();
    }

    // Where an addon came from (Settings › Addons' letter badges): 'stremio' (your Stremio
    // account), 'aiomanager' (an AIOManager sync), 'config' (a configuration file), or '' (you).
    var ORIGIN_KEY = 'stremiok.addonorigin', ORIGINS = { stremio: 1, aiomanager: 1, config: 1 };
    function originsAll() { var o = U.store.get(ORIGIN_KEY, {}); return (o && typeof o === 'object' && !Array.isArray(o)) ? o : {}; }
    function addonOrigin(url) { var k = originsAll()[url]; return ORIGINS[k] ? k : ''; }
    function setAddonOrigin(url, kind) {
        if (!url || !ORIGINS[kind]) { return; }
        var o = originsAll(), mine = getAddonUrls();
        o[url] = kind;
        Object.keys(o).forEach(function (u) { if (mine.indexOf(u) === -1) { delete o[u]; } });   // (only addons you have)
        U.store.set(ORIGIN_KEY, o);
    }

    // One addon, from the network: only its manifest is fetched (and saved on the TV); the
    // loaded addons keep theirs. Resolves with the new manifest; rejects if it didn't answer.
    function refreshAddon(url) {
        return fetchManifests([url]).then(function (got) {
            var m = got[url];
            if (!m) { throw new Error('Could not refresh ' + U.redactUrl(url)); }
            if (_loaded) { _loaded.forEach(function (a) { if (a.url === url) { a.manifest = m; } }); }
            var kept = _loaded;
            configChanged();   // (its sources may differ now; fetched again as titles open)
            _loaded = kept;    // (the others keep theirs: nothing else fetched)
            return m;
        });
    }

    function refreshAddons() {
        configChanged();
        _forceNet = true;   // from the network, not the copies saved on the TV
        return loadAddons();
    }

    // ---- Integrations (API keys) + UI prefs ----
    var INTEG_KEY = 'stremiok.integrations';
    var PREFS_KEY = 'stremiok.prefs';

    function getIntegrations() {
        var o = U.store.get(INTEG_KEY, {}) || {};
        return { omdb: o.omdb || '', tmdb: o.tmdb || '', mdblist: o.mdblist || '', theintrodb: o.theintrodb || '',
            trakt_id: o.trakt_id || '', trakt_secret: o.trakt_secret || '' };
    }
    function setIntegration(key, val) {
        var o = U.store.get(INTEG_KEY, {}) || {};   // preserve any keys getIntegrations doesn't surface
        o[key] = ('' + val).trim();
        U.store.set(INTEG_KEY, o);
    }

    // Settings > Addons > Wait for addons: at least this long for every addon request (an addon
    // that sleeps when unused fails the first time while it wakes). Normal: each kind's own.
    var ADDON_WAITS = [20, 30, 45, 60];
    function addonMs(ms) { var w = getPrefs().addonWait * 1000; return w > ms ? w : ms; }
    function getPrefs() {
        var p = U.store.get(PREFS_KEY, {}) || {};
        return { posterShape: p.posterShape || 'portrait', accent: p.accent || 'indigo', bg: p.bg || 'dark',
            formatsAuto: p.formatsAuto !== false,   // Settings > Formats: mark "Not working" on its own
            hideIncompatible: p.hideIncompatible !== false,
            allowLocal: p.allowLocal === true,      // Settings > Addons: home-network links from internet addons
            addonWait: ADDON_WAITS.indexOf(p.addonWait) !== -1 ? p.addonWait : 0,   // Settings > Addons: seconds to wait for an addon (0: Normal)
            autoSkip: [5, 10, 15, 30].indexOf(p.autoSkip) !== -1 ? p.autoSkip : 0,   // Settings > Skipping: intros / recaps after a countdown (0: ask)
            autoNext: [5, 10, 15, 30].indexOf(p.autoNext) !== -1 ? p.autoNext : 0,   // Settings > Skipping: the next episode at the credits after a countdown (0: ask)
            spoilers: p.spoilers === 'pictures' || p.spoilers === 'all' ? p.spoilers : 'off',   // Settings > Appearance: unwatched episodes' stills (and synopses) hidden
            hideUnplayable: p.hideUnplayable === true,   // Settings > Source ranking: the sources the TV can't play left out
            skipSourceList: p.skipSourceList === true,   // Settings > Source ranking: Play plays the top source at once
            nextOnFail: p.nextOnFail !== false,          // Settings > Source ranking: a source that doesn't start gives way to the next
            sizeLimits: { movie: sizeLimits(p.sizeLimits, 'movie'), series: sizeLimits(p.sizeLimits, 'series') },   // Settings > Source ranking (GB; 0: none)
            posterRatings: p.posterRatings !== false,   // Settings > Appearance: IMDb rating on cards (ON by default, hidden if <3000 votes)
            homePreview: p.homePreview !== false,      // Settings > Appearance: Continue Watching on the TV's home bar (js/hubpreview.js)
            homePreviewOrder: p.homePreviewOrder === 'watching' ? 'watching' : 'recent',   // ...its tiles: the latest first, or as in Watching
            hiddenTabs: wordList(p.hiddenTabs, 20, 20),   // Settings > Appearance > Menu: tabs hidden
            menuOrder: wordList(p.menuOrder, 20, 20),     // ...and the menu's order (see ViewParts.menuOrder)
            hideWords: wordList(p.hideWords, 30, 40),     // Settings > Source ranking: sources with these words at the bottom
            watchRegion: /^[A-Z]{2}$/.test(p.watchRegion || '') ? p.watchRegion : '' };   // Settings > Integrations ('' = automatic)
    }
    // A kind's size limits, in GB (0: none): { min, max, perHour }.
    function sizeLimits(all, kind) {
        var x = (all && typeof all === 'object' && all[kind] && typeof all[kind] === 'object') ? all[kind] : {};
        function gb(v) { v = +v; return isFinite(v) && v > 0 && v < 10000 ? v : 0; }
        return { min: gb(x.min), max: gb(x.max), perHour: gb(x.perHour) };
    }
    function setSizeLimit(kind, which, gbs) {
        var p = U.store.get(PREFS_KEY, {}) || {}, all = (p.sizeLimits && typeof p.sizeLimits === 'object') ? p.sizeLimits : {};
        var k = sizeLimits(all, kind);
        k[which] = +gbs > 0 ? +gbs : 0;
        all[kind] = k;
        setPref('sizeLimits', all);
    }
    function gbText(v) { return v >= 1 ? (Math.round(v * 10) / 10) + ' GB' : Math.round(v * 1000) + ' MB'; }
    // Why a source is outside your size limits (Settings › Source ranking), or '': kind 'movie' or
    // 'series' (an episode), minutes the title's length (0: unknown, no per-hour limit). A source
    // without a size isn't held to them.
    function sizeLimitHit(st, kind, minutes, info) {
        var L = getPrefs().sizeLimits[kind === 'series' ? 'series' : 'movie'];
        if (!L || (!L.min && !L.max && !L.perHour) || !st) { return ''; }
        var bytes = (info && info.size) || sizeBytes(st);
        if (!(bytes > 0)) { return ''; }
        var g = bytes / 1073741824;
        if (L.max && g > L.max) { return gbText(L.max) + ' üzerinde'; }
        if (L.min && g < L.min) { return gbText(L.min) + ' altında'; }
        if (L.perHour && minutes > 0) {
            var ph = g / (minutes / 60);
            if (ph > L.perHour) { return 'saatte ' + (Math.round(ph * 10) / 10) + ' GB, ' + gbText(L.perHour) + ' üzerinde'; }
        }
        return '';
    }
    // A length as addons write it ("2h 12min", "132 min", "45m", "1h", 132) in minutes, or 0.
    function runtimeMinutes(r) {
        if (typeof r === 'number') { return r > 0 && r < 2000 ? r : 0; }
        var t = ('' + (r || '')).toLowerCase(), h = /(\d+(?:\.\d+)?)\s*h/.exec(t), m = /(\d+)\s*m/.exec(t);
        var n = (h ? +h[1] * 60 : 0) + (m ? +m[1] : 0);
        if (!n && /^\s*\d+\s*$/.test(t)) { n = +t; }
        return n > 0 && n < 2000 ? n : 0;
    }
    function wordList(x, max, len) {
        return Array.isArray(x) ? x.filter(function (w) { return typeof w === 'string' && w.trim(); }).map(function (w) { return w.trim().slice(0, len); }).slice(0, max) : [];
    }
    // Words to hide sources by (Settings › Source ranking), typed separated by commas.
    function setHideWords(text) {
        setPref('hideWords', wordList(('' + (text || '')).split(','), 30, 40));
    }
    // The first of your words a source has (as a whole word, capitals or not: "CAM" isn't in
    // "CAMERA") in its name, description or file name, or ''.
    var _wordRes = { key: null, res: [] };
    function hideWordHit(st) {
        var words = getPrefs().hideWords;
        if (!words.length || !st) { return ''; }
        var key = words.join('\n');
        if (_wordRes.key !== key) {
            _wordRes = { key: key, res: words.map(function (w) {
                return { w: w, re: new RegExp('(^|[^A-Za-z0-9])' + w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '([^A-Za-z0-9]|$)', 'i') };
            }) };
        }
        var text = [st.name, st.title, st.description, (st.behaviorHints || {}).filename].join(' ');
        for (var i = 0; i < _wordRes.res.length; i++) { if (_wordRes.res[i].re.test(text)) { return _wordRes.res[i].w; } }
        return '';
    }
    function setPref(key, val) {
        var p = getPrefs();
        p[key] = val;
        U.store.set(PREFS_KEY, p);
    }

    // ---- Manifest loading ----
    // Manifests are kept in memory for the session and saved on the TV, so a launch
    // doesn't wait for every addon's manifest: saved copies are used straight away and
    // refreshed in the background a few seconds later (once per session). A manifest
    // that can't be fetched falls back to its saved copy.
    var MANIFESTS_KEY = 'stremiok.manifests';
    var MANIFEST_REFRESH_DELAY = 4000;
    var _loaded = null;
    var _loading = null;       // in-flight load, shared by concurrent callers
    var _forceNet = false;     // next load fetches every manifest (Settings > refresh)
    var _refreshedUrls = {};   // url -> fetched from the network this session

    var _hasIptv = (typeof IPTV !== 'undefined');
    function hasYouTube() { return typeof YouTube !== 'undefined' && YouTube.isEnabled(); }   // (StremioK's own, js/youtube.js)

    // Limits on what addons send (see U.getText): a title's details can be big (One Piece's
    // episode list is 1.4 MB), everything else is kept to 2 MB; and at most this many items.
    // Home-network links from internet addons (Settings > Addons). An addon on the internet
    // has no business sending links into your home network (a router, a NAS, a camera, the
    // TV itself): artwork, streams and subtitle files like that are dropped unless you allow
    // them. Addons on your own network (self-hosted), and your IPTV playlists, are trusted.
    function blocksLocal(addon) {
        if (!addon || addon.__local || getPrefs().allowLocal) { return false; }
        var p = U.parseUrl(addon.base || addon.url);
        return !(p && U.isPrivateHost(p.host));
    }
    if (U.setLocalPolicy) { U.setLocalPolicy(function () { return getPrefs().allowLocal; }); }   // (redirects into the home network, U.getText)

    // ---- What an addon sends, checked ----
    // Every answer is rebuilt from the addon's JSON before anything uses it, as data only:
    // the names StremioK gives its own fields (APP_FIELDS, and any starting "__") are dropped,
    // so an addon can't set them; so are names every object already has (hasOwnProperty,
    // __proto__…). The usual fields keep only their usual kind (STR_FIELDS text — an id, a
    // year or a runtime may come as a number —, NUM_FIELDS whole numbers, ARR_FIELDS lists —
    // one that isn't becomes none —, OBJ_FIELDS objects); text,
    // lists and nesting are capped. From an addon on the internet (blocksLocal), every link
    // into your home network is dropped, at any depth: a picture, a link in a field, a source
    // or subtitle track (the whole entry), an episode's own sources.
    var APP_FIELDS = {};
    ['_addon', '_addonPos', '_addonRank', '_also', '_cardImage', '_posterAlt', '_from', '_headers', '_keepStream', '_playlistId', '_reported', '_yt', '_file', '_torrentAllowLocal',
        '_group', '_local', '_localSubs', '_tmdbWhere', '_trakt', '_dupes', '_restoreKey', '_current', '_autoFocus', '_epFocus', '_focusNp', '_focusPill',
        '_focusSeason', '_focusTrailer', '_earlier', '_localFile', 'stale', 'ytPage'].forEach(function (k) { APP_FIELDS[k] = 1; });
    function fieldSet(list) { var o = {}; list.forEach(function (k) { o[k] = 1; }); return o; }
    var STR_FIELDS = fieldSet(['id', 'type', 'name', 'title', 'description', 'poster', 'background', 'logo', 'thumbnail', 'banner', 'url', 'externalUrl', 'ytId',
        'infoHash', 'releaseInfo', 'released', 'imdb_id', 'lang', 'filename', 'bingeGroup', 'posterShape', 'runtime']);
    var NUMBER_AS_TEXT = fieldSet(['id', 'releaseInfo', 'released', 'runtime']);
    var NUM_FIELDS = fieldSet(['season', 'episode', 'number', 'fileIdx', 'videoSize']);
    var ARR_FIELDS = fieldSet(['metas', 'videos', 'streams', 'subtitles', 'trailers', 'trailerStreams', 'links', 'genres', 'catalogs', 'resources', 'types',
        'idPrefixes', 'extra', 'options', 'extraSupported', 'extraRequired']);
    var OBJ_FIELDS = fieldSet(['behaviorHints', 'proxyHeaders', 'meta']);
    var STR_MAX = 50000, ARR_MAX = 5000, DEPTH_MAX = 10;
    var LINK = /^\s*(https?:)?\/\//i, ENTRY_LISTS = fieldSet(['streams', 'subtitles', 'trailerStreams']);
    function isLocalLink(x) { return typeof x === 'string' && LINK.test(x) && U.urlIsPrivate(x); }
    function cleanValue(v, key, noLocal, c, depth) {
        if (typeof v === 'string') {
            if (noLocal && isLocalLink(v)) { c.dropped++; return undefined; }
            return v.length > STR_MAX ? v.slice(0, STR_MAX) : v;
        }
        if (typeof v === 'number') { return isFinite(v) ? v : undefined; }
        if (typeof v === 'boolean' || v === null) { return v; }
        if (!v || typeof v !== 'object' || depth >= DEPTH_MAX) { return undefined; }
        if (Array.isArray(v)) {
            var out = [];
            for (var i = 0; i < v.length && out.length < ARR_MAX; i++) {
                var e = v[i];
                if (noLocal && ENTRY_LISTS[key] && e && typeof e === 'object' && (isLocalLink(e.url) || isLocalLink(e.externalUrl))) { c.dropped++; continue; }
                var x = cleanValue(e, '', noLocal, c, depth + 1);
                if (x !== undefined) { out.push(x); }
            }
            return out;
        }
        var o = {};
        for (var k in v) {
            if (!Object.prototype.hasOwnProperty.call(v, k) || k.length > 100 || k in Object.prototype || APP_FIELDS[k] || k.indexOf('__') === 0) { continue; }
            var y = cleanValue(v[k], k, noLocal, c, depth + 1);
            if (y === undefined) { continue; }
            if (STR_FIELDS[k] && typeof y !== 'string') { if (typeof y === 'number' && NUMBER_AS_TEXT[k]) { y = '' + y; } else { continue; } }
            else if (NUM_FIELDS[k] && !(typeof y === 'number' && Math.floor(y) === y) && !(typeof y === 'string' && /^\d{1,10}$/.test(y))) { continue; }
            else if (ARR_FIELDS[k] && !Array.isArray(y)) { y = []; }
            else if (OBJ_FIELDS[k] && (y === null || typeof y !== 'object' || Array.isArray(y))) { continue; }
            o[k] = y;
        }
        return o;
    }
    // An addon's answer, checked (above); {} when it isn't an object.
    function fromAddon(addon, res, what) {
        var c = { dropped: 0 }, out = cleanValue(res, '', blocksLocal(addon), c, 0);
        if (c.dropped) { U.log('addons', ((addon && addon.manifest && addon.manifest.name) || 'An addon') + ': ' + c.dropped + ' link(s) into the home network left out of its ' + what + ' (Settings › Content › Addons to allow)'); }
        return (out && typeof out === 'object' && !Array.isArray(out)) ? out : {};
    }

    var META_MAX = 4 * 1024 * 1024;
    var MAX_METAS = 1000, MAX_STREAMS = 500, MAX_SUBTITLES = 300, MAX_EPISODES = 5000, MAX_CATALOGS = 200;
    var _manifestProblem = {};   // url -> why it didn't load ("too large (over 2 MB)", "not an addon manifest"…)
    var _manifestDetail = {};    // url -> what the addon itself said about it, if anything (its error message)
    // An addon's logo (its manifest's "logo", else "icon"), for Settings › Content › Addons: an
    // http(s) link by the artwork rules (U.cardImage), or a small base64 picture written into
    // the manifest, whole (one as long as STR_MAX was cut short). From an internet addon (url:
    // its link; none given, taken as one), never a link into your home network (blocksLocal).
    // Else null: its initial shows instead.
    var LOGO_DATA = /^data:image\/(?:png|jpeg|gif|webp|svg\+xml);base64,[A-Za-z0-9+\/]+=*$/i;
    function addonLogo(m, url) {
        if (!m || typeof m !== 'object') { return null; }
        var u = typeof m.logo === 'string' && m.logo.trim() ? m.logo : typeof m.icon === 'string' ? m.icon : '';
        u = u.trim();
        if (!u) { return null; }
        if (/^data:/i.test(u)) { return u.length < STR_MAX && LOGO_DATA.test(u) ? u : null; }
        u = U.cardImage(u, 'logo');
        return u && (url ? blocksLocal({ url: url }) : true) && U.urlIsPrivate(u) ? null : u;
    }
    // A manifest as the app can use it, or null: an id, and lists that are lists.
    // Its lists too: resources (a name, or { name, types, idPrefixes }), types and id prefixes
    // (text), catalogs (a type and id; extras each a name, their options text).
    function strings(x, max) { return Array.isArray(x) ? x.filter(function (y) { return typeof y === 'string' && y; }).slice(0, max || 500) : []; }
    function cleanManifest(m) {
        if (!m || typeof m !== 'object') { return null; }
        m = fromAddon(null, m, 'manifest');
        if (!m.id || typeof m.id !== 'string') { return null; }
        m.catalogs = U.listOf(m.catalogs, MAX_CATALOGS, function (c) { return typeof c.type === 'string' && typeof c.id === 'string'; }).map(function (c) {
            if (c.extra !== undefined) {
                c.extra = U.listOf(c.extra, 50, function (e) { return typeof e.name === 'string' && !!e.name; }).map(function (e) {
                    if (e.options !== undefined) { e.options = strings(e.options, 1000); }
                    if (e.isRequired !== undefined) { e.isRequired = e.isRequired === true; }
                    return e;
                });
            }
            ['extraSupported', 'extraRequired', 'genres'].forEach(function (f) { if (c[f] !== undefined) { c[f] = strings(c[f], 200); } });
            return c;
        });
        m.resources = (Array.isArray(m.resources) ? m.resources : []).filter(function (r) {
            return (typeof r === 'string' && r) || (r && typeof r === 'object' && typeof r.name === 'string' && r.name);
        }).slice(0, 50).map(function (r) {
            if (typeof r === 'string') { return r; }
            if (r.types !== undefined) { r.types = strings(r.types, 50); }
            if (r.idPrefixes !== undefined) { r.idPrefixes = strings(r.idPrefixes, 200); }
            return r;
        });
        m.types = strings(m.types, 50);
        if (m.idPrefixes !== undefined) { m.idPrefixes = strings(m.idPrefixes, 200); }
        return m;
    }
    function fetchManifests(urls) {
        return U.settleAll(urls.map(function (url) {
            return function () { return U.getJSON(url, addonMs(12000)); };
        }), 4).then(function (results) {
            var saved = U.store.get(MANIFESTS_KEY, {}) || {}, got = {};
            results.forEach(function (r, i) {
                var m = r.ok ? cleanManifest(r.value) : null;
                if (m) { got[urls[i]] = m; saved[urls[i]] = m; _refreshedUrls[urls[i]] = 1; delete _manifestProblem[urls[i]]; delete _manifestDetail[urls[i]]; }
                else {
                    _manifestProblem[urls[i]] = r.ok ? 'eklenti bildirimi değil' : U.problem(r.error);
                    _manifestDetail[urls[i]] = (!r.ok && U.problemDetail) ? U.problemDetail(r.error) : '';
                }
            });
            var keep = {};   // drop saved copies of removed addons
            getAddonUrls().forEach(function (u) { if (saved[u]) { keep[u] = saved[u]; } });
            U.store.set(MANIFESTS_KEY, keep);
            return got;
        });
    }

    // An addon's manifest as kept (its behaviorHints: a setup page), or null.
    function savedManifest(url) { return (U.store.get(MANIFESTS_KEY, {}) || {})[url] || null; }
    function loadAddons() {
        if (_loaded) { return Promise.resolve(_loaded); }
        if (_loading) { return _loading; }
        var off = offUrls(), urls = getAddonUrls().filter(function (u) { return off.indexOf(u) === -1; });   // (the ones turned off: not loaded)
        var saved = U.store.get(MANIFESTS_KEY, {}) || {};
        var force = _forceNet; _forceNet = false;
        var need = urls.filter(function (u) { return force || !saved[u]; }), rev = _rev, p;
        // The IPTV playlists aren't waited for (a big one takes a while to read): the synthetic
        // addon joins once they're read (iptvJoin), and onIptvReady's listeners redraw its rows.
        var iptvOn = _hasIptv && IPTV.isEnabled(), iptvNow = iptvOn && (!IPTV.isReady || IPTV.isReady());
        p = Promise.all([null, need.length ? fetchManifests(need) : Promise.resolve({})]).then(function (res) {
            if (_loading === p) { _loading = null; }
            if (rev !== _rev) { return loadAddons(); }   // (your addons changed meanwhile: loaded as they are now)
            var got = res[1], addons = [];
            urls.forEach(function (url) {
                var m = got[url] || saved[url];
                if (m) { addons.push({ url: url, base: baseOf(url), manifest: m }); }
            });
            // Prepend so the IPTV rows sort first on Home (reorder them in Settings >
            // Appearance > Home feeds; there's no cap on how many rows or feeds).
            if (iptvNow) { addons.unshift(IPTV.synthAddon()); }
            else if (iptvOn) { iptvJoin(addons, rev); }
            if (hasYouTube()) { addons.push(YouTube.synthAddon()); }   // (after your addons: its rows last on Home)
            if (typeof Trakt !== 'undefined' && Trakt.isConnected()) { addons.push(Trakt.synthAddon()); }   // (your Watchlist and Up next)
            _loaded = addons;
            U.mark('addons');
            var stale = urls.filter(function (u) { return !_refreshedUrls[u] && saved[u]; });
            if (stale.length) { setTimeout(function () { refreshSavedManifests(stale); }, MANIFEST_REFRESH_DELAY); }
            return addons;
        }, function (e) { if (_loading === p) { _loading = null; } throw e; });
        _loading = p;
        return p;
    }

    // The IPTV playlists, read after the addons loaded: their synthetic addon put first among them
    // (its rows sort first on Home), as if it had been there, and onIptvReady's listeners told.
    var _iptvReadyFns = [];
    function onIptvReady(fn) { _iptvReadyFns.push(fn); }
    function iptvJoin(addons, rev) {
        IPTV.load().then(function () {
            if (rev !== _rev || _loaded !== addons) { return; }   // (your addons changed meanwhile: loaded afresh, with it)
            if (!addons.some(function (a) { return a.url === 'local:iptv'; })) { addons.unshift(IPTV.synthAddon()); }
            _iptvReadyFns.forEach(function (fn) { try { fn(); } catch (e) {} });
        }, function () {});
    }
    // Background refresh of manifests that came from the TV's saved copies. Updates the
    // loaded addons in place, so anything holding them sees the new manifest.
    function refreshSavedManifests(urls) {
        urls = urls.filter(function (u) { return !_refreshedUrls[u]; });
        if (!urls.length) { return; }
        urls.forEach(function (u) { _refreshedUrls[u] = 1; });   // once per session, even if it fails
        fetchManifests(urls).then(function (got) {
            (_loaded || []).forEach(function (a) { if (got[a.url]) { a.manifest = got[a.url]; } });
        });
    }

    function iptvGetPlaylists() { return _hasIptv ? IPTV.getPlaylists() : []; }
    function iptvAddPlaylist(url) {
        var id = _hasIptv ? IPTV.addPlaylist(url) : false;
        configChanged();
        return id;
    }
    function iptvUpdatePlaylist(id, url) {
        var changed = _hasIptv ? IPTV.updatePlaylist(id, url) : false;
        configChanged();
        return changed;
    }
    function iptvRemovePlaylist(id) {
        if (_hasIptv) { IPTV.removePlaylist(id); }
        configChanged();
    }
    function iptvAddXtream(base, user, pass) {   // (as any playlist added: the addons' list made again)
        var id = _hasIptv ? IPTV.addXtream(base, user, pass) : false;
        configChanged();
        return id;
    }
    function iptvSetXtreamFormat(id, fmt) {
        var changed = _hasIptv ? IPTV.setXtreamFormat(id, fmt) : false;
        configChanged();
        return changed;
    }
    function iptvRenamePlaylist(id, name) { return _hasIptv ? IPTV.renamePlaylist(id, name) : false; }
    function iptvSetPlaylistGuide(id, url) { return _hasIptv && IPTV.setPlaylistGuide ? IPTV.setPlaylistGuide(id, url) : false; }
    function iptvSetPlaylistOff(id, off) { var ok = _hasIptv ? IPTV.setPlaylistOff(id, off) : false; configChanged(); return ok; }
    function iptvMovePlaylist(id, dir) { var ok = _hasIptv ? IPTV.movePlaylist(id, dir) : false; configChanged(); return ok; }
    function iptvLabel(id) { return _hasIptv ? IPTV.label(id) : ''; }
    function iptvLoad() { return _hasIptv ? IPTV.load() : Promise.resolve(null); }
    function iptvStatus(id) { return _hasIptv ? IPTV.status(id) : { error: 'IPTV kullanılamıyor' }; }
    // Force a re-fetch of one playlist (Settings → Reload) and rebuild the addon list.
    function iptvReload(id) {
        configChanged();
        return _hasIptv ? IPTV.reload(id) : Promise.resolve(null);
    }

    // Import a mixed, line-oriented setup list. Exact-length alphanumeric lines
    // are integration keys; M3U/M3U8 URLs are IPTV playlists; other URLs are
    // treated as Stremio addon manifests. Blank lines and comments are ignored.
    // A configuration file's lines (Settings › Import configuration file), read but not yet
    // imported: { items: [{ kind: 'addon' | 'playlist' | 'omdb' | 'tmdb' | 'mdblist', value,
    // label, have (already yours), note }], ignored }. Blank lines and # comments skipped.
    var KEY_NAMES = { omdb: 'OMDb anahtarı', tmdb: 'TMDB anahtarı', mdblist: 'MDBList anahtarı' };
    function shortLink(u) {
        var p = U.parseUrl(u);
        if (!p) { return ('' + u).slice(0, 60); }
        var path = ('' + (p.path || '')).replace(/\/manifest\.json$/i, '').replace(/\/+$/, '');
        var t = p.host + path;
        return t.length > 64 ? t.slice(0, 61) + '…' : t;
    }
    function parseSetupList(text) {
        var out = { items: [], ignored: 0 }, seen = {}, mine = getAddonUrls(), integ = getIntegrations();
        var lists = (_hasIptv && IPTV.getPlaylists) ? IPTV.getPlaylists().map(function (x) { return x.url; }) : [];
        function push(it) { var k = it.kind + ' ' + it.value; if (seen[k]) { return; } seen[k] = 1; out.items.push(it); }
        ('' + (text || '')).split(/\r?\n/).forEach(function (line) {
            var value = line.trim(), key = null;
            if (!value || value.charAt(0) === '#') { return; }
            if (/^[A-Za-z0-9]{8}$/.test(value)) { key = 'omdb'; }
            else if (/^[A-Za-z0-9]{32}$/.test(value)) { key = 'tmdb'; }
            else if (/^[A-Za-z0-9]{25}$/.test(value)) { key = 'mdblist'; }
            if (key) {
                push({ kind: key, value: value, label: KEY_NAMES[key] + '  ·  …' + value.slice(-4), have: integ[key] === value,
                    note: (integ[key] && integ[key] !== value) ? 'mevcut olanın yerini alır' : '' });
            } else if (U.isPlaylistUrl(U.parseUrl(value))) {   // …m3u / .m3u8 (a query after it too), Xtream get.php?…type=m3u_plus
                push({ kind: 'playlist', value: value, label: 'IPTV çalma listesi  ·  ' + shortLink(value), have: lists.indexOf(value) !== -1, note: '' });
            } else if (value.indexOf('://') !== -1 && normalizeManifestUrl(value)) {
                var url = normalizeManifestUrl(value);
                push({ kind: 'addon', value: url, label: 'Eklenti  ·  ' + shortLink(url), have: mine.indexOf(url) !== -1, note: '' });
            } else {
                out.ignored++;
            }
        });
        return out;
    }
    // Import the chosen lines (parseSetupList's items): what was added, as importSetupList says.
    function applySetupEntries(items) {
        var result = { addons: 0, playlists: 0, omdb: false, tmdb: false, mdblist: false, ignored: 0 };
        (items || []).forEach(function (it) {
            if (KEY_NAMES[it.kind]) { setIntegration(it.kind, it.value); result[it.kind] = true; }
            else if (it.kind === 'playlist') { if (iptvAddPlaylist(it.value)) { result.playlists++; } else { result.ignored++; } }
            else if (it.kind === 'addon') {
                var added = addAddon(it.value);
                if (added) { result.addons++; if (!addonOrigin(added)) { setAddonOrigin(added, 'config'); } } else { result.ignored++; }
            }
        });
        return result;
    }
    // Every line at once (as before the list to tick: kept for what imports without asking).
    function importSetupList(text) {
        var parsed = parseSetupList(text), r = applySetupEntries(parsed.items);
        r.ignored += parsed.ignored;
        return r;
    }

    // ---- Resource matching ----
    function resourceEntries(addon) {
        var res = (addon.manifest.resources) || [];
        var out = [];
        res.forEach(function (r) {
            if (typeof r === 'string') {
                out.push({ name: r, types: addon.manifest.types || [], idPrefixes: addon.manifest.idPrefixes || null });
            } else if (r && r.name) {
                out.push({ name: r.name, types: r.types || addon.manifest.types || [], idPrefixes: r.idPrefixes || addon.manifest.idPrefixes || null });
            }
        });
        return out;
    }

    function supports(addon, resourceName, type, id) {
        var entries = resourceEntries(addon);
        for (var i = 0; i < entries.length; i++) {
            var e = entries[i];
            if (e.name !== resourceName) { continue; }
            if (type && e.types && e.types.length && e.types.indexOf(type) === -1) { continue; }
            if (id && e.idPrefixes && e.idPrefixes.length) {
                var ok = false;
                for (var j = 0; j < e.idPrefixes.length; j++) {
                    if (id.indexOf(e.idPrefixes[j]) === 0) { ok = true; break; }
                }
                if (!ok) { continue; }
            }
            return true;
        }
        return false;
    }

    // An addon that declares this id's prefix for a resource (whatever the type), and the
    // type it serves it as (its first for that resource).
    function ownsId(addon, resourceName, id) {
        var entries = resourceEntries(addon);
        for (var i = 0; i < entries.length; i++) {
            var e = entries[i];
            if (e.name !== resourceName || !e.idPrefixes || !e.idPrefixes.length) { continue; }
            for (var j = 0; j < e.idPrefixes.length; j++) { if (id.indexOf(e.idPrefixes[j]) === 0) { return true; } }
        }
        return false;
    }
    function ownType(addon, resourceName) {
        var entries = resourceEntries(addon);
        for (var i = 0; i < entries.length; i++) { if (entries[i].name === resourceName && entries[i].types && entries[i].types.length) { return entries[i].types[0]; } }
        return '';
    }

    // ---- UI & Metadata Language (onboarding + Settings) ----
    var LANG_KEY = 'stremiok.lang', LANG_SET_KEY = 'stremiok.lang.set';
    var LANGS = [
        ['en', 'English', 'en-US'],
        ['es', 'Español', 'es-ES'],
        ['fr', 'Français', 'fr-FR'],
        ['de', 'Deutsch', 'de-DE'],
        ['tr', 'Türkçe', 'tr-TR'],
        ['ar', 'العربية', 'ar-SA']
    ];
    var UI_STRINGS = {
        tr: {
            home: 'Ana Sayfa', iptv: 'IPTV', library: 'Kitaplık', calendar: 'Takvim', local: 'Yerel',
            discover: 'Keşfet', search: 'Ara', settings: 'Ayarlar',
            movie: 'Filmler', series: 'Diziler', tv: 'IPTV', radio: 'Radyo', channel: 'Kanallar', people: 'Kişiler',
            typePrefix: 'Tür:  ', catPrefix: 'Katalog:  ', searchPh: 'Ara', personSearchPh: 'İsim ara',
            all: 'Tümü', genre: 'Tür', year: 'Yıl', clear: 'Temizle', retry: 'Tekrar dene',
            langTitle: 'Dil / Language', langSub: 'Arayüz ve metadata dili (TMDB, katalog başlıkları)',
            langPick: 'Uygulama dilini seçin', backHint: 'Geri: filtrelere dön',
            iptvUnavailable: 'IPTV modülü kullanılamıyor.',
            iptvNoPlaylist: 'Henüz IPTV listesi eklenmedi. Ayarlar → IPTV bölümünden kendi M3U veya Xtream Codes adresinizi girin.',
            iptvOpenSettings: 'IPTV Ayarlarını Aç',
            iptvLoading: 'IPTV listeniz yükleniyor…',
            iptvNoChannels: 'Henüz kanal yüklenmedi. Durumu görmek veya kendi M3U / Xtream Codes adresinizi girmek için Ayarlar → IPTV bölümünü açın.',
            iptvFavs: '★ IPTV Favorileri', iptvLive: 'Canlı TV', iptvMovies: 'IPTV Filmleri', iptvSeries: 'IPTV Dizileri', iptvSports: 'Spor', iptvRadio: 'Radyo',
            iptvSettingsSub: 'Kendi M3U veya Xtream Codes listelerinizi ekleyin (Canlı TV, film ve dizi)',
            iptvSettingsCount: ' liste · Canlı TV, film ve dizi',
            iptvContentSub: 'M3U ve Xtream Codes listeleri (Canlı TV, VOD film ve dizi)',
            iptvAll: 'Tümü', iptvSearch: 'Ara', iptvClearFilter: 'Filtreyi temizle', iptvManage: 'Listeleri yönet',
            iptvShowMore: 'Daha fazla göster', iptvEpisodes: 'bölüm', iptvNoMatches: 'Bu filtreyle eşleşen içerik bulunamadı.',
            iptvPickEpisode: 'Bölüm seçin', iptvNoPlayable: 'Bu kanal için oynatılabilir kaynak yok',
            iptvAllCats: 'Tüm Kategoriler', iptvSortDefault: 'Varsayılan', iptvSortAZ: 'A–Z', iptvSortYear: 'Yıl', iptvAllRegions: 'Tümü', iptvSort: 'Sırala',
            iptvOpenInfo: '★ Dizi Bilgileri (IMDb / TMDB / Oyuncular)', iptvMatching: 'IMDb / TMDB eşleştiriliyor…', iptvNoMetaMatch: 'Metadata eşleşmesi bulunamadı — doğrudan oynatılıyor',
            clearRecent: 'Son aramaları temizle', clearRecentConfirm: 'Tüm son aramalar silinsin mi?', clearRecentDone: 'Son aramalar temizlendi',
            iptvNoOverview: 'Açıklama ve IMDb puanı için içerik seçildiğinde otomatik eşleştirilir.',
            cwTitle: 'İzlemeye Devam Et',
            favRowTitle: '★ Favorilerim',
            favUpdatedFromPhone: '★ Favoriler telefondan güncellendi',
            favRemoved: 'Favorilerden çıkarıldı',
            favRemoveAction: 'Favorilerden çıkar',
            syncTitle: 'Veloom Eşitleme (Telefon Eşleştirme & QR)',
            syncModuleMissing: 'Eşitleme modülü yüklenemedi.',
            syncPairedPrefix: 'Eşleştirildi  ·  Cihaz: ',
            syncUnpairedHint: 'QR kod oluşturmak, bu TV için şifresiz ve özel bir ev ağı hesabı oluşturur.',
            syncCodeLabel: '6 Haneli Eşleştirme Kodu (5 dk geçerli)',
            syncCodeHint: 'Telefonda Veloom’u açın → Eşitle → QR kodu tarayın veya yukarıdaki 6 haneyi girin. Giriş gerekmez.',
            syncDevicesPrefix: 'Bağlı cihazlar',
            syncPairedWithPrefix: '✓ Eşleştirildi  ·  Bağlı: ',
            syncGenerating: 'QR ve eşleştirme kodu oluşturuluyor…',
            syncHttpFallback: 'Hazır · Tizen 2.3 HTTP uyumluluk modu (2015 TV modern TLS desteklemiyor)',
            syncWaitingPrefix: 'Telefonun QR kodu taraması veya kodu girmesi bekleniyor: ',
            syncCodeReadyPrefix: 'Eşleştirme kodu hazır: ',
            syncErrPrefix: 'Eşitleme hatası: ',
            syncRefreshBtn: 'QR ve 6 Haneli Kodu Yenile',
            syncShowBtn: 'QR ve 6 Haneli Eşleştirme Kodunu Göster',
            syncQrSub: 'Anında eşleştirmek için Veloom telefon uygulamasından (Eşitle sekmesi) tarayın',
            syncEnterBtn: 'Telefondan Gelen 6 Haneli Kodu Gir',
            syncEnterSub: 'Bu TV’yi mevcut telefon veya Mac hesabıyla eşleştirin',
            syncEntryTitle: '6 Haneli Eşleştirme Kodu',
            syncEntryHint: 'Telefon veya Mac’te görünen 6 haneli kodu girin (Veloom → Eşitle)',
            syncEnter6Err: '6 rakam girin',
            syncJoinedHousehold: 'Hesapla eşleştirildi!',
            syncInvalidCode: 'Geçersiz veya süresi dolmuş kod: ',
            syncNowBtn: 'Şimdi Eşitle',
            syncNowSub: 'Eklentileri, favorileri ve dil ayarlarını bağlı cihazlarla eşitle',
            syncDone: 'Eşitleme tamamlandı',
            syncDisconnectBtn: 'Bu TV’nin Bağlantısını Kes',
            syncDisconnectSub: 'Yerel eşitleme anahtarını siler; ayarlar ve listeler kalır',
            syncDisconnectConfirm: 'Bu TV Veloom Eşitleme bağlantısından çıkarılsın mı?',
            syncDisconnectAction: 'Bağlantıyı Kes',
            syncDeviceDefault: 'Cihaz',
            syncPhoneDefault: 'Telefon'
        },
        en: {
            home: 'Home', iptv: 'IPTV', library: 'Library', calendar: 'Calendar', local: 'Local',
            discover: 'Discover', search: 'Search', settings: 'Settings',
            movie: 'Movies', series: 'Series', tv: 'IPTV', radio: 'Radio', channel: 'Channels', people: 'People',
            typePrefix: 'Type:  ', catPrefix: 'Catalog:  ', searchPh: 'Search', personSearchPh: 'Search people',
            all: 'All', genre: 'Genre', year: 'Year', clear: 'Clear', retry: 'Try again',
            langTitle: 'Language', langSub: 'Interface and metadata language (TMDB, catalog labels)',
            langPick: 'Choose app language', backHint: 'Back: return to filters',
            iptvUnavailable: 'IPTV module unavailable.',
            iptvNoPlaylist: 'No IPTV playlist added yet. Enter your own M3U or Xtream Codes URL in Settings → IPTV.',
            iptvOpenSettings: 'Open IPTV Settings',
            iptvLoading: 'Loading your IPTV playlist…',
            iptvNoChannels: 'No channels loaded yet. Open Settings → IPTV to check status or enter your own M3U / Xtream Codes URL.',
            iptvFavs: '★ IPTV Favorites', iptvLive: 'Live TV', iptvMovies: 'IPTV Movies', iptvSeries: 'IPTV Series', iptvSports: 'Sports', iptvRadio: 'Radio',
            iptvSettingsSub: 'Add your own M3U or Xtream Codes playlists (Live TV, movies & series)',
            iptvSettingsCount: ' playlist(s) · Live TV, movies & series',
            iptvContentSub: 'M3U & Xtream Codes playlists (Live TV, VOD movies & series)',
            iptvAll: 'All', iptvSearch: 'Search', iptvClearFilter: 'Clear filter', iptvManage: 'Manage playlists',
            iptvShowMore: 'Show more', iptvEpisodes: 'eps', iptvNoMatches: 'No items match this filter.',
            iptvPickEpisode: 'Select episode', iptvNoPlayable: 'No playable source for this channel',
            iptvAllCats: 'All Categories', iptvSortDefault: 'Default', iptvSortAZ: 'A–Z', iptvSortYear: 'Year', iptvAllRegions: 'All', iptvSort: 'Sort',
            iptvOpenInfo: '★ Series Info (IMDb / TMDB / Cast)', iptvMatching: 'Matching IMDb / TMDB metadata…', iptvNoMetaMatch: 'No metadata match found — playing directly',
            clearRecent: 'Clear recent searches', clearRecentConfirm: 'Clear all recent searches?', clearRecentDone: 'Recent searches cleared',
            iptvNoOverview: 'Matches IMDb / TMDB metadata automatically when selected.',
            cwTitle: 'Continue Watching',
            favRowTitle: '★ Favorites',
            favUpdatedFromPhone: '★ Favorites synced from phone',
            favRemoved: 'Removed from favorites',
            favRemoveAction: 'Remove from favorites',
            syncTitle: 'Veloom Sync (Phone Pair & QR)',
            syncModuleMissing: 'Sync module could not be loaded.',
            syncPairedPrefix: 'Paired  ·  Device: ',
            syncUnpairedHint: 'Generating a pairing QR code automatically creates a private, password-free household for this TV.',
            syncCodeLabel: '6-Digit Pairing Code (Valid 5 min)',
            syncCodeHint: 'Open Veloom on your phone → Sync → Scan QR Code or type the 6 digits above. No login required.',
            syncDevicesPrefix: 'Connected devices',
            syncPairedWithPrefix: '✓ Paired  ·  Connected to ',
            syncGenerating: 'Generating QR & pair code…',
            syncHttpFallback: 'Ready · Tizen 2.3 HTTP compatibility mode (2015 TV lacks modern TLS)',
            syncWaitingPrefix: 'Waiting for phone to scan QR code or enter ',
            syncCodeReadyPrefix: 'Pair code ready: ',
            syncErrPrefix: 'Sync error: ',
            syncRefreshBtn: 'Refresh QR & 6-Digit Pair Code',
            syncShowBtn: 'Show QR & 6-Digit Pair Code',
            syncQrSub: 'Scan from Veloom phone app (Sync tab) to pair instantly',
            syncEnterBtn: 'Enter 6-Digit Code from Phone',
            syncEnterSub: 'Pair this TV to an existing phone or Mac household',
            syncEntryTitle: '6-Digit Pairing Code',
            syncEntryHint: 'Enter the 6-digit code shown on your phone or Mac (Veloom → Sync)',
            syncEnter6Err: 'Enter 6 digits',
            syncJoinedHousehold: 'Paired with household!',
            syncInvalidCode: 'Invalid or expired code: ',
            syncNowBtn: 'Sync Now',
            syncNowSub: 'Sync addons, favorites & language preferences with paired devices',
            syncDone: 'Sync complete',
            syncDisconnectBtn: 'Disconnect This TV',
            syncDisconnectSub: 'Clears local sync token; keeps local settings & playlists',
            syncDisconnectConfirm: 'Disconnect this TV from Veloom Sync?',
            syncDisconnectAction: 'Disconnect',
            syncDeviceDefault: 'Device',
            syncPhoneDefault: 'Phone'
        },
        de: {
            home: 'Startseite', iptv: 'IPTV', library: 'Mediathek', calendar: 'Kalender', local: 'Lokal',
            discover: 'Entdecken', search: 'Suche', settings: 'Einstellungen',
            movie: 'Filme', series: 'Serien', tv: 'IPTV', radio: 'Radio', channel: 'Kanäle', people: 'Personen',
            typePrefix: 'Typ:  ', catPrefix: 'Katalog:  ', searchPh: 'Suchen', personSearchPh: 'Person suchen',
            all: 'Alle', genre: 'Genre', year: 'Jahr', clear: 'Löschen', retry: 'Erneut versuchen',
            langTitle: 'Sprache', langSub: 'Oberflächen- und Metadatensprache (TMDB, Kataloge)',
            langPick: 'Sprache wählen', backHint: 'Zurück: zu den Filtern',
            iptvUnavailable: 'IPTV-Modul nicht verfügbar.',
            iptvNoPlaylist: 'Noch keine IPTV-Wiedergabeliste hinzugefügt. Gib deine eigene M3U- oder Xtream-Codes-URL unter Einstellungen → IPTV ein.',
            iptvOpenSettings: 'IPTV-Einstellungen öffnen',
            iptvLoading: 'IPTV-Wiedergabeliste wird geladen…',
            iptvNoChannels: 'Noch keine Kanäle geladen. Öffne Einstellungen → IPTV, um den Status zu prüfen oder deine M3U- / Xtream-Codes-URL einzugeben.',
            iptvFavs: '★ IPTV-Favoriten', iptvLive: 'Live-TV', iptvMovies: 'IPTV-Filme', iptvSeries: 'IPTV-Serien', iptvSports: 'Sport', iptvRadio: 'Radio',
            iptvSettingsSub: 'Eigene M3U- oder Xtream-Codes-Listen hinzufügen (Live-TV, Filme & Serien)',
            iptvSettingsCount: ' Liste(n) · Live-TV, Filme & Serien',
            iptvContentSub: 'M3U- & Xtream-Codes-Listen (Live-TV, VOD-Filme & Serien)',
            iptvAll: 'Alle', iptvSearch: 'Suchen', iptvClearFilter: 'Filter löschen', iptvManage: 'Listen verwalten',
            iptvShowMore: 'Mehr anzeigen', iptvEpisodes: 'Folgen', iptvNoMatches: 'Keine Treffer für diesen Filter.',
            iptvPickEpisode: 'Folge wählen', iptvNoPlayable: 'Keine abspielbare Quelle für diesen Kanal',
            iptvAllCats: 'Alle Kategorien', iptvSortDefault: 'Standard', iptvSortAZ: 'A–Z', iptvSortYear: 'Jahr', iptvAllRegions: 'Alle', iptvSort: 'Sortieren',
            iptvOpenInfo: '★ Serien-Infos (IMDb / TMDB / Besetzung)', iptvMatching: 'Suche IMDb-/TMDB-Metadaten…', iptvNoMetaMatch: 'Kein Metadaten-Treffer — spiele direkt ab',
            clearRecent: 'Letzte Suchen löschen', clearRecentConfirm: 'Alle letzten Suchen löschen?', clearRecentDone: 'Letzte Suchen gelöscht',
            iptvNoOverview: 'IMDb-/TMDB-Metadaten werden beim Auswählen automatisch abgeglichen.',
            cwTitle: 'Weiterschauen',
            favRowTitle: '★ Favoriten',
            favUpdatedFromPhone: '★ Favoriten vom Handy synchronisiert',
            favRemoved: 'Aus Favoriten entfernt',
            favRemoveAction: 'Aus Favoriten entfernen',
            syncTitle: 'Veloom Sync (Handy koppeln & QR)',
            syncModuleMissing: 'Sync-Modul konnte nicht geladen werden.',
            syncPairedPrefix: 'Gekoppelt  ·  Gerät: ',
            syncUnpairedHint: 'Ein QR-Code erstellt automatisch einen privaten, passwortfreien Haushalt für diesen TV.',
            syncCodeLabel: '6-stelliger Kopplungscode (5 Min. gültig)',
            syncCodeHint: 'Öffne Veloom auf dem Handy → Sync → QR-Code scannen oder die 6 Ziffern eingeben. Kein Login nötig.',
            syncDevicesPrefix: 'Verbundene Geräte',
            syncPairedWithPrefix: '✓ Gekoppelt  ·  Verbunden mit ',
            syncGenerating: 'QR & Kopplungscode werden erstellt…',
            syncHttpFallback: 'Bereit · Tizen 2.3 HTTP-Modus (TV von 2015 ohne modernes TLS)',
            syncWaitingPrefix: 'Warte auf Handy-Scan oder Eingabe von ',
            syncCodeReadyPrefix: 'Kopplungscode bereit: ',
            syncErrPrefix: 'Sync-Fehler: ',
            syncRefreshBtn: 'QR & 6-stelligen Code aktualisieren',
            syncShowBtn: 'QR & 6-stelligen Code anzeigen',
            syncQrSub: 'In der Veloom-App (Sync-Tab) scannen zum sofortigen Koppeln',
            syncEnterBtn: '6-stelligen Code vom Handy eingeben',
            syncEnterSub: 'Diesen TV mit einem bestehenden Handy- oder Mac-Haushalt koppeln',
            syncEntryTitle: '6-stelliger Kopplungscode',
            syncEntryHint: '6-stelligen Code vom Handy oder Mac eingeben (Veloom → Sync)',
            syncEnter6Err: '6 Ziffern eingeben',
            syncJoinedHousehold: 'Mit Haushalt gekoppelt!',
            syncInvalidCode: 'Ungültiger oder abgelaufener Code: ',
            syncNowBtn: 'Jetzt synchronisieren',
            syncNowSub: 'Addons, Favoriten & Sprache mit gekoppelten Geräten abgleichen',
            syncDone: 'Synchronisierung abgeschlossen',
            syncDisconnectBtn: 'Diesen TV trennen',
            syncDisconnectSub: 'Löscht nur das lokale Sync-Token; Einstellungen bleiben erhalten',
            syncDisconnectConfirm: 'Diesen TV von Veloom Sync trennen?',
            syncDisconnectAction: 'Trennen',
            syncDeviceDefault: 'Gerät',
            syncPhoneDefault: 'Handy'
        },
        fr: {
            home: 'Accueil', iptv: 'IPTV', library: 'Bibliothèque', calendar: 'Calendrier', local: 'Local',
            discover: 'Découvrir', search: 'Rechercher', settings: 'Paramètres',
            movie: 'Films', series: 'Séries', tv: 'IPTV', radio: 'Radio', channel: 'Chaînes', people: 'Personnes',
            typePrefix: 'Type :  ', catPrefix: 'Catalogue :  ', searchPh: 'Rechercher', personSearchPh: 'Chercher un nom',
            all: 'Tous', genre: 'Genre', year: 'Année', clear: 'Effacer', retry: 'Réessayer',
            langTitle: 'Langue', langSub: 'Langue de l’interface et des métadonnées (TMDB)',
            langPick: 'Choisissez la langue', backHint: 'Retour : filtres',
            iptvUnavailable: 'Module IPTV indisponible.',
            iptvNoPlaylist: 'Aucune liste IPTV ajoutée. Saisissez votre propre URL M3U ou Xtream Codes dans Paramètres → IPTV.',
            iptvOpenSettings: 'Ouvrir les paramètres IPTV',
            iptvLoading: 'Chargement de votre liste IPTV…',
            iptvNoChannels: 'Aucune chaîne chargée. Ouvrez Paramètres → IPTV pour vérifier l’état ou saisir votre URL M3U / Xtream Codes.',
            iptvFavs: '★ Favoris IPTV', iptvLive: 'TV en direct', iptvMovies: 'Films IPTV', iptvSeries: 'Séries IPTV', iptvSports: 'Sports', iptvRadio: 'Radio',
            iptvSettingsSub: 'Ajoutez vos propres listes M3U ou Xtream Codes (TV en direct, films et séries)',
            iptvSettingsCount: ' liste(s) · TV en direct, films et séries',
            iptvContentSub: 'Listes M3U et Xtream Codes (TV en direct, films et séries VOD)',
            iptvAll: 'Tous', iptvSearch: 'Rechercher', iptvClearFilter: 'Effacer le filtre', iptvManage: 'Gérer les listes',
            iptvShowMore: 'Afficher plus', iptvEpisodes: 'ép.', iptvNoMatches: 'Aucun élément pour ce filtre.',
            iptvPickEpisode: 'Choisir un épisode', iptvNoPlayable: 'Aucune source lisible pour cette chaîne',
            iptvAllCats: 'Toutes les catégories', iptvSortDefault: 'Défaut', iptvSortAZ: 'A–Z', iptvSortYear: 'Année', iptvAllRegions: 'Tous', iptvSort: 'Trier',
            iptvOpenInfo: '★ Infos série (IMDb / TMDB / Casting)', iptvMatching: 'Recherche IMDb / TMDB…', iptvNoMetaMatch: 'Aucune fiche trouvée — lecture directe',
            clearRecent: 'Effacer les recherches récentes', clearRecentConfirm: 'Effacer toutes les recherches récentes ?', clearRecentDone: 'Recherches récentes effacées',
            iptvNoOverview: 'Les métadonnées IMDb / TMDB sont récupérées automatiquement à la sélection.',
            cwTitle: 'Reprendre',
            favRowTitle: '★ Favoris',
            favUpdatedFromPhone: '★ Favoris synchronisés depuis le téléphone',
            favRemoved: 'Retiré des favoris',
            favRemoveAction: 'Retirer des favoris',
            syncTitle: 'Veloom Sync (Téléphone & QR)',
            syncModuleMissing: 'Module de synchronisation introuvable.',
            syncPairedPrefix: 'Associé  ·  Appareil : ',
            syncUnpairedHint: 'La création d’un QR code crée un foyer privé sans mot de passe pour cette TV.',
            syncCodeLabel: 'Code à 6 chiffres (valable 5 min)',
            syncCodeHint: 'Ouvrez Veloom sur votre téléphone → Synchro → Scannez le QR code ou saisissez les 6 chiffres. Sans compte.',
            syncDevicesPrefix: 'Appareils connectés',
            syncPairedWithPrefix: '✓ Associé  ·  Connecté à ',
            syncGenerating: 'Génération du QR et du code…',
            syncHttpFallback: 'Prêt · Mode HTTP Tizen 2.3 (TV 2015 sans TLS moderne)',
            syncWaitingPrefix: 'En attente du scan ou de la saisie de ',
            syncCodeReadyPrefix: 'Code prêt : ',
            syncErrPrefix: 'Erreur de synchro : ',
            syncRefreshBtn: 'Actualiser le QR et le code',
            syncShowBtn: 'Afficher le QR et le code à 6 chiffres',
            syncQrSub: 'Scannez depuis l’app Veloom (onglet Synchro) pour associer',
            syncEnterBtn: 'Saisir le code à 6 chiffres du téléphone',
            syncEnterSub: 'Associer cette TV à un foyer téléphone ou Mac existant',
            syncEntryTitle: 'Code à 6 chiffres',
            syncEntryHint: 'Saisissez le code affiché sur votre téléphone ou Mac (Veloom → Synchro)',
            syncEnter6Err: 'Saisissez 6 chiffres',
            syncJoinedHousehold: 'Associé au foyer !',
            syncInvalidCode: 'Code invalide ou expiré : ',
            syncNowBtn: 'Synchroniser',
            syncNowSub: 'Synchroniser addons, favoris et langue avec vos appareils',
            syncDone: 'Synchronisation terminée',
            syncDisconnectBtn: 'Déconnecter cette TV',
            syncDisconnectSub: 'Supprime le jeton local ; conserve les réglages et listes',
            syncDisconnectConfirm: 'Déconnecter cette TV de Veloom Sync ?',
            syncDisconnectAction: 'Déconnecter',
            syncDeviceDefault: 'Appareil',
            syncPhoneDefault: 'Téléphone'
        },
        es: {
            home: 'Inicio', iptv: 'IPTV', library: 'Biblioteca', calendar: 'Calendario', local: 'Local',
            discover: 'Explorar', search: 'Buscar', settings: 'Ajustes',
            movie: 'Películas', series: 'Series', tv: 'IPTV', radio: 'Radio', channel: 'Canales', people: 'Personas',
            typePrefix: 'Tipo:  ', catPrefix: 'Catálogo:  ', searchPh: 'Buscar', personSearchPh: 'Buscar persona',
            all: 'Todo', genre: 'Género', year: 'Año', clear: 'Limpiar', retry: 'Reintentar',
            langTitle: 'Idioma', langSub: 'Idioma de la interfaz y metadatos (TMDB)',
            langPick: 'Elige el idioma', backHint: 'Atrás: volver a filtros',
            iptvUnavailable: 'Módulo IPTV no disponible.',
            iptvNoPlaylist: 'Aún no hay lista IPTV. Introduce tu propia URL M3U o Xtream Codes en Ajustes → IPTV.',
            iptvOpenSettings: 'Abrir ajustes de IPTV',
            iptvLoading: 'Cargando tu lista IPTV…',
            iptvNoChannels: 'Aún no se cargaron canales. Abre Ajustes → IPTV para revisar el estado o introducir tu URL M3U / Xtream Codes.',
            iptvFavs: '★ Favoritos IPTV', iptvLive: 'TV en directo', iptvMovies: 'Películas IPTV', iptvSeries: 'Series IPTV', iptvSports: 'Deportes', iptvRadio: 'Radio',
            iptvSettingsSub: 'Añade tus propias listas M3U o Xtream Codes (TV en directo, películas y series)',
            iptvSettingsCount: ' lista(s) · TV en directo, películas y series',
            iptvContentSub: 'Listas M3U y Xtream Codes (TV en directo, películas y series VOD)',
            iptvAll: 'Todo', iptvSearch: 'Buscar', iptvClearFilter: 'Limpiar filtro', iptvManage: 'Gestionar listas',
            iptvShowMore: 'Mostrar más', iptvEpisodes: 'ep.', iptvNoMatches: 'No hay resultados para este filtro.',
            iptvPickEpisode: 'Elegir episodio', iptvNoPlayable: 'No hay fuente reproducible para este canal',
            iptvAllCats: 'Todas las categorías', iptvSortDefault: 'Defecto', iptvSortAZ: 'A–Z', iptvSortYear: 'Año', iptvAllRegions: 'Todo', iptvSort: 'Ordenar',
            iptvOpenInfo: '★ Info de la serie (IMDb / TMDB / Reparto)', iptvMatching: 'Buscando datos IMDb / TMDB…', iptvNoMetaMatch: 'Sin coincidencia — reproduciendo directo',
            clearRecent: 'Borrar búsquedas recientes', clearRecentConfirm: '¿Borrar todas las búsquedas recientes?', clearRecentDone: 'Búsquedas recientes borradas',
            iptvNoOverview: 'Los datos de IMDb / TMDB se vinculan automáticamente al seleccionar.',
            cwTitle: 'Seguir viendo',
            favRowTitle: '★ Favoritos',
            favUpdatedFromPhone: '★ Favoritos sincronizados desde el móvil',
            favRemoved: 'Eliminado de favoritos',
            favRemoveAction: 'Quitar de favoritos',
            syncTitle: 'Veloom Sync (Móvil y QR)',
            syncModuleMissing: 'No se pudo cargar el módulo de sincronización.',
            syncPairedPrefix: 'Vinculado  ·  Dispositivo: ',
            syncUnpairedHint: 'Al generar un QR se crea un hogar privado sin contraseña para esta TV.',
            syncCodeLabel: 'Código de 6 dígitos (válido 5 min)',
            syncCodeHint: 'Abre Veloom en tu móvil → Sincro → Escanea el QR o escribe los 6 dígitos. Sin inicio de sesión.',
            syncDevicesPrefix: 'Dispositivos conectados',
            syncPairedWithPrefix: '✓ Vinculado  ·  Conectado a ',
            syncGenerating: 'Generando QR y código…',
            syncHttpFallback: 'Listo · Modo HTTP Tizen 2.3 (TV 2015 sin TLS moderno)',
            syncWaitingPrefix: 'Esperando a que el móvil escanee o introduzca ',
            syncCodeReadyPrefix: 'Código listo: ',
            syncErrPrefix: 'Error de sincro: ',
            syncRefreshBtn: 'Actualizar QR y código',
            syncShowBtn: 'Mostrar QR y código de 6 dígitos',
            syncQrSub: 'Escanea desde la app Veloom (pestaña Sincro) para vincular',
            syncEnterBtn: 'Introducir código de 6 dígitos del móvil',
            syncEnterSub: 'Vincula esta TV a un hogar existente de móvil o Mac',
            syncEntryTitle: 'Código de 6 dígitos',
            syncEntryHint: 'Introduce el código mostrado en tu móvil o Mac (Veloom → Sincro)',
            syncEnter6Err: 'Introduce 6 dígitos',
            syncJoinedHousehold: '¡Vinculado al hogar!',
            syncInvalidCode: 'Código inválido o caducado: ',
            syncNowBtn: 'Sincronizar ahora',
            syncNowSub: 'Sincronizar complementos, favoritos e idioma',
            syncDone: 'Sincronización completada',
            syncDisconnectBtn: 'Desconectar esta TV',
            syncDisconnectSub: 'Borra el token local; mantiene ajustes y listas',
            syncDisconnectConfirm: '¿Desconectar esta TV de Veloom Sync?',
            syncDisconnectAction: 'Desconectar',
            syncDeviceDefault: 'Dispositivo',
            syncPhoneDefault: 'Móvil'
        },
        ar: {
            home: 'الرئيسية', iptv: 'IPTV', library: 'المكتبة', calendar: 'التقويم', local: 'محلي',
            discover: 'اكتشف', search: 'بحث', settings: 'الإعدادات',
            movie: 'أفلام', series: 'مسلسلات', tv: 'IPTV', radio: 'راديو', channel: 'القنوات', people: 'الأشخاص',
            typePrefix: 'النوع:  ', catPrefix: 'الفهرس:  ', searchPh: 'بحث', personSearchPh: 'بحث عن شخص',
            all: 'الكل', genre: 'التصنيف', year: 'السنة', clear: 'مسح', retry: 'إعادة المحاولة',
            langTitle: 'اللغة', langSub: 'لغة الواجهة والبيانات الوصفية (TMDB)',
            langPick: 'اختر لغة التطبيق', backHint: 'رجوع: العودة للفلاتر',
            iptvUnavailable: 'وحدة IPTV غير متوفرة.',
            iptvNoPlaylist: 'لم تتم إضافة قائمة IPTV بعد. أدخل رابط M3U أو Xtream Codes الخاص بك في الإعدادات ← IPTV.',
            iptvOpenSettings: 'فتح إعدادات IPTV',
            iptvLoading: 'جارٍ تحميل قائمة IPTV…',
            iptvNoChannels: 'لم يتم تحميل قنوات بعد. افتح الإعدادات ← IPTV للتحقق من الحالة أو إدخال رابط M3U / Xtream Codes الخاص بك.',
            iptvFavs: '★ مفضلات IPTV', iptvLive: 'بث مباشر', iptvMovies: 'أفلام IPTV', iptvSeries: 'مسلسلات IPTV', iptvSports: 'رياضة', iptvRadio: 'راديو',
            iptvSettingsSub: 'أضف قوائم M3U أو Xtream Codes الخاصة بك (بث مباشر وأفلام ومسلسلات)',
            iptvSettingsCount: ' قائمة · بث مباشر وأفلام ومسلسلات',
            iptvContentSub: 'قوائم M3U وXtream Codes (بث مباشر وأفلام ومسلسلات)',
            iptvAll: 'الكل', iptvSearch: 'بحث', iptvClearFilter: 'مسح التصفية', iptvManage: 'إدارة القوائم',
            iptvShowMore: 'عرض المزيد', iptvEpisodes: 'حلقة', iptvNoMatches: 'لا توجد نتائج لهذا الفلتر.',
            iptvPickEpisode: 'اختر حلقة', iptvNoPlayable: 'لا يوجد مصدر قابل للتشغيل لهذه القناة',
            iptvAllCats: 'جميع الفئات', iptvSortDefault: 'افتراضي', iptvSortAZ: 'أ–ي', iptvSortYear: 'السنة', iptvAllRegions: 'الكل', iptvSort: 'ترتيب',
            iptvOpenInfo: '★ تفاصيل المسلسل (IMDb / TMDB / الطاقم)', iptvMatching: 'جارٍ البحث في IMDb / TMDB…', iptvNoMetaMatch: 'لا توجد مطابقة — جارٍ التشغيل مباشرة',
            clearRecent: 'مسح عمليات البحث الأخيرة', clearRecentConfirm: 'هل تريد مسح جميع عمليات البحث الأخيرة؟', clearRecentDone: 'تم مسح عمليات البحث الأخيرة',
            iptvNoOverview: 'يتم جلب بيانات IMDb / TMDB تلقائيًا عند التحديد.',
            cwTitle: 'متابعة المشاهدة',
            favRowTitle: '★ المفضلة',
            favUpdatedFromPhone: '★ تم تحديث المفضلة من الهاتف',
            favRemoved: 'تمت الإزالة من المفضلة',
            favRemoveAction: 'إزالة من المفضلة',
            syncTitle: 'مزامنة Veloom (ربط الهاتف ورمز QR)',
            syncModuleMissing: 'تعذر تحميل وحدة المزامنة.',
            syncPairedPrefix: 'مقترن  ·  الجهاز: ',
            syncUnpairedHint: 'يؤدي إنشاء رمز QR تلقائيًا إلى إنشاء مجموعة أجهزة خاصة بدون كلمة مرور لهذا التلفاز.',
            syncCodeLabel: 'رمز الاقتران من 6 أرقام (صالح 5 دقائق)',
            syncCodeHint: 'افتح Veloom على هاتفك ← مزامنة ← امسح رمز QR أو أدخل الأرقام الستة أعلاه. بدون تسجيل دخول.',
            syncDevicesPrefix: 'الأجهزة المتصلة',
            syncPairedWithPrefix: '✓ تم الاقتران  ·  متصل بـ ',
            syncGenerating: 'جارٍ إنشاء رمز QR ورمز الاقتران…',
            syncHttpFallback: 'جاهز · وضع HTTP لنظام Tizen 2.3 (تلفاز 2015 بدون TLS حديث)',
            syncWaitingPrefix: 'بانتظار مسح رمز QR أو إدخال الرمز ',
            syncCodeReadyPrefix: 'رمز الاقتران جاهز: ',
            syncErrPrefix: 'خطأ في المزامنة: ',
            syncRefreshBtn: 'تحديث رمز QR والرمز السداسي',
            syncShowBtn: 'عرض رمز QR ورمز الاقتران',
            syncQrSub: 'امسح من تطبيق Veloom على الهاتف (تبويب مزامنة) للربط الفوري',
            syncEnterBtn: 'إدخال رمز من 6 أرقام من الهاتف',
            syncEnterSub: 'اربط هذا التلفاز بمجموعة هاتف أو Mac موجودة',
            syncEntryTitle: 'رمز اقتران من 6 أرقام',
            syncEntryHint: 'أدخل الرمز المكون من 6 أرقام الظاهر على هاتفك أو Mac (Veloom ← مزامنة)',
            syncEnter6Err: 'أدخل 6 أرقام',
            syncJoinedHousehold: 'تم الاقتران بنجاح!',
            syncInvalidCode: 'رمز غير صالح أو منتهي الصلاحية: ',
            syncNowBtn: 'مزامنة الآن',
            syncNowSub: 'مزامنة الإضافات والمفضلة وإعدادات اللغة مع الأجهزة المقترنة',
            syncDone: 'اكتملت المزامنة',
            syncDisconnectBtn: 'فصل هذا التلفاز',
            syncDisconnectSub: 'يمسح رمز المزامنة المحلي؛ ويحتفظ بالإعدادات والقوائم',
            syncDisconnectConfirm: 'هل تريد فصل هذا التلفاز من مزامنة Veloom؟',
            syncDisconnectAction: 'فصل',
            syncDeviceDefault: 'جهاز',
            syncPhoneDefault: 'هاتف'
        }
    };
    var CAT_LABELS = {
        tr: {
            'new': 'Yeni', 'featured': 'Öne Çıkanlar', 'popular': 'Popüler', 'top': 'En İyiler',
            'top rated': 'En Yüksek Puanlı', 'trending': 'Trendler', 'new & popular': 'Yeni ve Popüler',
            'new and popular': 'Yeni ve Popüler', 'latest': 'En Yeni', 'recently added': 'Son Eklenenler',
            'in theaters': 'Vizyonda', 'calendar': 'Takvim', 'last videos': 'Son Videolar',
            'search': 'Ara', 'year': 'Yıl', 'genre': 'Tür', 'all': 'Tümü',
            'movies': 'Filmler', 'series': 'Diziler', 'shows': 'Diziler', 'anime': 'Anime',
            'documentaries': 'Belgeseller', 'recommended': 'Önerilenler', 'this week': 'Bu Hafta',
            'imdb rating': 'IMDb Puanı', 'by year': 'Yıla Göre', 'by genre': 'Türe Göre',
            'award winners': 'Ödüllüler', 'classics': 'Klasikler', 'most popular': 'En Popüler',
            'popular movies': 'Popüler Filmler', 'popular series': 'Popüler Diziler',
            'top movies': 'En İyi Filmler', 'top series': 'En İyi Diziler',
            'new movies': 'Yeni Filmler', 'new series': 'Yeni Diziler',
            'featured movies': 'Öne Çıkan Filmler', 'featured series': 'Öne Çıkan Diziler'
        },
        de: { 'new': 'Neu', 'featured': 'Empfohlen', 'popular': 'Beliebt', 'top': 'Top', 'top rated': 'Bestbewertet', 'trending': 'Im Trend', 'new & popular': 'Neu & Beliebt', 'latest': 'Aktuell', 'year': 'Jahr', 'search': 'Suche' },
        fr: { 'new': 'Nouveautés', 'featured': 'À la une', 'popular': 'Populaires', 'top': 'Top', 'top rated': 'Mieux notés', 'trending': 'Tendances', 'new & popular': 'Nouveautés & Populaires', 'latest': 'Récents', 'year': 'Année', 'search': 'Recherche' },
        es: { 'new': 'Nuevo', 'featured': 'Destacados', 'popular': 'Populares', 'top': 'Top', 'top rated': 'Mejor valorados', 'trending': 'Tendencias', 'new & popular': 'Nuevo y Popular', 'latest': 'Recientes', 'year': 'Año', 'search': 'Buscar' },
        ar: { 'new': 'جديد', 'featured': 'مميز', 'popular': 'شائع', 'top': 'الأفضل', 'top rated': 'الأعلى تقييماً', 'trending': 'رائج', 'new & popular': 'جديد وشائع', 'latest': 'الأحدث', 'year': 'السنة', 'search': 'بحث' }
    };
    function uiLang() {
        var v = U.store.get(LANG_KEY, 'en');
        for (var i = 0; i < LANGS.length; i++) { if (LANGS[i][0] === v) { return v; } }
        return 'en';
    }
    function isLangSet() { return !!U.store.get(LANG_SET_KEY, 0); }
    function metaLang() {
        var code = uiLang();
        for (var i = 0; i < LANGS.length; i++) { if (LANGS[i][0] === code) { return LANGS[i][2]; } }
        return 'en-US';
    }
    function t(key) {
        var l = uiLang(), dict = UI_STRINGS[l] || UI_STRINGS.en;
        return (dict && dict[key]) || UI_STRINGS.en[key] || UI_STRINGS.tr[key] || key;
    }
    function trCatalogLabel(label) {
        var s = '' + (label || '');
        if (!s) { return s; }
        var l = uiLang();
        if (l === 'en') { return s; }
        var dict = CAT_LABELS[l] || {};
        var k = s.replace(/^\s+|\s+$/g, '').toLowerCase();
        if (dict[k]) { return dict[k]; }
        // Handle composite names like "Top · New" or "New Releases"
        if (l === 'tr') {
            return s.replace(/\bFeatured\b/gi, 'Öne Çıkanlar')
                .replace(/\bPopular\b/gi, 'Popüler')
                .replace(/\bTrending\b/gi, 'Trendler')
                .replace(/\bTop Rated\b/gi, 'En Yüksek Puanlı')
                .replace(/\bRecently Added\b/gi, 'Son Eklenenler')
                .replace(/\bNew Releases\b/gi, 'Yeni Çıkanlar')
                .replace(/\bNew\b/gi, 'Yeni')
                .replace(/\bLatest\b/gi, 'En Yeni')
                .replace(/\bYear\b/gi, 'Yıl');
        }
        return s;
    }
    var _tmdbSeasonCache = {}, _tmdbTvIdCache = {}, _tmdbImdbCache = {};
    function setUiLang(code) {
        var valid = 'en';
        for (var i = 0; i < LANGS.length; i++) { if (LANGS[i][0] === code) { valid = code; break; } }
        U.store.set(LANG_KEY, valid);
        U.store.set(LANG_SET_KEY, 1);
        _tmdbCache = U.lru(60);
        _tmdbSeasonCache = {};
        _tmdbTrMem = { map: {}, order: [] };
        U.store.set(TMDB_TR_KEY, _tmdbTrMem);
        if (typeof I18N !== 'undefined' && I18N.setLang) { I18N.setLang(valid); }
        return valid;
    }
    function langLabel(code) {
        code = code || uiLang();
        for (var i = 0; i < LANGS.length; i++) { if (LANGS[i][0] === code) { return LANGS[i][1]; } }
        return 'English';
    }

    // ---- Catalogs ----
    // Returns list of {addon, type, id, name} across all addons.
    var TYPE_LABELS = { movie: 'Filmler', series: 'Diziler', tv: 'IPTV', radio: 'Radyo', channel: 'Kanallar', people: 'Kişiler' };
    function prettyType(tKey) {
        if (TYPE_LABELS[tKey]) { return t(tKey); }
        return tKey ? (tKey.charAt(0).toUpperCase() + tKey.slice(1)) : '';
    }

    function supportsContent(type, id) {
        return !/^(tv|livetv|live|iptv|guide|radio|sports?|events?|youtube|channel)$/i.test(type || '') &&
            !/^(iptv:|ytk:|yt_id:)/i.test(id || '');
    }
    function listCatalogs() {
        return loadAddons().then(function (addons) {
            var cats = [];
            addons.forEach(function (addon) {
                var cs = addon.manifest.catalogs || [];
                cs.forEach(function (c) {
                    if (!c.type || !c.id || !supportsContent(c.type, c.id)) { return; }
                    var label = trCatalogLabel(c.name || c.id);
                    // Include the type so per-type catalogs sharing a name (e.g. Cinemeta's
                    // "Popular" for both movie & series) don't look like duplicates.
                    cats.push({ addon: addon, type: c.type, id: c.id, def: c, label: label,
                        name: prettyType(c.type) + ' · ' + label + '  ·  ' + (addon.manifest.name || 'Addon') });
                });
            });
            return cats;
        });
    }

    function buildCatalogUrl(addon, type, id, extra) {
        var extras = [];
        if (extra) {
            for (var k in extra) {
                if (Object.prototype.hasOwnProperty.call(extra, k) && extra[k] !== undefined && extra[k] !== '') {
                    extras.push(encodeURIComponent(k) + '=' + encodeURIComponent(extra[k]));
                }
            }
        }
        var tail = extras.length ? ('/' + extras.join('&')) : '';
        return addon.base + '/catalog/' + encodeURIComponent(type) + '/' + encodeURIComponent(id) + tail + '.json';
    }

    // A search can take an addon a while (Cinemeta's often 8 s or more): it gets longer
    // than a catalog page.
    var CATALOG_TIMEOUT_MS = 12000, SEARCH_TIMEOUT_MS = 25000;
    // Some addons answer an empty list when they fail (YouTubio does, on any error: a
    // "Nothing here" one moment, 100 videos the next). A catalog's (or a search's) first page
    // that had titles earlier this session: an empty answer or a failure is tried once more
    // after 2 s, and if that's empty too, the titles from earlier come back, marked
    // .stale = true (Discover and Search say so). Later pages are as they come.
    var _lastGood = U.lru(60), RETRY_EMPTY_MS = 2000;
    // cancel (optional, U.cancelToken): the screen asking was left — its download stopped.
    function getCatalog(cat, extra, cancel) {
        if (cat.addon && cat.addon.__local) { return (cat.addon.__impl || IPTV).catalog(cat.id, extra); }
        var first = !(extra && +extra.skip > 0);
        var key = first ? catalogKey(cat) + '|' + JSON.stringify(extra || {}) : null;
        function ask() {
            return U.getJSON(buildCatalogUrl(cat.addon, cat.type, cat.id, extra), addonMs((extra && extra.search) ? SEARCH_TIMEOUT_MS : CATALOG_TIMEOUT_MS), undefined, cancel)
                .then(function (res) {
                    return U.listOf(fromAddon(cat.addon, res, 'catalog').metas, MAX_METAS, function (m) { return !!m.id; });
                });
        }
        function earlier(e) {
            var prev = _lastGood.get(key);
            if (!prev) { if (e) { throw e; } return []; }
            var out = prev.slice(); out.stale = true;
            return out;
        }
        if (!key) { return ask(); }
        return ask().then(function (metas) {
            if (metas.length) { _lastGood.set(key, metas); return metas; }
            if (!_lastGood.get(key)) { return metas; }   // (nothing before either: really empty)
            return again();
        }, function (e) {
            if (!_lastGood.get(key)) { throw e; }
            return again(e);
        });
        function again(e0) {
            return new Promise(function (r) { setTimeout(r, RETRY_EMPTY_MS); }).then(ask).then(function (m2) {
                if (m2.length) { _lastGood.set(key, m2); return m2; }
                return earlier(null);
            }, function () { return earlier(e0 || null); });
        }
    }

    // ---- Feed lists: order + show / hide, as the user sets them ----
    // Home feeds (the Home rows: every catalog) and search sources (the Search rows:
    // every catalog that can search) each keep their own { order: [keys], hidden: [keys] }.
    // Anything new (an addon added later) goes after the ordered ones, in addon order, but for a
    // catalog that asks to come first (def._first: IPTV's Favorites) until you place it.
    var FEEDS_KEY = 'stremiok.feeds', SEARCH_FEEDS_KEY = 'stremiok.searchfeeds';
    function catalogKey(cat) {
        var aid = (cat.addon.manifest && cat.addon.manifest.id) || cat.addon.url;
        return cat.type + '|' + cat.id + '|' + aid;
    }
    // list(): all items (promise); keyOf(item): its key
    function feedList(storeKey, list, keyOf) {
        function cfg() { var f = U.store.get(storeKey, {}) || {}; return { order: f.order || [], hidden: f.hidden || [] }; }
        function sort(items) {
            var pos = {};
            cfg().order.forEach(function (k, i) { pos[k] = i; });
            return items.map(function (c, i) { return { c: c, i: i, k: keyOf(c) }; }).sort(function (a, b) {
                var pa = (pos[a.k] !== undefined) ? pos[a.k] : (a.c && a.c.def && a.c.def._first) ? -1 : (100000 + a.i);
                var pb = (pos[b.k] !== undefined) ? pos[b.k] : (b.c && b.c.def && b.c.def._first) ? -1 : (100000 + b.i);
                return pa - pb;
            }).map(function (x) { return x.c; });
        }
        function isHidden(key) { return cfg().hidden.indexOf(key) !== -1; }
        return {
            ordered: function () { return list().then(sort); },
            visible: function () { return list().then(function (items) { return sort(items).filter(function (c) { return !isHidden(keyOf(c)); }); }); },
            move: function (key, dir) {
                return list().then(function (items) {
                    var ordered = sort(items).map(keyOf);
                    if (!U.moveIn(ordered, ordered.indexOf(key), dir)) { return; }
                    var c = cfg(); c.order = ordered; U.store.set(storeKey, c);
                });
            },
            toggle: function (key) {
                var c = cfg(), h = {};
                c.hidden.forEach(function (k) { h[k] = 1; });
                if (h[key]) { delete h[key]; } else { h[key] = 1; }
                c.hidden = Object.keys(h);
                U.store.set(storeKey, c);
            },
            isHidden: isHidden
        };
    }
    // Home feeds: every catalog but those that only answer a search (they have nothing to
    // show as a row: YouTube's Videos / Channels, an addon's "Search" catalogs).
    function searchOnly(c) {
        var def = c.def || {};
        return (def.extra || []).some(function (e) { return e && e.name === 'search' && e.isRequired; }) || (def.extraRequired || []).indexOf('search') !== -1;
    }
    // Catalogs Home leaves to Discover (and Search): anime (AIOMetadata's "anime" type, movies
    // and series mixed, which no Home tab fits; it used to land in IPTV's).
    function discoverOnly(c) { return /^anime$/i.test(c.type || ''); }
    var homeFeeds = feedList(FEEDS_KEY, function () { return listCatalogs().then(function (cats) { return cats.filter(function (c) { return !searchOnly(c) && !discoverOnly(c); }); }); }, catalogKey);

    // Feed sources (the Addons list at the bottom of Settings > Playback > Source ranking):
    // the addons that provide sources to play (Torrentio, AIOStreams, …; not IPTV, whose
    // channels carry their own). One turned off isn't asked; they're asked in this order, and
    // it's the "Feed sources order" criterion (sources carry s._addonRank, and s._addonPos,
    // their place in their addon's list, for "Each addon's own order").
    var SOURCE_FEEDS_KEY = 'stremiok.sourcefeeds';
    function addonKey(a) { return (a.manifest && a.manifest.id) || a.url; }
    function streamAddons() {
        return loadAddons().then(function (addons) {
            return addons.filter(function (a) { return !a.__local && supports(a, 'stream'); }).map(function (a) {
                return { key: addonKey(a), name: (a.manifest && a.manifest.name) || a.url, addon: a };
            });
        });
    }
    var sourceFeeds = feedList(SOURCE_FEEDS_KEY, streamAddons, function (x) { return x.key; });
    // Whether any addon you have provides sources (true while the addons aren't loaded yet)
    function hasStreamAddons() { return !_loaded || _loaded.some(function (a) { return !a.__local && supports(a, 'stream'); }); }
    function sourcesChanged() { _streamCache = {}; _streamOrder = []; }   // (cached lists came from the old set)

    // ---- Source ranking (Settings > Source ranking) ----
    // How sources are ordered, each criterion movable and switchable (resolution too: first,
    // it groups the list by resolution); ties end in the order the addons gave them. And
    // whether sources played before go first. Stored as { order: [keys], off: [keys], played }.
    var RANKING_KEY = 'stremiok.ranking';
    var RANK_CRITERIA = [
        ['opt', 'Optimize (yüksek eş, düşük GB, x264)', 'yüksek gönderen sayısı, düşük dosya boyutu ve x264 kodek öncelikli en verimli kaynakları en üste alır'],
        ['res', 'Çözünürlük (yüksekten düşüğe)', '4K, 1440p, 1080p, 720p, SD, ardından bilinmeyen; en üstte kaynaklar çözünürlüğe göre gruplanır'],
        ['uncached', 'Önbelleğe alınmamış olanlar sonda', 'eklentinin debrid servisinizde henüz önbelleğe alınmadığını belirttiği kaynaklar (hemen başlayamaz)'],
        ['health', 'Torrent erişilebilirliği', 'bildirilen seed sayıları ve bu TV’deki son başarılı başlatmalar; son başarısız olanlar alta iner. Ek ağ testi yapılmaz; sayılar garanti değildir'],
        ['kind', 'Yayın türü', 'remux > Blu-ray > web > bilinmeyen > TV rip, CAM rip çok aşağıda'],
        ['hdr', 'HDR, SDR’den önce', 'Önce HDR10 / HDR10+ / Dolby Vision'],
        ['addon', 'Kaynak eklenti sırası', 'eklentilerinizin sırası (bu sayfanın altında)'],
        ['within', 'Her eklentinin kendi sırası', 'eklentinin kaynaklarını listeleme sırası (birinci, ikinci…); Kaynak eklenti sırasından hemen sonra: her eklentinin verdiği sıra'],
        ['cached', 'Önbellekte olanlar bilinmeyenden önce', 'eklentinin önbellekte olduğunu belirttiği kaynaklar işaretsiz olanlardan önde']
    ];
    var RANK_OFF_DEFAULT = ['cached'];
    function getRanking() {
        var r = U.store.get(RANKING_KEY, null) || {}, known = {}, order = [];
        RANK_CRITERIA.forEach(function (c) { known[c[0]] = c; });
        (r.order || []).forEach(function (k) { if (known[k] && order.indexOf(k) === -1) { order.push(k); } });
        // one missing from a saved order goes where it is by default (Resolution: first)
        RANK_CRITERIA.forEach(function (c, i) { if (order.indexOf(c[0]) === -1) { order.splice(Math.min(i, order.length), 0, c[0]); } });
        var off = r.off || RANK_OFF_DEFAULT;
        return { played: r.played !== false, criteria: order.map(function (k) {
            return { key: k, name: known[k][1], sub: known[k][2], on: off.indexOf(k) === -1 };
        }) };
    }
    function saveRanking(g) {
        U.store.set(RANKING_KEY, { played: g.played, order: g.criteria.map(function (c) { return c.key; }),
            off: g.criteria.filter(function (c) { return !c.on; }).map(function (c) { return c.key; }) });
    }
    function moveRanking(key, dir) {
        var g = getRanking(), i = -1;
        g.criteria.forEach(function (c, n) { if (c.key === key) { i = n; } });
        if (!U.moveIn(g.criteria, i, dir)) { return; }
        saveRanking(g);
    }
    function toggleRanking(key) {
        var g = getRanking();
        g.criteria.forEach(function (c) { if (c.key === key) { c.on = !c.on; } });
        saveRanking(g);
    }
    function setPlayedFirst(on) { var g = getRanking(); g.played = !!on; saveRanking(g); }
    function resetRanking() { U.store.remove(RANKING_KEY); }

    function listCatalogsOrdered() { return homeFeeds.ordered(); }   // (Settings > Appearance > Home feeds)
    function catalogsForHome() { return homeFeeds.visible(); }      // ordered + shown (the Home rows)
    function moveFeed(key, dir) { return homeFeeds.move(key, dir); }
    function toggleFeed(key) { homeFeeds.toggle(key); }
    function isFeedHidden(key) { return homeFeeds.isHidden(key); }

    // ---- Meta ----
    // Session cache so Detail -> Back -> same title doesn't re-download the meta
    // (series metas carry every episode). Bounded; oldest entry is evicted first.
    var META_CACHE_MAX = 20;
    var _metaCache = {}, _metaOrder = [];
    function cacheMeta(key, meta) {
        if (meta && meta.noCache) { return; }   // addon asks for fresh data every time (e.g. a Downloads list)
        if (!_metaCache[key]) {
            _metaOrder.push(key);
            if (_metaOrder.length > META_CACHE_MAX) { delete _metaCache[_metaOrder.shift()]; }
        }
        _metaCache[key] = meta;
    }
    function resetMetaCache() { _metaCache = {}; _metaOrder = []; }

    // An episode listed more than once (an addon describing a show from your files: one
    // entry per file) is kept once, where it's first listed: the entry that looks most like
    // an episode (its id the show's own "<show>:<season>:<episode>", a real title rather than
    // a file name, a date, a picture). Entries without a season and episode are all kept.
    var FILE_NAME = /\.(mkv|mp4|avi|m4v|mov|wmv|ts|webm|flv)$/i;
    function oneEach(videos, showId) {
        function score(v) {
            var t = '' + (v.title || v.name || '');
            return (('' + v.id).indexOf(showId + ':') === 0 ? 8 : 0) + (t && !FILE_NAME.test(t) ? 4 : 0) + (v.released ? 2 : 0) + (v.thumbnail ? 1 : 0);
        }
        var at = {}, out = [];
        videos.forEach(function (v) {
            var sn = v && +v.season, ep = v && +v.episode;
            if (!v || !isFinite(sn) || !isFinite(ep) || v.season == null || v.episode == null) { out.push(v); return; }
            var k = sn + ':' + ep;
            if (at[k] === undefined) { at[k] = out.length; out.push(v); return; }
            if (score(v) > score(out[at[k]])) { out[at[k]] = v; }
        });
        return out.filter(Boolean);
    }

    // An addon's error sent as a title's details (AIOStreams: "aiostreamserror.…", its name
    // "[❌] <the addon that failed>", the error as its description; AIOMetadata: "aiom.error.…"):
    // not the title, so the next addon is asked.
    function isErrorMeta(m) { return /^(aiostreamserror\.|aiom\.error\.)/.test('' + (m && m.id)); }
    function getMeta(type, id, cancel) {
        if (/^iptv:/.test(id)) {
            return IPTV.meta(id).then(function (m) {
                if (!m) { throw new Error('IPTV kanalı bulunamadı'); }
                return m;
            });
        }
        if (!supportsContent(type, id)) { return Promise.reject(new Error('Bu içerik türü kullanılamıyor')); }
        if (/^ytk:/.test(id) && typeof YouTube !== 'undefined') {
            return YouTube.meta(id).then(function (m) { if (!m) { throw new Error('YouTube’da bulunamadı'); } return m; });
        }
        var ck = type + ':' + id;
        if (_metaCache[ck]) { return Promise.resolve(_metaCache[ck]); }
        return loadAddons().then(function (addons) {
            var providers = addons.filter(function (a) { return supports(a, 'meta', type, id); });
            var asType = {};   // addon url -> the type it's asked for, when not `type`
            // No addon for this type: one whose ids are these, asked as its own type. (A
            // YouTube channel StremioK shows as a series is "YouTube" to YouTubio: its
            // Continue Watching entries come back as series.)
            if (!providers.length && id) {
                providers = addons.filter(function (a) { return !a.__local && ownsId(a, 'meta', id); });
                providers.forEach(function (a) { asType[a.url] = ownType(a, 'meta'); });
            }
            if (!providers.length) { return Promise.reject(new Error(type + ' için meta eklentisi yok')); }
            var i = 0;
            function tryNext() {
                if (i >= providers.length) { return Promise.reject(new Error('Meta bulunamadı')); }
                var a = providers[i++];
                var url = a.base + '/meta/' + encodeURIComponent(asType[a.url] || type) + '/' + encodeURIComponent(id) + '.json';
                return U.getJSON(url, addonMs(12000), META_MAX, cancel).then(function (res) {
                    var meta = fromAddon(a, res, 'title details').meta;
                    if (meta && typeof meta === 'object' && isErrorMeta(meta)) {
                        U.log('addon', ((a.manifest && a.manifest.name) || 'An addon') + ' sent an error instead of details for ' + id + ': ' +
                            String(meta.name || '').slice(0, 80) + (meta.description ? ' (' + String(meta.description).slice(0, 120) + ')' : ''));
                        return tryNext();
                    }
                    if (meta && typeof meta === 'object') {
                        if (meta.videos !== undefined) { meta.videos = oneEach(U.listOf(meta.videos, MAX_EPISODES), meta.id || id); }
                        meta._from = (a.manifest && a.manifest.name) || '';   // (the title page says which addon described it)
                        if (type === 'series' && typeof Trakt !== 'undefined' && Trakt.noteEpisodes) { Trakt.noteEpisodes(meta); }   // (episodes' TheTVDB numbers, for shows Trakt numbers otherwise)
                        cacheMeta(ck, meta); return meta;
                    }
                    return tryNext();
                }, function (e) { if (e && e.cancelled) { throw e; } return tryNext(); });
            }
            return tryNext();
        });
    }

    // ---- Streams ----
    // Aggregates stream lists from every addon that supports the (type,id).
    //   onUpdate(list, pending): optional, called as each addon answers with everything
    //     received so far (in addon order) and how many addons are still loading, so a
    //     slow addon doesn't hold up the sources that already arrived.
    //   force: skip the short-lived cache (Re-scan).
    // Results are kept for a few minutes, and a request already in flight is shared, so
    // opening a title twice, or asking for the next episode early, costs no extra requests.
    var STREAM_TTL = 10 * 60 * 1000, STREAM_CACHE_MAX = 30, RETRY_EMPTY_STREAMS_MS = 3000;
    // AIOStreams answers some things as pretend sources: why it has none for you ("Removal
    // Reasons", "Digital Release Filter") and its errors (streamData.type statistic / error).
    // They're not listed as sources; a "No sources found" page shows them (streamNotes).
    function isNotice(s) { var t = s && s.streamData && s.streamData.type; return t === 'statistic' || t === 'error'; }
    var _streamNotes = U.lru(30);
    function streamNotes(type, id) { return _streamNotes.get(type + ':' + id) || []; }
    var _streamCache = {}, _streamOrder = [];
    function getStreams(type, id, onUpdate, force) {
        if (/^iptv:/.test(id)) {
            return IPTV.streams(id).then(function (l) { if (onUpdate) { onUpdate(l, 0); } return l; });
        }
        if (!supportsContent(type, id)) { if (onUpdate) { onUpdate([], 0); } return Promise.resolve([]); }
        if (/^ytk:/.test(id) && typeof YouTube !== 'undefined') {
            return YouTube.streams(id).then(function (l) { l = l.map(youTubeSource); l.forEach(function (s) { s._addon = 'YouTube'; }); if (onUpdate) { onUpdate(l, 0); } return l; });
        }
        var key = type + ':' + id, e = _streamCache[key];
        if (e && !force && (e.pending > 0 || Date.now() - e.at < STREAM_TTL)) {
            syncLocal(e, type, id);   // (the addons' answers kept; the USB drive's matches as they are now)
            if (onUpdate) {
                if (!e.done) { e.listeners.push(onUpdate); }   // (still loading: told as each addon answers)
                if (e.started) { onUpdate(e.list, e.pending); }   // (done: told once, now, and not kept)
            }
            return e.promise.then(function () { syncLocal(e, type, id); return e.list; });
        }
        if (!_streamCache[key]) {
            _streamOrder.push(key);
            if (_streamOrder.length > STREAM_CACHE_MAX) { delete _streamCache[_streamOrder.shift()]; }
        }
        e = _streamCache[key] = { list: [], pending: 1, at: 0, listeners: onUpdate ? [onUpdate] : [], started: false };
        // the files on a USB drive matched to this movie / episode: first, as soon as asked (its
        // saved index read first when nothing has read the drive since launch: localReady)
        var local = localFor(type, id);
        function notify() {
            for (var i = 0; i < e.listeners.length; i++) { try { e.listeners[i](e.list, e.pending); } catch (x) {} }
        }
        e.promise = localReady().then(function () { local = localFor(type, id); return sourceFeeds.visible(); }).then(function (feeds) {   // (your order; the ones turned off left out)
            var providers = feeds.map(function (f) { return f.addon; }).filter(function (a) { return supports(a, 'stream', type, id); });
            var slots = providers.map(function () { return []; }), okCount = 0, notes = [];
            e.started = true;
            e.list = local.slice();
            function ask() {   // one round: every source addon, 4 at a time
                okCount = 0;
                e.pending = providers.length;
                notes = [];
                notify();
                return U.settleAll(providers.map(function (a, i) {
                    return function () {
                        var url = a.base + '/stream/' + encodeURIComponent(type) + '/' + encodeURIComponent(id) + '.json';
                        return U.getJSON(url, addonMs(15000)).then(function (res) {
                            var arr = U.listOf(fromAddon(a, res, 'sources').streams, MAX_STREAMS).filter(function (s) { return !isRemovedSource(s); }), said = notes.length;
                            arr = arr.filter(function (s) {   // (an addon's notices: what it removed and why, its errors; not sources)
                                if (!isNotice(s)) { return true; }
                                notes.push({ addon: a.manifest.name || 'Addon', title: ('' + (s.name || '')).replace(/\s+/g, ' ').trim().slice(0, 120),
                                    text: ('' + (s.description || s.title || '')).split('\n').map(function (l) { return l.trim(); }).filter(Boolean).join('   ·   ').slice(0, 400) });
                                return false;
                            });
                            arr.forEach(function (s, n) {
                                s._torrentAllowLocal = !!a.__local || U.urlIsPrivate(a.base || a.url);
                                s._addon = a.manifest.name || 'Addon'; s._addonRank = i; s._addonPos = n;
                                // (a source that needs its own player settings: its User-Agent and Referer, as an IPTV channel's)
                                var ph = s.behaviorHints && s.behaviorHints.proxyHeaders, h = ph && ph.request ? U.sanitizeHeaders(ph.request) : null;
                                if (h) { s._headers = h; }
                            });
                            slots[i] = arr; okCount++;
                            if (!arr.length && notes.length === said) { note(a, i, 'bunun için kaynak yok'); }   // (its notices say why, when it sent any)
                        }).then(function () { done(); }, function (err) {
                            // (no answer in time: what you played from it before, marked so — see keptSources)
                            if (isTimeout(err) && !slots[i].length) { slots[i] = keptSources(type, id, a, i); }
                            note(a, i, whyNone(err));
                            done(); throw err;
                        });
                    };
                }), 4);
            }
            // Why an addon gave nothing ("No sources found" shows it), in your addon order
            function note(a, i, why) { notes.push({ addon: a.manifest.name || 'Addon', title: why, text: '', rank: i }); }
            function done() {
                e.pending--;
                e.list = local.concat([].concat.apply([], slots));
                notes.sort(function (x, y) { return (x.rank === undefined ? -1 : x.rank) - (y.rank === undefined ? -1 : y.rank); });
                _streamNotes.set(key, notes.slice(0, 10));
                notify();
            }
            // Addons that gather from others (AIOStreams…) can answer nothing while those are
            // slow, and have it a moment later; or take longer than we wait the first time, and
            // keep gathering after it, with it ready the next time: with nothing from anyone
            // (empty answers, or none in time), asked once more.
            function fresh() { return e.list.filter(function (s) { return !s._earlier; }).length; }   // (not the kept ones)
            return ask().then(function (results) {
                var late = !okCount && (results || []).some(function (r) { return r && !r.ok && isTimeout(r.error); });
                if (!providers.length || fresh() > local.length || (!okCount && !late)) { return null; }
                e.pending = providers.length; notify();   // (still loading, not "No sources found", meanwhile)
                return new Promise(function (r) { setTimeout(r, RETRY_EMPTY_STREAMS_MS); }).then(ask);
            }).then(function () {
                e.at = Date.now();
                e.done = true; e.listeners = [];   // (nothing more to tell: none kept)
                // Nothing (no answer, or no sources): not kept, so opening it again asks again.
                if (providers.length && (!okCount || fresh() <= local.length) && _streamCache[key] === e) { delete _streamCache[key]; }
                return e.list;
            });
        }, function (err) {
            if (_streamCache[key] === e) { delete _streamCache[key]; }
            throw err;
        });
        return e.promise;
    }

    function isTimeout(err) { return /^Timeout/.test((err && err.message) || ''); }
    // Why an addon's sources didn't come, in a few words (its link, and any token in it, left out):
    // "refused (HTTP 429 · rate_limited)", "didn't answer in time", "couldn't be reached"…
    function whyNone(err) {
        var m = String((err && err.message) || ''), h = /^HTTP (\d{3}) for \S+(?::\s+(.+))?$/.exec(m);   // (its message after ": ", not the link's "://")
        if (h) { return 'reddedildi (HTTP ' + h[1] + (h[2] ? ' · ' + h[2].replace(/https?:\/\/\S+/g, '…').slice(0, 80) : '') + ')'; }
        if (isTimeout(err)) { return 'zamanında yanıt vermedi'; }
        if (/^Network error/.test(m)) { return 'ulaşılamadı'; }
        if (/^Too large/.test(m)) { return 'çok fazla veri gönderdi (' + (/\(([^)]+)\)/.exec(m) || ['', 'çok büyük'])[1] + ')'; }
        return 'başarısız (' + m.replace(/https?:\/\/\S+/g, '…').slice(0, 80) + ')';
    }

    // The debrid service a source comes through, from its tag ("[TB⚡]", "[RD+]"): { tag, name } or null.
    var DEBRIDS = { TB: 'TorBox', RD: 'Real-Debrid', AD: 'AllDebrid', PM: 'Premiumize', DL: 'Debrid-Link', ED: 'EasyDebrid', OC: 'Offcloud', PP: 'PikPak' };
    function debridOf(st) {
        var m = /\[(TB|RD|AD|PM|DL|ED|OC|PP)\b/i.exec(st ? ('' + (st.name || '')) + ' ' + ('' + (st.title || '')) : '');
        return m ? { tag: m[1].toUpperCase(), name: DEBRIDS[m[1].toUpperCase()] } : null;
    }

    // A title's matches on a USB drive (js/local.js): the drive's saved index read first when a
    // drive is plugged in and nothing has read it since launch (LOCAL_WAIT_MS at most: the
    // addons aren't held up for long); a kept list given the matches as they are now.
    var LOCAL_WAIT_MS = 3000;
    function localFor(type, id) { return (typeof LocalMedia !== 'undefined' && LocalMedia.streamsFor) ? LocalMedia.streamsFor(type, id) : []; }
    function isLocal(s) { return (typeof LocalMedia !== 'undefined' && LocalMedia.isLocalStream) ? LocalMedia.isLocalStream(s) : !!(s && s._local); }
    function syncLocal(e, type, id) { e.list = localFor(type, id).concat(e.list.filter(function (s) { return !isLocal(s); })); }
    function localReady() {
        if (typeof LocalMedia === 'undefined' || !LocalMedia.ensure || !LocalMedia.present || !LocalMedia.present() || !LocalMedia.isRead || LocalMedia.isRead()) { return Promise.resolve(); }
        return new Promise(function (resolve) {
            var t = setTimeout(resolve, LOCAL_WAIT_MS);
            LocalMedia.ensure().then(function () { clearTimeout(t); resolve(); }, function () { clearTimeout(t); resolve(); });
        });
    }

    // ---- Sources you played, kept (per movie / episode) ----
    // A source that played (not privately) is kept as the addon sent it: the last KEPT_PER for
    // each movie or episode, KEPT_TITLES in all. When that addon doesn't answer in time, they're
    // listed anyway, marked _earlier (when you played it): not asked fresh, and a link given a
    // while ago may not play any more. One that fails to play is dropped.
    var KEPT_KEY = 'stremiok.keptsrc', KEPT_PER = 3, KEPT_TITLES = 150;
    var KEPT_SKIP = ['_addonRank', '_addonPos', '_also', '_earlier', '_dupes'];
    function keptAll() { var k = U.store.get(KEPT_KEY, {}); return (k && typeof k === 'object' && !Array.isArray(k)) ? k : {}; }
    function sourceId(st) { if (/^[a-f0-9]{40}$/i.test(st.infoHash || '')) { return 'h|' + st.infoHash.toLowerCase() + '|' + (st.fileIdx == null ? '' : st.fileIdx); } var bh = st.behaviorHints || {}; return (bh.filename && bh.videoSize) ? 'f|' + ('' + bh.filename).toLowerCase() + '|' + bh.videoSize : 'u|' + st.url; }
    function keepSource(type, id, st) {
        if (!st || typeof st.url !== 'string' || !/^https?:\/\//i.test(st.url) || st._localFile || !st._addon) { return; }
        var copy = {};
        Object.keys(st).forEach(function (k) { if (KEPT_SKIP.indexOf(k) === -1) { copy[k] = st[k]; } });
        var all = keptAll(), key = type + ':' + id, sid = sourceId(st);
        var list = (Array.isArray(all[key]) ? all[key] : []).filter(function (x) { return x && x.st && sourceId(x.st) !== sid; });
        list.unshift({ at: Date.now(), st: copy });
        all[key] = list.slice(0, KEPT_PER);
        var keys = Object.keys(all);
        if (keys.length > KEPT_TITLES) {
            keys.sort(function (a, b) { return ((all[a][0] || {}).at || 0) - ((all[b][0] || {}).at || 0); });
            keys.slice(0, keys.length - KEPT_TITLES).forEach(function (k) { delete all[k]; });
        }
        U.store.set(KEPT_KEY, all);
    }
    function forgetSource(type, id, st) {
        var all = keptAll(), key = type + ':' + id;
        if (!st || !Array.isArray(all[key])) { return; }
        var sid = sourceId(st);
        all[key] = all[key].filter(function (x) { return x && x.st && sourceId(x.st) !== sid; });
        if (!all[key].length) { delete all[key]; }
        U.store.set(KEPT_KEY, all);
    }
    function keptSources(type, id, addon, rank) {
        var name = (addon && addon.manifest && addon.manifest.name) || 'Addon', list = keptAll()[type + ':' + id];
        return (Array.isArray(list) ? list : []).filter(function (x) { return x && x.st && x.st._addon === name; }).map(function (x, n) {
            var s = {};
            Object.keys(x.st).forEach(function (k) { s[k] = x.st[k]; });
            s._earlier = x.at || 1; s._addonRank = rank; s._addonPos = n;
            return s;
        });
    }

    // Warm the cache for a title's sources without waiting on them (e.g. the next episode).
    function prefetchStreams(type, id) { getStreams(type, id).then(null, function () {}); }

    // One entry per actual file. The same release is often offered by several addons
    // (e.g. Torrentio and MediaFusion both resolving it through Real-Debrid); keep the
    // first and note where else it's available (s._also). Matched by file name + size,
    // else torrent hash + file, else URL.
    function streamKey(s) {
        var bh = s.behaviorHints || {};
        if (bh.filename && bh.videoSize) { return 'f|' + ('' + bh.filename).toLowerCase() + '|' + bh.videoSize; }
        if (s.infoHash) { return 'h|' + ('' + s.infoHash).toLowerCase() + '|' + (s.fileIdx || 0); }
        if (s.url) { return 'u|' + s.url; }
        return null;
    }
    function dedupeStreams(list) {
        var seen = {}, out = [];   // (keys prefixed: f| h| u|, never an object's own names)
        (list || []).forEach(function (s) {
            var k = streamKey(s);
            var first = k ? seen[k] : null;
            if (!first) { if (k) { seen[k] = s; } out.push(s); return; }
            if (s._addon && s._addon !== first._addon) {
                // don't mutate the cached stream object: annotate a copy
                if (!Object.prototype.hasOwnProperty.call(first, '_also')) {
                    var copy = {}; for (var p in first) { if (Object.prototype.hasOwnProperty.call(first, p)) { copy[p] = first[p]; } }
                    copy._also = [];
                    out[out.indexOf(first)] = copy; seen[k] = copy; first = copy;
                }
                if (first._also.indexOf(s._addon) === -1) { first._also.push(s._addon); }
            }
        });
        return out;
    }

    // ---- Subtitles ----
    // Aggregates subtitle tracks from every addon that supports (type,id).
    // extra (a file on a USB drive): { videoHash, videoSize, filename }, as Stremio sends them,
    // so OpenSubtitles can put the ones made for that exact file first.
    function getSubtitles(type, id, extra) {
        var args = [];
        if (extra) {
            if (extra.videoHash && /^[0-9a-f]{16}$/.test(extra.videoHash)) { args.push('videoHash=' + extra.videoHash); }
            if (extra.videoSize > 0) { args.push('videoSize=' + Math.floor(extra.videoSize)); }
            if (extra.filename) { args.push('filename=' + encodeURIComponent(('' + extra.filename).slice(0, 200))); }
        }
        return loadAddons().then(function (addons) {
            var providers = addons.filter(function (a) { return supports(a, 'subtitles', type, id); });
            var tasks = providers.map(function (a) {
                return function () {
                    var url = a.base + '/subtitles/' + encodeURIComponent(type) + '/' + encodeURIComponent(id) + (args.length ? '/' + args.join('&') : '') + '.json';
                    return U.getJSON(url, addonMs(12000)).then(function (res) {
                        var arr = U.listOf(fromAddon(a, res, 'subtitles').subtitles, MAX_SUBTITLES);
                        arr.forEach(function (s) { s._addon = a.manifest.name || 'Addon'; });
                        return arr;
                    });
                };
            });
            return U.settleAll(tasks, 4).then(function (results) {
                var seen = {}, out = [];
                results.forEach(function (r) {
                    if (!r.ok) { return; }
                    r.value.forEach(function (s) {
                        if (!s || !s.url || seen[s.url]) { return; }
                        seen[s.url] = 1;
                        out.push(s);
                    });
                });
                out.sort(function (a, b) { return ('' + (a.lang || '')).localeCompare('' + (b.lang || '')); });
                return out;
            });
        });
    }

    // ---- TMDB / MDBList (uses keys from Integrations) ----
    var TMDB_IMG = 'https://image.tmdb.org/t/p/';
    // Session caches of TMDB / OMDb / MDBList answers: bounded, and failures aren't kept
    // (a network hiccup doesn't blank Cast & more or the ratings until the app restarts).
    var _tmdbCache = U.lru(60), _omdbCache = U.lru(60), _mdbCache = U.lru(100);

    function tmdbKey() { return getIntegrations().tmdb; }
    function tmdbImg(path, size) { return path ? (TMDB_IMG + (size || 'w300') + path) : ''; }

    function tmdbValidate(key) {
        if (!key) { return Promise.resolve(false); }
        return U.getJSON('https://api.themoviedb.org/3/configuration?api_key=' + encodeURIComponent(key), 8000)
            .then(function () { return true; }, function () { return false; });
    }
    function mdblistValidate(key) {
        if (!key) { return Promise.resolve(false); }
        return U.getJSON('https://api.mdblist.com/user?apikey=' + encodeURIComponent(key), 8000)
            .then(function (r) { return !!(r && !r.error); }, function () { return false; });
    }

    var GENRE_TR = {
        'action': 'Aksiyon', 'adventure': 'Macera', 'animation': 'Animasyon', 'biography': 'Biyografi',
        'comedy': 'Komedi', 'crime': 'Suç', 'documentary': 'Belgesel', 'drama': 'Dram',
        'family': 'Aile', 'fantasy': 'Fantastik', 'film-noir': 'Kara Film', 'game-show': 'Yarışma',
        'history': 'Tarih', 'horror': 'Korku', 'music': 'Müzik', 'musical': 'Müzikal',
        'mystery': 'Gizem', 'news': 'Haber', 'reality-tv': 'Realite', 'romance': 'Romantik',
        'sci-fi': 'Bilim Kurgu', 'science fiction': 'Bilim Kurgu', 'short': 'Kısa Film', 'sport': 'Spor',
        'talk-show': 'Talk Show', 'thriller': 'Gerilim', 'war': 'Savaş', 'western': 'Vahşi Batı',
        'action & adventure': 'Aksiyon ve Macera', 'sci-fi & fantasy': 'Bilim Kurgu ve Fantastik',
        'war & politics': 'Savaş ve Politika', 'kids': 'Çocuk', 'soap': 'Pembe Dizi'
    };
    function trGenre(g) {
        var s = '' + (g || '');
        if (uiLang() !== 'tr') { return s; }
        var k = s.replace(/^\s+|\s+$/g, '').toLowerCase();
        return GENRE_TR[k] || s;
    }
    // Cached TMDB GET.
    function tmdbGet(path, extra, cancel) {
        var key = tmdbKey();
        if (!key) { return Promise.reject(new Error('no TMDB key')); }
        var lang = (/\/watch\/providers$|\/videos$|\/external_ids$/.test(path) || /[?&]language=/.test(extra || '')) ? '' : ('&language=' + metaLang());
        return U.cachedJSON(_tmdbCache, 'https://api.themoviedb.org/3' + path + '?api_key=' + encodeURIComponent(key) + lang + (extra || ''), 12000, cancel);
    }

    // imdb id (tt..) -> TMDB id of a 'movie' or 'tv' title (null: not on TMDB, or unreachable).
    function tmdbFind(imdbId, kind, cancel) {
        if (!tmdbKey() || !imdbId) { return Promise.resolve(null); }
        var ck = kind + ':' + imdbId;
        if (_tmdbTvIdCache[ck]) { return Promise.resolve(_tmdbTvIdCache[ck]); }
        return tmdbGet('/find/' + encodeURIComponent(imdbId), '&external_source=imdb_id', cancel).then(function (r) {
            var list = r && (kind === 'tv' ? r.tv_results : r.movie_results);
            var id = (list && list[0]) ? list[0].id : null;
            if (id) { _tmdbTvIdCache[ck] = id; }
            return id;
        }, function () { return null; });
    }
    function tmdbFindTvId(imdbId, cancel) { return tmdbFind(imdbId, 'tv', cancel); }
    var MIN_RATING_VOTES = 3000;
    var RATINGS_KEY = 'stremiok.ratings', RATINGS_MAX = 320, RATINGS_TTL_MS = 7 * 24 * 60 * 60 * 1000;
    var _ratingsMem = null;
    function parseVotes(v) {
        if (v == null || v === '' || v === 'N/A') { return null; }
        if (typeof v === 'number') { return isFinite(v) && v >= 0 ? Math.floor(v) : null; }
        var s = ('' + v).replace(/^\s+|\s+$/g, '').toUpperCase();
        var m = /^(\d+(?:[.,]\d+)?)\s*([KM])$/.exec(s);
        if (m) {
            var num = parseFloat(m[1].replace(',', '.'));
            return isFinite(num) ? Math.round(num * (m[2] === 'M' ? 1e6 : 1e3)) : null;
        }
        var digits = s.replace(/[^\d]/g, '');
        if (!digits) { return null; }
        var n = parseInt(digits, 10);
        return isNaN(n) ? null : n;
    }
    function loadRatingsCache() {
        if (_ratingsMem) { return _ratingsMem; }
        var raw = U.store.get(RATINGS_KEY, null);
        _ratingsMem = (raw && typeof raw === 'object' && raw.map && Array.isArray(raw.order)) ? raw : { map: {}, order: [] };
        return _ratingsMem;
    }
    function saveRatingsEntry(imdbId, patch) {
        if (!imdbId || !/^tt\d+$/.test('' + imdbId) || !patch) { return null; }
        var c = loadRatingsCache();
        var cur = c.map[imdbId] || {};
        var merged = {
            imdb: (patch.imdb > 0) ? Math.round(patch.imdb * 10) / 10 : (cur.imdb || 0),
            imdbVotes: (patch.imdbVotes !== null && patch.imdbVotes !== undefined) ? patch.imdbVotes : (cur.imdbVotes != null ? cur.imdbVotes : null),
            tmdb: (patch.tmdb > 0) ? Math.round(patch.tmdb * 10) / 10 : (cur.tmdb || 0),
            tmdbVotes: (patch.tmdbVotes !== null && patch.tmdbVotes !== undefined) ? patch.tmdbVotes : (cur.tmdbVotes != null ? cur.tmdbVotes : null),
            rt: (patch.rt > 0) ? Math.round(patch.rt) : (cur.rt || 0),
            mc: (patch.mc > 0) ? Math.round(patch.mc) : (cur.mc || 0),
            ts: Date.now()
        };
        c.map[imdbId] = merged;
        var idx = c.order.indexOf(imdbId);
        if (idx !== -1) { c.order.splice(idx, 1); }
        c.order.push(imdbId);
        while (c.order.length > RATINGS_MAX) { delete c.map[c.order.shift()]; }
        U.store.set(RATINGS_KEY, c);
        return merged;
    }
    function cachedRatings(imdbId) {
        if (!imdbId || !/^tt\d+$/.test('' + imdbId)) { return null; }
        var entry = loadRatingsCache().map[imdbId];
        if (!entry) { return null; }
        if (entry.ts && Date.now() - entry.ts > RATINGS_TTL_MS) { return null; }
        return entry;
    }

    var TMDB_TR_KEY = 'stremiok.tmdbtr', TMDB_TR_MAX = 150;
    var _tmdbTrMem = null, _tmdbTrInflight = {};
    function loadTmdbTr() {
        if (_tmdbTrMem) { return _tmdbTrMem; }
        var raw = U.store.get(TMDB_TR_KEY, null);
        _tmdbTrMem = (raw && typeof raw === 'object' && raw.map && Array.isArray(raw.order)) ? raw : { map: {}, order: [] };
        return _tmdbTrMem;
    }
    function saveTmdbTr(key, val) {
        var c = loadTmdbTr();
        c.map[key] = val;
        var idx = c.order.indexOf(key);
        if (idx !== -1) { c.order.splice(idx, 1); }
        c.order.push(key);
        while (c.order.length > TMDB_TR_MAX) { delete c.map[c.order.shift()]; }
        U.store.set(TMDB_TR_KEY, c);
    }
    function cachedTurkishMeta(type, imdbId) {
        if (!imdbId || !/^tt\d+$/.test('' + imdbId)) { return null; }
        var key = (type === 'series' ? 'tv' : 'movie') + ':' + imdbId;
        return loadTmdbTr().map[key] || null;
    }
    function tmdbTurkishMeta(type, imdbId, cancel, tmdbIdHint) {
        if (!tmdbKey() || !imdbId || !/^tt\d+$/.test('' + imdbId)) { return Promise.resolve(null); }
        var kind = type === 'series' ? 'tv' : 'movie';
        var key = kind + ':' + imdbId;
        var cached = loadTmdbTr().map[key];
        if (cached && ((cached.overview && cached.voteCount != null) || cached.triedDetail)) { return Promise.resolve(cached); }
        if (_tmdbTrInflight[key]) { return _tmdbTrInflight[key]; }

        function fromDetail(id, prev) {
            return tmdbGet('/' + kind + '/' + id, '', cancel).then(function (d) {
                if (!d) { return prev || null; }
                var title = d.title || d.name || (prev && prev.title) || '';
                var overview = d.overview || (prev && prev.overview) || '';
                var va = typeof d.vote_average === 'number' ? d.vote_average : (prev && prev.voteAvg) || 0;
                var vc = typeof d.vote_count === 'number' ? d.vote_count : (prev ? prev.voteCount : null);
                var out = { id: id, title: title, overview: overview, voteAvg: va, voteCount: vc, triedDetail: true };
                if (title || overview || vc !== null) { saveTmdbTr(key, out); }
                if (va > 0 || vc !== null) { saveRatingsEntry(imdbId, { tmdb: va, tmdbVotes: vc }); }
                return out;
            }, function () { return prev || null; });
        }

        var directId = (tmdbIdHint && +tmdbIdHint > 0) ? +tmdbIdHint : (cached && cached.id > 0 ? cached.id : 0);
        var req = directId
            ? fromDetail(directId, cached || null)
            : tmdbGet('/find/' + encodeURIComponent(imdbId), '&external_source=imdb_id', cancel).then(function (r) {
                var list = r && (kind === 'tv' ? r.tv_results : r.movie_results);
                var item = list && list[0];
                if (!item) { return null; }
                var out = {
                    id: item.id,
                    title: item.title || item.name || '',
                    overview: item.overview || '',
                    voteAvg: typeof item.vote_average === 'number' ? item.vote_average : 0,
                    voteCount: typeof item.vote_count === 'number' ? item.vote_count : null
                };
                if (out.voteAvg > 0 || out.voteCount !== null) {
                    saveRatingsEntry(imdbId, { tmdb: out.voteAvg, tmdbVotes: out.voteCount });
                }
                // /find often omits overview or returns incomplete Turkish data: fetch full localized detail.
                if (!out.overview || out.voteCount === null) { return fromDetail(item.id, out); }
                saveTmdbTr(key, out);
                return out;
            }, function () { return cached || null; });

        var wrapped = req.then(function (res) {
            delete _tmdbTrInflight[key];
            return res;
        }, function () {
            delete _tmdbTrInflight[key];
            return cached || null;
        });
        _tmdbTrInflight[key] = wrapped;
        return wrapped;
    }

    // A title's cast, recommendations and collection (Settings > Integrations > TMDB).
    //   type: 'movie' | 'series'; imdbId: tt...
    // -> { cast: [{id, name, character, photo}], similar: [item], collection: {name, parts: [item]} | null }
    //   item: { tmdbId, kind ('movie'|'tv'), type ('movie'|'series'), name, poster, year }
    function tmdbItem(r, kind) {
        kind = r.media_type || kind;
        var date = r.release_date || r.first_air_date || '';
        return { tmdbId: r.id, kind: kind, type: kind === 'tv' ? 'series' : 'movie',
            name: r.title || r.name || '', poster: tmdbImg(r.poster_path, 'w342'),
            background: tmdbImg(r.backdrop_path, 'w780'), year: date.slice(0, 4),
            popularity: r.popularity || 0, votes: r.vote_count || 0,
            tmdbScore: (typeof r.vote_average === 'number') ? r.vote_average : 0,
            tmdbVotes: (typeof r.vote_count === 'number') ? r.vote_count : 0 };
    }
    function tmdbTitleExtras(type, imdbId, cancel) {
        var kind = type === 'series' ? 'tv' : 'movie';
        return tmdbFind(imdbId, kind, cancel).then(function (id) { return id ? tmdbExtrasById(kind, id, cancel) : null; });
    }
    // The same, for a title known by its TMDB id (kind 'movie' | 'tv'), e.g. from a person's
    // movies and series (the player's Cast & more goes from one to the other).
    function tmdbExtrasById(kind, id, cancel) {
        return tmdbGet('/' + kind + '/' + id, '&append_to_response=credits,recommendations,similar', cancel).then(function (d) {
            var out = {
                title: d.title || d.name || '',
                overview: d.overview || '',
                cast: ((d.credits && d.credits.cast) || []).slice(0, 20).map(function (c) {
                    return { id: c.id, name: c.name, character: c.character || '', photo: tmdbImg(c.profile_path, 'w185') };
                }),
                similar: (((d.recommendations && d.recommendations.results) || []).length
                    ? d.recommendations.results : ((d.similar && d.similar.results) || []))
                    .filter(function (r) { return r.poster_path; }).slice(0, 20)
                    .map(function (r) { return tmdbItem(r, kind); }),
                collection: null
            };
            // crew worth listing next to the cast: directors / creators
            var lead = ((d.credits && d.credits.crew) || []).filter(function (c) { return c.job === 'Director'; })
                .concat((d.created_by || []).map(function (c) { return { id: c.id, name: c.name, job: 'Creator', profile_path: c.profile_path }; }));
            lead.slice(0, 3).reverse().forEach(function (c) {
                if (!out.cast.some(function (x) { return x.id === c.id; })) {
                    var trRole = c.job === 'Director' ? 'Yönetmen' : (c.job === 'Creator' ? 'Yaratıcı' : c.job);
                    out.cast.unshift({ id: c.id, name: c.name, character: trRole, photo: tmdbImg(c.profile_path, 'w185') });
                }
            });
            var coll = d.belongs_to_collection;
            if (!coll || !coll.id) { return out; }
            return tmdbGet('/collection/' + coll.id).then(function (c) {
                var parts = (c.parts || []).filter(function (p) { return p.poster_path; }).map(function (p) { return tmdbItem(p, 'movie'); });
                parts.sort(function (a, b) { return (a.year || '9999') < (b.year || '9999') ? -1 : 1; });
                if (parts.length > 1) { out.collection = { name: c.name || coll.name, parts: parts }; }
                return out;
            }, function () { return out; });
        });
    }

    // An episode's own cast & more (the player's Cast & more, watching one): its director and
    // writers, its cast, its guest stars, then the show's creators. The show's cast when
    // TMDB has nothing for the episode. imdbId: the show's (tt…).
    // -> [{ id, name, character, photo }] (character: the role, "Director", "… · guest"…)
    var EP_CREW = /^(Writer|Teleplay|Story|Screenplay|Novel)$/;
    function tmdbEpisodeCast(imdbId, season, episode) {
        return tmdbFind(imdbId, 'tv').then(function (id) {
            if (!id) { return []; }
            var show = tmdbExtrasById('tv', id).then(null, function () { return null; });
            return tmdbGet('/tv/' + id + '/season/' + season + '/episode/' + episode + '/credits').then(null, function () { return null; }).then(function (ep) {
                return show.then(function (sh) {
                    var out = [], seen = {};
                    function add(p, role, photo) {
                        if (!p || !p.id || seen[p.id] || out.length >= 60) { return; }
                        seen[p.id] = 1;
                        out.push({ id: p.id, name: p.name || '', character: role || '', photo: photo !== undefined ? photo : tmdbImg(p.profile_path, 'w185') });
                    }
                    var crew = (ep && ep.crew) || [];
                    crew.filter(function (c) { return c.job === 'Director'; }).forEach(function (c) { add(c, 'Director'); });
                    crew.filter(function (c) { return EP_CREW.test(c.job || ''); }).forEach(function (c) { add(c, c.job); });
                    ((ep && ep.cast) || []).forEach(function (c) { add(c, c.character); });
                    ((ep && ep.guest_stars) || []).forEach(function (c) { add(c, (c.character ? c.character + ' · ' : '') + 'guest'); });
                    if (out.length) {
                        ((sh && sh.cast) || []).forEach(function (c) { if (c.character === 'Creator') { add(c, 'Creator', c.photo); } });
                        return out;
                    }
                    return (sh && sh.cast) || [];   // (nothing for the episode: the show's)
                });
            });
        });
    }

    // An episode's trailer on TMDB: its own trailer or teaser, else its season's. YouTube only,
    // official ones first, a trailer before a teaser; never a clip (a scene from the episode),
    // bloopers or behind the scenes. imdbId: the show's (tt…).
    // -> { ytId, season: true when it's the season's } or null (none, no TMDB key, no answer).
    var TRAILER_TYPES = ['Trailer', 'Teaser'];
    function bestTrailer(r) {
        var vids = U.listOf(r && r.results, 100, function (v) {
            return v.site === 'YouTube' && typeof v.key === 'string' && /^[A-Za-z0-9_-]{11}$/.test(v.key) && TRAILER_TYPES.indexOf(v.type) !== -1;
        });
        vids.sort(function (a, b) { return ((b.official === true) - (a.official === true)) || (TRAILER_TYPES.indexOf(a.type) - TRAILER_TYPES.indexOf(b.type)); });
        return vids.length ? vids[0].key : null;
    }
    function tmdbEpisodeTrailer(imdbId, season, episode, cancel) {
        return tmdbFind(imdbId, 'tv', cancel).then(function (id) {
            if (!id) { return null; }
            var base = '/tv/' + id + '/season/' + encodeURIComponent(season);
            return tmdbGet(base + '/episode/' + encodeURIComponent(episode) + '/videos', '', cancel).then(bestTrailer, function () { return null; }).then(function (k) {
                if (k) { return { ytId: k, season: false }; }
                return tmdbGet(base + '/videos', '', cancel).then(bestTrailer, function () { return null; })
                    .then(function (k2) { return k2 ? { ytId: k2, season: true } : null; });
            });
        }).then(null, function () { return null; });
    }

    // Where a title streams in your country (TMDB's "where to watch", data from JustWatch):
    // the subscription and free services, as "where to watch" links like a where-to-watch
    // addon's ({ name, title, externalUrl }), besides any such addon's. A series' services
    // are the show's (TMDB doesn't list them per episode). [] without a TMDB key or an answer.
    // The country: the one picked in Settings > Integrations, else the TV's language region
    // (en-US -> US), else US (a language with no region, like "en").
    function autoWatchRegion() {
        var lang = '' + ((typeof navigator !== 'undefined' && (navigator.language || navigator.userLanguage)) || '');
        var m = lang.match(/[-_]([A-Za-z]{2})\b/);
        return m ? m[1].toUpperCase() : 'TR';
    }
    function watchRegion() { return getPrefs().watchRegion || autoWatchRegion(); }
    function tmdbWhereToWatch(type, imdbId, cancel) {
        var kind = type === 'series' ? 'tv' : 'movie';
        if (!tmdbKey() || !/^tt\d+$/.test('' + imdbId)) { return Promise.resolve([]); }
        return tmdbFind(imdbId, kind, cancel).then(function (id) {
            if (!id) { return []; }
            return tmdbGet('/' + kind + '/' + id + '/watch/providers', '', cancel).then(function (r) {
                var here = r && r.results && r.results[watchRegion()];
                if (!here) { return []; }
                var out = [], seen = {};
                [['flatrate', 'Abonelik'], ['free', 'Ücretsiz'], ['ads', 'Reklamlı ücretsiz']].forEach(function (k) {
                    U.listOf(here[k[0]], 30).forEach(function (p) {
                        if (!p || !p.provider_name || seen[p.provider_name]) { return; }
                        seen[p.provider_name] = true;
                        out.push({ name: '' + p.provider_name, title: k[1], externalUrl: '' + (here.link || 'https://www.themoviedb.org/'),
                            _addon: 'TMDB (JustWatch)', _tmdbWhere: true });
                    });
                });
                return out;
            });
        }).then(null, function () { return []; });
    }

    // A person's page: { name, photo, bio, meta, movies: [item], series: [item] }
    // A person's page: name, photo, bio and their movies and series. TMDB lists their credits
    // in no useful order (movies before series, roughly as they were added), so they're put
    // in order of how many people rated each title on TMDB (what they're known for; TMDB's
    // "popularity" would put talk shows they guested on first). Appearances as themselves
    // (talk shows, documentaries, archive footage) are left out, and so are "Thanks" credits.
    var SELF_ROLE = /^(Himself|Herself|Self|Themselves)\b|archive footage/i;
    var PERSON_MAX = 60;   // per list (movies, series): the most rated
    function byVotes(a, b) { return (b.votes - a.votes) || (b.popularity - a.popularity) || ((b.year || '') > (a.year || '') ? 1 : (b.year || '') < (a.year || '') ? -1 : 0); }
    var DEPT_TR = {
        Acting: 'Oyuncu', Directing: 'Yönetmen', Writing: 'Senarist', Production: 'Yapımcı',
        Sound: 'Müzik / Ses', Camera: 'Görüntü Yönetmeni', Editing: 'Kurgu', Art: 'Sanat Yönetimi',
        'Visual Effects': 'Görsel Efekt', 'Costume & Make-Up': 'Kostüm ve Makyaj', Crew: 'Ekip', Creator: 'Yaratıcı'
    };
    function tmdbPerson(personId, cancel) {
        return tmdbGet('/person/' + personId, '&append_to_response=combined_credits', cancel).then(function (p) {
            var cc = p.combined_credits || {}, seen = {}, seenDir = {}, credits = [], directed = [];
            (cc.crew || []).forEach(function (r) {
                if (!r || r.job !== 'Director' || !r.poster_path || (r.media_type !== 'movie' && r.media_type !== 'tv')) { return; }
                var dk = r.media_type + ':' + r.id;
                if (seenDir[dk]) { return; }
                seenDir[dk] = 1;
                directed.push(tmdbItem(r, r.media_type));
            });
            (cc.cast || []).concat(cc.crew || []).forEach(function (r) {
                var k = r.media_type + ':' + r.id;
                if (seen[k] || !r.poster_path || (r.media_type !== 'movie' && r.media_type !== 'tv')) { return; }
                if (r.character !== undefined && SELF_ROLE.test(r.character || '')) { return; }   // (as themselves)
                if (r.job === 'Thanks') { return; }
                seen[k] = 1;
                credits.push(tmdbItem(r, r.media_type));
            });
            var bits = [];
            if (p.known_for_department) { bits.push(DEPT_TR[p.known_for_department] || p.known_for_department); }
            if (p.birthday) { bits.push('Doğum ' + p.birthday.slice(0, 4) + (p.deathday ? ' – ' + p.deathday.slice(0, 4) : '')); }
            if (p.place_of_birth) { bits.push(p.place_of_birth); }
            return { name: p.name || '', photo: tmdbImg(p.profile_path, 'w342'), bio: p.biography || '', meta: bits.join('   ·   '),
                directed: directed.sort(byVotes).slice(0, PERSON_MAX),
                movies: credits.filter(function (c) { return c.kind === 'movie'; }).sort(byVotes).slice(0, PERSON_MAX),
                series: credits.filter(function (c) { return c.kind === 'tv'; }).sort(byVotes).slice(0, PERSON_MAX) };
        });
    }

    // People by name (TMDB's person search), or TMDB's popular people without one; a page
    // (20) at a time. TMDB ranks a search by popularity, which suits people (for their
    // titles it doesn't: see tmdbPerson). -> { people: [{ id, name, photo, dept, knownFor:
    // ["Back to the Future (1985)", …] }], page, pages }
    function tmdbPeople(query, page, cancel) {
        query = ('' + (query || '')).trim();
        page = page || 1;
        var path = query ? '/search/person' : '/person/popular';
        var extra = (query ? '&query=' + encodeURIComponent(query) + '&include_adult=false' : '') + '&page=' + page;
        return tmdbGet(path, extra, cancel).then(function (r) {
            var people = ((r && r.results) || []).filter(function (p) { return p && p.id && p.name && !p.adult; }).map(function (p) {
                return { id: p.id, name: p.name, photo: tmdbImg(p.profile_path, 'w185'), dept: DEPT_TR[p.known_for_department] || p.known_for_department || '',
                    knownFor: (p.known_for || []).filter(function (k) { return k && (k.title || k.name); }).slice(0, 4).map(function (k) {
                        var y = (k.release_date || k.first_air_date || '').slice(0, 4);
                        return (k.title || k.name) + (y ? ' (' + y + ')' : '');
                    }) };
            });
            return { people: people, page: (r && r.page) || page, pages: (r && r.total_pages) || 1 };
        });
    }

    // ---- Browse (Discover, with a TMDB key): Trending, Popular, and each streaming service in
    // your country, TMDB's, with its genres. ----
    var TMDB_GENRES = {
        movie: [['Action', 28], ['Adventure', 12], ['Animation', 16], ['Comedy', 35], ['Crime', 80], ['Documentary', 99], ['Drama', 18], ['Family', 10751],
            ['Fantasy', 14], ['History', 36], ['Horror', 27], ['Music', 10402], ['Mystery', 9648], ['Romance', 10749], ['Science Fiction', 878], ['Thriller', 53], ['War', 10752], ['Western', 37]],
        tv: [['Action & Adventure', 10759], ['Animation', 16], ['Comedy', 35], ['Crime', 80], ['Documentary', 99], ['Drama', 18], ['Family', 10751], ['Kids', 10762],
            ['Mystery', 9648], ['Reality', 10764], ['Sci-Fi & Fantasy', 10765], ['Soap', 10766], ['Talk', 10767], ['War & Politics', 10768], ['Western', 37]]
    };
    function tmdbGenres(kind) { return (TMDB_GENRES[kind] || []).map(function (g) { return g[0]; }); }
    // The streaming services in your country (the biggest first, PROVIDERS_MAX), kept a week:
    // [{ id, name }]. tmdbProvidersKept: what's kept now (none yet: [] , and they're asked for).
    var PROVIDERS_KEY = 'stremiok.tmdbproviders', PROVIDERS_MAX = 8, PROVIDERS_TTL = 7 * 24 * 3600 * 1000;
    function tmdbProvidersKept(kind) {
        var all = U.store.get(PROVIDERS_KEY, {}) || {}, k = kind + ':' + watchRegion(), x = all[k];
        return (x && Array.isArray(x.list) && Date.now() - (x.at || 0) < PROVIDERS_TTL) ? x.list : null;
    }
    function tmdbProviders(kind, cancel) {
        var kept = tmdbProvidersKept(kind);
        if (kept || !tmdbKey()) { return Promise.resolve(kept || []); }
        var region = watchRegion();
        return tmdbGet('/watch/providers/' + kind, '&watch_region=' + region, cancel).then(function (r) {
            var list = ((r && r.results) || []).filter(function (p) { return p && p.provider_id && p.provider_name; })
                .sort(function (a, b) { return (a.display_priority || 999) - (b.display_priority || 999); })
                .slice(0, PROVIDERS_MAX).map(function (p) { return { id: p.provider_id, name: ('' + p.provider_name).slice(0, 40) }; });
            var all = U.store.get(PROVIDERS_KEY, {}) || {};
            all[kind + ':' + region] = { at: Date.now(), list: list };
            U.store.set(PROVIDERS_KEY, all);
            return list;
        });
    }
    // A page of titles: how = { list: 'trending' | 'popular' | 'provider', provider: id, genre: name }
    // -> { items: [tmdbItem], page, pages }
    function tmdbBrowse(kind, how, page, cancel) {
        page = page || 1;
        var path, extra = '&page=' + page;
        if (how.list === 'trending') { path = '/trending/' + kind + '/week'; }
        else {
            path = '/discover/' + kind;
            extra += '&sort_by=popularity.desc&include_adult=false';
            if (how.list === 'provider') { extra += '&with_watch_providers=' + how.provider + '&watch_region=' + watchRegion() + '&with_watch_monetization_types=flatrate'; }
            var g = (TMDB_GENRES[kind] || []).filter(function (x) { return x[0] === how.genre; })[0];
            if (g) { extra += '&with_genres=' + g[1]; }
        }
        return tmdbGet(path, extra, cancel).then(function (r) {
            var items = ((r && r.results) || []).filter(function (x) { return x && x.id && (x.title || x.name) && !x.adult; }).map(function (x) { return tmdbItem(x, kind); });
            return { items: items, page: (r && r.page) || page, pages: (r && r.total_pages) || 1 };
        });
    }

    // A title's trailers on TMDB (YouTube), in the languages given (two-letter), English and none:
    // its Trailers (its Teasers only when it has none). -> [{ id, name, lang, official, date }]
    var TITLE_TRAILERS_MAX = 8;
    function tmdbTitleTrailers(type, imdbId, langs, cancel) {
        var kind = type === 'series' ? 'tv' : 'movie';
        if (!tmdbKey() || !/^tt\d+$/.test('' + imdbId)) { return Promise.resolve([]); }
        var want = [];
        (langs || []).concat(['en']).forEach(function (l) { if (/^[a-z]{2}$/.test(l) && want.indexOf(l) === -1) { want.push(l); } });
        return tmdbFind(imdbId, kind, cancel).then(function (id) {
            if (!id) { return []; }
            return tmdbGet('/' + kind + '/' + id + '/videos', '&include_video_language=' + want.concat(['null']).join(','), cancel).then(function (r) {
                var vids = ((r && r.results) || []).filter(function (v) { return v && v.site === 'YouTube' && /^[A-Za-z0-9_-]{11}$/.test(v.key || ''); });
                var pick = vids.filter(function (v) { return v.type === 'Trailer'; });
                if (!pick.length) { pick = vids.filter(function (v) { return v.type === 'Teaser'; }); }
                return pick.slice(0, TITLE_TRAILERS_MAX).map(function (v) {
                    return { id: v.key, name: ('' + (v.name || '')).replace(/\s+/g, ' ').trim().slice(0, 100), lang: /^[a-z]{2}$/.test(v.iso_639_1 || '') ? v.iso_639_1 : '',
                        official: v.official !== false, date: ('' + (v.published_at || '')).slice(0, 10) };
                });
            });
        });
    }
    // TMDB title -> IMDb id (what the addons use), cached in memory.
    function cachedImdbId(kind, tmdbId) {
        return _tmdbImdbCache[kind + ':' + tmdbId] || null;
    }
    function tmdbImdbId(kind, tmdbId, cancel) {
        var ck = kind + ':' + tmdbId;
        if (_tmdbImdbCache[ck]) { return Promise.resolve(_tmdbImdbCache[ck]); }
        return tmdbGet('/' + kind + '/' + tmdbId + '/external_ids', '', cancel).then(function (r) {
            var id = (r && r.imdb_id) || null;
            if (id) { _tmdbImdbCache[ck] = id; }
            return id;
        });
    }

    var _vodMatchCache = U.lru(80);
    function cleanVodQuery(raw) {
        var s = '' + (raw || '');
        s = s.replace(/^\s*(?:\|[A-Za-z0-9]{1,6}\|\s*)+/, '');
        s = s.replace(/^\s*(?:\[[^\]]*\]\s*)+/, '');
        s = s.replace(/^\s*(?:[A-Za-z]{2,4}\s*[:|\-•>\/]\s*)+/, '');
        s = s.replace(/\[[^\]]*\]|\([^\)]*\)/g, ' ');
        s = s.replace(/\s*(?:S\d{1,2}[\s._-]*E\d{1,3}|\d{1,2}x\d{1,3}).*$/i, '');
        s = s.replace(/\b(TR|EN|ENG|TUR|DE|FR|ES|MULTI|DUAL|DUBLAJ|TURKCE|ALTYAZI|ALTYAZILI|TEK\s*PARCA|SANSURSUZ|SUB|DUB|4K|UHD|FHD|HD|SD|HEVC|X264|X265|H264|H265|1080P|720P|2160P|480P|WEB-?DL|WEBRIP|BLURAY|BDRIP|DVDRIP|CAM|TS|HDR|DV|REMUX|IMAX|EXTENDED|REMASTERED)\b/gi, ' ');
        s = s.replace(/\b(19\d{2}|20\d{2})\b/g, ' ');
        return s.replace(/[._]+/g, ' ').replace(/\s+/g, ' ').replace(/^[\s\-:|]+|[\s\-:|]+$/g, '').trim();
    }
    function resolveExternalMeta(vodKind, rawTitle, rawYear, cancel) {
        var type = vodKind === 'series' ? 'series' : 'movie';
        var tmdbKind = type === 'series' ? 'tv' : 'movie';
        var query = cleanVodQuery(rawTitle);
        var ym = ('' + (rawTitle || '')).match(/\b(19\d{2}|20\d{2})\b/);
        var yearNum = parseInt(('' + (rawYear || (ym && ym[1]) || '')).slice(0, 4), 10) || 0;
        if (!query || query.length < 2) { return Promise.resolve(null); }
        var ck = type + '|' + uiLang() + '|' + plainTitle(query) + '|' + yearNum;
        var kept = _vodMatchCache.get(ck);
        if (kept !== undefined) { return Promise.resolve(kept); }
        function yearScore(yStr) {
            var y = parseInt(('' + (yStr || '')).slice(0, 4), 10) || 0;
            if (!yearNum || !y) { return 0; }
            if (y === yearNum) { return 5; }
            if (Math.abs(y - yearNum) === 1) { return 3; }
            return -4;
        }
        function tryTmdb() {
            if (!tmdbKey()) { return Promise.resolve(null); }
            var q = 'query=' + encodeURIComponent(query) + '&language=' + encodeURIComponent(uiLocale()) + '&include_adult=false';
            return tmdbGet('/search/' + tmdbKind, q, cancel).then(function (r) {
                var list = (r && r.results) || [];
                if (!list.length) { return null; }
                var qPlain = plainTitle(query), best = null, bestSc = -999;
                list.slice(0, 10).forEach(function (it) {
                    var n1 = plainTitle(it.title || it.name || '');
                    var n2 = plainTitle(it.original_title || it.original_name || '');
                    var sc = 0;
                    if (n1 === qPlain || n2 === qPlain) { sc += 10; }
                    else if (n1.indexOf(qPlain) === 0 || n2.indexOf(qPlain) === 0) { sc += 5; }
                    else if (n1.indexOf(qPlain) !== -1 || n2.indexOf(qPlain) !== -1) { sc += 2; }
                    sc += yearScore(it.release_date || it.first_air_date);
                    sc += Math.min(3, (it.popularity || 0) / 30);
                    if (sc > bestSc) { bestSc = sc; best = it; }
                });
                if (!best || bestSc < 4) { return null; }
                return tmdbImdbId(tmdbKind, best.id, cancel).then(function (imdbId) {
                    var id = imdbId || ('tmdb:' + best.id);
                    var y = (best.release_date || best.first_air_date || '').slice(0, 4);
                    var out = {
                        id: id, type: type, moviedb_id: best.id,
                        name: best.title || best.name || query,
                        _origName: best.original_title || best.original_name || best.title || best.name || query,
                        description: best.overview || '',
                        poster: best.poster_path ? tmdbImg(best.poster_path, 'w500') : '',
                        background: best.backdrop_path ? tmdbImg(best.backdrop_path, 'w1280') : '',
                        year: y, releaseInfo: y
                    };
                    if (imdbId && best.vote_average > 0) {
                        saveRatingsEntry(imdbId, { tmdb: Math.round(best.vote_average * 10) / 10, tmdbVotes: best.vote_count || null });
                    }
                    return out;
                }, function () { return null; });
            }, function () { return null; });
        }
        function tryOmdb() {
            var key = omdbKey();
            if (!key) { return Promise.resolve(null); }
            var url = 'https://www.omdbapi.com/?apikey=' + encodeURIComponent(key) +
                '&t=' + encodeURIComponent(query) + '&type=' + encodeURIComponent(type) +
                (yearNum ? ('&y=' + yearNum) : '');
            return U.cachedJSON(_omdbCache, url, 8000, cancel).then(function (r) {
                if (!r || r.Response !== 'True' || !r.imdbID) { return null; }
                var y = ('' + (r.Year || '')).slice(0, 4);
                var ir = parseFloat(('' + (r.imdbRating || '')).replace(',', '.'));
                var iv = parseVotes(r.imdbVotes);
                if (ir > 0) { saveRatingsEntry(r.imdbID, { imdb: Math.round(ir * 10) / 10, imdbVotes: iv }); }
                return {
                    id: r.imdbID, type: type, name: r.Title || query, _origName: r.Title || query,
                    description: (r.Plot && r.Plot !== 'N/A') ? r.Plot : '',
                    poster: (r.Poster && r.Poster !== 'N/A') ? r.Poster : '',
                    year: y, releaseInfo: y, imdbRating: ir > 0 ? ir.toFixed(1) : undefined
                };
            }, function () { return null; });
        }
        function tryCinemeta() {
            var url = 'https://v3-cinemeta.strem.io/catalog/' + type + '/top/search=' + encodeURIComponent(query) + '.json';
            return U.getJSON(url, 8000, 524288, cancel).then(function (r) {
                var list = (r && r.metas) || [];
                var qPlain = plainTitle(query);
                var hit = null, bestSc = -999;
                for (var i = 0; i < Math.min(list.length, 10); i++) {
                    var it = list[i];
                    if (!it || !it.id || !/^tt\d+$/.test('' + it.id)) { continue; }
                    var np = plainTitle(it.name);
                    var sc = 0;
                    if (np === qPlain) { sc += 12; }
                    else if (np.indexOf(qPlain) === 0 || qPlain.indexOf(np) === 0) { sc += 6; }
                    else if (np.indexOf(qPlain) !== -1 || qPlain.indexOf(np) !== -1) { sc += 3; }
                    else { continue; }
                    sc += yearScore(it.releaseInfo || it.year);
                    if (sc > bestSc) { bestSc = sc; hit = it; }
                }
                if (!hit || bestSc < 4) { return null; }
                var ir = parseFloat(('' + (hit.imdbRating || '')).replace(',', '.'));
                if (ir > 0) { saveRatingsEntry(hit.id, { imdb: Math.round(ir * 10) / 10 }); }
                return {
                    id: hit.id, type: type, name: hit.name || query, _origName: hit.name || query,
                    description: hit.description || '', poster: hit.poster || '', background: hit.background || '',
                    genres: hit.genres || [],
                    year: ('' + (hit.releaseInfo || hit.year || '')).slice(0, 4),
                    releaseInfo: hit.releaseInfo || hit.year || '', imdbRating: hit.imdbRating
                };
            }, function () { return null; });
        }
        return new Promise(function (resolve) {
            var finished = false;
            var timer = setTimeout(function () { if (!finished) { finished = true; resolve(null); } }, 3500);
            function finish(val) {
                if (finished) { return; }
                finished = true;
                clearTimeout(timer);
                _vodMatchCache.set(ck, val || null);
                resolve(val || null);
            }
            try {
                tryTmdb().then(function (res) {
                    if (finished) { return; }
                    if (res && /^tt\d+$/.test(res.id)) { finish(res); return; }
                    tryOmdb().then(function (o) {
                        if (finished) { return; }
                        if (o) { finish(o); return; }
                        if (res) { finish(res); return; }
                        tryCinemeta().then(finish, function () { finish(null); });
                    }, function () {
                        if (res) { finish(res); return; }
                        tryCinemeta().then(finish, function () { finish(null); });
                    });
                }, function () {
                    tryOmdb().then(function (o) {
                        if (o) { finish(o); return; }
                        tryCinemeta().then(finish, function () { finish(null); });
                    }, function () {
                        tryCinemeta().then(finish, function () { finish(null); });
                    });
                });
            } catch (e) { finish(null); }
        });
    }

    // A film known only by a TV guide's program (the Guide's guide-only channels): { title (as
    // shown, Spanish say), orig (its original title), year } -> Promise of { type, id (IMDb), name,
    // poster } when exactly one film has that name (and that year, when known), else null.
    // TMDB with your key (the original title, else the shown one in Spanish), else Cinemeta
    // (original titles only).
    function plainTitle(s) {   // ("El Señor de los Anillos:" -> "elsenordelosanillos")
        var t = ('' + (s || '')).toLowerCase();
        if (t.normalize) { try { t = t.normalize('NFD').replace(/[\u0300-\u036f]/g, ''); } catch (e) {} }
        return t.replace(/[^a-z0-9]+/g, '');
    }
    function findFilm(p, cancel) {
        var year = +p.year || 0;
        function near(y) { return !year || (y && Math.abs(y - year) <= 1); }
        function one(list, names) {
            var want = names.map(plainTitle).filter(Boolean), hits = (list || []).filter(function (r) {
                return near(r.year) && want.some(function (w) { return w === plainTitle(r.name) || w === plainTitle(r.orig); });
            });
            return hits.length === 1 ? hits[0] : null;
        }
        function tmdb(query, spanish) {
            var extra = '&query=' + encodeURIComponent(query) + (year ? '&year=' + year : '') + (spanish ? '&language=es-AR' : '');
            return tmdbGet('/search/movie', extra, cancel).then(function (r) {
                return ((r && r.results) || []).map(function (x) {
                    return { tmdbId: x.id, name: x.title || '', orig: x.original_title || '', year: +('' + (x.release_date || '')).slice(0, 4) || 0, poster: tmdbImg(x.poster_path, 'w342') };
                });
            }, function () { return []; });
        }
        function viaTmdb() {
            if (!tmdbKey()) { return Promise.resolve(null); }
            var first = p.orig ? tmdb(p.orig, false).then(function (l) { return one(l, [p.orig]); }) : Promise.resolve(null);
            return first.then(function (hit) {
                return hit || (p.title ? tmdb(p.title, true).then(function (l) { return one(l, [p.title]); }) : null);
            }).then(function (hit) {
                if (!hit) { return null; }
                return tmdbImdbId('movie', hit.tmdbId, cancel).then(function (imdb) {
                    return imdb ? { type: 'movie', id: imdb, name: hit.name || p.title, poster: hit.poster } : null;
                }, function () { return null; });
            });
        }
        function viaCinemeta() {
            if (!p.orig) { return Promise.resolve(null); }
            return U.getJSON('https://v3-cinemeta.strem.io/catalog/movie/top/search=' + encodeURIComponent(p.orig) + '.json', 10000, null, cancel).then(function (r) {
                var hit = one(((r && r.metas) || []).map(function (m) {
                    return { id: m.id, name: m.name || '', year: parseInt(m.releaseInfo || m.year || '', 10) || 0, poster: m.poster || '' };
                }), [p.orig]);
                return hit && /^tt\d+$/.test(hit.id) ? { type: 'movie', id: hit.id, name: p.title || hit.name, poster: hit.poster } : null;
            }, function () { return null; });
        }
        return viaTmdb().then(function (hit) { return hit || viaCinemeta(); });
    }

    // ---- MDBList ratings (Settings > Integrations > MDBList) ----
    // -> [{ key, label, text }] in a fixed order, only the ones the title has.
    var MDB_SOURCES = [['imdb', 'IMDb'], ['tomatoes', 'Rotten Tomatoes'], ['popcorn', 'İzleyici'],
        ['metacritic', 'Metacritic'], ['letterboxd', 'Letterboxd'], ['tmdb', 'TMDB']];
    function mdblistRatings(type, imdbId, cancel) {
        var key = getIntegrations().mdblist;
        if (!key || !/^tt\d+$/.test(imdbId || '')) { return Promise.resolve(null); }
        return U.cachedJSON(_mdbCache, 'https://api.mdblist.com/imdb/' + (type === 'series' ? 'show' : 'movie') + '/' +
            encodeURIComponent(imdbId) + '?apikey=' + encodeURIComponent(key), 10000, cancel).then(function (r) {
            var by = {};
            ((r && r.ratings) || []).forEach(function (x) {
                var v = (x && x.value != null) ? x.value : (x && x.score != null ? x.score : null);
                if (x && x.source && v != null && v !== 0 && v !== '') { by[x.source] = v; }
            });
            var out = [];
            MDB_SOURCES.forEach(function (s) {
                var v = by[s[0]];
                if (v == null) { return; }
                if (s[0] === 'tmdb' && v > 10) { v = v / 10; }
                var text = (s[0] === 'tomatoes' || s[0] === 'popcorn') ? Math.round(v) + '%'
                    : (s[0] === 'metacritic') ? '' + Math.round(v)
                    : (s[0] === 'letterboxd') ? (Math.round(v * 10) / 10) + '/5'
                    : '' + (Math.round(v * 10) / 10);
                out.push({ key: s[0], label: s[1], text: text });
            });
            return out;
        });
    }

    // One request per season → { episodeNumber: {still, rating, overview, name} }.
    function cachedSeasonEpisodes(tvId, season) {
        return _tmdbSeasonCache[metaLang() + ':' + tvId + ':' + season] || null;
    }
    function tmdbSeasonEpisodes(tvId, season, cancel) {
        if (!tmdbKey() || !tvId) { return Promise.resolve(null); }
        var ck = metaLang() + ':' + tvId + ':' + season;
        if (_tmdbSeasonCache[ck]) { return Promise.resolve(_tmdbSeasonCache[ck]); }
        return tmdbGet('/tv/' + tvId + '/season/' + season, '', cancel).then(function (r) {
            var map = {};
            ((r && r.episodes) || []).forEach(function (ep) {
                map[ep.episode_number] = { still: tmdbImg(ep.still_path, 'w300'),
                    rating: ep.vote_average, overview: ep.overview, name: ep.name };
            });
            _tmdbSeasonCache[ck] = map;
            return map;
        }, function () { return null; });
    }

    // ---- OMDb (real IMDb per-episode ratings) ----
    function omdbKey() { return getIntegrations().omdb; }

    function omdbValidate(key) {
        if (!key) { return Promise.resolve(false); }
        return U.getJSON('https://www.omdbapi.com/?apikey=' + encodeURIComponent(key) + '&i=tt0111161', 8000)
            .then(function (r) { return !!(r && r.Response === 'True'); }, function () { return false; });
    }

    function omdbTitleData(imdbId, cancel) {
        var key = omdbKey();
        if (!key || !imdbId || !/^tt\d+$/.test('' + imdbId)) { return Promise.resolve(null); }
        return U.cachedJSON(_omdbCache, 'https://www.omdbapi.com/?apikey=' + encodeURIComponent(key) +
            '&i=' + encodeURIComponent(imdbId), 10000, cancel).then(function (r) {
            if (!r || r.Response === 'False') { return null; }
            var imdb = parseFloat(r.imdbRating);
            if (!(imdb > 0)) { imdb = 0; }
            var imdbVotes = parseVotes(r.imdbVotes);
            var mc = parseInt(r.Metascore, 10);
            if (!(mc > 0 && mc <= 100)) { mc = 0; }
            var rt = 0;
            if (Array.isArray(r.Ratings)) {
                r.Ratings.forEach(function (x) {
                    if (!x || !x.Source || !x.Value) { return; }
                    if (/rotten tomatoes/i.test(x.Source)) {
                        var rm = /(\d+)/.exec('' + x.Value);
                        if (rm) { rt = parseInt(rm[1], 10); }
                    } else if (!mc && /metacritic/i.test(x.Source)) {
                        var mm = /(\d+)/.exec('' + x.Value);
                        if (mm) { mc = parseInt(mm[1], 10); }
                    }
                });
            }
            var patch = { imdb: imdb, imdbVotes: imdbVotes, rt: rt, mc: mc };
            saveRatingsEntry(imdbId, patch);
            return patch;
        }, function () { return null; });
    }

    function getAllRatings(type, imdbId, cancel, meta) {
        if (!imdbId || !/^tt\d+$/.test('' + imdbId)) { return Promise.resolve(null); }
        var out = {
            imdb: (meta && parseFloat(meta.imdbRating) > 0) ? Math.round(parseFloat(meta.imdbRating) * 10) / 10 : 0,
            imdbVotes: meta ? parseVotes(meta.imdbVotes || meta.votes || meta.vote_count || meta.voteCount) : null,
            tmdb: 0,
            tmdbVotes: null,
            rt: 0,
            mc: 0
        };
        var cached = cachedRatings(imdbId);
        if (cached) {
            if (cached.imdb > 0) { out.imdb = cached.imdb; }
            if (cached.imdbVotes !== null) { out.imdbVotes = cached.imdbVotes; }
            if (cached.tmdb > 0) { out.tmdb = cached.tmdb; }
            if (cached.tmdbVotes !== null) { out.tmdbVotes = cached.tmdbVotes; }
            if (cached.rt > 0) { out.rt = cached.rt; }
            if (cached.mc > 0) { out.mc = cached.mc; }
        }
        var tasks = [];
        if (getIntegrations().mdblist) {
            tasks.push(U.cachedJSON(_mdbCache, 'https://api.mdblist.com/imdb/' + (type === 'series' ? 'show' : 'movie') + '/' +
                encodeURIComponent(imdbId) + '?apikey=' + encodeURIComponent(getIntegrations().mdblist), 10000, cancel).then(function (r) {
                var arr = (r && r.ratings) || [];
                arr.forEach(function (x) {
                    if (!x || !x.source) { return; }
                    var v = (x.value != null) ? +x.value : (x.score != null ? +x.score : 0);
                    var vt = parseVotes(x.votes);
                    if (x.source === 'imdb') {
                        if (v > 0) { out.imdb = Math.round(v * 10) / 10; }
                        if (vt !== null) { out.imdbVotes = vt; }
                    } else if (x.source === 'tmdb') {
                        var tv = v > 10 ? (v / 10) : v;
                        if (tv > 0) { out.tmdb = Math.round(tv * 10) / 10; }
                        if (vt !== null) { out.tmdbVotes = vt; }
                    } else if (x.source === 'tomatoes' && v > 0) {
                        out.rt = Math.round(v);
                    } else if (x.source === 'metacritic' && v > 0) {
                        out.mc = Math.round(v);
                    }
                });
            }, function () {}));
        }
        if (omdbKey()) {
            tasks.push(omdbTitleData(imdbId, cancel).then(function (o) {
                if (!o) { return; }
                if (o.imdb > 0) { out.imdb = o.imdb; }
                if (o.imdbVotes !== null) { out.imdbVotes = o.imdbVotes; }
                if (o.rt > 0 && !out.rt) { out.rt = o.rt; }
                if (o.mc > 0 && !out.mc) { out.mc = o.mc; }
            }, function () {}));
        }
        if (tmdbKey()) {
            tasks.push(tmdbTurkishMeta(type, imdbId, cancel, meta && meta.moviedb_id).then(function (t) {
                if (!t) { return; }
                if (t.voteAvg > 0 && !out.tmdb) { out.tmdb = Math.round(t.voteAvg * 10) / 10; }
                if (t.voteCount !== null && out.tmdbVotes === null) { out.tmdbVotes = t.voteCount; }
            }, function () {}));
        }
        return Promise.all(tasks).then(function () {
            saveRatingsEntry(imdbId, out);
            return out;
        });
    }

    function mdblistTitleData(type, imdbId, cancel) {
        var key = getIntegrations().mdblist;
        if (!key || !imdbId || !/^tt\d+$/.test('' + imdbId)) { return Promise.resolve(null); }
        return U.cachedJSON(_mdbCache, 'https://api.mdblist.com/imdb/' + (type === 'series' ? 'show' : 'movie') + '/' +
            encodeURIComponent(imdbId) + '?apikey=' + encodeURIComponent(key), 10000, cancel).then(function (r) {
            var arr = (r && r.ratings) || [];
            var patch = { imdb: 0, imdbVotes: null, tmdb: 0, tmdbVotes: null, rt: 0, mc: 0 };
            arr.forEach(function (x) {
                if (!x || !x.source) { return; }
                var v = (x.value != null) ? +x.value : (x.score != null ? +x.score : 0);
                var vt = parseVotes(x.votes);
                if (x.source === 'imdb') {
                    if (v > 0) { patch.imdb = Math.round(v * 10) / 10; }
                    if (vt !== null) { patch.imdbVotes = vt; }
                } else if (x.source === 'tmdb') {
                    var tv = v > 10 ? (v / 10) : v;
                    if (tv > 0) { patch.tmdb = Math.round(tv * 10) / 10; }
                    if (vt !== null) { patch.tmdbVotes = vt; }
                } else if (x.source === 'tomatoes' && v > 0) {
                    patch.rt = Math.round(v);
                } else if (x.source === 'metacritic' && v > 0) {
                    patch.mc = Math.round(v);
                }
            });
            saveRatingsEntry(imdbId, patch);
            return patch;
        }, function () { return null; });
    }

    var _posterVoteQueue = [], _posterVoteActive = 0, _posterVoteInflight = {}, _posterVoteTried = {};
    var POSTER_VOTE_RETRY_MS = 10 * 60 * 1000;
    function fetchVoteWithFallback(job) {
        var step = Promise.resolve(cachedRatings(job.id));
        if (omdbKey()) {
            step = step.then(function (r) {
                if (r && r.imdb > 0 && r.imdbVotes !== null) { return r; }
                return omdbTitleData(job.id, null).then(function () { return cachedRatings(job.id); }, function () { return cachedRatings(job.id); });
            });
        }
        if (getIntegrations().mdblist) {
            step = step.then(function (r) {
                if (r && r.imdb > 0 && r.imdbVotes !== null) { return r; }
                return mdblistTitleData(job.type, job.id, null).then(function () { return cachedRatings(job.id); }, function () { return cachedRatings(job.id); });
            });
        }
        if (tmdbKey()) {
            step = step.then(function (r) {
                if (r && (r.imdbVotes !== null || r.tmdbVotes !== null)) { return r; }
                return tmdbTurkishMeta(job.type, job.id, null, job.tmdbId).then(function () { return cachedRatings(job.id); }, function () { return cachedRatings(job.id); });
            });
        }
        return step;
    }
    function pumpPosterVotes() {
        while (_posterVoteActive < 4 && _posterVoteQueue.length) {
            (function (job) {
                _posterVoteActive++;
                fetchVoteWithFallback(job).then(function (res) {
                    if (!res || (!(res.imdb > 0) && res.imdbVotes === null && res.tmdbVotes === null)) {
                        _posterVoteTried[job.id] = Date.now();
                    }
                    _posterVoteActive--;
                    delete _posterVoteInflight[job.id];
                    job.cbs.forEach(function (cb) { try { cb(res || cachedRatings(job.id)); } catch (e) {} });
                    pumpPosterVotes();
                }, function () {
                    _posterVoteTried[job.id] = Date.now();
                    _posterVoteActive--;
                    delete _posterVoteInflight[job.id];
                    job.cbs.forEach(function (cb) { try { cb(cachedRatings(job.id)); } catch (e) {} });
                    pumpPosterVotes();
                });
            }(_posterVoteQueue.shift()));
        }
    }
    function fetchPosterImdb(type, imdbId, tmdbIdHint) {
        if (!imdbId || !/^tt\d+$/.test('' + imdbId)) { return Promise.resolve(null); }
        var cached = cachedRatings(imdbId);
        if (cached && cached.imdb > 0 && (cached.imdbVotes !== null || cached.tmdbVotes !== null)) { return Promise.resolve(cached); }
        if (!omdbKey() && !getIntegrations().mdblist && !tmdbKey()) { return Promise.resolve(cached || null); }
        var lastTried = _posterVoteTried[imdbId] || 0;
        if (lastTried && Date.now() - lastTried < POSTER_VOTE_RETRY_MS) { return Promise.resolve(cached || null); }
        return new Promise(function (resolve) {
            if (_posterVoteInflight[imdbId]) { _posterVoteInflight[imdbId].cbs.push(resolve); return; }
            var job = { type: type, id: imdbId, tmdbId: tmdbIdHint, cbs: [resolve] };
            _posterVoteInflight[imdbId] = job;
            _posterVoteQueue.push(job);
            pumpPosterVotes();
        });
    }

    // One request per season → { episodeNumber: imdbRatingString }.
    function omdbSeasonRatings(seriesImdb, season, cancel) {
        var key = omdbKey();
        if (!key || !seriesImdb) { return Promise.resolve(null); }
        return U.cachedJSON(_omdbCache, 'https://www.omdbapi.com/?apikey=' + encodeURIComponent(key) +
            '&i=' + encodeURIComponent(seriesImdb) + '&Season=' + encodeURIComponent(season), 12000, cancel)
            .then(function (r) {
                var map = {};
                if (r && r.Episodes) {
                    r.Episodes.forEach(function (ep) {
                        var n = parseInt(ep.Episode, 10);
                        if (!isNaN(n) && ep.imdbRating && ep.imdbRating !== 'N/A') { map[n] = ep.imdbRating; }
                    });
                }
                return map;
            }, function () { return null; });   // not kept: the next look tries again
    }

    // ---- Skip segments (TheIntroDB, then SkipDB, then IntroDB) ----
    // -> { intro, recap, credits, preview } arrays of {start,end} in seconds (null = open), or
    // null when none knows the title. TheIntroDB is asked first; SkipDB (skipdb.tv, open
    // crowdsourced data) and then IntroDB (introdb.app) fill in what it fails or lacks, a kind
    // of segment at a time, so an episode TheIntroDB only has the intro for still gets the
    // credits from one of the others.
    var SEG_KINDS = ['intro', 'recap', 'credits', 'preview'];
    // (times in ms; one that isn't a number counts as missing, a segment with neither is dropped,
    // and so is an empty one, ending where it starts or before: TheIntroDB has intros "ending
    // at 0:00", which would otherwise keep SkipDB's real one out)
    function msToSec(v) { return (typeof v === 'number' && isFinite(v) && v >= 0) ? v / 1000 : null; }
    function segsOf(arr) {
        return U.listOf(arr, 50).map(function (s) {
            return s ? { start: msToSec(s.start_ms), end: msToSec(s.end_ms) } : null;
        }).filter(function (x) { return x && (x.start !== null || x.end !== null) && !(x.end !== null && x.end <= (x.start || 0)); });
    }
    function introIdParts(type, id) {
        var parts = ('' + id).split(':');
        // anime by its MyAnimeList or Kitsu id ("mal:52991:1:3", "kitsu:46474:1", a film
        // "mal:28851"): AniSkip, by the episode's number within that entry (the last part)
        var am = /^(mal|kitsu):(\d+)$/.exec(parts[0] + ':' + (parts[1] || ''));
        if (am) { return { anime: { src: am[1], id: am[2], ep: parts.length >= 3 && /^\d+$/.test(parts[parts.length - 1]) ? +parts[parts.length - 1] : 1 } }; }
        if (!/^tt\d+$/.test(parts[0])) { return null; }
        // (an episode's id says so itself, "tt…:<season>:<episode>", whatever its catalog's type:
        // an anime catalog's "anime.series" too)
        var ep = parts.length >= 3 ? { season: parts[1], episode: parts[2] } : null;
        return { imdb: parts[0], ep: ep };
    }
    // GET https://api.theintrodb.org/v4/media?imdb_id=tt..[&season=&episode=][&duration_ms=]
    // (v4: answers keyed by the show's TheTVDB id, episodes in TheTVDB's default order; the
    // segments as v3 gave them. v2 and v3 stop on 18 Jan 2027.)
    function theIntroDb(q, durationMs) {
        var url = 'https://api.theintrodb.org/v4/media?imdb_id=' + encodeURIComponent(q.imdb);
        if (q.ep) { url += '&season=' + encodeURIComponent(q.ep.season) + '&episode=' + encodeURIComponent(q.ep.episode); }
        if (durationMs && durationMs > 0) { url += '&duration_ms=' + Math.floor(durationMs); }
        return U.getJSON(url, 10000).then(function (r) {
            if (!r) { return null; }
            return { intro: segsOf(r.intro), recap: segsOf(r.recap), credits: segsOf(r.credits), preview: segsOf(r.preview) };
        }, function () { return null; });
    }
    // GET https://api.skipdb.tv/api/segments?imdb_id=tt..[&season=&episode=][&duration=<sec>]
    // -> { segments: { intro, recap, outro, preview } }, each the best match or null.
    function skipDb(q, durationMs) {
        var url = 'https://api.skipdb.tv/api/segments?imdb_id=' + encodeURIComponent(q.imdb);
        if (q.ep) { url += '&season=' + encodeURIComponent(q.ep.season) + '&episode=' + encodeURIComponent(q.ep.episode); }
        if (durationMs && durationMs > 0) { url += '&duration=' + Math.round(durationMs / 1000); }
        return U.getJSON(url, 10000).then(function (r) {
            var sg = r && r.segments;
            if (!sg || typeof sg !== 'object') { return null; }
            function one(x) { return segsOf(x ? [x] : []); }
            return { intro: one(sg.intro), recap: one(sg.recap), credits: one(sg.outro), preview: one(sg.preview) };
        }, function () { return null; });
    }
    // GET https://api.introdb.app/segments?imdb_id=tt..(&season=&episode= | &is_movie=true)
    // -> { intro, recap, outro, post_credits }, each one segment or null (a scene after the
    // credits isn't something to skip: not used).
    function introDb(q) {
        var url = 'https://api.introdb.app/segments?imdb_id=' + encodeURIComponent(q.imdb) +
            (q.ep ? '&season=' + encodeURIComponent(q.ep.season) + '&episode=' + encodeURIComponent(q.ep.episode) : '&is_movie=true');
        return U.getJSON(url, 10000).then(function (r) {
            if (!r || typeof r !== 'object') { return null; }
            function one(x) { return segsOf(x ? [x] : []); }
            return { intro: one(r.intro), recap: one(r.recap), credits: one(r.outro), preview: [] };
        }, function () { return null; });
    }
    // GET https://api.aniskip.com/v2/skip-times/<MyAnimeList id>/<episode>?types[]=…&episodeLength=<s>
    // -> { found, results: [{ interval: { startTime, endTime }, skipType, episodeLength }] }: the
    // opening ("op", or "mixed-op") as the intro, the ending ("ed" / "mixed-ed") as credits, a
    // recap; of several, the one submitted for a copy closest in length to this one. (AniSkip
    // only takes TLS 1.3: a Tizen 3 TV can't reach it, and gets the IMDb-based sources only.)
    // An anime's other ids, from ARM (arm.haglund.dev: anime ids across sites, kept for the
    // session): { mal, imdb, season } — its MyAnimeList id for AniSkip, its IMDb id and season
    // for TheIntroDB / SkipDB / IntroDB. A MyAnimeList id still goes to AniSkip without it.
    var _animeIds = U.lru(200);
    // hints: the title's own ids, from its details ({ imdb, mal, season }: AIOMetadata gives them),
    // used before ARM, which a Tizen 3 TV can't reach (TLS 1.3 only, like AniSkip).
    function animeIds(a, hints) {
        var h = hints || {}, imdb = /^tt\d+$/.test('' + h.imdb) ? '' + h.imdb : null, mal = /^\d+$/.test('' + h.mal) ? '' + h.mal : (a.src === 'mal' ? a.id : null);
        var season = +h.season > 0 ? +h.season : 0;
        if (imdb && mal) { return Promise.resolve({ mal: mal, imdb: imdb, season: season || 1 }); }
        var key = a.src + ':' + a.id, known = _animeIds.get(key);
        if (known !== undefined) { return Promise.resolve(known); }
        var url = 'https://arm.haglund.dev/api/v2/ids?source=' + (a.src === 'mal' ? 'myanimelist' : 'kitsu') + '&id=' + a.id;
        return U.getJSON(url, 10000, 64 * 1024).then(function (r) {
            var o = r && typeof r === 'object' && !Array.isArray(r) ? r : {};
            var ids = { mal: /^\d+$/.test('' + o.myanimelist) ? '' + o.myanimelist : (a.src === 'mal' ? a.id : null),
                imdb: /^tt\d+$/.test('' + o.imdb) ? '' + o.imdb : null,
                season: +(o['thetvdb-season'] || o['themoviedb-season']) || 1, movie: /movie/i.test('' + o.media) };
            _animeIds.set(key, ids);
            return ids;
        }, function () { return { mal: a.src === 'mal' ? a.id : null, imdb: null, season: 1 }; });   // (not kept: asked again next time)
    }
    function aniSkip(mal, ep, durationMs) {
        return Promise.resolve(mal).then(function (mal) {
            if (!mal) { return null; }
            var len = durationMs > 0 ? Math.round(durationMs / 1000) : 0;
            var url = 'https://api.aniskip.com/v2/skip-times/' + mal + '/' + ep + '?types[]=op&types[]=ed&types[]=recap&types[]=mixed-op&types[]=mixed-ed&episodeLength=' + len;
            return U.getJSON(url, 10000).then(function (r) {
                if (!r || typeof r !== 'object') { return null; }
                var list = U.listOf(r.results, 50, function (v) { return v.interval && typeof v.interval.startTime === 'number' && typeof v.interval.endTime === 'number' && v.interval.endTime > v.interval.startTime; });
                function best(types) {
                    var c = list.filter(function (v) { return types.indexOf(v.skipType) !== -1; });
                    if (!c.length) { return []; }
                    c.sort(function (x, y) { return Math.abs((+x.episodeLength || 0) - len) - Math.abs((+y.episodeLength || 0) - len); });
                    return [{ start: Math.max(0, c[0].interval.startTime), end: c[0].interval.endTime }];
                }
                return { intro: best(['op', 'mixed-op']), recap: best(['recap']), credits: best(['ed', 'mixed-ed']), preview: [], from: { intro: 'AniSkip', recap: 'AniSkip', credits: 'AniSkip' } };
            }, function () { return null; });
        });
    }
    var SEG_SOURCES = [['TheIntroDB', theIntroDb], ['SkipDB', skipDb], ['IntroDB', introDb]];
    // asked (optional): an array told how each source answered, for Diagnostics ("SkipDB:
    // nothing", "IntroDB: credits"); out.from names the source of each kind it has.
    // ids (optional): the title's own ids from its details ({ imdb, mal, season }), for anime.
    function getIntroSegments(type, id, durationMs, asked, ids) {
        var q = introIdParts(type, id);
        if (!q) { return Promise.resolve(null); }
        if (q.anime) { return animeSegments(type, q.anime, durationMs, asked, ids); }
        return segChain(q, durationMs, asked, null);
    }
    // An anime: AniSkip first; what it doesn't give (on a Tizen 3 TV: everything, it can't be
    // reached), from the IMDb-based sources by the show's IMDb id, season and episode.
    function animeSegments(type, a, durationMs, asked, hints) {
        return animeIds(a, hints).then(function (ids) {
            return aniSkip(ids.mal, a.ep, durationMs).then(function (r) {
                var has = r ? SEG_KINDS.filter(function (k) { return r[k].length; }) : [];
                if (asked) { asked.push('AniSkip: ' + (!r ? 'no answer' : has.length ? has.join(', ') : 'nothing')); }
                var out = has.length ? r : null;
                if (!ids.imdb || has.length === SEG_KINDS.length - 1) { return out; }   // (all AniSkip has: intro, recap, credits)
                var q = { imdb: ids.imdb, ep: (type === 'movie' || ids.movie) ? null : { season: ids.season, episode: a.ep } };
                return segChain(q, durationMs, asked, out, 'as ' + ids.imdb + (q.ep ? ' S' + q.ep.season + 'E' + q.ep.episode : '') + ': ');
            });
        });
    }
    // TheIntroDB, then SkipDB, then IntroDB, each filling what the ones before lack (start: what
    // another source already gave, kept; note: what Diagnostics says before the first answer).
    function segChain(q, durationMs, asked, start, note) {
        var out = start ? { intro: start.intro, recap: start.recap, credits: start.credits, preview: start.preview, from: start.from || {} } : null;
        function from(i) {
            var missing = SEG_KINDS.filter(function (k) { return !(out && out[k] && out[k].length); });
            if (!missing.length || i >= SEG_SOURCES.length) { return Promise.resolve(out); }
            var name = SEG_SOURCES[i][0];
            return SEG_SOURCES[i][1](q, durationMs).then(function (more) {
                var has = more ? SEG_KINDS.filter(function (k) { return more[k].length; }) : [];
                if (asked) { asked.push((i === 0 && note ? note : '') + name + ': ' + (!more ? 'no answer' : has.length ? has.join(', ') : 'nothing')); }
                // (TheIntroDB knowing the title, even with nothing for it: an answer; from the
                // others, only the segments they have)
                if (more && (i === 0 || has.length)) {
                    out = out || { intro: [], recap: [], credits: [], preview: [], from: {} };
                    missing.forEach(function (k) { if (more[k].length) { out[k] = more[k]; out.from[k] = name; } });
                }
                return from(i + 1);
            });
        }
        return from(0);
    }

    // ---- Search ----
    // Titles for a name (a file on a USB drive): the movie / series search catalogs of the
    // addons you've installed, in your order (Settings › Addons), the first two. [meta] (each
    // with an IMDb id).
    function findTitles(type, query) {
        return getSearchCatalogs().then(function (cats) {
            cats = cats.filter(function (c) { return c.type === type && c.addon && !c.addon.__local && !c.addon.__impl; });
            var seen = {}, out = [];
            return U.settleAll(cats.slice(0, 2).map(function (c) {
                return function () { return getCatalog(c, { search: ('' + query).slice(0, 120) }); };
            }), 2).then(function (rs) {
                rs.forEach(function (r) {
                    if (!r.ok) { return; }
                    r.value.forEach(function (m) {
                        if (!m || !/^tt\d+$/.test(m.id) || seen[m.id]) { return; }
                        seen[m.id] = 1;
                        out.push(m);
                    });
                });
                if (!out.length && rs.length && rs.every(function (r) { return !r.ok; })) { throw (rs[0].error || new Error('search failed')); }
                return out;
            });
        });
    }

    // Catalogs (across addons) that declare support for the "search" extra.
    function getSearchCatalogs() {
        return loadAddons().then(function (addons) {
            var out = [];
            addons.forEach(function (addon) {
                (addon.manifest.catalogs || []).forEach(function (c) {
                    if (!c.type || !c.id || !supportsContent(c.type, c.id)) { return; }
                    var searchable = false;
                    if (c.extra && c.extra.length) {
                        searchable = c.extra.some(function (e) { return e && e.name === 'search'; });
                    }
                    if (!searchable && c.extraSupported) {
                        searchable = c.extraSupported.indexOf('search') !== -1;
                    }
                    if (searchable) { out.push({ addon: addon, type: c.type, id: c.id, def: c }); }
                });
            });
            return out;
        });
    }

    // What Search asks, as the Search rows: one source per catalog that can search, named
    // like its Home feed ("Series · Popular · Cinemeta"; a catalog just called "Search"
    // goes by its type and addon), and IPTV's groups as one source per type. Sources are
    // ordered and shown / hidden in Settings > Appearance > Search results.
    function searchSources() {
        return getSearchCatalogs().then(function (cats) {
            var out = [], local = {};
            cats.forEach(function (c) {
                if (c.addon && c.addon.__impl) {   // StremioK's own YouTube: "YouTube · Videos"
                    var nm = prettyType(c.type) + '  ·  ' + ((c.def && c.def.name) || c.id);
                    out.push({ key: catalogKey(c), cats: [c], title: nm, name: nm.replace(/  ·  /g, ' · '), pages: true });
                    return;
                }
                if (c.addon && c.addon.__local) {
                    if (!local[c.type]) {
                        local[c.type] = { key: 'iptv-search|' + c.type, cats: [], title: prettyType(c.type),
                            name: prettyType(c.type) + ' · tüm gruplar  ·  çalma listeleriniz', pages: false };
                        out.push(local[c.type]);
                    }
                    local[c.type].cats.push(c);
                    return;
                }
                var def = c.def || {}, label = def.name || c.id, addonName = (c.addon.manifest && c.addon.manifest.name) || 'Addon';
                var title = prettyType(c.type) + '  ·  ' + (/^search$/i.test(('' + label).trim()) ? '' : label + '  ·  ') + addonName;
                out.push({ key: catalogKey(c), cats: [c], title: title, name: title.replace(/  ·  /g, ' · '),
                    pages: (def.extra || []).some(function (e) { return e && e.name === 'skip'; }) || (def.extraSupported || []).indexOf('skip') !== -1 });
            });
            return out;
        });
    }
    var searchFeeds = feedList(SEARCH_FEEDS_KEY, searchSources, function (src) { return src.key; });

    // A source that's only a YouTube video id ({ ytId }, Stremio's own YouTube player: e.g.
    // YouTubio's "Stremio Player"): its YouTube page as its link, marked _yt, so it lists and
    // ranks like any source and plays through StremioK's YouTube service (as trailers do).
    // Returns the source (changed in place when it is one).
    var YT_ID = /^[A-Za-z0-9_-]{11}$/;
    function youTubeSource(s) {
        if (s && !s.url && typeof s.ytId === 'string' && YT_ID.test(s.ytId)) {
            s.url = 'https://www.youtube.com/watch?v=' + s.ytId;
            s._yt = true;
            s.ytPage = s.url;
        }
        return s;
    }

    // HTTP streams and BitTorrent v1 sources are supported by the TV-native engine.
    function isRemovedSource(s) {
        if (!s) { return false; }
        if (s._yt || (s.ytId && !s.url && !s.infoHash)) { return true; }
        var target = U.parseUrl(s.url || s.externalUrl);
        return !!(target && /^(?:[a-z0-9-]+[.])*(?:youtube[.]com|youtu[.]be)$/i.test(target.host));
    }
    function isPlayable(stream) {
        if (isRemovedSource(stream)) { return false; }
        if (typeof LocalMedia !== 'undefined' && LocalMedia.isLocalStream(stream)) { return true; }   // (a file on a USB drive: only one StremioK made)
        return !!(stream && ((typeof stream.url === 'string' && /^https?:\/\//i.test(stream.url)) ||
            (/^[a-f0-9]{40}$/i.test(stream.infoHash || '') &&
                ((typeof PhoneServer !== 'undefined' && PhoneServer.shouldUsePhone()) ||
                 (typeof NativeBridge !== 'undefined' && NativeBridge.available())))));
    }

    function streamLabel(stream) {
        var t = stream.title || stream.name || stream.description || 'Akış';
        return ('' + t).replace(/\n/g, ' ');
    }

    // Short first-line label (quality / addon tag), e.g. "MediaFusion 2160p".
    function streamName(stream) {
        var t = stream.name || stream.title || stream.description || 'Kaynak';
        return U.drawable(('' + t).split('\n')[0]).trim();   // (without characters the TV can't draw)
    }

    function humanSize(bytes) {
        if (!bytes || bytes <= 0) { return ''; }
        var u = ['B', 'KB', 'MB', 'GB', 'TB'], i = 0, n = bytes;
        while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
        return (n >= 10 ? Math.round(n) : n.toFixed(1)) + ' ' + u[i];
    }

    // File size from behaviorHints, or parsed from the title/description text.
    function streamSize(stream) {
        var b = stream.behaviorHints && stream.behaviorHints.videoSize;
        if (b) { return humanSize(b); }
        var txt = ('' + (stream.title || '') + ' ' + (stream.description || ''));
        var m = txt.match(/(\d+(?:[.,]\d+)?)\s?(TB|GB|MB)\b/i);
        return m ? (m[1].replace(',', '.') + ' ' + m[2].toUpperCase()) : '';
    }

    // The descriptive block (size, languages, seeds, etc. as the addon formats it).
    // Kept multi-line so details like MediaFusion's language list survive.
    function streamDescription(stream) {
        var d = '' + (stream.description || stream.title || '');
        if (!stream.name) {
            var parts = d.split('\n');
            if (parts.length > 1) { d = parts.slice(1).join('\n'); }
        }
        return U.drawable(d).trim();
    }

    // ---- What a source is (read from its name, file name and description) ----
    // { res: 2160|1440|1080|720|480|0, codec, bits10, hdr: 'dv-only'|'dv'|'hdr10p'|'hdr'|'',
    //   audio: [...], kind: 'remux'|'bluray'|'web'|'hdtv'|'cam'|'', cache: 1 cached / -1 not
    //   yet (debrid still downloading) / 0 unknown, container, size (bytes) }
    function tok(re) { return new RegExp('(^|[^a-z0-9])(' + re + ')(?=[^a-z0-9]|$)', 'i'); }
    var RX = {
        r2160: tok('2160p|4k|uhd'), r1440: tok('1440p'), r1080: tok('1080p|1080i'), r720: tok('720p'), r480: tok('576p|480p|360p|sd|dvdrip|dvd'),
        dv: tok('dv|dovi|dolby[ ._-]?vision'), hdr10p: /hdr10(\+|plus|p)/i, hdr: tok('hdr10|hdr|hlg'),
        av1: tok('av1|av01'), hevc: tok('hevc|hvc1|hev1|h[ .]?265|x265'), h264: tok('avc|avc1|h[ .]?264|x264'), bits10: tok('10[ ._-]?bit|hi10p'),
        hi10p: tok('hi10p|high[ ._-]+10'), bits8: tok('8[ ._-]?bit'),
        otherVideo: tok('vp0?[89]|mpeg[ ._-]?[124]|mp4v|vc[ ._-]?1|wvc1|wmv[123]?|xvid|divx|dx50|mjpeg|mjpg|h[ .]?263|s263'),
        atmos: tok('atmos'), truehd: tok('truehd|true[ ._-]hd'), dtshd: tok('dts[ ._-]?hd|dts[ ._-]?x|dts[ ._-]?ma|dts:x'), dts: tok('dts'),
        eac3: /(^|[^a-z0-9])(eac3|e-ac-3|ddp|dd\+|dolby digital plus)/i, ac3: tok('ac3|dd5[ .]?1|dd2[ .]?0|dd'), aac: tok('aac'), opus: tok('opus'), flac: tok('flac'),
        remux: tok('remux'), bluray: tok('blu[ ._-]?ray|bdrip|brrip|bdremux'), web: tok('web[ ._-]?dl|webrip|web'), hdtv: tok('hdtv|pdtv'),
        cam: tok('cam|hdcam|camrip|telesync|hdts|telecine|hdtc'),
        cached: /\[(rd|ad|pm|dl|tb|ed|oc|pr|dr|pp)\+\]|⚡|(^|[^a-z])(instant|cached)([^a-z]|$)/i,
        uncached: /\[(rd|ad|pm|dl|tb|ed|oc|pr|dr|pp) download\]|⏳|not[ ._-]cached|uncached/i
    };
    function sizeBytes(stream) {
        var b = stream.behaviorHints && stream.behaviorHints.videoSize;
        if (b) { return b; }
        var m = ('' + (stream.title || '') + ' ' + (stream.description || '') + ' ' + (stream.name || '')).match(/(\d+(?:[.,]\d+)?)\s?(TB|GB|MB)\b/i);
        if (!m) { return 0; }
        return parseFloat(m[1].replace(',', '.')) * ({ TB: 1099511627776, GB: 1073741824, MB: 1048576 })[m[2].toUpperCase()];
    }
    function parsePeerCount(stream) {
        if (stream && stream.swarm && isFinite(+stream.swarm.seeders) && +stream.swarm.seeders >= 0) {
            return +stream.swarm.seeders;
        }
        var t = '' + ((stream && stream.title) || '') + ' ' + ((stream && stream.description) || '') + ' ' + ((stream && stream.name) || '');
        var m = /(?:👤|👥|g[öo]nderen|seed(?:ers?)?)[:\s]*(\d+)/i.exec(t) ||
                /(\d+)\s*(?:👤|👥|g[öo]nderen|seed(?:ers?)?)/i.exec(t) ||
                /(?:^|[\s·|•])S[:\s]+(\d+)(?:\b|$)/.exec(t);
        return m ? +m[1] : null;
    }
    function torrentOptScore(stream, info) {
        info = info || streamInfo(stream || {});
        var score = 0;
        var peers = parsePeerCount(stream);
        if (peers !== null) {
            if (peers === 0) { score -= 120; }
            else if (peers < 5) { score += (-40 + peers * 6); }
            else { score += Math.min(115, Math.round(Math.log(peers + 1) * 22)); }
        }
        var gb = info.size > 0 ? info.size / 1073741824 : 0;
        if (gb > 0) {
            if (gb <= 2.5) { score += 30; }
            else if (gb <= 4.5) { score += 22; }
            else if (gb <= 7) { score += 10; }
            else if (gb <= 10) { score -= 5; }
            else if (gb <= 18) { score -= 25; }
            else { score -= 55; }
            score -= Math.min(20, gb * 1.1);
        }
        if (info.codec === 'h264') { score += 32; }
        else if (info.codec === 'hevc') { score -= 18; }
        else if (info.codec === 'av1') { score -= 150; }
        if (info.res >= 2160) { score -= 4; }
        else if (info.res >= 1440) { score += 4; }
        else if (info.res >= 1080) { score += 18; }
        else if (info.res >= 720) { score += 10; }
        else if (info.res > 0) { score -= 8; }
        if (info.kind === 'cam') { score -= 150; }
        else if (info.kind === 'remux') { score -= 15; }
        else if (info.kind === 'bluray' || info.kind === 'web') { score += 4; }
        return Math.round(score * 10) / 10;
    }
    function streamInfo(stream) {
        var bh = stream.behaviorHints || {};
        var path = '';
        try { path = decodeURIComponent(('' + (stream.url || '')).split('?')[0]); } catch (e) { path = '' + (stream.url || ''); }
        var t = [stream.name, stream.title, stream.description, bh.filename, path.split('/').pop()].join(' \n ');
        var i = { res: 0, codec: '', bits10: RX.bits10.test(t), hdr: '', audio: [], kind: '', cache: 0, container: '', size: sizeBytes(stream) };
        i.res = RX.r2160.test(t) ? 2160 : RX.r1440.test(t) ? 1440 : RX.r1080.test(t) ? 1080 : RX.r720.test(t) ? 720 : RX.r480.test(t) ? 480 : 0;
        var dv = RX.dv.test(t), hdr = RX.hdr.test(t), hdr10p = RX.hdr10p.test(t);
        i.hdr = dv ? ((hdr || hdr10p) ? 'dv' : 'dv-only') : hdr10p ? 'hdr10p' : hdr ? 'hdr' : '';
        i.codec = RX.av1.test(t) ? 'av1' : RX.hevc.test(t) ? 'hevc' : RX.h264.test(t) ? 'h264' : '';
        if (RX.atmos.test(t)) { i.audio.push('atmos'); }
        if (RX.truehd.test(t)) { i.audio.push('truehd'); }
        if (RX.dtshd.test(t)) { i.audio.push('dtshd'); } else if (RX.dts.test(t)) { i.audio.push('dts'); }
        if (RX.eac3.test(t)) { i.audio.push('eac3'); } else if (RX.ac3.test(t)) { i.audio.push('ac3'); }
        if (RX.aac.test(t)) { i.audio.push('aac'); }
        if (RX.opus.test(t)) { i.audio.push('opus'); }
        if (RX.flac.test(t)) { i.audio.push('flac'); }
        i.kind = RX.cam.test(t) ? 'cam' : RX.remux.test(t) ? 'remux' : RX.bluray.test(t) ? 'bluray' : RX.web.test(t) ? 'web' : RX.hdtv.test(t) ? 'hdtv' : '';
        i.cache = RX.uncached.test(t) ? -1 : RX.cached.test(t) ? 1 : 0;
        var ext = t.match(/\.(mkv|mp4|m4v|avi|webm|ts|m3u8)(?=\s|$)/im);
        i.container = ext ? (ext[1].toLowerCase() === 'm3u8' ? 'hls' : ext[1].toLowerCase() === 'm4v' ? 'mp4' : ext[1].toLowerCase()) : '';
        return i;
    }

    function videoCodecHint(text) {
        var av1 = RX.av1.test(text), hevc = RX.hevc.test(text), h264 = RX.h264.test(text) || RX.hi10p.test(text);
        var other = RX.otherVideo.test(text);
        if (Number(av1) + Number(hevc) + Number(h264) + Number(other) > 1) { return 'mixed'; }
        if (other) { return 'other'; }
        return av1 ? 'av1' : hevc ? 'hevc' : h264 ? 'h264' : '';
    }
    function videoDepthHint(text) {
        var bits8 = RX.bits8.test(text), bits10 = RX.bits10.test(text) || RX.hi10p.test(text);
        return bits8 ? (bits10 ? -1 : 8) : bits10 ? 10 : 0;
    }
    // A concrete filename takes precedence over a URL or addon label. Unknown and mixed
    // metadata stays visible unless it provides an unambiguous incompatible video hint.
    function incompatibleVideo(stream) {
        var filename = (stream.behaviorHints || {}).filename || '';
        var urlPath = /^https?:\/\/[^/?#]+\/([^?#]*)/i.exec(stream.url || '');
        var path = urlPath ? urlPath[1].split('/').pop() : '';
        try { path = decodeURIComponent(path); } catch (e) {}
        var labels = [stream.name, stream.title, stream.description].join('\n');
        var pathCodec = videoCodecHint(path), labelCodec = videoCodecHint(labels);
        var codec = videoCodecHint(filename) || pathCodec || labelCodec;
        if (codec === 'av1') { return 'AV1 video'; }
        if (codec !== 'h264') { return ''; }
        var depth = videoDepthHint(filename) || (!pathCodec || pathCodec === 'h264' ? videoDepthHint(path) : 0) ||
            (labelCodec === 'h264' ? videoDepthHint(labels) : 0);
        return depth === 10 ? '10-bit H.264 video' : '';
    }

    // ---- Formats: what plays on this TV (Settings > Formats) ----
    // Nothing is known up front. Each playback attempt records the formats of the source:
    // its video profile (resolution + codec + bit depth + HDR, e.g. "4K · HEVC · 10-bit ·
    // HDR10"), and each video / HDR / audio format and file type. Anything in a source that
    // plays (for a couple of seconds, not just opens) becomes "working".
    // A start that fails because of the format (not a dead link or the network) is blamed
    // on the video profile, audio and file type not yet known to work; video codecs and
    // HDR alone are never blamed, so a 4K HEVC file that won't play doesn't condemn the
    // 1080p HEVC ones that do. Something becomes "not working" after failing with two
    // different files, at least once as the only suspect. You can set any either way.
    var FORMATS_KEY = 'stremiok.formats';
    var FORMAT_LABELS = {
        'v:h264': ['Video', 'H.264 (AVC)'], 'v:hevc': ['Video', 'HEVC (H.265)'], 'v:av1': ['Video', 'AV1'], 'v:10bit': ['Video', '10-bit renk'],
        'h:hdr': ['HDR', 'HDR10 / HLG'], 'h:hdr10p': ['HDR', 'HDR10+'], 'h:dv': ['HDR', 'Dolby Vision (HDR destekli)'], 'h:dv-only': ['HDR', 'Yalnızca Dolby Vision'],
        'a:atmos': ['Ses', 'Dolby Atmos'], 'a:truehd': ['Ses', 'Dolby TrueHD'], 'a:dtshd': ['Ses', 'DTS-HD / DTS:X'], 'a:dts': ['Ses', 'DTS'],
        'a:eac3': ['Ses', 'Dolby Digital Plus (EAC3)'], 'a:ac3': ['Ses', 'Dolby Digital (AC3)'], 'a:aac': ['Ses', 'AAC'], 'a:opus': ['Ses', 'Opus'], 'a:flac': ['Ses', 'FLAC'],
        'c:mkv': ['Dosya', 'MKV'], 'c:mp4': ['Dosya', 'MP4'], 'c:avi': ['Dosya', 'AVI'], 'c:webm': ['Dosya', 'WebM'], 'c:ts': ['Dosya', 'MPEG-TS'], 'c:hls': ['Dosya', 'HLS akışı']
    };
    var PROFILE_RES = { 2160: '4K', 1440: '1440p', 1080: '1080p', 720: '720p', 480: 'SD', 0: 'Bilinmeyen çözünürlük' };
    var PROFILE_CODEC = { h264: 'H.264', hevc: 'HEVC', av1: 'AV1', '?': 'bilinmeyen kodek' };
    var PROFILE_HDR = { hdr: 'HDR10', hdr10p: 'HDR10+', dv: 'Dolby Vision + HDR', 'dv-only': 'Yalnızca Dolby Vision', sdr: 'SDR' };
    // "p:<res>|<codec>|<bits>|<hdr>", or null when neither resolution nor codec is known.
    // HDR is 10-bit even when the name doesn't say so.
    function profileKey(info) {
        if (!info.res && !info.codec) { return null; }
        return 'p:' + (info.res || 0) + '|' + (info.codec || '?') + '|' + ((info.bits10 || info.hdr) ? 10 : 8) + '|' + (info.hdr || 'sdr');
    }
    function formatLabel(key) {
        if (FORMAT_LABELS[key]) { return FORMAT_LABELS[key]; }
        if (key.indexOf('p:') === 0) {
            var p = key.slice(2).split('|');
            return ['Video profili', [PROFILE_RES[p[0]] || p[0] + 'p', PROFILE_CODEC[p[1]] || p[1], p[2] + '-bit', PROFILE_HDR[p[3]] || p[3]].join(' · ')];
        }
        return ['Diğer', key];
    }
    // What's playing, in short (the player, next to the duration): "4K · HEVC · 10-bit · HDR10 ·
    // Atmos · 5.1 · MKV". info: streamInfo's; actual (optional): what the TV's player reports —
    // { height, codec, audio, channels } — which wins over the name where it says.
    var SHORT_AUDIO = { atmos: 'Atmos', truehd: 'TrueHD', dtshd: 'DTS-HD', dts: 'DTS', eac3: 'DD+', ac3: 'DD', aac: 'AAC', opus: 'Opus', flac: 'FLAC' };
    function formatTags(info, actual) {
        info = info || {}; actual = actual || {};
        var h = +actual.height || 0, res = h ? (h >= 1800 ? 2160 : h >= 1300 ? 1440 : h >= 900 ? 1080 : h >= 650 ? 720 : 480) : info.res;
        var codec = ('' + (actual.codec || '')).toLowerCase(), out = [];
        codec = /hevc|h265|hvc|hev/.test(codec) ? 'hevc' : /av01|av1/.test(codec) ? 'av1' : /avc|h264/.test(codec) ? 'h264' : info.codec;
        if (res) { out.push(PROFILE_RES[res] || res + 'p'); }
        if (codec) { out.push(PROFILE_CODEC[codec] || codec.toUpperCase()); }
        if (info.bits10 || info.hdr) { out.push('10-bit'); }
        if (info.hdr) { out.push({ hdr: 'HDR10', hdr10p: 'HDR10+', dv: 'Dolby Vision', 'dv-only': 'Dolby Vision' }[info.hdr]); }
        var a = ('' + (actual.audio || '')).toLowerCase(), aud = (info.audio || []).slice();
        var heard = /eac3|ec-3|ec3/.test(a) ? 'eac3' : /ac3|ac-3/.test(a) ? 'ac3' : /dts/.test(a) ? 'dts' : /aac|mp4a/.test(a) ? 'aac' : /opus/.test(a) ? 'opus' : /flac/.test(a) ? 'flac' : /truehd|mlp/.test(a) ? 'truehd' : '';
        if (heard && aud.indexOf(heard) === -1) { aud = aud.filter(function (x) { return x === 'atmos'; }).concat([heard]); }
        aud.slice(0, 2).forEach(function (x) { out.push(SHORT_AUDIO[x] || x); });
        var ch = +actual.channels || 0;
        if (ch) { out.push(ch === 6 ? '5.1' : ch === 8 ? '7.1' : ch === 2 ? 'Stereo' : ch === 1 ? 'Mono' : ch + 'ch'); }
        if (info.container && info.container !== 'hls') { out.push(info.container.toUpperCase()); }
        return out.join(' · ');
    }
    function formatKeys(info) {
        var k = [], pk = profileKey(info);
        if (pk) { k.push(pk); }
        if (info.codec) { k.push('v:' + info.codec); }
        if (info.bits10) { k.push('v:10bit'); }
        if (info.hdr) { k.push('h:' + info.hdr); }
        info.audio.forEach(function (a) { k.push('a:' + a); });
        if (info.container) { k.push('c:' + info.container); }
        return k;
    }
    var BLAMED = /^[pac]:/;   // what a failed start can be blamed on (see above)
    // Only an explicit AVPlay format rejection is evidence against a format.
    function isFormatError(err) {
        return /^PLAYER_ERROR_(?:NOT_SUPPORTED_(?:FILE|FORMAT)|(?:AUDIO|VIDEO)_CODEC_NOT_SUPPORTED)$/.test(err || '');
    }
    function formatsAll() { return U.store.get(FORMATS_KEY, {}) || {}; }
    function formatStatus(key, all) {
        var f = (all || formatsAll())[key];
        if (!f) { return 'unknown'; }
        if (f.set) { return f.set; }
        if (f.ok > 0) { return 'ok'; }
        return (f.fail >= 2 && f.sole >= 1) ? 'bad' : 'unknown';
    }
    // started: it played. Else it failed to start: err (the player's error) and file
    // (the same file failing again counts once). With automatic "Not working" switched
    // off, failures aren't recorded (what's known stays; what plays still counts).
    function recordFormats(keys, started, err, file) {
        if (!keys || !keys.length) { return; }
        if (!started && (!getPrefs().formatsAuto || !isFormatError(err))) { return; }
        var all = formatsAll(), now = Date.now();
        var suspects = started ? [] : keys.filter(function (k) { return BLAMED.test(k) && formatStatus(k, all) !== 'ok'; });
        keys.forEach(function (k) {
            var f = all[k] || (all[k] = { ok: 0, fail: 0, sole: 0 });
            if (started) { f.ok++; f.at = now; return; }
            if (suspects.indexOf(k) === -1) { if (!f.at) { f.at = now; } return; }   // known to work: not blamed
            f.at = now;
            if (file && f.lastFail === file) { return; }
            f.lastFail = file || null;
            f.fail++;
            if (suspects.length === 1) { f.sole = (f.sole || 0) + 1; }             // the only possible cause
        });
        U.store.set(FORMATS_KEY, all);
    }
    function setFormat(key, status) {   // 'ok' | 'bad'
        var all = formatsAll(), f = all[key] || (all[key] = { ok: 0, fail: 0, sole: 0 });
        f.set = status; f.at = f.at || Date.now();
        U.store.set(FORMATS_KEY, all);
    }
    function resetFormats() { U.store.remove(FORMATS_KEY); }   // (allowed resolutions are kept)

    // Allowed resolutions: yours to set (all allowed to begin with). A source at one that
    // isn't goes with the "Not working" ones: bottom of the list, never Play best / Next.
    var RES_KEY = 'stremiok.resblock';
    var RES_CHOICES = [[2160, '4K'], [1440, '1440p'], [1080, '1080p'], [720, '720p'], [480, 'SD'], [0, 'Bilinmiyor']];
    function resBucket(res) { return res >= 2160 ? 2160 : res >= 1440 ? 1440 : res >= 1080 ? 1080 : res >= 720 ? 720 : res > 0 ? 480 : 0; }
    function resList() {
        var off = U.store.get(RES_KEY, {}) || {};
        return RES_CHOICES.map(function (r) { return { res: r[0], label: r[1], allowed: !off[r[0]] }; });
    }
    function setResAllowed(res, on) {
        var off = U.store.get(RES_KEY, {}) || {};
        if (on) { delete off[res]; } else { off[res] = true; }
        U.store.set(RES_KEY, off);
    }
    // This source's resolution when it isn't allowed ("4K"), else ''.
    function blockedRes(stream, info) {
        var off = U.store.get(RES_KEY, {}) || {}, b = resBucket((info || streamInfo(stream)).res);
        if (!off[b]) { return ''; }
        for (var i = 0; i < RES_CHOICES.length; i++) { if (RES_CHOICES[i][0] === b) { return RES_CHOICES[i][1]; } }
        return '';
    }
    // Formats of this source marked "not working" (labels), empty when none.
    function badFormats(stream, info) {
        var all = formatsAll();
        return formatKeys(info || streamInfo(stream)).filter(function (k) { return formatStatus(k, all) === 'bad'; })
            .map(function (k) { return formatLabel(k)[1]; });
    }
    function formatList() {
        var all = formatsAll();
        return Object.keys(all).map(function (k) {
            var f = all[k], l = formatLabel(k), p = k.indexOf('p:') === 0 ? k.slice(2).split('|') : null;
            return { key: k, group: l[0], label: l[1], order: p ? -(+p[0] || 0) : 0, ok: f.ok || 0, fail: f.fail || 0, set: f.set || null, status: formatStatus(k, all) };
        });
    }

    function trimRuntimeCaches() {
        var now = Date.now();
        // Prune expired or excess stream lists while preserving Home catalogs & loaded poster cache.
        _streamOrder = _streamOrder.filter(function (k) {
            var e = _streamCache[k];
            if (!e || (e.at && now - e.at > STREAM_TTL)) { delete _streamCache[k]; return false; }
            return true;
        });
        while (_streamOrder.length > 10) { delete _streamCache[_streamOrder.shift()]; }
        while (_metaOrder.length > 12) { delete _metaCache[_metaOrder.shift()]; }
    }

    return {
        sourceHealth: sourceHealth,
        trimRuntimeCaches: trimRuntimeCaches,
        DEFAULT_ADDONS: DEFAULT_ADDONS, prettyType: prettyType,
        addonUrlProblem: function (v) { return U.urlProblem(v); },
        getAddonUrls: getAddonUrls, manifestProblem: function (url) { return _manifestProblem[url] || ''; }, manifestDetail: function (url) { return _manifestDetail[url] || ''; }, addAddon: addAddon, removeAddon: removeAddon, moveAddon: moveAddon, streamNotes: streamNotes, keepSource: keepSource, forgetSource: forgetSource, sourceId: sourceId, hasStreamAddons: hasStreamAddons, thirdPartyNote: thirdPartyNote, refreshAddons: refreshAddons, refreshAddon: refreshAddon,
        getIntegrations: getIntegrations, setIntegration: setIntegration, getPrefs: getPrefs, setPref: setPref, addonLogo: addonLogo,
        getIntroSegments: getIntroSegments,
        trGenre: trGenre, trCatalogLabel: trCatalogLabel,
        LANGS: LANGS, uiLang: uiLang, setUiLang: setUiLang, metaLang: metaLang, isLangSet: isLangSet, langLabel: langLabel, t: t,
        hasTmdbKey: function () { return !!tmdbKey(); },
        hasVotesApi: function () { return !!(omdbKey() || getIntegrations().mdblist || tmdbKey()); },
        MIN_RATING_VOTES: MIN_RATING_VOTES, parseVotes: parseVotes,
        cachedRatings: cachedRatings, getAllRatings: getAllRatings, omdbTitleData: omdbTitleData, fetchPosterImdb: fetchPosterImdb,
        tmdbTurkishMeta: tmdbTurkishMeta, cachedTurkishMeta: cachedTurkishMeta,
        tmdbValidate: tmdbValidate, mdblistValidate: mdblistValidate, omdbValidate: omdbValidate,
        tmdbFindTvId: tmdbFindTvId, tmdbSeasonEpisodes: tmdbSeasonEpisodes, cachedSeasonEpisodes: cachedSeasonEpisodes, cachedImdbId: cachedImdbId, tmdbImg: tmdbImg,
        tmdbTitleExtras: tmdbTitleExtras, tmdbExtrasById: tmdbExtrasById, tmdbEpisodeCast: tmdbEpisodeCast, tmdbEpisodeTrailer: tmdbEpisodeTrailer, setHideWords: setHideWords, hideWordHit: hideWordHit, normalizeAddonUrl: normalizeManifestUrl, debridOf: debridOf, addonOrigin: addonOrigin, setAddonOrigin: setAddonOrigin, parseSetupList: parseSetupList, applySetupEntries: applySetupEntries, sizeLimitHit: sizeLimitHit, setSizeLimit: setSizeLimit, gbText: gbText, runtimeMinutes: runtimeMinutes, tmdbPeople: tmdbPeople, tmdbPerson: tmdbPerson, tmdbBrowse: tmdbBrowse, tmdbTitleTrailers: tmdbTitleTrailers, tmdbProviders: tmdbProviders, tmdbProvidersKept: tmdbProvidersKept, tmdbGenres: tmdbGenres, tmdbWhereToWatch: tmdbWhereToWatch, watchRegion: watchRegion, autoWatchRegion: autoWatchRegion, tmdbImdbId: tmdbImdbId, findFilm: findFilm, resolveExternalMeta: resolveExternalMeta, hasTmdb: function () { return !!tmdbKey(); },
        mdblistRatings: mdblistRatings,
        omdbSeasonRatings: omdbSeasonRatings,
        loadAddons: loadAddons, listCatalogs: listCatalogs, getCatalog: getCatalog,
        catalogsForHome: catalogsForHome, listCatalogsOrdered: listCatalogsOrdered,
        catalogKey: catalogKey, moveFeed: moveFeed, toggleFeed: toggleFeed, isFeedHidden: isFeedHidden,
        getMeta: getMeta, getStreams: getStreams, prefetchStreams: prefetchStreams, dedupeStreams: dedupeStreams,
        getSubtitles: getSubtitles,
        getSearchCatalogs: getSearchCatalogs, findTitles: findTitles,
        addonsChanged: function () { _loaded = null; },   // (StremioK's own YouTube catalogs changed)
        setAllowLocal: function (on) { setPref('allowLocal', !!on); var kept = _loaded; configChanged(); _loaded = kept; },
        getRanking: getRanking, moveRanking: moveRanking, toggleRanking: toggleRanking,
        setPlayedFirst: setPlayedFirst, resetRanking: resetRanking,
        feedSourcesOrdered: function () { return sourceFeeds.ordered(); },
        moveFeedSource: function (key, dir) { return sourceFeeds.move(key, dir).then(sourcesChanged); },
        toggleFeedSource: function (key) { sourceFeeds.toggle(key); sourcesChanged(); },
        isFeedSourceOff: function (key) { return sourceFeeds.isHidden(key); },
        searchSourcesOrdered: function () { return searchFeeds.ordered(); },
        searchSourcesForSearch: function () { return searchFeeds.visible(); },
        moveSearchFeed: function (key, dir) { return searchFeeds.move(key, dir); },
        toggleSearchFeed: function (key) { searchFeeds.toggle(key); },
        isSearchFeedHidden: function (key) { return searchFeeds.isHidden(key); },
        isPlayable: isPlayable, youTubeSource: youTubeSource, streamLabel: streamLabel, streamName: streamName,
        streamSize: streamSize, streamDescription: streamDescription,
        streamInfo: streamInfo, parsePeerCount: parsePeerCount, streamSizeBytes: sizeBytes, torrentOptScore: torrentOptScore, incompatibleVideo: incompatibleVideo, isFormatError: isFormatError,
        formatTags: formatTags, formatKeys: formatKeys, recordFormats: recordFormats, setFormat: setFormat,
        resetFormats: resetFormats, badFormats: badFormats, formatList: formatList,
        resList: resList, setResAllowed: setResAllowed, blockedRes: blockedRes,
        importSetupList: importSetupList, savedManifest: savedManifest, isAddonOff: isAddonOff, setAddonOff: setAddonOff, onIptvReady: onIptvReady, streamListenerCount: function (type, id) { var e = _streamCache[type + ':' + id]; return e ? e.listeners.length : 0; },
        supportsContent: supportsContent, isRemovedSource: isRemovedSource,
        iptvGetPlaylists: iptvGetPlaylists, iptvAddPlaylist: iptvAddPlaylist,
        iptvUpdatePlaylist: iptvUpdatePlaylist, iptvRemovePlaylist: iptvRemovePlaylist,
        iptvRenamePlaylist: iptvRenamePlaylist, iptvSetPlaylistGuide: iptvSetPlaylistGuide, iptvAddXtream: iptvAddXtream, iptvSetXtreamFormat: iptvSetXtreamFormat, iptvSetPlaylistOff: iptvSetPlaylistOff, iptvMovePlaylist: iptvMovePlaylist, iptvLabel: iptvLabel,
        iptvLoad: iptvLoad, iptvStatus: iptvStatus, iptvReload: iptvReload
    };
})();
