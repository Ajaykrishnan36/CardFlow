// Phone layout v2 (D-193): role-based footer, header with search, side drawer, role Homes.
// On by default. To see the old phone layout on this device, run in the console:
//   localStorage.setItem('mobileV2', '0'); location.reload();
// and remove the key to come back.
export const MOBILE_V2 = (() => {
  try {
    const v = localStorage.getItem('mobileV2');
    if (v === '0') return false;
    if (v === '1') return true;
  } catch (e) {
    // Private mode or blocked storage: fall through to the default.
  }
  return process.env.MOBILE_V2 !== '0';
})();
