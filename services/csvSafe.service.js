"use strict";

// Spreadsheet formula injection guard: prefix cells Excel/Sheets would evaluate.
function neutralizeFormula(value) {
  const raw = String(value == null ? "" : value);
  return /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
}

module.exports = { neutralizeFormula };
