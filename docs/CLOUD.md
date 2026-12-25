# Cloud sync (ready, not switched on)

Home Panel works fully on its own: everything is stored in the browser, nothing is sent anywhere. The pieces for optional sync across devices are already in this repo, switched off:

- **`worker/`**: a Cloudflare Worker with a D1 database. People sign in with a **passkey** (Face ID, Touch ID, Windows Hello, a phone or a security key). There are no passwords and no email. Each person's data is saved as one document with a version number, so two devices can't silently overwrite each other.
- **`src/cloud/`**: the app side. It only loads when the app is built with `VITE_CLOUD_URL`. Without it, the app is byte-for-byte what it is now. With it, a small **Sync** button appears for creating an account or signing in.

## Switching it on

You need a Cloudflare account (the free plan is enough) and Node 24.

1. Deploy the Worker and its database:

   ```sh
   cd worker
   npm ci
   npx wrangler login
   npx wrangler d1 create home-panel   # copy the database_id it prints into wrangler.toml
   npm run db:migrate                 # creates the tables in migrations/
   npm run deploy                     # prints the URL, e.g. https://home-panel-cloud.<you>.workers.dev
   ```

2. Point the app at it: on GitHub, open this repo's **Settings → Secrets and variables → Actions → Variables** and add `CLOUD_URL` with the Worker's URL. Then run the **Deploy demo** workflow (Actions tab → Deploy demo → Run workflow), or push any change.

3. Open the app. A **Sync** button is now bottom right.

To switch it off again, delete the `CLOUD_URL` variable and run **Deploy demo** again. The app goes back to browser-only, and people keep the data on their devices.

Expired sign-in attempts are cleared whenever someone starts a new one. Optional: to clear out expired sessions daily as well, add this to `worker/wrangler.toml` and deploy again:

```toml
[triggers]
crons = ["0 3 * * *"]
```

## How it behaves

- **First sign-in on a device:** if the account is empty, it takes this device's data. If the account already has data, it asks before replacing this device's.
- **After that:** changes are saved to the account a few seconds after they're made. When the app comes back into view, it checks for changes from other devices and reloads to show them.
- **Two devices at once:** if another device saved first, the account's copy wins and this device reloads with it.
- **Signing out** leaves the data on the device. **Deleting the account** removes the saved copy and the passkeys, and the device keeps its data.

What's sent: your favourites and the hide-sensors setting. Your Home Assistant address and access token never leave the device.

## Things to know

- **Passkeys belong to a website address.** `RP_ID` and `ALLOWED_ORIGIN` in `worker/wrangler.toml` are set for `codemastervy.github.io`. If the app moves to another domain, change both. Passkeys made on the old address won't work on the new one, so do it before people sign up.
- **All the apps share `codemastervy.github.io`**, so a password manager lists their passkeys together. Each is labelled with the app's name (for example "Home Panel account"), and each app has its own separate account and database.
- **Free plan limits** (Workers: 100,000 requests a day; D1: 5 GB) are far above what this needs.
- **Sign-in limit:** each address gets 20 sign-in requests a minute (one sign-in uses 2), set under `[[ratelimits]]` in `worker/wrangler.toml`.
- **Tests:** `cd worker && npm test` runs the Worker in Cloudflare's local runtime with a real D1 database. It signs up and signs in with a software passkey, and checks conflicts, sign-out, account deletion and CORS. `npm test` in the project root covers the app-side sync rules.
