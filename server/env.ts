// Loads <project>/.env into process.env when running from source (npm run dev, node server/main.ts,
// the tools). Variables that are already set win, so the installed program, which sets its own
// before it loads the server, is not affected. See .env.example for the variables.
// Import this module first, before any module that reads process.env when it loads.
import path from 'node:path';

const file = path.resolve(import.meta.dirname ?? '.', '..', '.env');
try {
  process.loadEnvFile(file);
} catch {
  // no .env file: the defaults apply
}
