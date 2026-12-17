import React, { useState } from "react";
import { Eye, EyeOff, KeyRound, Plus, Save, Trash2 } from "lucide-react";
import type { DeviceDetail, SnmpV2Config, SnmpV3User } from "../api/client";

interface Props {
  device: DeviceDetail;
  onSave: (payload: {
    snmp_v2: SnmpV2Config;
    snmp_v3_users: SnmpV3User[];
    engine_id: string;
  }) => Promise<void>;
}

interface EditableV3User extends SnmpV3User {
  _rowId: string;
}

export const CredentialsPanel: React.FC<Props> = ({ device, onSave }) => {
  const [v2, setV2] = useState<SnmpV2Config>(device.snmp_v2);
  const [users, setUsers] = useState<EditableV3User[]>(() =>
    device.snmp_v3_users.map((u, idx) => ({ ...u, _rowId: `${device.id}-u-${idx}` }))
  );
  const [engineId, setEngineId] = useState(device.engine_id);
  const [showSecrets, setShowSecrets] = useState(false);
  const [saving, setSaving] = useState(false);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const cleanUsers: SnmpV3User[] = users.map(({ _rowId: _, ...rest }) => rest);
      await onSave({ snmp_v2: v2, snmp_v3_users: cleanUsers, engine_id: engineId });
    } finally {
      setSaving(false);
    }
  };

  const updateUser = (rowId: string, patch: Partial<SnmpV3User>) => {
    setUsers((prev) => prev.map((u) => (u._rowId === rowId ? { ...u, ...patch } : u)));
  };

  return (
    <form onSubmit={handleSave} className="space-y-5">
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {/* SNMPv2c */}
        <section className="surface-panel p-5 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-base font-semibold text-slate-100 flex items-center gap-2">
              <KeyRound className="w-4 h-4 text-sky-400" aria-hidden="true" />
              SNMPv2c community strings
            </h2>
            <label className="flex items-center gap-2 text-[13px] text-slate-200 cursor-pointer select-none min-h-[36px]">
              <input
                type="checkbox"
                checked={v2.enabled}
                onChange={(e) => setV2({ ...v2, enabled: e.target.checked })}
                className="h-4 w-4 rounded border-slate-500 bg-noc-inset accent-sky-400"
              />
              <span>Enabled</span>
            </label>
          </div>

          <div className="space-y-4">
            <div>
              <label htmlFor="v2-ro" className="field-label">
                Read-only community
              </label>
              <input
                id="v2-ro"
                value={v2.read_community}
                onChange={(e) => setV2({ ...v2, read_community: e.target.value })}
                className="input-field font-mono"
              />
            </div>
            <div>
              <label htmlFor="v2-rw" className="field-label">
                Read-write community (for SNMP SET)
              </label>
              <input
                id="v2-rw"
                value={v2.write_community}
                onChange={(e) => setV2({ ...v2, write_community: e.target.value })}
                className="input-field font-mono"
              />
            </div>
          </div>
        </section>

        {/* EngineID */}
        <section className="surface-panel p-5 space-y-4">
          <h2 className="text-base font-semibold text-slate-100">SNMPv3 engine identity</h2>
          <p className="text-[13px] text-slate-400 leading-relaxed">
            Unique hex EngineID used for SNMPv3 USM key localization and outbound SNMPv3 trap authentication.
          </p>
          <div>
            <label htmlFor="v3-engine-id" className="field-label">
              snmpEngineID (hex)
            </label>
            <input
              id="v3-engine-id"
              value={engineId}
              onChange={(e) => setEngineId(e.target.value)}
              className="input-field font-mono text-sky-300"
            />
          </div>
        </section>
      </div>

      {/* SNMPv3 USM Users */}
      <section className="surface-panel overflow-hidden">
        <div className="px-5 py-4 border-b border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-semibold text-slate-100">SNMPv3 USM users</h2>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setShowSecrets((s) => !s)}
              className="btn btn-secondary"
            >
              {showSecrets ? (
                <>
                  <EyeOff className="w-4 h-4" aria-hidden="true" />
                  <span>Hide keys</span>
                </>
              ) : (
                <>
                  <Eye className="w-4 h-4" aria-hidden="true" />
                  <span>Reveal keys</span>
                </>
              )}
            </button>
            <button
              type="button"
              onClick={() =>
                setUsers((prev) => [
                  ...prev,
                  {
                    _rowId: `new-${Date.now()}-${prev.length}`,
                    username: `user${prev.length + 1}`,
                    auth_protocol: "SHA",
                    auth_key: "AuthPass123!",
                    priv_protocol: "AES128",
                    priv_key: "PrivPass123!",
                    writable: false,
                  },
                ])
              }
              className="btn btn-secondary"
            >
              <Plus className="w-4 h-4" aria-hidden="true" />
              <span>Add user</span>
            </button>
          </div>
        </div>

        {users.length === 0 ? (
          <div className="p-6 text-center text-sm text-slate-400">
            No SNMPv3 USM users configured on this device.
          </div>
        ) : (
          <div className="divide-y divide-[var(--border-subtle)]">
            {users.map((u) => (
              <div
                key={u._rowId}
                className="p-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-3 items-end"
              >
                <div className="lg:col-span-2">
                  <label htmlFor={`u-name-${u._rowId}`} className="field-label">
                    Username
                  </label>
                  <input
                    id={`u-name-${u._rowId}`}
                    value={u.username}
                    onChange={(e) => updateUser(u._rowId, { username: e.target.value })}
                    className="input-field font-mono"
                  />
                </div>
                <div className="lg:col-span-2">
                  <label htmlFor={`u-authp-${u._rowId}`} className="field-label">
                    Auth protocol
                  </label>
                  <select
                    id={`u-authp-${u._rowId}`}
                    value={u.auth_protocol}
                    onChange={(e) =>
                      updateUser(u._rowId, {
                        auth_protocol: e.target.value as SnmpV3User["auth_protocol"],
                      })
                    }
                    className="input-field"
                  >
                    {["NONE", "MD5", "SHA", "SHA224", "SHA256", "SHA384", "SHA512"].map((p) => (
                      <option key={p} value={p}>
                        {p}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="lg:col-span-2">
                  <label htmlFor={`u-authk-${u._rowId}`} className="field-label">
                    Auth passphrase
                  </label>
                  <input
                    id={`u-authk-${u._rowId}`}
                    type={showSecrets ? "text" : "password"}
                    value={u.auth_key}
                    onChange={(e) => updateUser(u._rowId, { auth_key: e.target.value })}
                    className="input-field font-mono"
                  />
                </div>
                <div className="lg:col-span-2">
                  <label htmlFor={`u-privp-${u._rowId}`} className="field-label">
                    Priv protocol
                  </label>
                  <select
                    id={`u-privp-${u._rowId}`}
                    value={u.priv_protocol}
                    onChange={(e) =>
                      updateUser(u._rowId, {
                        priv_protocol: e.target.value as SnmpV3User["priv_protocol"],
                      })
                    }
                    className="input-field"
                  >
                    {["NONE", "DES", "AES128", "AES192", "AES256"].map((p) => (
                      <option key={p} value={p}>
                        {p}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="lg:col-span-2">
                  <label htmlFor={`u-privk-${u._rowId}`} className="field-label">
                    Priv passphrase
                  </label>
                  <input
                    id={`u-privk-${u._rowId}`}
                    type={showSecrets ? "text" : "password"}
                    value={u.priv_key}
                    onChange={(e) => updateUser(u._rowId, { priv_key: e.target.value })}
                    className="input-field font-mono"
                  />
                </div>
                <div className="lg:col-span-2 flex items-center justify-between gap-2 min-h-[40px]">
                  <label className="flex items-center gap-2 text-[13px] text-slate-300 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={u.writable}
                      onChange={(e) => updateUser(u._rowId, { writable: e.target.checked })}
                      className="h-4 w-4 rounded border-slate-500 bg-noc-inset accent-sky-400"
                    />
                    <span>Read-write</span>
                  </label>
                  <button
                    type="button"
                    onClick={() => setUsers((prev) => prev.filter((item) => item._rowId !== u._rowId))}
                    aria-label={`Remove SNMPv3 user ${u.username}`}
                    title="Remove user"
                    className="btn-icon hover:text-rose-300"
                  >
                    <Trash2 className="w-4 h-4" aria-hidden="true" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <div className="flex justify-end">
        <button type="submit" disabled={saving} className="btn btn-primary w-full sm:w-auto">
          <Save className="w-4 h-4" aria-hidden="true" />
          <span>{saving ? "Reloading SNMP agent…" : "Save and reload agent"}</span>
        </button>
      </div>
    </form>
  );
};
