# Crew planner

Plan crew availability for a race boat across a season, so the skipper and crew can see weeks ahead when the boat will be short-handed.

First boat: Silverback (CBYC). Built to be reusable for other crews later.

## How it works (v1)
- Each crew member marks race days as **in**, **out** or **maybe**, including long blocks such as holidays.
- Admins (skipper and a couple of others) can edit anyone's availability and the boat settings.
- Each race day shows a crew count and is flagged when below the minimum crew or missing a required role (skipper, foredeck).
- A "copy summary" button produces a WhatsApp-ready message for the crew group.

## Run locally
```
npm install
cp .dev.vars.example .dev.vars   # signs you in as a fake local user
npm run db:local
npm run dev                      # http://localhost:8788
```
Locally, send an `X-Dev-User: someone@example.com` header to act as another person.

## Deploy (one-off setup, Cloudflare free plan)
1. `npx wrangler login`
2. `npx wrangler d1 create crew-planner` and paste the `database_id` into `wrangler.toml`.
3. `npm run db:remote` to create the tables and load the season. (Later schema changes: `npx wrangler d1 migrations apply crew-planner --remote`.)
4. `npx wrangler pages project create crew-planner`, then `npm run deploy`.
5. In the Pages project, add the custom domain `crew.willembrey.co.uk`.
6. Zero Trust > Access > Applications > Add self-hosted app:
   - Domains: `crew.willembrey.co.uk` **and** `crew-planner.pages.dev` (so the pages.dev URL can't bypass login).
   - Login method: One-time PIN (email).
   - Policy: Allow, Include "Everyone". Access proves the person owns the email; the app decides who's on the crew. Anyone not on the list can only send a join request.
   - Copy the Application Audience (AUD) tag.
7. In `wrangler.toml` set `ACCESS_TEAM_DOMAIN` (e.g. `https://yourteam.cloudflareaccess.com`) and `ACCESS_AUD`, then
   `npx wrangler pages secret put BOOTSTRAP_ADMINS` with your email, and `npm run deploy` again.
8. Sign in, then add crew by email (or approve their requests) under **Admin**.

The API verifies the Access JWT signature, audience and issuer on every request, and fails closed if Access isn't configured. Never set `DEV_USER_EMAIL` in production.

## Look and feel
The header uses an original illustration (`public/hero.svg`). Admins can upload their own photo under **Admin > Header photo**. The browser resizes it to at most 2000px wide JPEG before upload, and it's stored in D1 (no R2 bucket needed). The server accepts only JPEG or PNG, checked by file signature.

## Stack
Cloudflare free plan: Pages (site), Pages Functions (API), D1 (database), Cloudflare Access with email one-time PIN (login). Hosted at crew.willembrey.co.uk.

## Data
- `data/season-2027.json`: race days. 2027 dates are **estimated** from the 2026 CBYC race cards shifted 52 weeks; replace with the real race cards when the club publishes them.
- `data/boat.json`: boat settings (minimum crew, required roles).

## Sources
- Race cards: https://cbyc.co.uk/sailing/
- Results: https://www.architecture-works.com/Results/index.htm
- Shanghai Cup 2027 provisional dates and Holms Race: https://pccsail.com
