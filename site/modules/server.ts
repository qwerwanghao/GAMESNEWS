// The backend of the site's modules, installed by the api and the worker when they start.
import type { ServerModule } from "@aihot/backend/modules";
import { gameDiscoveryServer } from "@aihot/game-discovery/server";
import { selectModules } from "./index.ts";

export const SERVER_MODULES: readonly ServerModule[] = selectModules([gameDiscoveryServer]);
