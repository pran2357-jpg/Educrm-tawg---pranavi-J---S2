import { useEffect, useState } from 'react';
import { CalendarPlus, CheckCircle2, Circle } from 'lucide-react';
import { apiRequest, formatDateTime } from '../lib/api';
import type { TaskRecord } from '../types';

interface TasksViewProps {
  onOpenProfile: (leadId: number) => void;
  onAddTask: () => void;
  refreshTick: number;
  onNotify: (msg: string, tone?: 'info' | 'error') => void;
  initialView?: {
    seq: number;
    view: 'all' | 'mine' | 'today' | 'upcoming' | 'overdue' | 'completed';
  };
}

const VIEWS = [
  { key: 'all', label: 'All Tasks' },
  { key: 'mine', label: 'My Tasks' },
  { key: 'today', label: "Today's Tasks" },
  { key: 'upcoming', label: 'Upcoming' },
  { key: 'overdue', label: 'Overdue' },
  { key: 'completed', label: 'Completed' },
];

export default function TasksView({ onOpenProfile, onAddTask, refreshTick, onNotify, initialView }: TasksViewProps) {
  const [view, setView] = useState<string>(initialView?.view || 'all');
  const [tasks, setTasks] = useState<TaskRecord[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (initialView?.view) {
      setView(initialView.view);
    }
  }, [initialView?.seq]);

  const load = () => {
    setLoading(true);
    apiRequest<{ tasks: TaskRecord[] }>(`/api/tasks?view=${view}`)
      .then((res) => setTasks(res.tasks))
      .catch((e: any) => onNotify(e.message, 'error'))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    load();
  }, [view, refreshTick]);

  const toggleComplete = async (t: TaskRecord) => {
    const nextStatus = t.status === 'Completed' ? 'Pending' : 'Completed';
    try {
      await apiRequest(`/api/tasks/${t.id}`, { method: 'PATCH', body: { status: nextStatus } });
      onNotify(nextStatus === 'Completed' ? 'Task marked completed.' : 'Task reopened.');
      load();
    } catch (e: any) {
      onNotify(e.message, 'error');
    }
  };

  const rescheduleTomorrow = async (t: TaskRecord) => {
    const tomorrow = new Date(Date.now() + 86400_000).toISOString();
    try {
      await apiRequest(`/api/tasks/${t.id}`, { method: 'PATCH', body: { dueAt: tomorrow } });
      onNotify('Task rescheduled for tomorrow.');
      load();
    } catch (e: any) {
      onNotify(e.message, 'error');
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900">Tasks & Follow-ups</h1>
          <p className="text-sm text-slate-500 mt-0.5">Manage counselling reminders, fee clarifications, document checklists, and overdue outreach.</p>
        </div>
        <button
          type="button"
          onClick={onAddTask}
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 px-3.5 py-2.5 rounded-xl cursor-pointer whitespace-nowrap shrink-0"
        >
          <CalendarPlus className="w-4 h-4" /> Schedule Follow-up
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-200/70 rounded-xl w-fit">
        {VIEWS.map((v) => (
          <button
            key={v.key}
            type="button"
            onClick={() => setView(v.key)}
            className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
              view === v.key ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            {v.label}
          </button>
        ))}
      </div>

      <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
        <div className="divide-y divide-slate-100">
          {loading ? (
            <div className="p-8 text-sm text-slate-500 text-center">Loading tasks...</div>
          ) : tasks.length === 0 ? (
            <div className="p-10 text-sm text-slate-500 text-center">No tasks in this view.</div>
          ) : (
            tasks.map((t) => (
              <div key={t.id} className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-slate-50/70">
                <div className="flex items-start gap-3 min-w-0">
                  <button
                    type="button"
                    onClick={() => toggleComplete(t)}
                    className="mt-0.5 text-slate-400 hover:text-emerald-600 shrink-0 cursor-pointer"
                    aria-label="Toggle task completion"
                  >
                    {t.status === 'Completed' ? <CheckCircle2 className="w-5 h-5 text-emerald-600" /> : <Circle className="w-5 h-5" />}
                  </button>
                  <div className="min-w-0">
                    <div className={`text-sm font-medium ${t.status === 'Completed' ? 'line-through text-slate-400' : 'text-slate-900'}`}>
                      {t.title}
                    </div>
                    <div className="text-xs text-slate-500 mt-0.5 flex flex-wrap items-center gap-x-2">
                      <span>{t.category}</span>
                      <span aria-hidden="true">·</span>
                      <span className={t.priority === 'High' ? 'text-rose-700 font-medium' : 'text-slate-600'}>{t.priority} priority</span>
                      <span aria-hidden="true">·</span>
                      <span>Owner: {t.assignedToName}</span>
                      {t.leadId && t.studentName && (
                        <>
                          <span aria-hidden="true">·</span>
                          <button type="button" onClick={() => onOpenProfile(t.leadId!)} className="text-indigo-600 hover:underline cursor-pointer">
                            {t.studentName}
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-3 shrink-0 pl-8 sm:pl-0">
                  <span className={`text-xs tabular-nums ${t.status === 'Overdue' ? 'text-rose-700 font-semibold' : 'text-slate-500'}`}>
                    {t.status === 'Overdue' ? 'Overdue · ' : ''}{formatDateTime(t.dueAt)}
                  </span>
                  {t.status !== 'Completed' && (
                    <button
                      type="button"
                      onClick={() => rescheduleTomorrow(t)}
                      className="text-xs text-slate-600 hover:text-indigo-700 border border-slate-200 px-2.5 py-1 rounded-lg cursor-pointer"
                    >
                      +1 Day
                    </button>
                  )}
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
