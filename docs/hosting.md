# Hosting Island Market

To host your own instance, install Node.js 26 and add a Cloudflare account with permission to deploy Workers and Durable Objects. The checked-in [`wrangler.jsonc`](../wrangler.jsonc) defines the Worker, static assets, and SQLite migration.

```sh
npm ci
npm run build
npx wrangler login
npx wrangler deploy
```

Wrangler prints the deployed URL. Open it over HTTPS to create a room. Keep the Worker name, Durable Object class, and binding consistent across releases to preserve rooms on the same instance.

## Pin a release

`npm run release:freeze` saves a snapshot of the built site and Worker source under `.island-releases/`. To carry forward the previous build's hashed JavaScript and CSS, run `npm run release:freeze -- PREVIOUS_RELEASE` using the directory name printed by the earlier run.

Verify the snapshot with `node scripts/freeze-release.mjs verify RELEASE`. Deploy that snapshot from its directory. To roll back the code, choose a snapshot that supports the saved game formats in use. Room data remains in the Durable Objects for that instance.
