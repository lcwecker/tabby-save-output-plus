import * as fs from 'fs'
import { createLogCleaner } from './util'

/**
 * Asynchronous log writer: the terminal callback only enqueues the raw chunk,
 * ANSI cleaning and file writing happen together here, off the output path.
 *
 * push() never cleans. Chunks coalesce on a setImmediate tick so a burst of
 * tiny reads becomes one clean+write pass, and stream backpressure pauses
 * the drain until the file catches up. close() resolves once the cleaner
 * tail and the final unterminated line are flushed and the stream has ended.
 *
 * Streams offering sync() are synced periodically and on close. The current
 * editable line stays in memory until a line break, overflow or close.
 */
export interface LogWriterOptions {
    /** Fsync interval in ms; also synced once on close. 0 disables. */
    fsyncIntervalMs?: number
}

export interface LogWriter {
    /** Enqueue a raw terminal chunk. Cheap: no cleaning, no I/O. */
    push (data: string): void
    /** Total cleaned characters handed to the stream so far. */
    readonly bytesWritten: number
    /**
     * Flush the cleaner tail and close the stream.
     * Resolves with the total number of cleaned characters written.
     */
    close (): Promise<number>
}

const DEFAULT_FSYNC_INTERVAL_MS = 60_000

type SyncableStream = fs.WriteStream & { sync?: (callback?: (err?: Error | null) => void) => void }

export function createLogWriter (
    stream: fs.WriteStream,
    onError: (error: Error) => void,
    options: LogWriterOptions = {},
): LogWriter {
    const fsyncIntervalMs = options.fsyncIntervalMs ?? DEFAULT_FSYNC_INTERVAL_MS

    const cleaner = createLogCleaner()
    const queue: string[] = []
    let scheduled = false
    let draining = false
    let closed = false
    let failed = false
    let bytesWritten = 0
    let fsyncTimer: ReturnType<typeof setInterval> | null = null
    let closePromise: Promise<number> | null = null
    let resolveClose: ((total: number) => void) | null = null

    const fail = (error: Error) => {
        if (failed) {
            return
        }
        failed = true
        queue.length = 0
        if (fsyncTimer) {
            clearInterval(fsyncTimer)
            fsyncTimer = null
        }
        onError(error)
        if (resolveClose) {
            const resolve = resolveClose
            resolveClose = null
            resolve(bytesWritten)
        }
    }

    const syncStream = (done: () => void) => {
        const target = stream as SyncableStream
        if (typeof target.sync !== 'function') {
            done()
            return
        }
        try {
            target.sync(() => done())
        } catch {
            done()
        }
    }

    // A bad destination (moved directory, no permission) must fail this
    // recording quietly instead of crashing the renderer.
    if (typeof stream.on === 'function') {
        stream.on('error', fail)
    }

    if (fsyncIntervalMs > 0) {
        fsyncTimer = setInterval(() => {
            if (!failed) {
                syncStream(() => null)
            }
        }, fsyncIntervalMs)
        if (typeof fsyncTimer.unref === 'function') {
            fsyncTimer.unref()
        }
    }

    const finishClose = () => {
        if (failed) {
            if (resolveClose) {
                const resolve = resolveClose
                resolveClose = null
                resolve(bytesWritten)
            }
            return
        }
        try {
            const tail = cleaner.flush()
            if (tail) {
                bytesWritten += tail.length
                stream.write(tail, 'utf8')
            }
        } catch (error) {
            fail(error instanceof Error ? error : new Error(String(error)))
            return
        }
        syncStream(() => {
            stream.end(() => {
                if (fsyncTimer) {
                    clearInterval(fsyncTimer)
                    fsyncTimer = null
                }
                if (resolveClose) {
                    const resolve = resolveClose
                    resolveClose = null
                    resolve(bytesWritten)
                }
            })
        })
    }

    const drain = () => {
        scheduled = false
        if (draining || failed) {
            return
        }
        if (!queue.length) {
            if (closed) {
                finishClose()
            }
            return
        }

        draining = true
        let cleaned = ''
        try {
            while (queue.length) {
                cleaned += cleaner.push(queue.shift() as string)
            }
        } catch (error) {
            draining = false
            fail(error instanceof Error ? error : new Error(String(error)))
            return
        }

        const proceed = () => {
            draining = false
            if (failed) {
                return
            }
            if (queue.length) {
                schedule()
            } else if (closed) {
                finishClose()
            }
        }

        if (!cleaned) {
            proceed()
            return
        }
        bytesWritten += cleaned.length
        let accepted: boolean
        try {
            accepted = stream.write(cleaned, 'utf8')
        } catch (error) {
            draining = false
            fail(error instanceof Error ? error : new Error(String(error)))
            return
        }
        if (accepted) {
            proceed()
        } else if (typeof stream.once === 'function') {
            stream.once('drain', proceed)
        } else {
            proceed()
        }
    }

    const schedule = () => {
        if (scheduled || draining || failed) {
            return
        }
        scheduled = true
        setImmediate(drain)
    }

    return {
        push (data: string): void {
            if (closed || failed) {
                return
            }
            queue.push(data)
            schedule()
        },
        get bytesWritten (): number {
            return bytesWritten
        },
        close (): Promise<number> {
            if (!closePromise) {
                closed = true
                closePromise = new Promise<number>(resolve => {
                    resolveClose = resolve
                })
                if (failed) {
                    if (resolveClose) {
                        const resolve = resolveClose
                        resolveClose = null
                        resolve(bytesWritten)
                    }
                } else if (!draining) {
                    schedule()
                }
                // While draining, proceed() / drain() pick up the close flag.
            }
            return closePromise
        },
    }
}
