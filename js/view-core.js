/* Views, part 1 of 6 — shared pieces: dialogs (confirm, pick lists, addon / playlist actions), the top menu, poster cards, Add to Continue Watching and poster long-press actions.
   Parts share one namespace, ViewParts (V): each part publishes the functions the
   others use, and borrows theirs through the small forwarders below (resolved when
   called, so load order only matters for js/views.js, which assembles Views). */
var ViewParts = {};
(function (V) {
    'use strict';

    // ----- from the other parts -----
    function availableTabs() { return V.availableTabs.apply(null, arguments); }   // home
    function menuItems() { return V.menuItems.apply(null, arguments); }   // home
    function clearCatalogCache() { return V.clearCatalogCache.apply(null, arguments); }   // home
    function refreshAddonRows() { return V.refreshAddonRows.apply(null, arguments); }   // home
    function epCode() { return V.epCode.apply(null, arguments); }   // detail
    function episodeWatched() { return V.episodeWatched.apply(null, arguments); }   // detail
    function markHomeDirty() { return V.markHomeDirty.apply(null, arguments); }   // home
    function nextUp() { return V.nextUp.apply(null, arguments); }   // detail
    function renderSettings() { return V.renderSettings.apply(null, arguments); }   // settings

    function scr(name) { return U.byId('screen-' + name); }

    // ---------- confirm modal (D-pad friendly) ----------
    var _modalOpen = false;
    var _modalPrevFocus = null;
    var _modalScope = null;

    // opts (optional): { noLabel, onNo, plain } — another label and an action for the other
    // button; plain: the confirm button not marked as destructive.
    function confirm(message, confirmLabel, onYes, opts) {
        opts = opts || {};
        // defensive: never stack modals
        var existing = document.querySelector('.modal-overlay');
        if (existing) { existing.parentNode.removeChild(existing); }
        var overlay = U.el('div', 'modal-overlay');
        var box = U.el('div', 'modal-box');
        box.appendChild(U.el('div', 'modal-msg', message));
        var row = U.el('div', 'modal-row');
        var no = U.el('div', 'pill focusable modal-btn', opts.noLabel || 'İptal');
        var yes = U.el('div', 'pill focusable modal-btn' + (opts.plain ? '' : ' danger'), confirmLabel || 'Onayla');
        no.__onselect = function () { closeModal(); if (opts.onNo) { opts.onNo(); } };
        yes.__onselect = function () { closeModal(); onYes(); };
        row.appendChild(no);
        row.appendChild(yes);
        box.appendChild(row);
        overlay.appendChild(box);
        document.body.appendChild(overlay);

        showModal(overlay, no);   // default to Cancel (safe)
    }

    // A QR code for the phone (an addon's link or setup page): the code holds the whole link;
    // what's written under it is masked (keys, tokens: as everywhere on screen). lines: notes.
    function qrSpot(text) {
        var spot = U.el('div', 'qr-spot');
        (typeof qrcode !== 'undefined' ? Promise.resolve() : U.loadScript('js/qrcode.js')).then(function () {
            var cv = U.qrCanvas(text, 0, { level: 'L', quiet: 2, fit: 260 });
            if (cv) { spot.appendChild(cv); }
        }, function () {});
        return spot;
    }
    function qrModal(title, text, lines) {
        var existing = document.querySelector('.modal-overlay');
        if (existing) { existing.parentNode.removeChild(existing); }
        var overlay = U.el('div', 'modal-overlay'), box = U.el('div', 'modal-box qr-box');
        box.appendChild(U.el('div', 'modal-msg', title));
        box.appendChild(qrSpot(text));
        box.appendChild(U.el('div', 'qr-link', U.redactUrl ? U.redactUrl(text) : text));
        (lines || []).forEach(function (l) { box.appendChild(U.el('div', 'qr-note', l)); });
        var row = U.el('div', 'modal-row'), done = U.el('div', 'pill focusable modal-btn', 'Tamam');
        done.__onselect = function () { closeModal(); };
        row.appendChild(done);
        box.appendChild(row);
        overlay.appendChild(box);
        document.body.appendChild(overlay);
        showModal(overlay, done);
    }
    // Text from the phone, or typed: a QR to the service's one-time page on the home network
    // (YTPlay.entryOpen; what's sent there arrives here), and Type it (the TV's keyboard).
    // o: { title, what ('link' | …), typeTitle, placeholder, hint, validate(text) -> problem or
    // null, onText(text), onType (optional: Type it does this instead of opening the TV's keyboard
    // screen, e.g. back to a field already on screen) }
    var ENTRY_POLL_MS = 900;
    function phoneEntry(o) {
        var existing = document.querySelector('.modal-overlay');
        if (existing) { existing.parentNode.removeChild(existing); }
        var overlay = U.el('div', 'modal-overlay'), box = U.el('div', 'modal-box qr-box');
        box.appendChild(U.el('div', 'modal-msg', o.title));
        var spot = U.el('div', 'qr-spot'), how = U.el('div', 'qr-note', 'Telefonunuz için sayfa açılıyor…'), link = U.el('div', 'qr-link', '');
        box.appendChild(spot); box.appendChild(link); box.appendChild(how);
        var row = U.el('div', 'modal-row');
        var cancel = U.el('div', 'pill focusable modal-btn', 'İptal'), type = U.el('div', 'pill focusable modal-btn', 'Yazarak gir');
        var token = null, timer = null, over = false;
        function stop() {
            over = true;
            if (timer) { clearTimeout(timer); timer = null; }
            if (token && YTPlay.entryClose) { YTPlay.entryClose(token); token = null; }
            try { document.removeEventListener('visibilitychange', hidden, false); } catch (e) {}
        }
        // (StremioK in the background: the page closes; the service also closes it once the TV
        // stops asking)
        function hidden() { if (U.isHidden && U.isHidden() && !over) { closeModal(); } }
        try { document.addEventListener('visibilitychange', hidden, false); } catch (e) {}
        cancel.__onselect = function () { closeModal(); };
        type.__onselect = function () {
            closeModal();
            if (o.onType) { o.onType(); return; }
            App.openEntry({ title: o.typeTitle || o.title, placeholder: o.placeholder || '', hint: o.hint || '', validate: o.validate || function () { return null; },
                onConfirm: function (v) { App.back(); o.onText(('' + v).trim()); } });
        };
        row.appendChild(cancel); row.appendChild(type);
        box.appendChild(row);
        overlay.appendChild(box);
        document.body.appendChild(overlay);
        showModal(overlay, type);
        onModalClose(stop);
        function poll() {
            timer = setTimeout(function () {
                timer = null;
                if (over) { return; }
                YTPlay.entryPoll(token).then(function (text) {
                    if (over) { return; }
                    if (text === null) { poll(); return; }
                    token = null;   // (collected: the service closed it)
                    closeModal();
                    var bad = o.validate ? o.validate(text) : null;
                    if (bad) { U.toast(bad, 5000); return; }
                    o.onText(text);
                }, function () { if (!over) { how.textContent = 'Telefon sayfası kapandı. Bunun yerine yazarak girin veya tekrar deneyin.'; token = null; } });
            }, ENTRY_POLL_MS);
        }
        if (typeof YTPlay === 'undefined' || !YTPlay.entryOpen) { how.textContent = 'TV klavyesiyle yazarak girin.'; return; }
        YTPlay.ensureService().then(function () { return YTPlay.entryOpen(o.what); }).then(function (r) {
            if (over) { if (r && r.token) { YTPlay.entryClose(r.token); } return; }
            token = r.token;
            spot.appendChild(qrSpotCanvas(r.url));
            link.textContent = r.url;
            how.textContent = 'Telefonunuzla (TV ile aynı Wi-Fi ağında) okutun ve oraya yazın veya yapıştırın. Yalnızca önümüzdeki 5 dakika ve tek kullanım için geçerlidir. Ev ağınızda şifrelenmeden iletilir: yalnızca güvendiğiniz bir ağda kullanın.';
            poll();
        }, function () { if (!over) { how.textContent = 'Telefonunuz şu an TV’ye ulaşamıyor (ev ağı yok veya Stremio servisi çalışmıyor): bunun yerine yazarak girin.'; } });
    }
    function qrSpotCanvas(text) { var s = qrSpot(text); s.className = ''; return s; }

    // Show `overlay` (already in the page) as the modal: focus moves into it, and
    // closeModal() returns focus to where it was on the screen underneath.
    function showModal(overlay, focusNode) {
        if (overlay && !overlay.parentNode) { document.body.appendChild(overlay); }
        _modalPrevFocus = Focus.current();
        _modalScope = _current();          // remember which screen is under the modal
        _modalOpen = true;
        Focus.setScope(overlay, focusNode);
    }
    function isModalOpen() { return _modalOpen; }
    // fn runs when the modal closes (e.g. to stop polling); null clears it
    function onModalClose(fn) { _modalOnClose = fn; }

    var _modalOnClose = null;
    function closeModal() {
        var o = document.querySelector('.modal-overlay');
        if (o) { document.body.removeChild(o); }
        _modalOpen = false;
        if (_modalOnClose) { var f = _modalOnClose; _modalOnClose = null; try { f(); } catch (e) {} }
        if (_modalScope) { Focus.setScope(_modalScope, _modalPrevFocus); }
        var detail = _modalScope && _modalScope.id === 'screen-detail';
        _modalScope = null; _modalPrevFocus = null;
        if (detail && V.refreshDetailAfterModal) { setTimeout(V.refreshDetailAfterModal, 0); }
    }

    // A YouTube channel or playlist (StremioK's own, or YouTubio's): its source for your
    // YouTube catalogs (Settings › Content › YouTube), or '' when it isn't one.
    function youTubeList(id) {
        var m = ('' + (id || '')).match(/^(?:ytk:[cp]:|yt_id:)((?:UC[A-Za-z0-9_-]{22})|(?:(?:PL|UU|OL|FL)[A-Za-z0-9_-]{10,64}))$/);
        return (m && typeof YouTube !== 'undefined') ? m[1] : '';
    }
    function addYouTubeCatalog(meta) {
        var src = youTubeList(meta.id), name = meta.name || meta.title || src;
        if (YouTube.catalogFor(src)) { U.toast('“' + name + '” zaten YouTube kataloglarınızda var'); return; }
        confirm('“' + name + '” YouTube kataloglarınıza eklensin mi? Ana Sayfada bir satır ve Keşfet bölümünde bir katalog olarak görünür (Ayarlar › İçerik › YouTube).', 'Ekle', function () {
            if (!YouTube.add({ src: src, name: name })) { U.toast('Eklenemedi (en fazla 40 katalog)'); return; }
            refreshAddonRows('local:youtube');
            U.toast('“' + name + '” YouTube kataloglarınıza eklendi', 3000);
        });
    }

    function addonActions(name, url) {
        var existing = document.querySelector('.modal-overlay');
        if (existing) { existing.parentNode.removeChild(existing); }

        var overlay = U.el('div', 'modal-overlay');
        var box = U.el('div', 'modal-box actions-box');   // (as wide as its buttons)

        box.appendChild(U.el('div', 'modal-msg', '“' + name + '” eklentisini güncelle'));

        var row = U.el('div', 'modal-row');

        var cancel = U.el('div', 'pill focusable modal-btn', 'İptal');
        var refresh = U.el('div', 'pill focusable modal-btn', 'Yenile');
        var remove = U.el('div', 'pill focusable modal-btn danger', 'Kaldır');
        // Turn off / on: kept in your list, not asked for anything while it's off (a backup)
        var isOff = !!(Stremio.isAddonOff && Stremio.isAddonOff(url));
        var onoff = U.el('div', 'pill focusable modal-btn', isOff ? 'Aç' : 'Kapat');
        onoff.__onselect = function () {
            closeModal();
            Stremio.setAddonOff(url, !isOff);
            refreshAddonRows();   // (its rows come or go; nothing else is fetched)
            U.toast(isOff ? '“' + name + '” açık' : '“' + name + '” kapalı: siz açana kadar kullanılmayacak', 4000);
            renderSettings();
        };

        cancel.__onselect = function () {
            closeModal();
        };

        refresh.__onselect = function () {
            closeModal();
            U.spinner(true);
  
            Stremio.refreshAddon(url).then(function () {   // just this one; the others keep theirs
                refreshAddonRows(url);
                U.spinner(false);
                U.toast('Eklenti yenilendi');
                renderSettings();
            }, function () {
                U.spinner(false);
                var why = Stremio.manifestProblem ? Stremio.manifestProblem(url) : '', said = Stremio.manifestDetail ? Stremio.manifestDetail(url) : '';
                U.toast('Eklenti yenilenemedi' + (why ? ' (' + why + ')' : '') + (said ? ': ' + said : ''), said ? 8000 : 3000);
                renderSettings();   // (its row shows the reason)
            });
        };

        remove.__onselect = function () {
            closeModal();
            Stremio.removeAddon(url);
            refreshAddonRows();   // its rows go; nothing else is fetched
            U.toast('Kaldırıldı');
            setTimeout(renderSettings, 300);
        };

        // Share: a QR of its link (to add it elsewhere); Configure: of its setup page (its
        // manifest says it has one), to change its settings on the phone
        var base = ('' + url).replace(/\/manifest\.json(\?.*)?$/, '');
        var share = U.el('div', 'pill focusable modal-btn', 'Paylaş');
        share.__onselect = function () {
            qrModal('“' + name + '” eklentisini paylaş', url, ['Bu eklentiyi başka bir cihazda eklemek için okutun. Bağlantının kişisel kısımlarını (anahtarlarınız ve ayarlarınız) içerir: yalnızca kendi cihazlarınıza gösterin.']);
        };
        var m = Stremio.savedManifest ? Stremio.savedManifest(url) : null, bh = (m && m.behaviorHints) || {};
        var configure = (bh.configurable || bh.configurationRequired) ? U.el('div', 'pill focusable modal-btn', 'Yapılandır') : null;
        if (configure) {
            configure.__onselect = function () {
                qrModal('“' + name + '” eklentisini yapılandır', base + '/configure', ['Bu eklentinin ayarlarını telefonunuzda değiştirmek için okutun. Ardından verdiği yeni bağlantıyı ekleyin (Ayarlar › İçerik › Eklentiler): eskisinin yerini alır.']);
            };
        }
        row.appendChild(cancel);
        row.appendChild(refresh);
        row.appendChild(onoff);
        if (configure) { row.appendChild(configure); }
        row.appendChild(share);
        row.appendChild(remove);
        box.appendChild(row);
        overlay.appendChild(box);
        document.body.appendChild(overlay);

        showModal(overlay, cancel);
        }

    function playlistActions(playlist, label) {
        var existing = document.querySelector('.modal-overlay');
        if (existing) { existing.parentNode.removeChild(existing); }

        var overlay = U.el('div', 'modal-overlay');
        var box = U.el('div', 'modal-box actions-box');   // (as wide as its buttons)
        box.appendChild(U.el('div', 'modal-msg', '“' + label + '” listesini güncelle'));

        var row = U.el('div', 'modal-row');
        var cancel = U.el('div', 'pill focusable modal-btn', 'İptal');
        var rename = U.el('div', 'pill focusable modal-btn', 'Yeniden adlandır');
        var onoff = U.el('div', 'pill focusable modal-btn', playlist.off ? 'Aç' : 'Kapat');
        var edit = U.el('div', 'pill focusable modal-btn', 'Bağlantıyı düzenle');
        var guide = U.el('div', 'pill focusable modal-btn', 'Rehber bağlantısı');
        var fmt = IPTV.xtreamFormat ? IPTV.xtreamFormat(playlist.id) : '';   // (an Xtream account: MPEG-TS or HLS)
        var format = U.el('div', 'pill focusable modal-btn', 'Biçim: ' + (fmt === 'hls' ? 'HLS' : 'MPEG-TS'));
        format.__onselect = function () {
            closeModal();
            Stremio.iptvSetXtreamFormat(playlist.id, fmt === 'hls' ? 'ts' : 'hls');
            refreshAddonRows('local:iptv');
            U.toast('Kanallar artık ' + (fmt === 'hls' ? 'MPEG-TS' : 'HLS') + ' olarak oynatılacak (hesap yeniden okunuyor…)', 4000);
            renderSettings();
        };
        var reload = U.el('div', 'pill focusable modal-btn', 'Yeniden yükle');
        var remove = U.el('div', 'pill focusable modal-btn danger', 'Kaldır');

        cancel.__onselect = function () { closeModal(); };
        rename.__onselect = function () {
            closeModal();
            App.openEntry({
                title: 'IPTV listesini yeniden adlandır',
                hint: 'Bir ad yazın (en fazla 60 karakter) ve Onayla’ya basın. Boş bırakılırsa listenin veya sunucunun kendi adı kullanılır. GERİ tuşu iptal eder.',
                value: playlist.name || '', placeholder: label,
                validate: function (v) { return ('' + v).trim().length > 60 ? 'En fazla 60 karakter' : null; },
                onConfirm: function (v) {
                    Stremio.iptvRenamePlaylist(playlist.id, v);
                    refreshAddonRows('local:iptv');   // (channels show the playlist they're from)
                    U.toast(('' + v).trim() ? 'Liste yeniden adlandırıldı' : 'Liste adı temizlendi');
                    App.back(); renderSettings();
                }
            });
        };
        onoff.__onselect = function () {
            closeModal();
            Stremio.iptvSetPlaylistOff(playlist.id, !playlist.off);
            refreshAddonRows('local:iptv');
            U.toast(playlist.off ? 'Liste açık: kanalları geri geldi' : 'Liste kapalı: kanalları gizlendi (hiçbir şey silinmedi)', 3000);
            renderSettings();
        };
        edit.__onselect = function () {
            closeModal();
            App.openEntry({
                title: 'IPTV listesini düzenle', phone: 'playlist',
                hint: 'M3U/M3U8 liste bağlantısını güncelleyin ve Onayla’ya basın. GERİ tuşu iptal eder.',
                value: playlist.url, placeholder: 'https://example.com/playlist.m3u',
                validate: function (v) { return U.urlProblem(v) || null; },   // (U.parseUrl: http(s), a real host, no user:password@)
                onConfirm: function (v) {
                    Stremio.iptvUpdatePlaylist(playlist.id, v);
                    refreshAddonRows('local:iptv');   // just the IPTV rows
                    U.toast('Liste güncellendi');
                    App.back(); renderSettings();
                }
            });
        };
        guide.__onselect = function () {   // its TV guide: yours, or the playlist's own (empty)
            closeModal();
            App.openEntry({
                title: 'TV rehberi bağlantısı', phone: 'playlist',
                hint: 'Bir XMLTV rehberi (.xml veya .xml.gz) girin ve Onayla’ya basın. Boş bırakılırsa listenin kendi rehberi kullanılır. GERİ tuşu iptal eder.',
                value: playlist.guide || '', placeholder: 'https://example.com/guide.xml.gz',
                validate: function (v) { return ('' + v).trim() ? (U.urlProblem(v) || null) : null; },
                onConfirm: function (v) {
                    Stremio.iptvSetPlaylistGuide(playlist.id, v);
                    U.toast(('' + v).trim() ? 'Rehber bağlantısı ayarlandı: okunuyor…' : 'Listenin kendi rehberine dönüldü', 3000);
                    App.back(); renderSettings();
                }
            });
        };
        reload.__onselect = function () {
            closeModal();
            U.toast('Liste yeniden yükleniyor…', 4000);
            Stremio.iptvReload(playlist.id).then(function () {
                refreshAddonRows('local:iptv');
                var st = Stremio.iptvStatus(playlist.id);
                U.toast(st.error ? ('Yeniden yükleme başarısız: ' + st.error) : (st.count + ' kanal yüklendi'), 4000);
                renderSettings();
            });
        };
        remove.__onselect = function () {
            closeModal();
            Stremio.iptvRemovePlaylist(playlist.id);
            refreshAddonRows('local:iptv');
            U.toast('Liste kaldırıldı');
            setTimeout(renderSettings, 300);
        };

        row.appendChild(cancel);
        row.appendChild(rename);
        row.appendChild(onoff);
        row.appendChild(edit);
        if (!playlist.off && typeof EPG !== 'undefined' && EPG.available && EPG.available()) { row.appendChild(guide); }
        if (!playlist.off && fmt) { row.appendChild(format); }
        if (!playlist.off) { row.appendChild(reload); }
        row.appendChild(remove);
        box.appendChild(row);
        overlay.appendChild(box);
        document.body.appendChild(overlay);

        showModal(overlay, cancel);
    }

    // A scrollable single-choice list overlay (D-pad). options = [[value,label],...]; an
    // optional third entry is a CSS font-family to preview the option in (subtitle fonts).
    function pickList(title, options, current, onPick) {
        var existing = document.querySelector('.modal-overlay');
        if (existing) { existing.parentNode.removeChild(existing); }
        var overlay = U.el('div', 'modal-overlay');
        var box = U.el('div', 'modal-box pick-box');
        box.appendChild(U.el('div', 'modal-msg', title));
        var listEl = U.el('div', 'pick-list');
        var pref = null;
        options.forEach(function (opt) {
            var it = U.el('div', 'pick-item focusable' + (opt[0] === current ? ' sel' : ''));
            if (opt[3]) {   // optional color swatch (Appearance)
                var sw = U.el('span', 'swatch');
                sw.style.background = opt[3];
                it.appendChild(sw);
            }
            it.appendChild(document.createTextNode(opt[1]));
            if (opt[2]) { it.style.fontFamily = opt[2]; }
            it.__onselect = function () { closeModal(); onPick(opt[0]); };
            if (opt[0] === current) { pref = it; }
            listEl.appendChild(it);
        });
        box.appendChild(listEl);
        overlay.appendChild(box);
        document.body.appendChild(overlay);

        showModal(overlay, pref);
    }

    // Ticks in a popup (what to import): nothing ticked at first; OK on one ticks or unticks it,
    // Select all ticks every one that can be (again: none); the button counts what's ticked.
    // items: [{ key, label, have (already yours: shown as such, can't be ticked), note }];
    // opts: { button(n) -> its label, haveText }; onDone(keys) on the button with something
    // ticked (Cancel / BACK: nothing).
    function pickMany(title, items, opts, onDone) {
        var existing = document.querySelector('.modal-overlay');
        if (existing) { existing.parentNode.removeChild(existing); }
        var overlay = U.el('div', 'modal-overlay');
        var box = U.el('div', 'modal-box pick-box');
        box.appendChild(U.el('div', 'modal-msg', title));
        var listEl = U.el('div', 'pick-list'), on = {}, nodes = [];
        var can = items.filter(function (it) { return !it.have; });
        var go = U.el('div', 'pill focusable modal-btn');
        function ticked() { return items.filter(function (it) { return on[it.key]; }).map(function (it) { return it.key; }); }
        function drawGo() { go.textContent = opts.button(ticked().length); }
        var all = U.el('div', 'pick-item focusable', 'Tümünü seç');
        all.__onselect = function () {
            var every = can.every(function (it) { return on[it.key]; });
            can.forEach(function (it) { on[it.key] = !every; });
            nodes.forEach(function (n) { n.__draw(); });
            all.textContent = every ? 'Tümünü seç' : 'Seçimi kaldır';
            drawGo();
        };
        if (can.length > 1) { listEl.appendChild(all); }
        items.forEach(function (it) {
            var n = U.el('div', 'pick-item focusable');
            n.__draw = function () {
                n.textContent = (on[it.key] ? '✓  ' : '') + it.label +
                    (it.have ? '   (' + (opts.haveText || 'zaten eklendi') + ')' : it.note ? '   (' + it.note + ')' : '');
                if (on[it.key]) { n.classList.add('sel'); } else { n.classList.remove('sel'); }
            };
            n.__onselect = function () {
                if (it.have) { U.toast(opts.haveText ? 'Bu öğe: ' + opts.haveText : 'Bu öğe zaten ekli', 2000); return; }
                on[it.key] = !on[it.key]; n.__draw(); drawGo();
            };
            n.__draw();
            nodes.push(n);
            listEl.appendChild(n);
        });
        box.appendChild(listEl);
        var row = U.el('div', 'modal-row');
        go.__onselect = function () {
            var keys = ticked();
            if (!keys.length) { U.toast('Hiçbir şey seçilmedi: seçmek için Tamam tuşuna basın', 2500); return; }
            closeModal();
            onDone(keys);
        };
        drawGo();
        var cancel = U.el('div', 'pill focusable modal-btn', 'İptal');
        cancel.__onselect = function () { closeModal(); };
        row.appendChild(go);
        row.appendChild(cancel);
        box.appendChild(row);
        overlay.appendChild(box);
        document.body.appendChild(overlay);
        showModal(overlay, listEl.firstChild || cancel);
    }

    function _current() {
        var names = ['home', 'discover', 'detail', 'search', 'settings', 'addaddon'];
        for (var i = 0; i < names.length; i++) {
            var e = scr(names[i]);
            if (e && e.className.indexOf('hidden') === -1) { return e; }
        }
        return scr('settings');
    }

    // ---------- shared bits ----------
    // Text-entry page header: page title on the left, StremioK on the right (same
    // placement as buildTopMenu(), used by Home / Search / Settings).
    function brandEl(withPrivate) {
        var brand = U.el('div', 'brand');
        var ic = U.el('img', 'brand-icon');
        ic.src = 'icon.png';
        ic.setAttribute('alt', '');
        var txt = U.el('span', 'brand-txt');
        txt.textContent = 'Veloom';
        brand.appendChild(ic);
        brand.appendChild(txt);
        if (withPrivate && Player.isPrivate && Player.isPrivate()) { brand.className += ' private'; }
        return brand;
    }

    function header(title) {
        var h = U.el('div', 'header');
        h.appendChild(U.el('div', 'header-title', title || ''));
        h.appendChild(U.el('div', 'spacer'));
        h.appendChild(brandEl(false));
        return h;
    }

    // The shared top menu, used on Home / Search / Settings so they look and navigate
    // the same: Watching, then the tabs, Discover and Search in your order (menuItems), then
    // Settings, on the left; StremioK on the right.
    // `active` is the key of the current view: a tab key, 'search' or 'settings'.
    function buildTopMenu(active) {
        var head = U.el('div', 'header home-header');
        // Going UP into the menu always lands on the current view's item (not the pill
        // nearest the column you left), and remembers where you came from so DOWN
        // returns there. A re-render (e.g. switching tabs) starts fresh.
        head.__onEnter = function (from) {
            head.__lastContent = from;
            return head.querySelector('.tab-pill.active, .hchip.active');
        };
        function down() { return focusBelowTop(head); }
        var tabbar = U.el('div', 'tabbar-inline');
        var navItems = [];
        // a pill: a Home tab, Discover (browse any catalog in full, its own screen), Search;
        // Settings a chip like them (name, then icon), after them
        function item(cls, key, label, icon, open, into) {
            var p = U.el('div', cls + ' focusable' + (key === active ? ' active' : ''));
            var icons = { home: 'home', iptv: 'tv', library: 'film', 'continue': 'home', calendar: 'calendar', movie: 'film', series: 'monitor', tv: 'tv', guide: 'list', radio: 'radio', sport: 'zap', youtube: 'video', local: 'hard-drive', discover: 'compass', search: 'search', settings: 'settings' };
            var symbol = U.el('img', 'tab-ic');
            symbol.src = 'css/icons/' + (icons[key] || 'circle') + '.svg';
            symbol.setAttribute('alt', '');
            p.appendChild(symbol);
            p.appendChild(document.createTextNode(label));
            p.__onselect = open;
            p.__navDOWN = down;
            into.appendChild(p);
            navItems.push(p);
        }
        menuItems().forEach(function (m) {
            if (m.tab) { item('tab-pill', m.key, Stremio.t ? Stremio.t(m.key) : m.tab.label, m.tab.icon, function () { App.goHome(m.key); }, tabbar); }
            else if (m.key === 'discover') { item('tab-pill', 'discover', Stremio.t ? Stremio.t('discover') : 'Keşfet', '🔭', function () { App.openDiscover(); }, tabbar); }
            else if (m.key === 'search') { item('hchip', 'search', Stremio.t ? Stremio.t('search') : 'Ara', '🔍', function () { App.openSearch(); }, tabbar); }
        });
        head.appendChild(tabbar);
        item('hchip', 'settings', Stremio.t ? Stremio.t('settings') : 'Ayarlar', '⚙', function () { App.openSettings(); }, head);
        if (typeof PhoneServer !== 'undefined' && PhoneServer.getPrefs().showBadge) {
            var pChip = U.el('div', 'phone-chip focusable');
            var pDot = U.el('span', 'phone-dot');
            var pTxt = U.el('span', 'phone-txt', PhoneServer.statusSummary());
            pChip.appendChild(pDot);
            pChip.appendChild(pTxt);
            var updatePhoneChip = function () {
                if (!document.documentElement.contains(pChip)) { return; }
                var st = PhoneServer.getState();
                var cls = 'phone-chip focusable';
                if (st.mode !== 'tv' && st.connected) { cls += ' connected'; }
                else if (st.mode !== 'tv' && st.scanning) { cls += ' scanning'; }
                if (pChip.className.indexOf('focused') !== -1) { cls += ' focused'; }
                pChip.className = cls;
                pTxt.textContent = PhoneServer.statusSummary();
            };
            pChip.className = 'phone-chip focusable' + (PhoneServer.getState().mode !== 'tv' && PhoneServer.isConnected() ? ' connected' : PhoneServer.getState().scanning ? ' scanning' : '');
            pChip.__onselect = function () { App.openSettings('phone'); };
            pChip.__navDOWN = down;
            head.appendChild(pChip);
            navItems.push(pChip);
            head.__phoneUpdate = updatePhoneChip;
        }
        // Guarantee deterministic LEFT/RIGHT traversal across the entire top navbar so focus
        // never drops down into posters or skips Settings / phone status badge.
        for (var ni = 0; ni < navItems.length; ni++) {
            (function (idx) {
                navItems[idx].__goLEFT = function () { return idx > 0 ? navItems[idx - 1] : false; };
                navItems[idx].__goRIGHT = function () { return idx < navItems.length - 1 ? navItems[idx + 1] : false; };
            }(ni));
        }

        head.appendChild(U.el('div', 'spacer'));
        head.appendChild(brandEl(true));
        return head;
    }

    // DOWN from the top menu returns to where focus was before going UP (if it's still
    // on screen), else the first focusable in the content area below the menu.
    function focusBelowTop(head) {
        var last = head && head.__lastContent;
        if (last && document.documentElement.contains(last)) {
            var lr = last.getBoundingClientRect();
            if (lr.width > 0 && lr.height > 0) { Focus.setFocus(last); return true; }
        }
        var s = _current();
        var all = s.querySelectorAll('.focusable');
        for (var i = 0; i < all.length; i++) {
            var r = all[i].getBoundingClientRect();
            if (r.height > 0 && r.top > 80) { Focus.setFocus(all[i]); return true; }
        }
        return false;
    }

    // A title's id (a movie's or a show's, from IMDb, TMDB, TVDB or an anime database), and
    // the anime types some addons use for them (AIOMetadata: "anime.movie", "anime.series").
    var TITLE_ID = /^(tt\d|tmdb:|tvdb:|tvdbc:|mal:|kitsu:|anilist:|anidb:|tvmaze:)/;
    function titleType(t) { return t === 'anime.movie' ? 'movie' : t === 'anime.series' ? 'series' : t; }

    function posterCard(meta, fallbackType) {
        var landscape = meta.posterShape === 'poster' ? false : (meta.posterShape === 'landscape' ? true : Stremio.getPrefs().posterShape === 'landscape');
        var isLiveCard = !!meta._iptvLiveCard;
        var isVodCard = !!meta._iptvVodCard;
        var c = U.el('div', 'card focusable' + (landscape ? ' landscape' : '') + (isLiveCard ? ' iptv-live-card' : '') + (isVodCard ? ' iptv-vod-card' : ''));
        c.setAttribute('data-id', meta.id || '');   // lets Home put focus back on it after a rebuild
        var src = meta._cardImage || (landscape ? (meta.background || meta.thumbnail || meta.poster) : (meta.poster || meta.background));   // (_cardImage: DeArrow's, for either shape)
        src = U.cardImage(src, landscape ? 'landscape' : 'poster');   // card-sized, not full-screen artwork
        var isIptvItem = /^iptv:/.test(meta.id || '');
        var MONO_COLORS = ['#b91c1c', '#1d4ed8', '#0f766e', '#7c2d12', '#6d28d9', '#047857', '#be185d', '#0369a1'];
        function makeFallback(name, sub) {
            if (!isIptvItem) { return U.el('div', 'fallback', name || ''); }
            var label = (name || 'TV').trim();
            var h = 0;
            for (var hi = 0; hi < label.length; hi++) { h = ((h * 31) + label.charCodeAt(hi)) >>> 0; }
            var words = label.replace(/^\s*(?:\|[A-Za-z0-9]+\|\s*|[A-Za-z]{2,4}\s*[:|\-]\s*)/, '').replace(/[^A-Za-z0-9\u00c0-\uffff\s]+/g, ' ').trim().split(/\s+/).filter(Boolean);
            var mono = words.length >= 2 ? (words[0].charAt(0) + words[1].charAt(0)).toUpperCase() : label.slice(0, 2).toUpperCase();
            var fb = U.el('div', 'fallback iptv-monogram');
            fb.style.background = MONO_COLORS[h % MONO_COLORS.length];
            fb.appendChild(U.el('div', 'iptv-mono-badge', mono || 'TV'));
            if (sub && !isLiveCard && !isVodCard) { fb.appendChild(U.el('div', 'iptv-mono-sub', sub)); }
            return fb;
        }
        var mediaHost = isLiveCard ? U.el('div', 'live-logo-stage') : (isVodCard ? U.el('div', 'vod-poster-stage') : c);
        if (isLiveCard || isVodCard) { c.appendChild(mediaHost); }
        if (src) {
            var img = U.el('img', isLiveCard ? 'poster live-logo' : 'poster');
            img.onload = function () {
                img.__failedPosterSrc = '';
                img.style.display = '';
                if ((isLiveCard || isVodCard) && img.naturalWidth > 0 && img.naturalHeight > 0) {
                    var sw = mediaHost.clientWidth || (isVodCard ? 266 : 338);
                    var sh = mediaHost.clientHeight || (isVodCard ? 399 : 190);
                    var imgR = img.naturalWidth / img.naturalHeight;
                    var boxR = sw / sh;
                    if (imgR >= boxR) {
                        img.style.width = '100%';
                        img.style.height = 'auto';
                    } else {
                        img.style.width = 'auto';
                        img.style.height = '100%';
                    }
                }
                var fb = mediaHost.querySelector('.fallback');
                if (fb && fb.parentNode) { fb.parentNode.removeChild(fb); }
            };
            img.onerror = function () {
                if (meta._posterAlt && !img.__alt) {
                    img.__alt = true;
                    U.deferImage(img, U.cardImage(meta._posterAlt, landscape ? 'landscape' : 'poster'));
                    return;
                }
                if (isIptvItem && !img.__schemeAlt && /^https?:\/\//i.test(src)) {
                    img.__schemeAlt = true;
                    var altUrl = /^https:/i.test(src) ? src.replace(/^https:/i, 'http:') : src.replace(/^http:/i, 'https:');
                    U.deferImage(img, altUrl);
                    return;
                }
                if (!img.__mhAlt && /^https?:\/\/images\.metahub\.space\/poster\/small\//i.test(src)) {
                    img.__mhAlt = true;
                    U.deferImage(img, src.replace(/\/poster\/small\//i, '/poster/medium/'));
                    return;
                }
                img.__failedPosterSrc = src;
                img.style.display = 'none';
                if (!mediaHost.querySelector('.fallback')) { mediaHost.appendChild(makeFallback(meta.name || meta.title || '', meta.description || '')); }
            };
            mediaHost.appendChild(img);
            U.deferImage(img, src);
        } else {
            mediaHost.appendChild(makeFallback(meta.name || meta.title || '', meta.description || ''));
        }
        c.appendChild(U.el('div', 'cap', meta.name || meta.title || ''));
        c.__meta = meta;   // shown above the rows on Home while focused
        var kind = meta.type || fallbackType;
        if ((kind === 'movie' || kind === 'series') && meta.id && Player.isWatched(kind, meta.id)) { c.appendChild(U.el('div', 'card-watched', '✓')); }
        if (Stremio.getPrefs().posterRatings && (kind === 'movie' || kind === 'series')) {
            (function (card, item, itemType) {
                var minVotes = Stremio.MIN_RATING_VOTES || 3000;
                var rawScore = item.imdbRating !== undefined && item.imdbRating !== null ? ('' + item.imdbRating).replace(',', '.') : '';
                var catScore = parseFloat(rawScore);
                if (!(catScore > 0 && catScore <= 10)) { catScore = 0; }
                var catVotes = Stremio.parseVotes ? Stremio.parseVotes(item.imdbVotes || item.votes || item.vote_count || item.voteCount) : null;
                function paintPosterImdb(score, votes) {
                    var old = card.querySelector('.card-rating');
                    if (old && old.parentNode) { old.parentNode.removeChild(old); }
                    if (!(score > 0 && score <= 10)) { return; }
                    if (votes !== null && votes !== undefined && votes < minVotes) { return; }
                    card.appendChild(U.el('div', 'card-rating', 'IMDb ' + score.toFixed(1)));
                }
                var isImdbId = /^tt\d+$/.test('' + (item.id || ''));
                var cachedR = Stremio.cachedRatings ? Stremio.cachedRatings(item.id) : null;
                var cScore = (cachedR && cachedR.imdb > 0) ? cachedR.imdb : catScore;
                var cVotes = cachedR
                    ? (cachedR.imdbVotes !== null && cachedR.imdbVotes !== undefined ? cachedR.imdbVotes : cachedR.tmdbVotes)
                    : catVotes;
                if (cVotes === null || cVotes === undefined) { cVotes = catVotes; }
                // Paint immediately with best known IMDb score (hidden if known votes < minVotes)
                if (cScore > 0) { paintPosterImdb(cScore, cVotes); }
                // Fetch missing IMDb score or missing vote count in the background (even when catScore is 0)
                var needImdb = !(cachedR && cachedR.imdb > 0);
                var needVotes = cVotes === null || cVotes === undefined;
                if (isImdbId && Stremio.hasVotesApi && Stremio.hasVotesApi() && (needImdb || needVotes)) {
                    Stremio.fetchPosterImdb(itemType, item.id, item.moviedb_id).then(function (r) {
                        if (!r) { return; }
                        var rv = r.imdbVotes !== null && r.imdbVotes !== undefined ? r.imdbVotes : (r.tmdbVotes !== null && r.tmdbVotes !== undefined ? r.tmdbVotes : catVotes);
                        var rs = r.imdb > 0 ? r.imdb : catScore;
                        if (rs > 0) { paintPosterImdb(rs, rv); }
                    }, function () {});
                }
            }(c, meta, kind));
        }
        if (kind === 'movie' || kind === 'series') { c.__onlongpress = function () { posterActions(meta, kind, c); }; }
        else if (youTubeList(meta.id)) { c.__onlongpress = function () { addYouTubeCatalog(meta); }; }   // (a channel / playlist: to your YouTube)
        else if (/^iptv:/.test(meta.id || '') && typeof EPG !== 'undefined') {   // an IPTV channel: what's on, and its schedule
            guideOnCard(c, meta.id);
            c.__onlongpress = function () { liveSchedule(meta, c); };
        }
        c.__onselect = function () {
            var t = titleType(meta.type || fallbackType);
            // Live TV catalogs (anything that isn't movies/series) skip the info page and
            // go straight to Play — auto-playing when there's a single source. YouTube videos
            // and channels (YouTubio's "YouTube", Stremio's "channel") are titles: their page
            // (a video plays from it at once, a channel lists its videos). So is anything that
            // is a movie or series itself, or has a title's id, whatever its catalog's type
            // (AIOMetadata's "anime" catalogs list movies and series: "mal:28851", a movie).
            var isTitle = t === 'movie' || t === 'series' || TITLE_ID.test(meta.id || '');
            if (fallbackType && fallbackType !== 'movie' && fallbackType !== 'series' && !isTitle && !/^(youtube|channel)$/i.test(fallbackType) && !/^(ytk|yt_id):/.test(meta.id || '')) {
                App.openLive(t, meta.id, meta, rowChannels(c));
            } else {
                App.openDetail(t, meta.id, meta);
            }
        };
        return c;
    }

    // ---- TV guide (js/epg.js) on IPTV channel cards ----
    // What's on now, under the channel's name, with how far along it is; drawn again when the
    // guide brings more (the cards still on a page; the most recent GUIDE_CARDS).
    var _guideCards = [], GUIDE_CARDS = 300;
    function pruneMemory() {
        _guideCards = _guideCards.filter(function (c) { return document.documentElement.contains(c); });
        if (_guideCards.length > GUIDE_CARDS) { _guideCards = _guideCards.slice(-GUIDE_CARDS); }
    }
    V.pruneMemory = pruneMemory;
    function guideOnCard(card, id) {
        drawGuide(card, id);
        _guideCards.push(card);
        if (_guideCards.length > GUIDE_CARDS) { _guideCards = _guideCards.slice(-GUIDE_CARDS); }
    }
    function drawGuide(card, id) {
        guideLogo(card, id);
        var g = EPG.now(id), old = card.querySelector('.card-epg');
        if (!g || !g.now) { if (old) { card.removeChild(old); } return; }
        var t = Date.now() / 1000, pct = Math.max(0, Math.min(100, Math.round((t - g.now.start) / (g.now.stop - g.now.start) * 100)));
        var box = old || U.el('div', 'card-epg');
        U.clear(box);
        box.appendChild(U.el('div', 'card-epg-t', g.now.title));
        var bar = U.el('div', 'card-epg-bar'), fill = U.el('i', 'card-epg-fill');
        fill.setAttribute('style', 'width: ' + pct + '%');
        bar.appendChild(fill);
        box.appendChild(bar);
        if (!old) { card.appendChild(box); }
    }
    // A channel card without a picture (no tvg-logo): its guide's logo, once it's known; the
    // name stays until it has loaded.
    function guideLogo(card, id) {
        var host = card.querySelector('.live-logo-stage') || card;
        var src = !card.__guideLogo && !card.querySelector('img.poster') && EPG.logo(id);
        if (!src) { return; }
        card.__guideLogo = true;
        var img = U.el('img', card.className.indexOf('iptv-live-card') !== -1 ? 'poster live-logo' : 'poster'), fb = host.querySelector('.fallback');
        img.style.visibility = 'hidden';
        img.onload = function () { img.style.visibility = ''; if (fb && fb.parentNode) { fb.parentNode.removeChild(fb); } };
        img.onerror = function () { if (img.parentNode) { img.parentNode.removeChild(img); } };
        host.insertBefore(img, host.firstChild);
        U.deferImage(img, U.cardImage(src, 'landscape'));
    }
    function redrawGuideCards() {
        _guideCards = _guideCards.filter(function (c) { return document.documentElement.contains(c); });
        _guideCards.forEach(function (c) { drawGuide(c, c.getAttribute('data-id')); });
    }
    if (typeof EPG !== 'undefined') {
        EPG.onChange(redrawGuideCards);
        // every minute: the cards' progress bars (and what's on, once it changed) along with the time
        setInterval(function () {
            if (!_guideCards.length || document.hidden || (typeof Player !== 'undefined' && Player.isActive())) { return; }
            redrawGuideCards();
        }, 60000);
    }
    // Hold OK on a channel card: ▶ Watch now, ★ Add to / Remove from favorites, and its schedule
    // from 2 hours ago to tomorrow (what's on now marked, and picked); OK on a program says
    // what it is. A channel without a guide: the first two.
    var _schedGen = 0;
    function liveSchedule(meta, card) {
        var gen = ++_schedGen;
        U.spinner(true);
        EPG.schedule(meta.id).then(null, function () { return []; }).then(function (list) {
            if (gen !== _schedGen) { return; }   // (held on another card since: its own)
            U.spinner(false);
            if (!document.documentElement.contains(card) || (typeof Player !== 'undefined' && Player.isActive())) { return; }   // (left meanwhile)
            var fav = IPTV.isFavorite(meta.id), t = Date.now() / 1000, at = 'play';
            var items = [['play', '▶  Şimdi izle'], ['fav', fav ? '★  Favorilerden çıkar' : '★  Favorilere ekle']];
            list.forEach(function (p, i) {
                var on = p.start <= t && t < p.stop;
                if (on) { at = 'p' + i; }
                items.push(['p' + i, (on ? '●  ' : '') + EPG.dayTime(p.start) + '   ' + p.title]);
            });
            pickList((meta.name || '') + (list.length ? '  ·  TV rehberi' : ''), items, at, function (v) {
                if (v === 'play') { card.__onselect(); return; }
                if (v === 'fav') {
                    IPTV.setFavorite(meta.id, !fav);
                    U.toast(fav ? 'Favorilerden çıkarıldı' : 'Favorilere eklendi: ★ Favoriler, IPTV sekmesinde ilk sırada', 3000);
                    refreshAddonRows('local:iptv');
                    return;
                }
                var p = list[+v.slice(1)];
                if (p) { U.toast(EPG.dayTime(p.start) + '–' + EPG.hhmm(p.stop) + '   ' + p.title + (p.desc ? ':  ' + p.desc : ''), 8000); }
            });
        });
    }

    // The channels of the row a live card sits in, for CH+/CH− while it plays.
    function rowChannels(card) {
        var sib = card.parentNode ? card.parentNode.children : [card], list = [], idx = 0;
        for (var i = 0; i < sib.length; i++) {
            if (!sib[i].__meta) { continue; }
            if (sib[i] === card) { idx = list.length; }
            list.push({ meta: sib[i].__meta, card: sib[i] });
        }
        return { list: list, idx: idx };
    }

    // Long-press on a movie / series poster: open it, add it to (or remove it from) Now
    // Playing, or mark it watched / unwatched (a series as a whole). The title's details
    // are fetched first (usually cached) so the choices match its current state.
    function posterActions(meta, type, card) {
        U.spinner(true);
        titleActions(meta, type).then(function (a) {
            U.spinner(false);
            pickList(a.name, a.items, null, a.run);
        });
    }
    // What a title's hold-OK menu offers, wherever it's held (a poster; the player's Cast & more,
    // in its own menu): -> Promise of { name, items: [[key, label]], run(key) } — Details, Add to
    // / Remove from Continue Watching, Mark watched / unwatched (a series: when its episodes load).
    function titleActions(meta, type) {
        return Stremio.getMeta(type, meta.id).then(null, function () { return null; }).then(function (full) {
            var m = Object.assign({ id: meta.id, type: type }, meta, full || {});
            var eps = (type === 'series') ? (m.videos || []) : null;
            var opts = [['details', 'Detaylar']];
            if (type === 'movie' || eps.length) {
                opts.push(['np', inNowPlaying(type, m.id) ? 'İzlemeye Devam Et listesinden çıkar' : 'İzlemeye Devam Et listesine ekle']);
            }
            var watched = (type === 'movie') ? Player.isWatched('movie', m.id) : (eps.length > 0 && eps.every(episodeWatched));
            if (type === 'movie' || eps.length) {
                opts.push(['watched', watched ? 'İzlenmedi olarak işaretle' : (type === 'series' ? 'Tüm diziyi izlendi olarak işaretle' : 'İzlendi olarak işaretle')]);
            }
            // Rate on Trakt (connected, a title with an IMDb id): yours shown once rated
            var canRate = typeof Trakt !== 'undefined' && Trakt.isConnected() && Trakt.rate && /^tt\d+$/.test(m.id);
            var mine = canRate ? Trakt.myRating(type, m.id) : null;
            if (canRate) { opts.push(['rate', mine ? 'Puanınız: ' + mine + ' · değiştir' : 'Trakt’ta puanla']); }
            return { name: m.name || m.title || '', items: opts, run: function (v) {
                if (v === 'details') { App.openDetail(type, m.id, meta); }
                else if (v === 'np') { toggleNowPlaying(type, m); }
                else if (v === 'watched') { setTitleWatched(type, m, !watched); }
                else if (v === 'rate') { rateOnTrakt(type, m.id, m.name || m.title || ''); }
            } };
        });
    }

    // 1 to 10, as Trakt words them; Remove rating when it has yours. kind: 'movie' | 'series' |
    // 'season' (id 'tt…:N').
    var TRAKT_RATINGS = ['Çok Kötü', 'Berbat', 'Kötü', 'Zayıf', 'İdare Eder', 'Orta', 'İyi', 'Harika', 'Muhteşem', 'Efsane!'];
    function rateOnTrakt(kind, id, name) {
        var mine = Trakt.myRating(kind, id), opts = [];
        for (var n = 10; n >= 1; n--) { opts.push(['' + n, n + ' · ' + TRAKT_RATINGS[n - 1]]); }
        if (mine) { opts.push(['0', 'Puanı kaldır']); }
        pickList('“' + name + '” için Trakt’ta puan ver', opts, mine ? '' + mine : null, function (v) {
            Trakt.rate(kind, id, +v);
            U.toast(+v ? 'Trakt’ta ' + v + ' puan verildi' : 'Trakt puanı kaldırıldı');
        });
    }
    V.rateOnTrakt = rateOnTrakt;
    // Watched / unwatched for a whole movie or series. Marking watched also drops it from
    // Continue Watching (a finished title leaves the row).
    function setTitleWatched(type, m, on) {
        if (type === 'movie') {
            Player.setWatched('movie', m.id, on);
            if (on) { Player.removeProgress('movie', m.id); }
        } else {
            Player.setWatchedMany('series', (m.videos || []).map(function (v) { return v.id; }), on);
            Player.setWatched('series', m.id, on);   // (the show itself: its cards' tick)
            if (on) { nowPlayingEntries('series', m.id).forEach(function (e) { Player.removeProgress(e.type, e.id); }); }
        }
        watchedTicks(m.id, on);
        markHomeDirty();
        U.toast(on ? 'İzlendi olarak işaretlendi' : 'İzlenmedi olarak işaretlendi');
    }
    // Every card of this title on screen, in every row (Home, Discover, Search): its ✓.
    function watchedTicks(id, on) {
        var cards = document.querySelectorAll('.card');
        for (var i = 0; i < cards.length; i++) {
            if (cards[i].getAttribute('data-id') !== id) { continue; }
            var badge = cards[i].querySelector('.card-watched');
            if (on && !badge) { cards[i].appendChild(U.el('div', 'card-watched', '✓')); }
            if (!on && badge) { cards[i].removeChild(badge); }
        }
    }

    // ----- Add to Continue Watching -----
    // Lists a title in Continue Watching without playing it:
    // a movie as itself, a series as its next-up episode (what Resume / Play would start).
    // It stays there until it's finished or removed.
    // (Trakt's Watching entries too — its paused titles, a show's next episode — when connected:
    // they're in Watching as much as StremioK's own are)
    function nowPlayingEntries(type, id) {
        var all = Player.continueList();
        if (typeof Trakt !== 'undefined' && Trakt.isConnected && Trakt.isConnected() && Trakt.continueList) { all = all.concat(Trakt.continueList()); }
        return all.filter(function (e) {
            return e.type === type && (e.id === id || e.parent === id || (type === 'series' && ('' + e.id).split(':')[0] === id));
        });
    }
    function inNowPlaying(type, id) { return nowPlayingEntries(type, id).length > 0; }
    function toggleNowPlaying(type, m) {
        var present = nowPlayingEntries(type, m.id);
        if (present.length) {
            present.forEach(function (e) {   // (Trakt's: hidden from Watching, as Watching's own Remove does)
                if (e._trakt) { if (Trakt.dismiss) { Trakt.dismiss(e.type, e.id); } } else { Player.removeProgress(e.type, e.id); }
            });
            U.toast('İzlemeye Devam Et listesinden çıkarıldı');
        } else if (type === 'movie') {
            Player.addToContinue({ id: m.id, type: 'movie', name: m.name || m.title, poster: m.poster, background: m.background, parent: m.id });
            U.toast('İzlemeye Devam Et listesine eklendi');
        } else {
            var v = nextUp(m).v;
            Player.addToContinue({ id: v.id, type: 'series', name: (m.name || '') + '  ' + epCode(v), poster: m.poster, background: m.background, parent: m.id });
            U.toast('İzlemeye Devam Et listesine eklendi');
        }
        markHomeDirty();
    }
    // The button's label, for a title page's meta (checked by the same id toggleNowPlaying
    // adds and removes by: the id the title's details came with, which can differ from the
    // one it was opened by, e.g. a TMDB id in Discover for an IMDb one).
    function nowPlayingLabel(type, id) { return inNowPlaying(type, id) ? '✓  İzlemeye Devam Et listesinde' : '+  İzlemeye Devam Et listesine ekle'; }

    // "Hold OK for more": shown while the focused item has a menu of its own behind a held OK
    // (a card, a season, an episode, a source, a file on the USB drive…), so those menus can
    // be found. In #app: hidden with it during playback.
    var _holdHint = null;
    Focus.onFocus(function (node) {
        if (!_holdHint) {
            var app = U.byId('app');
            if (!app) { return; }
            _holdHint = U.el('div', 'hidden', 'Daha fazlası için Tamam’a basılı tutun');
            _holdHint.id = 'hold-hint';
            app.appendChild(_holdHint);
        }
        _holdHint.className = (node && typeof node.__onlongpress === 'function') ? '' : 'hidden';
    });

    // Global live updater for the top-menu phone status chip across screens.
    if (typeof PhoneServer !== 'undefined' && PhoneServer.onChange) {
        PhoneServer.onChange(function () {
            var heads = document.querySelectorAll('.home-header');
            for (var hi = 0; hi < heads.length; hi++) {
                if (typeof heads[hi].__phoneUpdate === 'function') { heads[hi].__phoneUpdate(); }
            }
        });
    }

    // ----- published for the other parts (and js/views.js) -----
    V._current = _current;
    V.addonActions = addonActions;
    function showLangOnboarding(onDone) {
        if (!Stremio.LANGS) { return; }
        pickList(Stremio.t('langPick'), Stremio.LANGS.map(function (l) { return [l[0], l[1]]; }), Stremio.uiLang(), function (code) {
            Stremio.setUiLang(code);
            clearCatalogCache();
            if (onDone) { onDone(code); }
        });
    }
    V.showLangOnboarding = showLangOnboarding;
    V.buildTopMenu = buildTopMenu;
    V.closeModal = closeModal;
    V.confirm = confirm;
    V.qrModal = qrModal;
    V.phoneEntry = phoneEntry;
    V.header = header;
    V.isModalOpen = isModalOpen;
    V.nowPlayingLabel = nowPlayingLabel;
    V.inNowPlaying = inNowPlaying;
    V.onModalClose = onModalClose;
    V.pickList = pickList;
    V.pickMany = pickMany;
    V.playlistActions = playlistActions;
    V.posterCard = posterCard;
    V.posterActions = posterActions;
    V.titleActions = titleActions;
    V.scr = scr;
    V.showModal = showModal;
    V.toggleNowPlaying = toggleNowPlaying;
})(ViewParts);
