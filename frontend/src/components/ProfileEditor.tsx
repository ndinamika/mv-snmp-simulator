import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  Copy,
  FileCode2,
  Info,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { api, type DeviceSummary, type ProfileSummary } from "../api/client";
import type { ConfirmDialogOptions } from "./ConfirmDialog";

interface Props {
  devices?: DeviceSummary[];
  onNotify: (msg: string) => void;
  onProfilesChanged?: () => void;
  onRequestConfirm?: (opts: ConfirmDialogOptions, action: () => Promise<void>) => void;
}

const STARTER_PROFILE = (id: string) => `metadata:
  profile: ${id}
  vendor: Custom
  device_type: Router
  platform: Custom SNMP Device
  default_port: 1170
  sys_object_id: "1.3.6.1.4.1.99999.1.1"
  description: "Custom simulated SNMP device profile"

oids:
  - oid: "1.3.6.1.2.1.1.1.0"
    name: sysDescr.0
    mib: SNMPv2-MIB
    type: OctetString
    value: "Custom SNMP Device v1.0"
  - oid: "1.3.6.1.2.1.1.2.0"
    name: sysObjectID.0
    mib: SNMPv2-MIB
    type: ObjectIdentifier
    value: "1.3.6.1.4.1.99999.1.1"
  - oid: "1.3.6.1.2.1.1.3.0"
    name: sysUpTime.0
    mib: SNMPv2-MIB
    type: TimeTicks
    value: 0
    generator:
      kind: uptime
  - oid: "1.3.6.1.2.1.1.5.0"
    name: sysName.0
    mib: SNMPv2-MIB
    type: OctetString
    writable: true
    value: "${id}.corp.local"
`;

export const ProfileEditor: React.FC<Props> = ({
  devices = [],
  onNotify,
  onProfilesChanged,
  onRequestConfirm,
}) => {
  const [profiles, setProfiles] = useState<ProfileSummary[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [savedYaml, setSavedYaml] = useState("");
  const [yamlText, setYamlText] = useState("");
  const [loadingYaml, setLoadingYaml] = useState(false);
  const [saving, setSaving] = useState(false);
  const [reloadDevices, setReloadDevices] = useState(true);
  const [wordWrap, setWordWrap] = useState(true);
  const [validationError, setValidationError] = useState<string | null>(null);

  // Create / clone profile bar
  const [showNewBar, setShowNewBar] = useState(false);
  const [newProfileId, setNewProfileId] = useState("");

  // Import snmpwalk / snmprec modal state
  const [showImportModal, setShowImportModal] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [importForm, setImportForm] = useState({
    profile_id: "",
    format: "auto" as "auto" | "snmpwalk" | "snmprec",
    vendor: "",
    device_type: "",
    platform: "",
    overwrite: false,
    content: "",
  });
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const gutterRef = useRef<HTMLDivElement | null>(null);

  const isDirty = yamlText !== savedYaml;
  const lineCount = useMemo(() => Math.max(1, yamlText.split("\n").length), [yamlText]);
  const selectedProfile = useMemo(
    () => profiles.find((p) => p.id === selectedId) ?? null,
    [profiles, selectedId]
  );
  const affectedDevices = useMemo(
    () => devices.filter((d) => d.profile === selectedId),
    [devices, selectedId]
  );

  const loadProfiles = useCallback(async (selectId?: string) => {
    const list = await api.listProfiles();
    setProfiles(list);
    if (selectId) {
      setSelectedId(selectId);
    } else {
      setSelectedId((cur) => cur || list[0]?.id || "");
    }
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
      const res = await api.saveProfileYaml(selectedId, yamlText, reloadDevices);
      setSavedYaml(yamlText);
      const reloadedCount = res.reloaded_devices?.length ?? 0;
      onNotify(
        reloadedCount > 0
          ? `Saved '${selectedId}' & hot-reloaded ${reloadedCount} device(s)`
          : `Saved YAML profile '${selectedId}'`
      );
      await loadProfiles();
      onProfilesChanged?.();
    } catch (e) {
      const msg = (e as Error).message;
      setValidationError(msg);
      onNotify(`YAML validation error: ${msg}`);
    } finally {
      setSaving(false);
    }
  }, [selectedId, saving, yamlText, reloadDevices, onNotify, loadProfiles, onProfilesChanged]);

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

  const handleCreateOrClone = async (cloneCurrent: boolean) => {
    const slug = newProfileId.trim();
    if (!/^[a-zA-Z0-9_-]+$/.test(slug)) {
      onNotify("Error: Profile ID must use only letters, digits, '_' or '-'");
      return;
    }
    const content =
      cloneCurrent && yamlText
        ? yamlText.replace(/^(\s*profile:\s*).+$/m, `$1${slug}`)
        : STARTER_PROFILE(slug);
    setSaving(true);
    setValidationError(null);
    try {
      await api.saveProfileYaml(slug, content, false);
      setNewProfileId("");
      setShowNewBar(false);
      await loadProfiles(slug);
      setYamlText(content);
      setSavedYaml(content);
      onProfilesChanged?.();
      onNotify(`Created profile '${slug}'`);
    } catch (e) {
      const msg = (e as Error).message;
      setValidationError(msg);
      onNotify(`Profile create failed: ${msg}`);
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = () => {
    if (!selectedId) return;
    const doDelete = async () => {
      await api.deleteProfile(selectedId);
      onNotify(`Deleted profile '${selectedId}'`);
      const list = await api.listProfiles();
      setProfiles(list);
      const next = list[0]?.id || "";
      setSelectedId(next);
      if (!next) {
        setYamlText("");
        setSavedYaml("");
      }
      onProfilesChanged?.();
    };
    if (onRequestConfirm) {
      onRequestConfirm(
        {
          title: `Delete YAML profile "${selectedId}.yaml"?`,
          description:
            "This permanently removes the profile file from disk. Existing devices referencing it cannot be reloaded from it.",
          confirmLabel: "Delete Profile",
          variant: "danger",
        },
        doDelete
      );
    } else {
      doDelete();
    }
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const baseSlug = file.name
        .replace(/\.[^.]+$/, "")
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, "_")
        .replace(/^_+|_+$/g, "");
      const guessedFmt = file.name.toLowerCase().endsWith(".snmprec")
        ? "snmprec"
        : "auto";
      setImportForm((prev) => ({
        ...prev,
        profile_id: prev.profile_id || baseSlug,
        format: guessedFmt,
        content: text,
      }));
      setImportError(null);
    } catch (err) {
      setImportError(`Could not read file: ${(err as Error).message}`);
    } finally {
      e.target.value = "";
    }
  };

  const handleImportSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const slug = importForm.profile_id.trim();
    if (!/^[a-zA-Z0-9_-]+$/.test(slug)) {
      setImportError("Profile ID must use only letters, digits, '_' or '-'.");
      return;
    }
    if (!importForm.content.trim()) {
      setImportError("Upload a file or paste snmpwalk / .snmprec output.");
      return;
    }
    setImporting(true);
    setImportError(null);
    try {
      const res = await api.importProfileWalk({
        profile_id: slug,
        content: importForm.content,
        format: importForm.format,
        vendor: importForm.vendor.trim() || undefined,
        device_type: importForm.device_type.trim() || undefined,
        platform: importForm.platform.trim() || undefined,
        overwrite: importForm.overwrite,
      });
      setShowImportModal(false);
      setImportForm({
        profile_id: "",
        format: "auto",
        vendor: "",
        device_type: "",
        platform: "",
        overwrite: false,
        content: "",
      });
      await loadProfiles(res.id);
      const fresh = await api.getProfileYaml(res.id);
      setSavedYaml(fresh.yaml_content);
      setYamlText(fresh.yaml_content);
      onProfilesChanged?.();
      const skipNote = res.skipped_lines > 0 ? ` (${res.skipped_lines} skipped)` : "";
      onNotify(
        `Imported '${res.id}' (${res.vendor}, ${res.oid_count} OIDs from ${res.format})${skipNote}`
      );
    } catch (err) {
      setImportError((err as Error).message);
    } finally {
      setImporting(false);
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
      {/* Left: Profile List + New/Clone Creator */}
      <div className="lg:col-span-3 space-y-2">
        <div className="flex items-center justify-between gap-2 px-1">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
            Vendor YAML Profiles ({profiles.length})
          </h3>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => {
                setImportError(null);
                setShowImportModal(true);
              }}
              title="Import snmpwalk -On or .snmprec capture"
              className="inline-flex items-center gap-1 rounded-md bg-emerald-600/20 border border-emerald-500/40 px-2 py-0.5 text-[11px] font-medium text-emerald-300 hover:bg-emerald-600/30 transition"
            >
              <Upload className="w-3 h-3" /> Import
            </button>
            <button
              type="button"
              onClick={() => setShowNewBar((v) => !v)}
              className="inline-flex items-center gap-1 rounded-md bg-sky-600/20 border border-sky-500/40 px-2 py-0.5 text-[11px] font-medium text-sky-300 hover:bg-sky-600/30 transition"
            >
              {showNewBar ? <X className="w-3 h-3" /> : <Plus className="w-3 h-3" />}
              {showNewBar ? "Close" : "New"}
            </button>
          </div>
        </div>

        {showNewBar && (
          <div className="rounded-xl border border-sky-500/40 bg-noc-surface p-3 space-y-2 text-xs">
            <input
              value={newProfileId}
              onChange={(e) => setNewProfileId(e.target.value)}
              placeholder="new_profile_id"
              className="w-full rounded-lg border border-noc-borderStrong bg-noc-inset px-2.5 py-1.5 font-mono text-slate-100 placeholder:text-slate-500"
            />
            <div className="flex gap-1.5">
              <button
                type="button"
                onClick={() => handleCreateOrClone(false)}
                disabled={saving}
                className="flex-1 rounded-lg bg-sky-600 px-2 py-1.5 font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
              >
                Blank
              </button>
              <button
                type="button"
                onClick={() => handleCreateOrClone(true)}
                disabled={saving || !selectedId}
                className="flex-1 inline-flex items-center justify-center gap-1 rounded-lg bg-noc-inset border border-noc-borderStrong px-2 py-1.5 text-slate-200 hover:bg-noc-elevated disabled:opacity-50"
              >
                <Copy className="w-3 h-3" /> Clone
              </button>
            </div>
          </div>
        )}

        {profiles.map((p) => {
          const active = selectedId === p.id;
          return (
            <button
              key={p.id}
              type="button"
              onClick={() => handleSelectProfile(p.id)}
              className={`w-full text-left rounded-xl p-3 transition ${
                active
                  ? "border border-sky-500/60 bg-sky-950/25"
                  : "border border-transparent bg-noc-surface hover:bg-noc-elevated"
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
      <div className="lg:col-span-9 rounded-xl bg-noc-surface p-4 flex flex-col space-y-3">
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

          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1.5 text-xs text-slate-300 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={wordWrap}
                onChange={(e) => setWordWrap(e.target.checked)}
                className="rounded border-slate-600 bg-slate-800 text-sky-500"
              />
              Wrap lines
            </label>
            <label
              className="flex items-center gap-1.5 text-xs text-slate-300 cursor-pointer select-none mr-1"
              title={
                affectedDevices.length > 0
                  ? `Will hot-reload: ${affectedDevices.map((d) => d.name).join(", ")}`
                  : "No devices currently use this profile"
              }
            >
              <input
                type="checkbox"
                checked={reloadDevices}
                onChange={(e) => setReloadDevices(e.target.checked)}
                className="rounded border-slate-600 bg-slate-800 text-sky-500"
              />
              <RefreshCw className="w-3 h-3 text-sky-400" />
              Hot-reload devices
              <span className="rounded bg-slate-800 px-1.5 py-px font-mono text-[10px] text-sky-300 tabular-nums">
                {affectedDevices.length}
              </span>
            </label>
            {isDirty && (
              <button
                type="button"
                disabled={saving}
                onClick={() => {
                  setYamlText(savedYaml);
                  setValidationError(null);
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-noc-borderStrong bg-noc-inset px-2.5 py-1.5 text-xs font-medium text-slate-300 hover:text-white transition"
              >
                <RotateCcw className="w-3.5 h-3.5" /> Revert
              </button>
            )}
            <button
              type="button"
              onClick={handleDelete}
              disabled={!selectedId}
              title="Delete Profile"
              className="rounded-lg border border-noc-borderStrong bg-noc-inset p-1.5 text-slate-400 hover:border-rose-500/40 hover:bg-rose-500/10 hover:text-rose-400 transition disabled:opacity-40"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={handleSave}
              disabled={saving || !isDirty || loadingYaml || !selectedId}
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

        {/* Line-Numbered YAML Editor */}
        <div className="relative flex h-[calc(100vh-19rem)] min-h-[360px] max-h-[760px] rounded-lg border border-noc-border bg-noc-code overflow-hidden focus-within:border-sky-500/70">
          {!wordWrap && (
            <div
              ref={gutterRef}
              aria-hidden="true"
              className="select-none overflow-hidden border-r border-noc-border/80 bg-noc-sidebar/80 px-2.5 py-3 text-right font-mono text-xs leading-6 text-slate-600 tabular-nums shrink-0"
            >
              {Array.from({ length: lineCount }, (_, i) => (
                <div key={i}>{i + 1}</div>
              ))}
            </div>
          )}
          <textarea
            ref={textareaRef}
            aria-label={`YAML editor for ${selectedId}`}
            value={yamlText}
            disabled={loadingYaml}
            onChange={(e) => setYamlText(e.target.value)}
            onKeyDown={handleKeyDownTextarea}
            onScroll={syncGutterScroll}
            spellCheck={false}
            wrap={wordWrap ? "soft" : "off"}
            className={`flex-1 h-full resize-none bg-transparent p-3 font-mono text-xs leading-6 text-slate-200 focus:outline-none focus-visible:ring-0 overflow-y-auto ${
              wordWrap ? "whitespace-pre-wrap break-words overflow-x-hidden" : "overflow-x-auto"
            }`}
          />
        </div>

        {/* Helpful Footer Hint */}
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
          <span className="inline-flex items-center gap-1.5">
            <Info className="w-3.5 h-3.5 text-slate-500 shrink-0" />
            {!reloadDevices ? (
              <span>Hot-reload is off — saves to disk only without touching running devices.</span>
            ) : affectedDevices.length > 0 ? (
              <span>
                Will hot-reload{" "}
                <strong className="text-slate-200">
                  {affectedDevices.map((d) => d.name).join(", ")}
                </strong>{" "}
                on save.
              </span>
            ) : (
              <span>No devices currently use this profile.</span>
            )}
          </span>
          <span className="font-mono text-slate-500">Tab: 2 spaces · Ctrl/Cmd+S: Save</span>
        </div>
      </div>

      {/* Import snmpwalk / snmprec Modal */}
      {showImportModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-[2px] p-4"
          onClick={() => !importing && setShowImportModal(false)}
        >
          <form
            role="dialog"
            aria-modal="true"
            aria-labelledby="import-walk-title"
            onClick={(e) => e.stopPropagation()}
            onSubmit={handleImportSubmit}
            className="animate-fade-scale-in w-full max-w-2xl rounded-xl border border-noc-borderStrong bg-noc-surface p-5 shadow-2xl space-y-4"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 id="import-walk-title" className="text-base font-bold text-white flex items-center gap-2">
                  <Upload className="w-4 h-4 text-emerald-400" />
                  Import snmpwalk / .snmprec Profile
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Turn a capture from real hardware into a ready-to-run YAML profile. Auto-detects vendor from{" "}
                  <code className="text-slate-300">sysObjectID.0</code> and animates{" "}
                  <code className="text-slate-300">sysUpTime.0</code>.
                </p>
              </div>
              <button
                type="button"
                disabled={importing}
                onClick={() => setShowImportModal(false)}
                aria-label="Close import modal"
                className="rounded-md p-1 text-slate-400 hover:bg-white/5 hover:text-white transition"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="rounded-lg border border-noc-border bg-noc-code px-3 py-2 text-[11px] font-mono text-slate-300">
              snmpwalk -On -v2c -c public &lt;device-ip&gt; 1.3.6.1.2.1.1 &gt; device.walk
            </div>

            {importError && (
              <div className="rounded-lg border border-rose-500/45 bg-rose-950/30 px-3 py-2 text-xs text-rose-200">
                {importError}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div>
                <label className="text-slate-300 font-medium">Profile ID</label>
                <input
                  required
                  value={importForm.profile_id}
                  onChange={(e) => setImportForm({ ...importForm, profile_id: e.target.value })}
                  placeholder="e.g. paloalto_pa440"
                  className="mt-1 w-full rounded-lg border border-noc-borderStrong bg-noc-inset px-3 py-1.5 font-mono text-slate-100 placeholder:text-slate-500"
                />
              </div>
              <div>
                <label className="text-slate-300 font-medium">Input Format</label>
                <select
                  value={importForm.format}
                  onChange={(e) =>
                    setImportForm({
                      ...importForm,
                      format: e.target.value as "auto" | "snmpwalk" | "snmprec",
                    })
                  }
                  className="mt-1 w-full rounded-lg border border-noc-borderStrong bg-noc-inset px-3 py-1.5 text-slate-100"
                >
                  <option value="auto">Auto-detect (snmpwalk / snmprec)</option>
                  <option value="snmpwalk">Net-SNMP snmpwalk -On</option>
                  <option value="snmprec">snmpsim .snmprec</option>
                </select>
              </div>
              <div>
                <label className="text-slate-300 font-medium">
                  Vendor <span className="text-slate-500 font-normal">(optional)</span>
                </label>
                <input
                  value={importForm.vendor}
                  onChange={(e) => setImportForm({ ...importForm, vendor: e.target.value })}
                  placeholder="Auto-detected from sysObjectID"
                  className="mt-1 w-full rounded-lg border border-noc-borderStrong bg-noc-inset px-3 py-1.5 text-slate-100 placeholder:text-slate-500"
                />
              </div>
              <div>
                <label className="text-slate-300 font-medium">
                  Device Type <span className="text-slate-500 font-normal">(optional)</span>
                </label>
                <input
                  value={importForm.device_type}
                  onChange={(e) => setImportForm({ ...importForm, device_type: e.target.value })}
                  placeholder="e.g. Firewall, Switch, UPS"
                  className="mt-1 w-full rounded-lg border border-noc-borderStrong bg-noc-inset px-3 py-1.5 text-slate-100 placeholder:text-slate-500"
                />
              </div>
            </div>

            <div className="space-y-1.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <label className="text-slate-300 font-medium">Walk Capture Data</label>
                <div className="flex items-center gap-2">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".txt,.log,.walk,.snmprec,.snmp"
                    onChange={handleImportFile}
                    className="hidden"
                  />
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex items-center gap-1 rounded-md border border-noc-borderStrong bg-noc-inset px-2.5 py-1 text-[11px] font-medium text-sky-300 hover:bg-noc-elevated transition"
                  >
                    <Upload className="w-3 h-3" /> Choose File
                  </button>
                </div>
              </div>
              <textarea
                rows={8}
                required
                value={importForm.content}
                onChange={(e) => setImportForm({ ...importForm, content: e.target.value })}
                placeholder={`.1.3.6.1.2.1.1.1.0 = STRING: "Example Device OS v1.0"\n.1.3.6.1.2.1.1.2.0 = OID: .1.3.6.1.4.1.9.1.2800\n.1.3.6.1.2.1.1.3.0 = Timeticks: (123456) 0:20:34.56`}
                spellCheck={false}
                className="w-full rounded-lg border border-noc-borderStrong bg-noc-code p-2.5 font-mono text-[11px] leading-relaxed text-slate-200 placeholder:text-slate-600 focus:border-sky-500"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={importForm.overwrite}
                  onChange={(e) => setImportForm({ ...importForm, overwrite: e.target.checked })}
                  className="rounded border-slate-600 bg-slate-800 text-sky-500"
                />
                Overwrite if profile ID already exists
              </label>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={importing}
                  onClick={() => setShowImportModal(false)}
                  className="rounded-lg border border-noc-borderStrong bg-noc-inset px-3.5 py-2 text-xs font-medium text-slate-300 hover:bg-noc-elevated hover:text-white transition"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={importing}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500 transition disabled:opacity-50"
                >
                  <Upload className="w-3.5 h-3.5" />
                  {importing ? "Importing..." : "Import Profile"}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
