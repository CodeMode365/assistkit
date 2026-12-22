import { useEffect, useRef, useState, type ReactNode } from "react";
import { findPage, type PageDef } from "./routes";
import { Link, RouterProvider, useLocation, type RouteLocation } from "./router";
import { Header, PageHeader, PrevNext, Sidebar, Toc } from "./components/layout";
import { SearchDialog } from "./components/Search";

export function pageTitle(page: PageDef | undefined): string {
  if (!page) return "Page not found · AssistKit docs";
  return page.path === "/" ? "AssistKit: an embeddable AI assistant SDK for TypeScript" : `${page.title} · AssistKit docs`;
}

export function NotFound(): ReactNode {
  return (
    <div className="not-found">
      <h1 id="page-title" tabIndex={-1}>
        This page does not exist
      </h1>
      <p className="page-lead">The link may be old, or the address may have a typo. Search the docs or start from one of these pages:</p>
      <ul className="next-steps">
        <li>
          <Link to="/">Introduction</Link>
          <span>What AssistKit is and what it does</span>
        </li>
        <li>
          <Link to="/quickstart/">Quickstart</Link>
          <span>A working assistant in about ten minutes</span>
        </li>
        <li>
          <Link to="/playground/">Playground</Link>
          <span>Try every feature in your browser</span>
        </li>
      </ul>
    </div>
  );
}

function Shell(): ReactNode {
  const { path, hash } = useLocation();
  const page = findPage(path);
  const [menuOpen, setMenuOpen] = useState(false);
  const firstRender = useRef(true);

  // After client-side navigation: update the title, scroll, and move focus to the new page's
  // heading so screen readers announce it. The first render keeps the browser's own behaviour.
  useEffect(() => {
    document.title = pageTitle(page);
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    setMenuOpen(false);
    const target = hash ? document.getElementById(decodeURIComponent(hash.slice(1))) : null;
    if (target) {
      target.scrollIntoView();
    } else {
      window.scrollTo(0, 0);
      document.getElementById("page-title")?.focus({ preventScroll: true });
    }
  }, [path, hash, page]);

  const isHome = path === "/";
  return (
    <>
      <a className="skip-link" href="#content">
        Skip to content
      </a>
      <Header
        menuOpen={menuOpen}
        onMenu={() => {
          setMenuOpen((open) => !open);
        }}
      />
      <div className={isHome ? "layout layout-home" : "layout"}>
        <Sidebar
          open={menuOpen}
          onNavigate={() => {
            setMenuOpen(false);
          }}
        />
        <main id="content" tabIndex={-1}>
          {page ? (
            <article className={isHome ? "article article-home" : "article"}>
              {!isHome && <PageHeader page={page} />}
              <page.component />
              <PrevNext page={page} />
            </article>
          ) : (
            <article className="article">
              <NotFound />
            </article>
          )}
        </main>
        {!isHome && page && <Toc />}
      </div>
      <SearchDialog />
    </>
  );
}

export function App({ initial }: { readonly initial: RouteLocation }): ReactNode {
  return (
    <RouterProvider initial={initial}>
      <Shell />
    </RouterProvider>
  );
}
