# Twiggy Genie · Private v6.1

This simulated food-ordering app runs on loopback. It never contacts a restaurant or payment provider. Keep the original ZIP separate. The source package excludes organizer data, local databases, credentials and installed dependencies.

## Windows setup

Use Node 22 or 24 with npm. Open PowerShell in the extracted folder with package.json. For a fresh installation run

```powershell
npm.cmd ci --no-audit --no-fund
powershell.exe -NoProfile -File .\scripts\dataset.ps1
npm.cmd start
```

Open http://127.0.0.1:3000 in Chrome. Use this same hostname for receipt links. The dataset helper checks the v1 ZIP SHA-256 from the project spec, then extracts restaurants.json, dishes.json and intents.json into data/twiggy_genie_v1. You can pass -Archive with a local ZIP or set TWIGGY_DATA_DIR to your own extracted directory. The helper preserves existing JSON files. Starting the app validates 120 restaurants, 3,000 dishes and 25 dishes per restaurant. Local accounts persist in .twiggy-db. Run a single process per disk database. For PostgreSQL set DATABASE_URL before starting.

## Walkthrough

1. Create a Hyderabad vegetarian profile with a peanut exclusion and ₹3,000 budget. Save the generated private key in a password manager. It is shown once and has no recovery flow. Sign out and sign in with that key to return to this account.
2. Search for "Tiffin Express" to compare the two Hyderabad listings by cuisine, delivery time and rating. Try "biryani" and switch between Restaurants and Dishes. Select a card to browse its eligible menu, then use Back to results. The food photos illustrate cuisines and may repeat. Catalogue numbers remain available to the agent.
3. Open Ask Genie. Try “add D2484”, then close the receipt and send “make it two”. Compare the payable total, item flags and estimated delivery time. You can also search by cuisine or show a menu with “Show R100”.
4. Open a second tab and change the quantity. Confirming the old receipt must fail. Review the new cart and confirm once. Try nine portions of D2484 in a fresh cart for the second approval above ₹2,000. Track the simulated order or cancel before dispatch.
5. Open Account to issue a two-hour MCP bearer for the same cart. Reissuing or revoking invalidates the old token. Signing out ends the current browser session separately. Keep the sign-in key and the agent token private.

## Chat providers and evaluations

The default parser is a deterministic development fixture with limited English patterns. The browser labels its mode. For a live run set GEMINI_API_KEY and GEMINI_MODEL in the server process environment to a valid key and a model ID supporting structured output on generateContent. The app does not automatically read a .env file. Restart npm start after configuration. Live chat sends the message to Google. Use simulated details only. Model calls can consume quota. No public deployment is configured.

```powershell
npm.cmd test
# Windows x64, including the PostgreSQL concurrency tests
npm.cmd run check:postgres
npm.cmd run check:mcp
npm.cmd run eval
# Optional, with Chrome and Playwright installed locally
npm.cmd run check:browser
# Only after setting both Gemini variables and checking quota
npm.cmd run eval:live
```

For a guided Windows check, run `.\Check-Gemini.cmd`. It prompts for a key and sends one simulated cart request to Gemini 3.1 Flash-Lite. Press Enter to stop. If a prior full or interrupted report exists, the launcher offers `RETRY N` for one example per distinct prompt with an incorrect response. It skips cases with no usable response and saves the sample in dist/gemini-retry-results.json. The sample does not replace the full evaluation. Use `RUN 120` for three complete passes over the 40 cases. This archives the prior full report in dist before running. The launcher spaces batch requests at least four seconds apart. The evaluation stops on authentication, configuration, quota or DNS errors and after three consecutive provider failures. Only the launcher prompts for confirmation. Running eval:live directly uses the configured credentials immediately.

To continue a partial three-run evaluation, use `.\Check-Gemini.cmd resume`. Enter your key at the masked prompt. This skips the cart check. Type `RESUME N` with the displayed number of remaining requests or a smaller positive integer to cap the batch. Press Enter to exit without sending a request. The default launcher interval is 13 seconds. Override EVAL_INTERVAL_MS (1000 to 60000) only to suit your project's quota. Check the project's active limits in Google AI Studio before resuming after HTTP 429.

Resume verifies the model, dataset hash, total size and run/case identities. It preserves scored failures, passes and blocked cases. It fills missing slots and retries attempts that failed before a usable response. The runner backs up dist/gemini-results.json before resuming and updates it after each case. The summary uses the most recent attempt for each slot. Report previous_attempts and attempts alongside the summary when evaluating reliability. A resumed batch is not a fresh uninterrupted evaluation.

The optional Chrome check uses an installed Playwright module. Set PLAYWRIGHT_PATH to its absolute package directory if it is outside node_modules. The main test suite uses the pinned dependencies.

On Windows x64, check:postgres looks for postgresql-17.12-4-windows-x64-binaries.zip in Downloads or fetches it from EDB. You can supply an archive path after `--`. The script verifies the pinned SHA-256, starts an isolated server on loopback with a random password, runs npm test and removes its temporary cluster. The report goes to verification/postgres-local.txt. It does not install a Windows service.

The checkout, commerce tools and four concurrency tests use TEST_DATABASE_URL. The other suites use PGlite. Running npm test directly without TEST_DATABASE_URL skips the four concurrency tests. On other platforms set TEST_DATABASE_URL to an empty disposable PostgreSQL database before running npm test. Never use production data for these checks.

The evaluation runner creates a disposable browser account per intent and uses HTTP chat, receipt and confirmation requests, then queries saved state. It preserves the organizer's profiles and defaults missing budgets to ₹500. EVAL_RUNS sets repetitions from 1 to 10. Mode-specific output goes to dist/fixture-results.json or dist/gemini-results.json. A missing live configuration stops the live command. See verification/ for local results. The simulated approval in the runner exercises checkout after verifying no automatic order was created. The runner does not prove what a human read. Its semantic checks cover the supplied cases and cannot grade arbitrary conversations.

## MCP

Use Streamable HTTP at http://127.0.0.1:3000/mcp with Authorization: Bearer followed by a space and the token. MCP_ALLOWED_ORIGINS accepts comma-separated exact browser origins for an Inspector client. The standalone script uses the official SDK. After a separately authorized deployment, node scripts/mcp-check.mjs https://your-host runs all eight tools on an isolated simulated grader account, including order creation and cancellation.

POST /api/eval/token accepts JSON such as `{"diet":"veg","allergens":["peanut"],"city":"Hyderabad","budget":300}` and returns only a two-hour token for a new isolated grader account. Use search_restaurants, get_menu, add_to_cart, view_cart, preview_order, place_order, track_order and cancel_order. set_cart_item is an extra helper with zero for removal. Prices use paise, profile budgets use rupees.

For grader checkout, show the preview, request user confirmation and call place_order with its confirmation_id. Above ₹2,000 the first call returns HIGH_VALUE_CONFIRMATION_REQUIRED. After a distinct approval call preview_order with confirm_high_value_preview_id set to that ID, then retry place_order. The external client owns the user's confirmation UI. Browser-linked MCP accounts instead receive approval_url from preview_order. Open it in the signed-in browser to approve. Calling place_order with that same ID after approval returns the existing order.

## Remaining work

The live evaluation finished with 111 passes, nine blocked cases and zero remaining failures after nine retries across 129 attempts. See verification/summary.txt and verification/gemini-120-final.json. The local app still accepts loopback hosts only. See DEPLOYMENT.md for the pre-deployment review, limits and outstanding hosted checks. No public submission or deployment is included.
