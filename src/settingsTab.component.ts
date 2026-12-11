/* eslint-disable @typescript-eslint/explicit-module-boundary-types */
import * as os from 'os'
import { Component, OnInit } from '@angular/core'
import { ConfigService, NotificationsService, ProfilesService } from 'tabby-core'
import { ElectronHostWindow, ElectronService } from 'tabby-electron'

/** @hidden */
@Component({
    template: require('./settingsTab.component.pug'),
})
export class SaveOutputSettingsTabComponent implements OnInit {
    availableTypes: string[] = []
    private sessionTypesSave = Promise.resolve()

    constructor (
        public config: ConfigService,
        private electron: ElectronService,
        private hostWindow: ElectronHostWindow,
        private profiles: ProfilesService,
        private notifications: NotificationsService,
    ) { }

    get selectedTypes (): string[] {
        const store = this.config.store.saveOutput
        if (Array.isArray(store.sessionTypes) && store.sessionTypes.length) {
            return store.sessionTypes
        }
        return store.autoSave === 'ssh' ? ['ssh'] : []
    }

    async ngOnInit (): Promise<void> {
        // Migrate the old "SSH only" mode without changing which types are saved.
        const store = this.config.store.saveOutput
        if (store.autoSave === 'ssh') {
            store.sessionTypes = this.selectedTypes
            store.autoSave = 'on'
            await this.config.save()
        }

        const profiles = await this.profiles.getProfiles()
        this.availableTypes = [...new Set([...profiles.map(profile => profile.type), ...this.selectedTypes])].sort()
    }

    isTypeSelected (type: string): boolean {
        return this.selectedTypes.includes(type)
    }

    selectAllTypes (): Promise<void> {
        return this.changeSessionTypes(types => types.length ? [] : types)
    }

    toggleType (type: string): Promise<void> {
        return this.changeSessionTypes(types => {
            if (!types.includes(type)) {
                return [...types, type]
            }
            // Switching from a single type to all types requires an explicit selection.
            return types.length > 1 ? types.filter(selected => selected !== type) : types
        })
    }

    private changeSessionTypes (select: (types: string[]) => string[]): Promise<void> {
        // Process rapid clicks in order so each selection is based on the last saved one.
        this.sessionTypesSave = this.sessionTypesSave.then(async () => {
            const current = this.selectedTypes
            const next = select(current)
            if (next === current) {
                return
            }

            const store = this.config.store.saveOutput
            const previous = store.sessionTypes
            store.sessionTypes = next
            try {
                await this.config.save()
            } catch {
                store.sessionTypes = previous
                this.notifications.error('Could not save session types.', 'Save Output Plus')
                return
            }

            this.notifications.info('Session types saved. Reopen affected tabs to apply.', 'Save Output Plus')
        })
        return this.sessionTypesSave
    }

    async pickDirectory (): Promise<void> {
        const paths = (await this.electron.dialog.showOpenDialog(
            this.hostWindow.getWindow(),
            {
                properties: ['openDirectory', 'showHiddenFiles'],
            }
        )).filePaths
        if (paths[0]) {
            this.config.store.saveOutput.autoSaveDirectory = paths[0]
            this.config.save()
        }
    }

    async openDirectory (): Promise<void> {
        const directory = this.config.store.saveOutput.autoSaveDirectory || os.homedir()
        try {
            const error = await this.electron.shell.openPath(directory)
            if (error) {
                this.notifications.error(`Could not open directory: ${error}`, 'Save Output Plus')
            }
        } catch (error) {
            this.notifications.error(`Could not open directory: ${String(error)}`, 'Save Output Plus')
        }
    }

}
