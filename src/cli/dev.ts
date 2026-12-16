import { loadEnvFile } from "../util/env.js";
import { start } from "./main.js";

// `npm run review` and friends, inside this repository: reads its .env first.
loadEnvFile();
await start();
