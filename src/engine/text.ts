// Two-language text for anything the engine says to the user (warnings,
// notes, reasons). The UI picks the language; the engine stays pure.

import type { Text } from "./types";

export const T = (vi: string, en: string): Text => ({ vi, en });
