# Westminster Chimes and Carillon Bells email gateway

This is the Cloudflare Worker that receives reports from the music app and hands them to your organization’s email provider. Install one copy for your organization. You can connect authorized Windows and iPad browsers to that copy. The public music website is [Westminster Chimes and Carillon Bells](https://carillon-web.github.io/).

Use **Email / reports → Set up automatic email** in the web app for a new Gmail installation. It generates the access code and opens Cloudflare’s browser installer. Cloudflare copies the package into a repository you authorize, collects the three private values marked in `.dev.vars.example`, and builds and deploys the Worker. Return to the wizard with the HTTPS Worker address and confirm delivery to a private inbox.

The [illustrated Email Setup Guide](https://carillon-web.github.io/docs/pdf/Westminster-Chimes-and-Carillon-Bells-Cloudflare-Setup-Guide.pdf) covers that browser workflow. Use the steps below for administrator deployments that configure the sender separately or use a compatible non-Gmail provider.

## 1. Prepare your accounts

Use a Cloudflare account your organization controls and a mailbox authorized to send on its behalf. Install Node.js 24 and pnpm 11. The package was prepared for pnpm 11.25.0. For Gmail, enable 2-Step Verification and create a Google app password for the sending mailbox. With another provider, confirm it supports SMTP with TLS from the start on port 465 and password authentication using PLAIN or LOGIN.

## 2. Extract and check the package

Extract the entire ZIP into a new folder. Open a command prompt in the folder containing `package.json`. Open `wrangler.jsonc` in a text editor and replace the value of `name` with an unused Worker name for your organization. Keep `APP_ORIGIN`, the storage binding and the migration as supplied. Keep private values in a password manager.

```text
node --version
pnpm --version
pnpm install --frozen-lockfile
pnpm test
pnpm run check
```

Run each line in order. The tests use simulated delivery, and `check` prepares a dry run. Resolve errors before publishing.

## 3. Publish to your own Cloudflare account

```text
pnpm exec wrangler login
pnpm exec wrangler whoami
```

Confirm the account and check the Worker name against **Workers & Pages** before publishing. Use a new name for a new installation. Publishing under an existing name could replace an existing Worker.

```text
pnpm run deploy
```

If prompted, choose your account’s `workers.dev` subdomain. Save the resulting HTTPS address. Give operators the base address without `/send`.

## 4. Add three Cloudflare secrets

Generate a fresh value three times, saving each result under its matching name in your organization’s password manager.

```text
node -p "require('node:crypto').randomBytes(32).toString('base64url')"
```

Run these commands separately in the same folder. Paste the corresponding private value only when Wrangler prompts for it.

```text
pnpm exec wrangler secret put GATEWAY_KEY
pnpm exec wrangler secret put SENDER_OWNER_KEY
pnpm exec wrangler secret put SENDER_STORAGE_KEY
```

- **GATEWAY_KEY** goes into **Gateway access key** in the music app.
- **SENDER_OWNER_KEY** goes into **Owner access code** when setting up or changing the sender.
- **SENDER_STORAGE_KEY** stays in Cloudflare and in the owner’s secure records. Keep the original value. The service needs it to read the encrypted sender settings.

## 5. Connect and set the sender

1. With playback and scheduling paused, go to **Email / reports**, leave **Enable email** clear, and choose **Set up email**. Enter the Worker address and the gateway access key, then choose **Save connection**.
2. Return to **Email / reports** and choose **Edit sending account**. Enter the separate **Owner access code** and choose **Read sending account settings**. On a new installation the sender fields start out blank.
3. Choose **Gmail** or **Other SMTP provider**. Enter the account username and the name recipients should see. For another provider, also enter the authorized sending address, server name, and authentication method. Gmail supplies its own server settings and uses the account address as the sending address.
4. Check **Replace the saved password** and enter the provider’s app password or approved SMTP password. Choose **Save sending account** and confirm. The gateway encrypts the credential before storing it. The clean installation does not require an `SMTP_PASSWORD` Cloudflare secret.

## 6. Verify delivery

Leave the production lists and morning time blank during initial testing. Turn on **Enable email** and save. Send a short test to one mailbox you can open. Verify the From address and message in that inbox, then send a sample morning report privately. After both arrive, save the intended recipients and morning time, and confirm the first automatic delivery.

The default recipient policy lets authorized operators edit recipients on their own devices. Treat the gateway key as permission to send mail. An organization that requires pre-approved recipients can set `RECIPIENT_POLICY` to `allowlist` and store a semicolon-separated list, including the test address, as `ALLOWED_RECIPIENTS` in Cloudflare. The gateway accepts up to 20 addresses per message and limits sending to 10 messages per minute and 100 per day. The mail provider and Cloudflare account can impose additional limits.
