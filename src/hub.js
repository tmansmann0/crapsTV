import * as game from "./game.js";
import {
  DROP_LEAD_MS,
  SUSPENSION_SEND_MS,
  suspensionPoses,
  suspensionVelocities,
} from "./house-rule-fling.js";
import {
  CHANCE_DIE_FRAME_MS,
  chanceDiceStart,
  chanceDiceLaunchVelocities,
  simulateChanceDrop,
} from "./house-rule-suspension.js";
import {
  HOUSE_RULES,
  HOUSE_RULE_INTRO_MS,
  HOUSE_RULE_REVEAL_MS,
  HOUSE_RULE_REVEAL_PAUSE_MS,
  houseRuleAccess,
} from "./house-rules.js";
import { planBotActions } from "./bot-strategies.js";
import { DEFAULT_BOT_ROLL_DELAY_SECONDS } from "./betting-window.js";
import { captureRoomSave } from "./room-save.js";
import {
  captureSessionArchive,
  sessionArchiveId,
  sessionArchiveSummary,
} from "./session-archive.js";
import { restoreJukeboxSettings } from "./jukebox-settings.js";
import {
  editLibrary,
  libraryTrack,
  playlistRequestTracks,
} from "./music-library.js";

const HOUSE_RULE_ROLL_TIMEOUT_MS = 18000;
const chanceSeed = () => crypto.getRandomValues(new Uint32Array(1))[0];

/** Same room authority for the Node server and the optional browser-hosted WebRTC room. */
export class RoomHub {
  constructor(
    code,
    {
      rollDelay = 2500,
      timers = {},
      saveStore = null,
      archiveStore = null,
      restored = null,
      jukebox = null,
      profiles = null,
    } = {},
  ) {
    this.saveStore = saveStore;
    this.archiveStore = archiveStore;
    this.archiveError = null;
    this.jukebox = jukebox;
    this.profiles = profiles;
    this.state = restored?.state ?? this.newState(code);
    this.profileSeats = new Map(profiles?.seats(sessionArchiveId(this.state)));
    if (jukebox) {
      if (this.state.jukeboxSettings)
        jukebox.settings = restoreJukeboxSettings(this.state.jukeboxSettings);
      jukebox.onBalance = (playerId, amount) =>
        game.adjustSongChips(this.state, playerId, amount);
      jukebox.onChange = (balanceChanged) => {
        if (balanceChanged && !this.closed) this.broadcast(true);
        for (const id of this.clients.keys()) this.sendJukebox(id);
      };
    }
    if (saveStore) this.state.saveSessionAvailable = true;
    this.state.sessionArchiveAvailable = !!archiveStore;
    this.bettingRemainingMs = restored?.bettingRemainingMs ?? 0;
    this.clients = new Map();
    this.tokens = new Map(restored?.tokens);
    this.rollDelay = rollDelay;
    this.timer = null;
    this.houseRuleThrow = null;
    this.botTimer = null;
    this.botWindows = new Map();
    this.botTurn = null;
    this.closed = false;
    // Browser timers require the window as their receiver when called by the hub.
    this.setTimer = timers.setTimeout ?? globalThis.setTimeout.bind(globalThis);
    this.clearTimer =
      timers.clearTimeout ?? globalThis.clearTimeout.bind(globalThis);
    if (restored) this.restoreBotDecisions(restored.completedBots);
    if (restored) this.archiveSession();
  }
  newState(code) {
    const state = game.createState(code);
    if (this.saveStore) state.saveSessionAvailable = true;
    state.sessionArchiveAvailable = !!this.archiveStore;
    return state;
  }
  connect(id, send, { localDisplay = false, profileSession = null } = {}) {
    this.clients.set(id, {
      send,
      playerId: null,
      localDisplay,
      profileSession,
      window: Date.now(),
      count: 0,
    });
    send({
      type: "state",
      state: game.snapshot(this.state, { includeDrinkLedger: false }),
      sentAt: Date.now(),
    });
    if (this.archiveStore)
      send({ type: "session-history-access", device: localDisplay });
    this.sendProfile(id);
    this.sendJukebox(id);
  }
  profile(client) {
    return this.profiles?.resolve(client.profileSession) ?? null;
  }
  sendProfile(id) {
    if (!this.profiles) return;
    const client = this.clients.get(id);
    if (!client) return;
    const profile = this.profile(client);
    this.send(id, {
      type: "profile-state",
      profile: profile
        ? { name: profile.name, library: profile.library }
        : null,
    });
  }
  joinSeat(id, client, message, profile) {
    const state = this.state;
    if (message.code !== state.code)
      throw Error("That room code doesn’t match.");
    const active = (seatId) =>
      state.players.some(
        (seat) => seat.id === seatId && !seat.bot && !seat.left,
      );
    const profileSeat =
      profile &&
      [...this.profileSeats].find(
        ([seatId, profileId]) => profileId === profile.id && active(seatId),
      )?.[0];
    let playerId = profileSeat || client.playerId;
    if (!active(playerId) && typeof message.token === "string")
      playerId = this.tokens.get(message.token);
    if (active(playerId)) {
      const owner = this.profileSeats.get(playerId);
      if (owner && owner !== profile?.id) {
        this.send(id, { type: "profile-seat-required" });
        return false;
      }
    } else {
      if (message.reclaim === true)
        throw Error("That reconnect code did not match a seat at this table.");
      if (state.pausedAt)
        throw Error("This table is saved. Wait for the host to resume play.");
      if (profile) {
        // Publish the new seat only after its profile association is saved.
        const draft = {
          ...state,
          players: [...state.players],
          log: [...state.log],
        };
        playerId = game.join(draft, profile.name).id;
        this.linkProfileSeat(profile, playerId);
        Object.assign(state, draft);
      } else playerId = game.join(state, message.name).id;
      this.tokens.set(game.uid(), playerId);
    }
    if (profile && !this.profileSeats.has(playerId)) {
      this.linkProfileSeat(profile, playerId);
      for (const [otherId, other] of this.clients)
        if (
          otherId !== id &&
          other.playerId === playerId &&
          this.profile(other)?.id !== profile.id
        ) {
          other.playerId = null;
          this.send(otherId, { type: "profile-seat-required" });
        }
    }
    if (
      client.playerId &&
      client.playerId !== playerId &&
      ![...this.clients.values()].some(
        (other) => other !== client && other.playerId === client.playerId,
      )
    )
      game.changeConnection(state, client.playerId, false);
    client.playerId = playerId;
    game.changeConnection(state, playerId, true);
    this.send(id, {
      type: "welcome",
      playerId,
      token: [...this.tokens].find(([, value]) => value === playerId)?.[0],
    });
    this.sendJukebox(id);
    return true;
  }
  linkProfileSeat(profile, playerId) {
    try {
      this.profiles.linkSeat(profile, sessionArchiveId(this.state), playerId);
    } catch {
      throw Error(
        "Could not link your seat. Check the host’s storage and try again.",
      );
    }
    this.profileSeats.set(playerId, profile.id);
  }
  sendJukebox(id) {
    if (!this.jukebox) return;
    const playerId = this.clients.get(id)?.playerId;
    const joined = this.state.players.some(
      (player) => player.id === playerId && !player.left && !player.bot,
    );
    this.send(id, {
      type: "jukebox-state",
      jukebox: this.jukebox.snapshot(joined, id),
    });
  }
  async receiveJukebox(id, message) {
    const room = this.state;
    const client = this.clients.get(id);
    const playerId = client?.playerId;
    const player = room.players.find(
      (seat) => seat.id === playerId && !seat.left && !seat.bot,
    );
    const stillJoined = () =>
      this.state === room &&
      !room.pausedAt &&
      room.status !== "ended" &&
      this.clients.get(id)?.playerId === playerId &&
      player &&
      !player.left;
    try {
      if (!this.jukebox) throw Error("The desktop jukebox is unavailable.");
      if (!stillJoined()) throw Error("Join an open table to use the jukebox.");
      const profile = this.profile(client);
      if (message.type === "jukebox-library") {
        if (!profile) throw Error("Sign in with a PIN to use your library.");
        const track =
          libraryTrack(profile.library, message.trackId) ??
          this.jukebox.findTrack(playerId, message.trackId);
        if (message.trackId && message.value !== false && !track)
          throw Error("Search again to find this track.");
        this.profiles.changeLibrary(client.profileSession, (library) =>
          editLibrary(library, message, track),
        );
        for (const [otherId, other] of this.clients)
          if (this.profile(other)?.id === profile.id) this.sendProfile(otherId);
      } else if (message.type === "jukebox-playlist") {
        const playlist = profile?.library.playlists.find(
          ({ id }) => id === message.playlistId,
        );
        if (!playlist) throw Error("Open a playlist from your library first.");
        const tracks = playlistRequestTracks(
          playlist,
          this.jukebox.snapshot(true),
          player,
          room.status === "playing",
        );
        if (!tracks.length)
          throw Error("There’s no room to queue songs from this playlist.");
        if (
          !Array.isArray(message.trackIds) ||
          tracks.length !== message.trackIds.length ||
          tracks.some((track, index) => track.id !== message.trackIds[index])
        )
          throw Error("The queue changed. Review the songs and try again.");
        this.jukebox.requestTracks(
          player,
          tracks,
          playerId === room.adminId,
          message.cost,
        );
        this.send(id, {
          type: "jukebox-playlist-queued",
          count: tracks.length,
        });
      } else if (message.type === "jukebox-suggest") {
        const track =
          this.jukebox.findTrack(playerId, message.trackId) ??
          (profile && libraryTrack(profile.library, message.trackId));
        const suggestions = await this.jukebox.suggest(
          player,
          track,
          stillJoined,
        );
        if (suggestions)
          this.send(id, { type: "jukebox-suggestions", ...suggestions });
      } else if (message.type === "jukebox-search") {
        const tracks = await this.jukebox.search(
          player,
          message.query,
          stillJoined,
        );
        if (tracks) {
          this.send(id, { type: "jukebox-results", tracks });
        }
      } else if (message.type === "jukebox-request") {
        this.jukebox.request(
          player,
          message.trackId,
          playerId === room.adminId,
          message.cost,
          profile ? libraryTrack(profile.library, message.trackId) : null,
        );
        this.send(id, { type: "jukebox-queued", trackId: message.trackId });
      } else {
        if (playerId !== room.adminId)
          throw Error("Only the table host can manage the jukebox.");
        await this.jukebox.control(message);
      }
    } catch (error) {
      if (this.state === room)
        this.send(id, {
          type: "jukebox-error",
          operation: message.type,
          message: error.message,
        });
    }
  }
  send(id, message) {
    try {
      this.clients.get(id)?.send(message);
    } catch {
      /* disconnected transport is cleaned up by its owner */
    }
  }
  archiveSession() {
    if (!this.archiveStore || this.state.status === "lobby") return;
    const failure = () => {
      this.archiveError = "This device could not save session history.";
    };
    try {
      const write = this.archiveStore.write(captureSessionArchive(this.state));
      if (write)
        void write.then(() => {
          this.archiveError = null;
        }, failure);
      else this.archiveError = null;
    } catch {
      failure();
    }
  }
  canReadHistory(client) {
    return !!(
      client.localDisplay ||
      (client.playerId === this.state.adminId &&
        this.state.players.some(
          (p) => p.id === client.playerId && !p.left && !p.bot,
        ))
    );
  }
  async sendSessionHistory(id, client, message) {
    const state = this.state;
    const currentId = sessionArchiveId(state);
    try {
      if (!this.archiveStore || !this.canReadHistory(client))
        throw Error(
          "Only the table admin or hosting device can open session history.",
        );
      let reply;
      if (message.type === "session-history") {
        const sessions = client.localDisplay
          ? await this.archiveStore.list()
          : [];
        const summaries = sessions.filter((item) => item.id !== currentId);
        if (state.status !== "lobby")
          summaries.push(sessionArchiveSummary(state));
        reply = {
          type: "session-history",
          sessions: summaries.sort((a, b) => b.startedAt - a.startedAt),
          warning: this.archiveError,
        };
      } else {
        if (message.sessionId !== currentId && !client.localDisplay)
          throw Error(
            "Open session history on the hosting device to see earlier tables.",
          );
        const archive =
          message.sessionId === currentId && state.status !== "lobby"
            ? captureSessionArchive(state)
            : await this.archiveStore.read(message.sessionId);
        if (!archive) throw Error("That session is no longer available.");
        reply = { type: "session-archive", archive };
      }
      if (this.state !== state || !this.canReadHistory(client))
        throw Error(
          "Session history access changed. Open it again to refresh.",
        );
      this.send(id, reply);
    } catch (error) {
      this.send(id, { type: "session-history-error", message: error.message });
    }
  }
  broadcast(durable = false) {
    game.resolvePendingBotDrinks(this.state);
    this.scheduleBots();
    if (durable) this.archiveSession();
    const message = {
      type: "state",
      state: game.snapshot(this.state, { includeDrinkLedger: false }),
      sentAt: Date.now(),
    };
    for (const id of this.clients.keys()) this.send(id, message);
  }
  disconnect(id) {
    const client = this.clients.get(id);
    this.clients.delete(id);
    if (client?.videoReady) this.updateJukeboxDisplay();
    if (
      client?.playerId &&
      ![...this.clients.values()].some((c) => c.playerId === client.playerId)
    ) {
      game.changeConnection(this.state, client.playerId, false);
      this.broadcast();
    }
  }
  updateJukeboxDisplay() {
    const display = [...this.clients].find(([, client]) => client.videoReady);
    this.jukebox?.setVideoDisplay(display?.[0] ?? null);
  }
  signOutProfile(session) {
    for (const [id, client] of this.clients)
      if (client.profileSession === session)
        this.clearProfileSession(id, client);
  }
  clearProfileSession(id, client) {
    client.profileSession = null;
    this.sendProfile(id);
    const playerId = client.playerId;
    if (!this.profileSeats.has(playerId)) return;
    client.playerId = null;
    if (
      ![...this.clients.values()].some((other) => other.playerId === playerId)
    ) {
      game.changeConnection(this.state, playerId, false);
      this.broadcast();
    }
    this.send(id, { type: "profile-seat-required" });
    this.sendJukebox(id);
  }
  receive(id, message) {
    const c = this.clients.get(id);
    if (!c) return;
    const owner = this.profileSeats.get(c.playerId);
    if (owner && this.profile(c)?.id !== owner) {
      this.clearProfileSession(id, c);
      return;
    }
    if (message?.type === "house-rule-motion") {
      this.receiveHouseRuleMotion(c, message);
      return;
    }
    try {
      if (Date.now() - c.window > 1000) {
        c.window = Date.now();
        c.count = 0;
      }
      if (++c.count > 25) throw Error("Slow down for a moment.");
      if (!message || typeof message !== "object" || Array.isArray(message))
        throw Error("Invalid message.");
      const { type } = message,
        s = this.state;
      if (type === "session-history" || type === "session-archive") {
        void this.sendSessionHistory(id, c, message);
        return;
      }
      if (type === "house-rule-display") {
        c.chanceDisplay = message.visible === true;
        if (
          c.chanceDisplay &&
          this.chanceMotion?.promptId === s.houseRulePrompt?.id &&
          s.houseRulePrompt?.phase === "ready"
        )
          this.send(id, this.chanceMotion);
        return;
      }
      if (type === "jukebox-display" || type === "jukebox-video") {
        if (!c.localDisplay || !this.jukebox) return;
        if (type === "jukebox-display" && typeof message.ready === "boolean") {
          c.videoReady = message.ready;
          this.updateJukeboxDisplay();
        } else if (type === "jukebox-video") {
          this.jukebox.reportVideo(id, message.attempt, message.status);
        }
        return;
      }
      if (
        type === "jukebox-search" ||
        type === "jukebox-suggest" ||
        type === "jukebox-request" ||
        type === "jukebox-library" ||
        type === "jukebox-playlist" ||
        type === "jukebox-control"
      ) {
        void this.receiveJukebox(id, message);
        return;
      }
      if (type === "clock") {
        if (
          typeof message.clientAt !== "number" ||
          !Number.isFinite(message.clientAt)
        )
          throw Error("Invalid clock timestamp.");
        this.send(id, {
          type: "clock",
          clientAt: message.clientAt,
          serverAt: Date.now(),
        });
        return;
      }
      if (type === "join") {
        if (!this.joinSeat(id, c, message, this.profile(c))) return;
      } else if (type === "watch") {
        /* The display is a spectator and never claims the first admin seat. */
      } else {
        const pid = c.playerId;
        if (!pid) throw Error("Join the table first.");
        if (type === "save-session") this.saveSession(pid);
        else if (type === "resume-session") this.resumeSession(pid);
        else if (s.pausedAt)
          throw Error("The table is saved. The host can resume play.");
        else if (type === "configure")
          game.configure(s, pid, message.config || {});
        else if (type === "start") {
          if (message.config) game.configure(s, pid, message.config);
          game.start(s, pid);
        } else if (type === "teach") game.setTeach(s, pid, message.value);
        else if (type === "house-rule")
          game.setHouseRule(
            s,
            pid,
            message.rule,
            message.value ?? message.enabled,
          );
        else if (type === "house-rule-offer")
          game.setHouseRuleOffer(s, pid, message.rule, message.terms);
        else if (type === "buy-house-rule")
          game.buyHouseRule(s, pid, message.rule, message.quote);
        else if (type === "roll-house-rule") {
          this.throwHouseRuleDice(c, message);
          return;
        } else if (type === "pass-dice") game.passDice(s, pid);
        else if (type === "cooldown")
          game.setRollCooldown(s, pid, message.seconds, message.pointSeconds);
        else if (type === "bot-delay")
          game.setBotRollDelay(s, pid, message.seconds);
        else if (type === "add-bot") game.addBot(s, pid, message);
        else if (type === "update-bot")
          game.updateBot(s, pid, message.playerId, message);
        else if (type === "remove-bot")
          game.removeBot(s, pid, message.playerId);
        else if (type === "dice")
          game.setDiceAppearance(s, pid, message.appearance);
        else if (type === "display")
          game.setDisplaySettings(s, pid, message.settings);
        else if (type === "bet-preview") {
          if (!game.previewBet(s, pid, message.amount, message.betId ?? null))
            return;
        } else if (type === "bet")
          game.place(s, pid, message.betId, message.amount);
        else if (type === "double-bet")
          game.doubleBet(s, pid, message.wagerId, message.expectedAmount);
        else if (type === "remove") game.remove(s, pid, message.betId);
        else if (type === "reup") game.reup(s, pid);
        else if (type === "adjust-bankroll")
          game.adjustBankroll(s, pid, message.playerId, message.amount);
        else if (type === "drinking-rules")
          game.setDrinkingRules(s, pid, message.rules);
        else if (type === "drink-request")
          game.requestDrink(s, pid, {
            kind: message.kind,
            unit: message.unit,
            quantity: message.quantity,
            to: message.to ?? null,
            quotedCost: message.quotedCost ?? null,
          });
        else if (type === "drink-response")
          game.respondToDrink(s, pid, message.requestId, message.response);
        else if (type === "leave") {
          game.leave(s, pid);
          this.jukebox?.removePlayer(pid);
        } else if (type === "end") {
          game.end(s, pid);
          this.jukebox?.reset();
        } else if (type === "transfer") game.transfer(s, pid, message.playerId);
        else if (type === "aim") {
          if (!game.setAim(s, pid, message.aim)) return;
        } else if (type === "roll") {
          this.beginRoll(pid, message.gesture);
        } else if (type === "reset") {
          if (pid !== s.adminId || s.status !== "ended")
            throw Error("Only the host can open a new table after the recap.");
          this.state = this.newState(s.code);
          this.botWindows.clear();
          this.botTurn = null;
          this.tokens.clear();
          this.profileSeats.clear();
          for (const client of this.clients.values()) client.playerId = null;
          for (const clientId of this.clients.keys())
            this.send(clientId, { type: "reset" });
          this.jukebox?.reset();
        } else throw Error("Unknown table action.");
      }
      this.broadcast(
        !["watch", "aim", "bet-preview", "roll", "reset"].includes(type),
      );
    } catch (error) {
      // Preparation is ephemeral; a stale preview must never look like a failed wager.
      if (message?.type === "bet-preview") return;
      this.send(id, { type: "error", message: error.message });
    }
  }
  requireSaveHost(id) {
    const s = this.state;
    if (
      s.adminId !== id ||
      !s.players.some((p) => p.id === id && !p.left && !p.bot && p.connected)
    )
      throw Error("Only the table host can do that.");
    if (!this.saveStore)
      throw Error("This host does not support saving tables.");
  }
  completedBotDecisions() {
    const key = this.botWindowKey();
    return [...this.botWindows]
      .filter(([, entry]) => entry.key === key && entry.done)
      .map(([id]) => id);
  }
  restoreBotDecisions(ids) {
    const key = this.botWindowKey();
    const bots = new Set(
      this.state.players.filter((p) => p.bot && !p.left).map((p) => p.id),
    );
    this.botWindows.clear();
    for (const id of ids)
      if (bots.has(id)) this.botWindows.set(id, { key, done: true, at: 0 });
  }
  saveSession(id) {
    this.requireSaveHost(id);
    const s = this.state;
    if (s.pausedAt) return;
    if (s.status === "ended") throw Error("This table has already closed.");
    if (s.rolling) throw Error("Wait for the dice to land before saving.");
    const save = captureRoomSave(s, this.tokens, this.completedBotDecisions());
    if (this.jukebox) {
      save.state.jukeboxSettings = { ...this.jukebox.settings };
      for (const track of this.jukebox.queue)
        game.adjustSongChips(save.state, track.requesterId, track.cost);
    }
    try {
      this.saveStore.write(save);
    } catch {
      throw Error(
        "The table could not be saved. Check the host’s storage and try again.",
      );
    }
    this.state = save.state;
    this.bettingRemainingMs = save.bettingRemainingMs;
    this.jukebox?.reset({ refund: false, restoreDefaults: false });
  }
  resumeSession(id) {
    this.requireSaveHost(id);
    const s = this.state;
    if (!s.pausedAt) return;
    try {
      this.saveStore.remove();
    } catch {
      throw Error(
        "The table could not be resumed. Check the host’s storage and try again.",
      );
    }
    const now = Date.now();
    const completed = this.completedBotDecisions();
    if (Number.isFinite(s.bettingOpenedAt))
      s.bettingOpenedAt += Math.max(0, now - s.pausedAt);
    if (s.status === "playing") s.nextRollAt = now + this.bettingRemainingMs;
    delete s.pausedAt;
    this.bettingRemainingMs = 0;
    this.restoreBotDecisions(completed);
  }
  beginRoll(playerId, gesture) {
    const state = this.state;
    let flight = game.beginRoll(state, playerId, gesture, {
      duration: this.rollDelay,
      deferHouseRules: true,
    });
    const startFlight = () => {
      const now = Date.now();
      flight.settledAt += now - flight.startAt;
      flight.startAt = now;
      state.throw = flight;
      this.timer = this.setTimer(() => {
        this.timer = null;
        if (
          this.closed ||
          this.state !== state ||
          !state.rolling ||
          state.throw?.id !== flight.id
        )
          return;
        const chanceRolls = new Map();
        const announceSettlement =
          state.config.houseRules?.announce &&
          Object.keys(HOUSE_RULES).some(
            (rule) => rule !== "secondWind" && houseRuleAccess(state, rule),
          );
        const settle = () => {
          if (announceSettlement) {
            const preview = game.finishRoll(
              game.snapshot(state, { includeDrinkLedger: false }),
              undefined,
              {
                chanceRolls,
                preview: true,
                deferHouseRules: true,
              },
            );
            // Resolve in settlement order. A payout from one check can make a
            // later check eligible, so inspect the updated preview each time.
            const pending = preview.houseRuleAttempts?.find(
              (attempt) => attempt.hit === undefined,
            );
            if (pending) {
              this.offerHouseRuleRoll(pending, settle);
              return;
            }
          }
          game.finishRoll(state, undefined, { chanceRolls });
          this.broadcast(true);
        };
        settle();
      }, this.rollDelay);
    };
    if (flight.houseRuleAttempt) {
      state.throw = null;
      this.offerHouseRuleRoll(flight.houseRuleAttempt, () => {
        flight = game.applySecondWind(flight);
        startFlight();
        this.broadcast();
      });
    } else startFlight();
  }
  offerHouseRuleRoll(attempt, done) {
    const state = this.state;
    const id = game.uid();
    const people = state.players.filter(
      (p) => !p.left && !p.bot && p.connected,
    );
    const roller = people.length
      ? people[Math.floor((chanceSeed() / 0x100000000) * people.length)]
      : null;
    let home = chanceDiceStart(chanceSeed());
    let promptId = id;
    let retries = 0;
    let landing;

    const setPrompt = (phase, extra) => {
      const { dice, roll, hit, ...details } = attempt;
      const revealed = phase === "revealed";
      state.houseRulePrompt = {
        ...details,
        id: promptId,
        phase,
        rollerId: roller?.id,
        rollerName: roller?.name,
        poses:
          phase === "resolving" || revealed || phase === "cocked"
            ? landing
            : home,
        ...(revealed && { dice, roll, hit }),
        ...extra,
      };
      this.broadcast();
    };
    const advance = (fn, delay) => {
      this.timer = this.setTimer(() => {
        this.timer = null;
        if (!this.closed && this.state === state && state.rolling) fn();
      }, delay);
    };
    const reveal = () => {
      setPrompt("revealed");
      advance(() => {
        delete state.houseRulePrompt;
        done();
      }, HOUSE_RULE_REVEAL_MS);
    };
    const resolve = () => {
      setPrompt("resolving");
      advance(reveal, HOUSE_RULE_REVEAL_PAUSE_MS);
    };
    const retry = () => {
      setPrompt("cocked");
      advance(() => {
        promptId = `${id}:${++retries}`;
        home = chanceDiceStart(chanceSeed());
        waitForThrow();
      }, 800);
    };
    const waitForThrow = () => {
      const launch = ({ poses, velocities, flick, upward } = {}) => {
        this.houseRuleThrow = null;
        const fromGesture = Boolean(poses && velocities);
        let flight;
        if (fromGesture) {
          flight = simulateChanceDrop(poses, velocities, flick, upward);
        } else {
          const seed = chanceSeed();
          for (let i = 0; i < 12; i++) {
            flight = simulateChanceDrop(
              home,
              chanceDiceLaunchVelocities(seed + i),
            );
            if (flight.dice) break;
          }
          if (!flight.dice) {
            // A low, unobstructed fallback hop still uses the original dice
            // orientations and reads the resulting faces from the simulation.
            flight = simulateChanceDrop(home, [
              [0, 1.5, 0, 0, 0, 0],
              [0, 1.6, 0, 0, 0, 0],
            ]);
          }
        }
        const { hops, dice } = flight;
        landing = hops.map(({ frames }) => frames.at(-1));
        if (dice) {
          const roll = dice[0] + dice[1];
          Object.assign(attempt, { dice, roll, hit: roll <= attempt.target });
        }
        const duration = (hops[0].frames.length - 1) * CHANCE_DIE_FRAME_MS;
        this.chanceMotion = null;
        setPrompt("rolling", {
          flight: { startAt: Date.now() + DROP_LEAD_MS, hops },
        });
        advance(dice ? resolve : retry, DROP_LEAD_MS + duration);
      };
      const available = roller?.connected && !roller.left;
      this.houseRuleThrow = available ? launch : null;
      advance(launch, available ? HOUSE_RULE_ROLL_TIMEOUT_MS : 450);
      setPrompt("ready", { canFling: Boolean(available) });
    };
    this.chanceMotion = null;
    setPrompt("entering");
    advance(waitForThrow, HOUSE_RULE_INTRO_MS);
  }
  chanceDiceImpact(client, message, now) {
    const { diceImpact } = message;
    if (
      !Number.isFinite(diceImpact) ||
      diceImpact < 0.85 ||
      now - (client.chanceImpactAt ?? -Infinity) < 70
    )
      return undefined;
    client.chanceImpactAt = now;
    return Math.min(diceImpact, 14);
  }
  receiveHouseRuleMotion(client, message) {
    const prompt = this.state.houseRulePrompt;
    if (
      !this.houseRuleThrow ||
      prompt?.id !== message.promptId ||
      prompt.rollerId !== client.playerId
    )
      return;
    const now = Date.now();
    if (now - (client.chanceMotionAt ?? 0) < SUSPENSION_SEND_MS - 3) return;
    const poses = suspensionPoses(message.poses);
    if (!poses) return;
    client.chanceMotionAt = now;
    this.relayChanceMotion(
      prompt.id,
      poses,
      now,
      this.chanceDiceImpact(client, message, now),
    );
  }
  relayChanceMotion(promptId, poses, now, diceImpact) {
    // Preview samples are transient and bypass the room snapshot.
    const sample = {
      type: "house-rule-motion",
      promptId,
      poses,
      at: now,
    };
    this.chanceMotion = sample;
    const packet =
      diceImpact === undefined ? sample : { ...sample, diceImpact };
    for (const [id, watcher] of this.clients)
      if (!watcher.playerId || watcher.chanceDisplay) this.send(id, packet);
  }
  throwHouseRuleDice(client, message) {
    const prompt = this.state.houseRulePrompt;
    if (!prompt || prompt.id !== message.promptId) return;
    if (prompt.rollerId !== client.playerId)
      throw Error("Only the selected player can throw these dice.");
    if (!this.houseRuleThrow) return;
    const flick = Number.isFinite(message.flick)
      ? Math.max(0, Math.min(1, message.flick))
      : 0;
    const upward = Number.isFinite(message.upward)
      ? Math.max(0, Math.min(1, message.upward))
      : 0;
    const poses = suspensionPoses(message.poses);
    const velocities = suspensionVelocities(message.velocities);
    this.clearTimer(this.timer);
    if (poses && velocities) {
      const now = Date.now();
      this.relayChanceMotion(
        prompt.id,
        poses,
        now,
        this.chanceDiceImpact(client, message, now),
      );
    }
    this.houseRuleThrow({ poses, velocities, flick, upward });
  }
  botsCanAct() {
    return (
      !this.closed &&
      !this.state.pausedAt &&
      this.state.status === "playing" &&
      !this.state.rolling &&
      !this.state.aim?.active &&
      this.state.players.some((p) => !p.left && !p.bot && p.connected)
    );
  }
  botWindowKey() {
    const s = this.state;
    return `${s.createdAt}:${s.bettingOpenedAt}:${s.rolls.length}`;
  }
  botRollDeadline(now = Date.now()) {
    const s = this.state,
      shooter = s.players.find((p) => p.id === s.shooterId && !p.left);
    if (!shooter?.bot || !this.botsCanAct()) {
      this.botTurn = null;
      return null;
    }
    const key = `${this.botWindowKey()}:${shooter.id}`;
    if (this.botTurn?.key !== key)
      this.botTurn = { key, enteredAt: now, retryAt: 0 };
    return Math.max(
      Math.max(s.nextRollAt ?? now, this.botTurn.enteredAt) +
        (s.config.botRollDelaySeconds ?? DEFAULT_BOT_ROLL_DELAY_SECONDS) * 1000,
      this.botTurn.retryAt,
    );
  }
  scheduleBots() {
    this.clearTimer(this.botTimer);
    this.botTimer = null;
    const s = this.state;
    s.botRollAt = null;
    const bots = s.players.filter((p) => p.bot && !p.left);
    const ids = new Set(bots.map((p) => p.id));
    for (const id of this.botWindows.keys())
      if (!ids.has(id)) this.botWindows.delete(id);
    if (!this.botsCanAct() || !bots.length) {
      this.botTurn = null;
      return;
    }
    const now = Date.now(),
      key = this.botWindowKey();
    for (const bot of bots)
      if (this.botWindows.get(bot.id)?.key !== key)
        this.botWindows.set(bot.id, {
          key,
          done: false,
          at: now + 350 + bot.seat * 70,
        });
    const pending = [...this.botWindows.values()].filter(
      (entry) => !entry.done,
    );
    let deadline = this.botRollDeadline(now);
    if (deadline !== null) {
      // Every bot gets its bounded betting decision before the automatic toss.
      deadline = Math.max(deadline, ...pending.map((entry) => entry.at));
      s.botRollAt = deadline;
    }
    const next = Math.min(
      deadline ?? Infinity,
      ...pending.map((entry) => entry.at),
    );
    if (!Number.isFinite(next)) return;
    this.botTimer = this.setTimer(
      () => {
        this.botTimer = null;
        this.runBots();
      },
      Math.max(0, next - now),
    );
    this.botTimer?.unref?.();
  }
  runBots() {
    if (!this.botsCanAct()) {
      this.scheduleBots();
      return;
    }
    const now = Date.now(),
      s = this.state,
      key = this.botWindowKey();
    for (const bot of s.players.filter((p) => p.bot && !p.left)) {
      const window = this.botWindows.get(bot.id);
      if (!window || window.key !== key || window.done || window.at > now)
        continue;
      window.done = true;
      // Decisions are event-driven, bounded, and use exactly the same validated
      // ledger operations as phones. Difficulty never chooses or rewrites dice.
      let actions;
      try {
        actions = planBotActions(s, bot.id, { roundKey: key });
      } catch {
        // A strategy failure skips this window instead of taking down a host.
        continue;
      }
      for (const action of actions.slice(0, 12)) {
        try {
          if (action.type === "bet")
            game.place(s, bot.id, action.betId, action.amount);
          else if (action.type === "remove")
            game.remove(s, bot.id, action.betId);
          else if (action.type === "reup") game.reup(s, bot.id);
          else if (action.type === "bot-drink")
            game.simulateBotDrink(s, bot.id, action.unit, action.quantity);
          else if (action.type === "drink-offer")
            game.requestDrink(s, bot.id, { ...action, kind: "offer" });
        } catch {
          /* A current rule/bank change can invalidate a prepared choice. */
        }
      }
    }
    const deadline = this.botRollDeadline(now);
    if (
      deadline !== null &&
      deadline <= now &&
      ![...this.botWindows.values()].some(
        (entry) => entry.key === key && !entry.done,
      )
    ) {
      const hash = [...`${s.shooterId}:${s.rolls.length}`].reduce(
        (n, c) => (Math.imul(n, 31) + c.charCodeAt(0)) >>> 0,
        0,
      );
      try {
        this.beginRoll(s.shooterId, {
          x: ((hash % 101) / 100 - 0.5) * 1.1,
          power: 0.45 + ((hash >>> 8) % 36) / 100,
        });
      } catch {
        // A genuinely unsettled physical throw may retry, with a bounded pause;
        // no valid face result is ever rejected for a strategy preference.
        this.botTurn.retryAt = now + 1000;
      }
    }
    this.broadcast(true);
  }
  close() {
    this.closed = true;
    this.clearTimer(this.timer);
    this.clearTimer(this.botTimer);
    this.timer = this.botTimer = null;
    this.houseRuleThrow = null;
    this.botWindows.clear();
    this.botTurn = null;
    this.state.botRollAt = null;
    this.clients.clear();
    return this.jukebox?.close();
  }
}
