import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import sanitizeFilename from 'sanitize-filename'
import { Injectable } from '@angular/core'
import { Subscription } from 'rxjs'
import { AppService, ConfigService, LogService, Logger, NotificationsService } from 'tabby-core'
import { TerminalDecorator, BaseTerminalTabComponent, BaseSession } from 'tabby-terminal'
import { RecordingSession } from './recording'

@Injectable()
export class SaveOutputDecorator extends TerminalDecorator {
    private recordings = new Map<BaseTerminalTabComponent<any>, RecordingSession>()
    private renameTimers = new Map<BaseTerminalTabComponent<any>, ReturnType<typeof setTimeout>>()
    private hookedTabs = new WeakSet<BaseTerminalTabComponent<any>>()
    private hookedContainers = new WeakSet<any>()
    private logger: Logger|null = null

    constructor (
        private config: ConfigService,
        private app?: AppService,
        logService?: LogService,
        private notifications?: NotificationsService,
    ) {
        super()
        this.logger = logService?.create('save-output-plus') ?? null

        // Restored tabs normally reach attach() when their frontend reports its
        // first size. Hook tabs as soon as they appear too, so a restored tab
        // still gets recorded if that path is skipped or delayed.
        try {
            this.app?.tabOpened$.subscribe(tab => this.hookTopLevelTab(tab))
            for (const tab of this.app?.tabs ?? []) {
                this.hookTopLevelTab(tab)
            }
        } catch (error) {
            this.logger?.warn('Could not hook tab opening', error)
        }
    }

    attach (tab: BaseTerminalTabComponent<any>): void {
        if (this.hookedTabs.has(tab)) {
            return
        }
        this.hookedTabs.add(tab)

        const store = this.config.store?.saveOutput
        const save = this.shouldSave(tab)
        this.logger?.debug(
            `attach ${tab.constructor?.name}: profile=${tab.profile?.type} ` +
            `autoSave=${store?.autoSave} sessionTypes=${JSON.stringify(store?.sessionTypes)} ` +
            `session=${tab.session ? 'yes' : 'no'} save=${save}`,
        )
        if (!save) {
            return
        }

        if (tab.sessionChanged$) { // v136+
            this.trackSubscription(tab, tab.sessionChanged$.subscribe(session => {
                if (session) {
                    this.attachToSession(session, tab)
                }
            }))
        }
        if (tab.session) {
            this.attachToSession(tab.session, tab)
        }
    }

    detach (tab: BaseTerminalTabComponent<any>): void {
        this.finishRecording(tab, 'detach')
        super.detach(tab)
    }

    /** Hook terminal tabs added directly or inside a split tab. */
    private hookTopLevelTab (tab: any): void {
        if (!tab) {
            return
        }
        const container = tab
        if (typeof container.getAllTabs === 'function' && (container.tabAdded$ || container.initialized$)) {
            if (this.hookedContainers.has(container)) {
                return
            }
            this.hookedContainers.add(container)
            for (const child of container.getAllTabs() ?? []) {
                this.hookTopLevelTab(child)
            }
            container.tabAdded$?.subscribe((child: any) => this.hookTopLevelTab(child))
            container.initialized$?.subscribe(() => {
                for (const child of container.getAllTabs() ?? []) {
                    this.hookTopLevelTab(child)
                }
            })
            return
        }
        this.hookTerminalTab(container)
    }

    private hookTerminalTab (tab: any): void {
        if (tab.sessionChanged$ === undefined || tab.output$ === undefined || !tab.profile) {
            return
        }
        this.attach(tab)
    }

    /**
     * Track a subscription with the base class so detach() cancels it.
     * The subscribeUntilDetached helper exists on every supported Tabby;
     * the guard only keeps minimal host stubs from crashing attach().
     */
    private trackSubscription (tab: BaseTerminalTabComponent<any>, subscription: Subscription): void {
        if (typeof super.subscribeUntilDetached === 'function') {
            super.subscribeUntilDetached(tab, subscription)
        }
    }

    /** Whether this tab's profile type is selected for automatic saving. */
    private shouldSave (tab: BaseTerminalTabComponent<any>): boolean {
        const store = this.config.store.saveOutput
        if (store.autoSave === 'off') {
            return false
        }

        const configured: string[] = Array.isArray(store.sessionTypes) ? store.sessionTypes : []
        // Config written before session types existed could only say "SSH only"
        if (!configured.length && store.autoSave === 'ssh') {
            return tab.profile?.type === 'ssh'
        }
        if (!configured.length) {
            return true
        }
        return configured.includes(tab.profile?.type)
    }

    private attachToSession (session: BaseSession, tab: BaseTerminalTabComponent<any>) {
        // Reconnects and session changes must not stack duplicate subscriptions.
        this.finishRecording(tab, 'session-replaced')

        const recordingPath = this.generatePath(tab)
        let sessionRecording: RecordingSession
        sessionRecording = new RecordingSession({
            path: recordingPath,
            deleteIfEmpty: true,
            onError: error => {
                this.logger?.error(`Recording failed for ${recordingPath}: ${error.message}`)
                this.notifications?.error(`Could not save output: ${error.message}`, 'Save Output Plus')
                if (this.recordings.get(tab) === sessionRecording) {
                    this.finishRecording(tab, 'error')
                }
            },
        })
        this.recordings.set(tab, sessionRecording)
        this.logger?.info(`Recording started: ${recordingPath}`)

        // wait for the title to settle, then rename to the settled title
        const timer = setTimeout(() => {
            this.renameTimers.delete(tab)
            const newPath = this.generatePath(tab)
            fs.rename(sessionRecording.filePath, newPath, err => {
                if (!err) {
                    sessionRecording.renameTo(newPath)
                } else {
                    this.logger?.warn(`Could not rename ${sessionRecording.filePath} to ${newPath}: ${err.message}`)
                }
            })
        }, 5000)
        this.renameTimers.set(tab, timer)

        // The output callback only enqueues raw chunks; ANSI cleaning and the
        // file write happen together inside the log writer, off this path.
        const outputSubscription = session.output$.subscribe(data => {
            sessionRecording.push(data)
        })
        sessionRecording.track(outputSubscription)
        this.trackSubscription(tab, outputSubscription)

        const destroyedSubscription = session.destroyed$.subscribe(() => {
            // Only stop the recording that belongs to this session; a late
            // destroyed$ from a replaced session must not kill its successor.
            if (this.recordings.get(tab) === sessionRecording) {
                this.finishRecording(tab, 'session-destroyed')
            }
        })
        sessionRecording.track(destroyedSubscription)
        this.trackSubscription(tab, destroyedSubscription)
    }

    /** Close the recording and drop it. Safe to call twice. */
    private finishRecording (tab: BaseTerminalTabComponent<any>, reason = 'stop'): void {
        const timer = this.renameTimers.get(tab)
        if (timer) {
            clearTimeout(timer)
            this.renameTimers.delete(tab)
        }
        const recording = this.recordings.get(tab)
        if (!recording) {
            return
        }
        this.recordings.delete(tab)
        const filePath = recording.filePath
        this.logger?.info(`Recording stopping (${reason}): ${filePath}`)
        void recording.stop().then(total => {
            this.logger?.info(`Recording closed (${reason}): ${filePath} chars=${total}`)
        })
    }

    private generatePath (tab: BaseTerminalTabComponent<any>): string {
        const directory = this.config.store.saveOutput.autoSaveDirectory || os.homedir()
        // Windows rejects ':' in file names; ISO stamps carry it in the time
        // part, so scrub the stamp before joining (keeps names readable).
        const stamp = new Date().toISOString().replace(/[:.]/g, '-')
        const title = sanitizeFilename(tab.customTitle || tab.title || 'Untitled') || 'Untitled'
        return path.join(directory, `${stamp} - ${title}.txt`)
    }
}
