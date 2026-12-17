import React, { useEffect, useState } from "react";
import { FileCode2, Save } from "lucide-react";
import { api, type ProfileSummary } from "../api/client";

interface Props {
  onNotify: (msg: string) => void;
}

export const ProfileEditor: React.FC<Props> = ({ onNotify }) => {
  const [profiles, setProfiles] = useState<ProfileSummary[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [yamlText, setYamlText] = useState("");
  const [saving, setSaving] = useState(false);

  const load = async () => {
    const list = await api.listProfiles();
    setProfiles(list);
    if (!selectedId && list.length > 0) {
      setSelectedId(list[0].id);
    }
  };

  useEffect(() => {
    load();
  }, []);

  useEffect(() => {
    if (!selectedId) return;
    api.getProfileYaml(selectedId).then((res) => setYamlText(res.yaml_content));
  }, [selectedId]);

  const handleSave = async () => {
    if (!selectedId) return;
    setSaving(true);
    try {
      await api.saveProfileYaml(selectedId, yamlText);
      onNotify(`Saved YAML profile '${selectedId}'`);
      load();
    } catch (e) {
      onNotify(`YAML validation error: ${(e as Error).message}`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-4 gap-4">
      <div className="space-y-2">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400 px-1">
          Vendor YAML Profiles
        </h3>
        {profiles.map((p) => (
          <button
            key={p.id}
            onClick={() => setSelectedId(p.id)}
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
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
            <FileCode2 className="w-4 h-4 text-sky-400" />
            profiles/{selectedId}.yaml
          </div>
          <button
            onClick={handleSave}
            disabled={saving}
            className="flex items-center gap-1.5 rounded-lg bg-sky-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
          >
            <Save className="w-3.5 h-3.5" />
            {saving ? "Validating & Saving..." : "Save Profile YAML"}
          </button>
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
