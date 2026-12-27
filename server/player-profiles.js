import fs from "node:fs";
import path from "node:path";
import {
  createHash,
  randomBytes,
  randomUUID,
  scrypt,
  timingSafeEqual,
} from "node:crypto";
import { promisify } from "node:util";

const derivePin = promisify(scrypt);
const sessionAgeSeconds = 90 * 24 * 60 * 60;
const attemptWindowMs = 60_000;
const cookieName = "crapstv_profile";
const authRoute = "/api/player-profile";
const digest = (value) => createHash("sha256").update(value).digest("hex");
const blankLibrary = () => ({ saved: [], liked: [], playlists: [] });

export class PlayerProfiles {
  constructor(file) {
    this.file = file;
    this.profiles = [];
    this.attempts = new Map();
    this.verifying = 0;
    try {
      const data = JSON.parse(fs.readFileSync(file, "utf8"));
      if (data.version !== 1 || !Array.isArray(data.profiles))
        throw Error("The player profile store could not be read.");
      this.profiles = data.profiles;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }

  update(profile) {
    const profiles = this.profiles.some(({ id }) => id === profile.id)
      ? this.profiles.map((current) =>
          current.id === profile.id ? profile : current,
        )
      : [...this.profiles, profile];
    fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    const temporary = `${this.file}.${randomUUID()}.tmp`;
    try {
      const descriptor = fs.openSync(temporary, "wx", 0o600);
      try {
        fs.writeFileSync(descriptor, JSON.stringify({ version: 1, profiles }));
        fs.fsyncSync(descriptor);
      } finally {
        fs.closeSync(descriptor);
      }
      fs.renameSync(temporary, this.file);
    } finally {
      fs.rmSync(temporary, { force: true });
    }
    this.profiles = profiles;
  }

  allowAttempt(address, name, now) {
    for (const [key, attempt] of this.attempts)
      if (attempt.until <= now) this.attempts.delete(key);
    const limits = [
      [`address:${address}`, 12],
      [`profile:${name}`, 6],
    ];
    if (
      this.verifying >= 4 ||
      limits.some(([key, max]) => this.attempts.get(key)?.count >= max)
    )
      throw Error("Too many attempts. Try again in a minute.");
    for (const [key] of limits) {
      const attempt = this.attempts.get(key);
      this.attempts.set(key, {
        count: (attempt?.count ?? 0) + 1,
        until: attempt?.until ?? now + attemptWindowMs,
      });
    }
  }

  async authenticate({ name, pin, create }, address) {
    const displayName = typeof name === "string" ? name.trim() : "";
    if (
      !displayName ||
      displayName.length > 20 ||
      /[\u0000-\u001f\u007f]/u.test(displayName)
    )
      throw Error("Enter a name of up to 20 characters.");
    if (typeof pin !== "string" || !/^[0-9]{4,8}$/.test(pin))
      throw Error("Enter a 4–8 digit PIN.");
    const key = displayName.toLowerCase();
    const now = Date.now();
    this.allowAttempt(address, key, now);
    let profile = this.profiles.find((entry) => entry.key === key);
    const salt = profile?.salt ?? randomBytes(16).toString("hex");
    this.verifying++;
    let pinHash;
    try {
      pinHash = await derivePin(pin, salt, 32);
    } finally {
      this.verifying--;
    }
    // Recheck after hashing so concurrent signups cannot reserve the same name.
    const latest = this.profiles.find((entry) => entry.key === key);
    if (create === true) {
      if (latest)
        throw Error("That name already has a profile. Sign in with its PIN.");
      if (this.profiles.length >= 250)
        throw Error("This host has reached its profile limit.");
      profile = {
        id: randomUUID(),
        key,
        name: displayName,
        salt,
        pinHash: pinHash.toString("hex"),
        sessions: [],
        library: blankLibrary(),
      };
    } else {
      if (
        !profile ||
        !latest ||
        !timingSafeEqual(pinHash, Buffer.from(profile.pinHash, "hex"))
      )
        throw Error("That name and PIN did not match a profile.");
      profile = latest;
    }
    const token = randomBytes(32).toString("hex");
    const sessions = profile.sessions
      .filter(({ expiresAt }) => expiresAt > now)
      .slice(-9);
    sessions.push({
      hash: digest(token),
      expiresAt: now + sessionAgeSeconds * 1000,
    });
    this.update({ ...profile, sessions });
    return token;
  }

  session(req) {
    const cookie = req.headers.cookie
      ?.split(";")
      .map((part) => part.trim())
      .find((part) => part.startsWith(`${cookieName}=`));
    const token = cookie?.slice(cookieName.length + 1);
    return token && /^[0-9a-f]{64}$/.test(token) ? digest(token) : null;
  }

  resolve(hash) {
    if (!hash) return null;
    const now = Date.now();
    return (
      this.profiles.find((profile) =>
        profile.sessions.some(
          (session) => session.hash === hash && session.expiresAt > now,
        ),
      ) ?? null
    );
  }

  seats(tableId) {
    return this.profiles
      .filter((profile) => profile.seat?.tableId === tableId)
      .map((profile) => [profile.seat.playerId, profile.id]);
  }

  linkSeat(profile, tableId, playerId) {
    this.update({ ...profile, seat: { tableId, playerId } });
  }

  changeLibrary(hash, edit) {
    const profile = this.resolve(hash);
    if (!profile) throw Error("Sign in again to open your library.");
    const library = structuredClone(profile.library);
    edit(library);
    this.update({ ...profile, library });
  }

  async handle(req, res, onSignOut) {
    const reply = (status, body) => {
      res.writeHead(status, {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
      });
      res.end(JSON.stringify(body));
    };
    if (req.method !== "POST") return reply(405, { error: "Use POST." });
    try {
      if (
        (req.headers.origin &&
          new URL(req.headers.origin).host !== req.headers.host) ||
        !/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"] ?? "")
      )
        return reply(403, { error: "This profile request is unavailable." });

      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size <= 2048) chunks.push(chunk);
      }
      if (size > 2048)
        return reply(413, { error: "Profile request is too large." });
      const message = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      if (!message || typeof message !== "object" || Array.isArray(message))
        return reply(400, { error: "Choose a profile action." });
      const cookieFlags = `Path=/; HttpOnly; SameSite=Strict${req.socket.encrypted ? "; Secure" : ""}`;
      let cookie;
      if (message.action === "sign-out") {
        const hash = this.session(req);
        const profile = this.resolve(hash);
        if (profile)
          this.update({
            ...profile,
            sessions: profile.sessions.filter(
              (session) => session.hash !== hash,
            ),
          });
        if (hash) onSignOut?.(hash);
        cookie = `${cookieName}=; Max-Age=0; ${cookieFlags}`;
      } else if (message.action === "sign-in" || message.action === "create") {
        const token = await this.authenticate(
          {
            name: message.name,
            pin: message.pin,
            create: message.action === "create",
          },
          req.socket.remoteAddress,
        );
        const age =
          message.remember === false ? "" : `; Max-Age=${sessionAgeSeconds}`;
        cookie = `${cookieName}=${token}${age}; ${cookieFlags}`;
      } else return reply(400, { error: "Choose a profile action." });
      res.setHeader("Set-Cookie", cookie);
      return reply(200, { ok: true });
    } catch (error) {
      return reply(400, {
        error:
          error.code || error instanceof SyntaxError
            ? "The profile request could not be completed."
            : error.message,
      });
    }
  }
}

export { authRoute as playerProfileRoute };
