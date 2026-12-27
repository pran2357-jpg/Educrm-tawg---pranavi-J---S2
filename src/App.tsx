import { useEffect, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  BarChart3,
  Bell,
  CalendarClock,
  Check,
  CheckSquare,
  GraduationCap,
  GripVertical,
  HelpCircle,
  Kanban,
  LayoutDashboard,
  LogOut,
  Menu,
  MessageSquare,
  Plus,
  RotateCcw,
  Search,
  Settings,
  Shield,
  SlidersHorizontal,
  Sparkles,
  Users,
  X,
} from 'lucide-react';
import { apiRequest, setAuthToken, timeAgo } from './lib/api';
import { clearNavOrder, loadNavOrder, reorderArray, saveNavOrder } from './lib/dashboardLayout';
import type { AuthUser, CounsellorOption, LeadRecord, NavigateOptions, NavPage, NotificationRecord, Programme } from './types';
import LoginScreen from './components/LoginScreen';
import DashboardView from './components/DashboardView';
import LeadsView from './components/LeadsView';
import StudentProfileView from './components/StudentProfileView';
import PipelineView from './components/PipelineView';
import CommunicationHubView from './components/CommunicationHubView';
import TasksView from './components/TasksView';
import AiIntelligenceView from './components/AiIntelligenceView';
import ReportsView from './components/ReportsView';
import SecurityCentreView from './components/SecurityCentreView';
import AdminView from './components/AdminView';
import QuickModals, { type QuickModalKind } from './components/QuickModals';
import MaskedCallDialer, { type ActiveMaskedCall } from './components/MaskedCallDialer';

const NAV_ITEMS: Array<{ id: NavPage; label: string; icon: any }> = [
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { id: 'leads', label: 'Leads & Students', icon: Users },
  { id: 'pipeline', label: 'Admissions Pipeline', icon: Kanban },
  { id: 'communication', label: 'Communication Hub', icon: MessageSquare },
  { id: 'tasks', label: 'Tasks & Follow-ups', icon: CheckSquare },
  { id: 'ai_intelligence', label: 'AI Intelligence', icon: Sparkles },
  { id: 'reports', label: 'Reports & Analytics', icon: BarChart3 },
  { id: 'security', label: 'Security Centre', icon: Shield },
  { id: 'admin', label: 'Administration', icon: Settings },
];

export default function App() {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [page, setPage] = useState<NavPage>('dashboard');
  const [activeLeadId, setActiveLeadId] = useState<number | null>(null);
  const [navPreset, setNavPreset] = useState<{ seq: number; opts?: NavigateOptions }>({ seq: 0 });
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [navOrder, setNavOrder] = useState<string[]>(() => NAV_ITEMS.map((i) => i.id));
  const [reorderNav, setReorderNav] = useState(false);
  const [dragNavId, setDragNavId] = useState<string | null>(null);
  const [hoverNavId, setHoverNavId] = useState<string | null>(null);

  const [programmes, setProgrammes] = useState<Programme[]>([]);
  const [counsellors, setCounsellors] = useState<CounsellorOption[]>([]);
  const [leadsForModal, setLeadsForModal] = useState<LeadRecord[]>([]);
  const [notifications, setNotifications] = useState<NotificationRecord[]>([]);
  const [showNotifs, setShowNotifs] = useState(false);
  const [showHelp, setShowHelp] = useState(false);

  const [globalSearch, setGlobalSearch] = useState('');
  const [quickModal, setQuickModal] = useState<QuickModalKind>(null);
  const [refreshTick, setRefreshTick] = useState(0);
  const [toast, setToast] = useState<{ msg: string; tone: 'info' | 'error' } | null>(null);
  const [watermarkStamp, setWatermarkStamp] = useState(() =>
    new Date().toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })
  );
  const [captureShield, setCaptureShield] = useState(false);
  const [activeCall, setActiveCall] = useState<ActiveMaskedCall | null>(null);

  const isSensitivePage = page === 'leads' || page === 'student_profile' || page === 'pipeline' || page === 'reports';

  const handleStartMaskedCall = async (leadId: number) => {
    if (activeCall) {
      notify('Finish or end the current masked call before starting another.', 'error');
      return;
    }
    try {
      const res = await apiRequest<ActiveMaskedCall>('/api/calls/initiate', {
        method: 'POST',
        body: { leadId },
      });
      setActiveCall(res);
      notify(`Dialling via common college number ${res.collegeCallerId} (${res.providerMode}). Personal numbers hidden.`);
    } catch (e: any) {
      notify(e.message || 'Unable to initiate masked call.', 'error');
    }
  };

  const notify = (msg: string, tone: 'info' | 'error' = 'info') => {
    setToast({ msg, tone });
    setTimeout(() => setToast((curr) => (curr?.msg === msg ? null : curr)), 4500);
  };

  useEffect(() => {
    if (!user) return;
    setNavOrder(loadNavOrder(user.id, user.roleCode, NAV_ITEMS.map((i) => i.id)));
    setReorderNav(false);
    apiRequest<{ programmes: Programme[]; counsellors: CounsellorOption[] }>('/api/meta')
      .then((res) => {
        setProgrammes(res.programmes);
        setCounsellors(res.counsellors);
      })
      .catch(() => {});
    apiRequest<{ leads: LeadRecord[] }>('/api/leads')
      .then((res) => setLeadsForModal(res.leads))
      .catch(() => {});
    apiRequest<{ notifications: NotificationRecord[] }>('/api/notifications')
      .then((res) => setNotifications(res.notifications))
      .catch(() => {});
  }, [user, refreshTick]);

  // Keep dynamic screen watermark timestamp current
  useEffect(() => {
    if (!user) return;
    const t = setInterval(() => {
      setWatermarkStamp(
        new Date().toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })
      );
    }, 60_000);
    return () => clearInterval(t);
  }, [user]);

  // Browser-level anti-print / anti-copy / PrintScreen deterrent listeners on sensitive pages
  useEffect(() => {
    if (!user || !isSensitivePage) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isEditable = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT');

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'p') {
        e.preventDefault();
        notify('Printing student records is restricted by institutional privacy policy.', 'error');
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's' && !isEditable) {
        e.preventDefault();
        notify('Saving student pages locally is blocked. Use dual-authorised JIT export.', 'error');
        return;
      }
      if (e.key === 'PrintScreen') {
        setCaptureShield(true);
        notify('Screenshot deterrent triggered (browser cannot fully stop OS captures). All views carry traceable watermarks.', 'error');
        setTimeout(() => setCaptureShield(false), 2200);
      }
    };

    const handleCopy = (e: ClipboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) return;
      if (target?.closest('.no-copy-zone')) {
        e.preventDefault();
        notify('Copying student data from protected tables is disabled by privacy policy.', 'error');
      }
    };

    const handleContextMenu = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) return;
      if (target?.closest('.no-copy-zone')) {
        e.preventDefault();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    document.addEventListener('copy', handleCopy);
    document.addEventListener('contextmenu', handleContextMenu);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('copy', handleCopy);
      document.removeEventListener('contextmenu', handleContextMenu);
    };
  }, [user, isSensitivePage]);

  const navigate = (nextPage: NavPage, leadIdOrOpts?: number | NavigateOptions) => {
    if (typeof leadIdOrOpts === 'number') {
      setActiveLeadId(leadIdOrOpts);
      setNavPreset((p) => ({ seq: p.seq + 1, opts: { leadId: leadIdOrOpts } }));
    } else if (leadIdOrOpts) {
      if (leadIdOrOpts.leadId !== undefined) setActiveLeadId(leadIdOrOpts.leadId);
      setNavPreset((p) => ({ seq: p.seq + 1, opts: leadIdOrOpts }));
    } else {
      setNavPreset((p) => ({ seq: p.seq + 1, opts: undefined }));
    }
    setPage(nextPage);
    setMobileMenuOpen(false);
  };

  const handleLogout = async () => {
    try {
      await apiRequest('/api/auth/logout', { method: 'POST' });
    } catch {
      // ignore
    }
    setAuthToken(null);
    setUser(null);
    setPage('dashboard');
    setActiveLeadId(null);
  };

  const handleMarkRead = async () => {
    await apiRequest('/api/notifications/read-all', { method: 'POST' }).catch(() => {});
    setNotifications((prev) => prev.map((n) => ({ ...n, isRead: true })));
  };

  if (!user) {
    return (
      <LoginScreen
        onLoginSuccess={(authedUser) => {
          setUser(authedUser);
          setPage('dashboard');
          notify(`Signed in as ${authedUser.name} (${authedUser.roleLabel}) on verified device ${authedUser.deviceCode}.`);
        }}
      />
    );
  }

  const unreadCount = notifications.filter((n) => !n.isRead).length;

  const sidebarContent = (
    <div className="flex flex-col h-full bg-white border-r border-slate-200">
      <div className="h-16 px-4 flex items-center justify-between border-b border-slate-100 shrink-0">
        <button
          type="button"
          onClick={() => navigate('dashboard')}
          className="flex items-center gap-2.5 min-w-0 cursor-pointer"
        >
          <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-indigo-600 to-violet-600 flex items-center justify-center shrink-0">
            <GraduationCap className="w-5 h-5 text-white" />
          </div>
          {sidebarOpen && <span className="font-display text-lg font-bold text-slate-900 tracking-tight truncate">EduCRM</span>}
        </button>
      </div>

      <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-1">
        {sidebarOpen && (
          <div className="flex items-center justify-between gap-2 px-3 pb-1.5">
            <span className="text-[11px] font-semibold text-slate-400">
              {reorderNav ? 'Drag modules to reorder' : 'Modules'}
            </span>
            <div className="flex items-center gap-1">
              {reorderNav && (
                <button
                  type="button"
                  onClick={() => {
                    const defaultIds = NAV_ITEMS.map((i) => i.id);
                    clearNavOrder(user.id, user.roleCode);
                    setNavOrder(defaultIds);
                  }}
                  title="Reset module order"
                  aria-label="Reset module order"
                  className="p-1 text-slate-400 hover:text-slate-700 rounded cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" />
                </button>
              )}
              <button
                type="button"
                onClick={() => setReorderNav((v) => !v)}
                title={reorderNav ? 'Done reordering' : 'Reorder modules'}
                aria-label={reorderNav ? 'Done reordering modules' : 'Reorder modules'}
                className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] font-medium transition-colors cursor-pointer ${
                  reorderNav
                    ? 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                    : 'text-slate-400 hover:text-indigo-700 hover:bg-indigo-50'
                }`}
              >
                {reorderNav ? (
                  <>
                    <Check className="w-3 h-3" /> Done
                  </>
                ) : (
                  <SlidersHorizontal className="w-3 h-3" />
                )}
              </button>
            </div>
          </div>
        )}

        {(() => {
          const itemMap = new Map(NAV_ITEMS.map((it) => [it.id, it]));
          const orderedItems = navOrder
            .map((id) => itemMap.get(id as NavPage))
            .filter((it): it is (typeof NAV_ITEMS)[number] => Boolean(it));

          const moveModule = (fromId: string, toId: string) => {
            if (fromId === toId) return;
            setNavOrder((prev) => {
              const next = reorderArray(prev, prev.indexOf(fromId), prev.indexOf(toId));
              saveNavOrder(user.id, user.roleCode, next);
              return next;
            });
          };

          const nudgeModule = (id: string, delta: number) => {
            setNavOrder((prev) => {
              const idx = prev.indexOf(id);
              const nextIdx = idx + delta;
              if (nextIdx < 0 || nextIdx >= prev.length) return prev;
              const next = reorderArray(prev, idx, nextIdx);
              saveNavOrder(user.id, user.roleCode, next);
              return next;
            });
          };

          return orderedItems.map((item, idx) => {
            const isActive = page === item.id || (item.id === 'leads' && page === 'student_profile');
            const isDragging = dragNavId === item.id;
            const isDropTarget = hoverNavId === item.id && dragNavId !== item.id;

            return (
              <div
                key={item.id}
                draggable
                onDragStart={(e) => {
                  e.dataTransfer.effectAllowed = 'move';
                  e.dataTransfer.setData('text/plain', item.id);
                  setDragNavId(item.id);
                }}
                onDragOver={(e) => {
                  if (!dragNavId) return;
                  e.preventDefault();
                  setHoverNavId(item.id);
                }}
                onDragLeave={() => setHoverNavId((curr) => (curr === item.id ? null : curr))}
                onDrop={(e) => {
                  e.preventDefault();
                  if (dragNavId) moveModule(dragNavId, item.id);
                  setDragNavId(null);
                  setHoverNavId(null);
                }}
                onDragEnd={() => {
                  setDragNavId(null);
                  setHoverNavId(null);
                }}
                className={`group flex items-center gap-1 rounded-xl transition-all ${
                  isDropTarget
                    ? 'ring-2 ring-indigo-400 bg-indigo-50/70'
                    : isDragging
                      ? 'opacity-45'
                      : ''
                } ${reorderNav ? 'border border-dashed border-indigo-200 bg-slate-50/60 px-1.5 py-0.5 cursor-grab active:cursor-grabbing' : ''}`}
              >
                {sidebarOpen && reorderNav && (
                  <GripVertical className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                )}
                <button
                  type="button"
                  onClick={() => {
                    if (!reorderNav) navigate(item.id);
                  }}
                  title={reorderNav ? `Drag to reorder ${item.label}` : item.label}
                  className={`flex-1 min-w-0 flex items-center gap-3 rounded-xl text-sm font-medium transition-colors ${
                    reorderNav ? 'px-1.5 py-2 cursor-grab active:cursor-grabbing' : 'px-3 py-2.5 cursor-pointer'
                  } ${
                    isActive
                      ? 'bg-indigo-50 text-indigo-700'
                      : 'text-slate-600 hover:bg-slate-100/80 hover:text-slate-900'
                  }`}
                >
                  <item.icon className={`w-4 h-4 shrink-0 ${isActive ? 'text-indigo-600' : 'text-slate-500'}`} />
                  {sidebarOpen && <span className="truncate whitespace-nowrap">{item.label}</span>}
                </button>
                {sidebarOpen && reorderNav ? (
                  <div className="flex items-center shrink-0">
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() => nudgeModule(item.id, -1)}
                      title={`Move ${item.label} up`}
                      aria-label={`Move ${item.label} up`}
                      className="p-1 text-slate-400 hover:text-indigo-700 disabled:opacity-30 rounded cursor-pointer"
                    >
                      <ArrowUp className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      disabled={idx === orderedItems.length - 1}
                      onClick={() => nudgeModule(item.id, 1)}
                      title={`Move ${item.label} down`}
                      aria-label={`Move ${item.label} down`}
                      className="p-1 text-slate-400 hover:text-indigo-700 disabled:opacity-30 rounded cursor-pointer"
                    >
                      <ArrowDown className="w-3 h-3" />
                    </button>
                  </div>
                ) : (
                  sidebarOpen && (
                    <GripVertical className="w-3.5 h-3.5 text-slate-300 opacity-0 group-hover:opacity-100 transition-opacity shrink-0 mr-1 cursor-grab" />
                  )
                )}
              </div>
            );
          });
        })()}

        {sidebarOpen && user.roleCode !== 'SECURITY_ADMIN' && (
          <div className="pt-5 mt-5 border-t border-slate-100 space-y-1.5">
            <div className="px-3 text-xs font-semibold text-slate-400">Quick Actions</div>
            <button
              type="button"
              onClick={() => setQuickModal('add_lead')}
              className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs font-medium text-slate-700 hover:bg-indigo-50 hover:text-indigo-700 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" /> Add Lead
            </button>
            <button
              type="button"
              onClick={() => setQuickModal('log_interaction')}
              className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs font-medium text-slate-700 hover:bg-indigo-50 hover:text-indigo-700 cursor-pointer"
            >
              <MessageSquare className="w-3.5 h-3.5" /> Log Interaction
            </button>
            <button
              type="button"
              onClick={() => setQuickModal('schedule_task')}
              className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs font-medium text-slate-700 hover:bg-indigo-50 hover:text-indigo-700 cursor-pointer"
            >
              <CheckSquare className="w-3.5 h-3.5" /> Schedule Follow-up
            </button>
            <button
              type="button"
              onClick={() => setQuickModal('create_session')}
              className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs font-medium text-slate-700 hover:bg-indigo-50 hover:text-indigo-700 cursor-pointer"
            >
              <CalendarClock className="w-3.5 h-3.5" /> Counselling Session
            </button>
          </div>
        )}
      </nav>

      <div className="p-3 border-t border-slate-100 shrink-0">
        <button
          type="button"
          onClick={handleLogout}
          className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-medium text-slate-600 hover:bg-rose-50 hover:text-rose-700 transition-colors cursor-pointer"
        >
          <LogOut className="w-4 h-4 shrink-0" />
          {sidebarOpen && <span>Sign Out</span>}
        </button>
      </div>
    </div>
  );

  return (
    <>
      <div className="print-restricted-notice">
        <div>
          <p className="text-lg font-bold text-slate-900">Printing Restricted</p>
          <p className="text-sm text-slate-600 mt-2">
            Printing student records is prohibited by institutional privacy policy. Active session: {user.email} · {user.deviceCode}
          </p>
        </div>
      </div>

      <div className="print-restricted-hide min-h-screen bg-[#f5f6fa] flex relative">
      {/* Desktop Sidebar */}
      <aside className={`hidden lg:block shrink-0 sticky top-0 h-screen transition-all duration-150 ${sidebarOpen ? 'w-64' : 'w-[72px]'}`}>
        {sidebarContent}
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="w-64 h-full">{sidebarContent}</div>
          <div className="flex-1 bg-slate-900/40" onClick={() => setMobileMenuOpen(false)} />
        </div>
      )}

      {/* Main Content Shell */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Navigation Bar */}
        <header className="h-16 sticky top-0 z-30 bg-white border-b border-slate-200 px-4 sm:px-6 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0 flex-1">
            <button
              type="button"
              onClick={() => {
                if (window.innerWidth < 1024) setMobileMenuOpen((v) => !v);
                else setSidebarOpen((v) => !v);
              }}
              className="p-2 rounded-lg text-slate-500 hover:bg-slate-100 cursor-pointer shrink-0"
              aria-label="Toggle sidebar"
            >
              <Menu className="w-5 h-5" />
            </button>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                navigate('leads');
              }}
              className="relative flex-1 max-w-md hidden sm:block"
            >
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={globalSearch}
                onChange={(e) => setGlobalSearch(e.target.value)}
                placeholder="Search students, lead IDs, programmes..."
                className="w-full pl-9 pr-3 py-1.5 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500/25 focus:bg-white"
              />
            </form>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <div className="hidden xl:flex items-center gap-1.5 text-xs text-emerald-700 whitespace-nowrap">
              <Shield className="w-3.5 h-3.5" />
              <span className="font-mono">{user.deviceCode}</span>
              <span className="text-slate-300">·</span>
              <span className="text-slate-500">{user.institutionName}</span>
            </div>

            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setShowNotifs((v) => !v);
                  if (!showNotifs && unreadCount > 0) handleMarkRead();
                }}
                className="p-2 rounded-lg text-slate-500 hover:bg-slate-100 relative cursor-pointer"
                aria-label="Notifications"
              >
                <Bell className="w-4.5 h-4.5" />
                {unreadCount > 0 && (
                  <span className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-rose-600" />
                )}
              </button>
              {showNotifs && (
                <div className="absolute right-0 mt-2 w-80 bg-white border border-slate-200 rounded-2xl shadow-lg p-3 z-40">
                  <div className="flex items-center justify-between pb-2 mb-2 border-b border-slate-100 px-1">
                    <span className="font-display text-xs font-semibold text-slate-900">Notifications</span>
                    <button type="button" onClick={() => setShowNotifs(false)} className="text-slate-400 hover:text-slate-700 cursor-pointer"><X className="w-3.5 h-3.5" /></button>
                  </div>
                  <div className="space-y-1.5 max-h-72 overflow-y-auto">
                    {notifications.length === 0 ? (
                      <p className="text-xs text-slate-500 p-2">No notifications.</p>
                    ) : (
                      notifications.map((n) => (
                        <button
                          key={n.id}
                          type="button"
                          onClick={() => {
                            if (n.linkPage) navigate(n.linkPage as NavPage);
                            setShowNotifs(false);
                          }}
                          className="w-full text-left p-2 rounded-lg hover:bg-slate-50 cursor-pointer"
                        >
                          <div className="text-xs font-semibold text-slate-900">{n.title}</div>
                          <div className="text-[11px] text-slate-500 mt-0.5">{n.body}</div>
                          <div className="text-[10px] text-slate-400 mt-1 tabular-nums">{timeAgo(n.createdAt)}</div>
                        </button>
                      ))
                    )}
                  </div>
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={() => setShowHelp(true)}
              className="p-2 rounded-lg text-slate-500 hover:bg-slate-100 cursor-pointer"
              aria-label="Help"
            >
              <HelpCircle className="w-4.5 h-4.5" />
            </button>

            <div className="flex items-center gap-2.5 pl-2 border-l border-slate-200">
              {user.avatarUrl ? (
                <img
                  src={user.avatarUrl}
                  alt={user.name}
                  referrerPolicy="no-referrer"
                  className="w-8 h-8 rounded-full object-cover border border-slate-200 shrink-0"
                />
              ) : (
                <div className="w-8 h-8 rounded-full bg-indigo-100 text-indigo-700 text-xs font-bold flex items-center justify-center shrink-0">
                  {user.name[0]}
                </div>
              )}
              <div className="hidden md:block leading-tight">
                <div className="text-xs font-semibold text-slate-900 whitespace-nowrap">{user.name}</div>
                <div className="text-[11px] text-slate-500 whitespace-nowrap">{user.roleLabel}</div>
              </div>
            </div>
          </div>
        </header>

        {/* Main Viewport */}
        <main className="flex-1 p-4 sm:p-6 max-w-[1440px] w-full mx-auto">
          {page === 'dashboard' && <DashboardView user={user} onNavigate={navigate} refreshTick={refreshTick} />}
          {page === 'leads' && (
            <LeadsView
              user={user}
              programmes={programmes}
              counsellors={counsellors}
              onOpenProfile={(id) => navigate('student_profile', id)}
              onAddLead={() => setQuickModal('add_lead')}
              refreshTick={refreshTick}
              globalSearch={globalSearch}
              onNotify={notify}
              onRefreshGlobal={() => setRefreshTick((t) => t + 1)}
              initialFilter={
                navPreset.opts &&
                (navPreset.opts.leadCounsellor ||
                  navPreset.opts.leadTemperature ||
                  navPreset.opts.leadStage ||
                  navPreset.opts.leadsTab)
                  ? {
                      seq: navPreset.seq,
                      counsellorId: navPreset.opts.leadCounsellor,
                      temperature: navPreset.opts.leadTemperature,
                      stage: navPreset.opts.leadStage,
                      tab: navPreset.opts.leadsTab,
                    }
                  : undefined
              }
            />
          )}
          {page === 'student_profile' && activeLeadId !== null && (
            <StudentProfileView
              leadId={activeLeadId}
              user={user}
              counsellors={counsellors}
              onBack={() => navigate('leads')}
              onOpenQuickModal={(kind) => setQuickModal(kind)}
              onStartMaskedCall={handleStartMaskedCall}
              onNotify={notify}
              onRefreshGlobal={() => setRefreshTick((t) => t + 1)}
              refreshTick={refreshTick}
            />
          )}
          {page === 'pipeline' && (
            <PipelineView
              user={user}
              onOpenProfile={(id) => navigate('student_profile', id)}
              refreshTick={refreshTick}
              onNotify={notify}
            />
          )}
          {page === 'communication' && (
            <CommunicationHubView
              user={user}
              onOpenProfile={(id) => navigate('student_profile', id)}
              onLogInteraction={() => setQuickModal('log_interaction')}
              onStartMaskedCall={handleStartMaskedCall}
              refreshTick={refreshTick}
              onNotify={notify}
            />
          )}
          {page === 'tasks' && (
            <TasksView
              onOpenProfile={(id) => navigate('student_profile', id)}
              onAddTask={() => setQuickModal('schedule_task')}
              refreshTick={refreshTick}
              onNotify={notify}
              initialView={
                navPreset.opts?.taskView
                  ? { seq: navPreset.seq, view: navPreset.opts.taskView }
                  : undefined
              }
            />
          )}
          {page === 'ai_intelligence' && (
            <AiIntelligenceView
              onOpenProfile={(id) => navigate('student_profile', id)}
              refreshTick={refreshTick}
            />
          )}
          {page === 'reports' && <ReportsView programmes={programmes} refreshTick={refreshTick} />}
          {page === 'security' && (
            <SecurityCentreView
              user={user}
              refreshTick={refreshTick}
              onNotify={notify}
              initialTab={
                navPreset.opts?.securityTab
                  ? { seq: navPreset.seq, tab: navPreset.opts.securityTab }
                  : undefined
              }
            />
          )}
          {page === 'admin' && (
            <AdminView
              user={user}
              onOpenProfile={(id) => navigate('student_profile', id)}
              onNotify={notify}
              onRefreshGlobal={() => setRefreshTick((t) => t + 1)}
            />
          )}
        </main>
      </div>

      {/* Subtle Dynamic Tiled Watermark Overlay on Sensitive Pages */}
      {isSensitivePage && (
        <div
          aria-hidden="true"
          className="fixed inset-0 z-20 pointer-events-none overflow-hidden select-none"
        >
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-y-28 gap-x-10 -rotate-[22deg] scale-125 w-full h-full items-center justify-items-center opacity-[0.045]">
            {Array.from({ length: 18 }).map((_, i) => (
              <span
                key={i}
                className="font-mono text-[11px] font-semibold tracking-wide text-slate-900 whitespace-nowrap"
              >
                {user.name} · {user.deviceCode} · {watermarkStamp}
              </span>
            ))}
          </div>
        </div>
      )}

      {/* Momentary PrintScreen Deterrent Privacy Curtain */}
      {captureShield && (
        <div className="fixed inset-0 z-[60] backdrop-blur-xl bg-slate-900/55 flex items-center justify-center p-6 text-center">
          <div className="bg-white border border-slate-200 rounded-2xl p-6 max-w-sm shadow-2xl space-y-2">
            <Shield className="w-6 h-6 text-rose-600 mx-auto" />
            <h3 className="font-display text-sm font-bold text-slate-900">Capture Deterrent Activated</h3>
            <p className="text-xs text-slate-600">
              Screen captures of student records are discouraged by policy. This view is watermarked with <span className="font-mono">{user.email}</span> and <span className="font-mono">{user.deviceCode}</span>.
            </p>
          </div>
        </div>
      )}

      {/* Quick Action Modals */}
      <QuickModals
        kind={quickModal}
        onClose={() => setQuickModal(null)}
        onSuccess={(msg) => {
          notify(msg);
          setRefreshTick((t) => t + 1);
        }}
        user={user}
        programmes={programmes}
        counsellors={counsellors}
        leads={leadsForModal}
        defaultLeadId={page === 'student_profile' ? activeLeadId : null}
      />

      {/* Help Modal */}
      {showHelp && (
        <div className="fixed inset-0 z-50 bg-slate-900/45 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-2xl p-6 w-full max-w-md space-y-3 shadow-xl">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-base font-semibold text-slate-900">EduCRM Quick Guide</h3>
              <button type="button" onClick={() => setShowHelp(false)} className="text-slate-400 hover:text-slate-700 cursor-pointer"><X className="w-4 h-4" /></button>
            </div>
            <div className="text-xs text-slate-600 space-y-2 leading-relaxed">
              <p><strong>Privacy Boundary:</strong> All 110 student records are synthetic. Contacts are AES-256-GCM encrypted at rest and masked by default. Zero student PII leaves this server.</p>
              <p><strong>Governed Exports:</strong> Direct bulk exports are blocked (HTTP 403). Approved exports require Admissions Director + blinded DPO sign-off, a 15-minute window, 100-record cap, Manager Export Passkey, and dynamic CSV watermarking.</p>
              <p><strong>Anti-Exfiltration Note:</strong> Screen watermarks, copy blocking, print restriction, and PrintScreen blur act as browser-level deterrents; OS screenshots and external cameras cannot be physically blocked by web browsers.</p>
              <p><strong>Security Verification:</strong> Sign out to test a blocked unregistered device, or visit Security Centre to trigger HTTP 403 policy tests with append-only audit logging.</p>
            </div>
          </div>
        </div>
      )}

      {/* Floating Masked Institutional Call Desk */}
      {activeCall && (
        <MaskedCallDialer
          call={activeCall}
          onStatusChange={(st) => setActiveCall((prev) => (prev ? { ...prev, status: st } : null))}
          onClose={() => setActiveCall(null)}
          onEnded={(msg) => {
            notify(msg);
            setRefreshTick((t) => t + 1);
          }}
          onError={(msg) => notify(msg, 'error')}
        />
      )}

      {/* Toast Notification */}
      {toast && (
        <div
          className={`fixed bottom-5 right-5 z-50 max-w-sm rounded-xl border px-4 py-3 text-xs font-medium shadow-lg ${
            toast.tone === 'error'
              ? 'bg-rose-900 text-rose-50 border-rose-700'
              : 'bg-slate-900 text-white border-slate-700'
          }`}
        >
          {toast.msg}
        </div>
      )}
    </div>
    </>
  );
}
