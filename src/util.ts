import stripAnsi from 'strip-ansi'

/**
 * One complete unit of terminal output: a plain character, a CSI sequence, an OSC
 * string, or a two character ESC sequence.
 *
 * The repetition stops exactly at a sequence that the chunk cut in half, which is
 * what the caller keeps for the next chunk.
 */
const COMPLETE_UNIT = /^(?:[^\x1b]|\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[^[\]])*/

/** OSC strings carry window titles and hyperlinks; strip-ansi leaves them alone. */
const OSC_SEQUENCE = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g

/** An incomplete sequence longer than this is dropped instead of buffered forever. */
const MAX_PENDING_LENGTH = 256

export interface OutputCleaner {
    /** Strip the ANSI codes of a chunk and return the part that is safe to write. */
    push (data: string): string
    /** Return whatever is still buffered, for the end of the stream. */
    flush (): string
}

/**
 * Terminal output arrives in chunks whose boundaries fall anywhere, including in
 * the middle of an ANSI sequence. A stateless cleaner splits `ESC[1;32m` into `2m`
 * that no later cleanup can recognise, so each stream needs its own state: the
 * unfinished tail is carried over and joined with the next chunk.
 */
export function createOutputCleaner (): OutputCleaner {
    let pending = ''

    return {
        push (data: string): string {
            const source = pending + data
            const match = COMPLETE_UNIT.exec(source)
            const complete = match ? match[0] : ''
            const rest = source.slice(complete.length)
            pending = rest.length <= MAX_PENDING_LENGTH ? rest : ''
            return stripAnsi(complete.replace(OSC_SEQUENCE, ''))
        },
        flush (): string {
            const rest = pending
            pending = ''
            return stripAnsi(rest.replace(OSC_SEQUENCE, ''))
        },
    }
}

const defaultCleaner = createOutputCleaner()

/**
 * Clean a chunk with a module wide cleaner, for callers that only have one stream.
 * Prefer createOutputCleaner() so separate streams cannot interleave their tails.
 */
export function cleanupOutput (data: string): string {
    return defaultCleaner.push(data)
}
