# Crew planner

Plan crew availability for a race boat across a season, so the skipper and crew can see weeks ahead when the boat will be short-handed.

First boat: Silverback (CBYC). Built to be reusable for other crews later.

## How it works (v1)
- Each crew member marks race days as **in**, **out** or **maybe**, including long blocks such as holidays.
- Admins (skipper and a couple of others) can edit anyone's availability and the boat settings.
- Each race day shows a crew count and is flagged when below the minimum crew or missing a required role (skipper, foredeck).
- A "copy summary" button produces a WhatsApp-ready message for the crew group.

## Stack
Cloudflare free plan: Pages (site), Pages Functions (API), D1 (database), Cloudflare Access with email one-time PIN (login). Hosted at crew.willembrey.co.uk.

## Data
- `data/season-2027.json`: race days. 2027 dates are **estimated** from the 2026 CBYC race cards shifted 52 weeks; replace with the real race cards when the club publishes them.
- `data/boat.json`: boat settings (minimum crew, required roles).

## Sources
- Race cards: https://cbyc.co.uk/sailing/
- Results: https://www.architecture-works.com/Results/index.htm
- Shanghai Cup 2027 provisional dates and Holms Race: https://pccsail.com
