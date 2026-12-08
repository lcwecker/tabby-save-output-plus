import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import sanitizeFilename from 'sanitize-filename'
import { Injectable } from '@angular/core'
import { ConfigService } from 'tabby-core'
import { TerminalDecorator, BaseTerminalTabComponent, BaseSession } from 'tabby-terminal'
import { createOutputCleaner } from './util'

@Injectable()
export class SaveOutputDecorator extends TerminalDecorator {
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
            tab.sessionChanged$.subscribe(session => {
                if (session) {
                    this.attachToSession(session, tab)
                }
            })
        }
        if (tab.session) {
            this.attachToSession(tab.session, tab)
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
        let outputPath = this.generatePath(tab)
        const stream = fs.createWriteStream(outputPath)
        const cleaner = createOutputCleaner()
        let dataLength = 0

        // wait for the title to settle
        setTimeout(() => {
            let newPath = this.generatePath(tab)
            fs.rename(outputPath, newPath, err => {
                if (!err) {
                    outputPath = newPath
                }
            })
        }, 5000)

        session.output$.subscribe(data => {
            data = cleaner.push(data)
            dataLength += data.length
            stream.write(data, 'utf8')
        })

        session.destroyed$.subscribe(() => {
            const tail = cleaner.flush()
            if (tail) {
                stream.write(tail, 'utf8')
            }
            stream.close()
            if (!dataLength) {
                fs.unlink(outputPath, () => null)
            }
        })
    }

    private generatePath (tab: BaseTerminalTabComponent<any>): string {
        let outputPath = this.config.store.saveOutput.autoSaveDirectory || os.homedir()
        let outputName = new Date().toISOString() + ' - ' + (tab.customTitle || tab.title || 'Untitled') + '.txt'
        outputName = sanitizeFilename(outputName)
        return path.join(outputPath, outputName)
    }
}
