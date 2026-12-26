# Deploy Twiggy Genie on Render with Neon

Use one web service and a dedicated PostgreSQL database. Keep secrets, catalogue files and local reports outside Git. The browser and MCP endpoint share the web service.

## Setup

1. Create an empty Neon database and a role that can create tables and indexes. Use a region near Singapore. Copy the direct PostgreSQL connection string into the private Render configuration.
2. In Render, create a Blueprint from the reviewed repository on the main branch. Review [render.yaml](render.yaml) before applying. It selects one free Node 22 service in Singapore, manual deploys and a health check at /healthz.
3. Enter the three private values below in Render. Keep them out of build commands, screenshots and source files. Check the service plan before creating resources.
4. The build installs locked dependencies, compiles TypeScript and downloads the authorized archive. It checks the pinned SHA-256 before extracting only the restaurant and dish tables into dist/catalogue. The build needs unzip on Linux. A missing archive, unexpected checksum or incorrect table count stops the build.
5. At startup, the server migrates the database and upserts the catalogue. It binds to the platform port and uses the HTTPS origin from RENDER_EXTERNAL_HOSTNAME. It requires a Neon hostname and sets sslmode=verify-full. Local development stays on loopback by default.

| Private Render variable | Value |
| --- | --- |
| DATABASE_URL | Dedicated Neon PostgreSQL connection string with credentials |
| TWIGGY_DATA_URL | Direct, authorized HTTPS link to the v1 ZIP, without redirects |
| GEMINI_API_KEY | Server-side Gemini key with access to the configured model |

## Feature rollout

The Round 2 blueprint sets `TWIGGY_GROUPS=1`, `TWIGGY_VOICE=1` and `TWIGGY_WEATHER=1`. The application defaults each optional feature to off when omitted. Check all three values on the existing service before a manual rollout. Editing `render.yaml` locally does not update that service. Time-based picks and Hinglish work without switches. Weather requests use city centres only. Speech depends on browser capabilities and user permission.

Apply the additive schema on an isolated database first. Verify `npm run check:public` in CI, run the private tests and both Chrome suites locally, then manually deploy the reviewed commit. Check the two-account link, rejected stale group receipt, microphone input, audible total and time-based fallback on the hosted URL. In case of a regression, disable the affected switch or restore the previous application revision. Keep the database intact.

## Verify the service

- Open /healthz on the assigned HTTPS domain. Expect status ok and mode gemini. This checks database connectivity and planner selection. A live provider request is a separate check that consumes quota.
- In a fresh private window, choose **Try a demo account**. Request a veg dum biryani, check the receipt and expand **Steps used**. Review and confirm, then cancel before dispatch. Use another profile to verify a separate cart.
- Sign up with a simulated profile. Check the secure session cookie, sign out and sign back in. Test an ordinary cart update and a stale receipt across two tabs. Verify that an order over INR 2,000 requires a second approval.
- From a checkout with dependencies installed, run node scripts/mcp-check.mjs https://YOUR-SERVICE.onrender.com with the actual service URL. This creates a disposable grader account, places a simulated order and cancels it.
- Issue a browser-linked token, check the approval link on the same HTTPS domain, revoke it and check that the token stops working. Configure MCP_ALLOWED_ORIGINS only for specific browser clients that need it.
- Check persistence across a restart and allow time for cold starts on the free service. Recheck the live URL before sharing it. Suspend the service if the checks reveal an access or data isolation issue.

## Limits

Production chat allows 30 turns per account per minute. Gemini additionally allows four requests per account per minute, ten per minute across the service and 300 per UTC day. Fixed windows can allow boundary bursts. Each retry consumes a reservation. Failed requests can consume reservations. Provider quotas also apply and the counters cannot guarantee a billing ceiling. The evaluation launcher runs separately. Grader chat uses the local parser.

Keep `POST /api/eval/token` reachable without an existing login throughout the stated Round 2 review period, through 31 January 2027. The blueprint sets `TWIGGY_ENABLE_EVAL_TOKEN=1` explicitly. If omitted, token issuance defaults on in local development and the hosted Render configuration (`TWIGGY_HOSTED=1` and `RENDER=true`). Other production configurations default off. Verify the setting and the standalone SDK check on an existing service. Each request is rate-limited and creates an isolated grader identity. After grading ends, set `TWIGGY_ENABLE_EVAL_TOKEN=0` to disable issuance.

By default the server uses the socket address for login and grader limits. If the hosting provider confirms the proxy addresses and forwarding policy, set `TWIGGY_TRUSTED_PROXIES` to the comma-separated IP addresses or narrow CIDRs of those proxies. Do not guess a hop count. Verify that separate clients receive independent limits at the ingress. Unconfigured proxies can group clients together. Login throttling and the two simultaneous password checks are process-local. Plan a separate migration step and shared throttling before running multiple replicas. Use only simulated profiles and orders.
