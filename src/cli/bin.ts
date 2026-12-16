#!/usr/bin/env node
import { start } from "./main.js";

// The published command. It never reads a .env file: it runs inside other
// people's repositories, whose files must not choose where a key is sent.
await start();
