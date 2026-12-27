import {
  Globe,
  Mail,
  MapPin,
  Megaphone,
  MessageSquareText,
  MessagesSquare,
  PenLine,
  Phone,
  UserPlus,
  Video,
} from 'lucide-react';

export interface ChannelMeta {
  key: string;
  label: string;
  textClass: string;
  iconClass: string;
  dotColor: string;
}

function normalizeChannel(raw: string): string {
  const s = (raw || '').trim().toLowerCase().replace(/[\s_-]+/g, '');
  if (s.includes('whatsapp')) return 'whatsapp';
  if (s.includes('phone') || s.includes('call') || s.includes('telephone')) return 'phone';
  if (s.includes('email') || s === 'mail') return 'email';
  if (s.includes('sms') || s.includes('text')) return 'sms';
  if (s.includes('webchat') || s.includes('livechat')) return 'webchat';
  if (s.includes('website') || s === 'web') return 'website';
  if (s.includes('video') || s.includes('zoom') || s.includes('meet')) return 'video';
  if (s.includes('walkin') || s.includes('campus') || s.includes('inperson')) return 'walkin';
  if (s.includes('referral')) return 'referral';
  if (s.includes('campaign')) return 'campaign';
  if (s.includes('manual')) return 'manual';
  return 'other';
}

export function getChannelMeta(channel: string): ChannelMeta {
  switch (normalizeChannel(channel)) {
    case 'whatsapp':
      return {
        key: 'whatsapp',
        label: 'WhatsApp',
        textClass: 'text-emerald-700',
        iconClass: 'text-emerald-600',
        dotColor: '#16a34a',
      };
    case 'phone':
      return {
        key: 'phone',
        label: 'Phone',
        textClass: 'text-teal-700',
        iconClass: 'text-teal-600',
        dotColor: '#0d9488',
      };
    case 'email':
      return {
        key: 'email',
        label: 'Email',
        textClass: 'text-blue-700',
        iconClass: 'text-blue-600',
        dotColor: '#2563eb',
      };
    case 'sms':
      return {
        key: 'sms',
        label: 'SMS',
        textClass: 'text-amber-700',
        iconClass: 'text-amber-600',
        dotColor: '#d97706',
      };
    case 'website':
      return {
        key: 'website',
        label: 'Website',
        textClass: 'text-indigo-700',
        iconClass: 'text-indigo-600',
        dotColor: '#4f46e5',
      };
    case 'webchat':
      return {
        key: 'webchat',
        label: 'Web Chat',
        textClass: 'text-violet-700',
        iconClass: 'text-violet-600',
        dotColor: '#7c3aed',
      };
    case 'video':
      return {
        key: 'video',
        label: 'Video Counselling',
        textClass: 'text-rose-700',
        iconClass: 'text-rose-600',
        dotColor: '#e11d48',
      };
    case 'walkin':
      return {
        key: 'walkin',
        label: 'Walk-in',
        textClass: 'text-orange-700',
        iconClass: 'text-orange-600',
        dotColor: '#ea580c',
      };
    case 'referral':
      return {
        key: 'referral',
        label: 'Referral',
        textClass: 'text-cyan-700',
        iconClass: 'text-cyan-600',
        dotColor: '#0891b2',
      };
    case 'campaign':
      return {
        key: 'campaign',
        label: 'Campaign',
        textClass: 'text-fuchsia-700',
        iconClass: 'text-fuchsia-600',
        dotColor: '#c026d3',
      };
    case 'manual':
      return {
        key: 'manual',
        label: 'Manual',
        textClass: 'text-slate-600',
        iconClass: 'text-slate-500',
        dotColor: '#64748b',
      };
    default:
      return {
        key: 'other',
        label: channel || 'Channel',
        textClass: 'text-slate-700',
        iconClass: 'text-slate-500',
        dotColor: '#64748b',
      };
  }
}

export function ChannelIcon({
  channel,
  className = 'w-3.5 h-3.5',
}: {
  channel: string;
  className?: string;
}) {
  const meta = getChannelMeta(channel);
  const cls = `${className} shrink-0 ${meta.iconClass}`;

  if (meta.key === 'whatsapp') {
    return (
      <svg
        viewBox="0 0 24 24"
        fill="none"
        className={cls}
        aria-hidden="true"
      >
        <path
          d="M12 2.25A9.75 9.75 0 0 0 3.6 16.95L2.25 21.75l4.95-1.3A9.75 9.75 0 1 0 12 2.25Z"
          fill="currentColor"
        />
        <path
          d="M9.05 7.95c-.22-.48-.44-.5-.65-.5h-.56c-.2 0-.52.08-.8.37-.27.3-1.05 1.03-1.05 2.5s1.08 2.9 1.23 3.1c.15.2 2.08 3.33 5.14 4.53 2.54 1 3.06.8 3.6.75.56-.05 1.8-.74 2.05-1.45.25-.72.25-1.33.18-1.46-.08-.12-.28-.2-.58-.35-.3-.15-1.8-.89-2.08-.99-.27-.1-.48-.15-.68.15-.2.3-.77.99-.95 1.19-.17.2-.35.22-.65.07-.3-.15-1.26-.46-2.4-1.48-.89-.79-1.49-1.76-1.66-2.06-.18-.3-.02-.46.13-.61.14-.14.3-.35.45-.52.15-.18.2-.3.3-.5.1-.2.05-.37-.02-.52-.08-.15-.66-1.62-.92-2.2Z"
          fill="#ffffff"
        />
      </svg>
    );
  }
  if (meta.key === 'phone') return <Phone className={cls} />;
  if (meta.key === 'email') return <Mail className={cls} />;
  if (meta.key === 'sms') return <MessageSquareText className={cls} />;
  if (meta.key === 'website') return <Globe className={cls} />;
  if (meta.key === 'webchat') return <MessagesSquare className={cls} />;
  if (meta.key === 'video') return <Video className={cls} />;
  if (meta.key === 'walkin') return <MapPin className={cls} />;
  if (meta.key === 'referral') return <UserPlus className={cls} />;
  if (meta.key === 'campaign') return <Megaphone className={cls} />;
  return <PenLine className={cls} />;
}

export default function ChannelBadge({
  channel,
  labelOverride,
  showLabel = true,
  className = '',
}: {
  channel: string;
  labelOverride?: string;
  showLabel?: boolean;
  className?: string;
}) {
  const meta = getChannelMeta(channel);
  const displayLabel = labelOverride ?? meta.label;
  return (
    <span
      className={`inline-flex items-center gap-1.5 font-medium whitespace-nowrap ${meta.textClass} ${className}`}
      title={displayLabel}
    >
      <ChannelIcon channel={channel} className="w-3.5 h-3.5" />
      {showLabel && <span>{displayLabel}</span>}
    </span>
  );
}
