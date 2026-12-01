# willgagnon.com (Red 1 Realty tools)

Free tools from Will Gagnon, REALTOR® with Red 1 Realty, Columbus, Ohio. Deployed to Cloudflare Workers on every push to `main`.

- `/wait/` Buy Now or Wait? calculator (static page)
- `/curb/` Curb Appeal Grader (static page + `/api/curb`)
- `worker.js` handles `/api/curb`: sends the home photo to Cloudflare Workers AI (vision model) and returns a graded report as JSON. Uses the `AI` binding in `wrangler.jsonc`. Photos are not stored.

The Android app versions live in their own private repos and load the same pages from inside the app.
