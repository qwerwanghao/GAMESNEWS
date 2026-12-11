// The backend of the site's modules, installed by the api and the worker when they start.
import type { ServerModule } from "@gamesnews/backend/modules";
import { gameDiscoveryServer } from "@gamesnews/game-discovery/server";
import { selectModules } from "./index.ts";

export const SERVER_MODULES: readonly ServerModule[] = selectModules([gameDiscoveryServer]);
