// PP helper regression tests. Run with: npm test  (node --test test/*.test.js)
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const pp = require('../pp_utils.js');

function approx(actual, expected, epsilon = 1e-9) {
    assert.ok(
        Math.abs(actual - expected) <= epsilon,
        `expected ${actual} to be within ${epsilon} of ${expected}`
    );
}

describe('getClockRate', () => {
    it('returns 1 for nomod / empty / invalid input', () => {
        assert.equal(pp.getClockRate([]), 1);
        assert.equal(pp.getClockRate([{ acronym: 'HD' }, { acronym: 'HR' }]), 1);
        assert.equal(pp.getClockRate(undefined), 1);
        assert.equal(pp.getClockRate(null), 1);
        assert.equal(pp.getClockRate('DT'), 1);
    });

    it('applies default DT/NC/HT/DC rates', () => {
        assert.equal(pp.getClockRate([{ acronym: 'DT' }]), 1.5);
        assert.equal(pp.getClockRate([{ acronym: 'NC' }]), 1.5);
        assert.equal(pp.getClockRate([{ acronym: 'HT' }]), 0.75);
        assert.equal(pp.getClockRate([{ acronym: 'DC' }]), 0.75);
    });

    it('honours custom speed_change settings', () => {
        assert.equal(pp.getClockRate([{ acronym: 'DT', settings: { speed_change: 1.2 } }]), 1.2);
        assert.equal(pp.getClockRate([{ acronym: 'NC', settings: { speed_change: 1.33 } }]), 1.33);
        assert.equal(pp.getClockRate([{ acronym: 'HT', settings: { speed_change: 0.9 } }]), 0.9);
    });

    it('prefers DT/NC over HT/DC when both present', () => {
        assert.equal(pp.getClockRate([{ acronym: 'DT' }, { acronym: 'HT' }]), 1.5);
    });
});

describe('n300 precedence regression (tops/pins/firsts bug)', () => {
    // Old code: Number(top.statistics.great ?? 0 + top.statistics.miss ?? 0)
    // evaluated as `great ?? (0 + miss) ?? 0`, silently dropping misses.
    it('counts misses as 300s for FC params', () => {
        const score = {
            mods: [{ acronym: 'HD' }],
            statistics: { great: 1000, ok: 20, meh: 0, miss: 5 },
            max_combo: 1200,
        };
        const buggy = Number(score.statistics.great ?? 0 + score.statistics.miss ?? 0);
        assert.equal(buggy, 1000, 'documents the old buggy evaluation');

        const fixed = pp.buildFcParams(score, 1);
        assert.equal(fixed.n300, 1005);
        assert.equal(fixed.misses, 0);
        assert.equal(fixed.n100, 20);
        assert.equal(fixed.n50, 0);
    });

    it('handles missing statistics fields as zero', () => {
        const fixed = pp.buildFcParams({ mods: [], statistics: {} }, 1);
        assert.equal(fixed.n300, 0);
        assert.equal(fixed.misses, 0);
    });
});

describe('buildPlayParams', () => {
    const base = {
        build_id: 123,
        mods: [{ acronym: 'DT' }],
        statistics: { great: 900, ok: 30, meh: 2, miss: 8 },
        max_combo: 1100,
        legacy_total_score: 987654,
    };

    it('passes through counts, combo, lazer, clock rate and score', () => {
        const params = pp.buildPlayParams(base, 1.5);
        assert.equal(params.lazer, true);
        assert.equal(params.n300, 900);
        assert.equal(params.n100, 30);
        assert.equal(params.n50, 2);
        assert.equal(params.misses, 8);
        assert.equal(params.combo, 1100);
        assert.equal(params.clockRate, 1.5);
        assert.equal(params.legacyTotalScore, 987654);
        assert.equal(params.mods, base.mods);
    });

    it('marks stable scores as non-lazer', () => {
        const params = pp.buildPlayParams({ ...base, build_id: null }, 1);
        assert.equal(params.lazer, false);
        const missing = pp.buildPlayParams({ ...base, build_id: undefined }, 1);
        assert.equal(missing.lazer, false);
    });

    it('passes slider/tick hits only when present (lazer slider math)', () => {
        const without = pp.buildPlayParams(base, 1);
        assert.ok(!('largeTickHits' in without));
        assert.ok(!('smallTickHits' in without));
        assert.ok(!('sliderEndHits' in without));

        const withTicks = pp.buildPlayParams({
            ...base,
            statistics: {
                ...base.statistics,
                large_tick_hit: 120, small_tick_hit: 300, slider_tail_hit: 200,
            },
        }, 1);
        assert.equal(withTicks.largeTickHits, 120);
        assert.equal(withTicks.smallTickHits, 300);
        assert.equal(withTicks.sliderEndHits, 200);
    });

    it('omits legacyTotalScore when absent', () => {
        const { legacy_total_score, ...rest } = base;
        const params = pp.buildPlayParams(rest, 1);
        assert.ok(!('legacyTotalScore' in params));
    });
});

describe('buildFcParams consistency with play params', () => {
    it('shares mods/clockRate/lazer and upgrades misses to 300s', () => {
        const score = {
            build_id: 7,
            mods: [{ acronym: 'HR' }],
            statistics: { great: 500, ok: 10, meh: 1, miss: 3 },
            max_combo: 600,
        };
        const play = pp.buildPlayParams(score, 1);
        const fc = pp.buildFcParams(score, 1);
        assert.equal(fc.mods, play.mods);
        assert.equal(fc.clockRate, play.clockRate);
        assert.equal(fc.lazer, play.lazer);
        assert.equal(fc.n300, play.n300 + play.misses);
        assert.equal(fc.n100, play.n100);
        assert.equal(fc.n50, play.n50);
        assert.equal(fc.misses, 0);
        assert.ok(!('combo' in fc), 'FC combo must default to full in rosu');
        assert.ok(!('legacyTotalScore' in fc));
    });
});

describe('accuracy', () => {
    it('scores SS as 100%', () => {
        approx(pp.calculateAccuracy({ great: 1000, ok: 0, meh: 0, miss: 0 }), 100);
    });

    it('returns 0 instead of NaN for empty statistics', () => {
        assert.equal(pp.calculateAccuracy({}), 0);
        assert.equal(pp.calculateAccuracy({ great: 0, ok: 0, meh: 0, miss: 0 }), 0);
    });

    it('computes the textbook stable formula', () => {
        // (300*1000 + 100*20) / (300*1020) * 100
        approx(pp.calculateAccuracy({ great: 1000, ok: 20, meh: 0, miss: 0 }), 98.6928104575, 1e-6);
    });

    it('treats misses as 300s for FC accuracy', () => {
        // (300*1005 + 100*20) / (300*1025) * 100
        approx(
            pp.calculateFcAccuracy({ great: 1000, ok: 20, meh: 0, miss: 5 }),
            98.6991869919,
            1e-6
        );
        approx(
            pp.calculateFcAccuracy({ great: 1000, ok: 20, meh: 0, miss: 0 }),
            pp.calculateAccuracy({ great: 1000, ok: 20, meh: 0, miss: 0 })
        );
    });
});

describe('getMaxCombo (slider-aware)', () => {
    it('counts slider tails and small ticks, not just heads', () => {
        assert.equal(
            pp.getMaxCombo({
                maximum_statistics: {
                    great: 1000,
                    large_tick_hit: 100,
                    slider_tail_hit: 150,
                    small_tick_hit: 200,
                    legacy_combo_increase: 0,
                    ignore_hit: 5,
                },
            }),
            1455
        );
    });

    it('stays compatible with old stable payloads', () => {
        assert.equal(
            pp.getMaxCombo({ maximum_statistics: { great: 500 } }),
            500
        );
        assert.equal(pp.getMaxCombo({}), 0);
        assert.equal(pp.getMaxCombo(null), 0);
    });
});

describe('ruleset conversion mapping', () => {
    it('maps score modes to rosu GameMode names', () => {
        assert.equal(pp.resolveRosuGameModeName('osu'), undefined);
        assert.equal(pp.resolveRosuGameModeName(undefined), undefined);
        assert.equal(pp.resolveRosuGameModeName('taiko'), 'Taiko');
        assert.equal(pp.resolveRosuGameModeName('fruits'), 'Catch');
        assert.equal(pp.resolveRosuGameModeName('mania'), 'Mania');
        assert.equal(pp.resolveRosuGameModeName('unknown'), undefined);
    });

    it('converts non-osu maps and never throws', () => {
        const GameMode = { Taiko: 1, Catch: 2, Mania: 3, Osu: 0 };
        let convertedWith = null;
        const map = { convert: (m) => { convertedWith = m; } };

        assert.equal(pp.convertRosuMapToMode(map, 'taiko', GameMode), true);
        assert.equal(convertedWith, 1);

        assert.equal(pp.convertRosuMapToMode(map, 'osu', GameMode), false);
        assert.equal(pp.convertRosuMapToMode(map, 'fruits', undefined), false);

        const failing = { convert: () => { throw new Error('nope'); } };
        let logged = null;
        assert.equal(
            pp.convertRosuMapToMode(failing, 'mania', GameMode, (e) => { logged = e.message; }),
            false
        );
        assert.equal(logged, 'nope');
    });
});
