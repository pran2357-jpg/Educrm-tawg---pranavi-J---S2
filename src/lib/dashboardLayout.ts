import type { RoleCode } from '../types';

export type PanelWidth = 'compact' | 'half' | 'wide' | 'full';

export interface PanelLayoutItem {
  id: string;
  label: string;
  width: PanelWidth;
  hidden?: boolean;
}

export interface DashboardLayoutState {
  kpiOrder: string[];
  hiddenKpis: string[];
  panels: PanelLayoutItem[];
}

export const DEFAULT_KPI_ORDER: Record<RoleCode, string[]> = {
  COUNSELLOR: [
    'assigned_leads',
    'new_enquiries',
    'followups_due',
    'overdue_followups',
    'hot_leads',
    'apps_in_progress',
    'counselling_scheduled',
    'enrolled',
  ],
  TEAM_LEAD: [
    'team_leads',
    'unassigned_leads',
    'team_followups_due',
    'team_hot_leads',
    'counselling_sessions',
    'app_conversions',
    'enrolments_confirmed',
    'fee_collected',
  ],
  MANAGER: [
    'total_enquiries',
    'active_leads',
    'total_applications',
    'admissions_confirmed',
    'conversion_rate',
    'fee_collection',
    'hot_leads_active',
    'counselling_completed',
  ],
  SECURITY_ADMIN: [
    'active_devices',
    'unreg_blocks',
    'network_violations',
    'bulk_export_attempts',
    'failed_auth_bursts',
    'active_sessions',
    'open_alerts',
    'pii_policy',
  ],
};

export function getDefaultPanels(roleCode: RoleCode): PanelLayoutItem[] {
  if (roleCode === 'SECURITY_ADMIN') {
    return [
      { id: 'sec_alerts', label: 'Recent Security Alerts', width: 'wide' },
      { id: 'sec_severity', label: 'Alerts by Severity', width: 'compact' },
      { id: 'sec_audit', label: 'Latest Audit Log Events', width: 'full' },
    ];
  }
  const base: PanelLayoutItem[] = [
    { id: 'pipeline_funnel', label: 'Admissions Conversion Funnel', width: 'wide' },
    { id: 'lead_sources', label: 'Lead Source Performance', width: 'compact' },
    { id: 'priority_followups', label: "Today's Priority Follow-ups", width: 'wide' },
    { id: 'ai_recommendations', label: 'AI Recommendations', width: 'compact' },
  ];
  if (roleCode !== 'COUNSELLOR') {
    base.push(
      { id: 'leaderboard', label: 'Counsellor Leaderboard', width: 'half' },
      { id: 'programme_performance', label: 'Programme Performance', width: 'half' }
    );
  }
  base.push({ id: 'recent_interactions', label: 'Recent Student Interactions', width: 'full' });
  return base;
}

export function getDefaultDashboardLayout(roleCode: RoleCode): DashboardLayoutState {
  return {
    kpiOrder: [...DEFAULT_KPI_ORDER[roleCode]],
    hiddenKpis: [],
    panels: getDefaultPanels(roleCode),
  };
}

function storageKey(userId: number, roleCode: RoleCode): string {
  return `educrm_dashboard_layout_v1_${userId}_${roleCode}`;
}

const VALID_WIDTHS: PanelWidth[] = ['compact', 'half', 'wide', 'full'];

export function loadDashboardLayout(userId: number, roleCode: RoleCode): DashboardLayoutState {
  const defaults = getDefaultDashboardLayout(roleCode);
  try {
    const raw = window.localStorage.getItem(storageKey(userId, roleCode));
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<DashboardLayoutState>;
    if (!parsed || typeof parsed !== 'object') return defaults;

    const validKpis = new Set(defaults.kpiOrder);
    const kpiOrder = Array.isArray(parsed.kpiOrder)
      ? parsed.kpiOrder.filter((id): id is string => typeof id === 'string' && validKpis.has(id))
      : [];
    for (const id of defaults.kpiOrder) {
      if (!kpiOrder.includes(id)) kpiOrder.push(id);
    }

    const hiddenKpis = Array.isArray(parsed.hiddenKpis)
      ? parsed.hiddenKpis.filter((id): id is string => typeof id === 'string' && validKpis.has(id))
      : [];

    const defaultPanelMap = new Map(defaults.panels.map((p) => [p.id, p]));
    const seenPanels = new Set<string>();
    const panels: PanelLayoutItem[] = [];
    if (Array.isArray(parsed.panels)) {
      for (const item of parsed.panels) {
        if (!item || typeof item.id !== 'string') continue;
        const def = defaultPanelMap.get(item.id);
        if (!def || seenPanels.has(item.id)) continue;
        seenPanels.add(item.id);
        panels.push({
          id: def.id,
          label: def.label,
          width: VALID_WIDTHS.includes(item.width) ? item.width : def.width,
          hidden: Boolean(item.hidden),
        });
      }
    }
    for (const def of defaults.panels) {
      if (!seenPanels.has(def.id)) panels.push({ ...def });
    }

    return { kpiOrder, hiddenKpis, panels };
  } catch {
    return defaults;
  }
}

export function saveDashboardLayout(userId: number, roleCode: RoleCode, layout: DashboardLayoutState): void {
  try {
    window.localStorage.setItem(storageKey(userId, roleCode), JSON.stringify(layout));
  } catch {
    // Ignore storage quota errors
  }
}

export function clearDashboardLayout(userId: number, roleCode: RoleCode): void {
  try {
    window.localStorage.removeItem(storageKey(userId, roleCode));
  } catch {
    // Ignore storage errors
  }
}

export function reorderArray<T>(items: T[], fromIndex: number, toIndex: number): T[] {
  if (fromIndex === toIndex || fromIndex < 0 || toIndex < 0 || fromIndex >= items.length || toIndex >= items.length) {
    return items;
  }
  const next = items.slice();
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  return next;
}

export function panelWidthClass(width: PanelWidth): string {
  switch (width) {
    case 'compact':
      return 'lg:col-span-2';
    case 'half':
      return 'lg:col-span-3';
    case 'wide':
      return 'lg:col-span-4';
    case 'full':
    default:
      return 'lg:col-span-6';
  }
}

function navOrderStorageKey(userId: number, roleCode: RoleCode): string {
  return `educrm_nav_order_v1_${userId}_${roleCode}`;
}

export function loadNavOrder(userId: number, roleCode: RoleCode, defaultIds: string[]): string[] {
  try {
    const raw = window.localStorage.getItem(navOrderStorageKey(userId, roleCode));
    if (!raw) return defaultIds;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return defaultIds;
    const valid = new Set(defaultIds);
    const ordered: string[] = [];
    for (const id of parsed) {
      if (typeof id === 'string' && valid.has(id) && !ordered.includes(id)) {
        ordered.push(id);
      }
    }
    for (const id of defaultIds) {
      if (!ordered.includes(id)) ordered.push(id);
    }
    return ordered;
  } catch {
    return defaultIds;
  }
}

export function saveNavOrder(userId: number, roleCode: RoleCode, order: string[]): void {
  try {
    window.localStorage.setItem(navOrderStorageKey(userId, roleCode), JSON.stringify(order));
  } catch {
    // Ignore storage quota errors
  }
}

export function clearNavOrder(userId: number, roleCode: RoleCode): void {
  try {
    window.localStorage.removeItem(navOrderStorageKey(userId, roleCode));
  } catch {
    // Ignore storage errors
  }
}
