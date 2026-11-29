---
name: web-summary
description: Fetch one public web page with bounded size/time and summarize it with source-grounded key points.
---
# Web page summary

Workflow **Summarize web page** takes an absolute `http(s)` URL, an optional
focus question, and an explicit `AllowPrivate` flag. It fetches the page through
the linked `net.py` helper (bounded redirects, 1.5 MB, 20 s), extracts readable
text, and asks the model for a summary plus up to five key points.

- Network must be enabled on the deployment (`deepclause serve --sandbox --allow-network`).
- Private/loopback hosts are refused unless `AllowPrivate` is true; that widens
  SSRF exposure and is for trusted LAN URLs only.
- The model only sees the fetched text. If the page is unavailable, the workflow
  reports the reason; it never substitutes model knowledge for the page.
- `Source` is the final URL after redirects, and `FetchedAt` is the UTC retrieval
  time. Neither is a guarantee that the page is correct or current.
