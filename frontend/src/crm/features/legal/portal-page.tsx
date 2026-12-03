import { useState } from 'react';
import { useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { portalApi } from '@crm/api/endpoints';

const when = (s: string) => new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' }).format(new Date(s));
const docStatus: Record<string, string> = { not_requested: 'Needed', requested: 'Needed', rejected: 'Please send again', received: 'Received', under_verification: 'Being checked', verified: 'Verified' };

/** /p/:token — the client's private page for one matter (D-188). */
export function PortalPage() {
  const { token = '' } = useParams();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['portal', token], queryFn: () => portalApi.view(token), retry: false });
  const [msg, setMsg] = useState('');
  const [name, setName] = useState('');
  const [agree, setAgree] = useState(false);
  const upload = useMutation({
    mutationFn: ({ file, req }: { file: File; req?: string }) => portalApi.upload(token, file, req),
    onSuccess: () => { setMsg('Thank you — your document was sent to your advocate.'); void qc.invalidateQueries({ queryKey: ['portal', token] }); },
    onError: (e) => setMsg(e instanceof Error ? e.message : 'Upload failed')
  });
  const sign = useMutation({
    mutationFn: (documentId: string) => portalApi.sign(token, { documentId, name, agree }),
    onSuccess: () => { setMsg('Signed. Your advocate has been told.'); void qc.invalidateQueries({ queryKey: ['portal', token] }); },
    onError: (e) => setMsg(e instanceof Error ? e.message : 'Could not sign')
  });
  const pick = (req?: string) => {
    const i = document.createElement('input');
    i.type = 'file';
    i.accept = 'application/pdf,image/*';
    i.onchange = () => { const f = i.files?.[0]; if (f) upload.mutate({ file: f, req }); };
    i.click();
  };
  const d = q.data;
  return (
    <div className="min-h-screen bg-muted/40 px-4 py-8">
      <div className="mx-auto max-w-2xl space-y-4">
        {q.isLoading ? <p className="text-sm text-muted-foreground">Loading…</p> : !d ? (
          <div className="rounded-2xl border bg-card p-6"><h1 className="text-lg font-semibold">This link has expired</h1><p className="mt-2 text-sm text-muted-foreground">Ask your advocate for a new link.</p></div>
        ) : (
          <>
            <div className="rounded-2xl border bg-card p-6">
              <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{d.business}</p>
              <h1 className="mt-1 text-xl font-semibold">{d.matter}</h1>
              <p className="mt-1 text-sm">Status: <b>{d.status}</b></p>
              {d.nextHearing ? <p className="mt-2 text-sm">Next hearing: <b>{when(d.nextHearing.at)}</b>{d.nextHearing.court ? `, ${d.nextHearing.court}` : ''}</p> : null}
            </div>
            {msg ? <p className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-900">{msg}</p> : null}
            <div className="rounded-2xl border bg-card p-6">
              <h2 className="font-semibold">Documents</h2>
              <ul className="mt-3 divide-y text-sm">
                {d.documents.length === 0 ? <li className="py-2 text-muted-foreground">Nothing needed right now.</li> : d.documents.map((x) => (
                  <li key={x.id} className="flex items-center justify-between gap-3 py-2">
                    <span>{x.a}<span className="ml-2 text-xs text-muted-foreground">{docStatus[x.b] ?? x.b}</span></span>
                    {['not_requested', 'requested', 'rejected', ''].includes(x.b) ? <button type="button" className="rounded-md border px-3 py-1 text-xs" disabled={upload.isPending} onClick={() => pick(x.id)}>Upload</button> : null}
                  </li>))}
              </ul>
              <button type="button" className="mt-3 rounded-md border px-3 py-1.5 text-sm" disabled={upload.isPending} onClick={() => pick()}>Send another document</button>
            </div>
            {d.toSign.length ? (
              <div className="rounded-2xl border bg-card p-6">
                <h2 className="font-semibold">To sign</h2>
                <p className="mt-1 text-xs text-muted-foreground">Typing your full name below records your agreement, with the date and time. This is not an Aadhaar eSign.</p>
                <input className="mt-3 h-9 w-full rounded-md border px-2 text-sm" placeholder="Your full name" value={name} onChange={(e) => setName(e.target.value)} />
                <label className="mt-2 flex items-center gap-2 text-sm"><input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} /> I have read and agree to the documents I sign below.</label>
                <ul className="mt-3 divide-y text-sm">{d.toSign.map((x) => (
                  <li key={x.id} className="flex items-center justify-between gap-3 py-2"><span>{x.a}</span>
                    {x.b ? <span className="text-xs text-emerald-700">Signed by {x.c}</span> : <button type="button" className="rounded-md bg-emerald-700 px-3 py-1 text-xs text-white" disabled={sign.isPending} onClick={() => sign.mutate(x.id)}>Sign</button>}
                  </li>))}</ul>
              </div>) : null}
            <div className="rounded-2xl border bg-card p-6">
              <h2 className="font-semibold">Updates from your advocate</h2>
              <ul className="mt-3 space-y-3 text-sm">{d.updates.length === 0 ? <li className="text-muted-foreground">No updates yet.</li> : d.updates.map((u) => (
                <li key={u.id}><p className="text-xs text-muted-foreground">{u.a}</p><p className="whitespace-pre-wrap">{u.b}</p></li>))}</ul>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
