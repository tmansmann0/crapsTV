# Drink ledger in saved tables

The host records each drink top-up and assignment in `state.drinkLedger.entries`. The ledger stays in the host’s save and keeps its entries when the table resumes. It is independent of the scrolling activity feed.

Each entry has a unique request `id`, a `kind` (`credit` for a top-up or `offer` for a sent drink), the `from` and `to` player IDs, a `unit` (`sip`, `shot`, or `finish`), and a `quantity`. The `amount` is in chip cents and retains the value quoted at the time. A top-up has `to: null`. Read player names and bot status from `state.players`, including players who cashed out.

The entry records its timestamp in Unix milliseconds (`at`) and the number of dice rolls already recorded (`roll`). `resolution` is null while pending. Once resolved, it includes `status` (`completed`, `declined`, or `canceled`), the `method`, the actor’s player ID (`by`), and the resolution’s own timestamp and roll count. Completed entries distinguish peer-verified top-ups, bot-verified top-ups, recipient-confirmed assignments, and bot-simulated activity.

For a recap, sum `quantity` by `unit`. All `offer` entries count as sent. Count an assignment as completed only when its resolution status is `completed`. Count top-ups only once verified or simulated. These are game records of player confirmations, approvals, and bot actions.

`trackingStartedAt` and `trackingStartedRoll` mark where full tracking began. For older saves, this starts when the host opens the save in the updated game. Any pending requests already in that save carry over with null request timestamps and roll counts. Earlier completed activity cannot be reconstructed.

## Session history and exports

CrapsTV automatically checkpoints a session when play starts and after settled rolls and game actions. Finished games and interrupted sessions remain in **Session history**. The desktop host stores them beside its save file in a `.sessions` directory. Android stores them in the app's private data. A browser-hosted table uses IndexedDB in the hosting browser profile. History is local to the host.

The table admin can export the current session from **Host controls → Table → Host & session → Session history**. The hosting display can browse earlier sessions from **Settings → Session history**. In kiosk mode, the host display shows **Session history** when the table is waiting, paused, or closed. Downloads include a token-free JSON archive, a ZIP of portrait PNG play cards, and an animated **The Last Roll** video. The video is MP4 or WebM according to the browser's encoder and renders while its window is open. Cards can be generated for one player or for the whole table.

**Save and close** is still how to preserve a resumable table. Automatic history keeps the data needed to generate recaps even if the host closes the app without saving manually.
