import { equity, money, net } from "./game.js";

export const signedChips = (amount) =>
  (amount > 0 ? "+" : amount < 0 ? "−" : "") + money(Math.abs(amount));

const drinkCounts = () => ({ sip: 0, shot: 0, finish: 0 });
const sum = (counts) =>
  Object.values(counts).reduce((total, count) => total + count, 0);
const biggest = (values, score) =>
  values.reduce(
    (best, value) => (!best || score(value) > score(best) ? value : best),
    null,
  );

export function sessionRecap({ summary, state }) {
  const people = new Map(
    state.players.map((player) => [
      player.id,
      {
        id: player.id,
        name: player.name,
        bot: !!player.bot,
        left: !!player.left,
        net: net(player),
        equity: equity(player),
        buyIn: player.buyIn,
        history: player.history,
        turns: 0,
        topUps: drinkCounts(),
        received: drinkCounts(),
        completed: drinkCounts(),
        sent: drinkCounts(),
        senders: new Map(),
        matchups: new Map(),
        best: 0,
        worst: 0,
      },
    ]),
  );
  for (const { kind, from, to, unit, quantity, resolution } of state.drinkLedger
    ?.entries ?? []) {
    const sender = people.get(from);
    const recipient = people.get(to);
    if (kind === "offer") {
      if (sender) sender.sent[unit] += quantity;
      if (recipient) {
        recipient.received[unit] += quantity;
        if (resolution?.status === "completed")
          recipient.completed[unit] += quantity;
        if (sender)
          recipient.senders.set(
            from,
            (recipient.senders.get(from) ?? 0) + quantity,
          );
      }
    } else if (sender && resolution?.status === "completed") {
      sender.topUps[unit] += quantity;
    }
  }

  function matchup(player, other) {
    if (!player.matchups.has(other.id))
      player.matchups.set(other.id, {
        name: other.name,
        won: 0,
        lost: 0,
        gave: 0,
        cost: 0,
      });
    return player.matchups.get(other.id);
  }
  let biggestWin = null;
  let biggestLoss = null;
  const totals = new Map();
  for (const roll of state.rolls) {
    const shooter = people.get(roll.shooterId);
    totals.set(roll.total, (totals.get(roll.total) ?? 0) + 1);
    if (shooter) shooter.turns += 1;
    for (const event of roll.events ?? []) {
      const player = people.get(event.playerId);
      if (!player || !event.delta) continue;
      const delta = event.delta;
      player.best = Math.max(player.best, delta);
      player.worst = Math.min(player.worst, delta);
      const moment = {
        name: player.name,
        shooter: shooter?.name,
        roll: roll.index,
        total: roll.total,
        delta,
      };
      if (delta > (biggestWin?.delta ?? 0)) biggestWin = moment;
      if (delta < (biggestLoss?.delta ?? 0)) biggestLoss = moment;
      if (!shooter || shooter.id === player.id) continue;
      const shot = matchup(shooter, player);
      const bet = matchup(player, shooter);
      if (delta > 0) {
        shot.gave += delta;
        bet.won += delta;
      } else {
        shot.cost -= delta;
        bet.lost -= delta;
      }
    }
  }

  const counts = [...people.values()];
  const swing = ({ won, lost, gave, cost }) => won + lost + gave + cost;
  for (const player of counts) {
    const matches = [...player.matchups.values()];
    const mutual = matches.filter(
      ({ won, lost, gave, cost }) => won + lost > 0 && gave + cost > 0,
    );
    player.rivalry = biggest(mutual, swing);
    player.swing = player.rivalry ? swing(player.rivalry) : 0;
    player.highlights = ["gave", "cost", "won", "lost"].map((key) => {
      const match = biggest(matches, (value) => value[key]);
      return match?.[key] > 0 ? { name: match.name, amount: match[key] } : null;
    });
    const senders = [...player.senders.entries()].sort((a, b) => b[1] - a[1]);
    player.topSenders = senders
      .filter(([, count]) => count === senders[0]?.[1])
      .map(([id, amount]) => ({ name: people.get(id).name, amount }));
    player.sentTotal = sum(player.sent);
    player.receivedTotal = sum(player.received);
    player.confirmedTotal = sum(player.topUps) + sum(player.completed);
  }

  const ranking = [...counts].sort((a, b) => b.net - a.net);
  const rollRange =
    state.rolls.length > 1 ? state.rolls.at(-1).at - state.rolls[0].at : 0;
  return {
    ...summary,
    people: counts,
    ranking,
    rollMinutes: Math.max(0, Math.floor(rollRange / 60000)),
    points: state.rolls.filter(({ kind }) => kind === "point-hit").length,
    sevenOuts: state.rolls.filter(({ kind }) => kind === "seven-out").length,
    favorite: biggest([...totals], ([, count]) => count),
    biggestWin,
    biggestLoss,
    leadSender: biggest(
      counts.filter(({ sentTotal }) => sentTotal),
      (p) => p.sentTotal,
    ),
    rivalry: biggest(
      counts.filter(({ rivalry }) => rivalry),
      (p) => p.swing,
    ),
    last: state.rolls.at(-1) ?? null,
    drinking: !!state.config.drinkingMode,
    drinkCoverageStart: state.drinkLedger?.trackingStartedAt ?? null,
    drinkHistoryPartial:
      !state.drinkLedger ||
      state.drinkLedger.trackingStartedAt > state.createdAt,
  };
}
