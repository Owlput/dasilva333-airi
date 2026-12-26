import type { CardAvatarCarrier } from '@proj-airi/stage-ui/libs/model-drivers/binding'

import { storage } from '@proj-airi/stage-ui/database/storage'
import { readCardBinding } from '@proj-airi/stage-ui/libs/model-drivers/binding'

const ACTIVE_CARD_ID_KEY = 'airi-card-active-id'
const ACTIVE_CARD_ID_DEFAULT = 'default'
const CARDS_KEY = 'local:airi-cards'

export interface DriverBootPlan {
  /** The active card's driver record, when the listing has one; this is the only awaited record. */
  startup: string[]
  /** Every other discovered driver record, kept in listing order for after the host is running. */
  deferred: string[]
}

/**
 * Pick the one runtime-driver record worth awaiting before the stage host starts.
 *
 * The record address is the driver manifest id, which is the same id a card binding carries. This is data-driven:
 * no driver name is known here, and a stale or absent binding simply leaves every record for the deferred pass.
 */
export function planDriverBoot(addresses: readonly string[], startupDriverId: string | undefined): DriverBootPlan {
  const startup = startupDriverId ? addresses.find(address => address === startupDriverId) : undefined
  if (!startup)
    return { startup: [], deferred: [...addresses] }

  return {
    startup: [startup],
    deferred: addresses.filter(address => address !== startup),
  }
}

/** The driver id the persisted active card binds, if that card has a complete binding. */
export function startupDriverIdFromCards(
  cards: ReadonlyArray<readonly [string, CardAvatarCarrier]> | null | undefined,
  activeCardId: string | null | undefined,
): string | undefined {
  const selected = activeCardId || ACTIVE_CARD_ID_DEFAULT
  const card = cards?.find(([id]) => id === selected)?.[1]
  return card ? readCardBinding(card).binding?.driverId : undefined
}

/** Read the persisted active card and its bound driver id before the async card store boots. */
export async function readActiveCardDriverId(): Promise<string | undefined> {
  const cards = await storage.getItemRaw<Array<[string, CardAvatarCarrier]>>(CARDS_KEY)
  return startupDriverIdFromCards(cards, localStorage.getItem(ACTIVE_CARD_ID_KEY))
}
