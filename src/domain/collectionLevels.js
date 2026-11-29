// @ts-check

// The six building levels the collection model reads out of a spy report —
// split from ./collectionModel.js only so ./targetReports.js (which stores them
// in the lean history ring) can import them without an import cycle.
//
// Pure: no DOM, no storage, no time.

/** Building ids in a spy report. */
export const B_METAL_MINE = 1;
export const B_CRYSTAL_MINE = 2;
export const B_DEUT_SYNTH = 3;
export const B_METAL_STORE = 22;
export const B_CRYSTAL_STORE = 23;
export const B_DEUT_TANK = 24;

/**
 * Mine + storage levels (metal, crystal, deut mine, then the three storages),
 * or `undefined` when the report did not show buildings — an unrevealed
 * section is not "level 0".
 *
 * @param {import('./espionageReport.js').SpyReport} report
 * @returns {number[] | undefined}
 */
export const levelsOf = (report) => {
  const b = report.buildings;
  if (!b || (report.revealed && !report.revealed.buildings)) return undefined;
  if (!Object.keys(b).length) return undefined;
  return [B_METAL_MINE, B_CRYSTAL_MINE, B_DEUT_SYNTH, B_METAL_STORE, B_CRYSTAL_STORE, B_DEUT_TANK]
    .map((id) => Number(b[id]) || 0);
};
