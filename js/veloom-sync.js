/* Veloom Zero-Login Household Sync Client (ES5, Tizen 2.3 compatible).
   Global namespace: VeloomSync
   Pairs devices via a short-lived 6-digit code with zero email/password login.
   Each device holds its own random 256-bit bearer token; server stores only SHA-256. */
var VeloomSync = (function () {
    'use strict';

    var STORE_KEY = 'veloom.sync';
    var DEFAULT_API = 'https://veloom-sync-api.nano-carbay.workers.dev';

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

    function disconnect() {
        var c = loadCfg();
        saveCfg({ apiBase: c.apiBase, householdId: '', deviceId: '', deviceToken: '', deviceName: c.deviceName, lastSyncAt: 0 });
    }

    function setApiBase(url) {
        var c = loadCfg();
        if (typeof url === 'string' && /^https:\/\//i.test(url)) {
            c.apiBase = url.replace(/\/+$/, '');
            saveCfg(c);
        }
    }

    function request(method, path, body, useAuth) {
        var c = loadCfg();
        return new Promise(function (resolve, reject) {
            var xhr = new XMLHttpRequest();
            xhr.open(method, c.apiBase + path, true);
            xhr.timeout = 12000;
            if (body !== undefined && body !== null) {
                xhr.setRequestHeader('Content-Type', 'application/json');
            }
            if (useAuth && c.deviceToken) {
                xhr.setRequestHeader('Authorization', 'Bearer ' + c.deviceToken);
            }
            xhr.onreadystatechange = function () {
                if (xhr.readyState !== 4) { return; }
                var data = null;
                try { data = xhr.responseText ? JSON.parse(xhr.responseText) : null; } catch (e) {}
                if (xhr.status >= 200 && xhr.status < 300) {
                    resolve(data);
                } else {
                    var err = new Error((data && data.error) || ('HTTP ' + xhr.status));
                    err.status = xhr.status;
                    reject(err);
                }
            };
            xhr.onerror = function () { reject(new Error('network_error')); };
            xhr.ontimeout = function () { reject(new Error('timeout')); };
            xhr.send(body !== undefined && body !== null ? JSON.stringify(body) : null);
        });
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
