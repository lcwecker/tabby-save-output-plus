import { ConfigProvider } from 'tabby-core'

/** @hidden */
export class SaveOutputConfigProvider extends ConfigProvider {
    defaults = {
        saveOutput: {
            autoSave: 'off',
            // Profile types to record. Empty means every type.
            sessionTypes: [] as string[],
            autoSaveDirectory: null,
        },
    }

    platformDefaults = { }
}
