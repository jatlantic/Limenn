// Test documents live in fixtures/, which is not in git (local only). Tests that need one skip when it is missing.
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const FIXTURES = fileURLToPath(new URL('../fixtures/', import.meta.url));
export const hasFixture = (...names: string[]) => names.every((n) => existsSync(FIXTURES + n));
