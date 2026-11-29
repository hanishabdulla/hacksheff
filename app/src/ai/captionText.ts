/** Spoken captions sometimes arrive with LaTeX math delimiters; show plain readable text instead. */
export function plainCaptionText(text: string): string {
  return text
    .replace(/\$\$([^$]+)\$\$/g, '$1')
    .replace(/\$(?=\S)([^$\n]{1,80}?)(?<=\S)\$(?!\d)/g, '$1')
    .replace(/\\\(([^)]*)\\\)/g, '$1')
    .replace(/\\(?:text|mathrm)\{([^}]*)\}/g, '$1')
    .replace(/\\pi\b/g, 'π')
    .replace(/\\theta\b/g, 'θ')
    .replace(/\\omega\b/g, 'ω')
    .replace(/\\sqrt\{([^}]*)\}/g, '√($1)')
    .replace(/\\(?:cdot|times)\b/g, '×')
}
