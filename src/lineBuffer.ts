import stringWidth from 'string-width'

const MAX_LINE_BYTES = 64 * 1024

/**
 * Hold the editable end of one log line. Plain text stays in runs; only a
 * backspace needs display cells. A wide glyph occupies [glyph, ''].
 */
export class LineBuffer {
    private pending = ''
    private cells: string[] = []
    private cursor = 0
    // Conservative until compaction: overwritten text still counts.
    private bytes = 0

    push (text: string): string {
        let output = ''
        if (!this.cells.length && !text.includes('\b')) {
            // Forward whole batches of ordinary lines without measuring glyphs.
            const start = Math.max(text.lastIndexOf('\n'), text.lastIndexOf('\r')) + 1
            if (start) {
                output = this.pending + text.slice(0, start)
                this.pending = ''
                this.bytes = 0
            }
            return output + this.append(text.slice(start))
        }

        const controls = /\x08|\r\n?|\n/g
        let start = 0
        let match: RegExpExecArray | null
        while ((match = controls.exec(text))) {
            const run = text.slice(start, match.index)
            if (match[0] === '\b') {
                output += this.append(run)
                this.writePending('expand')
                this.cursor = Math.max(0, this.cursor - 1)
            } else {
                this.pending += run
                output += this.flush() + match[0]
            }
            start = controls.lastIndex
        }
        return output + this.append(text.slice(start))
    }

    /** CSI K erases to the end; CSI n P deletes n columns at the cursor. */
    erase (columns?: number): void {
        this.writePending('overwrite')
        const end = columns === undefined ? this.cells.length : this.cursor + columns
        // Deleting part of a wide glyph leaves its other cell blank.
        if (this.cells[this.cursor] === '') {
            this.cells[this.cursor - 1] = ' '
        }
        if (this.cells[end] === '') {
            this.cells[end] = ' '
        }
        this.cells.splice(this.cursor, end - this.cursor)
    }

    flush (): string {
        this.writePending('overwrite')
        // Shells erase with BS + space + BS. Only drop blanks to the right
        // of the cursor, preserving intentional trailing spaces in logs.
        while (this.cells.length > this.cursor && this.cells[this.cells.length - 1] === ' ') {
            this.cells.pop()
        }
        const result = this.cells.join('') + this.pending
        this.pending = ''
        this.cells = []
        this.cursor = 0
        this.bytes = 0
        return result
    }

    /** Keep the untouched suffix in a string until the cursor needs to move into it. */
    private writePending (mode: 'expand' | 'overwrite'): void {
        let used = 0
        for (const char of this.pending) {
            if (mode === 'overwrite' && this.cursor === this.cells.length) {
                break
            }
            const width = char <= '\x7f' ? 1 : stringWidth(char)
            if (!width && this.cursor) {
                // A combining mark belongs to the preceding glyph.
                const previous = this.cursor - (this.cells[this.cursor - 1] === '' ? 2 : 1)
                this.cells[previous] += char
            } else {
                if (this.cells[this.cursor] === '') {
                    this.cells[this.cursor - 1] = ' '
                }
                this.cells[this.cursor++] = char
                if (width === 2) {
                    this.cells[this.cursor++] = ''
                }
                if (this.cells[this.cursor] === '') {
                    this.cells[this.cursor] = ' '
                }
            }
            used += char.length
        }
        this.pending = this.pending.slice(used)
    }

    private append (run: string): string {
        if (!run) {
            return ''
        }
        this.pending += run
        this.bytes += Buffer.byteLength(run)
        if (this.bytes <= MAX_LINE_BYTES) {
            return ''
        }

        this.writePending('overwrite')
        const line = this.cells.join('') + this.pending
        this.bytes = Buffer.byteLength(line)
        if (this.bytes <= MAX_LINE_BYTES) {
            return ''
        }

        // Keep 16K UTF-16 units (at most 48 KiB in UTF-8) and never split a
        // surrogate pair. Backspacing stops at the already committed prefix.
        let cut = line.length - MAX_LINE_BYTES / 4
        if (/[\uDC00-\uDFFF]/.test(line[cut])) {
            cut--
        }
        const right = this.cells.length - this.cursor
        this.pending = line.slice(cut)
        this.bytes = Buffer.byteLength(this.pending)
        this.cells = []
        this.cursor = 0
        if (right) {
            this.writePending('expand')
            this.cursor = Math.max(0, this.cursor - right)
        }
        return line.slice(0, cut)
    }
}
