import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ChevronLeft, ChevronRight, Download, Ellipsis, LayoutGrid, LayoutTemplate, List as ListIcon, ListOrdered, Plus, RefreshCw, RotateCcw, Save, ShieldCheck, Upload } from 'lucide-react';
import { isApiError } from '@crm/api/client';
import { type BulkQuery } from '@crm/api/endpoints';
import type { FieldDef, ObjectKey, ObjectMeta, RecordListParams, RecordRow } from '@crm/api/types';
import type { FilterCondition, FilterGroup, SavedView, SortSpec, ViewDefinition, ViewKind } from '@crm/api/types-features';
import { Badge, Card } from '@crm/components/ui/card';
import { Button } from '@crm/components/ui/button';
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from '@crm/components/ui/menu';
import { Select } from '@crm/components/ui/form-controls';
import { Skeleton } from '@crm/components/ui/spinner';
import { PageContainer, PageHeader, SearchInput } from '@crm/components/page';
import { StatusStrip } from './list/status-strip';
import { StockOverview } from './list/stock-overview';
import { EmptyState, ErrorState } from '@crm/components/states';
import { cn } from '@crm/lib/utils';
import { useDocumentTitle } from '@crm/features/auth/login-pages';
import { FieldValue } from './field-value';
import { NewRecordDialog } from './new-record-dialog';
import { fieldIndex, objectIcon, recordKeys, statusOption, useObjectMeta } from './use-object-meta';
import { layoutHref, listHref, rulesHref, stagesHref, useRecordScope } from './record-scope';
import { rememberRecordList } from '@crm/features/shell/shortcuts';
import { isForbidden, RecordNoAccess } from './record-states';
import { ALL_VIEW, BIN_VIEW, ViewDialog, ViewsBar } from './list/views-bar';
import { ColumnsButton, DensityButton, FilterButton, SortButton } from './list/list-controls';
import { cleanFilter, countConditions, withCondition } from './list/filter-utils';
import { listPreset } from '../../../navigation/presets';
import { COVER_LISTS, RecordTable, rowHref, WorkspaceChip } from './list/record-table';
import { RecordGrid } from './list/record-grid';
import { KanbanBoard } from './list/kanban-board';
import { CalendarView } from './list/calendar-view';
import { BinRetentionNote } from './list/bin-retention';
import { BulkBar } from './list/bulk-bar';
import { ClearProductButton, useChangeOwnerFilter, useOwnerFilter, useOwnerProducts } from '@crm/features/owner/owner-filter';
import { GroupedTable } from './list/grouped-table';
import { useManualWorkflows, useRunWorkflow } from './run-workflow';
import { ImportDialog } from './list/import-dialog';
import { NotFoundPage } from '@crm/features/system/pages';

const PAGE_SIZE = 50;
const ALL_WS = 'all';
const GROUPABLE = ['select', 'boolean', 'lookup', 'rating'];
const PLATFORM_WS = 'platform';

function lastViewKey(prefix: string, object: string) {
  return `crm:lastView:${prefix}:${object}`;
}

export function RecordListPage({ object }: { object: ObjectKey }) {
  const scope = useRecordScope();
  if (!scope.knows(object)) return <NotFoundPage />;
  if (!scope.can(object, 'read')) return <RecordNoAccess />;
  return <RecordListView object={object} />;
}

function RecordListView({ object }: { object: ObjectKey }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const scope = useRecordScope();
  const canCreate = scope.can(object, 'create');
  const metaQ = useObjectMeta(object);
  const meta = metaQ.data;
  useDocumentTitle(meta?.labelPlural ?? t('records.list.loadingTitle'));
  const [sp, setSp] = useSearchParams();
  const isOwner = scope.audience === 'owner';
  // Photo lists (products, catalog, stock) can be seen as cards (D-202); the choice is remembered per list.
  const canCards = COVER_LISTS.has(String(object));
  const layoutKey = `crm.listLayout.${String(object)}`;
  const layout = canCards ? sp.get('layout') ?? (typeof localStorage !== 'undefined' ? localStorage.getItem(layoutKey) : null) ?? 'table' : 'table';
  const setLayout = (l: 'table' | 'cards') => {
    try {
      localStorage.setItem(layoutKey, l);
    } catch {
      /* private mode */
    }
    setSp((prev) => {
      const next = new URLSearchParams(prev);
      next.set('layout', l);
      return next;
    }, { replace: true });
  };

  const patchParams = useCallback(
    (patch: Record<string, string | null>) =>
      setSp(
        (prev) => {
          const next = new URLSearchParams(prev);
          for (const [k, v] of Object.entries(patch)) {
            if (v === null || v === '') next.delete(k);
            else next.set(k, v);
          }
          return next;
        },
        { replace: true }
      ),
    [setSp]
  );

  // ---- views ----
  const viewsQ = useQuery({ queryKey: [...recordKeys.all(scope.prefix, object), 'views'], queryFn: () => scope.api.views(object), enabled: Boolean(meta) });
  const views = viewsQ.data?.data ?? [];
  const storedView = (() => {
    try {
      return localStorage.getItem(lastViewKey(scope.prefix, object));
    } catch {
      return null;
    }
  })();
  const viewId = sp.get('view') ?? (storedView === BIN_VIEW ? null : storedView) ?? ALL_VIEW;
  const view = views.find((v) => v.id === viewId);
  const binMode = viewId === BIN_VIEW;
  const effectiveViewId = binMode || view || viewId === ALL_VIEW || !viewsQ.data ? viewId : ALL_VIEW;
  useEffect(() => {
    if (effectiveViewId === BIN_VIEW) return; // the bin is a place you visit, not your default list
    try {
      localStorage.setItem(lastViewKey(scope.prefix, object), effectiveViewId);
    } catch {
      /* private mode */
    }
  }, [effectiveViewId, scope.prefix, object]);

  // A preset list (Call requests, Website enquiries) brings its own columns.
  const presetColumns = listPreset(object, sp)?.columns;
  const presetColumnsKey = presetColumns?.join(',') ?? '';
  const baseDef = useMemo<ViewDefinition>(
    () =>
      view?.definition ?? {
        sorts: binMode ? [] : [{ field: 'createdAt', dir: 'desc' }],
        columns: (presetColumns && meta ? presetColumns.filter((k) => meta.fields.some((f) => f.key === k)) : meta?.listColumns.filter((k) => k !== 'code')) ?? []
      },
    [view, meta, binMode, presetColumnsKey] // eslint-disable-line react-hooks/exhaustive-deps
  );
  const baseKind: ViewKind = binMode ? 'table' : view?.kind ?? 'table';
  const [draft, setDraft] = useState<ViewDefinition>(baseDef);
  const [kind, setKind] = useState<ViewKind>(baseKind);
  useEffect(() => {
    setDraft(baseDef);
    setKind(baseKind);
  }, [baseDef, baseKind]);
  const dirty = JSON.stringify(draft) !== JSON.stringify(baseDef) || kind !== baseKind;

  const q = sp.get('q') ?? '';
  const page = Math.max(1, Number(sp.get('page')) || 1);
  const ownerFilter = useOwnerFilter();
  const changeOwnerFilter = useChangeOwnerFilter();
  const { products: ownerProducts, apps: ownerApps } = useOwnerProducts(isOwner);
  // The owner's Leads and Contacts are their own (Platform CRM): sign-up requests and
  // enquiries, never the businesses' customers.
  const platformOnly = isOwner && (object === 'leads' || object === 'contacts');
  const ws = platformOnly ? PLATFORM_WS : isOwner ? sp.get('ws') || ownerFilter.productCode || ALL_WS : undefined;
  // App picker (D-89): opens once a product is chosen and lists that product's apps.
  const productPicked = Boolean(ws && ws !== ALL_WS && ws !== PLATFORM_WS);
  const appChoices = productPicked ? ownerApps.filter((a) => a.workspaceCode === ws) : [];
  const app = productPicked && appChoices.some((a) => a.productId === ownerFilter.app) ? ownerFilter.app : undefined;
  // The owner's product picker lives on the page (D-86) and shares its choice with the
  // Overview; "Platform CRM" stays a list-only choice (?ws=platform).
  const pickProduct = (v: string) => {
    if (v === PLATFORM_WS) return patchParams({ ws: v, page: null });
    const p = ownerProducts.find((x) => x.code === v);
    changeOwnerFilter(v === ALL_WS ? { product: '', productCode: '', app: '' } : { product: p?.id ?? '', productCode: v, app: '' });
    patchParams({ ws: null, page: null });
  };
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [allMatching, setAllMatching] = useState(false);
  const [newOpen, setNewOpen] = useState(false);
  const [newDefaults, setNewDefaults] = useState<Record<string, unknown> | undefined>();
  const [importOpen, setImportOpen] = useState(false);
  const [viewDialog, setViewDialog] = useState<null | { mode: 'create' | 'copy' | 'rename'; view?: SavedView }>(null);

  useEffect(() => {
    setSelected(new Set());
    setAllMatching(false);
  }, [effectiveViewId, q, page, draft.filter]);

  // ?new=1 (dashboard quick actions) opens the create dialog once.
  useEffect(() => {
    if (sp.get('new') !== '1') return;
    if (canCreate) {
      setNewDefaults(listPreset(object, sp)?.create);
      setNewOpen(true);
    }
    patchParams({ new: null });
  }, [sp, canCreate, patchParams]);

  const byKey = useMemo(() => fieldIndex(meta), [meta]);
  const ownFilter = useMemo(() => cleanFilter(draft.filter, byKey), [draft.filter, byKey]);
  // A menu entry such as Vendors is this list through a fixed filter carried in the address (D-117).
  const presetQuery = sp.get('type') ?? sp.get('itemType') ?? sp.get('requestType') ?? sp.get('queue') ?? `${sp.get('matterId') ?? ''}:${sp.get('category') ?? ''}`;
  const preset = useMemo(() => listPreset(object, sp), [object, presetQuery]); // eslint-disable-line react-hooks/exhaustive-deps
  const filter = useMemo<FilterGroup | undefined>(
    () => (preset ? { op: 'and', filters: [preset.filter as unknown as FilterCondition, ...(ownFilter ? [ownFilter] : [])] } : ownFilter),
    [preset, ownFilter]
  );
  const sorts: SortSpec[] = draft.sorts ?? [];
  const columns = useMemo(
    () => (draft.columns?.length ? draft.columns : meta?.listColumns ?? []).filter((k) => k !== 'code').map((k) => byKey.get(k)).filter((f): f is FieldDef => Boolean(f)),
    [draft.columns, meta, byKey]
  );
  const numericCols = columns.filter((f) => f.type === 'currency' || f.type === 'number');
  const agg = draft.aggregates?.length ? draft.aggregates.join(',') : numericCols.map((f) => `${f.key}:sum`).join(',');
  const params: RecordListParams = {
    workspace: ws,
    app,
    q: q || undefined,
    filter: filter ? JSON.stringify(filter) : undefined,
    sorts: sorts.length ? JSON.stringify(sorts) : undefined,
    deleted: binMode ? '1' : undefined,
    limit: PAGE_SIZE,
    offset: (page - 1) * PAGE_SIZE,
    agg: agg || undefined
  };
  // Table grouped by a field (D-77).
  const tableGroup = kind === 'table' && !binMode && draft.groupBy ? byKey.get(draft.groupBy) : undefined;
  const listQ = useQuery({
    queryKey: recordKeys.list(scope.prefix, object, params),
    queryFn: () => scope.api.list(object, params),
    enabled: Boolean(meta) && kind === 'table' && !tableGroup,
    placeholderData: keepPreviousData
  });
  const [wsOptions, setWsOptions] = useState<Array<{ code: string; name: string; isPlatform: boolean; count: number }>>([]);
  useEffect(() => {
    if (listQ.data?.workspaces) setWsOptions(listQ.data.workspaces);
  }, [listQ.data]);

  const favQ = useQuery({ queryKey: ['favorites', scope.prefix], queryFn: () => scope.api.favorites(), staleTime: 60_000 });
  const favViews = new Set((favQ.data ?? []).filter((f) => f.kind === 'view').map((f) => f.targetId));
  const toggleFav = useMutation({
    mutationFn: (v: SavedView) => (favViews.has(v.id) ? scope.api.removeFavorite(v.id) : scope.api.addFavorite({ kind: 'view', object, targetId: v.id })),
    onSuccess: (list) => qc.setQueryData(['favorites', scope.prefix], list)
  });

  const manualWf = useManualWorkflows(object);
  const manualWorkflows = manualWf.list.map((w) => ({ id: w.id, name: w.name }));

  const viewsKey = [...recordKeys.all(scope.prefix, object), 'views'];
  const saveView = useMutation({
    mutationFn: async (arg: { mode: 'create' | 'copy' | 'rename' | 'update' | 'share'; view?: SavedView; name?: string; kind?: ViewKind; visibility?: 'personal' | 'shared'; definition?: ViewDefinition }) => {
      if (arg.mode === 'create' || arg.mode === 'copy') return scope.api.createView(object, { name: arg.name, kind: arg.kind, visibility: arg.visibility, definition: arg.definition });
      return scope.api.updateView(object, arg.view!.id, { name: arg.name, kind: arg.kind, visibility: arg.visibility, definition: arg.definition });
    },
    onSuccess: (v, arg) => {
      void qc.invalidateQueries({ queryKey: viewsKey });
      setViewDialog(null);
      if (arg.mode === 'create' || arg.mode === 'copy') patchParams({ view: v.id, page: null });
      toast.success(t(`lists.views.saved.${arg.mode}`, { name: v.name }));
    },
    onError: (e) => toast.error(isApiError(e) ? Object.values(e.fieldErrors)[0] ?? e.message : t('common.genericError'))
  });
  const deleteView = useMutation({
    mutationFn: (v: SavedView) => scope.api.deleteView(object, v.id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: viewsKey });
      patchParams({ view: ALL_VIEW });
    }
  });
  const runWorkflow = useRunWorkflow(manualWf.code, () => [...selected], () => setSelected(new Set()));

  // Record pages step through these rows with j / k (D-81).
  const rowIds = listQ.data?.data.map((r) => r.id).join(',');
  useEffect(() => {
    if (rowIds) rememberRecordList(listHref(scope, object), rowIds.split(','), window.location.pathname + window.location.search);
  }, [rowIds, scope, object]);
  if (isForbidden(metaQ.error) || isForbidden(listQ.error)) return <RecordNoAccess />;
  if (metaQ.isError) {
    return (
      <PageContainer wide>
        <Card>
          <ErrorState title={t('records.common.loadError')} message={isApiError(metaQ.error) ? metaQ.error.message : undefined} onRetry={() => void metaQ.refetch()} />
        </Card>
      </PageContainer>
    );
  }

  const Icon = objectIcon(object, meta?.icon);
  const total = listQ.data?.total ?? 0;
  const rows = listQ.data?.data;
  useEffect(() => {
    if (!listQ.data || listQ.isFetching || page <= 1 || listQ.data.data.length > 0) return;
    const last = Math.max(1, Math.ceil(listQ.data.total / PAGE_SIZE));
    patchParams({ page: last > 1 ? String(Math.min(last, page - 1)) : null });
  }, [listQ.data, listQ.isFetching, page, patchParams]);
  const filtered = Boolean(q) || countConditions(filter) > 0;
  const from = total === 0 ? 0 : (page - 1) * PAGE_SIZE + 1;
  const to = Math.min(page * PAGE_SIZE, total);
  const plural = meta?.labelPlural ?? '';
  const rowScope = scope.rowScope(object);
  const showWsColumn = isOwner && ws !== PLATFORM_WS;
  const subtitle = !isOwner
    ? t(rowScope === 'own' ? 'records.list.subtitleOwn' : 'records.list.subtitleWorkspace', { objects: plural.toLowerCase() })
    : ws === ALL_WS
      ? t('records.list.subtitleAll')
      : t('records.list.subtitleIn', { name: ws === PLATFORM_WS ? t('records.list.platformCrm') : wsOptions.find((w) => w.code === ws)?.name ?? ws });
  const groupField = kind === 'kanban' ? byKey.get(draft.groupBy ?? meta?.statusField ?? '') : undefined;
  const dateField = kind === 'calendar' ? byKey.get(draft.calendarField ?? '') : undefined;
  const bulkQuery: BulkQuery = allMatching ? { filter: filter ?? { op: 'and', filters: [] }, q: q || undefined, workspace: ws, app } : { ids: [...selected] };
  const exportParams = { ...params, columns: columns.map((c) => c.key).join(','), limit: undefined, offset: undefined, agg: undefined };
  const exportHref = selected.size && !allMatching ? scope.api.exportUrl(object, { ...exportParams, ids: [...selected].join(',') }) : scope.api.exportUrl(object, exportParams);
  const openNew = (defaults?: Record<string, unknown>) => {
    setNewDefaults(defaults);
    setNewOpen(true);
  };

  return (
    <PageContainer wide>
      <PageHeader
        title={meta ? preset?.label ?? meta.labelPlural : <Skeleton className="h-7 w-32" />}
        icon={
          <span className="grid size-10 place-items-center rounded-lg bg-primary-soft text-primary">
            <Icon className="size-5" aria-hidden />
          </span>
        }
        description={
          meta ? (
            preset ? (
              <>
                {object === 'leads' ? `${preset.label} from the website, newest first.` : `${meta.labelPlural} of type ${preset.singular}.`}{' '}
                <Link to={listHref(scope, object)} className="font-medium text-primary hover:underline">
                  Show all {meta.labelPlural.toLowerCase()}
                </Link>
              </>
            ) : (
              subtitle
            )
          ) : undefined
        }
        actions={
          meta ? (
            <>
              {canCreate && !binMode ? (
                <Button onClick={() => openNew(preset?.create)}>
                  <Plus /> {t('records.list.new', { object: preset ? preset.singular : meta.labelSingular })}
                </Button>
              ) : null}
              <Menu>
                <MenuTrigger asChild>
                  <Button variant="outline" size="icon" aria-label={t('records.common.moreActions')}>
                    <Ellipsis />
                  </Button>
                </MenuTrigger>
                <MenuContent align="end">
                  {scope.can(object, 'import') && canCreate ? (
                    <MenuItem onSelect={() => setImportOpen(true)}>
                      <Upload /> {t('lists.import.menu')}
                    </MenuItem>
                  ) : null}
                  {scope.can(object, 'export') ? (
                    <MenuItem asChild>
                      <a href={exportHref}>
                        <Download /> {t('lists.export.menu')}
                      </a>
                    </MenuItem>
                  ) : null}
                  {scope.canCustomize ? (
                    <MenuItem onSelect={() => navigate(layoutHref(scope, object))}>
                      <LayoutTemplate /> {t('records.common.editLayout')}
                    </MenuItem>
                  ) : null}
                  {scope.canCustomize ? (
                    <MenuItem onSelect={() => navigate(rulesHref(scope, object))}>
                      <ShieldCheck /> {t('records.common.rulesAndDefaults')}
                    </MenuItem>
                  ) : null}
                  {scope.canCustomize && (object === 'leads' || object === 'opportunities') ? (
                    <MenuItem onSelect={() => navigate(stagesHref(scope, object))}>
                      <ListOrdered /> {t(object === 'leads' ? 'records.stages.menuLeads' : 'records.stages.menuDeals')}
                    </MenuItem>
                  ) : null}
                  <MenuSeparator />
                  <MenuItem onSelect={() => void qc.invalidateQueries({ queryKey: recordKeys.all(scope.prefix, object) })}>
                    <RefreshCw /> {t('records.list.refresh')}
                  </MenuItem>
                </MenuContent>
              </Menu>
            </>
          ) : null
        }
      />

      {isOwner && !platformOnly ? (
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <Select className="h-9 w-full text-[13px] sm:w-56" aria-label={t('records.list.workspaceFilter')} value={ws} onChange={(e) => pickProduct(e.target.value)}>
            <option value={ALL_WS}>{t('records.list.allWorkspaces')}</option>
            <option value={PLATFORM_WS}>{t('records.list.platformCrm')}</option>
            {wsOptions.filter((w) => !w.isPlatform).map((w) => (
              <option key={w.code} value={w.code}>
                {t('records.list.wsOption', { name: w.name, count: w.count })}
              </option>
            ))}
          </Select>
          <Select
            className="h-9 w-full text-[13px] sm:w-48"
            aria-label={t('owner.filter.app')}
            title={productPicked ? undefined : t('owner.filter.pickProductFirst')}
            disabled={!productPicked}
            value={app ?? ''}
            onChange={(e) => {
              changeOwnerFilter({ ...ownerFilter, app: e.target.value });
              patchParams({ page: null });
            }}
            options={[{ value: '', label: t('owner.filter.allApps') }, ...appChoices.map((a) => ({ value: a.productId, label: a.name }))]}
          />
          {ws !== ALL_WS ? <ClearProductButton onClick={() => pickProduct(ALL_WS)} /> : null}
        </div>
      ) : null}

      {!binMode && !isOwner && (object === 'stock_moves' || object === 'stock_lots' || object === 'vehicle_stock') ? <StockOverview /> : null}
      {meta && !binMode && !isOwner ? (
        <StatusStrip object={object} meta={meta} base={{ workspace: ws, app, q: q || undefined }} filter={draft.filter}
          onFilter={(f) => { setDraft((d) => ({ ...d, filter: f })); patchParams({ page: null }); }} />
      ) : null}

      <Card className="min-w-0 overflow-hidden">
        {meta ? (
          <ViewsBar
            meta={meta}
            views={views}
            current={effectiveViewId}
            onSelect={(id) => patchParams({ view: id, page: null })}
            canShare={Boolean(viewsQ.data?.canShare)}
            canBin={scope.can(object, 'delete')}
            favorites={favViews}
            onToggleFavorite={(v) => toggleFav.mutate(v)}
            onCreate={() => setViewDialog({ mode: 'create' })}
            onRename={(v) => setViewDialog({ mode: 'rename', view: v })}
            onDuplicate={(v) => setViewDialog({ mode: 'copy', view: v })}
            onShare={(v, shared) => saveView.mutate({ mode: 'share', view: v, visibility: shared ? 'shared' : 'personal' })}
            onDelete={(v) => deleteView.mutate(v)}
          />
        ) : null}
        <div className="flex flex-col gap-2 border-b px-4 py-2.5 lg:flex-row lg:flex-wrap lg:items-center">
          <div className="min-w-0 lg:w-72 lg:min-w-[180px] lg:shrink">
            <SearchInput value={q} onChange={(v) => patchParams({ q: v, page: null })} placeholder={t('records.list.search', { objects: plural.toLowerCase() })} className="lg:max-w-none" />
          </div>
          {meta ? (
            <div className="flex flex-wrap items-center gap-1.5 lg:shrink-0 lg:flex-nowrap">
              <FilterButton meta={meta} value={draft.filter} onChange={(g: FilterGroup | undefined) => { setDraft((d) => ({ ...d, filter: g })); patchParams({ page: null }); }} />
              {kind !== 'calendar' ? <SortButton meta={meta} value={sorts} onChange={(s) => setDraft((d) => ({ ...d, sorts: s }))} /> : null}
              {kind === 'table' ? <ColumnsButton meta={meta} value={columns.map((c) => c.key)} onChange={(cols) => setDraft((d) => ({ ...d, columns: cols }))} /> : null}
              {kind === 'table' && canCards ? (
                <div className="flex rounded-md border p-0.5" role="group" aria-label="Layout">
                  <Button size="sm" variant={layout === 'cards' ? 'ghost' : 'outline'} className={cn('h-7 gap-1 px-2 text-[13px]', layout !== 'cards' && 'bg-primary-soft text-primary')} aria-pressed={layout !== 'cards'} onClick={() => setLayout('table')}>
                    <ListIcon /> List
                  </Button>
                  <Button size="sm" variant={layout === 'cards' ? 'outline' : 'ghost'} className={cn('h-7 gap-1 px-2 text-[13px]', layout === 'cards' && 'bg-primary-soft text-primary')} aria-pressed={layout === 'cards'} onClick={() => setLayout('cards')}>
                    <LayoutGrid /> Cards
                  </Button>
                </div>
              ) : null}
              {kind === 'table' && layout !== 'cards' ? <DensityButton compact={draft.density === 'compact'} onChange={(c) => setDraft((d) => ({ ...d, density: c ? 'compact' : '' }))} /> : null}
              {kind === 'table' && !binMode ? (
                <Select className="h-8 w-44 text-[13px]" aria-label={t('lists.group.label')} value={draft.groupBy ?? ''}
                  onChange={(e) => setDraft((d) => ({ ...d, groupBy: e.target.value || undefined }))}
                  options={[{ value: '', label: t('lists.group.none') }, ...meta.fields.filter((f) => GROUPABLE.includes(f.type)).map((f) => ({ value: f.key, label: t('lists.group.by', { field: f.label }) }))]} />
              ) : null}
              {kind === 'kanban' ? (
                <Select className="w-44" aria-label={t('lists.views.columnsBy')} value={draft.groupBy ?? meta.statusField ?? ''}
                  onChange={(e) => setDraft((d) => ({ ...d, groupBy: e.target.value }))}
                  options={meta.fields.filter((f) => ['select', 'boolean', 'lookup', 'rating'].includes(f.type)).map((f) => ({ value: f.key, label: t('lists.board.by', { field: f.label }) }))} />
              ) : null}
            </div>
          ) : null}
          <div className="flex items-center gap-2 lg:ml-auto">
            {dirty && !binMode ? (
              <>
                <Button variant="ghost" size="sm" onClick={() => { setDraft(baseDef); setKind(baseKind); }}>
                  <RotateCcw /> {t('lists.views.reset')}
                </Button>
                {view?.canEdit ? (
                  <Button size="sm" variant="outline" loading={saveView.isPending} onClick={() => saveView.mutate({ mode: 'update', view, definition: draft, kind })}>
                    <Save /> {t('lists.views.saveChanges')}
                  </Button>
                ) : null}
                <Button size="sm" onClick={() => setViewDialog({ mode: 'create' })}>
                  <Save /> {t('lists.views.saveAs')}
                </Button>
              </>
            ) : kind === 'table' ? (
              <p className="text-[13px] text-muted-foreground" aria-live="polite">
                {listQ.data ? t('records.list.count', { count: total }) : ' '}
              </p>
            ) : null}
          </div>
        </div>

        {selected.size > 0 && meta ? (
          <BulkBar
            object={object}
            meta={meta}
            count={selected.size}
            allMatching={allMatching}
            totalMatching={total}
            query={bulkQuery}
            onSelectAll={() => setAllMatching(true)}
            onClear={() => {
              setSelected(new Set());
              setAllMatching(false);
            }}
            binMode={binMode}
            exportHref={exportHref}
            workflows={manualWorkflows}
            onRunWorkflow={(id) => {
              const wf = manualWf.list.find((w) => w.id === id);
              if (wf) runWorkflow.start(wf);
            }}
          />
        ) : null}

        {!meta ? (
          <ListSkeleton columns={3} />
        ) : kind === 'kanban' && groupField ? (
          <KanbanBoard object={object} meta={meta} groupField={groupField} filter={filter}
            params={{ q: q || undefined, filter: params.filter, workspace: ws, app }}
            cardFields={columns.filter((c) => c.key !== groupField.key).slice(0, 4)}
            amountField={byKey.get('amount')}
            onNew={canCreate ? openNew : undefined} />
        ) : kind === 'calendar' && dateField ? (
          <CalendarView object={object} meta={meta} dateField={dateField} filter={filter} initialMode={draft.calendarMode}
            params={{ q: q || undefined, workspace: ws, app }}
            onModeChange={(m) => setDraft((d) => ({ ...d, calendarMode: m }))}
            onNew={canCreate ? openNew : undefined} />
        ) : tableGroup ? (
          <GroupedTable
            object={object}
            meta={meta}
            columns={columns}
            groupField={tableGroup}
            params={params}
            sorts={sorts}
            onSort={(k) => {
              const cur = sorts[0];
              setDraft((d) => ({ ...d, sorts: [{ field: k, dir: cur?.field === k && cur.dir === 'asc' ? 'desc' : 'asc' }] }));
            }}
            showWorkspace={showWsColumn}
            selected={selected}
            onSelect={(s) => {
              setSelected(s);
              setAllMatching(false);
            }}
            compact={draft.density === 'compact'}
            onShowAll={(g) => {
              const value = g.value === '' ? undefined : tableGroup.type === 'boolean' ? g.value === 'true' : tableGroup.type === 'rating' ? Number(g.value) : g.value;
              const cond = value === undefined ? { field: tableGroup.key, op: 'empty' as const } : { field: tableGroup.key, op: 'eq' as const, value };
              setDraft((d) => ({ ...d, groupBy: undefined, filter: withCondition(d.filter, cond) }));
              patchParams({ page: null });
            }}
          />
        ) : listQ.isError ? (
          <ErrorState
            title={t('records.list.errorTitle', { objects: plural.toLowerCase() })}
            message={isApiError(listQ.error) ? listQ.error.message : undefined}
            requestId={isApiError(listQ.error) ? listQ.error.requestId : undefined}
            onRetry={() => void listQ.refetch()}
          />
        ) : !rows ? (
          <ListSkeleton columns={Math.max(columns.length, 3)} />
        ) : rows.length === 0 ? (
          binMode ? (
            <EmptyState icon={Icon} title={t('lists.bin.emptyTitle')} body={t('lists.bin.emptyBody', { objects: plural.toLowerCase() })} />
          ) : filtered ? (
            <EmptyState
              icon={Icon}
              title={t('records.list.noMatchTitle')}
              body={t('records.list.noMatchBody')}
              action={
                <Button variant="outline" size="sm" onClick={() => { patchParams({ q: null, page: null }); setDraft((d) => ({ ...d, filter: undefined })); }}>
                  {t('records.list.clearFilters')}
                </Button>
              }
            />
          ) : (
            <EmptyState
              icon={Icon}
              title={t('records.list.emptyTitle', { objects: plural.toLowerCase() })}
              body={canCreate ? t('records.list.emptyBody', { object: meta.labelSingular.toLowerCase() }) : t(rowScope === 'own' ? 'records.list.emptyBodyOwn' : 'records.list.emptyBodyReadOnly', { objects: plural.toLowerCase() })}
              action={
                canCreate ? (
                  <div className="flex flex-wrap justify-center gap-2">
                    <Button onClick={() => openNew()}>
                      <Plus /> {t('records.list.new', { object: meta.labelSingular })}
                    </Button>
                    {scope.can(object, 'import') ? (
                      <Button variant="outline" onClick={() => setImportOpen(true)}>
                        <Upload /> {t('lists.import.menu')}
                      </Button>
                    ) : null}
                  </div>
                ) : undefined
              }
            />
          )
        ) : (
          <div className={cn('transition-opacity', listQ.isPlaceholderData && 'opacity-60')}>
            {binMode ? <BinRetentionNote /> : null}
            {layout === 'cards' ? (
              <RecordGrid object={object} meta={meta} columns={columns} rows={rows} selected={selected} binMode={binMode}
                onSelect={(sel) => {
                  setSelected(sel);
                  setAllMatching(false);
                }} />
            ) : null}
            {layout === 'cards' ? null : <RecordTable
              object={object}
              meta={meta}
              columns={columns}
              rows={rows}
              sorts={sorts}
              onSort={(k) => {
                const cur = sorts[0];
                setDraft((d) => ({ ...d, sorts: [{ field: k, dir: cur?.field === k && cur.dir === 'asc' ? 'desc' : 'asc' }] }));
              }}
              showWorkspace={showWsColumn}
              selected={selected}
              onSelect={(s) => {
                setSelected(s);
                setAllMatching(false);
              }}
              aggregates={listQ.data?.aggregates}
              compact={draft.density === 'compact'}
              binMode={binMode}
            />}
            {layout === 'cards' ? null : <RecordCards object={object} meta={meta} columns={columns} rows={rows} showWorkspace={showWsColumn} binMode={binMode} />}
            <div className="flex items-center justify-between gap-3 border-t px-4 py-2.5">
              <p className="text-[13px] tabular-nums text-muted-foreground">{t('records.list.range', { from, to, total })}</p>
              <div className="flex items-center gap-1">
                <Button variant="outline" size="icon-sm" disabled={page <= 1} onClick={() => patchParams({ page: page - 1 <= 1 ? null : String(page - 1) })} aria-label={t('records.list.prev')}>
                  <ChevronLeft />
                </Button>
                <Button variant="outline" size="icon-sm" disabled={to >= total} onClick={() => patchParams({ page: String(page + 1) })} aria-label={t('records.list.next')}>
                  <ChevronRight />
                </Button>
              </div>
            </div>
          </div>
        )}
      </Card>

      {meta && canCreate ? (
        <NewRecordDialog object={object} meta={meta} open={newOpen} onOpenChange={setNewOpen} defaults={newDefaults} defaultLabels={preset?.createLabels}
          note={isOwner && ws !== PLATFORM_WS ? t('records.new.platformNote') : undefined} />
      ) : null}
      {meta ? <ImportDialog object={object} meta={meta} open={importOpen} onOpenChange={setImportOpen} /> : null}
      {runWorkflow.dialog}
      {meta && viewDialog ? (
        <ViewDialog
          key={viewDialog.mode + (viewDialog.view?.id ?? '')}
          meta={meta}
          open
          onOpenChange={(o) => !o && setViewDialog(null)}
          canShare={Boolean(viewsQ.data?.canShare)}
          busy={saveView.isPending}
          title={t(`lists.views.dialog.${viewDialog.mode}`)}
          initial={
            viewDialog.mode === 'rename' && viewDialog.view
              ? { name: viewDialog.view.name, kind: viewDialog.view.kind, visibility: viewDialog.view.visibility, definition: viewDialog.view.definition }
              : viewDialog.mode === 'copy' && viewDialog.view
                ? { name: t('lists.views.copyOf', { name: viewDialog.view.name }), kind: viewDialog.view.kind, visibility: 'personal', definition: viewDialog.view.definition }
                : { name: '', kind, visibility: 'personal', definition: draft }
          }
          onSave={(v) =>
            viewDialog.mode === 'rename' && viewDialog.view
              ? saveView.mutate({ mode: 'rename', view: viewDialog.view, name: v.name, kind: v.kind, visibility: v.visibility, definition: v.definition })
              : saveView.mutate({ mode: viewDialog.mode, ...v })
          }
        />
      ) : null}
    </PageContainer>
  );
}

function RecordCards({ object, meta, columns, rows, showWorkspace, binMode }: { object: ObjectKey; meta: ObjectMeta; columns: FieldDef[]; rows: RecordRow[]; showWorkspace?: boolean; binMode?: boolean }) {
  const { t } = useTranslation();
  const scope = useRecordScope();
  const detailCols = columns.filter((c) => c.key !== meta.statusField).slice(0, 3);
  return (
    <ul className="divide-y sm:hidden">
      {rows.map((r) => {
        const st = meta.statusField ? statusOption(meta, r.values[meta.statusField]) : undefined;
        const body = (
          <>
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="truncate text-[13px] font-medium text-foreground">{r.title || t('records.common.untitled')}</p>
                <p className="font-mono text-[11px] text-muted-foreground">{r.code}</p>
                {showWorkspace && r.workspace ? (
                  <div className="mt-1">
                    <WorkspaceChip ws={r.workspace} />
                  </div>
                ) : null}
              </div>
              {st ? <Badge tone={st.tone}>{st.label}</Badge> : null}
            </div>
            {detailCols.length ? (
              <dl className="mt-1.5 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-xs">
                {detailCols.map((f) => (
                  <div key={f.key} className="contents">
                    <dt className="text-muted-foreground">{f.label}</dt>
                    <dd className="min-w-0 truncate text-foreground">
                      <FieldValue field={f} record={r} meta={meta} compact />
                    </dd>
                  </div>
                ))}
              </dl>
            ) : null}
          </>
        );
        return (
          <li key={r.id}>
            {binMode ? <div className="px-4 py-3">{body}</div> : <Link to={rowHref(scope, object, r)} className="block px-4 py-3 hover:bg-muted/50">{body}</Link>}
          </li>
        );
      })}
    </ul>
  );
}

function ListSkeleton({ columns }: { columns: number }) {
  return (
    <div aria-busy="true">
      {Array.from({ length: 8 }).map((_, i) => (
        <div key={i} className="flex items-center gap-6 border-b px-4 py-3 last:border-0">
          <div className="w-48 space-y-1.5">
            <Skeleton className="h-3.5 w-40" />
            <Skeleton className="h-3 w-20" />
          </div>
          {Array.from({ length: columns }).map((__, j) => (
            <Skeleton key={j} className="hidden h-3.5 flex-1 sm:block" />
          ))}
        </div>
      ))}
    </div>
  );
}
