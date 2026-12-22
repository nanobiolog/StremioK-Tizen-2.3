/* Views, part 5 of 6 — text-entry pages (add addon / playlist) and Settings with its sections.
   Parts share one namespace, ViewParts (V): each part publishes the functions the
   others use, and borrows theirs through the small forwarders below (resolved when
   called, so load order only matters for js/views.js, which assembles Views). */
(function (V) {
    'use strict';

    // ----- from the other parts -----
    function addonActions() { return V.addonActions.apply(null, arguments); }   // core
    function buildTopMenu() { return V.buildTopMenu.apply(null, arguments); }   // core
    function clearCatalogCache() { return V.clearCatalogCache.apply(null, arguments); }   // home
    function refreshAddonRows() { return V.refreshAddonRows.apply(null, arguments); }   // home
    function closeModal() { return V.closeModal.apply(null, arguments); }   // core
    function confirm() { return V.confirm.apply(null, arguments); }   // core
    function header() { return V.header.apply(null, arguments); }   // core
    function isModalOpen() { return V.isModalOpen.apply(null, arguments); }   // core
    function markHomeDirty() { return V.markHomeDirty.apply(null, arguments); }   // home
    function onModalClose() { return V.onModalClose.apply(null, arguments); }   // core
    function pickList() { return V.pickList.apply(null, arguments); }   // core
    function playlistActions() { return V.playlistActions.apply(null, arguments); }   // core
    function scr() { return V.scr.apply(null, arguments); }   // core
    function showModal() { return V.showModal.apply(null, arguments); }   // core
    function pickMany() { return V.pickMany.apply(null, arguments); }   // core

    // ================= GENERIC TEXT-ENTRY PAGE =================
    // cfg = { title, hint, value, placeholder, validate(v)->err|null, onConfirm(v) }
    // Field kept high on its own page so the on-screen keyboard never covers it.
    function renderEntry(cfg) {
        var s = scr('addaddon');
        U.clear(s);
        s.appendChild(header(cfg.title || 'Değer girin'));

        var wrap = U.el('div', 'add-wrap');
        if (cfg.hint) { wrap.appendChild(U.el('div', 'add-hint', cfg.hint)); }

        var input = document.createElement('input');
        input.id = 'entry-input';
        input.type = cfg.secret ? 'password' : 'text';
        input.className = 'focusable add-input';
        input.value = cfg.value || '';
        if (cfg.placeholder) { input.placeholder = cfg.placeholder; }
        input.__onselect = function () {
            input.focus();
            var n = input.value.length;
            try { input.setSelectionRange(n, n); } catch (e) {}
        };
        input.onkeydown = function (ev) {
            if (ev.keyCode === 13) { if (ev.stopPropagation) { ev.stopPropagation(); } doConfirm(); }
        };
        wrap.appendChild(input);

        var row = U.el('div', 'add-btn-row');
        var confirmBtn = U.el('div', 'pill focusable', 'Onayla');
        var cancelBtn = U.el('div', 'pill focusable', 'İptal');
        confirmBtn.__onselect = doConfirm;
        cancelBtn.__onselect = function () { App.back(); };

        // Order: Validate · Confirm · Cancel
        var valBtn = null;
        if (cfg.validator) {
            valBtn = U.el('div', 'pill focusable', 'Doğrula');
            valBtn.__onselect = function () {
                var v = ('' + input.value).trim();
                if (!v) { U.toast('Önce bir anahtar girin'); return; }
                U.toast('Doğrulanıyor…', 4000);
                cfg.validator(v).then(function (ok) {
                    U.toast(ok ? '✓ Anahtar geçerli' : '✗ Anahtar reddedildi (veya ulaşılamadı)', 3500);
                });
            };
            row.appendChild(valBtn);
        }
        row.appendChild(confirmBtn);
        // From your phone (cfg.phone: what it's for): what's sent fills the field, to check and Confirm
        if (cfg.phone && V.phoneEntry) {
            var phoneBtn = U.el('div', 'pill focusable', '▣  Telefonunuzdan');
            phoneBtn.__onselect = function () {
                V.phoneEntry({ title: cfg.title || 'Değer girin', what: cfg.phone, validate: cfg.validate,
                    onText: function (t) { input.value = t; Focus.setFocus(confirmBtn); U.toast('Telefonunuzdan geldi: kontrol edip Onayla’ya basın', 3500); },
                    onType: function () { Focus.setFocus(input); } });
            };
            row.appendChild(phoneBtn);
        }
        row.appendChild(cancelBtn);
        wrap.appendChild(row);

        // DOWN from the field lands on Validate (or Confirm when there's no validator)
        input.__navDOWN = function () { Focus.setFocus(valBtn || confirmBtn); return true; };

        s.appendChild(wrap);
        Focus.setScope(s, input);

        function doConfirm() {
            var v = ('' + input.value).trim();
            var err = cfg.validate ? cfg.validate(v) : null;
            if (err) { U.toast(err); return; }
            cfg.onConfirm(v);
        }
    }

    // ================= SUBTITLE CONFIG =================
    var SUB_LANGS = [['off', 'Kapalı'], ['eng', 'İngilizce'], ['spa', 'İspanyolca'], ['fre', 'Fransızca'],
        ['ger', 'Almanca'], ['ita', 'İtalyanca'], ['por', 'Portekizce'], ['dut', 'Felemenkçe'],
        ['rus', 'Rusça'], ['ara', 'Arapça'], ['tur', 'Türkçe'], ['pol', 'Lehçe']];
    // A second choice, turned on when nothing is in the default language (from any source).
    var SUB_LANGS2 = [['none', 'Yok']].concat(SUB_LANGS.slice(1));
    var SUB_SIZES = [['small', 'Küçük'], ['medium', 'Orta'], ['large', 'Büyük'], ['xlarge', 'Çok Büyük']];

    function labelFor(list, v) {
        for (var i = 0; i < list.length; i++) { if (list[i][0] === v) { return list[i][1]; } }
        return v;
    }
    // A player setting row; OK opens a scrollable list picker. `store` ({get, set})
    // defaults to the subtitle settings.
    function subPickRow(caption, list, key, store) {
        store = store || { get: Player.getSubCfg, set: Player.setSubCfg };
        var row = U.el('div', 'addon-item focusable cfg-row');
        var name = U.el('div', 'a-name');
        function render() { name.textContent = caption + ':  ' + labelFor(list, store.get()[key]); }
        render();
        row.appendChild(name);
        row.appendChild(U.el('div', 'a-url', 'Seçmek için OK’a basın'));
        row.__onselect = function () {
            pickList(caption, list, store.get()[key], function (v) {
                var cfg = store.get(); cfg[key] = v; store.set(cfg);
                render();
            });
        };
        return row;
    }

    // Audio: same languages as subtitles, with "use the first track" in place of Off, and
    // a second choice for when the first isn't on the stream.
    var AUDIO_LANGS = [['default', 'Varsayılan (ilk parça)']].concat(SUB_LANGS.slice(1));
    var AUDIO_LANGS2 = [['none', 'Yok']].concat(SUB_LANGS.slice(1));
    // Switching to it, one choice: Quick (picked before it plays; a later switch reloads at
    // once), or Safe (picked once it plays) whose reload waits 3, 6 or 10 s after a start or a
    // jump: the 2017 TV's player crashes on a jump made right after another (10 s it needed).
    var AUDIO_SWITCH = [['quick', 'Hızlı (beklemeden)'], ['safe3', 'Güvenli, 3 saniye bekle'], ['safe6', 'Güvenli, 6 saniye bekle'], ['safe10', 'Güvenli, 10 saniye bekle (en güvenli)']];
    function settingsAudio(wrap) {
        var store = { get: Player.getAudioCfg, set: Player.setAudioCfg };
        var switching = {
            get: function () { var a = Player.getAudioCfg(); return { mode: a.switch === 'quick' ? 'quick' : 'safe' + a.wait }; },
            set: function (cfg) {
                var a = Player.getAudioCfg(), quick = cfg.mode === 'quick';
                a.switch = quick ? 'quick' : 'safe';
                a.wait = quick ? 0 : (parseInt(('' + cfg.mode).slice(4), 10) || 10);
                Player.setAudioCfg(a);
            }
        };
        wrap.appendChild(U.el('h2', null, 'Ses'));
        wrap.appendChild(subPickRow('Tercih edilen dil', AUDIO_LANGS, 'lang', store));
        wrap.appendChild(subPickRow('İkinci tercih', AUDIO_LANGS2, 'lang2', store));
        wrap.appendChild(subPickRow('Dil geçişi', AUDIO_SWITCH, 'mode', switching));
        wrap.appendChild(U.el('div', 'hint',
            'Tercih ettiğiniz dildeki ses parçası otomatik seçilir; yoksa ikinci tercih kullanılır. İzlerken kırmızı tuşla değiştirebilirsiniz. ' +
            'Dil geçişi: Hızlı, dilinizi hemen başlatır. Güvenli, Hızlı’da dil seçildiği halde başka dil duyulan dosyalar içindir (2017 TV’lerde 10 saniye gerekebilir).'));
        focusSettings();
    }

    // Appearance: background and accent color, applied right away and at every launch.
    var ACCENT_NAMES = { indigo: 'Çivit (varsayılan)', sky: 'Gök Mavisi', teal: 'Deniz Yeşili', emerald: 'Zümrüt',
        amber: 'Kehribar', orange: 'Turuncu', rose: 'Gül', violet: 'Menekşe', gray: 'Gri', darkgray: 'Koyu Gri' };
    // darkest to lightest (Dark is the default)
    var BACKGROUNDS = [['black', 'Siyah', null, '#000000'], ['dark', 'Koyu', null, '#0e1117'],
        ['gray', 'Açık Gri', null, '#e4e6ea'], ['white', 'Beyaz', null, '#ffffff']];
    function appearance() {
        var p = Stremio.getPrefs();
        var accent = p.accent, bg = p.bg;
        var bgs = { dark: 1, black: 1, gray: 1, white: 1 };
        return { accent: ACCENT_NAMES[accent] ? accent : 'indigo', bg: bgs[bg] ? bg : 'dark' };
    }
    function applyAppearance() {
        var a = appearance();
        U.applyTheme(a.accent, a.bg);
    }
    function settingsAppearance(wrap) {
        var store = { get: appearance, set: function (cfg) {
            Stremio.setPref('accent', cfg.accent);
            Stremio.setPref('bg', cfg.bg);
            applyAppearance();
        } };
        var accents = U.ACCENT_KEYS.map(function (k) { return [k, ACCENT_NAMES[k] || k, null, U.accentColor(k)]; });
        wrap.appendChild(U.el('h2', null, 'Görünüm'));
        wrap.appendChild(subPickRow('Arka plan', BACKGROUNDS, 'bg', store));
        wrap.appendChild(subPickRow('Vurgu rengi', accents, 'accent', store));
        wrap.appendChild(subPickRow('Afiş yönü', POSTER_SHAPES, 'posterShape', {
            get: function () { return { posterShape: Stremio.getPrefs().posterShape }; },
            set: function (cfg) { Stremio.setPref('posterShape', cfg.posterShape); markHomeDirty(); }   // Home redraws on return
        }));
        wrap.appendChild(subPickRow('Afişlerde puanlar', [['off', 'Kapalı'], ['on', 'Açık']], 'posterRatings', {
            get: function () { return { posterRatings: Stremio.getPrefs().posterRatings ? 'on' : 'off' }; },
            set: function (cfg) { Stremio.setPref('posterRatings', cfg.posterRatings === 'on'); markHomeDirty(); }
        }));
        if (typeof HubPreview !== 'undefined' && HubPreview.available()) {   // (the sideloaded app: see js/hubpreview.js)
            // one choice: the tiles' order, or none (sent at once, whatever the wait)
            wrap.appendChild(subPickRow('Ana ekran çubuğu önizlemesi', [['recent', 'En son izlenenler önce'], ['watching', 'İzlemeye devam sırasıyla'], ['off', 'Kapalı']], 'homeBar', {
                get: function () { var p = Stremio.getPrefs(); return { homeBar: p.homePreview ? p.homePreviewOrder : 'off' }; },
                set: function (cfg) {
                    Stremio.setPref('homePreview', cfg.homeBar !== 'off');
                    if (cfg.homeBar !== 'off') { Stremio.setPref('homePreviewOrder', cfg.homeBar === 'watching' ? 'watching' : 'recent'); }
                    HubPreview.send(true);
                }
            }));
        }
        wrap.appendChild(subPickRow('Spoilerları gizle', [['off', 'Kapalı'], ['pictures', 'Görseller'], ['all', 'Görseller ve özetler']], 'spoilers', {
            get: function () { return { spoilers: Stremio.getPrefs().spoilers }; },
            set: function (cfg) { Stremio.setPref('spoilers', cfg.spoilers); }
        }));
        var menu = sectionRow('Menü  ›', 'Üst menüyü sıralayın, sekmeleri gösterin veya gizleyin', 'menuorder');
        menu.className += ' cfg-row';
        wrap.appendChild(menu);
        var feeds = sectionRow('Ana sayfa akışları  ›', 'Ana sayfa satırlarını sıralayın, gösterin veya gizleyin', 'feeds');
        feeds.className += ' cfg-row';
        wrap.appendChild(feeds);
        var sfeeds = sectionRow('Arama sonuçları  ›', 'Arama satırlarını sıralayın, gösterin veya gizleyin', 'searchfeeds');
        sfeeds.className += ' cfg-row';
        wrap.appendChild(sfeeds);
        var back = _focusChild === 'menuorder' ? menu : _focusChild === 'feeds' ? feeds : _focusChild === 'searchfeeds' ? sfeeds : null;
        _focusChild = null;
        if (back) { Focus.setScope(scr('settings'), back); } else { focusSettings(); }
    }

    // Formats: what plays on this TV. At the top, your settings: whether failures mark
    // formats "Not working" on their own, and which resolutions are allowed. Below, what's
    // been learned, filling in as sources are played: a format is "Working" once a source
    // with it plays, "Not working" after failed starts that point at it. OK switches one
    // between Working and Not working (your choice then sticks); sources with a "Not
    // working" format or a resolution you don't allow go to the bottom of the source list.
    var FORMAT_GROUPS = ['Video profile', 'Video', 'HDR', 'Audio', 'File', 'Other'];
    var FORMAT_GROUP_LABELS = { 'Video profile': 'Video profili', Video: 'Video', HDR: 'HDR', Audio: 'Ses', File: 'Dosya', Other: 'Diğer' };
    var FORMAT_STATUS = { ok: 'Çalışıyor', bad: 'Çalışmıyor', unknown: 'Henüz belirsiz' };
    function settingsFormats(wrap, focusKey) {
        wrap.appendChild(U.el('h2', null, 'Formatlar'));
        var pref = null;
        function row(key, name, sub, cls, onSelect) {
            var r = U.el('div', 'addon-item focusable cfg-row format-row ' + cls);
            r.setAttribute('data-fk', key);
            r.appendChild(U.el('div', 'a-name', name));
            r.appendChild(U.el('div', 'a-url', sub));
            r.__onselect = function () { onSelect(); redrawFormats(key); };
            if (key === focusKey) { pref = r; }
            wrap.appendChild(r);
            return r;
        }
        var hide = Stremio.getPrefs().hideIncompatible;
        row('compatible', 'Uyumsuz kaynakları gizle:  ' + (hide ? 'Açık' : 'Kapalı'),
            'AV1 veya 10-bit H.264 etiketli kaynakları filtreler   ·   ' + (hide ? 'göstermek' : 'gizlemek') + ' için OK',
            'format-' + (hide ? 'ok' : 'unknown'), function () { Stremio.setPref('hideIncompatible', !hide); });

        // automatic "Not working" (what's already known stays either way)
        var auto = Stremio.getPrefs().formatsAuto;
        row('auto', '“Çalışmıyor” olarak otomatik işaretle:  ' + (auto ? 'Açık' : 'Kapalı'),
            auto ? 'TV oynatıcısının bildirdiği format hatalarından öğrenir   ·   kapatmak için OK'
                 : 'Hatalar kaydedilmez; mevcut işaretler kalır, oynatılanlar sayılmaya devam eder   ·   açmak için OK',
            'format-' + (auto ? 'ok' : 'unknown'), function () { Stremio.setPref('formatsAuto', !auto); });

        // allowed resolutions: yours to set, all allowed to begin with
        wrap.appendChild(U.el('div', 'formats-group', 'Çözünürlükler'));
        Stremio.resList().forEach(function (r) {
            row('res:' + r.res, r.label + ':  ' + (r.allowed ? 'İzin verildi' : 'İzin verilmedi'),
                (r.res === 0 ? 'Çözünürlüğü belirtilmeyen kaynaklar   ·   ' : '') + (r.allowed ? 'izni kaldırmak' : 'izin vermek') + ' için OK',
                'format-' + (r.allowed ? 'ok' : 'bad'), function () { Stremio.setResAllowed(r.res, !r.allowed); });
        });

        var list = Stremio.formatList();
        if (!list.length) {
            wrap.appendChild(U.el('div', 'hint',
                'Henüz format yok. Her kaynak oynattığınızda formatları (çözünürlük, kodek, bit derinliği, HDR, ses, dosya türü) ' +
                'çalışıyor veya başlamazsa çalışmıyor olarak buraya eklenir.'));
        }
        FORMAT_GROUPS.forEach(function (g) {
            var items = list.filter(function (f) { return f.group === g; });
            if (!items.length) { return; }
            items.sort(function (a, b) { return (a.order - b.order) || (a.label < b.label ? -1 : 1); });   // profiles: 4K first
            wrap.appendChild(U.el('div', 'formats-group', FORMAT_GROUP_LABELS[g] || g));
            items.forEach(function (f) {
                var sub = [];
                if (f.ok) { sub.push(f.ok + ' kez oynatıldı'); }
                if (f.fail) { sub.push(f.fail + ' kez başlamadı'); }
                sub.push(f.set ? 'sizin seçiminiz' : (f.status === 'ok' ? 'Çalışmıyor' : 'Çalışıyor') + ' işaretlemek için OK');
                row(f.key, f.label + ':  ' + FORMAT_STATUS[f.status], sub.join('   ·   '), 'format-' + f.status, function () {
                    Stremio.setFormat(f.key, f.status === 'ok' ? 'bad' : 'ok');
                });
            });
        });
        if (list.length) {
            var reset = U.el('div', 'addon-item focusable');
            reset.appendChild(U.el('div', 'a-name', 'Tüm formatları unut'));
            reset.appendChild(U.el('div', 'a-url', 'Bir sonraki oynatmadan itibaren yeniden öğren (çözünürlük ayarları korunur)'));
            reset.__onselect = function () {
                confirm('Bilinen tüm formatlar unutulsun mu?', 'Unut', function () { Stremio.resetFormats(); redrawFormats(null); });
            };
            wrap.appendChild(reset);
        }
        wrap.appendChild(U.el('div', 'hint',
            'İzin verilmeyen çözünürlükteki veya “Çalışmıyor” işaretli formattaki kaynaklar listenin en altına taşınır; ' +
            '▶ En iyisini oynat ve Sonraki bölüm bunları atlar.'));
        if (pref) { Focus.setScope(scr('settings'), pref); } else { focusSettings(); }
    }
    function redrawFormats(focusKey) {
        var s = scr('settings'), wrap = s.querySelector('.settings-wrap');
        U.clear(wrap);
        settingsFormats(wrap, focusKey);
    }

    // ---- Telefon Sunucusu (Android Torrent Server) ----
    var PHONE_MODES = [
        ['auto', 'Otomatik (Önce Telefon Sunucusu)'],
        ['phone', 'Yalnızca Telefon Sunucusu'],
        ['tv', 'Yalnızca TV Yerel Torrent']
    ];
    var _phoneListening = false;
    var _phoneLastKey = '';

    function phoneStateKey(st) {
        var i = st.info || {};
        return [st.connected ? 1 : 0, st.scanning ? 1 : 0, st.url || '', st.selected ? 1 : 0,
                i.name || '', typeof i.tempC === 'number' ? Math.round(i.tempC) : '',
                i.thermalLevel || '', st.lastError || ''].join('|');
    }

    function settingsPhone(wrap) {
        if (!_phoneListening && typeof PhoneServer !== 'undefined') {
            _phoneListening = true;
            PhoneServer.onChange(function (ns) {
                if (_settingsSection !== 'phone' || /\bhidden\b/.test(scr('settings').className || '') || isModalOpen()) { return; }
                var sEl = scr('settings');
                var scanTitle = sEl.querySelector('.phone-scan-title');
                var scanSub = sEl.querySelector('.phone-scan-sub');
                if (scanTitle && ns.scanning) { scanTitle.textContent = 'Ağ taranıyor… %' + ns.scanPct; }
                if (scanSub && ns.scanning) { scanSub.textContent = ns.scanMsg || 'Aktif port aranıyor…'; }
                var key = phoneStateKey(ns);
                if (key === _phoneLastKey) { return; }
                _phoneLastKey = key;
                var cur = Focus.current();
                var curIdx = -1;
                var items = sEl.querySelectorAll('.settings-wrap .addon-item');
                for (var ii = 0; ii < items.length; ii++) { if (items[ii] === cur) { curIdx = ii; break; } }
                renderSettings();
                if (curIdx >= 0) {
                    var nextItems = scr('settings').querySelectorAll('.settings-wrap .addon-item');
                    if (nextItems[curIdx]) { Focus.setScope(scr('settings'), nextItems[curIdx]); }
                }
            });
        }
        wrap.appendChild(U.el('h2', null, 'Telefon Sunucusu'));
        if (typeof PhoneServer === 'undefined') {
            wrap.appendChild(U.el('div', 'hint', 'Telefon sunucusu modülü yüklenemedi.'));
            focusSettings();
            return;
        }
        var st = PhoneServer.getState();
        _phoneLastKey = phoneStateKey(st);
        var cfg = PhoneServer.getPrefs();
        var info = st.info || {};

        var cards = U.el('div', 'phone-stat-grid');
        var addCard = function (label, value, cls) {
            var c = U.el('div', 'phone-stat-card' + (cls ? ' ' + cls : ''));
            c.appendChild(U.el('div', 'ps-lbl', label));
            c.appendChild(U.el('div', 'ps-val', value));
            cards.appendChild(c);
        };
        addCard('Bağlantı', st.connected ? 'Bağlı' : (st.scanning ? 'Taranıyor %' + st.scanPct : 'Bağlı Değil'), st.connected ? 'ok' : (st.scanning ? 'warn' : ''));
        if (st.connected) {
            addCard('Cihaz', info.name || info.model || 'Android Telefon', '');
            addCard('Adres', st.url.replace(/^http:\/\//, '') + ' (' + st.latencyMs + ' ms)', '');
            if (typeof info.tempC === 'number' && info.tempC > 0) {
                var tCls = info.tempC >= 42 ? 'hot' : (info.tempC >= 38 ? 'warn' : 'ok');
                addCard('Telefon Sıcaklığı', info.tempC.toFixed(1) + '°C · ' + PhoneServer.thermalLabel(info.thermalLevel), tCls);
            }
            addCard('TV Seçimi', st.selected ? 'Bu TV Seçili' : 'Otomatik', st.selected ? 'ok' : '');
        } else {
            addCard('TV IP', st.localIp || 'Bilinmiyor', '');
            if (st.lastError) { addCard('Durum', st.lastError, 'warn'); }
        }
        wrap.appendChild(cards);

        var scanRow = U.el('div', 'addon-item focusable');
        scanRow.appendChild(U.el('div', 'a-name phone-scan-title', st.scanning ? 'Ağ taranıyor… %' + st.scanPct : 'Ağı otomatik tara ve bağlan'));
        scanRow.appendChild(U.el('div', 'a-url phone-scan-sub', st.scanning ? (st.scanMsg || 'Aktif port aranıyor…') : 'Aynı Wi-Fi/Ethernet ağındaki aktif Veloom Server APK’sını otomatik bulur (port 18420/18421)'));
        scanRow.__onselect = function () {
            U.toast('Ağdaki telefon sunucusu aranıyor…', 2500);
            PhoneServer.scan({ force: true, deep: false }).then(function (res) {
                if (res.connected) { U.toast('Bağlandı: ' + ((res.info && res.info.name) || res.url), 3000); }
                else { U.toast('Telefon sunucusu bulunamadı. APK’nın açık ve aynı ağda olduğundan emin olun.', 4500); }
            });
        };
        wrap.appendChild(scanRow);

        var deepRow = U.el('div', 'addon-item focusable');
        deepRow.appendChild(U.el('div', 'a-name', '🔎  Geniş port taraması yap (18420–18424)'));
        deepRow.appendChild(U.el('div', 'a-url', 'Varsayılan port meşgulse tüm yedek portları tarar'));
        deepRow.__onselect = function () {
            U.toast('Geniş port taraması başlatıldı…', 3000);
            PhoneServer.scan({ force: true, deep: true });
        };
        wrap.appendChild(deepRow);

        var manualRow = U.el('div', 'addon-item focusable');
        manualRow.appendChild(U.el('div', 'a-name', 'Manuel adres: ' + (cfg.manualUrl || 'Ayarlanmadı')));
        manualRow.appendChild(U.el('div', 'a-url', 'Otomatik tarama başarısızsa telefon ekranında görünen IP:Port adresini girin (ör. 192.168.1.25:18420)'));
        manualRow.__onselect = function () {
            App.openEntry({
                title: 'Telefon Sunucusu Adresi',
                hint: 'Android uygulamasındaki adresi girin (ör. 192.168.1.25:18420). Temizlemek için boş bırakıp onaylayın.',
                value: cfg.manualUrl || (st.url ? st.url.replace(/^http:\/\//, '') : ''),
                placeholder: '192.168.1.25:18420',
                validate: function (v) { return PhoneServer.urlProblem(v); },
                onConfirm: function (v) {
                    var norm = PhoneServer.normalizeServerUrl(v);
                    PhoneServer.setPref('manualUrl', norm);
                    App.back();
                    if (norm) { U.toast('Adres kaydedildi, bağlanılıyor…', 2500); }
                    renderSettings();
                }
            });
        };
        wrap.appendChild(manualRow);

        var modeStore = {
            get: function () { return { mode: PhoneServer.getPrefs().mode }; },
            set: function (c) { PhoneServer.setPref('mode', c.mode); }
        };
        wrap.appendChild(subPickRow('Torrent oynatma modu', PHONE_MODES, 'mode', modeStore));

        var badgeRow = U.el('div', 'addon-item focusable cfg-row');
        badgeRow.appendChild(U.el('div', 'a-name', 'Üst menüde telefon durumunu göster: ' + (cfg.showBadge ? 'Açık' : 'Kapalı')));
        badgeRow.appendChild(U.el('div', 'a-url', 'Bağlıyken yeşil nokta, sıcaklık ve hızlı erişim düğmesini gösterir'));
        badgeRow.__onselect = function () { PhoneServer.setPref('showBadge', !cfg.showBadge); renderSettings(); };
        wrap.appendChild(badgeRow);

        var autoRow = U.el('div', 'addon-item focusable cfg-row');
        autoRow.appendChild(U.el('div', 'a-name', 'Arka planda otomatik tara: ' + (cfg.autoScan ? 'Açık' : 'Kapalı')));
        autoRow.appendChild(U.el('div', 'a-url', 'Bağlantı yokken aynı ağdaki telefonu düzenli aralıklarla arar'));
        autoRow.__onselect = function () { PhoneServer.setPref('autoScan', !cfg.autoScan); renderSettings(); };
        wrap.appendChild(autoRow);

        if (st.connected) {
            var testRow = U.el('div', 'addon-item focusable');
            testRow.appendChild(U.el('div', 'a-name', '✓  Bağlantıyı test et'));
            testRow.appendChild(U.el('div', 'a-url', 'Telefona anlık doğrulama gönderir ve gecikmeyi ölçer'));
            testRow.__onselect = function () {
                PhoneServer.sendTest().then(function (r) {
                    U.toast('Telefon hazır (' + r.latencyMs + ' ms)', 2500);
                }, function () { U.toast('Telefon yanıt vermedi', 3000); });
            };
            wrap.appendChild(testRow);

            var cleanRow = U.el('div', 'addon-item focusable');
            cleanRow.appendChild(U.el('div', 'a-name', 'Telefondaki torrent önbelleğini temizle'));
            cleanRow.appendChild(U.el('div', 'a-url', 'Geçici video parçalarını telefondan silerek depolama alanı açar'));
            cleanRow.__onselect = function () {
                PhoneServer.clearCache().then(function () {
                    U.toast('Telefon önbelleği temizlendi', 2500);
                }, function () { U.toast('Önbellek temizlenemedi', 3000); });
            };
            wrap.appendChild(cleanRow);
        }

        wrap.appendChild(U.el('div', 'hint', 'Kategoriler, afişler, özetler ve altyazılar bu TV’de internetten alınmaya devam eder. Bir film veya dizi açtığınızda torrent arabellekleme telefonda düşük ısınmalı modda çalışır ve TV’ye yerel ağdan aktarılır.'));
        focusSettings();
    }

    // ================= SETTINGS (sectioned) =================
    var _settingsSection = 'menu';

    function settingsRoot() { _settingsSection = 'menu'; renderSettings(); }
    function settingsSection(sec) { _settingsSection = sec || 'menu'; renderSettings(); }

    // Focus the first item in the settings content (not the top menu) so UP reaches the menu.
    function focusSettings() {
        var s = scr('settings');
        Focus.setScope(s, s.querySelector('.settings-wrap .focusable') || undefined);
    }

    // Settings is four groups (Content, Playback, Appearance, Diagnostics); each opens a page of
    // its sections. [title, description, section] rows; Appearance is its own page (its
    // look settings are right on it, above Home feeds and Search results).
    var SETTINGS_GROUPS = {
        content: { title: 'İçerik', rows: [
            ['Eklentiler', 'Katalog, akış ve altyazı eklentileri', 'addons'],
            ['IPTV', '', 'iptv'],
            ['Entegrasyonlar', 'API anahtarları (OMDb, TMDB, MDBList), nerede izlenir ülkesi', 'integrations'],


            ['Akış uygulamaları', 'Bir yapımın “nerede izlenir” kaynaklarını açan uygulamalarınız (Prime Video, Netflix, …)', 'appshortcuts'],
            ['USB sürücü', 'Yerel sekmesi: sürücünüzde bulunan ve yapımlarla eşleştirilen dosyalar', 'usb'],
            ['Yapılandırma dosyası içe aktar', 'Eklentileri ve API anahtarlarını içe aktarın', 'import']] },
        playback: { title: 'Oynatma', rows: [
            ['Telefon Sunucusu', 'Android APK torrent sunucusunu tara, bağlan ve ısı/hız durumunu gör', 'phone'],
            ['Ses', 'Tercih edilen ve ikinci ses dili', 'audio'],
            ['Altyazılar', 'Varsayılan dil, boyut, renk, arka plan, konum, yazı tipi', 'subtitles'],
            ['Atlama', 'İntro, özet, önizleme ve jenerikte sonraki bölüm: sor veya geri sayımdan sonra otomatik geç', 'skipping'],
            ['İleri/geri sarma ve önbellek', '◀ ▶ atlama süresi; yavaş bağlantılar için daha büyük önbellek; canlı kanal yeniden bağlanma', 'seeking'],
            ['Kaynak sıralaması', 'Kaynakların sıralanma biçimi (daha önce oynatılan, çözünürlük, sürüm türü…) ve eklenti sırası', 'ranking'],
            ['Formatlar', 'İzin verilen çözünürlükler ve bu TV’de çalışan formatlar', 'formats'],
            ['Gizli izleme', 'Hiçbir şey kaydetmeden oynat: ilerleme, İzlemeye devam, izlendi işaretleri veya Trakt yok', 'private']] },
        diagnostics: { title: 'Tanılama', rows: [
            ['Günlükler', 'Son sorunlar (başarısız indirmeler, oynatma ve betik hataları); açılış süreleri', 'logs'],
            ['Depolama', 'Veloom’un TV’de tuttuğu veriler; TV veritabanı ve kayıtlı kopyaları temizleme', 'storage'],
            ['Yüklü uygulamalar', 'TV’deki uygulamalar ve kimlikleri; OK ile açabilirsiniz', 'tvapps']] }
    };

    // Return true if BACK stepped a settings section back to the menu.
    // BACK goes up one level, onto the row it came from: from a section to its group (on
    // that section, not the first one), from Home feeds / Search results to Appearance,
    // from a group to the Settings list (on that group).
    var SECTION_PARENT = { menuorder: 'appearance', feeds: 'appearance', searchfeeds: 'appearance', aiomanager: 'addons' };
    Object.keys(SETTINGS_GROUPS).forEach(function (g) {
        SETTINGS_GROUPS[g].rows.forEach(function (row) { SECTION_PARENT[row[2]] = g; });
    });
    var _focusChild = null;   // the section whose row to focus when back on its parent
    function backInSettings() {
        if (_settingsSection === 'menu') { return false; }
        if (_settingsSection === 'veloomsync') { stopSyncPoll(); }
        _focusChild = _settingsSection;
        _settingsSection = SECTION_PARENT[_settingsSection] || 'menu';
        renderSettings();
        return true;
    }

    var _crumbSection = null;
    function renderSettings() {
        if (_settingsSection !== _crumbSection) { _crumbSection = _settingsSection; U.crumb('settings: ' + _settingsSection); }
        var s = scr('settings');
        U.clear(s);
        s.appendChild(buildTopMenu('settings'));   // shared top menu (UP reaches it; no Back button)
        var wrap = U.el('div', 'settings-wrap');
        s.appendChild(wrap);
        if (_settingsSection === 'account') { settingsAccount(wrap); }
        else if (_settingsSection === 'addons') { settingsAddons(wrap); }
        else if (_settingsSection === 'iptv') { settingsIptv(wrap); }
        else if (_settingsSection === 'integrations') { settingsIntegrations(wrap); }
        else if (_settingsSection === 'audio') { settingsAudio(wrap); }
        else if (_settingsSection === 'phone') { settingsPhone(wrap); }
        else if (_settingsSection === 'subtitles') { settingsSubtitles(wrap); }
        else if (_settingsSection === 'skipping') { settingsSkipping(wrap); }
        else if (_settingsSection === 'seeking') { settingsSeeking(wrap); }
        else if (_settingsSection === 'menuorder') { settingsFeeds(wrap, 'menu'); }
        else if (_settingsSection === 'feeds') { settingsFeeds(wrap, 'home'); }
        else if (_settingsSection === 'searchfeeds') { settingsFeeds(wrap, 'search'); }
        else if (_settingsSection === 'ranking') { settingsFeeds(wrap, 'ranking'); }
        else if (SETTINGS_GROUPS[_settingsSection]) { settingsGroup(wrap, _settingsSection); }
        else if (_settingsSection === 'logs') { settingsLogs(wrap); }
        else if (_settingsSection === 'storage') { settingsStorage(wrap); }
        else if (_settingsSection === 'tvapps') { settingsTvApps(wrap); }
        else if (_settingsSection === 'usb') { settingsUsb(wrap); }
        else if (_settingsSection === 'private') { settingsPrivate(wrap); }
        else if (_settingsSection === 'appshortcuts') { settingsAppShortcuts(wrap); }
        else if (_settingsSection === 'import') { settingsImport(wrap); }
        else if (_settingsSection === 'aiomanager') { settingsAiom(wrap); }
        else if (_settingsSection === 'appearance') { settingsAppearance(wrap); }
        else if (_settingsSection === 'formats') { settingsFormats(wrap); }
        else if (_settingsSection === 'veloomsync') { settingsVeloomSync(wrap); }
        else { settingsMenu(wrap); }
        var ver = appVersion();
        if (ver) { s.appendChild(U.el('div', 'settings-version', 'Veloom ' + ver)); }
    }

    // The app version, from the ?v= cache-buster build.sh stamps on every script tag
    // (kept in sync with package.json / config.xml; works on TizenBrew and desktop too).
    function appVersion() {
        var tag = document.querySelector('script[src*="views.js"]');
        var m = tag && /[?&]v=([0-9][0-9.]*)/.exec(tag.getAttribute('src') || '');
        return m ? m[1] : '';
    }

    function sectionRow(title, sub, section) {
        var r = U.el('div', 'addon-item focusable');
        r.setAttribute('data-section', section);
        r.appendChild(U.el('div', 'a-name', title));
        if (sub) { r.appendChild(U.el('div', 'a-url', sub)); }
        r.__onselect = function () { _settingsSection = section; renderSettings(); };
        return r;
    }

    // Settings > IPTV's status line while playlists are read (one listener for the app).
    var _iptvStatusEl = null;
    if (typeof IPTV !== 'undefined' && IPTV.onProgress) {
        IPTV.onProgress(function (n) {
            var el = _iptvStatusEl;
            if (el && document.documentElement.contains(el) && /^(Checking|Reading)/.test(el.textContent)) {
                el.textContent = 'Oynatma listeleri okunuyor…  ' + ('' + n).replace(/\B(?=(\d{3})+(?!\d))/g, ',') + ' kanal';
            }
        });
    }

    // TizenBrew serves every module from the same address, so they all share one storage:
    // another module you install can read what StremioK saves (see the README).
    var TIZENBREW_NOTE = '⚠ TizenBrew ile yüklendi: diğer TizenBrew modülleri, API anahtarları ve belirteçli eklenti bağlantıları dahil Veloom’un kaydettiği verileri okuyabilir. Yalnızca güvendiğiniz modülleri yükleyin; doğrudan yüklenen (sideload) uygulama verilerini izole tutar.';
    var _syncPairCode = '', _syncPairExp = 0, _syncPollTimer = null, _syncPollBusy = false;
    function stopSyncPoll() {
        if (_syncPollTimer) { clearInterval(_syncPollTimer); _syncPollTimer = null; }
        _syncPollBusy = false;
    }
    function renderSyncQrCard(box, code) {
        U.clear(box);
        var flex = U.el('div', 'sync-pair-flex');
        var qrBox = U.el('div', 'sync-qr-box');
        var payload = 'veloom://pair?code=' + code;
        qrBox.appendChild(U.el('div', 'hint', 'QR…'));
        (typeof qrcode !== 'undefined' ? Promise.resolve() : U.loadScript('js/qrcode.js')).then(function () {
            U.clear(qrBox);
            var qr = U.qrCanvas ? U.qrCanvas(payload, 0, { level: 'L', quiet: 2, fit: 320 }) : null;
            if (qr) { qrBox.appendChild(qr); }
            else { qrBox.appendChild(U.el('div', 'hint', payload)); }
        }, function () {
            U.clear(qrBox);
            qrBox.appendChild(U.el('div', 'hint', payload));
        });
        var col = U.el('div', 'sync-code-col');
        col.appendChild(U.el('div', 'sync-code-lbl', '6-Digit Pairing Code (Valid 5 min)'));
        col.appendChild(U.el('div', 'sync-code-val', code));
        col.appendChild(U.el('div', 'sync-code-hint', 'Open Veloom on your phone → Sync → Scan QR Code or type the 6 digits above. No login required.'));
        flex.appendChild(qrBox);
        flex.appendChild(col);
        box.appendChild(flex);
    }
    function settingsVeloomSync(wrap) {
        stopSyncPoll();
        wrap.appendChild(U.el('h2', null, 'Veloom Sync (Phone Pair & QR)'));
        if (typeof VeloomSync === 'undefined') {
            wrap.appendChild(U.el('div', 'hint', 'Sync module could not be loaded.'));
            return;
        }
        var cfg = VeloomSync.getConfig();
        var paired = VeloomSync.isPaired();
        var statusHint = U.el('div', 'hint', paired
            ? ('Paired  ·  Device: ' + cfg.deviceName)
            : 'Generating a pairing QR code automatically creates a private, password-free household for this TV.');
        wrap.appendChild(statusHint);

        var qrCard = U.el('div', 'sync-pair-card');
        if (_syncPairCode && Date.now() < _syncPairExp) {
            renderSyncQrCard(qrCard, _syncPairCode);
        } else {
            qrCard.style.display = 'none';
        }
        wrap.appendChild(qrCard);

        var devicesHint = U.el('div', 'hint', '');
        devicesHint.style.display = 'none';
        wrap.appendChild(devicesHint);
        var genRow = null;

        function renderDevices(devs) {
            var names = [];
            for (var i = 0; i < devs.length; i++) {
                var d = devs[i];
                var label = d.name || d.platform || 'Device';
                names.push(label);
            }
            if (names.length) {
                devicesHint.style.display = 'block';
                devicesHint.textContent = 'Connected devices (' + names.length + '): ' + names.join('  ·  ');
            }
        }

        function snapshotDevices(cb) {
            var cur = VeloomSync.getConfig();
            if (!VeloomSync.isPaired()) { cb({}, 0); return; }
            VeloomSync.listDevices().then(function (r) {
                var devs = (r && r.devices) || [];
                var map = {};
                for (var i = 0; i < devs.length; i++) {
                    if (devs[i] && devs[i].id) { map[devs[i].id] = 1; }
                }
                renderDevices(devs);
                cb(map, devs.length);
            }, function () {
                var fallbackMap = {};
                if (cur.deviceId) { fallbackMap[cur.deviceId] = 1; }
                cb(fallbackMap, cur.deviceId ? 1 : 0);
            });
        }

        function startSyncPoll(baseMap, baseCount) {
            stopSyncPoll();
            _syncPollTimer = setInterval(function () {
                if (_settingsSection !== 'veloomsync' || /\bhidden\b/.test(scr('settings').className || '') || !_syncPairCode || Date.now() >= _syncPairExp) {
                    stopSyncPoll();
                    return;
                }
                if (_syncPollBusy) { return; }
                _syncPollBusy = true;
                VeloomSync.listDevices().then(function (r) {
                    _syncPollBusy = false;
                    var devs = (r && r.devices) || [];
                    var curId = VeloomSync.getConfig().deviceId;
                    var added = null;
                    for (var i = 0; i < devs.length; i++) {
                        var d = devs[i];
                        if (!d || !d.id) { continue; }
                        if (!baseMap[d.id] && d.id !== curId) { added = d; break; }
                    }
                    if (!added && baseCount > 0 && devs.length > baseCount) {
                        added = devs[devs.length - 1];
                    }
                    if (added) {
                        stopSyncPoll();
                        _syncPairCode = '';
                        _syncPairExp = 0;
                        qrCard.style.display = 'none';
                        var nm = added.name || added.platform || 'Phone';
                        statusHint.textContent = '✓ Paired  ·  Connected to ' + nm;
                        renderDevices(devs);
                        if (genRow) {
                            var nmEl = genRow.querySelector('.a-name');
                            if (nmEl) { nmEl.textContent = 'Show QR & 6-Digit Pair Code'; }
                        }
                        U.toast('✓ Paired with ' + nm, 3500);
                        VeloomSync.syncNow().then(function () {}, function () {});
                    }
                }, function () {
                    _syncPollBusy = false;
                });
            }, 2500);
        }

        function generateAndShowQr() {
            stopSyncPoll();
            U.spinner(true, 'Generating QR & pair code…');
            var setup = VeloomSync.isPaired() ? Promise.resolve(VeloomSync.getConfig()) : VeloomSync.createHousehold('Samsung Tizen TV');
            setup.then(function () {
                return new Promise(function (resolve) {
                    snapshotDevices(function (map, cnt) { resolve({ map: map, cnt: cnt }); });
                });
            }).then(function (snap) {
                return VeloomSync.createPairCode().then(function (r) {
                    return { r: r, snap: snap };
                });
            }).then(function (res) {
                var r = res.r;
                U.spinner(false);
                if (r && r.code) {
                    _syncPairCode = '' + r.code;
                    _syncPairExp = Date.now() + 4.5 * 60 * 1000;
                    qrCard.style.display = 'block';
                    renderSyncQrCard(qrCard, _syncPairCode);
                    if (genRow) {
                        var nmEl = genRow.querySelector('.a-name');
                        if (nmEl) { nmEl.textContent = 'Refresh QR & 6-Digit Pair Code'; }
                    }
                    if (VeloomSync.isHttpFallback && VeloomSync.isHttpFallback()) {
                        statusHint.textContent = 'Ready · Tizen 2.3 HTTP compatibility mode (2015 TV lacks modern TLS)';
                    } else {
                        statusHint.textContent = 'Waiting for phone to scan QR code or enter ' + _syncPairCode + '…';
                    }
                    U.toast('Pair code ready: ' + _syncPairCode, 3000);
                    startSyncPoll(res.snap.map, res.snap.cnt);
                }
            }, function (e) {
                U.spinner(false);
                U.toast('Sync error: ' + ((e && e.message) || 'network'), 4000);
            });
        }

        function actionRow(title, sub, fn) {
            var r = U.el('div', 'addon-item focusable');
            r.appendChild(U.el('div', 'a-name', title));
            if (sub) { r.appendChild(U.el('div', 'a-url', sub)); }
            r.__onselect = fn;
            wrap.appendChild(r);
            return r;
        }

        genRow = actionRow(_syncPairCode ? 'Refresh QR & 6-Digit Pair Code' : 'Show QR & 6-Digit Pair Code', 'Scan from Veloom phone app (Sync tab) to pair instantly', generateAndShowQr);

        actionRow('Enter 6-Digit Code from Phone', 'Pair this TV to an existing phone or Mac household', function () {
            App.openEntry({
                title: '6-Digit Pairing Code',
                placeholder: '123456',
                hint: 'Enter the 6-digit code shown on your phone or Mac (Veloom → Sync)',
                validate: function (v) { return /^\d{6}$/.test(('' + v).replace(/\s+/g, '')) ? null : 'Enter 6 digits'; },
                onConfirm: function (v) {
                    stopSyncPoll();
                    U.spinner(true);
                    VeloomSync.claimPairCode(v, 'Samsung Tizen TV').then(function () {
                        U.spinner(false);
                        _syncPairCode = '';
                        U.toast('Paired with household!', 2500);
                        App.back();
                        renderSettings();
                    }, function (e) {
                        U.spinner(false);
                        U.toast('Invalid or expired code: ' + ((e && e.message) || ''), 4000);
                    });
                }
            });
        });

        if (paired) {
            actionRow('Sync Now', 'Sync addons & language preferences with paired devices', function () {
                U.spinner(true);
                VeloomSync.syncNow().then(function () {
                    U.spinner(false);
                    U.toast('Sync complete', 2500);
                    renderSettings();
                }, function (e) {
                    U.spinner(false);
                    U.toast('Sync error: ' + ((e && e.message) || ''), 3500);
                });
            });
            actionRow('Disconnect This TV', 'Clears local sync token; keeps local settings & playlists', function () {
                confirm('Disconnect this TV from Veloom Sync?', 'Disconnect', function () {
                    stopSyncPoll();
                    VeloomSync.disconnect();
                    _syncPairCode = '';
                    renderSettings();
                });
            });
        }
        if (!_syncPairCode || Date.now() >= _syncPairExp) {
            setTimeout(generateAndShowQr, 80);
        } else {
            snapshotDevices(function (map, cnt) {
                startSyncPoll(map, cnt);
            });
        }
        focusSettings();
    }

    function settingsMenu(wrap) {
        wrap.appendChild(U.el('h2', null, Stremio.t ? Stremio.t('settings') : 'Ayarlar'));
        if (Stremio.LANGS && Stremio.setUiLang) {
            var langRow = U.el('div', 'addon-item focusable');
            langRow.appendChild(U.el('div', 'a-name', Stremio.t('langTitle') + ':  ' + Stremio.langLabel()));
            langRow.appendChild(U.el('div', 'a-url', Stremio.t('langSub')));
            langRow.__onselect = function () {
                V.showLangOnboarding(function () {
                    markHomeDirty();
                    renderSettings();
                    U.toast(Stremio.langLabel(), 2000);
                });
            };
            wrap.appendChild(langRow);
        }
        if (typeof VeloomSync !== 'undefined') {
            var vsPaired = VeloomSync.isPaired();
            wrap.appendChild(sectionRow(
                'Veloom Sync · QR & Pair Code',
                vsPaired ? 'Paired · Show QR/code to add another phone or sync now' : 'Show QR code & 6-digit code to pair your phone (no login)',
                'veloomsync'
            ));
        }
        var account = typeof StremioAccount !== 'undefined' && StremioAccount.profile();
        if (typeof IPTV !== 'undefined' && Stremio.iptvGetPlaylists) {
            var iptvCnt = Stremio.iptvGetPlaylists().length;
            wrap.appendChild(sectionRow('IPTV', iptvCnt ? (iptvCnt + Stremio.t('iptvSettingsCount')) : Stremio.t('iptvSettingsSub'), 'iptv'));
        }
        wrap.appendChild(sectionRow('Stremio hesabı', account ? 'Bağlı: ' + account.label : 'QR kod ile giriş yap · kitaplığınız ve hesap eklentileriniz bu TV’de', 'account'));
        wrap.appendChild(sectionRow('İçerik', 'Eklentiler, API anahtarları, akış uygulamaları ve yapılandırma dosyası içe aktarma', 'content'));
        wrap.appendChild(sectionRow('Oynatma', 'Ses ve altyazılar, kaynak sıralaması, akış kaynakları, formatlar', 'playback'));
        wrap.appendChild(sectionRow('Görünüm', 'Arka plan, vurgu rengi, afiş yönü, Ana sayfa akışları, Arama sonuçları', 'appearance'));
        wrap.appendChild(sectionRow('Tanılama', 'Günlükler, depolama, yüklü uygulamalar; kurulum bilgileri', 'diagnostics'));
        if (typeof YTPlay !== 'undefined' && YTPlay.installMode && YTPlay.installMode() === 'tizenbrew') { wrap.appendChild(U.el('div', 'hint', TIZENBREW_NOTE)); }
        focusBack(wrap);
    }
    // Back from a section: on its row (not the first one).
    function focusBack(wrap) {
        var backTo = null, rowsNow = wrap.querySelectorAll('.addon-item');
        for (var bi = 0; _focusChild && bi < rowsNow.length; bi++) { if (rowsNow[bi].getAttribute('data-section') === _focusChild) { backTo = rowsNow[bi]; } }
        _focusChild = null;
        if (backTo) { Focus.setScope(scr('settings'), backTo); } else { focusSettings(); }
    }
    // A group's page: its sections; Diagnostics also says how StremioK was installed.
    function settingsGroup(wrap, key) {
        var g = SETTINGS_GROUPS[key];
        wrap.appendChild(U.el('h2', null, g.title));
        g.rows.forEach(function (row) { wrap.appendChild(sectionRow(row[0], row[2] === 'iptv' ? Stremio.t('iptvContentSub') : row[1], row[2])); });
        if (key === 'diagnostics') {
            if (typeof YTPlay !== 'undefined' && YTPlay.installMode && YTPlay.installMode() === 'tizenbrew') { wrap.appendChild(U.el('div', 'hint', TIZENBREW_NOTE)); }
            // How StremioK was installed, and whether its YouTube service (channels, trailers) answers
            if (typeof YTPlay !== 'undefined' && YTPlay.installLabel) {
                var about = U.el('div', 'hint settings-about', 'Kurulum: ' + YTPlay.installLabel() + '   ·   YouTube hizmeti: kontrol ediliyor…');
                wrap.appendChild(about);
                YTPlay.isRunning().then(function (up) {
                    about.textContent = 'Kurulum: ' + YTPlay.installLabel() + '   ·   YouTube hizmeti: ' +
                        (up ? 'çalışıyor' : YTPlay.installMode() === 'wgt' ? 'gerektiğinde başlar' : 'çalışmıyor');
                });
            }
        }
        focusBack(wrap);
    }

    var _addonFocus = null;   // { url, ctl }: the ▲ / ▼ just pressed, focused again once redrawn
    // What an addon gives StremioK, from its manifest: catalogs (how many), search, details,
    // sources, subtitles; and the kinds of titles.
    var TYPE_NAMES = { movie: 'Filmler', series: 'Diziler', anime: 'Anime', tv: 'TV', channel: 'Kanallar', events: 'Etkinlikler', sport: 'Spor', radio: 'Radyo', other: 'Diğer' };
    function addonGives(m) {
        var res = (m.resources || []).map(function (r) { return typeof r === 'string' ? r : r && r.name; });
        var cats = m.catalogs || [], bits = [], types = [];
        if (cats.length) { bits.push('Kataloglar (' + cats.length + ')'); }
        if (cats.some(function (c) { return (c.extra || []).some(function (e) { return e && e.name === 'search'; }) || (c.extraSupported || []).indexOf('search') !== -1; })) { bits.push('Arama'); }
        if (res.indexOf('meta') !== -1) { bits.push('Detaylar'); }
        if (res.indexOf('stream') !== -1) { bits.push('Kaynaklar'); }
        if (res.indexOf('subtitles') !== -1) { bits.push('Altyazılar'); }
        (m.types || []).forEach(function (t) {
            var n = TYPE_NAMES[t] || (('' + t).charAt(0).toUpperCase() + ('' + t).slice(1));
            if (types.indexOf(n) === -1) { types.push(n); }
        });
        return 'Sağladığı: ' + (bits.length ? bits.join(' · ') : 'Veloom’un kullanabileceği bir şey yok') + (types.length ? '   ·   ' + types.slice(0, 8).join(', ') : '');
    }
    // An addon's logo tile: its initial (the first character, an emoji whole; "?" for one that
    // didn't load; drawn by the CSS from data-initial, so the row's text is still its name),
    // and over it the logo from its manifest (Stremio.addonLogo), loaded with the other
    // artwork; one that can't load is taken away, leaving the initial.
    function addonTile(m, url) {
        var name = ('' + ((m && m.name) || '')).replace(/^\s+/, ''), c = name.charCodeAt(0);
        var tile = U.el('div', 'addon-logo');
        tile.setAttribute('data-initial', !m ? '?' : name ? name.slice(0, c >= 0xD800 && c <= 0xDBFF ? 2 : 1).toUpperCase() : 'A');
        var src = Stremio.addonLogo ? Stremio.addonLogo(m, url) : null;
        if (src) {
            var img = document.createElement('img');
            img.onload = function () { tile.className = 'addon-logo loaded'; };
            img.onerror = function () { if (img.parentNode) { img.parentNode.removeChild(img); } tile.className = 'addon-logo'; };
            tile.appendChild(img);
            U.deferImage(img, src);
        }
        return tile;
    }
    function settingsAddons(wrap) {
        wrap.appendChild(U.el('h2', null, 'Eklentiler'));
        // Home-network links from addons on the internet (see Stremio.blocksLocal)
        var allow = !!Stremio.getPrefs().allowLocal;
        var lan = U.el('div', 'addon-item focusable cfg-row');
        lan.appendChild(U.el('div', 'a-name', 'İnternet eklentilerinden yerel ağ bağlantıları:  ' + (allow ? 'İzin verildi' : 'Engellendi')));
        lan.appendChild(U.el('div', 'a-url', (allow ? 'İnternetteki bir eklenti ev ağınıza (modem, NAS, kameralar…) bağlantılar gönderebilir'
            : 'İnternet eklentilerinin ev ağınıza yönlendirdiği bağlantılar hariç tutulur (kendi ağınızdaki eklentiler etkilenmez)') +
            '   ·   ' + (allow ? 'engellemek' : 'izin vermek') + ' için OK'));
        lan.__onselect = function () { Stremio.setAllowLocal(!allow); clearCatalogCache(); renderSettings(); };
        wrap.appendChild(lan);
        wrap.appendChild(subPickRow('Eklenti bekleme süresi', ADDON_WAITS, 'addonWait', {
            get: function () { return { addonWait: '' + Stremio.getPrefs().addonWait }; },
            set: function (cfg) { Stremio.setPref('addonWait', +cfg.addonWait || 0); }
        }));
        Stremio.loadAddons().then(function (addons) {
            var urls = Stremio.getAddonUrls(), want = null;
            if (urls.length > 1) { wrap.appendChild(U.el('div', 'hint', '▲ / ▼ sırayı belirler: yapım detayları en üstteki uygun eklentiden alınır.')); }
            urls.forEach(function (url) {
                var off = !!(Stremio.isAddonOff && Stremio.isAddonOff(url)), kept = off && Stremio.savedManifest ? Stremio.savedManifest(url) : null;
                var loaded = addons.find(function (a) { return a.url === url; }) || (kept ? { url: url, manifest: kept } : null);   // (one that's off: its saved manifest)
                var frow = U.el('div', 'feed-row playlist-row' + (off ? ' feed-off' : ''));
                var btns = orderButtons(function (dir, ctl) { if (Stremio.moveAddon(url, dir)) { _addonFocus = { url: url, ctl: ctl }; refreshAddonRows(); renderSettings(); } });
                var item = U.el('div', 'addon-item focusable playlist-item has-logo');
                item.appendChild(addonTile(loaded && loaded.manifest, url));
                var why = !loaded && Stremio.manifestProblem ? Stremio.manifestProblem(url) : '';   // "too large (over 2 MB)", "not an addon manifest"…
                var nm = U.el('div', 'a-name', (loaded ? (loaded.manifest.name || 'Eklenti') : off ? 'Eklenti' : '(yüklenemedi' + (why ? ': ' + why : '') + ')') + (off ? '   (kapalı)' : ''));
                var origin = Stremio.addonOrigin ? Stremio.addonOrigin(url) : '', ob = originBadge(origin);
                if (ob) { nm.appendChild(ob); }
                item.appendChild(nm);
                item.appendChild(U.el('div', 'a-url', U.redactUrl(url) + (origin ? '   ·   ' + ORIGIN_BADGE[origin][2] : '')));   // (personal tokens masked)
                if (loaded) { item.appendChild(U.el('div', 'a-url addon-gives', addonGives(loaded.manifest))); }
                var said = !loaded && Stremio.manifestDetail ? Stremio.manifestDetail(url) : '';   // the addon's own error message
                if (said) { item.appendChild(U.el('div', 'a-url addon-said', 'Eklenti yanıtı: ' + said)); }
                var note = Stremio.thirdPartyNote ? Stremio.thirdPartyNote(loaded ? loaded.manifest.id : url) : '';   // (WatchHub)
                if (note) { item.appendChild(U.el('div', 'a-url addon-said', '⚠ ' + note)); }
                var name = loaded ? (loaded.manifest.name || 'Eklenti') : 'bu eklenti';
                item.__onselect = function () {
                    addonActions(name, url);
                };
                if (urls.length > 1) { btns.forEach(function (b) { frow.appendChild(b); }); }
                frow.appendChild(item);
                wrap.appendChild(frow);
                if (_addonFocus && _addonFocus.url === url) { want = btns[ctlIndex(_addonFocus.ctl)]; }
            });

            var addRow = U.el('div', 'addon-item focusable add-row');
            addRow.appendChild(U.el('div', 'a-name', '+  Eklenti ekle'));
            addRow.appendChild(U.el('div', 'a-url', 'Ayrı sayfada bir Stremio eklenti manifest adresi girin'));
            addRow.__onselect = function () {
                App.openEntry({
                    title: 'Eklenti ekle', phone: 'addon',
                    hint: 'Bir Stremio eklenti manifest adresi girin. Onayla’ya basmadan kaydedilmez.',
                    value: 'https://', placeholder: 'https://addon.example/manifest.json',
                    validate: function (v) { return U.urlProblem(v) || null; },   // (U.parseUrl: http(s), a real host, no user:password@)
                    onConfirm: function (v) {
                        var added = Stremio.addAddon(v), note = Stremio.thirdPartyNote(added || v);
                        refreshAddonRows(added || null);
                        U.toast(note ? 'Eklenti eklendi. ' + note : 'Eklenti eklendi', note ? 8000 : undefined);
                        App.back(); renderSettings();
                    }
                });
            };
            wrap.appendChild(addRow);
            if (typeof StremioAccount !== 'undefined') {
                var acct = U.el('div', 'addon-item focusable add-row');
                var an = U.el('div', 'a-name', 'Stremio hesabınızdan eklentileri içe aktar');
                an.appendChild(originBadge('stremio'));
                acct.appendChild(an);
                acct.appendChild(U.el('div', 'a-url', 'Telefonunuzla QR kod okutarak giriş yapın, ardından eklenecek eklentileri seçin (Veloom hemen çıkış yapar)'));
                acct.__onselect = stremioImport;
                wrap.appendChild(acct);
            }
            if (typeof YTPlay !== 'undefined' && YTPlay.aiomAddons && YTPlay.installMode() !== 'browser') {
                var am = aiomSaved();
                var aio = U.el('div', 'addon-item focusable');
                aio.setAttribute('data-section', 'aiomanager');
                var aname = U.el('div', 'a-name', 'AIOManager' + (am.base ? '  ·  ' + shortHost(am.base) : ''));
                aname.appendChild(originBadge('aiomanager'));
                aio.appendChild(aname);
                aio.appendChild(U.el('div', 'a-url', am.base && am.key ? (am.at ? 'Son eşitleme: ' + U.dayLabel(am.at) + '   ·   ' : '') + '↻ Eşitleme için OK: yenile, yenileri ekle, kaldırılanları sil'
                    : 'AIOManager adresiniz ve API anahtarınızla eklentilerinizi eşitleyin'));
                aio.__onselect = function () { _settingsSection = 'aiomanager'; renderSettings(); };
                wrap.appendChild(aio);
                if (_focusChild === 'aiomanager') { want = aio; _focusChild = null; }
            }

            wrap.appendChild(U.el('div', 'hint',
                'Veloom içerik barındırmaz — katalog, akış ve altyazı için Stremio eklenti manifest adresleri ekleyin.'));
            _addonFocus = null;
            if (want) { Focus.setScope(scr('settings'), want); } else { focusSettings(); }
        });
    }

    // Import addons from your Stremio account (js/stremio-account.js): a QR code of Stremio's
    // sign-in link, asked until you approve on your phone; then the account's addons to tick
    // (none ticked; yours already shown as such); the account signed out as soon as it's read.
    function stremioImport(persistent) {
        var existing = document.querySelector('.modal-overlay');
        if (existing) { existing.parentNode.removeChild(existing); }
        var overlay = U.el('div', 'modal-overlay'), box = U.el('div', 'modal-box');
        box.appendChild(U.el('div', 'modal-msg', persistent === true ? 'Stremio’ya giriş yap' : 'Stremio hesabınızdan eklentileri içe aktar'));
        var body = U.el('div', 'trakt-connect');
        body.appendChild(U.el('div', 'tc-line', 'Stremio’dan kod isteniyor…'));
        box.appendChild(body);
        var row = U.el('div', 'modal-row'), cancel = U.el('div', 'pill focusable modal-btn', 'İptal');
        cancel.__onselect = function () { closeModal(); };
        row.appendChild(cancel);
        box.appendChild(row);
        overlay.appendChild(box);
        document.body.appendChild(overlay);
        showModal(overlay, cancel);
        var gone = false, connectingKey = null;
        onModalClose(function () { gone = true; if (connectingKey) { StremioAccount.cancelConnection(connectingKey); connectingKey = null; } });
        function stopped() { return gone; }
        function fail(e) {
            if (gone) { return; }
            U.clear(body);
            body.appendChild(U.el('div', 'tc-line', (persistent === true ? 'Bağlanılamadı: ' : 'İçe aktarılamadı: ') + ((e && e.message) || 'bilinmiyor')));
        }
        StremioAccount.start().then(function (c) {
            if (gone) { return; }
            U.clear(body);
            var qrSpot = U.el('div', 'tc-qr-spot');
            body.appendChild(qrSpot);
            var goTo = body.appendChild(U.el('div', 'tc-line', 'Telefonunuzda veya bilgisayarınızda şu adrese gidin:'));
            (typeof qrcode !== 'undefined' ? Promise.resolve() : U.loadScript('js/qrcode.js')).then(function () {
                var qr = U.qrCanvas(c.link, 8);
                if (!qr || !qrSpot.parentNode) { return; }
                qr.className = 'tc-qr';
                qrSpot.appendChild(U.el('div', 'tc-line', 'Telefonunuzla taratın:'));
                qrSpot.appendChild(qr);
                goTo.textContent = 'veya şu adrese gidin:';
            }, function () {});
            body.appendChild(U.el('div', 'tc-url', c.link));
            body.appendChild(U.el('div', 'tc-line', 'Kod:'));
            body.appendChild(U.el('div', 'tc-code', c.code));
            body.appendChild(U.el('div', 'tc-line small', 'Orada Stremio’ya giriş yapıp onaylayın. Bekleniyor…'));
            return StremioAccount.wait(c.code, stopped).then(function (key) {
                if (gone) { StremioAccount.signOut(key); return; }
                U.clear(body);
                if (persistent === true) {
                    connectingKey = key;
                    body.appendChild(U.el('div', 'tc-line', 'Hesabınız bağlanıyor ve kitaplığınız okunuyor…'));
                    return StremioAccount.connect(key, stopped).then(function (changes) {
                        connectingKey = null;
                        if (gone) { return; }
                        closeModal(); if (changes && changes.addonsChanged) { clearCatalogCache(); } else { markHomeDirty(); }
                        _settingsSection = 'account'; renderSettings(); U.toast('Stremio’ya bağlanıldı');
                    });
                }
                body.appendChild(U.el('div', 'tc-line', 'Eklentileriniz okunuyor…'));
                var read = StremioAccount.addons(key);
                read.then(function () { StremioAccount.signOut(key); }, function () { StremioAccount.signOut(key); });   // (signed out as soon as it's read)
                return read.then(function (list) {
                    if (gone) { return; }
                    if (!list.length) { fail(new Error('hesabınızda Veloom’un kullanabileceği eklenti yok')); return; }
                    var mine = Stremio.getAddonUrls();
                    var items = list.map(function (x, i) {
                        var have = mine.indexOf(x.url) !== -1 || mine.indexOf(Stremio.normalizeUrl ? Stremio.normalizeUrl(x.url) : x.url) !== -1;
                        return { key: '' + i, label: x.name + '  ·  ' + shortHost(x.url), have: have };
                    });
                    closeModal();
                    pickMany('Stremio eklentileriniz: eklenecekleri seçin', items, { button: function (n) { return n + ' eklentiyi içe aktar'; } }, function (keys) {
                        var n = 0, last = null;
                        keys.forEach(function (k) { var added = Stremio.addAddon(list[+k].url); if (added) { n++; last = added; if (Stremio.setAddonOrigin) { Stremio.setAddonOrigin(added, 'stremio'); } } });
                        clearCatalogCache();
                        refreshAddonRows(last);
                        U.toast(n + ' eklenti içe aktarıldı', 3000);
                        renderSettings();
                    });
                });
            });
        }).then(null, function (e) { if (!e || e.message !== 'stopped') { fail(e); } });
    }
    function settingsAccount(wrap) {
        wrap.appendChild(U.el('h2', null, 'Stremio hesabı'));
        var profile = StremioAccount.profile();
        function redraw() { if (V._current() === scr('settings') && _settingsSection === 'account' && document.documentElement.contains(wrap) && !isModalOpen()) { renderSettings(); } }
        function action(title, desc, fn) { var row = U.el('div', 'addon-item focusable'); row.appendChild(U.el('div', 'a-name', title)); row.appendChild(U.el('div', 'a-url', desc)); row.__onselect = fn; wrap.appendChild(row); }
        if (!profile) {
            action('QR kod ile giriş yap', 'Telefonunuzla Stremio’nun web sitesinde onaylayın. Çıkış yapana kadar oturum bu TV’de kalır.', function () { stremioImport(true); });
        } else {
            wrap.appendChild(U.el('div', 'hint', profile.label + ' olarak bağlı'));
            action('Kitaplık, ilerleme ve eklentileri eşitle', (profile.syncError ? 'Son eşitleme başarısız oldu. Önbellekteki kitaplık kullanılabilir. ' : '') + (profile.syncedAt ? 'Son eşitleme: ' + U.dayLabel(profile.syncedAt) + '. ' : '') + 'Hesap kitaplığı: ' + StremioAccount.library().length + ' yapım.', function () {
                U.toast('Stremio eşitleniyor…'); StremioAccount.sync().then(function (changes) { if (changes && changes.addonsChanged) { clearCatalogCache(); } else { markHomeDirty(); } redraw(); U.toast('Stremio kitaplığı ve eklentileri güncellendi'); }, function (e) { redraw(); U.toast(e.message, 5000); });
            });
            action('Bu TV’den çıkış yap', 'Bu TV’deki hesap oturumunu ve kitaplık önbelleğini temizler. Yüklü eklentiler ve yerel izleme geçmişi TV’de kalır.', function () { StremioAccount.disconnect(); markHomeDirty(); redraw(); });
        }
        wrap.appendChild(U.el('div', 'hint', 'Kitaplığınız Ana sayfada görünür; hesap ilerlemesi Kitaplık altında listelenir ve izlenen bölümler işaretlenir. Takvim, yapım başına son hesap izlemesini gösterir. Daha yeni TV ilerlemesi korunur. Bu eşitleme yalnızca hesabı okur, buluta geçmiş yazmaz.'));
        focusSettings();
    }
    function shortHost(u) { var p = U.parseUrl(u); return p ? p.host : ''; }

    // Settings › Addons › AIOManager (YTPlay.aiomAddons, through the service): its address and
    // the account's API key (kept, AIOM_KEY: { base, key, synced, at, count }), then ↻ Sync:
    // what it would do, none ticked: refresh the addons you share, add the ones you haven't
    // got, remove the ones that came from it (synced) and are gone or off there now. A key it
    // refuses is forgotten (the address stays) and asked for again.
    var AIOM_KEY = 'stremiok.aiomanager';
    // Where an addon came from (Stremio.addonOrigin): a letter badge, and the words for it.
    var ORIGIN_BADGE = { stremio: ['S', 'src-s', 'Stremio’dan'], aiomanager: ['A', 'src-a', 'AIOManager’dan'], config: ['C', 'src-c', 'Yapılandırma dosyasından'] };
    function originBadge(kind) { var b = ORIGIN_BADGE[kind]; return b ? U.el('span', 'src-badge ' + b[1], b[0]) : null; }
    function aiomSaved() {
        var x = U.store.get(AIOM_KEY, {}) || {};
        return { base: typeof x.base === 'string' ? x.base : '', key: typeof x.key === 'string' ? x.key : '',
            synced: Array.isArray(x.synced) ? x.synced.filter(function (u) { return typeof u === 'string'; }) : [], at: +x.at || 0, count: +x.count || 0 };
    }
    function aiomSave(patch) {
        var x = aiomSaved();
        Object.keys(patch).forEach(function (k) { x[k] = patch[k]; });
        var out = {};
        Object.keys(x).forEach(function (k) { if (x[k] !== '' && x[k] !== 0 && !(Array.isArray(x[k]) && !x[k].length)) { out[k] = x[k]; } });
        U.store.set(AIOM_KEY, out);
    }
    // AIOManager's public instances (as its own docs list them: src/lib/instances.ts), beta ones
    // left out; then your own address (typed, or from your phone).
    var AIOM_PUBLIC = [['https://aiomanager.elfhosted.com', 'ElfHosted'], ['https://aiomanagerfortheweebs.midnightignite.me', 'Midnight’s'],
        ['https://aiomanager.fortheweak.cloud', 'Yeb’s'], ['https://aiomanager.stremio.ru', 'Kuu’s']];
    function aiomAskAddress(then) {
        var am = aiomSaved();
        pickList('AIOManager’ınız', AIOM_PUBLIC.map(function (x) { return [x[0], x[1] + '  ·  ' + shortHost(x[0])]; })
            .concat([['other', 'Başka bir adres…  (kendi sunucunuz: yazın veya ▣ telefondan gönderin)']]), am.base || null, function (k) {
            if (k === 'other') { aiomTypeAddress(then); return; }
            aiomSetBase(k);
            if (then) { then(); } else { renderSettings(); }
        });
    }
    // Another instance: its key and what came from the old one don't carry over.
    function aiomSetBase(base) {
        var am = aiomSaved();
        if (am.base && am.base !== base) { aiomSave({ base: base, key: '', synced: [], at: 0, count: 0 }); } else { aiomSave({ base: base }); }
    }
    function aiomTypeAddress(then) {
        var am = aiomSaved();
        App.openEntry({
            title: 'AIOManager adresiniz', phone: 'aiom',
            hint: 'AIOManager’ı açtığınız adres (ör. https://aiomanager.example.com). TV’de saklanır.',
            value: am.base || 'https://', placeholder: 'https://aiomanager.example.com',
            validate: function (v) { return U.urlProblem(v) || null; },
            onConfirm: function (v) { aiomSetBase(('' + v).trim().replace(/\/+$/, '')); App.back(); if (then) { then(); } else { renderSettings(); } }
        });
    }
    function aiomAskKey(then) {
        App.openEntry({
            title: 'AIOManager API anahtarınız', phone: 'aiomkey', secret: true,
            hint: 'AIOManager hesap ayarlarınızdaki API anahtarı. TV’de saklanır; Veloom yalnızca eklentilerinizi okumak için kullanır.',
            value: '', placeholder: 'API anahtarı',
            validate: function (v) { return /^[\x21-\x7e]{6,300}$/.test(('' + v).trim()) ? null : 'Bu bir API anahtarına benzemiyor'; },
            onConfirm: function (v) { aiomSave({ key: ('' + v).trim() }); App.back(); if (then) { then(); } else { renderSettings(); } }
        });
    }
    function settingsAiom(wrap) {
        wrap.appendChild(U.el('h2', null, 'Eklentiler  ›  AIOManager'));
        wrap.appendChild(U.el('div', 'hint', 'AIOManager eklentileriniz: adresi ve API anahtarını girip ↻ Eşitle deyin. Değişiklikler seçiminizle uygulanır; AIOManager’a veri gönderilmez.'));
        var am = aiomSaved();
        function row(name, sub, fn) {
            var r = U.el('div', 'addon-item focusable cfg-row');
            r.appendChild(U.el('div', 'a-name', name));
            if (sub) { r.appendChild(U.el('div', 'a-url', sub)); }
            r.__onselect = fn;
            wrap.appendChild(r);
            return r;
        }
        row('Adres:  ' + (am.base || 'Ayarlanmadı'), 'AIOManager sunucunuz   ·   ' + (am.base ? 'değiştirmek' : 'ayarlamak') + ' için OK', function () { aiomAskAddress(); });
        row('API anahtarı:  ' + (am.key ? '••••' + am.key.slice(-4) : 'Ayarlanmadı'), 'AIOManager hesabınızdan   ·   ' + (am.key ? 'değiştirmek' : 'ayarlamak') + ' için OK', function () { aiomAskKey(); });
        if (am.base && am.key) {
            row('↻  AIOManager ile eşitle', (am.at ? 'Son eşitleme: ' + U.dayLabel(am.at) + (am.count ? '   ·   AIOManager’da ' + am.count + ' eklenti' : '') : 'Henüz eşitlenmedi') +
                '   ·   yenile, yenilerini ekle, kaldırılanları sil', aiomSync);
        }
        if (am.base || am.key) {
            row('AIOManager’ı unut', 'Adresi, API anahtarını ve eşitleme kaydını temizler (eklentileriniz kalır)', function () { U.store.remove(AIOM_KEY); U.toast('AIOManager unutuldu', 2500); renderSettings(); });
        }
        focusSettings();
    }
    function aiomSync() {
        var am = aiomSaved();
        if (!am.base) { aiomAskAddress(aiomSync); return; }
        if (!am.key) { aiomAskKey(aiomSync); return; }
        function norm(u) { return (Stremio.normalizeAddonUrl && Stremio.normalizeAddonUrl(u)) || u; }
        U.toast('AIOManager eklentileriniz okunuyor…', 4000);
        YTPlay.aiomAddons(am.base, am.key).then(function (r) {
            var there = (r && Array.isArray(r.addons) ? r.addons : []).filter(function (x) { return x && U.parseUrl(x.url); });
            var byNorm = {};
            there.forEach(function (x) { byNorm[norm(x.url)] = x; });
            var mine = Stremio.getAddonUrls(), mineNorm = mine.map(norm);
            // Only what came from AIOManager is its to refresh or remove (am.synced: the ones a sync
            // added); an addon you added yourself stays yours, even when AIOManager has it too.
            function fromIt(u) { return am.synced.indexOf(norm(u)) !== -1; }
            var shared = mine.filter(function (u) { var x = byNorm[norm(u)]; return fromIt(u) && x && x.enabled !== false; });
            var add = there.filter(function (x) { return x.enabled !== false && mineNorm.indexOf(norm(x.url)) === -1; });
            var gone = mine.filter(function (u) { var x = byNorm[norm(u)]; return fromIt(u) && (!x || x.enabled === false); });
            var items = [];
            if (shared.length) { items.push({ key: 'refresh', label: '↻ AIOManager’dan gelen ' + shared.length + ' eklentiyi yenile' }); }
            add.forEach(function (x, i) { items.push({ key: 'add:' + i, label: '+ Ekle  ·  ' + U.drawable(x.name || shortHost(x.url)).slice(0, 50) + '  ·  ' + shortHost(x.url) }); });
            gone.forEach(function (u, i) {
                var x = byNorm[norm(u)];
                items.push({ key: 'rm:' + i, label: '− Kaldır  ·  ' + (x && x.name ? U.drawable(x.name).slice(0, 50) + '  ·  ' : '') + shortHost(u), note: x ? 'AIOManager’da kapalı' : 'AIOManager’dan silinmiş' });
            });
            function done(n, addedUrls) {   // what came from it: as before, and what this sync added (still in your list)
                var now = (addedUrls || []).map(norm);
                var keptUrls = Stremio.getAddonUrls().filter(function (u) { return fromIt(u) || now.indexOf(norm(u)) !== -1; });
                aiomSave({ synced: keptUrls.map(norm), at: Date.now(), count: there.length });
                if (n) { clearCatalogCache(); refreshAddonRows(null); }
                renderSettings();
            }
            if (!items.length) { U.toast('Eşitlenecek bir şey yok: AIOManager’da Veloom’un kullanabileceği eklenti bulunamadı', 4000); done(0); return; }
            pickMany('AIOManager ile eşitle: yapılacakları seçin', items, { button: function (n) { return n + ' işlemi uygula'; } }, function (keys) {
                var added = 0, removed = 0, addedUrls = [];
                keys.forEach(function (k) {
                    if (k.indexOf('add:') === 0) { var got = Stremio.addAddon(add[+k.slice(4)].url); if (got) { added++; addedUrls.push(got); Stremio.setAddonOrigin(got, 'aiomanager'); } }
                    else if (k.indexOf('rm:') === 0) { Stremio.removeAddon(gone[+k.slice(3)]); removed++; }
                });
                var refreshing = keys.indexOf('refresh') !== -1 ? shared.filter(function (u) { return Stremio.getAddonUrls().indexOf(u) !== -1; }) : [];
                U.settleAll(refreshing.map(function (u) { return function () { return Stremio.refreshAddon(u); }; }), 2).then(function (rs) {
                    var refreshed = (rs || []).filter(function (x) { return x && x.ok; }).length, parts = [];
                    if (added) { parts.push(added + ' eklendi'); }
                    if (removed) { parts.push(removed + ' kaldırıldı'); }
                    if (refreshing.length) { parts.push(refreshed + ' yenilendi' + (refreshed < refreshing.length ? ' (' + (refreshing.length - refreshed) + ' yanıt vermedi)' : '')); }
                    U.toast('Eşitlendi: ' + (parts.join(', ') || 'değişiklik yok'), 4000);
                    done(added + removed + refreshed, addedUrls);
                });
            });
        }, function (e) {
            var why = (e && e.message) || '';
            if (/HTTP 401\b/.test(why) || (e && e.status === 401)) {
                aiomSave({ key: '' });
                U.toast('AIOManager API anahtarını reddetti: tekrar girin', 4500);
                aiomAskKey(aiomSync);
                return;
            }
            U.toast('AIOManager eklentileriniz okunamadı (' + (U.problem ? U.problem(e) : why) + ')', 5000);
        });
    }

    // The last configuration-file URL, kept so it can be imported again with one Confirm.
    var IMPORT_URL_KEY = 'stremiok.importurl';

    var _importGen = 0;   // (the configuration file being imported, the latest)
    function settingsImport(wrap) {
        wrap.appendChild(U.el('h2', null, 'Yapılandırma dosyası içe aktar'));
        var lastUrl = U.store.get(IMPORT_URL_KEY, '') || '';
        var listRow = U.el('div', 'addon-item focusable add-row');
        var ln = U.el('div', 'a-name', '+  Yapılandırma dosyası içe aktar');
        ln.appendChild(originBadge('config'));
        listRow.appendChild(ln);
        listRow.appendChild(U.el('div', 'a-url', lastUrl ? ('Son kullanılan: ' + lastUrl + '  ·  tekrar içe aktarmak için OK')
            : 'Eklenti adresleri ve API anahtarları'));
        listRow.__onselect = function () {
            App.openEntry({
                title: 'Yapılandırma dosyası içe aktar', phone: 'config',
                hint: 'Her satırda bir eklenti adresi veya API anahtarı içeren metin dosyası adresi girin. # ile başlayan satırlar yok sayılır.',
                value: lastUrl || 'https://', placeholder: 'https://example.com/stremiok.txt',
                validate: function (v) { return U.urlProblem(v) || null; },   // (U.parseUrl: http(s), a real host, no user:password@)
                onConfirm: function (v) {
                    // Saved even if the fetch fails, so a typo can be fixed instead of retyped.
                    U.store.set(IMPORT_URL_KEY, v);
                    lastUrl = v;
                    U.toast('Yapılandırma dosyası alınıyor…', 5000);
                    // (what you confirmed is imported even if you've moved on; only the screen
                    // you're on stays: back to Settings only from this entry, still showing)
                    var entry = scr('addaddon'), mine = ++_importGen;
                    function here() { return mine === _importGen && !/\bhidden\b/.test(entry.className); }
                    U.getText(v, 15000, 256 * 1024).then(function (text) {   // (a list of URLs and keys: 256 KB is plenty)
                        var parsed = Stremio.parseSetupList(text);
                        parsed.items = parsed.items.filter(function (it) { if (it.kind !== "playlist") { return true; } parsed.ignored++; return false; });
                        if (!parsed.items.length) { U.toast('Bu dosyada desteklenen giriş bulunamadı' + (parsed.ignored ? ' (' + parsed.ignored + ' yok sayıldı)' : ''), 4500); return; }
                        if (here()) { App.back(); renderSettings(); }
                        // what the file has, none ticked: you tick what to import
                        pickMany('Bu dosyada: içe aktarılacakları seçin', parsed.items.map(function (it, i) { return { key: '' + i, label: it.label, have: it.have, note: it.note }; }),
                            { button: function (n) { return n + ' öğeyi içe aktar'; } }, function (keys) {
                                done(Stremio.applySetupEntries(keys.map(function (k) { return parsed.items[+k]; })), parsed.ignored);
                            });
                    }, function (err) {
                        if (!here()) { return; }
                        var why = U.problem(err);
                        U.toast(/^too large/.test(why) ? 'Dosya ' + why + ': yapılandırma dosyası kısa bir adres ve anahtar listesi olmalıdır.'
                            : 'Yapılandırma dosyası alınamadı (' + why + '; adresi / CORS ayarını kontrol edin).', 5000);
                    });
                    function done(imported, ignored) {
                        var parts = [];
                        if (imported.addons) { parts.push(imported.addons + ' eklenti'); }
                        if (imported.playlists) { parts.push(imported.playlists + ' oynatma listesi'); }
                        if (imported.omdb) { parts.push('OMDb anahtarı'); }
                        if (imported.tmdb) { parts.push('TMDB anahtarı'); }
                        if (imported.mdblist) { parts.push('MDBList anahtarı'); }
                        if (imported.addons || imported.playlists) { clearCatalogCache(); }
                        var message = parts.length ? ('İçe aktarıldı: ' + parts.join(', ')) : 'Hiçbir şey içe aktarılmadı';
                        if (ignored) { message += ' (' + ignored + ' yok sayıldı)'; }
                        U.toast(message, 4500);
                        renderSettings();
                    }
                }
            });
        };
        wrap.appendChild(listRow);
        wrap.appendChild(U.el('div', 'hint',
            'Kabul edilen satırlar: eklenti adresleri, M3U/M3U8 adresleri ve OMDb, TMDB veya MDBList API anahtarları.'));
        focusSettings();
    }

    // Settings › IPTV: each playlist with ▲ / ▼ (order: a channel in two comes from the
    // first; rows follow it), its name, link, channels, when it was last downloaded and
    // what went wrong; OK for its actions (Rename, Turn off / on, Edit link, Reload, Remove).
    var _iptvFocus = null;   // { id, ctl } to focus once the page is drawn again
    function two(n) { return (n < 10 ? '0' : '') + n; }
    function thousands(n) { return ('' + n).replace(/\B(?=(\d{3})+(?!\d))/g, ','); }
    // The playlist rows IPTV Settings drew last: their guide lines kept current by one listener
    // (one added each time it was drawn used to pile up, each holding its rows).
    var _guideRows = [];
    if (typeof EPG !== 'undefined' && EPG.onChange) {
        EPG.onChange(function () {
            _guideRows = _guideRows.filter(function (r) { return document.documentElement.contains(r.info); });
            _guideRows.forEach(function (r) { r.info.textContent = playlistInfo(r.p); });
        });
    }
    function playlistInfo(p) {
        if (p.off) { return 'Off — its channels aren’t shown'; }
        var st = Stremio.iptvStatus(p.id), parts = [];
        if (!st.url) { return 'Not read yet'; }
        parts.push(thousands(st.count || 0) + ' channel' + (st.count === 1 ? '' : 's') + (st.groups ? ' in ' + st.groups + ' group' + (st.groups === 1 ? '' : 's') : ''));
        if (st.fetchedAt) { var d = new Date(st.fetchedAt); parts.push('downloaded ' + U.dayLabel(st.fetchedAt) + ' ' + two(d.getHours()) + ':' + two(d.getMinutes())); }
        if (st.dropped) { parts.push(thousands(st.dropped) + ' more left out (a playlist keeps its first 30,000)'); }
        if (st.uncached) { parts.push('too large to save on the TV: downloaded each launch'); }
        var g = guideInfo(p);
        if (g) { parts.push(g); }
        return parts.join('   ·   ');
    }
    // Its TV guide (js/epg.js): being read, read (for how many of its channels), or why not.
    function guideInfo(p) {
        var g = typeof EPG !== 'undefined' && EPG.status ? EPG.status(p.id) : null;
        if (!g) { return typeof EPG !== 'undefined' && EPG.available && EPG.available() ? 'no TV guide' : ''; }
        if (g.state === 'ready') {
            var d = new Date(g.at);
            return 'TV guide: ' + thousands(g.channels) + ' channel' + (g.channels === 1 ? '' : 's') + ', ' + thousands(g.programmes) + ' programs' + (g.partial ? ' (part of it: too large)' : '') +
                (g.at ? ', read ' + U.dayLabel(g.at) + ' ' + two(d.getHours()) + ':' + two(d.getMinutes()) : '') + (g.error ? ' (the last read failed: ' + g.error + ')' : '');
        }
        if (g.state === 'failed') { return '⚠ TV guide: ' + (g.error || 'couldn’t be read'); }
        return 'TV guide: reading…';
    }
    function playlistProblem(p) {
        var st = Stremio.iptvStatus(p.id);
        if (p.off || !st.error) { return ''; }
        return '⚠ ' + (st.stale ? 'Couldn’t refresh it (showing the saved copy): ' : '') + st.error;
    }
    // + Add Xtream account: its server, username and password, a page each (a whole Xtream link
    // in the server's fills the rest); checked with the server, then added (Stremio.iptvAddXtream).
    function addXtream() {
        function done(base, user, pass) {
            U.toast('Checking the account…', 15000);
            IPTV.xtreamCheck(base, user, pass).then(function (r) {
                if (r.unreachable) { U.toast('Couldn’t reach the server: check its address (nothing was saved)', 5000); return; }
                if (r.refused) { U.toast('The server refused that username and password' + (r.status ? ' (' + r.status + ')' : '') + ': nothing was saved', 5000); return; }
                Stremio.iptvAddXtream(base, user, pass);
                refreshAddonRows('local:iptv');
                U.toast('Xtream account added: reading its channels and TV guide…', 4000);
                renderSettings();
            });
        }
        App.openEntry({
            title: 'Xtream account: server', phone: 'playlist',
            hint: 'The server address your provider gave you (http://line.example.com:8080), or a whole Xtream link. RETURN cancels.',
            value: 'http://', placeholder: 'http://line.example.com:8080',
            validate: function (v) { return IPTV.xtreamParts(v) ? null : 'That isn’t a server address'; },
            onConfirm: function (v) {
                var x = IPTV.xtreamParts(v);
                App.back();
                if (x.user && x.pass) { done(x.base, x.user, x.pass); return; }
                App.openEntry({
                    title: 'Xtream account: username', hint: 'Your account’s username. RETURN cancels.', value: x.user, placeholder: 'username',
                    validate: function (u) { return ('' + u).trim() ? null : 'Type the username'; },
                    onConfirm: function (u) {
                        App.back();
                        App.openEntry({
                            title: 'Xtream account: password', hint: 'Your account’s password (kept on the TV, in the playlist’s link). RETURN cancels.', value: '', placeholder: 'password', secret: true,
                            validate: function (p) { return ('' + p) ? null : 'Type the password'; },
                            onConfirm: function (p) { App.back(); done(x.base, ('' + u).trim(), '' + p); }
                        });
                    }
                });
            }
        });
    }
    function settingsIptv(wrap) {
        wrap.appendChild(U.el('h2', null, 'IPTV'));
        var playlists = Stremio.iptvGetPlaylists ? Stremio.iptvGetPlaylists() : [];
        var rows = [];

        // Combined load status — turns silent per-playlist fetch failures into a visible message.
        var statusEl = null;
        if (playlists.some(function (p) { return !p.off; }) && Stremio.iptvLoad) {
            statusEl = U.el('div', 'hint', 'Checking playlists…');
            wrap.appendChild(statusEl);
            _iptvStatusEl = statusEl;   // (updated as big playlists are read, see below)
        }

        playlists.forEach(function (playlist, idx) {
            var label = Stremio.iptvLabel(playlist.id);
            var frow = U.el('div', 'feed-row playlist-row' + (playlist.off ? ' feed-off' : ''));
            function ctl(node, name) { node.setAttribute('data-pl', playlist.id); node.setAttribute('data-ctl', name); return node; }
            function move(dir, name) {
                return function () {
                    if (!Stremio.iptvMovePlaylist(playlist.id, dir)) { return; }
                    refreshAddonRows('local:iptv');
                    _iptvFocus = { id: playlist.id, ctl: name };
                    renderSettings();
                };
            }
            var btns = orderButtons(function (dir, name) { move(dir, name)(); }, ctl);
            var item = ctl(U.el('div', 'addon-item focusable playlist-item'), 'item');
            item.appendChild(U.el('div', 'a-name', label + (playlist.off ? '   (off)' : '')));
            item.appendChild(U.el('div', 'a-url', U.redactUrl(playlist.url)));   // (credentials masked)
            var info = U.el('div', 'a-url playlist-info', playlistInfo(playlist));
            var problem = U.el('div', 'a-url addon-said', playlistProblem(playlist));
            item.appendChild(info);
            item.appendChild(problem);
            item.__onselect = function () {
                _iptvFocus = { id: playlist.id, ctl: 'item' };
                playlistActions(playlist, label);
            };
            btns.forEach(function (b) { frow.appendChild(b); });
            frow.appendChild(item);
            wrap.appendChild(frow);
            rows.push({ p: playlist, info: info, problem: problem, idx: idx });
        });

        _guideRows = rows;   // (their guide lines kept current as guides are read: _guideRows)
        if (statusEl) {
            Stremio.iptvLoad().then(function () {
                var channels = 0, groups = 0, failed = 0, on = 0;
                rows.forEach(function (r) {
                    r.info.textContent = playlistInfo(r.p);
                    r.problem.textContent = playlistProblem(r.p);
                    if (r.p.off) { return; }
                    var st = Stremio.iptvStatus(r.p.id);
                    on++;
                    channels += st.count || 0;
                    groups += st.groups || 0;
                    if (st.error) { failed++; }
                });
                statusEl.textContent = (failed ? '⚠ ' : '✓ ') + 'Loaded ' + thousands(channels) + ' channels from ' +
                    on + ' playlist(s) in ' + groups + ' group(s).' + (failed ? (' ' + failed + ' playlist(s) reported an error.') : '') +
                    (on < playlists.length ? ' ' + (playlists.length - on) + ' switched off.' : '');
            });
        }

        var add = U.el('div', 'addon-item focusable add-row');
        add.appendChild(U.el('div', 'a-name', '+  Add playlist'));
        add.appendChild(U.el('div', 'a-url', 'Enter another M3U/M3U8 playlist URL'));
        add.__onselect = function () {
            App.openEntry({
                title: 'Add IPTV playlist', phone: 'playlist',
                hint: 'Type an M3U/M3U8 playlist URL. Nothing is saved until you Confirm.',
                value: 'https://', placeholder: 'https://example.com/playlist.m3u',
                validate: function (v) { return U.urlProblem(v) || null; },   // (U.parseUrl: http(s), a real host, no user:password@)
                onConfirm: function (v) {
                    Stremio.iptvAddPlaylist(v);
                    refreshAddonRows('local:iptv');
                    U.toast('Playlist added');
                    App.back(); renderSettings();
                }
            });
        };
        wrap.appendChild(add);
        var xt = U.el('div', 'addon-item focusable add-row');
        xt.appendChild(U.el('div', 'a-name', '+  Add Xtream account'));
        xt.appendChild(U.el('div', 'a-url', 'Its server, username and password: its channels and TV guide added'));
        xt.__onselect = addXtream;
        wrap.appendChild(xt);

        wrap.appendChild(U.el('div', 'hint',
            'Channels are grouped into IPTV and Radio rows on Home. ▲ / ▼ set the playlists\' order: a channel in two playlists comes from the first.'));
        var s = scr('settings'), want = null;
        if (_iptvFocus) {
            var nodes = wrap.querySelectorAll('.playlist-row .focusable');
            for (var k = 0; k < nodes.length; k++) {
                if (nodes[k].getAttribute('data-pl') === _iptvFocus.id && nodes[k].getAttribute('data-ctl') === _iptvFocus.ctl) { want = nodes[k]; break; }
            }
            _iptvFocus = null;
        }
        Focus.setScope(s, want || wrap.querySelector('.playlist-item') || wrap.querySelector('.focusable') || undefined);   // (the playlist, not its ▲)
    }

    // Settings › Content › YouTube: YouTube in Search (Videos and Channels rows), and your
    // YouTube catalogs (a channel, a playlist or a search each, a row on Home and a catalog in
    // Discover): ▲ / ▼ for their order, OK for what to change. (Channels and playlists can
    // also be added by holding OK on one, wherever it's shown.)
    var _ytFocus = null;   // { id, ctl } to focus once the page is drawn again
    function ytDescribe(x) {
        var what = { channel: 'Channel', playlist: 'Playlist', search: 'Search' }[YouTube.sourceKind(x.src)];
        var bits = [what + ':  ' + x.src.replace(/^search:/i, '')];
        if (x.kind !== 'auto') { bits.push(YouTube.KIND_NAMES[x.kind]); }
        if (what === 'Search' && x.sort !== 'relevance') { bits.push('by ' + YouTube.SORT_NAMES[x.sort].toLowerCase()); }
        if (x.type !== 'YouTube') { bits.push('type “' + x.type + '”'); }
        return bits.join('   ·   ');
    }
    function ytChanged(focus) {
        refreshAddonRows('local:youtube');
        _ytFocus = focus || null;
        renderSettings();
    }
    function ytEntry(title, hint, value, placeholder, validate, onConfirm) {
        App.openEntry({ title: title, hint: hint, value: value, placeholder: placeholder, phone: 'youtube',
            validate: validate || function () { return null; },
            onConfirm: function (v) { App.back(); onConfirm(('' + v).trim()); } });   // (back on Settings, then redrawn on the change)
    }
    var YT_SOURCE_HINT = 'A channel (like @ScreenJunkies, or its link), a playlist link, or words to search YouTube for (like “honest trailers”).';
    // YouTubio's catalogs as yours (its own feeds need its sign-in: left out), then its
    // addon can go.
    function copyFrom(y) {
        var info = YouTube.fromYouTubio(y.url);
        confirm('Copy ' + info.list.length + ' catalog' + (info.list.length === 1 ? '' : 's') + ' from YouTubio (' + y.host + ') to your YouTube?' +
            (info.left ? '  ' + info.left + ' of its own (subscriptions, its search…) need its sign-in or are YouTube in Search already: left out.' : ''), 'Copy', function () {
            var r = YouTube.copyYouTubio(y.url);
            ytChanged(OPT('copy'));
            U.toast(r.added + ' catalog' + (r.added === 1 ? '' : 's') + ' copied' + (r.already ? ', ' + r.already + ' you had already' : ''), 3500);
            setTimeout(function () {
                confirm('Remove the YouTubio addon? Its catalogs are in your YouTube now.', 'Remove', function () {
                    Stremio.removeAddon(y.url);
                    refreshAddonRows();
                    ytChanged(null);
                    U.toast('YouTubio removed');
                });
            }, 400);
        });
    }
    function OPT(name) { return { id: 'opt', ctl: name }; }   // (a settings row, to come back to)
    function optRow(node, name) { node.setAttribute('data-pl', 'opt'); node.setAttribute('data-ctl', name); return node; }
    function sbModeShort(cat, mode) { return mode === 'show' && (cat === 'poi_highlight' || cat === 'exclusive_access') ? 'On' : YouTube.SB_MODE_NAMES[mode].split(' (')[0]; }
    // SponsorBlock sections: each, and what's done with it.
    function sbSections(focusCat) {
        var modes = YouTube.sbModes();
        pickList('SponsorBlock sections', YouTube.SB_CATS.map(function (k) { return [k, YouTube.SB_NAMES[k] + '  ·  ' + sbModeShort(k, modes[k])]; }), focusCat || null, function (cat) {
            var names = cat === 'poi_highlight' ? { show: 'On: “◆ Highlight” on the UP bar goes to it', off: 'Off' }
                : cat === 'exclusive_access' ? { show: 'On: a note when the video starts', off: 'Off' } : YouTube.SB_MODE_NAMES;
            pickList(YouTube.SB_NAMES[cat], YouTube.sbModesFor(cat).map(function (m) { return [m, names[m]]; }), modes[cat], function (m) {
                YouTube.setSbMode(cat, m);
                ytChanged(OPT('sbcats'));
                sbSections(cat);
            });
        });
    }
    function ytActions(x) {
        var opts = [['rename', 'Rename  ·  ' + x.name], ['src', 'Source  ·  ' + x.src.replace(/^search:/i, '')],
            ['kind', 'Search type  ·  ' + YouTube.KIND_NAMES[x.kind]], ['sort', 'Sort order  ·  ' + YouTube.SORT_NAMES[x.sort]],
            ['type', 'Type  ·  ' + x.type], ['off', x.off ? 'Turn on' : 'Turn off'], ['remove', 'Remove']];
        pickList(x.name, opts, null, function (a) {
            var focus = { id: x.id, ctl: 'item' };
            if (a === 'rename') {
                ytEntry('Rename YouTube catalog', 'Its name on Home and in Discover.', x.name, x.name,
                    function (v) { return ('' + v).trim() ? null : 'Type a name'; }, function (v) { YouTube.update(x.id, { name: v }); ytChanged(focus); });
            } else if (a === 'src') {
                ytEntry('YouTube catalog source', YT_SOURCE_HINT, x.src.replace(/^search:/i, ''), '@channel, a playlist link, or words',
                    function (v) { return ('' + v).trim() ? null : 'Type a channel, a playlist or words'; }, function (v) { YouTube.update(x.id, { src: v }); ytChanged(focus); });
            } else if (a === 'kind') {
                pickList('Search type', YouTube.KINDS.map(function (k) { return [k, YouTube.KIND_NAMES[k]]; }), x.kind, function (k) { YouTube.update(x.id, { kind: k }); ytChanged(focus); });
            } else if (a === 'sort') {
                pickList('Sort order (searches)', YouTube.SORTS.map(function (k) { return [k, YouTube.SORT_NAMES[k]]; }), x.sort, function (k) { YouTube.update(x.id, { sort: k }); ytChanged(focus); });
            } else if (a === 'type') {
                ytEntry('YouTube catalog type', 'Where it\'s listed: its Home tab and Discover type, like “Podcasts”. Leave it empty for “YouTube”.', x.type, 'YouTube',
                    null, function (v) { YouTube.update(x.id, { type: v || 'YouTube' }); ytChanged(focus); });
            } else if (a === 'off') {
                YouTube.update(x.id, { off: !x.off }); ytChanged(focus);
            } else if (a === 'remove') {
                confirm('Remove the YouTube catalog “' + x.name + '”?', 'Remove', function () { YouTube.remove(x.id); ytChanged(null); });
            }
        });
    }
    function settingsYouTube(wrap) {
        wrap.appendChild(U.el('h2', null, 'YouTube'));
        if (typeof YouTube === 'undefined') { wrap.appendChild(U.el('div', 'hint', 'Not available here.')); focusSettings(); return; }
        var on = YouTube.searchOn();
        var srch = U.el('div', 'addon-item focusable cfg-row');
        srch.appendChild(U.el('div', 'a-name', 'YouTube in Search:  ' + (on ? 'On' : 'Off')));
        srch.appendChild(U.el('div', 'a-url', (on ? 'Search shows YouTube videos and channels (as rows: YouTube · Videos, YouTube · Channels)' : 'Search leaves YouTube out') + '   ·   OK to turn ' + (on ? 'off' : 'on')));
        srch.__onselect = function () { YouTube.setSearch(!on); ytChanged(OPT('search')); };
        wrap.appendChild(optRow(srch, 'search'));
        var orig = YouTube.originalTitles(), tRow = U.el('div', 'addon-item focusable cfg-row');
        tRow.appendChild(U.el('div', 'a-name', 'Video titles:  ' + (orig ? 'Original' : 'English')));
        tRow.appendChild(U.el('div', 'a-url', (orig ? 'In the language they were uploaded in' : 'In English where YouTube has a translation (the uploader\'s, or its own)') + '   ·   OK for ' + (orig ? 'English' : 'the original')));
        tRow.__onselect = function () { YouTube.setOriginalTitles(!orig); ytChanged(OPT('titles')); };
        wrap.appendChild(optRow(tRow, 'titles'));

        // SponsorBlock (sections viewers marked) and DeArrow (titles / thumbnails they wrote)
        var sb = YouTube.sbOn(), modes = YouTube.sbModes();
        var sbRow = U.el('div', 'addon-item focusable cfg-row');
        sbRow.appendChild(U.el('div', 'a-name', 'SponsorBlock:  ' + (sb ? 'On' : 'Off')));
        sbRow.appendChild(U.el('div', 'a-url', (sb ? 'Sponsors, self-promotion and other sections other viewers marked in a video: skipped, offered or shown on the bar, as set below' : 'Videos play as they are') + '   ·   OK to turn ' + (sb ? 'off' : 'on')));
        sbRow.__onselect = function () { YouTube.setSbOn(!sb); ytChanged(OPT('sb')); };
        wrap.appendChild(optRow(sbRow, 'sb'));
        if (sb) {
            var cats = U.el('div', 'addon-item focusable cfg-row');
            cats.appendChild(U.el('div', 'a-name', 'SponsorBlock sections'));
            cats.appendChild(U.el('div', 'a-url', YouTube.SB_CATS.filter(function (k) { return modes[k] !== 'off'; }).map(function (k) { return YouTube.SB_NAMES[k] + ': ' + sbModeShort(k, modes[k]); }).join('   ·   ') || 'All off'));
            cats.__onselect = function () { sbSections(); };
            wrap.appendChild(optRow(cats, 'sbcats'));
        }
        var da = YouTube.dearrow();
        [['titles', 'DeArrow titles', 'Titles other viewers rewrote to say what a video is (the original on its page)', 'YouTube\'s titles'],
         ['thumbs', 'DeArrow thumbnails', 'A still from the video in place of a clickbait thumbnail, where viewers chose one', 'YouTube\'s thumbnails']].forEach(function (d) {
            var onD = da[d[0]], r = U.el('div', 'addon-item focusable cfg-row');
            r.appendChild(U.el('div', 'a-name', d[1] + ':  ' + (onD ? 'On' : 'Off')));
            r.appendChild(U.el('div', 'a-url', (onD ? d[2] : d[3]) + '   ·   OK to turn ' + (onD ? 'off' : 'on')));
            r.__onselect = function () { var p = {}; p[d[0]] = !onD; YouTube.setDearrow(p); ytChanged(OPT('da' + d[0])); };
            wrap.appendChild(optRow(r, 'da' + d[0]));
        });

        var list = YouTube.catalogs();
        if (list.length) { wrap.appendChild(U.el('div', 'hint', 'Your YouTube catalogs: a row on Home and a catalog in Discover each; a channel or playlist opens as a series of its videos.')); }
        list.forEach(function (x) {
            var frow = U.el('div', 'feed-row playlist-row' + (x.off ? ' feed-off' : ''));
            function ctl(node, name) { node.setAttribute('data-pl', x.id); node.setAttribute('data-ctl', name); return node; }
            var btns = orderButtons(function (dir, name) { if (YouTube.move(x.id, dir)) { ytChanged({ id: x.id, ctl: name }); } }, ctl);
            var item = ctl(U.el('div', 'addon-item focusable playlist-item yt-catalog'), 'item');
            item.appendChild(U.el('div', 'a-name', x.name + (x.off ? '   (off)' : '')));
            item.appendChild(U.el('div', 'a-url', ytDescribe(x)));
            item.__onselect = function () { ytActions(x); };
            btns.forEach(function (b) { frow.appendChild(b); }); frow.appendChild(item);
            wrap.appendChild(frow);
        });

        var add = U.el('div', 'addon-item focusable add-row');
        add.appendChild(U.el('div', 'a-name', '+  Add catalog'));
        add.appendChild(U.el('div', 'a-url', 'A channel, a playlist or a search (or hold OK on a channel / playlist wherever it\'s shown)'));
        add.__onselect = function () {
            ytEntry('Add YouTube catalog', YT_SOURCE_HINT, '', '@channel, a playlist link, or words', function (v) { return ('' + v).trim() ? null : 'Type a channel, a playlist or words'; }, function (src) {
                var id = YouTube.add({ src: src });
                if (!id) { U.toast('Couldn\'t add it (40 catalogs at most)'); return; }
                U.toast('Added: OK on it to rename it or change what it lists', 3500);
                ytChanged({ id: id, ctl: 'item' });
            });
        };
        wrap.appendChild(add);
        var ytb = YouTube.youTubioAddons();
        if (ytb.length) {   // (a YouTubio addon installed: its catalogs can come over)
            var copy = optRow(U.el('div', 'addon-item focusable add-row'), 'copy');
            copy.appendChild(U.el('div', 'a-name', '+  Copy from YouTubio'));
            copy.appendChild(U.el('div', 'a-url', ytb.map(function (y) { return y.host + ': ' + y.count + ' catalog' + (y.count === 1 ? '' : 's'); }).join('   ·   ')));
            copy.__onselect = function () {
                if (ytb.length === 1) { copyFrom(ytb[0]); return; }
                pickList('Copy from which YouTubio?', ytb.map(function (y, i) { return ['' + i, y.host + '  ·  ' + y.count + ' catalogs  ·  addon ' + (i + 1)]; }), null, function (i) { copyFrom(ytb[+i]); });
            };
            wrap.appendChild(copy);
        }
        wrap.appendChild(U.el('div', 'hint', 'These work without any addon, through Veloom’s YouTube service. Search type and Sort order are for searches; Live now with a channel shows what it’s streaming.'));
        var s = scr('settings'), want = null;
        if (_ytFocus) {
            var nodes = wrap.querySelectorAll('.focusable');
            for (var k = 0; k < nodes.length; k++) {
                if (nodes[k].getAttribute('data-pl') === _ytFocus.id && nodes[k].getAttribute('data-ctl') === _ytFocus.ctl) { want = nodes[k]; break; }
            }
            _ytFocus = null;
        }
        Focus.setScope(s, want || wrap.querySelector('.focusable') || undefined);
    }

    function maskKey(v) { v = '' + v; return v.length <= 4 ? '••••' : ('••••' + v.slice(-4)); }

    function keyRow(title, key, placeholder, validator) {
        var val = Stremio.getIntegrations()[key] || '';
        var r = U.el('div', 'addon-item focusable');
        r.appendChild(U.el('div', 'a-name', title));
        r.appendChild(U.el('div', 'a-url', val ? ('Ayarlı — ' + maskKey(val)) : 'Ayarlanmadı — girmek için OK’a basın'));
        r.__onselect = function () {
            App.openEntry({
                title: title,
                hint: 'Anahtarınızı yapıştırın ve Onayla’ya basın. Test etmek için Doğrula’yı kullanın. Temizlemek için boş bırakıp Onayla’ya basın.',
                value: val, placeholder: placeholder, validator: validator,
                onConfirm: function (v) { Stremio.setIntegration(key, v); U.toast(v ? 'Kaydedildi' : 'Temizlendi'); App.back(); renderSettings(); }
            });
        };
        return r;
    }

    function settingsIntegrations(wrap) {
        wrap.appendChild(U.el('h2', null, 'Entegrasyonlar'));
        if (typeof YTPlay !== 'undefined' && YTPlay.installMode && YTPlay.installMode() === 'tizenbrew') { wrap.appendChild(U.el('div', 'hint', TIZENBREW_NOTE)); }
        wrap.appendChild(keyRow('OMDb API anahtarı', 'omdb', 'OMDb API anahtarı', Stremio.omdbValidate));
        wrap.appendChild(keyRow('TMDB API anahtarı (v3)', 'tmdb', 'TMDB v3 API anahtarı', Stremio.tmdbValidate));
        wrap.appendChild(keyRow('MDBList API anahtarı', 'mdblist', 'MDBList API anahtarı', Stremio.mdblistValidate));
        if (Stremio.autoWatchRegion) { wrap.appendChild(regionRow()); }

        // Trakt: your account (StremioK is the Trakt app: nothing to set up)
        if (typeof Trakt !== 'undefined') {
            wrap.appendChild(U.el('h2', null, 'Trakt'));
            wrap.appendChild(traktAccountRow());
            if (Trakt.connectStatus().connected) { wrap.appendChild(traktSyncRow()); }
            wrap.appendChild(U.el('div', 'hint', 'Trakt hesabınızı bağlayın (ücretsiz hesap yeterlidir): TV, Trakt sitesinde girmeniz için bir kod gösterir. ' +
                'İzlendi işaretleriniz ve İzlemeye devam listeniz Trakt ile eşitlenir.'));
        }

        wrap.appendChild(U.el('div', 'hint',
            'Anahtarlar yalnızca bu TV’de saklanır. OMDb gerçek IMDb bölüm puanlarını sağlar; TMDB bölüm görselleri ve puanlarını ekler.'));
        focusSettings();
    }

    // The country TMDB's "where to watch" services are for (a title's sources). Automatic:
    // the TV's language region, which a language-only setting ("en") doesn't have.
    var WATCH_REGIONS = [['AR', 'Argentina'], ['AU', 'Australia'], ['AT', 'Austria'], ['BE', 'Belgium'], ['BR', 'Brazil'],
        ['BG', 'Bulgaria'], ['CA', 'Canada'], ['CL', 'Chile'], ['CO', 'Colombia'], ['CZ', 'Czech Republic'], ['DK', 'Denmark'],
        ['EC', 'Ecuador'], ['EG', 'Egypt'], ['EE', 'Estonia'], ['FI', 'Finland'], ['FR', 'France'], ['DE', 'Germany'],
        ['GR', 'Greece'], ['HK', 'Hong Kong'], ['HU', 'Hungary'], ['IS', 'Iceland'], ['IN', 'India'], ['ID', 'Indonesia'],
        ['IE', 'Ireland'], ['IL', 'Israel'], ['IT', 'Italy'], ['JP', 'Japan'], ['LV', 'Latvia'], ['LT', 'Lithuania'],
        ['MY', 'Malaysia'], ['MX', 'Mexico'], ['NL', 'Netherlands'], ['NZ', 'New Zealand'], ['NO', 'Norway'], ['PE', 'Peru'],
        ['PH', 'Philippines'], ['PL', 'Poland'], ['PT', 'Portugal'], ['RO', 'Romania'], ['SA', 'Saudi Arabia'],
        ['SG', 'Singapore'], ['SK', 'Slovakia'], ['ZA', 'South Africa'], ['KR', 'South Korea'], ['ES', 'Spain'],
        ['SE', 'Sweden'], ['CH', 'Switzerland'], ['TW', 'Taiwan'], ['TH', 'Thailand'], ['TR', 'Turkey'], ['UA', 'Ukraine'],
        ['AE', 'United Arab Emirates'], ['GB', 'United Kingdom'], ['US', 'United States'], ['VE', 'Venezuela']];
    function regionRow() {
        var auto = Stremio.autoWatchRegion();
        var list = [['', 'Otomatik (' + (labelFor(WATCH_REGIONS, auto) || auto) + ', TV dilinden)']].concat(WATCH_REGIONS.map(function (c) { return [c[0], c[1] + '  (' + c[0] + ')']; }));
        var row = U.el('div', 'addon-item focusable cfg-row');
        var name = U.el('div', 'a-name');
        function render() { name.textContent = 'Nerede izlenir: ülke:  ' + labelFor(list, Stremio.getPrefs().watchRegion); }
        render();
        row.appendChild(name);
        row.appendChild(U.el('div', 'a-url', 'TMDB’nin yapım sayfasında listelediği servisler bu ülke içindir   ·   seçmek için OK'));
        row.__onselect = function () {
            pickList('Nerede izlenir: ülke', list, Stremio.getPrefs().watchRegion, function (v) { Stremio.setPref('watchRegion', v); render(); });
        };
        return row;
    }

    function traktAccountRow() {
        var st = Trakt.connectStatus();
        var r = U.el('div', 'addon-item focusable');
        r.appendChild(U.el('div', 'a-name', 'Trakt hesabı'));
        r.appendChild(U.el('div', 'a-url',
            st.connected && st.reconnect ? ('Trakt yeniden bağlanmalı (' + (st.user || 'Trakt') + '): oturum geçersiz — yeniden bağlanmak için OK’a basın')
                : st.connected ? ((st.user || 'Trakt') + ' olarak bağlı — bağlantıyı kesmek için OK’a basın')
                : 'Bağlı değil — bağlanmak için OK’a basın'));
        r.__onselect = function () {
            if (st.connected && st.reconnect) { traktConnect(); return; }
            if (st.connected) {
                confirm('Trakt hesabı bağlantısı kesilsin mi?', 'Bağlantıyı kes', function () {
                    Trakt.disconnect();
                    U.toast('Trakt bağlantısı kesildi');
                    markHomeDirty();
                    renderSettings();
                });
            } else {
                traktConnect();
            }
        };
        return r;
    }

    // When Trakt last answered, and the changes waiting to reach it, and each one not sent (by
    // title, with what Trakt said): OK to send everything now, or let the ones not sent go.
    function traktSyncRow() {
        var st = Trakt.connectStatus(), r = U.el('div', 'addon-item focusable cfg-row trakt-sync');
        function two(n) { return (n < 10 ? '0' : '') + n; }
        var d = st.lastSync ? new Date(st.lastSync) : null;
        var last = d ? 'Son eşitleme: ' + (U.dayLabel ? U.dayLabel(st.lastSync) + ' ' : '') + two(d.getHours()) + ':' + two(d.getMinutes()) : 'Henüz eşitlenmedi';
        var bits = [last];
        if (st.pending) { bits.push(st.pending + ' değişiklik Trakt’a gönderilmeyi bekliyor'); }
        if (st.failed) { bits.push('⚠ ' + st.failed + ' değişiklik gönderilemedi'); }
        r.appendChild(U.el('div', 'a-name', 'Trakt eşitleme:  ' + (st.failed ? 'bazı değişiklikler gönderilemedi' : st.pending ? 'değişiklikler bekliyor' : 'güncel')));
        r.appendChild(U.el('div', 'a-url', bits.join('   ·   ') + '   ·   seçenekler için OK'));
        (st.failedItems || []).slice(0, 6).forEach(function (f) {
            r.appendChild(U.el('div', 'a-url', '⚠ ' + f.what.charAt(0).toUpperCase() + f.what.slice(1) + (f.title ? '  ·  ' + f.title : '') + (f.err ? '  ·  ' + f.err : '')));
        });
        if ((st.failedItems || []).length > 6) { r.appendChild(U.el('div', 'a-url', 've ' + (st.failedItems.length - 6) + ' tane daha')); }
        r.__onselect = function () {
            var opts = [['now', st.failed ? 'Şimdi eşitle (gönderilemeyen ' + st.failed + ' dahil)' : 'Şimdi eşitle']];
            if (st.failed) { opts.push(['discard', 'Vazgeç (Trakt’a gönderilmesin)']); }
            pickList('Trakt eşitleme', opts, null, function (v) {
                if (v === 'now') { Trakt.sendNow(); Trakt.refreshCaches(); U.toast('Trakt ile eşitleniyor…'); }
                else if (v === 'discard') { Trakt.discardFailed(); U.toast('Gönderilemeyenler bırakıldı'); }
                setTimeout(renderSettings, 1500);
            });
        };
        return r;
    }

    // Device-code connect overlay: shows the code + URL, polls, updates on success.
    function traktConnect() {
        var existing = document.querySelector('.modal-overlay');
        if (existing) { existing.parentNode.removeChild(existing); }
        var overlay = U.el('div', 'modal-overlay');
        var box = U.el('div', 'modal-box');
        box.appendChild(U.el('div', 'modal-msg', 'Trakt’a bağlan'));
        var body = U.el('div', 'trakt-connect');
        body.appendChild(U.el('div', 'tc-line', 'Başlatılıyor…'));
        box.appendChild(body);
        var row = U.el('div', 'modal-row');
        var cancel = U.el('div', 'pill focusable modal-btn', 'İptal');
        cancel.__onselect = function () { closeModal(); };
        row.appendChild(cancel);
        box.appendChild(row);
        overlay.appendChild(box);
        document.body.appendChild(overlay);

        showModal(overlay, cancel);

        var cancelFlow = Trakt.startDeviceFlow({
            onCode: function (code, url) {
                U.clear(body);
                // a QR of Trakt's activate page with the code in it (Trakt keeps it through
                // signing in): scan, sign in if asked, confirm; the code and link for typing
                var qrText = /\/activate\/?$/.test(url) ? url.replace(/\/+$/, '') + '/' + encodeURIComponent(code) : url;
                var qrSpot = U.el('div', 'tc-qr-spot');
                body.appendChild(qrSpot);
                var goTo = body.appendChild(U.el('div', 'tc-line', 'Telefonunuzda veya bilgisayarınızda şu adrese gidin:'));
                // (the QR library is loaded the first time this box opens: nothing else uses it)
                (typeof qrcode !== 'undefined' ? Promise.resolve() : U.loadScript('js/qrcode.js')).then(function () {
                    var qr = U.qrCanvas(qrText, 8);
                    if (!qr || !qrSpot.parentNode) { return; }
                    qr.className = 'tc-qr';
                    qrSpot.appendChild(U.el('div', 'tc-line', 'Telefonunuzla taratın:'));
                    qrSpot.appendChild(qr);
                    goTo.textContent = 'veya şu adrese gidin:';
                }, function () {});
                body.appendChild(U.el('div', 'tc-url', url));
                body.appendChild(U.el('div', 'tc-line', 've şu kodu girin:'));
                body.appendChild(U.el('div', 'tc-code', code));
                body.appendChild(U.el('div', 'tc-line small', 'Yetkilendirmeniz bekleniyor…'));
            },
            onSuccess: function (user) {
                U.clear(body);
                body.appendChild(U.el('div', 'tc-line', '✓ ' + user + ' olarak bağlandı'));
                markHomeDirty();
                setTimeout(function () { if (isModalOpen()) { onModalClose(null); closeModal(); renderSettings(); } }, 1500);
            },
            onError: function (msg) {
                U.clear(body);
                body.appendChild(U.el('div', 'tc-line', msg || 'Bağlanılamadı.'));
            }
        });
        onModalClose(cancelFlow);   // canceling the overlay stops polling
    }

    function settingsSubtitles(wrap) {
        wrap.appendChild(U.el('h2', null, 'Altyazılar'));
        wrap.appendChild(subPickRow('Varsayılan dil', SUB_LANGS, 'lang'));
        wrap.appendChild(subPickRow('İkinci tercih', SUB_LANGS2, 'lang2'));
        wrap.appendChild(subPickRow('İkinci altyazı (üstte)', SUB_LANGS, 'second'));
        wrap.appendChild(subPickRow('Boyut', SUB_SIZES, 'size'));
        // [id, label] for the picker (colors with a swatch)
        function plain(list) { return list.map(function (x) { return [x[0], x[1]]; }); }
        wrap.appendChild(subPickRow('Renk', Player.SUB_COLORS.map(function (x) { return [x[0], x[1], null, x[2]]; }), 'color'));
        wrap.appendChild(subPickRow('Arka plan', plain(Player.SUB_BGS), 'bg'));
        wrap.appendChild(subPickRow('Kenarlık', plain(Player.SUB_EDGES), 'edge'));
        wrap.appendChild(subPickRow('Konum', plain(Player.SUB_POSITIONS), 'pos'));
        wrap.appendChild(subPickRow('Yazı tipi', Player.SUB_FONTS, 'font'));
        // lines to leave out: those with one of your words (a subtitle site's ads, a file's name…)
        var skip = Player.getSubCfg().skip || [];
        var sk = U.el('div', 'addon-item focusable cfg-row');
        sk.appendChild(U.el('div', 'a-name', 'Şunları içeren satırları atla:  ' + (skip.length ? skip.join(', ') : 'Yok')));
        sk.appendChild(U.el('div', 'a-url', 'Değiştirmek için OK’a basın   ·   bu kelimeleri içeren altyazı satırları gösterilmez'));
        sk.__onselect = function () {
            App.openEntry({ title: 'Atlanacak altyazı kelimeleri', value: skip.join(', '), placeholder: 'OPENSUBTITLES, .SRT',
                hint: 'Virgülle ayrılmış kelimeler (büyük/küçük harf fark etmez): bunları içeren satırlar gösterilmez. Boş bırakırsanız tümü gösterilir.',
                validate: function () { return null; },
                onConfirm: function (v) { var c = Player.getSubCfg(); c.skip = ('' + v).split(','); Player.setSubCfg(c); App.back(); renderSettings(); } });
        };
        wrap.appendChild(sk);
        focusSettings();
    }

    // Skipping: intros and recaps skipped on their own after a countdown (with Cancel), or asked.
    var SKIP_CHOICES = [['0', 'Sor (Atla düğmesi)'], ['5', '5 saniye sonra'], ['10', '10 saniye sonra'], ['15', '15 saniye sonra'], ['30', '30 saniye sonra']];
    // Settings › Addons: how long an addon's answer is waited for (an addon that sleeps when
    // unused fails the first time while it wakes up).
    var ADDON_WAITS = [['0', 'Normal (12 sn; kaynaklar 15, arama 25)'], ['20', '20 saniye'], ['30', '30 saniye'], ['45', '45 saniye'], ['60', '60 saniye']];
    var NEXT_CHOICES = [['0', 'Sor'], ['5', '5 saniye sonra'], ['10', '10 saniye sonra'], ['15', '15 saniye sonra'], ['30', '30 saniye sonra']];
    // Seeking & buffering: how far LEFT / RIGHT jump; a bigger buffer for slow connections; how
    // often a live channel that drops is opened again.
    var RECONNECTS = [['off', 'Kapalı'], ['few', 'Birkaç kez (5 dakikada 3)'], ['always', 'Sürekli dene']];
    function settingsSeeking(wrap) {
        wrap.appendChild(U.el('h2', null, 'İleri/geri sarma ve önbellek'));
        var store = { get: function () { var c = Player.playerCfg(); return { seek: '' + c.seek, buffer: c.buffer, reconnect: c.reconnect }; },
            set: function (cfg) { Player.setPlayerCfg({ seek: +cfg.seek || 10, buffer: cfg.buffer, reconnect: cfg.reconnect }); } };
        wrap.appendChild(subPickRow('Sarma adımı', [['5', '5 sn'], ['10', '10 sn'], ['15', '15 sn'], ['30', '30 sn']], 'seek', store));
        wrap.appendChild(subPickRow('Önbellek', [['normal', 'Normal (TV varsayılanı)'], ['more', 'Daha fazla'], ['most', 'En fazla']], 'buffer', store));
        wrap.appendChild(subPickRow('Canlı kanallara yeniden bağlan', RECONNECTS, 'reconnect', store));
        wrap.appendChild(U.el('div', 'hint', 'Sarma adımı: SOL / SAĞ tuşlarının atlama süresi (FF / REW üç adım atlar). Önbellek: Daha fazla veya En fazla yavaş bağlantılarda takılmayı azaltır. Yeniden bağlan: kesilen canlı kanalı yeniden açar (GERİ durdurur).'));
        focusSettings();
    }
    function settingsSkipping(wrap) {
        wrap.appendChild(U.el('h2', null, 'Atlama'));
        wrap.appendChild(subPickRow('İntro, özet ve önizlemeler', SKIP_CHOICES, 'autoSkip', {
            get: function () { return { autoSkip: '' + Stremio.getPrefs().autoSkip }; },
            set: function (cfg) { Stremio.setPref('autoSkip', +cfg.autoSkip || 0); }
        }));
        wrap.appendChild(subPickRow('Sonraki bölüm', NEXT_CHOICES, 'autoNext', {
            get: function () { return { autoNext: '' + Stremio.getPrefs().autoNext }; },
            set: function (cfg) { Stremio.setPref('autoNext', +cfg.autoNext || 0); }
        }));
        wrap.appendChild(U.el('div', 'hint', 'Sor seçiliyse intro/özet/önizlemede Atla düğmesi, jenerikte Sonraki düğmesi görünür. Süre seçiliyse geri sayım sonunda otomatik atlanır; İptal ile izlemeye devam edersiniz.'));
        focusSettings();
    }

    var POSTER_SHAPES = [['portrait', 'Dikey'], ['landscape', 'Yatay']];
    // ----- Diagnostics › Logs: the recent problems U.log kept (in memory, URLs masked), and
    // how long launches took -----
    function settingsLogs(wrap) {
        wrap.appendChild(U.el('h2', null, 'Tanılama  ›  Günlükler'));
        var list = U.logEntries ? U.logEntries() : [];
        wrap.appendChild(U.el('div', 'hint', list.length
            ? 'Veloom başladığından beri oluşan son ' + list.length + ' sorun (en yeni en üstte, anahtarlar ve şifreler gizli). TV dışına veri gönderilmez.'
            : 'Veloom başladığından beri sorun yok.'));
        function two(n) { return (n < 10 ? '0' : '') + n; }
        list.forEach(function (e) {
            var d = new Date(e.t);
            var r = U.el('div', 'addon-item focusable diag-row');
            r.appendChild(U.el('div', 'a-name', two(d.getHours()) + ':' + two(d.getMinutes()) + ':' + two(d.getSeconds()) + '   ' + e.src + (e.n > 1 ? '   ×' + e.n : '')));
            r.appendChild(U.el('div', 'a-url', e.msg));
            wrap.appendChild(r);
        });
        if (list.length) {
            var clear = U.el('div', 'addon-item focusable');
            clear.appendChild(U.el('div', 'a-name', 'Günlüğü temizle'));
            clear.__onselect = function () { U.clearLog(); renderSettings(); };
            wrap.appendChild(clear);
        }
        startupLines(wrap);
        focusSettings();
    }
    // ----- Diagnostics › Storage: the database on or off, what's using the storage, tidying the
    // database up, giving up the copies that can be made again -----
    function settingsStorage(wrap) {
        wrap.appendChild(U.el('h2', null, 'Tanılama  ›  Depolama'));
        var was = Focus.current(), wasName = was && was.querySelector && was.querySelector('.a-name');   // (drawn again: on the same row)
        var wasKey = wasName ? wasName.textContent.split(/:|   —/)[0] : '';
        var on = !!(U.bigStore && U.bigStore.enabled && U.bigStore.enabled());
        var db = U.el('div', 'addon-item focusable');
        db.appendChild(U.el('div', 'a-name', 'TV veritabanını kullan: ' + (on ? 'Açık' : 'Kapalı')));
        db.appendChild(U.el('div', 'a-url', 'Büyük kopyaları (Ana sayfa satırları, listeler, USB dizinleri, Trakt geçmişi) saklar. Kapalıysa daha küçük ayarlar alanında tutulur ve veritabanı silinir'));
        db.__onselect = function () {
            function apply(v) {
                U.bigStore.setEnabled(v).then(function (r) {
                    _storageInfo = null;
                    U.toast(!r ? 'Değiştirilemedi (Tanılama › Günlükler’e bakın)' : v ? 'TV veritabanı kullanılıyor' : 'TV veritabanı kapatıldı ve silindi' + (r.total ? ': ' + r.total + ' kopyadan ' + r.moved + ' tanesi korundu' : ''));
                    if (_settingsSection === 'storage') { renderSettings(); }
                });
            }
            if (!on) { apply(true); return; }
            confirm('TV veritabanı kullanımı durdurulsun mu? Silinecek ve kopyalar ayarlar alanında tutulacaktır (sığmayanlar gerektiğinde yeniden oluşturulur).', 'Kapat', function () { apply(false); });
        };
        wrap.appendChild(db);
        storageLines(wrap, on);
        var rows = wrap.querySelectorAll('.addon-item'), back = db;
        for (var i = 0; wasKey && i < rows.length; i++) { var nm = rows[i].querySelector('.a-name'); if (nm && nm.textContent.split(/:|   —/)[0] === wasKey) { back = rows[i]; break; } }
        Focus.setScope(scr('settings'), back);
    }
    // ----- Diagnostics › Installed apps -----
    function settingsTvApps(wrap) {
        var firstApp = tvAppsSection(wrap);
        if (firstApp && _tvApps.fresh) {   // just read: land on the list
            _tvApps.fresh = false;
            Focus.setScope(scr('settings'), firstApp);
        } else {
            focusSettings();
        }
    }

    // ----- Private viewing (see player-store): on or off; also on the player's quick bar (UP). -----
    function settingsPrivate(wrap) {
        wrap.appendChild(U.el('h2', null, 'Gizli izleme'));
        var on = Player.isPrivate();
        var r = U.el('div', 'addon-item focusable');
        r.appendChild(U.el('div', 'a-name', 'Gizli izleme: ' + (on ? 'Açık' : 'Kapalı')));
        r.appendChild(U.el('div', 'a-url', on ? 'Oynattıklarınız kaydedilmiyor (üstteki Veloom logosu çerçeveli görünür)' : 'Oynattıklarınız her zamanki gibi kaydedilir'));
        r.__onselect = function () { Player.setPrivate(!on); markHomeDirty(); renderSettings(); };
        wrap.appendChild(r);
        wrap.appendChild(U.el('div', 'hint', 'Açıkken oynattıklarınız kaydedilmez: ilerleme, İzlemeye devam, izlendi işaretleri, Trakt veya hatırlanan seçimler tutulmaz. Elle yaptığınız işlemler geçerli olmaya devam eder. İzlerken YUKARI › Gizli ile değiştirebilirsiniz.'));
        Focus.setScope(scr('settings'), r);
    }

    // ----- USB drive: each drive's index (what it has, how much is matched to titles), the
    // hidden-files switch, and forgetting the matches. -----
    var _usbListening = false;
    function usbDriveLine(st) {
        if (st.state === 'scanning') { return st.phase === 'matching' ? 'Dizinleniyor: ' + st.total + ' yapımdan ' + st.done + ' eşleştiriliyor   ·   OK: durdur' : 'Dizinleniyor: sürücü taranıyor…   ·   OK: durdur'; }
        if (st.state === 'failed') { return 'Dizinleme başarısız: ' + st.error; }
        if (st.state === 'none') { return 'Henüz dizinlenmedi'; }
        return st.videos + ' video, ' + st.matched + ' yapımla eşleştirildi' + (st.truncated ? ' (çok büyük sürücü: yalnızca bir kısmı)' : '') +
            (st.left ? ', eşleştirilecek ' + st.left + ' yapım kaldı' : '') + '   ·   dizinleme: ' + U.dayLabel(st.at) + ' ' + new Date(st.at).toTimeString().slice(0, 5);
    }
    function settingsUsb(wrap) {
        wrap.appendChild(U.el('h2', null, 'USB sürücü'));
        if (typeof LocalMedia === 'undefined' || !LocalMedia.available()) {
            wrap.appendChild(U.el('div', 'hint', 'Yalnızca TV’de: bu kurulum USB sürücüleri göremiyor.'));
            focusSettings();
            return;
        }
        if (!_usbListening) {
            _usbListening = true;
            LocalMedia.onChange(function (what) {
                if (_settingsSection !== 'usb' || /\bhidden\b/.test(scr('settings').className || '') || isModalOpen()) { return; }
                if (what === 'drives') { renderSettings(); return; }
                if (what === 'status' || what === 'matches') {   // (indexing progress: the drives' lines updated where they are, focus untouched)
                    var rows = scr('settings').querySelectorAll('.settings-wrap .addon-item');
                    for (var i = 0; i < rows.length; i++) {   // (a NodeList: no forEach on Tizen 3)
                        if (rows[i].__usbDrive) { rows[i].querySelector('.a-url').textContent = usbDriveLine(LocalMedia.status(rows[i].__usbDrive)); }
                    }
                }
            });
        }
        wrap.appendChild(U.el('div', 'hint', 'Ana sayfa › Yerel sürücünüzü gösterir. Videolar adlarına göre yapımlarla eşleştirilir. Yapım sayfalarında dosyalarını ve altyazılarını görmek için sürücüyü dizinleyin.'));
        if (!LocalMedia.isRead()) {   // (read when asked, not at launch)
            wrap.appendChild(U.el('div', 'hint', 'USB sürücüler okunuyor…'));
            LocalMedia.ensure().then(function () { if (_settingsSection === 'usb') { renderSettings(); } });
            focusSettings();
            return;
        }
        var ds = LocalMedia.knownDrives(), first = null;
        if (!ds.length) { wrap.appendChild(U.el('div', 'hint', 'Takılı USB sürücü yok.')); }
        ds.forEach(function (d) {
            var r = U.el('div', 'addon-item focusable');
            r.__usbDrive = d;
            r.appendChild(U.el('div', 'a-name', '💾  ' + d.label.replace(/^removable_/, '') + '   —   Dizinle'));
            r.appendChild(U.el('div', 'a-url', usbDriveLine(LocalMedia.status(d))));
            r.__onselect = function () {
                var st = LocalMedia.status(d);
                if (st.state === 'scanning') { V.confirmStopIndexing(d, st, renderSettings); return; }
                if (st.left) {
                    pickList('Bu sürücüyü dizinle', [['more', 'Eşleştirmeye devam et (' + st.left + ' yapım kaldı)'], ['again', 'Yeniden dizinle (sürücüyü baştan listele)']], 'more', function (k) {
                        if (k === 'more') { LocalMedia.continueMatching(d); } else { LocalMedia.scan(d); }
                        renderSettings();
                    });
                    return;
                }
                LocalMedia.scan(d); renderSettings();
            };
            wrap.appendChild(r);
            first = first || r;
        });
        var mt = U.el('div', 'addon-item focusable');
        mt.appendChild(U.el('div', 'a-name', 'Videoları yapımlarla eşleştir: ' + (LocalMedia.matchingAllowed() ? 'Açık' : LocalMedia.matchingAsked() ? 'Kapalı' : 'Kapalı (henüz sorulmadı)')));
        mt.appendChild(U.el('div', 'a-url', 'Açık: video adlarından çıkarılan başlıklar arama eklentilerinizde aranır. Kapalı: Yerel sekmesi yalnızca dosyaları gösterir'));
        mt.__onselect = function () { LocalMedia.setMatching(!LocalMedia.matchingAllowed()); markHomeDirty(); renderSettings(); Focus.setScope(scr('settings'), scr('settings').querySelectorAll('.settings-wrap .addon-item')[ds.length]); };
        wrap.appendChild(mt);
        var hid = U.el('div', 'addon-item focusable');
        hid.appendChild(U.el('div', 'a-name', 'Gizli dosyaları göster: ' + (LocalMedia.showHidden() ? 'Açık' : 'Kapalı')));
        hid.appendChild(U.el('div', 'a-url', '“.” ile başlayan adlar (._…, .DS_Store, .Spotlight-V100…), $RECYCLE.BIN, System Volume Information'));
        hid.__onselect = function () { LocalMedia.setShowHidden(!LocalMedia.showHidden()); markHomeDirty(); renderSettings(); Focus.setScope(scr('settings'), scr('settings').querySelectorAll('.settings-wrap .addon-item')[ds.length + 1]); };
        wrap.appendChild(hid);
        var clr = U.el('div', 'addon-item focusable');
        clr.appendChild(U.el('div', 'a-name', 'USB dizinini temizle'));
        clr.appendChild(U.el('div', 'a-url', 'Sürücü dizini silinir; tekrar dizinlenene kadar yapım sayfalarında dosyalar görünmez (Yerel sekmesi çalışmaya devam eder)'));
        clr.__onselect = function () {
            confirm('USB sürücülerinizin dizini temizlensin mi?', 'Temizle', function () { LocalMedia.clearIndex(); U.toast('USB dizini temizlendi'); renderSettings(); });
        };
        wrap.appendChild(clr);
        var forget = U.el('div', 'addon-item focusable');
        forget.appendChild(U.el('div', 'a-name', 'Eşleşmeleri unut'));
        forget.appendChild(U.el('div', 'a-url', 'Tüm videolar (elle eşleştirdikleriniz dahil) yeniden adından eşleştirilir'));
        forget.__onselect = function () {
            confirm('Her videonun hangi yapımla eşleştiği unutulsun mu? Göz atarken veya dizinlerken yeniden eşleştirilir.', 'Unut', function () {
                LocalMedia.forgetMatches();
                markHomeDirty();
                renderSettings();
            });
        };
        wrap.appendChild(forget);
        if (first) { Focus.setScope(scr('settings'), first); } else { focusSettings(); }
    }


    // What's using the TV's storage for StremioK (checked when asked: it reads every saved copy),
    // and giving up the copies that can be made again.
    var _storageInfo = null, STORAGE_ITEMS = 20;
    // An item in the TV's database by what it is: { name, unused: why it's no longer used, if so }
    function storageItem(key) {
        var m;
        if (key === 'stremiok.homecache') { return { name: 'Home’s saved rows' }; }
        if (key === 'stremiok.trakt.watched') { return { name: 'Trakt watched history' }; }
        if ((m = key.match(/^stremiok\.iptv\.cache\.(.+)$/))) {
            var p = (typeof IPTV !== 'undefined' ? IPTV.getPlaylists() : []).filter(function (x) { return x.id === m[1]; })[0];
            return p ? { name: 'IPTV playlist copy: ' + (p.name || (('' + p.url).match(/^[a-z]+:\/\/(?:[^\/@]*@)?([^\/?#:]+)/i) || [])[1] || 'a playlist') }
                : { name: 'IPTV playlist copy (' + key + ')', unused: 'its playlist was removed' };
        }
        if ((m = key.match(/^stremiok\.local\.index\.(.+)$/))) {
            var kept = U.store.get('stremiok.local.indexes', {}) || {};
            return kept[m[1]] ? { name: 'USB drive index: ' + m[1] } : { name: 'USB drive index: ' + m[1], unused: 'not one of the drives kept' };
        }
        if (key === 'stremiok.local.index') { return { name: 'USB index (' + key + ')', unused: 'kept by an earlier version' }; }
        return { name: key };
    }
    function fmtBytes(n) { return n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB'; }
    function storageLines(wrap, dbOn) {
        var r = U.el('div', 'addon-item focusable startup-row');
        r.appendChild(U.el('div', 'a-name', 'TV depolama' + (_storageInfo ? '' : '   —   kullanımı kontrol et')));
        if (_storageInfo === 'busy') { r.appendChild(U.el('div', 'a-url', 'Kontrol ediliyor…')); }
        else if (_storageInfo) {
            var inf = _storageInfo;
            var line = function (t) { r.appendChild(U.el('div', 'a-url', t)); };
            var mine = inf.entries.reduce(function (n, e) { return n + e.bytes; }, 0);
            if (inf.quota) { line('The TV’s database: ' + fmtBytes(inf.usage || 0) + ' used of ' + fmtBytes(inf.quota) + ' it allows Veloom'); }
            if (inf.entries.length) {
                var own = 'Veloom’s own data: about ' + fmtBytes(mine) + ' in ' + inf.entries.length + (inf.entries.length === 1 ? ' item' : ' items');
                line((inf.usage || 0) > mine + 65536 ? 'Of that, ' + own + '; the other ' + fmtBytes(inf.usage - mine) + ' is the database’s own: old versions of items saved again, which it clears out over time on its own (not copies Veloom keeps)' : own);
            }
            var sorted = inf.entries.slice().sort(function (a, b) { return b.bytes - a.bytes; });
            sorted.slice(0, STORAGE_ITEMS).forEach(function (e) {
                var d = storageItem(e.key), notes = [];
                if (e.saves) { notes.push(e.saves === 1 ? 'saved once since Veloom started' : 'saved ' + e.saves + ' times since Veloom started'); }
                if (d.unused) { notes.push('no longer used: ' + d.unused); }
                if (inf.lsKeys[e.key]) { notes.push('also in the settings storage'); }
                line(fmtBytes(e.bytes) + '   ' + d.name + notes.map(function (n) { return '   ·   ' + n; }).join(''));
            });
            if (sorted.length > STORAGE_ITEMS) {
                line('and ' + (sorted.length - STORAGE_ITEMS) + ' more: ' + fmtBytes(sorted.slice(STORAGE_ITEMS).reduce(function (n, e) { return n + e.bytes; }, 0)));
            }
            if (!inf.entries.length) { line(dbOn ? 'Nothing in the TV’s database.' : 'The TV’s database isn’t used (turned off above).'); }
            line('Settings storage: ' + fmtBytes(inf.ls) + ' (progress, watched marks, settings…)' + (inf.lsTop.length ? '; the largest:' : ''));
            inf.lsTop.forEach(function (e) { line('   ' + fmtBytes(e.bytes) + '   ' + e.key); });
            if (inf.guides && inf.guides.count) { line('Saved TV guides (in Veloom’s folder): ' + fmtBytes(inf.guides.bytes) + ' in ' + inf.guides.count + (inf.guides.count === 1 ? ' file' : ' files')); }
            if (inf.disk) { line('The TV’s own disk: ' + fmtBytes(inf.disk.free) + ' free of ' + fmtBytes(inf.disk.total) + '  (what the TV allows Veloom follows it: freeing space, unused apps for one, raises it)'); }
        }
        r.__onselect = function () {
            if (!U.bigStore || !U.bigStore.info || _storageInfo === 'busy') { return; }
            _storageInfo = 'busy'; renderSettings();
            var guides = (typeof YTPlay !== 'undefined' && YTPlay.epgFiles) ? YTPlay.epgFiles().then(null, function () { return null; }) : null;
            Promise.all([U.bigStore.info(), U.diskInfo ? U.diskInfo() : null, guides]).then(function (both) {
                var inf = both[0], ls = 0, lsAll = [];
                inf.disk = both[1];
                inf.guides = both[2];   // ({ count, bytes }: the TV guides StremioK's service saved)
                inf.lsKeys = {};
                try {
                    for (var i = 0; i < window.localStorage.length; i++) {
                        var k = window.localStorage.key(i), n = (k.length + (window.localStorage.getItem(k) || '').length) * 2;
                        ls += n; lsAll.push({ key: k, bytes: n }); inf.lsKeys[k] = true;
                    }
                } catch (e) {}
                inf.ls = ls;
                inf.lsTop = lsAll.sort(function (a, b) { return b.bytes - a.bytes; }).slice(0, 5);
                _storageInfo = inf;
                if (_settingsSection === 'storage') { renderSettings(); }
            }, function () { _storageInfo = null; U.toast('Couldn’t check'); renderSettings(); });
        };
        wrap.appendChild(r);
        if (dbOn) {   // (tidying up: only while it's used)
            var tidy = U.el('div', 'addon-item focusable');
            tidy.appendChild(U.el('div', 'a-name', 'TV veritabanını düzenle'));
            tidy.appendChild(U.el('div', 'a-url', 'Eski sürümlerin kapladığı alanı geri kazanır (Veloom verileriniz korunur)'));
            tidy.__onselect = function () {
                if (!U.bigStore || !U.bigStore.tidy) { return; }
                U.toast('TV veritabanı düzenleniyor…');
                U.bigStore.tidy().then(function (res) {
                    U.toast(!res ? 'Düzenlenemedi (Tanılama › Günlükler’e bakın)' : res.before != null && res.after != null ? 'TV veritabanı: ' + fmtBytes(res.before) + ' → ' + fmtBytes(res.after) : 'Düzenlendi');
                    _storageInfo = null;
                    if (_settingsSection === 'storage') { renderSettings(); }
                });
            };
            wrap.appendChild(tidy);
        }
        var clr = U.el('div', 'addon-item focusable');
        clr.appendChild(U.el('div', 'a-name', 'Kayıtlı kopyaları temizle'));
        clr.appendChild(U.el('div', 'a-url', 'Ana sayfa satırları, IPTV liste kopyaları, TV rehberleri, USB dizini (gerektiğinde yeniden oluşturulur)'));
        clr.__onselect = function () {
            confirm('Yeniden oluşturulabilen kayıtlı kopyalar temizlensin mi (Ana sayfa satırları, liste kopyaları, TV rehberleri, USB dizini)?', 'Temizle', function () {
                U.bigStore.keys().then(function (ks) {
                    return Promise.all(ks.filter(function (k) { return /^stremiok\.(homecache|local\.index|iptv\.cache\.)/.test(k); }).map(function (k) { return U.bigStore.remove(k); }));
                }).then(function () {
                    return (typeof YTPlay !== 'undefined' && YTPlay.epgClear) ? YTPlay.epgClear().then(null, function () {}) : null;   // (the saved guides: read again as they're needed)
                }).then(function () {
                    if (typeof EPG !== 'undefined' && EPG.reset) { EPG.reset(); }
                    if (typeof LocalMedia !== 'undefined') { LocalMedia.clearIndex(); }
                    _storageInfo = null;
                    U.toast('Kayıtlı kopyalar temizlendi');
                    renderSettings();
                });
            });
        };
        wrap.appendChild(clr);
    }

    // How long this launch (and the one before) took to get going, from when the TV
    // started loading the app.
    var STARTUP_STEPS = [['css', 'stil dosyası'], ['firstScreen', 'ilk ekran'], ['addons', 'eklentiler'], ['firstCard', 'ilk yapım']];
    function startupText(m) {
        var parts = [];
        STARTUP_STEPS.forEach(function (st) { if (m && typeof m[st[0]] === 'number') { parts.push(st[1] + ' ' + (m[st[0]] / 1000).toFixed(1) + ' sn'); } });
        return parts.join('   ·   ');
    }
    function startupLines(wrap) {
        if (!U.startupMarks) { return; }
        var now = startupText(U.startupMarks()), before = startupText(U.startupMarks(true));
        if (!now && !before) { return; }
        var r = U.el('div', 'addon-item focusable startup-row');
        r.appendChild(U.el('div', 'a-name', 'Başlangıç'));
        if (now) { r.appendChild(U.el('div', 'a-url', 'Bu açılış: ' + now)); }
        if (before) { r.appendChild(U.el('div', 'a-url', 'Önceki açılış: ' + before)); }
        wrap.appendChild(r);
    }

    // ----- Streaming apps: your apps on this TV that a title's "where to watch" sources
    // open (TVApps.appForService), then this TV's apps to add. OK on one of yours removes it. -----
    var _appsFocus = null;   // { id, ctl } to focus after a change
    var _appsAll = false;    // the add list includes hidden (system) apps
    function settingsAppShortcuts(wrap) {
        wrap.appendChild(U.el('h2', null, 'Akış uygulamaları'));
        if (!canListApps()) {
            wrap.appendChild(U.el('div', 'hint', 'Yalnızca TV’de: bu kurulum TV uygulamalarını göremiyor veya açamıyor.'));
            focusSettings();
            return;
        }
        wrap.appendChild(U.el('div', 'hint feeds-hint', 'Bir yapımın “nerede izlenir” kaynakları bu uygulamaları açar. Kaldırmak için birine OK basın.'));
        function redo(id, ctl) { _appsFocus = { id: id, ctl: ctl }; renderSettings(); }
        var mine = TVApps.shortcuts(), nameOf = {};
        if (!mine.length) { wrap.appendChild(U.el('div', 'hint', 'Henüz eklenen yok: aşağıdan uygulama seçin.')); }
        mine.forEach(function (a, i) {
            var r = U.el('div', 'addon-item focusable app-mine');
            r.setAttribute('data-fk', a.id); r.setAttribute('data-ctl', 'name');
            r.appendChild(U.el('div', 'a-name', a.name));
            nameOf[a.id] = U.el('div', 'a-url', a.id);
            r.appendChild(nameOf[a.id]);
            r.__onselect = function () {
                TVApps.remove(a.id);
                U.toast(a.name + ' kaldırıldı', 1500);
                var next = mine[i + 1] || mine[i - 1];   // focus stays in the list
                redo(next ? next.id : null, next ? 'name' : 'add');
            };
            wrap.appendChild(r);
        });
        wrap.appendChild(U.el('div', 'formats-group', 'Uygulama ekle'));
        var status = U.el('div', 'hint', 'TV’deki uygulamalar okunuyor…');
        wrap.appendChild(status);
        function focusNow() {
            var want = _appsFocus, pref = null;
            _appsFocus = null;
            var nodes = wrap.querySelectorAll('.app-mine, .app-add');
            for (var k = 0; want && k < nodes.length; k++) {
                if (nodes[k].getAttribute('data-fk') === (want.id || '') && nodes[k].getAttribute('data-ctl') === want.ctl) { pref = nodes[k]; break; }
            }
            if (!pref && want && want.ctl === 'add') { pref = wrap.querySelector('.app-add'); }
            Focus.setScope(scr('settings'), pref || wrap.querySelector('.app-mine, .app-add') || undefined);
        }
        TVApps.installed().then(function (apps) {
            if (_settingsSection !== 'appshortcuts' || !wrap.parentNode) { return; }   // left meanwhile
            var onTv = {};
            apps.forEach(function (a) { onTv[a.id] = true; });
            mine.forEach(function (a) { if (!onTv[a.id]) { nameOf[a.id].textContent += '   ·   not on this TV any more'; } });
            var hidden = 0;
            var list = apps.filter(function (a) {
                if (TVApps.has(a.id)) { return false; }
                if (!_appsAll && !a.show) { hidden++; return false; }
                return true;
            });
            status.textContent = list.length ? 'OK adds one. Where an app is listed more than once, pick the one that opens (Settings › Diagnostics › Installed apps tries them).'
                : 'Every app on this TV is already listed.';
            list.forEach(function (a, i) {
                var r = U.el('div', 'addon-item focusable app-add');
                r.setAttribute('data-fk', a.id); r.setAttribute('data-ctl', 'add');
                r.appendChild(U.el('div', 'a-name', a.name));
                r.appendChild(U.el('div', 'a-url', a.id + (a.show ? '' : '   ·   hidden (system) app')));
                r.__onselect = function () {
                    if (!TVApps.add(a)) { U.toast('That\'s the most apps Veloom keeps (' + TVApps.MAX + ')'); return; }
                    U.toast(a.name + ' added', 1500);
                    var next = list[i + 1] || list[i - 1];   // keep adding from here
                    redo(next ? next.id : a.id, next ? 'add' : 'name');
                };
                wrap.appendChild(r);
            });
            if (_appsAll || hidden) {
                var more = U.el('div', 'addon-item focusable app-add');
                more.setAttribute('data-fk', '*hidden'); more.setAttribute('data-ctl', 'hidden');
                more.appendChild(U.el('div', 'a-name', _appsAll ? 'Hide the hidden (system) apps' : 'Also show ' + hidden + ' hidden (system) app' + (hidden === 1 ? '' : 's')));
                more.__onselect = function () { _appsAll = !_appsAll; redo('*hidden', 'hidden'); };
                wrap.appendChild(more);
            }
            focusNow();
        }, function (e) {
            if (_settingsSection !== 'appshortcuts' || !wrap.parentNode) { return; }
            status.textContent = 'The TV didn\'t list its apps: ' + e.message;
            focusNow();
        });
    }

    // ----- Diagnostics › Installed apps: what the TV has installed, with each app's ID, read
    // on request. OK on one opens it, to check StremioK may launch it from this install. -----
    var _tvApps = null;   // null: not read yet; else { list, hidden, error, all, fresh }
    function canListApps() { return typeof TVApps !== 'undefined' && TVApps.available(); }
    function readTvApps(all) {
        function done(v) {
            v.all = !!all; v.fresh = true; _tvApps = v;
            if (_settingsSection === 'tvapps') { renderSettings(); }
        }
        TVApps.installed().then(function (apps) {
            var list = apps.filter(function (a) { return all || a.show; });
            done({ list: list, hidden: apps.length - list.length });
        }, function (e) { done({ error: e.message }); });
    }
    function launchTvApp(a) {
        TVApps.launch(a).then(null, function (e) { U.toast(a.name + ' açılamadı: ' + e.message, 4000); });
    }
    // Returns the first app row (to focus), if the list is showing.
    function tvAppsSection(wrap) {
        wrap.appendChild(U.el('h2', null, 'Tanılama  ›  Yüklü uygulamalar'));
        if (!canListApps()) {
            wrap.appendChild(U.el('div', 'hint', 'Yalnızca TV’de: bu kurulum TV uygulamalarını göremiyor.'));
            return null;
        }
        if (!_tvApps) {
            var show = U.el('div', 'addon-item focusable');
            show.appendChild(U.el('div', 'a-name', 'Yüklü uygulamaları göster'));
            show.appendChild(U.el('div', 'a-url', 'TV’nin bildirdiği adlar ve kimlikler'));
            show.__onselect = function () { readTvApps(false); };
            wrap.appendChild(show);
            return null;
        }
        if (_tvApps.error) {
            wrap.appendChild(U.el('div', 'hint', 'TV uygulamalarını listelemedi: ' + _tvApps.error));
            return null;
        }
        wrap.appendChild(U.el('div', 'hint', _tvApps.list.length + ' uygulama' +
            (_tvApps.all ? ' (gizli olanlar dahil)' : '') + '. Birine OK basarak açabilirsiniz.'));
        var first = null;
        _tvApps.list.forEach(function (a) {
            var r = U.el('div', 'addon-item focusable diag-row');
            r.appendChild(U.el('div', 'a-name', a.name));
            r.appendChild(U.el('div', 'a-url', a.id + (a.version ? '   ·   sürüm ' + a.version : '')));
            r.__onselect = function () { launchTvApp(a); };
            wrap.appendChild(r);
            if (!first) { first = r; }
        });
        if (!_tvApps.all && _tvApps.hidden > 0) {
            var more = U.el('div', 'addon-item focusable');
            more.appendChild(U.el('div', 'a-name', _tvApps.hidden + ' gizli (sistem) uygulamayı da göster'));
            more.__onselect = function () { readTvApps(true); };
            wrap.appendChild(more);
        }
        return first;
    }

    // ----- Home feeds and Search results (Settings > Appearance): order, show / hide -----
    // kind 'home': the Home rows (every catalog); 'search': the Search rows (every catalog
    // that can search, IPTV as one per type). ▲/▼ moves one; OK on its name shows / hides it.
    // 'menu': the top menu between Watching and Settings (the tabs, Discover, Search: ViewParts'
    // menuOrder); OK on a tab shows / hides it, Discover and Search always show.
    var MENU_FIXED = { discover: 'Keşfet', search: 'Ara' };
    function menuHidden(k) { return !MENU_FIXED[k] && (Stremio.getPrefs().hiddenTabs || []).indexOf(k) !== -1; }
    var FEED_KINDS = {
        menu: { section: 'menuorder', title: 'Görünüm  ›  Menü', hint: 'İzleniyor ilk, Ayarlar son sıradadır: ⇈ ▲ ▼ ⇊ ile kalanları sıralayın · OK ile göster/gizle.',
            list: function () {
                return Promise.resolve(V.menuOrder().map(function (k) {
                    var t = (V.HOME_TABS || []).filter(function (x) { return x.key === k; })[0];
                    return { key: k, name: MENU_FIXED[k] || (t ? t.label : k) + (k === 'local' ? ' (USB sürücü takılıysa)' : k === 'guide' ? ' (TV rehberi okunduğunda)' : '') };
                }));
            },
            keyOf: function (x) { return x.key; },
            move: function (k, d) { V.moveMenuItem(k, d); markHomeDirty(); return Promise.resolve(); },
            toggle: function (k) {
                if (MENU_FIXED[k]) { U.toast(MENU_FIXED[k] + ' her zaman menüdedir'); return; }
                var now = (Stremio.getPrefs().hiddenTabs || []).filter(function (x) { return x !== k; });
                if (!menuHidden(k)) { now.push(k); }
                Stremio.setPref('hiddenTabs', now);
                markHomeDirty();
            },
            hidden: menuHidden },
        home: { section: 'feeds', title: 'Görünüm  ›  Ana sayfa akışları', hint: '▲/▼ ile akışı sıralayın · OK ile Ana sayfada gösterin/gizleyin.',
            list: function () { return Stremio.listCatalogsOrdered(); }, keyOf: function (c) { return Stremio.catalogKey(c); },
            move: function (k, d) { return Stremio.moveFeed(k, d); }, toggle: function (k) { Stremio.toggleFeed(k); },
            hidden: function (k) { return Stremio.isFeedHidden(k); } },
        search: { section: 'searchfeeds', title: 'Görünüm  ›  Arama sonuçları', hint: '▲/▼ ile arama satırlarını sıralayın · OK ile Aramada gösterin/gizleyin.',
            list: function () { return Stremio.searchSourcesOrdered(); }, keyOf: function (src) { return src.key; },
            move: function (k, d) { return Stremio.moveSearchFeed(k, d); }, toggle: function (k) { Stremio.toggleSearchFeed(k); },
            hidden: function (k) { return Stremio.isSearchFeedHidden(k); } },
        ranking: { section: 'ranking', title: 'Oynatma  ›  Kaynak sıralaması', off: 'kapalı',
            hint: 'Kaynaklar yukarıdan aşağıya bu sırayla düzenlenir: ▲/▼ ile taşıyın, OK ile açın/kapatın. Çözünürlük en üstteyse liste çözünürlüğe göre gruplanır.',
            list: function () { return Promise.resolve(Stremio.getRanking().criteria); }, keyOf: function (c) { return c.key; },
            move: function (k, d) { Stremio.moveRanking(k, d); return Promise.resolve(); }, toggle: function (k) { Stremio.toggleRanking(k); },
            hidden: function (k) { return !Stremio.getRanking().criteria.some(function (c) { return c.key === k && c.on; }); },
            before: function (wrap) {   // played before, above the resolution groups
                var played = Stremio.getRanking().played;
                var r = U.el('div', 'addon-item focusable cfg-row feed-extra');
                r.setAttribute('data-fk', 'played'); r.setAttribute('data-ctl', 'extra');
                r.appendChild(U.el('div', 'a-name', 'Daha önce oynatılanlar önce:  ' + (played ? 'Açık' : 'Kapalı')));
                r.appendChild(U.el('div', 'a-url', (played ? 'Bir yapım için oynattığınız kaynaklar çözünürlük gruplarından önce gelir'
                    : 'Oynattığınız kaynaklar diğerleri gibi sıralanır') + '   ·   ' + (played ? 'kapatmak' : 'açmak') + ' için OK'));
                r.__onselect = function () { Stremio.setPlayedFirst(!played); refeed('ranking', 'played', 'extra'); };
                wrap.appendChild(r);
                // direct links only: the sources the TV can't play left out of the list
                var hideUn = Stremio.getPrefs().hideUnplayable;
                var un = U.el('div', 'addon-item focusable cfg-row feed-extra');
                un.setAttribute('data-fk', 'unplayable'); un.setAttribute('data-ctl', 'extra');
                un.appendChild(U.el('div', 'a-name', 'TV’nin oynatamadığı kaynaklar:  ' + (hideUn ? 'Gizli' : 'Gösteriliyor')));
                un.appendChild(U.el('div', 'a-url', (hideUn ? 'Hariç tutulur (torrentler, açılamayan bağlantılar): yalnızca doğrudan bağlantılar'
                    : 'En altta soluk olarak listelenir') + '   ·   ' + (hideUn ? 'göstermek' : 'gizlemek') + ' için OK'));
                un.__onselect = function () { Stremio.setPref('hideUnplayable', !hideUn); refeed('ranking', 'unplayable', 'extra'); };
                wrap.appendChild(un);
                // skip the source list: Play plays the top source at once
                var skipList = Stremio.getPrefs().skipSourceList;
                var sl = U.el('div', 'addon-item focusable cfg-row feed-extra');
                sl.setAttribute('data-fk', 'skiplist'); sl.setAttribute('data-ctl', 'extra');
                sl.appendChild(U.el('div', 'a-name', 'Kaynak listesini atla:  ' + (skipList ? 'Açık' : 'Kapalı')));
                sl.appendChild(U.el('div', 'a-url', (skipList ? '▶ Oynat doğrudan en iyi kaynağı başlatır'
                    : '▶ Oynat seçmeniz için kaynak listesini açar') + '   ·   ' + (skipList ? 'kapatmak' : 'açmak') + ' için OK'));
                sl.__onselect = function () { Stremio.setPref('skipSourceList', !skipList); refeed('ranking', 'skiplist', 'extra'); };
                wrap.appendChild(sl);
                // a source that doesn't start: the next one
                var nextOn = Stremio.getPrefs().nextOnFail;
                var nx = U.el('div', 'addon-item focusable cfg-row feed-extra');
                nx.setAttribute('data-fk', 'nextonfail'); nx.setAttribute('data-ctl', 'extra');
                nx.appendChild(U.el('div', 'a-name', 'Biri başlamazsa sonraki kaynak:  ' + (nextOn ? 'Açık' : 'Kapalı')));
                nx.appendChild(U.el('div', 'a-url', (nextOn ? 'Reddedilen veya 45 sn’de başlamayan kaynak yerine sıradaki en iyi denenir (en fazla 3)'
                    : 'Başlamayan kaynakta listeye dönülür') + '   ·   ' + (nextOn ? 'kapatmak' : 'açmak') + ' için OK'));
                nx.__onselect = function () { Stremio.setPref('nextOnFail', !nextOn); refeed('ranking', 'nextonfail', 'extra'); };
                wrap.appendChild(nx);
                // size limits: movies and series apart
                [['movie', 'Film boyutları'], ['series', 'Dizi boyutları (bölüm)']].forEach(function (k) { wrap.appendChild(sizeRow(k[0], k[1])); });
                // your words: sources with one of them at the bottom, for every title
                var words = Stremio.getPrefs().hideWords;
                var w = U.el('div', 'addon-item focusable cfg-row feed-extra');
                w.setAttribute('data-fk', 'words'); w.setAttribute('data-ctl', 'extra');
                w.appendChild(U.el('div', 'a-name', 'Şu kelimeleri içeren kaynakları gizle:  ' + (words.length ? words.join(', ') : 'Yok')));
                w.appendChild(U.el('div', 'a-url', 'Adında, açıklamasında veya dosya adında bu kelimelerden biri geçen kaynaklar en alta gider   ·   değiştirmek için OK'));
                w.__onselect = function () {
                    App.openEntry({ title: 'Kaynak gizleme kelimeleri', value: words.join(', '), placeholder: 'CAM, HDTS, TELESYNC',
                        hint: 'Virgülle ayrılmış kelimeler (büyük/küçük harf fark etmez). Boş bırakırsanız hiçbiri gizlenmez.',
                        validate: function () { return null; },
                        onConfirm: function (v) { App.back(); Stremio.setHideWords(v); refeed('ranking', 'words', 'extra'); } });
                };
                wrap.appendChild(w);
                wrap.appendChild(U.el('div', 'formats-group', 'Sonra, bu sırayla'));
            },
            after: function (wrap) {
                var r = U.el('div', 'addon-item focusable feed-extra');
                r.setAttribute('data-fk', 'reset'); r.setAttribute('data-ctl', 'extra');
                r.appendChild(U.el('div', 'a-name', 'Varsayılanları geri yükle'));
                r.appendChild(U.el('div', 'a-url', 'Önce oynatılanlar; ardından çözünürlük, önbellekte olmayanlar sonda, sürüm türü, HDR, eklenti sırası'));
                r.__onselect = function () { Stremio.resetRanking(); refeed('ranking', 'reset', 'extra'); U.toast('Kaynak sıralaması sıfırlandı'); };
                wrap.appendChild(r);
                // The addons that provide sources (Feed sources): their order, and on / off
                wrap.appendChild(U.el('div', 'formats-group', 'Eklentiler'));
                wrap.appendChild(U.el('div', 'hint', 'Kaynak sağlayan eklentiler: ▲/▼ ile sıralayın, OK ile kapatın/açın.'));
                return Stremio.feedSourcesOrdered().then(function (items) {
                    if (!items.length) { wrap.appendChild(U.el('div', 'hint', 'Kaynak sağlayan eklentiniz yok: Ayarlar › İçerik › Eklentiler’den akış eklentisi ekleyin.')); }
                    feedRows(wrap, 'ranking', items, SOURCE_ROWS);
                }, function () { wrap.appendChild(U.el('div', 'hint', 'Eklentileriniz şu an okunamadı.')); });
            } }
    };
    // Size limits (Settings › Source ranking): smallest, largest and most per hour, for movies or
    // series; OK on the row: which one, then its value.
    var SIZE_CHOICES = {
        min: { label: 'En küçük', none: 'Yok', values: [0.1, 0.3, 0.5, 1, 2] },
        max: { label: 'En büyük', none: 'Yok', values: [2, 4, 8, 15, 20, 30, 50, 80] },
        perHour: { label: 'Saatlik en fazla', none: 'Yok', values: [1, 1.5, 2, 3, 4, 6, 10], unit: ' / saat' }
    };
    function sizeSummary(L) {
        var bits = [];
        if (L.min) { bits.push('en az ' + Stremio.gbText(L.min)); }
        if (L.max) { bits.push('en fazla ' + Stremio.gbText(L.max)); }
        if (L.perHour) { bits.push('saatte en fazla ' + Stremio.gbText(L.perHour)); }
        return bits.length ? bits.join(', ') : 'Sınır yok';
    }
    function sizeRow(kind, title) {
        var L = Stremio.getPrefs().sizeLimits[kind];
        var r = U.el('div', 'addon-item focusable cfg-row feed-extra');
        r.setAttribute('data-fk', 'size-' + kind); r.setAttribute('data-ctl', 'extra');
        r.appendChild(U.el('div', 'a-name', title + ':  ' + sizeSummary(L)));
        r.appendChild(U.el('div', 'a-url', 'Bu sınırların dışındaki kaynaklar listenin en altına gider   ·   değiştirmek için OK'));
        r.__onselect = function () {
            var which = ['min', 'max', 'perHour'].map(function (w) {
                var C = SIZE_CHOICES[w];
                return [w, C.label + ':  ' + (L[w] ? Stremio.gbText(L[w]) + (C.unit || '') : C.none)];
            });
            pickList(title, which, null, function (w) {
                var C = SIZE_CHOICES[w];
                var opts = [['0', C.none]].concat(C.values.map(function (v) { return ['' + v, Stremio.gbText(v) + (C.unit || '')]; }));
                pickList(title + '  ›  ' + C.label, opts, '' + (L[w] || 0), function (v) {
                    Stremio.setSizeLimit(kind, w, +v);
                    refeed('ranking', 'size-' + kind, 'extra');
                });
            });
        };
        return r;
    }
    var _feedFocus = null;   // { key, ctl } of the control that made the last change
    function refeed(kind, key, ctl) {
        _feedFocus = { key: key, ctl: ctl };
        if (kind === 'home') { refreshAddonRows(); }   // the same rows, reordered / shown / hidden: nothing fetched
        renderSettings();
    }

    // The addons list at the bottom of Source ranking (Feed sources). Their keys are
    // prefixed, apart from the criteria's above them.
    var SOURCE_ROWS = { prefix: 'src:', off: 'kapalı', keyOf: function (x) { return x.key; },
        move: function (k, d) { return Stremio.moveFeedSource(k, d); }, toggle: function (k) { Stremio.toggleFeedSource(k); },
        hidden: function (k) { return Stremio.isFeedSourceOff(k); } };
    // ⇈ ▲ ▼ ⇊ for a row of a list you put in order: to the top, one place up, one down, to the
    // bottom. move(dir, ctl) moves it (dir -Infinity / -1 / 1 / Infinity: see U.moveIn); mark(node,
    // ctl) tags each button, so the page can focus the one used once it's drawn again.
    var ORDER_BTNS = [['top', '⇈', -Infinity], ['up', '▲', -1], ['down', '▼', 1], ['bottom', '⇊', Infinity]];
    function orderButtons(move, mark) {
        return ORDER_BTNS.map(function (b) {
            var n = U.el('div', 'feed-btn focusable', b[1]);
            if (mark) { mark(n, b[0]); }
            n.__onselect = function () { move(b[2], b[0]); };
            return n;
        });
    }
    function ctlIndex(ctl) { for (var i = 0; i < ORDER_BTNS.length; i++) { if (ORDER_BTNS[i][0] === ctl) { return i; } } return 1; }
    // ⇈ ▲ ▼ ⇊ / name rows for an ordered list (L: keyOf, hidden, move, toggle, off, prefix).
    // After a change the page is drawn again, focused on the control used (refeed).
    function feedRows(wrap, kind, items, L) {
        items.forEach(function (item) {
            var key = L.keyOf(item), fk = (L.prefix || '') + key;
            var hidden = L.hidden(key);
            var frow = U.el('div', 'feed-row' + (hidden ? ' feed-off' : ''));

            var btns = orderButtons(function (dir, ctl) { L.move(key, dir).then(function () { refeed(kind, fk, ctl); }); },
                function (n, ctl) { n.setAttribute('data-fk', fk); n.setAttribute('data-ctl', ctl); });

            var name = U.el('div', 'feed-name focusable', item.name + (hidden ? '   (' + (L.off || 'gizli') + ')' : ''));
            name.setAttribute('data-fk', fk); name.setAttribute('data-ctl', 'name');
            name.__onselect = function () { L.toggle(key); refeed(kind, fk, 'name'); };

            btns.forEach(function (b) { frow.appendChild(b); });
            frow.appendChild(name);
            wrap.appendChild(frow);
        });
    }

    function settingsFeeds(wrap, kind) {
        var K = FEED_KINDS[kind];
        wrap.appendChild(U.el('h2', null, K.title));
        wrap.appendChild(U.el('div', 'hint feeds-hint', K.hint));
        if (K.before) { K.before(wrap); }
        K.list().then(function (items) {
            if (!items.length) { wrap.appendChild(U.el('div', 'hint', kind === 'search' ? 'Eklentilerinizden hiçbiri arama yapamıyor.' : 'Henüz akış yok: Ayarlar › İçerik › Eklentiler’den katalog eklentisi ekleyin.')); }
            feedRows(wrap, kind, items, K);
            return K.after ? K.after(wrap) : null;
        }).then(function () {
            // restore focus to the control that triggered the last change
            var pref = null;
            if (_feedFocus) {
                var nodes = wrap.querySelectorAll('.feed-btn, .feed-name, .feed-extra');
                for (var i = 0; i < nodes.length; i++) {
                    if (nodes[i].getAttribute('data-fk') === _feedFocus.key && nodes[i].getAttribute('data-ctl') === _feedFocus.ctl) { pref = nodes[i]; break; }
                }
                _feedFocus = null;
            }
            Focus.setScope(scr('settings'), pref || wrap.querySelector('.feed-name') || undefined);
        });
    }

    // ----- published for the other parts (and js/views.js) -----
    V.applyAppearance = applyAppearance;
    V.backInSettings = backInSettings;
    V.renderEntry = renderEntry;
    V.renderSettings = renderSettings;
    V.settingsRoot = settingsRoot;
    V.settingsSection = settingsSection;
})(ViewParts);
