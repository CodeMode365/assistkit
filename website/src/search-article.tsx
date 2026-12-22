import type { ReactNode } from "react";
import type { PageDef } from "./routes";
import { RouterProvider } from "./router";

/** A page's content alone, without the site chrome, for the search index. */
export function Article({ page }: { readonly page: PageDef }): ReactNode {
  return (
    <RouterProvider initial={{ path: page.path, hash: "" }}>
      <page.component />
    </RouterProvider>
  );
}
