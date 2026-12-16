import React, { useCallback, useEffect, useState } from 'react';
import { View, Text, ScrollView, RefreshControl, TouchableOpacity, StyleSheet, Linking } from 'react-native';
import { Package, BookOpen, BookMarked, UserPlus, Plus, FileText, CalendarDays, Share2, Phone, Wrench, ShoppingBag, LifeBuoy, CalendarClock, Gavel } from 'lucide-react';
import { colors, spacing, radii } from '../../../theme';
import { useAuth } from '../../../context/AuthContext';
import { useCrm } from '../../../context/CrmContext';
import { crmApi, errorText } from '../../../services/crmApi';
import { GettingStartedCard } from '../GettingStarted';
import { MyTodayCard } from '../WorkCards';
import { Loading, ErrorBox, money, StatusPill, guessTone, humanize } from '../ui';
import { approvalValue } from '../ApprovalsScreen';
import { useMobileLayouts } from '../ui';
import { isHidden } from '../../../navigation/layout-items';
import {
  short, delta, SectionHead, Chips, HeroCard, KpiTile, TileGrid, Funnel, TeamRow, ProgressRow, TargetRing, QuickRow, ActionRow, TripleStat, BigCounts,
  TargetSheet, homeStyles as hs
} from './cards';

const PERIODS = [['today', 'Today'], ['month', 'This month'], ['last_month', 'Last month'], ['year', 'Year']];

function greeting() {
  const h = new Date().getHours();
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

/** The words of this business for the Home: what it sells and what a sale is called. */
export function homeWords(context) {
  const t = context?.workspace?.trade || {};
  const bike = ['bike', 'scooter', 'motorcycle'].includes(t.businessTypeKey);
  switch (t.industryKey) {
    case 'automotive': return { sold: bike ? 'bikes sold' : 'vehicles sold', soldTitle: bike ? 'Bikes sold' : 'Vehicles sold', unit: bike ? 'bikes' : 'vehicles', product: bike ? 'bike' : 'vehicle' };
    case 'insurance': return { sold: 'policies won', soldTitle: 'Policies won', unit: 'policies', product: 'plan' };
    case 'legal': return { sold: 'matters won', soldTitle: 'Matters won', unit: 'matters', product: 'service' };
    case 'real_estate': return { sold: 'units sold', soldTitle: 'Units sold', unit: 'units', product: 'unit' };
    case 'education': return { sold: 'admissions', soldTitle: 'Admissions', unit: 'admissions', product: 'course' };
    case 'healthcare': return { sold: 'packages sold', soldTitle: 'Packages sold', unit: 'packages', product: 'service' };
    default: return { sold: 'deals won', soldTitle: 'Deals won', unit: 'deals', product: 'product' };
  }
}

/** The Home's data for a period, reloaded on pull-to-refresh. */
function usePulse(range, refreshKey) {
  const { activeCode } = useCrm();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    if (!activeCode) return;
    try {
      const r = await crmApi.pulse(activeCode, { range });
      setData(r);
      setError('');
    } catch (e) {
      setError(errorText(e));
    }
  }, [activeCode, range]);
  useEffect(() => {
    setData(null);
    load();
  }, [load, refreshKey]);
  return { data, error, reload: load };
}

/** The scrolling frame of every Home: pull to refresh, greeting. */
function Frame({ title, subtitle, refreshing, onRefresh, children }) {
  return (
    <ScrollView style={hs.screen} contentContainerStyle={hs.content} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.primary} />}>
      <Text style={hs.hello}>{title}</Text>
      {subtitle ? <Text style={hs.helloSub}>{subtitle}</Text> : null}
      {children}
    </ScrollView>
  );
}

function useRefresh(reload) {
  const [refreshing, setRefreshing] = useState(false);
  const [key, setKey] = useState(0);
  const onRefresh = async () => {
    setRefreshing(true);
    setKey((k) => k + 1);
    await reload();
    setRefreshing(false);
  };
  return { refreshing, onRefresh, key };
}

/** Approve in one tap from Home; the list reloads after. */
function ApprovalRows({ items, onOpenRecord, onDone }) {
  const { activeCode, currency } = useCrm();
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState('');
  const approve = async (a) => {
    setBusy(a.id);
    try {
      await crmApi.decideApproval(activeCode, a.id, 'approved');
      setMsg(`Approved ${a.record}`);
      onDone();
    } catch (e) {
      setMsg(errorText(e));
    } finally {
      setBusy('');
    }
  };
  return (
    <>
      {msg ? <Text style={styles.msg}>{msg}</Text> : null}
      {items.map((a) => (
        <ActionRow key={a.id} title={`${humanize(a.kind)} · ${a.record}`} subtitle={`${approvalValue(a, currency)}${a.requestedBy ? ` · ${a.requestedBy}` : ''}`}
          action="Approve" icon="check" busy={busy === a.id} onPress={() => onOpenRecord(a.object, a.recordId)} onAction={() => approve(a)} />
      ))}
    </>
  );
}

/** Today's hearings / appointments / meetings (industry card). */
function Agenda({ items, industry, onOpenRecord, onOpenList }) {
  if (!items?.length) return null;
  const title = industry === 'legal' ? "Today's hearings" : industry === 'healthcare' ? "Today's appointments" : 'Today';
  return (
    <>
      <SectionHead title={`${title} · ${items.length}`} action="All" onAction={() => onOpenList(items[0].object)} />
      {items.slice(0, 6).map((x) => {
        const t = x.when ? new Date(x.when).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' }) : '';
        return (
          <TouchableOpacity key={x.object + x.id} style={styles.agenda} onPress={() => onOpenRecord(x.object, x.id)}>
            <Text style={styles.agendaTime}>{t}</Text>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={styles.agendaTitle} numberOfLines={1}>{x.title}</Text>
              {x.subtitle ? <Text style={styles.agendaSub} numberOfLines={1}>{x.subtitle}</Text> : null}
            </View>
            {x.object === 'court_hearings' ? <Gavel size={15} color={colors.textMuted} /> : <CalendarClock size={15} color={colors.textMuted} />}
          </TouchableOpacity>
        );
      })}
    </>
  );
}

// ---------------- Owner ----------------

/** Vehicles sold whose RC number isn't in yet (D-205); tapping one opens the vehicle. */
function RcPendingCard({ code, onOpenRecord, onOpenList, refreshKey }) {
  const [data, setData] = useState(null);
  useEffect(() => {
    let live = true;
    if (code) crmApi.rcPending(code).then((r) => live && setData(r)).catch(() => {});
    return () => {
      live = false;
    };
  }, [code, refreshKey]);
  if (!data || !data.count) return null;
  const fmt = (d) => {
    if (!d) return 'no date';
    const t = new Date(`${d}T00:00:00`);
    return Number.isNaN(t.getTime()) ? d : t.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
  };
  return (
    <>
      <SectionHead title={`RC pending · ${data.count}${data.overdue ? ` · ${data.overdue} late` : ''}`} action="All" onAction={() => onOpenList('vehicle_registrations')} />
      {data.items.slice(0, 4).map((r) => (
        <ActionRow
          key={r.registrationId}
          title={r.vehicle}
          subtitle={[r.customer, r.owner ? `With ${r.owner}` : ''].filter(Boolean).join(' · ')}
          action={r.overdue ? `Late · ${fmt(r.dueDate)}` : r.dueDate ? `By ${fmt(r.dueDate)}` : "No date set"}
          actionTone={r.overdue ? 'danger' : 'primary'}
          onPress={() => (r.assetId ? onOpenRecord('assets', r.assetId) : onOpenRecord('vehicle_registrations', r.registrationId))}
        />
      ))}
    </>
  );
}

export function OwnerHome(props) {
  const { onOpenList, onOpenRecord, onOpenWork, onOpenApprovals, onStart, industry } = props;
  const { user } = useAuth();
  const { active, context, activeCode } = useCrm();
  const [range, setRange] = useState('month');
  const { data, error, reload } = usePulse(range);
  const { refreshing, onRefresh, key } = useRefresh(reload);
  const { dashboard: layout } = useMobileLayouts(activeCode);
  const w = homeWords(context);
  const first = (user?.name || '').split(' ')[0];
  const m = data?.metrics || {};
  const vs = data?.period?.vsLabel || '';
  const cur = data?.currency;
  const revenue = m.wonValue || m.income;
  return (
    <Frame title={`${greeting()}${first ? `, ${first}` : ''}`} subtitle={`${active?.roleName || 'Owner'} · ${active?.name || ''}`} refreshing={refreshing} onRefresh={onRefresh}>
      <Chips items={PERIODS} value={range} onChange={setRange} />
      {error ? <ErrorBox message={error} onRetry={reload} /> : !data ? <Loading text="Loading your business…" /> : (
        <>
          {revenue ? (
            <HeroCard
              label={`Revenue · ${data.period.label}`}
              value={short(revenue[0], cur)}
              change={delta(revenue, vs, { percent: true })}
              trend={data.wonTrend}
              foot={[m.wonDeals && `Won ${m.wonDeals[0]} ${w.unit}`, m.income && `Income ${short(m.income[0], cur)}`, m.expenses && `Expenses ${short(m.expenses[0], cur)}`].filter(Boolean).join(' · ')}
              onPress={() => onOpenList('opportunities')}
            />
          ) : null}
          <TileGrid>
            {m.newLeads ? <KpiTile label="New leads" value={m.newLeads[0]} change={delta(m.newLeads, vs)} trend={data.leadTrend} onPress={() => onOpenList('leads')} /> : null}
            {m.wonDeals ? <KpiTile label={w.soldTitle} value={m.wonDeals[0]} change={delta(m.wonDeals, vs)} onPress={() => onOpenList('opportunities')} /> : null}
            {m.quotesSent ? <KpiTile label="Quotes sent" value={m.quotesSent[0]} change={delta(m.quotesSent, vs)} onPress={() => onOpenList('quotes')} /> : null}
            {m.openCases ? (
              <KpiTile label="Open cases" value={m.openCases[0]} note={data.overdueCases ? `${data.overdueCases} overdue` : `${m.newCases ? m.newCases[0] : 0} new`}
                noteTone={data.overdueCases ? 'down' : 'up'} onPress={() => onOpenList('cases')} />
            ) : null}
          </TileGrid>

          {data.funnel?.length > 1 ? (
            <>
              <SectionHead title={`Sales funnel · ${data.period.label}`} />
              <Funnel stages={data.funnel} onOpen={(o) => onOpenList(o)} />
            </>
          ) : null}

          {data.team?.length ? (
            <>
              <SectionHead title={`Team · ${data.period.label}`} action="See all" onAction={onOpenWork} />
              <View style={hs.card}>
                {data.team.slice(0, 5).map((p, i) => <TeamRow key={p.id} m={p} i={i} currency={cur} words={{ sold: 'sold' }} onPress={onOpenWork} />)}
              </View>
            </>
          ) : null}

          {(data.approvals?.count || data.overdue?.count) ? <SectionHead title="Needs you" action={data.approvals?.count ? `All ${data.approvals.count}` : undefined} onAction={onOpenApprovals} /> : null}
          {data.approvals?.items?.length ? <ApprovalRows items={data.approvals.items.slice(0, 3)} onOpenRecord={onOpenRecord} onDone={reload} /> : null}
          {data.overdue?.count ? (
            <ActionRow title={`${data.overdue.count} follow-ups overdue`} subtitle={`Across ${data.overdue.people} ${data.overdue.people === 1 ? 'person' : 'people'} · oldest ${data.overdue.oldestDays} days`}
              action="View" actionTone="danger" onPress={onOpenWork} />
          ) : null}

          {data.stock ? (
            <>
              <SectionHead title="Stock" action={data.stock.object === 'vehicle_stock' ? 'Vehicle stock' : 'Stock'} onAction={() => onOpenList(data.stock.object)} />
              <TripleStat items={[
                { label: 'In stock', value: Math.round(data.stock.inStock || 0), onPress: () => onOpenList(data.stock.object) },
                { label: 'Booked', value: Math.round(data.stock.booked || 0), tone: 'primary', onPress: () => onOpenList(data.stock.object) },
                { label: 'Low stock', value: Math.round(data.stock.low || 0), tone: data.stock.low ? 'danger' : undefined, onPress: () => onOpenList('stock_lots') }
              ]} />
            </>
          ) : null}

          {data.service && data.service.jobs ? (
            <>
              <SectionHead title="Service today" action="Jobs" onAction={() => onOpenList('work_orders')} />
              <ServiceBar s={data.service} onPress={() => onOpenList('work_orders')} />
            </>
          ) : null}

          <RcPendingCard code={activeCode} onOpenRecord={onOpenRecord} onOpenList={onOpenList} refreshKey={key} />

          <Agenda items={data.agenda} industry={industry} onOpenRecord={onOpenRecord} onOpenList={onOpenList} />
          {!isHidden(layout, 'section:start') ? <View style={{ marginTop: spacing.lg }}><GettingStartedCard code={activeCode} onGo={onStart} /></View> : null}
          <MyTodayCard code={activeCode} onOpenRecord={onOpenRecord} refreshKey={key} />
        </>
      )}
    </Frame>
  );
}

function ServiceBar({ s, onPress }) {
  const total = Math.max(1, s.jobs);
  return (
    <TouchableOpacity style={[hs.card, { padding: spacing.md }]} onPress={onPress}>
      <Text style={styles.serviceLine}>{s.jobs} jobs · {s.done} done · {s.inProgress} in bay · {s.waiting} waiting</Text>
      <View style={styles.stack}>
        <View style={{ flex: s.done / total, backgroundColor: colors.success }} />
        <View style={{ flex: s.inProgress / total, backgroundColor: colors.warning }} />
        <View style={{ flex: s.waiting / total, backgroundColor: colors.bgMutedDark || '#ECEEF2' }} />
      </View>
      {s.onLeave?.length ? <Text style={styles.leave}>On leave: {s.onLeave.join(', ')}</Text> : null}
    </TouchableOpacity>
  );
}

// ---------------- Admin ----------------

export function AdminHome(props) {
  const { onOpenList, onOpenRecord, onOpenWork, onOpenApprovals, onOpenPath, onCreate, industry } = props;
  const { user } = useAuth();
  const { active, activeCode, can, has, navigation } = useCrm();
  const { data, error, reload } = usePulse('today');
  const { refreshing, onRefresh, key } = useRefresh(reload);
  const [targetFor, setTargetFor] = useState(null);
  const first = (user?.name || '').split(' ')[0];
  const team = (data?.team || []).filter((p) => p.tasksDue || p.jobsDue || p.leads || p.target || /SALES/i.test(p.roleKey));
  const accessPath = navigation.find((n) => n.key === 'admin')?.path;
  const quick = [
    can('catalog_items', 'create') && { icon: Package, label: '+ Product', onPress: () => onCreate('catalog_items') },
    has('catalog_entries') && { icon: BookOpen, label: 'Catalog', onPress: () => onOpenList('catalog_entries') },
    has('price_books') && { icon: BookMarked, label: 'Price book', onPress: () => onOpenList('price_books') },
    accessPath && { icon: UserPlus, label: '+ User', onPress: () => onOpenPath(accessPath) }
  ].filter(Boolean);
  const month = new Date().toISOString().slice(0, 7);
  return (
    <Frame title={`Hi ${first || 'there'}`} subtitle={`${active?.roleName || 'Admin'} · ${active?.name || ''}`} refreshing={refreshing} onRefresh={onRefresh}>
      {error ? <ErrorBox message={error} onRetry={reload} /> : !data ? <Loading /> : (
        <>
          <BigCounts items={[
            has('leads') && { label: 'Unassigned leads', value: Math.round(data.unassignedLeads || 0), tone: 'warning', onPress: () => onOpenPath(`/crm/w/${encodeURIComponent(activeCode)}/leads?queue=unassigned`) },
            { label: 'Approvals', value: data.approvals?.count || 0, tone: 'navy', onPress: onOpenApprovals },
            { label: 'Overdue', value: data.overdue?.count || 0, tone: 'danger', onPress: onOpenWork }
          ].filter(Boolean)} />

          {quick.length ? (
            <>
              <SectionHead title="Quick setup" />
              <QuickRow items={quick} />
            </>
          ) : null}

          {team.length ? (
            <>
              <SectionHead title="Team progress · today" action="Team work" onAction={onOpenWork} />
              <View style={hs.card}>
                {team.map((p, i) => (
                  <ProgressRow key={p.id} m={p} i={i} onPress={onOpenWork} onTarget={/SALES|EXEC/i.test(p.roleKey) || p.target ? () => setTargetFor(p) : undefined} />
                ))}
              </View>
            </>
          ) : null}

          {data.approvals?.items?.length ? (
            <>
              <SectionHead title="Waiting for approval" action={`All ${data.approvals.count}`} onAction={onOpenApprovals} />
              <ApprovalRows items={data.approvals.items} onOpenRecord={onOpenRecord} onDone={reload} />
            </>
          ) : null}

          <RcPendingCard code={activeCode} onOpenRecord={onOpenRecord} onOpenList={onOpenList} refreshKey={key} />

          <Agenda items={data.agenda} industry={industry} onOpenRecord={onOpenRecord} onOpenList={onOpenList} />
          <MyTodayCard code={activeCode} onOpenRecord={onOpenRecord} refreshKey={key} />
        </>
      )}
      <TargetSheet member={targetFor} onClose={() => setTargetFor(null)}
        onSave={async (units) => { await crmApi.setTarget(activeCode, { memberId: targetFor.id, month, units }); reload(); }} />
    </Frame>
  );
}

// ---------------- Sales staff ----------------

export function SalesHome(props) {
  const { onOpenList, onOpenRecord, onCreate } = props;
  const { user } = useAuth();
  const { active, activeCode, can, has, context } = useCrm();
  const { data, error, reload } = usePulse('month');
  const { refreshing, onRefresh, key } = useRefresh(reload);
  const [work, setWork] = useState(null);
  const w = homeWords(context);
  useEffect(() => {
    let live = true;
    if (activeCode) crmApi.work(activeCode).then((r) => live && setWork(r)).catch(() => live && setWork({ items: [] }));
    return () => { live = false; };
  }, [activeCode, key]);
  const first = (user?.name || '').split(' ')[0];
  const mine = data?.mine || {};
  const vs = data?.period?.vsLabel || '';
  const monthName = new Date().toLocaleDateString('en-IN', { month: 'long' });
  const today = new Date(Date.now() + 5.5 * 3600000).toISOString().slice(0, 10);
  const followUps = (work?.items || []).filter((i) => i.due <= today);
  const won = mine.won ? mine.won[0] : 0;
  const target = mine.target?.units || 0;
  const share = mine.teamWon ? Math.round((won / mine.teamWon) * 100) : 0;
  const leads = mine.leads || [0, 0];
  const convPct = leads[0] ? Math.round(((mine.converted?.[0] || 0) / leads[0]) * 100) : 0;
  const quick = [
    can('leads', 'create') && { icon: Plus, label: '+ Lead', onPress: () => onCreate('leads') },
    can('quotes', 'create') && { icon: FileText, label: '+ Quote', onPress: () => onCreate('quotes') },
    can('test_rides', 'create') && { icon: CalendarDays, label: 'Test ride', onPress: () => onCreate('test_rides') },
    has('catalog_items') && { icon: Share2, label: `Share ${w.product}`, onPress: () => onOpenList('catalog_items') }
  ].filter(Boolean);
  return (
    <Frame title={`Hi ${first || 'there'}`} subtitle={`${active?.roleName || 'Sales'} · ${monthName}`} refreshing={refreshing} onRefresh={onRefresh}>
      {error ? <ErrorBox message={error} onRetry={reload} /> : !data ? <Loading /> : (
        <>
          {target ? (
            <TouchableOpacity style={[hs.card, styles.targetCard]} onPress={() => onOpenList('opportunities')}>
              <TargetRing done={won} target={target} unit={w.unit} />
              <View style={{ flex: 1 }}>
                <Text style={styles.targetLabel}>My target</Text>
                <Text style={styles.targetBig}>{won >= target ? 'Target reached 🎉' : `${target - won} more to go`}</Text>
                {mine.teamWon ? <Text style={styles.targetSub}>Team total: {mine.teamWon} {w.sold.split(' ').pop()}</Text> : null}
                {mine.teamWon ? <Text style={styles.targetSub}>You closed {share}% of the team’s</Text> : null}
                {mine.won ? <View style={{ alignSelf: 'flex-start' }}><Text style={styles.targetDelta}>{delta(mine.won, vs)?.text || ''}</Text></View> : null}
              </View>
            </TouchableOpacity>
          ) : mine.won ? (
            <TileGrid>
              <KpiTile label={`My ${w.sold}`} value={won} change={delta(mine.won, vs)} note={mine.teamWon ? `Team ${mine.teamWon}` : undefined} onPress={() => onOpenList('opportunities')} />
            </TileGrid>
          ) : null}
          <TileGrid>
            {mine.leads ? <KpiTile label="Leads I brought" value={leads[0]} note={`${vs}: ${leads[1]} · ${leads[0] - leads[1] >= 0 ? '+' : ''}${leads[0] - leads[1]}`} noteTone={leads[0] >= leads[1] ? 'up' : 'down'} trend={mine.leadTrend} onPress={() => onOpenList('leads')} /> : null}
            {mine.leads ? <KpiTile label="Converted" value={`${convPct}%`} note={`${mine.converted?.[0] || 0} bought`} onPress={() => onOpenList('leads')} /> : null}
            {mine.quotes ? <KpiTile label="Quotes sent" value={mine.quotes[0]} change={delta(mine.quotes, vs)} onPress={() => onOpenList('quotes')} /> : null}
            {mine.testRides ? <KpiTile label="Test rides" value={mine.testRides[0]} note={`${mine.testRidesToday || 0} today`} onPress={() => onOpenList('test_rides')} /> : null}
          </TileGrid>
          {quick.length ? (
            <>
              <SectionHead title="Quick" />
              <QuickRow items={quick} />
            </>
          ) : null}
          <SectionHead title={`My day · ${followUps.length} follow-ups`} action="All" onAction={() => onOpenList('tasks')} />
          {!work ? <Loading /> : followUps.length === 0 ? <Text style={hs.empty}>Nothing due today. 🎉</Text> : followUps.slice(0, 8).map((it) => (
            <ActionRow key={it.kind + it.id} title={it.title || '(no name)'} subtitle={`${it.label}${it.overdue ? ' · overdue' : ''}`}
              action={it.phone ? 'Call' : 'Open'} icon={it.phone ? 'call' : undefined} actionTone={it.overdue ? 'danger' : 'primary'}
              onPress={() => onOpenRecord(it.kind, it.id)}
              onAction={() => (it.phone ? Linking.openURL(`tel:${String(it.phone).replace(/[^\d+]/g, '')}`) : onOpenRecord(it.kind, it.id))} />
          ))}
          <RcPendingCard code={activeCode} onOpenRecord={onOpenRecord} onOpenList={onOpenList} refreshKey={key} />
          <Agenda items={data.agenda} industry={props.industry} onOpenRecord={onOpenRecord} onOpenList={onOpenList} />
        </>
      )}
    </Frame>
  );
}

// ---------------- Service staff ----------------

export function ServiceHome(props) {
  const { onOpenList, onOpenRecord, industry } = props;
  const { user } = useAuth();
  const { active, activeCode, has } = useCrm();
  const { data, error, reload } = usePulse('today');
  const { refreshing, onRefresh, key } = useRefresh(reload);
  const [bucket, setBucket] = useState('now');
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState('');
  const first = (user?.name || '').split(' ')[0];
  const jobs = data?.jobs;
  const setStatus = async (j, status) => {
    setBusy(j.id);
    setMsg('');
    try {
      const d = await crmApi.get(activeCode, 'work_orders', j.id);
      const now = new Date().toISOString();
      await crmApi.update(activeCode, 'work_orders', j.id, status === 'in_progress' ? { status, actualStart: now } : { status, actualEnd: now }, d.record.version);
      setMsg(status === 'in_progress' ? `Started ${j.code}` : `Done: ${j.code}`);
      await reload();
    } catch (e) {
      setMsg(errorText(e));
    } finally {
      setBusy('');
    }
  };
  const list = (jobs?.items || []).filter((j) => j.bucket === bucket);
  const partsList = has('stock_lots') ? 'stock_lots' : has('vehicle_stock') ? 'vehicle_stock' : 'catalog_items';
  return (
    <Frame title={`Hi ${first || 'there'}`} subtitle={`${active?.roleName || 'Service'} · ${active?.name || ''}`} refreshing={refreshing} onRefresh={onRefresh}>
      {error ? <ErrorBox message={error} onRetry={reload} /> : !data ? <Loading /> : (
        <>
          {jobs ? (
            <View style={styles.jobsHero}>
              <Text style={styles.jobsLabel}>TODAY'S JOBS</Text>
              <View style={styles.jobsRow}>
                {[['Assigned', jobs.assigned], ['Pending', jobs.pending], ['Done', jobs.done]].map(([l, v]) => (
                  <View key={l} style={{ flex: 1 }}>
                    <Text style={styles.jobsNum}>{v}</Text>
                    <Text style={styles.jobsSub}>{l}</Text>
                  </View>
                ))}
              </View>
              <View style={styles.jobsTrack}><View style={[styles.jobsBar, { width: `${jobs.assigned ? Math.round((jobs.done / jobs.assigned) * 100) : 0}%` }]} /></View>
            </View>
          ) : null}
          {jobs ? (
            <>
              <View style={{ height: 12 }} />
              <Chips items={[['now', `Now ${jobs.now}`], ['waiting', `Waiting ${jobs.waiting}`], ['done', `Done ${jobs.done}`], ['tomorrow', `Tomorrow ${jobs.tomorrow}`]]} value={bucket} onChange={setBucket} />
              {msg ? <Text style={styles.msg}>{msg}</Text> : null}
              {list.length === 0 ? <Text style={hs.empty}>No jobs here.</Text> : null}
              {list.map((j) => (
                <View key={j.id} style={styles.job}>
                  <TouchableOpacity onPress={() => onOpenRecord('work_orders', j.id)}>
                    <View style={styles.jobTop}>
                      <Text style={styles.jobCode} numberOfLines={1}>{[j.code, j.vehicle].filter(Boolean).join(' · ')}</Text>
                      <StatusPill label={j.status === 'in_progress' ? 'In bay' : humanize(j.status)} tone={guessTone(j.status)} />
                    </View>
                    <Text style={styles.jobSub} numberOfLines={1}>{[j.model, j.title, j.customer].filter(Boolean).join(' · ')}</Text>
                  </TouchableOpacity>
                  <View style={styles.jobBtns}>
                    {j.phone ? (
                      <TouchableOpacity style={styles.jobBtn} onPress={() => Linking.openURL(`tel:${String(j.phone).replace(/[^\d+]/g, '')}`)}>
                        <Phone size={15} color={colors.primary} /><Text style={styles.jobBtnText}>Call</Text>
                      </TouchableOpacity>
                    ) : null}
                    <TouchableOpacity style={styles.jobBtn} onPress={() => onOpenList(partsList)}>
                      <Package size={15} color={colors.primary} /><Text style={styles.jobBtnText}>Parts</Text>
                    </TouchableOpacity>
                    {j.status === 'in_progress' ? (
                      <TouchableOpacity style={styles.jobMain} disabled={busy === j.id} onPress={() => setStatus(j, 'completed')}>
                        <Text style={styles.jobMainText}>{busy === j.id ? '…' : 'Done'}</Text>
                      </TouchableOpacity>
                    ) : j.status !== 'completed' ? (
                      <TouchableOpacity style={styles.jobMain} disabled={busy === j.id} onPress={() => setStatus(j, 'in_progress')}>
                        <Text style={styles.jobMainText}>{busy === j.id ? '…' : 'Start'}</Text>
                      </TouchableOpacity>
                    ) : null}
                  </View>
                </View>
              ))}
              {(jobs.duesTomorrow || jobs.tomorrow) ? (
                <>
                  <SectionHead title={`Tomorrow · ${(jobs.duesTomorrow || 0) + (jobs.tomorrow || 0)}`} action="Schedule" onAction={() => onOpenList(has('service_dues') ? 'service_dues' : 'work_orders')} />
                  {jobs.duesTomorrow ? <ActionRow title={`${jobs.duesTomorrow} services due`} subtitle="From the service schedule" action="View" onPress={() => onOpenList('service_dues')} /> : null}
                  {jobs.tomorrow ? <ActionRow title={`${jobs.tomorrow} jobs booked`} subtitle="Job cards for tomorrow" action="View" onPress={() => setBucket('tomorrow')} /> : null}
                </>
              ) : null}
            </>
          ) : null}
          <RcPendingCard code={activeCode} onOpenRecord={onOpenRecord} onOpenList={onOpenList} refreshKey={key} />
          <Agenda items={data.agenda} industry={industry} onOpenRecord={onOpenRecord} onOpenList={onOpenList} />
          <MyTodayCard code={activeCode} onOpenRecord={onOpenRecord} refreshKey={key} />
        </>
      )}
    </Frame>
  );
}

// ---------------- Customer (end user) ----------------

export function CustomerHome(props) {
  const { onOpenList, onOpenRecord, onOpenPath } = props;
  const { user } = useAuth();
  const { active, activeCode, has } = useCrm();
  const first = (user?.name || '').split(' ')[0];
  const items = [
    has('sales_orders') && { icon: ShoppingBag, label: 'My orders', onPress: () => onOpenList('sales_orders') },
    has('invoices') && { icon: FileText, label: 'Invoices', onPress: () => onOpenList('invoices') },
    has('cases') && { icon: LifeBuoy, label: 'Requests', onPress: () => onOpenList('cases') },
    has('appointments') && { icon: CalendarClock, label: 'Appointments', onPress: () => onOpenList('appointments') }
  ].filter(Boolean);
  return (
    <Frame title={`Hi ${first || 'there'}`} subtitle={active?.name || ''} refreshing={false} onRefresh={() => {}}>
      {items.length ? <QuickRow items={items} /> : <Text style={hs.empty}>Your access in this business is being set up.</Text>}
      <MyTodayCard code={activeCode} onOpenRecord={onOpenRecord} />
      <TouchableOpacity style={styles.help} onPress={() => onOpenPath('/crm/me/support')}>
        <LifeBuoy size={16} color={colors.primary} /><Text style={styles.helpText}>Need help? Ask us</Text>
      </TouchableOpacity>
    </Frame>
  );
}

const styles = StyleSheet.create({
  msg: { fontSize: 13, color: colors.primary, fontWeight: '600', marginBottom: 8 },
  agenda: { flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: colors.bgCard, borderRadius: radii.card, borderWidth: 1, borderColor: colors.border, padding: 12, marginBottom: 8 },
  agendaTime: { width: 64, fontSize: 13, fontWeight: '800', color: colors.primary },
  agendaTitle: { fontSize: 14, fontWeight: '700', color: colors.textPrimary },
  agendaSub: { fontSize: 12, color: colors.textSecondary, marginTop: 2 },
  serviceLine: { fontSize: 14, fontWeight: '700', color: colors.textPrimary },
  stack: { flexDirection: 'row', height: 10, borderRadius: 5, overflow: 'hidden', marginTop: 10, backgroundColor: colors.bgMuted },
  leave: { fontSize: 12, color: colors.danger, marginTop: 8, fontWeight: '600' },
  targetCard: { flexDirection: 'row', alignItems: 'center', gap: 16, padding: spacing.md },
  targetLabel: { fontSize: 12, color: colors.textSecondary, fontWeight: '600' },
  targetBig: { fontSize: 19, fontWeight: '800', color: colors.textPrimary, marginTop: 2 },
  targetSub: { fontSize: 12, color: colors.textSecondary, marginTop: 3 },
  targetDelta: { fontSize: 11, fontWeight: '800', color: colors.success, backgroundColor: colors.successLight, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2, marginTop: 6, overflow: 'hidden' },
  jobsHero: { backgroundColor: colors.navy, borderRadius: 18, padding: spacing.lg },
  jobsLabel: { color: 'rgba(255,255,255,0.72)', fontSize: 11, fontWeight: '800', letterSpacing: 0.7 },
  jobsRow: { flexDirection: 'row', marginTop: 8 },
  jobsNum: { color: '#FFFFFF', fontSize: 30, fontWeight: '800' },
  jobsSub: { color: 'rgba(255,255,255,0.8)', fontSize: 12.5 },
  jobsTrack: { height: 8, borderRadius: 4, backgroundColor: 'rgba(255,255,255,0.18)', marginTop: 12, overflow: 'hidden' },
  jobsBar: { height: 8, borderRadius: 4, backgroundColor: '#5EEAD4' },
  job: { backgroundColor: colors.bgCard, borderRadius: radii.card, borderWidth: 1, borderColor: colors.border, padding: spacing.md, marginBottom: 10 },
  jobTop: { flexDirection: 'row', alignItems: 'center', gap: 8, justifyContent: 'space-between' },
  jobCode: { flex: 1, fontSize: 15, fontWeight: '800', color: colors.textPrimary },
  jobSub: { fontSize: 12.5, color: colors.textSecondary, marginTop: 3 },
  jobBtns: { flexDirection: 'row', gap: 8, marginTop: 12 },
  jobBtn: { flex: 1, flexDirection: 'row', gap: 6, alignItems: 'center', justifyContent: 'center', minHeight: 44, borderRadius: radii.button, borderWidth: 1.5, borderColor: colors.primary },
  jobBtnText: { color: colors.primary, fontWeight: '700' },
  jobMain: { flex: 1, minHeight: 44, borderRadius: radii.button, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
  jobMainText: { color: '#FFFFFF', fontWeight: '800' },
  help: { flexDirection: 'row', alignItems: 'center', gap: 8, justifyContent: 'center', marginTop: spacing.lg, minHeight: 44 },
  helpText: { color: colors.primary, fontWeight: '700' }
});
