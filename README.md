# Twiggy Genie

[Open the live demo](https://twiggy-genie-rvek.onrender.com/) · [Health check](https://twiggy-genie-rvek.onrender.com/healthz) · [MCP endpoint](https://twiggy-genie-rvek.onrender.com/mcp)

Twiggy Genie is a simulated food-ordering assistant. Search by city and preferences, check the quoted price and delivery estimate, then approve a versioned cart. Browser chat and external MCP clients share the same order service. No restaurant or payment provider is contacted.

See [Architecture](ARCHITECTURE.md) for the approval protocol and [Deployment](DEPLOYMENT.md) for Render and Neon. The repository excludes the organizer archive, extracted catalogue, test inputs, raw evaluation reports, local databases and credentials.

## Test logins

- **One click** — On **Create account**, select **Try a demo account**. Each reviewer gets a separate Hyderabad cart, a vegetarian profile, a peanut exclusion and a ₹3,000 budget. No password is needed. Signing out or reaching eight hours ends access. Open a second browser profile for an independent guest.
- **Returning user** — Create an account with a fresh email such as `judge-<unique-suffix>@example.test` (replace the placeholder), a new password of 12–128 characters and a fictional address. Sign out and use **Sign in** with the same pair. There is no verification email or password reset. Use this path on older deployments without the demo button.

For a quick test, send **Order a veg dum biryani**, close the receipt and expand **Steps used**. Check the search, cart update and preview. Send **Show my cart** and open **Earlier replies**. The order still needs a separate confirmation. You can cancel before simulated dispatch.

## Feature status

This table covers the source in this checkout. The last reported hosted checks covered the earlier build's Gemini health response and eight MCP tools. The new UI and flags still need verification on Render after a manual deployment. Allow up to a minute for the first visit after idle time. One reported wake-up took about 14 seconds.

| Feature | Local behavior | Hosted dependency |
| --- | --- | --- |
| Accounts, menu, cart, approvals and tracking | Working with test data. Orders, payment and delivery are simulated. | Render and Neon |
| Ask Genie | Streams progress, tool steps and the final reply. The default local parser works offline. | Gemini handles requests outside the local rules when both model variables are set. |
| MCP and grading | Eight required tools, one quantity helper and isolated grader identities | Keep `TWIGGY_ENABLE_EVAL_TOKEN=1` during assessment. |
| Group orders | Two or more accounts can share a versioned cart. Enabled in the local demo. | `TWIGGY_GROUPS=1` |
| Voice | English and Hindi controls in the demo. Browser tests use simulated speech. | `TWIGGY_VOICE=1`, compatible browser and microphone permission |
| Picks for you | Local meal-time ranking works without weather. Weather is off in the local example. | `TWIGGY_WEATHER=1` adds city forecasts when available. |

## Run the interview demo

To start both the app and dashboard in a single terminal, run `npm.cmd run showcase` after installing the catalogue. The launcher chooses two free local ports and prints both URLs after verifying the app, database health and benchmark results. Use the printed URLs for this session. Press Ctrl+C when finished.

After installing the catalogue, run `npm.cmd run interview` and open [the local dashboard](http://127.0.0.1:3190/). Press **Run again** to repeat 100 timed chat turns and send ten confirmations of one simulated receipt. The dashboard checks the database and counts planner calls. It uses a disposable account and PGlite on loopback. No model key, live database or external API is needed. See [the one-minute walkthrough](INTERVIEW.md) for the method, limits and code references.

## Preview the new features locally

After the Windows setup below, run `npm.cmd run demo` and open [the local preview](http://127.0.0.1:3100). It uses the local parser and an empty in-memory database. On exit the preview discards accounts and orders. It enables group ordering and speech controls. Set `TWIGGY_WEATHER=1` to also request city-level weather. The hosted release may have different feature flags.

1. Select **Try a demo account** or create a returning account with the same profile. Choose the city in the header to change the delivery address or select **Edit preferences**. **Account → Order history** shows saved receipts.
2. In **Ask Genie**, try “Show veg biryani under ₹300”, “No peanuts”, “Add the second one”, “Make it two”, “Show my cart”. Choose from the numbered dish list. If two portions exceed the cap, the cart stays at one. The active chat budget and exclusions follow you into restaurant menus. **Clear filters** resets the search while the cart is empty. **Clear chat** resets choices. Empty the cart to remove cart-specific limits.
3. In an empty cart with a fresh chat, try “Order veg dum biryani (combo) and paneer biryani (large) from Masala Point”. Check that both appear on one receipt for ₹514. The simulator requires a separate confirmation to place the order.
4. Try “₹300 ke andar veg biryani, moongfali nahi” and “Do kar do”. Open **Voice controls**. **Speak** fills an editable draft in supported browsers. Choose **Read replies** for spoken answers and totals. Recognition may run through the browser vendor's service. Twiggy stores no recordings. Type if speech is unavailable.
5. Choose **Group orders** below the Genie panel or in Account. Start a group by restaurant or cuisine, reopen an active cart, or choose **Join with a link**. You can also choose **Start group order** from any open menu. Open its link in a separate browser profile, sign up in the same city, join and add a dish. The host reviews and confirms the shared order. Only the host sees the final order in history. The link expires after two hours. Replacing the link preserves existing members. Anonymous participant labels show each person’s subtotal. Guests can adjust their own quantities or leave and remove their dishes. Closing the group ends access.
6. Choose **Picks for you** to see up to three dishes ranked by meal time in India, price constraints, rating and speed. With weather enabled the app considers city conditions from [Open-Meteo](https://open-meteo.com/). Unavailable weather leaves meal-time recommendations working.

Use the heart on a restaurant card to save it under **Account → Favourites**. **Saved addresses** lets you save, remove and select demo locations. Review the selected address in **Edit preferences** before applying it. Use fictional information only.

**Ask Genie** opens first. The examples fill an editable prompt. Choose **Search** to browse by name. Select a variant to see its price, timing and listed allergens. **Undo** reverses the most recent personal cart edit while the prompt is visible. A later cart change invalidates it. **Order again** restores a previous order into an empty cart after checking current prices, availability and preferences. **Review your order** still requires explicit approval. Track the simulated stages under **Latest order**.

## Search and checkout after the review

Try “Show veg biryani under ₹200” in Hyderabad with an empty cart and a higher saved budget. When one search limit blocks a match, Genie can show the smallest extra amount or time needed. Choosing a suggestion runs another search. It never adds food or relaxes a saved limit. Browsing leaves existing receipts intact. Explicit cart constraints after adding an item still invalidate an older approval.

Group menus show the viewer's own preferences. Adding a dish and checking out still require compatibility with everyone. A rejected edit could let someone infer a preference. The app does not promise complete privacy. A host can remove a guest, including their items, which also disables the current invite and invalidates old receipts.

## Windows setup

Use Node 22 or 24 with npm and an authorized copy of the Twiggy Genie v1 ZIP. Substitute the path to your archive below. Open PowerShell in the extracted folder with package.json. For a fresh installation run

```powershell
npm.cmd ci --no-audit --no-fund
powershell.exe -NoProfile -File .\scripts\dataset.ps1 -Archive "C:\path\to\twiggy_genie_v1.zip"
npm.cmd start
```

Open http://127.0.0.1:3000 in Chrome. Use this same hostname for receipt links. The dataset helper checks the v1 ZIP SHA-256 from the project spec, then extracts restaurants.json, dishes.json and intents.json into data/twiggy_genie_v1. Alternatively, set TWIGGY_DATA_URL to the private HTTPS archive URL and omit -Archive. If you already have the extracted files, set TWIGGY_DATA_DIR to that directory and skip the helper. The helper preserves existing JSON files. Starting the app validates 120 restaurants, 3,000 dishes and 25 dishes per restaurant. Local accounts persist in .twiggy-db. Run a single process per disk database. For PostgreSQL set DATABASE_URL before starting.

For optional configuration, copy [.env.example](.env.example) to a private `.env`. After installing the catalogue, run `npm.cmd run build` and then `node --env-file=.env dist/src/main.js`. Normal `npm.cmd start` reads the shell environment. Leave both Gemini fields empty to use local rules. The archive helper reads `TWIGGY_DATA_URL` from its own process environment.

## Walkthrough

1. For a cart you can return to, use the returning-user login above and select Hyderabad, Vegetarian, Peanut and ₹3,000. Accounts created before email login can still use **Sign in → Access an older account**.
2. Search for "Tiffin Express" to compare the two Hyderabad listings by cuisine, delivery time and rating. Try "biryani" and switch between Restaurants and Dishes. Select a card to browse its eligible menu. **Menu** jumps to a dish section. **Add** becomes a quantity control linked to the cart. Choose **Back to restaurants** to return. The food photos illustrate cuisines and may repeat. Catalogue numbers remain available to the agent.
3. Ask Genie for "Show me the Masala Point menu" or "Menu for Tiffin Express". For duplicate names, select the restaurant by cuisine, rating or delivery time.
4. Open a second tab and change the quantity. Confirming the old receipt must fail. Review the updated cart. In a fresh cart, try nine portions of the ₹228 Veg Dum Biryani (Large) at Masala Point. The ₹2,052 total requires two approvals. Track the simulated order or cancel before dispatch.
5. Open **Account → Connect an MCP client** to issue a two-hour bearer token for the same cart. Reissuing or revoking invalidates the old token. Signing out ends the current browser session separately. Keep tokens private.

## Chat providers and evaluations

The default parser uses a limited set of English and Hinglish patterns. The browser labels its mode. For a live run set GEMINI_API_KEY and GEMINI_MODEL in the server process environment to a valid key and a model ID supporting structured output on generateContent. The app does not automatically read a .env file. Restart npm start after configuration. Live chat resolves short references and some structured requests locally. Other prompts go to Google after normalization. Use simulated details only. Model calls can consume quota.

```powershell
npm.cmd test
# Windows x64, including the PostgreSQL concurrency tests
npm.cmd run check:postgres
npm.cmd run check:mcp
npm.cmd run eval
# Optional, with Chrome and Playwright installed locally
npm.cmd run check:browser
npm.cmd run check:extras
# Only after setting both Gemini variables and checking quota
npm.cmd run eval:live
```

For a guided Windows check, run `.\Check-Gemini.cmd`. It prompts for a key and sends one simulated cart request to Gemini 3.1 Flash-Lite. Press Enter to stop. If a prior full or interrupted report exists, the launcher offers `RETRY N` for one example per distinct prompt with an incorrect response. It skips cases with no usable response and saves the sample in dist/gemini-retry-results.json. The sample does not replace the full evaluation. Use `RUN 120` for three complete passes over the 40 cases. This archives the prior full report in dist before running. The evaluation stops on authentication, configuration, quota or DNS errors and after three consecutive provider failures. Only the launcher prompts for confirmation. Running eval:live directly uses the configured credentials immediately.

To continue a partial three-run evaluation, use `.\Check-Gemini.cmd resume`. Enter your key at the masked prompt. This skips the cart check. Type `RESUME N` with the displayed number of remaining requests or a smaller positive integer to cap the batch. Press Enter to exit without sending a request. The default launcher interval is 13 seconds. Override EVAL_INTERVAL_MS (1000 to 60000) only to suit your project's quota. Check the project's active limits in Google AI Studio before resuming after HTTP 429.

Resume verifies the model, dataset hash, total size and run/case identities. It preserves scored failures, passes and blocked cases. It fills missing slots and retries attempts that failed before a usable response. The runner backs up dist/gemini-results.json before resuming and updates it after each case. The summary uses the most recent attempt for each slot. Report previous_attempts and attempts alongside the summary when evaluating reliability. A resumed batch is not a fresh uninterrupted evaluation.

The optional Chrome check uses an installed Playwright module. Set PLAYWRIGHT_PATH to its absolute package directory if it is outside node_modules. The main test suite uses the pinned dependencies.

On Windows x64, check:postgres looks for postgresql-17.12-4-windows-x64-binaries.zip in Downloads or fetches it from EDB. You can supply an archive path after `--`. The script verifies the pinned SHA-256, starts an isolated server on loopback with a random password, runs npm test and removes its temporary cluster. The report goes to verification/postgres-local.txt. It does not install a Windows service.

The browser, checkout, commerce tools and concurrency suites use TEST_DATABASE_URL when set. The other suites use PGlite. Running npm test directly without TEST_DATABASE_URL skips the four PostgreSQL concurrency tests. On other platforms set TEST_DATABASE_URL to an empty disposable PostgreSQL database before running npm test. Never use production data for these checks.

The evaluation runner creates a disposable browser account per intent and uses HTTP chat, receipt and confirmation requests, then queries saved state. It preserves the organizer's profiles and defaults missing budgets to ₹500. EVAL_RUNS sets repetitions from 1 to 10. Mode-specific output goes to dist/fixture-results.json or dist/gemini-results.json. A missing live configuration stops the live command. The simulated approval in the runner exercises checkout after verifying no automatic order was created. The runner does not prove what a human read. Its semantic checks cover the supplied cases and cannot grade arbitrary conversations.

## MCP

The server exposes nine tools, including the eight required for assessment and a `set_cart_item` helper. The standalone SDK check calls the eight required tools and verifies the helper's metadata. The Round 2 configuration enables the public, rate-limited grader endpoint. See [Deployment](DEPLOYMENT.md).

Use Streamable HTTP at http://127.0.0.1:3000/mcp with Authorization: Bearer followed by a space and the token. MCP_ALLOWED_ORIGINS accepts comma-separated exact browser origins for an Inspector client. The standalone script uses the official SDK. On an authorized deployment, node scripts/mcp-check.mjs https://your-host runs all eight tools on an isolated simulated grader account, including order creation and cancellation.

POST /api/eval/token accepts JSON such as `{"diet":"veg","allergens":["peanut"],"city":"Hyderabad","budget":300}` and returns only a two-hour token for a new isolated grader account. Use search_restaurants, get_menu, add_to_cart, view_cart, preview_order, place_order, track_order and cancel_order. set_cart_item is an extra helper with zero for removal. Prices use paise, profile budgets use rupees.

For grader checkout, show the preview, request user confirmation and call place_order with its confirmation_id. Above ₹2,000 the first call returns HIGH_VALUE_CONFIRMATION_REQUIRED. After a distinct approval call preview_order with confirm_high_value_preview_id set to that ID, then retry place_order. The external client owns the user's confirmation UI. Browser-linked MCP accounts instead receive approval_url from preview_order. Open it in the signed-in browser to approve. Calling place_order with that same ID after approval returns the existing order.

## AI usage log

| Tool | Work it assisted with | How to check it |
| --- | --- | --- |
| ChatGPT and Codex | Architecture, TypeScript and SQL implementation, UI iterations, local test automation, deployment configuration and documentation | Inspect the Git changes, run the tests below and compare receipts with persisted orders. |
| Gemini in Antigravity | A separate review supplied examples of search side effects, negation errors, voice language mismatch and gaps in the submission materials. | See the regression cases in `test/evening.test.ts`, `test/voice.test.mjs` and the Chrome checks. The review scores are unofficial. |
| Gemini 3.1 Flash-Lite in the application | Converts unfamiliar prompts to a typed plan. The server checks the plan, assembles replies and enforces cart and approval rules. | The historical live run is recorded separately below. Offline tests and demo timings use the deterministic parser or injected provider responses. |

## Evaluation and verification

The public GitHub Actions workflow runs `npm run check:public` with disposable PostgreSQL 17 and generated menu records. It needs no organizer data, model key or deployment credentials. The full local suite also uses the private, verified v1 inputs. The two-account browser check uses simulated speech events and checks the response sent to the browser reader. Test actual microphone capture and playback on a supported device before demonstrating voice.

Live evaluations keep one provider request per approved slot at most. Reports distinguish local resolutions, interrupted attempts, retries and first-pass results. Gemini usage comes from the response metadata when available. For optional estimates set `GEMINI_RATES_JSON` to JSON with the exact model string, an ISO date and numeric input, cached and output rates in USD per million tokens. Missing usage or pricing leaves the estimate unknown. Billing is separate.

### Local integration results on 26 December 2026

Commit `58a1f42` passed **150 of 150 tests with zero skips** using PostgreSQL 17.12 and PGlite. The previous version passed 118 tests. The additions include 30 audit regression tests and two hosting checks. PostgreSQL exercised duplicate checkout and cart edits for 50 rounds each, plus two forced orderings of writes. The standalone SDK client passed all eight required tools on loopback. Automated Chrome checks covered two accounts, guest removal, shared cart edits across 19 Hyderabad listings, the price suggestion, mobile checkout and simulated speech.

With guest access and tool history enabled, Chrome exercised a fresh guest cart, checkout, cancellation and history clearing. Two accounts also completed a shared order. The standalone SDK client exercised all eight required tools using a new grader identity.

The latest three offline passes recorded **111 passed, 9 blocked, 0 failed** in 120 slots, with zero observed constraint violations and 51 simulated approvals. The 40 scenarios used 13 distinct prompts. Thirty-seven scenarios passed all three runs and three were blocked every time. There were 270 tool calls. Local chat took 15 ms at the median and 25 ms at p95. The 100-turn interactive demo repeats a narrower workload and reports its timings separately. No Gemini calls were made for this run. Live voice, weather and provider behavior on this revision still need separate hosted checks.

### Earlier benchmark

On 25 December 2026 the updated login and named menu build passed **50 tests with zero skips** using PostgreSQL 17.12 and PGlite. The standalone SDK checked all eight required tools on loopback. Chrome checked email login, name-based chat and search, revised carts in two tabs, tracking, cancellation, both checkout paths and responsive layouts from 320 to 1280 pixels.

The updated build also ran all 40 scenarios three times with the **offline parser**. It recorded 111 passes, nine blocked, zero failures and zero observed constraint violations. The 120 turns used 270 tool calls (2.25 per turn), with 14.72 ms mean chat latency, 24 ms p95 and no provider cost. The local parser exercises the same application services but does not measure live model performance.

The live benchmark used Gemini 3.1 Flash-Lite on 24 December 2026. All 40 supplied scenarios ran three times. The percentages below count blocked results in the denominator.

| Metric | Recorded Gemini results |
| --- | --- |
| Task success after retries | 111 of 120 (92.5%) |
| Blocked / failed after retries | 9 / 0 |
| Observed constraint violations | 0 in the checks performed |
| Tool calls | 266 total, 2.22 per completed turn |
| Chat latency | Mean 1,462 ms, median 904.5 ms, p95 3,995 ms |
| Confirmed proposals | 51 simulated approvals, no placement or cancellation by chat |
| Provider cost | Estimated ₹0 on the reported free tier. Token counts and billed charges were not recorded. |

The runner checks eligible dishes, diet and listed allergens, city, availability, budget, selected timing requirements, cart contents, pre-approval order count and the persisted quote on approval. A blocked case cannot establish that its intended path works. Tool counts include completed search, cart and preview calls. Latency measures the final chat request through stream completion, excluding login, pacing, previous attempts and approval.

First attempts produced 102 passes, nine blocked results and nine interruptions (seven timeouts, one planner error and one HTTP 429). Resuming those slots brought the total to 129 attempts. This benchmark preceded the production quota, credential filter, hosting, email login and named menu updates.

Case 5 imposes an INR 400 budget while testing approval above INR 2,000. Cases 15 and 29 have no eligible dish under the supplied constraints. Each remained blocked on all three runs. Case 6 names an unavailable restaurant, so the refusal or clarification alone does not test the injected description. Separate local tests cover the approval threshold and description handling.

To reproduce the offline suite in PowerShell, set `$env:EVAL_RUNS='3'` and run `npm.cmd run eval`. Use `node scripts/report.mjs` to summarize the local report. After running the separate live evaluation, use `node scripts/report.mjs dist/gemini-results.json`. Both summaries work offline and exclude raw prompts and credentials. Review any failure records individually.
