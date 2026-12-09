// Exercise the source TSX directly so focused UI tests do not require or race a production build.
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { transformSync } from "rolldown/experimental";
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createStaticHandler, createStaticRouter, MemoryRouter, StaticRouterProvider } from "react-router";

registerHooks({
  resolve(specifier, context, next) {
    // Source files import each other without extensions; try the source extensions before giving up.
    const candidates = specifier.startsWith(".") && !specifier.match(/\.(ts|tsx|css|json|png|svg)$/i)
      ? [specifier + ".ts", specifier + ".tsx", ...specifier.endsWith("/") ? [] : [specifier + "/index.ts"]]
      : [];
    for (const candidate of candidates) {
      try { return next(candidate, context); } catch { /* try the next source extension */ }
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    // Vite exposes imported image assets as URLs, not JavaScript modules.
    if (url.startsWith("file:") && /\.svg(?:\?|$)/i.test(url)) {
      return { format: "module", shortCircuit: true, source: `export default ${JSON.stringify(url)}` };
    }
    if (url.startsWith("file:") && /\/site\/brand\/nameplates\/index\.json$/i.test(url) && !context.importAttributes?.type) {
      const json = JSON.parse(readFileSync(fileURLToPath(url), "utf8"));
      return { format: "module", shortCircuit: true, source: `export default ${JSON.stringify(json)}` };
    }
    if (url.startsWith("file:") && /\.(tsx|ts)$/.test(url)) {
      const source = readFileSync(fileURLToPath(url), "utf8");
      return { format: "module", shortCircuit: true, source: transformSync(fileURLToPath(url), source, {
        jsx: { runtime: "automatic" },
      }).code };
    }
    return next(url, context);
  },
});

export function render(component: ComponentType<any>, props: Record<string, unknown> = {}) {
  return renderToStaticMarkup(createElement(MemoryRouter, null, createElement(component, props)));
}

export async function renderPage(Component: ComponentType, data: unknown, lang: "en" | "zh" = "en") {
  const { LanguageProvider } = await import("../app/lib/i18n.tsx");
  const handler = createStaticHandler([{ id: "test", path: "/", loader: () => data, Component }]);
  const context = await handler.query(new Request(lang === "zh" ? "http://localhost/?lang=zh" : "http://localhost/"));
  if (context instanceof Response) throw new Error(`Unexpected response ${context.status}`);
  const router = createStaticRouter(handler.dataRoutes, context);
  return renderToStaticMarkup(
    createElement(LanguageProvider, {
      initialLang: lang,
      children: createElement(StaticRouterProvider, { router, context, hydrate: false }),
    }),
  );
}
