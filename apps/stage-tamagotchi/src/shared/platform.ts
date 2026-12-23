/**
 * One platform identity per application, one explicit master in Electron main, and one slave
 * per renderer window. The web app has no second process and uses its own single master.
 */
export const AIRI_PLATFORM_ID = 'ai.moeru.airi'
export const AIRI_PLATFORM_MASTER_INSTANCE_ID = 'main'

export function rendererPlatformInstanceId(webContentsId: number): string {
  return `renderer-${webContentsId}`
}
