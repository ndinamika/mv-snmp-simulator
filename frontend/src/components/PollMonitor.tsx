import React, { useState } from "react";
import { Activity, Trash2 } from "lucide-react";
import { api, type DeviceSummary, type PollEvent } from "../api/client";

interface Props {
  devices: DeviceSummary[];
  pollLogs: PollEvent[];
  onRefresh: () => void;
}

export const PollMonitor: React.FC<Props> = ({ devices, pollLogs, onRefresh }) => {
  const [deviceFilter, setDeviceFilter] = useState("");

  const filtered = pollLogs.filter(
    (p) => !deviceFilter || p.device_id === deviceFilter
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#233047] bg-[#111827] px-4 py-3">
        <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
          <Activity className="w-4 h-4 text-sky-400" />
          Live Incoming SNMP Polling Stream ({filtered.length} recent events)
        </div>
        <div className="flex items-center gap-2 text-xs">
          <select
            value={deviceFilter}
            onChange={(e) => setDeviceFilter(e.target.value)}
            className="rounded-lg border border-[#2a3954] bg-[#0c121e] px-2.5 py-1.5 text-slate-100"
          >
            <option value="">All Devices</option>
            {devices.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </select>
          <button
            onClick={async () => {
              await api.clearPollLogs();
              onRefresh();
            }}
            className="flex items-center gap-1 rounded-lg bg-slate-800 px-3 py-1.5 text-slate-300 hover:text-rose-300"
          >
            <Trash2 className="w-3.5 h-3.5" /> Clear
          </button>
        </div>
      </div>

      <div className="overflow-x-auto rounded-xl border border-[#233047] bg-[#111827]">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-[#233047] bg-[#0c121e] text-slate-400 uppercase text-[10px]">
            <tr>
              <th className="px-3 py-2.5">Time</th>
              <th className="px-3 py-2.5">Device</th>
              <th className="px-3 py-2.5">Op</th>
              <th className="px-3 py-2.5">Requested OID(s)</th>
              <th className="px-3 py-2.5">Returned Value(s)</th>
              <th className="px-3 py-2.5 text-right">Latency</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#1b2538] font-mono">
            {filtered.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-4 py-10 text-center font-sans text-slate-500">
                  Waiting for incoming SNMP GET / GETNEXT / GETBULK / SET traffic... Try running the Live Poll Tester on any device or point your NMS here.
                </td>
              </tr>
            ) : (
              filtered.map((ev, i) => (
                <tr key={i} className="hover:bg-[#162033]">
                  <td className="px-3 py-2 text-slate-400 whitespace-nowrap">
                    {new Date(ev.timestamp).toLocaleTimeString()}
                  </td>
                  <td className="px-3 py-2 font-sans text-slate-200 whitespace-nowrap">
                    {ev.device_name}
                  </td>
                  <td className="px-3 py-2">
                    <span
                      className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                        ev.operation === "SET"
                          ? "bg-amber-500/20 text-amber-300"
                          : "bg-sky-500/20 text-sky-300"
                      }`}
                    >
                      {ev.operation}
                    </span>
                  </td>
                  <td className="px-3 py-2 text-sky-300 max-w-xs truncate">
                    {ev.requested_oids.map((o) => `.${o}`).join(", ")}
                  </td>
                  <td className="px-3 py-2 text-emerald-300 max-w-sm truncate">
                    {ev.results.map((r) => `${r.value} (${r.type})`).join(" | ")}
                  </td>
                  <td className="px-3 py-2 text-right text-slate-400">
                    {ev.latency_ms}ms
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
};
