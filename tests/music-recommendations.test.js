import assert from "node:assert/strict";
import test from "node:test";
import { MusicRecommendations } from "../server/music-recommendations.js";
import { DesktopJukebox } from "../server/desktop-jukebox.js";
import { RoomHub } from "../src/hub.js";

const seed = {
  id: "0A1B2C3D4E5",
  title: "Harbor Band – First Track (Official Music Video)",
  artist: "HarborBandVEVO",
  duration: 150,
};
const seedMbid = "2b41c71f-58ab-4475-8d28-519870b7f922";
const nextMbid = "cf418b5d-3ee1-4d44-9db5-bd41bf86ec40";
const otherMbid = "38aaaa6b-f770-487d-9b5d-5fa4fc82c524";
const artistMbid = "5f5136ef-ac91-4dca-816a-1753d7a1ef8a";
const alternateMbid = "f606acdf-b7fe-4c81-81a2-b3cb699af957";
const linkedTrack = {
  id: "1B2C3D4E5F6",
  title: "Second Track",
  artist: "Other Band",
  duration: 188,
  musicbrainzId: nextMbid,
};
const next = () => new Promise(setImmediate);
const signal = () => new AbortController().signal;
const reply = (value) => Response.json(value);

function catalogEntry(title, artist, duration, url) {
  return {
    recording: {
      name: title,
      length: duration * 1000,
      url_rels: url ? [{ type: "free streaming", url }] : [],
    },
    artist: { name: artist, artists: [{ artist_mbid: artistMbid }] },
  };
}

test("linked recordings use the public ListenBrainz dataset and validated YouTube metadata", async () => {
  let calls = 0;
  const recommender = new MusicRecommendations(
    async (query) => {
      assert.equal(query, "River Band Third Track");
      return [
        {
          id: "2C3D4E5F6G7",
          title: "River Band - Third Track (Cover)",
          artist: "River Band",
          duration: 171,
        },
        {
          id: "3D4E5F6G7H8",
          title: "River Band - Third Track",
          artist: "Unofficial Uploader",
          duration: 171,
        },
        {
          id: "4E5F6G7H8I9",
          title: "River Band - Third Track [Official Audio]",
          artist: "River Band - Topic",
          duration: 171,
        },
      ];
    },
    {
      fetchJson: async (url, { headers }) => {
        calls++;
        assert.match(headers["User-Agent"], /CrapsTV/);
        assert.equal(headers.Authorization, undefined);
        switch (url.pathname) {
          case "/ws/2/url":
            assert.equal(
              url.searchParams.get("resource"),
              `https://www.youtube.com/watch?v=${seed.id}`,
            );
            assert.equal(url.searchParams.get("inc"), "recording-rels");
            return reply({ relations: [{ recording: { id: seedMbid } }] });
          case "/similar-recordings/json":
            assert.equal(url.hostname, "labs.api.listenbrainz.org");
            assert.equal(url.searchParams.get("recording_mbids"), seedMbid);
            assert.match(url.searchParams.get("algorithm"), /^session_based_/);
            return reply(
              [seedMbid, nextMbid, nextMbid, otherMbid].map(
                (recording_mbid) => ({ recording_mbid }),
              ),
            );
          case "/1/metadata/recording/":
            assert.equal(
              url.searchParams.get("recording_mbids"),
              `${nextMbid},${otherMbid}`,
            );
            return reply({
              [nextMbid]: catalogEntry(
                linkedTrack.title,
                linkedTrack.artist,
                linkedTrack.duration,
                "https://music.youtube.com/watch?v=" + linkedTrack.id,
              ),
              [otherMbid]: catalogEntry(
                "Third Track",
                "River Band",
                170,
                "https://fake.example/watch?v=9a8b7c6d5e4",
              ),
            });
          default:
            throw Error(`Unexpected request ${url}`);
        }
      },
    },
  );
  const result = await recommender.suggest(seed, signal());
  assert.deepEqual(result, {
    status: "matched",
    tracks: [
      linkedTrack,
      {
        id: "4E5F6G7H8I9",
        title: "Third Track",
        artist: "River Band",
        duration: 171,
        musicbrainzId: otherMbid,
      },
    ],
  });
  assert.deepEqual(await recommender.suggest(seed, signal()), result);
  assert.equal(calls, 3, "repeating a seed uses cached suggestions");
});

test("title fallback requires consistent artist and duration and refuses ambiguous takes", async () => {
  const recording = (id, length, overrides = {}) => ({
    id,
    title: "First Track",
    length,
    "artist-credit": [{ name: "Harbor Band" }],
    ...overrides,
  });
  const create = (recordings) =>
    new MusicRecommendations(() => [], {
      fetchJson: async (url) => {
        if (url.pathname === "/ws/2/url")
          return new Response(null, { status: 404 });
        assert.equal(url.pathname, "/ws/2/recording");
        assert.equal(
          url.searchParams.get("query"),
          'recording:"First Track" AND artist:"Harbor Band"',
        );
        return reply({ recordings });
      },
    });
  const chosen = recording(seedMbid, 149000);
  const live = recording(otherMbid, 150000, { disambiguation: "live version" });
  const differingDuration = recording(nextMbid, 226500);
  assert.equal(
    await create([live, differingDuration, chosen]).match(seed, signal()),
    seedMbid,
  );

  const ambiguous = recording(alternateMbid, 151000);
  assert.equal(await create([ambiguous, chosen]).match(seed, signal()), null);
  const cover = {
    ...seed,
    title: "Harbor Band - First Track (Live at the pier)",
  };
  assert.equal(await create([chosen]).match(cover, signal()), null);
});

test("a missing related-recordings dataset falls back to account-free artist radio", async () => {
  const recommender = new MusicRecommendations(() => [], {
    fetchJson: async (url) => {
      if (url.pathname === "/similar-recordings/json")
        return new Response(null, { status: 503 });
      if (url.pathname === `/1/lb-radio/artist/${artistMbid}`)
        return reply({
          [artistMbid]: [{ recording_mbid: nextMbid, total_listen_count: 40 }],
        });
      assert.equal(url.pathname, "/1/metadata/recording/");
      if (url.searchParams.get("recording_mbids") === seedMbid)
        return reply({
          [seedMbid]: catalogEntry("First Track", "Harbor Band", 150),
        });
      assert.equal(url.searchParams.get("recording_mbids"), nextMbid);
      return reply({
        [nextMbid]: catalogEntry(
          linkedTrack.title,
          linkedTrack.artist,
          linkedTrack.duration,
          "https://youtu.be/" + linkedTrack.id,
        ),
      });
    },
  });
  assert.deepEqual(
    await recommender.suggest({ ...seed, musicbrainzId: seedMbid }, signal()),
    {
      status: "matched",
      tracks: [linkedTrack],
    },
  );
});

test("recommendations are private results and queue only through the normal price and approval checks", async (t) => {
  const jukebox = new DesktopJukebox(
    { search: async () => [seed] },
    {
      enabled: true,
      recommendations: {
        suggest: async () => ({ status: "matched", tracks: [linkedTrack] }),
      },
    },
  );
  const code = "SONG32";
  const hub = new RoomHub(code, { jukebox });
  t.after(() => hub.close());
  const results = {};
  for (const [id, name] of [
    ["host", "Host"],
    ["requester", "Listener"],
    ["other", "Other"],
  ]) {
    results[id] = [];
    hub.connect(id, (message) => results[id].push(message));
    hub.receive(id, { type: "join", code, name });
  }
  const send = (id, type, fields) => hub.receive(id, { type, ...fields });
  const last = (id, type) =>
    results[id].findLast((message) => message.type === type);
  send("host", "start");
  send("host", "jukebox-control", {
    action: "settings",
    settings: { cost: 500 },
  });
  send("host", "jukebox-control", { action: "mode", mode: "approval" });
  send("requester", "jukebox-search", { query: "harbor band" });
  await next();
  send("requester", "jukebox-suggest", { trackId: seed.id });
  await next();
  assert.deepEqual(last("requester", "jukebox-suggestions").tracks, [
    linkedTrack,
  ]);
  assert.equal(last("other", "jukebox-suggestions"), undefined);
  assert.equal(jukebox.queue.length, 0);

  const request = (id, cost) =>
    send(id, "jukebox-request", { trackId: linkedTrack.id, cost });
  request("other", 500);
  assert.match(last("other", "jukebox-error").message, /Search again/);
  request("requester", 0);
  assert.match(last("requester", "jukebox-error").message, /price changed/);
  const player = hub.state.players.find(({ name }) => name === "Listener");
  const balance = player.bank;
  request("requester", 500);
  assert.equal(jukebox.queue[0].id, linkedTrack.id);
  assert.equal(jukebox.queue[0].pending, true);
  assert.equal(player.bank, balance - 500);
  jukebox.reset();
  assert.equal(jukebox.findTrack(player.id, linkedTrack.id), null);
});
