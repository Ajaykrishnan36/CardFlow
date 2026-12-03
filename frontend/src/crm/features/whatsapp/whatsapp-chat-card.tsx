import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Check, CheckCheck, Clock, FileText, Lock, MessageCircle, Package, Paperclip, Send, TriangleAlert } from 'lucide-react';
import { api } from '@crm/api/client';
import { isApiError } from '@crm/api/client';
import { waApi, type WaMessage } from '@crm/api/endpoints';
import { Card } from '@crm/components/ui/card';
import { Button } from '@crm/components/ui/button';
import { Select, Textarea } from '@crm/components/ui/form-controls';
import { useRecordScope } from '@crm/features/records/record-scope';

const CHAT_OBJECTS = new Set(['leads', 'contacts', 'accounts', 'opportunities', 'quotes']);
export const hasWhatsAppChat = (object: string) => CHAT_OBJECTS.has(object);

const time = (s: string) =>
  new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }).format(new Date(s));

function Ticks({ m }: { m: WaMessage }) {
  if (m.direction === 'in') return null;
  if (m.status === 'failed') return <TriangleAlert className="size-3.5 text-danger" aria-label="Failed" />;
  if (m.status === 'read') return <CheckCheck className="size-3.5 text-sky-500" aria-label="Read" />;
  if (m.status === 'delivered') return <CheckCheck className="size-3.5" aria-label="Delivered" />;
  if (m.status === 'sent') return <Check className="size-3.5" aria-label="Sent" />;
  return <Clock className="size-3.5" aria-label="Sending" />;
}

function errorText(e: unknown) {
  if (isApiError(e)) {
    const fe = (e as { fieldErrors?: Record<string, string> }).fieldErrors;
    return (fe && Object.values(fe)[0]) || e.message;
  }
  return 'Couldn’t send it.';
}

/** WhatsApp chat with the person on this record (D-186): replies arrive here on their own. */
export function WhatsAppChatCard({ object, id, recordTitle }: { object: string; id: string; recordTitle?: string }) {
  const scope = useRecordScope();
  const code = scope.prefix.startsWith('/w/') ? decodeURIComponent(scope.prefix.slice(3)) : '';
  const settingsHref = `${scope.routeBase}/settings/whatsapp`;
  const qc = useQueryClient();
  const key = ['wa-chat', code, object, id];
  const chat = useQuery({ queryKey: key, queryFn: () => waApi(code).chat(object, id), enabled: Boolean(code), refetchInterval: 4000 });
  const [text, setText] = useState('');
  const [template, setTemplate] = useState('');
  const [params, setParams] = useState<string[]>([]);
  const [quoteId, setQuoteId] = useState('');
  const bottom = useRef<HTMLDivElement>(null);
  const filter = useMemo(() => {
    const field = object === 'quotes' ? '' : object === 'accounts' ? 'accountId' : object === 'contacts' ? 'contactId' : object === 'opportunities' ? 'opportunityId' : '';
    return field ? JSON.stringify({ op: 'and', filters: [{ field, op: 'eq', value: id }] }) : '';
  }, [object, id]);
  const quotes = useQuery({
    queryKey: ['wa-quotes', code, object, id],
    enabled: Boolean(code) && object !== 'quotes' && Boolean(chat.data?.connected) && scope.can('quotes', 'read'),
    queryFn: () => api<{ data: Array<{ id: string; code: string; title: string }> }>(`/w/${encodeURIComponent(code)}/crm/quotes?limit=20${filter ? `&filter=${encodeURIComponent(filter)}` : ''}`)
  });
  const [productId, setProductId] = useState('');
  const products = useQuery({
    queryKey: ['wa-products', code],
    enabled: Boolean(code) && Boolean(chat.data?.connected) && scope.can('catalog_items', 'read'),
    queryFn: () => api<{ data: Array<{ id: string; code: string; title: string }> }>(`/w/${encodeURIComponent(code)}/crm/catalog_items?limit=50`)
  });
  const send = useMutation({
    mutationFn: (body: Parameters<ReturnType<typeof waApi>['send']>[2]) => waApi(code).send(object, id, body),
    onSuccess: () => {
      setText('');
      setQuoteId('');
      setProductId('');
      void qc.invalidateQueries({ queryKey: key });
    },
    onError: (e) => {
      toast.error(errorText(e));
      void qc.invalidateQueries({ queryKey: key });
    }
  });
  const count = chat.data?.messages.length ?? 0;
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: 'nearest' });
  }, [count]);
  if (!code || !hasWhatsAppChat(object)) return null;
  const d = chat.data;
  const tpl = d?.account?.templates.find((x) => `${x.name}|${x.language}` === template);

  return (
    <Card className="overflow-hidden">
      <div className="flex items-center justify-between gap-2 border-b px-4 py-3">
        <p className="flex items-center gap-2 text-sm font-semibold">
          <span className="grid size-7 place-items-center rounded-lg bg-emerald-100 text-emerald-700"><MessageCircle className="size-3.5" aria-hidden /></span>
          WhatsApp
        </p>
        {d?.phone ? <span className="text-xs text-muted-foreground">{d.phone}</span> : null}
      </div>
      {!d ? (
        <p className="p-4 text-sm text-muted-foreground">Loading…</p>
      ) : !d.connected && d.messages.length === 0 ? (
        <div className="space-y-2 p-4 text-sm">
          <p className="text-muted-foreground">Chat with customers on WhatsApp right here: send quotes and see their replies.</p>
          <Button asChild size="sm"><Link to={settingsHref}><Lock /> Unlock WhatsApp chat</Link></Button>
        </div>
      ) : !d.phone ? (
        <p className="p-4 text-sm text-muted-foreground">Add a mobile number to {recordTitle ? `“${recordTitle}”` : 'this record'} to chat on WhatsApp.</p>
      ) : (
        <>
          <div className="crm-scroll max-h-[420px] space-y-2 overflow-y-auto bg-[#efeae2] p-3 dark:bg-muted/40" aria-live="polite">
            {d.messages.length === 0 ? <p className="py-6 text-center text-xs text-muted-foreground">No messages yet. Start with a template below.</p> : null}
            {d.messages.map((m) => (
              <div key={m.id} className={m.direction === 'out' ? 'flex justify-end' : 'flex justify-start'}>
                <div className={`max-w-[85%] rounded-xl px-3 py-2 text-[13px] shadow-sm ${m.direction === 'out' ? 'bg-[#d9fdd3] text-slate-900' : 'bg-white text-slate-900'}`}>
                  {m.hasMedia ? (
                    <a className="mb-1 flex items-center gap-1.5 font-medium text-sky-700 underline" href={waApi(code).mediaUrl(m.id)} target="_blank" rel="noreferrer">
                      {m.kind === 'document' ? <FileText className="size-3.5" /> : <Paperclip className="size-3.5" />} {m.mediaName || m.kind}
                    </a>
                  ) : null}
                  {m.body ? <p className="whitespace-pre-wrap break-words">{m.body}</p> : null}
                  {m.status === 'failed' ? <p className="mt-1 text-[11px] text-red-700">{m.errorText || 'Not delivered'}</p> : null}
                  <p className="mt-1 flex items-center justify-end gap-1 text-[10px] text-slate-500">
                    {m.by && m.direction === 'out' ? <span>{m.by} ·</span> : null}
                    {time(m.at)} <Ticks m={m} />
                  </p>
                </div>
              </div>
            ))}
            <div ref={bottom} />
          </div>
          {d.notOnWhatsApp ? <p className="border-t bg-red-50 px-4 py-2 text-xs text-red-800">This number doesn’t seem to be on WhatsApp.</p> : null}
          {!d.connected ? (
            <div className="border-t p-3 text-sm"><Link className="text-primary underline" to={settingsHref}>Unlock WhatsApp</Link> to send messages.</div>
          ) : (
            <div className="space-y-2 border-t p-3">
              <div className="flex items-end gap-2">
                <Textarea rows={2} value={text} placeholder="Type a message" onChange={(e) => setText(e.target.value)} className="flex-1"
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey && text.trim()) {
                      e.preventDefault();
                      send.mutate({ text });
                    }
                  }} />
                <Button size="sm" aria-label="Send" disabled={!text.trim() || send.isPending} onClick={() => send.mutate({ text })}><Send /></Button>
              </div>
              {scope.can('catalog_items', 'read') ? (
                <div className="flex gap-2">
                  <Select aria-label="Product to send" className="flex-1" value={productId} onChange={(e) => setProductId(e.target.value)}>
                    <option value="">Send product details…</option>
                    {(products.data?.data ?? []).map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
                  </Select>
                  <Button size="sm" variant="outline" disabled={!productId || send.isPending} onClick={() => send.mutate({ productId })}><Package /> Send</Button>
                </div>
              ) : null}
              {object === 'quotes' ? (
                <Button size="sm" variant="outline" disabled={send.isPending} onClick={() => send.mutate({ quoteId: id })}><FileText /> Send this quote</Button>
              ) : scope.can('quotes', 'read') ? (
                <div className="flex gap-2">
                  <Select aria-label="Quote to send" className="flex-1" value={quoteId} onChange={(e) => setQuoteId(e.target.value)}>
                    <option value="">Send a quote…</option>
                    {(quotes.data?.data ?? []).map((q) => <option key={q.id} value={q.id}>{q.code} · {q.title}</option>)}
                  </Select>
                  <Button size="sm" variant="outline" disabled={!quoteId || send.isPending} onClick={() => send.mutate({ quoteId })}><FileText /> Send</Button>
                </div>
              ) : null}
              {d.windowOpen ? (
                <p className="text-[11px] text-muted-foreground">The customer wrote recently, so you can chat and send PDFs freely until {d.windowEndsAt ? time(d.windowEndsAt) : 'the 24 hours end'}.</p>
              ) : d.account?.messageTemplate === 'APPROVED' ? (
                <p className="text-[11px] text-muted-foreground">The customer hasn’t written in the last 24 hours, so WhatsApp delivers this through your approved message template. Quotes go as a note first; the PDF follows when they reply.</p>
              ) : (
                <p className="text-[11px] text-amber-700">Meta is still approving your message template (usually a few minutes). Until then, start the chat with a template below.</p>
              )}
            </div>
          )}
          {d.connected && !d.windowOpen && (d.account?.templates.length ?? 0) > 0 ? (
            <details className="border-t px-3 py-2 text-sm">
              <summary className="cursor-pointer text-xs text-muted-foreground">Start with a template</summary>
              <div className="mt-2 space-y-2">
                  <Select aria-label="Template" value={template} onChange={(e) => {
                    setTemplate(e.target.value);
                    setParams([]);
                  }}>
                    <option value="">Choose a template…</option>
                    {d.account?.templates.map((x) => <option key={`${x.name}|${x.language}`} value={`${x.name}|${x.language}`}>{x.name.replace(/_/g, ' ')} ({x.language})</option>)}
                  </Select>
                  {tpl && tpl.params > 0
                    ? Array.from({ length: tpl.params }).map((_, i) => (
                        <input key={i} className="h-9 w-full rounded-md border border-border bg-background px-2 text-sm" placeholder={`Value ${i + 1}`} value={params[i] ?? ''}
                          onChange={(e) => setParams((p) => Object.assign([...p], { [i]: e.target.value }))} />
                      ))
                    : null}
                <Button size="sm" disabled={!tpl || send.isPending} onClick={() => tpl && send.mutate({ template: tpl.name, language: tpl.language, params })}><Send /> Send template</Button>
              </div>
            </details>
          ) : null}
        </>
      )}
    </Card>
  );
}
