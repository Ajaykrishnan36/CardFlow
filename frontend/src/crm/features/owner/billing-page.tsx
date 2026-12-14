import { useEffect, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { CreditCard, FileCheck2 } from "lucide-react";
import { ownerFilesApi } from "@crm/api/endpoints";
import { bytes } from "@crm/features/billing/storage-page";
import {
  ownerBillingApi,
  type BillingPeriod,
  type OwnerBilling,
} from "@crm/api/endpoints";
import { isApiError } from "@crm/api/client";
import { Alert, Badge, Card, CardHeader } from "@crm/components/ui/card";
import { Button } from "@crm/components/ui/button";
import { Field } from "@crm/components/ui/field";
import { Input } from "@crm/components/ui/input";
import { Switch } from "@crm/components/ui/form-controls";
import { Skeleton } from "@crm/components/ui/spinner";
import { PageContainer, PageHeader } from "@crm/components/page";
import { EmptyState, ErrorState } from "@crm/components/states";
import { useDocumentTitle } from "@crm/features/auth/login-pages";
import { relativeTime } from "@crm/lib/utils";
import { rupees } from "@crm/lib/razorpay";

const periodLabel: Record<BillingPeriod, string> = {
  "1m": "1 month",
  "3m": "3 months",
  "6m": "6 months",
  "12m": "12 months",
};

/** /crm/owner/billing — prices per member and every payment (D-164). */
export function OwnerBillingPage() {
  useDocumentTitle("Billing");
  const q = useQuery({
    queryKey: ["platform", "billing"],
    queryFn: ownerBillingApi.get,
  });
  return (
    <PageContainer wide>
      <PageHeader
        title="Billing"
        description="Every person in a customer's business is paid for with Razorpay, for 1, 3, 6 or 12 months. Set the price per person here."
      />
      {q.isError ? (
        <Card>
          <ErrorState
            title="Couldn't load billing"
            message={isApiError(q.error) ? q.error.message : undefined}
            onRetry={() => void q.refetch()}
          />
        </Card>
      ) : !q.data ? (
        <Skeleton className="h-80" />
      ) : (
        <div className="space-y-5">
          <Settings data={q.data} />
          <StorageSettings data={q.data} />
          <FileCheck />
          <Payments data={q.data} />
        </div>
      )}
    </PageContainer>
  );
}

function Settings({ data }: { data: OwnerBilling }) {
  const qc = useQueryClient();
  const [enabled, setEnabled] = useState(data.enabled);
  const [prices, setPrices] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  useEffect(() => {
    setEnabled(data.enabled);
    setPrices(
      Object.fromEntries(data.prices.map((p) => [p.key, String(p.price)])),
    );
  }, [data]);
  const save = useMutation({
    mutationFn: () =>
      ownerBillingApi.save({
        enabled,
        prices: Object.fromEntries(
          data.prices.map((p) => [p.key, Number(prices[p.key])]),
        ) as Record<BillingPeriod, number>,
      }),
    onSuccess: (next) => {
      qc.setQueryData(["platform", "billing"], next);
      setErrors({});
      toast.success("Billing saved");
    },
    onError: (e) => {
      if (isApiError(e)) setErrors(e.fieldErrors);
      toast.error(isApiError(e) ? e.message : "Could not save.");
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate();
  };
  return (
    <Card>
      <CardHeader
        title="Prices and charging"
        actions={
          data.ready ? (
            <Badge tone={data.testMode ? "warning" : "success"}>
              {data.testMode ? "Razorpay test mode" : "Razorpay live"}
            </Badge>
          ) : (
            <Badge tone="danger">Razorpay not set up</Badge>
          )
        }
      />
      <form onSubmit={submit} className="space-y-4 px-4 pb-4">
        {!data.ready ? (
          <Alert tone="warning">
            Set RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET on the server. Until
            then nobody is charged or locked.
          </Alert>
        ) : !data.webhookReady ? (
          <Alert tone="info">
            Optional: add a Razorpay webhook to
            /api/crm/v1/public/billing/razorpay with RAZORPAY_WEBHOOK_SECRET, so
            a payment still counts if the person closes the page before it
            confirms.
          </Alert>
        ) : null}
        <Switch
          checked={enabled}
          onCheckedChange={setEnabled}
          label="Charge members"
          description="Off: nobody is locked and nothing is asked for. On: people who aren't paid for see the payment screen."
        />
        <div className="grid gap-3 sm:grid-cols-4">
          {data.prices.map((p) => (
            <Field
              key={p.key}
              label={`${periodLabel[p.key]} (₹ per person)`}
              error={errors[`prices.${p.key}`]}
            >
              <Input
                inputMode="numeric"
                value={prices[p.key] ?? ""}
                onChange={(e) =>
                  setPrices({
                    ...prices,
                    [p.key]: e.target.value.replace(/\D/g, ""),
                  })
                }
              />
            </Field>
          ))}
        </div>
        <div className="flex justify-end">
          <Button type="submit" loading={save.isPending}>
            Save
          </Button>
        </div>
      </form>
    </Card>
  );
}

function Payments({ data }: { data: OwnerBilling }) {
  const paid = data.orders.filter((o) => o.status === "paid");
  return (
    <Card className="overflow-hidden">
      <CardHeader
        title="Payments"
        description={`${paid.length} paid · ${rupees(data.collectedPaise / 100)} collected`}
      />
      {data.orders.length === 0 ? (
        <EmptyState
          icon={CreditCard}
          title="No payments yet"
          body="Payments show here as businesses pay for their people."
        />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-[13px]">
            <thead className="border-y bg-muted/40 text-left text-xs text-muted-foreground">
              <tr>
                <th className="px-4 py-2.5 font-medium">Business</th>
                <th className="px-4 py-2.5 font-medium">Paid by</th>
                <th className="px-4 py-2.5 font-medium">For</th>
                <th className="px-4 py-2.5 text-right font-medium">Amount</th>
                <th className="px-4 py-2.5 font-medium">Status</th>
                <th className="px-4 py-2.5 font-medium">Razorpay</th>
                <th className="px-4 py-2.5 text-right font-medium">When</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {data.orders.map((o) => (
                <tr key={o.id}>
                  <td className="px-4 py-2.5 font-medium">{o.business}</td>
                  <td className="px-4 py-2.5">{o.paidBy || "—"}</td>
                  <td className="px-4 py-2.5">
                    {o.kind === "storage"
                      ? `${o.storagePlan ? (data.storagePlans.find((p) => p.key === o.storagePlan)?.label ?? o.storagePlan) : ""} storage · ${periodLabel[o.period] ?? o.period}`
                      : `${o.members} ${o.members === 1 ? "person" : "people"} · ${periodLabel[o.period]}`}
                  </td>
                  <td className="px-4 py-2.5 text-right tabular-nums">
                    {rupees(o.amountPaise / 100)}
                  </td>
                  <td className="px-4 py-2.5">
                    <Badge
                      tone={
                        o.status === "paid"
                          ? "success"
                          : o.status === "failed"
                            ? "danger"
                            : "neutral"
                      }
                    >
                      {o.status === "paid"
                        ? "Paid"
                        : o.status === "failed"
                          ? "Failed"
                          : "Not completed"}
                    </Badge>
                  </td>
                  <td className="px-4 py-2.5 font-mono text-xs text-muted-foreground">
                    {o.method && o.method !== "razorpay" ? (
                      <span className="mr-1.5 rounded bg-muted px-1.5 py-0.5 font-sans font-medium text-foreground">
                        Offline · {({ upi: "UPI", cash: "Cash", bank: "Bank", cheque: "Cheque" } as Record<string, string>)[o.method] ?? o.method}
                      </span>
                    ) : null}
                    {o.method && o.method !== "razorpay" ? o.reference || "" : o.paymentId || o.orderId}
                  </td>
                  <td className="px-4 py-2.5 text-right text-muted-foreground">
                    {relativeTime(o.paidAt ?? o.createdAt)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

/** File storage (D-198): the free space every business gets, the yearly price per extra GB,
 * and storage paid in hand (or given free) for one business. */
function StorageSettings({ data }: { data: OwnerBilling }) {
  const qc = useQueryClient();
  const [freeMB, setFreeMB] = useState(String(data.freeStorageMB));
  const priceMap = () => Object.fromEntries(data.storagePlans.map((p) => [p.key, String(p.price)]));
  const [planPrices, setPlanPrices] = useState<Record<string, string>>(priceMap);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [grant, setGrant] = useState({ code: "", plan: data.storagePlans[0]?.key ?? "500mb", method: "cash" as "cash" | "upi" | "bank" | "cheque" | "free", amount: "", reference: "" });
  useEffect(() => {
    setFreeMB(String(data.freeStorageMB));
    setPlanPrices(priceMap());
  }, [data]);
  const save = useMutation({
    mutationFn: () =>
      ownerBillingApi.save({
        enabled: data.enabled,
        prices: Object.fromEntries(data.prices.map((p) => [p.key, p.price])) as Record<BillingPeriod, number>,
        freeStorageMB: Number(freeMB),
        storagePrices: Object.fromEntries(Object.entries(planPrices).map(([k, v]) => [k, Number(v)])),
      }),
    onSuccess: (next) => {
      qc.setQueryData(["platform", "billing"], next);
      setErrors({});
      toast.success("Storage settings saved");
    },
    onError: (e) => {
      if (isApiError(e)) setErrors(e.fieldErrors);
      toast.error(isApiError(e) ? e.message : "Could not save.");
    },
  });
  const give = useMutation({
    mutationFn: () =>
      ownerBillingApi.grantStorage({
        code: grant.code.trim(),
        plan: grant.plan,
        method: grant.method,
        amount: grant.amount ? Number(grant.amount) : undefined,
        reference: grant.reference || undefined,
      }),
    onSuccess: () => {
      toast.success(`${data.storagePlans.find((p) => p.key === grant.plan)?.label} plan added to ${grant.code}`);
      setGrant({ ...grant, code: "", amount: "", reference: "" });
      void qc.invalidateQueries({ queryKey: ["platform", "billing"] });
    },
    onError: (e) => toast.error(isApiError(e) ? Object.values(e.fieldErrors)[0] ?? e.message : "Could not add storage."),
  });
  return (
    <Card>
      <CardHeader title="File storage" description="Every business gets free space. For more, a business buys a yearly plan in Settings → Storage." />
      <div className="grid gap-5 px-4 pb-4 lg:grid-cols-2">
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <Field label="Free storage per business (MB)" error={errors.freeStorageMB}>
            <Input inputMode="numeric" value={freeMB} onChange={(e) => setFreeMB(e.target.value.replace(/\D/g, ""))} />
          </Field>
          <div className="grid gap-3 sm:grid-cols-3">
            {data.storagePlans.map((p) => (
              <Field key={p.key} label={`${p.label} plan (₹ a year)`} error={errors[`storagePrices.${p.key}`]}>
                <Input inputMode="numeric" value={planPrices[p.key] ?? ""} onChange={(e) => setPlanPrices({ ...planPrices, [p.key]: e.target.value.replace(/\D/g, "") })} />
              </Field>
            ))}
          </div>
          <div className="flex justify-end">
            <Button type="submit" loading={save.isPending}>
              Save storage
            </Button>
          </div>
        </form>
        <form
          className="space-y-3 rounded-lg border p-3"
          onSubmit={(e) => {
            e.preventDefault();
            give.mutate();
          }}
        >
          <p className="text-sm font-semibold">Add storage paid in hand</p>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Business code">
              <Input value={grant.code} onChange={(e) => setGrant({ ...grant, code: e.target.value })} placeholder="e.g. 1412265…" />
            </Field>
            <Field label="Plan (1 year)">
              <select
                className="h-9 w-full rounded-md border bg-background px-2 text-sm"
                value={grant.plan}
                onChange={(e) => setGrant({ ...grant, plan: e.target.value })}
              >
                {data.storagePlans.map((p) => (
                  <option key={p.key} value={p.key}>
                    {p.label} · {rupees(p.price)}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="How paid">
              <select
                className="h-9 w-full rounded-md border bg-background px-2 text-sm"
                value={grant.method}
                onChange={(e) => setGrant({ ...grant, method: e.target.value as typeof grant.method })}
              >
                <option value="cash">Cash</option>
                <option value="upi">UPI</option>
                <option value="bank">Bank transfer</option>
                <option value="cheque">Cheque</option>
                <option value="free">Free (no payment)</option>
              </select>
            </Field>
          </div>
          {grant.method !== "free" ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Amount received (₹)" hint={`Blank: ${rupees(data.storagePlans.find((p) => p.key === grant.plan)?.price ?? 0)}`}>
                <Input inputMode="numeric" value={grant.amount} onChange={(e) => setGrant({ ...grant, amount: e.target.value.replace(/\D/g, "") })} />
              </Field>
              <Field label="Reference (optional)">
                <Input value={grant.reference} onChange={(e) => setGrant({ ...grant, reference: e.target.value })} />
              </Field>
            </div>
          ) : null}
          <div className="flex justify-end">
            <Button type="submit" variant="outline" loading={give.isPending} disabled={!grant.code.trim()}>
              Add {data.storagePlans.find((p) => p.key === grant.plan)?.label} plan
            </Button>
          </div>
        </form>
      </div>
    </Card>
  );
}

/** Every business's files (D-199): older files caught up (category, thumbnail, cover), and
 * — on "Check every file" — each one read back to prove its link works. */
function FileCheck() {
  const [verify, setVerify] = useState(false);
  const q = useQuery({ queryKey: ["platform", "files", "health", verify], queryFn: () => ownerFilesApi.health(verify) });
  const d = q.data ? { ...q.data, unreadable: q.data.unreadable ?? [], businesses: q.data.businesses ?? [], sample: q.data.sample ?? [] } : undefined;
  const left = d ? d.withoutCategory + d.photosWithoutThumb + d.productsWithoutCover : 0;
  const bad = d ? d.missingBytes + d.unreadable.length : 0;
  return (
    <Card>
      <CardHeader
        title="Files check"
        description="Every uploaded photo, PDF and document in every business, and whether its live links work."
        actions={
          <Button variant="outline" size="sm" loading={q.isFetching && verify} onClick={() => (verify ? void q.refetch() : setVerify(true))}>
            <FileCheck2 /> Check every file
          </Button>
        }
      />
      <div className="space-y-3 px-4 pb-4 text-sm">
        {q.isPending ? (
          <Skeleton className="h-20" />
        ) : q.isError || !d ? (
          <Alert tone="danger">Couldn't load the files check.</Alert>
        ) : (
          <>
            <div className="grid gap-2 sm:grid-cols-4">
              <Stat label="Files" value={`${d.files}`} sub={bytes(d.bytes)} />
              <Stat label="Kept in" value={d.inBucket ? `${d.inDatabase} DB · ${d.inBucket} bucket` : "Database"} sub={`${d.businesses.length} businesses`} />
              <Stat label="Older files to catch up" value={`${left}`} sub={left ? "done automatically at the next start" : "all up to date"} tone={left ? "warning" : "success"} />
              <Stat label="Broken files" value={`${bad}`} sub={verify ? `${d.verified} files opened and checked` : "press Check every file"} tone={bad ? "danger" : "success"} />
            </div>
            {d.unreadable.length ? (
              <Alert tone="danger">
                These files can't be read: {d.unreadable.slice(0, 20).join("; ")}
                {d.unreadable.length > 20 ? ` and ${d.unreadable.length - 20} more` : ""}
              </Alert>
            ) : null}
            {d.sample.length ? (
              <div>
                <p className="mb-1 text-xs font-medium text-muted-foreground">Oldest files — open to check their links</p>
                <ul className="divide-y rounded-lg border">
                  {d.sample.map((s) => (
                    <li key={s.previewUrl} className="flex flex-wrap items-center gap-2 px-3 py-2">
                      <span className="min-w-0 flex-1 truncate">{s.name} <span className="text-muted-foreground">· {s.business}</span></span>
                      <a className="text-primary hover:underline" href={s.previewUrl} target="_blank" rel="noreferrer">Preview</a>
                      <a className="text-primary hover:underline" href={s.downloadUrl}>Download</a>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </>
        )}
      </div>
    </Card>
  );
}

function Stat({ label, value, sub, tone }: { label: string; value: string; sub: string; tone?: "success" | "warning" | "danger" }) {
  const color = tone === "danger" ? "text-danger" : tone === "warning" ? "text-warning" : tone === "success" ? "text-success" : "";
  return (
    <div className="rounded-lg border px-3 py-2">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className={`text-lg font-semibold ${color}`}>{value}</p>
      <p className="text-xs text-muted-foreground">{sub}</p>
    </div>
  );
}
