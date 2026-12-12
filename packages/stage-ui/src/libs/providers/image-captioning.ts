import { listProviderDefinitions } from '../../stores/providers/catalog'

/**
 * The provider that captions images for the app, or `undefined` when this build ships none.
 *
 * Captioning is a task a provider may declare; asking the catalogue keeps the id out of
 * every modal that needs a description of the user's avatar.
 */
export function imageCaptioningProviderId(): string | undefined {
  return listProviderDefinitions().find(definition => definition.tasks?.includes('image-to-text'))?.id
}
