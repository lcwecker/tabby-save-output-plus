import * as fs from 'fs'
import { Subscription } from 'rxjs'
import { createLogWriter, LogWriter, LogWriterOptions } from './logWriter'

/**
 * One recording session: owns the file stream, the async log writer and the
 * output subscription for a single tab. Both the automatic decorator and the
 * manual context-menu recorder drive the same lifecycle through here:
 *
 *   start (build stream + writer, subscribe raw output)
 *     -> push (callback only enqueues; cleaning happens in the writer)
 *     -> stop (unsubscribe, flush tail via writer.close, settle callbacks)
 *
 * stop() is idempotent and safe to call from every termination path
 * (tab destroyed, session destroyed, manual Stop, stream error).
 */
export interface RecordingOptions {
    /** Path of the log file to write. */
    path: string
    /** Called when the writer reports a stream error. */
    onError: (error: Error) => void
    /** Drop the file when the session ends with zero cleaned characters. */
    deleteIfEmpty?: boolean
    /** Writer tuning: fsync interval. */
    writerOptions?: LogWriterOptions
}

export class RecordingSession {
    subscriptions: Subscription[] = []
    stopped = false

    private writer: LogWriter
    private path: string
    private deleteIfEmpty: boolean
    private onStoppedCallbacks: Array<(total: number) => void> = []
    private stopPromise: Promise<number> | null = null

    constructor (options: RecordingOptions) {
        this.path = options.path
        this.deleteIfEmpty = options.deleteIfEmpty ?? false
        const stream = fs.createWriteStream(options.path)
        this.writer = createLogWriter(stream, options.onError, options.writerOptions)
    }

    /** Enqueue a raw terminal chunk. Cheap: no cleaning, no I/O. */
    push (data: string): void {
        if (!this.stopped) {
            this.writer.push(data)
        }
    }

    /** Track a subscription so stop() cancels it along with the writer. */
    track (subscription: Subscription): void {
        if (this.stopped) {
            subscription.unsubscribe()
            return
        }
        this.subscriptions.push(subscription)
    }

    /** Register a callback fired once the stream has fully closed. */
    onStopped (callback: (total: number) => void): void {
        if (this.stopPromise) {
            void this.stopPromise.then(callback)
            return
        }
        this.onStoppedCallbacks.push(callback)
    }

    /** Cleaned characters handed to the stream so far. */
    get bytesWritten (): number {
        return this.writer.bytesWritten
    }

    get filePath (): string {
        return this.path
    }

    /** Point the session at a renamed file (title settled after start). */
    renameTo (newPath: string): void {
        this.path = newPath
    }

    /**
     * Unsubscribe, flush the cleaner tail and close the stream.
     * Resolves with the total cleaned characters written; deletes an empty
     * file when deleteIfEmpty is set. Safe to call more than once.
     */
    stop (): Promise<number> {
        if (this.stopPromise) {
            return this.stopPromise
        }
        this.stopped = true
        const subscriptions = this.subscriptions.splice(0)
        for (const subscription of subscriptions) {
            subscription.unsubscribe()
        }
        this.stopPromise = this.writer.close().then(total => {
            const callbacks = this.onStoppedCallbacks.splice(0)
            for (const callback of callbacks) {
                callback(total)
            }
            if (this.deleteIfEmpty && !total) {
                fs.unlink(this.path, () => null)
            }
            return total
        })
        return this.stopPromise
    }
}
