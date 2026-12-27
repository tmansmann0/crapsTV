export const sessionArchiveId = (state) => `${state.code}-${state.createdAt}`;

export function sessionArchiveSummary(state, now = Date.now()) {
  return {
    id: sessionArchiveId(state),
    code: state.code,
    startedAt: state.startedAt ?? state.createdAt,
    updatedAt: now,
    endedAt: state.endedAt,
    rolls: state.rolls.length,
    players: state.players.length,
  };
}

export function captureSessionArchive(state, now = Date.now()) {
  const {
    aim,
    throw: flight,
    houseRulePrompt,
    nextRollAt,
    botRollAt,
    ...table
  } = state;
  return {
    version: 1,
    summary: sessionArchiveSummary(state, now),
    state: structuredClone({
      ...table,
      rolling: false,
      players: table.players.map(({ betPreview, ...player }) => player),
    }),
  };
}

export function browserSessionArchive(indexedDB) {
  let opening;
  function database() {
    return (opening ??= new Promise((resolve, reject) => {
      const request = indexedDB.open("crapstv-session-history", 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore("sessions");
        request.result.createObjectStore("summaries");
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    }).catch((error) => {
      opening = null;
      throw error;
    }));
  }
  async function query(store, run) {
    const db = await database();
    return new Promise((resolve, reject) => {
      const request = run(db.transaction(store).objectStore(store));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }
  return {
    list: () => query("summaries", (store) => store.getAll()),
    read: (id) => query("sessions", (store) => store.get(id)),
    async write(archive) {
      const db = await database();
      await new Promise((resolve, reject) => {
        const transaction = db.transaction(
          ["sessions", "summaries"],
          "readwrite",
        );
        transaction.objectStore("sessions").put(archive, archive.summary.id);
        transaction
          .objectStore("summaries")
          .put(archive.summary, archive.summary.id);
        transaction.oncomplete = resolve;
        transaction.onabort = () => reject(transaction.error);
      });
    },
  };
}
