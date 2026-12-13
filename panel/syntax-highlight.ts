export type HighlightToken = {
  kind: 'plain' | 'keyword' | 'string' | 'comment' | 'number' | 'type' | 'operator'
  text: string
}

const KEYWORDS = new Set([
  'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'default',
  'delete', 'do', 'else', 'enum', 'export', 'extends', 'false', 'finally', 'for',
  'from', 'function', 'if', 'implements', 'import', 'in', 'instanceof', 'interface',
  'let', 'new', 'null', 'private', 'protected', 'public', 'readonly', 'return',
  'static', 'super', 'switch', 'this', 'throw', 'true', 'try', 'type', 'typeof',
  'undefined', 'var', 'void', 'while', 'yield',
  // Python / Go / Rust / C++ common keywords
  'def', 'elif', 'except', 'lambda', 'None', 'True', 'False', 'pass', 'raise', 'with',
  'func', 'package', 'struct', 'defer', 'go', 'chan', 'select', 'range', 'map',
  'fn', 'impl', 'pub', 'mut', 'match', 'mod', 'use', 'crate', 'trait', 'where',
  'auto', 'bool', 'char', 'double', 'float', 'int', 'long', 'namespace', 'nullptr',
  'short', 'signed', 'sizeof', 'template', 'typename', 'unsigned', 'virtual'
])

export function tokenizeCodeLine(line: string, filePath: string): HighlightToken[] {
  if (!line) return []
  const ext = filePath.split('.').pop()?.toLowerCase() ?? ''
  const hashComment = ext === 'py' || ext === 'sh' || ext === 'yaml' || ext === 'yml' || ext === 'toml'

  const tokens: HighlightToken[] = []
  let i = 0
  const len = line.length

  const push = (kind: HighlightToken['kind'], text: string) => {
    if (!text) return
    const prev = tokens[tokens.length - 1]
    if (prev && prev.kind === kind) {
      prev.text += text
    } else {
      tokens.push({ kind, text })
    }
  }

  while (i < len) {
    const ch = line[i]
    const next = line[i + 1]

    // Line comments
    if ((ch === '/' && next === '/') || (hashComment && ch === '#')) {
      push('comment', line.slice(i))
      break
    }

    // Block comment inline
    if (ch === '/' && next === '*') {
      const end = line.indexOf('*/', i + 2)
      if (end === -1) {
        push('comment', line.slice(i))
        break
      }
      push('comment', line.slice(i, end + 2))
      i = end + 2
      continue
    }

    // Strings
    if (ch === '"' || ch === "'" || ch === '`') {
      const quote = ch
      let j = i + 1
      while (j < len) {
        if (line[j] === '\\') {
          j += 2
          continue
        }
        if (line[j] === quote) {
          j++
          break
        }
        j++
      }
      push('string', line.slice(i, j))
      i = j
      continue
    }

    // Numbers
    if (/[0-9]/.test(ch) && (i === 0 || !/[a-zA-Z0-9_$]/.test(line[i - 1]))) {
      let j = i + 1
      while (j < len && /[0-9a-fA-FxXoObB._]/.test(line[j])) j++
      push('number', line.slice(i, j))
      i = j
      continue
    }

    // Identifiers & keywords
    if (/[a-zA-Z_$]/.test(ch)) {
      let j = i + 1
      while (j < len && /[a-zA-Z0-9_$]/.test(line[j])) j++
      const word = line.slice(i, j)
      if (KEYWORDS.has(word)) {
        push('keyword', word)
      } else if (/^[A-Z][a-zA-Z0-9_]*$/.test(word) && word.length > 1) {
        push('type', word)
      } else {
        push('plain', word)
      }
      i = j
      continue
    }

    push('plain', ch)
    i++
  }

  return tokens
}
