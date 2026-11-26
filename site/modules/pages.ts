// What the site's modules include in its static snapshot.
import type { PagesExportModule } from "@aihot/contracts/modules";
import { gameDiscoveryPages } from "@aihot/game-discovery/pages";
import { selectModules } from "./index.ts";

export const PAGES_MODULES: readonly PagesExportModule[] = selectModules([gameDiscoveryPages]);
