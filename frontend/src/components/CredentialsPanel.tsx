import React, { useEffect, useState } from "react";
import { Eye, EyeOff, KeyRound, Plus, Save, Trash2 } from "lucide-react";
import type { DeviceDetail, SnmpV2Config, SnmpV3User } from "../api/client";

const HEX_ENGINE_ID_RE = /^[0-9a-fA-F]{10,64}$/;

interface Props {
  device: DeviceDetail;
  onSave: (payload: {
    snmp_v2: SnmpV2Config;
    snmp_v3_users: SnmpV3User[];
    engine_id: string;
  }) => Promise<void>;
}

export const CredentialsPanel: React.FC<Props> = ({ device, onSave }) => {
  const [v2, setV2] = useState<SnmpV2Config>(device.snmp_v2);
  const [users, setUsers] = useState<SnmpV3User[]>(device.snmp_v3_users);
  const [engineId, setEngineId] = useState(device.engine_id);
  const [showSecrets, setShowSecrets] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setV2(device.snmp_v2);
    setUsers(device.snmp_v3_users);
    setEngineId(device.engine_id);
    setError(null);
  }, [device.id, device.engine_id, device.snmp_v2, device.snmp_v3_users]);

  const handleSave = async () => {
    const cleanedEngine = engineId.trim();
    if (!HEX_ENGINE_ID_RE.test(cleanedEngine) || cleanedEngine.length % 2 !== 0) {
      setError("EngineID must be an even-length hex string between 10 and 64 characters (5–32 bytes).");
      return;
    }
    setError(null);
    setSaving(true);
    try {
      await onSave({ snmp_v2: v2, snmp_v3_users: users, engine_id: cleanedEngine.toLowerCase() });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#1e2a40] bg-[#0c121e] px-3.5 py-2 text-xs text-slate-400">
        <span>
          Existing write communities and SNMPv3 keys are masked (<code className="text-slate-300">********</code>). Leave unchanged to keep stored secrets, or enter new values to rotate.
        </span>
        <button
          type="button"
          onClick={() => setShowSecrets((s) => !s)}
          className="flex items-center gap-1.5 rounded bg-slate-800 px-2.5 py-1 text-slate-300 hover:text-white"
        >
          {showSecrets ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
          {showSecrets ? "Hide Typed Keys" : "Reveal Typed Keys"}
        </button>
      </div>

      {error && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-950/30 px-3.5 py-2.5 text-xs text-rose-300">
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* SNMPv2c */}
        <div className="rounded-xl border border-[#233047] bg-[#111827] p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
              <KeyRound className="w-4 h-4 text-sky-400" /> SNMPv2c Community Strings
            </h3>
            <label className="flex items-center gap-2 text-xs text-slate-300">
              <input
                type="checkbox"
                checked={v2.enabled}
                onChange={(e) => setV2({ ...v2, enabled: e.target.checked })}
              />
              Enabled
            </label>
          </div>

          <div className="space-y-2.5">
            <div>
              <label className="text-xs text-slate-400">Read-Only Community</label>
              <input
                value={v2.read_community}
                onChange={(e) => setV2({ ...v2, read_community: e.target.value })}
                className="mt-1 w-full rounded-lg border border-[#2a3954] bg-[#0c121e] px-3 py-1.5 text-sm font-mono text-slate-100"
              />
            </div>
            <div>
              <label className="text-xs text-slate-400">Read-Write Community (for SNMP SET)</label>
              <input
                type={showSecrets ? "text" : "password"}
                value={v2.write_community}
                onChange={(e) => setV2({ ...v2, write_community: e.target.value })}
                placeholder="******** (unchanged)"
                className="mt-1 w-full rounded-lg border border-[#2a3954] bg-[#0c121e] px-3 py-1.5 text-sm font-mono text-slate-100"
              />
            </div>
          </div>
        </div>

        {/* EngineID */}
        <div className="rounded-xl border border-[#233047] bg-[#111827] p-4 space-y-3">
          <h3 className="text-sm font-semibold text-slate-100">SNMPv3 Engine Identity</h3>
          <p className="text-xs text-slate-400">
            Unique hex EngineID (5–32 bytes) used for SNMPv3 USM localization and outbound SNMPv3 Trap authentication. Persisted across restarts.
          </p>
          <div>
            <label className="text-xs text-slate-400">snmpEngineID (hex)</label>
            <input
              value={engineId}
              onChange={(e) => setEngineId(e.target.value)}
              className="mt-1 w-full rounded-lg border border-[#2a3954] bg-[#0c121e] px-3 py-1.5 text-sm font-mono text-sky-300"
            />
          </div>
        </div>
      </div>

      {/* SNMPv3 USM Users */}
      <div className="rounded-xl border border-[#233047] bg-[#111827] p-4 space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-slate-100">SNMPv3 USM Users</h3>
          <button
            type="button"
            onClick={() =>
              setUsers([
                ...users,
                {
                  username: `user${users.length + 1}`,
                  auth_protocol: "SHA",
                  auth_key: "",
                  priv_protocol: "AES128",
                  priv_key: "",
                  writable: false,
                },
              ])
            }
            className="flex items-center gap-1 rounded-lg bg-slate-800 border border-slate-700 px-2.5 py-1 text-xs text-slate-200 hover:bg-slate-700"
          >
            <Plus className="w-3.5 h-3.5" /> Add User
          </button>
        </div>

        <div className="space-y-2.5">
          {users.map((u, idx) => (
            <div
              key={idx}
              className="grid grid-cols-1 md:grid-cols-6 gap-2 items-center rounded-lg border border-[#1d293e] bg-[#0c121e] p-2.5 text-xs"
            >
              <input
                value={u.username}
                onChange={(e) => {
                  const next = [...users];
                  next[idx] = { ...u, username: e.target.value };
                  setUsers(next);
                }}
                placeholder="Username"
                className="rounded border border-[#2a3954] bg-[#111827] px-2 py-1.5 font-mono text-slate-100"
              />
              <select
                value={u.auth_protocol}
                onChange={(e) => {
                  const next = [...users];
                  next[idx] = {
                    ...u,
                    auth_protocol: e.target.value as SnmpV3User["auth_protocol"],
                  };
                  setUsers(next);
                }}
                className="rounded border border-[#2a3954] bg-[#111827] px-2 py-1.5 text-slate-100"
              >
                {["NONE", "MD5", "SHA", "SHA224", "SHA256", "SHA384", "SHA512"].map((p) => (
                  <option key={p} value={p}>
                    Auth: {p}
                  </option>
                ))}
              </select>
              <input
                type={showSecrets ? "text" : "password"}
                value={u.auth_key}
                onChange={(e) => {
                  const next = [...users];
                  next[idx] = { ...u, auth_key: e.target.value };
                  setUsers(next);
                }}
                placeholder="Auth Key"
                className="rounded border border-[#2a3954] bg-[#111827] px-2 py-1.5 font-mono text-slate-100"
              />
              <select
                value={u.priv_protocol}
                onChange={(e) => {
                  const next = [...users];
                  next[idx] = {
                    ...u,
                    priv_protocol: e.target.value as SnmpV3User["priv_protocol"],
                  };
                  setUsers(next);
                }}
                className="rounded border border-[#2a3954] bg-[#111827] px-2 py-1.5 text-slate-100"
              >
                {["NONE", "DES", "AES128", "AES192", "AES256"].map((p) => (
                  <option key={p} value={p}>
                    Priv: {p}
                  </option>
                ))}
              </select>
              <input
                type={showSecrets ? "text" : "password"}
                value={u.priv_key}
                onChange={(e) => {
                  const next = [...users];
                  next[idx] = { ...u, priv_key: e.target.value };
                  setUsers(next);
                }}
                placeholder="Priv Key"
                className="rounded border border-[#2a3954] bg-[#111827] px-2 py-1.5 font-mono text-slate-100"
              />
              <div className="flex items-center justify-between gap-2">
                <label className="flex items-center gap-1 text-slate-400">
                  <input
                    type="checkbox"
                    checked={u.writable}
                    onChange={(e) => {
                      const next = [...users];
                      next[idx] = { ...u, writable: e.target.checked };
                      setUsers(next);
                    }}
                  />
                  RW
                </label>
                <button
                  type="button"
                  onClick={() => setUsers(users.filter((_, i) => i !== idx))}
                  className="rounded p-1 text-slate-500 hover:text-rose-400"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>

      <div className="flex justify-end">
        <button
          type="button"
          onClick={handleSave}
          disabled={saving}
          className="flex items-center gap-2 rounded-lg bg-sky-600 px-4 py-2 text-sm font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
        >
          <Save className="w-4 h-4" />
          {saving ? "Reloading SNMP Agent..." : "Save & Reload Agent"}
        </button>
      </div>
    </div>
  );
};
