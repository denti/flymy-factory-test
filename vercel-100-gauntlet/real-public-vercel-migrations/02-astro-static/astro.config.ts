import { defineConfig } from 'astro/config';

// Migrated from upstream vercel/examples/framework-boilerplates/astro
// Upstream used: output: 'server' + adapter: vercel({ imageService: true, webAnalytics: { enabled: true } })
// FlyMy.AI static Site hosting uses output: 'static' and deploys ./dist via apps_artifact_upload.
export default defineConfig({
  output: 'static',
});
