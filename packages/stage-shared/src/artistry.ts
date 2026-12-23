import { defineInvokeEventa } from '@moeru/eventa'

/**
 * Ask the host to render one picture. `provider` is a driver id from the artistry
 * catalogue; `settings` is that driver's own settings record. Nothing in the payload is
 * vendor-shaped: the driver reads what it declared.
 */
export const artistryGenerateHeadless = defineInvokeEventa<
  { imageUrl?: string, base64?: string, error?: string },
  {
    prompt: string
    model?: string
    provider?: string
    options?: Record<string, unknown>
    settings?: Record<string, unknown>
    image?: string
  }
>('eventa:invoke:electron:artistry:generate-headless')

export const artistryComfyHealthCheck = defineInvokeEventa<{ gpus: string, vramStr: string }, { url: string }>('eventa:invoke:electron:artistry:comfy-health-check')

export const ARTISTRY_PRESET_GROUPS = [
  {
    id: 'fabrics',
    label: 'Fabric Lab',
    icon: 'i-solar:palette-bold-duotone',
    presets: [
      {
        id: 'gold',
        label: 'Gold Leaf',
        icon: 'i-solar:star-bold-duotone',
        text: 'Divine Golden transformation. Pure white velvet fabric with thick 24k gold leaf embroidery and glowing white celestial patterns.',
      },
      {
        id: 'gothic',
        label: 'Midnight Gothic',
        icon: 'i-solar:ghost-bold-duotone',
        text: 'Midnight Gothic style. Deep matte black fabric, crimson lace ruffles, dark leather straps, silver scrollwork embroidery.',
      },
      {
        id: 'royal',
        label: 'Royal Porcelain',
        icon: 'i-solar:crown-minimalistic-bold-duotone',
        text: 'Royal Porcelain style. White silk base, hand-painted cobalt blue patterns, golden silk sashes, jade ornaments.',
      },
      {
        id: 'denim',
        label: 'Raw Indigo Denim',
        icon: 'i-solar:t-shirt-bold-duotone',
        text: 'Heavyweight dark indigo denim with thick orange contrast stitching and realistic weathered fading.',
      },
      {
        id: 'plaid',
        label: 'Classic Tartan Plaid',
        icon: 'i-solar:widget-bold-duotone',
        text: 'Traditional red and green Scottish wool plaid with a visible woven texture and cozy feel.',
      },
      {
        id: 'satin',
        label: 'Powder Blue Satin',
        icon: 'i-solar:water-drops-bold-duotone',
        text: 'Highly reflective, pale baby blue silk with smooth flowing "liquid" highlights and high luster.',
      },
      {
        id: 'hex',
        label: 'Tactical Hex-Grid',
        icon: 'i-solar:shield-bold-duotone',
        text: 'Matte olive drab fabric with a subtle hexagonal heat-pressed grid pattern and dark grey utility straps.',
      },
      {
        id: 'camo',
        label: 'Cyber Pink Camo',
        icon: 'i-solar:skateboarding-bold-duotone',
        text: 'Vibrant hot pink and charcoal grey urban camouflage with a slight tech-fabric sheen.',
      },
    ],
  },
  {
    id: 'hair',
    label: 'Hair Salon',
    icon: 'i-solar:scissors-bold-duotone',
    presets: [
      {
        id: 'silver',
        label: 'Iridescent Silver',
        icon: 'i-solar:snowflake-bold-duotone',
        text: 'Pure white hair with subtle prismatic "oil-slick" highlights that catch the light.',
      },
      {
        id: 'onyx',
        label: 'Onyx Gloss',
        icon: 'i-solar:moon-bold-duotone',
        text: 'Pitch black hair with a high-mirror shine and sharp, high-contrast highlights.',
      },
      {
        id: 'sunset',
        label: 'Sunset Ombre',
        icon: 'i-solar:sun-2-bold-duotone',
        text: 'Vibrant gradient from deep copper roots to fiery orange and golden blonde tips.',
      },
      {
        id: 'mint',
        label: 'Ghost Mint',
        icon: 'i-solar:leaf-bold-duotone',
        text: 'Soft, matte pastel mint green with a "cloud-like" ethereal texture.',
      },
      {
        id: 'pink',
        label: 'Bubblegum Pop',
        icon: 'i-solar:heart-bold-duotone',
        text: 'High-gloss, vibrant candy pink with a plastic-like shine and white "rim" highlights.',
      },
      {
        id: 'rainbow',
        label: 'Retrowave Rainbow',
        icon: 'i-solar:filters-bold-duotone',
        text: 'Multi-colored "raver girl" hair; dark roots with glowing neon streaks of cyan, magenta, and lime green.',
      },
    ],
  },
  {
    id: 'eyes',
    label: 'Iris Forge',
    icon: 'i-solar:eye-bold-duotone',
    presets: [
      {
        id: 'dragon',
        label: 'Dragon Slit',
        icon: 'i-solar:fire-bold-duotone',
        text: 'Glowing orange irises with vertical black slit pupils and a subtle reptilian texture.',
      },
      {
        id: 'heart',
        label: 'Succubus Heart',
        icon: 'i-solar:heart-angle-bold-duotone',
        text: 'Soft pink irises with glowing white heart-shaped pupils and a "love-struck" aura.',
      },
      {
        id: 'star',
        label: 'Celestial Star',
        icon: 'i-solar:star-fall-bold-duotone',
        text: 'Deep violet eyes with white star-shaped pupils and a subtle ring of stardust.',
      },
      {
        id: 'galaxy',
        label: 'Nebula Galaxy',
        icon: 'i-solar:atom-bold-duotone',
        text: 'Deep space irises containing tiny sparkling stars and purple nebula clusters.',
      },
      {
        id: 'cyber-eye',
        label: 'Cyber Scan',
        icon: 'i-solar:scanner-2-bold-duotone',
        text: 'Glowing cyan HUD-style eyes with digital scanning rings and data-stream pupils.',
      },
    ],
  },
  {
    id: 'special',
    label: 'Special Motifs',
    icon: 'i-solar:magic-stick-bold-duotone',
    presets: [
      {
        id: 'lotus',
        label: 'Argent Lotus',
        icon: 'i-solar:flower-bold-duotone',
        text: 'The Argent Lotus motif. Translucent white silk petal layers over heavy silver brocade, with delicate silver filigree lotus accents.',
      },
    ],
  },
]
