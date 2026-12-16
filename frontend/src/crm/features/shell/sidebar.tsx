import { useTranslation } from 'react-i18next';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import { useEffect, useState } from 'react';
import { Building2, Check, ChevronRight, ChevronsLeft, ChevronsRight, ChevronsUpDown, Crown, LayoutGrid, Plus, Search } from 'lucide-react';
import type { Me, NavItem, WorkspaceContext } from '@crm/api/types';
import { isOwnerSession, workspaceHomePath } from '@crm/auth/session';
import { LogoMark } from '@crm/components/brand';
import { Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuTrigger, Tooltip } from '@crm/components/ui/menu';
import { Skeleton } from '@crm/components/ui/spinner';
import { cn, initials } from '@crm/lib/utils';
import { useUI } from '@crm/lib/ui-store';
import { navIcon } from './nav-icons';
import { EditLayoutButton, useLayout, type Device } from './ui-layout';
import { arrange, LOCKED_NAV } from '../../../navigation/layout-items';
import { UserMenu } from './user-menu';
import { setSelectedApp } from '@crm/features/workspace/selected-app';
import { FavoritesNav } from './live';

function isHere(path: string, pathname: string) {
  const p = path.split('?')[0]!;
  return pathname === p || pathname.startsWith(p + '/');
}

/**
 * Which section is open inside a business (D-174): one at a time, like an accordion. The
 * section of the page you are on opens (the first section when the page is in none);
 * opening another closes it, and the open one can be closed. In the owner console every
 * section stays open.
 */
function useOpenSection(groups: Array<{ name: string | null; items: NavItem[] }>, pathname: string) {
  const named = groups.filter((g) => g.name && g.items.some((i) => i.available));
  const here = named.find((g) => g.items.some((i) => i.available && isHere(i.path, pathname)))?.name ?? null;
  // undefined: not chosen yet; null: the person closed every section.
  const [chosen, setChosen] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    if (here) setChosen(here);
  }, [here]);
  const open = chosen === undefined ? here ?? named[0]?.name ?? null : chosen;
  return [open, setChosen] as const;
}

function groupNav(items: NavItem[]) {
  const groups: Array<{ name: string | null; items: NavItem[] }> = [];
  for (const item of items) {
    const name = item.group ?? null;
    let g = groups.find((x) => x.name === name);
    if (!g) {
      g = { name, items: [] };
      groups.push(g);
    }
    g.items.push(item);
  }
  return groups;
}

interface SidebarProps {
  me: Me;
  /** Owner console: /capabilities navigation. Workspace app: context.navigation. */
  navigation?: NavItem[];
  loading?: boolean;
  /** Set inside /crm/w/:ws — drives the header (workspace + role) and the switcher. */
  workspace?: WorkspaceContext;
  workspaceCode?: string;
  collapsed: boolean;
  onNavigate?: () => void;
  className?: string;
  /** API prefix of the CRM being shown ('/platform' or '/w/<code>'), for favorites. */
  apiPrefix?: string | null;
}

export function SidebarContent({ me, navigation, loading, workspace, workspaceCode, collapsed, onNavigate, className, apiPrefix }: SidebarProps) {
  const filteredPaths = (navigation ?? []).filter((n) => n.path.includes('?')).map((n) => n.path);
  // The business's own arrangement of the menu (D-130): order and hidden entries, per screen size.
  const { layout: navLayout } = useLayout(apiPrefix, 'nav');
  const arranged = navigation ? arrange(navigation, (n) => n.key, navLayout) : navigation;
  const menuGroups = (_d: Device) =>
    groupNav(navigation ?? []).map((g) => ({ title: g.name ?? 'Main', items: g.items.map((n) => ({ key: n.key, label: n.label })), locked: LOCKED_NAV }));
  const { t } = useTranslation();
  const toggleSidebar = useUI((s) => s.toggleSidebar);
  const setCommandOpen = useUI((s) => s.setCommandOpen);
  const isOwner = isOwnerSession(me);
  const primaryMembership = me.memberships.find((m) => !m.isPlatformWorkspace) ?? me.memberships[0];
  const inWorkspace = Boolean(workspaceCode);
  const location = useLocation();
  const navGroups = arranged ? groupNav(arranged) : [];
  // The main "New" button (D-176): a deal where the member sells, else a lead.
  const quickNew = (() => {
    const opp = navigation?.find((n) => n.key === 'opportunities' && n.available);
    if (opp) return { label: 'New deal', path: `${opp.path}?new=1` };
    const lead = navigation?.find((n) => n.key === 'leads' && n.available);
    return lead ? { label: 'New lead', path: `${lead.path}?new=1` } : null;
  })();
  const [openSection, setOpenSection] = useOpenSection(navGroups, location.pathname);
  // The first named section gets a divider above it, setting the sections apart from the main pages.
  const firstNamed = navGroups.find((g) => g.name && g.items.some((i) => i.available))?.name;
  const first = (name: string) => name === firstNamed;

  return (
    <div className={cn('flex h-full flex-col bg-sidebar', className)}>
      {/* Context header */}
      {inWorkspace ? (
        <>
          <WorkspaceHeader workspace={workspace} code={workspaceCode!} collapsed={collapsed} onNavigate={onNavigate} />
          <AppSwitcher workspace={workspace} code={workspaceCode!} collapsed={collapsed} onNavigate={onNavigate} />
        </>
      ) : (
        <div className={cn('flex h-14 shrink-0 items-center gap-2.5 border-b px-3', collapsed && 'justify-center px-2')}>
          <div className="relative">
            <LogoMark className="size-8" />
            {isOwner ? (
              <span className="absolute -bottom-1 -right-1 grid size-4 place-items-center rounded-full border-2 border-sidebar bg-amber-400 text-amber-950">
                <Crown className="size-2.5" aria-hidden />
              </span>
            ) : null}
          </div>
          {!collapsed ? (
            <div className="min-w-0 leading-tight">
              <p className="truncate text-[13px] font-semibold text-foreground">{isOwner ? t('brand.name') : primaryMembership?.workspaceName ?? t('brand.name')}</p>
              <p className="truncate text-xs text-muted-foreground">{isOwner ? t('brand.ownerConsole') : primaryMembership?.roleName ?? t('shell.workspace')}</p>
            </div>
          ) : null}
        </div>
      )}

      {/* Search */}
      <div className={cn('px-3 pt-3', collapsed && 'px-2')}>
        {collapsed ? (
          <Tooltip content={t('shell.search')}>
            <button
              type="button"
              onClick={() => setCommandOpen(true)}
              className="grid h-9 w-full place-items-center rounded-md border bg-background text-muted-foreground hover:bg-muted"
              aria-label={t('shell.search')}
            >
              <Search className="size-4" />
            </button>
          </Tooltip>
        ) : (
          <button
            type="button"
            onClick={() => setCommandOpen(true)}
            className="flex h-9 w-full items-center gap-2 rounded-md border bg-background px-2.5 text-[13px] text-muted-foreground shadow-sm transition-colors hover:border-muted-foreground/30"
          >
            <Search className="size-4" aria-hidden />
            <span className="flex-1 text-left">{t('shell.search')}</span>
            <kbd className="hidden rounded border bg-muted px-1.5 font-sans text-[11px] font-medium md:inline">⌘K</kbd>
          </button>
        )}
      </div>

      {inWorkspace && quickNew ? (
        <div className={cn('px-3 pt-3', collapsed && 'px-2')}>
          {(() => {
            const link = (
              <Link
                to={quickNew.path}
                onClick={onNavigate}
                className={cn(
                  'flex h-10 items-center gap-2 rounded-xl bg-primary px-3 text-[13px] font-semibold text-primary-foreground shadow-md shadow-primary/30 transition-[transform,box-shadow] hover:-translate-y-0.5 hover:shadow-lg hover:shadow-primary/30',
                  collapsed && 'justify-center px-0'
                )}
              >
                <Plus className="size-4" aria-hidden />
                {!collapsed ? <span className="flex-1">{quickNew.label}</span> : <span className="sr-only">{quickNew.label}</span>}
              </Link>
            );
            return collapsed ? <Tooltip content={quickNew.label}>{link}</Tooltip> : link;
          })()}
        </div>
      ) : null}

      {/* Navigation */}
      <nav className="crm-scroll flex-1 overflow-y-auto px-3 py-3" aria-label="Main">
        {apiPrefix ? <FavoritesNav prefix={apiPrefix} collapsed={collapsed} onNavigate={onNavigate} /> : null}
        {loading || !arranged ? (
          <div className="space-y-2 px-1">
            {Array.from({ length: 6 }).map((_, i) => (
              <Skeleton key={i} className="h-7" />
            ))}
          </div>
        ) : (
          navGroups.map((group) => {
            const items = group.items.filter((item) => item.available);
            if (!items.length) return null;
            // The owner console keeps every section open; a business shows one at a time.
            const open = collapsed || !group.name || !inWorkspace || openSection === group.name;
            return (
              <div
                key={group.name ?? 'root'}
                className={cn(inWorkspace && group.name && !collapsed ? 'mb-0.5' : open ? 'mb-4' : 'mb-1', 'last:mb-0', inWorkspace && group.name && !collapsed && first(group.name) && 'mt-3 border-t border-border/60 pt-3')}
              >
                {group.name && !collapsed && !inWorkspace ? (
                  <p className="mb-1 px-2 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground/80">{group.name}</p>
                ) : group.name && !collapsed ? (
                  <SectionHeader
                    name={group.name}
                    items={items}
                    open={open}
                    here={items.some((i) => isHere(i.path, location.pathname))}
                    onToggle={() => setOpenSection(open ? null : group.name)}
                  />
                ) : group.name && collapsed ? (
                  <div className="mx-2 mb-2 h-px bg-border" />
                ) : null}
                {group.name && !collapsed && inWorkspace ? (
                  // Opens and closes smoothly; the pages hang under a guide line (D-211).
                  <div className={cn('grid transition-[grid-template-rows,opacity] duration-300 ease-out', open ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0')}>
                    <div className="overflow-hidden" ref={(el) => { if (el) { if (open) el.removeAttribute('inert'); else el.setAttribute('inert', ''); } }}>
                      <ul className="ml-[22px] mt-1 space-y-0.5 border-l border-border/70 pb-1 pl-2">
                        {items.map((item) => (
                          <li key={item.key}>
                            <SidebarLink item={item} collapsed={collapsed} onNavigate={onNavigate} filtered={filteredPaths} />
                          </li>
                        ))}
                      </ul>
                    </div>
                  </div>
                ) : open ? (
                  <ul className="space-y-0.5">
                    {items.map((item) => (
                      <li key={item.key}>
                        <SidebarLink item={item} collapsed={collapsed} onNavigate={onNavigate} filtered={filteredPaths} />
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            );
          })
        )}
      </nav>

      {/* Footer */}
      <div className={cn('shrink-0 border-t p-2', collapsed && 'flex flex-col items-center gap-1')}>
        {workspace?.viewerIsOwner ? <OwnerConsoleLink workspaceId={workspace.workspace.id} collapsed={collapsed} onNavigate={onNavigate} /> : null}
        <UserMenu me={me} collapsed={collapsed} />
        <EditLayoutButton
          prefix={apiPrefix}
          surface="nav"
          title="Edit menu"
          label="Edit menu"
          groups={menuGroups}
          compact={collapsed}
          className={collapsed ? 'mt-1 hidden size-9 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground md:grid' : 'mt-1 w-full justify-start border-0 px-2 text-xs font-normal text-muted-foreground shadow-none'}
        />
        <button
          type="button"
          onClick={toggleSidebar}
          className={cn(
            'mt-1 hidden h-8 items-center gap-2 rounded-md px-2 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground md:flex',
            collapsed ? 'w-9 justify-center' : 'w-full'
          )}
          aria-label={collapsed ? t('shell.expand') : t('shell.collapse')}
        >
          {collapsed ? <ChevronsRight className="size-4" /> : <ChevronsLeft className="size-4" />}
          {!collapsed ? t('shell.collapse') : null}
        </button>
      </div>
    </div>
  );
}

/** Each section's own colour and picture (D-211): by its name, else its first page's icon. */
const TINTS = [
  'bg-sky-500/12 text-sky-600 dark:text-sky-300',
  'bg-violet-500/12 text-violet-600 dark:text-violet-300',
  'bg-emerald-500/12 text-emerald-600 dark:text-emerald-300',
  'bg-amber-500/15 text-amber-600 dark:text-amber-300',
  'bg-rose-500/12 text-rose-600 dark:text-rose-300',
  'bg-indigo-500/12 text-indigo-600 dark:text-indigo-300',
  'bg-teal-500/12 text-teal-600 dark:text-teal-300',
  'bg-orange-500/12 text-orange-600 dark:text-orange-300',
  'bg-fuchsia-500/12 text-fuchsia-600 dark:text-fuchsia-300',
  'bg-cyan-500/12 text-cyan-600 dark:text-cyan-300',
];
const SECTION_LOOK: Array<[RegExp, string, number]> = [
  [/journey|customer(?! care)|contact|people/i, 'users', 0],
  [/product|stock|inventory|catalog/i, 'package', 7],
  [/follow/i, 'calendar-clock', 3],
  [/sales op/i, 'sliders', 5],
  [/dealer/i, 'store', 6],
  [/^sales|deal|pipeline|selling/i, 'trending-up', 2],
  [/care|support|ticket|case/i, 'life-buoy', 4],
  [/service|workshop|repair/i, 'wrench', 9],
  [/purchas|vendor|supplier/i, 'truck', 7],
  [/financ|account(?!$)|billing|payment|money/i, 'banknote', 2],
  [/analytic|report|insight/i, 'bar-chart-3', 5],
  [/automat|workflow/i, 'workflow', 8],
  [/setting|admin|setup/i, 'settings', 9],
  [/^account$|profile|me$/i, 'id-card', 1],
  [/operation/i, 'clipboard', 6],
  [/legal|law|case/i, 'scale', 1],
  [/market|campaign/i, 'megaphone', 8],
];
function sectionLook(name: string, items: NavItem[]) {
  const hit = SECTION_LOOK.find(([re]) => re.test(name));
  let hash = 0;
  for (const ch of name) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  const icon = hit ? navIcon(hit[1]) : navIcon(items[0]?.icon ?? '');
  const tint = TINTS[(hit ? hit[2] : hash) % TINTS.length]!;
  return { Icon: icon, tint };
}

function SectionHeader({ name, items, open, here, onToggle }: { name: string; items: NavItem[]; open: boolean; here: boolean; onToggle: () => void }) {
  const { Icon, tint } = sectionLook(name, items);
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={open}
      className={cn(
        'group/fold flex h-9 w-full items-center gap-2.5 rounded-xl px-1.5 text-left text-[13px] font-medium outline-none transition-colors duration-200',
        'focus-visible:ring-2 focus-visible:ring-primary/40',
        open ? 'bg-muted/70 text-foreground' : 'text-foreground/75 hover:bg-muted hover:text-foreground'
      )}
    >
      <span className={cn('grid size-6 shrink-0 place-items-center rounded-lg transition-transform duration-200 group-hover/fold:scale-105', tint)}>
        <Icon className="size-3.5" aria-hidden />
      </span>
      <span className={cn('min-w-0 flex-1 truncate', (open || here) && 'font-semibold text-foreground')}>{name}</span>
      {here && !open ? <span className="size-1.5 shrink-0 rounded-full bg-primary" aria-label="You are here" /> : null}
      <span className="min-w-[20px] shrink-0 rounded-full bg-muted px-1.5 text-center text-[11px] font-medium tabular-nums text-muted-foreground group-hover/fold:bg-background">
        {items.length}
      </span>
      <ChevronRight className={cn('size-3.5 shrink-0 text-muted-foreground transition-transform duration-300', open && 'rotate-90')} aria-hidden />
    </button>
  );
}

function SidebarLink({ item, collapsed, onNavigate, filtered }: { item: NavItem; collapsed: boolean; onNavigate?: () => void; filtered: string[] }) {
  const location = useLocation();
  const Icon = navIcon(item.icon);
  // "Vendors" is the accounts list through a fixed filter (D-117): it is the active entry
  // only while the address carries that filter, and then "Accounts" is not.
  const [path, query] = item.path.split('?');
  const carries = (q: string) => [...new URLSearchParams(q)].every(([k, v]) => new URLSearchParams(location.search).get(k) === v);
  const onPath = location.pathname === path || location.pathname.startsWith(path + '/');
  const override = query ? onPath && location.pathname === path && carries(query) : onPath && location.pathname === path && filtered.some((f) => f.split('?')[0] === path && carries(f.split('?')[1])) ? false : undefined;
  const link = (
    <NavLink
      to={item.path}
      onClick={onNavigate}
      // A page stays lit on its records too (/quotes/123); only the dashboard needs an exact match.
      end={item.key === 'home' || item.path.endsWith('/home')}
      className={({ isActive: routeActive }) => {
        const isActive = override ?? routeActive;
        return cn(
          'group flex h-9 items-center gap-2.5 rounded-xl px-2.5 text-[13px] font-medium transition-[background-color,color,box-shadow,transform] duration-200',
          collapsed && 'mx-auto w-10 justify-center px-0',
          isActive
            ? 'bg-sidebar-active text-sidebar-active-foreground shadow-lift'
            : item.available
              ? 'text-foreground/75 hover:translate-x-0.5 hover:bg-muted hover:text-foreground'
              : 'text-muted-foreground/70 hover:bg-muted hover:text-muted-foreground'
        );
      }}
    >
      <Icon className="size-4 shrink-0" aria-hidden />
      {!collapsed ? (
        <>
          <span className="flex-1 truncate">{item.label}</span>
        </>
      ) : (
        <span className="sr-only">{item.label}</span>
      )}
    </NavLink>
  );
  // The tooltip gets its own wrapper: given the link itself, it would turn its className function into text.
  return collapsed ? <Tooltip content={item.label}><span className="block">{link}</span></Tooltip> : link;
}

function WorkspaceAvatar({ name, className }: { name: string; className?: string }) {
  return (
    <span className={cn('grid size-8 shrink-0 place-items-center rounded-lg bg-primary text-[12px] font-semibold text-primary-foreground shadow-sm shadow-primary/20', className)} aria-hidden>
      {initials(name) || '·'}
    </span>
  );
}

/** Workspace name + role; a switcher menu when the member belongs to more than one workspace. */
function WorkspaceHeader({ workspace, code, collapsed, onNavigate }: { workspace?: WorkspaceContext; code: string; collapsed: boolean; onNavigate?: () => void }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const name = workspace?.workspace.name ?? '';
  const role = workspace?.viewerIsOwner ? t('workspaceApp.owner.role') : (workspace?.role?.name ?? t('workspaceApp.shell.member'));
  // `workspaces` may or may not include the current one; keep one entry per code, current first.
  const options = workspace
    ? [{ code, name }, ...workspace.workspaces.filter((w) => w.code !== code && w.code !== workspace.workspace.code)]
    : [];
  // Members can always get to "Your businesses" (switch, or create another one).
  const switchable = options.length > 0 && !workspace?.viewerIsOwner;

  const body = (
    <>
      {workspace ? <WorkspaceAvatar name={name} /> : <Skeleton className="size-8 rounded-lg" />}
      {!collapsed ? (
        <span className="min-w-0 flex-1 text-left leading-tight">
          {workspace ? (
            <>
              <span className="block truncate text-[13px] font-semibold text-foreground">{name}</span>
              <span className="block truncate text-xs text-muted-foreground">{role}</span>
            </>
          ) : (
            <>
              <Skeleton className="h-3.5 w-28" />
              <Skeleton className="mt-1 h-3 w-16" />
            </>
          )}
        </span>
      ) : null}
      {switchable && !collapsed ? <ChevronsUpDown className="size-4 shrink-0 text-muted-foreground" aria-hidden /> : null}
    </>
  );

  const shell = cn('flex h-14 shrink-0 items-center border-b px-3', collapsed && 'justify-center px-2');
  if (!switchable) {
    return (
      <div className={shell}>
        <div className={cn('flex min-w-0 flex-1 items-center gap-2.5', collapsed && 'flex-none')} title={collapsed ? `${name} · ${role}` : undefined}>
          {body}
        </div>
      </div>
    );
  }
  return (
    <div className={shell}>
      <Menu>
        <MenuTrigger asChild>
          <button
            type="button"
            className={cn(
              'flex min-w-0 items-center gap-2.5 rounded-md p-1 transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:bg-muted',
              collapsed ? 'flex-none' : '-mx-1 flex-1'
            )}
            aria-label={t('workspaceApp.shell.workspaceMenu', { name })}
          >
            {body}
          </button>
        </MenuTrigger>
        <MenuContent align="start" className="w-64">
          <MenuLabel>{t('workspaceApp.shell.switchWorkspace')}</MenuLabel>
          {options.map((w) => {
            const current = w.code === code;
            return (
              <MenuItem
                key={w.code}
                onSelect={() => {
                  if (current) return;
                  onNavigate?.();
                  navigate(workspaceHomePath(w.code));
                }}
                aria-current={current ? 'true' : undefined}
              >
                <WorkspaceAvatar name={w.name} className="size-6 rounded-md text-[10px]" />
                <span className="min-w-0 flex-1 truncate">{w.name}</span>
                {current ? <Check className="!text-primary" aria-label={t('workspaceApp.shell.currentWorkspace')} /> : null}
              </MenuItem>
            );
          })}
          <MenuSeparator />
          <MenuItem
            onSelect={() => {
              onNavigate?.();
              navigate('/crm/businesses');
            }}
          >
            <Building2 />
            <span className="min-w-0 flex-1 truncate">All businesses</span>
          </MenuItem>
          <MenuItem
            onSelect={() => {
              onNavigate?.();
              // Add business: its own URL and team (D-158).
              navigate('/crm/businesses?new=1&add=1');
            }}
          >
            <Plus />
            <span className="min-w-0 flex-1 truncate">New business</span>
          </MenuItem>
        </MenuContent>
      </Menu>
    </div>
  );
}

/** Owner viewing a customer workspace: one click back to the console. */
function OwnerConsoleLink({ workspaceId, collapsed, onNavigate }: { workspaceId: string; collapsed: boolean; onNavigate?: () => void }) {
  const { t } = useTranslation();
  const link = (
    <Link
      to={`/crm/owner/workspaces/${encodeURIComponent(workspaceId)}`}
      onClick={onNavigate}
      className={cn(
        'mb-1 flex h-8 items-center gap-2 rounded-md px-2 text-[13px] font-medium text-amber-900 transition-colors hover:bg-amber-100 dark:text-amber-200 dark:hover:bg-amber-400/10',
        collapsed ? 'w-9 justify-center px-0' : 'w-full'
      )}
    >
      <Crown className="size-4 shrink-0" aria-hidden />
      {collapsed ? <span className="sr-only">{t('workspaceApp.owner.console')}</span> : <span className="truncate">{t('workspaceApp.owner.console')}</span>}
    </Link>
  );
  return collapsed ? <Tooltip content={t('workspaceApp.owner.console')}>{link}</Tooltip> : link;
}

/** Apps of a product (D-73), like Salesforce's App Launcher: switching changes the menu, records are shared. */
function AppSwitcher({ workspace, code, collapsed, onNavigate }: { workspace?: WorkspaceContext; code: string; collapsed: boolean; onNavigate?: () => void }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const apps = workspace?.apps ?? [];
  if (apps.length < 2) return null;
  const current = apps.find((a) => a.key === workspace?.app);
  const currentName = current?.name ?? t('shell.apps.all');
  const pick = (key: string) => {
    if (key === (current?.key ?? 'all')) return;
    setSelectedApp(code, key);
    onNavigate?.();
    navigate(workspaceHomePath(code));
  };
  const trigger = (
    <button
      type="button"
      className={cn(
        'flex w-full items-center gap-2 rounded-md border bg-background px-2 py-1.5 text-left shadow-sm transition-colors hover:bg-muted data-[state=open]:bg-muted',
        collapsed && 'justify-center px-0'
      )}
      aria-label={t('shell.apps.switch', { name: currentName })}
    >
      <LayoutGrid className="size-4 shrink-0 text-primary" aria-hidden />
      {!collapsed ? (
        <>
          <span className="min-w-0 flex-1">
            <span className="block text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">{t('shell.apps.label')}</span>
            <span className="block truncate text-[13px] font-medium text-foreground">{currentName}</span>
          </span>
          <ChevronsUpDown className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        </>
      ) : null}
    </button>
  );
  return (
    <div className={cn('px-3 pt-3', collapsed && 'px-2')}>
      <Menu>
        <MenuTrigger asChild>{trigger}</MenuTrigger>
        <MenuContent align="start" className="w-64">
          <MenuLabel>{t('shell.apps.title')}</MenuLabel>
          <MenuItem aria-current={!current ? 'true' : undefined} onSelect={() => pick('all')}>
            <span className="grid size-6 place-items-center rounded-md bg-muted text-muted-foreground">
              <LayoutGrid className="size-3.5" aria-hidden />
            </span>
            <span className="min-w-0 flex-1 truncate">{t('shell.apps.all')}</span>
            {!current ? <Check className="!text-primary" aria-label={t('shell.apps.current')} /> : null}
          </MenuItem>
          {apps.map((a) => {
            const on = a.key === current?.key;
            return (
              <MenuItem key={a.key} aria-current={on ? 'true' : undefined} onSelect={() => pick(a.key)}>
                <span className="grid size-6 place-items-center rounded-md text-[10px] font-semibold text-white" style={{ background: a.accentColor || 'hsl(var(--primary))' }}>
                  {initials(a.name)}
                </span>
                <span className="min-w-0 flex-1 truncate">{a.name}</span>
                {on ? <Check className="!text-primary" aria-label={t('shell.apps.current')} /> : null}
              </MenuItem>
            );
          })}
          <p className="px-2 pb-1.5 pt-1 text-[11px] text-muted-foreground">{t('shell.apps.hint')}</p>
        </MenuContent>
      </Menu>
    </div>
  );
}
