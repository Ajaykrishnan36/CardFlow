import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Check, CheckCheck, Clock, FileText, Lock, MessageCircle, Package, Paperclip, Search, Send, TriangleAlert } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@crm/components/ui/menu';
import { formatMoney } from '@crm/lib/money';
import { productArt } from '@crm/lib/product-art';
import { cn } from '@crm/lib/utils';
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
  const [picking, setPicking] = useState(false);
  const send = useMutation({
    mutationFn: (body: Parameters<ReturnType<typeof waApi>['send']>[2]) => waApi(code).send(object, id, body),
    onSuccess: () => {
      setText('');
      setQuoteId('');
      setPicking(false);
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
                  {m.hasMedia && m.kind === 'image' ? (
                    <a href={waApi(code).mediaUrl(m.id)} target="_blank" rel="noreferrer" className="-mx-1 -mt-0.5 mb-1 block overflow-hidden rounded-lg">
                      <img src={waApi(code).mediaUrl(m.id)} alt={m.mediaName || 'Photo'} loading="lazy" className="max-h-64 w-full object-cover" />
                    </a>
                  ) : m.hasMedia ? (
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
                <Button size="sm" variant="outline" className="w-full justify-start" onClick={() => setPicking(true)}><Package /> Send products with photos…</Button>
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
      {picking ? (
        <ProductPicker code={code} windowOpen={Boolean(d?.windowOpen)} busy={send.isPending} onClose={() => setPicking(false)}
          onSend={(ids) => send.mutate(ids.length === 1 ? { productId: ids[0] } : { productIds: ids })} />
      ) : null}
    </Card>
  );
}

interface PickProduct { id: string; code: string; title: string; values?: Record<string, unknown> }

/**
 * Pick products to send on WhatsApp (D-202): photo cards with name and price, several at once.
 * Inside the 24 hours each goes as its photo with name and price; outside them the list goes now
 * and the photos follow when the customer replies.
 */
function ProductPicker({ code, windowOpen, busy, onClose, onSend }: { code: string; windowOpen: boolean; busy: boolean; onClose: () => void; onSend: (ids: string[]) => void }) {
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const products = useQuery({
    queryKey: ['wa-products', code, q],
    queryFn: () => api<{ data: PickProduct[] }>(`/w/${encodeURIComponent(code)}/crm/catalog_items?limit=60${q ? `&q=${encodeURIComponent(q)}` : ''}`)
  });
  const rows = (products.data?.data ?? []).filter((p) => String(p.values?.status ?? 'active') !== 'inactive');
  const ids = rows.map((p) => p.id);
  const covers = useQuery({
    queryKey: ['covers', `/w/${code}`, 'catalog_items', ids.join(',')],
    enabled: ids.length > 0,
    staleTime: 60_000,
    queryFn: () => api<{ data: Record<string, string>; thumbs?: Record<string, string> }>(`/w/${encodeURIComponent(code)}/mobile/covers?object=catalog_items&ids=${ids.join(',')}`)
  });
  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : p.length >= 10 ? p : [...p, id]));
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="top-[6vh] flex max-h-[88vh] max-w-3xl flex-col p-0">
        <div className="border-b px-5 py-4 pr-12">
          <DialogTitle className="text-base font-semibold">Send products on WhatsApp</DialogTitle>
          <DialogDescription className="mt-0.5 text-[13px] text-muted-foreground">
            {windowOpen
              ? 'Pick up to 10. Each goes as its photo with the name and price — WhatsApp shows them together as an album.'
              : 'Pick up to 10. The customer hasn’t written in 24 hours, so the names and prices go now through your template; the photos are sent the moment they reply.'}
          </DialogDescription>
          <div className="relative mt-3">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search products" aria-label="Search products"
              className="h-9 w-full rounded-md border border-border bg-background pl-8 pr-3 text-sm" />
          </div>
        </div>
        <div className="crm-scroll min-h-0 flex-1 overflow-y-auto p-4">
          {products.isLoading ? <p className="py-8 text-center text-sm text-muted-foreground">Loading products…</p> : rows.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">No products{q ? ` match “${q}”` : ' yet'}.</p>
          ) : (
            <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              {rows.map((p) => {
                const on = picked.includes(p.id);
                const img = covers.data?.thumbs?.[p.id];
                const price = Number(p.values?.unitPrice ?? 0);
                return (
                  <li key={p.id}>
                    <button type="button" onClick={() => toggle(p.id)} aria-pressed={on}
                      className={cn('group relative block w-full overflow-hidden rounded-xl border bg-card text-left transition-shadow hover:shadow-md', on && 'ring-2 ring-primary')}>
                      <div className="aspect-[4/3] bg-muted">
                        <img src={img || productArt({ name: p.title, category: String(p.values?.category ?? ''), label: false })} alt="" loading="lazy" className="size-full object-cover" />
                      </div>
                      <span className={cn('absolute right-2 top-2 grid size-6 place-items-center rounded-full border-2 border-white shadow', on ? 'bg-primary text-primary-foreground' : 'bg-black/25')}>
                        {on ? <Check className="size-3.5" /> : null}
                      </span>
                      {!img && covers.data ? <span className="absolute left-2 top-2 rounded bg-black/55 px-1.5 py-0.5 text-[10px] text-white">No photo · goes as text</span> : null}
                      <div className="p-2.5">
                        <p className="line-clamp-2 min-h-[2.25rem] text-[13px] font-semibold leading-[1.125rem]">{p.title}</p>
                        <p className="mt-1 text-[14px] font-bold tabular-nums">{price > 0 ? formatMoney(price) : <span className="text-xs font-normal text-muted-foreground">No price</span>}</p>
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
        <div className="flex items-center justify-between gap-3 border-t px-5 py-3">
          <p className="text-[13px] text-muted-foreground">{picked.length ? `${picked.length} selected${picked.length >= 10 ? ' (the most at once)' : ''}` : 'Tap products to select them'}</p>
          <div className="flex gap-2">
            <Button variant="ghost" size="sm" onClick={onClose}>Cancel</Button>
            <Button size="sm" disabled={!picked.length || busy} loading={busy} onClick={() => onSend(picked)}><Send /> Send {picked.length || ''} {picked.length === 1 ? 'product' : 'products'}</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
