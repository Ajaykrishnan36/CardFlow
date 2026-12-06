import { SECTIONS_V1 } from './sections.v1';
import { tabsFor } from '../../navigation/mobile-config';
import { MOBILE_V2 } from '../../navigation/flags';

// The phone's footer tabs. v2 (D-193): chosen by the person's role and named by the
// business's industry; v1 (D-191): five fixed tabs.
export const SECTIONS = SECTIONS_V1;

/** The footer for this person (v2) or the fixed one (v1). `ctx` = { persona, industry, has }. */
export function sectionsFor(ctx) {
  return MOBILE_V2 && ctx ? tabsFor(ctx) : SECTIONS_V1;
}

/** Which footer tab a list belongs to ('' when none: it opens from the drawer or menu). */
export function sectionOf(object, ctx) {
  const s = sectionsFor(ctx).find((x) => x.objects.includes(object));
  return s ? s.id : '';
}

/** The lists of a tab this person can open, in order. */
export function sectionObjects(id, has, ctx) {
  const s = sectionsFor(ctx).find((x) => x.id === id);
  return s ? s.objects.filter((o) => has(o)) : [];
}
