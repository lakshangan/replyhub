import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { handleXApiRequest } from './backend/server.mjs';

function xApiDevMiddleware(): Plugin {
  return {
    name: 'x-api-dev-middleware',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        if (
          !req.url?.startsWith('/api/x/') &&
          !req.url?.startsWith('/api/auth/') &&
          !req.url?.startsWith('/api/members') &&
          !req.url?.startsWith('/api/engine/')
        ) {
          return next();
        }
        const handled = await handleXApiRequest(req, res);
        if (!handled) {
          next();
        }
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), xApiDevMiddleware()],
  server: {
    // The engine database and auth file change constantly; never reload the app for them.
    watch: { ignored: ['**/backend/data/**', '**/backend/auth-db.json'] },
  },
});
