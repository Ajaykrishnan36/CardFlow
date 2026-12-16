import { useState } from 'react';
import { Check, Plus } from 'lucide-react';
import { cn } from '@crm/lib/utils';

// "Colours available" on a catalog entry (D-205): tap the colours the model comes in instead
// of typing them. Stored as before — "Red, Black, Blue" — so older entries, the phone,
// WhatsApp shares and quotes keep working; shown everywhere as colour dots.

export const COLOURS: { name: string; hex: string }[] = [
  { name: 'Black', hex: '#111827' },
  { name: 'White', hex: '#F9FAFB' },
  { name: 'Grey', hex: '#6B7280' },
  { name: 'Matt Grey', hex: '#4B5563' },
  { name: 'Silver', hex: '#C0C4CC' },
  { name: 'Red', hex: '#DC2626' },
  { name: 'Maroon', hex: '#7F1D1D' },
  { name: 'Orange', hex: '#EA580C' },
  { name: 'Yellow', hex: '#FACC15' },
  { name: 'Green', hex: '#16A34A' },
  { name: 'Blue', hex: '#2563EB' },
  { name: 'Navy Blue', hex: '#1E3A8A' },
  { name: 'Brown', hex: '#78350F' },
  { name: 'Gold', hex: '#CA8A04' }
];

export function colourHex(name: string): string | undefined {
  const n = name.trim().toLowerCase();
  const exact = COLOURS.find((c) => c.name.toLowerCase() === n);
  if (exact) return exact.hex;
  const word = COLOURS.find((c) => n.split(/\s+/).includes(c.name.toLowerCase()));
  return word?.hex;
}

export function splitColours(v: unknown): string[] {
  const list = Array.isArray(v) ? v.map(String) : typeof v === 'string' ? v.split(/[,/|]/) : [];
  return list.map((s) => s.trim()).filter(Boolean);
}

function Dot({ name, className }: { name: string; className?: string }) {
  const hex = colourHex(name);
  return (
    <span
      className={cn('inline-block size-3.5 shrink-0 rounded-full border border-black/15', className)}
      style={hex ? { background: hex } : { background: 'conic-gradient(#DC2626,#FACC15,#16A34A,#2563EB,#DC2626)' }}
      aria-hidden
    />
  );
}

/** The colours as dots with their names. */
export function ColourDots({ value, compact }: { value: unknown; compact?: boolean }) {
  const list = splitColours(value);
  if (!list.length) return null;
  return (
    <span className={cn('inline-flex flex-wrap items-center gap-x-2 gap-y-1', compact && 'gap-x-1.5')}>
      {list.map((c) => (
        <span key={c} className="inline-flex items-center gap-1" title={c}>
          <Dot name={c} />
          {compact && list.length > 3 ? null : <span>{c}</span>}
        </span>
      ))}
    </span>
  );
}

/** Pick the colours the model comes in; add any other by name. */
export function ColourPicker({ value, onChange, disabled }: { value: unknown; onChange: (v: string | null) => void; disabled?: boolean }) {
  const picked = splitColours(value);
  const [other, setOther] = useState('');
  const has = (n: string) => picked.some((p) => p.toLowerCase() === n.toLowerCase());
  const set = (list: string[]) => onChange(list.length ? list.join(', ') : null);
  const toggle = (n: string) => set(has(n) ? picked.filter((p) => p.toLowerCase() !== n.toLowerCase()) : [...picked, n]);
  const extra = picked.filter((p) => !COLOURS.some((c) => c.name.toLowerCase() === p.toLowerCase()));
  const addOther = () => {
    const n = other.trim().replace(/\s+/g, ' ');
    if (n && !has(n)) set([...picked, n]);
    setOther('');
  };
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Colours available">
        {[...COLOURS.map((c) => c.name), ...extra].map((n) => {
          const on = has(n);
          return (
            <button
              key={n}
              type="button"
              disabled={disabled}
              onClick={() => toggle(n)}
              aria-pressed={on}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors',
                on ? 'border-primary bg-primary-soft text-foreground' : 'text-muted-foreground hover:border-primary/40 hover:text-foreground'
              )}
            >
              <Dot name={n} />
              {n}
              {on ? <Check className="size-3 text-primary" aria-hidden /> : null}
            </button>
          );
        })}
      </div>
      <div className="flex items-center gap-1.5">
        <input
          value={other}
          disabled={disabled}
          onChange={(e) => setOther(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              addOther();
            }
          }}
          placeholder="Another colour, e.g. Sports Red"
          className="h-8 min-w-0 flex-1 rounded-md border bg-background px-2.5 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring"
          aria-label="Another colour"
        />
        <button type="button" onClick={addOther} disabled={disabled || !other.trim()} className="inline-flex h-8 items-center gap-1 rounded-md border px-2.5 text-xs font-medium disabled:opacity-50">
          <Plus className="size-3.5" aria-hidden /> Add
        </button>
      </div>
      <p className="text-[11px] text-muted-foreground">{picked.length ? `${picked.length} colour${picked.length === 1 ? '' : 's'}: ${picked.join(', ')}` : 'Tap each colour this model comes in.'}</p>
    </div>
  );
}

/** The "Colours available" field (a text field named colours). */
export const isColoursField = (f: { key: string; type: string }) => f.key === 'colours' && (f.type === 'text' || f.type === 'textarea');
