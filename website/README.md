# AssistKit documentation site

The source of <https://codemode365.github.io/assistkit/>. It is a static site: every page is rendered to
HTML at build time, so it works on GitHub Pages or any static host, and the interactive demos load in the
browser.

The demos run the real `@assistkit/server`, HTTP handler, client and React packages from this repository
inside the browser tab, with a scripted mock model. They need no API key and send nothing over the network.

## Commands

Run these from the repository root after `pnpm install`:

```sh
pnpm --filter assistkit-website dev         # dev server at http://localhost:5173/assistkit/
pnpm --filter assistkit-website build       # static site in website/dist/
pnpm --filter assistkit-website preview     # serve website/dist/ at http://localhost:4173/assistkit/
pnpm --filter assistkit-website typecheck
pnpm exec vitest run website/test           # docs examples and the demo runtime
```

The packages are read from their TypeScript sources (see `vite.config.ts`), so there is no need to run
`pnpm build` for the packages first.

`build` does five things:

1. regenerates `src/generated/api-index.json` from the packages' public exports (`scripts/api-index.mjs`);
2. builds the browser bundle and a server bundle with Vite;
3. renders every route to `dist/<route>/index.html`, plus `404.html`, `search-index.json` and `sitemap.xml`;
4. writes the files for AI agents (`src/agent-docs.tsx`): `llms.txt`, `llms-full.txt`, a Markdown copy of
   every page (`dist/guides/tools.md` for `/guides/tools/`, converted from the rendered HTML by
   `src/lib/html-to-markdown.ts`) and `docs.json`, the bundle `@assistkit/docs-mcp` ships;
5. checks every internal link and `#anchor` in the output, and fails on a broken one (`scripts/check-links.mjs`).

The agent files exist only in a build, not in the dev server. When you add a component with new markup,
check its Markdown copy in `dist/` and extend `html-to-markdown.ts` if it reads badly.

## Deploying

`.github/workflows/docs.yml` builds and deploys the site on every push to `main` that touches the site or
the packages. To turn it on once: repository **Settings > Pages > Build and deployment > Source: GitHub
Actions**.

| Variable | Default | Use |
| --- | --- | --- |
| `DOCS_BASE` | `/assistkit/` | The path the site is served from. The workflow sets it to `/<repository>/`. Use `/` for a custom domain. |
| `DOCS_SITE_URL` | `https://codemode365.github.io` | The origin used in canonical links and the sitemap. |

## Layout

| Path | Contents |
| --- | --- |
| `src/routes.ts` | Every page: path, title, section, description. The sidebar, search and prerender read it. |
| `src/pages/` | Page content, one component per page. |
| `src/components/` | Layout, code blocks, tabs, callouts, search, the lazy `Demo` wrapper. |
| `src/playground/` | The live demos. `runtime.ts` creates the in-tab server used by all of them. |
| `src/shims/` | Small browser replacements for the Node built-ins the server imports. |
| `src/lib/glossary.ts` | Definitions shown in term tooltips and on the glossary page. |

## Writing a page

- Add it to `src/routes.ts` and create the component in `src/pages/`.
- Write for someone new to the subject: short sentences, plain words, one idea per paragraph. Explain a
  term the first time it appears, or wrap it in `<Term t="...">` to show its glossary definition.
- Check facts against the package source, not against other docs. When an example matters, run it: see
  `test/docs-examples.test.ts`.
- Put demos in `src/playground/` and load them with `<Demo load={() => import(...)} />`, so they stay out
  of the first page load.
