# 圣诞密约 · Moderator MVP

Deploy this repository to Cloudflare Workers Builds with production branch `main`, repository root `/`, no build command, and deploy command `npx wrangler deploy`. Use Worker name `christmas-pact`. The app serves static files and calls Supabase directly with the project's publishable key.

For a new database, apply the committed Supabase migration. In **Authentication → Users**, create the moderator account. Then use the Supabase SQL Editor to grant access by its Auth user ID:

```sql
insert into pact_admin.moderators (user_id) values ('<moderator-auth-user-id>')
on conflict do nothing;
```

Only allowlisted users can view or operate sessions. The database stores the start timestamp once and derives the briefing, active, and locked phases from server time. A station refresh requires signing in again. The public repository contains the moderator interface and schema, with no live clue content.

This initial build covers moderator login, session creation, and the event clock. Player operations, the supervised verification queue, and automatic score settlement are future milestones.
