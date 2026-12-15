# Euro pricing and help content

The public pricing questions are in `src/content/faq/euro-editorial.json`. The app uses that copy only while a published entry still matches the audited legacy text. The database supplies subsequent edits. FAQ IDs, section keys, order and publication state remain the same. In the FAQ search box and API, historic payment terms find the migration question, and Markdown link destinations are excluded from matching.

## Publishing the FAQ and blog edits

Run the following command from the WebApp checkout with the intended editorial database configuration. It opens a read-only transaction and reports the number of matching section, FAQ and blog changes and a review digest. It aborts if the content or publication state of a target has drifted. The FAQ manifest uses the live catalogue amounts formatted for each locale. Blog replacements make the historical date and current pricing clear while preserving article slugs and headings.

```powershell
node --env-file=.env.local --import tsx scripts/apply-euro-editorial.ts
```

Review the two editorial manifests and the counts before approval. The initial production dry-run found two FAQ section edits, 126 FAQ translation edits and 14 blog translation edits. Both unpublished Children's Day entries remain historical. Use the same command with the approved digest and a fresh absolute backup path after you receive authorization to publish.

```powershell
node --env-file=.env.local --import tsx scripts/apply-euro-editorial.ts --apply --digest <approved-digest> --backup <absolute-new-json-path>
```

The applying transaction locks and rechecks the affected rows, then writes a backup of the full prior rows and affected section metadata plus the planned changes. Keep this backup outside the repository. The command applies all changes together using exact prior-value predicates. When rerun without `--apply`, the result should report zero changes. If a rollback is authorized, restore affected fields from the backup only where the current fields still match the recorded changes. Do not bind a rollback to section names alone.

Install the matching WebApp release alongside the data update. Check that the localized FAQ menu, full listing, section filter, old-term search and UUID endpoint show each distinct question. Include the two Portuguese quick-start and welcome entries. Allow the public FAQ API cache to refresh after its 300-second freshness and 600-second stale-while-revalidate window. Check the three affected blog posts, list excerpts and metadata in each edited locale, plus the couples, Christmas and Reyes pages and their FAQ structured data.

## Terms review

`euro-2026-12-15-v2` labels the proposed text in all five locale files. The previous base legal text and the cutover rendering are stored under each locale's `terms-archive`. Eligibility for an account-closure reimbursement or a pro-rata refund takes priority over forfeiture of the displayed available balance. Have counsel review the wording and record the approved version, notice and effective date before publishing. Give at least 30 days' advance notice for material changes and preserve applicable termination and reimbursement rights. [Portuguese Decreto-Lei n.º 84/2021](https://diariodarepublica.pt/dr/detalhe/decreto-lei/84-2021-172938301), [Directive (EU) 2019/770](https://eur-lex.europa.eu/eli/dir/2019/770/oj/eng).
