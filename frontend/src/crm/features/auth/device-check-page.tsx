import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Laptop, LogOut, Smartphone, Tablet } from 'lucide-react';
import { authApi } from '@crm/api/endpoints';
import { isApiError } from '@crm/api/client';
import { Button } from '@crm/components/ui/button';
import { Alert } from '@crm/components/ui/card';
import { Skeleton } from '@crm/components/ui/spinner';
import { meKey, useAfterAuth } from '@crm/auth/session';
import { signInTenant } from '@crm/lib/tenant';
import { safeReturnTo } from '@crm/lib/utils';
import { AuthHeading, AuthLayout } from './auth-layout';
import { useDocumentTitle } from './login-pages';

/** "3 h ago", "yesterday", "12 Dec". */
function ago(iso: string): string {
  const ms = Date.now() - new Date(iso).getTime();
  const min = Math.round(ms / 60000);
  if (min < 2) return 'just now';
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  if (d === 1) return 'yesterday';
  if (d < 7) return `${d} days ago`;
  return new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
}

/**
 * One sign-in per kind of device (D-208): a person is signed in on one computer browser, one
 * phone browser, one phone app and one tablet at a time. Signing in on a second device of a
 * kind lands here: sign the other one out and continue, or cancel.
 */
export function DeviceCheckPage() {
  useDocumentTitle('Already signed in');
  const [params] = useSearchParams();
  const returnTo = safeReturnTo(params.get('returnTo'));
  const afterAuth = useAfterAuth();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [busy, setBusy] = useState<'' | 'keep' | 'cancel'>('');
  const [error, setError] = useState('');
  const check = useQuery({ queryKey: ['device-check'], queryFn: authApi.deviceCheck, staleTime: 0 });

  const Icon = check.data?.kind === 'computer' ? Laptop : check.data?.kind === 'tablet' ? Tablet : Smartphone;

  const keep = async () => {
    setBusy('keep');
    setError('');
    try {
      await authApi.keepThisDevice();
      qc.removeQueries({ queryKey: ['device-check'] });
      await afterAuth('/crm/home', returnTo);
    } catch (e) {
      setError(isApiError(e) ? e.message : 'Something went wrong. Please try again.');
      setBusy('');
    }
  };

  const cancel = async () => {
    setBusy('cancel');
    try {
      await authApi.cancelThisDevice();
    } catch {
      /* the sign-in may already be gone */
    }
    const tenant = signInTenant();
    qc.clear();
    qc.setQueryData(meKey, null);
    navigate(tenant ? `/${tenant}/login` : '/signup', { replace: true });
  };

  const others = check.data?.others ?? [];
  return (
    <AuthLayout>
      <AuthHeading
        icon={<div className="grid size-12 place-items-center rounded-xl bg-primary-soft text-primary [&_svg]:size-6"><Icon /></div>}
        title="You're already signed in"
        subtitle={
          check.data
            ? `Your account can be used on one computer browser, one phone browser, the phone app and one tablet at a time. It's already signed in on ${check.data.kindName}:`
            : undefined
        }
      />
      {check.isPending ? (
        <Skeleton className="h-20 w-full rounded-xl" />
      ) : check.isError ? (
        <Alert tone="danger">{isApiError(check.error) ? check.error.message : 'Could not check your devices.'}</Alert>
      ) : (
        <div className="space-y-2">
          {others.map((o, i) => (
            <div key={i} className="flex items-center gap-3 rounded-xl border border-border bg-surface px-4 py-3">
              <div className="grid size-10 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground [&_svg]:size-5"><Icon /></div>
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold text-foreground">{o.label}</p>
                <p className="text-xs text-muted-foreground">Last used {ago(o.lastSeenAt)} · signed in {ago(o.signedInAt)}</p>
              </div>
            </div>
          ))}
          <p className="pt-2 text-sm text-muted-foreground">
            Sign out there and use Cogniz CRM here on <span className="font-medium text-foreground">{check.data.here}</span>?
          </p>
        </div>
      )}
      {error ? <Alert tone="danger" className="mt-4">{error}</Alert> : null}
      <div className="mt-6 space-y-2.5">
        <Button size="lg" className="w-full" loading={busy === 'keep'} disabled={!!busy || !check.data} onClick={keep}>
          <LogOut /> Sign out there and continue here
        </Button>
        <Button size="lg" variant="outline" className="w-full" loading={busy === 'cancel'} disabled={!!busy} onClick={cancel}>
          Cancel — keep using the other device
        </Button>
      </div>
    </AuthLayout>
  );
}
