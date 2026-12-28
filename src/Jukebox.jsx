import { useEffect, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Bookmark,
  ChevronDown,
  Disc3,
  Heart,
  ListMusic,
  ListPlus,
  Music2,
  Pause,
  Play,
  Search,
  SlidersHorizontal,
  Sparkles,
  SkipForward,
  X,
} from "lucide-react";
import { money } from "./game.js";
import { playlistRequestTracks } from "./music-library.js";
import "./jukebox.css";

const REQUEST_MODES = {
  open: "Automatic",
  approval: "Host approval",
  off: "Paused",
};

function Track({ track, requester = false }) {
  const minutes = Math.floor(track.duration / 60);
  const seconds = String(track.duration % 60).padStart(2, "0");
  return (
    <span className="jukebox-track">
      <strong>{track.title}</strong>
      <small>
        {[
          track.artist,
          `${minutes}:${seconds}`,
          requester && `From ${track.requester}`,
        ]
          .filter(Boolean)
          .join(" · ")}
      </small>
    </span>
  );
}

function TrackActions({ track, library, connected, edit, similar }) {
  const [adding, setAdding] = useState(false);
  const [playlistId, setPlaylistId] = useState("");
  const [name, setName] = useState("");
  const saved = library?.saved.some(({ id }) => id === track.id);
  const liked = library?.liked.some(({ id }) => id === track.id);

  return (
    <div className="jukebox-track-actions">
      <div className="jukebox-action-row">
        {library && (
          <>
            <button
              type="button"
              className="jukebox-button"
              disabled={!connected}
              aria-label={
                saved ? `Unsave ${track.title}` : `Save ${track.title}`
              }
              aria-pressed={saved}
              onClick={() => edit("save", { trackId: track.id, value: !saved })}
            >
              <Bookmark size={16} aria-hidden="true" />{" "}
              {saved ? "Saved" : "Save"}
            </button>
            <button
              type="button"
              className="jukebox-icon"
              disabled={!connected}
              aria-label={
                liked ? `Unlike ${track.title}` : `Like ${track.title}`
              }
              aria-pressed={liked}
              onClick={() => edit("like", { trackId: track.id, value: !liked })}
            >
              <Heart size={17} />
            </button>
            <button
              type="button"
              className="jukebox-button"
              disabled={!connected}
              aria-label={`Add ${track.title} to playlist`}
              aria-expanded={adding}
              onClick={() => setAdding(!adding)}
            >
              <ListPlus size={17} aria-hidden="true" /> Add to playlist
            </button>
          </>
        )}
        {similar}
      </div>
      {adding && library && (
        <form
          className="jukebox-playlist-picker"
          onSubmit={(event) => {
            event.preventDefault();
            if (playlistId === "new")
              edit("create-playlist", { name, trackId: track.id });
            else edit("add-to-playlist", { playlistId, trackId: track.id });
            setAdding(false);
            setName("");
          }}
        >
          <label>
            Playlist
            <select
              aria-label="Playlist"
              value={playlistId}
              onChange={(event) => setPlaylistId(event.target.value)}
              required
            >
              <option value="">Choose playlist</option>
              {library.playlists.map((playlist) => (
                <option key={playlist.id} value={playlist.id}>
                  {playlist.name}
                </option>
              ))}
              <option value="new">New playlist</option>
            </select>
          </label>
          {playlistId === "new" && (
            <label>
              Playlist name
              <input
                value={name}
                onChange={(event) => setName(event.target.value)}
                maxLength={40}
                required
              />
            </label>
          )}
          <button
            type="submit"
            className="jukebox-button"
            disabled={!connected}
          >
            Add song
          </button>
        </form>
      )}
    </div>
  );
}

export default function Jukebox({
  state,
  search,
  suggestions,
  isHost,
  connected,
  bank,
  playerId,
  library,
  profileControls,
  playing,
  inline = false,
  send,
  onClose,
}) {
  const dialog = useRef(null);
  const suggestedNext = useRef(null);
  const [query, setQuery] = useState("");
  const [libraryTab, setLibraryTab] = useState("saved");
  useEffect(() => {
    if (!inline) dialog.current.showModal();
  }, [inline]);
  useEffect(() => {
    if (suggestions.pending)
      suggestedNext.current?.scrollIntoView({ block: "nearest" });
  }, [suggestions.pending]);
  const queued = new Set([
    state.current?.id,
    ...state.queue.map((track) => track.id),
  ]);
  const control = (action, payload) =>
    send({ type: "jukebox-control", action, ...payload });
  const canRequest = connected && state.mode !== "off";
  const canQueue =
    canRequest && (state.cost === 0 || (playing && bank >= state.cost));
  const canSearch =
    canRequest &&
    !search.pending &&
    !search.queueing &&
    query.trim().length >= 2;
  const edit = (action, payload) =>
    send({ type: "jukebox-library", action, ...payload });
  const findSimilar = (track) =>
    state.suggestionsAvailable && (
      <button
        type="button"
        className="jukebox-button jukebox-similar"
        disabled={!canRequest || suggestions.pending}
        aria-label={`Find songs similar to ${track.title}`}
        onClick={() => send({ type: "jukebox-suggest", trackId: track.id })}
      >
        <Sparkles size={15} aria-hidden="true" /> Find similar
      </button>
    );
  const trackActions = (track) =>
    (library || state.suggestionsAvailable) && (
      <TrackActions
        track={track}
        library={library}
        connected={connected}
        edit={edit}
        similar={findSimilar(track)}
      />
    );
  const trackRow = (track, playlistId) => (
    <li key={track.id}>
      <Track track={track} />
      <button
        className="jukebox-button"
        type="button"
        disabled={!canQueue || !!search.queueing || queued.has(track.id)}
        aria-label={`Queue ${track.title}`}
        onClick={() =>
          send({ type: "jukebox-request", trackId: track.id, cost: state.cost })
        }
      >
        {search.queueing === track.id
          ? "Queueing…"
          : queued.has(track.id)
            ? "Queued"
            : "Queue"}
      </button>
      {trackActions(track)}
      {playlistId && (
        <button
          type="button"
          className="jukebox-button playlist-remove"
          disabled={!connected}
          aria-label={`Remove ${track.title} from playlist`}
          onClick={() =>
            edit("add-to-playlist", {
              playlistId,
              trackId: track.id,
              value: false,
            })
          }
        >
          Remove from playlist
        </button>
      )}
    </li>
  );
  const content = (
    <>
      <header className="jukebox-heading">
        <span className="jukebox-mark">
          <Music2 size={20} aria-hidden="true" />
        </span>
        <div>
          <h2 id="jukebox-title">Music requests</h2>
          <p className="jukebox-price">
            {state.cost
              ? `${money(state.cost)} in chips per song`
              : "Free requests"}
            {" · "}Up to {state.limit} queued per player
          </p>
        </div>
        {!inline && (
          <button
            type="button"
            className="jukebox-icon"
            aria-label="Close music requests"
            onClick={onClose}
          >
            <X size={22} />
          </button>
        )}
      </header>
      {profileControls && (
        <div className="jukebox-profile">
          {library ? (
            <strong>My music</strong>
          ) : (
            <span>Save songs and make playlists</span>
          )}
          {profileControls}
        </div>
      )}
      <form
        className="jukebox-search"
        role="search"
        onSubmit={(event) => {
          event.preventDefault();
          if (canSearch) send({ type: "jukebox-search", query });
        }}
      >
        <label className="jukebox-field">
          <Search size={19} aria-hidden="true" />
          <input
            type="search"
            aria-label="Search YouTube by song or artist"
            placeholder="Song or artist"
            value={query}
            maxLength={100}
            autoComplete="off"
            enterKeyHint="search"
            onChange={(event) => setQuery(event.target.value)}
            disabled={!canRequest}
          />
        </label>
        <button
          type="submit"
          className="jukebox-button jukebox-search-button"
          disabled={!canSearch}
        >
          Search
        </button>
      </form>
      <div className="jukebox-status" aria-live="polite">
        {!!search.error && <p role="alert">{search.error}</p>}
        {search.notice && <p>{search.notice}</p>}
        {search.pending && <p>Searching YouTube…</p>}
        {!search.pending && search.tracks?.length === 0 && (
          <p>No matching tracks.</p>
        )}
        {!canRequest && (
          <p>
            {connected
              ? "The host paused new requests."
              : "Reconnecting to the table…"}
          </p>
        )}
        {canRequest && !canQueue && (
          <p>
            {playing
              ? "You need more available chips to queue a song."
              : "Songs can be purchased once the table opens."}
          </p>
        )}
      </div>
      {(state.current || state.paused) && (
        <section className="jukebox-now" aria-labelledby="jukebox-playing">
          <span className="jukebox-disc">
            <Disc3 size={23} aria-hidden="true" />
          </span>
          <div>
            <h3 id="jukebox-playing">
              {state.paused ? "Playback paused" : "Now playing"}
            </h3>
            {state.current && <Track track={state.current} requester />}
          </div>
          {isHost && (
            <div className="jukebox-playback">
              <button
                type="button"
                className="jukebox-icon"
                aria-label={state.paused ? "Play music" : "Pause music"}
                disabled={!connected || state.pausePending}
                onClick={() => control(state.paused ? "play" : "pause")}
              >
                {state.paused ? <Play size={20} /> : <Pause size={20} />}
              </button>
              {state.current && (
                <button
                  type="button"
                  className="jukebox-icon"
                  aria-label="Skip song"
                  disabled={!connected || state.pausePending}
                  onClick={() => control("skip")}
                >
                  <SkipForward size={20} />
                </button>
              )}
            </div>
          )}
          {state.current && trackActions(state.current)}
        </section>
      )}
      {!!search.tracks?.length && (
        <section className="jukebox-section" aria-labelledby="jukebox-results">
          <h3 id="jukebox-results">Search results</h3>
          <ul
            className="jukebox-list jukebox-results"
            aria-label="Search results"
          >
            {search.tracks.map((track) => trackRow(track))}
          </ul>
        </section>
      )}
      {state.suggestionsAvailable && !state.current && state.lastPlayed && (
        <div className="jukebox-recent">
          <span>
            <small>Last played</small>
            <Track track={state.lastPlayed} />
          </span>
          {findSimilar(state.lastPlayed)}
        </div>
      )}
      {(suggestions.pending || suggestions.error || suggestions.tracks) && (
        <section
          className="jukebox-section jukebox-discovery"
          ref={suggestedNext}
          aria-labelledby="jukebox-discovery-title"
        >
          <header className="jukebox-section-heading">
            <h3 id="jukebox-discovery-title">Suggested next</h3>
            {!!suggestions.tracks?.length && <span>ListenBrainz</span>}
          </header>
          <div className="jukebox-status" aria-live="polite">
            {suggestions.pending && <p>Finding similar songs…</p>}
            {suggestions.error && <p role="alert">{suggestions.error}</p>}
            {suggestions.status === "unmatched" && (
              <p>
                MusicBrainz couldn’t confidently match {suggestions.seed.title}.
              </p>
            )}
            {suggestions.status === "matched" && (
              <p>
                {suggestions.tracks.length
                  ? `Similar to ${suggestions.seed.title}`
                  : "No matching suggestions are available for this song."}
              </p>
            )}
          </div>
          {!!suggestions.tracks?.length && (
            <ul className="jukebox-list" aria-label="Suggested tracks">
              {suggestions.tracks.map((track) => trackRow(track))}
            </ul>
          )}
        </section>
      )}
      {library && (
        <details className="jukebox-management jukebox-library">
          <summary>
            <ListMusic size={18} aria-hidden="true" />
            <span>Your library</span>
            <small>{library.playlists.length} playlists</small>
            <ChevronDown size={17} aria-hidden="true" />
          </summary>
          <div className="jukebox-library-content">
            <div className="jukebox-action-row" aria-label="Library sections">
              {[
                ["saved", "Saved"],
                ["liked", "Liked"],
                ["playlists", "Playlists"],
              ].map(([tab, label]) => (
                <button
                  key={tab}
                  type="button"
                  className="jukebox-button"
                  aria-pressed={libraryTab === tab}
                  onClick={() => setLibraryTab(tab)}
                >
                  {label}
                </button>
              ))}
            </div>
            {libraryTab === "playlists" ? (
              library.playlists.length ? (
                library.playlists.map((playlist) => {
                  const tracks = playlistRequestTracks(
                    playlist,
                    state,
                    { id: playerId, bank },
                    playing,
                  );
                  const cost = tracks.length * state.cost;
                  const partial =
                    tracks.length > 0 && tracks.length < playlist.tracks.length;
                  return (
                    <details key={playlist.id} className="jukebox-playlist">
                      <summary>
                        <span>{playlist.name}</span>
                        <small>{playlist.tracks.length} songs</small>
                        <ChevronDown size={16} aria-hidden="true" />
                      </summary>
                      <div className="jukebox-playlist-queue">
                        <button
                          type="button"
                          className="jukebox-button"
                          disabled={!connected || !tracks.length}
                          onClick={() =>
                            send({
                              type: "jukebox-playlist",
                              playlistId: playlist.id,
                              trackIds: tracks.map(({ id }) => id),
                              cost: state.cost,
                            })
                          }
                        >
                          {partial
                            ? `Queue ${tracks.length} from playlist`
                            : "Queue playlist"}
                          {cost > 0 && ` · ${money(cost)}`}
                        </button>
                        {partial && (
                          <small>
                            Queues as many songs as your limit and chips allow.
                          </small>
                        )}
                      </div>
                      {playlist.tracks.length > 0 && (
                        <ul className="jukebox-list" aria-label={playlist.name}>
                          {playlist.tracks.map((track) =>
                            trackRow(track, playlist.id),
                          )}
                        </ul>
                      )}
                      <button
                        type="button"
                        className="jukebox-button playlist-remove"
                        disabled={!connected}
                        onClick={() => {
                          if (window.confirm(`Delete “${playlist.name}”?`))
                            edit("delete-playlist", {
                              playlistId: playlist.id,
                            });
                        }}
                      >
                        Delete playlist
                      </button>
                    </details>
                  );
                })
              ) : (
                <p className="jukebox-feedback">
                  Use Add to playlist on any song to start a playlist.
                </p>
              )
            ) : library[libraryTab].length ? (
              <ul
                className="jukebox-list"
                aria-label={
                  libraryTab === "saved" ? "Saved songs" : "Liked songs"
                }
              >
                {library[libraryTab].map((track) => trackRow(track))}
              </ul>
            ) : (
              <p className="jukebox-feedback">
                {libraryTab === "saved"
                  ? "No saved songs yet."
                  : "No liked songs yet."}
              </p>
            )}
          </div>
        </details>
      )}
      <section className="jukebox-section" aria-label="Playback queue">
        <header className="jukebox-section-heading">
          <h3>Queue</h3>
          <span>
            {state.queue.length} {state.queue.length === 1 ? "song" : "songs"}
          </span>
        </header>
        {state.notice && (
          <p className="jukebox-feedback" aria-live="polite">
            {state.notice}
          </p>
        )}
        {state.queue.length ? (
          <ol className="jukebox-list" aria-label="Up next">
            {state.queue.map((track, index) => (
              <li
                key={track.id}
                className={isHost ? "jukebox-managed" : undefined}
              >
                <Track track={track} requester />
                {track.pending && !isHost && (
                  <small className="jukebox-pending">Pending</small>
                )}
                {trackActions(track)}
                {isHost && (
                  <div className="jukebox-order">
                    {track.pending && (
                      <button
                        type="button"
                        className="jukebox-button"
                        disabled={!connected}
                        onClick={() =>
                          control("approve", { trackId: track.id })
                        }
                      >
                        Approve
                      </button>
                    )}
                    <button
                      type="button"
                      className="jukebox-icon"
                      disabled={!connected || index === 0}
                      aria-label={`Move ${track.title} up`}
                      onClick={() => control("move-up", { trackId: track.id })}
                    >
                      <ArrowUp size={18} />
                    </button>
                    <button
                      type="button"
                      className="jukebox-icon"
                      disabled={!connected || index === state.queue.length - 1}
                      aria-label={`Move ${track.title} down`}
                      onClick={() =>
                        control("move-down", { trackId: track.id })
                      }
                    >
                      <ArrowDown size={18} />
                    </button>
                    <button
                      type="button"
                      className="jukebox-icon"
                      disabled={!connected}
                      aria-label={`Remove ${track.title}`}
                      onClick={() => control("remove", { trackId: track.id })}
                    >
                      <X size={18} />
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ol>
        ) : (
          <div className="jukebox-empty">
            <ListMusic size={21} aria-hidden="true" />
            <p>{state.current ? "Nothing up next." : "No songs queued."}</p>
          </div>
        )}
      </section>
      {isHost && (
        <details className="jukebox-management">
          <summary>
            <SlidersHorizontal size={17} aria-hidden="true" />
            <span>Request settings</span>
            <small>{REQUEST_MODES[state.mode]}</small>
            <ChevronDown size={17} aria-hidden="true" />
          </summary>
          <label className="jukebox-mode">
            Request mode
            <select
              aria-label="Request mode"
              value={state.mode}
              disabled={!connected}
              onChange={(event) =>
                control("mode", { mode: event.target.value })
              }
            >
              <option value="open">Queue automatically</option>
              <option value="approval">Host approval</option>
              <option value="off">Pause new requests</option>
            </select>
          </label>
          {(state.current || state.queue.length > 0) && (
            <button
              type="button"
              className="jukebox-button jukebox-clear"
              disabled={!connected}
              onClick={() => control("clear")}
            >
              Stop and clear queue
            </button>
          )}
        </details>
      )}
    </>
  );
  if (inline)
    return (
      <section
        className="jukebox jukebox-panel"
        aria-labelledby="jukebox-title"
      >
        {content}
      </section>
    );
  return (
    <dialog
      ref={dialog}
      className="modal jukebox jukebox-dialog"
      aria-labelledby="jukebox-title"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      {content}
    </dialog>
  );
}
