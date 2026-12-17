import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  FileCode2,
  Info,
  RotateCcw,
  Save,
  X,
} from "lucide-react";
import { api, type ProfileSummary } from "../api/client";
import type { ConfirmDialogOptions } from "./ConfirmDialog";

interface Props {
  onNotify: (msg: string) => void;
  onRequestConfirm?: (opts: ConfirmDialogOptions, action: () => Promise<void>) => void;
}

export const ProfileEditor: React.FC<Props> = ({ onNotify, onRequestConfirm }) => {
  const [profiles, setProfiles] = useState<ProfileSummary[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [savedYaml, setSavedYaml] = useState("");
  const [yamlText, setYamlText] = useState("");
  const [loadingYaml, setLoadingYaml] = useState(false);
  const [saving, setSaving] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const gutterRef = useRef<HTMLDivElement | null>(null);

  const isDirty = yamlText !== savedYaml;
  const lineCount = useMemo(() => Math.max(1, yamlText.split("\n").length), [yamlText]);
  const selectedProfile = useMemo(
    () => profiles.find((p) => p.id === selectedId) ?? null,
    [profiles, selectedId]
  );

  const loadProfiles = useCallback(async () => {
    const list = await api.listProfiles();
    setProfiles(list);
    setSelectedId((cur) => cur || list[0]?.id || "");
  }, []);

  useEffect(() => {
    loadProfiles();
  }, [loadProfiles]);

  useEffect(() => {
    if (!selectedId) return;
    let cancelled = false;
    setLoadingYaml(true);
    setValidationError(null);
    api
      .getProfileYaml(selectedId)
      .then((res) => {
        if (cancelled) return;
        setSavedYaml(res.yaml_content);
        setYamlText(res.yaml_content);
        if (textareaRef.current) textareaRef.current.scrollTop = 0;
        if (gutterRef.current) gutterRef.current.scrollTop = 0;
      })
      .catch((e) => {
        if (!cancelled) setValidationError((e as Error).message);
      })
      .finally(() => {
        if (!cancelled) setLoadingYaml(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedId]);

  const handleSave = useCallback(async () => {
    if (!selectedId || saving) return;
    setSaving(true);
    setValidationError(null);
    try {
      await api.saveProfileYaml(selectedId, yamlText);
      setSavedYaml(yamlText);
      onNotify(`Saved YAML profile '${selectedId}'`);
      loadProfiles();
    } catch (e) {
      const msg = (e as Error).message;
      setValidationError(msg);
      onNotify(`YAML validation error: ${msg}`);
    } finally {
      setSaving(false);
    }
  }, [selectedId, saving, yamlText, onNotify, loadProfiles]);

  // Global Ctrl+S / Cmd+S shortcut while ProfileEditor is mounted
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        if (isDirty) {
          handleSave();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleSave, isDirty]);

  const handleSelectProfile = (nextId: string) => {
    if (nextId === selectedId) return;
    if (!isDirty) {
      setSelectedId(nextId);
      return;
    }
    if (onRequestConfirm) {
      onRequestConfirm(
        {
          title: `Discard unsaved changes to "${selectedId}.yaml"?`,
          description:
            "You have unsaved YAML edits. Switching profiles now will discard your changes.",
          confirmLabel: "Discard & Switch",
          variant: "warning",
        },
        async () => {
          setSelectedId(nextId);
        }
      );
    } else {
      setSelectedId(nextId);
    }
  };

  const handleKeyDownTextarea = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Tab") {
      e.preventDefault();
      const el = e.currentTarget;
      const start = el.selectionStart;
      const end = el.selectionEnd;
      const next = `${yamlText.slice(0, start)}  ${yamlText.slice(end)}`;
      setYamlText(next);
      requestAnimationFrame(() => {
        el.selectionStart = el.selectionEnd = start + 2;
      });
    }
  };

  const syncGutterScroll = () => {
    if (textareaRef.current && gutterRef.current) {
      gutterRef.current.scrollTop = textareaRef.current.scrollTop;
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
      {/* Left: Profile List */}
      <div className="lg:col-span-3 space-y-2">
        <div className="flex items-center justify-between px-1">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
            Vendor YAML Profiles ({profiles.length})
          </h3>
        </div>
        {profiles.map((p) => {
          const active = selectedId === p.id;
          return (
            <button
              key={p.id}
              type="button"
              onClick={() => handleSelectProfile(p.id)}
              className={`w-full text-left rounded-xl border p-3 transition ${
                active
                  ? "border-sky-500/60 bg-sky-950/25"
                  : "border-noc-border bg-noc-surface hover:border-noc-borderStrong"
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-semibold text-slate-100 truncate flex items-center gap-1.5">
                  {p.id}
                  {active && isDirty && (
                    <span
                      title="Unsaved changes"
                      className="h-2 w-2 rounded-full bg-amber-400 shrink-0"
                    />
                  )}
                </span>
                <span className="shrink-0 text-[10px] rounded bg-slate-800 px-1.5 py-0.5 text-sky-300 font-medium">
                  {p.vendor}
                </span>
              </div>
              <div className="text-xs text-slate-400 mt-0.5">{p.device_type}</div>
              <div className="text-[11px] font-mono text-slate-500 mt-1 tabular-nums">
                {p.oid_count} OIDs · {p.scenario_count} scen · {p.trap_count} traps
              </div>
            </button>
          );
        })}
      </div>

      {/* Right: YAML Editor Workspace */}
      <div className="lg:col-span-9 rounded-xl border border-noc-border bg-noc-surface p-4 flex flex-col space-y-3">
        {/* Editor Header */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2 text-sm font-semibold text-slate-100">
              <FileCode2 className="w-4 h-4 text-sky-400 shrink-0" />
              <span className="font-mono">profiles/{selectedId}.yaml</span>
              {isDirty && (
                <span className="rounded-full border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-300">
                  Unsaved changes
                </span>
              )}
            </div>
            {selectedProfile && (
              <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-slate-400">
                <span>{selectedProfile.platform}</span>
                <span className="font-mono text-slate-500">
                  sysObjectID: .{selectedProfile.sys_object_id}
                </span>
                <span className="font-mono text-slate-500 tabular-nums">{lineCount} lines</span>
              </div>
            )}
          </div>

          <div className="flex items-center gap-2">
            {isDirty && (
              <button
                type="button"
                disabled={saving}
                onClick={() => {
                  setYamlText(savedYaml);
                  setValidationError(null);
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-noc-borderStrong bg-noc-inset px-3 py-1.5 text-xs font-medium text-slate-300 hover:text-white transition"
              >
                <RotateCcw className="w-3.5 h-3.5" /> Revert
              </button>
            )}
            <button
              type="button"
              onClick={handleSave}
              disabled={saving || !isDirty || loadingYaml}
              className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 transition disabled:opacity-50"
            >
              <Save className="w-3.5 h-3.5" />
              {saving ? "Validating & Saving..." : "Save YAML (Ctrl+S)"}
            </button>
          </div>
        </div>

        {/* Inline Validation Error Banner */}
        {validationError && (
          <div className="flex items-start justify-between gap-2.5 rounded-lg border border-rose-500/45 bg-rose-950/30 px-3.5 py-2.5 text-xs text-rose-200">
            <div className="flex items-start gap-2 min-w-0">
              <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              <div className="min-w-0">
                <div className="font-semibold text-rose-300">YAML Validation Error</div>
                <pre className="mt-0.5 font-mono text-[11px] whitespace-pre-wrap break-words text-rose-200/90">
                  {validationError}
                </pre>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setValidationError(null)}
              aria-label="Dismiss validation error"
              className="rounded p-0.5 text-rose-300/70 hover:text-white shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Synchronized Line-Numbered YAML Editor */}
        <div className="relative flex h-[calc(100vh-16rem)] min-h-[460px] rounded-lg border border-noc-border bg-noc-code overflow-hidden focus-within:border-sky-500/70">
          <div
            ref={gutterRef}
            aria-hidden="true"
            className="select-none overflow-hidden border-r border-noc-border/80 bg-noc-sidebar/80 px-2.5 py-3 text-right font-mono text-xs leading-6 text-slate-600 tabular-nums shrink-0"
          >
            {Array.from({ length: lineCount }, (_, i) => (
              <div key={i}>{i + 1}</div>
            ))}
          </div>
          <textarea
            ref={textareaRef}
            aria-label={`YAML editor for ${selectedId}`}
            value={yamlText}
            disabled={loadingYaml}
            onChange={(e) => setYamlText(e.target.value)}
            onKeyDown={handleKeyDownTextarea}
            onScroll={syncGutterScroll}
            spellCheck={false}
            wrap="off"
            className="flex-1 h-full resize-none bg-transparent p-3 font-mono text-xs leading-6 text-slate-200 focus:outline-none focus-visible:ring-0 overflow-auto"
          />
        </div>

        {/* Helpful Footer Hint */}
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
          <span className="inline-flex items-center gap-1.5">
            <Info className="w-3.5 h-3.5 text-slate-500" />
            Saved profile changes apply to newly added devices and devices restored to baseline.
          </span>
          <span className="font-mono">Tab: 2 spaces · Ctrl/Cmd+S: Save</span>
        </div>
      </div>
    </div>
  );
};
