import { defineConfig, type Plugin } from "vite";
import { resolve } from "node:path";

/**
 * URL pubblico del sito (es. SITE_URL=https://example.org/terrasini/ npm run build):
 * serve ai meta tag di condivisione, che vogliono indirizzi assoluti. Senza, restano relativi.
 */
function siteUrl(): Plugin {
  let url = process.env.SITE_URL ?? "";
  if (url && !url.endsWith("/")) url += "/";
  return {
    name: "site-url",
    transformIndexHtml(html) {
      if (!url) html = html.replace(/\s*<meta property="og:url"[^>]*>/, "");
      return html.replaceAll("__SITE_URL__", url);
    },
  };
}

export default defineConfig({
  base: "./",
  plugins: [siteUrl()],
  build: {
    target: "es2022",
    // three.js da solo pesa ~570 KB (~140 KB gzip): ok per un gioco caricato una volta
    chunkSizeWarningLimit: 700,
    rollupOptions: {
      input: {
        main: resolve(__dirname, "index.html"),
        debug: resolve(__dirname, "debug/index.html"),
      },
    },
  },
});
