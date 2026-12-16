import type { ReactNode } from 'react';

interface PageHeaderProps {
  eyebrow: string;
  title: string;
  description: ReactNode;
  children?: ReactNode;
}

export function PageHeader({ eyebrow, title, description, children }: PageHeaderProps) {
  return (
    <header className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-b border-subtle pb-5">
      <div className="min-w-0 flex-[1_1_22rem]">
        <div className="mb-1.5 flex items-center gap-2 text-[11px] font-semibold tracking-wider text-accent">
          <span aria-hidden className="h-px w-4 bg-accent" />{eyebrow}
        </div>
        <h1 className="text-2xl font-bold tracking-tight text-primary">{title}</h1>
        <div className="mt-1.5 max-w-3xl text-[13px] leading-relaxed text-muted">{description}</div>
      </div>
      {children && <div className="page-actions">{children}</div>}
    </header>
  );
}
