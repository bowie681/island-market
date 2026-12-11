# Contributing to Island Market

Follow the [quick start](README.md#quick-start) to install dependencies and run a local room. Open a GitHub issue for a reproducible bug or a proposal. For a bug, include the game, seat count, browser, and steps to reproduce the issue.

## Checks

| Command | Coverage |
| --- | --- |
| `npm run build` | TypeScript checks for the browser and Worker, then the Vite production build |
| `npm test` | Rules, all nine starting layouts, private views, room storage, and saved-game compatibility |
| `npm run test:e2e` | Local multiplayer games, invitations, seat recovery, and browser interactions. Requires Google Chrome. |
| `npm run test:runtime` | Command receipts, WebSocket reconnection, and a room-service restart |
| `npm run test:mobile-resume` | Refresh and reconnection from mobile browser profiles. Requires Google Chrome and `npx playwright install webkit`. |
| `npm run test:scale` | Local load checks with 1, 10, and 100 rooms |

Open a pull request with a short description of the change and the checks you ran. Include screenshots for visual changes. Keep room snapshots and test output in local storage.
