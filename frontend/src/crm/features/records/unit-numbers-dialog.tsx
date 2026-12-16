import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Bike, Smartphone } from 'lucide-react';
import { setUnitNumbersAsker, type UnitNumbersRequest } from '@crm/api/client';
import { Button } from '@crm/components/ui/button';
import { Alert } from '@crm/components/ui/card';
import { Field } from '@crm/components/ui/field';
import { Input } from '@crm/components/ui/input';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@crm/components/ui/menu';

type Answer = Record<string, string>;

/** A date `days` after an ISO day. */
function plusDays(day: string, days: number): string {
  const d = new Date(`${day}T00:00:00`);
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * The numbers a sale needs before its invoice is billed (D-205), asked in one popup on the
 * desktop and the phone alike: each vehicle's chassis and engine number and when its RC is
 * expected, or each phone's two IMEI numbers. Mounted once; the API client opens it when
 * the server asks and resends the request with the answers.
 */
export function UnitNumbersHost() {
  const [req, setReq] = useState<UnitNumbersRequest | null>(null);
  const [values, setValues] = useState<Answer[]>([]);
  const resolver = useRef<((v: Answer[] | null) => void) | null>(null);

  useEffect(() => {
    setUnitNumbersAsker(
      (r) =>
        new Promise((resolve) => {
          resolver.current = resolve;
          setValues(
            r.units.map((u, i) => {
              const prev = r.previous?.find((p) => p.key === u.key) ?? r.previous?.[i];
              const base: Answer = { key: u.key, ...(u.prefill ?? {}) };
              if (u.kind === 'vehicle' && !base.rcDueDate) base.rcDueDate = plusDays(r.today, 30);
              return { ...base, ...(prev ?? {}), key: u.key };
            })
          );
          setReq(r);
        })
    );
    return () => setUnitNumbersAsker(null);
  }, []);

  const finish = (v: Answer[] | null) => {
    resolver.current?.(v);
    resolver.current = null;
    setReq(null);
  };

  if (!req) return null;
  const vehicle = req.kind === 'vehicle';
  const Icon = vehicle ? Bike : Smartphone;
  const set = (i: number, k: string, v: string) => setValues((all) => all.map((a, j) => (j === i ? { ...a, [k]: v } : a)));
  const err = (u: string, f: string) => req.errors?.[`${u}.${f}`];
  const hasErrors = Object.keys(req.errors ?? {}).length > 0;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    finish(values);
  };

  return (
    <Dialog open onOpenChange={(o) => !o && finish(null)}>
      <DialogContent className="max-h-[84vh] overflow-y-auto sm:max-w-xl">
        <div className="flex items-start gap-3">
          <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-primary-soft text-primary">
            <Icon className="size-5" aria-hidden />
          </span>
          <div className="min-w-0">
            <DialogTitle>{req.title}</DialogTitle>
            <DialogDescription>
              {req.message}
              {req.invoice ? <span className="text-muted-foreground"> · {req.invoice}</span> : null}
            </DialogDescription>
          </div>
        </div>
        {hasErrors ? (
          <Alert tone="danger" className="mt-4">
            Check the highlighted numbers.
          </Alert>
        ) : null}
        <form className="mt-4 space-y-4" onSubmit={submit} noValidate>
          {req.units.map((u, i) => (
            <fieldset key={u.key} className="space-y-3 rounded-xl border bg-card p-4">
              <legend className="px-1 text-sm font-semibold">
                {u.item}
                {req.units.length > 1 ? <span className="font-normal text-muted-foreground"> · {i + 1} of {req.units.length}</span> : null}
              </legend>
              {vehicle ? (
                <>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Field label="Chassis number (VIN) *" error={err(u.key, 'chassis')}>
                      <Input
                        value={values[i]?.chassis ?? ''}
                        onChange={(e) => set(i, 'chassis', e.target.value.toUpperCase())}
                        autoCapitalize="characters"
                        autoComplete="off"
                        placeholder="MBLHAW123P9A12345"
                        autoFocus={i === 0}
                        invalid={Boolean(err(u.key, 'chassis'))}
                      />
                    </Field>
                    <Field label="Engine number *" error={err(u.key, 'engine')}>
                      <Input
                        value={values[i]?.engine ?? ''}
                        onChange={(e) => set(i, 'engine', e.target.value.toUpperCase())}
                        autoCapitalize="characters"
                        autoComplete="off"
                        placeholder="HA11EJP9A12345"
                        invalid={Boolean(err(u.key, 'engine'))}
                      />
                    </Field>
                  </div>
                  <Field
                    label="RC (Registration Certificate) expected on *"
                    hint="A task for this day goes to you; the vehicle shows “RC pending” until its number is entered."
                    error={err(u.key, 'rcDueDate')}
                  >
                    <Input
                      type="date"
                      min={req.today}
                      value={values[i]?.rcDueDate ?? ''}
                      onChange={(e) => set(i, 'rcDueDate', e.target.value)}
                      invalid={Boolean(err(u.key, 'rcDueDate'))}
                    />
                  </Field>
                </>
              ) : (
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label="IMEI number 1 *" hint="Dial *#06# on the phone." error={err(u.key, 'imei1')}>
                    <Input
                      value={values[i]?.imei1 ?? ''}
                      onChange={(e) => set(i, 'imei1', e.target.value.replace(/\D/g, '').slice(0, 15))}
                      inputMode="numeric"
                      autoComplete="off"
                      placeholder="15 digits"
                      autoFocus={i === 0}
                      invalid={Boolean(err(u.key, 'imei1'))}
                    />
                  </Field>
                  <Field label="IMEI number 2 *" error={err(u.key, 'imei2')}>
                    <Input
                      value={values[i]?.imei2 ?? ''}
                      onChange={(e) => set(i, 'imei2', e.target.value.replace(/\D/g, '').slice(0, 15))}
                      inputMode="numeric"
                      autoComplete="off"
                      placeholder="15 digits"
                      invalid={Boolean(err(u.key, 'imei2'))}
                    />
                  </Field>
                </div>
              )}
            </fieldset>
          ))}
          <div className="flex flex-col-reverse gap-2 pt-1 sm:flex-row sm:justify-end">
            <Button type="button" variant="outline" onClick={() => finish(null)}>
              Not now
            </Button>
            <Button type="submit">Save and bill</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
