import { type FormEvent, useState } from 'react';
import { cleanName, MAX_NAME_LENGTH } from '../../shared/identity';

/**
 * Asks who is opening the canvas, before anything connects. The name is what other people and the
 * agents see. There is no password: this demo has no login.
 */
export function NameGate({ canvasId, suggested, onName }: { canvasId: string; suggested: string; onName(name: string): void }) {
  const [name, setName] = useState(suggested);
  const ready = cleanName(name).length > 0;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (ready) onName(name);
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-100 p-4">
      <form onSubmit={submit} className="w-full max-w-sm rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
        <h1 className="text-lg font-semibold text-slate-900">Join the canvas</h1>
        <p className="mt-1 text-sm text-slate-500">
          You are opening <span className="font-medium text-slate-700">{canvasId}</span>. Other people and the agents will see you by this name.
        </p>
        <label className="mt-4 block">
          <span className="mb-1 block text-[11px] font-semibold tracking-wide text-slate-500 uppercase">Your name</span>
          <input
            autoFocus
            value={name}
            onChange={(event) => setName(event.target.value)}
            onFocus={(event) => event.target.select()}
            maxLength={MAX_NAME_LENGTH}
            placeholder="Your name"
            autoComplete="nickname"
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm outline-none focus:border-violet-500"
          />
        </label>
        <button
          type="submit"
          disabled={!ready}
          className="mt-4 w-full rounded-md bg-violet-600 px-3 py-2 text-sm font-semibold text-white hover:bg-violet-700 disabled:cursor-not-allowed disabled:bg-slate-300"
        >
          Join
        </button>
      </form>
    </div>
  );
}
