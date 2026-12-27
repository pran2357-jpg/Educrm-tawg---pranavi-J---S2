import { AlertCircle, CheckCircle2, Clock, MailX } from 'lucide-react';

interface WelcomeEmailStatusProps {
  status: 'Sent' | 'Simulated' | 'Failed' | 'Skipped' | null | undefined;
  mode?: string | null;
  note?: string | null;
  compact?: boolean;
}

export default function WelcomeEmailBadge({
  status,
  mode,
  note,
  compact = false,
}: WelcomeEmailStatusProps) {
  if (!status) return null;

  const meta =
    status === 'Sent'
      ? {
          icon: CheckCircle2,
          color: 'text-emerald-700',
          label: compact ? 'Zoho Mail Sent' : 'Welcome Mail Sent (Zoho Flow)',
        }
      : status === 'Simulated'
        ? {
            icon: Clock,
            color: 'text-indigo-700',
            label: compact ? 'Mail Queued (Sim)' : 'Welcome Mail Simulated',
          }
        : status === 'Failed'
          ? {
              icon: AlertCircle,
              color: 'text-rose-700',
              label: compact ? 'Mail Failed' : 'Welcome Mail Failed',
            }
          : {
              icon: MailX,
              color: 'text-slate-500',
              label: compact ? 'Mail Skipped' : 'Skipped (No Email Consent)',
            };

  const Icon = meta.icon;
  const title = [meta.label, mode ? `Mode: ${mode}` : null, note || null].filter(Boolean).join(' — ');

  return (
    <span
      title={title}
      className={`inline-flex items-center gap-1 font-medium whitespace-nowrap ${
        compact ? 'text-[10px]' : 'text-xs'
      } ${meta.color}`}
    >
      <Icon className={compact ? 'w-3 h-3 shrink-0' : 'w-3.5 h-3.5 shrink-0'} />
      <span>{meta.label}</span>
    </span>
  );
}
