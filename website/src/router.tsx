import { createContext, useContext, useEffect, useState, type AnchorHTMLAttributes, type MouseEvent, type ReactNode } from "react";

/** The site's mount path, for example "/assistkit/". */
export const BASE = import.meta.env.BASE_URL;

const NAVIGATE_EVENT = "assistkit-docs:navigate";

/** "/guides/tools/" becomes "/assistkit/guides/tools/". Hash and query are kept. */
export function withBase(path: string): string {
  if (/^[a-z]+:/i.test(path) || path.startsWith("#")) return path;
  return `${BASE}${path.replace(/^\/+/, "")}`;
}

/** The inverse of withBase, normalised to a leading and trailing slash. */
export function routePath(pathname: string): string {
  const inside = pathname.startsWith(BASE) ? pathname.slice(BASE.length) : pathname.replace(/^\/+/, "");
  const clean = `/${inside}`.replace(/\/index\.html$/, "/").replace(/\/+$/, "");
  return clean === "" ? "/" : `${clean}/`;
}

export interface RouteLocation {
  readonly path: string;
  readonly hash: string;
}

const RouterContext = createContext<RouteLocation>({ path: "/", hash: "" });

function currentLocation(): RouteLocation {
  return { path: routePath(window.location.pathname), hash: window.location.hash };
}

export function navigate(to: string): void {
  const url = new URL(withBase(to), window.location.href);
  if (url.pathname === window.location.pathname && url.hash === window.location.hash) return;
  window.history.pushState(null, "", url);
  window.dispatchEvent(new Event(NAVIGATE_EVENT));
}

export function RouterProvider({ initial, children }: { readonly initial: RouteLocation; readonly children: ReactNode }): ReactNode {
  const [location, setLocation] = useState(initial);
  useEffect(() => {
    const update = (): void => {
      setLocation(currentLocation());
    };
    window.addEventListener("popstate", update);
    window.addEventListener(NAVIGATE_EVENT, update);
    return () => {
      window.removeEventListener("popstate", update);
      window.removeEventListener(NAVIGATE_EVENT, update);
    };
  }, []);
  return <RouterContext.Provider value={location}>{children}</RouterContext.Provider>;
}

export function useLocation(): RouteLocation {
  return useContext(RouterContext);
}

export interface LinkProps extends Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href"> {
  /** A site path such as "/guides/tools/#approvals", or an external URL. */
  readonly to: string;
}

function isPlainLeftClick(event: MouseEvent<HTMLAnchorElement>): boolean {
  return event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
}

/** An anchor that navigates without a page load for site paths. External links open normally. */
export function Link({ to, onClick, children, ...rest }: LinkProps): ReactNode {
  const external = /^[a-z]+:/i.test(to);
  const handleClick = (event: MouseEvent<HTMLAnchorElement>): void => {
    onClick?.(event);
    if (event.defaultPrevented || external || to.startsWith("#") || !isPlainLeftClick(event)) return;
    event.preventDefault();
    navigate(to);
  };
  return (
    <a href={withBase(to)} onClick={handleClick} {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})} {...rest}>
      {children}
    </a>
  );
}
