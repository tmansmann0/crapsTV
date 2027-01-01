import assert from "node:assert/strict";
import test from "node:test";
import { DesktopJukebox, youtubeTracks } from "../server/desktop-jukebox.js";
import { RoomHub } from "../src/hub.js";

const first = {
  id: "0A1B2C3D4E5",
  title: "First track",
  artist: "Artist",
  duration: 110,
};
const second = { ...first, id: "1B2C3D4E5F6", title: "Second track" };
const next = () => new Promise(setImmediate);

test("YouTube results admit bounded song metadata and ignore streams and playlists", () => {
  assert.deepEqual(
    youtubeTracks({
      entries: [
        { ...first, channel: first.artist },
        { ...second, id: "PL-too-long-for-a-video" },
        { ...second, duration: null },
        { ...second, live_status: "is_live" },
        { ...second, duration: 3600 },
        { ...first, channel: first.artist },
      ],
    }),
    [first],
  );
});

test("desktop jukebox protects transport controls, shares the queue and advances one player at a time", async (t) => {
  const played = [];
  const jukebox = new DesktopJukebox({
    search: async () => [first, second],
    play(track) {
      let finish;
      const done = new Promise((resolve) => {
        finish = resolve;
      });
      const playback = { track, finish, done, stopped: false, paused: false };
      played.push(playback);
      return {
        done,
        stop: () => {
          playback.stopped = true;
        },
        setPaused: (paused) => {
          playback.paused = paused;
        },
      };
    },
  });
  const hub = new RoomHub("MUSIC1", { jukebox });
  t.after(() => {
    played.forEach((playback) => playback.finish(null));
    return hub.close();
  });

  const inboxes = {};
  for (const id of ["host", "guest", "tv"]) {
    inboxes[id] = [];
    hub.connect(id, (message) => inboxes[id].push(message));
  }
  const last = (id, type) =>
    inboxes[id].findLast((message) => message.type === type);
  const send = (id, type, data = {}) => hub.receive(id, { type, ...data });
  send("tv", "jukebox-search", { query: "jazz" });
  assert.match(last("tv", "jukebox-error").message, /Join an open table/);
  send("host", "join", { name: "Host", code: "MUSIC1" });
  send("guest", "join", { name: "Guest", code: "MUSIC1" });
  const guest = hub.state.players.find((player) => player.name === "Guest");
  const initial = guest.bank;
  const details = last("host", "jukebox-state").jukebox;
  assert.equal(details.enabled, true);
  assert.equal(details.cost, 0);
  assert.equal(details.limit, 10);
  send("host", "jukebox-control", {
    action: "settings",
    settings: { cost: 500 },
  });
  send("host", "start");

  send("guest", "jukebox-control", { action: "mode", mode: "approval" });
  assert.match(last("guest", "jukebox-error").message, /Only the table host/);
  send("host", "jukebox-control", { action: "mode", mode: "approval" });
  send("guest", "jukebox-request", { trackId: first.id, cost: 500 });
  assert.match(last("guest", "jukebox-error").message, /Search again/);
  assert.equal(last("guest", "jukebox-queued"), undefined);

  send("guest", "jukebox-search", { query: "jazz" });
  await next();
  assert.deepEqual(last("guest", "jukebox-results").tracks, [first, second]);
  assert.equal(last("tv", "jukebox-results"), undefined);
  send("guest", "jukebox-request", { trackId: first.id, cost: 500 });
  send("guest", "jukebox-request", { trackId: second.id, cost: 500 });
  assert.equal(last("guest", "jukebox-queued").trackId, second.id);
  assert.equal(last("host", "jukebox-queued"), undefined);
  assert.equal(played.length, 0);
  assert.equal(guest.bank, initial - 1000);
  assert.equal(last("host", "jukebox-state").jukebox.queue[0].pending, true);
  assert.deepEqual(last("tv", "jukebox-state").jukebox.tv, {
    title: null,
    next: null,
    queued: 2,
    failed: false,
  });

  send("host", "jukebox-control", { action: "move-up", trackId: second.id });
  assert.deepEqual(
    last("host", "jukebox-state").jukebox.queue.map((track) => track.id),
    [second.id, first.id],
  );
  send("host", "jukebox-control", { action: "approve", trackId: second.id });
  send("host", "jukebox-control", { action: "approve", trackId: first.id });
  assert.equal(played.length, 1);
  assert.equal(
    last("host", "jukebox-state").jukebox.current.title,
    second.title,
  );
  assert.deepEqual(last("tv", "jukebox-state").jukebox, {
    playing: true,
    tv: { title: second.title, next: first.title, queued: 1, failed: false },
  });
  send("guest", "jukebox-control", { action: "pause" });
  assert.match(last("guest", "jukebox-error").message, /Only the table host/);
  assert.equal(played[0].paused, false);
  send("host", "jukebox-control", { action: "pause" });
  await next();
  assert.equal(played[0].paused, true);
  assert.equal(last("guest", "jukebox-state").jukebox.paused, true);
  assert.equal(last("tv", "jukebox-state").jukebox.playing, false);
  assert.equal(last("host", "jukebox-state").jukebox.current.id, second.id);
  assert.equal(played.length, 1);
  send("host", "jukebox-control", { action: "play" });
  await next();
  assert.equal(played[0].paused, false);
  assert.equal(last("tv", "jukebox-state").jukebox.playing, true);
  assert.equal(played.length, 1);

  send("host", "jukebox-control", { action: "skip" });
  assert.equal(played[0].stopped, true);
  assert.equal(played.length, 1);
  played[0].finish("mpv exited");
  await next();
  assert.equal(played.length, 2);
  assert.equal(
    last("guest", "jukebox-state").jukebox.current.title,
    first.title,
  );

  played[1].finish("The video is unavailable.");
  await next();
  assert.match(
    last("guest", "jukebox-state").jukebox.notice,
    /First track was skipped/,
  );
  assert.equal(guest.bank, initial - 500);
  assert.deepEqual(last("tv", "jukebox-state").jukebox, {
    playing: false,
    tv: { title: null, next: null, queued: 0, failed: true },
  });
});

test("clearing a room aborts an unfinished lookup and reports no stale results", async () => {
  let cancel;
  let finish;
  const jukebox = new DesktopJukebox({
    search(query, signal) {
      cancel = signal;
      return new Promise((resolve) => {
        finish = resolve;
      });
    },
  });
  jukebox.control({ action: "settings", settings: { enabled: true } });
  const pending = jukebox.search({ id: "player" }, "jazz", () => true);
  jukebox.reset();
  assert.equal(cancel.aborted, true);
  finish([first]);
  assert.equal(await pending, null);
  jukebox.control({ action: "settings", settings: { enabled: true } });
  assert.throws(
    () => jukebox.request({ id: "player" }, first.id, false),
    /Search again/,
  );
});

test("price and queue limits apply to new requests and saved tables refund queued chips once", async (t) => {
  const jukebox = new DesktopJukebox({ search: async () => [first, second] });
  let saved;
  let fail = true;
  const hub = new RoomHub("MUSIC2", {
    jukebox,
    saveStore: {
      write(save) {
        if (fail) throw Error("Storage unavailable");
        saved = save;
      },
    },
  });
  t.after(() => hub.close());
  const messages = [];
  const send = (id, type, values = {}) => hub.receive(id, { type, ...values });
  for (const id of ["Host", "Guest"]) {
    hub.connect(id, (message) => messages.push(message));
    send(id, "join", { name: id, code: "MUSIC2" });
  }
  const change = (settings) =>
    send("Host", "jukebox-control", { action: "settings", settings });
  change({ enabled: true, mode: "approval", cost: 700, limit: 1 });
  send("Host", "start");
  send("Guest", "jukebox-search", { query: "jazz" });
  await next();
  const player = () => hub.state.players.find((p) => p.name === "Guest");
  const initial = player().bank;
  const request = (track, cost) =>
    send("Guest", "jukebox-request", { trackId: track.id, cost });

  request(first, 500);
  assert.match(messages.at(-1).message, /song price changed/);
  request(first, 700);
  request(second, 700);
  assert.match(messages.at(-1).message, /request limit/);
  assert.equal(player().bank, initial - 700);

  change({ cost: 900 });
  send("Host", "save-session");
  assert.match(messages.at(-1).message, /could not be saved/);
  assert.equal(jukebox.queue.length, 1);
  assert.equal(player().bank, initial - 700);
  fail = false;
  send("Host", "save-session");
  assert.equal(jukebox.queue.length, 0);
  assert.equal(player().bank, initial);
  assert.equal(saved.state.jukeboxSettings.cost, 900);
  assert.equal(saved.state.jukeboxSettings.limit, 1);
});

test("a failed audio-only request tries the same song on the local TV before advancing", async (t) => {
  const native = [];
  const jukebox = new DesktopJukebox(
    {
      search: async () => [first, second],
      play(track) {
        let end;
        const done = new Promise((resolve) => {
          end = resolve;
        });
        native.push({ id: track.id, end });
        return { done, stop: () => end(null) };
      },
    },
    { enabled: true },
  );
  jukebox.control({ action: "settings", settings: { cost: 500 } });
  const hub = new RoomHub("MUSIC3", { jukebox });
  t.after(() => hub.close());
  const messages = new Map();
  for (const id of ["host", "untrusted", "tv"]) {
    messages.set(id, []);
    hub.connect(id, (message) => messages.get(id).push(message), {
      localDisplay: id === "tv",
    });
  }
  const send = (id, type, data = {}) => hub.receive(id, { type, ...data });
  const music = (id) =>
    messages.get(id).findLast((message) => message.type === "jukebox-state")
      .jukebox;
  send("untrusted", "jukebox-display", { ready: true });
  send("tv", "jukebox-display", { ready: true });
  send("host", "join", { name: "Host", code: "MUSIC3" });
  send("host", "start");
  send("host", "jukebox-search", { query: "songs" });
  await next();
  const player = hub.state.players[0];
  const initial = player.bank;
  for (const track of [first, second])
    send("host", "jukebox-request", { trackId: track.id, cost: 500 });
  assert.equal(native.length, 1);
  assert.equal(music("tv").video, undefined);
  native[0].end("Audio stream unavailable.");
  await next();
  const firstVideo = music("tv").video;
  assert.equal(firstVideo.id, first.id);
  assert.equal(firstVideo.volume, 35);
  assert.equal(music("host").current.id, first.id);
  assert.equal(music("host").video, undefined);
  assert.equal(music("untrusted").video, undefined);
  assert.equal(player.bank, initial - 1000);
  send("untrusted", "jukebox-video", {
    attempt: firstVideo.attempt,
    status: "ended",
  });
  send("tv", "jukebox-video", { attempt: "stale", status: "ended" });
  await next();
  assert.equal(native.length, 1);
  send("tv", "jukebox-video", {
    attempt: firstVideo.attempt,
    status: "playing",
  });
  send("host", "jukebox-control", { action: "pause" });
  await next();
  assert.deepEqual(music("tv").video, { ...firstVideo, paused: true });
  assert.equal(music("tv").playing, false);
  assert.equal(music("host").current.id, first.id);
  send("host", "jukebox-control", { action: "play" });
  await next();
  assert.deepEqual(music("tv").video, firstVideo);
  assert.equal(music("tv").playing, true);
  send("host", "jukebox-control", { action: "pause" });
  await next();
  send("tv", "jukebox-video", { attempt: firstVideo.attempt, status: "ended" });
  await next();
  assert.equal(native.length, 1);
  assert.equal(music("host").paused, true);
  assert.deepEqual(
    music("host").queue.map((track) => track.id),
    [second.id],
  );
  send("host", "jukebox-control", { action: "play" });
  await next();
  assert.deepEqual(
    native.map(({ id }) => id),
    [first.id, second.id],
  );
  assert.equal(music("tv").video, undefined);
  native[1].end("Audio stream unavailable.");
  await next();
  const secondVideo = music("tv").video;
  assert.equal(secondVideo.id, second.id);
  send("tv", "jukebox-video", {
    attempt: secondVideo.attempt,
    status: "error",
  });
  await next();
  assert.equal(player.bank, initial - 500);
  assert.equal(music("host").current, null);
  assert.match(music("host").notice, /Second track was skipped/);
});

async function preloadFixture(t) {
  const third = { ...first, id: "2C3D4E5F6G7", title: "Third track" };
  const launches = [];
  function launch(track, paused) {
    let finish;
    const done = new Promise((resolve) => {
      finish = resolve;
    });
    const playback = {
      track,
      paused,
      done,
      finish,
      stop() {
        playback.stopped = true;
        finish(null);
      },
      async setPaused(value) {
        if (playback.promotionError) throw Error("IPC unavailable");
        playback.paused = value;
      },
    };
    launches.push(playback);
    return playback;
  }
  const jukebox = new DesktopJukebox(
    {
      search: async () => [first, second, third],
      play: (track) => launch(track, false),
      preload: (track) => launch(track, true),
    },
    { enabled: true },
  );
  t.after(() => jukebox.close());
  const player = { id: "player", name: "Player" };
  await jukebox.search(player, "songs", () => true);
  const request = (track, isHost = true) =>
    jukebox.request(player, track.id, isHost, 0);
  return { jukebox, launches, request, third };
}

test("only the next approved song is buffered and the same player resumes at the handoff", async (t) => {
  const { jukebox, launches, request, third } = await preloadFixture(t);
  jukebox.control({ action: "mode", mode: "approval" });
  request(first);
  request(second, false);
  assert.equal(launches.length, 1);
  request(third);
  assert.equal(launches[1].track.id, third.id);
  assert.equal(launches[1].paused, true);

  jukebox.control({ action: "approve", trackId: second.id });
  assert.equal(launches[1].stopped, true);
  assert.equal(launches[2].track.id, second.id);
  assert.equal(launches[2].paused, true);

  jukebox.control({ action: "move-up", trackId: third.id });
  assert.equal(launches[2].stopped, true);
  assert.equal(launches[3].track.id, third.id);
  assert.equal(launches[3].paused, true);
  assert.equal(jukebox.current.id, first.id);
  launches[0].finish(null);
  await next();

  assert.equal(jukebox.current.id, third.id);
  assert.equal(launches[3].paused, false);
  assert.equal(launches[4].track.id, second.id);
  assert.equal(launches[4].paused, true);
  assert.equal(launches.length, 5);
  jukebox.control({ action: "clear" });
  await next();
  assert.equal(launches[3].stopped, true);
  assert.equal(launches[4].stopped, true);
  assert.equal(jukebox.current, null);
});

test("a failed speculative load or promotion is retried once through ordinary playback", async (t) => {
  const { jukebox, launches, request, third } = await preloadFixture(t);
  request(first);
  request(second);
  request(third);
  launches[1].finish("Could not buffer");
  await next();
  assert.equal(jukebox.notice, null);
  assert.equal(jukebox.queue.length, 2);
  launches[0].finish(null);
  await next();
  assert.equal(launches[2].track.id, second.id);
  assert.equal(launches[2].paused, false);
  assert.equal(launches[3].track.id, third.id);
  launches[3].promotionError = true;
  launches[2].finish(null);
  await next();
  assert.equal(launches[3].stopped, true);
  assert.equal(launches[4].track.id, third.id);
  assert.equal(launches[4].paused, false);
  assert.equal(jukebox.notice, null);
  assert.equal(launches.length, 5);
});

test("default music requests are free and capped per player, and saves keep custom settings", async (t) => {
  const tracks = Array.from({ length: 12 }, (_, index) => ({
    ...first,
    id: String(index).padStart(11, "0"),
  }));
  const jukebox = new DesktopJukebox({
    search: async () => tracks,
    play() {
      let stop;
      const done = new Promise((resolve) => {
        stop = resolve;
      });
      return { done, stop };
    },
  });
  t.after(() => jukebox.close());
  const guest = { id: "guest", name: "Guest" };
  const other = { id: "other", name: "Other" };
  const charges = [];
  jukebox.onBalance = (...args) => charges.push(args);
  await jukebox.search(guest, "fixture", () => true);
  for (const track of tracks.slice(0, 11))
    jukebox.request(guest, track.id, false, 0);
  assert.equal(jukebox.current.id, tracks[0].id);
  assert.equal(jukebox.queue.length, 10);
  assert.throws(
    () => jukebox.request(guest, tracks[11].id, false, 0),
    /request limit/,
  );
  await jukebox.search(other, "fixture", () => true);
  jukebox.request(other, tracks[11].id, false, 0);
  assert.deepEqual(charges, []);

  const savedSettings = {
    enabled: false,
    cost: 500,
    limit: 3,
    mode: "approval",
  };
  const restoredJukebox = new DesktopJukebox({});
  const restored = new RoomHub("MUSIC5", {
    jukebox: restoredJukebox,
    restored: {
      state: { ...new RoomHub("MUSIC5").state, jukeboxSettings: savedSettings },
      completedBots: [],
    },
  });
  t.after(() => restored.close());
  assert.deepEqual(restoredJukebox.settings, savedSettings);
});
