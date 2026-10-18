// test/pp-parity.js — harness de paridad y consistencia (spec pp-rework-sync, tarea 4.2).
//
// Contrato de batch (design.md, "Dominio: validacion -> test/pp-parity.js"):
// - Trigger: manual, `node test/pp-parity.js` desde la raiz del repo. Read-only e
//   idempotente (la seccion de paridad descarga beatmaps a la cache del bot igual
//   que hace este: helper.downloadBeatmap + lectura desde config.osu_cache_path).
// - Input de paridad: test/pp-parity-corpus.json (tarea 4.1, NO lo crea este
//   harness) — array de entradas:
//       { beatmap_id, mods, statistics, max_combo, build_id,
//         expected: { pp, pp_fc, acc_fc, stars } }
//   `mods` y `statistics` con las claves de la API v2 (acronym/settings;
//   great/ok/meh/miss/large_tick_hit/small_tick_hit/slider_tail_hit). `build_id`
//   null/ausente = score estable, numero = score lazer. Campo opcional aceptado
//   y transmitido tal cual: `legacy_total_score` (necesario para la paridad de
//   plays estables, que alimenta la estimacion de slider-breaks del sistema
//   oct-2025 via legacyTotalScore; ver CONCERNES del harness en el reporte).
// - Output: tabla por consola (pass/fail + diff por caso) y exit code != 0 si
//   algo falla. Sera el gate de regresion del futuro bump a rosu-pp-js 5.x.
//
// TOLERANCIA Y PROCEDIMIENTO (paridad):
// - El bot muestra pp, pp_fc, acc_fc y stars con 2 decimales (osu.js
//   format_embed y los bloques de tops/pins/firsts usan `.toFixed(2)` para los
//   cuatro valores). Un caso de paridad PASA cuando el valor calculado y el
//   esperado coinciden redondeados a 2 decimales (igualdad del valor mostrado;
//   el diff crudo se imprime para diagnostico). Esta es la derivacion de
//   "dentro de la precision mostrada" (requirements.md 1.2).
// - Cada entrada del corpus se calcula con calculatePlay sobre el beatmap real
//   descargado como hace el bot; los cuatro valores (pp, pp_fc, acc_fc, stars)
//   se comparan por separado.
//
// NOTA DE PODER DE DETECCION (verificado por mutacion del motor): rosu-pp-js
// 4.0.1 completa con 300s los recuentos que no suman el total de objetos del
// mapa, de modo que un pliegue FC erroneo (p. ej. descartar los misses, el
// defecto historico de tops/pins/firsts) NO cambia el pp_fc que devuelve la
// libreria — pero si cambia el recuento FC y el acc_fc que el motor deriva y
// el bot muestra. Por eso la bateria de pliegue afirma el invariante del
// recuento (contra el total de objetos contado del .osu) y la formula de
// acc_fc, que son los que detectan esa clase de defecto (demostrado: la
// mutacion `n300_fc = n300` produce 3 FAILs y exit != 0).
//
// DEGRADACION (entorno local sin corpus/credenciales):
// - Si test/pp-parity-corpus.json NO existe -> la paridad se OMITE con nota
//   explicita (no es fallo) y la bateria de consistencia del motor corre
//   completa: casos de motor puro, sin credenciales, sin red y sin stubs
//   (pp-calc.js es puro sobre rosu-pp-js WASM; fixtures .osu reales commiteadas
//   en test/scoring/full-plays-by-score-id/).
// - Si el corpus existe pero config.json no carga o no tiene credenciales no
//   vacias (config.credentials sin ningun valor) -> paridad OMITIDA con nota.
// - Si el corpus existe y el config es valido -> la paridad CORRE: cualquier
//   valor fuera de tolerancia, entrada malformada o beatmap no descargable es
//   un FAIL y el exit code es != 0 (sin workarounds silenciosos).
//
// Requisitos cubiertos (numeracion de origen en requirements.md): 1.2 (paridad
// contra referencia de la etapa), 2.1 (consistencia de rutas), 3.3 (estadistica
// ausente -> 0), 3.1/3.2 (pliegue de misses y acc_fc del mismo recuento), 5.3
// (calculadora == pipeline con los mismos datos), mas casos de motor del design
// (criterio build_id 4.1-4.3, modsClockRate 2.2, bucle get_pp 5.2).

const fs = require('fs');
const path = require('path');
const ppCalc = require('../pp-calc.js');
const rosu = require('rosu-pp-js');

const CORPUS_PATH = path.join(__dirname, 'pp-parity-corpus.json');
const FIXTURE_DIR = path.join(__dirname, 'scoring', 'full-plays-by-score-id');

// Tolerancia para igualdades que recorren el mismo codigo del motor (misma
// llamada WASM con los mismos args): determinista, basta un epsilon simbolico.
const TOL_SAME_PATH = 1e-9;

// ---------------------------------------------------------------------------
// Maquinaria de casos: filas {suite, name, pass, expected, actual, diff} que se
// imprimen como tabla pass/fail con diff y deciden el exit code.
// ---------------------------------------------------------------------------

const rows = [];
let passed = 0;
let failed = 0;

function repr(value) {
    if(typeof value === 'number')
        return Number.isFinite(value) ? String(+(value.toFixed(6))) : String(value);
    if(typeof value === 'boolean')
        return String(value);
    return String(value);
}

function diffRepr(actual, expected) {
    if(typeof actual === 'number' && typeof expected === 'number'
        && Number.isFinite(actual) && Number.isFinite(expected)) {
        const d = actual - expected;
        return (d >= 0 ? '+' : '') + +(d.toFixed(6));
    }
    return '';
}

function addResult(suite, name, pass, expected, actual) {
    if(pass) passed++; else failed++;
    rows.push({ suite, name, pass, expected: repr(expected), actual: repr(actual), diff: diffRepr(actual, expected) });
}

// Igualdad numerica con tolerancia (bateria de consistencia).
function checkClose(suite, name, actual, expected, tol) {
    addResult(suite, name, Number.isFinite(actual) && Math.abs(actual - expected) <= tol, expected, actual);
}

// Igualdad estricta de valor (flags, recuentos, presencia de claves).
function checkEqual(suite, name, actual, expected) {
    addResult(suite, name, actual === expected, expected, actual);
}

// Condicion booleana con representacion explicita de lo esperado vs lo visto.
function checkBool(suite, name, condition, expectedRepr, actualRepr) {
    addResult(suite, name, !!condition, expectedRepr, actualRepr);
}

// Comparador de paridad: coincide dentro de la precision mostrada por el bot
// (2 decimales — ver cabecera). El diff crudo queda en la tabla.
function checkDisplayed(suite, name, actual, expected) {
    addResult(suite, name,
        Number.isFinite(actual) && Math.round(actual * 100) === Math.round(expected * 100),
        expected, actual);
}

function pad(text, width) {
    const s = String(text);
    return s.length >= width ? s : s + ' '.repeat(width - s.length);
}

function printTable() {
    let currentSuite = null;
    for(const r of rows) {
        if(r.suite !== currentSuite) {
            currentSuite = r.suite;
            console.log('\n== ' + r.suite + ' ==');
        }
        const line = pad(r.pass ? 'PASS' : 'FAIL', 5)
            + pad(r.name, 88)
            + pad('exp=' + r.expected, 22)
            + pad('act=' + r.actual, 30)
            + 'diff=' + r.diff;
        console.log(line);
    }
}

// ---------------------------------------------------------------------------
// Fixtures: .osu reales commiteadas. Se parsea el numero total de objetos y de
// sliders directamente del archivo (fuente independiente del motor) para poder
// verificar el invariante "recuento FC = total de objetos del mapa con mods".
// ---------------------------------------------------------------------------

function parseOsuMeta(content) {
    let inHitObjects = false;
    let objects = 0, sliders = 0;
    for(const raw of content.split(/\r?\n/)) {
        const line = raw.trim();
        if(line === '[HitObjects]') { inHitObjects = true; continue; }
        if(line.startsWith('[') && line.endsWith(']')) { inHitObjects = false; continue; }
        if(inHitObjects && line.length > 0) {
            objects++;
            const type = Number(line.split(',')[3]);
            if(type & 2) sliders++;
        }
    }
    return { objects, sliders };
}

function loadFixture(id) {
    const file = path.join(FIXTURE_DIR, id, 'beatmap.osu');
    const content = fs.readFileSync(file, 'utf8');
    return { id, content, meta: parseOsuMeta(content) };
}

// ---------------------------------------------------------------------------
// Perfiles de score sinteticos plausibles sobre las fixtures (bateria de
// consistencia: sin valores externos, solo invariantes del motor).
// ---------------------------------------------------------------------------

// P1: play estable con DT y misses (el caso slider-breaks del sistema oct-2025),
// con legacy_total_score y combo parcial. Recuento completo: suma = objetos.
function profileStableDtMisses(fixture) {
    const N = fixture.meta.objects;
    const miss = 14, ok = 46, meh = 11;
    return {
        label: 'estable DT con misses',
        score: {
            mods: [{ acronym: 'DT' }],
            statistics: { great: N - miss - ok - meh, ok: ok, meh: meh, miss: miss },
            max_combo: 621,
            legacy_total_score: 8421357,
            build_id: null
        }
    };
}

// P2: play lazer full combo con ticks de judgement (build_id presente). Lleva
// legacy_total_score para verificar que el motor lo descarta en scores lazer.
function profileLazerWithTicks(fixture) {
    const N = fixture.meta.objects;
    const sliders = fixture.meta.sliders;
    const ok = 23, meh = 5;
    return {
        label: 'lazer con ticks',
        score: {
            mods: [],
            statistics: {
                great: N - ok - meh, ok: ok, meh: meh, miss: 0,
                large_tick_hit: sliders * 2, small_tick_hit: Math.floor(sliders / 2),
                slider_tail_hit: sliders
            },
            max_combo: null,
            legacy_total_score: 55555,
            build_id: 20250915
        }
    };
}

// P3: play estable nomod casi SS, sin misses, con legacy_total_score.
function profileStableNomodClean(fixture) {
    const N = fixture.meta.objects;
    const ok = 8;
    return {
        label: 'estable nomod sin misses',
        score: {
            mods: [],
            statistics: { great: N - ok, ok: ok, meh: 0, miss: 0 },
            max_combo: 1190,
            legacy_total_score: 9821743,
            build_id: null
        }
    };
}

// Precision std (misma formula que el motor documenta para acc_fc).
function stdAccuracy(n300, n100, n50) {
    const total = n300 + n100 + n50;
    if(total === 0) return 100;
    return (300 * n300 + 100 * n100 + 50 * n50) / (300 * total) * 100;
}

// Params "de calculadora" equivalentes a una play, construidos de forma
// independiente del motor (lo que ;rosu recibiria de los datos de la play):
// la via publica calculatePerformance debe replicar calculatePlay (5.3).
function calculatorEquivalentParams(score) {
    const lazer = Boolean(score.build_id);
    const params = {
        lazer: lazer,
        mods: score.mods,
        n300: score.statistics.great ?? 0,
        n100: score.statistics.ok ?? 0,
        n50: score.statistics.meh ?? 0,
        misses: score.statistics.miss ?? 0,
        clockRate: ppCalc.modsClockRate(score.mods)
    };
    if(score.max_combo != null)
        params.combo = score.max_combo;
    if(!lazer && score.legacy_total_score != null)
        params.legacyTotalScore = score.legacy_total_score;
    if(score.statistics.large_tick_hit != null)
        params.largeTickHits = score.statistics.large_tick_hit;
    if(score.statistics.small_tick_hit != null)
        params.smallTickHits = score.statistics.small_tick_hit;
    if(score.statistics.slider_tail_hit != null)
        params.sliderEndHits = score.statistics.slider_tail_hit;
    return params;
}

// Params plegados de la proyeccion FC, construidos de forma independiente:
// n300_fc = great + miss, sin misses, sin combo, ticks tal cual, sin legacy.
function foldedEquivalentParams(score) {
    const params = calculatorEquivalentParams(score);
    params.n300 = (score.statistics.great ?? 0) + (score.statistics.miss ?? 0);
    params.misses = 0;
    delete params.combo;
    delete params.legacyTotalScore;
    return params;
}

// ---------------------------------------------------------------------------
// Bateria de consistencia (motor puro: fixtures + pp-calc, sin red, sin config,
// sin credenciales, sin stubs).
// ---------------------------------------------------------------------------

function runClockRateBattery() {
    const suite = 'consistencia/clock-rate [2.2]';
    checkClose(suite, 'sin mods -> 1', ppCalc.modsClockRate([]), 1, TOL_SAME_PATH);
    checkClose(suite, 'DT sin settings -> 1.5', ppCalc.modsClockRate([{ acronym: 'DT' }]), 1.5, TOL_SAME_PATH);
    checkClose(suite, 'NC sin settings -> 1.5', ppCalc.modsClockRate([{ acronym: 'NC' }]), 1.5, TOL_SAME_PATH);
    checkClose(suite, 'HT sin settings -> 0.75', ppCalc.modsClockRate([{ acronym: 'HT' }]), 0.75, TOL_SAME_PATH);
    checkClose(suite, 'DC sin settings -> 0.75', ppCalc.modsClockRate([{ acronym: 'DC' }]), 0.75, TOL_SAME_PATH);
    checkClose(suite, 'DT con settings.speed_change 1.25 -> 1.25',
        ppCalc.modsClockRate([{ acronym: 'DT', settings: { speed_change: 1.25 } }]), 1.25, TOL_SAME_PATH);
    checkClose(suite, 'NC con settings.speed_change 1.4 -> 1.4',
        ppCalc.modsClockRate([{ acronym: 'NC', settings: { speed_change: 1.4 } }]), 1.4, TOL_SAME_PATH);
    checkClose(suite, 'HT con settings.speed_change 0.9 -> 0.9',
        ppCalc.modsClockRate([{ acronym: 'HT', settings: { speed_change: 0.9 } }]), 0.9, TOL_SAME_PATH);
    checkClose(suite, 'DC con settings.speed_change 0.6 -> 0.6',
        ppCalc.modsClockRate([{ acronym: 'DC', settings: { speed_change: 0.6 } }]), 0.6, TOL_SAME_PATH);
    checkClose(suite, 'HT y DT juntos -> DT gana (1.5)',
        ppCalc.modsClockRate([{ acronym: 'HT' }, { acronym: 'DT' }]), 1.5, TOL_SAME_PATH);
    checkClose(suite, 'mods sin velocidad (HR, HD) -> 1',
        ppCalc.modsClockRate([{ acronym: 'HR' }, { acronym: 'HD' }]), 1, TOL_SAME_PATH);
}

function runBuildIdBattery(profiles) {
    const suite = 'consistencia/build_id-lazer-stable [4.1-4.3]';

    const stable = profiles.P1;
    const stableParams = ppCalc.buildPlayParams(stable.score);
    checkEqual(suite, 'score sin build_id -> isLazerScore false', ppCalc.isLazerScore(stable.score), false);
    checkEqual(suite, 'score sin build_id -> params.lazer false', stableParams.lazer, false);
    checkEqual(suite, 'score estable con legacy_total_score -> legacyTotalScore transmitido',
        stableParams.legacyTotalScore, stable.score.legacy_total_score);
    checkBool(suite, 'score estable sin ticks en statistics -> sin claves de ticks',
        !('largeTickHits' in stableParams) && !('smallTickHits' in stableParams) && !('sliderEndHits' in stableParams),
        'sin claves', 'largeTickHits=' + ('largeTickHits' in stableParams) + ' smallTickHits=' + ('smallTickHits' in stableParams) + ' sliderEndHits=' + ('sliderEndHits' in stableParams));
    checkEqual(suite, 'lazer siempre explicito (boolean) en score estable', typeof stableParams.lazer, 'boolean');

    const lazer = profiles.P2;
    const lazerParams = ppCalc.buildPlayParams(lazer.score);
    checkEqual(suite, 'score con build_id -> isLazerScore true', ppCalc.isLazerScore(lazer.score), true);
    checkEqual(suite, 'score con build_id -> params.lazer true', lazerParams.lazer, true);
    checkEqual(suite, 'ticks large_tick_hit -> largeTickHits', lazerParams.largeTickHits, lazer.score.statistics.large_tick_hit);
    checkEqual(suite, 'ticks small_tick_hit -> smallTickHits', lazerParams.smallTickHits, lazer.score.statistics.small_tick_hit);
    checkEqual(suite, 'ticks slider_tail_hit -> sliderEndHits', lazerParams.sliderEndHits, lazer.score.statistics.slider_tail_hit);
    checkBool(suite, 'score lazer con legacy_total_score -> legacyTotalScore descartado',
        !('legacyTotalScore' in lazerParams), 'sin legacyTotalScore', 'legacyTotalScore=' + lazerParams.legacyTotalScore);
    checkEqual(suite, 'lazer siempre explicito (boolean) en score lazer', typeof lazerParams.lazer, 'boolean');

    const clean = profiles.P3;
    const cleanParams = ppCalc.buildPlayParams(clean.score);
    checkEqual(suite, 'score estable sin misses -> params.misses 0', cleanParams.misses, 0);
    checkEqual(suite, 'combo transmitido tal cual', cleanParams.combo, clean.score.max_combo);
}

function runDefaultsBattery(map) {
    const suite = 'consistencia/defaults-estadistica-ausente [3.3]';

    const partial = { mods: [], statistics: { great: 400 }, max_combo: 500 };
    const partialParams = ppCalc.buildPlayParams(partial);
    checkEqual(suite, 'statistics sin ok -> n100 = 0', partialParams.n100, 0);
    checkEqual(suite, 'statistics sin meh -> n50 = 0', partialParams.n50, 0);
    checkEqual(suite, 'statistics sin miss -> misses = 0', partialParams.misses, 0);
    const partialResult = ppCalc.calculatePlay(map, partial);
    checkBool(suite, 'calculo completo sin fallo con estadisticas parciales',
        Number.isFinite(partialResult.pp) && Number.isFinite(partialResult.pp_fc)
        && Number.isFinite(partialResult.acc_fc) && Number.isFinite(partialResult.stars),
        'valores finitos',
        'pp=' + partialResult.pp.toFixed(2) + ' pp_fc=' + partialResult.pp_fc.toFixed(2)
            + ' acc_fc=' + partialResult.acc_fc.toFixed(2) + ' stars=' + partialResult.stars.toFixed(2));
    checkClose(suite, 'solo 300s -> acc_fc 100', partialResult.acc_fc, 100, TOL_SAME_PATH);

    const empty = { mods: [], statistics: {} };
    const emptyParams = ppCalc.buildPlayParams(empty);
    checkEqual(suite, 'statistics vacio -> todos los recuentos 0',
        emptyParams.n300 + emptyParams.n100 + emptyParams.n50 + emptyParams.misses, 0);
    let emptyResult = null;
    let threw = null;
    try { emptyResult = ppCalc.calculatePlay(map, empty); } catch(err) { threw = err; }
    checkBool(suite, 'statistics vacio -> calculatePlay no lanza', threw === null, 'sin excepcion', String(threw && threw.message));
    if(emptyResult) {
        checkBool(suite, 'statistics vacio -> resultado finito',
            Number.isFinite(emptyResult.pp) && Number.isFinite(emptyResult.pp_fc)
            && Number.isFinite(emptyResult.acc_fc) && Number.isFinite(emptyResult.stars),
            'valores finitos',
            'pp=' + emptyResult.pp.toFixed(2) + ' pp_fc=' + emptyResult.pp_fc.toFixed(2)
                + ' acc_fc=' + emptyResult.acc_fc.toFixed(2) + ' stars=' + emptyResult.stars.toFixed(2));
        checkBool(suite, 'statistics vacio -> acc_fc se mantiene en [0, 100]',
            emptyResult.acc_fc >= 0 && emptyResult.acc_fc <= 100, '0..100', emptyResult.acc_fc.toFixed(2));
    }
}

function runFoldBattery(map, fixture, profile) {
    const suite = 'consistencia/pliegue-fc [3.1/3.2]';
    const score = profile.score;
    const name = profile.label + ' (mapa ' + fixture.id + ')';
    const playParams = ppCalc.buildPlayParams(score);
    const fcParams = ppCalc.buildFcParams(playParams);
    const result = ppCalc.calculatePlay(map, score);

    const great = score.statistics.great ?? 0;
    const miss = score.statistics.miss ?? 0;
    const ok = score.statistics.ok ?? 0;
    const meh = score.statistics.meh ?? 0;

    checkEqual(suite, name + ': n300_fc = great + miss', fcParams.n300, great + miss);
    checkEqual(suite, name + ': proyeccion FC sin misses', fcParams.misses, 0);
    checkBool(suite, name + ': proyeccion FC sin combo (combo maximo del mapa)',
        !('combo' in fcParams), 'sin combo', 'combo=' + fcParams.combo);
    checkBool(suite, name + ': proyeccion FC sin legacyTotalScore (aunque la play sea estable)',
        !('legacyTotalScore' in fcParams), 'sin legacyTotalScore', 'legacyTotalScore=' + fcParams.legacyTotalScore);

    const fcTotal = fcParams.n300 + fcParams.n100 + fcParams.n50;
    checkEqual(suite, name + ': recuento FC = total de objetos del mapa con mods (' + fixture.meta.objects + ')',
        fcTotal, fixture.meta.objects);

    checkClose(suite, name + ': acc_fc derivada del mismo recuento plegado (formula std)',
        result.acc_fc, stdAccuracy(great + miss, ok, meh), TOL_SAME_PATH);
    checkBool(suite, name + ': acc_fc en [0, 100]',
        result.acc_fc >= 0 && result.acc_fc <= 100, '0..100', result.acc_fc.toFixed(2));

    const folded = foldedEquivalentParams(score);
    const foldedCalc = ppCalc.calculatePerformance(map, folded);
    checkClose(suite, name + ': pp_fc = Performance sobre los params plegados',
        result.pp_fc, foldedCalc.pp, TOL_SAME_PATH);

    return result;
}

function runRouteConsistencyBattery(map, fixture, profile, playResult) {
    const suite = 'consistencia/play-vs-calculadora [2.1/5.3]';
    const name = profile.label + ' (mapa ' + fixture.id + ')';
    const score = profile.score;

    const calc = ppCalc.calculatePerformance(map, calculatorEquivalentParams(score));
    checkClose(suite, name + ': mismo pp por via de play y via de calculadora',
        calc.pp, playResult.pp, TOL_SAME_PATH);
    checkClose(suite, name + ': mismas stars por via de play y via de calculadora',
        calc.difficulty.stars, playResult.stars, TOL_SAME_PATH);

    const attrs = ppCalc.calculateAttributes(map, { mods: score.mods, clockRate: ppCalc.modsClockRate(score.mods) });
    checkClose(suite, name + ': mismas stars via calculateAttributes (cabecera ;with)',
        attrs.stars, playResult.stars, TOL_SAME_PATH);
    checkClose(suite, name + ': mismo max combo via calculateAttributes',
        attrs.maxCombo, playResult.max_combo, TOL_SAME_PATH);
}

function runGetPpLadderBattery(map, fixture) {
    const suite = 'consistencia/get_pp-ladder [5.2]';
    const mods = [{ acronym: 'DT' }];
    const clockRate = ppCalc.modsClockRate(mods);
    const accuracies = [90, 95, 97, 98, 99, 99.5, 100];
    const pps = accuracies.map(acc => ppCalc.calculatePerformance(map, { mods: mods, clockRate: clockRate, accuracy: acc }).pp);
    checkBool(suite, 'mapa ' + fixture.id + ' +DT: las 7 precisiones producen pp finito y > 0',
        pps.every(pp => Number.isFinite(pp) && pp > 0), '7 valores finitos > 0', pps.map(pp => +pp.toFixed(2)).join(', '));
    let monotonic = true;
    for(let i = 1; i < pps.length; i++)
        if(!(pps[i] > pps[i - 1])) monotonic = false;
    checkBool(suite, 'mapa ' + fixture.id + ' +DT: pp estrictamente creciente con la precision',
        monotonic, 'creciente', pps.map(pp => +pp.toFixed(2)).join(', '));
}

function runConsistencyBattery() {
    runClockRateBattery();

    const fixtureStableDt = loadFixture('1199074928');
    const fixtureLazerTicks = loadFixture('5705325275');
    const fixtureStableClean = loadFixture('1397068506');

    const profiles = {
        P1: profileStableDtMisses(fixtureStableDt),
        P2: profileLazerWithTicks(fixtureLazerTicks),
        P3: profileStableNomodClean(fixtureStableClean)
    };

    runBuildIdBattery(profiles);

    // Cada perfil se calcula sobre su propio Beatmap vivo; los mapas se liberan
    // al terminar la bateria (calculatePlay exige mapas vivos y no los libera).
    const maps = [
        { fixture: fixtureStableDt, profile: profiles.P1 },
        { fixture: fixtureLazerTicks, profile: profiles.P2 },
        { fixture: fixtureStableClean, profile: profiles.P3 }
    ].map(entry => ({ ...entry, map: new rosu.Beatmap(entry.fixture.content) }));

    try {
        runDefaultsBattery(maps[0].map);

        for(const { fixture, profile, map } of maps) {
            const playResult = runFoldBattery(map, fixture, profile);
            runRouteConsistencyBattery(map, fixture, profile, playResult);
        }

        runGetPpLadderBattery(maps[2].map, maps[2].fixture);
    } finally {
        for(const { map } of maps)
            map.free();
    }
}

// ---------------------------------------------------------------------------
// Paridad contra el corpus (tarea 4.1). Requiere descargar los beatmaps como
// hace el bot: helper.downloadBeatmap + lectura desde config.osu_cache_path
// (mismo mecanismo que osu.js getScore/get_pp). En entornos sin corpus o sin
// config valido se omite con nota explicita (ver cabecera).
// ---------------------------------------------------------------------------

function configHasCredentials(config) {
    const creds = config && typeof config.credentials === 'object' ? config.credentials : null;
    if(!creds) return false;
    return Object.values(creds).some(v => typeof v === 'string' && v.trim() !== '');
}

function validateCorpusEntry(entry, index) {
    const problems = [];
    if(!entry || typeof entry !== 'object' || Array.isArray(entry))
        return ['la entrada no es un objeto'];
    if(!Number.isFinite(entry.beatmap_id))
        problems.push('beatmap_id debe ser un numero finito');
    if(!Array.isArray(entry.mods))
        problems.push('mods debe ser un array (API v2: {acronym, settings})');
    if(!entry.statistics || typeof entry.statistics !== 'object' || Array.isArray(entry.statistics))
        problems.push('statistics debe ser un objeto');
    if(entry.max_combo === undefined)
        problems.push('max_combo es requerido por el schema del corpus (numero o null)');
    if(entry.build_id === undefined)
        problems.push('build_id es requerido por el schema del corpus (numero para lazer, null para estable)');
    else if(entry.build_id !== null && !Number.isFinite(entry.build_id))
        problems.push('build_id debe ser numero o null');
    const expected = entry.expected;
    if(!expected || typeof expected !== 'object')
        problems.push('expected debe ser un objeto {pp, pp_fc, acc_fc, stars}');
    else
        for(const field of ['pp', 'pp_fc', 'acc_fc', 'stars'])
            if(!Number.isFinite(expected[field]))
                problems.push('expected.' + field + ' debe ser un numero finito');
    return problems;
}

async function runParity() {
    if(!fs.existsSync(CORPUS_PATH))
        return { status: 'skipped', reason: 'test/pp-parity-corpus.json no existe (corpus de la tarea 4.1)' };

    let config = null;
    try {
        config = require('../config.json');
    } catch(err) {
        return { status: 'skipped', reason: 'config.json no pudo cargarse: ' + (err && err.message) };
    }
    if(!configHasCredentials(config) || typeof config.osu_cache_path !== 'string')
        return { status: 'skipped', reason: 'config.json sin credenciales no vacias o sin osu_cache_path (entorno del operador requerido para descargar beatmaps)' };

    // helper.js se carga solo cuando la paridad va a correr: la bateria de
    // consistencia no lo necesita (motor puro sin config ni credenciales).
    const helper = require('../helper.js');

    let corpus = null;
    try {
        corpus = JSON.parse(fs.readFileSync(CORPUS_PATH, 'utf8'));
    } catch(err) {
        addResult('paridad [1.2]', 'corpus JSON', false, 'JSON valido', 'error de parseo: ' + (err && err.message));
        return { status: 'ran' };
    }
    if(!Array.isArray(corpus) || corpus.length === 0) {
        addResult('paridad [1.2]', 'corpus schema', false, 'array no vacio de plays', Array.isArray(corpus) ? 'array vacio' : typeof corpus);
        return { status: 'ran' };
    }

    for(let i = 0; i < corpus.length; i++) {
        const entry = corpus[i];
        const label = '#' + i + ' ' + (entry && entry.beatmap_id != null ? entry.beatmap_id : '(sin beatmap_id)');

        const problems = validateCorpusEntry(entry, i);
        if(problems.length > 0) {
            addResult('paridad [1.2]', label + ' schema', false, 'entrada conforme al schema', problems.join('; '));
            continue;
        }

        const modsLabel = entry.mods.map(mod => mod.acronym).join('') || 'NOMOD';
        const caseLabel = label + ' +' + modsLabel + ' (' + (entry.build_id ? 'lazer' : 'estable') + ')';

        // Subconjunto del score que consume el motor; legacy_total_score se
        // transmite tal cual si el corpus lo trae (ver cabecera).
        const score = {
            mods: entry.mods,
            statistics: entry.statistics,
            max_combo: entry.max_combo,
            build_id: entry.build_id
        };
        if(entry.legacy_total_score != null)
            score.legacy_total_score = entry.legacy_total_score;

        let result = null;
        let error = null;
        try {
            // Descarga como hace el bot (osu.js getScore ~846 / get_pp ~1931):
            // helper.downloadBeatmap deja el .osu en config.osu_cache_path.
            await helper.downloadBeatmap(entry.beatmap_id);
            const beatmapPath = path.resolve(config.osu_cache_path, entry.beatmap_id + '.osu');
            const beatmapContent = await fs.promises.readFile(beatmapPath, 'utf8');
            const map = new rosu.Beatmap(beatmapContent);
            try {
                result = ppCalc.calculatePlay(map, score);
            } finally {
                map.free();
            }
        } catch(err) {
            error = err && err.message ? err.message : String(err);
        }

        if(error !== null) {
            addResult('paridad [1.2]', caseLabel + ' ejecucion', false, 'caso ejecutado con el beatmap descargado', error);
            continue;
        }

        checkDisplayed('paridad [1.2]', caseLabel + ' pp', result.pp, entry.expected.pp);
        checkDisplayed('paridad [1.2]', caseLabel + ' pp_fc', result.pp_fc, entry.expected.pp_fc);
        checkDisplayed('paridad [1.2]', caseLabel + ' acc_fc', result.acc_fc, entry.expected.acc_fc);
        checkDisplayed('paridad [1.2]', caseLabel + ' stars', result.stars, entry.expected.stars);
    }

    return { status: 'ran' };
}

// ---------------------------------------------------------------------------
// Runner: bateria de consistencia (siempre), paridad (si procede), tabla,
// resumen y exit code (0 solo si todo lo ejecutado pasa; paridad omitida por
// corpus/config no es fallo).
// ---------------------------------------------------------------------------

(async () => {
    console.log('pp-parity — harness de paridad y consistencia (spec pp-rework-sync, tarea 4.2)');

    let crashed = null;
    try {
        runConsistencyBattery();
    } catch(err) {
        crashed = err;
        addResult('consistencia', 'bateria de consistencia', false, 'sin excepcion', String(err && err.stack || err));
    }

    let parity = { status: 'crashed' };
    try {
        parity = await runParity();
    } catch(err) {
        parity = { status: 'crashed' };
        addResult('paridad [1.2]', 'runner de paridad', false, 'sin excepcion', String(err && err.stack || err));
    }

    const consistencyRows = rows.filter(r => r.suite.startsWith('consistencia'));
    const consistencyPassed = consistencyRows.filter(r => r.pass).length;
    const parityRows = rows.filter(r => r.suite.startsWith('paridad'));
    const parityPassed = parityRows.filter(r => r.pass).length;

    printTable();

    console.log('\n' + '='.repeat(76));
    console.log('RESUMEN');
    console.log('  consistencia (motor puro, sin credenciales): ' + consistencyPassed + '/' + consistencyRows.length + ' checks PASS');
    if(parity.status === 'ran')
        console.log('  paridad (corpus):                           ' + parityPassed + '/' + parityRows.length + ' checks PASS');
    else if(parity.status === 'skipped') {
        console.log('  paridad:                                    OMITIDA — ' + parity.reason);
        console.log('  (no es fallo: en el entorno del operador, con corpus + config.json valido,');
        console.log('   la paridad corre contra los beatmaps descargados y cualquier fail da exit != 0)');
    } else
        console.log('  paridad:                                    FALLO del runner');

    console.log('  total: ' + (passed) + '/' + rows.length + ' checks PASS');
    if(crashed)
        console.log('  excepcion en la bateria de consistencia: ' + (crashed.stack || crashed));

    if(failed > 0) {
        console.log('RESULTADO: FAIL (' + failed + ' checks fallidos)');
        process.exit(1);
    }
    console.log('RESULTADO: PASS');
    process.exit(0);
})();
