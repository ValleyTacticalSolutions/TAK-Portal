# Internal technical docs

How TAK Portal's harder parts work inside: design rules, traps found in production, and where the code lives. These are for maintainers and coding agents, not operators. Operator setup guides stay in `docs/` (for example `docs/caddy.md`, `docs/authentik-*.md`).

**Rules for these files**

- Read the file for an area before changing that area.
- Update it in the same change when behavior, a rule, a log message or a function name it mentions changes.
- Keep each file's "Troubleshooting" table (job log line → cause → fix) and "Where the code lives" index current. They're how a past bug is found again quickly.
- Use generic placeholders for hosts, users and paths (`host1`, `user`, `/path/to/CloudTAK`), never real ones from a pasted log.

| File | Covers |
|---|---|
| [cloudtak-marketplace.md](cloudtak-marketplace.md) | CloudTAK Plugin Marketplace: install paths (api / hybrid / legacy), catalog fields, bundle lookup and the GitHub rate-limit fallback, auto-detection, job completion and card refresh, removed plugins, uninstall and plugin containers, CloudTAK's own core-plugin folders, SSH and root access on the CloudTAK host, the marketplace helper, troubleshooting, code index. |
| [marketplace-api-path-handoff.md](marketplace-api-path-handoff.md) | Historical: the original design handoff for the API-first installer. `cloudtak-marketplace.md` is the current source of truth where they differ. |
