"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");

// This file is staged ALONE to the CloudTAK host (/tmp/ctak-marketplace-align.cjs, /align.cjs in
// docker), so it may only require Node built-ins — a relative require (e.g. ./safeRegex) throws
// MODULE_NOT_FOUND on the host and fails every rebuild. Keep in sync with services/safeRegex.js.
function escapeRegExp(value) {
  return String(value == null ? "" : value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const SOURCE_EXT = new Set([".ts", ".tsx", ".js", ".mjs", ".cjs", ".vue"]);
const RESOLVE_EXT = [".ts", ".tsx", ".js", ".mjs", ".vue", ".d.ts"];
const KEYWORDS = new Set([
  "await",
  "async",
  "return",
  "const",
  "let",
  "var",
  "function",
  "if",
  "else",
  "new",
  "typeof",
  "true",
  "false",
  "null",
  "undefined",
  "void",
  "this",
  "import",
  "export",
  "from",
  "as",
  "of",
  "in",
  "instanceof",
  "break",
  "continue",
  "throw",
  "try",
  "catch",
  "finally",
  "class",
  "extends",
  "static",
  "default",
  "case",
  "switch",
  "for",
  "while",
  "do",
  "yield",
  "delete",
  "type",
]);

function toPosix(p) {
  return String(p || "").split(path.sep).join("/");
}

function walkFiles(dir, out) {
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (_) {
    return out;
  }
  for (const ent of entries) {
    if (ent.name === "node_modules" || ent.name === ".git" || ent.name === "dist") continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) walkFiles(full, out);
    else if (ent.isFile()) out.push(full);
  }
  return out;
}

function readBalanced(source, openIndex, openCh, closeCh) {
  let i = openIndex;
  let depth = 0;
  let state = "code";
  while (i < source.length) {
    const c = source[i];
    const n = source[i + 1];
    if (state === "code") {
      if (c === "/" && n === "/") {
        state = "line";
        i += 2;
        continue;
      }
      if (c === "/" && n === "*") {
        state = "block";
        i += 2;
        continue;
      }
      if (c === "'" || c === '"' || c === "`") {
        state = c;
        i += 1;
        continue;
      }
      if (c === openCh) depth += 1;
      else if (c === closeCh) {
        depth -= 1;
        if (depth === 0) return { start: openIndex, end: i };
      }
      i += 1;
      continue;
    }
    if (state === "line") {
      if (c === "\n") state = "code";
      i += 1;
      continue;
    }
    if (state === "block") {
      if (c === "*" && n === "/") {
        state = "code";
        i += 2;
        continue;
      }
      i += 1;
      continue;
    }
    if (c === "\\" && (state === "'" || state === '"' || state === "`")) {
      i += 2;
      continue;
    }
    if (c === state) state = "code";
    i += 1;
  }
  return null;
}

function keysFromTypeBody(body) {
  const keys = [];
  const re = /(?:^|[,;{\n])\s*(?:readonly\s+)?([A-Za-z_$][\w$]*)\s*\??\s*:/g;
  let m;
  while ((m = re.exec(body))) keys.push(m[1]);
  return keys;
}

function readSubscriptionLoadKeys(source) {
  const text = String(source || "");
  const start = text.search(/static\s+async\s+load\s*\(/);
  if (start < 0) return null;
  const head = text.slice(start, start + 1200);
  const inline = head.match(/\bopts\??\s*:\s*\{/);
  if (inline) {
    const brace = start + head.indexOf(inline[0]) + inline[0].length - 1;
    const span = readBalanced(text, brace, "{", "}");
    if (!span) return null;
    return keysFromTypeBody(text.slice(span.start, span.end + 1));
  }
  const named = head.match(/\bopts\??\s*:\s*([A-Za-z_$][\w$]*)/);
  if (!named) return null;
  const typeName = named[1];
  const aliasRe = new RegExp("(?:type|interface)\\s+" + escapeRegExp(typeName) + "\\b[^\\{]*\\{");
  const alias = aliasRe.exec(text);
  if (!alias) return null;
  const brace = text.indexOf("{", alias.index);
  const span = readBalanced(text, brace, "{", "}");
  if (!span) return null;
  return keysFromTypeBody(text.slice(span.start, span.end + 1));
}

function hostHasMethod(source, name) {
  const re = new RegExp(
    "(?:^|\\n)[ \\t]*(?:(?:public|private|protected|async|static|readonly|override)\\s+)*" +
      escapeRegExp(name) +
      "\\s*\\(",
    "m"
  );
  return re.test(String(source || ""));
}

function indexHostSources(webSrc) {
  const byBase = new Map();
  if (!webSrc || !fs.existsSync(webSrc)) return byBase;
  for (const full of walkFiles(webSrc, [])) {
    const base = path.basename(full);
    const list = byBase.get(base) || [];
    list.push(full);
    byBase.set(base, list);
  }
  return byBase;
}

function resolveExisting(absNoQuery) {
  if (fs.existsSync(absNoQuery)) {
    try {
      if (fs.statSync(absNoQuery).isFile()) return absNoQuery;
      for (const ext of RESOLVE_EXT) {
        const indexFile = path.join(absNoQuery, "index" + ext);
        if (fs.existsSync(indexFile)) return indexFile;
      }
    } catch (_) {}
  }
  const ext = path.extname(absNoQuery);
  if (!ext) {
    for (const add of RESOLVE_EXT) {
      const candidate = absNoQuery + add;
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
    }
  }
  return null;
}

function isInside(parent, child) {
  const rel = path.relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function repairImports(filePath, source, ctx) {
  const changes = [];
  if (!ctx.hostIndex) return { code: source, changes };
  const re = /(?:from\s+|import\s*\(\s*|require\s*\(\s*)(['"])(\.[^'"]+)\1/g;
  let code = source;
  const matches = [];
  let m;
  while ((m = re.exec(source))) {
    matches.push({ index: m.index, spec: m[2], quote: m[1], specAt: m.index + m[0].length - m[2].length - 1 });
  }
  for (let i = matches.length - 1; i >= 0; i--) {
    const item = matches[i];
    if (item.spec.includes("?") || item.spec.includes("*")) continue;
    const resolved = path.resolve(path.dirname(filePath), item.spec);
    if (isInside(ctx.pluginDir, resolved)) continue;
    if (resolveExisting(resolved)) continue;
    const base = path.basename(item.spec);
    const hits = ctx.hostIndex.get(base) || [];
    if (hits.length !== 1) continue;
    let next = toPosix(path.relative(path.dirname(filePath), hits[0]));
    if (!next.startsWith(".")) next = "./" + next;
    if (next === item.spec) continue;
    const at = item.specAt;
    code = code.slice(0, at) + next + code.slice(at + item.spec.length);
    const relFile = toPosix(path.relative(ctx.pluginDir, filePath));
    changes.push(relFile + ": import " + item.spec + " -> " + next);
  }
  return { code, changes: changes.reverse() };
}

function parseObjectProperties(obj) {
  const props = [];
  let i = 1;
  let state = "code";
  let brace = 1;
  let paren = 0;
  let bracket = 0;
  let phase = "seek";
  let propStart = -1;
  let key = "";
  let keyStart = -1;
  let keyEnd = -1;

  function push(end) {
    if (!key || propStart < 0) {
      key = "";
      phase = "seek";
      propStart = -1;
      return;
    }
    props.push({ key, keyStart, keyEnd, start: propStart, end });
    key = "";
    phase = "seek";
    propStart = -1;
  }

  while (i < obj.length) {
    const c = obj[i];
    const n = obj[i + 1];
    if (state === "line") {
      if (c === "\n") state = "code";
      i += 1;
      continue;
    }
    if (state === "block") {
      if (c === "*" && n === "/") {
        state = "code";
        i += 2;
        continue;
      }
      i += 1;
      continue;
    }
    if (state === "'" || state === '"' || state === "`") {
      if (c === "\\") {
        i += 2;
        continue;
      }
      if (c === state) state = "code";
      i += 1;
      continue;
    }
    if (c === "/" && n === "/") {
      state = "line";
      i += 2;
      continue;
    }
    if (c === "/" && n === "*") {
      state = "block";
      i += 2;
      continue;
    }
    if (c === "'" || c === '"' || c === "`") {
      state = c;
      i += 1;
      continue;
    }

    if (c === "{") brace += 1;
    else if (c === "}") {
      brace -= 1;
      if (brace === 0) {
        if (phase === "value") push(i);
        break;
      }
    } else if (c === "(") paren += 1;
    else if (c === ")") paren -= 1;
    else if (c === "[") bracket += 1;
    else if (c === "]") bracket -= 1;

    const top = brace === 1 && paren === 0 && bracket === 0;
    if (top && phase === "seek") {
      if (c === "'" || c === '"') {
        propStart = i;
        const q = c;
        const start = i + 1;
        i += 1;
        while (i < obj.length && obj[i] !== q) {
          if (obj[i] === "\\") i += 2;
          else i += 1;
        }
        key = obj.slice(start, i);
        keyStart = propStart;
        keyEnd = Math.min(obj.length, i + 1);
        phase = "afterKey";
      } else if (/[A-Za-z_$]/.test(c)) {
        propStart = i;
        keyStart = i;
        let j = i + 1;
        while (j < obj.length && /[\w$]/.test(obj[j])) j += 1;
        keyEnd = j;
        key = obj.slice(keyStart, keyEnd);
        phase = "afterKey";
        i = j - 1;
      } else if (c === "." && n === "." && obj[i + 2] === ".") {
        phase = "spread";
        propStart = i;
        key = "";
      }
    } else if (top && phase === "afterKey") {
      if (c === ":") phase = "value";
      else if (c === ",") push(i + 1);
    } else if (top && (phase === "value" || phase === "spread") && c === ",") {
      push(i + 1);
    }
    i += 1;
  }
  return props;
}

function rewriteLoadObject(obj, hostKeys) {
  if (!Array.isArray(hostKeys) || hostKeys.includes("token")) {
    return { text: obj, removed: [] };
  }
  const props = parseObjectProperties(obj);
  const tokenProp = props.find((p) => p.key === "token");
  if (!tokenProp) return { text: obj, removed: [] };
  const hasMission = props.some((p) => p.key === "missiontoken");
  if (hostKeys.includes("missiontoken") && !hasMission) {
    return {
      text: obj.slice(0, tokenProp.keyStart) + "missiontoken" + obj.slice(tokenProp.keyEnd),
      removed: [],
      renamed: true,
    };
  }
  const removed = [obj.slice(tokenProp.start, tokenProp.end)];
  let cutStart = tokenProp.start;
  let cutEnd = tokenProp.end;
  const lineBreak = obj.lastIndexOf("\n", cutStart - 1);
  if (lineBreak >= 0 && obj.slice(lineBreak + 1, cutStart).trim() === "") cutStart = lineBreak + 1;
  if (cutEnd < obj.length && obj[cutEnd] !== "}") {
    while (cutEnd < obj.length && /[ \t]/.test(obj[cutEnd])) cutEnd += 1;
    if (obj[cutEnd] === "\r") cutEnd += 1;
    if (obj[cutEnd] === "\n") cutEnd += 1;
  }
  if (cutStart > 1 && obj[cutEnd] === "}" && obj[cutStart - 1] === ",") cutStart -= 1;
  return {
    text: obj.slice(0, cutStart) + obj.slice(cutEnd),
    removed,
    renamed: false,
  };
}

function findLoadCalls(source, localName) {
  const calls = [];
  const needle = localName + ".load";
  let from = 0;
  while (from < source.length) {
    const at = source.indexOf(needle, from);
    if (at < 0) break;
    const before = at > 0 ? source[at - 1] : "";
    if (before && /[\w$]/.test(before)) {
      from = at + needle.length;
      continue;
    }
    let i = at + needle.length;
    while (i < source.length && /\s/.test(source[i])) i += 1;
    if (source[i] !== "(") {
      from = at + needle.length;
      continue;
    }
    const span = readBalanced(source, i, "(", ")");
    if (!span) break;
    calls.push({ start: at, paren: span });
    from = span.end + 1;
  }
  return calls;
}

function splitTopLevelArgs(inner) {
  const args = [];
  let state = "code";
  let brace = 0;
  let paren = 0;
  let bracket = 0;
  let start = 0;
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i];
    const n = inner[i + 1];
    if (state === "line") {
      if (c === "\n") state = "code";
      continue;
    }
    if (state === "block") {
      if (c === "*" && n === "/") {
        state = "code";
        i += 1;
      }
      continue;
    }
    if (state === "'" || state === '"' || state === "`") {
      if (c === "\\") {
        i += 1;
        continue;
      }
      if (c === state) state = "code";
      continue;
    }
    if (c === "/" && n === "/") {
      state = "line";
      i += 1;
      continue;
    }
    if (c === "/" && n === "*") {
      state = "block";
      i += 1;
      continue;
    }
    if (c === "'" || c === '"' || c === "`") {
      state = c;
      continue;
    }
    if (c === "{") brace += 1;
    else if (c === "}") brace -= 1;
    else if (c === "(") paren += 1;
    else if (c === ")") paren -= 1;
    else if (c === "[") bracket += 1;
    else if (c === "]") bracket -= 1;
    else if (c === "," && brace === 0 && paren === 0 && bracket === 0) {
      args.push({ start, end: i });
      start = i + 1;
    }
  }
  args.push({ start, end: inner.length });
  return args;
}

function subscriptionLocalName(source) {
  const re = /import\s+([A-Za-z_$][\w$]*)\s+from\s+['"][^'"]*\/subscription(?:\.ts)?['"]/;
  const m = re.exec(source);
  return m ? m[1] : null;
}

function rewriteSubscriptionLoad(filePath, source, ctx) {
  const changes = [];
  const removedChunks = [];
  if (!Array.isArray(ctx.loadKeys)) return { code: source, changes, removedChunks };
  const localName = subscriptionLocalName(source);
  if (!localName) return { code: source, changes, removedChunks };
  const calls = findLoadCalls(source, localName);
  let code = source;
  for (let i = calls.length - 1; i >= 0; i--) {
    const call = calls[i];
    const inner = code.slice(call.paren.start + 1, call.paren.end);
    const args = splitTopLevelArgs(inner);
    if (args.length < 2) continue;
    const arg = args[1];
    const raw = inner.slice(arg.start, arg.end);
    const lead = raw.match(/^\s*/)[0];
    const trail = raw.match(/\s*$/)[0];
    const body = raw.slice(lead.length, raw.length - trail.length);
    if (!body.startsWith("{")) continue;
    const span = readBalanced(body, 0, "{", "}");
    if (!span || span.end !== body.length - 1) continue;
    const edited = rewriteLoadObject(body, ctx.loadKeys);
    if (edited.text === body) continue;
    const relFile = toPosix(path.relative(ctx.pluginDir, filePath));
    if (edited.renamed) {
      changes.push(relFile + ": Subscription.load option token -> missiontoken");
    } else {
      changes.push(relFile + ": dropped Subscription.load session token (host no longer accepts it)");
      removedChunks.push(...edited.removed);
    }
    const nextInner = inner.slice(0, arg.start) + lead + edited.text + trail + inner.slice(arg.end);
    code = code.slice(0, call.paren.start + 1) + nextInner + code.slice(call.paren.end);
  }
  return { code, changes: changes.reverse(), removedChunks };
}

function rewriteConnReconnect(filePath, source, ctx) {
  if (!ctx.rewriteReconnect) return { code: source, changes: [] };
  const re = /(\bconn\??)\.reconnect\s*\(/g;
  if (!re.test(source)) return { code: source, changes: [] };
  const code = source.replace(/(\bconn\??)\.reconnect\s*\(/g, "$1.connect(");
  const relFile = toPosix(path.relative(ctx.pluginDir, filePath));
  return {
    code,
    changes: [relFile + ": conn.reconnect -> conn.connect"],
  };
}

function countIdent(source, name) {
  const re = new RegExp("\\b" + escapeRegExp(name) + "\\b", "g");
  const m = source.match(re);
  return m ? m.length : 0;
}

function identifiersIn(text) {
  const ids = [];
  const re = /\b([A-Za-z_$][\w$]*)\b/g;
  let m;
  while ((m = re.exec(text))) {
    if (!KEYWORDS.has(m[1]) && !ids.includes(m[1])) ids.push(m[1]);
  }
  return ids;
}

function removeFunctionDeclaration(source, name) {
  const re = new RegExp("(?:^|\\n)[ \\t]*(?:async\\s+)?function\\s+" + escapeRegExp(name) + "\\s*\\(");
  const m = re.exec(source);
  if (!m) return null;
  const lineStart = source.lastIndexOf("\n", m.index) + 1;
  const prefix = source.slice(lineStart, m.index + m[0].length);
  if (/\bexport\b/.test(prefix)) return null;
  const parenAt = source.indexOf("(", m.index);
  const params = readBalanced(source, parenAt, "(", ")");
  if (!params) return null;
  let i = params.end + 1;
  while (i < source.length && /\s/.test(source[i])) i += 1;
  if (source[i] === ":") {
    i += 1;
    let angle = 0;
    let paren = 0;
    let bracket = 0;
    while (i < source.length) {
      const c = source[i];
      if (c === "<") angle += 1;
      else if (c === ">") angle = Math.max(0, angle - 1);
      else if (c === "(") paren += 1;
      else if (c === ")") paren = Math.max(0, paren - 1);
      else if (c === "[") bracket += 1;
      else if (c === "]") bracket = Math.max(0, bracket - 1);
      else if (c === "{" && angle === 0 && paren === 0 && bracket === 0) {
        const typed = readBalanced(source, i, "{", "}");
        if (!typed) return null;
        let j = typed.end + 1;
        while (j < source.length && /\s/.test(source[j])) j += 1;
        if (source[j] === "{") {
          i = j;
          break;
        }
        break;
      }
      i += 1;
    }
  }
  if (source[i] !== "{") return null;
  const body = readBalanced(source, i, "{", "}");
  if (!body) return null;
  let end = body.end + 1;
  if (source[end] === "\r") end += 1;
  if (source[end] === "\n") end += 1;
  return {
    code: source.slice(0, lineStart) + source.slice(end),
    body: source.slice(body.start, body.end + 1),
  };
}

function specifierLocal(part) {
  const t = String(part || "").trim();
  if (!t) return "";
  const as = t.split(/\s+as\s+/);
  return (as.length > 1 ? as[as.length - 1] : as[0]).trim();
}

function splitSpecifiers(inner) {
  const parts = [];
  let state = "code";
  let depth = 0;
  let start = 0;
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i];
    const n = inner[i + 1];
    if (state === "'" || state === '"' || state === "`") {
      if (c === "\\") {
        i += 1;
        continue;
      }
      if (c === state) state = "code";
      continue;
    }
    if (c === "'" || c === '"' || c === "`") {
      state = c;
      continue;
    }
    if (c === "{" || c === "(" || c === "[") depth += 1;
    else if (c === "}" || c === ")" || c === "]") depth -= 1;
    else if (c === "," && depth === 0) {
      parts.push(inner.slice(start, i));
      start = i + 1;
    }
    void n;
  }
  parts.push(inner.slice(start));
  return parts;
}

function importBindings(clause) {
  const text = String(clause || "").trim();
  const bindings = [];
  const brace = text.indexOf("{");
  if (brace >= 0) {
    const end = text.lastIndexOf("}");
    const inner = text.slice(brace + 1, end);
    for (const part of splitSpecifiers(inner)) {
      const local = specifierLocal(part);
      if (local) bindings.push(local);
    }
    const before = text.slice(0, brace).replace(/,$/, "").trim();
    if (before) bindings.unshift(before.split(/\s+/).pop());
    return bindings.filter(Boolean);
  }
  if (text) bindings.push(text.split(/\s+/)[0]);
  return bindings.filter(Boolean);
}

function stripUnusedImport(source, name) {
  if (countIdent(source, name) !== 1) return source;
  const re = /(^|\n)([ \t]*import\s+(?:type\s+)?)([\s\S]*?)\s+from\s+(['"][^'"]+['"])\s*;?[ \t]*(?:\r?\n|$)/g;
  let match;
  while ((match = re.exec(source))) {
    const clause = match[3];
    const bindings = importBindings(clause);
    if (!bindings.includes(name)) continue;
    const fullStart = match.index + (match[1] === "\n" ? 1 : 0);
    const fullEnd = match.index + match[0].length;
    if (bindings.length === 1) {
      return source.slice(0, fullStart) + source.slice(fullEnd);
    }
    const brace = clause.indexOf("{");
    const endBrace = clause.lastIndexOf("}");
    if (brace < 0 || endBrace < 0) return source;
    const kept = splitSpecifiers(clause.slice(brace + 1, endBrace)).filter((part) => specifierLocal(part) !== name);
    const before = clause.slice(0, brace).trim();
    const nextClause = (before ? before.replace(/,$/, "").trim() + " " : "") + "{ " + kept.map((p) => p.trim()).join(", ") + " }";
    const rebuilt =
      source.slice(0, fullStart) +
      match[2].replace(/^\s*/, (s) => s) +
      nextClause +
      " from " +
      match[4] +
      ";\n" +
      source.slice(fullEnd);
    return rebuilt;
  }
  return source;
}

function stripUnreferencedHelpers(source, seeds) {
  let code = source;
  let names = Array.isArray(seeds) ? seeds.filter((n) => n && !KEYWORDS.has(n)) : [];
  const seen = new Set();
  let guard = 0;
  while (names.length && guard < 30) {
    guard += 1;
    const next = [];
    for (const name of names) {
      if (seen.has(name)) continue;
      if (countIdent(code, name) !== 1) continue;
      const removed = removeFunctionDeclaration(code, name);
      if (!removed) continue;
      seen.add(name);
      code = removed.code;
      for (const id of identifiersIn(removed.body)) {
        if (!seen.has(id)) next.push(id);
      }
    }
    for (const name of next) {
      if (countIdent(code, name) === 1) code = stripUnusedImport(code, name);
    }
    names = next;
  }
  for (const name of seeds || []) {
    if (countIdent(code, name) === 1) code = stripUnusedImport(code, name);
  }
  return code;
}

function transformCode(filePath, source, ctx) {
  const changes = [];
  let code = source;
  const imports = repairImports(filePath, code, ctx);
  code = imports.code;
  changes.push(...imports.changes);
  const loads = rewriteSubscriptionLoad(filePath, code, ctx);
  code = loads.code;
  changes.push(...loads.changes);
  const conn = rewriteConnReconnect(filePath, code, ctx);
  code = conn.code;
  changes.push(...conn.changes);
  const seeds = [];
  for (const chunk of loads.removedChunks || []) seeds.push(...identifiersIn(chunk));
  if (seeds.length) code = stripUnreferencedHelpers(code, seeds);
  return { code, changes };
}

function transformFile(filePath, source, ctx) {
  if (!filePath.endsWith(".vue")) return transformCode(filePath, source, ctx);
  const changes = [];
  const re = /<script\b([^>]*)>([\s\S]*?)<\/script[^>]*>/gi;
  let code = "";
  let last = 0;
  let m;
  while ((m = re.exec(source))) {
    const updated = transformCode(filePath, m[2], ctx);
    changes.push(...updated.changes);
    code += source.slice(last, m.index) + "<script" + m[1] + ">" + updated.code + "</script>";
    last = m.index + m[0].length;
  }
  code += source.slice(last);
  if (last === 0) return { code: source, changes: [] };
  return { code, changes };
}

function alignPluginDir(pluginDir, ctx) {
  const changes = [];
  const local = Object.assign({}, ctx, { pluginDir });
  for (const file of walkFiles(pluginDir, [])) {
    if (!SOURCE_EXT.has(path.extname(file).toLowerCase())) continue;
    let text = "";
    try {
      text = fs.readFileSync(file, "utf8");
    } catch (_) {
      continue;
    }
    const updated = transformFile(file, text, local);
    if (updated.code !== text) {
      fs.writeFileSync(file, updated.code);
      changes.push(...updated.changes);
    }
  }
  return changes;
}

function relaxHostPluginLint(webDir) {
  const pkgPath = path.join(webDir, "package.json");
  if (!fs.existsSync(pkgPath)) return [];
  let text = "";
  try {
    text = fs.readFileSync(pkgPath, "utf8");
  } catch (_) {
    return [];
  }
  const next = text.replace(/("lint"\s*:\s*")((?:\\.|[^"\\])*)(")/, (full, open, script, close) => {
    if (!script.includes("./plugins")) return full;
    const updated = script.replace(/(?:^|\s)\.\/plugins\/?(?=\s|$)/g, "").replace(/[ \t]{2,}/g, " ").trim();
    if (!updated || updated === script) return full;
    return open + updated + close;
  });
  if (next === text) return [];
  fs.writeFileSync(pkgPath, next);
  return [webRelLabel(webDir) + "/package.json: image lint no longer includes marketplace plugin files"];
}

function webRelLabel(webDir) {
  const norm = path.resolve(String(webDir || "")).replace(/\\/g, "/");
  if (norm.endsWith("/app")) return "app";
  return "api/web";
}

const MARKETPLACE_TSCONFIG = "tsconfig.marketplace.json";

function marketplaceTsconfigText() {
  return JSON.stringify({
    extends: "./tsconfig.json",
    exclude: ["plugins", "node_modules", "dist"],
  }, null, 2) + "\n";
}

function relaxHostPluginCheck(webDir) {
  const pkgPath = path.join(webDir, "package.json");
  if (!fs.existsSync(pkgPath)) return [];
  let text = "";
  try {
    text = fs.readFileSync(pkgPath, "utf8");
  } catch (_) {
    return [];
  }
  const changes = [];
  const next = text.replace(/("check"\s*:\s*")((?:\\.|[^"\\])*)(")/, (full, open, script, close) => {
    if (!/\bvue-tsc\b/.test(script) || script.includes(MARKETPLACE_TSCONFIG)) return full;
    const stripped = script.replace(/(?:--project|-p)\s+\S+/g, " ").replace(/[ \t]{2,}/g, " ").trim();
    const updated = stripped.replace(/\bvue-tsc\b/, "vue-tsc --project " + MARKETPLACE_TSCONFIG);
    if (!updated || updated === script) return full;
    return open + updated + close;
  });
  if (next !== text) {
    fs.writeFileSync(pkgPath, next);
    changes.push(webRelLabel(webDir) + "/package.json: image typecheck no longer includes marketplace plugin files");
  }
  if (!next.includes(MARKETPLACE_TSCONFIG)) return changes;
  const overlayPath = path.join(webDir, MARKETPLACE_TSCONFIG);
  const overlay = marketplaceTsconfigText();
  let existing = "";
  try {
    if (fs.existsSync(overlayPath)) existing = fs.readFileSync(overlayPath, "utf8");
  } catch (_) {
    return changes;
  }
  if (existing === overlay) return changes;
  fs.writeFileSync(overlayPath, overlay);
  changes.push(webRelLabel(webDir) + "/" + MARKETPLACE_TSCONFIG + ": typecheck excludes marketplace plugin files");
  return changes;
}

function pluginIgnoreBlock(pluginNames) {
  const patterns = (pluginNames || []).map((n) => "plugins/" + n + "/**");
  const list = patterns.map((p) => "'" + String(p).replace(/'/g, "") + "'").join(", ");
  return "    /* cloudtak-marketplace-plugins */\n    { ignores: [" + list + "] },";
}

function safePluginDirName(name) {
  const n = String(name || "").trim();
  if (!n || n === "." || n === ".." || n.includes("/") || n.includes("\\")) return "";
  if (!/^[A-Za-z0-9._-]+$/.test(n)) return "";
  return n;
}

function listInstalledPluginDirs(pluginsDir) {
  if (!pluginsDir || !fs.existsSync(pluginsDir)) return [];
  let entries = [];
  try {
    entries = fs.readdirSync(pluginsDir, { withFileTypes: true });
  } catch (_) {
    return [];
  }
  const names = [];
  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    const n = safePluginDirName(ent.name);
    if (n) names.push(n);
  }
  names.sort();
  return names;
}

function parseJsonc(text) {
  const stripped = String(text || "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "")
    .replace(/,\s*([}\]])/g, "$1");
  return JSON.parse(stripped);
}

function insertEslintIgnoreBlock(config, block) {
  // CloudTAK 13.x app uses `export default ts.config(`; older/docs use tseslint.config(
  // or a bare array. Match any of those so marketplace plugin ignores actually apply.
  const needles = [
    "export default tseslint.config(",
    "export default ts.config(",
    "export default defineConfig(",
  ];
  for (const needle of needles) {
    const at = config.indexOf(needle);
    if (at >= 0) {
      return config.slice(0, at + needle.length) + "\n" + block + config.slice(at + needle.length);
    }
  }
  const generic = config.match(/export\s+default\s+[A-Za-z_$][\w$]*\.config\s*\(/);
  if (generic && typeof generic.index === "number") {
    const at = generic.index + generic[0].length;
    return config.slice(0, at) + "\n" + block + config.slice(at);
  }
  const needleArr = "export default [";
  const atArr = config.indexOf(needleArr);
  if (atArr >= 0) {
    return config.slice(0, atArr + needleArr.length) + "\n" + block + config.slice(atArr + needleArr.length);
  }
  return null;
}

function shieldAppPluginEslint(webDir, pluginNames) {
  const configPath = path.join(webDir, "eslint.config.js");
  if (!fs.existsSync(configPath)) return [];
  let config = "";
  try {
    config = fs.readFileSync(configPath, "utf8");
  } catch (_) {
    return [];
  }
  const names = (pluginNames || []).map(safePluginDirName).filter(Boolean);
  names.sort();
  const blockRe = /[ \t]*\/\* cloudtak-marketplace-plugins \*\/\r?\n[ \t]*\{ ignores: \[[^\]]*\] \},/;
  let next = config;
  if (!names.length) {
    if (!blockRe.test(config)) return [];
    next = config.replace(blockRe, "");
  } else {
    const block = pluginIgnoreBlock(names);
    if (blockRe.test(config)) next = config.replace(blockRe, block);
    else {
      const inserted = insertEslintIgnoreBlock(config, block);
      if (inserted == null) return [];
      next = inserted;
    }
  }
  if (next === config) return [];
  fs.writeFileSync(configPath, next);
  return ["app/eslint.config.js: image lint ignores marketplace plugin dirs"];
}

function shieldAppPluginTsconfig(webDir, pluginNames) {
  const configPath = path.join(webDir, "tsconfig.json");
  if (!fs.existsSync(configPath)) return [];
  let text = "";
  try {
    text = fs.readFileSync(configPath, "utf8");
  } catch (_) {
    return [];
  }
  let data;
  try {
    data = parseJsonc(text);
  } catch (_) {
    return [];
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) return [];
  const names = (pluginNames || []).map(safePluginDirName).filter(Boolean);
  names.sort();
  const want = names.map((n) => "plugins/" + n);
  const exclude = Array.isArray(data.exclude) ? data.exclude.map((x) => String(x)) : [];
  const nextExclude = exclude.slice();
  let changed = false;
  for (const entry of want) {
    if (nextExclude.includes(entry)) continue;
    nextExclude.push(entry);
    changed = true;
  }
  if (!changed) return [];
  data.exclude = nextExclude;
  fs.writeFileSync(configPath, JSON.stringify(data, null, 2) + "\n");
  return ["app/tsconfig.json: typecheck excludes marketplace plugin dirs"];
}

/**
 * Patterns older marketplace builds injected into API lint configs.
 * Cleared for in-range plugins (#133/#144). Re-added only while quarantining
 * an installed plugin whose declared CloudTAK range does not include this host (#146).
 */
const LEGACY_MARKETPLACE_API_LINT_IGNORES = [
  "stateless/routes/plugin-*.ts",
  "stateless/routes/replay.ts",
  "stateless/lib/replay*.ts",
  "stateless/lib/retention/replay.ts",
  "stateful/lib/replay*.ts",
  "test/replay*.ts",
];

const MARKETPLACE_ROUTES_ESLINT_BLOCK_RE =
  /[ \t]*\/\* cloudtak-marketplace-routes \*\/\r?\n[ \t]*\{ ignores: \[[^\]]*\] \},?\r?\n?/;

/** Full-line // @ts-nocheck (optional trailing text). OXLint ban-ts-comment fails the image build. */
const TS_NOCHECK_LINE_RE = /^[ \t]*\/\/[ \t]*@ts-nocheck\b[^\n]*\r?\n?/gm;

function walkTsFiles(dir, relBase, out) {
  if (!dir || !fs.existsSync(dir)) return;
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (_) {
    return;
  }
  for (const ent of entries) {
    if (ent.name === "node_modules" || ent.name === "dist") continue;
    const rel = relBase ? relBase + "/" + ent.name : ent.name;
    const abs = path.join(dir, ent.name);
    if (ent.isDirectory()) walkTsFiles(abs, rel, out);
    else if (ent.isFile() && ent.name.endsWith(".ts")) out.push({ abs, rel });
  }
}

function stripTsNoCheckText(text) {
  return String(text || "").replace(TS_NOCHECK_LINE_RE, "");
}

function compareCloudtakVersions(a, b) {
  const parts = (v) =>
    String(v || "")
      .trim()
      .replace(/^v/i, "")
      .split(/[-+]/)[0]
      .split(".")
      .map((p) => {
        const n = parseInt(String(p).replace(/[^0-9].*$/, ""), 10);
        return Number.isFinite(n) ? n : 0;
      });
  const aa = parts(a);
  const bb = parts(b);
  const n = Math.max(aa.length, bb.length);
  for (let i = 0; i < n; i += 1) {
    const da = aa[i] || 0;
    const db = bb[i] || 0;
    if (da < db) return -1;
    if (da > db) return 1;
  }
  return 0;
}

/** "above" | "below" when version is outside range; "" when in range or unknown. */
function cloudtakRangeMismatch(version, range) {
  if (!version || !range || !range.min) return "";
  if (compareCloudtakVersions(version, range.min) < 0) return "below";
  if (range.max && compareCloudtakVersions(version, range.max) > 0) return "above";
  return "";
}

function parsePluginCloudtakRange(text) {
  const s = String(text || "");
  const patterns = [
    /supported CloudTAK:\s*v?(\d+(?:\.\d+)*)\s+through\s+v?(\d+(?:\.\d+)*)/i,
    /supports CloudTAK\s+v?(\d+(?:\.\d+)*)\s*-\s*v?(\d+(?:\.\d+)*)/i,
  ];
  for (const re of patterns) {
    const m = s.match(re);
    if (m) return { min: m[1], max: m[2] };
  }
  const minOnly =
    s.match(/Minimum CloudTAK:?\**:?\s*v?(\d+(?:\.\d+)*)/i) ||
    s.match(/^\s*(?:export\s+)?MIN_CLOUDTAK\s*=\s*["']?v?(\d+(?:\.\d+)*)/im);
  return minOnly ? { min: minOnly[1], max: null } : null;
}

function readCloudtakCheckoutVersion(ctRoot) {
  const root = String(ctRoot || "").trim();
  if (!root) return "";
  let found = "";
  for (const rel of ["package.json", "app/package.json", "api/package.json"]) {
    const f = path.join(root, rel);
    if (!fs.existsSync(f)) continue;
    try {
      const data = JSON.parse(fs.readFileSync(f, "utf8"));
      const v = data && typeof data.version === "string" ? data.version.trim() : "";
      if (!v) continue;
      if (!found) found = v;
      else if (found !== v) return "";
    } catch (_) {}
  }
  return found;
}

/** OXLint ignorePatterns for one installed plugin's copied API files. */
function pluginApiLintIgnorePatterns(pluginName) {
  const name = safePluginDirName(pluginName);
  if (!name) return [];
  const patterns = [
    `stateless/routes/${name}.ts`,
    `stateless/routes/plugin-${name}.ts`,
    `stateless/lib/${name}*.ts`,
    `stateless/lib/retention/${name}.ts`,
    `stateful/lib/${name}*.ts`,
    `test/${name}*.ts`,
  ];
  // Replay also ships retention helpers under the historical LEGACY list.
  // Do not re-add the blanket plugin-*.ts ignore — that would hide in-range plugins.
  if (name === "replay") {
    for (const p of LEGACY_MARKETPLACE_API_LINT_IGNORES) {
      if (p.includes("plugin-*")) continue;
      if (!patterns.includes(p)) patterns.push(p);
    }
  }
  return patterns;
}

function findPluginInstallScript(ctRoot, pluginName) {
  const name = safePluginDirName(pluginName);
  if (!name) return "";
  const home = typeof os.homedir === "function" ? os.homedir() : "";
  const candidates = [
    home ? path.join(home, ".cache", "cloudtak-marketplace", name, "install.sh") : "",
    path.join(ctRoot, "cloudtak-marketplace-plugins", name, "install.sh"),
    path.join(ctRoot, "app", "plugins", name, "install.sh"),
    path.join(ctRoot, "api", "web", "plugins", name, "install.sh"),
  ].filter(Boolean);
  for (const f of candidates) {
    if (fs.existsSync(f)) return f;
  }
  return "";
}

/**
 * Installed plugin dirs whose install.sh CloudTAK range does not include this checkout.
 * Those plugins must not poison a shared API image rebuild (#146).
 */
function listOutOfRangeInstalledPlugins(ctRoot, pluginNames) {
  const host = readCloudtakCheckoutVersion(ctRoot);
  if (!host) return [];
  const names = Array.isArray(pluginNames) ? pluginNames : [];
  const out = [];
  for (const name of names) {
    const sh = findPluginInstallScript(ctRoot, name);
    if (!sh) continue;
    let text = "";
    try {
      text = fs.readFileSync(sh, "utf8");
    } catch (_) {
      continue;
    }
    const range = parsePluginCloudtakRange(text);
    if (!range) continue;
    const mismatch = cloudtakRangeMismatch(host, range);
    if (!mismatch) continue;
    out.push({
      name: safePluginDirName(name),
      host,
      range,
      mismatch,
      installSh: sh,
      patterns: pluginApiLintIgnorePatterns(name),
    });
  }
  return out.filter((row) => row.name);
}

function relMatchesQuarantine(rel, pluginNames) {
  const names = (pluginNames || []).map((n) => String(n || "").toLowerCase()).filter(Boolean);
  if (!names.length) return false;
  const base = path.basename(String(rel || ""), ".ts").toLowerCase();
  const full = String(rel || "").replace(/\\/g, "/").toLowerCase();
  for (const name of names) {
    if (base === name || base === `plugin-${name}` || base.startsWith(`${name}-`) || base.startsWith(`${name}.`)) {
      return true;
    }
    if (
      full === `${name}.ts` ||
      full.endsWith(`/${name}.ts`) ||
      full.includes(`/${name}/`) ||
      full.includes(`/${name}-`) ||
      full.includes(`/plugin-${name}.`)
    ) {
      return true;
    }
    if (name === "replay" && /(^|\/)replay/.test(full)) return true;
  }
  return false;
}

/**
 * Drop leftover // @ts-nocheck from marketplace-copied API TS.
 * Pre-2.0.38 injected the pragma; some plugins (e.g. d4h) still ship it. Either form
 * trips CloudTAK 13.124+ OXLint ban-ts-comment and blocks every later marketplace job.
 * Skip files owned by out-of-range quarantined plugins (#146).
 */
function stripMarketplaceTsNoCheck(apiDir, opts = {}) {
  const changes = [];
  if (!apiDir || !fs.existsSync(apiDir)) return changes;
  const skipPlugins = Array.isArray(opts.quarantinePluginNames) ? opts.quarantinePluginNames : [];
  const found = [];
  for (const dirRel of ["stateless/routes", "stateless/lib", "stateful/lib", "common", "test"]) {
    walkTsFiles(path.join(apiDir, dirRel), dirRel, found);
  }
  for (const row of found) {
    if (relMatchesQuarantine(row.rel, skipPlugins)) continue;
    let text = "";
    try {
      text = fs.readFileSync(row.abs, "utf8");
    } catch (_) {
      continue;
    }
    if (!/@ts-nocheck\b/.test(text.slice(0, 4000))) continue;
    const next = stripTsNoCheckText(text);
    if (next === text) continue;
    try {
      fs.writeFileSync(row.abs, next);
    } catch (_) {
      continue;
    }
    changes.push("api/" + row.rel + ": stripped @ts-nocheck for CloudTAK OXLint");
  }
  return changes;
}

/** Ensure OXLint ignorePatterns include quarantine entries (idempotent). */
function ensureOxlintIgnorePatterns(apiDir, patterns) {
  const changes = [];
  const want = (patterns || []).filter(Boolean);
  if (!apiDir || !want.length) return changes;
  const configPath = path.join(apiDir, ".oxlintrc.json");
  if (!fs.existsSync(configPath)) return changes;
  let config = null;
  try {
    config = JSON.parse(fs.readFileSync(configPath, "utf8"));
  } catch (_) {
    return changes;
  }
  if (!config || typeof config !== "object" || Array.isArray(config)) return changes;
  const have = Array.isArray(config.ignorePatterns) ? config.ignorePatterns.slice() : [];
  let changed = false;
  for (const p of want) {
    if (have.includes(p)) continue;
    have.push(p);
    changed = true;
  }
  if (!changed) return changes;
  config.ignorePatterns = have;
  fs.writeFileSync(configPath, JSON.stringify(config, null, 4) + "\n");
  changes.push(
    "api/.oxlintrc.json: left out-of-range plugin API files out of image lint (" + want.join(", ") + ")"
  );
  return changes;
}

/**
 * CloudTAK 13.124+ API routes must pass OXLint as first-class API code.
 * Marketplace must not inject // @ts-nocheck, eslint-disable, or lint ignorePatterns for
 * in-range plugins. Clear leftovers from older marketplace deploys, strip remaining
 * @ts-nocheck so ban-ts-comment cannot fail the image build, then re-ignore only the
 * API files of installed plugins whose CloudTAK range does not include this host (#146).
 */
function clearMarketplaceServerLintSkips(apiDir, opts = {}) {
  const changes = [];
  const ownedList = path.join(apiDir, ".marketplace-owned-ts");
  try {
    if (fs.existsSync(ownedList)) {
      fs.unlinkSync(ownedList);
      changes.push("api/.marketplace-owned-ts: removed (marketplace no longer marks API TS for lint skip)");
    }
  } catch (_) {}
  changes.push(...stripMarketplaceTsNoCheck(apiDir, opts));
  changes.push(...clearApiEslintRouteIgnores(apiDir));
  changes.push(...clearApiOxlintRouteIgnores(apiDir, opts));
  const quarantinePatterns = Array.isArray(opts.quarantinePatterns) ? opts.quarantinePatterns : [];
  changes.push(...ensureOxlintIgnorePatterns(apiDir, quarantinePatterns));
  return changes;
}

/** @deprecated name kept for callers; clears legacy skips instead of relaxing lint. */
function relaxMarketplaceServerRoutes(apiDir, opts) {
  return clearMarketplaceServerLintSkips(apiDir, opts);
}

function clearApiEslintRouteIgnores(apiDir) {
  const changes = [];
  const configPath = path.join(apiDir, "eslint.config.js");
  if (!fs.existsSync(configPath)) return changes;
  let config = "";
  try {
    config = fs.readFileSync(configPath, "utf8");
  } catch (_) {
    return changes;
  }
  if (!MARKETPLACE_ROUTES_ESLINT_BLOCK_RE.test(config)) return changes;
  const next = config.replace(MARKETPLACE_ROUTES_ESLINT_BLOCK_RE, "");
  if (next === config) return changes;
  fs.writeFileSync(configPath, next);
  changes.push("api/eslint.config.js: removed marketplace server-route lint ignores");
  return changes;
}

function clearApiOxlintRouteIgnores(apiDir, opts = {}) {
  const changes = [];
  const configPath = path.join(apiDir, ".oxlintrc.json");
  if (!fs.existsSync(configPath)) return changes;
  let config = null;
  try {
    config = JSON.parse(fs.readFileSync(configPath, "utf8"));
  } catch (_) {
    return changes;
  }
  if (!config || typeof config !== "object" || Array.isArray(config)) return changes;
  const have = Array.isArray(config.ignorePatterns) ? config.ignorePatterns : [];
  if (!have.length) return changes;
  const keep = new Set(Array.isArray(opts.quarantinePatterns) ? opts.quarantinePatterns : []);
  const drop = new Set(LEGACY_MARKETPLACE_API_LINT_IGNORES.filter((p) => !keep.has(p)));
  const next = have.filter((p) => !drop.has(p));
  if (next.length === have.length) return changes;
  config.ignorePatterns = next;
  fs.writeFileSync(configPath, JSON.stringify(config, null, 4) + "\n");
  changes.push("api/.oxlintrc.json: removed marketplace server-route lint ignores");
  return changes;
}

function indentOf(line) {
  const m = String(line || "").match(/^[ \t]*/);
  return m ? m[0].length : 0;
}

function composeServiceNames(text) {
  const lines = String(text || "").split(/\r?\n/);
  let inServices = false;
  let serviceIndent = null;
  const names = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    if (!inServices) {
      if (/^services:\s*(?:#.*)?$/.test(trimmed)) inServices = true;
      continue;
    }
    if (/^\S/.test(line)) break;
    const m = line.match(/^[ \t]+([A-Za-z0-9._-]+):\s*(?:#.*)?$/);
    if (!m) continue;
    const indent = indentOf(line);
    if (serviceIndent == null) serviceIndent = indent;
    if (indent === serviceIndent) names.push(m[1]);
    else if (indent < serviceIndent) break;
  }
  return names;
}

function resolveDepName(name, known, project) {
  const raw = String(name || "").replace(/^['"]|['"]$/g, "");
  if (!raw) return "";
  if (known.has(raw)) return raw;
  const matchTail = (prefix) => {
    if (!prefix || !raw.toLowerCase().startsWith(prefix)) return "";
    const tail = raw.slice(prefix.length);
    if (!tail) return "";
    for (const svc of known) {
      if (svc.toLowerCase() === tail.toLowerCase()) return svc;
    }
    return "";
  };
  const projectPrefix = project
    ? String(project).replace(/\/+$/, "").split(/[\\/]/).pop().toLowerCase() + "-"
    : "";
  const viaProject = matchTail(projectPrefix);
  if (viaProject) return viaProject;
  // Plugin overlays always use cloudtak-* names; stack folders are often not "CloudTAK".
  if (projectPrefix !== "cloudtak-") {
    const viaCloudtak = matchTail("cloudtak-");
    if (viaCloudtak) return viaCloudtak;
  }
  return "";
}

function filterDependsEntries(block, known, project, notes) {
  const kept = [];
  const seen = new Set();
  let i = 0;
  while (i < block.length) {
    const line = block[i];
    if (!line.trim() || line.trim().startsWith("#")) {
      i += 1;
      continue;
    }
    const list = line.match(/^([ \t]*)-\s+([^:#\s]+)\s*(?:#.*)?$/);
    if (list) {
      const name = list[2].replace(/^['"]|['"]$/g, "");
      const resolved = resolveDepName(name, known, project);
      if (!resolved) notes.push("dropped " + name);
      else if (!seen.has(resolved)) {
        seen.add(resolved);
        if (resolved !== name) notes.push(name + " -> " + resolved);
        kept.push(list[1] + "- " + resolved);
      }
      i += 1;
      continue;
    }
    const map = line.match(/^([ \t]*)([A-Za-z0-9._-]+):\s*(.*)$/);
    if (map && !line.trim().startsWith("-")) {
      const keyIndent = map[1].length;
      const nested = [];
      let j = i + 1;
      while (j < block.length) {
        const nxt = block[j];
        if (!nxt.trim()) {
          nested.push(nxt);
          j += 1;
          continue;
        }
        if (indentOf(nxt) <= keyIndent) break;
        nested.push(nxt);
        j += 1;
      }
      const resolved = resolveDepName(map[2], known, project);
      if (!resolved) notes.push("dropped " + map[2]);
      else if (!seen.has(resolved)) {
        seen.add(resolved);
        if (resolved !== map[2]) notes.push(map[2] + " -> " + resolved);
        kept.push(map[1] + resolved + ":" + (map[3] ? " " + map[3].trim() : ""));
        while (nested.length && !nested[nested.length - 1].trim()) nested.pop();
        kept.push(...nested);
      }
      i = j;
      continue;
    }
    kept.push(line);
    i += 1;
  }
  return kept;
}

function rewriteComposeServiceUrls(text, known, project, notes) {
  // Print-style overlays set API_INTERNAL_URL=http://cloudtak-api:5000; stock stacks use api/tiles.
  return String(text || "").replace(/(https?:\/\/)([A-Za-z0-9._-]+)(?=:\d+)/g, (match, proto, host) => {
    const resolved = resolveDepName(host, known, project);
    if (!resolved || resolved === host) return match;
    notes.push(host + " -> " + resolved + " (url)");
    return proto + resolved;
  });
}

function rewriteComposeDepends(text, externalNames, project) {
  const raw = String(text == null ? "" : text);
  const trailingNl = raw.endsWith("\n");
  const lines = raw.split(/\r?\n/);
  if (lines.length && lines[lines.length - 1] === "") lines.pop();
  const known = new Set(composeServiceNames(raw).concat(externalNames || []).filter(Boolean));
  const out = [];
  const notes = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const dep = line.match(/^([ \t]*)depends_on:\s*(.*)$/);
    if (!dep || line.trim().startsWith("#")) {
      out.push(line);
      i += 1;
      continue;
    }
    const indent = dep[1].length;
    const rest = dep[2].trim();
    if (rest && rest !== "|" && rest !== ">" && !rest.startsWith("#")) {
      const names = rest
        .replace(/^\[|\]$/g, "")
        .split(",")
        .map((s) => s.trim().replace(/^['"]|['"]$/g, ""))
        .filter(Boolean);
      const keep = [];
      names.forEach((name) => {
        const resolved = resolveDepName(name, known, project);
        if (!resolved) notes.push("dropped " + name);
        else {
          if (resolved !== name) notes.push(name + " -> " + resolved);
          if (!keep.includes(resolved)) keep.push(resolved);
        }
      });
      if (keep.length) out.push(dep[1] + "depends_on: [" + keep.join(", ") + "]");
      i += 1;
      continue;
    }
    const block = [];
    let j = i + 1;
    while (j < lines.length) {
      const nxt = lines[j];
      if (!nxt.trim()) {
        block.push(nxt);
        j += 1;
        continue;
      }
      if (indentOf(nxt) <= indent) break;
      block.push(nxt);
      j += 1;
    }
    const kept = filterDependsEntries(block, known, project, notes);
    if (kept.length) {
      out.push(dep[1] + "depends_on:");
      out.push(...kept);
    }
    i = j;
  }
  let joined = out.join("\n");
  if (trailingNl) joined += "\n";
  const withUrls = rewriteComposeServiceUrls(joined, known, project, notes);
  return { text: withUrls, notes };
}

/**
 * Parse a compose ports/expose list entry into host/container parts.
 * Supports 5010, "5010:5010", "127.0.0.1:5010:5010", '5010'.
 */
function parseComposePortEntry(raw) {
  const value = String(raw == null ? "" : raw)
    .replace(/^['"]|['"]$/g, "")
    .trim();
  if (!value) return null;
  const parts = value.split(":");
  if (parts.length === 1 && /^\d+$/.test(parts[0])) {
    return { hostIp: "", hostPort: parts[0], containerPort: parts[0], raw: value };
  }
  if (parts.length === 2 && /^\d+$/.test(parts[0]) && /^\d+$/.test(parts[1])) {
    return { hostIp: "", hostPort: parts[0], containerPort: parts[1], raw: value };
  }
  if (parts.length === 3 && /^\d+$/.test(parts[1]) && /^\d+$/.test(parts[2])) {
    return { hostIp: parts[0], hostPort: parts[1], containerPort: parts[2], raw: value };
  }
  return null;
}

function collectYamlScalarList(lines, keyIndex, keyIndent) {
  const items = [];
  const keyLine = lines[keyIndex] || "";
  const inline = keyLine.match(/^([ \t]*[A-Za-z0-9._-]+:)[ \t]*(.*)$/);
  const rest = inline ? String(inline[2] || "").replace(/\s+#.*$/, "").trim() : "";
  if (rest && rest !== "|" && rest !== ">") {
    if (rest.startsWith("[") && rest.endsWith("]")) {
      rest
        .slice(1, -1)
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
        .forEach((value, idx) => items.push({ index: keyIndex, inline: true, pos: idx, value }));
    }
    return items;
  }
  for (let i = keyIndex + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line.trim()) continue;
    if (indentOf(line) <= keyIndent) break;
    const item = line.match(/^([ \t]*)-\s+(.*)$/);
    if (!item || item[1].length <= keyIndent) break;
    items.push({
      index: i,
      inline: false,
      value: String(item[2] || "").replace(/\s+#.*$/, "").trim(),
      indent: item[1],
    });
  }
  return items;
}

/**
 * Host/systemd Caddy cannot resolve compose DNS names. Publish each exposed
 * (or unbound-published) container port on 127.0.0.1 so reverse_proxy can use it.
 */
function ensureLoopbackPublish(text) {
  const raw = String(text == null ? "" : text);
  const trailingNl = raw.endsWith("\n");
  const lines = raw.split(/\r?\n/);
  if (lines.length && lines[lines.length - 1] === "") lines.pop();
  const notes = [];

  let servicesAt = -1;
  let servicesIndent = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const m = lines[i].match(/^([ \t]*)services:\s*(?:#.*)?$/);
    if (m) {
      servicesAt = i;
      servicesIndent = m[1].length;
      break;
    }
  }
  if (servicesAt < 0) return { text: raw, notes };

  let serviceIndent = null;
  for (let i = servicesAt + 1; i < lines.length; i += 1) {
    if (!lines[i].trim() || lines[i].trim().startsWith("#")) continue;
    if (indentOf(lines[i]) <= servicesIndent) break;
    const m = lines[i].match(/^([ \t]+)([A-Za-z0-9._-]+):\s*(?:#.*)?$/);
    if (m) {
      serviceIndent = m[1].length;
      break;
    }
  }
  if (serviceIndent == null) return { text: raw, notes };

  const out = lines.slice(0, servicesAt + 1);
  let i = servicesAt + 1;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      out.push(line);
      i += 1;
      continue;
    }
    if (indentOf(line) <= servicesIndent && !line.trim().startsWith("#")) {
      while (i < lines.length) {
        out.push(lines[i]);
        i += 1;
      }
      break;
    }
    const hdr = line.match(/^([ \t]+)([A-Za-z0-9._-]+):\s*(.*)$/);
    if (!hdr || hdr[1].length !== serviceIndent) {
      out.push(line);
      i += 1;
      continue;
    }
    const svcName = hdr[2];
    const svcLines = [line];
    let j = i + 1;
    while (j < lines.length) {
      const nxt = lines[j];
      if (!nxt.trim()) {
        svcLines.push(nxt);
        j += 1;
        continue;
      }
      if (indentOf(nxt) <= serviceIndent) break;
      svcLines.push(nxt);
      j += 1;
    }
    out.push(...patchServiceLoopbackPublish(svcLines, serviceIndent, svcName, notes));
    i = j;
  }

  let joined = out.join("\n");
  if (trailingNl) joined += "\n";
  return { text: joined, notes };
}

function patchServiceLoopbackPublish(svcLines, serviceIndent, svcName, notes) {
  let bodyIndent = null;
  for (let i = 1; i < svcLines.length; i += 1) {
    if (!svcLines[i].trim() || svcLines[i].trim().startsWith("#")) continue;
    const m = svcLines[i].match(/^([ \t]+)([A-Za-z0-9._-]+):\s*(.*)$/);
    if (m && m[1].length > serviceIndent) {
      bodyIndent = m[1].length;
      break;
    }
  }
  if (bodyIndent == null) bodyIndent = serviceIndent + 2;
  const listIndent = " ".repeat(bodyIndent + 2);

  let exposeAt = -1;
  let portsAt = -1;
  for (let i = 1; i < svcLines.length; i += 1) {
    const m = svcLines[i].match(/^([ \t]+)([A-Za-z0-9._-]+):\s*(.*)$/);
    if (!m || m[1].length !== bodyIndent) continue;
    if (m[2] === "expose") exposeAt = i;
    if (m[2] === "ports") portsAt = i;
  }

  const containerPorts = new Set();
  if (exposeAt >= 0) {
    for (const item of collectYamlScalarList(svcLines, exposeAt, bodyIndent)) {
      const parsed = parseComposePortEntry(item.value);
      if (parsed && parsed.containerPort) containerPorts.add(parsed.containerPort);
    }
  }

  const portItems = portsAt >= 0 ? collectYamlScalarList(svcLines, portsAt, bodyIndent) : [];
  const loopbackFor = new Set();
  const rewritten = new Map();
  for (const item of portItems) {
    const parsed = parseComposePortEntry(item.value);
    if (!parsed || !parsed.containerPort) continue;
    containerPorts.add(parsed.containerPort);
    if (parsed.hostIp === "127.0.0.1") {
      loopbackFor.add(parsed.containerPort);
      continue;
    }
    if (!parsed.hostIp || parsed.hostIp === "0.0.0.0") {
      rewritten.set(item.index, {
        indent: item.indent || listIndent,
        value: `127.0.0.1:${parsed.hostPort || parsed.containerPort}:${parsed.containerPort}`,
        containerPort: parsed.containerPort,
      });
    }
  }

  const out = svcLines.slice();
  for (const [index, next] of rewritten.entries()) {
    out[index] = `${next.indent}- "${next.value}"`;
    loopbackFor.add(next.containerPort);
    notes.push(`${svcName}: ports ${next.containerPort} -> 127.0.0.1 (loopback)`);
  }

  const missing = [...containerPorts].filter((p) => !loopbackFor.has(p)).sort((a, b) => Number(a) - Number(b));
  if (!missing.length) return out;

  if (portsAt < 0) {
    const insertAt = exposeAt >= 0 ? exposeAt : 1;
    const block = [`${" ".repeat(bodyIndent)}ports:`].concat(
      missing.map((port) => `${listIndent}- "127.0.0.1:${port}:${port}"`)
    );
    out.splice(insertAt, 0, ...block);
    missing.forEach((port) => notes.push(`${svcName}: publish 127.0.0.1:${port}:${port}`));
    return out;
  }

  let insertAt = portsAt + 1;
  while (insertAt < out.length) {
    const line = out[insertAt];
    if (!line.trim()) break;
    if (indentOf(line) <= bodyIndent) break;
    insertAt += 1;
  }
  out.splice(
    insertAt,
    0,
    ...missing.map((port) => `${listIndent}- "127.0.0.1:${port}:${port}"`)
  );
  missing.forEach((port) => notes.push(`${svcName}: publish 127.0.0.1:${port}:${port}`));
  return out;
}

function fixComposeDependsFile(overlayPath, basePaths, project, options = {}) {
  const overlay = fs.readFileSync(overlayPath, "utf8");
  const known = [];
  for (const p of basePaths || []) {
    try {
      if (p && fs.existsSync(p)) known.push(...composeServiceNames(fs.readFileSync(p, "utf8")));
    } catch (_) {}
  }
  let result = rewriteComposeDepends(overlay, known, project);
  if (options && options.loopbackPublish) {
    const loop = ensureLoopbackPublish(result.text);
    result = { text: loop.text, notes: (result.notes || []).concat(loop.notes || []) };
  }
  if (result.text === overlay) return result;
  fs.writeFileSync(overlayPath, result.text);
  return result;
}

function ensureLoopbackPublishFile(overlayPath) {
  const overlay = fs.readFileSync(overlayPath, "utf8");
  const result = ensureLoopbackPublish(overlay);
  if (result.text !== overlay) fs.writeFileSync(overlayPath, result.text);
  return result;
}

function detectWebLayout(ctRoot) {
  const root = String(ctRoot || "").trim();
  if (!root) return { kind: "", webDir: "", pluginsDir: "", webSrc: "" };
  const appDir = path.join(root, "app");
  const legacyDir = path.join(root, "api", "web");
  let kind = "";
  let webDir = "";
  if (fs.existsSync(path.join(appDir, "package.json")) && fs.existsSync(path.join(appDir, "src"))) {
    kind = "app";
    webDir = appDir;
  } else if (fs.existsSync(path.join(legacyDir, "src")) || fs.existsSync(path.join(legacyDir, "plugins"))) {
    kind = "legacy";
    webDir = legacyDir;
  } else if (fs.existsSync(path.join(appDir, "package.json")) || fs.existsSync(path.join(appDir, "plugins"))) {
    kind = "app";
    webDir = appDir;
  }
  if (!webDir) return { kind: "", webDir: "", pluginsDir: "", webSrc: "" };
  return {
    kind,
    webDir,
    pluginsDir: path.join(webDir, "plugins"),
    webSrc: path.join(webDir, "src"),
  };
}

function resolveWebDir(ctRoot) {
  return detectWebLayout(ctRoot).webDir;
}

/** Marker for Portal-managed Dockerfile.dockerignore (native CloudTAK app/plugins ignore). */
const PORTAL_DOCKERIGNORE_MARK =
  "# TAK Portal marketplace: generated from .dockerignore; re-includes installed CloudTAK plugins.";
const INFRATAK_DOCKERIGNORE_MARK =
  "# infra-TAK (ops #299): generated from .dockerignore; re-includes the installed CloudTAK plugins.";
const DISPATCHER_DOCKERIGNORE_MARK = "# managed by cloudtak-dispatcher-plugin install.sh";

/**
 * Upstream CloudTAK 13.122.8+ .dockerignore excludes app/plugins/*. Without a
 * Dockerfile.dockerignore re-include, marketplace copies never enter the api image.
 * Mirror infra-TAK's pattern with a Portal marker; never overwrite infra-TAK/operator files.
 */
function ensurePluginsInBuildContext(ctRoot) {
  const root = String(ctRoot || "").trim();
  const changes = [];
  if (!root || !fs.existsSync(root)) return changes;
  const layout = detectWebLayout(root);
  const pluginsDir = layout.pluginsDir;
  if (!pluginsDir) return changes;
  const rel = toPosix(path.relative(root, pluginsDir));
  if (!rel || rel.startsWith("..")) return changes;
  const baseIgnore = path.join(root, ".dockerignore");
  const outPath = path.join(root, "Dockerfile.dockerignore");
  let baseText = "";
  if (fs.existsSync(baseIgnore)) {
    try {
      baseText = fs.readFileSync(baseIgnore, "utf8");
    } catch (_) {
      return changes;
    }
  }
  const excluded = new Set([rel, rel + "/", rel + "/*", rel + "/**"]);
  const leavesOut = baseText
    .split(/\r?\n/)
    .some((ln) => excluded.has(String(ln || "").trim()));
  let firstLine = "";
  let haveText = null;
  if (fs.existsSync(outPath)) {
    try {
      haveText = fs.readFileSync(outPath, "utf8");
      firstLine = String(haveText.split(/\r?\n/)[0] || "").trim();
    } catch (_) {
      return changes;
    }
  }
  const isPortal = firstLine === PORTAL_DOCKERIGNORE_MARK.trim();
  const isForeign =
    !!haveText &&
    !isPortal &&
    (firstLine === INFRATAK_DOCKERIGNORE_MARK.trim() ||
      firstLine === DISPATCHER_DOCKERIGNORE_MARK.trim() ||
      firstLine.length > 0);
  if (!leavesOut) {
    if (isPortal) {
      try {
        fs.unlinkSync(outPath);
        changes.push("Dockerfile.dockerignore: removed (CloudTAK no longer leaves plugins out of the build)");
      } catch (_) {}
    }
    return changes;
  }
  if (isForeign) {
    return changes;
  }
  const names = listInstalledPluginDirs(pluginsDir);
  const lines = [
    PORTAL_DOCKERIGNORE_MARK,
    baseText.replace(/\s+$/, ""),
    "",
    `!${rel}/*`,
    `${rel}/*/**/node_modules/`,
  ];
  for (const n of names) {
    lines.push(`!${rel}/${n}`, `${rel}/${n}/**/node_modules/`);
  }
  const want = lines.join("\n") + "\n";
  if (haveText === want) return changes;
  try {
    fs.writeFileSync(outPath, want);
    changes.push(
      `Dockerfile.dockerignore: keep ${rel}/ in the api image build` +
        (names.length ? ` (${names.join(", ")})` : "")
    );
  } catch (err) {
    changes.push(
      "WARNING: could not write Dockerfile.dockerignore: " + String((err && err.message) || err || "unknown")
    );
  }
  return changes;
}

function alignInstalledPlugins(ctRoot) {
  const root = String(ctRoot || "").trim();
  const layout = detectWebLayout(root);
  const web = layout.webDir;
  const webSrc = layout.webSrc;
  const plugins = layout.pluginsDir;
  if (!web || !fs.existsSync(webSrc) || !fs.existsSync(plugins)) {
    return { ok: true, changes: [], skipped: true };
  }
  const subPath = path.join(webSrc, "base", "subscription.ts");
  const atlasPath = path.join(webSrc, "workers", "atlas-connection.ts");
  let subSrc = "";
  let atlasSrc = "";
  try {
    if (fs.existsSync(subPath)) subSrc = fs.readFileSync(subPath, "utf8");
  } catch (_) {}
  try {
    if (fs.existsSync(atlasPath)) atlasSrc = fs.readFileSync(atlasPath, "utf8");
  } catch (_) {}
  const ctx = {
    loadKeys: subSrc ? readSubscriptionLoadKeys(subSrc) : null,
    rewriteReconnect: Boolean(atlasSrc && hostHasMethod(atlasSrc, "connect") && !hostHasMethod(atlasSrc, "reconnect")),
    hostIndex: indexHostSources(webSrc),
  };
  const changes = [];
  let entries = [];
  try {
    entries = fs.readdirSync(plugins, { withFileTypes: true });
  } catch (err) {
    return { ok: false, changes, message: err.message || String(err) };
  }
  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    changes.push(...alignPluginDir(path.join(plugins, ent.name), ctx));
  }
  const pluginNames = listInstalledPluginDirs(plugins);
  if (layout.kind === "app") {
    changes.push(...shieldAppPluginEslint(web, pluginNames));
    changes.push(...shieldAppPluginTsconfig(web, pluginNames));
    // Belt-and-suspenders: CloudTAK's lint script explicitly passes ./plugins/.
    // If ignore-block injection misses a config shape, drop that CLI path so a
    // marketplace plugin cannot fail the image rebuild (livewx unused-vars, etc.).
    changes.push(...relaxHostPluginLint(web));
    changes.push(...relaxHostPluginCheck(web));
  } else {
    changes.push(...relaxHostPluginLint(web));
    changes.push(...relaxHostPluginCheck(web));
  }
  // #146: out-of-range installed plugins (e.g. Replay through v13.122.8 on a
  // 13.125 host) must not lose their API lint ignore and then fail every other
  // marketplace rebuild. Leave their API files out of OXLint; keep stripping
  // @ts-nocheck / legacy ignores for everything else.
  const outOfRange = listOutOfRangeInstalledPlugins(root, pluginNames);
  const quarantinePatterns = [];
  const quarantinePluginNames = [];
  for (const row of outOfRange) {
    quarantinePluginNames.push(row.name);
    for (const p of row.patterns || []) {
      if (!quarantinePatterns.includes(p)) quarantinePatterns.push(p);
    }
    changes.push(
      `WARNING: ${row.name} supports CloudTAK v${row.range.min} - v${row.range.max}; this checkout is v${row.host} (${row.mismatch} range). Leaving its API files out of image lint so they cannot block other marketplace jobs. Uninstall ${row.name} or install a release that supports v${row.host}.`
    );
  }
  changes.push(
    ...relaxMarketplaceServerRoutes(path.join(root, "api"), {
      quarantinePatterns,
      quarantinePluginNames,
    })
  );
  changes.push(...ensurePluginsInBuildContext(root));
  // Heal Replay hub/index.ts if a prior drifted patch left `replay?: boolean` outside
  // SubmitCotsRequest (breaks API image eslint with Parsing error: Expression expected).
  // Keep these healers inlined (do not require cloudtakMarketplace.patch): this file is
  // staged alone as /tmp/ctak-marketplace-align.cjs (and /align.cjs in docker), so a
  // relative require can never resolve there.
  try {
    for (const note of repairReplayDriftArtifacts(root) || []) {
      changes.push(note);
    }
    for (const note of wireCotsReplayFlag(root) || []) {
      if (!changes.includes(note)) changes.push(note);
    }
  } catch (err) {
    changes.push(
      "WARNING: Replay drift repair failed: " + String((err && err.message) || err || "unknown")
    );
  }
  return { ok: true, changes };
}

/**
 * Keep in sync with services/cloudtakMarketplace.patch.js — same healers, inlined so the
 * align script stays self-contained when written to /tmp on the CloudTAK host.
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


function main() {
  if (process.argv[2] === "--ensure-loopback-publish") {
    const overlayPath = process.argv[3];
    if (!overlayPath) {
      console.error("overlay path required");
      process.exit(1);
    }
    const result = ensureLoopbackPublishFile(overlayPath);
    if (result.notes && result.notes.length) {
      console.log("Published plugin ports on 127.0.0.1 for host Caddy");
      result.notes.forEach((line) => console.log("  " + line));
    }
    return;
  }
  if (process.argv[2] === "--fix-compose-depends") {
    const args = process.argv.slice(3);
    const paths = [];
    let project = "";
    let loopbackPublish = false;
    for (let i = 0; i < args.length; i += 1) {
      if (args[i] === "--project") {
        project = args[i + 1] || "";
        i += 1;
        continue;
      }
      if (args[i] === "--loopback-publish") {
        loopbackPublish = true;
        continue;
      }
      paths.push(args[i]);
    }
    const overlayPath = paths[0];
    if (!overlayPath) {
      console.error("overlay path required");
      process.exit(1);
    }
    const result = fixComposeDependsFile(overlayPath, paths.slice(1), project, { loopbackPublish });
    if (result.text && result.notes && result.notes.length) {
      console.log(
        loopbackPublish
          ? "Adjusted plugin compose service refs / host-Caddy loopback publish"
          : "Adjusted plugin compose service refs to this CloudTAK stack"
      );
      result.notes.forEach((line) => console.log("  " + line));
    }
    return;
  }
  const ct = process.argv[2];
  if (!ct) {
    console.error("CloudTAK path required");
    process.exit(1);
  }
  const result = alignInstalledPlugins(ct);
  if (!result.ok) {
    console.error(result.message || "Could not align plugins");
    process.exit(1);
  }
  if (!result.changes.length) {
    console.log(result.skipped ? "No CloudTAK plugin tree to align" : "Plugin source already matches this CloudTAK API");
    return;
  }
  const n = result.changes.length;
  console.log("Aligned plugin source to this CloudTAK API (" + n + (n === 1 ? " change)" : " changes)"));
  for (const line of result.changes) console.log("  " + line);
}

if (require.main === module) main();

module.exports = {
  alignInstalledPlugins,
  detectWebLayout,
  listInstalledPluginDirs,
  ensurePluginsInBuildContext,
  PORTAL_DOCKERIGNORE_MARK,
  INFRATAK_DOCKERIGNORE_MARK,
  DISPATCHER_DOCKERIGNORE_MARK,
  shieldAppPluginEslint,
  shieldAppPluginTsconfig,
  readSubscriptionLoadKeys,
  hostHasMethod,
  parseObjectProperties,
  rewriteLoadObject,
  relaxHostPluginLint,
  relaxHostPluginCheck,
  clearMarketplaceServerLintSkips,
  stripMarketplaceTsNoCheck,
  stripTsNoCheckText,
  relaxMarketplaceServerRoutes,
  LEGACY_MARKETPLACE_API_LINT_IGNORES,
  pluginApiLintIgnorePatterns,
  listOutOfRangeInstalledPlugins,
  findPluginInstallScript,
  readCloudtakCheckoutVersion,
  parsePluginCloudtakRange,
  compareCloudtakVersions,
  cloudtakRangeMismatch,
  ensureOxlintIgnorePatterns,
  relMatchesQuarantine,
  composeServiceNames,
  rewriteComposeDepends,
  ensureLoopbackPublish,
  ensureLoopbackPublishFile,
  fixComposeDependsFile,
  repairReplayDriftArtifacts,
  wireCotsReplayFlag,
  repairOrphanedHubReplay,
  repairOrphanedCotsReplay,
  repairOrphanedLocalReplay,
  replayPluginPresent,
};
