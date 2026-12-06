import { strToU8, zipSync } from "fflate";
import { money } from "./game.js";
import { assetURL } from "./asset-url.js";
import { signedChips } from "./session-recap.js";

const cream = "#ffefd5";
const green = "#16382f";
const lime = "#dded83";
const coral = "#f5a890";
const plum = "#49223d";
const font = "Manrope, Arial, sans-serif";
const dateLabel = (at) =>
  new Date(at).toLocaleDateString(undefined, { dateStyle: "medium" });
const slug = (name) =>
  name.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "") || "player";

function canvas(width, height) {
  const node = document.createElement("canvas");
  node.width = width;
  node.height = height;
  const ctx = node.getContext("2d");
  if (!ctx) throw Error("This browser cannot draw the recap.");
  return ctx;
}

function line(ctx, value, x, y, size, color, width, bold = true) {
  ctx.fillStyle = color;
  ctx.font = (bold ? 800 : 500) + " " + size + "px " + font;
  ctx.fillText(value, x, y, width);
}

function rect(ctx, x, y, w, h, color) {
  ctx.fillStyle = color;
  ctx.fillRect(x, y, w, h);
}

async function logoImage() {
  await document.fonts?.load("800 32px Manrope");
  const logo = new Image();
  logo.src = assetURL("brand-logo.png");
  await logo.decode();
  return logo;
}

function cardFrame(ctx, logo, recap, player, title, paper, ink) {
  rect(ctx, 0, 0, 1080, 1350, paper);
  ctx.globalAlpha = 0.15;
  for (let y = 4; y < 1350; y += 11)
    for (let x = 4; x < 1080; x += 11) rect(ctx, x, y, 1.2, 1.2, ink);
  ctx.globalAlpha = 1;
  rect(ctx, 70, 66, 940, 2, ink);
  ctx.drawImage(logo, 70, 83, 204, 87);
  ctx.textAlign = "right";
  line(ctx, title.toUpperCase(), 1010, 137, 25, ink, 580);
  ctx.textAlign = "left";
  line(ctx, player.name, 70, 277, 102, ink, 940);
  rect(ctx, 70, 1243, 940, 2, ink);
  line(
    ctx,
    [player.bot && "BOT", player.left && "CASHED OUT"]
      .filter(Boolean)
      .join(" · ") || "CRAPSTV",
    70,
    1290,
    22,
    ink,
    400,
  );
  ctx.textAlign = "right";
  line(
    ctx,
    dateLabel(recap.startedAt) + "  /  " + recap.code,
    1010,
    1290,
    22,
    ink,
    440,
  );
  ctx.textAlign = "left";
}

function cardRows(ctx, rows, y, ink, valueColor = ink) {
  rows.forEach(([label, value], index) => {
    const x = 70 + (index % 2) * 482;
    const top = y + Math.floor(index / 2) * 126;
    rect(ctx, x, top, 458, 2, ink);
    line(ctx, label, x, top + 37, 27, ink, 458);
    line(ctx, value, x, top + 93, 48, valueColor, 458);
  });
}

function ledgerCard(ctx, logo, recap, p) {
  cardFrame(ctx, logo, recap, p, "The final count", lime, green);
  rect(ctx, 70, 332, 940, 216, green);
  line(ctx, signedChips(p.net), 108, 469, 127, lime, 860);
  line(ctx, "NET CHIPS AT THE CHECKPOINT", 111, 516, 25, lime, 855);
  line(ctx, "How it went", 70, 621, 30, green, 440);
  rect(ctx, 70, 645, 940, 181, "#eaf3b3");
  const values = p.history.map(({ net }) => net);
  const [min, max] = values.reduce(
    ([lo, hi], value) => [Math.min(lo, value), Math.max(hi, value)],
    [-100, 100],
  );
  const y = (value) => 810 - ((value - min) * 150) / (max - min);
  rect(ctx, 88, y(0), 904, 1, green);
  ctx.strokeStyle = "#276447";
  ctx.lineWidth = 4;
  ctx.beginPath();
  values.forEach((value, index) => {
    const x = 90 + (900 * index) / Math.max(1, values.length - 1);
    if (index === 0) ctx.moveTo(x, y(value));
    else ctx.lineTo(x, y(value));
  });
  ctx.stroke();
  cardRows(
    ctx,
    [
      ["Final equity", money(p.equity)],
      ["Chips bought in", money(p.buyIn)],
      ["Rolls as shooter", p.turns],
      [
        "Best roll / roughest roll",
        signedChips(p.best) + " / " + signedChips(p.worst),
      ],
    ],
    879,
    green,
  );
}

function formatDrinks(counts) {
  return (
    [
      ["sip", "sip", "sips"],
      ["shot", "shot", "shots"],
      ["finish", "finish", "finishes"],
    ]
      .filter(([unit]) => counts[unit])
      .map(
        ([unit, one, many]) =>
          counts[unit] + " " + (counts[unit] === 1 ? one : many),
      )
      .join(" · ") || "None recorded"
  );
}

function drinksCard(ctx, logo, recap, p) {
  cardFrame(ctx, logo, recap, p, "The drink ledger", coral, plum);
  line(ctx, p.confirmedTotal, 70, 502, 213, plum, 530);
  line(
    ctx,
    p.bot ? "SIMULATED UNITS" : "CONFIRMED IN GAME",
    74,
    557,
    31,
    plum,
    910,
  );
  cardRows(
    ctx,
    [
      ["Verified top-ups", formatDrinks(p.topUps)],
      ["Drinks sent", formatDrinks(p.sent)],
      ["Drinks received", formatDrinks(p.received)],
      ["Assignments completed", formatDrinks(p.completed)],
    ],
    615,
    plum,
  );
  rect(ctx, 70, 899, 940, 157, plum);
  line(
    ctx,
    "TOP SENDER" + (p.topSenders.length > 1 ? "S · TIE" : ""),
    96,
    949,
    25,
    cream,
    880,
  );
  line(
    ctx,
    p.topSenders
      .map(({ name, amount }) => name + " · " + amount)
      .join("  /  ") || "None recorded",
    96,
    1019,
    52,
    cream,
    880,
  );
  if (recap.drinkHistoryPartial)
    line(
      ctx,
      "PARTIAL HISTORY · Drink tracking began after this session started.",
      70,
      1145,
      26,
      plum,
      940,
    );
  line(
    ctx,
    "Totals reflect confirmations and activity recorded by the game.",
    70,
    1197,
    24,
    plum,
    940,
  );
}

function rivalCard(ctx, logo, recap, p) {
  cardFrame(ctx, logo, recap, p, "Table rivalries", green, cream);
  rect(ctx, 70, 330, 940, 238, lime);
  line(ctx, "BIGGEST TWO-WAY RIVALRY", 106, 391, 28, green, 864);
  line(ctx, p.rivalry?.name ?? "No two-way matchup", 106, 473, 75, green, 864);
  if (p.rivalry)
    line(
      ctx,
      money(p.swing) + " in combined chip swings",
      106,
      527,
      31,
      green,
      864,
    );
  const labels = [
    "Won on your rolls",
    "Lost on your rolls",
    "You won on their rolls",
    "You lost on their rolls",
  ];
  p.highlights.forEach((highlight, index) => {
    const x = 70 + (index % 2) * 482;
    const y = 639 + Math.floor(index / 2) * 192;
    rect(ctx, x, y, 458, 2, cream);
    line(ctx, labels[index], x, y + 40, 28, cream, 458);
    line(
      ctx,
      highlight?.name ?? "No recorded swing",
      x,
      y + 88,
      35,
      cream,
      458,
    );
    if (highlight)
      line(
        ctx,
        signedChips(highlight.amount * (index % 2 ? -1 : 1)),
        x,
        y + 151,
        57,
        lime,
        458,
      );
  });
  line(
    ctx,
    "Chip wins and losses are grouped by who threw the dice.",
    70,
    1155,
    25,
    cream,
    940,
  );
}

function png(node) {
  return new Promise((resolve, reject) =>
    node.toBlob(
      (blob) =>
        blob ? resolve(blob) : reject(Error("PNG export is unavailable.")),
      "image/png",
    ),
  );
}

export async function playerCards(recap, players = recap.people) {
  const logo = await logoImage();
  const context = canvas(1080, 1350);
  const files = {};
  const sheets = [
    ["01 The final count", ledgerCard],
    ...(recap.drinking ? [["02 The drink ledger", drinksCard]] : []),
    ["03 Table rivalries", rivalCard],
  ];
  for (const player of players) {
    const seat = recap.people.indexOf(player) + 1;
    const folder = String(seat).padStart(2, "0") + " " + slug(player.name);
    for (const [label, render] of sheets) {
      render(context, logo, recap, player);
      const blob = await png(context.canvas);
      files[folder + "/" + label + ".png"] = new Uint8Array(
        await blob.arrayBuffer(),
      );
    }
  }
  files["Read me.txt"] = strToU8(
    "CrapsTV · Play cards\nRoom " +
      recap.code +
      " · " +
      dateLabel(recap.startedAt) +
      "\n",
  );
  return new Blob([zipSync(files, { level: 0 })], { type: "application/zip" });
}

function sceneText(
  tag,
  title,
  detail,
  metric,
  paper = green,
  ink = cream,
  accent = lime,
) {
  return { tag, title, detail, metric, paper, ink, accent };
}

export function recapScenes(recap) {
  const minutes = recap.rollMinutes;
  const duration = [
    minutes >= 60 && Math.floor(minutes / 60) + "h",
    (minutes % 60) + "m",
  ]
    .filter(Boolean)
    .join(" ");
  const scenes = [
    sceneText(
      dateLabel(recap.startedAt),
      "The last roll.",
      "CrapsTV session recap",
      "",
    ),
    sceneText(
      "THE WHOLE TABLE",
      recap.rolls + (recap.rolls === 1 ? " roll." : " rolls."),
      recap.people.length +
        " players · " +
        duration +
        " from first to last roll",
      recap.points + " points made  /  " + recap.sevenOuts + " seven-outs",
      lime,
      green,
      green,
    ),
  ];
  if (recap.favorite) {
    const [value, count] = recap.favorite;
    scenes.push(
      sceneText(
        "THE DICE HAD A FAVORITE",
        "The table liked " + value + ".",
        "It came up " + count + " " + (count === 1 ? "time." : "times."),
        "",
        coral,
        plum,
        plum,
      ),
    );
  }
  if (recap.leadSender) {
    const p = recap.leadSender;
    scenes.push(
      sceneText(
        "THE DRINK LEDGER",
        p.name + " sent " + p.sentTotal + ".",
        p.bot
          ? "The bot was buying rounds."
          : "The table’s busiest drink sender.",
        recap.drinkHistoryPartial
          ? "In the retained ledger"
          : "Drink units sent in game",
        coral,
        plum,
        plum,
      ),
    );
  }
  if (recap.rivalry) {
    const p = recap.rivalry;
    scenes.push(
      sceneText(
        "RIVALRY OF THE NIGHT",
        p.name + " vs. " + p.rivalry.name,
        "Every throw felt personal.",
        money(p.swing) + " in two-way chip swings",
        plum,
        cream,
        lime,
      ),
    );
  }
  if (recap.biggestWin) {
    const win = recap.biggestWin;
    scenes.push(
      sceneText(
        "THE HIGH POINT",
        win.name + " caught a break.",
        "Biggest win · Roll " + win.roll,
        signedChips(win.delta),
      ),
    );
  }
  if (recap.last) {
    const last = recap.last;
    const swing = [...(last.events ?? [])].sort(
      (a, b) => Math.abs(b.delta) - Math.abs(a.delta),
    )[0];
    const name = recap.people.find((p) => p.id === swing?.playerId)?.name;
    const shooter = recap.people.find((p) => p.id === last.shooterId)?.name;
    scenes.push({
      ...sceneText(
        "THE LAST ROLL · #" + last.index,
        name && swing.delta
          ? name + (swing.delta < 0 ? " felt that." : " got a last word.")
          : "The dice had one more.",
        shooter
          ? shooter +
              " threw " +
              last.dice.join(" + ") +
              " = " +
              last.total +
              "."
          : "The table rolled " + last.total + ".",
        name && swing.delta ? signedChips(swing.delta) : "",
        green,
        cream,
        swing?.delta < 0 ? coral : lime,
      ),
      effect: swing?.delta < 0 ? "crowd-groan" : "crowd-cheer",
    });
  }
  const leaders = recap.ranking
    .slice(0, 3)
    .map((p) => p.name + " " + signedChips(p.net));
  scenes.push(
    sceneText(
      "THE CHIP COUNT",
      "Last call.",
      leaders.join("   /   "),
      "Net chips at the checkpoint",
      lime,
      green,
      green,
    ),
  );
  scenes.push(
    sceneText(
      "CRAPSTV",
      "Same table next time?",
      recap.people.map((p) => p.name).join("  ·  "),
      "",
    ),
  );
  return scenes;
}

function paintScene(ctx, scene, index, seconds, logo) {
  rect(ctx, 0, 0, 1280, 720, scene.paper);
  ctx.strokeStyle = scene.ink;
  ctx.globalAlpha = 0.27;
  ctx.lineWidth = 2;
  ctx.strokeRect(27, 25, 1226, 670);
  ctx.lineWidth = 8;
  for (const offset of [0, 19, 37]) {
    ctx.beginPath();
    ctx.arc(
      index % 2 ? 1225 : 1150,
      index % 2 ? 720 : 40,
      270 + offset,
      0,
      Math.PI * 2,
    );
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
  line(ctx, scene.tag.toUpperCase(), 84, 95, 24, scene.ink, 1100);
  const entrance = Math.max(0, Math.min(1, seconds * 3.2));
  const lift = 24 * (1 - entrance) ** 2;
  if (index === 0) ctx.drawImage(logo, 414, 129, 452, 193);
  const titleY = index === 0 ? 440 : 361;
  ctx.textAlign = index === 0 ? "center" : "left";
  const x = index === 0 ? 640 : 84;
  ctx.globalAlpha = entrance;
  line(ctx, scene.title, x, titleY + lift, 110, scene.ink, 1112);
  line(ctx, scene.detail, x, titleY + 90 + lift, 40, scene.ink, 1112);
  ctx.globalAlpha = Math.max(0, Math.min(1, (seconds - 0.5) * 4));
  line(ctx, scene.metric, x, titleY + 177, 53, scene.accent, 1112);
  ctx.globalAlpha = 1;
  ctx.textAlign = "left";
}

const MIME_TYPES = [
  "video/mp4;codecs=avc1.42001f,mp4a.40.2",
  "video/mp4;codecs=avc1,mp4a.40.2",
  "video/webm;codecs=vp8,opus",
  "video/webm",
  "video/mp4",
];
export const supportsRecapVideo = () =>
  typeof MediaRecorder !== "undefined" &&
  typeof HTMLCanvasElement.prototype.captureStream === "function" &&
  MIME_TYPES.some((format) => MediaRecorder.isTypeSupported(format));

async function loadSound(audio, file) {
  const response = await fetch(
    new URL("audio/table/" + file + ".mp3", document.baseURI),
  );
  if (!response.ok) throw Error("Recap audio unavailable.");
  return audio.decodeAudioData(await response.arrayBuffer());
}

export async function recordRecap(recap, progress, signal) {
  if (!supportsRecapVideo())
    throw Error(
      "Use a browser with video recording support to make the recap.",
    );
  signal.throwIfAborted();
  const scenes = recapScenes(recap);
  const secondsPerScene = 3.5;
  const duration = secondsPerScene * scenes.length;
  const audio = typeof AudioContext === "function" ? new AudioContext() : null;
  let stream;
  try {
    // Resume during the click so gesture-gated devices can render the soundtrack.
    const resumed = audio?.resume();
    const logo = await logoImage();
    const ctx = canvas(1280, 720);
    paintScene(ctx, scenes[0], 0, 0, logo);
    stream = ctx.canvas.captureStream(30);
    const destination = audio?.createMediaStreamDestination();
    const cues = ["bossa", "dice-1", "crowd-cheer", "crowd-groan"];
    const sounds = await Promise.all(
      cues.map((file) =>
        audio ? loadSound(audio, file).catch(() => null) : null,
      ),
    );
    if (
      audio &&
      (await Promise.race([
        resumed.then(
          () => true,
          () => false,
        ),
        new Promise((resolve) => setTimeout(() => resolve(false), 500)),
      ]))
    ) {
      for (const track of destination.stream.getAudioTracks())
        stream.addTrack(track);
    }
    signal.throwIfAborted();
    let recorder;
    for (const mimeType of MIME_TYPES) {
      if (!MediaRecorder.isTypeSupported(mimeType)) continue;
      try {
        recorder = new MediaRecorder(stream, {
          mimeType,
          videoBitsPerSecond: 2500000,
        });
        break;
      } catch {
        /* Mobile browsers can advertise unsupported stream formats. */
      }
    }
    if (!recorder) throw Error("This device could not encode the recap video.");
    const chunks = [];
    let animation;
    function play(key, at, volume, loop = false) {
      const buffer = sounds[cues.indexOf(key)];
      if (!buffer || audio.state !== "running") return;
      const source = audio.createBufferSource();
      const gain = audio.createGain();
      source.buffer = buffer;
      source.loop = loop;
      gain.gain.value = volume;
      source.connect(gain).connect(destination);
      source.start(at);
      if (loop) source.stop(at + duration);
    }
    return await new Promise((resolve, reject) => {
      let tabHidden = false;
      let lastProgress = -1;
      function stop() {
        cancelAnimationFrame(animation);
        if (recorder.state !== "inactive") recorder.stop();
      }
      function checkVisibility() {
        if (document.visibilityState !== "hidden") return;
        tabHidden = true;
        stop();
      }
      signal.addEventListener("abort", stop, { once: true });
      document.addEventListener("visibilitychange", checkVisibility);
      recorder.ondataavailable = (event) => {
        if (event.data.size) chunks.push(event.data);
      };
      recorder.onerror = (event) => {
        stop();
        reject(event.error);
      };
      recorder.onstop = () => {
        signal.removeEventListener("abort", stop);
        document.removeEventListener("visibilitychange", checkVisibility);
        if (signal.aborted) return reject(signal.reason);
        if (tabHidden)
          return reject(
            Error(
              "Keep the recap window visible while recording, then try again.",
            ),
          );
        const type = recorder.mimeType || chunks[0]?.type || "video/webm";
        const blob = new Blob(chunks, { type });
        if (!blob.size)
          return reject(Error("The device returned an empty video."));
        resolve({ blob, extension: type.includes("mp4") ? "mp4" : "webm" });
      };
      recorder.start(1000);
      const start = performance.now();
      if (audio && stream.getAudioTracks().length) {
        const at = audio.currentTime + 0.03;
        play("bossa", at, 0.65, true);
        play("dice-1", at + 0.36, 0.5);
        scenes.forEach((scene, index) => {
          if (scene.effect)
            play(scene.effect, at + index * secondsPerScene + 0.7, 0.45);
        });
      }
      function frame(now) {
        const elapsed = Math.max(0, (now - start) / 1000);
        const index = Math.min(
          scenes.length - 1,
          Math.floor(elapsed / secondsPerScene),
        );
        paintScene(
          ctx,
          scenes[index],
          index,
          elapsed - index * secondsPerScene,
          logo,
        );
        if (elapsed - lastProgress >= 0.2 || elapsed >= duration) {
          progress(Math.min(1, elapsed / duration));
          lastProgress = elapsed;
        }
        if (elapsed >= duration) stop();
        else animation = requestAnimationFrame(frame);
      }
      animation = requestAnimationFrame(frame);
    });
  } finally {
    stream?.getTracks().forEach((track) => track.stop());
    await audio?.close().catch(() => {});
  }
}
