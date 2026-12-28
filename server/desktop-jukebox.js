import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";
import { createMpvPlaybackControl } from "./mpv-playback-control.js";
import {
  MAX_JUKEBOX_QUEUE,
  restoreJukeboxSettings,
  updateJukeboxSettings,
} from "../src/jukebox-settings.js";

const run = promisify(execFile);
const videoId = /^[A-Za-z0-9_-]{11}$/;
const titleLimit = 160;
const searchLimit = 8;
const maxDuration = 15 * 60;
const resultLifetime = 5 * 60_000;
const videoStartTimeout = 45_000;
const defaultVolume = 35;
const normalizeAudio =
  "--af=lavfi=[loudnorm=I=-16:LRA=11:TP=-1.5,aresample=48000]";

export function youtubeTracks(data) {
  const tracks = new Map();
  for (const entry of Array.isArray(data?.entries) ? data.entries : []) {
    if (
      typeof entry?.id !== "string" ||
      !videoId.test(entry.id) ||
      typeof entry.title !== "string" ||
      !entry.title.trim() ||
      !Number.isFinite(entry.duration) ||
      entry.duration <= 0 ||
      entry.duration > maxDuration ||
      entry.live_status === "is_live" ||
      entry.live_status === "is_upcoming"
    )
      continue;
    tracks.set(entry.id, {
      id: entry.id,
      title: entry.title.trim().slice(0, titleLimit),
      artist: String(entry.channel || entry.uploader || "").slice(
        0,
        titleLimit,
      ),
      duration: Math.round(entry.duration),
    });
    if (tracks.size >= searchLimit) break;
  }
  return [...tracks.values()];
}

export function nativeMusic({
  mpv = "mpv",
  ytdlp = "yt-dlp",
  volume = defaultVolume,
} = {}) {
  const level = Number.isFinite(volume)
    ? Math.max(0, Math.min(100, volume))
    : defaultVolume;
  return {
    volume: level,
    async search(query, signal) {
      try {
        const { stdout } = await run(
          ytdlp,
          [
            "--ignore-config",
            "--flat-playlist",
            "--dump-single-json",
            "--quiet",
            "--no-warnings",
            "--socket-timeout",
            "8",
            "--retries",
            "0",
            "--",
            `ytsearch${searchLimit}:${query}`,
          ],
          {
            signal,
            timeout: 20_000,
            maxBuffer: 1024 * 1024,
            windowsHide: true,
          },
        );
        return youtubeTracks(JSON.parse(stdout));
      } catch (error) {
        if (error.code === "ENOENT")
          throw Error("Install yt-dlp on the desktop host to search YouTube.");
        throw Error("YouTube search is unavailable. Try again in a moment.");
      }
    },
    preload(track) {
      return this.play(track, { preloading: true });
    },
    play(track, { preloading = false } = {}) {
      if (!videoId.test(track.id)) throw Error("Invalid YouTube video.");
      const playback = createMpvPlaybackControl();
      let child;
      try {
        child = spawn(
          mpv,
          [
            "--no-config",
            `--input-ipc-server=${playback.path}`,
            "--load-scripts=no",
            "--vid=no",
            "--audio-display=no",
            "--force-window=no",
            "--no-resume-playback",
            "--network-timeout=15",
            `--volume=${level}`,
            normalizeAudio,
            ...(preloading
              ? [
                  "--pause=yes",
                  "--cache=yes",
                  "--cache-secs=12",
                  "--demuxer-max-bytes=8MiB",
                ]
              : []),
            `--script-opt=ytdl_hook-ytdl_path=${ytdlp}`,
            "--ytdl-format=bestaudio/best",
            "--ytdl-raw-options=ignore-config=,no-playlist=,check-formats=,socket-timeout=8,retries=0",
            `--ytdl-raw-options-append=js-runtimes=node:${process.execPath}`,
            "--",
            `https://www.youtube.com/watch?v=${track.id}`,
          ],
          { stdio: "ignore", windowsHide: true },
        );
      } catch (error) {
        playback.close();
        throw error;
      }
      let failure, killTimer, playbackTimer;
      let pauseChange = Promise.resolve();
      const watchPlayback = (seconds = track.duration + 90) => {
        clearTimeout(playbackTimer);
        playbackTimer = setTimeout(() => {
          failure = "Playback timed out.";
          stop();
        }, seconds * 1000);
        playbackTimer.unref();
      };
      watchPlayback(preloading ? maxDuration + 180 : undefined);
      const done = new Promise((resolve) => {
        child.once("error", (error) => {
          failure =
            error.code === "ENOENT"
              ? "Install mpv on the desktop host to play requests."
              : "mpv could not start playback.";
        });
        child.once("close", (code) => {
          playback.close();
          clearTimeout(playbackTimer);
          clearTimeout(killTimer);
          resolve(
            failure ||
              (code === 0 ? null : "YouTube could not play this track."),
          );
        });
      });
      function stop() {
        if (killTimer || child.exitCode !== null || child.signalCode !== null)
          return;
        child.kill("SIGTERM");
        killTimer = setTimeout(() => child.kill("SIGKILL"), 1500);
        killTimer.unref();
      }
      return {
        done,
        stop,
        setPaused(paused) {
          // Promotion and the host's pause command can arrive back-to-back.
          pauseChange = pauseChange
            .catch(() => {})
            .then(async () => {
              await playback.setPaused(paused);
              if (paused) clearTimeout(playbackTimer);
              else if (child.exitCode === null && child.signalCode === null)
                watchPlayback();
            });
          return pauseChange;
        },
      };
    },
  };
}

export class DesktopJukebox {
  constructor(backend, { enabled = false, recommendations = null } = {}) {
    this.backend = backend;
    this.recommendations = recommendations;
    this.suggestions = new Map();
    this.pendingSuggestions = new Map();
    this.lastPlayed = null;
    this.onChange = () => {};
    this.onBalance = () => {};
    this.balanceChanged = false;
    this.searches = new Map();
    this.pendingSearches = new Map();
    this.queue = [];
    this.current = null;
    this.active = null;
    this.preloaded = null;
    this.paused = false;
    this.pauseChange = null;
    this.videoDisplay = null;
    this.notice = null;
    this.defaultSettings = restoreJukeboxSettings({ enabled });
    this.settings = { ...this.defaultSettings };
  }

  snapshot(joined, clientId) {
    const state = { playing: !!this.current && !this.paused };
    if (
      this.settings.enabled &&
      (this.current || this.queue.length || this.notice)
    )
      state.tv = {
        title: this.current?.title ?? null,
        ...(this.paused && { paused: true }),
        next: this.queue.find((track) => !track.pending)?.title ?? null,
        queued: this.queue.length,
        failed: !!this.notice,
      };
    if (
      this.settings.enabled &&
      clientId &&
      clientId === this.videoDisplay &&
      this.active?.video &&
      !this.active.stopped
    )
      state.video = { ...this.active.video, paused: this.paused };
    if (joined)
      Object.assign(state, {
        ...this.settings,
        current: this.current,
        paused: this.paused,
        pausePending: !!this.pauseChange,
        queue: this.queue.slice(),
        notice: this.notice,
        ...(this.recommendations && {
          suggestionsAvailable: true,
          lastPlayed: this.lastPlayed,
        }),
      });
    return state;
  }

  setVideoDisplay(id) {
    if (this.videoDisplay === id) return;
    this.videoDisplay = id;
    if (this.active?.video && !id) this.active.report("error");
    this.publish();
  }

  reportVideo(id, attempt, status) {
    if (id === this.videoDisplay && this.active?.video?.attempt === attempt)
      this.active.report(status);
  }

  async search(player, query, stillJoined) {
    const term = typeof query === "string" ? query.trim() : "";
    if (term.length < 2 || term.length > 100)
      throw Error("Enter 2–100 characters to search.");
    this.requireRequests();
    const now = Date.now();
    for (const [id, result] of this.searches)
      if (Math.max(result.after, result.expires) < now)
        this.searches.delete(id);
    if (
      this.pendingSearches.has(player.id) ||
      (this.searches.get(player.id)?.after ?? 0) > now
    )
      throw Error("Wait a moment before searching again.");
    if (this.pendingSearches.size >= 2)
      throw Error("The jukebox is searching. Try again in a moment.");
    const cancel = new AbortController();
    this.pendingSearches.set(player.id, cancel);
    this.searches.set(player.id, {
      after: now + 2_000,
      expires: 0,
      tracks: [],
    });
    try {
      const tracks = await this.backend.search(term, cancel.signal);
      if (cancel.signal.aborted || !stillJoined()) return null;
      this.searches.set(player.id, {
        after: now + 2_000,
        expires: Date.now() + resultLifetime,
        tracks,
      });
      return tracks;
    } finally {
      if (this.pendingSearches.get(player.id) === cancel)
        this.pendingSearches.delete(player.id);
    }
  }

  async suggest(player, track, stillJoined) {
    this.requireRequests();
    if (!this.recommendations)
      throw Error("Music suggestions are unavailable on this host.");
    if (!track) throw Error("Search again to find this track.");
    const now = Date.now();
    for (const [id, result] of this.suggestions)
      if (Math.max(result.after, result.expires) < now)
        this.suggestions.delete(id);
    if (
      this.pendingSuggestions.has(player.id) ||
      (this.suggestions.get(player.id)?.after ?? 0) > now
    )
      throw Error("Wait a moment before asking for more suggestions.");
    if (this.pendingSuggestions.size >= 2)
      throw Error(
        "The jukebox is finding similar songs. Try again in a moment.",
      );
    const cancel = new AbortController();
    this.pendingSuggestions.set(player.id, cancel);
    this.suggestions.set(player.id, {
      after: now + 6000,
      expires: 0,
      tracks: [],
    });
    try {
      const result = await this.recommendations.suggest(
        track,
        AbortSignal.any([cancel.signal, AbortSignal.timeout(22000)]),
      );
      if (
        cancel.signal.aborted ||
        !stillJoined() ||
        this.settings.mode === "off"
      )
        return null;
      const occupied = new Set([
        this.current?.id,
        ...this.queue.map(({ id }) => id),
      ]);
      const tracks = result.tracks.filter(({ id }) => !occupied.has(id));
      this.suggestions.set(player.id, {
        after: now + 6000,
        expires: Date.now() + resultLifetime,
        tracks,
      });
      return { ...result, tracks, seed: { id: track.id, title: track.title } };
    } catch {
      if (cancel.signal.aborted || !stillJoined()) return null;
      throw Error(
        "Music suggestions are temporarily unavailable. Try again in a moment.",
      );
    } finally {
      if (this.pendingSuggestions.get(player.id) === cancel)
        this.pendingSuggestions.delete(player.id);
    }
  }

  findTrack(playerId, id) {
    if (typeof id !== "string") return null;
    if (this.current?.id === id) return this.current;
    if (this.lastPlayed?.id === id) return this.lastPlayed;
    const queued = this.queue.find((entry) => entry.id === id);
    if (queued) return queued;
    const now = Date.now();
    for (const result of [
      this.suggestions.get(playerId),
      this.searches.get(playerId),
    ]) {
      const track =
        result?.expires > now && result.tracks.find((entry) => entry.id === id);
      if (track) return track;
    }
    return null;
  }

  request(player, id, isHost, quotedCost, savedTrack) {
    this.requireRequests();
    const track = savedTrack ?? this.findTrack(player.id, id);
    if (!track) throw Error("Search again to request this track.");
    this.requestTracks(player, [track], isHost, quotedCost);
  }

  requestTracks(player, tracks, isHost, quotedCost) {
    this.requireRequests();
    const ids = new Set(tracks.map(({ id }) => id));
    if (
      !ids.size ||
      ids.size !== tracks.length ||
      ids.has(this.current?.id) ||
      this.queue.some((entry) => ids.has(entry.id))
    )
      throw Error(
        tracks.length === 1
          ? "That track is already queued."
          : "Those tracks are already queued.",
      );
    if (
      this.queue.length + tracks.length > MAX_JUKEBOX_QUEUE ||
      this.queue.filter((entry) => entry.requesterId === player.id).length +
        tracks.length >
        this.settings.limit
    )
      throw Error(
        "Your request limit has been reached. Try again after a song plays.",
      );
    const cost = this.settings.cost;
    if (quotedCost !== cost)
      throw Error(
        "The song price changed. Review the new price and try again.",
      );

    this.changeBalance(player.id, -cost * tracks.length);
    for (const track of tracks) {
      this.queue.push({
        ...track,
        requesterId: player.id,
        requester: player.name,
        cost,
        pending: this.settings.mode === "approval" && !isHost,
      });
    }
    this.advance();
    this.publish();
  }

  requireRequests() {
    if (!this.settings.enabled) throw Error("Music mode is off.");
    if (this.settings.mode === "off")
      throw Error("The host paused music requests.");
  }

  changeBalance(playerId, amount) {
    if (amount) {
      this.onBalance(playerId, amount);
      this.balanceChanged = true;
    }
  }

  refund(track) {
    this.changeBalance(track.requesterId, track.cost);
  }

  publish() {
    this.syncPreload();
    const changed = this.balanceChanged;
    this.balanceChanged = false;
    this.onChange(changed);
  }

  control(message) {
    if (message.action === "mode") {
      this.settings = updateJukeboxSettings(this.settings, {
        mode: message.mode,
      });
      if (this.settings.mode === "off") this.cancelSuggestions();
    } else if (message.action === "settings") {
      this.settings = updateJukeboxSettings(this.settings, message.settings);
      if (!this.settings.enabled) {
        this.cancelSearches();
        this.lastPlayed = null;
        this.clear();
        return;
      }
    } else if (message.action === "pause" || message.action === "play") {
      return this.setPaused(message.action === "pause");
    } else if (message.action === "skip") {
      this.stopCurrent();
      return;
    } else if (message.action === "clear") {
      this.clear();
      return;
    } else if (
      ["approve", "remove", "move-up", "move-down"].includes(message.action)
    ) {
      const index = this.queue.findIndex(
        (track) => track.id === message.trackId,
      );
      if (index === -1) throw Error("That request is no longer in the queue.");
      if (message.action === "approve") this.queue[index].pending = false;
      else if (message.action === "remove") {
        const [track] = this.queue.splice(index, 1);
        this.refund(track);
      } else {
        const target = index + (message.action === "move-up" ? -1 : 1);
        if (target < 0 || target >= this.queue.length) return;
        [this.queue[index], this.queue[target]] = [
          this.queue[target],
          this.queue[index],
        ];
      }
    } else throw Error("Unknown jukebox control.");
    this.advance();
    this.publish();
  }

  async setPaused(paused) {
    if (!this.settings.enabled) throw Error("Music mode is off.");
    if (this.pauseChange) throw Error("Playback is already changing.");
    if (this.paused === paused) return;

    const change = { active: this.active };
    this.pauseChange = change;
    this.publish();
    try {
      try {
        await change.active?.setPaused(paused);
      } catch {
        if (this.pauseChange !== change) return;
        // An audio failure can switch to the video before the command returns.
        if (this.active === change.active && !change.active.stopped)
          throw Error("Playback could not be changed. Try again.");
      }
      if (this.pauseChange !== change) return;
      if (this.active !== change.active) this.active?.setPaused(paused);
      this.paused = paused;
    } finally {
      if (this.pauseChange === change) {
        this.pauseChange = null;
        this.advance();
        this.publish();
      }
    }
  }

  advance() {
    if (this.active || this.paused || this.pauseChange) return;
    const index = this.queue.findIndex((track) => !track.pending);
    if (index === -1) return;
    const [track] = this.queue.splice(index, 1);
    this.current = track;
    const preloaded = this.preloaded;
    this.preloaded = null;
    if (preloaded?.track === track && preloaded.playback && !preloaded.ended) {
      this.followPlayback(track, preloaded.playback, true);
    } else {
      if (preloaded && !preloaded.ended) preloaded.playback?.stop();
      this.startAudio(track);
    }
  }

  syncPreload() {
    if (!this.backend.preload) return;
    const track =
      this.active && !this.active.stopped
        ? this.queue.find((item) => !item.pending)
        : null;
    if (this.preloaded?.track === track) return;
    if (this.preloaded && !this.preloaded.ended)
      this.preloaded.playback?.stop();
    this.preloaded = null;
    if (!track) return;
    const entry = { track, ended: false };
    this.preloaded = entry;
    try {
      entry.playback = this.backend.preload(track);
      entry.playback.done.then(() => {
        entry.ended = true;
      });
    } catch {
      // A speculative load can fail without changing the queue or its cost.
      entry.ended = true;
    }
  }

  startAudio(track) {
    try {
      this.followPlayback(track, this.backend.play(track));
    } catch {
      if (!this.startVideo(track))
        this.finishTrack(track, "mpv could not start playback.");
    }
  }

  startVideo(track) {
    if (!this.videoDisplay) return false;
    const video = {
      id: track.id,
      attempt: randomUUID(),
      volume: this.backend.volume ?? defaultVolume,
    };
    let resolve, timer;
    let paused = this.paused;
    let started = false;
    const done = new Promise((done) => {
      resolve = done;
    });
    const finish = (error) => {
      clearTimeout(timer);
      resolve(error);
    };
    const watchPlayback = () => {
      clearTimeout(timer);
      if (paused) return;
      timer = setTimeout(
        () => finish("The YouTube player timed out."),
        started ? (track.duration + 180) * 1000 : videoStartTimeout,
      );
      timer.unref();
    };
    watchPlayback();
    this.followPlayback(track, {
      video,
      done,
      stop: () => finish(null),
      setPaused(value) {
        paused = value;
        watchPlayback();
      },
      report(status) {
        if (status === "playing") {
          started = true;
          watchPlayback();
        } else if (status === "ended") finish(null);
        else if (status === "error")
          finish("The YouTube player could not play this track.");
      },
    });
    return true;
  }

  followPlayback(track, playback, preloaded = false) {
    const active = { ...playback, stopped: false };
    this.active = active;
    let retryAudio = false;
    let promoting = preloaded;
    if (preloaded) {
      Promise.resolve()
        .then(() => {
          if (!active.stopped) return active.setPaused(false);
        })
        .then(() => {
          promoting = false;
        })
        .catch(() => {
          if (this.active !== active || active.stopped) return;
          retryAudio = true;
          active.stop();
        });
    }
    active.done.then((error) => {
      if (this.active !== active) return;
      if (!active.stopped && (retryAudio || (promoting && error))) {
        this.startAudio(track);
        this.publish();
        return;
      }
      if (!active.stopped && error && !active.video && this.startVideo(track)) {
        this.publish();
        return;
      }
      this.finishTrack(track, error, active.stopped);
      this.publish();
    });
  }

  finishTrack(track, error, stopped = false) {
    if (!stopped) {
      if (error) this.refund(track);
      else if (this.recommendations) this.lastPlayed = track;
      this.notice = error ? `${track.title} was skipped. ${error}` : null;
    }
    this.active = this.current = null;
    this.advance();
  }

  stopCurrent() {
    if (this.active && !this.active.stopped) {
      this.active.stopped = true;
      this.active.stop();
    }
  }

  clear({ refund = true } = {}) {
    if (refund) for (const track of this.queue) this.refund(track);
    this.queue = [];
    this.notice = null;
    this.paused = false;
    this.pauseChange = null;
    this.stopCurrent();
    this.publish();
  }

  cancelSearches() {
    for (const search of this.pendingSearches.values()) search.abort();
    this.pendingSearches.clear();
    this.searches.clear();
    this.cancelSuggestions();
  }

  cancelSuggestions() {
    for (const request of this.pendingSuggestions.values()) request.abort();
    this.pendingSuggestions.clear();
    this.suggestions.clear();
  }

  removePlayer(id) {
    this.pendingSearches.get(id)?.abort();
    this.searches.delete(id);
    this.pendingSuggestions.get(id)?.abort();
    this.pendingSuggestions.delete(id);
    this.suggestions.delete(id);
    const retained = [];
    for (const track of this.queue) {
      if (track.requesterId === id) this.refund(track);
      else retained.push(track);
    }
    this.queue = retained;
    this.publish();
  }

  reset({ refund = true, restoreDefaults = true } = {}) {
    this.cancelSearches();
    this.lastPlayed = null;
    if (restoreDefaults) this.settings = { ...this.defaultSettings };
    this.clear({ refund });
  }

  close() {
    const preloaded = this.preloaded?.playback;
    this.reset();
    return Promise.all([this.active?.done, preloaded?.done]);
  }
}
