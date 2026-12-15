import { cn } from '@crm/lib/utils';

// The Cogniz 3D loader (D-203): the logo's record cards floating apart and back together
// while the stack turns. Its styles live in public/index.html so the opening screen can
// show it before any script loads; the desktop CRM and the phone layout both use this.
export function CzLoader({ label, size = 'lg', className }: { label?: string; size?: 'sm' | 'md' | 'lg'; className?: string }) {
  return (
    <div role="status" aria-live="polite" aria-label={label || 'Loading'} className={cn('cz-loader', size !== 'lg' && `cz-loader--${size}`, className)}>
      <div className="cz-scene" aria-hidden>
        <div className="cz-stack">
          <i className="cz-layer cz-l1" />
          <i className="cz-layer cz-l2" />
          <i className="cz-layer cz-l3" />
          <b className="cz-dot" />
        </div>
        <span className="cz-shadow" />
      </div>
      {label ? <span className="cz-label">{label}</span> : null}
    </div>
  );
}
