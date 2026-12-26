import React from "react";
import { Lock } from "lucide-react";

interface Props {
  open: boolean;
  tokenInput: string;
  authError: string | null;
  onTokenChange: (val: string) => void;
  onSubmit: (e: React.FormEvent) => void;
}

export const AuthGate: React.FC<Props> = ({
  open,
  tokenInput,
  authError,
  onTokenChange,
  onSubmit,
}) => {
  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4">
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby="auth-modal-title"
        onSubmit={onSubmit}
        className="animate-fade-scale-in w-full max-w-sm rounded-xl border border-noc-borderStrong bg-noc-surface p-6 space-y-4 shadow-2xl"
      >
        <div className="flex items-center gap-2.5">
          <div className="h-9 w-9 shrink-0 rounded-lg bg-sky-500/20 border border-sky-500/40 flex items-center justify-center">
            <Lock className="w-4 h-4 text-sky-400" />
          </div>
          <div>
            <h3 id="auth-modal-title" className="text-base font-bold text-white">
              Admin Authentication Required
            </h3>
            <p className="text-xs text-slate-400">
              Enter your SIM_ADMIN_TOKEN to unlock the dashboard.
            </p>
          </div>
        </div>
        {authError && (
          <div className="rounded-lg border border-rose-500/40 bg-rose-950/30 px-3 py-2 text-xs text-rose-300">
            {authError}
          </div>
        )}
        <div>
          <label className="text-xs text-slate-400">Admin API Token</label>
          <input
            type="password"
            required
            autoFocus
            value={tokenInput}
            onChange={(e) => onTokenChange(e.target.value)}
            placeholder="Paste SIM_ADMIN_TOKEN..."
            className="mt-1 w-full rounded-lg border border-noc-borderStrong bg-noc-inset px-3 py-2 font-mono text-xs text-slate-100"
          />
        </div>
        <button
          type="submit"
          className="w-full rounded-lg bg-sky-600 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-500 transition"
        >
          Unlock Control Plane
        </button>
      </form>
    </div>
  );
};
