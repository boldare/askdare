// Mirrors AI Elements' Sources without Tailwind or shadcn/ui.
import type { ReactNode } from 'react';

const isWebLink = (url: string): boolean => /^https?:\/\//i.test(url);

/** The sources an answer cites, under it. */
export function Sources({
  label,
  children,
}: {
  readonly label: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="aie-sources">
      <p className="aie-sources-label">{label}</p>
      <ol>{children}</ol>
    </div>
  );
}

/** A cited page as a link, or a document by its title. Titles are plain text. */
export function Source({ href, title }: { readonly href?: string; readonly title: string }) {
  return (
    <li>
      {href && isWebLink(href) ? (
        <a href={href} target="_blank" rel="noopener noreferrer">
          {title}
        </a>
      ) : (
        <span>{title}</span>
      )}
    </li>
  );
}
