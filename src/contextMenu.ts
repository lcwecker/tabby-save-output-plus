import { Injectable } from '@angular/core'
import { ToastrService } from 'ngx-toastr'
import { MenuItemOptions } from 'tabby-core'
import { ElectronService, ElectronHostWindow } from 'tabby-electron'
import { BaseTerminalTabComponent, TerminalContextMenuItemProvider } from 'tabby-terminal'
import { RecordingSession } from './recording'

import './styles.scss'

interface ManualRecording {
    session: RecordingSession
    ui: HTMLElement | null
    stopped: boolean
}

@Injectable()
export class SaveOutputContextMenu extends TerminalContextMenuItemProvider {
    weight = 1
    private recordings = new Map<BaseTerminalTabComponent<any>, ManualRecording>()

    constructor (
        private toastr: ToastrService,
        private electron: ElectronService,
        private hostWindow: ElectronHostWindow,
    ) {
        super()
    }

    async getItems (tab: BaseTerminalTabComponent<any>): Promise<MenuItemOptions[]> {
        return [
            {
                label: 'Save output to file...',
                click: () => {
                    setTimeout(() => {
                        this.start(tab)
                    })
                }
            },
        ]
    }

    start (tab: BaseTerminalTabComponent<any>) {
        if (this.recordings.has(tab)) {
            return
        }

        let savePath = this.electron.dialog.showSaveDialogSync(
            this.hostWindow.getWindow(),
            { defaultPath: 'terminal-log.txt' }
        )

        if (!savePath) {
            return
        }

        const parent = tab.element.nativeElement.querySelector('.content') ?? tab.element.nativeElement
        let ui: HTMLElement | null = document.createElement('div')
        ui.classList.add('save-output-ui')
        parent.appendChild(ui)
        ui.innerHTML = require('./ui.pug')

        const recording: ManualRecording = {
            session: null as unknown as RecordingSession,
            ui,
            stopped: false,
        }
        recording.session = new RecordingSession({
            path: savePath,
            onError: error => {
                this.toastr.error(`Could not save output: ${error.message}`, 'Save Output Plus')
                this.teardown(tab, recording, false)
            },
        })
        this.recordings.set(tab, recording)
        recording.session.onStopped(() => {
            // The Stop button path announces via teardown; this covers the
            // stream finishing underneath us (error or session end).
            if (this.recordings.get(tab) === recording) {
                this.teardown(tab, recording, false)
            }
        })

        // The output callback only enqueues raw chunks; ANSI cleaning and the
        // file write happen together inside the log writer, off this path.
        const subscription = tab.output$.subscribe(data => {
            recording.session.push(data)
        })
        recording.session.track(subscription)

        // Closing the tab mid-recording still has to flush and close the file.
        try {
            recording.session.track(tab.destroyed$.subscribe(() => this.stop(tab)))
        } catch {
            // Older Tabby versions without tab.destroyed$ keep the Stop button path.
        }

        const button = ui.querySelector('button')
        if (button) {
            button.addEventListener('click', () => this.stop(tab))
        }
    }

    private stop (tab: BaseTerminalTabComponent<any>) {
        const recording = this.recordings.get(tab)
        if (!recording || recording.stopped) {
            return
        }
        this.teardown(tab, recording, true)
    }

    private teardown (tab: BaseTerminalTabComponent<any>, recording: ManualRecording, announce: boolean) {
        if (recording.stopped) {
            return
        }
        recording.stopped = true
        if (this.recordings.get(tab) === recording) {
            this.recordings.delete(tab)
        }
        if (recording.ui?.parentNode) {
            recording.ui.parentNode.removeChild(recording.ui)
        }
        void recording.session.stop().then(() => {
            if (announce) {
                this.toastr.info('File saved')
            }
        })
    }
}
