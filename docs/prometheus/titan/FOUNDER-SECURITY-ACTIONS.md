# Founder security actions (about 45 minutes in total)

These need your accounts. Nothing here was done for you, and none of these systems is claimed to be secure until you check it.

| # | Action | Where | Why |
|---|---|---|---|
| A1 | Decide whether `vantro-flow-backend` and `vantro-flow-frontend` should stay **public**. If not: GitHub → each repo → Settings → General → Danger Zone → Change visibility → Private. | github.com | Both are public today: source, migrations, security policy docs and plans are visible to anyone. This can be reversed later, but anything already public may have been copied. |
| A2 | Run a full-history secret scan on a full (not shallow) clone, for example `gitleaks detect` or GitHub secret scanning. Rotate anything it finds, in this order: database password, JWT_SECRET, Razorpay, Twilio, VAPID. | your machine / GitHub | This session saw only the most recent commits. |
| A3 | Turn on branch protection or a ruleset for `main` on both repos: require PRs and the status checks to pass, block force-push. Then check Settings → Collaborators, Deploy keys, Webhooks and GitHub Apps, and remove anything you don't recognise. Review Security → Dependabot alerts. | github.com | 0 rulesets were found; the rest could not be read from here. |
| A4 | **Railway**: Account → Security → turn on 2FA. Check the team members. Check that no environment variable is shared with a preview environment you don't use. | railway.app | Production API host. |
| A5 | **Supabase and/or Neon**: turn on 2FA, check project members, confirm backups / point-in-time recovery are on, and restrict database network access if your plan allows it. | supabase.com / neon.tech | Production data. |
| A6 | **Google account** → Security → Third-party apps with account access: remove anything you don't use. | myaccount.google.com | OAuth grants can't be inspected from here. |
| A7 | **Vercel**: 2FA, team members of `swami-enterprises`, and deployment protection on preview deployments. | vercel.com | Team access isn't granted to this session. |
