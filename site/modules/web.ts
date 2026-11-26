// What the site's modules add to the web pages.
import type { WebModule } from "@aihot/web/modules";
import { gameDiscoveryWeb } from "@aihot/game-discovery/web";
import { selectModules } from "./index.ts";

export const WEB_MODULES: readonly WebModule[] = selectModules([gameDiscoveryWeb]);
