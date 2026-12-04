/**
 * Which agencies a county name / county abbreviation edit applies to (#235).
 *
 * - A State/Federal agency is not part of any county bucket: an edit on it
 *   changes that agency only, and a local agency's edit never reaches it.
 * - A blank county is never a bucket key (same as findExistingCountyAbbrev on
 *   the Agencies page): the edit changes that agency only.
 * - Otherwise every local (non State/Federal) agency with the same state and
 *   county shares one county name and one county abbreviation.
 */

function isStateFederalAgency(a) {
  const raw = a?.stateFederalAgency;
  if (raw === true || raw === 1) return true;
  if (raw === false || raw === 0 || raw == null) return false;
  const s = String(raw).trim().toLowerCase();
  return s === "yes" || s === "true" || s === "1" || s === "y";
}

function defaultCountyKey(county) {
  return String(county || "").trim().toLowerCase();
}

/**
 * @param {Array<object>} agencies
 * @param {number} idx - index of the edited agency
 * @param {{ countyKey?: (county: string) => string }} [opts]
 * @returns {number[]} indexes the edit applies to (always includes idx)
 */
function countyPeerIndexes(agencies, idx, opts = {}) {
  const list = Array.isArray(agencies) ? agencies : [];
  const target = list[idx];
  if (!target) return [];
  const keyOf = typeof opts.countyKey === "function"
    ? (c) => String(opts.countyKey(c) || "").trim().toLowerCase()
    : defaultCountyKey;

  const targetCounty = keyOf(target.county);
  const targetState = String(target.state || "").trim().toUpperCase();
  if (isStateFederalAgency(target) || !targetCounty) return [idx];

  const out = [];
  for (let i = 0; i < list.length; i++) {
    const ag = list[i];
    if (!ag) continue;
    if (i !== idx && isStateFederalAgency(ag)) continue;
    const s = String(ag.state || "").trim().toUpperCase();
    if (s === targetState && keyOf(ag.county) === targetCounty) out.push(i);
  }
  return out;
}

module.exports = {
  isStateFederalAgency,
  countyPeerIndexes,
};
