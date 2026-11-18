// Pure PP helpers, extracted for testability.
// This module must stay dependency-free (no discord/canvas/rosu requires)
// so it can be unit-tested with plain `node --test`.

function totalHits(stats) {
    const hits = (stats.great ?? 0) + (stats.ok ?? 0) + (stats.meh ?? 0) + (stats.miss ?? 0);
    return hits;
}

function calculateAccuracy(stats) {
    const total = totalHits(stats);
    if (total <= 0)
        return 0;
    const acc = (300 * (stats.great ?? 0) + 100 * (stats.ok ?? 0) + 50 * (stats.meh ?? 0)) / (300 * total);
    return acc * 100;
}

// Single source of truth for DT/NC/HT/DC clock rates,
// including custom speed_change from mod settings.
function getClockRate(mods_enabled) {
    if (!Array.isArray(mods_enabled))
        return 1;
    if (mods_enabled.some(m => m.acronym === "DT" || m.acronym === "NC"))
        return mods_enabled.find(m => m.acronym === "DT" || m.acronym === "NC").settings?.speed_change ?? 1.5;
    if (mods_enabled.some(m => m.acronym === "HT" || m.acronym === "DC"))
        return mods_enabled.find(m => m.acronym === "HT" || m.acronym === "DC").settings?.speed_change ?? 0.75;
    return 1;
}

function isLazerScore(score_raw) {
    return !!score_raw?.build_id;
}

// Full-count params for the actual play (used by rosu Performance).
// Slider/tick hits only reduce PP when missed, so pass through hit counts;
// rosu infers the maximums from the beatmap itself.
function buildPlayParams(score_raw, speed) {
    const params = {
        lazer: isLazerScore(score_raw),
        mods: score_raw.mods,
        n300: score_raw.statistics.great ?? 0,
        n100: score_raw.statistics.ok ?? 0,
        n50: score_raw.statistics.meh ?? 0,
        misses: score_raw.statistics.miss ?? 0,
        combo: score_raw.max_combo,
        clockRate: speed,
    };

    if (score_raw.statistics.large_tick_hit)
        params.largeTickHits = score_raw.statistics.large_tick_hit;
    if (score_raw.statistics.small_tick_hit)
        params.smallTickHits = score_raw.statistics.small_tick_hit;
    if (score_raw.statistics.slider_tail_hit)
        params.sliderEndHits = score_raw.statistics.slider_tail_hit;
    if (score_raw.legacy_total_score)
        params.legacyTotalScore = score_raw.legacy_total_score;

    return params;
}

// FC params: misses become 300s. Combo/ticks/legacy score are omitted so
// rosu assumes a perfect full combo instead of reusing the failed play's.
function buildFcParams(score_raw, speed) {
    return {
        lazer: isLazerScore(score_raw),
        mods: score_raw.mods,
        clockRate: speed,
        n300: (score_raw.statistics.great ?? 0) + (score_raw.statistics.miss ?? 0),
        n100: score_raw.statistics.ok ?? 0,
        n50: score_raw.statistics.meh ?? 0,
        misses: 0,
    };
}

// Accuracy if the same 100s/50s were kept but every miss became a 300 (FC).
function calculateFcAccuracy(statistics) {
    return calculateAccuracy({
        great: (statistics.great ?? 0) + (statistics.miss ?? 0),
        ok: statistics.ok ?? 0,
        meh: statistics.meh ?? 0,
    });
}

// Max combo from the API's maximum_statistics. Slider tails and ticks
// (large + small) each grant combo in lazer, so they must be counted.
function getMaxCombo(score) {
    const m = score?.maximum_statistics ?? {};
    return Number(
        (m.great ?? 0) +
        (m.large_tick_hit ?? 0) +
        (m.slider_tail_hit ?? 0) +
        (m.small_tick_hit ?? 0) +
        (m.legacy_combo_increase ?? 0) +
        (m.ignore_hit ?? 0)
    );
}

const ROSU_GAMEMODE_BY_SCORE_MODE = {
    osu: 'Osu',
    taiko: 'Taiko',
    fruits: 'Catch',
    mania: 'Mania',
};

// Pure mapping: score mode -> key of rosu.GameMode, or undefined when no
// conversion is needed (osu) or the mode is unknown.
function resolveRosuGameModeName(score_mode) {
    if (!score_mode || score_mode === 'osu')
        return undefined;
    return ROSU_GAMEMODE_BY_SCORE_MODE[score_mode];
}

// Convert a parsed rosu beatmap to the score's ruleset. `GameMode` is the
// `rosu.GameMode` enum (injected so this stays testable without rosu).
// Never throws: on failure the caller falls back to the unconverted map.
function convertRosuMapToMode(rosu_map, score_mode, GameMode, onError) {
    const modeName = resolveRosuGameModeName(score_mode);
    if (modeName === undefined)
        return false;
    const gameMode = GameMode ? GameMode[modeName] : undefined;
    if (gameMode === undefined)
        return false;
    try {
        rosu_map.convert(gameMode);
        return true;
    } catch (e) {
        if (typeof onError === 'function')
            onError(e);
        return false;
    }
}

module.exports = {
    totalHits,
    calculateAccuracy,
    getClockRate,
    isLazerScore,
    buildPlayParams,
    buildFcParams,
    calculateFcAccuracy,
    getMaxCombo,
    ROSU_GAMEMODE_BY_SCORE_MODE,
    resolveRosuGameModeName,
    convertRosuMapToMode,
};
