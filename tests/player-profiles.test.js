import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { once } from "node:events";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { PlayerProfiles } from "../server/player-profiles.js";
import { DesktopJukebox } from "../server/desktop-jukebox.js";
import { RoomHub } from "../src/hub.js";
import { readRoomSave } from "../src/room-save.js";

const code = "LIBR32";
const first = {
  id: "1B2C3D4E5F6",
  title: "First",
  artist: "Band",
  duration: 180,
};
const second = { ...first, id: "0A1B2C3D4E5", title: "Second" };

function storePath(t) {
  const dir = mkdtempSync(path.join(tmpdir(), "crapstv-profiles-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, "profiles.json");
}

function client(hub, id, profileSession) {
  const responses = [];
  hub.connect(id, (message) => responses.push(message), { profileSession });
  return {
    send: (type, data) => hub.receive(id, { type, ...data }),
    last: (type) => responses.findLast((message) => message.type === type),
  };
}

test("remembered HTTP sessions survive restart and the PIN is never stored in plaintext", async (t) => {
  const file = storePath(t);
  const profiles = new PlayerProfiles(file);
  const server = createServer((req, res) => profiles.handle(req, res));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const endpoint = `http://127.0.0.1:${server.address().port}/api/player-profile`;
  const post = (body, headers = {}) =>
    fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    });

  let response = await post({
    action: "create",
    name: "Alex",
    pin: "05172380",
  });
  assert.equal(response.status, 200);
  const cookieHeader = response.headers.get("set-cookie");
  assert.match(cookieHeader, /HttpOnly/);
  assert.match(cookieHeader, /SameSite=Strict/);
  assert.match(cookieHeader, /Max-Age=/);
  assert.doesNotMatch(readFileSync(file, "utf8"), /"05172380"/);
  const cookie = cookieHeader.split(";")[0];
  const stored = new PlayerProfiles(file);
  const hash = stored.session({ headers: { cookie } });
  assert.equal(stored.resolve(hash).name, "Alex");

  response = await post({ action: "sign-in", name: "alex", pin: "05172381" });
  assert.equal(response.status, 400);
  response = await post(
    { action: "sign-in", name: "Alex", pin: "05172380" },
    { Origin: "https://example.test" },
  );
  assert.equal(response.status, 403);
  response = await post({
    action: "sign-in",
    name: "alex",
    pin: "05172380",
    remember: false,
  });
  assert.equal(response.status, 200);
  assert.doesNotMatch(response.headers.get("set-cookie"), /Max-Age=/);
  response = await post({ action: "sign-out" }, { Cookie: cookie });
  assert.equal(response.status, 200);
  assert.match(response.headers.get("set-cookie"), /Max-Age=0/);
  assert.equal(new PlayerProfiles(file).resolve(hash), null);
});

test("a profile recovers a saved seat by PIN without giving guests access to that seat", async (t) => {
  const file = storePath(t);
  const profiles = new PlayerProfiles(file);
  const token = await profiles.authenticate(
    { name: "Taylor", pin: "0123", create: true },
    "local",
  );
  const asSession = (store, raw) =>
    store.session({ headers: { cookie: `crapstv_profile=${raw}` } });
  let saved;
  const hub = new RoomHub(code, {
    profiles,
    saveStore: {
      write: (value) => {
        saved = value;
      },
    },
  });
  t.after(() => hub.close());
  const oldPhone = client(hub, "legacy-phone");
  oldPhone.send("join", { code, name: "Taylor" });
  const seat = oldPhone.last("welcome");
  oldPhone.send("save-session");

  const firstPhone = client(hub, "first", asSession(profiles, token));
  firstPhone.send("join", { code, token: seat.token });
  assert.equal(firstPhone.last("welcome").playerId, seat.playerId);
  assert.ok(oldPhone.last("profile-seat-required"));

  const restoredProfiles = new PlayerProfiles(file);
  const restored = new RoomHub(code, {
    profiles: restoredProfiles,
    restored: readRoomSave(JSON.stringify(saved)),
  });
  t.after(() => restored.close());
  const guest = client(restored, "guest");
  guest.send("join", { code, reclaim: true, token: seat.token });
  assert.equal(guest.last("welcome"), undefined);
  assert.ok(guest.last("profile-seat-required"));
  const newLogin = await restoredProfiles.authenticate(
    { name: "taylor", pin: "0123" },
    "second",
  );
  const secondPhone = client(
    restored,
    "second",
    asSession(restoredProfiles, newLogin),
  );
  secondPhone.send("join", { code });
  assert.equal(secondPhone.last("welcome").playerId, seat.playerId);
  assert.equal(restored.state.players.length, 1);
  assert.ok(restored.state.pausedAt);
});

test("profiles keep private saved and liked songs and queue an ordered playlist at the current price", async (t) => {
  const file = storePath(t);
  const profiles = new PlayerProfiles(file);
  const token = await profiles.authenticate(
    { name: "Casey", pin: "0972", create: true },
    "local",
  );
  const session = profiles.session({
    headers: { cookie: `crapstv_profile=${token}` },
  });
  const jukebox = new DesktopJukebox({ search: async () => [first, second] });
  const hub = new RoomHub(code, { profiles, jukebox });
  t.after(() => hub.close());
  const host = client(hub, "host");
  const player = client(hub, "player", session);
  host.send("join", { code, name: "Host" });
  player.send("join", { code });
  host.send("jukebox-control", {
    action: "settings",
    settings: { enabled: true, mode: "approval", cost: 500 },
  });
  host.send("start");
  player.send("jukebox-search", { query: "band" });
  await new Promise(setImmediate);
  player.send("jukebox-library", { action: "save", trackId: first.id });
  player.send("jukebox-library", { action: "like", trackId: second.id });
  player.send("jukebox-library", {
    action: "create-playlist",
    trackId: first.id,
    name: "Game night",
  });
  const playlistId =
    player.last("profile-state").profile.library.playlists[0].id;
  player.send("jukebox-library", {
    action: "add-to-playlist",
    trackId: second.id,
    playlistId,
  });

  const store = new PlayerProfiles(file);
  assert.deepEqual(store.resolve(session).library, {
    saved: [first],
    liked: [second],
    playlists: [
      { id: playlistId, name: "Game night", tracks: [first, second] },
    ],
  });
  assert.equal(host.last("profile-state").profile, null);
  const { bank } = hub.state.players[1];
  const queue = (cost, trackIds = [first.id, second.id]) =>
    player.send("jukebox-playlist", { playlistId, trackIds, cost });
  queue(600);
  assert.match(player.last("jukebox-error").message, /song price changed/);
  queue(500, [second.id, first.id]);
  assert.match(player.last("jukebox-error").message, /queue changed/);
  assert.equal(hub.state.players[1].bank, bank);
  assert.equal(jukebox.queue.length, 0);
  queue(500);
  assert.equal(player.last("jukebox-playlist-queued").count, 2);
  assert.deepEqual(
    jukebox.queue.map(({ id, pending }) => [id, pending]),
    [
      [first.id, true],
      [second.id, true],
    ],
  );
  assert.equal(hub.state.players[1].bank, bank - 1000);
  host.send("jukebox-control", { action: "clear" });
  assert.equal(hub.state.players[1].bank, bank);
});
