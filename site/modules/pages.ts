// What the site's modules include in its static snapshot.
import type { PagesExportModule } from "@gamesnews/contracts/modules";
import { gameDiscoveryPages } from "@gamesnews/game-discovery/pages";
import { selectModules } from "./index.ts";

export const PAGES_MODULES: readonly PagesExportModule[] = selectModules([gameDiscoveryPages]);
