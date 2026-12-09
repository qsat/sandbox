// コードを色付けするための、最小限の Quint の文法定義（TextMate 形式）。
// Shiki は Quint を知らないので、VitePress の markdown.languages に登録して使います。

export const quintLanguage = {
  name: 'quint',
  scopeName: 'source.quint',
  aliases: ['qnt'],
  patterns: [
    { include: '#comments' },
    { include: '#strings' },
    { include: '#repl' },
    { include: '#keywords' },
    { include: '#types' },
    { include: '#numbers' },
    { include: '#primed' },
    { include: '#operators' },
  ],
  repository: {
    comments: {
      patterns: [
        { name: 'comment.line.documentation.quint', match: '///.*$' },
        { name: 'comment.line.double-slash.quint', match: '//.*$' },
        { name: 'comment.block.quint', begin: '/\\*', end: '\\*/' },
      ],
    },
    strings: {
      name: 'string.quoted.double.quint',
      begin: '"',
      end: '"',
      patterns: [{ name: 'constant.character.escape.quint', match: '\\\\.' }],
    },
    repl: {
      name: 'keyword.other.prompt.quint',
      match: '^>>>',
    },
    keywords: {
      patterns: [
        {
          name: 'keyword.declaration.quint',
          match:
            '\\b(module|import|export|from|as|const|var|val|def|pure|action|run|temporal|invariant|observation|type|nondet|assume)\\b',
        },
        {
          name: 'keyword.control.quint',
          match: '\\b(if|else|match|all|any|and|or|not|iff|implies|leadsTo)\\b',
        },
        {
          name: 'support.function.temporal.quint',
          match: '\\b(always|eventually|next|weakFair|strongFair|enabled)\\b',
        },
        { name: 'constant.language.boolean.quint', match: '\\b(true|false)\\b' },
      ],
    },
    types: {
      name: 'entity.name.type.quint',
      match: '\\b([A-Z][A-Za-z0-9_]*)\\b',
    },
    numbers: {
      name: 'constant.numeric.quint',
      match: '\\b(0x[0-9a-fA-F_]+|[0-9][0-9_]*)\\b',
    },
    primed: {
      name: 'variable.other.next-state.quint',
      match: "\\b[a-z_][A-Za-z0-9_]*'",
    },
    operators: {
      name: 'keyword.operator.quint',
      match: '(->|=>|==|!=|<=|>=|::|\\.\\.\\.|[+\\-*/%^<>=|])',
    },
  },
}
