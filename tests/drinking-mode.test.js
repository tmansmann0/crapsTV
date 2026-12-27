import test from "node:test";
import assert from "node:assert/strict";
import * as game from "../src/game.js";
import {
  DEFAULT_DRINKING_RULES,
  drinkOfferCost,
  drinkOfferLimit,
} from "../src/drinking-mode.js";
import { captureRoomSave, readRoomSave } from "../src/room-save.js";
import { RoomHub } from "../src/hub.js";

function table(rules = DEFAULT_DRINKING_RULES) {
  const state = game.createState("DRINKS");
  const host = game.join(state, "Alice");
  const guest = game.join(state, "Jordan");
  const observer = game.join(state, "Sam");
  game.configure(state, host.id, { drinkingMode: true, drinkingRules: rules });
  game.start(state, host.id);
  return { state, host, guest, observer };
}

function requestCredit(state, player, unit, quantity) {
  game.requestDrink(state, player.id, { kind: "credit", unit, quantity });
  return state.drinkRequests.at(-1).id;
}

test("Drinking Mode starts humans at zero and top-ups require peer verification", () => {
  const { state, host, guest } = table();
  assert.equal(host.bank, 0);
  assert.equal(game.join(state, "Late guest").bank, 0);
  assert.throws(() => game.reup(state, host.id), /verified chips/);
  assert.throws(() => game.place(state, host.id, "pass", 500), /Not enough/);
  assert.throws(() => requestCredit(state, host, "finish", 1), /off/);
  assert.throws(() => requestCredit(state, host, "sip", 0.5), /whole number/);
  const id = requestCredit(state, host, "sip", 2);
  assert.equal(host.bank, 0);
  assert.throws(() => requestCredit(state, host, "sip", 1), /pending/);
  assert.throws(
    () => game.respondToDrink(state, host.id, id, "accept"),
    /another player/i,
  );
  game.respondToDrink(state, guest.id, id, "accept");
  assert.deepEqual([host.bank, host.buyIn, game.net(host)], [1000, 1000, 0]);
  assert.throws(
    () => game.respondToDrink(state, guest.id, id, "accept"),
    /already/,
  );
  game.place(state, host.id, "pass", 500);
  state.rolling = true;
  game.finishRoll(state, [3, 4]);
  assert.equal(host.bank, 1500);
  game.place(state, host.id, "pass", 1500);
  assert.equal(host.bank, 0);
});

test("host pricing, finish option, and markups apply to the correct transactions", () => {
  const rules = {
    sipValue: 650,
    shotValue: 1800,
    finishValue: 3000,
    finishEnabled: true,
    offerMarkup: 20,
  };
  const { state, host, guest, observer } = table(rules);
  assert.throws(() => requestCredit(state, host, "finish", 2), /whole number/);
  const topUp = requestCredit(state, host, "finish", 1);
  game.respondToDrink(state, guest.id, topUp, "accept");
  const shot = requestCredit(state, host, "shot", 1);
  game.respondToDrink(state, guest.id, shot, "accept");
  assert.equal(host.bank, 4800);
  const offer = (unit, quantity) => {
    game.requestDrink(state, host.id, {
      kind: "offer",
      unit,
      quantity,
      to: guest.id,
    });
    return state.drinkRequests.at(-1).id;
  };
  assert.equal(game.net(host), 0);
  assert.throws(() => offer("finish", 3), /whole number/);
  assert.throws(() => offer("shot", 3), /available chips/);
  const assigned = offer("sip", 1);
  assert.equal(state.drinkRequests[0].amount, 780);
  assert.equal(host.bank, 4020);
  assert.throws(
    () => game.respondToDrink(state, observer.id, assigned, "complete"),
    /Only the assigned player/,
  );
  for (const response of ["accept", "decline", "cancel"]) {
    assert.throws(
      () => game.respondToDrink(state, guest.id, assigned, response),
      /must be completed/,
    );
  }
  assert.throws(
    () => game.respondToDrink(state, host.id, assigned, "cancel"),
    /Only the assigned player/,
  );
  assert.throws(() => offer("sip", 1), /still open/);
  game.respondToDrink(state, guest.id, assigned, "complete");
  assert.equal(host.bank, 4020);

  const finish = offer("finish", 1);
  assert.equal(state.drinkRequests[0].amount, 3600);
  assert.equal(host.bank, 420);
  game.setDrinkingRules(state, host.id, { ...rules, finishEnabled: false });
  assert.throws(() => requestCredit(state, guest, "finish", 1), /off/);
  game.changeConnection(state, host.id, false);
  game.respondToDrink(state, guest.id, finish, "complete");
  game.changeConnection(state, host.id, true);
  assert.equal(host.bank, 420);
  assert.equal(guest.bank, 0);
  assert.throws(() => offer("sip", 1), /available chips/);
  assert.equal(host.bank, 420);
  assert.equal(state.drinkRequests.length, 0);
});

test("assignment prices escalate for everyone, one drink type and recipient at a time", () => {
  const { state, host, guest, observer } = table();
  const rules = state.config.drinkingRules;
  const price = (unit, recipient = guest) =>
    drinkOfferCost(rules, unit, 1, recipient);
  for (const sender of [host, observer])
    game.adjustBankroll(state, host.id, sender.id, 100000);
  assert.equal(rules.offerEscalationEnabled, true);
  assert.equal(price("shot"), 12500);
  game.requestDrink(state, host.id, {
    kind: "offer",
    unit: "shot",
    quantity: 2,
    to: guest.id,
    quotedCost: 37500,
  });
  assert.equal(host.bank, 62500);
  assert.equal(state.drinkRequests[0].amount, 37500);
  assert.equal(price("shot"), 50000);
  assert.equal(price("sip"), 625);
  assert.equal(price("shot", observer), 12500);
  assert.equal(drinkOfferLimit(rules, "shot", 149999, guest), 1);

  const send = (amount) =>
    game.requestDrink(state, observer.id, {
      kind: "offer",
      unit: "shot",
      quantity: 1,
      to: guest.id,
      quotedCost: amount,
    });
  assert.throws(() => send(12500), /price changed/);
  assert.throws(() => send(null), /price changed/);
  assert.equal(observer.bank, 100000);
  send(50000);
  assert.equal(observer.bank, 50000);
  game.respondToDrink(state, guest.id, state.drinkRequests[0].id, "complete");
  assert.equal(price("shot"), 100000);

  const unrelated = requestCredit(state, guest, "sip", 1);
  game.respondToDrink(state, host.id, unrelated, "accept");
  assert.equal(price("shot"), 100000);
  const declined = requestCredit(state, guest, "shot", 1);
  assert.equal(price("shot"), 100000);
  game.respondToDrink(state, host.id, declined, "decline");
  assert.equal(price("shot"), 100000);
  game.adjustBankroll(state, host.id, guest.id, 10000);
  assert.equal(price("shot"), 100000);

  const saved = captureRoomSave(state, new Map([["test", host.id]]), []);
  const resumed = readRoomSave(JSON.stringify(saved)).state;
  assert.equal(price("shot", resumed.players[1]), 100000);

  const verified = requestCredit(state, guest, "shot", 1);
  game.respondToDrink(state, observer.id, verified, "accept");
  assert.equal(price("shot"), 12500);
  assert.equal(guest.buyIn, 10500);
});

test("the host can change the escalator and turn it off between rolls", () => {
  const { state, host, guest } = table();
  game.adjustBankroll(state, host.id, host.id, 10000);
  const send = () => {
    game.requestDrink(state, host.id, {
      kind: "offer",
      unit: "sip",
      quantity: 2,
      to: guest.id,
    });
    const { id, amount } = state.drinkRequests[0];
    game.respondToDrink(state, guest.id, id, "complete");
    return amount;
  };
  assert.throws(
    () => game.setDrinkingRules(state, guest.id, DEFAULT_DRINKING_RULES),
    /table host/,
  );
  assert.throws(
    () =>
      game.setDrinkingRules(state, host.id, {
        ...DEFAULT_DRINKING_RULES,
        offerEscalationMultiplier: 100,
      }),
    /escalation multiplier/,
  );
  game.setDrinkingRules(state, host.id, {
    ...DEFAULT_DRINKING_RULES,
    offerEscalationMultiplier: 150,
  });
  assert.equal(send(), 1563); // 625 + round(625 × 1.5)
  game.setDrinkingRules(state, host.id, {
    ...state.config.drinkingRules,
    offerEscalationEnabled: false,
  });
  assert.equal(send(), 1250);
  assert.equal(guest.drinkOfferCounts.sip, 2);
  assert.equal(
    drinkOfferCost(
      DEFAULT_DRINKING_RULES,
      "sip",
      Number.MAX_SAFE_INTEGER,
      guest,
    ),
    null,
  );
});

test("automatic top-ups reset escalation for humans and bots", () => {
  const { state, host, guest } = table();
  const bot = game.addBot(state, host.id, { name: "Dealer bot" });
  const rules = state.config.drinkingRules;
  game.adjustBankroll(state, host.id, host.id, 5000);
  for (const recipient of [bot, guest]) {
    game.requestDrink(state, host.id, {
      kind: "offer",
      unit: "sip",
      quantity: 1,
      to: recipient.id,
    });
    assert.equal(drinkOfferCost(rules, "sip", 1, recipient), 1250);
  }
  game.simulateBotDrink(state, bot.id, "sip", 1);
  game.requestDrink(state, guest.id, {
    kind: "credit",
    unit: "sip",
    quantity: 1,
  });
  assert.equal(drinkOfferCost(rules, "sip", 1, bot), 625);
  assert.equal(drinkOfferCost(rules, "sip", 1, guest), 625);
});

test("switching a lobby to Drinking Mode keeps bot seats with zero starting chips", () => {
  const state = game.createState("DRINKS");
  const host = game.join(state, "Host");
  const bot = game.addBot(state, host.id, { name: "Dealer bot" });
  const guest = game.join(state, "Guest");
  assert.equal(bot.bank, state.config.startingBank);
  game.rotateShooter(state);
  assert.equal(state.shooterId, bot.id);

  game.configure(state, host.id, {
    drinkingMode: true,
    minBet: state.config.startingBank + 100,
  });
  assert.deepEqual(
    state.players.map(({ id }) => id),
    [host.id, bot.id, guest.id],
  );
  assert.equal(state.adminId, host.id);
  assert.equal(state.shooterId, bot.id);
  assert.equal(state.botRollAt, null);
  assert.equal(state.config.minBet, 100100);
  assert.equal(game.addBot(state, host.id, { name: "Second bot" }).bank, 0);
  game.start(state, host.id);
  assert(state.players.every((player) => player.bank === 0));
});

test("bots drink for chips, approve top-ups, and complete assignments immediately", () => {
  const { state, host, guest } = table();
  const bot = game.addBot(state, host.id, {
    name: "Ruby",
    personality: "social",
  });
  assert.throws(() => requestCredit(state, bot, "sip", 1), /simulated/);
  assert.throws(
    () => game.simulateBotDrink(state, host.id, "sip", 1),
    /Only bots/,
  );
  assert.throws(() => game.reup(state, bot.id), /verified chips/);
  game.simulateBotDrink(state, bot.id, "sip", 2);
  assert.deepEqual([bot.bank, bot.buyIn, bot.botDrinkLoad], [1000, 1000, 2]);
  const send = (player, to) => {
    game.requestDrink(state, player.id, {
      kind: "offer",
      unit: "sip",
      quantity: 1,
      to: to.id,
    });
  };
  send(bot, guest);
  const fromBot = state.drinkRequests.at(-1).id;
  assert.equal(bot.bank, 375);
  assert.equal(guest.bank, 0);
  game.respondToDrink(state, guest.id, fromBot, "complete");
  game.requestDrink(state, host.id, {
    kind: "credit",
    unit: "sip",
    quantity: 2,
  });
  assert.deepEqual([host.bank, host.buyIn, game.net(host)], [1000, 1000, 0]);
  assert.match(state.log[0].text, /Ruby automatically approved/);
  send(host, bot);
  assert.equal(host.bank, 375);
  assert.equal(bot.botDrinkLoad, 3);
  assert.equal(bot.buyIn, 1000);
  assert.equal(bot.bank, 375);
  assert.equal(state.drinkRequests.length, 0);
  assert.deepEqual(
    state.drinkLedger.entries.map(
      ({ kind, from, to, unit, quantity, amount, resolution }) => [
        kind,
        from,
        to,
        unit,
        quantity,
        amount,
        resolution.status,
        resolution.method,
        resolution.by,
      ],
    ),
    [
      [
        "credit",
        bot.id,
        null,
        "sip",
        2,
        1000,
        "completed",
        "bot-simulated",
        bot.id,
      ],
      [
        "offer",
        bot.id,
        guest.id,
        "sip",
        1,
        625,
        "completed",
        "recipient-confirmed",
        guest.id,
      ],
      [
        "credit",
        host.id,
        null,
        "sip",
        2,
        1000,
        "completed",
        "bot-verified",
        bot.id,
      ],
      [
        "offer",
        host.id,
        bot.id,
        "sip",
        1,
        625,
        "completed",
        "bot-simulated",
        bot.id,
      ],
    ],
  );
});

test("the drink ledger retains canceled and declined requests beyond the activity feed", () => {
  const { state, host, guest, observer } = table();
  game.adjustBankroll(state, host.id, host.id, 10000);
  function assignDrink(to) {
    game.requestDrink(state, host.id, {
      kind: "offer",
      unit: "sip",
      quantity: 2,
      to,
    });
  }
  const declined = requestCredit(state, host, "shot", 2);
  game.respondToDrink(state, guest.id, declined, "decline");
  const withdrawn = requestCredit(state, host, "shot", 1);
  game.respondToDrink(state, host.id, withdrawn, "cancel");
  assignDrink(guest.id);
  game.leave(state, guest.id);
  assignDrink(observer.id);
  for (let n = 0; n < 50; n++)
    game.adjustBankroll(state, host.id, host.id, 100);
  assert(!state.log.some(({ type }) => type === "drink-offer"));
  game.end(state, host.id);
  assert.equal(state.drinkRequests.length, 0);
  assert.deepEqual(
    state.drinkLedger.entries.map(({ resolution }) => [
      resolution.status,
      resolution.method,
      resolution.by,
    ]),
    [
      ["declined", "peer-declined", guest.id],
      ["canceled", "sender-canceled", host.id],
      ["canceled", "player-left", guest.id],
      ["canceled", "table-ended", host.id],
    ],
  );
});

test("the shared room takes the requester and prices from authoritative state", () => {
  const hub = new RoomHub("DRINKS");
  const inbox = { host: [], guest: [] };
  for (const id of Object.keys(inbox)) {
    hub.connect(id, (message) => inbox[id].push(message));
    hub.receive(id, { type: "join", code: "DRINKS", name: id });
  }
  hub.receive("host", { type: "start", config: { drinkingMode: true } });
  const [host, guest] = hub.state.players;
  hub.receive("host", {
    type: "drink-request",
    kind: "credit",
    unit: "sip",
    quantity: 1,
    amount: 100000,
    from: guest.id,
  });
  const request = hub.state.drinkRequests[0];
  assert.equal(request.amount, 500);
  assert.equal(request.from, host.id);
  assert(!Object.hasOwn(inbox.guest.at(-1).state, "drinkLedger"));
  const watcher = [];
  hub.connect("watcher", (message) => watcher.push(message));
  assert(!Object.hasOwn(watcher[0].state, "drinkLedger"));
  const nextRules = { ...DEFAULT_DRINKING_RULES, sipValue: 600 };
  hub.receive("guest", { type: "drinking-rules", rules: nextRules });
  assert.match(inbox.guest.at(-1).message, /table host/);
  assert.equal(hub.state.config.drinkingRules.sipValue, 500);
  hub.receive("host", {
    type: "drinking-rules",
    rules: { ...nextRules, shotValue: null },
  });
  assert.match(inbox.host.at(-1).message, /enter drink values/i);
  hub.state.rolling = true;
  hub.receive("host", { type: "drinking-rules", rules: nextRules });
  assert.match(inbox.host.at(-1).message, /dice to land/);
  assert.equal(hub.state.config.drinkingRules.sipValue, 500);
  hub.state.rolling = false;
  hub.receive("host", { type: "drinking-rules", rules: nextRules });
  assert.deepEqual(inbox.guest.at(-1).state.config.drinkingRules, nextRules);
  assert.equal(hub.state.drinkRequests[0].amount, 500);
  hub.receive("host", {
    type: "drink-response",
    requestId: request.id,
    response: "accept",
    playerId: guest.id,
  });
  assert.match(inbox.host.at(-1).message, /another player/i);
  assert.equal(host.bank, 0);
  hub.receive("guest", {
    type: "drink-response",
    requestId: request.id,
    response: "accept",
  });
  assert.equal(host.bank, 500);
  requestCredit(hub.state, host, "sip", 1);
  assert.equal(hub.state.drinkRequests[0].amount, 600);
  hub.receive("host", { type: "end" });
  hub.receive("host", {
    type: "drinking-rules",
    rules: DEFAULT_DRINKING_RULES,
  });
  assert.match(inbox.host.at(-1).message, /session has ended/);
  assert.deepEqual(hub.state.config.drinkingRules, nextRules);
  hub.close();
});

test("one human can log top-ups and send a drink without waiting for the bot's turn", (t) => {
  const hub = new RoomHub("BOTAUT");
  t.after(() => hub.close());
  const messages = [];
  hub.connect("host", (message) => messages.push(message));
  const send = (type, fields = {}) => hub.receive("host", { type, ...fields });
  send("join", { code: "BOTAUT", name: "Alice" });
  send("start", { config: { drinkingMode: true } });
  const [host] = hub.state.players;
  const topUp = { kind: "credit", unit: "sip", quantity: 2 };
  send("drink-request", topUp);
  assert.match(messages.at(-1).message, /Another connected player/);
  send("add-bot", { name: "Ruby" });
  const [, bot] = hub.state.players;

  send("drink-request", { ...topUp, amount: 100000, from: bot.id });
  assert.equal(host.bank, 1000);
  assert.equal(messages.at(-1).state.players[0].bank, 1000);
  assert.equal(hub.state.drinkRequests.length, 0);
  send("drink-request", {
    kind: "offer",
    unit: "sip",
    quantity: 1,
    to: bot.id,
  });
  assert.equal(bot.botDrinkLoad, 1);
  assert.equal(host.bank, 375);
  assert.equal(hub.state.drinkRequests.length, 0);
  send("remove-bot", { playerId: bot.id });
  send("drink-request", topUp);
  assert.match(messages.at(-1).message, /Another connected player/);
  assert.equal(host.bank, 375);
});

test("a pending top-up auto-approves once when a bot joins and the dice are down", (t) => {
  const hub = new RoomHub("BOTAUT");
  t.after(() => hub.close());
  for (const id of ["host", "guest"]) {
    hub.connect(id, () => {});
    hub.receive(id, { type: "join", code: "BOTAUT", name: id });
  }
  const send = (type, fields = {}) => hub.receive("host", { type, ...fields });
  send("start", { config: { drinkingMode: true } });
  send("drink-request", { kind: "credit", unit: "shot", quantity: 1 });
  assert.equal(hub.state.drinkRequests.length, 1);
  hub.state.rolling = true;
  send("add-bot", { name: "Ruby" });
  assert.equal(hub.state.drinkRequests.length, 1);
  assert.equal(hub.state.players[0].bank, 0);
  game.finishRoll(hub.state, [3, 3]);
  hub.broadcast();
  hub.broadcast();
  assert.equal(hub.state.drinkRequests.length, 0);
  assert.equal(hub.state.players[0].bank, DEFAULT_DRINKING_RULES.shotValue);
  assert.equal(hub.state.drinkLedger.entries.length, 1);
  const [entry] = hub.state.drinkLedger.entries;
  assert.equal(entry.roll, 0);
  assert.equal(entry.resolution.roll, 1);
  assert.equal(entry.resolution.method, "bot-verified");
});
