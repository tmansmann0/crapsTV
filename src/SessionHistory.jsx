import { useEffect, useMemo, useRef, useState } from "react";
import { Download, Film, RefreshCw, X } from "lucide-react";
import { sessionRecap, signedChips } from "./session-recap.js";
import {
  playerCards,
  recordRecap,
  supportsRecapVideo,
} from "./session-recap-media.js";
import "./session-history.css";

const dateLabel = (time) =>
  new Date(time).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
const isAndroidApp = () => navigator.userAgent.includes(" CrapsTVAndroid");
const amountLabel = (count, noun) =>
  count + " " + noun + (count === 1 ? "" : "s");

function saveToAndroid(blob, name) {
  if (blob.size > 64 * 1024 * 1024)
    throw Error("This file is too large to save from the app.");
  const reader = new FileReader();
  reader.onload = () => {
    window.crapsTVRecapBytes = reader.result.split(",")[1];
    location.href =
      "crapstv://host/recap-download?name=" + encodeURIComponent(name);
  };
  reader.readAsDataURL(blob);
}

export default function SessionHistory({
  device,
  currentOnly,
  data,
  send,
  onClose,
}) {
  const dialog = useRef(null);
  const controller = useRef(null);
  const [selected, setSelected] = useState("");
  const [seat, setSeat] = useState("");
  const [busy, setBusy] = useState("");
  const [progress, setProgress] = useState(0);
  const [notice, setNotice] = useState("");
  const [download, setDownload] = useState(null);
  const archive = data.archive?.summary.id === selected ? data.archive : null;
  const recap = useMemo(() => archive && sessionRecap(archive), [archive]);

  useEffect(() => {
    dialog.current.showModal();
    send({ type: "session-history" });
    return () => controller.current?.abort();
  }, []);
  useEffect(() => {
    return () => {
      if (download) URL.revokeObjectURL(download.url);
    };
  }, [download]);

  async function prepare(kind) {
    const task = new AbortController();
    controller.current = task;
    setBusy(kind);
    setProgress(0);
    setNotice("");
    setDownload(null);
    const prefix = "CrapsTV-" + recap.id;
    try {
      let blob, name;
      if (kind === "video") {
        const result = await recordRecap(recap, setProgress, task.signal);
        blob = result.blob;
        name = prefix + "-The-Last-Roll." + result.extension;
      } else if (kind === "cards") {
        const players = seat
          ? recap.people.filter((p) => p.id === seat)
          : recap.people;
        blob = await playerCards(recap, players);
        name = prefix + "-play-cards.zip";
      } else {
        blob = new Blob([JSON.stringify(archive, null, 2)], {
          type: "application/json",
        });
        name = prefix + "-session.json";
      }
      if (!task.signal.aborted)
        setDownload({ blob, name, url: URL.createObjectURL(blob) });
    } catch (error) {
      if (!task.signal.aborted)
        setNotice(error?.message || "The recap could not be generated.");
    } finally {
      if (!task.signal.aborted) setBusy("");
    }
  }

  return (
    <dialog
      ref={dialog}
      className="session-history"
      aria-labelledby="session-history-title"
      onClose={onClose}
    >
      <header>
        <div>
          <p className="eyebrow">CRAPSTV · THE LAST ROLL</p>
          <h2 id="session-history-title">Session history</h2>
        </div>
        <button
          type="button"
          className="icon-button"
          aria-label="Close session history"
          onClick={onClose}
        >
          <X size={20} />
        </button>
      </header>
      <div className="session-history-body">
        {currentOnly && (
          <p>Open this on the hosting device to browse earlier sessions.</p>
        )}
        {data.warning && <p role="status">{data.warning}</p>}
        {data.error && <p role="alert">{data.error}</p>}
        {data.sessions === null && !data.error && (
          <p role="status">Reading session history…</p>
        )}
        {data.sessions?.length === 0 && (
          <p>No sessions yet. History starts when the table opens for play.</p>
        )}
        {!!data.sessions?.length && (
          <div className="session-history-picker">
            <label>
              {device ? "Saved sessions" : "Your table"}
              <select
                value={selected}
                disabled={!!busy}
                onChange={(event) => {
                  const sessionId = event.target.value;
                  setSelected(sessionId);
                  setSeat("");
                  setDownload(null);
                  setNotice("");
                  if (sessionId) send({ type: "session-archive", sessionId });
                }}
              >
                <option value="">Choose a session</option>
                {data.sessions.map((item) => (
                  <option value={item.id} key={item.id}>
                    {dateLabel(item.startedAt)} ·{" "}
                    {amountLabel(item.rolls, "roll")}
                  </option>
                ))}
              </select>
            </label>
            <button
              className="icon-button"
              type="button"
              aria-label="Refresh session history"
              disabled={!!busy}
              onClick={() => {
                send({ type: "session-history" });
                if (selected)
                  send({ type: "session-archive", sessionId: selected });
              }}
            >
              <RefreshCw size={18} />
            </button>
          </div>
        )}
        {!!selected && !recap && !data.error && (
          <p role="status">Opening the saved session…</p>
        )}
        {recap && (
          <>
            <div className="session-history-summary">
              <b>{amountLabel(recap.rolls, "roll")}</b>
              <span>{amountLabel(recap.people.length, "player")}</span>
              <span>{recap.endedAt ? "Finished" : "Latest checkpoint"}</span>
            </div>
            <ol
              className="session-history-ranks"
              aria-label="Net chip standings"
            >
              {recap.ranking.map((p) => (
                <li key={p.id}>
                  <span>
                    {p.name}
                    {p.bot ? " · Bot" : p.left ? " · Cashed out" : ""}
                  </span>
                  <strong>{signedChips(p.net)}</strong>
                </li>
              ))}
            </ol>
            <label className="session-history-seat">
              Play cards
              <select
                value={seat}
                disabled={!!busy}
                onChange={(event) => setSeat(event.target.value)}
              >
                <option value="">Everyone</option>
                {recap.people.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
            <div className="session-history-actions">
              <button
                type="button"
                className="button dark"
                disabled={!!busy}
                onClick={() => prepare("cards")}
              >
                Make play cards
              </button>
              <button
                type="button"
                className="button outline"
                disabled={!!busy || !supportsRecapVideo()}
                onClick={() => prepare("video")}
              >
                <Film size={16} /> Make recap video
              </button>
              <button
                type="button"
                className="button outline"
                disabled={!!busy}
                onClick={() => prepare("data")}
              >
                Export session data
              </button>
            </div>
            {!supportsRecapVideo() && (
              <p>
                This browser can save play cards and data. Open the table in a
                browser with video recording support for the recap.
              </p>
            )}
            {busy === "video" && (
              <label className="session-history-progress">
                Making the video. Keep this window open.
                <progress value={progress} max={1} />
              </label>
            )}
            {busy && busy !== "video" && <p role="status">Preparing files…</p>}
            {download &&
              (isAndroidApp() ? (
                <button
                  type="button"
                  className="button dark session-history-save"
                  onClick={() => {
                    try {
                      saveToAndroid(download.blob, download.name);
                    } catch (error) {
                      setNotice(error.message);
                    }
                  }}
                >
                  <Download size={16} /> Save{" "}
                  {download.name.split(".").at(-1).toUpperCase()}
                </button>
              ) : (
                <a
                  className="button dark session-history-save"
                  href={download.url}
                  download={download.name}
                >
                  <Download size={16} /> Save{" "}
                  {download.name.split(".").at(-1).toUpperCase()}
                </a>
              ))}
            {notice && <p role="alert">{notice}</p>}
          </>
        )}
      </div>
    </dialog>
  );
}
