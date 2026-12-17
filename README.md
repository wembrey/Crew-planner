# Crew planner

Plan crew availability for race boats across a season, so skippers and crews can see weeks ahead when a boat will be short-handed.

Built for Silverback at CBYC, and designed so it can run several boats and be handed over to the club.

Live at **https://crew.willembrey.co.uk**. New crew ask to join at `https://crew.willembrey.co.uk/join?boat=silverback` (Admin > Crew > **Copy invite link**).

## What it does
- Crew mark race days **in**, **maybe** or **out**, one at a time or as a date range (holidays). These taps save instantly.
- Race days are grouped into one block per series (Earlybird, Spring, Frostbite...), each with its dates and race count.
- Each race day shows the crew count, and goes green, amber or red against the boat's minimum crew and required tags (e.g. Skipper, Foredeck).
- Optional **nicknames**: crew see each other by nickname on tiles, the grid and the WhatsApp summary; admin lists show full names and emails. Set your own by tapping your column header in the crew grid; admins can set anyone's in Admin > Crew.
- **Copy WhatsApp summary** produces a ready-to-paste message for the crew group.
- Admins upload a header photo per boat and click or drag on it to choose the focus point, with computer and phone previews.
- Admin edits (crew details, tags, roles, race days, boat settings, branding) wait behind a **Save / Cancel** bar; Close or Escape asks before discarding. Add, approve, remove and delete act straight away.

## Roles
| Role | Can do |
|---|---|
| Crew | Set their own availability on boats they crew for |
| Crew admin (per boat) | Add, approve, tag and remove crew; boat settings and photo; boat-only race days; edit anyone's availability |
| System admin | Everything above on every boat; add boats; manage the club calendar, branding and other system admins. Emailed whenever **any** admin role changes. |

## How sign-in works
```
browser ──> Cloudflare Access ──(one-time PIN email)──> person proves they own the address
                 │
                 └── External Evaluation: POST /ext/evaluate (signed by your Access team)
                        app checks: system admin, BOOTSTRAP_ADMINS, or active crew of an active boat?
                        answers yes/no, signed with EXT_EVAL_PRIVATE_JWK (public half at /ext/keys)
                 │
                 └── allowed: request reaches the Worker with a Cf-Access-Jwt-Assertion header,
                     which the API verifies (team keys, AUD, issuer) on every call
```
`/join`, `/ext/*` and `/favicon.svg` bypass Access. They're safe in public: `/ext/keys` is only a public key, `/ext/evaluate` rejects anything not signed by your Access team, and `/join` is behind Turnstile and rate limits.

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
Needs Node.js 20 or later. (On Will's Intel Mac, Node lives in `~/.local/node` because Homebrew no longer supports Intel.)
```
npm install
cp .dev.vars.example .dev.vars
node scripts/gen-eval-key.mjs   # paste the output into .dev.vars as EXT_EVAL_PRIVATE_JWK=...
npm run db:local
npm run dev                     # http://localhost:8788
```
Locally you're signed in as `DEV_USER_EMAIL`; send an `X-Dev-User: someone@example.com` header to act as someone else. Emails are written to `.wrangler/tmp/email/` instead of being sent.

## Go live (Cloudflare free plan)
Status: **live since 17 Dec 2026** (Access, Turnstile and admin email all tested end to end).

This is how the live site was set up. `workers.dev` is switched off (`workers_dev = false`) and everything runs on the custom domain, because some work networks block `*.workers.dev`.

1. `npx wrangler login`
2. **Database:** `npx wrangler d1 create crew-planner`, paste the `database_id` into `wrangler.toml`, then `npm run db:remote`.
3. **Secrets:**
   ```
   node scripts/gen-eval-key.mjs | npx wrangler secret put EXT_EVAL_PRIVATE_JWK
   npx wrangler secret put BOOTSTRAP_ADMINS   # your email: Access lets you in, and you become system admin on first sign-in
   npx wrangler secret put RATE_SALT          # any random string
   ```
4. **Turnstile:** Dashboard > Turnstile > Add widget for `crew.willembrey.co.uk`. Put the site key in `TURNSTILE_SITE_KEY` (wrangler.toml) and `npx wrangler secret put TURNSTILE_SECRET`.
5. **Email:** Dashboard > Email > Email Service > Sending: onboard `willembrey.co.uk` as a sending domain. It adds MX/SPF/DMARC records only under `cf-bounce.willembrey.co.uk`; the root domain's mail is untouched. Don't enable Email *Routing* on a domain that already has mail (it replaces its MX records). `MAIL_FROM` is `crew@willembrey.co.uk`. On the free plan, each admin's address must be added and verified under Email Routing > **Destination addresses** before they get emails (done for crew@willembrey.com; add each new admin as you appoint them).
6. **Deploy:** `npm run deploy`. This also attaches the custom domain `crew.willembrey.co.uk`.
7. **Access:** Zero Trust > Access controls > Applications > Add an application > Self-hosted. (In the current dashboard, login methods are under the app's **Authentication** box: choose One-time PIN, adding it under Zero Trust > Integrations > Identity providers first if it isn't listed.)
   - **App 1, "Crew planner public"** (self-hosted): `crew.willembrey.co.uk/join`, `crew.willembrey.co.uk/ext/*`, plus `/favicon.svg`. Policy: **Bypass**, Include Everyone.
   - **App 2, "Crew planner"** (self-hosted): `crew.willembrey.co.uk`. Login method: One-time PIN. Policy: **Allow**, Include **External Evaluation** with Evaluate URL `https://crew.willembrey.co.uk/ext/evaluate` and Keys URL `https://crew.willembrey.co.uk/ext/keys`. Session duration: 1 week or so.
   - Copy App 2's Application Audience (AUD) tag into `ACCESS_AUD`, and your team domain (`https://<team>.cloudflareaccess.com`) into `ACCESS_TEAM_DOMAIN`, then `npm run deploy` again. Tip: `curl -sI https://crew.willembrey.co.uk/` shows both in the login redirect (`https://<team>.cloudflareaccess.com/...?kid=<AUD>`).
8. Sign in, open **Admin**, and add your crew. Pin `https://crew.willembrey.co.uk` in the WhatsApp group, and share `https://crew.willembrey.co.uk/join?boat=silverback` with anyone new.

**Logs:** Workers Logs are on (`[observability.logs]` in `wrangler.toml`); see the Worker's Observability tab in the dashboard. The app never logs tokens, PINs or secrets.

**Schema changes:** add a numbered file to `migrations/`, then `npx wrangler d1 migrations apply crew-planner --remote` before deploying.

**Backups:** `npx wrangler d1 export crew-planner --remote --output backup-$(date +%F).sql`. D1 also keeps 30 days of point-in-time history (`npx wrangler d1 time-travel`).

The API fails closed: if `ACCESS_AUD`/`ACCESS_TEAM_DOMAIN` aren't set it refuses every request. Never set `DEV_USER_EMAIL` in production.

## Handing over (e.g. to the club)
Nothing about Silverback or this domain is hard-coded; branding, boats and admins live in the database.
1. In the app: add the club's people as **system admins** (System tab), set the app name/club under **Branding**, and add their boats with crew admins.
2. Either keep it running on this Cloudflare account, or move it: create the club's own Cloudflare account, export the data (`npx wrangler d1 export crew-planner --remote --output backup.sql`), and follow **Go live** on their account with their domain, importing `backup.sql` instead of running the seed.
3. Transfer this GitHub repo to the club's organisation.
4. Remove yourself as system admin when you're done; the audit log keeps the history.

## Stack
Cloudflare Worker with static assets (`src/`, `public/`), D1 for data and photos, Cloudflare Access (one-time PIN + External Evaluation), Turnstile, Email Service. No build step and no frameworks.
