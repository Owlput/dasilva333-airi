import type { ModuleBundleConfig } from './stores/useOnboardingV3Draft'

export type OnboardingV3Step
  = | 'welcome'
    | 'triage'
    | 'host'
    | 'appearance'
    | 'experience'
    | 'profile'
    | 'vessel'
    | 'consciousness'
    | 'persona'
    | 'hearing'
    | 'speech'
    | 'thinking'
    | 'vision'
    | 'screen'
    | 'proactivity'
    | 'artistry'
    | 'sensory'
    | 'memory'
    | 'tools'
    | 'finale'

export interface OnboardingV3StepDef {
  id: OnboardingV3Step
  label: string
  subtitle?: string
  index: number
  moduleKey?: keyof ModuleBundleConfig
  /** Only meaningful in the browser build, which is the only presenter. */
  webOnly?: boolean
}

export const ONBOARDING_V3_STEPS: OnboardingV3StepDef[] = [
  {
    id: 'welcome',
    label: 'Welcome',
    subtitle: 'Private Companion Studio',
    index: 0,
  },
  {
    id: 'triage',
    label: 'Account',
    subtitle: 'Account Sign-In & Architecture',
    index: 1,
  },
  {
    id: 'host',
    label: 'Remote Host',
    subtitle: 'Connect a Desktop Host',
    index: 2,
    webOnly: true,
  },
  {
    id: 'appearance',
    label: 'Appearance',
    subtitle: 'Language, Theme & Accent',
    index: 3,
  },
  {
    id: 'experience',
    label: 'Experience',
    subtitle: 'Interaction Archetype',
    index: 4,
  },
  {
    id: 'profile',
    label: 'User Profile',
    subtitle: 'Who Are You?',
    index: 5,
  },
  {
    id: 'vessel',
    label: 'Physical Vessel',
    subtitle: 'Live2D / VRM Avatar Body',
    index: 6,
  },
  {
    id: 'consciousness',
    label: 'Consciousness',
    subtitle: 'Reasoning Engine (LLM)',
    index: 7,
  },
  {
    id: 'persona',
    label: 'Soul & Persona',
    subtitle: 'Personality Core',
    index: 8,
  },
  {
    id: 'hearing',
    label: 'Hearing',
    subtitle: 'Voice Transcription (STT)',
    index: 9,
    moduleKey: 'hearing',
  },
  {
    id: 'speech',
    label: 'Speech',
    subtitle: 'Neural Voice Studio (TTS)',
    index: 10,
    moduleKey: 'speech',
  },
  {
    id: 'thinking',
    label: 'Thinking',
    subtitle: 'Pacing & Subconscious Asides',
    index: 11,
    moduleKey: 'thinking',
  },
  // The `emotions` step (12) was dropped in redesign v24: it embedded `EmotionCalibrationStudio`, whose preview
  // driver is the detached legacy renderer. The draft's emotion data (`modules.emotions`, cue allowlists) stays —
  // the starter-card commit already tolerates empty mappings.
  {
    id: 'vision',
    label: 'Vision',
    subtitle: 'Chat Photo & Image Analysis',
    index: 13,
    moduleKey: 'vision',
  },
  {
    id: 'proactivity',
    label: 'Proactivity',
    subtitle: 'Schedule, Heartbeats & Screen',
    index: 14,
    moduleKey: 'proactivity',
  },
  {
    id: 'artistry',
    label: 'Artistry',
    subtitle: 'Visuals & Autonomous Director',
    index: 15,
    moduleKey: 'artistry',
  },
  {
    id: 'memory',
    label: 'Memory',
    subtitle: 'Cognitive Memory Hierarchy',
    index: 16,
    moduleKey: 'memory',
  },
  {
    id: 'tools',
    label: 'Tools',
    subtitle: 'Automation & Desktop MCP',
    index: 17,
    moduleKey: 'tools',
  },
  {
    id: 'finale',
    label: 'Stage Finale',
    subtitle: 'Pre-Flight Readiness & Launch',
    index: 18,
  },
]

export function buildArtistryPromptFromPersona(charName?: string, tags?: string[], _series?: string): string {
  const ignoredBackgroundTags = new Set([
    'no humans',
    'no-humans',
    'black background',
    'black-background',
    'white background',
    'white-background',
    'grey background',
    'gray background',
    'simple background',
    'simple-background',
    'solid background',
    'solid-background',
    'monochrome',
    'borders',
    'border',
    'blank background',
    'blank-background',
  ])

  const cleanTags = (tags || [])
    .map(t => t.replace(/^#/, '').replace(/-/g, ' ').trim())
    .filter(t => t.length > 0 && !ignoredBackgroundTags.has(t.toLowerCase()))

  const parts = ['masterpiece', 'best quality', '1girl']
  const cleanName = (charName || '').trim()
  if (cleanName && !['AI Companion', 'Companion', 'Mochi-chan'].includes(cleanName)) {
    parts.push(cleanName)
  }
  if (cleanTags.length > 0) {
    parts.push(...cleanTags)
  }
  parts.push('detailed anime aesthetic,')
  return parts.join(', ')
}
