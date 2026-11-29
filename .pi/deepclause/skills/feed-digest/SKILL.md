---
name: feed-digest
description: Fetch explicit RSS/Atom feeds, dedupe and date-sort their items, and write a brief that cites those items.
---
# News feed digest

Workflow **News feed digest** takes one `http(s)` RSS/Atom URL per line (max 8),
an optional topic filter, a maximum item count, and an explicit `AllowPrivate`
flag. It fetches each feed with bounded time/size, merges the items, removes
duplicates, sorts by publication date (undated last), and asks the model for a
short brief.

- Network must be enabled on the deployment (`deepclause serve --sandbox --allow-network`).
- The brief may only use the listed items, names each outlet, and includes links.
- Unreachable feeds are reported in the brief; they are not silently replaced.
- An empty result says so. There is no search connector and no model-knowledge
  fallback, so "no items" is a true retrieval result.
- `Items` lists the numbered evidence and `Sources` lists the URLs, so a reader
  can check every claim.
