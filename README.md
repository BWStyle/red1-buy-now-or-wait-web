# willgagnon.com (Red 1 Realty tools)

Free tools from Will Gagnon, REALTOR® with Red 1 Realty, Columbus, Ohio. Deployed to Cloudflare Workers on every push to `main`.

- `/wait/` Buy Now or Wait? calculator (static page)
- `/curb/` Curb Appeal Grader (static page + `/api/curb`)
- `/match/` Neighborhood Matchmaker (static page + `/api/match`; works offline for Central Ohio from a built-in area guide)
- `worker.js` handles `/api/match` (text model writes the 3-match report) and `/api/curb`: sends the home photo to Cloudflare Workers AI (vision model) and returns a graded report as JSON. Uses the `AI` binding in `wrangler.jsonc`. Photos are not stored.

The Android app versions live in their own private repos and load the same pages from inside the app.
