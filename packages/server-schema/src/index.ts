// NOTICE: a static re-export of the virtual module breaks rolldown 1.5's merged
// JS+dts graphs (INVALID_EXTERNAL_ID: the drizzle plugin resolves the id in the
// JS graph only, while the dts graph treats it as external). The await-import keeps
// the bundle inlined; the shape below mirrors the plugin's ambient `Migration`
// interface (@proj-airi/unplugin-drizzle-orm-migrations/types) so the emitted
// declaration stays self-contained — ambient module types do not survive dts emit.
interface DrizzleMigration {
  idx: number
  when: number
  tag: string
  hash: string
  sql: string[]
}

// eslint-disable-next-line antfu/no-top-level-await -- the virtual module is bundler-inlined; awaiting preserves the static re-export's value shape
const mod = await import('virtual:drizzle-migrations.sql' as string)
export const migrations: DrizzleMigration[] = mod.default
