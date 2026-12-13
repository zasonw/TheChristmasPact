# 圣诞密约 · Moderator MVP

Deploy this repository to the existing Cloudflare Worker `thechristmaspact` with production branch `main`, repository root `/`, no build command, and deploy command `npx wrangler deploy`. The app serves static files and calls Supabase directly with the project's publishable key.

Apply the Supabase migrations in order. An existing moderator deployment only needs the new player roster and scores migration. In **Authentication → Users**, create the moderator account if needed. Then use the Supabase SQL Editor to grant access by its Auth user ID:

```sql
insert into pact_admin.moderators (user_id) values ('<moderator-auth-user-id>')
on conflict do nothing;
```

Only allowlisted users can view or operate sessions. The database stores the start timestamp once and derives the briefing, active, and locked phases from server time. A station refresh requires signing in again. The public repository contains the moderator interface and schema, with no live clue content.

### Player roster and scores

1. Open `/admin.html`, sign in as the moderator, and open or create a session.
2. Enter the number of players (1–200) and save. Share each numbered player's individual score link with that player.
3. Enter a player's new point total and save. Their page refreshes every five seconds while open. Scores can be negative and support two decimal places.

Reducing the count disables links above the new count. Increasing it restores those slots with their original links and scores. The server freezes roster and score changes at minute 28, and players can still read their final saved totals.

Each player link is a private read-only credential. It reveals the session title, player number, and that player's manually entered total. Alliance play, verification, and automatic score calculation are future milestones.
