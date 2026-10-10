/**
 * pp-calc.js — motor único de cálculo de pp/SR/atributos (spec pp-rework-sync).
 *
 * Bloque 2.1 — construcción canónica de parámetros y criterios compartidos:
 * - Criterio único de origen del score por presencia de `build_id`: reglas
 *   lazer con judgements propios frente a reglas legacy, el mismo criterio
 *   para cualquier ruta, sin delegar en el default de la librería.
 * - Recuentos con estadísticas ausentes tratadas como cero, estadísticas de
 *   ticks de lazer transmitidas íntegras cuando el score las incluye, combo
 *   tal cual, y `legacyTotalScore` solo para plays estables (en la play real,
 *   nunca en la proyección FC).
 * - Derivación del clockRate a partir de los mods (DT/NC/HT/DC, incluidos
 *   settings de cambio de velocidad) como única copia.
 *
 * Módulo síncrono y puro: sin I/O, sin config, sin estado, sin logging.
 * El cálculo con estos parámetros (`calculatePlay` y compañía) llega en 2.2/2.3;
 * los contratos de datos se declaran completos desde ya.
 */

/**
 * Mod de la API v2 tal como llega al motor.
 * @typedef {Object} ApiMod
 * @property {string} acronym
 * @property {Object} [settings]
 */

/**
 * Subconjunto del score de la API v2 que consume el motor.
 * @typedef {Object} ApiScoreSubset
 * @property {Array<ApiMod>} mods
 * @property {{great?: number, ok?: number, meh?: number, miss?: number,
 *             large_tick_hit?: number, small_tick_hit?: number, slider_tail_hit?: number}} statistics
 * @property {number} [max_combo]
 * @property {number} [legacy_total_score]
 * @property {?number} [build_id]
 */

/**
 * Resultado del cálculo de una play con su proyección FC. Lo devuelve
 * `calculatePlay` (tarea 2.2); el contrato se declara completo desde ya.
 * @typedef {Object} PlayCalcResult
 * @property {number} pp        pp de la play real (sistema de la librería)
 * @property {number} pp_fc     pp de la proyección FC
 * @property {number} acc_fc    precisión de la proyección FC, 0–100, del mismo recuento que pp_fc
 * @property {number} stars     star rating con mods, del cálculo de la play real
 * @property {number} max_combo combo máximo del mapa con mods
 * @property {{ar: number, cs: number, od: number, hp: number}} attrs
 */

/**
 * Parámetros de `rosu.Performance` construidos canónicamente desde un score
 * (para la play real o para la proyección FC).
 * @typedef {Object} ScorePerformanceParams
 * @property {boolean} lazer
 * @property {Object} mods
 * @property {number} n300
 * @property {number} n100
 * @property {number} n50
 * @property {number} misses
 * @property {number} [combo]
 * @property {number} clockRate
 * @property {number} [largeTickHits]
 * @property {number} [smallTickHits]
 * @property {number} [sliderEndHits]
 * @property {number} [legacyTotalScore]
 */

/**
 * Criterio único de origen del score: la presencia de `build_id` (cliente
 * lazer) decide entre reglas de puntuación lazer y reglas legacy, con la
 * misma regla para cualquier ruta (Req 4.1/4.2/4.3).
 * @param {ApiScoreSubset} score
 * @returns {boolean}
 */
function isLazerScore(score) {
	return Boolean(score.build_id);
}

/**
 * Derivación única del clockRate a partir de los mods: DT o NC presente →
 * el `settings.speed_change` del primero que aparezca, o 1.5 por defecto;
 * si no, HT o DC → su `settings.speed_change` o 0.75; sin mods de velocidad
 * → 1. DT/NC tiene precedencia sobre HT/DC, como las copias que sustituye.
 * @param {Array<ApiMod>} mods
 * @returns {number}
 */
function modsClockRate(mods) {
	const fast = mods.find(mod => mod.acronym == 'DT' || mod.acronym == 'NC');

	if (fast) {
		const settings = /** @type {{speed_change?: number}} */ (fast.settings ?? {});
		return settings.speed_change ?? 1.5;
	}

	const slow = mods.find(mod => mod.acronym == 'HT' || mod.acronym == 'DC');

	if (slow) {
		const settings = /** @type {{speed_change?: number}} */ (slow.settings ?? {});
		return settings.speed_change ?? 0.75;
	}

	return 1;
}

/**
 * Parámetros de `rosu.Performance` para la play real, a partir del score
 * crudo de la API v2: recuentos con estadísticas ausentes tratadas como cero,
 * ticks de lazer transmitidos íntegras cuando el score los incluye, combo tal
 * cual (el default de la librería es el máximo del mapa si no viene),
 * clockRate derivado de los mods, `lazer` siempre explícito según `build_id`
 * (nunca el default de la librería) y `legacyTotalScore` solo cuando el score
 * es estable y el valor existe (alimenta la estimación de slider-breaks del
 * sistema oct-2025).
 * @param {ApiScoreSubset} score
 * @returns {ScorePerformanceParams}
 */
function buildPlayParams(score) {
	/** @type {ScorePerformanceParams} */
	const params = {
		lazer: isLazerScore(score),
		mods: score.mods,
		n300: score.statistics.great ?? 0,
		n100: score.statistics.ok ?? 0,
		n50: score.statistics.meh ?? 0,
		misses: score.statistics.miss ?? 0,
		combo: score.max_combo,
		clockRate: modsClockRate(score.mods),
	};

	if (score.statistics.large_tick_hit != null)
		params.largeTickHits = score.statistics.large_tick_hit;

	if (score.statistics.small_tick_hit != null)
		params.smallTickHits = score.statistics.small_tick_hit;

	if (score.statistics.slider_tail_hit != null)
		params.sliderEndHits = score.statistics.slider_tail_hit;

	if (!isLazerScore(score) && score.legacy_total_score != null)
		params.legacyTotalScore = score.legacy_total_score;

	return params;
}

/**
 * Parámetros de `rosu.Performance` para la proyección FC, con semántica
 * canónica a partir de los params de la play: recuento plegado
 * (`n300_fc = n300 + misses`, `misses: 0`), sin `combo` (combo máximo del
 * mapa), ticks transmitidos sin alterar cuando existen y sin
 * `legacyTotalScore`. La ejecución del cálculo FC y la derivación de `acc_fc`
 * son de la tarea 2.2; aquí solo la construcción de parámetros.
 * @param {ScorePerformanceParams} playParams
 * @returns {ScorePerformanceParams}
 */
function buildFcParams(playParams) {
	/** @type {ScorePerformanceParams} */
	const params = {
		lazer: playParams.lazer,
		mods: playParams.mods,
		clockRate: playParams.clockRate,
		n300: playParams.n300 + playParams.misses,
		n100: playParams.n100,
		n50: playParams.n50,
		misses: 0,
	};

	if (playParams.largeTickHits != null)
		params.largeTickHits = playParams.largeTickHits;

	if (playParams.smallTickHits != null)
		params.smallTickHits = playParams.smallTickHits;

	if (playParams.sliderEndHits != null)
		params.sliderEndHits = playParams.sliderEndHits;

	return params;
}

module.exports = {
	isLazerScore,
	modsClockRate,
	buildPlayParams,
	buildFcParams,
};
