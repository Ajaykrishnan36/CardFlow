import { useMemo } from 'react';
import { useCrm } from '../context/CrmContext';
import { industryOf, personaOf } from './mobile-config';
import { sectionsFor } from '../screens/crm/sections';

/** Who this person is on the phone (persona), the business's industry, and their footer. */
export function useMobileShell() {
  const { active, has, context } = useCrm();
  const industry = industryOf(context);
  const persona = personaOf(active, has);
  const ctx = useMemo(() => ({ persona, industry, has }), [persona, industry, has]);
  const tabs = useMemo(() => sectionsFor(ctx), [ctx]);
  return { persona, industry, tabs, ctx };
}
