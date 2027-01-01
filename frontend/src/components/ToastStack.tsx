import React from "react";
import { AlertCircle, AlertTriangle, CheckCircle2, Info, X } from "lucide-react";

export type ToastVariant = "success" | "error" | "warning" | "info";

export interface ToastItem {
  id: string;
  message: string;
  variant: ToastVariant;
}

export function inferToastVariant(message: string): ToastVariant {
  const lower = message.toLowerCase();
  if (
    lower.startsWith("error") ||
    lower.includes("failed") ||
    lower.includes("trap error") ||
    lower.includes("validation error")
  ) {
    return "error";
  }
  if (lower.includes("fault") || lower.includes("stopped") || lower.includes("deleted")) {
    return "warning";
  }
  if (
    lower.includes("started") ||
    lower.includes("created") ||
    lower.includes("saved") ||
    lower.includes("recovered") ||
    lower.includes("restored") ||
    lower.includes("copied") ||
    lower.includes("dispatched") ||
    lower.includes("updated")
  ) {
    return "success";
  }
  return "info";
}

const STYLES: Record<ToastVariant, { box: string; icon: React.ReactNode }> = {
  success: {
    box: "border-emerald-500/40 bg-noc-toastSuccess/95 text-emerald-100",
    icon: <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />,
  },
  error: {
    box: "border-rose-500/50 bg-noc-toastError/95 text-rose-100",
    icon: <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />,
  },
  warning: {
    box: "border-amber-500/45 bg-noc-toastWarning/95 text-amber-100",
    icon: <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />,
  },
  info: {
    box: "border-sky-500/45 bg-noc-toastInfo/95 text-sky-100",
    icon: <Info className="w-4 h-4 text-sky-400 shrink-0" />,
  },
};

interface Props {
  toasts: ToastItem[];
  onDismiss: (id: string) => void;
}

export const ToastStack: React.FC<Props> = ({ toasts, onDismiss }) => {
  if (toasts.length === 0) return null;

  return (
    <div
      aria-live="polite"
      className="fixed bottom-5 right-5 z-50 flex flex-col gap-2 max-w-sm w-[calc(100vw-2.5rem)] pointer-events-none"
    >
      {toasts.map((t) => {
        const s = STYLES[t.variant];
        return (
          <div
            key={t.id}
            role="status"
            className={`pointer-events-auto animate-slide-in-right flex items-start gap-2.5 rounded-xl border px-3.5 py-2.5 text-xs font-medium shadow-2xl backdrop-blur-md ${s.box}`}
          >
            <span className="mt-0.5">{s.icon}</span>
            <span className="flex-1 leading-relaxed break-words">{t.message}</span>
            <button
              type="button"
              onClick={() => onDismiss(t.id)}
              aria-label="Dismiss notification"
              className="rounded p-0.5 text-slate-400 hover:bg-white/10 hover:text-white transition"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        );
      })}
    </div>
  );
};
