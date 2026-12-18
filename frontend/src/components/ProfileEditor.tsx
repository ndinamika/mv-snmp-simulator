import React, { useCallback, useEffect, useRef, useState } from "react";
import { AlertCircle, FileCode2, Save } from "lucide-react";
import { api, type ProfileSummary } from "../api/client";

interface Props {
  onNotify: (msg: string) => void;
}

export const ProfileEditor: React.FC<Props> = ({ onNotify }) => {
  const [profiles, setProfiles] = useState<ProfileSummary[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [savedYaml, setSavedYaml] = useState("");
  const [yamlText, setYamlText] = useState("");
  const [saving, setSaving] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [pendingSwitchId, setPendingSwitchId] = useState<string | null>(null);
  const selectedIdRef = useRef(selectedId);
  selectedIdRef.current = selectedId;

  const isDirty = yamlText !== savedYaml;

  const loadProfiles = useCallback(async () => {
    try {
      const list = await api.listProfiles();
      setProfiles(list);
      setSelectedId((cur) => cur || list[0]?.id || "");
    } catch {
      // Handled gracefully if backend is offline
    }
  }, []);

  useEffect(() => {
    loadProfiles();
  }, [loadProfiles]);

  useEffect(() => {
    if (!selectedId) return;
    let cancelled = false;
    setValidationError(null);
    setPendingSwitchId(null);
    api
      .getProfileYaml(selectedId)
      .then((res) => {
        if (cancelled) return;
        setSavedYaml(res.yaml_content);
        setYamlText(res.yaml_content);
      })
      .catch((err) => {
        if (cancelled) return;
        setValidationError((err as Error).message || "Unable to load profile YAML.");
      });
    return () => {
      cancelled = true;
    };
  }, [selectedId]);

  const handleSave = useCallback(async () => {
    if (!selectedId || saving) return;
    const targetId = selectedId;
    const targetYaml = yamlText;
    setSaving(true);
    setValidationError(null);
    try {
      await api.saveProfileYaml(targetId, targetYaml);
      if (selectedIdRef.current === targetId) {
        setSavedYaml(targetYaml);
      }
      onNotify(`Saved YAML profile "${targetId}"`);
      loadProfiles();
    } catch (e) {
      const msg = (e as Error).message || "YAML validation failed.";
      if (selectedIdRef.current === targetId) {
        setValidationError(msg);
      }
      onNotify(`YAML validation error: ${msg}`);
    } finally {
      setSaving(false);
    }
  }, [selectedId, saving, yamlText, onNotify, loadProfiles]);

  // Ctrl+S / Cmd+S shortcut
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        handleSave();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleSave]);

  const requestSelectProfile = (id: string) => {
    if (id === selectedId) return;
    if (isDirty) {
      setPendingSwitchId(id);
      return;
    }
    setSelectedId(id);
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
      <div className="lg:col-span-4 xl:col-span-3 space-y-2.5">
        <h2 className="text-sm font-semibold text-slate-300 px-1">Vendor YAML profiles</h2>
        <div className="space-y-2">
          {profiles.map((p) => {
            const active = selectedId === p.id;
            return (
              <button
                key={p.id}
                type="button"
                aria-current={active ? "true" : undefined}
                onClick={() => requestSelectProfile(p.id)}
                className={`w-full text-left rounded-xl border p-3.5 transition-colors duration-150 ${
                  active
                    ? "border-sky-400/45 bg-sky-400/10"
                    : "border-[var(--border-subtle)] bg-noc-surface hover:border-[var(--border-strong)] hover:bg-noc-hover"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-slate-100 font-mono truncate">
                    {p.id}
                  </span>
                  <span className="shrink-0 text-xs rounded-md bg-noc-inset border border-[var(--border-subtle)] px-2 py-0.5 text-sky-300">
                    {p.vendor}
                  </span>
                </div>
                <div className="text-[13px] text-slate-300 mt-1">{p.device_type}</div>
                <div className="text-xs font-mono tabular-nums text-slate-400 mt-1.5">
                  {p.oid_count} OIDs · {p.scenario_count} scenarios · {p.trap_count} traps
                </div>
              </button>
            );
          })}
        </div>
      </div>

      <section className="lg:col-span-8 xl:col-span-9 surface-panel p-5 flex flex-col space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <FileCode2 className="w-4 h-4 text-sky-400 shrink-0" aria-hidden="true" />
            <span className="text-sm font-mono font-semibold text-slate-100 truncate">
              profiles/{selectedId || "…"}.yaml
            </span>
            {isDirty && (
              <span className="rounded-md bg-amber-500/15 border border-amber-500/35 px-2 py-0.5 text-xs font-medium text-amber-300">
                Unsaved edits
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={handleSave}
            disabled={saving || !selectedId}
            className="btn btn-primary"
          >
            <Save className="w-4 h-4" aria-hidden="true" />
            <span>{saving ? "Validating and saving…" : "Save profile YAML"}</span>
          </button>
        </div>

        {pendingSwitchId && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-500/40 bg-amber-950/25 px-4 py-3 text-sm text-amber-200"
          >
            <span>Discard unsaved edits to {selectedId}.yaml and open {pendingSwitchId}.yaml?</span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setPendingSwitchId(null)}
                className="btn btn-secondary min-h-[34px] text-xs"
              >
                Keep editing
              </button>
              <button
                type="button"
                onClick={() => {
                  const next = pendingSwitchId;
                  setPendingSwitchId(null);
                  setSelectedId(next);
                }}
                className="btn btn-danger min-h-[34px] text-xs"
              >
                Discard changes
              </button>
            </div>
          </div>
        )}

        {validationError && (
          <div
            role="alert"
            className="flex items-start gap-2.5 rounded-lg border border-rose-500/40 bg-rose-950/30 px-4 py-3 text-sm text-rose-200"
          >
            <AlertCircle className="w-4 h-4 shrink-0 text-rose-400 mt-0.5" aria-hidden="true" />
            <span className="font-mono text-xs break-all">{validationError}</span>
          </div>
        )}

        <div>
          <label htmlFor="yaml-editor" className="sr-only">
            YAML profile editor for {selectedId}
          </label>
          <textarea
            id="yaml-editor"
            value={yamlText}
            onChange={(e) => setYamlText(e.target.value)}
            spellCheck={false}
            className="h-[calc(100vh-300px)] min-h-[420px] w-full rounded-lg border border-[var(--border-strong)] bg-noc-inset p-4 font-mono text-[13px] text-slate-200 leading-relaxed focus:border-sky-400"
          />
        </div>
      </section>
    </div>
  );
};
