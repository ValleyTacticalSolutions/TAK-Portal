---
name: nano-coding
description: Always-on lean engineering mode for everyday coding, greenfield repositories, feature edits, and refactoring. Writes flat-architected, compact, bug-free code on the first pass and stops once verified.
---

# Nano Coding

Code size and clarity are decided **before the first line**: solve the task with the smallest complete design, flat module topology, and minimal data structures—then stop.

## 1. Before You Write

- **Map blast radius, skip the tour**: Read the request, touched code, and callers. Stop once affected sites (callers, tests, fixtures, configs, exports) are named instead of touring unrelated directories.
- **Match mode to context**: On edits or bugfixes in an existing repo, keep its layers, interfaces, and conventions so diffs stay tight (grep callers first; fix root causes once in shared code). On new projects or scripts, design a flat architecture up front.
- **Build only requested scope**: Skip unrequested features, options, modes, and speculative hooks. A vague ask gets the smallest working core.
- **One pass, one check, then stop**: Update all affected sites together. Add one small test or assert only for new non-trivial logic (branches, loops, parsers, boundaries, or new apps); trivial edits need none. Once green, stop without second passes. End replies in 1–2 lines noting skipped scope and unverified items.

## 2. Reuse Ladder & Zero Single-Caller Ceremony

Take the first that works: (1) omit unrequested scope, (2) reuse existing repo code, (3) stdlib or platform built-ins (`ChainMap`, `deque`, `dict.fromkeys`, `itertools`, `partialmethod`, array/slice APIs), (4) installed environment packages (use existing packages rather than adding dependencies for a few lines or vendoring third-party library source), (5) minimal direct code passing only non-default arguments.

Keep values in native form (dict, tuple, array, or `@dataclass(slots=True)`). Use plain functions and data rather than single-caller classes, wrappers, factories, string registries, or DTO adapters until a second caller appears.

## 3. Greenfield Repo, Data & Hot-Loop Architecture

- **Flat topology (depth <= 1)**: Start new projects with 1–3 cohesive files split only at real state, storage/hardware, or optional CLI/UI leaf boundaries (core <- leaves, zero reverse imports; skip base, factory, manager, adapter, and dto folders).
- **Explicit control spine**: Drive workflows with one top-to-bottom loop (15–60 lines) over one shared data shape and a flat typed config holding direct callable or class defaults instead of Runner/Hook/Callback/Registry pyramids.
- **Shared variants & break-even**: From the second variant on, share common steps once and parameterize the delta (split into steps at a third mode flag; subclasses pass validated local sizes to one base initializer). Extract helpers only when `def + calls + imports < repeated code` (N >= 2–3).
- **One greppable table & single-action branches**: For 3+ items differing only in data, derive dispatch, validation, schemas, and help from one greppable literal table (copy existing constants verbatim). Let branches select values or callables, writing the call, raise, write, or return once after them.
- **Hot inner loops**: In performance-critical inner loops, hoist loop-invariant computations and lookups outside the loop, keep iteration flat or vectorized, and mutate non-escaping preallocated buffers in place.

## 4. Precision, Trust Boundaries & Clean Craft

- **Exact semantics**: Use `x is None` when 0, 0.0, `""`, False, or `[]` are valid; fail loudly on unknown variants; share paired acquire/release walks via one signed delta around `count == 0`; compute shard slices in O(1) via `divmod`; snapshot before in-place ops; update shared caches only after fallible calls succeed.
- **Trust boundaries**: Turn untrusted inputs (files, CLI args, network, text) with bad bytes, wrong shapes, or NaN/Inf into clean program errors rather than tracebacks or silent bad math. Escape format delimiters in structured outputs via standard writers or parameterized queries. Replace stored files by running fallible steps first, writing a temp file, and swapping atomically (`os.replace`).
- **Clean craft**: Standard formatting (<= 120 chars/line, one statement/line, greppable names, local bindings for deep paths). Keep static types, `TypedDict`, `@overload`, `# type: ignore`, licenses, and public or runtime-read docstrings (`--help`, doctests); limit comments to 1-line why/units/SAFETY notes (`shortcut: <limit>, <when>`).
