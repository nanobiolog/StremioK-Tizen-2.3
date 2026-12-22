/* Phone Torrent Server LAN client (ES5, Tizen 2.3 compatible).
   Global namespace: PhoneServer
   Discovers the Android companion APK on the same Wi-Fi/Ethernet subnet, registers
   this TV client so the phone can select it, and offloads BitTorrent buffering/streaming
   to the phone while keeping catalogs, posters, subtitles, and metadata on the TV. */
var PhoneServer = (function () {
    'use strict';

    var STORE_KEY = 'stremiok.phone';
    var DEFAULT_PORT = 18420;
    var FALLBACK_PORTS = [18421, 18422, 18423, 18424];
    var SCAN_CONCURRENCY = 28;
    var SCAN_TIMEOUT_MS = 650;
    var KNOWN_TIMEOUT_MS = 1800;
    var HEARTBEAT_MS = 6000;
    var RESCAN_MS = 28000;
    var EXTRA_TRACKERS = [
        'udp://tracker.opentrackr.org:1337/announce',
        'udp://open.stealth.si:80/announce',
        'udp://tracker.torrent.eu.org:451/announce',
        'udp://explodie.org:6969/announce',
        'udp://open.demonii.com:1337/announce',
        'udp://exodus.desync.com:6969/announce',
        'udp://tracker.dler.org:6969/announce',
        'udp://tracker1.bt.moack.co.kr:80/announce'
    ];

    var _listeners = [];
    var _thermalListeners = [];
    var _started = false;
    var _heartbeatTimer = null;
    var _rescanTimer = null;
    var _scanToken = null;
    var _missCount = 0;
    var _localIp = '';
    var _activeSessionId = '';
    var _state = {
        connected: false,
        scanning: false,
        scanPct: 0,
        scanMsg: '',
        url: '',
        info: null,
        latencyMs: 0,
        selected: false,
        lastSeenAt: 0,
        lastError: ''
    };

    function randomId() {
        var chars = '0123456789abcdef', out = 'tv-', i;
        for (i = 0; i < 12; i++) { out += chars.charAt(Math.floor(Math.random() * chars.length)); }
        return out;
    }

    function loadCfg() {
        var raw = (typeof U !== 'undefined' && U.store) ? U.store.get(STORE_KEY, {}) : {};
        if (!raw || typeof raw !== 'object') { raw = {}; }
        var mode = raw.mode === 'phone' || raw.mode === 'tv' ? raw.mode : 'auto';
        var cid = (typeof raw.clientId === 'string' && raw.clientId.length >= 4) ? raw.clientId : randomId();
        var cfg = {
            mode: mode,
            manualUrl: typeof raw.manualUrl === 'string' ? raw.manualUrl : '',
            lastUrl: typeof raw.lastUrl === 'string' ? raw.lastUrl : '',
            showBadge: raw.showBadge !== false,
            autoScan: raw.autoScan !== false,
            clientId: cid
        };
        if (raw.clientId !== cid) { saveCfg(cfg); }
        return cfg;
    }

    function saveCfg(cfg) {
        if (typeof U !== 'undefined' && U.store) { U.store.set(STORE_KEY, cfg); }
    }

    function getPrefs() { return loadCfg(); }

    function setPref(key, val) {
        var cfg = loadCfg();
        cfg[key] = val;
        saveCfg(cfg);
        emit();
        if (key === 'manualUrl' && val) { connectDirect(val); }
        if (key === 'mode' && val === 'tv') {
            if (_scanToken) { _scanToken.cancel(); _scanToken = null; }
            _state.scanning = false;
            emit();
        }
        return cfg;
    }

    function onChange(fn) {
        if (typeof fn === 'function' && _listeners.indexOf(fn) === -1) { _listeners.push(fn); }
        return function () {
            var i = _listeners.indexOf(fn);
            if (i !== -1) { _listeners.splice(i, 1); }
        };
    }

    function emit() {
        var snap = getState();
        var list = _listeners.slice();
        for (var i = 0; i < list.length; i++) {
            try { list[i](snap); } catch (e) {}
        }
    }

    function getState() {
        return {
            connected: _state.connected,
            scanning: _state.scanning,
            scanPct: _state.scanPct,
            scanMsg: _state.scanMsg,
            url: _state.url,
            info: _state.info,
            latencyMs: _state.latencyMs,
            selected: _state.selected,
            lastSeenAt: _state.lastSeenAt,
            lastError: _state.lastError,
            localIp: _localIp,
            mode: loadCfg().mode
        };
    }

    function normalizeServerUrl(input) {
        var s = ('' + (input || '')).replace(/^\s+|\s+$/g, '');
        if (!s) { return ''; }
        if (!/^https?:\/\//i.test(s)) { s = 'http://' + s; }
        s = s.replace(/\/+$/, '');
        var m = s.match(/^(http:\/\/)([^\/:?#]+)(?::(\d{1,5}))?$/i);
        if (!m) { return ''; }
        var host = m[2].toLowerCase();
        if (!/^[a-z0-9._-]+$/i.test(host)) { return ''; }
        var port = m[3] ? parseInt(m[3], 10) : DEFAULT_PORT;
        if (!port || port < 1 || port > 65535) { return ''; }
        return 'http://' + host + ':' + port;
    }

    function urlProblem(input) {
        var s = ('' + (input || '')).replace(/^\s+|\s+$/g, '');
        if (!s) { return null; }
        return normalizeServerUrl(s) ? null : 'Geçerli bir adres girin (ör. 192.168.1.25:18420)';
    }

    function xhrJson(method, url, body, timeoutMs, cancel) {
        return new Promise(function (resolve, reject) {
            if (cancel && cancel.cancelled) {
                var ce = new Error('İptal edildi'); ce.cancelled = true; reject(ce); return;
            }
            var xhr = new XMLHttpRequest();
            var done = false, off = null;
            var startedAt = Date.now();
            function finish(err, val) {
                if (done) { return; }
                done = true;
                if (off) { off(); off = null; }
                if (err) { reject(err); } else { resolve(val); }
            }
            if (cancel && cancel.onCancel) {
                off = cancel.onCancel(function () {
                    if (done) { return; }
                    try { xhr.abort(); } catch (e0) {}
                    var ae = new Error('İptal edildi'); ae.cancelled = true; finish(ae);
                });
            }
            try {
                xhr.open(method, url, true);
                xhr.timeout = timeoutMs || 2500;
                if (body !== null && body !== undefined) {
                    xhr.setRequestHeader('Content-Type', 'application/json');
                }
            } catch (e1) {
                finish(e1); return;
            }
            xhr.onreadystatechange = function () {
                if (xhr.readyState !== 4 || done) { return; }
                if (xhr.status >= 200 && xhr.status < 300) {
                    try {
                        var data = xhr.responseText ? JSON.parse(xhr.responseText) : {};
                        finish(null, { data: data, latencyMs: Math.max(1, Date.now() - startedAt) });
                    } catch (e2) {
                        finish(new Error('Geçersiz JSON yanıtı'));
                    }
                } else {
                    var herr = new Error('HTTP ' + (xhr.status || 0));
                    if (xhr.responseText) {
                        try {
                            var j = JSON.parse(xhr.responseText);
                            if (j && j.error) { herr.message = '' + j.error; }
                        } catch (ignore) {}
                    }
                    finish(herr);
                }
            };
            xhr.ontimeout = function () { finish(new Error('Zaman aşımı')); };
            xhr.onerror = function () { finish(new Error('Ağ hatası')); };
            try {
                xhr.send(body !== null && body !== undefined ? JSON.stringify(body) : null);
            } catch (e3) {
                finish(e3);
            }
        });
    }

    function validIpv4(ip) {
        if (typeof ip !== 'string') { return ''; }
        var p = ip.replace(/^\s+|\s+$/g, '').split('.');
        if (p.length !== 4) { return ''; }
        for (var i = 0; i < 4; i++) {
            var n = parseInt(p[i], 10);
            if (isNaN(n) || n < 0 || n > 255 || '' + n !== p[i]) { return ''; }
        }
        if (p[0] === '0' || p[0] === '127') { return ''; }
        return ip;
    }

    function detectLocalIp() {
        return new Promise(function (resolve) {
            var resolved = false;
            function done(ip) {
                if (resolved) { return; }
                resolved = true;
                var v = validIpv4(ip);
                if (v) { _localIp = v; }
                resolve(v || _localIp || '');
            }
            try {
                if (window.webapis && webapis.network && typeof webapis.network.getIp === 'function') {
                    var direct = validIpv4(webapis.network.getIp());
                    if (direct) { done(direct); return; }
                }
            } catch (e0) {}
            try {
                if (window.tizen && tizen.systeminfo && typeof tizen.systeminfo.getPropertyValue === 'function') {
                    var pending = 2;
                    var onNet = function (info) {
                        var ip = info && validIpv4(info.ipAddress);
                        if (ip) { done(ip); return; }
                        if (--pending <= 0) { done(''); }
                    };
                    var onErr = function () { if (--pending <= 0) { done(''); } };
                    setTimeout(function () { done(''); }, 1200);
                    tizen.systeminfo.getPropertyValue('WIFI_NETWORK', onNet, onErr);
                    tizen.systeminfo.getPropertyValue('ETHERNET_NETWORK', onNet, onErr);
                    return;
                }
            } catch (e1) {}
            done('');
        });
    }

    function getTvModel() {
        try {
            if (window.webapis && webapis.productinfo) {
                if (typeof webapis.productinfo.getRealModel === 'function') {
                    var rm = webapis.productinfo.getRealModel();
                    if (rm) { return 'Samsung ' + rm; }
                }
                if (typeof webapis.productinfo.getModel === 'function') {
                    var m = webapis.productinfo.getModel();
                    if (m) { return 'Samsung ' + m; }
                }
            }
        } catch (e) {}
        return 'Samsung Tizen TV';
    }

    function appVersion() {
        try {
            var tag = document.querySelector('script[src*="phone-server.js"]');
            var m = tag && /[?&]v=([^&]+)/.exec(tag.getAttribute('src') || '');
            if (m) { return m[1]; }
        } catch (e) {}
        return '2.5.6';
    }

    function tvIdentity() {
        var cfg = loadCfg();
        var np = null;
        try {
            if (typeof Player !== 'undefined' && Player.getRemoteState) { np = Player.getRemoteState(); }
        } catch (e0) {}
        return {
            clientId: cfg.clientId,
            name: getTvModel(),
            model: getTvModel(),
            ip: _localIp || '',
            resolution: (window.innerWidth || 1920) + 'x' + (window.innerHeight || 1080),
            platform: 'Tizen 2.3',
            version: appVersion(),
            nowPlaying: np
        };
    }

    function onThermalSwitch(fn) {
        if (typeof fn === 'function' && _thermalListeners.indexOf(fn) === -1) { _thermalListeners.push(fn); }
        return function () {
            var i = _thermalListeners.indexOf(fn);
            if (i !== -1) { _thermalListeners.splice(i, 1); }
        };
    }

    function emitThermalSwitch(info) {
        var list = _thermalListeners.slice();
        for (var i = 0; i < list.length; i++) {
            try { list[i](info); } catch (e) {}
        }
    }

    function isPrivateLanUrl(url) {
        var m = ('' + (url || '')).match(/^http:\/\/(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?::\d+)?(?:\/|$)/i);
        if (!m) { return false; }
        var a = +m[1], b = +m[2];
        return a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || a === 127;
    }

    var _keysPushedForUrl = '';
    function pushKeysLan(url, force) {
        if (!url || !isPrivateLanUrl(url)) { return; }
        if (!force && _keysPushedForUrl === url) { return; }
        if (typeof Stremio === 'undefined' || !Stremio.getIntegrations) { return; }
        var integ = Stremio.getIntegrations() || {};
        var playlists = [];
        try {
            if (Stremio.iptvGetPlaylists) {
                Stremio.iptvGetPlaylists().forEach(function (pl) { if (pl && pl.url) { playlists.push(pl.url); } });
            }
        } catch (e0) {}
        var addons = [];
        try {
            if (Stremio.getAddonUrls) { addons = Stremio.getAddonUrls().slice(0, 20); }
        } catch (e1) {}
        var hasAny = !!(integ.tmdb || integ.mdblist || integ.omdb || playlists.length || addons.length);
        if (!hasAny) { return; }
        _keysPushedForUrl = url;
        xhrJson('POST', url + '/api/client/sync-keys', {
            clientId: loadCfg().clientId,
            tmdb: integ.tmdb || '',
            mdblist: integ.mdblist || '',
            omdb: integ.omdb || '',
            playlists: playlists.slice(0, 6),
            addons: addons
        }, 3500, null).then(function () {
            if (force && typeof U !== 'undefined' && U.toast) { U.toast('Keys synced to phone (LAN only)', 2200); }
        }, function () {
            if (!force) { _keysPushedForUrl = ''; }
        });
    }

    function adjustTvVolume(action) {
        var ac = window.tizen && tizen.tvaudiocontrol;
        if (!ac) {
            if (typeof U !== 'undefined' && U.toast) { U.toast('TV audio API unavailable', 1600); }
            return;
        }
        try {
            if (action === 'VOL_UP' || action === 'VOLUME_UP') {
                if (ac.setVolumeUp) { ac.setVolumeUp(); }
                else { ac.setVolume(Math.min(100, (ac.getVolume ? ac.getVolume() : 0) + 1)); }
                var vUp = '';
                try { if (ac.getVolume) { vUp = ': ' + ac.getVolume(); } } catch (e1) {}
                if (typeof U !== 'undefined' && U.toast) { U.toast('Volume' + vUp, 1200); }
                return;
            }
            if (action === 'VOL_DOWN' || action === 'VOLUME_DOWN') {
                if (ac.setVolumeDown) { ac.setVolumeDown(); }
                else { ac.setVolume(Math.max(0, (ac.getVolume ? ac.getVolume() : 0) - 1)); }
                var vDn = '';
                try { if (ac.getVolume) { vDn = ': ' + ac.getVolume(); } } catch (e2) {}
                if (typeof U !== 'undefined' && U.toast) { U.toast('Volume' + vDn, 1200); }
                return;
            }
            if (action === 'MUTE') {
                var nextMute = !ac.isMute();
                ac.setMute(nextMute);
                if (typeof U !== 'undefined' && U.toast) { U.toast(nextMute ? 'Muted' : 'Unmuted', 1200); }
                return;
            }
        } catch (e) {
            if (typeof U !== 'undefined' && U.toast) {
                U.toast('Volume error: ' + ((e && (e.name || e.message)) || 'denied'), 2200);
            }
        }
    }

    var _activeInputEl = null;
    var _inputPromptSeq = 0;

    function pushNowPlayingSoon(inputPrompt) {
        if (!_state.connected || !_state.url || !isPrivateLanUrl(_state.url)) { return; }
        var np = null;
        try { if (typeof Player !== 'undefined' && Player.getRemoteState) { np = Player.getRemoteState(); } } catch (e) {}
        var body = { clientId: loadCfg().clientId, nowPlaying: np || { active: false } };
        if (inputPrompt) { body.inputPrompt = inputPrompt; }
        xhrJson('POST', _state.url + '/api/client/now-playing', body, 2500, null).catch(function () {});
    }

    function notifyInput(el, opts) {
        if (!el) { return; }
        opts = opts || {};
        _activeInputEl = el;
        _inputPromptSeq = Date.now();
        pushNowPlayingSoon({
            active: true,
            id: _inputPromptSeq,
            title: opts.title || (opts.isSearch || el.id === 'search-input' ? 'Search on TV' : 'Type on TV'),
            hint: el.placeholder || 'Type text…',
            value: '' + (el.value || ''),
            isSearch: !!(opts.isSearch || el.id === 'search-input')
        });
    }

    function handleCommand(cmd) {
        if (!cmd || typeof cmd !== 'object') { return; }
        if (cmd.type === 'toast' && cmd.message && typeof U !== 'undefined' && U.toast) {
            U.toast('Telefon: ' + ('' + cmd.message).slice(0, 140), 4000);
        } else if (cmd.type === 'ping' && typeof U !== 'undefined' && U.toast) {
            var nm = (_state.info && _state.info.name) ? _state.info.name : 'Telefon';
            U.toast(nm + ' bağlı ve hazır!', 3500);
        } else if (cmd.type === 'stop' && typeof Player !== 'undefined' && Player.isActive && Player.isActive()) {
            Player.exit();
            setTimeout(pushNowPlayingSoon, 200);
        } else if (cmd.type === 'switch_lower_quality') {
            emitThermalSwitch({ tempC: cmd.tempC || 0, message: cmd.message || '' });
        } else if (cmd.type === 'push_keys_lan') {
            pushKeysLan(_state.url, true);
        } else if (cmd.type === 'set_subtitle' && typeof Player !== 'undefined' && Player.selectRemoteSub) {
            Player.selectRemoteSub(cmd);
            setTimeout(pushNowPlayingSoon, 600);
        } else if (cmd.type === 'set_sub_delay' && typeof Player !== 'undefined' && Player.setRemoteSubDelay) {
            Player.setRemoteSubDelay(cmd.delay);
            setTimeout(pushNowPlayingSoon, 200);
        } else if (cmd.type === 'set_audio' && typeof Player !== 'undefined' && Player.selectRemoteAudio) {
            Player.selectRemoteAudio(cmd.index);
            setTimeout(pushNowPlayingSoon, 400);
        } else if (cmd.type === 'remote_key' && cmd.key) {
            var rk = ('' + cmd.key).toUpperCase();
            if (rk === 'VOL_UP' || rk === 'VOLUME_UP' || rk === 'VOL_DOWN' || rk === 'VOLUME_DOWN' || rk === 'MUTE') {
                adjustTvVolume(rk);
                return;
            }
            if (rk === 'ENTER') { rk = 'OK'; }
            if (rk === 'PLAY_PAUSE') { rk = 'PLAYPAUSE'; }
            if (rk === 'OPEN_SUBS' && typeof Player !== 'undefined' && Player.isActive && Player.isActive() && Player.openSubsMenu) {
                Player.openSubsMenu();
                setTimeout(pushNowPlayingSoon, 250);
                return;
            }
            if (rk === 'OPEN_AUDIO' && typeof Player !== 'undefined' && Player.isActive && Player.isActive() && Player.openAudioMenu) {
                Player.openAudioMenu();
                setTimeout(pushNowPlayingSoon, 250);
                return;
            }
            if (rk === 'SEEK_BACK' && typeof Player !== 'undefined' && Player.isActive && Player.isActive() && Player.seekBy) {
                Player.seekBy(-10);
                setTimeout(pushNowPlayingSoon, 250);
                return;
            }
            if (rk === 'SEEK_FWD' && typeof Player !== 'undefined' && Player.isActive && Player.isActive() && Player.seekBy) {
                Player.seekBy(10);
                setTimeout(pushNowPlayingSoon, 250);
                return;
            }
            if (typeof Player !== 'undefined' && Player.isActive && Player.isActive() && Player.handleKey) {
                Player.handleKey(rk);
                setTimeout(pushNowPlayingSoon, 250);
            } else if (rk === 'BACK' && typeof App !== 'undefined' && App.back) {
                App.back();
            } else if (rk === 'HOME' && typeof App !== 'undefined' && App.goHome) {
                App.goHome('home');
            } else if (rk === 'OK' && typeof Focus !== 'undefined' && Focus.clickCurrent) {
                var curF = Focus.current ? Focus.current() : null;
                Focus.clickCurrent();
                if (curF && curF.tagName && curF.tagName.toUpperCase() === 'INPUT' && curF.type !== 'checkbox' && curF.type !== 'radio') {
                    notifyInput(curF, { isSearch: curF.id === 'search-input' });
                }
            } else if ((rk === 'UP' || rk === 'DOWN' || rk === 'LEFT' || rk === 'RIGHT') && typeof Focus !== 'undefined' && Focus.move) {
                Focus.move(rk);
            }
        } else if (cmd.type === 'set_text') {
            var targetEl = _activeInputEl;
            if ((!targetEl || !document.documentElement.contains(targetEl)) && typeof Focus !== 'undefined' && Focus.current) {
                var fEl = Focus.current();
                if (fEl && fEl.tagName && fEl.tagName.toUpperCase() === 'INPUT') { targetEl = fEl; }
            }
            if (!targetEl || !document.documentElement.contains(targetEl)) {
                targetEl = document.getElementById('search-input') || document.getElementById('entry-input');
            }
            if (targetEl) {
                var txt = '' + (cmd.text || '');
                targetEl.value = txt;
                pushNowPlayingSoon({ active: false, id: _inputPromptSeq });
                if (cmd.submit) {
                    if (typeof targetEl.__onPhoneSubmit === 'function') {
                        targetEl.__onPhoneSubmit(txt);
                    } else if (typeof targetEl.onkeydown === 'function') {
                        targetEl.onkeydown({ keyCode: 13, stopPropagation: function () {} });
                    }
                    try { targetEl.blur(); } catch (eb) {}
                }
                if (typeof U !== 'undefined' && U.toast && txt) { U.toast('Phone: ' + txt.slice(0, 48), 1800); }
            }
        } else if (cmd.type === 'add_playlist' && cmd.url) {
            var pUrl = ('' + cmd.url).replace(/^\s+|\s+$/g, '');
            if (/^https?:\/\//i.test(pUrl) && typeof Stremio !== 'undefined' && Stremio.iptvAddPlaylist) {
                var addedId = Stremio.iptvAddPlaylist(pUrl);
                if (typeof ViewParts !== 'undefined' && ViewParts.refreshAddonRows) { ViewParts.refreshAddonRows('local:iptv'); }
                if (typeof U !== 'undefined' && U.toast) { U.toast(addedId ? 'IPTV playlist added from phone' : 'Invalid IPTV URL', 3500); }
            }
        } else if (cmd.type === 'add_addon' && cmd.url) {
            var aUrl = ('' + cmd.url).replace(/^\s+|\s+$/g, '').replace(/^stremio:\/\//i, 'https://');
            if (/^https?:\/\//i.test(aUrl) && typeof Stremio !== 'undefined' && Stremio.addAddon) {
                Stremio.addAddon(aUrl).then(function () {
                    if (typeof ViewParts !== 'undefined' && ViewParts.refreshAddonRows) { ViewParts.refreshAddonRows(); }
                    if (typeof U !== 'undefined' && U.toast) { U.toast('Addon added from phone', 3500); }
                }, function (e) {
                    if (typeof U !== 'undefined' && U.toast) { U.toast('Addon failed: ' + ((e && e.message) || 'error'), 4000); }
                });
            }
        } else if (cmd.type === 'play_url' && cmd.url) {
            var playU = ('' + cmd.url).replace(/^\s+|\s+$/g, '');
            if (/^https?:\/\//i.test(playU) && typeof Player !== 'undefined' && Player.play) {
                var pType = cmd.mediaType === 'series' ? 'series' : (cmd.mediaType === 'tv' ? 'tv' : 'movie');
                var pName = ('' + (cmd.title || 'Stream')).slice(0, 120);
                Player.play({ url: playU, type: pType, id: 'remote:' + Date.now(), name: pName, streams: [{ url: playU, name: pName, title: pName }], link: true, private: false }, function () {});
            }
        } else if (cmd.type === 'set_favorites' && Array.isArray(cmd.items)) {
            var favList = [];
            for (var fi = 0; fi < cmd.items.length && favList.length < 200; fi++) {
                var fit = cmd.items[fi];
                if (!fit || !fit.id) { continue; }
                var fid = '' + fit.id;
                favList.push({
                    id: fid,
                    type: fit.type || 'movie',
                    name: '' + (fit.name || fit.title || fid),
                    poster: '' + (fit.poster || ''),
                    background: '' + (fit.background || fit.backdrop || ''),
                    url: '' + (fit.url || fit.streamUrl || ''),
                    isIptv: !!fit.isIptv || /^iptv:/i.test(fid),
                    seriesId: '' + (fit.seriesId || ''),
                    year: '' + (fit.year || ''),
                    category: '' + (fit.category || ''),
                    overview: '' + (fit.overview || ''),
                    imdbRating: fit.imdbRating || (fit.rating ? ('' + fit.rating) : ''),
                    updated: fit.updated || Date.now()
                });
                if (/^iptv:/i.test(fid) && typeof IPTV !== 'undefined' && IPTV.setFavorite) {
                    IPTV.setFavorite(fid, true);
                }
            }
            if (typeof U !== 'undefined' && U.store) { U.store.set('veloom.favorites', favList); }
            if (typeof ViewParts !== 'undefined' && ViewParts.markHomeDirty) { ViewParts.markHomeDirty(); }
            if (typeof U !== 'undefined' && U.toast) {
                U.toast((typeof Stremio !== 'undefined' && Stremio.t) ? Stremio.t('favUpdatedFromPhone') : '★ Favorites synced from phone', 2600);
            }
            try {
                var hs = document.getElementById('screen-home') || document.getElementById('home');
                var playingNow = (typeof Player !== 'undefined' && Player.isActive && Player.isActive());
                if (hs && !/\bhidden\b/.test(hs.className || '') && !playingNow && typeof ViewParts !== 'undefined' && ViewParts.renderHome) {
                    ViewParts.renderHome();
                }
            } catch (fe) {}
        } else if (cmd.type === 'set_keys') {
            if (typeof Stremio !== 'undefined' && Stremio.setIntegration) {
                var applied = [];
                if (typeof cmd.tmdb === 'string') { Stremio.setIntegration('tmdb', cmd.tmdb.replace(/^\s+|\s+$/g, '')); if (cmd.tmdb.replace(/^\s+|\s+$/g, '')) { applied.push('TMDB'); } }
                if (typeof cmd.mdblist === 'string') { Stremio.setIntegration('mdblist', cmd.mdblist.replace(/^\s+|\s+$/g, '')); if (cmd.mdblist.replace(/^\s+|\s+$/g, '')) { applied.push('MDBList'); } }
                if (typeof cmd.omdb === 'string') { Stremio.setIntegration('omdb', cmd.omdb.replace(/^\s+|\s+$/g, '')); if (cmd.omdb.replace(/^\s+|\s+$/g, '')) { applied.push('OMDb'); } }
                if (typeof U !== 'undefined' && U.toast) {
                    U.toast(applied.length ? ('Telefondan API anahtarları kaydedildi: ' + applied.join(', ')) : 'API anahtarları güncellendi', 4000);
                }
                if (typeof ViewParts !== 'undefined' && ViewParts.markHomeDirty) { ViewParts.markHomeDirty(); }
            }
        }
    }

    var _remoteLoopSeq = 0, _remoteLoopTimer = null;
    function stopRemoteLoop() {
        _remoteLoopSeq++;
        if (_remoteLoopTimer) { clearTimeout(_remoteLoopTimer); _remoteLoopTimer = null; }
    }
    function startRemoteLoop(url) {
        stopRemoteLoop();
        var seq = _remoteLoopSeq;
        var cid = '';
        try { cid = (tvIdentity() && tvIdentity().clientId) || ''; } catch (e) {}
        function tick() {
            if (seq !== _remoteLoopSeq || !_state.connected || _state.url !== url) { return; }
            var cfg = loadCfg();
            if (cfg.mode === 'tv') { return; }
            xhrJson('GET', url + '/api/remote/wait?clientId=' + encodeURIComponent(cid), null, 18000, null).then(function (res) {
                if (seq !== _remoteLoopSeq) { return; }
                var d = (res && res.data) || {};
                if (d.command) { handleCommand(d.command); }
                _remoteLoopTimer = setTimeout(tick, d.command ? 10 : 120);
            }, function () {
                if (seq !== _remoteLoopSeq) { return; }
                _remoteLoopTimer = setTimeout(tick, 2200);
            });
        }
        _remoteLoopTimer = setTimeout(tick, 50);
    }

    function setConnected(url, info, latencyMs, selected) {
        var wasConnected = _state.connected;
        var prevUrl = _state.url;
        _missCount = 0;
        _state.connected = true;
        _state.url = url;
        _state.info = info || null;
        _state.latencyMs = latencyMs || 0;
        _state.selected = selected === true;
        _state.lastSeenAt = Date.now();
        _state.lastError = '';
        _state.scanning = false;
        _state.scanPct = 100;
        _state.scanMsg = '';
        var cfg = loadCfg();
        if (cfg.lastUrl !== url) { cfg.lastUrl = url; saveCfg(cfg); }
        emit();
        if (!wasConnected || prevUrl !== url) {
            startRemoteLoop(url);
            pushKeysLan(url, false);
            if (typeof U !== 'undefined' && U.toast && _started) {
                var name = (info && info.name) ? info.name : url.replace(/^http:\/\//, '');
                U.toast('Telefon bağlandı: ' + name, 3000);
            }
        }
    }

    function setDisconnected(reason) {
        stopRemoteLoop();
        var was = _state.connected;
        _state.connected = false;
        _state.info = null;
        _state.selected = false;
        if (reason) { _state.lastError = reason; }
        emit();
        if (was && typeof U !== 'undefined' && U.toast) {
            U.toast('Telefon sunucusu bağlantısı kesildi', 3000);
        }
    }

    function pingUrl(baseUrl, timeoutMs, cancel) {
        return xhrJson('GET', baseUrl + '/api/ping', null, timeoutMs, cancel).then(function (res) {
            if (res && res.data && res.data.app === 'stremio-phone-server') {
                return { url: baseUrl, info: res.data, latencyMs: res.latencyMs };
            }
            throw new Error('Farklı servis');
        });
    }

    function registerAt(hit, cancel) {
        return xhrJson('POST', hit.url + '/api/client/register', tvIdentity(), 2500, cancel).then(function (res) {
            var d = res.data || {};
            setConnected(hit.url, d.server || hit.info, res.latencyMs, !!d.selected);
            if (d.pendingCommand) { handleCommand(d.pendingCommand); }
            return getState();
        }, function () {
            setConnected(hit.url, hit.info, hit.latencyMs, false);
            return getState();
        });
    }

    function connectDirect(rawUrl) {
        var url = normalizeServerUrl(rawUrl);
        if (!url) { return Promise.reject(new Error('Geçersiz adres')); }
        return pingUrl(url, KNOWN_TIMEOUT_MS, null).then(function (hit) {
            return registerAt(hit, null);
        }, function (err) {
            _state.lastError = (err && err.message) || 'Ulaşılamadı';
            emit();
            throw err;
        });
    }

    function buildKnownTargets(cfg) {
        var list = [], seen = {};
        function push(u) {
            var n = normalizeServerUrl(u);
            if (n && !seen[n]) { seen[n] = 1; list.push(n); }
        }
        push(cfg.manualUrl);
        push(cfg.lastUrl);
        return list;
    }

    function buildSubnetTargets(localIp, ports, seen) {
        var out = [], i, p, host, url, parts, prefix;
        function push(u) {
            if (!seen[u]) { seen[u] = 1; out.push(u); }
        }
        var gateways = ['192.168.43.1', '192.168.137.1', '192.168.173.1'];
        if (localIp) {
            parts = localIp.split('.');
            prefix = parts[0] + '.' + parts[1] + '.' + parts[2] + '.';
            // Gateway first (hotspot or router)
            for (p = 0; p < ports.length; p++) { push('http://' + prefix + '1:' + ports[p]); }
            for (i = 0; i < gateways.length; i++) { push('http://' + gateways[i] + ':' + DEFAULT_PORT); }
            for (p = 0; p < ports.length; p++) {
                for (i = 2; i <= 254; i++) {
                    host = prefix + i;
                    if (host === localIp) { continue; }
                    url = 'http://' + host + ':' + ports[p];
                    push(url);
                }
            }
        } else {
            push('http://127.0.0.1:' + DEFAULT_PORT);
            for (i = 0; i < gateways.length; i++) { push('http://' + gateways[i] + ':' + DEFAULT_PORT); }
            var fallbackSubnets = ['192.168.1.', '192.168.0.'];
            for (var s = 0; s < fallbackSubnets.length; s++) {
                for (i = 1; i <= 254; i++) { push('http://' + fallbackSubnets[s] + i + ':' + DEFAULT_PORT); }
            }
        }
        return out;
    }

    function scanBatch(urls, timeoutMs, token, onProgress) {
        return new Promise(function (resolve) {
            var idx = 0, active = 0, doneCount = 0, found = null, finished = false;
            var total = urls.length;
            if (!total) { resolve(null); return; }

            function finish(hit) {
                if (finished) { return; }
                finished = true;
                resolve(hit);
            }
            function pump() {
                if (finished || token.cancelled) { finish(found); return; }
                while (active < SCAN_CONCURRENCY && idx < total && !finished) {
                    (function (target) {
                        active++;
                        pingUrl(target, timeoutMs, token).then(function (hit) {
                            active--; doneCount++;
                            if (!found && !token.cancelled) {
                                found = hit;
                                token.cancel();
                                finish(hit);
                                return;
                            }
                            if (onProgress) { onProgress(doneCount, total); }
                            pump();
                        }, function () {
                            active--; doneCount++;
                            if (onProgress) { onProgress(doneCount, total); }
                            if (doneCount >= total && active === 0) { finish(found); }
                            else { pump(); }
                        });
                    }(urls[idx++]));
                }
            }
            pump();
        });
    }

    function scan(opts) {
        opts = opts || {};
        if (_state.scanning) { return Promise.resolve(getState()); }
        var cfg = loadCfg();
        if (cfg.mode === 'tv' && !opts.force) { return Promise.resolve(getState()); }
        if (_scanToken) { _scanToken.cancel(); }
        var myToken = (typeof U !== 'undefined' && U.cancelToken) ? U.cancelToken() : {
            cancelled: false, onCancel: function () { return function () {}; }, cancel: function () { this.cancelled = true; }
        };
        _scanToken = myToken;
        _state.scanning = true;
        _state.scanPct = 0;
        _state.scanMsg = 'Önceki telefon kontrol ediliyor…';
        _state.lastError = '';
        emit();

        var known = buildKnownTargets(cfg);
        var seen = {};
        for (var k = 0; k < known.length; k++) { seen[known[k]] = 1; }

        function tryKnown(i) {
            if (myToken.cancelled || i >= known.length) { return Promise.resolve(null); }
            return pingUrl(known[i], KNOWN_TIMEOUT_MS, myToken).then(function (hit) { return hit; }, function () { return tryKnown(i + 1); });
        }

        return detectLocalIp().then(function (ip) {
            return tryKnown(0).then(function (hit) {
                if (hit || myToken.cancelled) { return hit; }
                var ports = opts.deep ? [DEFAULT_PORT].concat(FALLBACK_PORTS) : [DEFAULT_PORT, FALLBACK_PORTS[0]];
                var targets = buildSubnetTargets(ip, ports, seen);
                _state.scanMsg = 'Ağ taranıyor (' + (ip ? ip.split('.').slice(0, 3).join('.') + '.x' : 'yerel ağ') + ')…';
                emit();
                var lastEmit = 0;
                return scanBatch(targets, SCAN_TIMEOUT_MS, myToken, function (done, total) {
                    var pct = Math.min(99, Math.round(done * 100 / Math.max(1, total)));
                    var now = Date.now();
                    if (pct !== _state.scanPct && (now - lastEmit > 250 || done === total)) {
                        lastEmit = now;
                        _state.scanPct = pct;
                        emit();
                    }
                });
            });
        }).then(function (hit) {
            if (_scanToken === myToken) { _scanToken = null; }
            if (hit) {
                return registerAt(hit, null);
            }
            _state.scanning = false;
            _state.scanPct = 0;
            _state.scanMsg = '';
            if (!_state.connected) { _state.lastError = 'Aynı ağda aktif telefon sunucusu bulunamadı'; }
            emit();
            return getState();
        }, function () {
            if (_scanToken === myToken) { _scanToken = null; }
            _state.scanning = false;
            _state.scanMsg = '';
            emit();
            return getState();
        });
    }

    function heartbeat() {
        if (!_state.connected || !_state.url) { return; }
        if (typeof document !== 'undefined' && document.hidden) { return; }
        if (_activeSessionId) { return; }
        var cfg = loadCfg();
        if (cfg.mode === 'tv') { return; }
        xhrJson('POST', _state.url + '/api/client/register', tvIdentity(), 2500, null).then(function (res) {
            var d = res.data || {};
            _missCount = 0;
            _state.latencyMs = res.latencyMs;
            _state.lastSeenAt = Date.now();
            _state.selected = !!d.selected;
            if (d.server) { _state.info = d.server; }
            emit();
            if (d.pendingCommand) { handleCommand(d.pendingCommand); }
        }, function () {
            _missCount++;
            if (_missCount >= 2) { setDisconnected('Telefon yanıt vermiyor'); }
        });
    }

    function start() {
        if (_started) { return; }
        _started = true;
        detectLocalIp().then(function () {
            var cfg = loadCfg();
            if (cfg.mode !== 'tv' && cfg.autoScan) { scan(); }
        });
        _heartbeatTimer = setInterval(function () {
            if (_state.connected && _state.url && typeof Player !== 'undefined' && Player.isActive && Player.isActive()) {
                pushNowPlayingSoon();
            }
            heartbeat();
        }, HEARTBEAT_MS);
        _rescanTimer = setInterval(function () {
            var cfg = loadCfg();
            if (_state.connected || _state.scanning || !cfg.autoScan || cfg.mode === 'tv') { return; }
            if (typeof document !== 'undefined' && document.hidden) { return; }
            if (typeof Player !== 'undefined' && Player.isActive && Player.isActive()) { return; }
            scan();
        }, RESCAN_MS);
    }

    function buildTorrentSources(raw) {
        var out = [], seen = {}, udp = [], http = [], i, s, key;
        function pushUnique(arr, val) {
            if (!val) { return; }
            s = ('' + val).replace(/^tracker:/i, '').replace(/^\s+|\s+$/g, '');
            if (!/^(https?|udp):\/\//i.test(s)) { return; }
            key = s.toLowerCase();
            if (seen[key]) { return; }
            seen[key] = true;
            arr.push(s);
        }
        if (Array.isArray(raw)) {
            for (i = 0; i < raw.length; i++) {
                var r = ('' + (raw[i] || '')).replace(/^tracker:/i, '').replace(/^\s+|\s+$/g, '');
                if (/^udp:\/\//i.test(r)) { pushUnique(udp, r); }
                else if (/^https?:\/\//i.test(r)) { pushUnique(http, r); }
            }
        }
        for (i = 0; i < EXTRA_TRACKERS.length; i++) { pushUnique(udp, EXTRA_TRACKERS[i]); }
        for (i = 0; i < udp.length && out.length < 12; i++) { out.push(udp[i]); }
        for (i = 0; i < http.length && out.length < 16; i++) { out.push(http[i]); }
        return out;
    }

    function buildTorrentPeers(stream) {
        var out = [], seen = {}, i, p;
        function add(val) {
            if (out.length >= 12 || !val) { return; }
            p = ('' + val).replace(/^(peer|x\.pe):/i, '').replace(/^\s+|\s+$/g, '');
            if (!/^\d+\.\d+\.\d+\.\d+:\d+$/.test(p) || seen[p]) { return; }
            seen[p] = true;
            out.push(p);
        }
        if (stream && Array.isArray(stream.peers)) { for (i = 0; i < stream.peers.length; i++) { add(stream.peers[i]); } }
        if (stream && Array.isArray(stream.sources)) { for (i = 0; i < stream.sources.length; i++) { add(stream.sources[i]); } }
        return out;
    }

    function thermalLabel(level) {
        if (level === 'cooldown' || level === 'hot') { return 'Soğutma'; }
        if (level === 'eco' || level === 'warm') { return 'Tasarruf'; }
        return 'Optimum';
    }

    function fmtSpeed(bps) {
        var n = +bps || 0;
        if (n >= 1048576) { return (n / 1048576).toFixed(1) + ' MB/sn'; }
        if (n >= 1024) { return Math.round(n / 1024) + ' KB/sn'; }
        return '0 KB/sn';
    }

    function prepareAndWait(stream, title, cancel, onProgress) {
        if (!_state.connected || !_state.url) {
            return Promise.reject(new Error('Telefon sunucusu bağlı değil'));
        }
        var baseUrl = _state.url;
        var cfg = loadCfg();
        var payload = {
            infoHash: ('' + (stream.infoHash || '')).toLowerCase(),
            fileIdx: stream.fileIdx == null ? -1 : stream.fileIdx,
            sources: buildTorrentSources(stream.sources),
            peers: buildTorrentPeers(stream),
            title: ('' + (title || '')).slice(0, 140),
            clientId: cfg.clientId
        };
        return xhrJson('POST', baseUrl + '/api/torrent/prepare', payload, 12000, cancel).then(function (res) {
            var d = res.data || {};
            if (!d.ok || !d.sessionId) { throw new Error(d.error || 'Telefon torrenti başlatamadı'); }
            _activeSessionId = d.sessionId;
            if (d.bufferReady && d.streamUrl) {
                return { url: d.streamUrl, sessionId: d.sessionId, fileName: d.fileName || '', fileSize: d.fileSize || 0 };
            }
            return new Promise(function (resolve, reject) {
                var startedAt = Date.now(), errors = 0, timer = null, finished = false;
                var off = cancel ? cancel.onCancel(function () {
                    if (finished) { return; }
                    finished = true;
                    if (timer) { clearTimeout(timer); }
                    stopTorrent(d.sessionId);
                    var ce = new Error('İptal edildi'); ce.cancelled = true; reject(ce);
                }) : function () {};

                function done(err, val) {
                    if (finished) { return; }
                    finished = true;
                    if (timer) { clearTimeout(timer); }
                    off();
                    if (err) { reject(err); } else { resolve(val); }
                }

                function poll() {
                    if (finished || (cancel && cancel.cancelled)) { return; }
                    if (Date.now() - startedAt > 150000) {
                        stopTorrent(d.sessionId);
                        done(new Error('Telefon arabelleği zaman aşımına uğradı'));
                        return;
                    }
                    xhrJson('GET', baseUrl + '/api/status?sessionId=' + encodeURIComponent(d.sessionId), null, 4500, cancel).then(function (sr) {
                        if (finished) { return; }
                        errors = 0;
                        var body = sr.data || {};
                        if (body.server) { _state.info = body.server; _state.lastSeenAt = Date.now(); emit(); }
                        var sess = body.session || {};
                        if (sess.error) { done(new Error(sess.error)); return; }
                        if (typeof onProgress === 'function') { onProgress(sess, body.server || _state.info); }
                        if (sess.bufferReady && sess.streamUrl) {
                            done(null, { url: sess.streamUrl, sessionId: d.sessionId, fileName: sess.fileName || '', fileSize: sess.fileSize || 0 });
                            return;
                        }
                        timer = setTimeout(poll, 1100);
                    }, function (err) {
                        if (err && err.cancelled) { done(err); return; }
                        if (++errors >= 3) {
                            setDisconnected('Telefon ile iletişim koptu');
                            done(new Error('Telefon bağlantısı koptu'));
                            return;
                        }
                        timer = setTimeout(poll, 1200);
                    });
                }
                timer = setTimeout(poll, 900);
            });
        });
    }

    function stopTorrent(sessionId) {
        var sid = sessionId || _activeSessionId;
        if (!sessionId || sessionId === _activeSessionId) { _activeSessionId = ''; }
        if (!_state.url) { return Promise.resolve(); }
        return xhrJson('POST', _state.url + '/api/torrent/stop', { sessionId: sid || '' }, 4000, null).catch(function () {});
    }

    function getStatus(sessionId, cancel) {
        if (!_state.connected || !_state.url) {
            return Promise.reject(new Error('Telefon bağlı değil'));
        }
        var cfg = loadCfg();
        var qs = '?clientId=' + encodeURIComponent(cfg.clientId || '');
        if (sessionId) { qs += '&sessionId=' + encodeURIComponent(sessionId); }
        return xhrJson('GET', _state.url + '/api/status' + qs, null, 4000, cancel).then(function (r) {
            var body = r.data || {};
            if (body.server) { _state.info = body.server; _state.lastSeenAt = Date.now(); emit(); }
            return body;
        });
    }

    function prepareBackgroundAndWait(stream, title, cancel, onProgress) {
        if (!_state.connected || !_state.url) {
            return Promise.reject(new Error('Telefon sunucusu bağlı değil'));
        }
        var baseUrl = _state.url;
        var cfg = loadCfg();
        var payload = {
            infoHash: ('' + (stream.infoHash || '')).toLowerCase(),
            fileIdx: stream.fileIdx == null ? -1 : stream.fileIdx,
            sources: buildTorrentSources(stream.sources),
            peers: buildTorrentPeers(stream),
            title: ('' + (title || '')).slice(0, 140),
            clientId: cfg.clientId
        };
        return xhrJson('POST', baseUrl + '/api/torrent/prepare-bg', payload, 12000, cancel).then(function (res) {
            var d = res.data || {};
            if (!d.ok || !d.sessionId) { throw new Error(d.error || 'Yedek kaynak başlatılamadı'); }
            var standbyId = d.sessionId;

            var promote = function () {
                return xhrJson('POST', baseUrl + '/api/torrent/promote', { sessionId: standbyId }, 8000, cancel).then(function (pr) {
                    var pd = pr.data || {};
                    if (!pd.ok || !pd.streamUrl) { throw new Error('Kaynak geçişi başarısız'); }
                    _activeSessionId = standbyId;
                    return { url: pd.streamUrl, sessionId: standbyId, fileName: pd.fileName || '', fileSize: pd.fileSize || 0 };
                });
            };

            if (d.bufferReady && d.streamUrl) { return promote(); }

            return new Promise(function (resolve, reject) {
                var startedAt = Date.now(), errors = 0, timer = null, finished = false;
                var off = cancel ? cancel.onCancel(function () {
                    if (finished) { return; }
                    finished = true;
                    if (timer) { clearTimeout(timer); }
                    stopTorrent(standbyId);
                    var ce = new Error('İptal edildi'); ce.cancelled = true; reject(ce);
                }) : function () {};

                var done = function (err, val) {
                    if (finished) { return; }
                    finished = true;
                    if (timer) { clearTimeout(timer); }
                    off();
                    if (err) { reject(err); } else { resolve(val); }
                };

                var poll = function () {
                    if (finished || (cancel && cancel.cancelled)) { return; }
                    if (Date.now() - startedAt > 120000) {
                        stopTorrent(standbyId);
                        done(new Error('Arka plan kaynağı zaman aşımına uğradı'));
                        return;
                    }
                    xhrJson('GET', baseUrl + '/api/status?sessionId=' + encodeURIComponent(standbyId) + '&clientId=' + encodeURIComponent(cfg.clientId || ''), null, 4500, cancel).then(function (sr) {
                        if (finished) { return; }
                        errors = 0;
                        var body = sr.data || {};
                        var sess = body.session || {};
                        if (sess.error) { stopTorrent(standbyId); done(new Error(sess.error)); return; }
                        if (typeof onProgress === 'function') { onProgress(sess, body.server); }
                        if (sess.bufferReady && sess.streamUrl) {
                            promote().then(function (val) { done(null, val); }, function (err) { done(err); });
                            return;
                        }
                        timer = setTimeout(poll, 1600);
                    }, function (err) {
                        if (err && err.cancelled) { done(err); return; }
                        if (++errors >= 3) { done(new Error('Telefon bağlantısı koptu')); return; }
                        timer = setTimeout(poll, 1800);
                    });
                };
                timer = setTimeout(poll, 1400);
            });
        });
    }

    function parseRes(st) {
        if (typeof Stremio !== 'undefined' && Stremio.streamInfo) {
            var info = Stremio.streamInfo(st);
            if (info && info.res > 0) { return info.res; }
        }
        var txt = ('' + ((st && st.name) || '') + ' ' + ((st && st.title) || '') + ' ' + ((st && st.description) || '')).toLowerCase();
        if (/2160p|4k|uhd/.test(txt)) { return 2160; }
        if (/1080p/.test(txt)) { return 1080; }
        if (/720p/.test(txt)) { return 720; }
        if (/480p/.test(txt)) { return 480; }
        if (/360p/.test(txt)) { return 360; }
        return 0;
    }

    function parseBytes(st) {
        var bh = st && st.behaviorHints;
        if (bh && bh.videoSize > 0) { return +bh.videoSize; }
        var txt = '' + ((st && st.title) || '') + ' ' + ((st && st.description) || '');
        var m = /(\d+(?:[.,]\d+)?)\s*(GB|MB)\b/i.exec(txt);
        if (!m) { return 0; }
        var v = parseFloat(m[1].replace(',', '.'));
        return /gb/i.test(m[2]) ? Math.round(v * 1073741824) : Math.round(v * 1048576);
    }

    function pickLowerQualityTorrent(currentStream, sources) {
        if (!currentStream || !Array.isArray(sources) || !sources.length) { return null; }
        var curHash = ('' + (currentStream.infoHash || '')).toLowerCase();
        var curRes = parseRes(currentStream);
        var curSize = parseBytes(currentStream);
        var byRes = [], bySize = [];
        for (var i = 0; i < sources.length; i++) {
            var entry = sources[i];
            var st = (entry && entry.stream) ? entry.stream : entry;
            if (!st || !/^[a-f0-9]{40}$/i.test(st.infoHash || '')) { continue; }
            if (('' + st.infoHash).toLowerCase() === curHash) { continue; }
            var r = parseRes(st), sz = parseBytes(st);
            if (curRes > 0 && r > 0 && r < curRes) {
                byRes.push({ source: entry, stream: st, res: r, size: sz });
            } else if (curSize > 0 && sz > 0 && sz < curSize * 0.72) {
                bySize.push({ source: entry, stream: st, res: r, size: sz });
            }
        }
        if (byRes.length) {
            // Pick highest resolution strictly below current, breaking ties by smaller size
            byRes.sort(function (a, b) {
                if (b.res !== a.res) { return b.res - a.res; }
                return (a.size || 1e15) - (b.size || 1e15);
            });
            return byRes[0];
        }
        if (bySize.length) {
            bySize.sort(function (a, b) { return a.size - b.size; });
            return bySize[0];
        }
        return null;
    }

    function parsePeers(st) {
        if (typeof Stremio !== 'undefined' && Stremio.parsePeerCount) {
            return Stremio.parsePeerCount(st);
        }
        if (st && st.swarm && isFinite(+st.swarm.seeders) && +st.swarm.seeders >= 0) {
            return +st.swarm.seeders;
        }
        var txt = '' + ((st && st.title) || '') + ' ' + ((st && st.description) || '') + ' ' + ((st && st.name) || '');
        var m = /(?:👤|👥|g[öo]nderen|seed(?:ers?)?)[:\s]*(\d+)/i.exec(txt) ||
                /(\d+)\s*(?:👤|👥|g[öo]nderen|seed(?:ers?)?)/i.exec(txt) ||
                /(?:^|[\s·|•])S[:\s]+(\d+)(?:\b|$)/.exec(txt);
        return m ? +m[1] : null;
    }

    function pickBetterPeerTorrent(currentStream, sources, minPeers) {
        if (!currentStream || !Array.isArray(sources) || !sources.length) { return null; }
        var curHash = ('' + (currentStream.infoHash || '')).toLowerCase();
        var floor = typeof minPeers === 'number' ? Math.max(4, minPeers + 4) : 8;
        var best = null;
        for (var i = 0; i < sources.length; i++) {
            var entry = sources[i];
            var st = (entry && entry.stream) ? entry.stream : entry;
            if (!st || !/^[a-f0-9]{40}$/i.test(st.infoHash || '')) { continue; }
            if (('' + st.infoHash).toLowerCase() === curHash) { continue; }
            var peers = parsePeers(st);
            if (peers === null || peers < floor) { continue; }
            var info = (typeof Stremio !== 'undefined' && Stremio.streamInfo) ? Stremio.streamInfo(st) : null;
            if (info && info.codec === 'av1') { continue; }
            var score = (typeof Stremio !== 'undefined' && Stremio.torrentOptScore)
                ? Stremio.torrentOptScore(st, info)
                : (peers - (parseBytes(st) / 1073741824) * 3);
            var cand = {
                source: entry,
                stream: st,
                peers: peers,
                res: (info && info.res) || parseRes(st),
                codec: (info && info.codec) || '',
                size: (info && info.size) || parseBytes(st),
                score: score
            };
            if (!best || cand.score > best.score || (cand.score === best.score && cand.peers > best.peers)) {
                best = cand;
            }
        }
        return best;
    }

    function clearCache() {
        if (!_state.connected || !_state.url) { return Promise.reject(new Error('Telefon bağlı değil')); }
        return xhrJson('DELETE', _state.url + '/api/cache', null, 8000, null).then(function (r) { return r.data || {}; });
    }

    function sendTest() {
        if (!_state.connected || !_state.url) { return Promise.reject(new Error('Telefon bağlı değil')); }
        return pingUrl(_state.url, 3000, null).then(function (hit) {
            return registerAt(hit, null);
        });
    }

    function isConnected() { return !!(_state.connected && _state.url); }
    function shouldUsePhone() { return loadCfg().mode !== 'tv' && isConnected(); }
    function isPhoneOnly() { return loadCfg().mode === 'phone'; }

    function statusSummary() {
        if (loadCfg().mode === 'tv') { return 'TV Yerel'; }
        if (_state.connected) {
            var nm = (_state.info && _state.info.name) ? _state.info.name : 'Telefon';
            var temp = (_state.info && typeof _state.info.tempC === 'number' && _state.info.tempC > 0)
                ? ' · ' + Math.round(_state.info.tempC) + '°C' : '';
            return nm + temp;
        }
        if (_state.scanning) { return 'Taranıyor…'; }
        return 'Telefon Yok';
    }

    return {
        start: start,
        scan: scan,
        connectDirect: connectDirect,
        getState: getState,
        getPrefs: getPrefs,
        setPref: setPref,
        onChange: onChange,
        onThermalSwitch: onThermalSwitch,
        isConnected: isConnected,
        shouldUsePhone: shouldUsePhone,
        isPhoneOnly: isPhoneOnly,
        normalizeServerUrl: normalizeServerUrl,
        urlProblem: urlProblem,
        prepareAndWait: prepareAndWait,
        prepareBackgroundAndWait: prepareBackgroundAndWait,
        getStatus: getStatus,
        pickLowerQualityTorrent: pickLowerQualityTorrent,
        pickBetterPeerTorrent: pickBetterPeerTorrent,
        parsePeers: parsePeers,
        stopTorrent: stopTorrent,
        clearCache: clearCache,
        sendTest: sendTest,
        thermalLabel: thermalLabel,
        fmtSpeed: fmtSpeed,
        statusSummary: statusSummary,
        notifyInput: notifyInput
    };
}());
