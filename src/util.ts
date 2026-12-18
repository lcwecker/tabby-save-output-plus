import stripAnsi from 'strip-ansi'
import { LineBuffer } from './lineBuffer'

/**
 * One complete unit of terminal output. The alternatives cover every escape
 * sequence family a terminal can emit:
 *
 * - a plain character (anything except ESC and the 8-bit CSI introducer)
 * - CSI sequences (`ESC [` ... final byte, also as the single byte `0x9B`).
 *   Parameter bytes are the full ECMA-48 range `0x30-0x3F`, so sub-parameter
 *   sequences such as `ESC[38:2::r:g:b m` stay intact across chunk splits
 * - OSC strings (`ESC ]` ... BEL or ST)
 * - DCS / SOS / PM / APC strings (`ESC P|X|^|_` ... ST)
 * - nF sequences (`ESC ( B`, `ESC # 8`, ...)
 * - any other two character ESC sequence
 *
 * The repetition stops exactly at a sequence that the chunk cut in half, which is
 * what the caller keeps for the next chunk.
 */
const COMPLETE_UNIT = /^(?:[^\x1b\x9b]|\x1b\[[0-9:;<=>?]*[ -/]*[@-~]|\x9b[0-9:;<=>?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[PX^_][^\x1b]*(?:\x1b\\)|\x1b[ -/]+[0-~]|\x1b[^[\]PX^_])*/

/**
 * A tail that is the beginning of an nF sequence (`ESC (` with the final byte
 * still to come). Kept pending like any other split sequence; the two character
 * fallback must not swallow it whole.
 */
const INCOMPLETE_NF_TAIL = /^\x1b[ -/]+$/

/** String sequences carry titles, hyperlinks and graphics payloads; drop them whole. */
const STRING_SEQUENCE = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[PX^_][^\x1b]*(?:\x1b\\)/g

/** A dangling escape fragment left over at the end of the stream. */
const DANGLING_FRAGMENT = /[\x1b\x9b][\s\S]*$/

/** An incomplete sequence longer than this is dropped instead of buffered forever. */
const MAX_PENDING_LENGTH = 256

/** How an over-long string sequence ends: OSC strings also accept BEL, the rest need ST. */
type StringSequenceKind = 'osc' | 'string'

export interface OutputCleaner {
    /** Strip the ANSI codes of a chunk and return the part that is safe to write. */
    push (data: string): string
    /** Return whatever is still buffered, for the end of the stream. */
    flush (): string
}

function stringSequenceKind (source: string): StringSequenceKind | null {
    if (source.startsWith('\x1b]')) {
        return 'osc'
    }
    if (/^\x1b[PX^_]/.test(source)) {
        return 'string'
    }
    return null
}

/** Index just past the end of the string sequence in `source`, or -1 when unterminated. */
function stringSequenceEnd (source: string, kind: StringSequenceKind): number {
    let end = -1
    const st = source.indexOf('\x1b\\')
    if (st >= 0) {
        end = st + 2
    }
    if (kind === 'osc') {
        const bel = source.indexOf('\x07')
        if (bel >= 0 && (end < 0 || bel + 1 < end)) {
            end = bel + 1
        }
    }
    return end
}

// Keep readline's erase-to-end and delete-character commands until the
// editable line has consumed them. Both 7-bit and 8-bit CSI are possible.
const LINE_EDIT = /(?:\x1b\[|\x9b)(0?K|[0-9]*P)/g

function cleanComplete (complete: string, lines?: LineBuffer): string {
    const text = complete.replace(STRING_SEQUENCE, '')
    if (!lines) {
        return stripAnsi(text)
    }
    if (!text.includes('\x1b') && !text.includes('\x9b')) {
        return lines.push(text)
    }

    const parts = text.split(LINE_EDIT)
    let output = lines.push(stripAnsi(parts[0]))
    for (let i = 1; i < parts.length; i += 2) {
        const command = parts[i]
        if (command.endsWith('K')) {
            lines.erase()
        } else {
            lines.erase(Number(command.slice(0, -1)) || 1)
        }
        output += lines.push(stripAnsi(parts[i + 1]))
    }
    return output
}

/**
 * Terminal output arrives in chunks whose boundaries fall anywhere, including in
 * the middle of an ANSI sequence. A stateless cleaner splits `ESC[1;32m` into `2m`
 * that no later cleanup can recognise, so each stream needs its own state: the
 * unfinished tail is carried over and joined with the next chunk.
 *
 * A tail that grows past MAX_PENDING_LENGTH means the sequence shape is not one
 * of the recognised ones (or a string payload is huge). String sequences switch
 * the cleaner into a discarding state that resynchronises on the terminator;
 * anything else is handed to strip-ansi as-is so following text survives.
 *
 * Without a line buffer this emits ANSI-cleaned chunks immediately.
 * Recordings use createLogCleaner() to also interpret shell edits.
 */
export function createOutputCleaner (lines?: LineBuffer): OutputCleaner {
    let pending = ''
    let discarding: StringSequenceKind | null = null

    return {
        push (data: string): string {
            let source = pending + data
            pending = ''

            if (discarding) {
                const end = stringSequenceEnd(source, discarding)
                if (end < 0) {
                    // Keep a trailing ESC: it may be half of the ST terminator.
                    pending = source.endsWith('\x1b') ? '\x1b' : ''
                    return ''
                }
                discarding = null
                source = source.slice(end)
            }

            const match = COMPLETE_UNIT.exec(source)
            const complete = match ? match[0] : ''
            let rest = source.slice(complete.length)

            // A lone `ESC (` is an nF sequence whose final byte has not arrived
            // yet; the fallback branch above already consumed it as a two
            // character sequence, so pull it back into the pending tail.
            const nfMatch = /(\x1b[ -/]+)$/.exec(complete)
            if (nfMatch && INCOMPLETE_NF_TAIL.test(nfMatch[1])) {
                pending = nfMatch[1] + rest
                return cleanComplete(complete.slice(0, complete.length - nfMatch[1].length), lines)
            }

            if (rest.length > MAX_PENDING_LENGTH) {
                const kind = stringSequenceKind(rest)
                if (kind) {
                    // Unterminated string sequence: drop everything until its terminator.
                    discarding = kind
                    rest = ''
                } else {
                    // Unrecognised sequence shape followed by plenty of text:
                    // let strip-ansi deal with the whole buffer at once.
                    return cleanComplete(source, lines)
                }
            }

            pending = rest
            return cleanComplete(complete, lines)
        },
        flush (): string {
            const rest = pending
            pending = ''
            discarding = null
            const tail = cleanComplete(rest).replace(DANGLING_FRAGMENT, '')
            return lines ? lines.push(tail) + lines.flush() : tail
        },
    }
}

/** Each recording owns both the ANSI parser and its editable line. */
export function createLogCleaner (): OutputCleaner {
    return createOutputCleaner(new LineBuffer())
}

/** One-off equivalent of pushing and closing a complete recording. */
export function cleanupOutput (data: string): string {
    const cleaner = createLogCleaner()
    return cleaner.push(data) + cleaner.flush()
}
