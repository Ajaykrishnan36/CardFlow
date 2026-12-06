// Sample pictures for products without a photo (D-194). Each one is a small drawing picked by
// what the product is — a helmet, a bike, health insurance, a sofa — so a catalogue looks right
// before the business adds its own photos. They are drawn here (SVG), never stored, and a real
// photo always replaces them.

type Kind =
  | 'helmet' | 'bike' | 'car' | 'scooter' | 'health' | 'life' | 'motorpolicy' | 'policy' | 'legal' | 'sofa' | 'bed' | 'table'
  | 'phone' | 'laptop' | 'tv' | 'food' | 'milk' | 'shirt' | 'course' | 'medical' | 'tooth' | 'service' | 'gloves' | 'house'
  | 'salon' | 'truck' | 'box' | 'battery' | 'tyre' | 'oil';

const RULES: Array<[RegExp, Kind]> = [
  [/helmet/i, 'helmet'],
  [/glove/i, 'gloves'],
  [/tyre|tire|tube\b/i, 'tyre'],
  [/battery/i, 'battery'],
  [/oil|lubricant|coolant/i, 'oil'],
  // Vehicle accessories are parts, not clothes or policies (saree guard, rain cover…).
  [/guard|holder|mirror|seat cover|rain cover|accessor|number plate|mat\b|lock\b/i, 'box'],
  [/(two[- ]wheeler|private car|\bcar\b|\bbike\b|motor|vehicle|commercial vehicle).*(insurance|policy|package|cover|plan)|(insurance|policy|ergo|general).*(two[- ]wheeler|\bcar\b|\bbike\b|motor)|third party/i, 'motorpolicy'],
  [/health|medi ?claim|mediclaim|hospitali[sz]ation|family floater|critical illness/i, 'health'],
  [/life|term plan|endowment|ulip|pension|annuity/i, 'life'],
  [/insurance|policy|premium plan/i, 'policy'],
  [/scooter|activa|pleasure|maestro|destini|jupiter|access 125/i, 'scooter'],
  [/bike|motor ?cycle|splendor|glamour|xpulse|karizma|xoom|passion|hf deluxe|mavrick|pulsar|apache|bullet|classic 350|\bev\b/i, 'bike'],
  [/\bcar\b|suv|sedan|hatchback|nexon|creta|swift|innova|xuv|alto|baleno/i, 'car'],
  [/truck|tempo|lorry|freight|courier|parcel|cargo|transport|trip|delivery/i, 'truck'],
  [/sofa|couch|recliner|seater/i, 'sofa'],
  [/\bbed\b|mattress|cot\b/i, 'bed'],
  [/table|chair|wardrobe|almirah|shelf|cabinet|desk|dining|furniture/i, 'table'],
  [/phone|mobile|redmi|iphone|galaxy|oneplus|vivo|oppo|realme|tempered glass|charger|earphone/i, 'phone'],
  [/laptop|computer|software|website|app\b|seo|hosting|crm|it service|saas/i, 'laptop'],
  [/\btv\b|television|led|refrigerator|fridge|washing machine|\bac\b|electronic/i, 'tv'],
  [/milk|ghee|paneer|curd|butter|dairy|cheese/i, 'milk'],
  [/rice|biscuit|food|meal|catering|snack|grocery|detergent|soap|oil pack|atta|dal|spice|plate|party/i, 'food'],
  [/shirt|t-shirt|uniform|dress|saree|kurti|jeans|garment|cloth|wear|knit|textile|printing/i, 'shirt'],
  [/course|tuition|coaching|class|neet|jee|tnpsc|exam|training|spoken|study|admission/i, 'course'],
  [/dental|tooth|teeth|braces|root canal/i, 'tooth'],
  [/consult|clinic|checkup|check-up|scan|x-ray|\blab\b|blood test|lab test|doctor|physio|treatment|surgery|medicine|pharma/i, 'medical'],
  [/legal|advocate|lawyer|court|case\b|notice|agreement|deed|will\b|divorce|bail|property registration|vakalat/i, 'legal'],
  [/plot|villa|flat|apartment|bhk|unit\b|house|land|parking|sq ?ft|renovation|terrace|kitchen|construction|cement|brick|tile/i, 'house'],
  [/hair|spa|facial|makeup|bridal|manicure|pedicure|salon|nail|grooming|threading|wax/i, 'salon'],
  [/service|repair|maintenance|installation|cleaning|wash|amc|labour/i, 'service']
];

/** Where nothing in the name matches, the industry decides. */
const BY_INDUSTRY: Record<string, Kind> = {
  automotive: 'bike', insurance: 'policy', legal: 'legal', healthcare: 'medical', education: 'course', real_estate: 'house',
  construction: 'house', beauty: 'salon', furniture: 'sofa', technology: 'laptop', transport: 'truck', agriculture: 'milk',
  hospitality: 'food', services: 'service', manufacturing: 'box', wholesale: 'box', retail: 'box', finance: 'policy'
};

const PALETTES = [
  ['#E0F2FE', '#BAE6FD', '#0F756D', '#F59E0B'],
  ['#FEF3C7', '#FDE68A', '#B45309', '#0F756D'],
  ['#EDE9FE', '#DDD6FE', '#6D28D9', '#F43F5E'],
  ['#DCFCE7', '#BBF7D0', '#15803D', '#2563EB'],
  ['#FFE4E6', '#FECDD3', '#BE123C', '#0F766E'],
  ['#E0E7FF', '#C7D2FE', '#1D4ED8', '#F59E0B']
];

function hash(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i += 1) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h;
}

export function artKind(name: string, category?: string, industry?: string): Kind {
  const text = `${name || ''} ${category || ''}`;
  for (const [re, k] of RULES) if (re.test(text)) return k;
  return BY_INDUSTRY[industry || ''] || 'box';
}

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);
}

/** The drawing of each kind, centred in a 400 × 260 picture; a = main colour, b = accent. */
function drawing(k: Kind, a: string, b: string): string {
  const dark = '#1F2937';
  const wheel = (x: number, y: number, r: number) => `<circle cx="${x}" cy="${y}" r="${r}" fill="${dark}"/><circle cx="${x}" cy="${y}" r="${r * 0.55}" fill="#9CA3AF"/><circle cx="${x}" cy="${y}" r="${r * 0.18}" fill="${dark}"/>`;
  const shield = (inner: string) => `<path d="M200 52 L270 78 V138 C270 182 238 208 200 222 C162 208 130 182 130 138 V78 Z" fill="${a}"/><path d="M200 68 L256 89 V138 C256 172 232 194 200 206 Z" fill="#FFFFFF" opacity="0.18"/>${inner}`;
  switch (k) {
    case 'helmet':
      return `<path d="M120 172 C120 104 162 70 212 70 C262 70 290 108 290 150 L290 172 Z" fill="${a}"/><path d="M212 96 C248 96 272 118 276 146 L214 146 C204 128 204 110 212 96 Z" fill="#1E3A5F" opacity="0.85"/><rect x="112" y="170" width="186" height="16" rx="8" fill="${dark}"/><path d="M150 100 C160 86 176 80 190 80" stroke="#FFFFFF" stroke-width="6" stroke-linecap="round" opacity="0.5" fill="none"/>`;
    case 'gloves':
      return `<g transform="translate(150 60)"><rect x="8" y="70" width="84" height="90" rx="22" fill="${a}"/><rect x="10" y="20" width="16" height="66" rx="8" fill="${a}"/><rect x="30" y="8" width="16" height="74" rx="8" fill="${a}"/><rect x="50" y="10" width="16" height="72" rx="8" fill="${a}"/><rect x="70" y="24" width="16" height="62" rx="8" fill="${a}"/><rect x="-10" y="92" width="30" height="16" rx="8" transform="rotate(-35 5 100)" fill="${a}"/><rect x="8" y="148" width="84" height="22" rx="6" fill="${dark}"/></g>`;
    case 'bike':
    case 'scooter': {
      const body = k === 'bike'
        ? `<path d="M160 150 L200 112 L262 112 L278 140 L230 150 Z" fill="${a}"/><path d="M196 112 L214 92 L250 96 L262 112 Z" fill="${dark}"/><rect x="240" y="88" width="40" height="8" rx="4" fill="${dark}"/><path d="M278 140 L300 178" stroke="${dark}" stroke-width="8"/><path d="M160 150 L120 178" stroke="${dark}" stroke-width="8"/><rect x="186" y="140" width="46" height="22" rx="6" fill="#6B7280"/>`
        : `<path d="M130 160 C140 120 180 116 214 124 L232 160 Z" fill="${a}"/><path d="M232 160 L258 92" stroke="${dark}" stroke-width="10" stroke-linecap="round"/><rect x="244" y="84" width="40" height="10" rx="5" fill="${dark}"/><rect x="150" y="110" width="66" height="14" rx="7" fill="${dark}"/><path d="M262 120 C284 128 292 150 286 176" stroke="${a}" stroke-width="14" fill="none" stroke-linecap="round"/>`;
      return `${body}${wheel(120, 180, 32)}${wheel(292, 180, 32)}`;
    }
    case 'car':
      return `<path d="M96 168 L110 128 C116 112 128 104 146 104 L250 104 C266 104 278 112 288 126 L312 150 C322 152 328 160 328 170 L328 184 L96 184 Z" fill="${a}"/><path d="M146 116 L194 116 L194 146 L122 146 Z M206 116 L252 116 L282 146 L206 146 Z" fill="#BFDBFE"/>${wheel(146, 186, 26)}${wheel(282, 186, 26)}`;
    case 'truck':
      return `<rect x="90" y="96" width="150" height="86" rx="8" fill="${a}"/><path d="M240 122 L292 122 L320 150 L320 182 L240 182 Z" fill="${b}"/><rect x="254" y="132" width="34" height="22" rx="3" fill="#BFDBFE"/>${wheel(128, 186, 22)}${wheel(284, 186, 22)}`;
    case 'health':
      return shield(`<rect x="188" y="104" width="24" height="76" rx="6" fill="#FFFFFF"/><rect x="162" y="130" width="76" height="24" rx="6" fill="#FFFFFF"/>`);
    case 'life':
      return shield(`<path d="M200 182 C160 156 156 128 172 116 C186 106 198 114 200 124 C202 114 214 106 228 116 C244 128 240 156 200 182 Z" fill="#FFFFFF"/>`);
    case 'motorpolicy':
      return shield(`<path d="M166 160 L172 140 C174 134 180 130 186 130 L214 130 C220 130 226 134 230 140 L236 160 Z" fill="#FFFFFF"/><circle cx="178" cy="164" r="8" fill="#FFFFFF"/><circle cx="222" cy="164" r="8" fill="#FFFFFF"/>`);
    case 'policy':
      return shield(`<path d="M172 140 L192 160 L230 118" stroke="#FFFFFF" stroke-width="14" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`);
    case 'legal':
      return `<rect x="196" y="70" width="8" height="120" fill="${dark}"/><rect x="150" y="186" width="100" height="12" rx="6" fill="${dark}"/><rect x="120" y="84" width="160" height="8" rx="4" fill="${a}"/><path d="M130 92 L108 150 L152 150 Z M270 92 L248 150 L292 150 Z" fill="none" stroke="${a}" stroke-width="4"/><path d="M104 150 C108 170 150 170 156 150 Z M244 150 C248 170 290 170 296 150 Z" fill="${b}"/><circle cx="200" cy="66" r="10" fill="${a}"/>`;
    case 'sofa':
      return `<rect x="104" y="96" width="192" height="64" rx="18" fill="${a}"/><rect x="88" y="128" width="40" height="56" rx="14" fill="${a}"/><rect x="272" y="128" width="40" height="56" rx="14" fill="${a}"/><rect x="124" y="140" width="152" height="40" rx="10" fill="${b}"/><rect x="104" y="182" width="10" height="16" fill="${dark}"/><rect x="286" y="182" width="10" height="16" fill="${dark}"/>`;
    case 'bed':
      return `<rect x="86" y="86" width="40" height="110" rx="8" fill="${a}"/><rect x="120" y="140" width="200" height="40" rx="8" fill="${b}"/><rect x="136" y="122" width="50" height="22" rx="10" fill="#FFFFFF"/><rect x="120" y="176" width="200" height="14" fill="${a}"/><rect x="306" y="150" width="14" height="46" rx="4" fill="${a}"/>`;
    case 'table':
      return `<rect x="110" y="110" width="180" height="20" rx="6" fill="${a}"/><rect x="126" y="130" width="14" height="70" fill="${a}"/><rect x="260" y="130" width="14" height="70" fill="${a}"/><rect x="300" y="92" width="14" height="108" rx="4" fill="${b}"/><rect x="290" y="140" width="44" height="12" rx="4" fill="${b}"/>`;
    case 'phone':
      return `<rect x="160" y="50" width="84" height="160" rx="16" fill="${dark}"/><rect x="168" y="64" width="68" height="128" rx="6" fill="${a}"/><circle cx="202" cy="200" r="4" fill="#9CA3AF"/><rect x="186" y="56" width="32" height="4" rx="2" fill="#4B5563"/><circle cx="188" cy="96" r="10" fill="#FFFFFF" opacity="0.6"/><rect x="178" y="118" width="48" height="8" rx="4" fill="#FFFFFF" opacity="0.6"/>`;
    case 'laptop':
      return `<rect x="124" y="66" width="152" height="100" rx="8" fill="${dark}"/><rect x="134" y="76" width="132" height="80" rx="4" fill="${a}"/><path d="M104 168 L296 168 L314 190 L86 190 Z" fill="#9CA3AF"/><rect x="148" y="92" width="60" height="8" rx="4" fill="#FFFFFF" opacity="0.7"/><rect x="148" y="108" width="96" height="8" rx="4" fill="#FFFFFF" opacity="0.5"/>`;
    case 'tv':
      return `<rect x="96" y="60" width="208" height="124" rx="10" fill="${dark}"/><rect x="106" y="70" width="188" height="104" rx="4" fill="${a}"/><rect x="186" y="184" width="28" height="12" fill="${dark}"/><rect x="156" y="194" width="88" height="8" rx="4" fill="${dark}"/>`;
    case 'milk':
      return `<path d="M170 72 L230 72 L230 92 L246 118 L246 200 L154 200 L154 118 L170 92 Z" fill="#FFFFFF" stroke="${a}" stroke-width="5"/><rect x="154" y="130" width="92" height="40" fill="${a}"/><rect x="166" y="60" width="68" height="14" rx="4" fill="${b}"/>`;
    case 'food':
      return `<ellipse cx="200" cy="168" rx="110" ry="22" fill="#FFFFFF" stroke="#D1D5DB" stroke-width="3"/><path d="M126 160 C126 118 160 96 200 96 C240 96 274 118 274 160 Z" fill="${a}"/><circle cx="170" cy="134" r="10" fill="${b}"/><circle cx="214" cy="122" r="9" fill="#FFFFFF" opacity="0.8"/><circle cx="236" cy="142" r="8" fill="${b}"/>`;
    case 'shirt':
      return `<path d="M156 66 L176 58 C184 74 216 74 224 58 L244 66 L290 96 L270 130 L250 118 L250 204 L150 204 L150 118 L130 130 L110 96 Z" fill="${a}"/><path d="M176 58 C184 74 216 74 224 58" fill="none" stroke="#FFFFFF" stroke-width="4" opacity="0.7"/>`;
    case 'course':
      return `<path d="M200 66 L304 108 L200 150 L96 108 Z" fill="${a}"/><path d="M146 128 L146 166 C170 186 230 186 254 166 L254 128 L200 150 Z" fill="${dark}"/><path d="M296 112 L296 158" stroke="${b}" stroke-width="5"/><circle cx="296" cy="162" r="8" fill="${b}"/>`;
    case 'medical':
      return `<path d="M150 70 L150 120 C150 150 176 166 200 166 C224 166 250 150 250 120 L250 70" fill="none" stroke="${dark}" stroke-width="8" stroke-linecap="round"/><path d="M200 166 L200 186 C200 206 236 210 250 194" fill="none" stroke="${dark}" stroke-width="8" stroke-linecap="round"/><circle cx="256" cy="188" r="16" fill="${a}"/><rect x="164" y="88" width="72" height="20" rx="4" fill="${b}" opacity="0.9"/><rect x="190" y="72" width="20" height="52" rx="4" fill="${b}" opacity="0.9"/>`;
    case 'tooth':
      return `<path d="M156 78 C176 66 190 76 200 78 C210 76 224 66 244 78 C268 94 262 130 252 156 C244 178 240 206 226 206 C212 206 212 170 200 170 C188 170 188 206 174 206 C160 206 156 178 148 156 C138 130 132 94 156 78 Z" fill="#FFFFFF" stroke="${a}" stroke-width="5"/>`;
    case 'house':
      return `<path d="M108 124 L200 62 L292 124 Z" fill="${a}"/><rect x="124" y="122" width="152" height="80" fill="#FFFFFF" stroke="${a}" stroke-width="4"/><rect x="186" y="150" width="30" height="52" fill="${b}"/><rect x="140" y="140" width="30" height="26" fill="#BFDBFE"/><rect x="232" y="140" width="30" height="26" fill="#BFDBFE"/>`;
    case 'salon':
      return `<circle cx="160" cy="168" r="20" fill="none" stroke="${a}" stroke-width="9"/><circle cx="240" cy="168" r="20" fill="none" stroke="${a}" stroke-width="9"/><path d="M172 152 L246 70 M228 152 L154 70" stroke="${dark}" stroke-width="9" stroke-linecap="round"/><circle cx="200" cy="112" r="6" fill="${b}"/>`;
    case 'service':
      return `<path d="M232 70 C212 66 196 82 200 102 L134 168 C126 176 126 188 134 196 C142 204 154 204 162 196 L228 130 C248 134 264 118 260 98 L244 114 L226 108 L220 90 Z" fill="${a}"/><circle cx="148" cy="182" r="6" fill="#FFFFFF"/>`;
    case 'battery':
      return `<rect x="126" y="86" width="148" height="104" rx="10" fill="${dark}"/><rect x="146" y="72" width="26" height="16" rx="3" fill="#9CA3AF"/><rect x="228" y="72" width="26" height="16" rx="3" fill="#9CA3AF"/><path d="M206 102 L176 144 L200 144 L190 176 L224 130 L200 130 Z" fill="${b}"/>`;
    case 'tyre':
      return `<circle cx="200" cy="132" r="76" fill="${dark}"/><circle cx="200" cy="132" r="44" fill="#9CA3AF"/><circle cx="200" cy="132" r="16" fill="${dark}"/><circle cx="200" cy="132" r="64" fill="none" stroke="#4B5563" stroke-width="6" stroke-dasharray="10 8"/>`;
    case 'oil':
      return `<path d="M160 92 L226 92 L246 112 L246 204 L160 204 Z" fill="${a}"/><rect x="226" y="72" width="22" height="22" rx="3" fill="${dark}"/><rect x="172" y="130" width="62" height="40" rx="4" fill="#FFFFFF" opacity="0.85"/><path d="M203 138 C196 148 194 154 203 160 C212 154 210 148 203 138 Z" fill="${b}"/>`;
    case 'box':
    default:
      return `<path d="M200 60 L284 98 L284 178 L200 216 L116 178 L116 98 Z" fill="${a}"/><path d="M116 98 L200 136 L284 98" fill="none" stroke="#FFFFFF" stroke-width="4" opacity="0.6"/><path d="M200 136 L200 216" stroke="#FFFFFF" stroke-width="4" opacity="0.6"/><path d="M158 79 L242 117" stroke="${b}" stroke-width="10"/>`;
  }
}

/**
 * A sample picture for a product without a photo, as an image address (data: URL). `label`
 * is shown at the top like the demo bike pictures; pass '' to leave it out.
 */
export function productArt(opts: { name?: string; category?: string; industry?: string; label?: boolean }): string {
  const name = String(opts.name || '').trim();
  const kind = artKind(name, opts.category, opts.industry);
  const [bg1, bg2, a, b] = PALETTES[hash(name || kind) % PALETTES.length];
  const title = name.length > 30 ? `${name.slice(0, 29)}…` : name;
  const label = opts.label === false || !title ? '' :
    `<text x="20" y="32" font-family="Inter, Arial, sans-serif" font-size="17" font-weight="700" fill="#1E293B">${esc(title)}</text>` +
    `<text x="20" y="50" font-family="Inter, Arial, sans-serif" font-size="11" fill="#0F756D">Sample picture · add your own photo</text>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 260" width="400" height="260">` +
    `<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${bg1}"/><stop offset="1" stop-color="${bg2}"/></linearGradient></defs>` +
    `<rect width="400" height="260" fill="url(#g)"/><ellipse cx="200" cy="216" rx="140" ry="12" fill="#0F172A" opacity="0.08"/>` +
    `<g transform="translate(0 18)">${drawing(kind, a, b)}</g>${label}</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}
