# Stockwise on AWS Amplify (Mumbai)

This is for the Amplify service AWS relaunched in December 2026 (the CLI calls it `amplifygen3`). One Amplify app
gives Stockwise its website, its server and its PostgreSQL database in the same region.

| Part | Where it runs |
|---|---|
| Website (`apps/web/dist`) | Amplify's CDN |
| Server (`/api`, `/health`) | Amplify's Node.js compute, packaged by `@aws-amplifygen3/adapter-nodejs` |
| Database | Amplify's PostgreSQL 17. Stockwise creates its own tables on first start |

`amplify.jsonc` in the repository root holds the build settings. Nothing secret is in it.

## You need
- AWS CLI 2.43 or later, signed in to your AWS account (`aws amplifygen3 help` should print commands).
- Node.js 22 or later.
- This repository on your computer.

## Deploy
Run these in the repository folder. Mumbai is `ap-south-1`.

```bash
export AWS_REGION=ap-south-1

# 1. Try it first on the preview address (creates the app and its database on the first run)
aws amplifygen3 deploy

# 2. Settings for the server. Each command asks for the value, so it stays out of the shell history.
aws amplifygen3 var set SESSION_SECRET --secret --env production     # any random text, 32+ characters
aws amplifygen3 var set CRON_SECRET    --secret --env production     # any random text; used by the hourly job
aws amplifygen3 var set GEMINI_API_KEY --secret --env production     # your Google key, for voice, bill photos, web lookup
aws amplifygen3 var set VOICE_PROVIDER gemini --env production

# 3. Production
aws amplifygen3 deploy --env production
```

The deploy prints a `Visit:` line with the address. Then, once:

```bash
aws amplifygen3 var set APP_BASE_URL https://<the production address> --env production
aws amplifygen3 deploy --env production
```

Generate a random secret with `openssl rand -hex 32`.

The preview environment needs its own `SESSION_SECRET` (same commands without `--env production`) before it will start.

## First sign-in
A new database is empty. Choose one:

- **Your real organisation:** set two values, deploy, sign in with code `OWNER` and that password, then remove the password setting.
  ```bash
  aws amplifygen3 var set BOOTSTRAP_ORG "Your Hotels" --env production
  aws amplifygen3 var set BOOTSTRAP_OWNER_PASSWORD --secret --env production    # 12+ characters; you type it
  aws amplifygen3 deploy --env production
  ```
  It only acts while the database has no organisation, so it cannot overwrite anything later.
- **Demo data to look around:** `aws amplifygen3 var set SEED_DEMO_ON_EMPTY true --env production`, deploy, and sign in
  with `OWNER / demo-password-123`. Remove the variable afterwards. Demo data is sample only.

## The hourly job
Amplify has no timer, and scheduled jobs are not supported inside its database. The workflow
`.github/workflows/schedules.yml` calls the server every hour instead. In the GitHub repository settings add two
Actions secrets: `STOCKWISE_URL` (the production address) and `CRON_SECRET` (the same value as above).

## The phone apps
The Android apps talk to one server address. Set the repository variable `STOCKWISE_API_BASE` to
`https://<the production address>/api/v1` and re-run the two Android workflows.

## Good to know
- **It sleeps.** After five minutes without use the database sleeps and the next request takes a few seconds.
- **Limits.** One request may run for 30 seconds by default and carry about 6 MB. Stockwise caps photos at 4 MB.
- **Other PostgreSQL.** Set `DATABASE_URL` as a secret and Stockwise uses that database instead of Amplify's.
- **Logs.** `aws amplifygen3 logs get --env production`.
- **Security headers.** Amplify's routes cannot add headers to the website's static files, so the content-security
  policy that the Vercel and Docker deployments send with every page is only on API responses here.
- **What was tested.** The packaged server starts, creates the schema, signs in and runs the hourly job against an
  ordinary PostgreSQL (see the `Amplify package` workflow). Connecting to Amplify's own database uses AWS's
  `@aws-amplifygen3/db-js` and can only be proven by a real deploy.
