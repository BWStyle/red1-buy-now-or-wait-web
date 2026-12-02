# willgagnon.com (Red 1 Realty tools)

Free tools from Will Gagnon, REALTOR® with Red 1 Realty, Columbus, Ohio. Deployed to Cloudflare Workers on every push to `main`.

- `/` Tools hub landing page (root index.html; lists every tool + link to the Red 1 home search site)
- Home Buyer AI is a separate Worker (repo red1-home-buyer-ai-web) at https://homebuyer.willgagnon.com, linked from the hub
- `/wait/` Buy Now or Wait? calculator (static page)
- `/curb/` Curb Appeal Grader (static page + `/api/curb`)
- `/match/` Neighborhood Matchmaker (static page + `/api/match`; works offline for Central Ohio from a built-in area guide)
- `/maximizer/` Home Value Maximizer (static page + `/api/maximizer`): room photos -> per-room AI review -> pre-sale prep plan (the page does all the math)
- `/outing/` Family Outing Planner (static page + `/api/outing`): family quiz -> timed outing plan with costs, forecast (Open-Meteo, no key), rainy-day backup and packing list; offline plan built in
- `/nightout/` Plan A Night Out (static page + `/api/nightout`): date-night quiz -> timed itinerary with costs for two, conversation starters, backup plans and forecast; offline plan built in
- `worker.js` handles `/api/match` (text model writes the 3-match report) and `/api/curb`: sends the home photo to Cloudflare Workers AI (vision model) and returns a graded report as JSON. Uses the `AI` binding in `wrangler.jsonc`. Photos are not stored.

The Android app versions live in their own private repos and load the same pages from inside the app.
