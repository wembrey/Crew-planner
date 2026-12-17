# Crew planner

Plan crew availability for race boats across a season, so skippers and crews can see weeks ahead when a boat will be short-handed.

Built for Silverback at CBYC, and designed so it can run several boats and be handed over to the club.

## What it does
- Crew mark race days **in**, **maybe** or **out**, one at a time or as a date range (holidays).
- Each race day shows the crew count, and goes green, amber or red against the boat's minimum crew and required tags (e.g. Skipper, Foredeck).
- **Copy WhatsApp summary** produces a ready-to-paste message for the crew group.
- Admins upload a header photo per boat.

## Roles
| Role | Can do |
|---|---|
| Crew | Set their own availability on boats they crew for |
| Crew admin (per boat) | Add, approve, tag and remove crew; boat settings and photo; boat-only race days; edit anyone's availability |
| System admin | Everything above on every boat; add boats; manage the club calendar, branding and other system admins. Emailed whenever **any** admin role changes. |

## Who can get in
- Cloudflare Access sits in front of the whole site and emails a one-time code to prove the person owns the address.
- Access then asks the app (**External Evaluation**, `/ext/evaluate`) whether that email is a system admin or on an active crew. The app's crew list *is* the allow-list: adding someone in the admin panel lets them in, and nobody edits Cloudflare settings or holds a Cloudflare API token.
- The app also checks on every API call, so removing someone locks them out immediately, even mid-session.
- Strangers can only reach the public **/join** page (Turnstile, 5 requests per IP per hour, max 20 open requests). Join requests email that boat's crew admins (or system admins if it has none). The page gives the same answer whether or not the email is already known.
- Every membership, admin and settings change is in the audit log (Admin > Activity; all boats under System).

## Data
- `data/season-2027.json`: club race days, **estimated** from the 2026 CBYC race cards shifted 52 weeks. Replace with real dates in the app (Admin > Race days) when the club publishes them.
- `data/boat.json`: the first boat. `data/app.json`: app name and club branding.

## Run locally
```
npm install
cp .dev.vars.example .dev.vars
node scripts/gen-eval-key.mjs   # paste the output into .dev.vars as EXT_EVAL_PRIVATE_JWK=...
npm run db:local
npm run dev                     # http://localhost:8788
```
Locally you're signed in as `DEV_USER_EMAIL`; send an `X-Dev-User: someone@example.com` header to act as someone else. Emails are written to `.wrangler/tmp/email/` instead of being sent.

## Go live (Cloudflare free plan)
1. `npx wrangler login`
2. **Database:** `npx wrangler d1 create crew-planner`, paste the `database_id` into `wrangler.toml`, then `npm run db:remote`.
3. **Secrets:**
   ```
   node scripts/gen-eval-key.mjs | npx wrangler secret put EXT_EVAL_PRIVATE_JWK
   npx wrangler secret put BOOTSTRAP_ADMINS   # your email: you become system admin on first sign-in
   npx wrangler secret put RATE_SALT          # any random string
   ```
4. **Turnstile:** Dashboard > Turnstile > Add widget for `crew.willembrey.co.uk`. Put the site key in `TURNSTILE_SITE_KEY` (wrangler.toml) and `npx wrangler secret put TURNSTILE_SECRET`.
5. **Email:** Dashboard > Email > Email Service: onboard `willembrey.co.uk` as a sending domain (adds DNS records under a `cf-bounce` subdomain; it doesn't touch your existing MX). Set `MAIL_FROM` (e.g. `crew@willembrey.co.uk`). On the free plan, each admin's address must be added and verified as a destination address before they get emails.
6. **Deploy:** `npm run deploy`. This also attaches the custom domain `crew.willembrey.co.uk`.
7. **Access:** Zero Trust > Access > Applications:
   - **App 1, "Crew planner public"** (self-hosted): `crew.willembrey.co.uk/join`, `crew.willembrey.co.uk/ext/*`, plus `/favicon.svg`. Policy: **Bypass**, Include Everyone.
   - **App 2, "Crew planner"** (self-hosted): `crew.willembrey.co.uk`. Login method: One-time PIN. Policy: **Allow**, Include **External Evaluation** with Evaluate URL `https://crew.willembrey.co.uk/ext/evaluate` and Keys URL `https://crew.willembrey.co.uk/ext/keys`. Session duration: 1 week or so.
   - Copy App 2's Application Audience (AUD) tag into `ACCESS_AUD`, and your team domain (`https://<team>.cloudflareaccess.com`) into `ACCESS_TEAM_DOMAIN`, then `npm run deploy` again.
8. Sign in, open **Admin**, and add your crew. Pin `https://crew.willembrey.co.uk` in the WhatsApp group, and share `https://crew.willembrey.co.uk/join?boat=silverback` with anyone new.

The API fails closed: if `ACCESS_AUD`/`ACCESS_TEAM_DOMAIN` aren't set it refuses every request. Never set `DEV_USER_EMAIL` in production.

## Handing over (e.g. to the club)
Nothing about Silverback or this domain is hard-coded; branding, boats and admins live in the database.
1. In the app: add the club's people as **system admins** (System tab), set the app name/club under **Branding**, and add their boats with crew admins.
2. Either keep it running on this Cloudflare account, or move it: create the club's own Cloudflare account, export the data (`npx wrangler d1 export crew-planner --remote --output backup.sql`), and follow **Go live** on their account with their domain, importing `backup.sql` instead of running the seed.
3. Transfer this GitHub repo to the club's organisation.
4. Remove yourself as system admin when you're done; the audit log keeps the history.

## Stack
Cloudflare Worker with static assets (`src/`, `public/`), D1 for data and photos, Cloudflare Access (one-time PIN + External Evaluation), Turnstile, Email Service. No build step and no frameworks.
