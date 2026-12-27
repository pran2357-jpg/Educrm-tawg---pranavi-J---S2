import { useEffect, useState } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Calculator } from 'lucide-react';
import { apiRequest, formatInr } from '../lib/api';
import type { CostItem, Programme } from '../types';

interface ReportsViewProps {
  programmes: Programme[];
  refreshTick: number;
}

export default function ReportsView({ programmes, refreshTick }: ReportsViewProps) {
  const [programmeId, setProgrammeId] = useState('All');
  const [data, setData] = useState<any>(null);
  const [costs, setCosts] = useState<CostItem[]>([]);
  const [seats, setSeats] = useState(12);

  useEffect(() => {
    apiRequest(`/api/reports?programmeId=${programmeId}`).then(setData).catch(() => {});
  }, [programmeId, refreshTick]);

  useEffect(() => {
    apiRequest<{ costs: CostItem[] }>('/api/admin/overview').then((res) => setCosts(res.costs)).catch(() => {});
  }, [refreshTick]);

  const fixedTotal = costs.filter((c) => c.category === 'Fixed').reduce((a, b) => a + b.monthlyInr, 0);
  const varTotal = costs.filter((c) => c.category === 'Variable').reduce((a, b) => a + b.monthlyInr, 0);
  const grandTotal = fixedTotal + varTotal;
  const perCounsellor = seats > 0 ? Math.round(grandTotal / seats) : 0;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900">Reports & Analytics</h1>
          <p className="text-sm text-slate-500 mt-0.5">Anonymised institutional metrics, conversion funnel, channel usage, and operating cost calculator.</p>
        </div>
        <select
          value={programmeId}
          onChange={(e) => setProgrammeId(e.target.value)}
          className="text-xs font-medium border border-slate-200 bg-white rounded-xl px-3.5 py-2 text-slate-700 shrink-0"
        >
          <option value="All">All Programmes</option>
          {programmes.map((p) => <option key={p.id} value={p.id}>{p.code} — {p.name}</option>)}
        </select>
      </div>

      {data && (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white border border-slate-200 rounded-2xl p-4">
              <div className="text-xs text-slate-500">Total Enquiries</div>
              <div className="font-display text-2xl font-bold text-slate-900 tabular-nums mt-1">{data.totals.totalEnquiries}</div>
            </div>
            <div className="bg-white border border-slate-200 rounded-2xl p-4">
              <div className="text-xs text-slate-500">Active Leads</div>
              <div className="font-display text-2xl font-bold text-indigo-700 tabular-nums mt-1">{data.totals.activeLeads}</div>
            </div>
            <div className="bg-white border border-slate-200 rounded-2xl p-4">
              <div className="text-xs text-slate-500">Applications</div>
              <div className="font-display text-2xl font-bold text-blue-700 tabular-nums mt-1">{data.totals.applications}</div>
            </div>
            <div className="bg-white border border-slate-200 rounded-2xl p-4">
              <div className="text-xs text-slate-500">Enrolled</div>
              <div className="font-display text-2xl font-bold text-emerald-700 tabular-nums mt-1">{data.totals.enrolled}</div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="bg-white border border-slate-200 rounded-2xl p-5">
              <h2 className="font-display text-sm font-semibold text-slate-900 mb-3">Enrolment Trend (6 Months, Synthetic Projection)</h2>
              <div className="h-[260px]">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={data.trends} margin={{ left: -12 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" />
                    <XAxis dataKey="month" tick={{ fontSize: 11 }} />
                    <YAxis tick={{ fontSize: 11 }} />
                    <Tooltip />
                    <Legend wrapperStyle={{ fontSize: 12 }} />
                    <Area type="monotone" dataKey="enquiries" stroke="#4f46e5" fill="#e0e7ff" name="Enquiries" />
                    <Area type="monotone" dataKey="applications" stroke="#2563eb" fill="#dbeafe" name="Applications" />
                    <Area type="monotone" dataKey="enrolled" stroke="#16a34a" fill="#dcfce7" name="Enrolled" />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-2xl p-5">
              <h2 className="font-display text-sm font-semibold text-slate-900 mb-3">Communication Channel Usage</h2>
              <div className="h-[260px]">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={data.byChannel} margin={{ left: -12 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" />
                    <XAxis dataKey="name" tick={{ fontSize: 11 }} />
                    <YAxis tick={{ fontSize: 11 }} />
                    <Tooltip />
                    <Legend wrapperStyle={{ fontSize: 12 }} />
                    <Bar dataKey="incoming" stackId="a" fill="#4f46e5" name="Incoming" />
                    <Bar dataKey="outgoing" stackId="a" fill="#94a3b8" name="Outgoing" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="bg-white border border-slate-200 rounded-2xl p-5">
              <h2 className="font-display text-sm font-semibold text-slate-900 mb-3">Programme-wise Conversion</h2>
              <div className="h-[250px]">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={data.byProgramme} margin={{ left: -12 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" />
                    <XAxis dataKey="code" tick={{ fontSize: 11 }} />
                    <YAxis tick={{ fontSize: 11 }} />
                    <Tooltip />
                    <Bar dataKey="enquiries" fill="#4f46e5" name="Enquiries" radius={[4, 4, 0, 0]} />
                    <Bar dataKey="enrolled" fill="#16a34a" name="Enrolled" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-2xl p-5 overflow-x-auto">
              <h2 className="font-display text-sm font-semibold text-slate-900 mb-3">Counsellor Productivity</h2>
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-xs text-slate-500">
                  <tr>
                    <th className="text-left font-medium px-3 py-2">Counsellor</th>
                    <th className="text-right font-medium px-3 py-2">Leads</th>
                    <th className="text-right font-medium px-3 py-2">Hot</th>
                    <th className="text-right font-medium px-3 py-2">Enrolled</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {data.byCounsellor.map((c: any) => (
                    <tr key={c.name}>
                      <td className="px-3 py-2.5">
                        <div className="font-medium text-slate-900">{c.name}</div>
                        <div className="text-[11px] text-slate-400">{c.teamName}</div>
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums">{c.leads}</td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums text-rose-700">{c.hot}</td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums font-semibold text-emerald-700">{c.enrolled}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      {/* Cost Optimisation Calculator */}
      <div className="bg-white border border-slate-200 rounded-2xl p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <div className="w-10 h-10 rounded-xl bg-emerald-50 text-emerald-700 flex items-center justify-center shrink-0">
              <Calculator className="w-5 h-5" />
            </div>
            <div>
              <h2 className="font-display text-base font-semibold text-slate-900">Cost Optimisation Calculator (On-Prem Local Node)</h2>
              <p className="text-xs text-slate-500">Monthly cost per counsellor = Total monthly operating cost ÷ Active counsellor seats</p>
            </div>
          </div>
          <div className="bg-indigo-50 border border-indigo-200 rounded-xl px-5 py-3 text-right shrink-0">
            <div className="text-[11px] font-medium text-indigo-700">Estimated Cost / Counsellor / Month</div>
            <div className="font-display text-2xl font-bold text-indigo-950 tabular-nums">{formatInr(perCounsellor)}</div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-4 text-sm">
          <label className="text-xs font-medium text-slate-700">
            Active Counsellor Seats: <span className="font-mono font-bold text-indigo-700 tabular-nums">{seats}</span>
          </label>
          <input
            type="range"
            min={2}
            max={50}
            value={seats}
            onChange={(e) => setSeats(Number(e.target.value))}
            className="w-60 accent-indigo-600"
          />
          <span className="text-xs text-slate-500 tabular-nums">
            Fixed: {formatInr(fixedTotal)} · Variable: {formatInr(varTotal)} · Total: <strong className="text-slate-900">{formatInr(grandTotal)}/mo</strong>
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
          {costs.map((c) => (
            <div key={c.key} className="border border-slate-100 bg-slate-50/70 rounded-xl p-3 flex items-start justify-between gap-3">
              <div>
                <div className="font-medium text-slate-900">{c.label}</div>
                <div className="text-slate-500 mt-0.5">{c.category} · {c.notes}</div>
              </div>
              <div className="font-mono font-semibold text-slate-800 tabular-nums shrink-0">{formatInr(c.monthlyInr)}</div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
