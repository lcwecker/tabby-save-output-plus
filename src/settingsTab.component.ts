/* eslint-disable @typescript-eslint/explicit-module-boundary-types */
import { Component, OnInit } from '@angular/core'
import { ConfigService, ProfilesService } from 'tabby-core'
import { ElectronHostWindow, ElectronService } from 'tabby-electron'

/** @hidden */
@Component({
    template: require('./settingsTab.component.pug'),
})
export class SaveOutputSettingsTabComponent implements OnInit {
    /** Profile types the user actually has configured, e.g. local, ssh, serial */
    availableTypes: string[] = []

    constructor (
        public config: ConfigService,
        private electron: ElectronService,
        private hostWindow: ElectronHostWindow,
        private profiles: ProfilesService,
    ) { }

    async ngOnInit (): Promise<void> {
        const profiles = await this.profiles.getProfiles()
        this.availableTypes = [...new Set(profiles.map(x => x.type))].sort()

        // The old three way switch could only mean "SSH only"; carry it over
        const store = this.config.store.saveOutput
        if (store.autoSave === 'ssh') {
            store.sessionTypes = ['ssh']
            store.autoSave = 'on'
            this.config.save()
        }
        if (!Array.isArray(store.sessionTypes)) {
            store.sessionTypes = []
            this.config.save()
        }
    }

    isTypeEnabled (type: string): boolean {
        return (this.config.store.saveOutput.sessionTypes ?? []).includes(type)
    }

    toggleType (type: string, enabled: boolean): void {
        const types: string[] = this.config.store.saveOutput.sessionTypes ?? []
        const next = enabled ? [...new Set([...types, type])] : types.filter(x => x !== type)
        this.config.store.saveOutput.sessionTypes = next
        this.config.save()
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

}
