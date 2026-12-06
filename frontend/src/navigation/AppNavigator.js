import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { View, StyleSheet, PanResponder, Platform } from 'react-native';
import { useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useCrm } from '../context/CrmContext';
import { colors } from '../theme';
import { Layout } from '../components/Layout';
import { TabBar } from '../components/TabBar';
import { ScreenLoader } from '../components/Loader';
import { fetchListing } from '../services/api';
import { parseRoute, paths } from './routes';

import { SearchScreen } from '../screens/user/SearchScreen';
import { BusinessDetailsScreen } from '../screens/user/BusinessDetailsScreen';
import { SavedCardsScreen } from '../screens/user/SavedCardsScreen';
import { SavedCardDetailScreen } from '../screens/user/SavedCardDetailScreen';
import { SharedCardScreen } from '../screens/user/SharedCardScreen';
import { ScanCardScreen } from '../screens/user/ScanCardScreen';
import { ProfileScreen } from '../screens/user/ProfileScreen';
import { MyBusinessHubScreen } from '../screens/user/MyBusinessHubScreen';
import { SupportHubScreen } from '../screens/user/SupportHubScreen';
import { SupportRequestScreen } from '../screens/user/SupportRequestScreen';
import { SupportTicketsScreen } from '../screens/user/SupportTicketsScreen';
import { SupportTicketDetailScreen } from '../screens/user/SupportTicketDetailScreen';
import { CrmHomeScreen } from '../screens/crm/CrmHomeScreen';
import { CrmModulesScreen } from '../screens/crm/CrmModulesScreen';
import { BillingScreen } from '../screens/crm/BillingScreen';
import { RecordListScreen } from '../screens/crm/RecordListScreen';
import { RecordDetailScreen } from '../screens/crm/RecordDetailScreen';
import { RecordFormScreen } from '../screens/crm/RecordFormScreen';
import { BusinessGate, BusinessSwitcher } from '../screens/crm/BusinessScreens';
import { WelcomeTour } from '../screens/crm/GettingStarted';
import { SectionTabs } from '../screens/crm/SectionTabs';
import { sectionOf, sectionObjects } from '../screens/crm/sections';
import { AppHeader } from '../components/AppHeader';
import { SideDrawer } from '../screens/crm/SideDrawer';
import { CrmSearchScreen } from '../screens/crm/CrmSearchScreen';
import { SettingsScreen } from '../screens/crm/SettingsScreen';
import { ApprovalsScreen } from '../screens/crm/ApprovalsScreen';
import { TeamWorkScreen } from '../screens/crm/TeamWorkScreen';
import { WhatsAppChatScreen } from '../screens/crm/WhatsAppChatScreen';
import { MOBILE_V2 } from './flags';
import { useMobileShell } from './useMobileShell';

// iOS has its own edge swipe for Back; there the drawer opens from the avatar only.
const IOS_WEB = typeof navigator !== 'undefined' && /iPhone|iPad|iPod/.test(navigator.userAgent || '');

/**
 * The phone layout. The address bar is the navigation state (D-104): every screen has a
 * URL, the same URL the desktop CRM uses for the same thing, so links, reload and the
 * browser's Back button all work.
 *
 * Bottom tabs: Home · My CRM · Scan · My Cards · Browse.
 */
export function AppNavigator() {
  const { isAuthenticated, authReady, savedCards, logout, user } = useAuth();
  const { status, businesses, activeCode, switchBusiness, has } = useCrm();
  const location = useLocation();
  const navigate = useNavigate();
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const { tabs: shellTabs, ctx: shell, industry } = useMobileShell();
  // Things a URL can't carry: a listing or ticket picked from a list, a form's prefill.
  const memory = useRef({ listings: {}, tickets: {}, prefill: {}, steps: 0 });
  const [, bump] = useState(0);

  const route = useMemo(() => parseRoute(location.pathname, location.search), [location.pathname, location.search]);

  const go = useCallback((to, opts) => {
    memory.current.steps += opts?.replace ? 0 : 1;
    navigate(to, opts);
  }, [navigate]);

  /** Back: the previous screen when we came from one, otherwise the screen above this one. */
  const back = useCallback((fallback) => {
    if (memory.current.steps > 0) {
      memory.current.steps -= 1;
      navigate(-1);
    } else {
      navigate(fallback, { replace: true });
    }
  }, [navigate]);

  // The drawer adds a history step, so the phone's Back button closes it first (D-193).
  const openDrawer = useCallback(() => {
    try {
      window.history.pushState({ ...(window.history.state || {}), cfDrawer: true }, '');
    } catch (e) {
      // no history: the drawer just opens
    }
    setDrawerOpen(true);
  }, []);
  useEffect(() => {
    const onPop = () => setDrawerOpen(false);
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  const closeDrawer = useCallback(() => {
    if (window.history.state?.cfDrawer) window.history.back();
    else setDrawerOpen(false);
  }, []);
  /** Go somewhere from the drawer: its history step is replaced by the new screen. */
  const fromDrawer = useCallback((to) => {
    setDrawerOpen(false);
    if (window.history.state?.cfDrawer) {
      memory.current.steps += 1;
      navigate(to, { replace: true });
    } else {
      go(to);
    }
  }, [navigate, go]);
  // A swipe from the left edge opens the drawer (not on iOS, where that swipe means Back).
  const edge = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: (_, g) => g.dx > 8,
    onPanResponderRelease: (_, g) => {
      if (g.dx > 40 && Math.abs(g.dy) < 60) openDrawer();
    }
  }), [openDrawer]);

  // The business in the URL is the open business.
  const urlCode = route?.code || '';
  const isMember = urlCode ? businesses.some((b) => b.code === urlCode) : true;
  useEffect(() => {
    if (status !== 'ready' || !urlCode) return;
    if (isMember && urlCode !== activeCode) switchBusiness(urlCode);
    if (!isMember) navigate(activeCode ? paths.home(activeCode) : paths.businesses, { replace: true });
  }, [status, urlCode, isMember, activeCode, switchBusiness, navigate]);

  // "/" (and the sign-in address, once signed in) is the open business's Home.
  useEffect(() => {
    if (!isAuthenticated || status !== 'ready' || !route) return;
    if (route.name === 'root' || (route.name === 'businesses' && businesses.length > 0 && !route.create)) {
      navigate(activeCode ? paths.home(activeCode) : paths.businesses, { replace: true });
    }
  }, [isAuthenticated, status, route, activeCode, businesses.length, navigate]);

  // A listing opened by link: load it once.
  const listingId = route?.name === 'listing' ? route.id : '';
  useEffect(() => {
    if (!listingId || memory.current.listings[listingId]) return;
    fetchListing(listingId)
      .then((biz) => {
        memory.current.listings[listingId] = biz;
        bump((n) => n + 1);
      })
      .catch(() => navigate(paths.browse, { replace: true }));
  }, [listingId, navigate]);

  // The tab title says where you are, as on the desktop.
  const activeName = businesses.find((b) => b.code === activeCode)?.name || '';
  useEffect(() => {
    const names = { home: 'Home', menu: 'My CRM', cards: 'My Cards', card: 'Business card', scan: 'Scan a card', browse: 'Browse', listing: 'Listing',
      mybusiness: 'My business', profile: 'Profile', support: 'Support', businesses: 'Your businesses', share: 'Shared card' };
    const what = route ? names[route.name] || (route.object ? route.object.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase()) : '') : '';
    document.title = [what, activeName, "Cogniz CRM"].filter(Boolean).join(' · ');
  }, [route, activeName]);

  const code = activeCode;
  const openRecord = useCallback((object, id) => go(paths.detail(code, object, id)), [go, code]);
  const openList = useCallback((object, opts) => go(paths.list(code, object, typeof opts === 'string' ? opts : opts?.q)), [go, code]);
  const openCreate = useCallback((object, prefill) => {
    let key = '';
    if (prefill) {
      key = Math.random().toString(36).slice(2, 10);
      memory.current.prefill[key] = prefill;
    }
    go(paths.create(code, object, key));
  }, [go, code]);
  const openListing = useCallback((biz) => {
    memory.current.listings[biz.id] = biz;
    go(paths.listing(biz.id));
  }, [go]);
  const openCard = useCallback((card) => go(paths.card(code || '-', card.id)), [go, code]);

  // A shared-card link is public: no sign-in needed.
  if (route?.name === 'share') {
    return (
      <Layout>
        <SharedCardScreen cardId={route.id} onDone={() => navigate('/', { replace: true })} />
      </Layout>
    );
  }

  if (!authReady || !isAuthenticated || !route) {
    return (
      <Layout>
        <ScreenLoader message="Opening your workspace…" subMessage="" />
      </Layout>
    );
  }

  // The five footer tabs (D-191): Home, or the first list of a group this person can open.
  const selectTab = (tabId) => {
    if (tabId === 'home' || tabId === 'user_dashboard') return go(code ? paths.home(code) : paths.businesses);
    const first = sectionObjects(tabId, has, shell)[0];
    if (first && code) go(paths.list(code, first));
    else if (tabId === 'user_profile') go(paths.profile);
    else go(code ? paths.menu(code) : paths.businesses);
  };
  const homePath = code ? paths.home(code) : paths.businesses;
  const menuPath = code ? paths.menu(code) : paths.businesses;
  let tab = 'home';
  let hideTabs = false;
  let screen = null;
  let withHeader = false; // v2: the header with search and the bell (Home and lists)
  const openPath = (path) => go(path);

  switch (route.name) {
    case 'menu':
      tab = 'home';
      withHeader = true;
      screen = (
        <BusinessGate>
          <CrmModulesScreen
            onOpenSwitcher={() => setSwitcherOpen(true)}
            onOpenList={openList}
            onOpenPath={(path) => go(path)}
            onOpenRecord={openRecord}
            onOpenCards={() => go(paths.cards(code))}
            onOpenListing={() => go(paths.myBusiness(code))}
            onOpenTeam={() => go(paths.team(code))}
            onOpenBusinessProfile={() => go(paths.businessProfile(code))}
            onOpenBilling={() => go(paths.billing(code))}
          />
        </BusinessGate>
      );
      break;
    case 'search':
      hideTabs = true;
      screen = (
        <BusinessGate>
          <CrmSearchScreen
            key={`${route.code}-${route.voice ? 'v' : ''}`}
            initialQuery={route.q}
            startVoice={route.voice}
            industry={industry}
            onBack={() => back(homePath)}
            onOpenRecord={openRecord}
            onOpenList={(object, q) => go(paths.list(code, object, q))}
            onOpenPath={openPath}
            onCreate={(object, prefill) => openCreate(object, prefill)}
          />
        </BusinessGate>
      );
      break;
    case 'settings':
      hideTabs = true;
      screen = (
        <BusinessGate>
          <SettingsScreen
            onBack={() => back(homePath)}
            onOpenPath={openPath}
            onOpenBilling={() => go(paths.billing(code))}
            onOpenProfile={() => go(paths.profile)}
            onOpenListing={() => go(paths.myBusiness(code))}
            onOpenHelp={() => go(paths.support('hub'))}
          />
        </BusinessGate>
      );
      break;
    case 'approvals':
      hideTabs = true;
      screen = (
        <BusinessGate>
          <ApprovalsScreen onBack={() => back(homePath)} onOpenRecord={openRecord} />
        </BusinessGate>
      );
      break;
    case 'wachat':
      hideTabs = true;
      screen = (
        <BusinessGate>
          <WhatsAppChatScreen
            key={`${route.code}-${route.object}-${route.id}`}
            object={route.object}
            id={route.id}
            onBack={() => back(paths.detail(code, route.object, route.id))}
            onOpenSettings={() => go(`/crm/w/${encodeURIComponent(code)}/settings/whatsapp`)}
          />
        </BusinessGate>
      );
      break;
    case 'work':
      screen = (
        <BusinessGate>
          <TeamWorkScreen onBack={() => back(homePath)} onOpenRecord={openRecord} />
        </BusinessGate>
      );
      break;
    case 'billing':
      tab = 'home';
      hideTabs = true;
      screen = (
        <BusinessGate>
          <BillingScreen key={route.code} onBack={() => back(menuPath)} />
        </BusinessGate>
      );
      break;
    case 'list': {
      tab = sectionOf(route.object, shell) || 'home';
      withHeader = true;
      const siblings = sectionObjects(sectionOf(route.object, shell), has, shell);
      const atTab = siblings.includes(route.object) && !route.q && !route.preset;
      screen = (
        <BusinessGate>
          <RecordListScreen
            key={`${route.code}-${route.object}-${route.preset?.value || ''}`}
            object={route.object}
            initialQuery={route.q}
            preset={route.preset}
            onBack={atTab ? null : () => back(menuPath)}
            onOpenRecord={openRecord}
            onCreate={(object, prefill) => openCreate(object, prefill)}
            tabs={atTab ? <SectionTabs objects={siblings} current={route.object} onPick={(o) => navigate(paths.list(code, o), { replace: true })} /> : null}
          />
        </BusinessGate>
      );
      break;
    }
    case 'detail':
      tab = sectionOf(route.object, shell) || 'home';
      screen = (
        <BusinessGate>
          <RecordDetailScreen
            key={`${route.code}-${route.object}-${route.id}`}
            object={route.object}
            id={route.id}
            onBack={() => back(paths.list(code, route.object))}
            onEdit={(object, id) => go(paths.edit(code, object, id))}
            onOpenRecord={openRecord}
            onCreateRelated={(object, prefill) => openCreate(object, prefill)}
            onOpenCard={(cardId) => go(paths.card(code, cardId))}
            onDeleted={() => navigate(paths.list(code, route.object), { replace: true })}
            onOpenList={(object) => go(paths.list(code, object))}
            onOpenWhatsApp={(object, id) => go(paths.waChat(code, object, id))}
          />
        </BusinessGate>
      );
      break;
    case 'form': {
      tab = sectionOf(route.object, shell) || 'home';
      hideTabs = true;
      const prefill = memory.current.prefill[route.prefill] || {};
      screen = (
        <BusinessGate>
          <RecordFormScreen
            key={`${route.code}-${route.object}-${route.id || 'new'}-${route.prefill || ''}`}
            object={route.object}
            id={route.id}
            initialValues={prefill.values}
            initialLookups={prefill.lookups}
            onBack={() => back(route.id ? paths.detail(code, route.object, route.id) : paths.list(code, route.object))}
            // The saved record replaces the form in history, so Back doesn't reopen the form.
            onSaved={(row) => navigate(paths.detail(code, route.object, route.id || row?.id), { replace: true })}
          />
        </BusinessGate>
      );
      break;
    }
    case 'cards':
      tab = 'user_vault';
      screen = <SavedCardsScreen onScanNewCard={() => go(paths.scan(code || '-'))} onSelectCard={openCard} />;
      break;
    case 'card': {
      tab = 'user_vault';
      const card = savedCards.find((c) => String(c.id) === String(route.id));
      screen = card ? (
        <SavedCardDetailScreen
          key={card.id}
          card={card}
          onBack={() => back(paths.cards(code || '-'))}
          onHome={() => go(homePath)}
          onUpdated={() => {}}
          onDeleted={() => navigate(paths.cards(code || '-'), { replace: true })}
          onOpenRecord={openRecord}
        />
      ) : (
        <SavedCardsScreen onScanNewCard={() => go(paths.scan(code || '-'))} onSelectCard={openCard} />
      );
      break;
    }
    case 'scan':
      tab = 'user_scan';
      hideTabs = true;
      screen = (
        <ScanCardScreen
          onCardSaved={(card) => navigate(card?.id ? paths.card(code || '-', card.id) : paths.cards(code || '-'), { replace: true })}
          onBack={() => back(homePath)}
        />
      );
      break;
    case 'mybusiness':
      tab = 'user_crm';
      screen = <MyBusinessHubScreen onSelectBusiness={openListing} onBack={() => back(menuPath)} onNewBusiness={() => setSwitcherOpen(true)} />;
      break;
    case 'browse':
      tab = 'user_search';
      screen = <SearchScreen onSelectBusiness={openListing} />;
      break;
    case 'listing': {
      tab = 'user_search';
      const biz = memory.current.listings[route.id];
      screen = biz ? (
        <BusinessDetailsScreen
          key={route.id}
          business={biz}
          onBack={() => back(paths.browse)}
          onHome={() => go(homePath)}
          onOpenRecord={openRecord}
          onBusinessUpdated={(next) => {
            memory.current.listings[route.id] = next;
            bump((n) => n + 1);
          }}
        />
      ) : (
        <ScreenLoader message="Opening the listing…" subMessage="" />
      );
      break;
    }
    case 'profile':
      hideTabs = true;
      screen = (
        <ProfileScreen
          onNavigate={selectTab}
          onBack={() => back(homePath)}
          onSignOut={logout}
          onOpenListing={openListing}
          onOpenBusiness={(bizCode) => go(paths.home(bizCode))}
          onNewBusiness={() => setSwitcherOpen(true)}
        />
      );
      break;
    case 'support': {
      hideTabs = true;
      const ticket = memory.current.tickets[route.id];
      if (route.view === 'request') {
        screen = <SupportRequestScreen onBack={() => back(paths.support('hub'))} onViewTickets={() => go(paths.support('tickets'))} />;
      } else if (route.view === 'tickets' || (route.view === 'detail' && !ticket)) {
        screen = (
          <SupportTicketsScreen
            onBack={() => back(paths.support('hub'))}
            onNewRequest={() => go(paths.support('request'))}
            onSelectTicket={(t) => {
              memory.current.tickets[t.id] = t;
              go(paths.support('detail', t.id));
            }}
          />
        );
      } else if (route.view === 'detail') {
        screen = <SupportTicketDetailScreen ticket={ticket} onBack={() => back(paths.support('tickets'))} />;
      } else {
        screen = <SupportHubScreen onBack={() => back(paths.profile)} onNewRequest={() => go(paths.support('request'))} onMyTickets={() => go(paths.support('tickets'))} />;
      }
      break;
    }
    case 'businesses':
    case 'root':
    case 'home':
    default:
      tab = 'home';
      withHeader = true;
      screen = (
        <BusinessGate>
          <CrmHomeScreen
            onOpenSettings={() => go(menuPath)}
            onOpenWork={() => go(paths.work(code))}
            onOpenApprovals={() => go(paths.approvals(code))}
            onOpenPath={openPath}
            key={route.code || 'home'}
            onOpenProfile={() => go(paths.profile)}
            onOpenSwitcher={() => setSwitcherOpen(true)}
            onOpenList={(object, q) => openList(object, q)}
            onCreate={(object, prefill) => openCreate(object, prefill)}
            onOpenRecord={openRecord}
            onScan={() => go(paths.scan(code))}
            onStart={(where) => {
              if (where === 'lead') openCreate('leads');
              else if (where === 'scan') go(paths.scan(code));
              else if (where === 'task') openCreate('tasks');
              else if (where === 'business') go(paths.businessProfile(code));
              else if (where === 'team') go(paths.team(code));
              else if (where === 'account') go(paths.profile);
            }}
          />
        </BusinessGate>
      );
  }

  return (
    <>
      <Layout
        header={MOBILE_V2 && withHeader && code ? (
          <AppHeader
            industry={industry}
            onOpenDrawer={openDrawer}
            onOpenSearch={(opts) => go(paths.search(code, '', opts?.voice))}
            onOpenLink={(link) => go(link)}
          />
        ) : null}
        footer={hideTabs ? null : <TabBar currentTab={tab} onSelectTab={selectTab} />}
      >
        <View style={styles.stack}>
          {screen}
          {MOBILE_V2 && withHeader && code && !IOS_WEB && Platform.OS === 'web' ? <View style={styles.edge} {...edge.panHandlers} /> : null}
        </View>
      </Layout>

      {MOBILE_V2 && code ? (
        <SideDrawer
          visible={drawerOpen}
          tabs={shellTabs}
          onClose={closeDrawer}
          onOpenPath={(path) => fromDrawer(path)}
          onOpenRecordPath={(fav) => fromDrawer(fav.path)}
          onOpenSwitcher={() => { closeDrawer(); setSwitcherOpen(true); }}
          onOpenSettings={() => fromDrawer(paths.settings(code))}
          onOpenBilling={() => fromDrawer(paths.billing(code))}
          onOpenHelp={() => fromDrawer(paths.support('hub'))}
          onSignOut={() => { setDrawerOpen(false); logout(); }}
        />
      ) : null}

      {/* First sign-in on this device: a short tour (once the person has a business). */}
      {businesses.length > 0 ? <WelcomeTour userId={user?.id} /> : null}

      <BusinessSwitcher
        visible={switcherOpen}
        onClose={() => setSwitcherOpen(false)}
        onSwitched={(nextCode) => go(paths.home(nextCode))}
      />

    </>
  );
}

const styles = StyleSheet.create({
  stack: { flex: 1 },
  // A thin strip on the left edge that catches the swipe to open the drawer.
  edge: { position: 'absolute', left: 0, top: 0, bottom: 0, width: 14, zIndex: 20 }
});
