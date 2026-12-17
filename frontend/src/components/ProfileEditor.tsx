import React, { useEffect, useState } from "react";
import { Copy, FileCode2, Plus, RefreshCw, Save, Trash2 } from "lucide-react";
import { api, type ProfileSummary } from "../api/client";

interface Props {
  onNotify: (msg: string) => void;
  onProfilesChanged?: () => void;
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

export const ProfileEditor: React.FC<Props> = ({ onNotify, onProfilesChanged }) => {
  const [profiles, setProfiles] = useState<ProfileSummary[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [yamlText, setYamlText] = useState("");
  const [savedYaml, setSavedYaml] = useState("");
  const [saving, setSaving] = useState(false);
  const [reloadDevices, setReloadDevices] = useState(true);
  const [newProfileId, setNewProfileId] = useState("");
  const [showNewBar, setShowNewBar] = useState(false);

  const isDirty = yamlText !== savedYaml;

  const load = async (selectId?: string) => {
    const list = await api.listProfiles();
    setProfiles(list);
    if (selectId) {
      setSelectedId(selectId);
    } else if (!selectedId && list.length > 0) {
      setSelectedId(list[0].id);
    }
  };

  useEffect(() => {
    load();
  }, []);

  useEffect(() => {
    if (!selectedId) return;
    api.getProfileYaml(selectedId).then((res) => {
      setYamlText(res.yaml_content);
      setSavedYaml(res.yaml_content);
    });
  }, [selectedId]);

  const handleSelectProfile = (id: string) => {
    if (id === selectedId) return;
    if (isDirty && !confirm("You have unsaved YAML edits. Discard changes and switch profiles?")) {
      return;
    }
    setSelectedId(id);
  };

  const handleSave = async () => {
    if (!selectedId) return;
    setSaving(true);
    try {
      const res = await api.saveProfileYaml(selectedId, yamlText, reloadDevices);
      setSavedYaml(yamlText);
      const reloadedCount = res.reloaded_devices?.length ?? 0;
      onNotify(
        reloadedCount > 0
          ? `Saved '${selectedId}' & hot-reloaded ${reloadedCount} device(s)`
          : `Saved YAML profile '${selectedId}'`
      );
      await load();
      onProfilesChanged?.();
    } catch (e) {
      onNotify(`YAML validation error: ${(e as Error).message}`);
    } finally {
      setSaving(false);
    }
  };

  const handleCreateOrClone = async (cloneCurrent: boolean) => {
    const slug = newProfileId.trim();
    if (!/^[a-zA-Z0-9_-]+$/.test(slug)) {
      onNotify("Profile ID must use only letters, digits, '_' or '-'");
      return;
    }
    const content = cloneCurrent && yamlText
      ? yamlText.replace(/^(\s*profile:\s*).+$/m, `$1${slug}`)
      : STARTER_PROFILE(slug);
    setSaving(true);
    try {
      await api.saveProfileYaml(slug, content, false);
      setNewProfileId("");
      setShowNewBar(false);
      await load(slug);
      setYamlText(content);
      setSavedYaml(content);
      onProfilesChanged?.();
      onNotify(`Created profile '${slug}'`);
    } catch (e) {
      onNotify(`Profile create failed: ${(e as Error).message}`);
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!selectedId) return;
    if (!confirm(`Delete YAML profile '${selectedId}'?`)) return;
    try {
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
    } catch (e) {
      onNotify(`Delete failed: ${(e as Error).message}`);
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-4 gap-4">
      <div className="space-y-2">
        <div className="flex items-center justify-between px-1">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
            Vendor YAML Profiles
          </h3>
          <button
            onClick={() => setShowNewBar((v) => !v)}
            className="flex items-center gap-1 rounded bg-sky-600/20 border border-sky-500/40 px-2 py-0.5 text-[11px] font-medium text-sky-300 hover:bg-sky-600/30"
          >
            <Plus className="w-3 h-3" /> New
          </button>
        </div>

        {showNewBar && (
          <div className="rounded-xl border border-sky-500/40 bg-[#111827] p-3 space-y-2 text-xs">
            <input
              value={newProfileId}
              onChange={(e) => setNewProfileId(e.target.value)}
              placeholder="new_profile_id"
              className="w-full rounded border border-[#2a3954] bg-[#0c121e] px-2.5 py-1.5 font-mono text-slate-100"
            />
            <div className="flex gap-1.5">
              <button
                onClick={() => handleCreateOrClone(false)}
                disabled={saving}
                className="flex-1 rounded bg-sky-600 px-2 py-1 font-semibold text-white hover:bg-sky-500"
              >
                Blank
              </button>
              <button
                onClick={() => handleCreateOrClone(true)}
                disabled={saving || !selectedId}
                className="flex-1 flex items-center justify-center gap-1 rounded bg-slate-800 border border-slate-700 px-2 py-1 text-slate-200 hover:bg-slate-700"
              >
                <Copy className="w-3 h-3" /> Clone Current
              </button>
            </div>
          </div>
        )}

        {profiles.map((p) => (
          <button
            key={p.id}
            onClick={() => handleSelectProfile(p.id)}
            className={`w-full text-left rounded-xl border p-3 transition ${
              selectedId === p.id
                ? "border-sky-500/60 bg-sky-950/25"
                : "border-[#233047] bg-[#111827] hover:border-slate-600"
            }`}
          >
            <div className="flex items-center justify-between">
              <span className="text-sm font-semibold text-slate-100">{p.id}</span>
              <span className="text-[10px] rounded bg-slate-800 px-1.5 py-0.5 text-sky-300">
                {p.vendor}
              </span>
            </div>
            <div className="text-xs text-slate-400 mt-0.5">{p.device_type}</div>
            <div className="text-[11px] text-slate-500 mt-1">
              {p.oid_count} OIDs · {p.scenario_count} scenarios · {p.trap_count} traps
            </div>
          </button>
        ))}
      </div>

      <div className="lg:col-span-3 rounded-xl border border-[#233047] bg-[#111827] p-4 flex flex-col space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
            <FileCode2 className="w-4 h-4 text-sky-400" />
            profiles/{selectedId}.yaml
            {isDirty && (
              <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
                Unsaved
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1.5 text-xs text-slate-400">
              <input
                type="checkbox"
                checked={reloadDevices}
                onChange={(e) => setReloadDevices(e.target.checked)}
              />
              <RefreshCw className="w-3 h-3" /> Hot-reload matching devices
            </label>
            <button
              onClick={handleDelete}
              disabled={!selectedId}
              className="flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs text-slate-300 hover:text-rose-400 disabled:opacity-40"
              title="Delete Profile"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={handleSave}
              disabled={saving || !selectedId}
              className="flex items-center gap-1.5 rounded-lg bg-sky-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
            >
              <Save className="w-3.5 h-3.5" />
              {saving ? "Validating & Saving..." : "Save Profile YAML"}
            </button>
          </div>
        </div>

        <textarea
          value={yamlText}
          onChange={(e) => setYamlText(e.target.value)}
          spellCheck={false}
          className="h-[600px] w-full rounded-lg border border-[#1f2c44] bg-[#080c14] p-3 font-mono text-xs text-slate-200 leading-relaxed focus:border-sky-500 focus:outline-none"
        />
      </div>
    </div>
  );
};
