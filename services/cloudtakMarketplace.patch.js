"use strict";

const fs = require("fs");
const path = require("path");

const MAX_ANCHOR_GAP = 20;

function parsePatch(text) {
  const lines = String(text || "").replace(/\r\n/g, "\n").split("\n");
  const files = [];
  let file = null;
  let hunk = null;
  const flushHunk = () => {
    if (file && hunk) file.hunks.push(hunk);
    hunk = null;
  };
  for (const line of lines) {
    if (line.startsWith("diff ") || line.startsWith("--- ")) {
      flushHunk();
      continue;
    }
    if (line.startsWith("+++ ")) {
      flushHunk();
      const raw = line.slice(4).split("\t")[0].trim();
      file = { target: patchTarget(raw), hunks: [] };
      if (file.target) files.push(file);
      else file = null;
      continue;
    }
    if (line.startsWith("@@")) {
      flushHunk();
      if (!file) continue;
      hunk = { ops: [] };
      continue;
    }
    if (!hunk) continue;
    if (line.startsWith("\\")) continue;
    const kind = line[0];
    if (kind !== " " && kind !== "+" && kind !== "-") continue;
    hunk.ops.push({ kind, text: line.slice(1) });
  }
  flushHunk();
  return files;
}

function patchTarget(raw) {
  let rel = String(raw || "").trim();
  if (rel === "/dev/null") return "";
  if (rel.startsWith("b/") || rel.startsWith("a/")) rel = rel.slice(2);
  if (!rel || rel.startsWith("/") || rel.split("/").includes("..")) return "";
  return rel;
}

function isAnchor(text) {
  const t = String(text || "").trim();
  if (!t) return false;
  if (/^[{}()[\];,]+$/.test(t)) return false;
  return true;
}

function codeAdds(ops) {
  return ops.filter((op) => {
    if (op.kind !== "+") return false;
    const t = op.text.trim();
    if (!t) return false;
    if (t.startsWith("//") || t.startsWith("/*") || t.startsWith("*")) return false;
    return true;
  });
}

function findSubsequence(lines, anchors) {
  const need = [];
  for (const anchor of anchors) {
    if (!isAnchor(anchor.text)) continue;
    const idxs = [];
    const want = anchor.text.trim();
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].trim() === want) idxs.push(i);
    }
    if (!idxs.length) continue;
    need.push({ opIndex: anchor.opIndex, text: want, idxs });
  }
  if (!need.length) return null;
  if (need.length === 1) {
    if (need[0].idxs.length !== 1) return null;
    return [{ opIndex: need[0].opIndex, line: need[0].idxs[0] }];
  }
  let best = null;
  let ties = 0;
  const walk = (n, prev, acc) => {
    if (n === need.length) {
      const span = acc[acc.length - 1].line - acc[0].line;
      if (!best || span < best.span) {
        best = { span, acc: acc.map((row) => ({ ...row })) };
        ties = 1;
      } else if (span === best.span) {
        ties += 1;
      }
      return;
    }
    for (const idx of need[n].idxs) {
      if (prev != null && (idx <= prev || idx - prev > MAX_ANCHOR_GAP)) continue;
      acc.push({ opIndex: need[n].opIndex, line: idx });
      walk(n + 1, idx, acc);
      acc.pop();
    }
  };
  walk(0, null, []);
  if (!best || ties !== 1) return null;
  return best.acc;
}

function blockAlreadyNear(lines, dest, block) {
  const blockCode = codeAdds(block.map((text) => ({ kind: "+", text })));
  if (!blockCode.length) return false;
  const start = Math.max(0, dest - block.length - 8);
  const end = Math.min(lines.length, dest + 8);
  const window = lines.slice(start, end);
  let at = 0;
  for (const line of window) {
    if (line.trim() === blockCode[at].text.trim()) at += 1;
    if (at === blockCode.length) return true;
  }
  return false;
}

function applyHunk(lines, hunk) {
  const anchors = [];
  hunk.ops.forEach((op, opIndex) => {
    if (op.kind === " " || op.kind === "-") anchors.push({ opIndex, text: op.text });
  });
  const matched = findSubsequence(lines, anchors);
  if (!matched) return { ok: false, reason: "context no longer matches" };
  const at = new Map(matched.map((row) => [row.opIndex, row.line]));
  const inserts = new Map();
  const deletes = new Set();
  for (const row of matched) {
    if (hunk.ops[row.opIndex].kind === "-") deletes.add(row.line);
  }
  let cursor = 0;
  while (cursor < hunk.ops.length) {
    if (hunk.ops[cursor].kind !== "+") {
      cursor += 1;
      continue;
    }
    const start = cursor;
    const block = [];
    while (cursor < hunk.ops.length && hunk.ops[cursor].kind === "+") {
      block.push(hunk.ops[cursor].text);
      cursor += 1;
    }
    // Prefer inserting immediately after the previous matched context/delete
    // line. Looking forward first skips weak context like `};` (filtered out of
    // anchors) and can drop the block after a type/interface closes — which is
    // exactly how Replay's hub/index.ts patch produced `replay?: boolean` as a
    // parse error between SubmitCotsRequest and HubClient.
    let dest = null;
    for (let i = start - 1; i >= 0; i--) {
      if (at.has(i)) {
        dest = at.get(i) + 1;
        break;
      }
    }
    if (dest == null) {
      for (let i = cursor; i < hunk.ops.length; i++) {
        if (at.has(i)) {
          dest = at.get(i);
          break;
        }
      }
    }
    if (dest == null) return { ok: false, reason: "could not place an added block" };
    if (blockAlreadyNear(lines, dest, block)) continue;
    const list = inserts.get(dest) || [];
    list.push(...block);
    inserts.set(dest, list);
  }
  const out = [];
  for (let i = 0; i <= lines.length; i++) {
    if (inserts.has(i)) out.push(...inserts.get(i));
    if (i < lines.length && !deletes.has(i)) out.push(lines[i]);
  }
  const changed = inserts.size > 0 || deletes.size > 0;
  return { ok: true, lines: out, already: !changed };
}

function applyPatchToText(source, patchText) {
  const hadNl = String(source).endsWith("\n");
  let lines = String(source).replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n");
  const files = parsePatch(patchText);
  const file = files[0];
  if (!file) return { ok: false, text: source, applied: 0, skipped: ["no hunks"] };
  let applied = 0;
  const skipped = [];
  file.hunks.forEach((hunk, index) => {
    const result = applyHunk(lines, hunk);
    if (!result.ok) {
      skipped.push(`hunk ${index + 1}: ${result.reason}`);
      return;
    }
    lines = result.lines;
    if (!result.already) applied += 1;
  });
  let text = lines.join("\n");
  if (hadNl) text += "\n";
  return { ok: skipped.length === 0, text, applied, skipped };
}

function listPatches(dir, out = []) {
  if (!dir || !fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === "node_modules" || ent.name === ".git") continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) listPatches(full, out);
    else if (ent.name.endsWith(".patch")) out.push(full);
  }
  return out;
}

// Replay (v1.5.0+) ships layout variants next to the main patch:
// atlas-database.ts.patch, atlas-database.ts.v13.114.1.patch, …
const VARIANT_PATCH_RE = /\.v\d+(?:\.\d+)*\.patch$/i;

function isVersionedPatchVariant(patchPath) {
  return VARIANT_PATCH_RE.test(path.basename(String(patchPath || "")));
}

/** Main patch path for a family (variants collapse onto the non-.v name). */
function patchFamilyKey(patchPath) {
  const full = String(patchPath || "");
  const base = path.basename(full);
  if (!VARIANT_PATCH_RE.test(base)) return full;
  return path.join(path.dirname(full), base.replace(VARIANT_PATCH_RE, ".patch"));
}

/**
 * Group main + .v* alternatives the same way Replay install.sh does: try the
 * main patch first, then each variant in name order, and use only the first
 * that applies. Applying every atlas-database variant would corrupt the file.
 */
function groupPatchFamilies(patchPaths) {
  const map = new Map();
  for (const p of patchPaths || []) {
    const key = patchFamilyKey(p);
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(p);
  }
  for (const group of map.values()) {
    group.sort((a, b) => {
      const am = isVersionedPatchVariant(a) ? 1 : 0;
      const bm = isVersionedPatchVariant(b) ? 1 : 0;
      if (am !== bm) return am - bm;
      return String(a).localeCompare(String(b));
    });
  }
  return map;
}

/**
 * Strict gate when choosing among layout variants: every meaningful "-" line
 * in the patch must already appear in the checkout. The fuzzy drifted matcher
 * can otherwise accept the main atlas-database patch against a later layout
 * (anchors on shared context only) and never try .v13.114.1 / .v13.117.2.
 */
function patchMinusLinesPresent(sourceText, patchText) {
  const src = new Set(
    String(sourceText || "")
      .replace(/\r\n/g, "\n")
      .replace(/\n$/, "")
      .split("\n")
      .map((l) => l.trim())
      .filter((t) => isAnchor(t))
  );
  for (const file of parsePatch(patchText)) {
    for (const hunk of file.hunks || []) {
      for (const op of hunk.ops || []) {
        if (op.kind !== "-") continue;
        if (!isAnchor(op.text)) continue;
        if (!src.has(String(op.text).trim())) return false;
      }
    }
  }
  return true;
}

/** Test / fixture targets are optional — runtime does not need them. */
function isOptionalPatchTarget(target) {
  const t = String(target || "").replace(/\\/g, "/");
  if (!t) return false;
  if (/(^|\/)test\//.test(t)) return true;
  if (/(^|\/)fixtures\//.test(t)) return true;
  if (/\.test\.(ts|js|mjs|cjs|json)$/.test(t)) return true;
  return false;
}

/**
 * Fix a prior drifted-apply bug: Replay's `replay?: boolean` (and its comments)
 * landed after SubmitCotsRequest's closing `};`, which breaks API image eslint
 * with `Parsing error: Expression expected` at that line. Always safe to run.
 */
function repairOrphanedHubReplay(ctRoot) {
  const typeFile = path.join(ctRoot, "api/common/hub/index.ts");
  if (!fs.existsSync(typeFile)) return [];
  let text = fs.readFileSync(typeFile, "utf8");
  const notes = [];
  let changed = false;

  // Comments (optional) + indented replay field sitting between `};` and HubClient.
  const orphanRe =
    /(\n\};\r?\n)(?:\r?\n)?((?:[ \t]*\/\/[^\r\n]*\r?\n)*[ \t]*replay\?: boolean;\r?\n)(export interface HubClient\b)/;
  if (orphanRe.test(text)) {
    text = text.replace(orphanRe, "$1\n$3");
    notes.push("api/common/hub/index.ts (removed orphaned replay field)");
    changed = true;
  }

  // Only Replay's own files decide whether the field belongs here. Leftover `replay` lines
  // in cots.ts are Replay wiring that outlived an uninstall; they are stripped, never matched.
  const present = replayPluginPresent(ctRoot);
  const match = text.match(/export type SubmitCotsRequest = \{[\s\S]*?\n\};/);
  if (match && present && !/replay\?: boolean/.test(match[0])) {
    const block = match[0].replace(/\n\};$/, "\n    replay?: boolean;\n};");
    text = text.replace(match[0], block);
    notes.push("api/common/hub/index.ts (replay field inside SubmitCotsRequest)");
    changed = true;
  } else if (match && !present && /replay\?: boolean/.test(match[0])) {
    const block = match[0].replace(/(?:^[ \t]*\/\/[^\r\n]*\r?\n)*^[ \t]*replay\?: boolean;\r?\n/gm, "");
    text = text.replace(match[0], block);
    notes.push("api/common/hub/index.ts (removed replay field left after Replay was removed)");
    changed = true;
  }

  if (changed) fs.writeFileSync(typeFile, text);
  return notes;
}

function repairOrphanedCotsReplay(ctRoot) {
  const file = path.join(ctRoot, "api/stateful/routes/cots.ts");
  if (!fs.existsSync(file)) return [];
  let text = fs.readFileSync(file, "utf8");
  const notes = [];
  let changed = false;

  // Same drifted-apply bug as hub: `replay: Type.Optional(...)` landed after the body
  // Type.Object's `}),` (eslint: wrong indentation on cots.ts).
  const orphanOpt =
    /(ifPooled: Type\.Optional\(Type\.Boolean\(\)\),\r?\n)([ \t]*\}\),\r?\n)([ \t]*replay: Type\.Optional\(Type\.Boolean\(\)\),\r?\n)/;
  if (orphanOpt.test(text)) {
    text = text.replace(orphanOpt, "$1$3$2");
    notes.push("api/stateful/routes/cots.ts (moved replay body field before closing })");
    changed = true;
  }

  if (!replayPluginPresent(ctRoot)) {
    const stripped = text
      .replace(/^[ \t]*replay: Type\.Optional\(Type\.Boolean\(\)\),\r?\n/gm, "")
      .replace(/^[ \t]*replay: req\.body\.replay,\r?\n/gm, "");
    if (stripped !== text) {
      text = stripped;
      notes.push("api/stateful/routes/cots.ts (removed replay fields left after Replay was removed)");
      changed = true;
    }
    if (changed) fs.writeFileSync(file, text);
    return notes;
  }

  if (
    /ifPooled: Type\.Optional\(Type\.Boolean\(\)\)/.test(text) &&
    !/replay: Type\.Optional\(Type\.Boolean\(\)\)/.test(text)
  ) {
    text = text.replace(
      /^([ \t]*)ifPooled: Type\.Optional\(Type\.Boolean\(\)\),\r?\n([ \t]*\}\),)/m,
      "$1ifPooled: Type.Optional(Type.Boolean()),\n$1replay: Type.Optional(Type.Boolean()),\n$2"
    );
    notes.push("api/stateful/routes/cots.ts (added replay body field)");
    changed = true;
  }

  if (/ifPooled: req\.body\.ifPooled/.test(text) && !/replay: req\.body\.replay/.test(text)) {
    text = text.replace(
      /^([ \t]*)ifPooled: req\.body\.ifPooled,\r?\n/m,
      "$1ifPooled: req.body.ifPooled,\n$1replay: req.body.replay,\n"
    );
    notes.push("api/stateful/routes/cots.ts (added replay submitCots field)");
    changed = true;
  }

  if (changed) fs.writeFileSync(file, text);
  return notes;
}

/** Replay gone: drop its `{ replay: req.replay … }` argument from hub/local.ts. */
function repairOrphanedLocalReplay(ctRoot) {
  if (replayPluginPresent(ctRoot)) return [];
  const file = path.join(ctRoot, "api/stateful/lib/hub/local.ts");
  if (!fs.existsSync(file)) return [];
  const text = fs.readFileSync(file, "utf8");
  const next = text.replace(/\.cots\(client\.config, req\.cots, \{ replay: req\.replay(?: === true)? \}\)/g, ".cots(client.config, req.cots)");
  if (next === text) return [];
  fs.writeFileSync(file, next);
  return ["api/stateful/lib/hub/local.ts (removed replay argument left after Replay was removed)"];
}

function repairReplayDriftArtifacts(ctRoot) {
  return repairOrphanedHubReplay(ctRoot)
    .concat(repairOrphanedCotsReplay(ctRoot))
    .concat(repairOrphanedLocalReplay(ctRoot));
}

function wireCotsReplayFlag(ctRoot) {
  // Always attempt orphan heal first — do not gate on connection-pool (a half-failed
  // install can leave hub broken while pool was reverted or is unreadable).
  const notes = repairReplayDriftArtifacts(ctRoot);
  // Never wire Replay back in once it is uninstalled (pool leftovers are not an install).
  if (!replayPluginPresent(ctRoot)) return notes;
  const pool = path.join(ctRoot, "api/stateful/lib/connection-pool.ts");
  if (!fs.existsSync(pool)) return notes;
  const poolText = fs.readFileSync(pool, "utf8");
  if (!/opts\s*:\s*\{\s*replay\?: boolean\s*\}/.test(poolText) && !/opts\.replay/.test(poolText)) {
    return notes;
  }
  const typeFile = path.join(ctRoot, "api/common/hub/index.ts");
  if (fs.existsSync(typeFile)) {
    let text = fs.readFileSync(typeFile, "utf8");
    const match = text.match(/export type SubmitCotsRequest = \{[\s\S]*?\n\};/);
    if (match && !/replay\?: boolean/.test(match[0])) {
      const block = match[0].replace(/\n\};$/, "\n    replay?: boolean;\n};");
      text = text.replace(match[0], block);
      fs.writeFileSync(typeFile, text);
      notes.push("api/common/hub/index.ts");
    }
  }
  const localFile = path.join(ctRoot, "api/stateful/lib/hub/local.ts");
  if (fs.existsSync(localFile)) {
    const text = fs.readFileSync(localFile, "utf8");
    const from = ".cots(client.config, req.cots)";
    const to = ".cots(client.config, req.cots, { replay: req.replay === true })";
    if (text.includes(from) && !text.includes("{ replay: req.replay === true }")) {
      fs.writeFileSync(localFile, text.replace(from, to));
      notes.push("api/stateful/lib/hub/local.ts");
    }
  }
  return notes;
}

/**
 * Replay v1 is installed when its server recorder is in the checkout. Replay v2 only adds
 * `app/plugins/replay` / `plugin/` files and changes no core file, so the folder alone must
 * not trigger the v1 cots.ts / hub wiring (it breaks CloudTAK lint on 14.4+, #257).
 */
function replayPluginPresent(ctRoot) {
  return fs.existsSync(path.join(ctRoot, "api/stateful/lib/replay-recorder.ts"));
}


function applyRepoPatches(repoDir, ctRoot) {
  const families = groupPatchFamilies(listPatches(repoDir));
  const skipped = [];
  const optionalSkipped = [];
  let applied = 0;
  for (const candidates of families.values()) {
    let targetRel = "";
    let optional = false;
    for (const patchPath of candidates) {
      const parsed = parsePatch(fs.readFileSync(patchPath, "utf8"));
      const file = parsed.find((f) => f && f.target);
      if (file && file.target) {
        targetRel = file.target;
        optional = isOptionalPatchTarget(file.target);
        break;
      }
    }
    if (!targetRel) {
      skipped.push(`${path.basename(candidates[0] || "patch")}: no hunks`);
      continue;
    }
    const target = path.join(ctRoot, targetRel);
    if (!fs.existsSync(target)) {
      const msg = `${targetRel}: target file is missing`;
      if (optional) optionalSkipped.push(msg);
      else skipped.push(msg);
      continue;
    }
    const source = fs.readFileSync(target, "utf8");
    let chosenPath = "";
    let chosen = null;
    const attemptSkipped = [];
    const requireMinus = candidates.length > 1;
    for (const patchPath of candidates) {
      const patchText = fs.readFileSync(patchPath, "utf8");
      if (requireMinus && !patchMinusLinesPresent(source, patchText)) {
        attemptSkipped.push(
          `${targetRel} variant ${path.basename(patchPath)}: checkout is missing lines this patch removes`
        );
        continue;
      }
      const result = applyPatchToText(source, patchText);
      // All-or-nothing per file. A later hunk can fail because upstream changed
      // behavior (Replay atlas-database.ts vs FeatureOutbox). Writing the hunks
      // that still matched would edit core delete/archive code the plugin refused.
      if (!result.ok) {
        if (result.applied && !optional) {
          console.error(`ERROR: left ${targetRel} unchanged; a required hunk did not apply`);
        }
        for (const reason of result.skipped) {
          attemptSkipped.push(`${targetRel} ${reason}`);
        }
        continue;
      }
      chosenPath = patchPath;
      chosen = result;
      break;
    }
    if (!chosen) {
      for (const msg of attemptSkipped) {
        if (optional) optionalSkipped.push(msg);
        else skipped.push(msg);
      }
      continue;
    }
    if (chosen.applied) {
      fs.writeFileSync(target, chosen.text);
      applied += chosen.applied;
      const variantNote = isVersionedPatchVariant(chosenPath)
        ? ` (variant ${path.basename(chosenPath)})`
        : "";
      console.log(`Applied ${chosen.applied} drifted hunk(s) in ${targetRel}${variantNote}`);
    }
  }
  const wired = wireCotsReplayFlag(ctRoot);
  for (const note of wired) console.log(`Forwarded replay flag through ${note}`);
  for (const reason of optionalSkipped) {
    console.warn(`WARNING: optional test/fixture patch skipped: ${reason}`);
  }
  if (skipped.length) {
    for (const reason of skipped) console.error(`ERROR: patch did not apply cleanly: ${reason}`);
    return { ok: false, applied, skipped, optionalSkipped, wired };
  }
  return { ok: true, applied, skipped, optionalSkipped, wired };
}

if (require.main === module) {
  const repo = process.argv[2];
  const ct = process.argv[3];
  if (!repo || !ct) {
    console.error("usage: node cloudtakMarketplace.patch.js <plugin-repo> <cloudtak-checkout>");
    process.exit(2);
  }
  const result = applyRepoPatches(repo, ct);
  process.exit(result.ok ? 0 : 1);
}

module.exports = {
  parsePatch,
  applyPatchToText,
  applyRepoPatches,
  wireCotsReplayFlag,
  repairOrphanedHubReplay,
  repairOrphanedCotsReplay,
  repairOrphanedLocalReplay,
  replayPluginPresent,
  repairReplayDriftArtifacts,
  isOptionalPatchTarget,
  isVersionedPatchVariant,
  patchFamilyKey,
  groupPatchFamilies,
  patchMinusLinesPresent,
};
