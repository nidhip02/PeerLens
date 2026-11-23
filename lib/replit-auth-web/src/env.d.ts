// Vite provides import.meta.env at build time in the web app that uses this lib.
interface ImportMetaEnv {
  readonly BASE_URL: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
