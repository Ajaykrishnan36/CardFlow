import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { CheckCircle2, MessageCircle, RefreshCw, Unplug } from 'lucide-react';
import { isApiError } from '@crm/api/client';
import { waApi, type WaStatus } from '@crm/api/endpoints';
import { Badge, Card, CardHeader } from '@crm/components/ui/card';
import { Button } from '@crm/components/ui/button';
import { Input } from '@crm/components/ui/input';
import { Skeleton } from '@crm/components/ui/spinner';
import { PageContainer, PageHeader } from '@crm/components/page';
import { ErrorState } from '@crm/components/states';
import { useDocumentTitle } from '@crm/features/auth/login-pages';

type FB = {
  init: (o: Record<string, unknown>) => void;
  login: (cb: (r: { authResponse?: { code?: string } }) => void, o: Record<string, unknown>) => void;
};
declare global {
  interface Window {
    FB?: FB;
    fbAsyncInit?: () => void;
  }
}

function loadFacebook(appId: string, version: string): Promise<FB> {
  return new Promise((resolve, reject) => {
    if (window.FB) return resolve(window.FB);
    window.fbAsyncInit = () => {
      window.FB!.init({ appId, autoLogAppEvents: true, xfbml: false, version });
      resolve(window.FB!);
    };
    const s = document.createElement('script');
    s.src = 'https://connect.facebook.net/en_US/sdk.js';
    s.async = true;
    s.crossOrigin = 'anonymous';
    s.onerror = () => reject(new Error('Couldn’t load Facebook sign-in.'));
    document.body.appendChild(s);
  });
}

const fieldError = (e: unknown) => {
  if (isApiError(e)) {
    const fe = (e as { fieldErrors?: Record<string, string> }).fieldErrors;
    return (fe && Object.values(fe)[0]) || e.message;
  }
  return e instanceof Error ? e.message : 'Something went wrong.';
};

/** /settings/whatsapp — unlock WhatsApp chat for the business in a few simple steps (D-186). */
export function WhatsAppSettingsPage() {
  const { tenant = '', ws = '' } = useParams();
  const code = ws || tenant;
  const base = ws ? `/crm/w/${encodeURIComponent(ws)}` : `/${encodeURIComponent(tenant)}`;
  useDocumentTitle('WhatsApp');
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['wa-status', code], queryFn: () => waApi(code).status() });
  const set = (s: WaStatus) => qc.setQueryData(['wa-status', code], { ...q.data, ...s });
  const [form, setForm] = useState({ phoneNumberId: '', wabaId: '', token: '' });
  const [manual, setManual] = useState(false);
  const connect = useMutation({
    mutationFn: (body: Parameters<ReturnType<typeof waApi>['connect']>[0]) => waApi(code).connect(body),
    onSuccess: (s) => {
      set(s);
      setForm({ phoneNumberId: '', wabaId: '', token: '' });
      toast.success('WhatsApp connected successfully.');
    },
    onError: (e) => toast.error(fieldError(e))
  });
  const check = useMutation({ mutationFn: () => waApi(code).check(), onSuccess: (s) => set(s), onError: (e) => toast.error(fieldError(e)) });
  const disconnect = useMutation({
    mutationFn: () => waApi(code).disconnect(),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['wa-status', code] });
      toast.success('WhatsApp disconnected. Past chats are kept.');
    },
    onError: (e) => toast.error(fieldError(e))
  });

  const facebook = async () => {
    const es = q.data?.embeddedSignup;
    if (!es) return;
    try {
      const fb = await loadFacebook(es.appId, es.version);
      let ids: { phone_number_id?: string; waba_id?: string } = {};
      const onMessage = (ev: MessageEvent) => {
        if (!String(ev.origin).endsWith('facebook.com')) return;
        try {
          const data = typeof ev.data === 'string' ? JSON.parse(ev.data) : ev.data;
          if (data?.type === 'WA_EMBEDDED_SIGNUP' && data.data) ids = data.data;
        } catch {
          /* not ours */
        }
      };
      window.addEventListener('message', onMessage);
      fb.login(
        (r) => {
          window.removeEventListener('message', onMessage);
          const c = r.authResponse?.code;
          if (!c || !ids.phone_number_id) {
            toast.error('The Facebook steps weren’t finished. Try again.');
            return;
          }
          connect.mutate({ code: c, phoneNumberId: ids.phone_number_id, wabaId: ids.waba_id });
        },
        { config_id: es.configId, response_type: 'code', override_default_response_type: true, extras: { setup: {}, sessionInfoVersion: '3' } }
      );
    } catch (e) {
      toast.error(fieldError(e));
    }
  };

  if (q.isError) return <PageContainer><ErrorState title="Couldn’t load WhatsApp settings" onRetry={() => void q.refetch()} /></PageContainer>;
  if (!q.data) return <PageContainer><Skeleton className="h-6 w-56" /><Skeleton className="mt-4 h-60 w-full" /></PageContainer>;
  const s = q.data;

  return (
    <PageContainer>
      <PageHeader title="WhatsApp" description="Chat with customers on WhatsApp from their lead, contact, account or deal. Send quotes and see replies right here." />
      {s.connected ? (
        <Card>
          <CardHeader
            title={<span className="flex items-center gap-2"><CheckCircle2 className="size-4 text-emerald-600" /> WhatsApp connected</span>}
            description="Open any lead, contact, account or deal with a mobile number. The WhatsApp chat is on the right."
            actions={s.status === 'connected' ? <Badge tone="success">Active</Badge> : <Badge tone="warning">Needs attention</Badge>}
          />
          <dl className="grid gap-4 p-5 text-sm sm:grid-cols-2">
            <div><dt className="text-muted-foreground">WhatsApp number</dt><dd className="font-medium">{s.displayPhone || '—'}</dd></div>
            <div><dt className="text-muted-foreground">Business name on WhatsApp</dt><dd className="font-medium">{s.businessName || '—'}</dd></div>
            <div><dt className="text-muted-foreground">Replies come in</dt><dd className="font-medium">{s.webhookSubscribed && s.webhookReady ? 'Yes' : 'Not yet — see below'}</dd></div>
            <div><dt className="text-muted-foreground">Approved templates</dt><dd className="font-medium">{s.templates?.map((t) => t.name.replace(/_/g, ' ')).join(', ') || 'None yet'}</dd></div>
          </dl>
          {s.status !== 'connected' && s.lastError ? <p className="mx-5 mb-4 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">WhatsApp connection needs attention: {s.lastError}. Please reconnect.</p> : null}
          {!s.webhookReady ? <p className="mx-5 mb-4 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">Sending works. Replies need the server’s Meta app secret and webhook to be set; ask your CRM provider.</p> : null}
          <div className="flex flex-wrap gap-2 border-t p-4">
            <Button size="sm" variant="outline" onClick={() => check.mutate()} disabled={check.isPending}><RefreshCw /> Check connection</Button>
            {s.canManage ? <Button size="sm" variant="outline" onClick={() => setManual(true)}>Reconnect</Button> : null}
            {s.canManage ? <Button size="sm" variant="danger-outline" onClick={() => disconnect.mutate()} disabled={disconnect.isPending}><Unplug /> Disconnect</Button> : null}
          </div>
        </Card>
      ) : (
        <Card>
          <CardHeader title={<span className="flex items-center gap-2"><MessageCircle className="size-4 text-emerald-600" /> Unlock WhatsApp chat</span>} description="Not connected" />
          <ol className="space-y-3 p-5 text-sm">
            <li><b>1.</b> Keep a phone number ready that is <b>not</b> used in the normal WhatsApp app.</li>
            <li><b>2.</b> Click <b>Connect with Facebook</b> and sign in to your Facebook account.</li>
            <li><b>3.</b> Choose your business, add the number, and enter the code WhatsApp sends you.</li>
            <li><b>4.</b> You come back here and WhatsApp is ready. No codes or settings to copy.</li>
          </ol>
          {s.canManage ? (
            <div className="flex flex-wrap gap-2 border-t p-4">
              {s.embeddedSignup ? (
                <Button onClick={() => void facebook()} disabled={connect.isPending}><MessageCircle /> Connect with Facebook</Button>
              ) : (
                <p className="text-sm text-muted-foreground">Connect with Facebook becomes available once your CRM provider finishes Meta’s approval. Until then, use a test number below.</p>
              )}
            </div>
          ) : (
            <p className="border-t p-4 text-sm text-muted-foreground">Ask your business admin to unlock WhatsApp.</p>
          )}
        </Card>
      )}
      {s.canManage && (manual || !s.connected) ? (
        <Card className="mt-4">
          <CardHeader title="Connect a test number" description="For testing with Meta’s free test number. Copy these three items from Meta’s WhatsApp › API Setup page." />
          <form
            className="grid gap-3 p-5 sm:grid-cols-2"
            onSubmit={(e) => {
              e.preventDefault();
              connect.mutate(form);
            }}
          >
            <label className="text-sm">Phone number ID<Input className="mt-1" inputMode="numeric" value={form.phoneNumberId} onChange={(e) => setForm({ ...form, phoneNumberId: e.target.value })} /></label>
            <label className="text-sm">WhatsApp Business Account ID<Input className="mt-1" inputMode="numeric" value={form.wabaId} onChange={(e) => setForm({ ...form, wabaId: e.target.value })} /></label>
            <label className="text-sm sm:col-span-2">Access token<Input className="mt-1" type="password" autoComplete="off" value={form.token} onChange={(e) => setForm({ ...form, token: e.target.value })} /></label>
            <div className="sm:col-span-2"><Button type="submit" disabled={connect.isPending}>{connect.isPending ? 'Checking with Meta…' : 'Connect'}</Button></div>
          </form>
          <p className="border-t px-5 py-3 text-xs text-muted-foreground">The token is checked with Meta and stored encrypted. It is never shown again.</p>
        </Card>
      ) : null}
      <p className="mt-4 text-sm"><Link className="text-primary underline" to={`${base}/leads`}>Go to leads</Link></p>
    </PageContainer>
  );
}

/** A dashboard prompt for admins until WhatsApp is unlocked. */
export function UnlockWhatsAppBanner({ code, base }: { code: string; base: string }) {
  const q = useQuery({ queryKey: ['wa-status', code], queryFn: () => waApi(code).status(), staleTime: 60_000 });
  if (!q.data || q.data.connected || !q.data.canManage) return null;
  return (
    <Card className="mb-6 flex flex-wrap items-center justify-between gap-3 border-emerald-200 bg-emerald-50/60 p-4 dark:bg-emerald-950/20">
      <div className="flex items-center gap-3">
        <span className="grid size-10 place-items-center rounded-xl bg-emerald-600 text-white"><MessageCircle className="size-5" /></span>
        <div>
          <p className="font-semibold">Unlock WhatsApp chat</p>
          <p className="text-sm text-muted-foreground">Send quotes and chat with customers on WhatsApp from every lead and customer.</p>
        </div>
      </div>
      <Button asChild><Link to={`${base}/settings/whatsapp`}>Unlock now</Link></Button>
    </Card>
  );
}
