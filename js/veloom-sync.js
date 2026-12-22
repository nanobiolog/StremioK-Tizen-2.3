/* Veloom Zero-Login Household Sync Client (ES5, Tizen 2.3 compatible).
   Global namespace: VeloomSync
   Pairs devices via a short-lived 6-digit code with zero email/password login.
   Each device holds its own random 256-bit bearer token; server stores only SHA-256. */
var VeloomSync = (function () {
    'use strict';

    var STORE_KEY = 'veloom.sync';
    var DEFAULT_API = 'https://veloom-sync-api.nano-carbay.workers.dev';
    var HTTP_FALLBACK_API = 'http://veloom-sync-api.nano-carbay.workers.dev';
    var _usedHttpFallback = false;

    function loadCfg() {
        var raw = (typeof U !== 'undefined' && U.store) ? U.store.get(STORE_KEY, null) : null;
        if (!raw || typeof raw !== 'object') { raw = {}; }
        return {
            apiBase: (typeof raw.apiBase === 'string' && /^https:\/\//i.test(raw.apiBase)) ? raw.apiBase.replace(/\/+$/, '') : DEFAULT_API,
            householdId: raw.householdId || '',
            deviceId: raw.deviceId || '',
            deviceToken: raw.deviceToken || '',
            deviceName: raw.deviceName || 'Samsung Tizen TV',
            lastSyncAt: raw.lastSyncAt || 0
        };
    }

    function saveCfg(cfg) {
        if (typeof U !== 'undefined' && U.store) { U.store.set(STORE_KEY, cfg); }
    }

    function isPaired() {
        var c = loadCfg();
        return !!(c.deviceToken && c.householdId);
    }

    function isHttpFallback() {
        return _usedHttpFallback;
    }

    function disconnect() {
        var c = loadCfg();
        _usedHttpFallback = false;
        saveCfg({ apiBase: c.apiBase, householdId: '', deviceId: '', deviceToken: '', deviceName: c.deviceName, lastSyncAt: 0 });
    }

    function setApiBase(url) {
        var c = loadCfg();
        if (typeof url === 'string' && /^https:\/\//i.test(url)) {
            c.apiBase = url.replace(/\/+$/, '');
            _usedHttpFallback = false;
            saveCfg(c);
        }
    }

    function parseJsonSafe(text) {
        try { return text ? JSON.parse(text) : null; } catch (e) { return null; }
    }

    function xhrRequest(method, url, bodyStr, headers) {
        return new Promise(function (resolve, reject) {
            var xhr = new XMLHttpRequest();
            xhr.open(method, url, true);
            xhr.timeout = 12000;
            if (headers) {
                var keys = Object.keys(headers);
                for (var i = 0; i < keys.length; i++) {
                    xhr.setRequestHeader(keys[i], headers[keys[i]]);
                }
            }
            xhr.onreadystatechange = function () {
                if (xhr.readyState !== 4) { return; }
                var data = parseJsonSafe(xhr.responseText);
                if (xhr.status >= 200 && xhr.status < 300) {
                    resolve(data);
                } else {
                    var err = new Error((data && data.error) || ('HTTP ' + xhr.status));
                    err.status = xhr.status;
                    reject(err);
                }
            };
            xhr.onerror = function () {
                var e = new Error('network_error');
                e.status = 0;
                reject(e);
            };
            xhr.ontimeout = function () {
                var e = new Error('timeout');
                e.status = -1;
                reject(e);
            };
            xhr.send(bodyStr !== null ? bodyStr : null);
        });
    }

    function nativeRequest(url, bodyStr, headers) {
        return NativeBridge.getText(url, 12000, 512 * 1024, null, headers, bodyStr, false, false).then(function (txt) {
            return parseJsonSafe(txt);
        });
    }

    function isHttpApiError(err) {
        if (!err) { return false; }
        if (typeof err.status === 'number' && err.status >= 400) { return true; }
        var msg = '' + (err.message || '');
        return /^HTTP [45]\d\d/.test(msg);
    }

    function request(method, path, body, useAuth) {
        var c = loadCfg();
        var bodyStr = (body !== undefined && body !== null) ? JSON.stringify(body) : null;
        var headers = {};
        if (bodyStr !== null) { headers['Content-Type'] = 'application/json'; }
        if (useAuth && c.deviceToken) { headers['Authorization'] = 'Bearer ' + c.deviceToken; }

        var isDefaultHost = (c.apiBase === DEFAULT_API);
        var nativeCanRun = (typeof NativeBridge !== 'undefined' && NativeBridge.available && NativeBridge.available());
        var nativeMethod = method;
        var nativePath = path;
        var nativeBody = bodyStr;
        if (method === 'PUT' && path.indexOf('/v1/state/') === 0) {
            nativeMethod = 'POST';
        } else if (method === 'DELETE' && path.indexOf('/v1/devices/') === 0) {
            nativeMethod = 'POST';
            nativePath = path + '/revoke';
            nativeBody = '{}';
            headers['Content-Type'] = 'application/json';
        }

        function tryXhrWithFallback() {
            return xhrRequest(method, c.apiBase + path, bodyStr, headers).then(function (data) {
                _usedHttpFallback = false;
                return data;
            }, function (err) {
                // Tizen 2.3 WebKit lacks Google Trust Services / ECDSA TLS ciphers for workers.dev,
                // causing XMLHttpRequest to abort with status 0. Retry once over HTTP for the default host.
                if (isDefaultHost && err && err.status === 0) {
                    return xhrRequest(method, HTTP_FALLBACK_API + path, bodyStr, headers).then(function (data) {
                        _usedHttpFallback = true;
                        return data;
                    });
                }
                throw err;
            });
        }

        // Prefer Tizen 2.3's bundled NaCl BearSSL TLS stack for encrypted HTTPS first.
        if (nativeCanRun && (nativeMethod === 'GET' || nativeMethod === 'POST')) {
            return nativeRequest(c.apiBase + nativePath, nativeBody, headers).then(function (data) {
                _usedHttpFallback = false;
                return data;
            }, function (err) {
                if (isHttpApiError(err)) { throw err; }
                return tryXhrWithFallback();
            });
        }

        return tryXhrWithFallback();
    }

    function createHousehold(deviceName) {
        var c = loadCfg();
        var name = deviceName || c.deviceName || 'Samsung Tizen TV';
        return request('POST', '/v1/household', { deviceName: name, platform: 'tizen' }, false).then(function (r) {
            c.householdId = r.householdId || '';
            c.deviceId = r.deviceId || '';
            c.deviceToken = r.deviceToken || '';
            c.deviceName = name;
            saveCfg(c);
            return c;
        });
    }

    function createPairCode() {
        return request('POST', '/v1/pair/create', {}, true);
    }

    function claimPairCode(code, deviceName) {
        var c = loadCfg();
        var clean = ('' + (code || '')).replace(/\D/g, '');
        var name = deviceName || c.deviceName || 'Samsung Tizen TV';
        return request('POST', '/v1/pair/claim', { code: clean, deviceName: name, platform: 'tizen' }, false).then(function (r) {
            c.householdId = r.householdId || '';
            c.deviceId = r.deviceId || '';
            c.deviceToken = r.deviceToken || '';
            c.deviceName = name;
            saveCfg(c);
            return c;
        });
    }

    function listDevices() {
        return request('GET', '/v1/devices', null, true);
    }

    function revokeDevice(id) {
        return request('DELETE', '/v1/devices/' + encodeURIComponent(id), null, true);
    }

    function pullState() {
        return request('GET', '/v1/state', null, true);
    }

    function pushBucket(bucket, data, baseVersion) {
        var body = { data: data };
        if (typeof baseVersion === 'number') { body.baseVersion = baseVersion; }
        return request('PUT', '/v1/state/' + encodeURIComponent(bucket), body, true);
    }

    function syncNow() {
        if (!isPaired()) { return Promise.reject(new Error('not_paired')); }
        return pullState().then(function (remote) {
            var buckets = (remote && remote.buckets) || {};
            var addonsBucket = buckets.addons;
            var prefsBucket = buckets.prefs;
            var tasks = [];

            if (typeof Stremio !== 'undefined') {
                var localAddons = Stremio.getAddonUrls ? Stremio.getAddonUrls() : [];
                var remoteAddons = (addonsBucket && Array.isArray(addonsBucket.data)) ? addonsBucket.data : null;
                if (remoteAddons && remoteAddons.length && !localAddons.length) {
                    U.store.set('stremiok.addons', remoteAddons);
                } else if (localAddons.length && (!remoteAddons || !remoteAddons.length)) {
                    tasks.push(pushBucket('addons', localAddons, addonsBucket ? addonsBucket.version : undefined));
                }

                var localLang = Stremio.uiLang ? Stremio.uiLang() : 'en';
                var remoteLang = prefsBucket && prefsBucket.data && prefsBucket.data.lang;
                if (!prefsBucket || !remoteLang) {
                    tasks.push(pushBucket('prefs', { lang: localLang }, prefsBucket ? prefsBucket.version : undefined));
                }
            }

            var favBucket = buckets.favorites;
            var localFavs = (typeof U !== 'undefined' && U.store) ? (U.store.get('veloom.favorites', []) || []) : [];
            var remoteFavs = (favBucket && Array.isArray(favBucket.data)) ? favBucket.data : null;
            if (remoteFavs && remoteFavs.length) {
                var seenFav = {}, mergedFav = [];
                remoteFavs.concat(localFavs).forEach(function (item) {
                    if (!item || !item.id || seenFav[item.id]) { return; }
                    seenFav[item.id] = 1;
                    mergedFav.push(item);
                    if (/^iptv:/i.test('' + item.id) && typeof IPTV !== 'undefined' && IPTV.setFavorite) {
                        IPTV.setFavorite('' + item.id, true);
                    }
                });
                if (typeof U !== 'undefined' && U.store) { U.store.set('veloom.favorites', mergedFav.slice(0, 200)); }
                if (typeof ViewParts !== 'undefined' && ViewParts.markHomeDirty) { ViewParts.markHomeDirty(); }
            } else if (localFavs.length) {
                tasks.push(pushBucket('favorites', localFavs.slice(0, 200), favBucket ? favBucket.version : undefined));
            }

            return Promise.all(tasks).then(function () {
                var c = loadCfg();
                c.lastSyncAt = Date.now();
                saveCfg(c);
                return { ok: true, lastSyncAt: c.lastSyncAt, buckets: Object.keys(buckets) };
            });
        });
    }

    return {
        DEFAULT_API: DEFAULT_API,
        getConfig: loadCfg,
        setApiBase: setApiBase,
        isPaired: isPaired,
        isHttpFallback: isHttpFallback,
        disconnect: disconnect,
        createHousehold: createHousehold,
        createPairCode: createPairCode,
        claimPairCode: claimPairCode,
        listDevices: listDevices,
        revokeDevice: revokeDevice,
        pullState: pullState,
        pushBucket: pushBucket,
        syncNow: syncNow
    };
})();
