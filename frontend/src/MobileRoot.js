import React, { createElement, useEffect } from 'react';
import { AuthProvider } from './context/AuthContext';
import { CrmProvider } from './context/CrmContext';
import { AppNavigator } from './navigation/AppNavigator';
import { initPushNotifications } from './utils/pushNotifications';
import { syncSystemBars } from './theme/systemBars';

// The phone layout of the site. It is mounted by the one app shell (src/crm/app.tsx)
// inside its router, after sign-in, when the screen is phone-sized or this is the
// native app. Sign-in itself is the shared sign-in page.
export default function MobileRoot({ onUnavailable, onSignOut }) {
  useEffect(() => {
    syncSystemBars();
    // Native shell only (no-op on web): asks for notification permission.
    initPushNotifications();
  }, []);
  // The phone's text fields show their own focused border; the desktop's focus outline
  // (crm.css :focus-visible) would draw a second box inside them, so it is off for them here.
  return createElement('div', { className: 'cf-mobile', style: { display: 'contents' } },
    createElement('style', null, '.cf-mobile input:focus-visible, .cf-mobile textarea:focus-visible { outline: none; }'),
    <AuthProvider onUnavailable={onUnavailable} onSignOut={onSignOut}>
      <CrmProvider>
        <AppNavigator />
      </CrmProvider>
    </AuthProvider>
  );
}
