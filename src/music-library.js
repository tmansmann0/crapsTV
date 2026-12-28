import { MAX_JUKEBOX_QUEUE } from "./jukebox-settings.js";

const maxTracks = 200;
const maxPlaylists = 25;

export function libraryTrack(library, id) {
  return (
    library.saved.find((track) => track.id === id) ??
    library.liked.find((track) => track.id === id) ??
    library.playlists
      .flatMap((playlist) => playlist.tracks)
      .find((track) => track.id === id)
  );
}

function addTrack(tracks, track) {
  if (tracks.some(({ id }) => id === track.id)) return;
  if (tracks.length >= maxTracks) throw Error("This list is full.");
  tracks.push({
    id: track.id,
    title: track.title,
    artist: track.artist,
    duration: track.duration,
    ...(track.musicbrainzId && { musicbrainzId: track.musicbrainzId }),
  });
}

export function editLibrary(library, message, track) {
  const { action, trackId, playlistId } = message;
  const playlist = library.playlists.find(({ id }) => id === playlistId);
  if (action === "create-playlist") {
    const name = typeof message.name === "string" ? message.name.trim() : "";
    if (!name || name.length > 40)
      throw Error("Enter a playlist name of up to 40 characters.");
    if (library.playlists.length >= maxPlaylists)
      throw Error("Your library is full.");
    if (
      library.playlists.some(
        (entry) => entry.name.toLowerCase() === name.toLowerCase(),
      )
    )
      throw Error("You already have a playlist with that name.");
    const tracks = [];
    if (track) addTrack(tracks, track);
    library.playlists.push({ id: crypto.randomUUID(), name, tracks });
  } else if (action === "delete-playlist") {
    if (!playlist) throw Error("That playlist was removed.");
    library.playlists = library.playlists.filter(({ id }) => id !== playlistId);
  } else {
    const list =
      action === "save"
        ? library.saved
        : action === "like"
          ? library.liked
          : action === "add-to-playlist"
            ? playlist?.tracks
            : null;
    if (!list) throw Error("Choose a list in your library.");
    const index = list.findIndex(({ id }) => id === trackId);
    if (message.value === false) {
      if (index >= 0) list.splice(index, 1);
    } else {
      if (!track) throw Error("Search again to find this track.");
      addTrack(list, track);
    }
  }
}

export function playlistRequestTracks(playlist, state, player, playing) {
  if (!state.enabled || state.mode === "off" || !player) return [];
  const occupied = new Set([
    state.current?.id,
    ...state.queue.map(({ id }) => id),
  ]);
  const byPlayer = state.queue.filter(
    (track) => track.requesterId === player.id,
  ).length;
  const affordable = state.cost
    ? playing
      ? Math.floor(player.bank / state.cost)
      : 0
    : MAX_JUKEBOX_QUEUE;
  const capacity = Math.max(
    0,
    Math.min(
      state.limit - byPlayer,
      MAX_JUKEBOX_QUEUE - state.queue.length,
      affordable,
    ),
  );
  return playlist.tracks
    .filter(({ id }) => !occupied.has(id))
    .slice(0, capacity);
}
