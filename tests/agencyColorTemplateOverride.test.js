/**
 * #230 follow-up: while a user is on a template with a colour override, their
 * agency_color is the override; on Manual Group Selection (or after the
 * template loses its override / is deleted) it is the agency colour again.
 */
"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const db = require("../services/db");
const pgCache = require("../services/pgCache");
const templatesStore = require("../services/templates.service");
const directoryRepo = require("../services/directoryRepo.service");
const colorSvc = require("../services/agencyColorPropagate.service");
const usersSvc = require("../services/users.service");
const backfill = require("../services/agencyIdentityBackfill.service");

const src = (rel) => fs.readFileSync(path.join(__dirname, "..", rel), "utf8");
const savedAgencies = pgCache.caches.agencies;
const savedLoad = templatesStore.load;

(async () => {
  try {
    pgCache.caches.agencies = [{ suffix: "pd", name: "Police", groupPrefix: "PD", color: "Blue" }];
    templatesStore.load = () => [
      { name: "Team Lead", agencySuffix: "pd", colorOverride: "Red" },
      { name: "Responder", agencySuffix: "pd", colorOverride: "" },
      { name: "Team Lead", agencySuffix: "fd", colorOverride: "Green" },
    ];

    // Overrides are per agency, lower-cased, and skip templates without one.
    assert.deepStrictEqual(colorSvc.templateColorOverrides("PD"), { "team lead": "Red" });

    // Effective colour: override on the template, agency colour otherwise.
    const ov = colorSvc.templateColorOverrides("pd");
    assert.strictEqual(colorSvc.effectiveAgencyColor("Blue", "Team Lead", ov), "Red");
    assert.strictEqual(colorSvc.effectiveAgencyColor("Blue", "Responder", ov), "Blue");
    assert.strictEqual(colorSvc.effectiveAgencyColor("Blue", "Manual Group Selection", ov), "Blue");
    assert.strictEqual(colorSvc.effectiveAgencyColor("Blue", "", ov), "Blue");

    // Switching a user between template and manual swaps the colour.
    const onTemplate = usersSvc.withEffectiveAgencyColor({
      agency: "pd", agency_color: "Blue", current_template: "Team Lead",
    });
    assert.strictEqual(onTemplate.agency_color, "Red");
    const toManual = usersSvc.withEffectiveAgencyColor({
      ...onTemplate, current_template: "Manual Group Selection",
    });
    assert.strictEqual(toManual.agency_color, "Blue", "back to the real agency colour");

    // Colour SQL gets the overrides and picks them by the user's template.
    const calls = [];
    const client = { query: async (sql, params) => { calls.push({ sql, params }); return { rows: [] }; } };
    await directoryRepo.updateUsersAgencyColorColumn("pd", "Blue", client, ov);
    assert.deepStrictEqual(calls[0].params, ["Blue", "pd", JSON.stringify({ "team lead": "Red" })]);
    assert.match(calls[0].sql, /\$3::jsonb \->> lower\(btrim/);

    // Backfill keeps the override instead of flattening it to the agency colour.
    const agency = { id: "a", name: "Police", groupPrefix: "PD", color: "Blue" };
    const merged = backfill.mergeAgencyAttributes(
      { agency: "pd", agency_name: "Police", agency_abbreviation: "PD", agency_id: "a", agency_color: "Red", current_template: "Team Lead" },
      agency, ov
    );
    assert.strictEqual(merged, null, "user on the override template already matches");
    const drifted = backfill.mergeAgencyAttributes(
      { agency: "pd", agency_name: "Police", agency_abbreviation: "PD", agency_id: "a", agency_color: "Red", current_template: "Manual Group Selection" },
      agency, ov
    );
    assert.strictEqual(drifted.agency_color, "Blue");

    // Preferences QR team colour follows the CURRENT template, not the one the user was created from.
    const prefUser = (cur, created) => ({
      username: "u1", name: "Jo Doe",
      attributes: { agency: "pd", current_template: cur, created_template: created },
    });
    assert.strictEqual(usersSvc.getPreferenceDataForUser(prefUser("Team Lead", "Responder")).teamLabel, "Red", "current template override wins");
    assert.strictEqual(usersSvc.getPreferenceDataForUser(prefUser("Responder", "Team Lead")).teamLabel, "Blue", "created template override no longer leaks");

    // Template save/delete re-run the colour sync; setUserGroups and the
    // reconcile path use the effective colour.
    const tr = src("routes/templates.routes.js");
    assert.ok(/await syncAgencyColorsForTemplateChange\(existing\?\.agencySuffix, t\.agencySuffix\)/.test(tr));
    assert.ok(/store\.save\(templates\);[\s\S]{0,200}await syncAgencyColorsForTemplateChange\(existing\?\.agencySuffix\)/.test(tr));
    const us = src("services/users.service.js");
    assert.ok(/payload\.attributes = withEffectiveAgencyColor\(/.test(us));
    assert.ok(/withEffectiveAgencyColor\(\{ \.\.\.user\.attributes, current_template: issue\.suggested \}\)/.test(us));
    assert.ok(/withEffectiveAgencyColor\(/.test(src("services/templateReview.service.js")));
    console.log("agencyColorTemplateOverride.test.js ok");
  } finally {
    pgCache.caches.agencies = savedAgencies;
    templatesStore.load = savedLoad;
  }
})().catch((e) => { console.error(e); process.exit(1); });
