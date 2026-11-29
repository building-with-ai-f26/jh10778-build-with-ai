# SECURITY.md — Hidden Shelf (Build 3 Security Audit)

**Audit date:** November 23, 2026 · **Lane:** Beginner

## What kind of app this is
**No AI and no database.** Hidden Shelf is one static HTML/JavaScript page hosted on GitHub Pages:
- **Live app:** https://building-with-ai-f26.github.io/jh10778-build-with-ai/app.html
- **Product page:** https://building-with-ai-f26.github.io/jh10778-build-with-ai/

The browser calls the public Open Library Search API (no key needed) and sends analytics to PostHog. The user's log, ratings, quotes and profile are saved **only in their own browser** (localStorage, plus IndexedDB for photos). Nothing is written to a server, so there is no database, no sign-in and no paid API.

## What I checked
| # | Check | Result |
| --- | --- | --- |
| 1 | **Access controls.** No sign-in and no database, so the secret-key search (step 2) is the test. | ✅ Passed (see step 2). Each visitor's data lives only in their own browser, so one visitor cannot read another visitor's log. |
| 2 | **Secret keys.** Searched the repo (all files and full git history) and the live site code for `sb_secret_`, `service_role`, `sk-or-`, `sk-ant-`, `sk-proj-`, `sk_live_`. | ✅ No real keys. The only match is the placeholder `sk-or-v1-replace-with-your-key` in `.env.example`. There is no `.env` file, and `.env` is in `.gitignore`. The PostHog `phc_` token in the HTML is public by design. |
| 3 | **File storage.** | ✅ Not applicable. Quote photos are stored only in the user's own browser (IndexedDB), never uploaded. |
| 4 | **Protect production from the agent.** | ✅ "Ask me first" list added to `AGENTS.md`. No database, so no backup is needed. The coding agent has no GitHub push access; I upload every change myself through the GitHub website. |
| 5 | **Spending caps and rate limits.** | ✅ Not applicable yet. No paid API is called (Open Library is free; PostHog free tier is 1M events/month). Build spend so far: $0.00. |
| 6 | **Dependencies.** `npm audit` / `pip-audit` | ✅ Not applicable. The app has no packages (no `package.json` or `requirements.txt`); only the PostHog snippet loads from PostHog's own CDN. |
| 7 | **Agent security review.** Asked Claude Code to look for ways to break the app. | See findings below. |

## Findings from the agent review
1. **Text from Open Library and from the user is shown on the page.** Risk: if a book title contained HTML, it could run code (XSS). Book titles, authors, notes and quotes are escaped before they are inserted into the page, so they show as plain text.
2. **Data lives only in one browser.** Risk: clearing browser data or switching phones deletes the user's log. This is a data-loss risk, not a security hole. It is listed as a known limitation.
3. **Reflections can be personal.** The written story and "what it changed" answers never leave the browser. PostHog only receives the book title, the three adjectives, and yes/no flags for whether the other answers were filled in. When an AI model is added later, reflections will go to the model through a server, with a rate limit and a spending cap.

## Remaining issues / next steps
- When the AI model is added: it needs a small backend (key stays on the server), a per-visitor rate limit that returns `429`, and a hard monthly spending cap on OpenRouter.
- If accounts or the Book Club are added: use Supabase with Row Level Security on every table and test that Account B can't read Account A's data.
