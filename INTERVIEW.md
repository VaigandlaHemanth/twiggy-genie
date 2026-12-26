# Show that Genie can say no

## Before sharing your screen

With the catalogue installed, run `npm.cmd run showcase` in the project folder. Open the two verified links printed in the terminal. The ports can change each time. Use fictional details for the app. The dashboard creates a separate disposable account. Both demos run locally without a Gemini key.

For the last 30 seconds of a 90-second walkthrough, show the PostgreSQL test results. At commit `8934d2d`, all 162 checks passed with zero skipped. The four PostgreSQL race tests include two controlled cases. If an edit commits first, checkout rejects the outdated receipt. If checkout commits first, the delayed edit loses and the order retains the approved items. The in-memory dashboard alone cannot establish these database results.

One local showcase run measured **7.3 ms median and 11.9 ms p95** across 20 repetitions of the same five turns. The server made zero planner calls on that workload. Quote the numbers from the current screen when presenting, and label them as local HTTP timings.

## A one-minute demo

With the catalogue installed, run `npm.cmd run interview` from the project folder and open [the local dashboard](http://127.0.0.1:3190/). The terminal must stay open. **Run again** creates a new in-memory database, executes real HTTP requests and checks the stored order count. The page runs only on this machine.

1. **Start with the failure you prevented.** “If I ask for a meal under ₹300, then say ‘make it two’, the system has two jobs. It needs to remember what I meant and also know when to refuse.”
2. **Point at the five turns.** “Genie keeps the second choice and a peanut exclusion across turns. One portion costs ₹286. Two would cost ₹572, so the cart stays at one. Opening the restaurant manually keeps the same limits.”
3. **Run it again.** “Here is the time until the complete response arrives, including database work over local HTTP. For these requests, the server can resolve the meaning directly. A request with an unfamiliar qualifier goes through the planner.”
4. **Show the order count.** “Ten requests confirm one receipt. They all get the same order back. If the cart changes first, that receipt can no longer authorize an order.”

## A second demo with an unexpected budget

Use a vegetarian Hyderabad profile with a saved cap above ₹300 and an empty cart. Ask “Show veg biryani under ₹200”. In the supplied catalogue a ₹228 option takes about 21 minutes. Ask the interviewer to pick a new budget. The server computes the difference from eligible catalogue entries, with no generated prices. Choosing **Try ₹228** repeats the search. The cart stays empty until you add something.

Then review an item, search under a smaller budget and show that the original receipt still works. To demonstrate the opposite case, change a quantity in another tab and put it back. The old receipt can no longer authorize that cart revision.

## Three-line project summary

```text
Twiggy Genie connects streaming food-ordering chat, a Gemini planner and eight required MCP tools to one TypeScript and PostgreSQL service.
The server checks diet, listed allergens, budget and ETA. Chat can prepare a receipt, and orders above ₹2,000 need a second approval.
A version check and a unique preview ID prevent stale or duplicate simulated orders. PostgreSQL 17 tests force both orderings of a cart edit racing checkout.
```

## What to show if they ask how

| Question | Evidence |
| --- | --- |
| Why does the router skip a model call? | [Conversation routing](src/conversation.ts) recognizes a complete search grammar and resolves references against prior results. [Tests](test/evening.test.ts) cover 24 combinations of wording, budget and exclusions plus an unfamiliar qualifier that must reach the planner. |
| Can the model silently spend money? | [Genie](src/genie.ts) can propose a cart. It has no checkout or cancellation tool. A customer reviews a versioned receipt. Orders are simulated. |
| What stops a duplicate? | [Checkout](src/commerce.ts) consumes the approved cart revision and inserts the order in a single SQL statement. The [schema](src/db.ts) allows one order per preview. A retry returns the existing order. |
| What happens between tabs? | In the app, open a receipt, edit the cart in another tab and go back to confirm. The server rejects the stale receipt. Open a new review to see the revised total. |
| How do you test actual concurrency? | Run `npm.cmd run check:postgres`. [PostgreSQL tests](test/postgres-races.test.ts) race duplicate confirmations for 50 rounds, race checkout against cart edits for 50 more, then force each side to win in separate tests. |
| Where is the model useful? | An open-ended request can use Gemini when configured. The server validates the proposed action and prices the actual catalogue entries. The offline planner recognizes fewer requests. |

## What the measurements mean

[The benchmark](scripts/interview.mjs) signs in a fictional account, warms up once, then repeats the same five-turn conversation 20 times. It resets the cart and chat between conversations. Each sample runs from starting the HTTP request through receiving the entire event stream. The dashboard reports nearest-rank p50 and p95 across 100 turns. Lower times are better. Startup, signup, resets, checkout, browser rendering, hosted network latency and model inference are excluded.

The local planner is instrumented to count invocations. One invocation can have a very different cost in a hosted configuration. Do not extrapolate these results to all requests or quote them as Gemini latency. The checkout demonstration sends overlapping HTTP requests to PGlite, which uses one database connection. Use the separate PostgreSQL results to discuss transactions under concurrent writes.

## Earlier Gemini run

An earlier build completed 102 of 120 slots successfully on the first attempt and 111 after retries. The 40 scenarios use 13 distinct prompt texts and 39 profile records. Twenty-nine scenarios passed all three runs on first attempts, rising to 37 after retries. Three were consistently blocked. Completed-turn p95 was 3,995 ms. Including seven timeouts, p95 was 25,004 ms across the 128 timed attempts out of 129. One duration was missing. The two workloads differ, so subtracting the local median from the Gemini median does not measure a speedup.

## Example comparison on 26 December 2026

The same script ran on the saved version and the redesign in alternating order on one Windows machine. Each cell for latency shows all three runs in milliseconds. Each run timed 100 turns with an offline planner.

| Version | p50 per run | p95 per run | Planner calls per 100 turns |
| --- | --- | --- | --- |
| Saved | 7.3, 7.5, 7.7 | 13.5, 11.8, 11.4 | 20 in every run |
| Redesign | 7.5, 7.2, 7.0 | 12.6, 11.4, 10.6 | 0 in every run |

The latency ranges overlap. The repeatable gain is that the initial browse request now skips planning, saving one invocation per conversation for this flow. The other four turns already used the conversation state directly. The client also verifies the budget, exclusion, second selection, final cart, invalidated receipt, absence of unapproved orders and single order after concurrent confirmation.

For a terminal-only run use `npm.cmd run benchmark`. The last line contains aggregate JSON. Neither command uses Gemini credentials or connects to a hosted database.
