/* Player, part 3 of 7 — languages: the spellings a track language comes in, display names, and
   reading a track's details.
   Parts share one namespace, PlayerParts (P): see js/player-core.js. */
(function (P) {
    'use strict';

    // A track's details (the player's extra_info). Normally JSON; when it isn't (some
    // firmware), its "key": value pairs are read out of the text, so the language survives.
    function trackInfo(tr) {
        var info = tr && tr.extra_info;
        if (typeof info === 'string') {
            try { info = JSON.parse(info); } catch (e) {
                var out = Object.create(null), re = /["']?([A-Za-z_]+)["']?\s*[:=]\s*["']?([^"',}]*)/g, m;   // (no inherited names)
                while ((m = re.exec(info))) { out[m[1]] = m[2].trim(); }
                info = out;
            }
        }
        return (info && typeof info === 'object') ? info : {};
    }
    // Its language, under whichever name the player uses: audio usually "language",
    // subtitles "track_lang" (either can turn up on either, depending on the TV / file).
    function infoLang(info) {
        info = info || {};
        return '' + (info.language || info.track_lang || info.lang || info.language_code || info.languageCode || '');
    }
    function trackLang(tr) { return infoLang(trackInfo(tr)); }

    // Spellings a track's language can arrive in for each language code (audio tracks,
    // and subtitle addons, which don't all use OpenSubtitles' 3-letter codes):
    // ISO 639-2 (both B and T forms), ISO 639-1 (HLS uses it, e.g. "es-419"), and names.
    var LANG_ALIASES = {
        eng: ['eng', 'en', 'english'],
        spa: ['spa', 'spn', 'spl', 'es', 'esl', 'spanish', 'español', 'espanol', 'castellano', 'latino'],
        fre: ['fre', 'fra', 'fr', 'french', 'français', 'francais'],
        ger: ['ger', 'deu', 'de', 'german', 'deutsch'],
        ita: ['ita', 'it', 'italian', 'italiano'],
        por: ['por', 'pob', 'pt', 'portuguese', 'português', 'portugues'],
        dut: ['dut', 'nld', 'nl', 'dutch', 'nederlands'],
        rus: ['rus', 'ru', 'russian'],
        ara: ['ara', 'ar', 'arabic'],
        tur: ['tur', 'tr', 'turkish'],
        pol: ['pol', 'pl', 'polish', 'polski'],
        jpn: ['jpn', 'ja', 'japanese', '日本語'],
        kor: ['kor', 'ko', 'korean', '한국어'],
        chi: ['chi', 'zho', 'zh', 'cmn', 'chinese', 'mandarin', '中文'],
        hin: ['hin', 'hi', 'hindi'],
        swe: ['swe', 'sv', 'swedish', 'svenska'],
        nor: ['nor', 'nob', 'nno', 'nb', 'nn', 'norwegian', 'norsk'],
        dan: ['dan', 'da', 'danish', 'dansk'],
        fin: ['fin', 'fi', 'finnish', 'suomi'],
        gre: ['gre', 'ell', 'el', 'greek'],
        heb: ['heb', 'he', 'iw', 'hebrew'],
        hun: ['hun', 'hu', 'hungarian', 'magyar'],
        cze: ['cze', 'ces', 'cs', 'czech', 'čeština'],
        slo: ['slo', 'slk', 'sk', 'slovak'],
        slv: ['slv', 'sl', 'slovenian', 'slovene'],
        rum: ['rum', 'ron', 'ro', 'romanian', 'română'],
        ukr: ['ukr', 'uk', 'ukrainian'],
        tha: ['tha', 'th', 'thai'],
        vie: ['vie', 'vi', 'vietnamese'],
        ind: ['ind', 'id', 'indonesian'],
        may: ['may', 'msa', 'ms', 'malay'],
        fil: ['fil', 'tgl', 'tl', 'filipino', 'tagalog'],
        cat: ['cat', 'ca', 'catalan', 'català'],
        baq: ['baq', 'eus', 'eu', 'basque', 'euskara'],
        glg: ['glg', 'gl', 'galician', 'galego'],
        bul: ['bul', 'bg', 'bulgarian'],
        hrv: ['hrv', 'hr', 'croatian', 'hrvatski'],
        srp: ['srp', 'sr', 'serbian'],
        per: ['per', 'fas', 'fa', 'persian', 'farsi'],
        est: ['est', 'et', 'estonian'],
        lav: ['lav', 'lv', 'latvian'],
        lit: ['lit', 'lt', 'lithuanian'],
        ice: ['ice', 'isl', 'is', 'icelandic'],
        tam: ['tam', 'ta', 'tamil'],
        tel: ['tel', 'te', 'telugu'],
        ben: ['ben', 'bn', 'bengali']
    };
    function langMatches(pref, lang) {
        var names = LANG_ALIASES[pref] || [pref];
        // "es-419" -> ["es"], "Spanish (Latin America)" -> ["spanish", "latin", "america"]
        var words = ('' + (lang || '')).toLowerCase().split(/[^a-zà-ÿ]+/);
        for (var i = 0; i < words.length; i++) { if (words[i] && names.indexOf(words[i]) !== -1) { return true; } }
        return false;
    }

    // Display names for language codes (the aliases above, plus other common ones).
    var LANG_NAMES = { eng: 'İngilizce', spa: 'İspanyolca', fre: 'Fransızca', ger: 'Almanca', ita: 'İtalyanca', por: 'Portekizce',
        dut: 'Felemenkçe', rus: 'Rusça', ara: 'Arapça', tur: 'Türkçe', pol: 'Lehçe',
        jpn: 'Japonca', ja: 'Japonca', kor: 'Korece', ko: 'Korece', chi: 'Çince', zho: 'Çince', zh: 'Çince',
        hin: 'Hintçe', hi: 'Hintçe', swe: 'İsveççe', sv: 'İsveççe', nor: 'Norveççe', no: 'Norveççe', nob: 'Norveççe',
        dan: 'Danca', da: 'Danca', fin: 'Fince', fi: 'Fince', gre: 'Yunanca', ell: 'Yunanca', el: 'Yunanca',
        heb: 'İbranice', he: 'İbranice', hun: 'Macarca', hu: 'Macarca', cze: 'Çekçe', ces: 'Çekçe', cs: 'Çekçe',
        rum: 'Rumence', ron: 'Rumence', ro: 'Rumence', ukr: 'Ukraynaca', uk: 'Ukraynaca', tha: 'Tayca', th: 'Tayca',
        vie: 'Vietnamca', vi: 'Vietnamca', ind: 'Endonezce', id: 'Endonezce', cat: 'Katalanca', ca: 'Katalanca',
        bul: 'Bulgarca', bg: 'Bulgarca', hrv: 'Hırvatça', hr: 'Hırvatça', srp: 'Sırpça', sr: 'Sırpça',
        per: 'Farsça', fas: 'Farsça', fa: 'Farsça', slo: 'Slovakça', slv: 'Slovence', may: 'Malayca', fil: 'Filipince',
        baq: 'Baskça', glg: 'Galiçyaca', est: 'Estonca', lav: 'Letonca', lit: 'Litvanca', ice: 'İzlandaca',
        tam: 'Tamilce', tel: 'Telugu', ben: 'Bengalce', mul: 'Birden fazla dil', zxx: 'Dil yok',
        und: 'Bilinmeyen dil', '': 'Bilinmeyen dil' };
    function langName(lang) {
        var k = langKey(lang);
        if (LANG_NAMES[k]) { return LANG_NAMES[k]; }
        var raw = ('' + (lang || '')).trim();
        return raw ? raw.charAt(0).toUpperCase() + raw.slice(1) : 'Bilinmeyen dil';
    }
    // Order for language groups: current choice, then the preferred languages, then by name.
    function langRank(k, prefs) {
        var i = prefs.indexOf(k);
        return i === -1 ? prefs.length : i;
    }

    // A track language in comparable form: the language code when a known spelling
    // ("es-419", "Spanish") is recognized, else the raw lowercased text.
    function langKey(lang) {
        for (var k in LANG_ALIASES) {
            if (Object.prototype.hasOwnProperty.call(LANG_ALIASES, k) && langMatches(k, lang)) { return k; }
        }
        return ('' + (lang || '')).toLowerCase().trim();
    }

    // ----- for the other parts (and js/player.js) -----
    P.trackInfo = trackInfo; P.infoLang = infoLang; P.trackLang = trackLang; P.langMatches = langMatches;
    P.langName = langName; P.langRank = langRank; P.langKey = langKey;
    // A language code's two-letter form (ISO 639-1: "spa" -> "es"), or '' (TMDB asks by it).
    P.lang2 = function (key) { var a = LANG_ALIASES[key] || []; for (var i = 0; i < a.length; i++) { if (/^[a-z]{2}$/.test(a[i])) { return a[i]; } } return ''; };
})(PlayerParts);
