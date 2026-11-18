// PP calibration against REAL plays (not synthetic math).
//
// Fixtures come from actual replay files in this repo:
//   - test/scoring/doubletap/*/replay.osr  (+ result.json as accuracy ground truth)
//   - test/scoring/full-plays-by-score-id/*/replay.osr (real plays on real ranked maps)
//
// Counts/combos/mods below were read from those replays with node-osr and
// cross-checked by hand. Accuracy assertions compare against the replay
// ground truth; PP assertions pin current rosu-pp-js output so a dependency
// bump that silently shifts displayed PP fails loudly (update goldens then).
//
// Live check against official PP (needs API keys, so not automated here):
//   1. set ALWAYS_CALCULATE=1, restart the bot
//   2. run !recent / !top on a known score
//   3. compare the bot's pp with the same score on osu.ppy.sh
//   A diff > ~1% means the pinned rosu-pp-js no longer matches official PP.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

let rosu = null;
try {
    rosu = require('rosu-pp-js');
} catch {
    // Not installed (e.g. lint envs) — suites below skip, unit tests still run.
}
const SKIP = rosu ? false : 'rosu-pp-js not installed, skipping live-PP calibration';

const fs = require('fs');
const path = require('path');

const pp = require('../pp_utils.js');

function loadMap(rel) {
    const content = fs.readFileSync(path.join(__dirname, rel), 'utf8');
    return new rosu.Beatmap(content);
}

// comfy epsilon for golden values; invariants below are exact
function approx(actual, expected, epsilon = 0.01) {
    assert.ok(
        Math.abs(actual - expected) <= epsilon,
        `expected ${actual} to be within ${epsilon} of golden ${expected}`
    );
}

function calc(beatmapRel, score) {
    const speed = pp.getClockRate(score.mods);
    const map = loadMap(beatmapRel);
    const play = new rosu.Performance(pp.buildPlayParams(score, speed)).calculate(map);
    map.free();
    const map2 = loadMap(beatmapRel);
    const fc = new rosu.Performance(pp.buildFcParams(score, speed)).calculate(map2);
    map2.free();
    return { play, fc, acc: pp.calculateAccuracy(score.statistics) };
}

describe('calibration: real doubletap replays', { skip: SKIP }, () => {
    it('fc replay matches result.json accuracy, fc == play', () => {
        const score = {
            mods: [],
            max_combo: 10,
            statistics: { great: 5, ok: 2, meh: 3, miss: 0 },
        };
        const { play, fc, acc } = calc('scoring/doubletap/doubletap-fc/beatmap.osu', score);
        approx(acc, 61.66); // result.json ground truth (truncated)
        approx(play.pp, 0.071, 0.005);
        approx(fc.pp, play.pp, 1e-9);
        assert.ok(play.difficulty.stars > 0);
    });

    it('miss replay: play pp below fc pp, accuracy matches result.json', () => {
        const score = {
            mods: [],
            max_combo: 8,
            statistics: { great: 4, ok: 1, meh: 4, miss: 1 },
        };
        const { play, fc, acc } = calc('scoring/doubletap/doubletap-miss/beatmap.osu', score);
        assert.equal(acc, 50); // result.json ground truth, exact
        approx(play.pp, 0.017, 0.005);
        approx(fc.pp, 0.059, 0.005);
        assert.ok(fc.pp > play.pp, 'FC must be worth more than the miss play');
        approx(pp.calculateFcAccuracy(score.statistics), 60);
    });
});

describe('calibration: real plays on real ranked maps', { skip: SKIP }, () => {
    it('nomod SS', () => {
        const score = {
            mods: [],
            max_combo: 700,
            statistics: { great: 489, ok: 0, meh: 0, miss: 0 },
        };
        const { play, fc, acc } = calc('scoring/full-plays-by-score-id/1199074928/beatmap.osu', score);
        assert.equal(acc, 100);
        approx(play.pp, 126.76, 1.3);
        approx(fc.pp, play.pp, 1e-9);
        assert.ok(play.difficulty.stars > 3);
    });

    it('HDHR play', () => {
        const score = {
            mods: [{ acronym: 'HD' }, { acronym: 'HR' }],
            max_combo: 541,
            statistics: { great: 421, ok: 3, meh: 2, miss: 0 },
        };
        const { play, fc, acc } = calc('scoring/full-plays-by-score-id/1397068506/beatmap.osu', score);
        approx(acc, 99.14);
        approx(play.pp, 394.66, 4);
        approx(fc.pp, play.pp, 1e-9);
    });

    it('2-miss play gains pp on FC', () => {
        const score = {
            mods: [],
            max_combo: 1006,
            statistics: { great: 918, ok: 14, meh: 0, miss: 2 },
        };
        const { play, fc, acc } = calc('scoring/full-plays-by-score-id/5705325275/beatmap.osu', score);
        approx(acc, 98.79);
        approx(play.pp, 293.5, 3);
        approx(fc.pp, 341.0, 3.5);
        assert.ok(fc.pp > play.pp);
    });
});
