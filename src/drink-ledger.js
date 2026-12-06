export function createDrinkLedger(at, roll = 0) {
  return { trackingStartedAt: at, trackingStartedRoll: roll, entries: [] };
}

function makeEntry(request, at, roll) {
  const { id, kind, from, to, unit, quantity, amount } = request;
  return {
    id,
    kind,
    from,
    to,
    unit,
    quantity,
    amount,
    at,
    roll,
    resolution: null,
  };
}

export function recordDrinkRequest(state, request, at = Date.now()) {
  const entry = makeEntry(request, at, state.rolls.length);
  state.drinkLedger.entries.push(entry);
  return entry;
}

export function resolveDrinkRequest(state, request, status, method, by) {
  const at = Date.now();
  const entry =
    state.drinkLedger.entries.findLast(({ id }) => id === request.id) ??
    recordDrinkRequest(state, request, at);
  entry.resolution = { status, method, by, at, roll: state.rolls.length };
}

export function restoreDrinkLedger(ledger, requests, at, roll) {
  const history = Array.isArray(ledger?.entries)
    ? ledger
    : createDrinkLedger(at, roll);
  const tracked = new Set(history.entries.map(({ id }) => id));
  for (const request of requests) {
    if (tracked.has(request.id)) continue;
    // Older saves know what was pending, but do not know when it was requested.
    history.entries.push(makeEntry(request, null, null));
    tracked.add(request.id);
  }
  return history;
}
