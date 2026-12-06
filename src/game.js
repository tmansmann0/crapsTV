import { normalizePocketface, POCKETFACE_EMOTES } from "./pocketface-state.js";
import {
  CHANCE_HOP_LIMIT,
  createChanceDiceHops,
} from "./house-rule-dice-motion.js";
import { planOutcomeTour } from "./round-presentation.js";
import { puckHome } from "./puck-layout.js";
import { mergeTableAudio } from "./table-audio-settings.js";
import { wagerStackLayout } from "./wager-layout.js";
import {
  DEFAULT_ROLL_COOLDOWN_SECONDS,
  MAX_ROLL_COOLDOWN_SECONDS,
  DEFAULT_BOT_ROLL_DELAY_SECONDS,
  MAX_BOT_ROLL_DELAY_SECONDS,
  rollCooldownSecondsFor,
} from "./betting-window.js";
import { normalizeBotOptions } from "./bot-options.js";
import {
  forgetDrinkPlayer,
  rememberBotRoll,
  rememberDrinkAssignment,
} from "./bot-social.js";
import {
  DEFAULT_DRINKING_RULES,
  botDrinkLoadAfter,
  drinkDescription,
  drinkOfferCost,
  drinkPrice,
  drinkVerificationBot,
  offeredDrinkCount,
  validDrinkingRules,
} from "./drinking-mode.js";
import {
  DEFAULT_GRAPHICS,
  mergeGraphics,
  normalizeGraphics,
} from "./graphics-settings.js";
import { validBetChoices } from "./bet-options.js";
import {
  DEFAULT_HOUSE_RULES,
  HOUSE_RULES,
  HOUSE_RULE_OFFER_SETTINGS,
  HOUSE_RULE_SETTINGS,
  activeTableHouseRulePass,
  canHandOffDice,
  canPassDice,
  houseRuleAccess,
  houseRuleOffer,
  houseRulePurchaseIssue,
  isHouseRuleForSale,
  newHouseHand,
  useTableHouseRulePass,
  validHouseRuleValue,
} from "./house-rules.js";
import {
  createThrowTimeline,
  sanitizeGesture,
  THROW_DURATION,
  PHYSICS_VERSION,
} from "./throw-motion.js";

// Shared authoritative rules. All money is integer cents; no browser trusts another player's balance.
export const COLORS = [
  "#f2bd68",
  "#77c9b4",
  "#b9a0ee",
  "#f18c84",
  "#7db9ed",
  "#e8b8d6",
  "#c5d87c",
  "#f3a668",
];
export const WAYS = {
  2: 1,
  3: 2,
  4: 3,
  5: 4,
  6: 5,
  7: 6,
  8: 5,
  9: 4,
  10: 3,
  11: 2,
  12: 1,
};
export const POINTS = [4, 5, 6, 8, 9, 10];
export const ALL_POINTS = [2, 3, 4, 5, 6, 8, 9, 10, 11, 12];
const ODDS_MULTIPLIERS = { 4: 10, 5: 4, 6: 3, 8: 3, 9: 4, 10: 10 };
export const BONUS_NUMBERS = {
  "bonus-small": [2, 3, 4, 5, 6],
  "bonus-tall": [8, 9, 10, 11, 12],
  "bonus-all": ALL_POINTS,
};
export const MAX_BANKROLL_ADJUSTMENT = 100000000;
const gcd = (a, b) => (b ? gcd(b, a % b) : a);
const oddsRatio = (numerator, denominator) => {
  const divisor = gcd(numerator, denominator);
  return `${numerator / divisor}:${denominator / divisor}`;
};
// Exact probability of collecting this set before a seven, ignoring repeats.
function bonusProbability(numbers, mask = 0, memo = new Map()) {
  if (mask === (1 << numbers.length) - 1) return 1;
  if (memo.has(mask)) return memo.get(mask);
  const unseen = numbers.reduce(
    (sum, n, i) => sum + (mask & (1 << i) ? 0 : WAYS[n]),
    0,
  );
  const probability = numbers.reduce(
    (sum, n, i) =>
      sum +
      (mask & (1 << i)
        ? 0
        : (WAYS[n] / (6 + unseen)) *
          bonusProbability(numbers, mask | (1 << i), memo)),
    0,
  );
  memo.set(mask, probability);
  return probability;
}
const BONUS_PROBABILITIES = Object.fromEntries(
  Object.entries(BONUS_NUMBERS).map(([id, numbers]) => [
    id,
    bonusProbability(numbers),
  ]),
);

function bonusCycleHits(bonus, id, numbers) {
  if (bonus?.[id]) return bonus[id];
  // Older saves shared one list of hits until the seven. Any set already
  // completed in that list is ready to begin a fresh cycle.
  const legacyHits = bonus?.hits ?? [];
  return numbers.every((number) => legacyHits.includes(number))
    ? []
    : legacyHits;
}
export const money = (n) =>
  new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: n % 100 ? 2 : 0,
  }).format(n / 100);
export const uid = () => {
  if (globalThis.crypto.randomUUID) return globalThis.crypto.randomUUID();
  // getRandomValues is available on HTTP LAN origins, unlike randomUUID.
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0"));
  return [
    hex.slice(0, 4),
    hex.slice(4, 6),
    hex.slice(6, 8),
    hex.slice(8, 10),
    hex.slice(10),
  ]
    .map((part) => part.join(""))
    .join("-");
};
export const randomDie = () => {
  const a = new Uint32Array(1);
  do {
    crypto.getRandomValues(a);
  } while (a[0] >= 4294967292);
  return (a[0] % 6) + 1;
};
const assert = (test, message) => {
  if (!test) throw new Error(message);
};
export function createState(code = "LOCAL") {
  return {
    code,
    physicsVersion: PHYSICS_VERSION,
    status: "lobby",
    config: {
      mode: "craps",
      drinkingMode: false,
      startingBank: 100000,
      minBet: 500,
      teach: false,
      avatarsEnabled: false,
      houseRules: { ...DEFAULT_HOUSE_RULES },
      rollCooldownSeconds: DEFAULT_ROLL_COOLDOWN_SECONDS,
      botRollDelaySeconds: DEFAULT_BOT_ROLL_DELAY_SECONDS,
    },
    display: {
      sound: false,
      camera: "auto",
      graphics: { ...DEFAULT_GRAPHICS },
      graphicsRevision: 0,
      revision: 0,
    },
    players: [],
    drinkRequests: [],
    adminId: null,
    shooterId: null,
    point: null,
    puck: puckHome(null),
    rolling: false,
    bettingOpenedAt: null,
    nextRollAt: null,
    botRollAt: null,
    aim: null,
    throw: null,
    rolls: [],
    lastRoll: null,
    bonus: {},
    houseHand: newHouseHand(),
    log: [],
    createdAt: Date.now(),
    endedAt: null,
  };
}
export function equity(p) {
  return p.bank + p.bets.reduce((n, b) => n + b.amount, 0);
}
export function net(p) {
  const { added = 0, removed = 0 } = p.bankrollAdjustments ?? {};
  return equity(p) - p.buyIn - added + removed;
}
export function snapshot(state) {
  return structuredClone(state);
}
export function roomSnapshot(state) {
  return snapshot({
    ...state,
    players: state.players.map(({ pocketface, ...player }) => player),
  });
}

export function setAvatarsEnabled(s, id, enabled) {
  admin(s, id);
  assert(!s.rolling && s.status !== "ended", "Wait until the table is open.");
  assert(typeof enabled === "boolean", "Choose whether avatars are enabled.");
  s.config.avatarsEnabled = enabled;
}
function assignPocketface(player, avatar) {
  const profile = normalizePocketface(avatar);
  assert(profile, "Finish the Pocketface setup first.");
  player.pocketface = profile;
  player.avatarVersion = uid();
}
export function setPocketface(s, id, targetId, avatar) {
  const requester = active(s, id);
  const player = targetId === undefined ? requester : active(s, targetId);
  assert(
    s.config.avatarsEnabled && s.status !== "ended",
    "Avatars are off at this table.",
  );
  assert(
    player.id === id || (s.adminId === id && player.bot),
    "You can only edit your own avatar or a bot you host.",
  );
  assignPocketface(player, avatar);
}
export function setAvatarEmote(s, id, name) {
  const player = active(s, id);
  assert(
    s.config.avatarsEnabled && player.pocketface && s.status !== "ended",
    "Make your avatar first.",
  );
  assert(Object.hasOwn(POCKETFACE_EMOTES, name), "Choose an emote.");
  const now = Date.now();
  if (now - (player.avatarEmote?.at ?? 0) < 1500) return false;
  player.avatarEmote = { name, at: now };
  return true;
}
/** This table excludes directly opposing entry bets; other casino hedges remain legal. */
export function betConflict(player, betId) {
  const opposite = {
    pass: "dont",
    dont: "pass",
    come: "dontcome",
    dontcome: "come",
  }[betId];
  if (
    opposite &&
    player?.bets.some((bet) => bet.type === opposite && !bet.point)
  )
    return "Take down the opposing line bet first.";
  const [kind, n] = betId.split("-");
  if (
    ["place", "buy", "lay"].includes(kind) &&
    player?.bets.some((bet) =>
      kind === "lay"
        ? [`place-${n}`, `buy-${n}`].includes(bet.type)
        : bet.type === `lay-${n}`,
    )
  )
    return "Take down the opposing bet on this number first.";
  return "";
}
/** Pass/Come contracts lock at their point; bonus contracts lock once play starts. */
export function canRemoveBet(bet) {
  return (
    !(bet.point && ["pass", "come"].includes(bet.type)) &&
    !(BONUS_NUMBERS[bet.type] && bet.started)
  );
}
export function catalogue(state, player) {
  const crapless = state.config.mode === "crapless",
    point = state.point,
    points = crapless ? ALL_POINTS : POINTS;
  const lineChance = crapless ? 0.473087 : 0.492929;
  const rows = [
    {
      id: "pass",
      name: "Pass line",
      group: "The essentials",
      payout: "1:1",
      prob: point ? WAYS[point] / (WAYS[point] + 6) : lineChance,
      edge: crapless ? 5.382 : 1.414,
      description: crapless
        ? "Come-out 7 wins. Any other number becomes the point. Make it again before 7."
        : "Come-out 7 or 11 wins; 2, 3, 12 loses. Otherwise make the point before 7.",
      available: !point,
    },
    ...(!crapless
      ? [
          {
            id: "dont",
            name: "Don’t pass",
            group: "The essentials",
            payout: "1:1",
            prob: point ? 6 / (WAYS[point] + 6) : 0.479293,
            edge: 1.364,
            description:
              "Come-out 2 or 3 wins; 7 or 11 loses; 12 pushes. Then 7 wins before the point.",
            available: !point,
          },
        ]
      : []),
    {
      id: "come",
      name: "Come",
      group: "The essentials",
      payout: "1:1",
      prob: lineChance,
      edge: crapless ? 5.382 : 1.414,
      description:
        "Your own pass line: the next roll is its come-out, then it travels to its own number.",
      available: !!point,
    },
    ...(!crapless
      ? [
          {
            id: "dontcome",
            name: "Don’t come",
            group: "The essentials",
            payout: "1:1",
            prob: 0.479293,
            edge: 1.364,
            description:
              "Your own don’t pass: 12 pushes. Once it travels, 7 wins before its number.",
            available: !!point,
          },
        ]
      : []),
    {
      id: "field",
      name: "Field",
      group: "One roll",
      payout: "1:1 · 2 pays 2:1 · 12 pays 2:1",
      prob: 16 / 36,
      edge: 5.556,
      description:
        "Win on 2, 3, 4, 9, 10, 11 or 12. Resolves on the very next roll.",
      available: true,
    },
    ...points.map((n) => ({
      id: `place-${n}`,
      name: `Place ${n}`,
      group: "Place numbers",
      payout: [2, 12].includes(n)
        ? "11:2"
        : [3, 11].includes(n)
          ? "11:4"
          : [4, 10].includes(n)
            ? "9:5"
            : [5, 9].includes(n)
              ? "7:5"
              : "7:6",
      prob: WAYS[n] / (WAYS[n] + 6),
      edge: [2, 12].includes(n)
        ? 7.143
        : [3, 11].includes(n)
          ? 6.25
          : [4, 10].includes(n)
            ? 6.667
            : [5, 9].includes(n)
              ? 4
              : 1.515,
      description: `${n} before 7. Winnings paid; your stake stays up. Off on come-out rolls.`,
      available: true,
      quantum:
        ([2, 12].includes(n)
          ? 2
          : [3, 11].includes(n)
            ? 4
            : [6, 8].includes(n)
              ? 6
              : 5) * 100,
    })),
    ...points.map((n) => ({
      id: `buy-${n}`,
      name: `Buy ${n}`,
      group: "Buy & lay",
      payout: `${oddsRatio(6, WAYS[n])} · less 5% of stake on wins`,
      prob: WAYS[n] / (WAYS[n] + 6),
      edge: (5 * WAYS[n]) / (WAYS[n] + 6),
      description: `${n} before 7. True odds, with a 5% stake commission only on a win. Stake stays up. Off on come-out rolls.`,
      available: true,
      quantum: (WAYS[n] / gcd(6, WAYS[n])) * 100,
    })),
    ...(!crapless
      ? POINTS.map((n) => ({
          id: `lay-${n}`,
          name: `Lay ${n}`,
          group: "Buy & lay",
          payout: `${oddsRatio(WAYS[n], 6)} · less 5% of winnings`,
          prob: 6 / (WAYS[n] + 6),
          edge: (5 * WAYS[n]) / (WAYS[n] + 6),
          description: `7 before ${n}. A 5% commission is deducted from winnings only. Stake stays up. Always working, including come-out.`,
          available: true,
          quantum: (6 / gcd(6, WAYS[n])) * 100,
        }))
      : []),
    ...Object.entries(BONUS_NUMBERS).map(([id, numbers]) => {
      const hits = bonusCycleHits(state.bonus, id, numbers);
      return {
        id,
        name:
          id === "bonus-small"
            ? "All Small"
            : id === "bonus-tall"
              ? "All Tall"
              : "Make ’em All",
        group: "Bonus bets",
        payout: id === "bonus-all" ? "175:1" : "34:1",
        prob: BONUS_PROBABILITIES[id],
        edge:
          (1 - BONUS_PROBABILITIES[id] * (id === "bonus-all" ? 176 : 35)) * 100,
        description: `Roll every ${numbers.join(", ")} before any 7, including come-out 7s. Bet at the start of a cycle, after a 7, or after this bonus completes. Each new bet starts from zero and locks after its first roll.`,
        available: hits.length === 0,
        unavailableReason:
          "Enter bonus bets before the next cycle starts, after a 7 or when this bonus completes.",
        progress: numbers.filter((n) => hits.includes(n)),
        targets: numbers,
      };
    }),
    ...Array.from({ length: 6 }, (_, i) => i + 1).flatMap((a) =>
      Array.from({ length: 7 - a }, (_, i) => a + i).map((b) => ({
        id: `hop-${a}-${b}`,
        name: `Hop ${a} + ${b}`,
        group: "Exact dice · one roll",
        payout: a === b ? "30:1" : "15:1",
        prob: (a === b ? 1 : 2) / 36,
        edge: a === b ? 13.889 : 11.111,
        description: `The next dice must show ${a} and ${b}${a !== b ? ", in either order" : ""}. One roll only; other combinations with the same total lose.`,
        available: true,
      })),
    ),
    ...[4, 6, 8, 10].map((n) => ({
      id: `hard-${n}`,
      name: `Hard ${n}`,
      group: "Hardways",
      payout: [4, 10].includes(n) ? "7:1" : "9:1",
      prob: 1 / (WAYS[n] + 6),
      edge: [4, 10].includes(n) ? 11.111 : 9.091,
      description: `Double ${n / 2}s before an easy ${n} or 7. Stake stays up on a win. Off on come-out.`,
      available: true,
    })),
    ...[2, 3, 7, 11, 12].map((n) => ({
      id: `prop-${n}`,
      name:
        n === 2
          ? "Snake eyes"
          : n === 12
            ? "Boxcars"
            : n === 11
              ? "Yo eleven"
              : `Any ${n}`,
      group: "One roll",
      payout: [2, 12].includes(n) ? "30:1" : n === 7 ? "4:1" : "15:1",
      prob: WAYS[n] / 36,
      edge: [2, 12].includes(n) ? 13.889 : n === 7 ? 16.667 : 11.111,
      description: `Win if the next roll totals ${n}. One roll only.`,
      available: true,
    })),
    {
      id: "craps",
      name: "Any craps",
      group: "One roll",
      payout: "7:1",
      prob: 4 / 36,
      edge: 11.111,
      description: "Win if the next roll is 2, 3 or 12. One roll only.",
      available: true,
    },
    ...[6, 8].map((n) => ({
      id: `big-${n}`,
      name: `Big ${n}`,
      group: "Big numbers",
      payout: "1:1",
      prob: 5 / 11,
      edge: 9.091,
      description: `${n} before 7. Always working, including come-out. A place bet pays more.`,
      available: true,
    })),
  ];
  if (player)
    for (const b of player.bets.filter(
      (b) =>
        points.includes(b.point) &&
        (b.type === "come" ||
          (!crapless && b.type === "dontcome") ||
          (b.point === point &&
            (b.type === "pass" || (!crapless && b.type === "dont")))),
    )) {
      const against = ["dont", "dontcome"].includes(b.type),
        w = WAYS[b.point],
        oddsMultiplier = ODDS_MULTIPLIERS[b.point] ?? 5;
      rows.push({
        id: `odds:${b.id}`,
        name: `${against ? "Lay" : "Take"} odds · ${b.type === "pass" ? "pass" : b.type === "dont" ? "don’t pass" : b.type === "dontcome" ? "don’t come" : "come"} ${b.point}`,
        group: "True odds",
        payout: against ? oddsRatio(w, 6) : oddsRatio(6, w),
        prob: against ? 6 / (6 + w) : w / (6 + w),
        edge: 0,
        description: `Add true odds to your ${b.point} bet, up to ${oddsMultiplier}× its stake.${b.type === "come" ? " Off on come-out rolls." : ""}`,
        available: true,
        quantum: ((against ? 6 : w) / gcd(6, w)) * 100,
        parent: b.id,
        point: b.point,
        oddsMultiplier,
        max: b.amount * oddsMultiplier,
      });
    }
  return rows.map((b) => ({
    ...b,
    ...(betConflict(player, b.id)
      ? { available: false, unavailableReason: betConflict(player, b.id) }
      : {}),
    quantum: b.quantum || 100,
    minimum:
      Math.ceil(state.config.minBet / (b.quantum || 100)) * (b.quantum || 100),
  }));
}
/** A configured minimum can sit between the table's legal chip increments. */
export function minimumPlayableBet(state, player) {
  return catalogue(state, player).reduce(
    (minimum, row) =>
      row.available ? Math.min(minimum, row.minimum) : minimum,
    Infinity,
  );
}
// Active line bets use their own traveled point, independent of the table point.
export function describeBet(state, player, bet) {
  const info = catalogue(state, player).find(
    (item) => item.id === bet.type || item.id === `odds:${bet.parent}`,
  );
  if (
    !info ||
    !bet.point ||
    !["pass", "dont", "come", "dontcome"].includes(bet.type)
  )
    return info;
  const against = ["dont", "dontcome"].includes(bet.type);
  const ways = WAYS[bet.point];
  return { ...info, prob: against ? 6 / (ways + 6) : ways / (ways + 6) };
}

function log(s, text, type = "info") {
  s.log.unshift({ id: uid(), text, type, at: Date.now() });
  s.log = s.log.slice(0, 50);
}
export function join(s, name, bot = null) {
  assert(s.status !== "ended", "This session has ended. Start a new table.");
  assert(
    s.players.filter((p) => !p.left).length < 12,
    "This table is full (12 players).",
  );
  name =
    typeof name === "string"
      ? name
          .trim()
          .replace(/[\u0000-\u001f\u007f]/g, "")
          .slice(0, 20)
      : "";
  assert(name.length > 0, "Give us a name for the table.");
  const startingBank = s.config.drinkingMode ? 0 : s.config.startingBank;
  const p = {
    id: uid(),
    name,
    seat:
      Array.from({ length: 12 }, (_, i) => i).find(
        (i) => !s.players.some((p) => !p.left && p.seat === i),
      ) ?? 0,
    dice: { color: "red", finish: "solid" },
    betPreview: null,
    color: COLORS[s.players.length % COLORS.length],
    bank: startingBank,
    buyIn: startingBank,
    ...(bot ? { bot } : {}),
    bets: [],
    connected: true,
    left: false,
    joinedAt: Date.now(),
    stats: {
      wins: 0,
      losses: 0,
      pushes: 0,
      reups: 0,
      biggestWin: 0,
      wagered: 0,
      rolls: 0,
      points: 0,
      streak: 0,
      bestStreak: 0,
    },
    history: [
      {
        roll: s.rolls.length,
        equity: startingBank,
        net: 0,
        event: "Joined",
      },
    ],
  };
  s.players.push(p);
  if (!s.adminId && !bot) s.adminId = p.id;
  if (!s.shooterId) s.shooterId = p.id;
  log(s, `${name} pulled up a chair.`, "player-joined");
  return p;
}
export function addBot(s, id, options = {}) {
  admin(s, id);
  const host = active(s, id);
  assert(!host.bot, "Only a human host can add bots.");
  const bot = normalizeBotOptions(options);
  const profile = s.config.avatarsEnabled
    ? normalizePocketface(options.avatar)
    : null;
  assert(
    !s.config.avatarsEnabled || profile,
    "Set up this bot’s Pocketface avatar first.",
  );
  const player = join(s, options.name, bot);
  if (profile) assignPocketface(player, profile);
  return player;
}
export function updateBot(s, id, playerId, options) {
  admin(s, id);
  assert(!s.rolling && s.status !== "ended", "Wait until the table is open.");
  const bot = active(s, playerId);
  assert(bot.bot, "Choose a bot to update.");
  bot.bot = normalizeBotOptions(options);
}
export function removeBot(s, id, playerId) {
  admin(s, id);
  const p = active(s, playerId);
  assert(p.bot, "Choose a bot to remove.");
  leave(s, p.id);
}
function active(s, id) {
  const p = s.players.find((p) => p.id === id && !p.left);
  assert(p, "Join the table first.");
  return p;
}
function admin(s, id) {
  assert(id === s.adminId, "Only the table host can do that.");
}
function betting(s) {
  assert(s.status === "playing", "The table isn’t taking bets yet.");
  assert(!s.rolling, "Dice are out. Wait for the next betting window.");
}
function normalizeDrinkingRules(rules, current = DEFAULT_DRINKING_RULES) {
  if (rules && typeof rules === "object" && !Array.isArray(rules)) {
    rules = {
      offerEscalationEnabled: current.offerEscalationEnabled,
      offerEscalationMultiplier: current.offerEscalationMultiplier,
      ...rules,
    };
  }
  assert(
    validDrinkingRules(rules),
    "Enter drink values from $1 to $1,000,000, a whole markup from 0% to 1000%, and an escalation multiplier from 1.25 to 10.",
  );
  return Object.fromEntries(
    Object.keys(DEFAULT_DRINKING_RULES).map((key) => [key, rules[key]]),
  );
}
export function configure(s, id, changes) {
  admin(s, id);
  assert(s.status === "lobby", "Rules are set when the session starts.");
  const {
    startingBank = s.config.startingBank,
    minBet = s.config.minBet,
    mode = s.config.mode,
    drinkingMode = s.config.drinkingMode ?? false,
    drinkingRules = s.config.drinkingRules ?? DEFAULT_DRINKING_RULES,
    teach = s.config.teach,
    rollCooldownSeconds = s.config.rollCooldownSeconds ??
      DEFAULT_ROLL_COOLDOWN_SECONDS,
    pointRollCooldownSeconds = changes.rollCooldownSeconds === undefined
      ? rollCooldownSecondsFor(s.config, true)
      : rollCooldownSeconds,
    botRollDelaySeconds = s.config.botRollDelaySeconds ??
      DEFAULT_BOT_ROLL_DELAY_SECONDS,
  } = changes;
  assert(["craps", "crapless"].includes(mode), "Choose craps or crapless.");
  assert(
    typeof drinkingMode === "boolean",
    "Choose whether to enable Drinking Mode.",
  );
  const normalizedDrinkRules = normalizeDrinkingRules(drinkingRules);
  assert(
    Number.isSafeInteger(startingBank) &&
      startingBank >= 1000 &&
      startingBank <= 100000000,
    "Starting chips must be $10–$1,000,000.",
  );
  assert(
    Number.isSafeInteger(minBet) &&
      minBet >= 100 &&
      minBet <= (drinkingMode ? 100000000 : startingBank),
    drinkingMode
      ? "Minimum must be $1–$1,000,000."
      : "Minimum must be $1 or more and fit the starting stack.",
  );
  assert(typeof teach === "boolean", "Teach mode must be on or off.");
  validateCooldown(rollCooldownSeconds);
  validateCooldown(pointRollCooldownSeconds);
  validateBotDelay(botRollDelaySeconds);
  s.config = {
    startingBank,
    minBet,
    mode,
    drinkingMode,
    ...(drinkingMode && { drinkingRules: normalizedDrinkRules }),
    teach,
    avatarsEnabled: s.config.avatarsEnabled === true,
    houseRules: s.config.houseRules ?? { ...DEFAULT_HOUSE_RULES },
    rollCooldownSeconds,
    pointRollCooldownSeconds,
    botRollDelaySeconds,
  };
  for (const p of s.players.filter((player) => !player.left)) {
    const bank = drinkingMode ? 0 : startingBank;
    p.bank = bank;
    p.buyIn = bank;
    p.history = [{ roll: 0, equity: bank, net: 0, event: "Joined" }];
  }
}
export function setDrinkingRules(s, id, rules) {
  admin(s, id);
  assert(!active(s, id).bot, "Only a human host can change drink rules.");
  assert(s.status !== "ended", "The session has ended.");
  assert(s.config.drinkingMode, "Drinking Mode is off.");
  assert(!s.rolling, "Wait for the dice to land before changing drink rules.");
  s.config.drinkingRules = normalizeDrinkingRules(
    rules,
    s.config.drinkingRules,
  );
}
export function start(s, id) {
  admin(s, id);
  assert(s.status === "lobby", "This session has already started.");
  s.status = "playing";
  openBettingWindow(s);
  log(s, "Table is open. Place your bets!", "start");
}
function validateCooldown(seconds) {
  assert(
    Number.isInteger(seconds) &&
      seconds >= 0 &&
      seconds <= MAX_ROLL_COOLDOWN_SECONDS,
    "Betting window must be a whole number from 0 to 60 seconds.",
  );
}
function openBettingWindow(s) {
  s.botRollAt = null;
  s.bettingOpenedAt = Date.now();
  s.nextRollAt =
    s.bettingOpenedAt + rollCooldownSecondsFor(s.config, !!s.point) * 1000;
}
function validateBotDelay(seconds) {
  assert(
    Number.isInteger(seconds) &&
      seconds >= 0 &&
      seconds <= MAX_BOT_ROLL_DELAY_SECONDS,
    "Bot roll delay must be a whole number from 0 to 60 seconds.",
  );
}
export function setBotRollDelay(s, id, seconds) {
  admin(s, id);
  assert(s.status !== "ended", "The session has ended.");
  validateBotDelay(seconds);
  s.config.botRollDelaySeconds = seconds;
}
export function setRollCooldown(s, id, seconds, pointSeconds = seconds) {
  admin(s, id);
  assert(s.status !== "ended", "The session has ended.");
  validateCooldown(seconds);
  validateCooldown(pointSeconds);
  s.config.rollCooldownSeconds = seconds;
  s.config.pointRollCooldownSeconds = pointSeconds;
  if (s.status === "playing" && !s.rolling) {
    s.nextRollAt =
      (s.bettingOpenedAt ?? Date.now()) +
      rollCooldownSecondsFor(s.config, !!s.point) * 1000;
    if (Date.now() < s.nextRollAt) s.aim = null;
  }
}

export function setTeach(s, id, value) {
  admin(s, id);
  assert(typeof value === "boolean", "Invalid teach setting.");
  s.config.teach = value;
  if (value) log(s, "Teach mode is on.", "teach-mode");
}
export function setHouseRule(s, id, rule, value) {
  assertHouseRuleHost(s, id);
  assert(
    typeof rule === "string" && Object.hasOwn(DEFAULT_HOUSE_RULES, rule),
    "Choose a game rule.",
  );
  const setting = Object.hasOwn(HOUSE_RULE_SETTINGS, rule)
    ? HOUSE_RULE_SETTINGS[rule]
    : null;
  if (setting)
    assert(
      validHouseRuleValue(setting, value),
      `Enter a value from ${setting.min / setting.scale} to ${setting.max / setting.scale} for ${setting.label.toLowerCase()}.`,
    );
  else
    assert(
      typeof value === "boolean" ||
        (Object.hasOwn(HOUSE_RULES, rule) && value === "purchase"),
      "Choose Off, On, or Purchase.",
    );
  s.config.houseRules = {
    ...DEFAULT_HOUSE_RULES,
    ...s.config.houseRules,
    [rule]: value,
  };
}
function assertHouseRuleHost(s, id) {
  admin(s, id);
  assert(!active(s, id).bot, "Only a human host can change game rules.");
  assert(s.status !== "ended", "The session has ended.");
  assert(!s.rolling, "Wait for the dice to land before changing game rules.");
}
export function setHouseRuleOffer(s, id, rule, terms) {
  assertHouseRuleHost(s, id);
  assert(
    typeof rule === "string" && Object.hasOwn(HOUSE_RULES, rule),
    "Choose a game rule.",
  );
  const { price, rolls, target } = terms ?? {};
  assert(
    Object.entries({ price, rolls, target }).every(([key, value]) =>
      validHouseRuleValue(HOUSE_RULE_OFFER_SETTINGS[key], value),
    ),
    "Enter a valid price, duration, and trigger total.",
  );
  const rules = s.config.houseRules;
  s.config.houseRules = {
    ...DEFAULT_HOUSE_RULES,
    ...rules,
    offers: { ...rules?.offers, [rule]: { price, rolls, target } },
    ...(rule === "secondWind" && { secondWindTarget: target }),
  };
}
export function buyHouseRule(s, id, rule, quote) {
  const player = active(s, id);
  const rules = s.config.houseRules;
  assert(
    !player.bot && player.connected,
    "Join as a player to buy a house rule.",
  );
  assert(
    s.status === "playing" && !s.pausedAt && !s.rolling,
    "You can buy house rules between rolls.",
  );
  assert(
    typeof rule === "string" && isHouseRuleForSale(s.config, rule),
    "This rule is no longer for sale.",
  );
  const completedRolls = s.rolls.length;
  assert(
    !activeTableHouseRulePass(s, rule),
    "This rule is already active for the table.",
  );
  const terms = houseRuleOffer(rules, rule);
  const { label, setting } = HOUSE_RULES[rule];
  const value = setting
    ? (rules[setting] ?? DEFAULT_HOUSE_RULES[setting])
    : undefined;
  assert(
    quote?.completedRolls === completedRolls &&
      quote.value === value &&
      Object.entries(terms).every(([key, amount]) => quote[key] === amount),
    "The offer changed. Review the current terms and try again.",
  );
  assert(
    player.bank >= terms.price,
    "You don’t have enough chips for this rule.",
  );
  const issue = houseRulePurchaseIssue(rule, terms.target, value);
  assert(!issue, issue);
  player.bank -= terms.price;
  player.houseRulePasses ??= {};
  player.houseRulePasses[rule] = {
    ...terms,
    value,
    purchasedAtRoll: completedRolls,
    remainingUses: terms.rolls,
  };
  log(
    s,
    `${player.name} bought ${label} for the table (${money(terms.price)} in chips).`,
    "house-rule-purchased",
  );
}
export function previewBet(s, id, amount, betId = null, now = Date.now()) {
  const p = s.players.find((player) => player.id === id);
  assert(p, "Join the table first.");
  assert(
    Number.isSafeInteger(amount) && amount >= 0,
    "Invalid preview amount.",
  );
  if (amount === 0) {
    p.betPreview = null;
    return true;
  }
  active(s, id);
  betting(s);
  assert(amount <= p.bank, "Preview exceeds available chips.");
  assert(
    betId === null || typeof betId === "string",
    "Invalid preview target.",
  );
  const row =
    betId === null ? null : catalogue(s, p).find((row) => row.id === betId);
  assert(betId === null || row, "Unknown preview target.");
  if (p.betPreview && now - p.betPreview.at < 90) return false;
  p.betPreview = {
    amount,
    betId,
    valid: row ? validBetChoices(row, amount, p).valid : true,
    revision: (p.betPreview?.revision || 0) + 1,
    at: now,
  };
  return true;
}
export function place(s, id, betId, amount) {
  betting(s);
  const p = active(s, id);
  const item = catalogue(s, p).find((b) => b.id === betId);
  if (
    typeof betId === "string" &&
    (betId === "odds" || betId.startsWith("odds:"))
  )
    assert(
      item?.parent,
      "Odds require your own line or Come bet with a point.",
    );
  assert(
    item && item.available,
    item?.unavailableReason || "That bet is not available on this roll.",
  );
  assert(
    Number.isSafeInteger(amount) &&
      amount >= item.minimum &&
      amount % item.quantum === 0,
    `Bet at least ${money(item.minimum)}, in ${money(item.quantum)} increments.`,
  );
  assert(p.bank >= amount, "Not enough chips for that bet.");
  if (item.parent)
    assert(
      validBetChoices(item, amount, p).valid,
      `Odds on ${item.point} are limited to ${item.oddsMultiplier}× the line stake (${money(item.max)} total).`,
    );
  const existing = p.bets.find((b) =>
    item.parent
      ? b.type === "odds" && b.parent === item.parent
      : b.type === betId && !b.point,
  );
  if (existing) existing.amount += amount;
  else
    p.bets.push({
      id: uid(),
      type: item.parent ? "odds" : betId,
      amount,
      point: item.point ?? null,
      parent: item.parent || null,
      ...(BONUS_NUMBERS[betId] ? { started: false } : {}),
    });
  p.bank -= amount;
  p.betPreview = null;
  p.stats.wagered += amount;
}
export function remove(s, id, betId) {
  betting(s);
  const p = active(s, id),
    b = p.bets.find((b) => b.id === betId);
  assert(b, "Bet not found.");
  assert(
    canRemoveBet(b),
    BONUS_NUMBERS[b.type]
      ? "That bonus bet is locked until it resolves."
      : "That line bet is locked until its point resolves.",
  );
  const removed = p.bets.filter((x) => x.id === b.id || x.parent === b.id);
  p.bank += removed.reduce((n, b) => n + b.amount, 0);
  p.bets = p.bets.filter((x) => !removed.includes(x));
}
export function reup(s, id) {
  betting(s);
  const p = active(s, id);
  assert(!s.config.drinkingMode, "Request verified chips in Drinks.");
  assert(
    equity(p) < minimumPlayableBet(s, p),
    "Re-up after your stack falls below the table minimum.",
  );
  assert(!p.bets.length, "Take down your remaining bets before re-upping.");
  const added = s.config.startingBank - p.bank;
  p.bank = s.config.startingBank;
  p.buyIn += added;
  p.stats.reups++;
  p.history.push({
    roll: s.rolls.length,
    equity: equity(p),
    net: net(p),
    event: "Re-up",
  });
  log(s, `${p.name} is back in the game.`, "reup");
}
export function adjustBankroll(s, id, playerId, amount) {
  admin(s, id);
  const host = active(s, id);
  assert(!host.bot, "Only a human host can adjust chips.");
  betting(s);
  const player = s.players.find((p) => p.id === playerId && !p.left);
  assert(player, "Choose a player at the table.");
  assert(
    Number.isSafeInteger(amount) &&
      amount !== 0 &&
      Math.abs(amount) <= MAX_BANKROLL_ADJUSTMENT,
    "Enter an adjustment from $0.01 to $1,000,000.",
  );
  assert(player.bank + amount >= 0, "Only available chips can be removed.");
  const prior = player.bankrollAdjustments;
  const added = (prior?.added ?? 0) + Math.max(0, amount);
  const removed = (prior?.removed ?? 0) + Math.max(0, -amount);
  const nextEquity = equity(player) + amount;
  assert(
    Number.isSafeInteger(nextEquity) &&
      Number.isSafeInteger(player.buyIn + added) &&
      Number.isSafeInteger(removed) &&
      Number.isSafeInteger(nextEquity - player.buyIn - added + removed),
    "That adjustment is too large.",
  );

  player.bank += amount;
  player.bankrollAdjustments = { added, removed };
  player.betPreview = null;
  const change = amount > 0 ? "added" : "removed";
  const value = money(Math.abs(amount));
  player.history.push({
    roll: s.rolls.length,
    equity: nextEquity,
    net: net(player),
    event: `Host ${change} ${value}`,
    adjustment: amount,
    adminId: host.id,
    at: Date.now(),
  });
  log(
    s,
    `${host.name} ${change} ${value} ${amount > 0 ? "for" : "from"} ${player.name}.`,
    "bankroll-adjustment",
  );
}

export function adjustSongChips(s, id, amount) {
  assert(Number.isSafeInteger(amount), "Invalid song price.");
  if (!amount) return;
  const player = s.players.find((seat) => seat.id === id && !seat.bot);
  assert(player, "Join the table first.");
  if (amount < 0) {
    assert(s.status === "playing", "Open the table before buying a song.");
    assert(!player.left && player.connected, "Join the table first.");
    assert(
      player.bank >= -amount,
      "You need more available chips to request this song.",
    );
  }
  const nextEquity = equity(player) + amount;
  assert(Number.isSafeInteger(nextEquity), "That chip change is too large.");
  player.bank += amount;
  player.betPreview = null;
  recordChipChange(
    s,
    player,
    amount < 0 ? "Queued a song" : "Song request refunded",
  );
}

function drinkPlayer(s, id) {
  const player = active(s, id);
  assert(player.connected, "Choose a connected player.");
  return player;
}

function drinkAmount(rules, unit, quantity, kind, recipient) {
  const price = drinkPrice(rules, unit, kind);
  assert(price !== null, "That drink option is off.");
  assert(
    Number.isSafeInteger(quantity) &&
      quantity > 0 &&
      (unit !== "finish" || quantity === 1),
    "Enter a valid whole number.",
  );
  const amount =
    kind === "offer"
      ? drinkOfferCost(rules, unit, quantity, recipient)
      : quantity * price;
  assert(Number.isSafeInteger(amount), "That drink amount is too large.");
  return amount;
}

export function requestDrink(
  s,
  id,
  { kind, unit, quantity, to = null, quotedCost },
) {
  assert(s.config.drinkingMode, "Drinking Mode is off.");
  betting(s);
  const player = drinkPlayer(s, id);
  assert(kind === "credit" || kind === "offer", "Unknown drink action.");
  const rules = s.config.drinkingRules ?? DEFAULT_DRINKING_RULES;
  const requests = (s.drinkRequests ??= []);
  const pending = requests.some(
    (request) => request.from === id && request.kind === kind,
  );
  let amount;
  if (kind === "credit") {
    amount = drinkAmount(rules, unit, quantity, kind);
    assert(!player.bot, "Bots earn chips from simulated drinks.");
    assert(!pending, "You already have a pending top-up.");
    assert(to === null, "Top-ups can be verified by any other player.");
    const bot = drinkVerificationBot(s.players);
    if (bot) {
      verifyDrinkTopUp(s, player, bot, amount, unit);
      return;
    }
    assert(
      s.players.some((p) => p.id !== id && p.connected && !p.left && !p.bot),
      "Another connected player must verify your top-up.",
    );
  } else {
    assert(!pending, "Your last drink assignment is still open.");
    assert(to !== id, "Choose someone else for the drink assignment.");
    const recipient = drinkPlayer(s, to);
    amount = drinkAmount(rules, unit, quantity, kind, recipient);
    // Older phones displayed a flat price. Allow it only when it still matches.
    const shownCost =
      quotedCost === null
        ? quantity * drinkPrice(rules, unit, "offer")
        : quotedCost;
    assert(
      shownCost === undefined || shownCost === amount,
      "That drink price changed. Check the new total and try again.",
    );
    assert(
      amount <= player.bank,
      "Drink assignments must fit your available chips.",
    );
    player.bank -= amount;
    player.betPreview = null;
    if (rules.offerEscalationEnabled !== false) {
      recipient.drinkOfferCounts ??= {};
      recipient.drinkOfferCounts[unit] = Math.min(
        Number.MAX_SAFE_INTEGER,
        offeredDrinkCount(recipient, unit) + quantity,
      );
    }
    rememberDrinkAssignment(s, player, recipient, quantity);
    recordChipChange(s, player, "Assigned a drink");
    log(
      s,
      `${player.name} assigned a drink to ${recipient.name}.`,
      "drink-offer",
    );
    if (recipient.bot) {
      completeAssignedDrink(s, recipient, unit, quantity);
      return;
    }
  }
  requests.push({ id: uid(), kind, unit, quantity, amount, from: id, to });
}

function recordBotDrink(bot, unit, quantity) {
  bot.botDrinkLoad = botDrinkLoadAfter(bot.botDrinkLoad, unit, quantity);
}

function canCreditDrink(player, amount) {
  return (
    Number.isSafeInteger(amount) &&
    amount > 0 &&
    Number.isSafeInteger(equity(player) + amount) &&
    Number.isSafeInteger(player.buyIn + amount)
  );
}

function creditDrink(s, player, amount, event) {
  assert(canCreditDrink(player, amount), "That top-up is too large.");
  player.bank += amount;
  player.buyIn += amount;
  recordChipChange(s, player, event);
}

function resetDrinkOfferCount(player, unit) {
  if (player.drinkOfferCounts) delete player.drinkOfferCounts[unit];
}

function verifyDrinkTopUp(s, player, verifier, amount, unit) {
  creditDrink(
    s,
    player,
    amount,
    verifier.bot ? "Automatic drink top-up" : "Verified chip top-up",
  );
  resetDrinkOfferCount(player, unit);
  log(
    s,
    `${verifier.name} ${verifier.bot ? "automatically approved" : "verified"} ${money(amount)} in chips for ${player.name}.`,
    "drink-credit",
  );
}

function completeAssignedDrink(s, recipient, unit, quantity) {
  if (recipient.bot) recordBotDrink(recipient, unit, quantity);
  log(
    s,
    `${recipient.name} completed their assigned drink.`,
    "drink-completed",
  );
}

export function resolvePendingBotDrinks(s) {
  if (
    !s.config.drinkingMode ||
    s.status !== "playing" ||
    s.rolling ||
    s.pausedAt ||
    !s.drinkRequests?.length
  )
    return;
  const bot = drinkVerificationBot(s.players);
  if (!bot) return;
  // A bot may have joined while verification was pending, or a saved table
  // may still contain an assignment created before bots completed them at once.
  const connected = s.players.filter(
    (player) => player.connected && !player.left,
  );
  s.drinkRequests = s.drinkRequests.filter((request) => {
    if (request.kind === "credit") {
      const sender = connected.find(
        (player) => player.id === request.from && !player.bot,
      );
      if (!sender || !canCreditDrink(sender, request.amount)) return true;
      verifyDrinkTopUp(s, sender, bot, request.amount, request.unit);
      return false;
    }
    if (request.kind !== "offer") return true;
    const recipient = connected.find(
      (player) => player.id === request.to && player.bot,
    );
    if (!recipient) return true;
    completeAssignedDrink(s, recipient, request.unit, request.quantity);
    return false;
  });
}

export function simulateBotDrink(s, id, unit, quantity) {
  assert(s.config.drinkingMode, "Drinking Mode is off.");
  betting(s);
  const bot = drinkPlayer(s, id);
  assert(bot.bot, "Only bots can take simulated drinks.");
  const rules = s.config.drinkingRules ?? DEFAULT_DRINKING_RULES;
  const amount = drinkAmount(rules, unit, quantity, "credit");
  creditDrink(s, bot, amount, "Simulated drink top-up");
  resetDrinkOfferCount(bot, unit);
  recordBotDrink(bot, unit, quantity);
  log(
    s,
    `${bot.name} took ${drinkDescription(unit, quantity)} in simulation for ${money(amount)} in chips.`,
    "drink-credit",
  );
}

export function respondToDrink(s, id, requestId, response) {
  assert(s.config.drinkingMode, "Drinking Mode is off.");
  betting(s);
  const responder = drinkPlayer(s, id);
  const index =
    s.drinkRequests?.findIndex((request) => request.id === requestId) ?? -1;
  assert(index >= 0, "That request has already been closed.");
  const { kind, from, to, amount, unit, quantity } = s.drinkRequests[index];
  if (kind === "offer") {
    assert(id === to, "Only the assigned player can complete this drink.");
    assert(response === "complete", "Assigned drinks must be completed.");
    completeAssignedDrink(s, responder, unit, quantity);
  } else if (response === "cancel") {
    assert(id === from, "Only the sender can cancel this request.");
  } else {
    assert(
      response === "accept" || response === "decline",
      "Unknown drink response.",
    );
    assert(id !== from, "Another player must answer this top-up.");
    assert(!responder.bot, "Only another human can verify a top-up.");
    if (response === "accept") {
      const sender = drinkPlayer(s, from);
      assert(!sender.bot, "Bots earn chips from simulated drinks.");
      verifyDrinkTopUp(s, sender, responder, amount, unit);
    }
  }
  s.drinkRequests.splice(index, 1);
}

function recordChipChange(s, player, event) {
  player.history.push({
    roll: s.rolls.length,
    equity: equity(player),
    net: net(player),
    event,
  });
}
export function setDiceAppearance(s, id, appearance) {
  const p = active(s, id);
  assert(s.status !== "ended", "The session has ended.");
  assert(id === s.shooterId, "You can customize the dice on your turn.");
  assert(!s.rolling, "Wait until the dice have landed.");
  assert(
    appearance && typeof appearance === "object" && !Array.isArray(appearance),
    "Invalid dice appearance.",
  );
  // Merge independent choices against the authoritative state. A second tap
  // can arrive before the phone receives the first choice's state broadcast.
  const color =
    appearance.color === undefined ? p.dice.color : appearance.color;
  const finish =
    appearance.finish === undefined ? p.dice.finish : appearance.finish;
  assert(
    ["red", "green", "blue"].includes(color),
    "Choose red, green or blue dice.",
  );
  assert(
    ["solid", "translucent"].includes(finish),
    "Choose solid or translucent dice.",
  );
  p.dice = { color, finish };
}
export function setDisplaySettings(s, id, options) {
  admin(s, id);
  assert(
    options &&
      typeof options === "object" &&
      !Array.isArray(options) &&
      [Object.prototype, null].includes(Object.getPrototypeOf(options)),
    "Invalid display settings.",
  );
  assert(
    Reflect.ownKeys(options).every(
      (key) =>
        typeof key === "string" &&
        ["sound", "camera", "graphics", "audio"].includes(key),
    ),
    "Unknown display setting.",
  );
  const current = s.display || { sound: false, camera: "auto", revision: 0 };
  const sound = Object.hasOwn(options, "sound") ? options.sound : current.sound;
  const camera = Object.hasOwn(options, "camera")
    ? options.camera
    : current.camera;
  assert(typeof sound === "boolean", "Sound must be on or off.");
  assert(
    ["auto", "table", "room"].includes(camera),
    "Choose auto, table or room view.",
  );
  const graphics = Object.hasOwn(options, "graphics")
    ? mergeGraphics(current.graphics, options.graphics)
    : normalizeGraphics(current.graphics);
  const hasAudio = Object.hasOwn(options, "audio");
  const audio = hasAudio
    ? mergeTableAudio(current.audio, options.audio)
    : current.audio;
  s.display = {
    sound,
    camera,
    graphics,
    graphicsRevision:
      (current.graphicsRevision || 0) +
      (Object.hasOwn(options, "graphics") ? 1 : 0),
    ...(audio && {
      audio,
      audioRevision: (current.audioRevision || 0) + (hasAudio ? 1 : 0),
    }),
    revision: current.revision + 1,
  };
}

function throwController(s, id) {
  betting(s);
  active(s, id);
  assert(id === s.shooterId, "Only the current shooter can throw the dice.");
  const remaining = Math.ceil(((s.nextRollAt ?? 0) - Date.now()) / 1000);
  assert(
    remaining <= 0,
    `Betting open. Wait ${remaining} second${remaining === 1 ? "" : "s"} before rolling.`,
  );
}
export function setAim(s, id, input, now = Date.now()) {
  throwController(s, id);
  assert(
    input && typeof input === "object" && !Array.isArray(input),
    "Invalid aim.",
  );
  assert(
    input.active === undefined || typeof input.active === "boolean",
    "Invalid aim state.",
  );
  const gesture = sanitizeGesture(input);
  if (input.active === false) {
    if (s.aim?.playerId === id) s.aim = null;
    return true;
  }
  // Authority-side cap supplements the phone's 100ms sending interval.
  if (s.aim?.playerId === id && now - s.aim.at < 100) return false;
  s.aim = { ...gesture, playerId: id, active: true, at: now };
  return true;
}
function throwSeed() {
  return crypto.getRandomValues(new Uint32Array(1))[0];
}

function houseRuleAttempt(rule, access) {
  return {
    rule,
    label: HOUSE_RULES[rule].label,
    target: access.target,
    value: access.value,
  };
}

function rollHouseRule(rule, access, announce) {
  const bucketSize = Math.floor(0x100000000 / 36);
  const limit = announce ? CHANCE_HOP_LIMIT : bucketSize * 36;
  let draw = throwSeed();
  while (draw >= limit) draw = throwSeed();
  const hops = announce ? createChanceDiceHops(draw) : null;
  const pair = Math.floor(draw / bucketSize);
  const dice = hops?.map((hop) => hop.face) ?? [
    1 + Math.floor(pair / 6),
    1 + (pair % 6),
  ];
  const roll = dice[0] + dice[1];
  const attempt = {
    ...houseRuleAttempt(rule, access),
    dice,
    roll,
    hit: roll <= access.target,
  };
  return attempt;
}

function settledThrow(options) {
  for (let attempt = 0; attempt < 16; attempt++) {
    try {
      return createThrowTimeline({ ...options, seed: throwSeed() });
    } catch (error) {
      // Resample unsettled physical throws without choosing a target face.
      if (error.code !== "DICE_UNSETTLED") throw error;
    }
  }
  return null;
}

const secondWindThrows = new WeakMap();
const silentSecondWinds = new WeakSet();
export function applySecondWind(flight) {
  if (!flight.houseRuleAttempt?.hit) return flight;
  const replacement = settledThrow(secondWindThrows.get(flight));
  if (!replacement) return flight;
  return {
    ...replacement,
    secondWind: true,
    houseRuleAttempt: flight.houseRuleAttempt,
  };
}

export function beginRoll(
  s,
  id,
  gesture,
  { duration = THROW_DURATION, deferHouseRules = false } = {},
) {
  throwController(s, id);
  const puck =
    s.puck?.point === s.point ? s.puck : puckHome(s.point, s.config.mode);
  const stacks = wagerStackLayout(s);
  const controls = sanitizeGesture(
    gesture,
    s.aim?.playerId === id ? s.aim : undefined,
  );
  const options = {
    id: uid(),
    playerId: id,
    shooterId: s.shooterId,
    gesture: controls,
    startAt: 0,
    duration,
    puck,
    stacks,
  };
  let timeline = settledThrow(options);
  assert(timeline, "The dice did not settle. Please throw again.");
  const rules = s.config.houseRules;
  const announce = rules?.announce === true;
  const access = s.point ? houseRuleAccess(s, "secondWind") : null;
  if (
    access &&
    (access.target > 1 || announce) &&
    timeline.dice[0] + timeline.dice[1] === 7
  ) {
    if (announce && deferHouseRules) {
      timeline.houseRuleAttempt = houseRuleAttempt("secondWind", access);
      secondWindThrows.set(timeline, options);
    } else {
      const attempt = rollHouseRule("secondWind", access, announce);
      if (attempt.hit) {
        timeline = settledThrow(options);
        assert(timeline, "The dice did not settle. Please throw again.");
        if (announce) timeline.secondWind = true;
        else silentSecondWinds.add(timeline);
      }
      if (announce) timeline.houseRuleAttempt = attempt;
    }
  }
  timeline.startAt = Date.now();
  timeline.settledAt += timeline.startAt;
  s.throw = timeline;
  s.aim = null;
  s.rolling = true;
  s.botRollAt = null;
  for (const player of s.players) player.betPreview = null;
  return timeline;
}
function settle(p, b, result, multiplier = 1, stay = false) {
  if (result === "win") {
    const profit = Math.floor(b.amount * multiplier + 1e-7);
    p.bank += profit + (stay ? 0 : b.amount);
    p.stats.wins++;
    p.stats.biggestWin = Math.max(p.stats.biggestWin, profit);
    p.stats.streak++;
    p.stats.bestStreak = Math.max(p.stats.bestStreak, p.stats.streak);
  }
  if (result === "lose") {
    p.stats.losses++;
    p.stats.streak = 0;
  }
  if (result === "push") {
    p.bank += b.amount;
    p.stats.pushes++;
  }
  if (!stay || result !== "win") p.bets = p.bets.filter((x) => x.id !== b.id);
}
export function finishRoll(
  s,
  dice = s.throw?.dice,
  { chanceRolls = new Map(), preview = false, deferHouseRules = false } = {},
) {
  assert(s.rolling, "No roll in progress.");
  assert(
    Array.isArray(dice) &&
      dice.length === 2 &&
      dice.every((n) => Number.isInteger(n) && n >= 1 && n <= 6),
    "Invalid dice.",
  );
  const shooterId = s.throw?.shooterId ?? s.shooterId;
  if (s.throw && dice.some((n, i) => n !== s.throw.dice[i])) {
    // Explicit dice are a trusted rules-test fixture, never accepted from the
    // wire. Drop the unrelated visual throw instead of manufacturing its faces.
    s.throw = null;
  }
  const total = dice[0] + dice[1],
    oldPoint = s.point,
    crapless = s.config.mode === "crapless";
  const roughRoll = oldPoint
    ? total === 7
    : !crapless && [2, 3, 12].includes(total);
  const early =
    s.rolls.length < 3 ||
    s.rolls
      .slice(-3)
      .some(
        (roll) => roll.shooterId !== shooterId || roll.kind === "seven-out",
      );
  const completedBonuses = new Set();
  const nextBonus = {};
  if (total !== 7) {
    for (const [id, numbers] of Object.entries(BONUS_NUMBERS)) {
      const hits = [
        ...new Set([...bonusCycleHits(s.bonus, id, numbers), total]),
      ];
      if (numbers.every((number) => hits.includes(number)))
        completedBonuses.add(id);
      else nextBonus[id] = hits;
    }
  }
  s.bonus = nextBonus;
  const events = [];
  const presentationSources = {};
  const rules = { ...DEFAULT_HOUSE_RULES, ...s.config.houseRules };
  const triggered = new Set(s.throw?.secondWind ? ["secondWind"] : []);
  const attempts = new Map();
  const houseRuleValues = {};
  if (s.throw?.secondWind)
    houseRuleValues.secondWind =
      s.throw.houseRuleAttempt?.target ?? rules.secondWindTarget;
  const checkRule = (rule) => {
    let attempt = chanceRolls.get(rule);
    if (!attempt) {
      const access = houseRuleAccess(s, rule);
      if (!access) return null;
      attempt = deferHouseRules
        ? houseRuleAttempt(rule, access)
        : rollHouseRule(rule, access, rules.announce);
      chanceRolls.set(rule, attempt);
    }
    attempts.set(rule, attempt);
    return attempt.hit ? attempt : null;
  };
  const recordHit = (attempt) => {
    triggered.add(attempt.rule);
    houseRuleValues[attempt.rule] ??= attempt.value;
  };
  const players = s.players.filter((p) => !p.left);
  const pointHit = Boolean(oldPoint && total === oldPoint);
  const hand = (s.houseHand ??= newHouseHand());
  const collectingJackpot = hand.points.length < 3;
  const newJackpotPoint = pointHit && !hand.points.includes(total);
  if (pointHit) hand.made++;
  if (newJackpotPoint) hand.points.push(total);
  if (pointHit && collectingJackpot) {
    for (const p of players)
      if (
        !hand.jackpotPlayers.includes(p.id) &&
        p.bets.some((b) => b.type === "pass" && b.point === total)
      )
        hand.jackpotPlayers.push(p.id);
  }
  const hotHand = pointHit && hand.made === 3;
  const tableJackpot = newJackpotPoint && hand.points.length === 3;
  const housePassAvailable =
    pointHit && canHandOffDice(s, shooterId) && !!checkRule("passTheDice");
  for (const p of players) {
    if (p.botDrinkLoad) p.botDrinkLoad *= 0.84;
    const before = equity(p),
      pending = [...p.bets];
    // Capture labels while traveled parent bets are still present. Odds labels
    // depend on that parent, which may be removed by its settlement below.
    const labels = new Map(
      pending.map((bet) => [bet.id, describeBet(s, p, bet)?.name || bet.type]),
    );
    const settlements = [];
    const settleBet = (
      bet,
      result,
      multiplier = 1,
      stay = false,
      cashback = 0,
    ) => {
      const beforeBet = equity(p);
      const amount = bet.amount;
      const parent = pending.find((candidate) => candidate.id === bet.parent);
      const sourceBet = { ...bet, parentType: parent?.type || bet.parentType };
      presentationSources[`${p.id}:${bet.id}`] = {
        sourceBet,
        standing: result === "win" && stay,
      };
      settle(p, bet, result, multiplier, stay);
      if (cashback) p.bank += cashback;
      settlements.push({
        betId: bet.id,
        label: labels.get(bet.id),
        result,
        delta: equity(p) - beforeBet,
        amount,
        ...(cashback && { returnedStake: cashback }),
      });
    };
    // Parent line outcomes determine odds outcomes, regardless of iteration order.
    const outcomes = new Map();
    for (const b of pending.filter((b) =>
      ["pass", "dont", "come", "dontcome"].includes(b.type),
    )) {
      const against = ["dont", "dontcome"].includes(b.type);
      let result = null;
      if (b.point) {
        if (total === b.point) result = against ? "lose" : "win";
        else if (total === 7) result = against ? "win" : "lose";
      } else if (against) {
        if ([7, 11].includes(total)) result = "lose";
        else if ([2, 3].includes(total)) result = "win";
        else if (total === 12) result = "push";
        else b.point = total;
      } else if (total === 7 || (!crapless && total === 11)) result = "win";
      else if (!crapless && [2, 3, 12].includes(total)) result = "lose";
      else b.point = total;
      if (result) {
        outcomes.set(b.id, result);
        let multiplier = 1;
        let cashback = 0;
        if (b.type === "pass") {
          let attempt;
          if (
            result === "win" &&
            pointHit &&
            dice[0] === dice[1] &&
            (attempt = checkRule("hardPoint"))
          ) {
            multiplier = attempt.value / 100;
            if (Math.floor(b.amount * multiplier + 1e-7) > b.amount)
              recordHit(attempt);
          } else if (
            result === "win" &&
            !oldPoint &&
            total === 7 &&
            (attempt = checkRule("luckySeven"))
          ) {
            multiplier = attempt.value / 100;
            if (Math.floor(b.amount * multiplier + 1e-7) > b.amount)
              recordHit(attempt);
          } else if (
            result === "lose" &&
            !oldPoint &&
            !crapless &&
            !b.point &&
            (attempt = checkRule("crapsCashback"))
          ) {
            cashback = Math.floor((b.amount * attempt.value) / 100);
            if (cashback > 0) recordHit(attempt);
          }
        }
        settleBet(b, result, multiplier, false, cashback);
      }
    }
    for (const b of pending.filter((b) => b.type === "odds")) {
      const parent = pending.find((x) => x.id === b.parent),
        result = outcomes.get(b.parent);
      if (!result) continue;
      if (!oldPoint && parent?.type === "come") {
        settleBet(b, "push");
        continue;
      }
      const against = ["dont", "dontcome"].includes(parent?.type);
      settleBet(b, result, against ? WAYS[b.point] / 6 : 6 / WAYS[b.point]);
    }
    for (const b of pending.filter(
      (b) => !["pass", "dont", "come", "dontcome", "odds"].includes(b.type),
    )) {
      const [kind, ns, secondDie] = b.type.split("-"),
        n = Number(ns);
      if (["place", "buy", "hard"].includes(kind) && !oldPoint) continue;
      if (kind === "place") {
        if (total === 7) settleBet(b, "lose");
        else if (total === n) {
          const ratio = [2, 12].includes(n)
            ? 11 / 2
            : [3, 11].includes(n)
              ? 11 / 4
              : [4, 10].includes(n)
                ? 9 / 5
                : [5, 9].includes(n)
                  ? 7 / 5
                  : 7 / 6;
          settleBet(b, "win", ratio, true);
        }
      } else if (kind === "buy") {
        if (total === 7) settleBet(b, "lose");
        else if (total === n) settleBet(b, "win", 6 / WAYS[n] - 0.05, true);
      } else if (kind === "lay") {
        if (total === n) settleBet(b, "lose");
        else if (total === 7) settleBet(b, "win", (WAYS[n] / 6) * 0.95, true);
      } else if (kind === "bonus") {
        b.started = true;
        if (total === 7) settleBet(b, "lose");
        else if (completedBonuses.has(b.type))
          settleBet(b, "win", b.type === "bonus-all" ? 175 : 34);
      } else if (kind === "hop") {
        const other = Number(secondDie);
        const hit =
          (dice[0] === n && dice[1] === other) ||
          (dice[1] === n && dice[0] === other);
        settleBet(b, hit ? "win" : "lose", n === other ? 30 : 15);
      } else if (kind === "hard") {
        if (total === 7 || (total === n && dice[0] !== dice[1]))
          settleBet(b, "lose");
        else if (total === n)
          settleBet(b, "win", [4, 10].includes(n) ? 7 : 9, true);
      } else if (kind === "big") {
        if (total === 7) settleBet(b, "lose");
        else if (total === n) settleBet(b, "win", 1, true);
      } else if (kind === "prop")
        settleBet(
          b,
          total === n ? "win" : "lose",
          [2, 12].includes(n) ? 30 : n === 7 ? 4 : 15,
        );
      else if (b.type === "craps")
        settleBet(b, [2, 3, 12].includes(total) ? "win" : "lose", 7);
      else if (b.type === "field")
        settleBet(
          b,
          [2, 3, 4, 9, 10, 11, 12].includes(total) ? "win" : "lose",
          total === 2 || total === 12 ? 2 : 1,
        );
    }
    const award = (attempt, amount) => {
      if (amount <= 0) return;
      p.bank += amount;
      settlements.push({
        betId: attempt.rule,
        label: attempt.label,
        result: "win",
        delta: amount,
        amount: 0,
        award: true,
      });
      recordHit(attempt);
    };
    const rollProfit = equity(p) - before;
    if (hotHand && rollProfit > 0) {
      const attempt = checkRule("hotHand");
      if (attempt)
        award(attempt, Math.floor((rollProfit * attempt.value) / 100));
    }
    if (tableJackpot && hand.jackpotPlayers.includes(p.id)) {
      const attempt = checkRule("tableJackpot");
      if (attempt) award(attempt, attempt.value);
    }
    p.stats.rolls++;
    const delta = equity(p) - before;
    if (s.config.drinkingMode && p.bot)
      rememberBotRoll(s, p, shooterId, early, roughRoll, before, delta);
    if (settlements.length || delta)
      events.push({ playerId: p.id, name: p.name, delta, bets: settlements });
    p.history.push({
      roll: s.rolls.length + 1,
      equity: equity(p),
      net: net(p),
      event: `${dice[0]} + ${dice[1]}`,
    });
  }
  let kind = "roll",
    message = `${total}. Place your bets.`;
  if (!oldPoint) {
    if (total === 7 || (!crapless && total === 11)) {
      kind = "natural";
      message = `${total}! Natural winner.`;
    } else if (!crapless && [2, 3, 12].includes(total)) {
      kind = "craps";
      message = `${total}. Craps on the come-out.`;
    } else {
      s.point = total;
      kind = "point-set";
      message = `The point is ${total}. Let’s chase it.`;
    }
  } else if (total === oldPoint) {
    s.point = null;
    kind = "point-hit";
    message = `${total}! Point made. Same shooter.`;
    const p = s.players.find((p) => p.id === s.shooterId);
    if (p) p.stats.points++;
  } else if (total === 7) {
    s.point = null;
    kind = "seven-out";
    message = "Seven out. Pass the dice.";
    rotateShooter(s);
  }
  const landedPuck = s.throw?.puckFrames?.at(-1);
  s.puck =
    s.point !== oldPoint || !landedPuck
      ? puckHome(s.point, s.config.mode)
      : {
          ...puckHome(s.point, s.config.mode),
          position: landedPuck.slice(1, 4),
          quaternion: landedPuck.slice(4, 8),
        };
  s.rolling = false;
  openBettingWindow(s);
  s.aim = null;
  s.lastRoll = {
    id: uid(),
    index: s.rolls.length + 1,
    dice,
    total,
    kind,
    shooterId,
    message,
    events,
    ...(pointHit && { housePassAvailable }),
    ...(attempts.size && { houseRuleAttempts: [...attempts.values()] }),
    ...(triggered.size && {
      houseRulesTriggered: [...triggered],
      houseRuleValues,
    }),
    pointBefore: oldPoint,
    throwId: s.throw?.id || null,
    at: Date.now(),
  };
  if (preview) return s.lastRoll;
  for (const rule of triggered) useTableHouseRulePass(s, rule);
  if (silentSecondWinds.has(s.throw)) useTableHouseRulePass(s, "secondWind");
  s.lastRoll.presentation = planOutcomeTour(s, {
    sources: presentationSources,
  });
  const { presentation, ...historicalRoll } = s.lastRoll;
  s.rolls.push(historicalRoll);
  log(s, message, kind);
  return s.lastRoll;
}
export function passDice(s, id) {
  assert(canPassDice(s, id), "You can pass the dice after making a point.");
  // Only charge the pass that was active when this handoff was earned.
  const pass = activeTableHouseRulePass(s, "passTheDice");
  if (pass && pass.purchasedAtRoll < s.lastRoll.index)
    useTableHouseRulePass(s, "passTheDice");
  rotateShooter(s);
  s.aim = null;
  openBettingWindow(s);
  const next = s.players.find((player) => player.id === s.shooterId);
  log(s, `The dice pass to ${next.name}.`, "house-pass-the-dice");
}
export function rotateShooter(s) {
  s.houseHand = newHouseHand();
  const eligible = s.players.filter((p) => !p.left && p.connected);
  if (!eligible.length) {
    s.shooterId = null;
    return;
  }
  const i = eligible.findIndex((p) => p.id === s.shooterId);
  s.shooterId = eligible[(i + 1) % eligible.length].id;
}
export function leave(s, id) {
  assert(!s.rolling, "Wait for the dice to land before cashing out.");
  const p = active(s, id);
  p.bank = equity(p);
  p.bets = [];
  p.betPreview = null;
  p.left = true;
  p.connected = false;
  forgetDrinkPlayer(s, id);
  if (s.houseHand)
    s.houseHand.jackpotPlayers = s.houseHand.jackpotPlayers.filter(
      (playerId) => playerId !== id,
    );
  if (s.drinkRequests?.length)
    s.drinkRequests = s.drinkRequests.filter((request) =>
      request.kind === "credit" ? request.from !== id : request.to !== id,
    );
  p.leftAt = Date.now();
  p.history.push({
    roll: s.rolls.length,
    equity: p.bank,
    net: net(p),
    event: "Cashed out",
  });
  if (s.adminId === id)
    s.adminId =
      s.players.find((x) => !x.left && !x.bot && x.connected)?.id ||
      s.players.find((x) => !x.left && !x.bot)?.id ||
      null;
  if (s.shooterId === id) rotateShooter(s);
  if (s.aim?.playerId === id) s.aim = null;
  log(s, `${p.name} cashed out with ${money(p.bank)}.`, "leave");
}
export function end(s, id) {
  admin(s, id);
  assert(s.status === "playing", "Start the session first.");
  assert(!s.rolling, "Wait for the dice to land before closing the table.");
  for (const p of s.players.filter((p) => !p.left)) {
    p.bank = equity(p);
    p.bets = [];
  }
  s.status = "ended";
  s.drinkRequests = [];
  s.botRollAt = null;
  s.aim = null;
  for (const player of s.players) player.betPreview = null;
  s.endedAt = Date.now();
  log(s, "That’s a wrap. What a night.", "session-ended");
}
export function changeConnection(s, id, connected) {
  const p = s.players.find((x) => x.id === id);
  if (!p || p.left) return;
  p.connected = connected;
  if (!connected) p.betPreview = null;
  if (!connected && s.aim?.playerId === id) s.aim = null;
}
export function transfer(s, id, to) {
  admin(s, id);
  assert(!active(s, to).bot, "Host controls must stay with a human player.");
  s.adminId = to;
  log(
    s,
    "Host controls passed to " + s.players.find((p) => p.id === to).name + ".",
  );
}
export function recap(p) {
  return {
    net: net(p),
    equity: equity(p),
    buyIn: p.buyIn,
    title:
      p.stats.reups >= 2
        ? "The comeback kid"
        : p.stats.points >= 3
          ? "The point collector"
          : net(p) > p.buyIn * 0.5
            ? "The high roller"
            : net(p) > 0
              ? "The smooth operator"
              : p.stats.bestStreak >= 3
                ? "The streak chaser"
                : "The table legend",
    winRate:
      p.stats.wins + p.stats.losses
        ? Math.round((p.stats.wins / (p.stats.wins + p.stats.losses)) * 100)
        : 0,
  };
}
