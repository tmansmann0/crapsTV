import { setTimeout as delay } from "node:timers/promises";

const musicBrainz = "https://musicbrainz.org/ws/2/";
const listenBrainz = "https://api.listenbrainz.org/1/";
const relatedRecordings =
  "https://labs.api.listenbrainz.org/similar-recordings/json";
const algorithm =
  "session_based_days_7500_session_300_contribution_5_threshold_15_limit_50_skip_30_top_n_listeners_1000";
const userAgent = "CrapsTV/0.17.0 (+https://github.com/tmansmann0/crapsTV)";
const videoId = /^[A-Za-z0-9_-]{11}$/;
const mbid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const decoration =
  /^(?:(?:official\s+)?(?:music\s+video|audio|lyric(?:s|\s+video)?|video)|official|hd|4k|hq)$/i;
const brackets = /\([^)]*\)|\[[^\]]*\]/g;
const variant =
  /\b(?:cover|karaoke|live|remix|acoustic|sped up|slowed|nightcore|reaction|instrumental|remaster(?:ed)?|extended|version)\b/i;

function asList(value) {
  return Array.isArray(value) ? value : [];
}

function text(value) {
  return typeof value === "string" ? value.trim().slice(0, 160) : "";
}

function comparable(value) {
  return value
    .normalize("NFKD")
    .toLowerCase()
    .replace(/\p{M}/gu, "")
    .replace(/&/g, " and ")
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

function creditedVideo(track) {
  const title = text(track.title);
  const channel = text(track.artist)
    .replace(/\s*-\s*topic$|\s+official(?:\s+artist\s+channel)?$|vevo$/i, "")
    .trim();
  const parts = title
    .replace(brackets, (qualifier) =>
      decoration.test(qualifier.slice(1, -1).trim()) ? "" : qualifier,
    )
    .replace(/\s+[-–—|]\s+([^–—|]+)$/u, (suffix, qualifier) =>
      decoration.test(qualifier.trim()) ? "" : suffix,
    )
    .trim()
    .split(/\s+[-–—]\s+/);
  const [first, ...rest] = parts;
  const explicit = rest.length > 0;
  const recording = explicit ? rest.join(" - ") : first;
  if (
    !recording ||
    (recording.match(brackets) ?? []).some((qualifier) =>
      variant.test(qualifier),
    ) ||
    /\b(?:cover by|live at|sped up|slowed down)\b/i.test(recording) ||
    (rest.length > 1 && variant.test(rest.at(-1)))
  )
    return null;
  return { title: recording, artist: explicit ? first : channel, channel };
}

function sameText(first, second) {
  const normalized = comparable(first);
  return !!normalized && normalized === comparable(second);
}

function durationDifference(first, second) {
  return Number.isFinite(first) &&
    Number.isFinite(second) &&
    first > 0 &&
    second > 0
    ? Math.abs(first - second)
    : Infinity;
}

function matchingRecording(credit, duration, recordings) {
  const candidates = asList(recordings)
    .flatMap((recording) => {
      if (
        !mbid.test(recording?.id) ||
        recording.video ||
        !sameText(text(recording.title), credit.title) ||
        variant.test(text(recording.disambiguation))
      )
        return [];
      const artist = asList(recording["artist-credit"])
        .map(
          (entry) =>
            text(entry.name ?? entry.artist?.name) + (entry.joinphrase ?? ""),
        )
        .join("");
      const difference = durationDifference(duration, recording.length / 1000);
      return sameText(artist, credit.artist) && difference <= 9
        ? [{ id: recording.id, difference }]
        : [];
    })
    .sort((first, second) => first.difference - second.difference);

  // Two close recordings can be different takes with the same credits.
  const [best, alternate] = candidates;
  return best && (!alternate || alternate.difference - best.difference >= 3)
    ? best.id
    : null;
}

function knownVideo(recording) {
  for (const relation of asList(recording?.url_rels)) {
    try {
      const url = new URL(relation.url);
      if (url.protocol !== "https:") continue;
      const id =
        url.hostname === "youtu.be"
          ? url.pathname.slice(1)
          : ["www.youtube.com", "youtube.com", "music.youtube.com"].includes(
                url.hostname,
              ) && url.pathname === "/watch"
            ? url.searchParams.get("v")
            : null;
      if (id && videoId.test(id)) return id;
    } catch {
      // Ignore unrelated or malformed URLs in recording metadata.
    }
  }
  return null;
}

function recordingIds(entries, seed) {
  return [
    ...new Set(
      entries
        .map((entry) => entry?.recording_mbid)
        .filter((candidate) => mbid.test(candidate) && candidate !== seed),
    ),
  ].slice(0, 8);
}

function matchingVideo(artist, title, duration, results) {
  return asList(results).find((track) => {
    if (!videoId.test(track?.id)) return false;
    const credit = creditedVideo(track);
    return (
      credit &&
      sameText(credit.title, title) &&
      sameText(credit.artist, artist) &&
      sameText(credit.channel, artist) &&
      durationDifference(track.duration, duration) <= 9
    );
  });
}

export class MusicRecommendations {
  constructor(findVideos, { fetchJson = fetch } = {}) {
    this.findVideos = findVideos;
    this.fetch = fetchJson;
    this.cache = new Map();
    this.musicBrainzAvailableAt = 0;
    this.nextMusicBrainzRequest = 0;
  }

  async json(url, signal, allowMissing = false) {
    const response = await this.fetch(url, {
      headers: { Accept: "application/json", "User-Agent": userAgent },
      signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
    });
    if (allowMissing && response.status === 404) return null;
    if (!response.ok)
      throw Error(`Metadata request returned ${response.status}.`);
    return response.json();
  }

  async mb(path, parameters, signal) {
    const now = Date.now();
    if (now < this.musicBrainzAvailableAt)
      throw Error("MusicBrainz is temporarily busy.");
    const start = Math.max(now, this.nextMusicBrainzRequest);
    this.nextMusicBrainzRequest = start + 1100;
    if (start > now) await delay(start - now, undefined, { signal });
    if (Date.now() < this.musicBrainzAvailableAt)
      throw Error("MusicBrainz is temporarily busy.");
    const url = new URL(path, musicBrainz);
    url.search = new URLSearchParams({ fmt: "json", ...parameters });
    try {
      return await this.json(url, signal, true);
    } catch (error) {
      if (/\b(?:429|503)\b/.test(error.message))
        this.musicBrainzAvailableAt = Date.now() + 60_000;
      throw error;
    }
  }

  async match(track, signal) {
    if (mbid.test(track.musicbrainzId)) return track.musicbrainzId;
    if (!videoId.test(track.id)) return null;
    const url = await this.mb(
      "url",
      {
        resource: `https://www.youtube.com/watch?v=${track.id}`,
        inc: "recording-rels",
      },
      signal,
    );
    const linked = new Set(
      asList(url?.relations)
        .map((relation) => relation?.recording?.id)
        .filter((id) => mbid.test(id)),
    );
    if (linked.size === 1) return [...linked][0];

    const credit = creditedVideo(track);
    if (!credit?.artist) return null;
    const quote = (value) => `"${value.replace(/["\\]/g, "\\$&")}"`;
    const result = await this.mb(
      "recording",
      {
        query: `recording:${quote(credit.title)} AND artist:${quote(credit.artist)}`,
        limit: "12",
      },
      signal,
    );
    return matchingRecording(credit, track.duration, result?.recordings);
  }

  async related(id, signal) {
    const url = new URL(relatedRecordings);
    url.search = new URLSearchParams({ recording_mbids: id, algorithm });
    return recordingIds(asList(await this.json(url, signal)), id);
  }

  async lookup(ids, signal) {
    const url = new URL("metadata/recording/", listenBrainz);
    url.search = new URLSearchParams({
      recording_mbids: ids.join(","),
      inc: "artist",
    });
    return this.json(url, signal);
  }

  async artistRadio(id, signal) {
    const data = await this.lookup([id], signal);
    const artist = data?.[id]?.artist?.artists?.[0]?.artist_mbid;
    if (!mbid.test(artist)) return [];
    const url = new URL(`lb-radio/artist/${artist}`, listenBrainz);
    url.search = new URLSearchParams({
      mode: "easy",
      pop_begin: "60",
      pop_end: "100",
      max_similar_artists: "3",
      max_recordings_per_artist: "5",
    });
    const entries = Object.values((await this.json(url, signal)) ?? {})
      .flatMap(asList)
      .sort(
        (first, second) =>
          (second?.total_listen_count ?? 0) - (first?.total_listen_count ?? 0),
      );
    return recordingIds(entries, id);
  }

  async resolveVideos(ids, signal) {
    const metadata = await this.lookup(ids, signal);
    const candidates = ids.flatMap((id) => {
      const entry = metadata?.[id];
      const title = text(entry?.recording?.name);
      const artist = text(entry?.artist?.name);
      const duration = Math.round(entry?.recording?.length / 1000);
      if (
        !title ||
        !artist ||
        !Number.isInteger(duration) ||
        duration <= 0 ||
        duration > 900
      )
        return [];
      return [
        {
          id: knownVideo(entry.recording),
          title,
          artist,
          duration,
          musicbrainzId: id,
        },
      ];
    });
    if (candidates.filter(({ id }) => id).length < 5) {
      const unlinked = candidates.filter(({ id }) => !id).slice(0, 2);
      await Promise.all(
        unlinked.map(async (candidate) => {
          const { artist, title, duration } = candidate;
          try {
            const videos = await this.findVideos(
              `${artist} ${title}`,
              AbortSignal.any([signal, AbortSignal.timeout(5500)]),
            );
            const video = matchingVideo(artist, title, duration, videos);
            if (video)
              Object.assign(candidate, {
                id: video.id,
                duration: video.duration,
              });
          } catch {
            signal.throwIfAborted();
            // A failed YouTube lookup can leave other suggested tracks available.
          }
        }),
      );
    }
    return candidates.filter(({ id }) => id);
  }

  async suggest(track, signal) {
    const now = Date.now();
    const cached = this.cache.get(track.id);
    if (cached?.expires > now) return cached.result;
    const id = await this.match(track, signal);
    let result = { status: "unmatched", tracks: [] };
    if (id) {
      const related = await this.related(id, signal).catch(() => {
        signal.throwIfAborted();
        return [];
      });
      const ids = related.length ? related : await this.artistRadio(id, signal);
      const videos = ids.length ? await this.resolveVideos(ids, signal) : [];
      const seenTitles = new Set();
      const seenIds = new Set([track.id]);
      const tracks = [];
      const credit = creditedVideo(track);
      for (const video of videos) {
        if (
          seenIds.has(video.id) ||
          (credit &&
            sameText(video.title, credit.title) &&
            sameText(video.artist, credit.artist))
        )
          continue;
        const key = `${comparable(video.artist)}:${comparable(video.title)}`;
        if (seenTitles.has(key)) continue;
        seenIds.add(video.id);
        seenTitles.add(key);
        tracks.push(video);
        if (tracks.length === 5) break;
      }
      result = { status: "matched", tracks };
    }
    if (this.cache.size >= 128)
      this.cache.delete(this.cache.keys().next().value);
    this.cache.set(track.id, {
      expires: now + (result.tracks.length ? 3600000 : 300000),
      result,
    });
    return result;
  }
}
