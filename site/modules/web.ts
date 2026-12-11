// What the site's modules add to the web pages.
import type { WebModule } from "@gamesnews/web/modules";
import { gameDiscoveryWeb } from "@gamesnews/game-discovery/web";
import { selectModules } from "./index.ts";

export const WEB_MODULES: readonly WebModule[] = selectModules([gameDiscoveryWeb]);
