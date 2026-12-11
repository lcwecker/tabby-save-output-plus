import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import sanitizeFilename from 'sanitize-filename'
import { Injectable } from '@angular/core'
import { Subscription } from 'rxjs'
import { ConfigService } from 'tabby-core'
import { TerminalDecorator, BaseTerminalTabComponent, BaseSession } from 'tabby-terminal'
import { RecordingSession } from './recording'

@Injectable()
export class SaveOutputDecorator extends TerminalDecorator {
    private recordings = new Map<BaseTerminalTabComponent<any>, RecordingSession>()
    private renameTimers = new Map<BaseTerminalTabComponent<any>, ReturnType<typeof setTimeout>>()

    constructor (
        private config: ConfigService,
    ) {
        super()
    }

    attach (tab: BaseTerminalTabComponent<any>): void {
        if (!this.shouldSave(tab)) {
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
        this.finishRecording(tab)
        super.detach(tab)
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
        this.finishRecording(tab)

        const sessionRecording = new RecordingSession({
            path: this.generatePath(tab),
            deleteIfEmpty: true,
            onError: () => {
                if (this.recordings.get(tab) === sessionRecording) {
                    this.recordings.delete(tab)
                }
                const timer = this.renameTimers.get(tab)
                if (timer) {
                    clearTimeout(timer)
                    this.renameTimers.delete(tab)
                }
            },
        })
        this.recordings.set(tab, sessionRecording)

        // wait for the title to settle, then rename to the settled title
        const timer = setTimeout(() => {
            this.renameTimers.delete(tab)
            const newPath = this.generatePath(tab)
            fs.rename(sessionRecording.filePath, newPath, err => {
                if (!err) {
                    sessionRecording.renameTo(newPath)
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
            this.finishRecording(tab)
        })
        sessionRecording.track(destroyedSubscription)
        this.trackSubscription(tab, destroyedSubscription)
    }

    /** Close the recording and drop it. Safe to call twice. */
    private finishRecording (tab: BaseTerminalTabComponent<any>): void {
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
        void recording.stop()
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
