/// <reference types="vite/client" />
/// <reference types="../../vite-env.d.ts" />

interface ImportMetaEnv {
  readonly VITE_APP_TARGET_HUGGINGFACE_SPACE: string
  readonly VITE_PLATFORM_MASTER_INSTANCE_ID?: string
  readonly VITE_SERVER_URL?: string
  // more env variables...
}
