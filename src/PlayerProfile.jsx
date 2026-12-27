import { useEffect, useRef, useState } from "react";
import { LogIn, UserRound, X } from "lucide-react";
import "./player-profile.css";

export function ProfileButton({ profile, onClick }) {
  return (
    <button
      type="button"
      className="text-button profile-button"
      onClick={onClick}
    >
      {profile ? <UserRound size={17} /> : <LogIn size={17} />}
      {profile?.name ?? "Sign in with PIN"}
    </button>
  );
}

export default function PlayerProfile({
  profile,
  initialName,
  onClose,
  onComplete,
}) {
  const dialog = useRef(null);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState(initialName);
  const [pin, setPin] = useState("");
  const [remember, setRemember] = useState(true);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    dialog.current.showModal();
  }, []);

  async function submit(event) {
    event.preventDefault();
    if (pending) return;
    setPending(true);
    setError("");
    const action = profile ? "sign-out" : creating ? "create" : "sign-in";
    try {
      const response = await fetch("/api/player-profile", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, name, pin, remember }),
        signal: AbortSignal.timeout(10_000),
      });
      const result = await response.json();
      if (!response.ok) throw Error(result.error || "Profile unavailable.");
      onComplete(action);
    } catch (failure) {
      setError(failure.message);
      setPending(false);
    }
  }

  return (
    <dialog
      className="modal profile-dialog"
      ref={dialog}
      aria-labelledby="player-profile-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!pending) onClose();
      }}
    >
      <header>
        <h2 id="player-profile-title">
          {profile
            ? "Your profile"
            : creating
              ? "Create a profile"
              : "Sign in with PIN"}
        </h2>
        <button
          type="button"
          className="text-button"
          aria-label="Close profile"
          onClick={onClose}
          disabled={pending}
        >
          <X size={22} />
        </button>
      </header>
      <form onSubmit={submit}>
        {profile ? (
          <p>
            Signed in as <strong>{profile.name}</strong>.
          </p>
        ) : (
          <>
            <label>
              Profile name
              <input
                value={name}
                onChange={(event) => setName(event.target.value)}
                maxLength={20}
                autoComplete="username"
                required
              />
            </label>
            <label>
              PIN
              <input
                type="password"
                inputMode="numeric"
                pattern="[0-9]{4,8}"
                minLength={4}
                maxLength={8}
                value={pin}
                onChange={(event) => setPin(event.target.value)}
                autoComplete={creating ? "new-password" : "current-password"}
                placeholder="4–8 digits"
                required
              />
            </label>
            <label className="profile-remember">
              <input
                type="checkbox"
                checked={remember}
                onChange={(event) => setRemember(event.target.checked)}
              />
              Remember me on this device
            </label>
          </>
        )}
        {error && <p role="alert">{error}</p>}
        <button className="button dark" type="submit" disabled={pending}>
          {pending
            ? "Please wait…"
            : profile
              ? "Sign out"
              : creating
                ? "Create profile"
                : "Sign in"}
        </button>
      </form>
      {!profile && (
        <button
          type="button"
          className="text-button profile-switch"
          disabled={pending}
          onClick={() => {
            setCreating(!creating);
            setError("");
            setPin("");
          }}
        >
          {creating ? "I already have a profile" : "Create a profile"}
        </button>
      )}
    </dialog>
  );
}
