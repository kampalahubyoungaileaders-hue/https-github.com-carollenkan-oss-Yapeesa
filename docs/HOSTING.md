# Web hosting

## AWS pilot package

The web UI and API can be built as one container using `infra/Dockerfile.web`.
The **Pilot builds** workflow starts the image with no credentials and checks
that `/`, `/health` and `/api/session` respond as expected. Publish the verified
image to the pilot account’s Amazon ECR repository when AWS access is available.

Run the image as an ECS service with an HTTPS entry point and the matching
`WEB_ORIGIN`. Set `TRUSTED_PROXY_HOPS` to match the actual ingress chain. Inject
the authentication secrets at runtime from AWS Secrets Manager and use a
dedicated pilot Supabase project. Deploy Fineract and its database on private
networking. Only the application gateway should reach the Fineract API. Verify
the route and TLS before setting `FINERACT_GATEWAY_ONLY=true`. Complete the
[internal pilot rehearsal](INTERNAL_PILOT.md) with fictional records and an
independent restore before admitting institution data.

For lender operations, supply `SUPABASE_AUTH_ADMIN_KEY` to the API container
through Secrets Manager. The server uses this project credential only after
verifying the individual lender staff session. Keep it separate from the
publishable key used for ordinary requests.

### Check the running release

Before an institution session, identify the image digest on the running ECS
task and match it to an ECR tag, source revision and applied database
migrations. Publishing an image to ECR does not replace an ECS task. The last
pilot infrastructure review found the task running revision
`21db03c84f9a792febb15f400a306e715018ba58`, an earlier release than the schedule
and refund changes on main. Recheck the digest after every deployment.

Check `/health` and `/api/session` and verify signed-out institution endpoints
deny access. Then exercise the selected journey with fictional records under
separate staff identities. Use native ledger and drawer evidence for hosted
SACCO and lender acceptance. The public health check does not exercise
Fineract. See the [institution pilot guide](INSTITUTION_PILOT.md).

## Earlier Render development configuration

The earlier Render setup ran the web UI and API as one Node service backed by
Supabase. These settings are retained as a development reference. Use the
running AWS release evidence when planning an institution session.

- Runtime: Node 24.22.1, pnpm 11.25.0.
- Build: `bash scripts/build-hosted.sh`.
- Hosted start: `node --import tsx apps/api/src/server.ts` (avoids package-manager startup overhead).
- Plan: Free, Frankfurt, one instance, no attached disk or new database.
- Release source: `main`; use the review branch only before its release merge.
- Health: `/health`; use `/api/session` to check authentication configuration.

Server environment variables: `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`,
`PIN_PEPPER`, `AUTH_GATEWAY_KEY`, `SESSION_COOKIE_KEY`, `NODE_ENV=production`,
`NODE_VERSION=24.22.1`, `API_HOST=0.0.0.0`, `SERVE_WEB=true`,
`TRUSTED_PROXY_HOPS=1`, and `SKIP_INSTALL_DEPS=true`. The exact allowed web origin
defaults to Render's `RENDER_EXTERNAL_URL`; set `WEB_ORIGIN` explicitly if using a
custom domain. Keep secrets in Render settings. The existing gateway key must
match its Supabase digest, and the PIN pepper must remain stable.

Only the built web directory is publicly served. API responses remain uncached
and use encrypted, secure, HttpOnly cookies. Staff authenticator checks and
database policies still apply. The trusted proxy setting assumes Render's single
ingress proxy and must be reviewed if adding another proxy/CDN.

Free services sleep when idle and share the workspace's free hours with existing
services. This is a development deployment; no paid plan is provisioned. Monitor
workspace usage before a production rollout.

## First administrator

An administrator provisions the invited Auth identity and matching person and
pending membership. Mark the invitation using administrator-controlled
`app_metadata.yapesa_activation = "pending"`. Keep the role inactive until the
phone and authenticator are verified. User metadata is never an invitation or
role authority.

At `/#live`, choose **First-time account setup**, request a code if needed, and
enter the SMS code and a new PIN privately in the app. The API uses the verified
user's token to update only that user's opaque provider password. It has no
service-role key and cannot create accounts or assign roles. Existing verified
authenticator factors block this invitation path. Finish authenticator enrollment
and verification before the project administrator activates the pending role.

SMS codes are requested only by an explicit button press. Failed or expired codes
never issue a browser session. If a failure occurs after phone confirmation, try
normal sign-in with the chosen PIN; otherwise an administrator must arrange
recovery. Phone confirmation alone does not activate a business membership.
