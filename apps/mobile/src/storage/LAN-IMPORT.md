# LAN bundle import

The LAN inbox keeps peer transfers quarantined until an explicit import action calls
\`importStagedLanBundle(transferId, scope, getDatabase)\`.

Import behavior:

- Revalidates the exact EVENT, CIRCLE, or ALBUM scope and every portable section.
- Recomputes UTF-8 byte length and SHA-256 from the staged payload before writing.
- Writes bundle metadata and ordered records into \`lan_imported_bundles\` and
  \`lan_imported_bundle_records\` in one SQLite transaction.
- Removes the matching STAGED inbox row in that same transaction.
- Repeated imports of the same transfer UUID and scope return \`DUPLICATE\` without
  creating duplicate records.
- Reads require the same transfer UUID and exact resource scope.

## Security boundary

Imported peer data is stored in a separate LAN-origin cache. It does not write to
\`cached_sync_sections\` or \`cached_entities\`, which remain server-authorized snapshots.
The importer does not grant membership, change server records, or treat peer content
as authoritative. App screens must label this data as LAN-imported and must not use it
to bypass a fresh server permission check.

This module supplies the persistence/import primitive and scoped read API. The
user-facing review screen and feature-specific presentation are still follow-up work.
Physical two-device Android/iOS validation is also pending.
