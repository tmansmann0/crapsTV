import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import test from "node:test";
import { fileSessionArchive } from "../server/session-archive-file.js";
import { RoomHub } from "../src/hub.js";
import { captureSessionArchive } from "../src/session-archive.js";
import { sessionRecap } from "../src/session-recap.js";

const timers = { setTimeout: () => null, clearTimeout: () => {} };

function client(hub, id, localDisplay = false) {
  const messages = [];
  hub.connect(id, (message) => messages.push(message), { localDisplay });
  return {
    messages,
    send: (type, payload = {}) => hub.receive(id, { type, ...payload }),
  };
}

test("sessions checkpoint on play without Save and close and remain available on the host device", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "crapstv-archives-"));
  t.after(() => rmSync(directory, { force: true, recursive: true }));
  const store = fileSessionArchive(directory);
  const hub = new RoomHub("TABLE2", { timers, archiveStore: store });
  const host = client(hub, "host");
  const guest = client(hub, "guest");
  host.send("join", { code: "TABLE2", name: "Host" });
  guest.send("join", { code: "TABLE2", name: "Guest" });
  assert.deepEqual(store.list(), []);
  host.send("start", { config: { drinkingMode: true } });
  assert.equal(store.list().length, 1);
  const id = store.list()[0].id;
  host.send("drink-request", { kind: "credit", unit: "shot", quantity: 1 });
  const pending = store.read(id).state.drinkRequests[0];
  guest.send("drink-response", { requestId: pending.id, response: "accept" });
  const afterCredit = store.read(id);
  assert.equal(
    afterCredit.state.drinkLedger.entries[0].resolution.method,
    "peer-verified",
  );
  assert.equal(afterCredit.state.players[0].bank, 10000);
  assert(!Object.hasOwn(afterCredit, "tokens"));
  assert(
    !JSON.stringify(afterCredit).includes(
      host.messages.find((m) => m.type === "welcome").token,
    ),
  );

  guest.send("session-archive", { sessionId: id });
  assert.equal(guest.messages.at(-1).type, "session-history-error");
  host.send("session-archive", { sessionId: id });
  assert.equal(host.messages.at(-1).type, "session-archive");
  hub.close();

  const replacement = new RoomHub("TABLE3", {
    timers,
    archiveStore: fileSessionArchive(directory),
  });
  t.after(() => replacement.close());
  const display = client(replacement, "loopback", true);
  display.send("session-history");
  await setImmediate();
  assert.deepEqual(display.messages.at(-1).sessions, [afterCredit.summary]);
  display.send("session-archive", { sessionId: id });
  await setImmediate();
  assert.deepEqual(display.messages.at(-1).archive, afterCredit);

  const newHost = client(replacement, "new");
  newHost.send("join", { code: "TABLE3", name: "New host" });
  newHost.send("session-archive", { sessionId: id });
  assert.equal(newHost.messages.at(-1).type, "session-history-error");
  newHost.send("start");
  newHost.send("end");
  newHost.send("reset");
  assert.equal(store.list().length, 2);
  assert(store.list().find((entry) => entry.code === "TABLE3").endedAt);
});

test("recap counts the retained ledger by type and attributes chips to actual shooters", () => {
  const players = [
    { id: "a", name: "Ada", bets: [], bank: 2000, buyIn: 1000, history: [] },
    {
      id: "b",
      name: "Bert",
      bets: [],
      bank: 0,
      buyIn: 1000,
      history: [],
      left: true,
    },
  ];
  const state = {
    code: "TABLE2",
    createdAt: 10,
    config: { drinkingMode: true },
    players,
    rolls: [
      {
        index: 1,
        at: 29,
        total: 6,
        shooterId: "a",
        events: [{ playerId: "b", delta: 200 }],
      },
      {
        index: 2,
        at: 31,
        total: 7,
        shooterId: "b",
        events: [{ playerId: "a", delta: -100 }],
      },
    ],
    drinkLedger: {
      trackingStartedAt: 15,
      entries: [
        {
          kind: "offer",
          from: "b",
          to: "a",
          unit: "shot",
          quantity: 2,
          resolution: { status: "completed" },
        },
        {
          kind: "offer",
          from: "b",
          to: "a",
          unit: "sip",
          quantity: 3,
          resolution: null,
        },
        {
          kind: "credit",
          from: "a",
          unit: "sip",
          quantity: 4,
          resolution: { status: "completed" },
        },
        {
          kind: "credit",
          from: "a",
          unit: "sip",
          quantity: 20,
          resolution: { status: "declined" },
        },
      ],
    },
  };
  const recap = sessionRecap(captureSessionArchive(state));
  const [ada, bert] = recap.people;
  assert.deepEqual(ada.received, { sip: 3, shot: 2, finish: 0 });
  assert.equal(ada.confirmedTotal, 6);
  assert.deepEqual(ada.topSenders, [{ name: "Bert", amount: 5 }]);
  assert.equal(bert.left, true);
  assert.equal(recap.drinkHistoryPartial, true);
  assert.equal(ada.swing, 300);
  assert.deepEqual(ada.highlights, [
    { name: "Bert", amount: 200 },
    null,
    null,
    { name: "Bert", amount: 100 },
  ]);
});
