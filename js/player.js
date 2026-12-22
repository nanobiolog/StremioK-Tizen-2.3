/* Player: playback via Tizen AVPlay, with an HTML5 <video> fallback for desktop dev.
   Global namespace: Player
   The code lives in js/player-core.js, player-store.js, player-lang.js, player-quality.js,
   player-subs.js, player-audio.js and player-controls.js (loaded before this file, in that
   order); this file just assembles the public API. */
var Player = (function (P) {
    'use strict';
    function getRemoteState() {
        var S = P.S;
        if (!S || !S.active || !S.ctx) { return { active: false }; }
        var sub = P.getRemoteSubState ? P.getRemoteSubState() : { tracks: [] };
        var aud = P.getRemoteAudioState ? P.getRemoteAudioState() : { tracks: [] };
        var altSources = [];
        if (S.ctx.streams && S.ctx.streams.length > 1) {
            for (var i = 0; i < S.ctx.streams.length && altSources.length < 16; i++) {
                var st = S.ctx.streams[i];
                if (!st) { continue; }
                altSources.push({ idx: i, label: ('' + (st.label || st.name || ('Source ' + (i + 1)))).slice(0, 80) });
            }
        }
        return {
            active: true,
            title: '' + (S.ctx.name || ''),
            type: '' + (S.ctx.type || ''),
            id: '' + (S.ctx.id || ''),
            isLive: !!S.isLive,
            paused: P.isPaused ? !!P.isPaused() : false,
            position: Math.floor(S.cur || 0),
            duration: Math.floor(S.dur || 0),
            subDelay: sub.subDelay || 0,
            subOn: !!sub.subOn,
            subLabel: '' + (sub.subLabel || ''),
            resolvedImdbId: '' + (sub.resolvedImdbId || ''),
            subTracks: sub.tracks || [],
            audioTracks: aud.tracks || [],
            selectedAudio: aud.selectedIndex,
            altSources: altSources
        };
    }

    return {
        init: P.init, play: P.play, handleKey: P.handleKey, isActive: P.isActive,
        exit: P.exit, continueList: P.continueList, getResume: P.getResume, removeProgress: P.removeProgress,
        getSubCfg: P.getSubCfg, setSubCfg: P.setSubCfg, getAudioCfg: P.getAudioCfg, setAudioCfg: P.setAudioCfg,
        isWatched: P.isWatched, watchedState: P.watchedState, watchedAt: P.watchedAt, watchedSince: P.watchedSince, progressFor: P.progressFor,
        addToContinue: P.addToContinue, setWatched: P.setWatched, setWatchedMany: P.setWatchedMany, clearUnwatched: P.clearUnwatched,
        isPrivate: P.isPrivate, setPrivate: P.setPrivate, privateNow: P.privateNow, playerCfg: P.playerCfg, setPlayerCfg: P.setPlayerCfg, langName: P.langName, lang2: P.lang2, langKey: P.langKey,
        getRemoteState: getRemoteState,
        selectRemoteSub: P.selectRemoteSub,
        setRemoteSubDelay: P.setRemoteSubDelay,
        selectRemoteAudio: P.selectRemoteAudio,
        openSubsMenu: P.openSubsMenu,
        openAudioMenu: P.openAudioMenu,
        seekBy: P.seekBy,
        SUB_FONTS: P.SUB_FONTS, SUB_COLORS: P.SUB_COLORS, SUB_BGS: P.SUB_BGS, SUB_EDGES: P.SUB_EDGES, SUB_POSITIONS: P.SUB_POSITIONS
    };
})(PlayerParts);
