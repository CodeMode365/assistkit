import { useEffect, useState, type ReactNode } from "react";
import { PAGES, REPO_URL, SECTIONS, type PageDef } from "../routes";
import { Link, useLocation, withBase } from "../router";
import { markdownPath } from "../lib/markdown-path";
import { setDocsTheme, useDocsTheme } from "../lib/theme";
import { LevelBadge } from "./content";
import { SearchButton } from "./Search";

export function Logo(): ReactNode {
  return (
    <Link to="/" className="logo" aria-label="AssistKit home">
      <svg viewBox="0 0 32 32" width="28" height="28" aria-hidden="true">
        <path d="M6 7.5A3.5 3.5 0 0 1 9.5 4h13A3.5 3.5 0 0 1 26 7.5v10a3.5 3.5 0 0 1-3.5 3.5H14l-6 5v-5.2A3.5 3.5 0 0 1 6 17.5z" className="logo-bubble" />
        <path d="M11 12.5h3.5M17.5 12.5H21" className="logo-wire" />
        <circle cx="16" cy="12.5" r="1.6" className="logo-dot" />
      </svg>
      <span>AssistKit</span>
    </Link>
  );
}

export function ThemeToggle(): ReactNode {
  const theme = useDocsTheme();
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    setMounted(true);
  }, []);
  const next = theme === "dark" ? "light" : "dark";
  return (
    <button
      type="button"
      className="icon-button"
      aria-label={mounted ? `Use the ${next} theme` : "Change the colour theme"}
      onClick={() => {
        setDocsTheme(next);
      }}
    >
      <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
        {mounted && theme === "dark" ? (
          <path d="M12 4V2m0 20v-2m8-8h2M2 12h2m13.66-5.66 1.41-1.41M4.93 19.07l1.41-1.41m0-11.32L4.93 4.93m14.14 14.14-1.41-1.41M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10Z" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
        ) : (
          <path d="M20.5 14.5A8.5 8.5 0 0 1 9.5 3.5a8.5 8.5 0 1 0 11 11Z" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
        )}
      </svg>
    </button>
  );
}

export function Header({ onMenu, menuOpen }: { readonly onMenu: () => void; readonly menuOpen: boolean }): ReactNode {
  const { path } = useLocation();
  return (
    <header className="site-header">
      <button type="button" className="icon-button menu-button" aria-label={menuOpen ? "Close the menu" : "Open the menu"} aria-expanded={menuOpen} aria-controls="site-nav" onClick={onMenu}>
        <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
          <path d={menuOpen ? "M6 6l12 12M18 6 6 18" : "M4 7h16M4 12h16M4 17h16"} stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        </svg>
      </button>
      <Logo />
      <nav className="header-links" aria-label="Main">
        <Link to="/quickstart/" aria-current={path === "/quickstart/" ? "page" : undefined}>
          Quickstart
        </Link>
        <Link to="/playground/" aria-current={path === "/playground/" ? "page" : undefined}>
          Playground
        </Link>
        <Link to="/reference/api/" aria-current={path === "/reference/api/" ? "page" : undefined}>
          API
        </Link>
      </nav>
      <div className="header-tools">
        <SearchButton />
        <ThemeToggle />
        <a className="icon-button" href={REPO_URL} target="_blank" rel="noopener noreferrer" aria-label="AssistKit on GitHub">
          <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
            <path
              fill="currentColor"
              d="M12 2a10 10 0 0 0-3.16 19.49c.5.09.68-.22.68-.48v-1.7c-2.78.6-3.37-1.34-3.37-1.34-.45-1.16-1.11-1.47-1.11-1.47-.91-.62.07-.6.07-.6 1 .07 1.53 1.03 1.53 1.03.9 1.52 2.34 1.08 2.91.83.09-.65.35-1.09.63-1.34-2.22-.25-4.55-1.11-4.55-4.94 0-1.09.39-1.98 1.03-2.68-.1-.25-.45-1.27.1-2.65 0 0 .84-.27 2.75 1.02a9.6 9.6 0 0 1 5 0c1.91-1.29 2.75-1.02 2.75-1.02.55 1.38.2 2.4.1 2.65.64.7 1.03 1.59 1.03 2.68 0 3.84-2.34 4.68-4.57 4.93.36.31.68.92.68 1.85v2.75c0 .27.18.58.69.48A10 10 0 0 0 12 2Z"
            />
          </svg>
        </a>
      </div>
    </header>
  );
}

export function Sidebar({ open, onNavigate }: { readonly open: boolean; readonly onNavigate: () => void }): ReactNode {
  const { path } = useLocation();
  return (
    <nav id="site-nav" className={open ? "sidebar sidebar-open" : "sidebar"} aria-label="Documentation">
      {SECTIONS.map((section) => (
        <div key={section} className="nav-section">
          <p className="nav-heading">{section}</p>
          <ul>
            {PAGES.filter((page) => page.section === section).map((page) => (
              <li key={page.path}>
                <Link to={page.path} aria-current={page.path === path ? "page" : undefined} onClick={onNavigate}>
                  <span>{page.nav ?? page.title}</span>
                  {page.live === true && (
                    <span className="nav-live" title="Has a live demo">
                      <span className="visually-hidden">(live demo)</span>
                    </span>
                  )}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      ))}
      <p className="nav-legend">
        <span className="nav-live" aria-hidden="true" /> Pages with a live demo you can try
      </p>
    </nav>
  );
}

interface TocItem {
  readonly id: string;
  readonly text: string;
  readonly level: 2 | 3;
}

/** "On this page", built from the rendered headings, with the section in view highlighted. */
export function Toc(): ReactNode {
  const { path } = useLocation();
  const [items, setItems] = useState<readonly TocItem[]>([]);
  const [activeId, setActiveId] = useState<string | undefined>(undefined);

  useEffect(() => {
    const headings = [...document.querySelectorAll<HTMLHeadingElement>("#content article h2[id], #content article h3[id]")].filter((heading) => !heading.closest(".demo, .step"));
    setItems(headings.map((heading) => ({ id: heading.id, text: heading.textContent.replace(/#$/, "").trim(), level: heading.tagName === "H2" ? 2 : 3 })));
    if (headings.length === 0 || typeof IntersectionObserver === "undefined") return;
    const visible = new Set<string>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) visible.add(entry.target.id);
          else visible.delete(entry.target.id);
        }
        const first = headings.find((heading) => visible.has(heading.id));
        if (first) setActiveId(first.id);
      },
      { rootMargin: "-72px 0px -60% 0px" },
    );
    for (const heading of headings) observer.observe(heading);
    return () => {
      observer.disconnect();
    };
  }, [path]);

  if (items.length < 2) return <aside className="toc" aria-hidden="true" />;
  return (
    <aside className="toc">
      <nav aria-label="On this page">
        <p className="toc-heading">On this page</p>
        <ul>
          {items.map((item) => (
            <li key={item.id} className={item.level === 3 ? "toc-sub" : undefined}>
              <a href={`#${item.id}`} aria-current={item.id === activeId ? "location" : undefined}>
                {item.text}
              </a>
            </li>
          ))}
        </ul>
      </nav>
    </aside>
  );
}

export function PageHeader({ page }: { readonly page: PageDef }): ReactNode {
  return (
    <header className="page-header">
      <p className="page-section">{page.section}</p>
      <h1 id="page-title" tabIndex={-1}>
        {page.title}
      </h1>
      <p className="page-lead">{page.description}</p>
      {page.level !== undefined && (
        <div className="page-meta">
          <LevelBadge level={page.level} />
          {page.live === true && <span className="page-live">Includes a live demo</span>}
        </div>
      )}
    </header>
  );
}

export function PrevNext({ page }: { readonly page: PageDef }): ReactNode {
  const index = PAGES.indexOf(page);
  const previous = index > 0 ? PAGES[index - 1] : undefined;
  const next = PAGES[index + 1];
  const sourcePath = `website/src/pages/${page.file}`;
  return (
    <footer className="page-footer">
      <nav className="prev-next" aria-label="Previous and next page">
        {previous ? (
          <Link to={previous.path} className="prev">
            <span className="pn-label">Previous</span>
            <span className="pn-title">{previous.nav ?? previous.title}</span>
          </Link>
        ) : (
          <span />
        )}
        {next && (
          <Link to={next.path} className="next">
            <span className="pn-label">Next</span>
            <span className="pn-title">{next.nav ?? next.title}</span>
          </Link>
        )}
      </nav>
      <p className="page-edit">
        Found a mistake or something unclear? <a href={`${REPO_URL}/edit/main/${sourcePath}`}>Edit this page</a> or{" "}
        <a href={`${REPO_URL}/issues/new?title=${encodeURIComponent(`Docs: ${page.title}`)}`}>open an issue</a>.
      </p>
      <p className="page-edit">
        Using an AI coding assistant? Give it this <a href={withBase(markdownPath(page.path))}>page as Markdown</a>, or see{" "}
        <Link to="/reference/ai-agents/">AI agents and MCP</Link>.
      </p>
    </footer>
  );
}
