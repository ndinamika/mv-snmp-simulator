import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  Plus,
  RotateCcw,
  Save,
  ShieldCheck,
  Terminal,
  Trash2,
} from "lucide-react";
import type { DeviceDetail, SnmpV2Config, SnmpV3User } from "../api/client";
import { buildSnmpCommand, copyToClipboard, formatCliCopyToast, getSnmpCliCopyMeta } from "../utils/snmpCli";

const HEX_ENGINE_ID_RE = /^[0-9a-fA-F]{10,64}$/;
const MASKED_SENTINEL = "********";

const AUTH_PROTOCOLS: SnmpV3User["auth_protocol"][] = [
  "NONE",
  "MD5",
  "SHA",
  "SHA224",
  "SHA256",
  "SHA384",
  "SHA512",
];

const PRIV_PROTOCOLS: SnmpV3User["priv_protocol"][] = [
  "NONE",
  "DES",
  "AES128",
  "AES192",
  "AES256",
];

interface Props {
  device: DeviceDetail;
  onSave: (payload: {
    snmp_v2: SnmpV2Config;
    snmp_v3_users: SnmpV3User[];
    engine_id: string;
  }) => Promise<void>;
  onNotify?: (msg: string) => void;
}

export const CredentialsPanel: React.FC<Props> = ({ device, onSave, onNotify }) => {
  const [v2, setV2] = useState<SnmpV2Config>(device.snmp_v2);
  const [users, setUsers] = useState<SnmpV3User[]>(device.snmp_v3_users);
  const [engineId, setEngineId] = useState(device.engine_id);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [revealed, setRevealed] = useState<Record<string, boolean>>({});
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const lastDeviceIdRef = useRef<string>(device.id);
  const lastSyncedCredsRef = useRef<string>(
    JSON.stringify({ v2: device.snmp_v2, users: device.snmp_v3_users, engineId: device.engine_id })
  );

  const isDirty = useMemo(() => {
    return (
      JSON.stringify(v2) !== JSON.stringify(device.snmp_v2) ||
      JSON.stringify(users) !== JSON.stringify(device.snmp_v3_users) ||
      engineId !== device.engine_id
    );
  }, [v2, users, engineId, device.snmp_v2, device.snmp_v3_users, device.engine_id]);

  // Reset drafts on device switch, or when server credentials change AND user has no unsaved edits
  useEffect(() => {
    const serverSnapshot = JSON.stringify({
      v2: device.snmp_v2,
      users: device.snmp_v3_users,
      engineId: device.engine_id,
    });
    if (lastDeviceIdRef.current !== device.id) {
      lastDeviceIdRef.current = device.id;
      lastSyncedCredsRef.current = serverSnapshot;
      setV2(device.snmp_v2);
      setUsers(device.snmp_v3_users);
      setEngineId(device.engine_id);
      setError(null);
      return;
    }
    if (serverSnapshot !== lastSyncedCredsRef.current && !isDirty) {
      lastSyncedCredsRef.current = serverSnapshot;
      setV2(device.snmp_v2);
      setUsers(device.snmp_v3_users);
      setEngineId(device.engine_id);
    }
  }, [device.id, device.snmp_v2, device.snmp_v3_users, device.engine_id, isDirty]);

  const toggleReveal = (key: string) =>
    setRevealed((prev) => ({ ...prev, [key]: !prev[key] }));

  const handleCopy = async (key: string, text: string, label: string) => {
    const ok = await copyToClipboard(text);
    if (ok) {
      setCopiedKey(key);
      onNotify?.(label);
      setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 1500);
    }
  };

  const handleDiscard = () => {
    setV2(device.snmp_v2);
    setUsers(device.snmp_v3_users);
    setEngineId(device.engine_id);
    setError(null);
  };

  const handleSave = async () => {
    const cleanedEngine = engineId.trim();
    if (!HEX_ENGINE_ID_RE.test(cleanedEngine) || cleanedEngine.length % 2 !== 0) {
      setError(
        "EngineID must be an even-length hex string between 10 and 64 characters (5–32 bytes)."
      );
      return;
    }
    setError(null);
    setSaving(true);
    try {
      await onSave({
        snmp_v2: v2,
        snmp_v3_users: users,
        engine_id: cleanedEngine.toLowerCase(),
      });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const updateUser = (idx: number, patch: Partial<SnmpV3User>) => {
    setUsers((prev) => {
      const next = [...prev];
      const merged = { ...next[idx], ...patch };
      if (merged.auth_protocol === "NONE") {
        merged.priv_protocol = "NONE";
      }
      next[idx] = merged;
      return next;
    });
  };

  return (
    <div className="space-y-4">
      {/* Secret Masking Guidance */}
      <div className="rounded-xl bg-noc-surface px-4 py-2.5 text-xs text-slate-400">
        Stored write communities and SNMPv3 keys are returned masked (
        <code className="text-slate-300">{MASKED_SENTINEL}</code>). Leave masked values unchanged to keep existing secrets, or type new values to rotate them.
      </div>

      {/* Validation / API Error */}
      {error && (
        <div className="rounded-lg border border-rose-500/45 bg-rose-950/30 px-3.5 py-2.5 text-xs text-rose-300">
          {error}
        </div>
      )}

      {/* Unsaved Changes Banner */}
      {isDirty && (
        <div className="sticky top-3 z-20 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/45 bg-[#1b170e]/95 backdrop-blur px-4 py-2.5 text-xs shadow-lg">
          <div className="flex items-center gap-2 text-amber-200 font-medium">
            <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
            You have unsaved credential changes. Save to reload the live SNMP agent.
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleDiscard}
              disabled={saving}
              className="inline-flex items-center gap-1 rounded-lg border border-noc-borderStrong bg-noc-inset px-2.5 py-1.5 text-xs font-medium text-slate-300 hover:text-white transition"
            >
              <RotateCcw className="w-3.5 h-3.5" /> Discard
            </button>
            <button
              type="button"
              onClick={handleSave}
              disabled={saving}
              className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 transition disabled:opacity-50"
            >
              <Save className="w-3.5 h-3.5" />
              {saving ? "Reloading..." : "Save & Reload"}
            </button>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
        {/* SNMPv2c */}
        <div className="rounded-xl bg-noc-surface p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
              <KeyRound className="w-4 h-4 text-slate-400" /> SNMPv2c Community Strings
            </h3>
            <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={v2.enabled}
                onChange={(e) => setV2({ ...v2, enabled: e.target.checked })}
                className="rounded border-noc-borderStrong bg-noc-inset text-sky-500"
              />
              Enabled
            </label>
          </div>

          <div className={`space-y-3 transition-opacity ${v2.enabled ? "" : "opacity-50"}`}>
            <div>
              {(() => {
                const roMasked = v2.read_community === MASKED_SENTINEL;
                const roSet = Boolean(v2.read_community);
                const roShown = Boolean(revealed["v2_ro"]) && !roMasked;
                return (
                  <>
                    <div className="flex items-center justify-between gap-2">
                      <label className="text-xs font-medium text-slate-400">
                        Read-Only Community
                      </label>
                      <span
                        className={`rounded px-1.5 py-px text-[10px] font-medium ${
                          roMasked
                            ? "bg-emerald-500/15 text-emerald-300"
                            : roSet
                            ? "bg-sky-500/15 text-sky-300"
                            : "bg-amber-500/15 text-amber-300"
                        }`}
                      >
                        {roMasked ? "Set (masked)" : roSet ? "Set" : "Not set"}
                      </span>
                    </div>
                    <div className="mt-1 flex items-center gap-1.5">
                      <input
                        type={roShown ? "text" : "password"}
                        disabled={!v2.enabled}
                        value={v2.read_community}
                        onChange={(e) => {
                          const nextVal = e.target.value;
                          if (nextVal === MASKED_SENTINEL) {
                            setRevealed((prev) => ({ ...prev, v2_ro: false }));
                          }
                          setV2({ ...v2, read_community: nextVal });
                        }}
                        className="flex-1 rounded-lg border border-noc-borderStrong bg-noc-elevated px-3 py-1.5 text-xs font-mono text-slate-100"
                      />
                      <button
                        type="button"
                        disabled={!v2.enabled || roMasked}
                        onClick={() => toggleReveal("v2_ro")}
                        aria-label={roShown ? "Hide read-only community" : "Show read-only community"}
                        title={
                          roMasked
                            ? "Stored secret is masked — type a new value to reveal"
                            : roShown
                            ? "Hide community"
                            : "Show community"
                        }
                        className="h-8 w-8 shrink-0 flex items-center justify-center rounded-lg border border-noc-borderStrong bg-noc-elevated text-slate-400 hover:text-slate-200 disabled:opacity-35 disabled:cursor-not-allowed disabled:hover:text-slate-400 transition"
                      >
                        {roShown ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                      <button
                        type="button"
                        disabled={!v2.enabled || roMasked}
                        onClick={() =>
                          handleCopy("v2_ro", v2.read_community, "Copied RO community string")
                        }
                        aria-label="Copy read-only community"
                        title={roMasked ? "Stored secret is masked" : "Copy RO community"}
                        className="h-8 w-8 shrink-0 flex items-center justify-center rounded-lg border border-noc-borderStrong bg-noc-elevated text-slate-400 hover:text-sky-300 disabled:opacity-35 disabled:cursor-not-allowed transition"
                      >
                        {copiedKey === "v2_ro" ? (
                          <Check className="w-4 h-4 text-emerald-400" />
                        ) : (
                          <Copy className="w-4 h-4" />
                        )}
                      </button>
                    </div>
                  </>
                );
              })()}
            </div>

            <div>
              {(() => {
                const rwMasked = v2.write_community === MASKED_SENTINEL;
                const rwSet = Boolean(v2.write_community);
                const rwShown = Boolean(revealed["v2_rw"]) && !rwMasked;
                return (
                  <>
                    <div className="flex items-center justify-between gap-2">
                      <label className="text-xs font-medium text-slate-400">
                        Read-Write Community (for SNMP SET)
                      </label>
                      <span
                        className={`rounded px-1.5 py-px text-[10px] font-medium ${
                          rwMasked
                            ? "bg-emerald-500/15 text-emerald-300"
                            : rwSet
                            ? "bg-sky-500/15 text-sky-300"
                            : "bg-amber-500/15 text-amber-300"
                        }`}
                      >
                        {rwMasked ? "Set (masked)" : rwSet ? "Modified" : "Not set"}
                      </span>
                    </div>
                    <div className="mt-1 flex items-center gap-1.5">
                      <input
                        type={rwShown ? "text" : "password"}
                        disabled={!v2.enabled}
                        value={v2.write_community}
                        onChange={(e) => {
                          const nextVal = e.target.value;
                          if (nextVal === MASKED_SENTINEL) {
                            setRevealed((prev) => ({ ...prev, v2_rw: false }));
                          }
                          setV2({ ...v2, write_community: nextVal });
                        }}
                        placeholder={rwMasked ? "******** (unchanged)" : "Unset (optional)"}
                        className="flex-1 rounded-lg border border-noc-borderStrong bg-noc-elevated px-3 py-1.5 text-xs font-mono text-slate-100"
                      />
                      <button
                        type="button"
                        disabled={!v2.enabled || rwMasked}
                        onClick={() => toggleReveal("v2_rw")}
                        aria-label={rwShown ? "Hide read-write community" : "Show read-write community"}
                        title={
                          rwMasked
                            ? "Stored secret is masked — type a new value to reveal"
                            : rwShown
                            ? "Hide community"
                            : "Show community"
                        }
                        className="h-8 w-8 shrink-0 flex items-center justify-center rounded-lg border border-noc-borderStrong bg-noc-elevated text-slate-400 hover:text-slate-200 disabled:opacity-35 disabled:cursor-not-allowed disabled:hover:text-slate-400 transition"
                      >
                        {rwShown ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                  </>
                );
              })()}
            </div>
          </div>
        </div>

        {/* EngineID */}
        <div className="rounded-xl bg-noc-surface p-4 space-y-3">
          <h3 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-slate-400" /> SNMPv3 Engine Identity
          </h3>
          <p className="text-xs text-slate-400 leading-relaxed">
            Unique hex EngineID (5–32 bytes, even length) used for SNMPv3 USM key localization and outbound SNMPv3 Trap authentication. Persisted across restarts.
          </p>
          <div>
            <label className="text-xs font-medium text-slate-400">snmpEngineID (hex)</label>
            <div className="mt-1 flex items-center gap-1.5">
              <input
                value={engineId}
                onChange={(e) => setEngineId(e.target.value)}
                className="flex-1 rounded-lg border border-noc-borderStrong bg-noc-elevated px-3 py-1.5 text-xs font-mono text-slate-200"
              />
              <button
                type="button"
                onClick={() => handleCopy("engineId", engineId, "Copied snmpEngineID")}
                aria-label="Copy EngineID"
                title="Copy EngineID"
                className="h-8 w-8 shrink-0 flex items-center justify-center rounded-lg border border-noc-borderStrong bg-noc-elevated text-slate-400 hover:text-sky-300 transition"
              >
                {copiedKey === "engineId" ? (
                  <Check className="w-4 h-4 text-emerald-400" />
                ) : (
                  <Copy className="w-4 h-4" />
                )}
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* SNMPv3 USM Users */}
      <div className="rounded-xl bg-noc-surface p-4 space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-sm font-semibold text-slate-100">
              SNMPv3 USM Users ({users.length})
            </h3>
            <p className="text-[11px] text-slate-400">
              Keys are masked by default. New Auth &amp; Priv passphrases must be at least 8 characters when enabled.
            </p>
          </div>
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
            className="inline-flex items-center gap-1 rounded-lg bg-noc-elevated border border-noc-borderStrong px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-noc-inset transition"
          >
            <Plus className="w-3.5 h-3.5" /> Add User
          </button>
        </div>

        {users.length === 0 ? (
          <div className="rounded-lg border border-dashed border-noc-borderStrong bg-noc-elevated/60 py-6 text-center text-xs text-slate-500">
            No SNMPv3 USM users configured. Click &quot;Add User&quot; to enable SNMPv3 polling.
          </div>
        ) : (
          <div className="space-y-3">
            {users.map((u, idx) => {
              const authDisabled = u.auth_protocol === "NONE";
              const privDisabled = authDisabled || u.priv_protocol === "NONE";
              const authMasked = u.auth_key === MASKED_SENTINEL;
              const privMasked = u.priv_key === MASKED_SENTINEL;
              const authTooShort =
                !authDisabled && !authMasked && u.auth_key.length > 0 && u.auth_key.length < 8;
              const privTooShort =
                !privDisabled && !privMasked && u.priv_key.length > 0 && u.priv_key.length < 8;
              const secLevel = authDisabled
                ? "noAuthNoPriv"
                : privDisabled
                ? "authNoPriv"
                : "authPriv";
              const authRevKey = `u:${idx}:auth`;
              const privRevKey = `u:${idx}:priv`;
              const authShown = Boolean(revealed[authRevKey]) && !authMasked;
              const privShown = Boolean(revealed[privRevKey]) && !privMasked;

              return (
                <div
                  key={idx}
                  className="rounded-lg bg-noc-elevated p-3.5 space-y-3 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-noc-border/70">
                    <div className="flex items-center gap-2">
                      <span className="font-mono font-semibold text-slate-100">
                        {u.username || `User #${idx + 1}`}
                      </span>
                      <span className="rounded bg-slate-800 border border-noc-borderStrong px-1.5 py-0.5 text-[10px] font-mono text-slate-300">
                        {secLevel}
                      </span>
                    </div>

                    <div className="flex items-center gap-2.5">
                      <label className="flex items-center gap-1.5 text-slate-300 cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={u.writable}
                          onChange={(e) => updateUser(idx, { writable: e.target.checked })}
                          className="rounded border-noc-borderStrong bg-noc-inset text-sky-500"
                        />
                        Allow SET (RW)
                      </label>
                      <button
                        type="button"
                        onClick={() => {
                          const cliMeta = getSnmpCliCopyMeta("WALK", "v3");
                          const cmd = buildSnmpCommand(device, "WALK", "1.3.6.1.2.1.1", "v3", u);
                          handleCopy(
                            `v3cli:${idx}`,
                            cmd,
                            formatCliCopyToast(`${cliMeta.toast} for ${u.username}`, cmd)
                          );
                        }}
                        title={`${getSnmpCliCopyMeta("WALK", "v3").tooltip} for ${u.username || "this user"}`}
                        className="inline-flex items-center gap-1 rounded border border-noc-borderStrong bg-noc-inset px-2 py-1 text-[11px] text-slate-300 hover:border-sky-500/40 hover:text-sky-300 transition"
                      >
                        {copiedKey === `v3cli:${idx}` ? (
                          <Check className="w-3 h-3 text-emerald-400" />
                        ) : (
                          <Terminal className="w-3 h-3" />
                        )}
                        {getSnmpCliCopyMeta("WALK", "v3").label}
                      </button>
                      <button
                        type="button"
                        onClick={() => setUsers(users.filter((_, i) => i !== idx))}
                        aria-label={`Remove ${u.username || "user"}`}
                        title="Remove user"
                        className="h-8 w-8 shrink-0 flex items-center justify-center rounded-lg text-slate-500 hover:bg-rose-500/10 hover:text-rose-400 transition"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
                    <div>
                      <label className="text-[11px] font-medium text-slate-400">Username</label>
                      <input
                        value={u.username}
                        onChange={(e) => updateUser(idx, { username: e.target.value })}
                        placeholder="Username"
                        className="mt-1 w-full rounded-lg border border-noc-borderStrong bg-noc-inset px-2.5 py-1.5 font-mono text-slate-100"
                      />
                    </div>

                    <div>
                      <label className="text-[11px] font-medium text-slate-400">
                        Auth Protocol
                      </label>
                      <select
                        value={u.auth_protocol}
                        onChange={(e) =>
                          updateUser(idx, {
                            auth_protocol: e.target.value as SnmpV3User["auth_protocol"],
                          })
                        }
                        className="mt-1 w-full rounded-lg border border-noc-borderStrong bg-noc-inset px-2.5 py-1.5 text-slate-100"
                      >
                        {AUTH_PROTOCOLS.map((p) => (
                          <option key={p} value={p}>
                            {p}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className={authDisabled ? "opacity-45" : ""}>
                      <div className="flex items-center justify-between gap-1">
                        <label className="text-[11px] font-medium text-slate-400">
                          Auth Passphrase
                        </label>
                        <span
                          className={`rounded px-1 py-px text-[9px] font-medium ${
                            authDisabled
                              ? "bg-slate-800 text-slate-400"
                              : authMasked
                              ? "bg-emerald-500/15 text-emerald-300"
                              : u.auth_key
                              ? "bg-sky-500/15 text-sky-300"
                              : "bg-amber-500/15 text-amber-300"
                          }`}
                        >
                          {authDisabled
                            ? "Off"
                            : authMasked
                            ? "Set"
                            : u.auth_key
                            ? "New"
                            : "Unset"}
                        </span>
                      </div>
                      <div className="mt-1 flex items-center gap-1">
                        <input
                          type={authShown ? "text" : "password"}
                          disabled={authDisabled}
                          value={u.auth_key}
                          onChange={(e) => {
                            const nextVal = e.target.value;
                            if (nextVal === MASKED_SENTINEL) {
                              setRevealed((prev) => ({ ...prev, [authRevKey]: false }));
                            }
                            updateUser(idx, { auth_key: nextVal });
                          }}
                          placeholder={authDisabled ? "Disabled" : "Min 8 chars"}
                          className={`min-w-0 flex-1 rounded-lg border bg-noc-inset px-2.5 py-1.5 font-mono text-slate-100 ${
                            authTooShort ? "border-amber-500/70" : "border-noc-borderStrong"
                          }`}
                        />
                        <button
                          type="button"
                          disabled={authDisabled || authMasked}
                          onClick={() => toggleReveal(authRevKey)}
                          aria-label={authShown ? "Hide auth passphrase" : "Show auth passphrase"}
                          title={
                            authMasked
                              ? "Stored secret is masked — type a new value to reveal"
                              : authShown
                              ? "Hide key"
                              : "Show key"
                          }
                          className="h-8 w-8 shrink-0 flex items-center justify-center rounded-lg border border-noc-borderStrong bg-noc-inset text-slate-400 hover:text-slate-200 disabled:opacity-35 disabled:cursor-not-allowed disabled:hover:text-slate-400 transition"
                        >
                          {authShown ? (
                            <EyeOff className="w-4 h-4" />
                          ) : (
                            <Eye className="w-4 h-4" />
                          )}
                        </button>
                      </div>
                      {authTooShort && (
                        <p className="mt-0.5 text-[10px] text-amber-400">Must be ≥ 8 characters</p>
                      )}
                    </div>

                    <div className={authDisabled ? "opacity-45" : ""}>
                      <label className="text-[11px] font-medium text-slate-400">
                        Priv Protocol
                      </label>
                      <select
                        disabled={authDisabled}
                        value={u.priv_protocol}
                        onChange={(e) =>
                          updateUser(idx, {
                            priv_protocol: e.target.value as SnmpV3User["priv_protocol"],
                          })
                        }
                        className="mt-1 w-full rounded-lg border border-noc-borderStrong bg-noc-inset px-2.5 py-1.5 text-slate-100 disabled:cursor-not-allowed"
                      >
                        {PRIV_PROTOCOLS.map((p) => (
                          <option key={p} value={p}>
                            {p}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className={privDisabled ? "opacity-45" : ""}>
                      <div className="flex items-center justify-between gap-1">
                        <label className="text-[11px] font-medium text-slate-400">
                          Priv Passphrase
                        </label>
                        <span
                          className={`rounded px-1 py-px text-[9px] font-medium ${
                            privDisabled
                              ? "bg-slate-800 text-slate-400"
                              : privMasked
                              ? "bg-emerald-500/15 text-emerald-300"
                              : u.priv_key
                              ? "bg-sky-500/15 text-sky-300"
                              : "bg-amber-500/15 text-amber-300"
                          }`}
                        >
                          {privDisabled
                            ? "Off"
                            : privMasked
                            ? "Set"
                            : u.priv_key
                            ? "New"
                            : "Unset"}
                        </span>
                      </div>
                      <div className="mt-1 flex items-center gap-1">
                        <input
                          type={privShown ? "text" : "password"}
                          disabled={privDisabled}
                          value={u.priv_key}
                          onChange={(e) => {
                            const nextVal = e.target.value;
                            if (nextVal === MASKED_SENTINEL) {
                              setRevealed((prev) => ({ ...prev, [privRevKey]: false }));
                            }
                            updateUser(idx, { priv_key: nextVal });
                          }}
                          placeholder={privDisabled ? "Disabled" : "Min 8 chars"}
                          className={`min-w-0 flex-1 rounded-lg border bg-noc-inset px-2.5 py-1.5 font-mono text-slate-100 ${
                            privTooShort ? "border-amber-500/70" : "border-noc-borderStrong"
                          }`}
                        />
                        <button
                          type="button"
                          disabled={privDisabled || privMasked}
                          onClick={() => toggleReveal(privRevKey)}
                          aria-label={privShown ? "Hide priv passphrase" : "Show priv passphrase"}
                          title={
                            privMasked
                              ? "Stored secret is masked — type a new value to reveal"
                              : privShown
                              ? "Hide key"
                              : "Show key"
                          }
                          className="h-8 w-8 shrink-0 flex items-center justify-center rounded-lg border border-noc-borderStrong bg-noc-inset text-slate-400 hover:text-slate-200 disabled:opacity-35 disabled:cursor-not-allowed disabled:hover:text-slate-400 transition"
                        >
                          {privShown ? (
                            <EyeOff className="w-4 h-4" />
                          ) : (
                            <Eye className="w-4 h-4" />
                          )}
                        </button>
                      </div>
                      {privTooShort && (
                        <p className="mt-0.5 text-[10px] text-amber-400">Must be ≥ 8 characters</p>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-end gap-2">
        {isDirty ? (
          <>
            <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/45 bg-amber-500/15 px-2.5 py-1 text-xs font-semibold text-amber-300">
              Unsaved changes
            </span>
            <button
              type="button"
              onClick={handleDiscard}
              disabled={saving}
              className="inline-flex items-center gap-1.5 rounded-lg border border-noc-borderStrong bg-noc-surface px-3.5 py-2 text-xs font-medium text-slate-300 hover:text-white transition"
            >
              <RotateCcw className="w-3.5 h-3.5" /> Discard Changes
            </button>
          </>
        ) : (
          !saving && <span className="text-xs text-slate-500">No changes</span>
        )}
        <button
          type="button"
          onClick={handleSave}
          disabled={saving || !isDirty}
          title={
            !isDirty
              ? "No changes to save — edit a credential or EngineID to enable"
              : saving
              ? "Reloading SNMP agent..."
              : "Save credential changes and reload the live SNMP agent"
          }
          className="inline-flex items-center gap-2 rounded-lg bg-sky-600 px-4 py-2 text-sm font-semibold text-white hover:bg-sky-500 transition disabled:opacity-40 disabled:cursor-not-allowed"
        >
          <Save className="w-4 h-4" />
          {saving ? "Reloading SNMP Agent..." : "Save & Reload Agent"}
        </button>
      </div>
    </div>
  );
};
