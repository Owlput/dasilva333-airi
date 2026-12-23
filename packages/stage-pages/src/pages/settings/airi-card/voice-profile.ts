import type { VoiceProfile } from '@proj-airi/stage-ui/stores/providers'

type LegacyVoiceUst = VoiceProfile['ust'] & {
  autoLowercaseCapsThreshold?: number
  autoLowercaseCapsExclude?: string[]
  convertBracketsToTokenFormat?: boolean
}

/**
 * Builds the legacy UST profile shape these modals have always saved. The explicit
 * bracket actions keep the same mute/flatten behaviour as the old `mode`-only objects.
 */
export function createLegacyVoiceProfile(
  profile: Omit<VoiceProfile, 'ust'>,
  mode: 'mute' | 'flatten',
): VoiceProfile {
  const ust: LegacyVoiceUst = {
    enabled: true,
    asterisks: mode,
    squareBrackets: mode,
    parentheses: mode,
    angleBrackets: mode,
    customBracketEnabled: false,
    customBracketStart: '',
    customBracketEnd: '',
    customBracketAction: 'ignore',
    stripEmojis: true,
    stripSymbols: false,
    tildeReplacement: '',
    customReplacements: [],
    mode,
    customStripChars: '*_[]()<>"\'',
    autoLowercaseCapsThreshold: 2,
    autoLowercaseCapsExclude: [],
    convertBracketsToTokenFormat: true,
  }
  return { ...profile, ust }
}
