# Product weekly — 2026-11-24

Attendees: Ana, Ben, Chen, Dana.

## Decisions
- Ship the import fix in this week's release instead of waiting for the next train.
- Keep the legacy export endpoint until the migration guide is published.

## Discussion
- Ana reported that onboarding drop-off is concentrated on the CSV import step
  (about a third of new workspaces abandon before completing an import).
- Ben will profile the importer against the three largest customer files.
- Chen raised that error messages currently expose raw row numbers without the
  column name, which support says confuses customers.
- Dana will publish a migration guide for the legacy export endpoint; target is
  two weeks after the import fix ships.

## Open questions
- Do we need a separate "import preview" step, or can inline validation cover it?
- Who owns customer communication for the export deprecation?
