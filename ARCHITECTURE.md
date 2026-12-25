# Twiggy Genie architecture

Express serves a small static browser client, server-sent chat events and a stateless Streamable HTTP MCP endpoint. The TypeScript app uses Zod and a shared tool registry. Both chat and MCP invoke the same services in process. The browser is plain JavaScript and CSS. This checkpoint keeps the starter SQL migrations and Node test runner.

## Accounts

New accounts use email and password. The server uses a unique SHA-256 digest of the trimmed, lowercase email for lookup. This does not anonymize guessable addresses. It hashes each password with Node's async scrypt and a random 16-byte salt (N = 32768, r = 8, p = 3). Legacy accounts retain their original sign-in key digest. There is no verification or password recovery. Use fictional addresses. The account stores a simulated street address separately from the ordering profile and excludes it from model prompts and MCP results.

A separate random session cookie is HttpOnly, SameSite Strict and expires after eight hours. Browser POSTs require JSON and matching Origin. The app uses Secure cookies in production. Local mode binds to loopback. Hosted mode pins the HTTPS origin to the Render hostname for browser writes and receipt links. It ignores forwarded host and protocol headers. Agent credentials are independently rotated and expire in two hours. Public grader tokens have their own account scope and quota. The legacy approval bearer exists only for internal fixtures.

## Conversation

The local parser and Gemini both emit one typed plan per turn. Gemini receives the submitted message and planning instructions. The app streams start, tool calls, validated results, a server-written summary and completion. It does not expose hidden model reasoning or stream model tokens. Simple follow-ups resolve against a session-specific shortlist before Gemini. The database keeps five structured turn snapshots with a 30-minute idle expiry, including filters, menu choices and version numbers. No full transcript or speech recording is stored. Clear, logout, profile changes and successful checkout invalidate context. A stale cart revision cannot write a fresh selection. Unknown choices trigger a question.

Live planning may retry a transient connection failure, timeout or upstream 5xx once within 25 seconds, before any tool mutation. Each attempted provider call consumes a reservation. Invalid plans, aborted turns, authentication errors and quota errors stop without replay. A provider 429 starts a process-local cooldown. The evaluation runner disables automatic retries to respect its approved request budget. Public grader bearer chat stays on the fixture to protect provider quota. Model requests require a browser-linked actor. Production chat uses database-backed request caps per account and across the deployment. See DEPLOYMENT.md for window sizes, limitations and outstanding hosted checks.

The catalogue importer strips descriptions. Search only uses typed fields and checks open status, city, price, diet, listed allergens, requested spice and estimated time. Rules use saved profile restrictions, explicit English and Hinglish patterns and the parsed plan. Additional restrictions persist when applied to a cart. A new checkout restriction invalidates older receipts. Emptying a cart or completing checkout clears cart-specific restrictions. Search-only requests do not rewrite the saved profile. A model can still misunderstand new constraints. Users should save important exclusions at signup and verify the receipt. A supplied empty allergen list is distinct from missing metadata. Cross-contact is unknown.

## Checkout

A receipt quotes item lines, listed allergens, diet flags, maximum parallel preparation time plus city-centre travel, total and applicable limits. Travel uses straight-line distance at 18 km/h with a five-minute floor. Multiple portions are assumed to cook in parallel. Fees are zero. The only payable amount is the sum of line totals in paise.

Previews expire after ten minutes. Quote fingerprints cover the profile and checked quote. A cart revision change invalidates previous previews even after a revert. The browser confirms through an owner-scoped session. A second distinct action is required above ₹2,000. The grader protocol has a separate two-request challenge for that threshold. The final SQL statement conditionally consumes a single cart version and inserts the order. Duplicate calls resolve by owner and unique preview ID. The catalogue is seeded at startup and assumed stable during placement. Concurrent live repricing would need transactional catalogue locking or version checks.

Orders progress by database timestamps at 0, 10, 25, 60 and 120 seconds. Cancellation is only possible before dispatch at 60 seconds. The simulated timeline is independent of the delivery estimate. Owner scoping applies to reads and writes.

## Shared orders and preferences

Personal cart edits and compound requests use the same conditional SQL write after checking the combined order. Browser profile updates atomically increment the profile and cart versions and clear chat context. Order history paginates immutable quotes using an owner-scoped cursor.

The host chooses one restaurant. A random link fragment is exchanged for authenticated membership. Only a digest is saved. The draft expires after two hours and supports up to ten participants. Edits require the current version and affect only the caller's quantities. The server checks the union of exclusions, strictest diet and time limit, each member's subtotal and the host's total budget. Each checkout checks all profile versions, the quote, owner, expiry and draft revision. A transaction locks the draft, and a unique order constraint prevents double consumption. The approved group quote is archived as an expired preview for the shared order ledger. Personal and MCP checkout cannot consume it.

The client refreshes the shared view every five seconds while open. Browser speech recognition fills an editable draft and browser text-to-speech can read the actual reply. Neither grants approval. Weather queries use only city-centre coordinates, a 1.5 second timeout and a 20-minute cache.

## Verification limits

Fixture tests, simulated transport checks and live provider evaluations are distinct. With no live key, the provider adapter is exercised with injected responses only. The separate SDK process exercises loopback HTTP. The local ingress tests simulate an HTTPS origin. A deployed instance still needs end-to-end checks through the hosting proxy. The demo supports email login, legacy accounts and scoped MCP tokens.
